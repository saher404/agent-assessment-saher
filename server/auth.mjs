// 控制面的身份与授权（Stage 1）。
// 操作员使用 bearer token；Agent 使用 mTLS 客户端证书，由传输层把指纹传为身份。
// 这里只做纯授权决策，便于替换为 OIDC/数据库而不改调用方。
import { createHash, timingSafeEqual } from "node:crypto";

export const PERMISSIONS = {
  operator: new Set([
    "device:request",
    "device:approve",
    "device:revoke",
    "device:read",
    "task:create",
    "task:read",
    "task:cancel",
    "task:review",
  ]),
  viewer: new Set(["task:read"]),
  agent: new Set(["task:claim", "task:report"]),
};

export class AuthError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "AuthError";
    this.kind = kind;
  }
}

function digest(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

export class TokenDirectory {
  // entries: [{ token, role, hosts?: string[] }]，hosts 省略表示全部主机。
  constructor(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new AuthError("configuration", "至少需要一条令牌");
    }
    const seen = new Set();
    this.entries = entries.map((entry) => {
      if (!PERMISSIONS[entry.role]) throw new AuthError("configuration", `未知角色 ${entry.role}`);
      if (typeof entry.token !== "string" || entry.token.length < 16) {
        throw new AuthError("configuration", "token 至少 16 字符");
      }
      if (seen.has(entry.token)) throw new AuthError("configuration", "令牌重复");
      seen.add(entry.token);
      if (entry.hosts !== undefined) {
        if (!Array.isArray(entry.hosts) || entry.hosts.some((hostId) => typeof hostId !== "string" || hostId.length === 0)) {
          throw new AuthError("configuration", "hosts 必须是非空字符串数组");
        }
      }
      return { digest: digest(entry.token), role: entry.role, hosts: entry.hosts ? [...entry.hosts] : null };
    });
  }

  identify(token) {
    if (typeof token !== "string" || token.length === 0) {
      throw new AuthError("unauthenticated", "缺少凭据");
    }
    const candidate = digest(token);
    let matched = null;
    for (const entry of this.entries) {
      if (entry.digest.length === candidate.length && timingSafeEqual(entry.digest, candidate)) {
        matched = entry;
      }
    }
    if (!matched) throw new AuthError("unauthenticated", "凭据无效");
    return { role: matched.role, hosts: matched.hosts };
  }

  authorize(identity, permission, hostIds = []) {
    const allowed = PERMISSIONS[identity?.role];
    if (!allowed || !allowed.has(permission)) {
      throw new AuthError("forbidden", `角色 ${identity?.role ?? "unknown"} 无 ${permission} 权限`);
    }
    if (identity.hosts && hostIds.some((hostId) => !identity.hosts.includes(hostId))) {
      throw new AuthError("forbidden", "凭据不覆盖目标主机");
    }
  }
}

// Agent 身份来自 mTLS 层：证书指纹与主机的绑定关系必须在注册时固定。
export function deviceIdentity(device) {
  if (!device || device.state !== "approved") {
    throw new AuthError("forbidden", "设备未批准或已撤销");
  }
  return { role: "agent", hostId: device.hostId, hosts: [device.hostId] };
}
