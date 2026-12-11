// 控制面本机启动入口（Stage 5）：只绑定回环地址，强制配置密钥与令牌。
// 生产部署需要另行接入 TLS/mTLS、反向代理与持久化目录；本入口用于本机验收与控制台演示。
import { readFileSync } from "node:fs";

import { createHandler } from "./api.mjs";
import { ControlStore } from "./control-store.mjs";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export class StartupError extends Error {
  constructor(message) {
    super(message);
    this.name = "StartupError";
  }
}

export function loadTokens(env = process.env) {
  if (env.CONTROL_TOKENS_FILE) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(env.CONTROL_TOKENS_FILE, "utf8"));
    } catch (error) {
      throw new StartupError(`无法读取 CONTROL_TOKENS_FILE: ${error.message}`);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new StartupError("令牌文件必须是非空数组");
    }
    return parsed;
  }
  if (env.CONTROL_TOKENS) {
    let parsed;
    try {
      parsed = JSON.parse(env.CONTROL_TOKENS);
    } catch (error) {
      throw new StartupError(`CONTROL_TOKENS 不是合法 JSON: ${error.message}`);
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new StartupError("CONTROL_TOKENS 必须是非空数组");
    }
    return parsed;
  }
  throw new StartupError("必须通过 CONTROL_TOKENS_FILE 或 CONTROL_TOKENS 提供至少一个令牌");
}

export function buildConfig(env = process.env) {
  const secret = env.CONTROL_SECRET ?? "";
  if (secret.length < 32) {
    throw new StartupError("CONTROL_SECRET 至少 32 字符（用于任务凭据签名）");
  }
  const host = env.CONTROL_HOST ?? "127.0.0.1";
  // 容器内需要监听 0.0.0.0 才能被宿主转发；宿主发布必须限制在回环（见 compose 草稿）。
  const allowNonLoopback = env.CONTROL_ALLOW_NON_LOOPBACK === "1";
  if (!LOOPBACK.has(host) && !allowNonLoopback) {
    throw new StartupError(`非回环监听需要显式 CONTROL_ALLOW_NON_LOOPBACK=1，收到 ${host}`);
  }
  const port = Number(env.CONTROL_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new StartupError(`CONTROL_PORT 不合法: ${env.CONTROL_PORT}`);
  }
  return {
    secret,
    tokens: loadTokens(env),
    host,
    port,
    dbPath: env.CONTROL_DB ?? ":memory:",
    leaseMs: Number(env.CONTROL_LEASE_MS ?? 120000),
    alertsDir: env.CONTROL_ALERTS_DIR ?? null,
  };
}

export async function startControlPlane(env = process.env) {
  const config = buildConfig(env);
  const store = new ControlStore({ path: config.dbPath });
  const { handler } = createHandler({
    store,
    tokens: config.tokens,
    secret: config.secret,
    leaseMs: config.leaseMs,
    alertsDir: config.alertsDir,
  });
  const server = (await import("node:http")).createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  return {
    server,
    store,
    url: `http://${address.address}:${address.port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      store.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href;
if (isMain) {
  startControlPlane()
    .then(({ url, close }) => {
      console.log(JSON.stringify({ event: "control_plane_started", url, mode: "loopback-http" }));
      const shutdown = () => {
        close().then(() => process.exit(0));
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(JSON.stringify({ event: "control_plane_start_failed", error: String(error.message ?? error) }));
      process.exit(2);
    });
}
