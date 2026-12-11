// 统一任务模型（Stage 1）：一次任务可含多台已授权主机，逐主机记录状态与错误。
// 状态推进由控制面裁决；目标 Agent 只能认领绑定自己 hostId 的任务并上报结果。
import { randomUUID } from "node:crypto";

export const WORKFLOWS = ["alert", "baseline", "host-triage"];
export const HOST_STATUS = [
  "queued",
  "dispatched",
  "running",
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
];
export const TASK_STATUS = [
  "queued",
  "dispatched",
  "running",
  "partial",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
];

const TERMINAL_HOST = new Set(["succeeded", "failed", "timed_out", "cancelled"]);

export class TaskError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "TaskError";
    this.kind = kind;
  }
}

export class TaskStore {
  constructor({ now = () => new Date().toISOString(), idFactory = () => randomUUID() } = {}) {
    this.now = now;
    this.idFactory = idFactory;
    this.tasks = new Map();
    this.byClientRequest = new Map();
  }

  create({ workflow, hostIds, scope = {}, policyVersion, requestedBy, budget = {}, clientRequestId = null }) {
    if (!WORKFLOWS.includes(workflow)) throw new TaskError("invalid_input", `未知工作流 ${workflow}`);
    if (!Array.isArray(hostIds) || hostIds.length === 0) {
      throw new TaskError("invalid_input", "至少需要一台主机");
    }
    const unique = [...new Set(hostIds)];
    for (const hostId of unique) {
      if (typeof hostId !== "string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(hostId)) {
        throw new TaskError("invalid_input", `hostId 不合法: ${hostId}`);
      }
    }
    if (unique.length !== hostIds.length) throw new TaskError("invalid_input", "目标主机重复");
    if (typeof policyVersion !== "string" || policyVersion.length === 0) {
      throw new TaskError("invalid_input", "缺少 policyVersion");
    }
    if (clientRequestId) {
      const existing = this.byClientRequest.get(clientRequestId);
      if (existing) return { task: this.get(existing), duplicate: true };
    }
    const now = this.now();
    const task = {
      taskId: `task-${this.idFactory()}`,
      workflow,
      hostIds: unique,
      scope,
      policyVersion,
      requestedBy: requestedBy ?? null,
      budget,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      hosts: Object.fromEntries(
        unique.map((hostId) => [
          hostId,
          {
            status: "queued",
            claimedAt: null,
            leaseUntil: null,
            finishedAt: null,
            errorClass: null,
            resultRef: null,
            result: null,
          },
        ])
      ),
    };
    this.tasks.set(task.taskId, task);
    if (clientRequestId) this.byClientRequest.set(clientRequestId, task.taskId);
    return { task: this.get(task.taskId), duplicate: false };
  }

  claim({ hostId, leaseMs = 120000 }) {
    for (const task of this.tasks.values()) {
      const host = task.hosts[hostId];
      if (host && host.status === "queued") {
        const now = this.now();
        host.status = "dispatched";
        host.claimedAt = now;
        host.leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString();
        task.updatedAt = now;
        this._recompute(task);
        return { task: this.get(task.taskId), host: { ...host } };
      }
    }
    throw new TaskError("not_found", "该主机没有待执行任务");
  }

  start({ taskId, hostId }) {
    const task = this._get(taskId);
    const host = this._host(task, hostId);
    if (host.status !== "dispatched") {
      throw new TaskError("conflict", `主机状态 ${host.status} 不能开始执行`);
    }
    host.status = "running";
    task.updatedAt = this.now();
    this._recompute(task);
    return this.get(taskId);
  }

