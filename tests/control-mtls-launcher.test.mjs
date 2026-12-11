import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createCa, issueDeviceCertificate, issueServerCertificate, opensslAvailable } from "../server/ca.mjs";
import { startControlPlane, StartupError } from "../server/standalone.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [
  { token: "operator-token-0001", role: "operator" },
  { token: "agent-lab-a-token-01", role: "agent", hosts: ["lab-a"] },
];

const skip = !opensslAvailable() ? "需要 openssl" : false;

function request(url, { method = "GET", path: reqPath = "/healthz", key, cert, ca, token, body } = {}) {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: parsed.hostname,
        port: parsed.port,
        path: reqPath,
        method,
        key: key ? readFileSync(key) : undefined,
        cert: cert ? readFileSync(cert) : undefined,
        ca: ca ? readFileSync(ca) : undefined,
        rejectUnauthorized: false,
        checkServerIdentity: () => undefined,
        agent: false,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error("request timeout")));
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function httpCall(baseUrl, method, reqPath, token, body) {
  return fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (response) => ({ status: response.status, body: await response.json() }));
}

test("mTLS 启动器：设备证书认领任务，未绑定证书被拒", { skip }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "standalone-mtls-"));
  try {
    const ca = createCa({ dir: path.join(directory, "ca") });
    const serverCert = issueServerCertificate({ ca, dir: path.join(directory, "server") });
    const deviceCert = issueDeviceCertificate({ ca, hostId: "lab-a", dir: path.join(directory, "lab-a") });
    const otherCert = issueDeviceCertificate({ ca, hostId: "lab-b", dir: path.join(directory, "lab-b") });

    const instance = await startControlPlane({
      CONTROL_SECRET: SECRET,
      CONTROL_TOKENS: JSON.stringify(TOKENS),
      CONTROL_PORT: "0",
      CONTROL_MTLS_PORT: "0",
      CONTROL_MTLS_KEY: serverCert.keyPath,
      CONTROL_MTLS_CERT: serverCert.certPath,
      CONTROL_MTLS_CA: ca.certPath,
    });
    try {
      assert.ok(instance.mtlsUrl, "应启动 mTLS 监听");

      // 设备注册时绑定证书指纹
      const requested = await httpCall(instance.url, "POST", "/api/v1/devices/request", "operator-token-0001", {
        hostId: "lab-a",
        platform: "ubuntu",
        agentVersion: "0.4.0",
        certificateFingerprint: deviceCert.fingerprint,
      });
      assert.equal(requested.status, 201, JSON.stringify(requested.body));
      assert.equal((await httpCall(instance.url, "POST", "/api/v1/devices/lab-a/approve", "operator-token-0001", {})).status, 200);
      const task = await httpCall(instance.url, "POST", "/api/v1/tasks", "operator-token-0001", {
        workflow: "baseline",
        hostIds: ["lab-a"],
        policyVersion: "policy-v1",
      });
      assert.equal(task.status, 201);

      const claimed = await request(instance.mtlsUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        key: deviceCert.keyPath,
        cert: deviceCert.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-a" },
      });
      assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
      assert.ok(claimed.body.envelope);

      const unbound = await request(instance.mtlsUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        key: otherCert.keyPath,
        cert: otherCert.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-b" },
      });
      assert.equal(unbound.status, 401);

      // 无客户端证书：TLS 层拒绝（连接被重置/握手失败），不再进入应用层
      await assert.rejects(
        request(instance.mtlsUrl, { method: "POST", path: "/api/v1/agent/claim", body: { hostId: "lab-a" } }),
        (error) => /socket hang up|ECONNRESET|alert|handshake/i.test(String(error.code ?? error.message))
      );

      // 其它 CA 签发的证书同样在 TLS 层被拒
      const foreignCa = createCa({ dir: path.join(directory, "foreign-ca") });
      const foreignDevice = issueDeviceCertificate({ ca: foreignCa, hostId: "lab-b", dir: path.join(directory, "foreign") });
      await assert.rejects(
        request(instance.mtlsUrl, {
          method: "POST",
          path: "/api/v1/agent/claim",
          key: foreignDevice.keyPath,
          cert: foreignDevice.certPath,
          ca: foreignCa.certPath,
          body: { hostId: "lab-b" },
        }),
        (error) => true
      );
    } finally {
      await instance.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("启用 mTLS 但缺少证书路径时拒绝启动", async () => {
  await assert.rejects(
    startControlPlane({
      CONTROL_SECRET: SECRET,
      CONTROL_TOKENS: JSON.stringify(TOKENS),
      CONTROL_PORT: "0",
      CONTROL_MTLS_PORT: "0",
    }),
    (error) => error instanceof StartupError && /CONTROL_MTLS/.test(error.message)
  );
});

test("issue-cert CLI 生成设备证书并输出指纹", { skip }, () => {
  const directory = mkdtempSync(path.join(tmpdir(), "issue-cert-"));
  try {
    const output = execFileSync(
      process.execPath,
      ["tools/issue-cert.mjs", "--out-dir", directory, "--host-id", "lab-a"],
      { cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))), encoding: "utf8" }
    );
    const parsed = JSON.parse(output);
    assert.match(parsed.fingerprint, /^[0-9a-f]{64}$/);
    assert.ok(parsed.cert.endsWith("lab-a.pem"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
