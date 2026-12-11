// 控制台会话（Stage 5）：登录换取短时会话 + CSRF 双提交令牌。
// 会话只存内存，重启失效；cookie 为 HttpOnly + SameSite=Strict。
import { randomUUID, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "cp_session";
export const DEFAULT_TTL_MS = 30 * 60 * 1000;

export class SessionStore {
  constructor({ ttlMs = DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.sessions = new Map();
  }

  create(identity) {
    this._purge();
    const id = `${randomUUID()}${randomUUID()}`.replace(/-/g, "");
    const csrf = randomUUID().replace(/-/g, "");
    const expiresAt = this.now() + this.ttlMs;
    this.sessions.set(id, { identity, csrf, expiresAt });
    return { id, csrf, expiresAt, ttlMs: this.ttlMs };
  }

  get(id) {
    if (typeof id !== "string" || id.length === 0) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  destroy(id) {
    if (typeof id === "string") this.sessions.delete(id);
  }

  _purge() {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export function parseCookies(header) {
  const result = {};
  if (typeof header !== "string" || header.length === 0) return result;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) result[name] = decodeURIComponent(value);
  }
  return result;
}

export function csrfMatches(expected, provided) {
  if (typeof expected !== "string" || typeof provided !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sessionSetCookie(id, { maxAgeSeconds = 1800 } = {}) {
  return `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function sessionClearCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}
