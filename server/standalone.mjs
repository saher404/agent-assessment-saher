// 控制面本机启动入口（Stage 5）：只绑定回环地址，强制配置密钥与令牌。
// 生产部署需要另行接入 TLS/mTLS、反向代理与持久化目录；本入口用于本机验收与控制台演示。
import { readFileSync } from "node:fs";
import https from "node:https";

import { createHandler } from "./api.mjs";
import { createMtlsServer } from "./mtls.mjs";
import { createModelClient } from "./model-client.mjs";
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
  const mtls = env.CONTROL_MTLS_PORT
    ? {
        port: Number(env.CONTROL_MTLS_PORT),
        host: env.CONTROL_MTLS_HOST ?? "127.0.0.1",
        keyPath: env.CONTROL_MTLS_KEY,
        certPath: env.CONTROL_MTLS_CERT,
        caPath: env.CONTROL_MTLS_CA,
      }
    : null;
  if (mtls) {
    if (!Number.isInteger(mtls.port) || mtls.port < 0 || mtls.port > 65535) {
      throw new StartupError(`CONTROL_MTLS_PORT 不合法: ${env.CONTROL_MTLS_PORT}`);
    }
    if (!LOOPBACK.has(mtls.host) && !allowNonLoopback) {
      throw new StartupError(`mTLS 非回环监听需要 CONTROL_ALLOW_NON_LOOPBACK=1，收到 ${mtls.host}`);
    }
    for (const [label, value] of [
      ["CONTROL_MTLS_KEY", mtls.keyPath],
      ["CONTROL_MTLS_CERT", mtls.certPath],
      ["CONTROL_MTLS_CA", mtls.caPath],
    ]) {
      if (typeof value !== "string" || value.length === 0) {
        throw new StartupError(`启用 mTLS 需要 ${label}`);
      }
    }
  }
  const httpsConfig = env.CONTROL_HTTPS_PORT
    ? {
        port: Number(env.CONTROL_HTTPS_PORT),
        host: env.CONTROL_HTTPS_HOST ?? "127.0.0.1",
        keyPath: env.CONTROL_HTTPS_KEY,
        certPath: env.CONTROL_HTTPS_CERT,
      }
    : null;
  if (httpsConfig) {
    if (!Number.isInteger(httpsConfig.port) || httpsConfig.port < 0 || httpsConfig.port > 65535) {
      throw new StartupError(`CONTROL_HTTPS_PORT 不合法: ${env.CONTROL_HTTPS_PORT}`);
    }
    if (!LOOPBACK.has(httpsConfig.host) && !allowNonLoopback) {
      throw new StartupError(`HTTPS 非回环监听需要 CONTROL_ALLOW_NON_LOOPBACK=1，收到 ${httpsConfig.host}`);
    }
    for (const [label, value] of [
      ["CONTROL_HTTPS_KEY", httpsConfig.keyPath],
      ["CONTROL_HTTPS_CERT", httpsConfig.certPath],
    ]) {
      if (typeof value !== "string" || value.length === 0) {
        throw new StartupError(`启用 HTTPS 需要 ${label}`);
      }
    }
  }
  return {
    secret,
    tokens: loadTokens(env),
    host,
    port,
    https: httpsConfig,
    dbPath: env.CONTROL_DB ?? ":memory:",
    leaseMs: Number(env.CONTROL_LEASE_MS ?? 120000),
    alertsDir: env.CONTROL_ALERTS_DIR ?? null,
    mtls,
    model:
      env.MODEL_BASE_URL && env.MODEL_API_KEY
        ? {
            baseUrl: env.MODEL_BASE_URL,
            apiKey: env.MODEL_API_KEY,
            model: env.MODEL_NAME ?? "deepseek-flash",
            timeoutMs: Number(env.MODEL_TIMEOUT_MS ?? 60000),
          }
        : null,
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
    modelAdapter: config.model ? createModelClient(config.model) : null,
  });
  const server = (await import("node:http")).createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  let httpsServer = null;
  let httpsAddress = null;
  if (config.https) {
    httpsServer = https.createServer(
      { key: readFileSync(config.https.keyPath), cert: readFileSync(config.https.certPath) },
      handler
    );
    await new Promise((resolve, reject) => {
      httpsServer.once("error", reject);
      httpsServer.listen(config.https.port, config.https.host, resolve);
    });
    httpsAddress = httpsServer.address();
  }
  let mtlsServer = null;
  let mtlsAddress = null;
  if (config.mtls) {
    mtlsServer = createMtlsServer({
      handler,
      keyPath: config.mtls.keyPath,
      certPath: config.mtls.certPath,
      caPath: config.mtls.caPath,
    });
    await new Promise((resolve, reject) => {
      mtlsServer.once("error", reject);
      mtlsServer.listen(config.mtls.port, config.mtls.host, resolve);
    });
    mtlsAddress = mtlsServer.address();
  }
  return {
    server,
    httpsServer,
    mtlsServer,
    store,
    url: `http://${address.address}:${address.port}`,
    httpsUrl: httpsAddress ? `https://${httpsAddress.address}:${httpsAddress.port}` : null,
    mtlsUrl: mtlsAddress ? `https://${mtlsAddress.address}:${mtlsAddress.port}` : null,
    async close() {
      for (const instance of [httpsServer, mtlsServer, server]) {
        if (!instance) continue;
        instance.closeAllConnections?.();
        await new Promise((resolve) => instance.close(resolve));
      }
      store.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href;
if (isMain) {
  startControlPlane()
    .then((instance) => {
      const { url, close } = instance;
      console.log(JSON.stringify({ event: "control_plane_started", url, httpsUrl: instance.httpsUrl, mtlsUrl: instance.mtlsUrl, mode: "loopback-http" }));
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
