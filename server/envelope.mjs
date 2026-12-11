// 任务 envelope：控制面签发、目标 Agent 验证的受限任务凭据。
// 使用 HMAC-SHA256；绑定 taskId、hostId、workflow、策略版本、范围、nonce 与过期时间。
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ENVELOPE_VERSION = 1;
export const DEFAULT_TTL_MS = 5 * 60 * 1000;

export class EnvelopeError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "EnvelopeError";
    this.kind = kind;
  }
}

function sign(secret, body) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function createEnvelope({
  secret,
  taskId,
  hostId,
  workflow,
  policyVersion,
  scope = {},
  now = Date.now(),
  ttlMs = DEFAULT_TTL_MS,
  nonce = randomBytes(12).toString("base64url"),
}) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new EnvelopeError("configuration", "secret 至少 32 字符");
  }
  for (const [name, value] of [["taskId", taskId], ["hostId", hostId], ["workflow", workflow], ["policyVersion", policyVersion]]) {
    if (typeof value !== "string" || value.length === 0) {
      throw new EnvelopeError("invalid_input", `缺少 ${name}`);
    }
  }
  const payload = {
    v: ENVELOPE_VERSION,
    taskId,
    hostId,
    workflow,
    policyVersion,
    scope,
    nonce,
    iat: now,
    exp: now + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return { token: `v1.${body}.${sign(secret, body)}`, payload };
}

export function verifyEnvelope({ secret, token, expectedHostId, now = Date.now() }) {
  if (typeof token !== "string") throw new EnvelopeError("invalid_input", "缺少 envelope");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new EnvelopeError("invalid_input", "envelope 格式不合法");
  }
  const [, body, signature] = parts;
  const expected = Buffer.from(sign(secret, body), "utf8");
  const actual = Buffer.from(signature, "utf8");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new EnvelopeError("forbidden", "envelope 签名不匹配");
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new EnvelopeError("invalid_input", "envelope 内容不是 JSON");
  }
  if (payload.v !== ENVELOPE_VERSION) throw new EnvelopeError("invalid_input", "envelope 版本不支持");
  if (payload.hostId !== expectedHostId) throw new EnvelopeError("forbidden", "envelope 绑定其他主机");
  if (!Number.isFinite(payload.exp) || payload.exp <= now) {
    throw new EnvelopeError("forbidden", "envelope 已过期");
  }
  return payload;
}

// nonce 只允许使用一次，直到其过期；防止重放同一任务凭据。
export class NonceCache {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.seen = new Map();
  }

  consume(payload) {
    const now = this.now();
    for (const [nonce, exp] of this.seen) {
      if (exp <= now) this.seen.delete(nonce);
    }
    if (this.seen.has(payload.nonce)) {
      throw new EnvelopeError("forbidden", "envelope 已使用");
    }
    this.seen.set(payload.nonce, payload.exp);
  }
}
