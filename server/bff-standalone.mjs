// BFF 启动器：只监听 HTTPS 控制台（可选回环 HTTP 探活），不提供 Agent 认领/上报接口。
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

import { createBffHandler } from "./bff-api.mjs";
import { createDockerExecRunner, createSchedulerClient } from "./scheduler-client.mjs";

function required(env, name) {
  const value = env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function buildConfig(env) {
  const tokens = JSON.parse(readFileSync(required(env, "BFF_TOKENS_FILE"), "utf8"));
  return {
    tokens,
    dataDir: env.BFF_DATA_DIR ?? path.join(process.cwd(), "deploy", "data"),
    httpPort: Number(env.BFF_PORT ?? 8787),
    httpHost: env.BFF_HOST ?? "127.0.0.1",
    httpsPort: env.BFF_HTTPS_PORT ? Number(env.BFF_HTTPS_PORT) : null,
    httpsHost: env.BFF_HTTPS_HOST ?? "0.0.0.0",
    httpsKey: env.BFF_HTTPS_KEY ?? null,
    httpsCert: env.BFF_HTTPS_CERT ?? null,
    scheduler: createSchedulerClient({
      runner:
        env.BFF_SCHEDULER_TRANSPORT === "docker"
          ? createDockerExecRunner({
              socketPath: env.BFF_DOCKER_SOCKET ?? "/var/run/docker.sock",
              container: env.BFF_SCHEDULER_CONTAINER ?? "agent-compose",
              workdir: env.BFF_SCHEDULER_WORKDIR ?? "/data/work",
              timeoutMs: Number(env.BFF_SCHEDULER_TIMEOUT_MS ?? 240000),
            })
          : undefined,
      container: env.BFF_SCHEDULER_CONTAINER ?? "agent-compose",
      workdir: env.BFF_SCHEDULER_WORKDIR ?? "/data/work",
      timeoutMs: Number(env.BFF_SCHEDULER_TIMEOUT_MS ?? 240000),
    }),
  };
}

export function startBff(env = process.env) {
  const config = buildConfig(env);
  const { handler } = createBffHandler({
    tokens: config.tokens,
    scheduler: config.scheduler,
    dataDir: config.dataDir,
    hosts: (env.BFF_HOSTS ?? "lab-a,bj-centos79").split(",").map((item) => item.trim()).filter(Boolean),
  });
  const httpServer = http.createServer(handler);
  httpServer.on("listening", () => {
    const addr = httpServer.address();
    console.log(JSON.stringify({ event: "bff_listen", url: `http://${addr.address}:${addr.port}` }));
  });
  httpServer.listen(config.httpPort, config.httpHost);

  let httpsServer = null;
  if (config.httpsPort) {
    if (!config.httpsKey || !config.httpsCert) throw new Error("HTTPS 需要 BFF_HTTPS_KEY/BFF_HTTPS_CERT");
    httpsServer = https.createServer(
      { key: readFileSync(config.httpsKey), cert: readFileSync(config.httpsCert) },
      handler
    );
    httpsServer.on("listening", () => {
      const addr = httpsServer.address();
      console.log(JSON.stringify({ event: "bff_listen_https", url: `https://${addr.address}:${addr.port}` }));
    });
    httpsServer.listen(config.httpsPort, config.httpsHost);
  }
  return { httpServer, httpsServer, config };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startBff();
}
