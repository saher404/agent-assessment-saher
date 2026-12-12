// 前端 BFF：只做人工登录、触发 agent-compose scheduler、读取 Guest 报告。
// 不派发 Agent 任务、不直接调用模型、不访问 OctoBus 后端。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AuthError, TokenDirectory } from "./auth.mjs";
import { RateLimiter } from "./ratelimit.mjs";
import { ReportError, listReports, readReport, triageOutput } from "./report-store.mjs";
import { SchedulerError } from "./scheduler-client.mjs";
import {
  SESSION_COOKIE,
  SessionStore,
  csrfMatches,
  parseCookies,
  sessionClearCookie,
  sessionSetCookie,
} from "./session.mjs";

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "web");
const STATIC = {
  "/": ["bff.html", "text/html; charset=utf-8"],
  "/assets/bff.js": ["bff.js", "text/javascript; charset=utf-8"],
  "/assets/bff.css": ["bff.css", "text/css; charset=utf-8"],
};
const MAX_BODY = 64 * 1024;

class HttpError extends Error {
  constructor(status, kind, message) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(payload);
}

function text(res, status, body, contentType) {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "invalid_input", "请求体过大");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_input", "请求体不是 JSON");
  }
}

export function createBffHandler({
  tokens,
  scheduler,
  dataDir,
  hosts = ["lab-a", "bj-centos79"],
  sessions = new SessionStore(),
  rateLimiter = new RateLimiter(),
  now = () => new Date().toISOString(),
}) {
  const directory = new TokenDirectory(tokens);
  const staticCache = new Map();

  function serveStatic(res, pathname) {
    const entry = STATIC[pathname];
    if (!entry) return false;
    const [file, contentType] = entry;
    if (!staticCache.has(file)) staticCache.set(file, readFileSync(path.join(WEB_ROOT, file)));
    text(res, 200, staticCache.get(file), contentType);
    return true;
  }

  function identity(req) {
    const authorization = req.headers.authorization;
    if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
      req.authVia = "bearer";
      return directory.identify(authorization.slice(7));
    }
    const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const session = sessions.get(sessionId);
    if (!session) throw new AuthError("unauthenticated", "缺少凭据或会话已过期");
    req.authVia = "cookie";
    req.session = session;
    return session.identity;
  }

  function operator(req) {
    const who = identity(req);
    if (who.role !== "operator") throw new HttpError(403, "forbidden", "需要 operator 权限");
    return who;
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method;

    if (parts[2] === "session" && parts.length === 3 && method === "GET") {
      const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const session = sessions.get(sessionId);
      if (!session) throw new HttpError(401, "unauthenticated", "会话已过期");
      return json(res, 200, { role: session.identity.role, csrf: session.csrf });
    }
    if (parts[2] === "session" && parts.length === 3 && method === "POST") {
      const key = req.socket?.remoteAddress ?? "unknown";
      const verdict = rateLimiter.check(key, "login");
      if (!verdict.allowed) throw new HttpError(429, "rate_limited", "登录尝试过多，请稍后重试");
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
      sessions.destroy(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
      return json(res, 200, { ok: true }, { "set-cookie": sessionClearCookie() });
    }
    if (parts[0] === "healthz" && method === "GET") return json(res, 200, { ok: true });
    if (method === "GET" && serveStatic(res, url.pathname)) return undefined;
    if (parts[0] !== "api" || parts[1] !== "v1") throw new HttpError(404, "not_found", "未知路径");

    if (parts[2] === "overview" && method === "GET") {
      identity(req);
      const [project, recent, schedule] = await Promise.all([
        scheduler.project(), scheduler.runs(10), scheduler.triggers?.().catch(() => null),
      ]);
      return json(res, 200, {
        project: project?.project ?? null,
        agents: project?.agents ?? [],
        schedulers: project?.schedulers ?? [],
        triggers: schedule?.triggers ?? null,
        runs: recent.runs,
        hosts,
        generated_at: now(),
      });
    }

    if (parts[2] === "runs" && parts.length === 3 && method === "GET") {
      identity(req);
      const limit = Number(url.searchParams.get("limit") ?? 20);
      const data = await scheduler.runs(Number.isFinite(limit) ? limit : 20);
      const byRun = new Map();
      for (const workflow of ["baseline", "triage"]) {
        try {
          for (const report of listReports(dataDir, workflow, { runs: data.runs, linkedOnly: true, limit: 200 })) {
            const id = report.run_short_id;
            if (!byRun.has(id)) byRun.set(id, []);
            byRun.get(id).push(report);
          }
        } catch (error) {
          if (!(error instanceof ReportError)) throw error;
        }
      }
      const runs = data.runs.map(run => {
        const reports = byRun.get(run.run_short_id) ?? [];
        const output = triageOutput(run);
        return { ...run, report: reports[0], reports, triage_idle: output?.idle === true,
          triage_duplicate: output?.duplicate === true || (Array.isArray(output?.results) &&
            output.results.length > 0 && output.results.every(item => item?.duplicate === true)) };
      });
      return json(res, 200, { ...data, runs });
    }

    if (parts[2] === "runs" && parts.length === 3 && method === "POST") {
      const who = operator(req);
      const body = await readJson(req);
      const agent = body.agent;
      if (!["baseline-scanner", "host-triage"].includes(agent)) {
        throw new HttpError(400, "invalid_input", "不支持的 agent");
      }
      const payload = { ...(body.payload ?? {}) };
      if (payload.host_id !== undefined && !hosts.includes(payload.host_id)) {
        throw new HttpError(400, "invalid_input", "未知目标主机");
      }
      if (agent === "host-triage") {
        if (!hosts.includes(payload.host_id) || Object.keys(payload).some(key => key !== "host_id")) {
          throw new HttpError(400, "invalid_input", "独立应急排查仅接受已授权的目标主机");
        }
        payload.action = "investigate";
      }
      const run = await scheduler.run(agent, payload, { detach: body.detach === true });
      return json(res, 201, { run, requested_by: who.role, requested_at: now() });
    }

    if (parts[2] === "reports" && parts.length === 3 && method === "GET") {
      identity(req);
      const workflow = url.searchParams.get("workflow");
      const query = url.searchParams.get("q") ?? "";
      const limit = Number(url.searchParams.get("limit") ?? 30);
      const effective = Number.isFinite(limit) ? limit : 30;
      // 两类历史分别限量。调度暂不可用时仍可浏览本地报告。
      const workflows = workflow ? [workflow] : ["baseline", "triage"];
      const groups = await Promise.all(workflows.map(async type => {
        let runs = [];
        const agent = type === "baseline" ? "baseline-scanner" : type === "triage" ? "host-triage" : null;
        if (agent) {
          try { runs = (await scheduler.runs(200, agent)).runs; }
          catch { /* 保留本地报告，无运行编号 */ }
        }
        return listReports(dataDir, type, { limit: effective, query, runs });
      }));
      const reports = groups.flat().sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return json(res, 200, workflow ? { workflow, reports } : { reports });
    }

    if (parts[2] === "reports" && parts.length === 5 && method === "GET") {
      identity(req);
      const report = readReport(dataDir, parts[3], parts[4]);
      if (url.searchParams.get("download") === "1") {
        res.setHeader("content-disposition", `attachment; filename="${report.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`);
      }
      return text(res, 200, report.body, report.contentType);
    }

    if (parts[2] === "cases" && parts.length === 5 && method === "POST") {
      const who = operator(req);
      const caseId = parts[3];
      const action = parts[4];
      if (!/^IR-[A-Za-z0-9._-]{1,80}$/.test(caseId)) throw new HttpError(400, "invalid_input", "case_id 不合法");
      if (!["confirm", "reopen"].includes(action)) throw new HttpError(400, "invalid_input", "不支持的动作");
      const body = await readJson(req);
      if (typeof body.reason !== "string" || body.reason.trim().length < 2) {
        throw new HttpError(400, "invalid_input", "必须填写原因");
      }
      const hostId = body.hostId ?? "lab-a";
      if (!hosts.includes(hostId)) throw new HttpError(400, "invalid_input", "未知目标主机");
      const run = await scheduler.run("host-triage", {
        action,
        case_id: caseId,
        host_id: hostId,
        operator: who.name ?? who.role,
        reason: body.reason.trim(),
        ...(Number.isInteger(body.revision) ? { revision: body.revision } : {}),
      });
      return json(res, 201, { run });
    }

    throw new HttpError(404, "not_found", "未知路径");
  }

  const handler = async (req, res) => {
    try {
      if (["POST", "DELETE", "PUT", "PATCH"].includes(req.method) && new URL(req.url, "http://localhost").pathname !== "/api/v1/session") {
        const verdict = rateLimiter.check(`${req.socket?.remoteAddress ?? "unknown"}:${new URL(req.url, "http://localhost").pathname}`, "write");
        if (!verdict.allowed) throw new HttpError(429, "rate_limited", "请求过于频繁，请稍后重试");
        const session = sessions.get(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
        if (session && !csrfMatches(session.csrf, req.headers["x-csrf-token"])) {
          throw new HttpError(403, "forbidden", "缺少或错误的 CSRF 令牌");
        }
      }
      await route(req, res);
    } catch (error) {
      const status =
        error instanceof HttpError || error instanceof AuthError
          ? error.status ?? (error.kind === "forbidden" ? 403 : error.kind === "unauthenticated" ? 401 : 500)
          : error instanceof ReportError
            ? error.kind === "not_found"
              ? 404
              : 400
            : error instanceof SchedulerError
              ? 502
              : 500;
      const kind = error?.kind ?? "internal";
      const message = error instanceof HttpError || error instanceof AuthError || error instanceof ReportError || error instanceof SchedulerError
        ? error.message
        : "内部错误";
      if (status >= 500) console.error(JSON.stringify({ event: "bff_error", kind, message: String(error?.message ?? error) }));
      json(res, status, { error: { kind, message } });
    }
  };

  return { handler, sessions };
}
