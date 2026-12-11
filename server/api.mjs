// 控制面 HTTP API（Stage 1）：设备审批、任务发布/查询/取消、Agent 认领与上报。
// 只监听调用方指定的回环端口；TLS 由 mtls.mjs 包装，公网暴露不在本模块内。
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AuthError, TokenDirectory, deviceIdentity } from "./auth.mjs";
import { EnvelopeError, NonceCache, createEnvelope, verifyEnvelope } from "./envelope.mjs";
import { RegistryError } from "./registry.mjs";
import { buildTaskReport, renderTaskMarkdown } from "./report.mjs";
import { RateLimiter } from "./ratelimit.mjs";
import { reviewTask } from "./model-advisory.mjs";
import { analyzeTriageResult } from "./triage-analysis.mjs";
import {
  SESSION_COOKIE,
  SessionStore,
  csrfMatches,
  parseCookies,
  sessionClearCookie,
  sessionSetCookie,
} from "./session.mjs";
import { AlertViewError, listAlertReports, readAlertReport } from "./alerts-view.mjs";
import { TaskError } from "./tasks.mjs";

const MAX_BODY = 64 * 1024;

// 静态控制台只暴露白名单文件，路径不从请求拼接，避免目录穿越。
const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "web");
const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/assets/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/assets/styles.css": ["styles.css", "text/css; charset=utf-8"],
};
const staticCache = new Map();

function serveStatic(res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const [file, contentType] = entry;
  if (!staticCache.has(file)) staticCache.set(file, readFileSync(path.join(WEB_ROOT, file), "utf8"));
  text(res, 200, staticCache.get(file), contentType);
  return true;
}

const STATUS_BY_KIND = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  configuration: 500,
  invalid_output: 502,
  fabricated_evidence: 502,
  unavailable: 502,
  timeout: 504,
};

class HttpError extends Error {
  constructor(status, kind, message, headers = {}) {
    super(message);
    this.status = status;
    this.kind = kind;
    this.headers = headers;
  }
}

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "invalid_input", "请求体过大");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_input", "请求体不是合法 JSON");
  }
}

function text(res, status, body, contentType) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

function bearer(req) {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(.+)$/.exec(header);
  return match ? match[1] : "";
}

