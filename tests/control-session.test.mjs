import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { SessionStore } from "../server/session.mjs";

const SECRET = "s" * 40;
const TOKENS = [{ token: "operator-token-0001", role: "operator" }];

async function withApi(fn, { now } = {}) {
  const store = new ControlStore();
  const sessions = now ? new SessionStore({ now }) : new SessionStore();
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, sessions });
  const { baseUrl } = await listen(server);
  try {
    await fn({ baseUrl, store, sessions });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

async function login(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "operator-token-0001" }),
  });
  const body = await response.json();
  const cookie = response.headers.get("set-cookie").split(";")[0];
  return { status: response.status, body, cookie };
}

test("登录创建 HttpOnly 会话并返回 CSRF 令牌", async () => {
  await withApi(async ({ baseUrl }) => {
    const { status, body, cookie } = await login(baseUrl);
    assert.equal(status, 201);
    assert.ok(cookie.startsWith("cp_session="));
    assert.match(body.csrf, /^[0-9a-f]{32}$/);
    assert.ok(body.expires_at);

    const denied = await fetch(`${baseUrl}/api/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong-token-000000" }),
    });
    assert.equal(denied.status, 401);
  });
});

test("cookie 会话可读，写请求必须带 CSRF", async () => {
  await withApi(async ({ baseUrl }) => {
    const { cookie, body } = await login(baseUrl);

    const read = await fetch(`${baseUrl}/api/v1/devices`, { headers: { cookie } });
    assert.equal(read.status, 200);

    const payload = { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" };
    const withoutCsrf = await fetch(`${baseUrl}/api/v1/devices/request`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(withoutCsrf.status, 403);

    const wrongCsrf = await fetch(`${baseUrl}/api/v1/devices/request`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": "0".repeat(32) },
      body: JSON.stringify(payload),
    });
    assert.equal(wrongCsrf.status, 403);

    const withCsrf = await fetch(`${baseUrl}/api/v1/devices/request`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": body.csrf },
      body: JSON.stringify(payload),
    });
    assert.equal(withCsrf.status, 201);
  });
});

test("Bearer 请求不受 CSRF 约束（程序与 Agent 路径）", async () => {
  await withApi(async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/v1/devices/request`, {
      method: "POST",
      headers: {
        authorization: "Bearer operator-token-0001",
        "content-type": "application/json",
      },
      body: JSON.stringify({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" }),
    });
    assert.equal(response.status, 201);
  });
});

test("登出使会话失效", async () => {
  await withApi(async ({ baseUrl }) => {
    const { cookie } = await login(baseUrl);
    const logout = await fetch(`${baseUrl}/api/v1/session`, { method: "DELETE", headers: { cookie } });
    assert.equal(logout.status, 200);
    const after = await fetch(`${baseUrl}/api/v1/devices`, { headers: { cookie } });
    assert.equal(after.status, 401);
  });
});

test("过期会话被拒绝", async () => {
  let now = 1_000_000;
  await withApi(
    async ({ baseUrl }) => {
      const { cookie } = await login(baseUrl);
      assert.equal((await fetch(`${baseUrl}/api/v1/devices`, { headers: { cookie } })).status, 200);
      now += 31 * 60 * 1000;
      assert.equal((await fetch(`${baseUrl}/api/v1/devices`, { headers: { cookie } })).status, 401);
    },
    { now: () => now }
  );
});
