// Guest 侧业务入口：T01 打通「真实模型调用」这一段。
//
// 通道选择（实机结论，见 deploy/versions.md §7）：
// 1) 容器化 daemon 下，runtime SDK 的 runtime.llm() 调 Connect LLMService 时不带
//    Authorization，被 `daemon authentication required`（401）拒绝。
// 2) daemon 给每个沙箱注入 OpenAI 兼容 facade：OPENAI_BASE_URL + OPENAI_API_KEY，
//    其中 OPENAI_API_KEY 与 AGENT_COMPOSE_SANDBOX_TOKEN 相同（沙箱级 scoped token，
//    不是 DeepSeek 真实密钥）。
// 3) 该 token 还绑定到具体 wire API：用错会得到 403 `llm facade token wire api
//    mismatch`。这里按 chat/completions、responses 顺序探测，记录实际生效的一条。
//
// 效果：模型调用仍经 daemon 转发（DeepSeek 密钥只在 daemon 侧），Guest 只拿
// 沙箱级凭据，符合 docs/contracts.md 对密钥位置的约束。
import { randomUUID } from "node:crypto";

const startedAt = new Date().toISOString();
const appRunId = `baseline-${startedAt.replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`;
const hostId = process.env.BASELINE_HOST_ID || "lab-a";
const model = process.env.BASELINE_MODEL || "deepseek-flash";

const ALLOWED_ACTIONS = ["summarize", "read_previous", "read_change", "human_review"];

const prompt = [
  "你是容器端口发布基线巡检 Agent 的补证规划器。",
  "只输出一个 JSON 对象，不要解释，不要代码块。",
  "",
  "案件事实（脱敏）：",
  `- 主机：${hostId}`,
  "- 服务：demo/console，期望 1 个运行副本，bridge/NAT 网络",
  "- 当前快照：lab-a-000042，采集状态 complete",
  "- IPv4 覆盖：observed；IPv6 覆盖：unknown（缺少 disabled 证明）",
  "- 已观察到的宿主发布：0.0.0.0:18080 -> 8080/tcp",
  "- 策略：ipv4_loopback_only（只允许回环发布，且禁止 IPv6 发布）",
  "",
  "可选动作：summarize（结论已足够）、read_previous（读上一批次）、",
  "read_change（读变更记录）、human_review（证据不足转人工）。",
  "只能引用上面出现的证据 ID；输出字段：action, reason, evidence_ids, missing。",
].join("\n");

const WIRES = [
  {
    name: "openai_chat_completions",
    path: "/chat/completions",
    body: () => ({
      model,
      messages: [
        { role: "system", content: "只输出 JSON 对象，不要解释或代码块。" },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_object" },
      max_tokens: 2000,
      temperature: 0,
    }),
    pick: (payload) => ({
      text: payload?.choices?.[0]?.message?.content ?? "",
      model: payload?.model ?? model,
      responseId: payload?.id ?? "",
      finishReason: payload?.choices?.[0]?.finish_reason ?? "",
      usage: payload?.usage ?? null,
    }),
  },
  {
    name: "openai_responses",
    path: "/responses",
    body: () => ({
      model,
      input: [
        { role: "system", content: [{ type: "input_text", text: "只输出 JSON 对象，不要解释或代码块。" }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] },
      ],
      max_output_tokens: 2000,
    }),
    pick: (payload) => ({
      text:
        payload?.output_text ??
        payload?.output?.flatMap((item) => item?.content ?? [])?.map((part) => part?.text ?? "")?.join("") ??
        "",
      model: payload?.model ?? model,
      responseId: payload?.id ?? "",
      finishReason: payload?.status ?? "",
      usage: payload?.usage ?? null,
    }),
  },
];

function emit(record, exitCode) {
  console.log(JSON.stringify(record));
  if (exitCode) process.exitCode = exitCode;
}

function parsePlan(raw) {
  const plan = JSON.parse(raw);
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new Error("模型输出不是 JSON 对象");
  }
  if (!ALLOWED_ACTIONS.includes(plan.action)) {
    throw new Error(`模型返回了不允许的动作: ${String(plan.action)}`);
  }
  if (!Array.isArray(plan.evidence_ids) || !Array.isArray(plan.missing)) {
    throw new Error("evidence_ids/missing 必须是数组");
  }
  return plan;
}

async function callFacade(baseUrl, apiKey) {
  const failures = [];
  for (const wire of WIRES) {
    const response = await fetch(`${baseUrl}${wire.path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(wire.body()),
      signal: AbortSignal.timeout(60000),
    });
    const raw = await response.text();
    if (!response.ok) {
      failures.push(`${wire.name}:HTTP ${response.status} ${raw.slice(0, 200)}`);
      // 403/404 可能是 wire API 不匹配，换下一条；其他状态直接失败。
      if (response.status === 403 || response.status === 404) continue;
      throw new Error(`${wire.name} 请求失败: HTTP ${response.status} ${raw.slice(0, 300)}`);
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      failures.push(`${wire.name}:响应不是 JSON: ${raw.slice(0, 200)}`);
      continue;
    }
    const picked = wire.pick(payload);
    if (!picked.text) {
      failures.push(`${wire.name}:响应缺少文本`);
      continue;
    }
    return { wire: wire.name, ...picked };
  }
  throw new Error(`所有模型通道都失败: ${failures.join(" | ")}`);
}

try {
  const baseUrl = (process.env.OPENAI_BASE_URL || "").replace(/\/+$/, "");
  const apiKey = process.env.OPENAI_API_KEY || "";
  if (!baseUrl || !apiKey) throw new Error("沙箱未注入 OPENAI_BASE_URL/OPENAI_API_KEY");

  const result = await callFacade(baseUrl, apiKey);
  const plan = parsePlan(result.text);

  emit(
    {
      app_run_id: appRunId,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      host_id: hostId,
      ok: true,
      channel: result.wire,
      model: result.model,
      response_id: result.responseId,
      finish_reason: result.finishReason,
      usage: result.usage,
      action: plan.action,
      reason: plan.reason,
      evidence_ids: plan.evidence_ids,
      missing: plan.missing,
    },
    0
  );
} catch (error) {
  emit(
    {
      app_run_id: appRunId,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      host_id: hostId,
      ok: false,
      channel: "daemon_openai_facade",
      error_class: "model_unavailable",
      message: String((error && error.message) || error),
    },
    3
  );
}
