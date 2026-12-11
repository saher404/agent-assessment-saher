import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";

const TOKENS = [{ token: "operator-token-0001", role: "operator" }];
const SECRET = "s".repeat(40);

async function withServer(fn) {
  const store = new ControlStore();
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET });
  const { baseUrl } = await listen(server);
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

test("控制台静态资源：index、JS、CSS 与内容类型", async () => {
  await withServer(async (baseUrl) => {
    const index = await fetch(`${baseUrl}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type"), /text\/html/);
    const html = await index.text();
    assert.ok(html.includes("安全运营控制台"));
    assert.ok(!html.includes("Bearer "), "页面不得内嵌令牌");
    assert.ok(!/token\s*=\s*["'][A-Za-z0-9]{16,}/.test(html), "页面不得内嵌令牌");

    const js = await fetch(`${baseUrl}/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type"), /text\/javascript/);

    const css = await fetch(`${baseUrl}/assets/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type"), /text\/css/);
  });
});

test("静态路由不接受任意路径与穿越", async () => {
  await withServer(async (baseUrl) => {
    for (const path of [
      "/assets/../api.mjs",
      "/assets/%2e%2e/api.mjs",
      "/server/api.mjs",
      "/assets/missing.js",
      "/index.html",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 404, path);
    }
  });
});

test("控制台与 API 同源：静态页面不绕过鉴权", async () => {
  await withServer(async (baseUrl) => {
    const devices = await fetch(`${baseUrl}/api/v1/devices`);
    assert.equal(devices.status, 401);
    const authorized = await fetch(`${baseUrl}/api/v1/devices`, {
      headers: { authorization: "Bearer operator-token-0001" },
    });
    assert.equal(authorized.status, 200);
  });
});
