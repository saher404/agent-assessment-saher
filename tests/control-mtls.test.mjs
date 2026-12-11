import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createHandler } from "../server/api.mjs";
import {
  certificateTrustedBy,
  createCa,
  issueDeviceCertificate,
  issueServerCertificate,
  opensslAvailable,
} from "../server/ca.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { createMtlsServer, listenMtls } from "../server/mtls.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [
  { token: "operator-token-0001", role: "operator" },
  { token: "viewer-token-000001", role: "viewer" },
];

const skip = !opensslAvailable() ? "需要本机 openssl" : false;

function tlsRequest(baseUrl, { method = "GET", path: reqPath = "/healthz", key, cert, ca, token, body } = {}) {
  const url = new URL(reqPath, baseUrl);
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        key: key ? readFileSync(key) : undefined,
        cert: cert ? readFileSync(cert) : undefined,
        ca: ca ? readFileSync(ca) : undefined,
        rejectUnauthorized: false,
        checkServerIdentity: () => undefined,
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
    request.on("error", reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

test("mTLS：设备证书绑定、撤销与未绑定证书拒绝", { skip }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mtls-"));
  try {
    const ca = createCa({ dir: path.join(directory, "ca") });
    const serverCert = issueServerCertificate({ ca, dir: path.join(directory, "server") });
    const certA = issueDeviceCertificate({ ca, hostId: "lab-a", dir: path.join(directory, "lab-a") });
    const certB = issueDeviceCertificate({ ca, hostId: "lab-b", dir: path.join(directory, "lab-b") });
    const certC = issueDeviceCertificate({ ca, hostId: "lab-c", dir: path.join(directory, "lab-c") });
    assert.equal(certificateTrustedBy({ ca, certPath: certA.certPath }), true);
    assert.match(certA.fingerprint, /^[0-9a-f]{64}$/);

    const store = new ControlStore();
    store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0", certificateFingerprint: certA.fingerprint, requestedBy: "ops" });
    store.approveDevice("lab-a", { operator: "oncall-a" });
    store.requestDevice({ hostId: "lab-b", platform: "centos", agentVersion: "0.3.0", certificateFingerprint: certB.fingerprint });
    store.approveDevice("lab-b", { operator: "oncall-a" });
    store.revokeDevice("lab-b", { operator: "oncall-b", reason: "退役" });
    store.requestDevice({ hostId: "lab-c", platform: "ubuntu", agentVersion: "0.3.0" });

    const created = store.createTask({ workflow: "host-triage", hostIds: ["lab-a"], policyVersion: "p" });
    const taskId = created.task.taskId;

    const { handler } = createHandler({ store, tokens: TOKENS, secret: SECRET });
    const server = createMtlsServer({
      handler,
      keyPath: serverCert.keyPath,
      certPath: serverCert.certPath,
      caPath: ca.certPath,
    });
    const { baseUrl } = await listenMtls(server);

    try {
      // 已批准设备证书可认领并上报
      const claimed = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        key: certA.keyPath,
        cert: certA.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-a" },
      });
      assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
      const envelope = claimed.body.envelope;

      const reported = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/agent/report",
        key: certA.keyPath,
        cert: certA.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-a", taskId, status: "succeeded", envelope },
      });
      assert.equal(reported.status, 200, JSON.stringify(reported.body));
      assert.equal(reported.body.task.status, "succeeded");

      // 已撤销设备的证书被拒绝
      const revoked = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        key: certB.keyPath,
        cert: certB.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-b" },
      });
      assert.equal(revoked.status, 403);

      // 未绑定证书被拒绝
      const unbound = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        key: certC.keyPath,
        cert: certC.certPath,
        ca: ca.certPath,
        body: { hostId: "lab-c" },
      });
      assert.equal(unbound.status, 401);

      // 无客户端证书访问 Agent 接口：TLS 层拒绝
      const anonymous = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/agent/claim",
        body: { hostId: "lab-a" },
      });
      assert.equal(anonymous.status, 401);
      assert.equal((await tlsRequest(baseUrl, { path: "/healthz" })).status, 200);

      // 操作员 bearer 可在 TLS 上创建任务（不携带设备证书）
      const createdByOperator = await tlsRequest(baseUrl, {
        method: "POST",
        path: "/api/v1/tasks",
        token: "operator-token-0001",
        body: { workflow: "alert", hostIds: ["lab-a"], policyVersion: "p" },
      });
      assert.equal(createdByOperator.status, 201, JSON.stringify(createdByOperator.body));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
