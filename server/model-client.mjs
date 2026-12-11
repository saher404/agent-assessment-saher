// OpenAI 兼容 chat/completions 客户端（仅服务端使用）。密钥只从环境读取，不写日志。
export class ModelClientError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "ModelClientError";
    this.kind = kind;
  }
}

export function createModelClient({
  baseUrl,
  apiKey,
  model = "deepseek-flash",
  timeoutMs = 60000,
  fetchImpl = fetch,
}) {
  if (typeof baseUrl !== "string" || baseUrl.length === 0) {
    throw new ModelClientError("configuration", "缺少模型 baseUrl");
  }
  if (typeof apiKey !== "string" || apiKey.length === 0) {
    throw new ModelClientError("configuration", "缺少模型 apiKey");
  }
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    model,
    async generate({ system, user, maxTokens = 1200 }) {
      const startedAt = new Date().toISOString();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: maxTokens,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          }),
          signal: controller.signal,
        });
      } catch (error) {
        throw new ModelClientError(error.name === "AbortError" ? "timeout" : "unavailable", `模型请求失败: ${error.message}`);
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        // 不读取/回显上游错误正文，避免泄露密钥或内部信息
        throw new ModelClientError(response.status === 401 || response.status === 403 ? "configuration" : "unavailable", `模型通道 HTTP ${response.status}`);
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new ModelClientError("invalid_output", "模型响应不是 JSON");
      }
      const content = payload?.choices?.[0]?.message?.content;
      const finishReason = payload?.choices?.[0]?.finish_reason ?? null;
      if (typeof content !== "string" || content.length === 0) {
        throw new ModelClientError("invalid_output", `模型响应缺少 content（finish_reason=${finishReason ?? "unknown"}）`);
      }
      return {
        text: content,
        model: payload.model ?? model,
        responseId: payload.id ?? null,
        finishReason,
        usage: payload.usage ?? null,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    },
  };
}