  report({ taskId, hostId, status, errorClass = null, resultRef = null, result = null }) {
    if (!["succeeded", "failed", "timed_out"].includes(status)) {
      throw new TaskError("invalid_input", `不支持的上报状态 ${status}`);
    }
    const task = this._get(taskId);
    const host = this._host(task, hostId);
    if (!["dispatched", "running"].includes(host.status)) {
      throw new TaskError("conflict", `主机状态 ${host.status} 不能上报结果`);
    }
    host.status = status;
    host.errorClass = errorClass;
    host.resultRef = resultRef;
    host.result = result;
    host.finishedAt = this.now();
    host.leaseUntil = null;
    task.updatedAt = host.finishedAt;
    this._recompute(task);
    return this.get(taskId);
  }

  cancel({ taskId, actor }) {
    const task = this._get(taskId);
    if (["succeeded", "failed", "partial", "cancelled", "timed_out"].includes(task.status)) {
      throw new TaskError("conflict", `任务已结束（${task.status}）`);
    }
    for (const host of Object.values(task.hosts)) {
      if (!TERMINAL_HOST.has(host.status)) host.status = "cancelled";
    }
    task.status = "cancelled";
    task.updatedAt = this.now();
    task.cancelledBy = actor ?? null;
    return this.get(taskId);
  }

  // 租约到期仍未上报的主机记为 timed_out；仅影响 dispatched/running。
  expire(nowIso = this.now()) {
    const now = Date.parse(nowIso);
    const changed = [];
    for (const task of this.tasks.values()) {
      let touched = false;
      for (const [hostId, host] of Object.entries(task.hosts)) {
        if (["dispatched", "running"].includes(host.status) && host.leaseUntil && Date.parse(host.leaseUntil) <= now) {
          host.status = "timed_out";
          host.finishedAt = nowIso;
          host.leaseUntil = null;
          touched = true;
          changed.push({ taskId: task.taskId, hostId });
        }
      }
      if (touched) {
        task.updatedAt = nowIso;
        this._recompute(task);
      }
    }
    return changed;
  }

  attachTriageAnalysis({ taskId, hostId, analysis }) {
    const task = this._get(taskId);
    const host = this._host(task, hostId);
    if (host.status !== "succeeded") throw new TaskError("conflict", "只有成功任务可保存研判");
    host.triageAnalysis = analysis;
    task.updatedAt = this.now();
    return this.get(taskId);
  }

  attachAdvisory({ taskId, hostId, advisory }) {
    const task = this._get(taskId);
    const host = this._host(task, hostId);
    if (host.status !== "succeeded") {
      throw new TaskError("conflict", `主机状态为 ${host.status}，只有成功任务可保存研判`);
    }
    if (!advisory || typeof advisory !== "object") throw new TaskError("invalid_input", "研判结果必须是对象");
    host.modelAdvisory = advisory;
    task.updatedAt = this.now();
    return this.get(taskId);
  }

  get(taskId) {
    const task = this.tasks.get(taskId);
    return task ? structuredClone(task) : null;
  }

  list({ hostId } = {}) {
    return [...this.tasks.values()]
      .filter((task) => !hostId || task.hosts[hostId])
      .map((task) => structuredClone(task));
  }

  _get(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskError("not_found", `任务 ${taskId} 不存在`);
    return task;
  }

  _host(task, hostId) {
    const host = task.hosts[hostId];
    if (!host) throw new TaskError("forbidden", `任务不包含主机 ${hostId}`);
    return host;
  }

  _recompute(task) {
    if (task.status === "cancelled") return;
    const statuses = Object.values(task.hosts).map((host) => host.status);
    const terminal = statuses.filter((status) => TERMINAL_HOST.has(status));
    if (statuses.some((status) => status === "running")) {
      task.status = "running";
    } else if (statuses.some((status) => status === "dispatched")) {
      task.status = "dispatched";
    } else if (statuses.some((status) => status === "queued")) {
      task.status = "queued";
    } else if (terminal.length === statuses.length) {
      if (statuses.every((status) => status === "succeeded")) {
        task.status = "succeeded";
      } else if (statuses.some((status) => status === "succeeded")) {
        task.status = "partial";
      } else if (statuses.some((status) => status === "failed")) {
        task.status = "failed";
      } else {
        task.status = "timed_out";
      }
    }
  }
}