export function createHandler({
  store,
  tokens,
  secret,
  now = () => Date.now(),
  nonces = new NonceCache({ now }),
  leaseMs = 120000,
  envelopeTtlMs = 5 * 60 * 1000,
  alertsDir = null,
  sessions = new SessionStore(),
  rateLimiter = new RateLimiter(),
  modelAdapter = null,
}) {
  const directory = new TokenDirectory(tokens);

  function identity(req) {
    // 优先级：mTLS 设备证书 > Bearer（程序/Agent） > 浏览器会话 cookie。
    if (req.deviceFingerprint) {
      const device = store.registry.findByFingerprint(req.deviceFingerprint);
      if (!device) throw new AuthError("unauthenticated", "客户端证书未绑定设备");
      req.authVia = "mtls";
      return deviceIdentity(device);
    }
    const authorization = bearer(req);
    if (authorization) {
      req.authVia = "bearer";
      return directory.identify(authorization);
    }
    const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const session = sessions.get(sessionId);
    if (!session) throw new AuthError("unauthenticated", "缺少凭据或会话已过期");
    req.authVia = "cookie";
    req.session = session;
    return session.identity;
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method;

    if (parts[2] === "session" && parts.length === 3 && method === "POST") {
      const key = req.socket?.remoteAddress ?? "unknown";
      const verdict = rateLimiter.check(key, "login");
      if (!verdict.allowed) {
        throw new HttpError(429, "rate_limited", `登录尝试过多，${verdict.retryAfterSeconds} 秒后重试`, {
          "retry-after": String(verdict.retryAfterSeconds),
        });
      }
      const body = await readJson(req);
      const who = directory.identify(body.token);
      const created = sessions.create(who);
      return json(
        res,
        201,
        { role: who.role, csrf: created.csrf, expires_at: new Date(created.expiresAt).toISOString() },
        { "set-cookie": sessionSetCookie(created.id, { maxAgeSeconds: Math.floor(created.ttlMs / 1000) }) }
      );
    }
    if (parts[2] === "session" && parts.length === 3 && method === "DELETE") {
      const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      sessions.destroy(sessionId);
      return json(res, 200, { ok: true }, { "set-cookie": sessionClearCookie() });
    }

    if (parts[0] === "healthz" && method === "GET") {
      return json(res, 200, { ok: true });
    }
    if (method === "GET" && serveStatic(res, url.pathname)) {
      return undefined;
    }
    if (parts[0] !== "api" || parts[1] !== "v1") {
      throw new HttpError(404, "not_found", "未知路径");
    }

    // ---- 设备 ----
    if (parts[2] === "devices" && parts.length === 3 && method === "GET") {
      directory.authorize(identity(req), "device:read");
      return json(res, 200, { devices: store.registry.list() });
    }
    if (parts[2] === "devices" && parts[3] === "request" && method === "POST") {
      directory.authorize(identity(req), "device:request");
      const body = await readJson(req);
      return json(res, 201, store.requestDevice(body));
    }
    if (parts[2] === "devices" && parts[4] === "approve" && method === "POST") {
      directory.authorize(identity(req), "device:approve", [parts[3]]);
      const body = await readJson(req);
      return json(res, 200, store.approveDevice(parts[3], { operator: body.operator ?? "operator" }));
    }
    if (parts[2] === "devices" && parts[4] === "revoke" && method === "POST") {
      directory.authorize(identity(req), "device:revoke", [parts[3]]);
      const body = await readJson(req);
      return json(res, 200, store.revokeDevice(parts[3], { operator: body.operator ?? "operator", reason: body.reason }));
    }
    if (parts[2] === "devices" && parts[4] === "rotate-certificate" && method === "POST") {
      directory.authorize(identity(req), "device:approve", [parts[3]]);
      const body = await readJson(req);
      return json(
        res,
        200,
        store.registry.rotateCertificate(parts[3], { fingerprint: body.fingerprint, operator: body.operator ?? "operator" })
      );
    }

    // ---- 告警报告（只读视图） ----
    if (parts[2] === "alerts" && parts[3] === "reports" && parts.length === 4 && method === "GET") {
      directory.authorize(identity(req), "task:read");
      if (!alertsDir) throw new HttpError(404, "not_found", "未配置告警报告目录");
      return json(res, 200, { reports: listAlertReports(alertsDir) });
    }
    if (parts[2] === "alerts" && parts[3] === "reports" && parts.length === 5 && method === "GET") {
      directory.authorize(identity(req), "task:read");
      if (!alertsDir) throw new HttpError(404, "not_found", "未配置告警报告目录");
      return json(res, 200, readAlertReport(alertsDir, parts[4]));
    }

    // ---- 审计（只读，分页/CSV 导出） ----
    if (parts[2] === "audit" && parts.length === 3 && method === "GET") {
      directory.authorize(identity(req), "task:read");
      const rawLimit = Number(url.searchParams.get("limit") ?? 100);
      const rawOffset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 100;
      const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;
      const rows = store.listAudit();
      const page = rows.slice(offset, offset + limit);
      if (url.searchParams.get("format") === "csv") {
        const escape = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
        const lines = [
          ["at", "action", "host_id", "actor", "detail"].map(escape).join(","),
          ...page.map((row) => [row.at, row.action, row.host_id, row.actor, row.detail].map(escape).join(",")),
        ];
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="audit-${offset}-${limit}.csv"`,
          "cache-control": "no-store",
        });
        return res.end(`${lines.join("\n")}\n`);
      }
      return json(res, 200, { total: rows.length, offset, limit, rows: page });
    }

    // ---- 任务（操作员/查看者） ----
    if (parts[2] === "tasks" && parts.length === 3 && method === "POST") {
      const who = identity(req);
      const body = await readJson(req);
      const hostIds = Array.isArray(body.hostIds) ? body.hostIds : [];
      directory.authorize(who, "task:create", hostIds);
      for (const hostId of hostIds) store.assertApproved(hostId);
      const result = store.createTask({
        workflow: body.workflow,
        hostIds,
        scope: body.scope ?? {},
        policyVersion: body.policyVersion,
        requestedBy: body.requestedBy ?? null,
        budget: body.budget ?? {},
        clientRequestId: body.clientRequestId ?? null,
      });
      return json(res, result.duplicate ? 200 : 201, { task: result.task, duplicate: result.duplicate });
    }
    if (parts[2] === "tasks" && parts.length === 3 && method === "GET") {
      directory.authorize(identity(req), "task:read");
      return json(res, 200, { tasks: store.listTasks({ hostId: url.searchParams.get("hostId") ?? undefined }) });
    }
    if (parts[2] === "tasks" && parts.length === 5 && parts[4] === "review" && method === "POST") {
      const who = identity(req);
      directory.authorize(who, "task:review");
      const body = await readJson(req);
      const task = store.getTask(parts[3]);
      if (!task) throw new HttpError(404, "not_found", `任务 ${parts[3]} 不存在`);
      if (!modelAdapter) throw new HttpError(503, "configuration", "未配置模型通道");
      const hostId = body.hostId ?? task.hostIds.find((hostId) => task.hosts[hostId]?.status === "succeeded");
      if (!hostId) throw new HttpError(409, "conflict", "任务没有可研判的成功主机");
      if (task.workflow === "host-triage") {
        const hostResult = task.hosts[hostId]?.result;
        const review = await analyzeTriageResult({ adapter: modelAdapter, result: hostResult });
        store.saveTriageAnalysis({
          taskId: task.taskId,
          hostId,
          analysis: review.analysis,
          actor: who.role,
          call: review.call,
        });
        return json(res, 200, { kind: "triage", hostId, analysis: review.analysis, call: review.call });
      }
      const review = await reviewTask({ adapter: modelAdapter, task, hostId });
      store.saveAdvisory({
        taskId: task.taskId,
        hostId,
        advisory: review.advisory,
        actor: who.role,
        detail: review.call,
      });
      return json(res, 200, { hostId, advisory: review.advisory, call: review.call });
    }
    if (parts[2] === "tasks" && parts.length === 4 && method === "GET") {
      directory.authorize(identity(req), "task:read");
      const task = store.getTask(parts[3]);
      if (!task) throw new HttpError(404, "not_found", "任务不存在");
      return json(res, 200, task);
    }
    if (parts[2] === "tasks" && parts[4] === "report" && method === "GET") {
      directory.authorize(identity(req), "task:read");
      const task = store.getTask(parts[3]);
      if (!task) throw new HttpError(404, "not_found", "任务不存在");
      const report = buildTaskReport(task);
      if ((url.searchParams.get("format") ?? "json") === "md") {
        return text(res, 200, renderTaskMarkdown(report), "text/markdown; charset=utf-8");
      }
      return json(res, 200, report);
    }
    if (parts[2] === "tasks" && parts[4] === "cancel" && method === "POST") {
      directory.authorize(identity(req), "task:cancel");
      const task = store.cancelTask({ taskId: parts[3], actor: "operator" });
      return json(res, 200, task);
    }

    // ---- Agent：认领与上报 ----
    if (parts[2] === "agent" && parts[3] === "claim" && method === "POST") {
      const who = identity(req);
      const body = await readJson(req);
      directory.authorize(who, "task:claim", [body.hostId]);
      if (who.role !== "agent" || !who.hosts?.includes(body.hostId)) {
        throw new HttpError(403, "forbidden", "Agent 身份与主机不匹配");
      }
      store.assertApproved(body.hostId);
      // 轮询即心跳：即使当前没有任务也记录最近在线时间。
      store.touchDevice(body.hostId);
      const claimed = store.claimTask({ hostId: body.hostId, leaseMs });
      const envelope = createEnvelope({
        secret,
        taskId: claimed.task.taskId,
        hostId: body.hostId,
        workflow: claimed.task.workflow,
        policyVersion: claimed.task.policyVersion,
        scope: claimed.task.scope,
        now: now(),
        ttlMs: envelopeTtlMs,
      });
      return json(res, 200, { task: claimed.task, envelope: envelope.token, expiresAt: envelope.payload.exp });
    }
    if (parts[2] === "agent" && parts[3] === "report" && method === "POST") {
      const who = identity(req);
      const body = await readJson(req);
      directory.authorize(who, "task:report", [body.hostId]);
      if (who.role !== "agent" || !who.hosts?.includes(body.hostId)) {
        throw new HttpError(403, "forbidden", "Agent 身份与主机不匹配");
      }
      const payload = verifyEnvelope({ secret, token: body.envelope, expectedHostId: body.hostId, now: now() });
      if (payload.taskId !== body.taskId) throw new HttpError(403, "forbidden", "envelope 与任务不匹配");
      nonces.consume(payload);
      let result = null;
      if (body.result !== undefined && body.result !== null) {
        if (typeof body.result !== "object" || Array.isArray(body.result)) {
          throw new HttpError(400, "invalid_input", "result 必须是对象");
        }
        const serialized = JSON.stringify(body.result);
        const taskForLimit = store.getTask(body.taskId);
        const limit = taskForLimit?.workflow === "host-triage" ? 262144 : 8192;
        if (serialized.length > limit) {
          throw new HttpError(413, "invalid_input", `result 超过 ${Math.floor(limit / 1024)}KB`);
        }
        result = body.result;
      }
      const task = store.startTask({ taskId: body.taskId, hostId: body.hostId });
      const updated = store.reportTask({
        taskId: body.taskId,
        hostId: body.hostId,
        status: body.status,
        errorClass: body.errorClass ?? null,
        resultRef: body.resultRef ?? null,
        result,
      });
      return json(res, 200, { task: updated, startedFrom: task.status });
    }

    throw new HttpError(404, "not_found", "未知路径");
  }

  const handler = async (req, res) => {
    try {
      // cookie 会话的写请求必须带与内存会话一致的 CSRF 令牌；Bearer/mTLS 不受影响。
      if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && new URL(req.url, "http://localhost").pathname !== "/api/v1/session") {
      const key = req.socket?.remoteAddress ?? "unknown";
      const verdict = rateLimiter.check(`${key}:${new URL(req.url, "http://localhost").pathname}`, "write");
      if (!verdict.allowed) {
        throw new HttpError(429, "rate_limited", `请求过多，${verdict.retryAfterSeconds} 秒后重试`, {
          "retry-after": String(verdict.retryAfterSeconds),
        });
      }
        const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        const session = sessions.get(sessionId);
        if (session) {
          const provided = req.headers["x-csrf-token"];
          if (!csrfMatches(session.csrf, provided)) {
            throw new HttpError(403, "forbidden", "缺少或错误的 CSRF 令牌");
          }
        }
      }
      await route(req, res);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : STATUS_BY_KIND[error?.kind] ?? 500;
      const kind = error instanceof HttpError ? error.kind : error?.kind ?? "internal";
      if (status >= 500) {
        console.error(JSON.stringify({ event: "api_error", kind, message: String(error?.message ?? error) }));
      }
      const message =
        error instanceof HttpError || error instanceof AlertViewError || error?.kind
          ? error.message
          : "内部错误";
      json(res, status, { error: { kind, message } }, error instanceof HttpError ? error.headers : {});
    }
  };

  return { handler, route, store };
}

export function createApiServer(deps) {
  const { handler, store } = createHandler(deps);
  const server = http.createServer(handler);
  server.controlStore = store;
  return server;
}

export async function listen(server, { host = "127.0.0.1", port = 0 } = {}) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return { host: address.address, port: address.port, baseUrl: `http://${address.address}:${address.port}` };
}
