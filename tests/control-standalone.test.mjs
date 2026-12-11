import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { StartupError, buildConfig, startControlPlane } from "../server/standalone.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [{ token: "operator-token-0001", role: "operator" }];

test("缺少密钥或令牌时拒绝启动", () => {
  assert.throws(() => buildConfig({}), (error) => error instanceof StartupError && /CONTROL_SECRET/.test(error.message));
  assert.throws(
    () => buildConfig({ CONTROL_SECRET: SECRET }),
    (error) => error instanceof StartupError && /CONTROL_TOKENS/.test(error.message)
  );
  assert.throws(
    () => buildConfig({ CONTROL_SECRET: "short", CONTROL_TOKENS: JSON.stringify(TOKENS) }),
    (error) => /至少 32/.test(error.message)
  );
});

test("只允许回环地址", () => {
  assert.throws(
    () => buildConfig({ CONTROL_SECRET: SECRET, CONTROL_TOKENS: JSON.stringify(TOKENS), CONTROL_HOST: "0.0.0.0" }),
    (error) => /非回环监听/.test(error.message)
  );
  const container = buildConfig({
    CONTROL_SECRET: SECRET,
    CONTROL_TOKENS: JSON.stringify(TOKENS),
    CONTROL_HOST: "0.0.0.0",
    CONTROL_ALLOW_NON_LOOPBACK: "1",
  });
  assert.equal(container.host, "0.0.0.0");
  const config = buildConfig({ CONTROL_SECRET: SECRET, CONTROL_TOKENS: JSON.stringify(TOKENS) });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.dbPath, ":memory:");
});

test("令牌文件可加载，坏文件被拒绝", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "standalone-"));
  const good = path.join(directory, "tokens.json");
  writeFileSync(good, JSON.stringify(TOKENS));
  assert.equal(buildConfig({ CONTROL_SECRET: SECRET, CONTROL_TOKENS_FILE: good }).tokens.length, 1);

  const bad = path.join(directory, "bad.json");
  writeFileSync(bad, "{not json");
  assert.throws(
    () => buildConfig({ CONTROL_SECRET: SECRET, CONTROL_TOKENS_FILE: bad }),
    (error) => /无法读取 CONTROL_TOKENS_FILE/.test(error.message)
  );
});

test("启动后控制台与 API 可用，关闭后释放端口", async () => {
  const instance = await startControlPlane({
    CONTROL_SECRET: SECRET,
    CONTROL_TOKENS: JSON.stringify(TOKENS),
    CONTROL_PORT: "0",
  });
  try {
    const health = await fetch(`${instance.url}/healthz`);
    assert.equal(health.status, 200);
    const page = await fetch(`${instance.url}/`);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes("安全运营控制台"));

    const noToken = await fetch(`${instance.url}/api/v1/devices`);
    assert.equal(noToken.status, 401);
    const withToken = await fetch(`${instance.url}/api/v1/devices`, {
      headers: { authorization: "Bearer operator-token-0001" },
    });
    assert.equal(withToken.status, 200);
  } finally {
    await instance.close();
  }
});

test("数据库路径写入后重开仍保留设备", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "standalone-db-"));
  const dbPath = path.join(directory, "control.db");
  const env = { CONTROL_SECRET: SECRET, CONTROL_TOKENS: JSON.stringify(TOKENS), CONTROL_PORT: "0", CONTROL_DB: dbPath };
  const first = await startControlPlane(env);
  await fetch(`${first.url}/api/v1/devices/request`, {
    method: "POST",
    headers: { authorization: "Bearer operator-token-0001", "content-type": "application/json" },
    body: JSON.stringify({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" }),
  });
  await first.close();

  const second = await startControlPlane(env);
  try {
    const response = await fetch(`${second.url}/api/v1/devices`, {
      headers: { authorization: "Bearer operator-token-0001" },
    });
    const body = await response.json();
    assert.equal(body.devices.length, 1);
    assert.equal(body.devices[0].hostId, "lab-a");
  } finally {
    await second.close();
  }
});
