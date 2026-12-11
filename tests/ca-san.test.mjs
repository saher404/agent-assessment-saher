import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { CaError, createCa, issueServerCertificate, normalizeSans, opensslAvailable } from "../server/ca.mjs";
import { StartupError } from "../server/standalone.mjs";
import { buildConfig } from "../server/standalone.mjs";

const skip = !opensslAvailable() ? "需要 openssl" : false;
const TOKENS = [{ token: "operator-token-0001", role: "operator" }];

function serverSans(certPath) {
  return execFileSync("openssl", ["x509", "-in", certPath, "-noout", "-text"], { encoding: "utf8" });
}

test("SAN 列表去重且默认包含回环", () => {
  assert.deepEqual(normalizeSans([]), ["IP:127.0.0.1", "DNS:localhost"]);
  assert.deepEqual(normalizeSans(["IP:127.0.0.1", "DNS:cp.example.internal", "IP:10.0.0.5"]), [
    "IP:127.0.0.1",
    "DNS:localhost",
    "DNS:cp.example.internal",
    "IP:10.0.0.5",
  ]);
});

test("非法 SAN 被拒绝", () => {
  for (const value of ["127.0.0.1", "IP:", "DNS:bad name", "email:a@b"]) {
    assert.throws(() => normalizeSans([value]), (error) => error instanceof CaError && /非法 SAN/.test(error.message), value);
  }
});

test("服务端证书包含额外 SAN", { skip }, () => {
  const directory = mkdtempSync(path.join(tmpdir(), "ca-san-"));
  try {
    const ca = createCa({ dir: path.join(directory, "ca") });
    const server = issueServerCertificate({
      ca,
      dir: path.join(directory, "server"),
      extraSans: ["DNS:cp.example.internal", "IP:10.0.0.5"],
    });
    const text = serverSans(server.certPath);
    assert.match(text, /DNS:cp\.example\.internal/);
    assert.match(text, /IP Address:10\.0\.0\.5/);
    assert.match(text, /IP Address:127\.0\.0\.1/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("mTLS 非回环监听需要显式允许", () => {
  const env = {
    CONTROL_SECRET: "s".repeat(40),
    CONTROL_TOKENS: JSON.stringify(TOKENS),
    CONTROL_PORT: "0",
    CONTROL_MTLS_PORT: "0",
    CONTROL_MTLS_HOST: "0.0.0.0",
    CONTROL_MTLS_KEY: "/tmp/k",
    CONTROL_MTLS_CERT: "/tmp/c",
    CONTROL_MTLS_CA: "/tmp/ca",
  };
  assert.throws(() => buildConfig(env), (error) => error instanceof StartupError && /mTLS 非回环/.test(error.message));
  const allowed = buildConfig({ ...env, CONTROL_ALLOW_NON_LOOPBACK: "1" });
  assert.equal(allowed.mtls.host, "0.0.0.0");
});
