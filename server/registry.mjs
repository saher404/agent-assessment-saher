// 设备注册与生命周期（Stage 1 控制面核心，纯内存模型）。
// 首次注册只能进入 pending；批准与撤销由持 operator 角色的调用方显式完成。
const HOST_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const PLATFORMS = new Set(["ubuntu", "debian", "centos"]);

export const DEVICE_STATES = ["pending", "approved", "revoked"];

export class RegistryError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "RegistryError";
    this.kind = kind;
  }
}

export class DeviceRegistry {
  constructor({ now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.devices = new Map();
    this.audit = [];
  }

  request({ hostId, platform, agentVersion, requestedBy, certificateFingerprint = null }) {
    if (typeof hostId !== "string" || !HOST_ID.test(hostId)) {
      throw new RegistryError("invalid_input", "hostId 不合法");
    }
    if (typeof platform !== "string" || !PLATFORMS.has(platform)) {
      throw new RegistryError("invalid_input", "platform 只支持 ubuntu/debian/centos");
    }
    if (typeof agentVersion !== "string" || agentVersion.length === 0) {
      throw new RegistryError("invalid_input", "缺少 agentVersion");
    }
    if (this.devices.has(hostId)) {
      throw new RegistryError("conflict", `设备 ${hostId} 已存在`);
    }
    const device = {
      hostId,
      platform,
      agentVersion,
      state: "pending",
      requestedBy: requestedBy ?? null,
      createdAt: this.now(),
      approvedAt: null,
      lastSeenAt: null,
      revokedAt: null,
      revokeReason: null,
      certificateFingerprint,
    };
    this.devices.set(hostId, device);
    this._audit("request", hostId, requestedBy);
    return { ...device };
  }

  touch(hostId, { at } = {}) {
    const device = this._get(hostId);
    if (device.state !== "approved") {
      throw new RegistryError("forbidden", `设备 ${hostId} 状态为 ${device.state}，不记录心跳`);
    }
    device.lastSeenAt = at ?? this.now();
    return { ...device };
  }

  approve(hostId, { operator }) {
    const device = this._get(hostId);
    if (device.state !== "pending") {
      throw new RegistryError("conflict", `设备 ${hostId} 当前状态为 ${device.state}，不能批准`);
    }
    device.state = "approved";
    device.approvedAt = this.now();
    this._audit("approve", hostId, operator);
    return { ...device };
  }

  // 证书轮换：只允许已批准设备绑定新指纹，旧指纹立即失效；撤销后的设备拒绝轮换。
  rotateCertificate(hostId, { fingerprint, operator }) {
    const device = this._get(hostId);
    if (device.state !== "approved") {
      throw new RegistryError("conflict", `设备 ${hostId} 状态为 ${device.state}，不能轮换证书`);
    }
    if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint)) {
      throw new RegistryError("invalid_input", "fingerprint 必须是 64 位小写十六进制");
    }
    const owner = this.findByFingerprint(fingerprint);
    if (owner && owner.hostId !== hostId) {
      throw new RegistryError("conflict", "证书指纹已绑定其他设备");
    }
    device.certificateFingerprint = fingerprint;
    device.certRotatedAt = this.now();
    this._audit("rotate-certificate", hostId, operator, fingerprint);
    return { ...device };
  }

  findByFingerprint(fingerprint) {
    if (typeof fingerprint !== "string") return null;
    for (const device of this.devices.values()) {
      if (device.certificateFingerprint === fingerprint) return { ...device };
    }
    return null;
  }

  revoke(hostId, { operator, reason }) {
    const device = this._get(hostId);
    if (device.state !== "approved") {
      throw new RegistryError("conflict", `设备 ${hostId} 当前状态为 ${device.state}，不能撤销`);
    }
    device.state = "revoked";
    device.revokedAt = this.now();
    device.revokeReason = reason ?? null;
    this._audit("revoke", hostId, operator, reason ?? null);
    return { ...device };
  }

  get(hostId) {
    const device = this.devices.get(hostId);
    return device ? { ...device } : null;
  }

  list() {
    return [...this.devices.values()].map((device) => ({ ...device }));
  }

  assertApproved(hostId) {
    const device = this._get(hostId);
    if (device.state !== "approved") {
      throw new RegistryError("forbidden", `设备 ${hostId} 未批准或已撤销`);
    }
    return { ...device };
  }

  _get(hostId) {
    const device = this.devices.get(hostId);
    if (!device) throw new RegistryError("not_found", `设备 ${hostId} 不存在`);
    return device;
  }

  _audit(action, hostId, actor, detail = null) {
    this.audit.push({ action, hostId, actor: actor ?? null, detail, at: this.now() });
  }
}
