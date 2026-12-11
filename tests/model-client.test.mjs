import assert from "node:assert/strict";
import test from "node:test";

import { createModelClient, ModelClientError } from "../server/model-client.mjs";

test("构造请求、解析 content 且不泄露密钥", async () => {
  let seen;
  const client = createModelClient({
    baseUrl: "https://api.example.com/v1/",
    apiKey: "sk-secret",
    model: "deepseek-flash",
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return {
        ok: true,
        status: 200,
        async json() {
          return { id: "resp-1", model: "deepseek-flash", choices: [{ message: { content: "{\"ok\":true}" } }], usage: { total_tokens: 10 } };
        },
      };
    },
  });
  const result = await client.generate({ system: "s", user: "u" });
  assert.equal(seen.url, "https://api.example.com/v1/chat/completions");
  assert.equal(seen.options.headers.authorization, "Bearer sk-secret");
  const body = JSON.parse(seen.options.body);
  assert.equal(body.model, "deepseek-flash");
  assert.equal(body.temperature, 0);
  assert.equal(result.text, "{\"ok\":true}");
  assert.equal(result.responseId, "resp-1");
});

test("上游错误不回显正文", async () => {
  const client = createModelClient({
    baseUrl: "https://api.example.com",
    apiKey: "sk-secret",
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ error: "boom" }) }),
  });
  await assert.rejects(client.generate({ system: "s", user: "u" }), (error) => {
    assert.ok(error instanceof ModelClientError);
    assert.equal(error.kind, "unavailable");
    assert.equal(error.message.includes("sk-secret"), false);
    return true;
  });
});

test("缺少配置时构造失败", () => {
  assert.throws(() => createModelClient({ baseUrl: "", apiKey: "k" }), (error) => error.kind === "configuration");
  assert.throws(() => createModelClient({ baseUrl: "https://x", apiKey: "" }), (error) => error.kind === "configuration");
});

test("401 归类为配置错误", async () => {
  const client = createModelClient({
    baseUrl: "https://api.example.com",
    apiKey: "bad",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  await assert.rejects(client.generate({ system: "s", user: "u" }), (error) => error.kind === "configuration");
});
