import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

import { createCa, issueServerCertificate, opensslAvailable } from "../server/ca.mjs";
import { StartupError, buildConfig, startControlPlane } from "../server/standalone.mjs";

const skip = !opensslAvailable() ? "需要 openssl" : false;
const SECRET = "s".repeat(40);
const TOKENS = [{ token: "operator-token-0001", role: "operator" }];

function get(url, reqPath) {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: parsed.hostname,
        port: parsed.port,
        path: reqPath,
        method: "GET",
        ca: undefined,
        rejectUnauthorized: false,
        checkServerIdentity: () => undefined,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    request.on("error", reject);
    request.end();
  });
}

test("HTTPS 控制台监听：无需客户端证书即可访问页面与健康检查", { skip }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "https-console-"));
  try {
    const ca = createCa({ dir: path.join(directory, "ca") });
    const serverCert = issueServerCertificate({ ca, dir: path.join(directory, "server") });
    const instance = await startControlPlane({
      CONTROL_SECRET: SECRET,
      CONTROL_TOKENS: JSON.stringify(TOKENS),
      CONTROL_PORT: "0",
      CONTROL_HTTPS_PORT: "0",
      CONTROL_HTTPS_KEY: serverCert.keyPath,
      CONTROL_HTTPS_CERT: serverCert.certPath,
    });
    try {
      assert.ok(instance.httpsUrl, "应启动 HTTPS 监听");
      const health = await get(instance.httpsUrl, "/healthz");
      assert.equal(health.status, 200);
      const page = await get(instance.httpsUrl, "/");
      assert.equal(page.status, 200);
      assert.ok(page.body.includes("安全运营控制台"));
    } finally {
      await instance.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("HTTPS 配置校验：非回环与缺证书被拒绝", () => {
  const base = { CONTROL_SECRET: SECRET, CONTROL_TOKENS: JSON.stringify(TOKENS), CONTROL_PORT: "0" };
  assert.throws(
    () => buildConfig({ ...base, CONTROL_HTTPS_PORT: "0", CONTROL_HTTPS_HOST: "0.0.0.0", CONTROL_HTTPS_KEY: "k", CONTROL_HTTPS_CERT: "c" }),
    (error) => error instanceof StartupError && /HTTPS 非回环/.test(error.message)
  );
  assert.throws(
    () => buildConfig({ ...base, CONTROL_HTTPS_PORT: "0" }),
    (error) => error instanceof StartupError && /CONTROL_HTTPS_KEY/.test(error.message)
  );
});
