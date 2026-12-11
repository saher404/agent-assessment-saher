import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { RateLimiter } from "../server/ratelimit.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [{ token: "operator-token-0001", role: "operator" }];

async function withApi(fn, { now } = {}) {
  const store = new ControlStore();
  const limiter = now ? new RateLimiter({ now }) : new RateLimiter();
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, rateLimiter: limiter });
  const { baseUrl } = await listen(server);
  try {
    await fn({ baseUrl, limiter });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

function login(baseUrl) {
  return fetch(`${baseUrl}/api/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "operator-token-0001" }),
  });
}

test("登录超过窗口上限返回 429 与 Retry-After", async () => {
  await withApi(async ({ baseUrl }) => {
    for (let index = 0; index < 10; index += 1) {
      assert.equal((await login(baseUrl)).status, 201, `第 ${index + 1} 次登录应成功`);
    }
    const blocked = await login(baseUrl);
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
    const body = await blocked.json();
    assert.equal(body.error.kind, "rate_limited");
  });
});

test("窗口过期后恢复", async () => {
  let now = 1_000_000;
  await withApi(
    async ({ baseUrl }) => {
      for (let index = 0; index < 10; index += 1) await login(baseUrl);
      assert.equal((await login(baseUrl)).status, 429);
      now += 61_000;
      assert.equal((await login(baseUrl)).status, 201);
    },
    { now: () => now }
  );
});

test("写请求按路径限速，读请求不受影响", async () => {
  let now = 5_000_000;
  await withApi(
    async ({ baseUrl }) => {
      const request = () =>
        fetch(`${baseUrl}/api/v1/devices/request`, {
          method: "POST",
          headers: { authorization: "Bearer operator-token-0001", "content-type": "application/json" },
          body: JSON.stringify({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" }),
        });
      let last;
      for (let index = 0; index < 120; index += 1) last = await request();
      assert.notEqual(last.status, 429, "前 120 次写请求不应被限速");
      const blocked = await request();
      assert.equal(blocked.status, 429);
      const read = await fetch(`${baseUrl}/api/v1/devices`, { headers: { authorization: "Bearer operator-token-0001" } });
      assert.equal(read.status, 200);
    },
    { now: () => now }
  );
});

test("RateLimiter 单元行为", () => {
  let now = 0;
  const limiter = new RateLimiter({ now: () => now, windowMs: 1000, limits: { login: 2 } });
  assert.equal(limiter.check("a", "login").allowed, true);
  assert.equal(limiter.check("a", "login").allowed, true);
  const blocked = limiter.check("a", "login");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
  assert.equal(limiter.check("b", "login").allowed, true, "不同 key 互不影响");
  now += 1001;
  assert.equal(limiter.check("a", "login").allowed, true, "窗口过期恢复");
});
