// 控制面持久化（Stage 1）：设备、任务与审计落 SQLite，重启后可继续使用。
// 复用已测试的 DeviceRegistry/TaskStore 内存模型；每次变更在一个事务内整体快照。
// 局限：单进程写入（SQLite BEGIN IMMEDIATE 串行化），多实例部署需改为行级 CRUD 与外部协调。
import { DatabaseSync } from "node:sqlite";

import { DeviceRegistry } from "./registry.mjs";
import { TaskStore } from "./tasks.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS devices (
  host_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  client_request_id TEXT,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  host_id TEXT,
  actor TEXT,
  detail TEXT
);
`;

function parseJson(text) {
  return JSON.parse(text);
}

export class ControlStore {
  constructor({ path = ":memory:", now = () => new Date().toISOString(), idFactory } = {}) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA journal_mode = WAL");
    } catch {
      // :memory: 数据库不接受 WAL，属正常情况。
    }
    this.db.exec(SCHEMA);
    this.registry = new DeviceRegistry({ now });
    this.tasks = new TaskStore({ now, idFactory });
    this._load();
  }

  close() {
    this.db.close();
  }

  // ---- 设备 ----
  requestDevice(input) {
    const device = this.registry.request(input);
    this._saveDevices();
    return device;
  }

  approveDevice(hostId, { operator }) {
    const device = this.registry.approve(hostId, { operator });
    this._saveDevices();
    return device;
  }

  revokeDevice(hostId, options) {
    const device = this.registry.revoke(hostId, options);
    this._saveDevices();
    return device;
  }

  getDevice(hostId) {
    return this.registry.get(hostId);
  }

  assertApproved(hostId) {
    return this.registry.assertApproved(hostId);
  }

  // ---- 任务 ----
  createTask(input) {
    const result = this.tasks.create(input);
    if (!result.duplicate) this._saveTasks(input.clientRequestId ?? null);
    return result;
  }

  touchDevice(hostId, options = {}) {
    const device = this.registry.touch(hostId, options);
    this._saveDevices();
    return device;
  }

  claimTask(input) {
    const result = this.tasks.claim(input);
    this._saveTasks();
    return result;
  }

  startTask(input) {
    const task = this.tasks.start(input);
    this._saveTasks();
    return task;
  }

  reportTask(input) {
    const task = this.tasks.report(input);
    this._saveTasks();
    return task;
  }

  saveTriageAnalysis({ taskId, hostId, analysis, actor, call = {} }) {
    const task = this.tasks.attachTriageAnalysis({ taskId, hostId, analysis });
    this.registry.audit.push({
      at: this.registry.now(),
      action: "triage_model_review",
      hostId,
      actor: actor ?? null,
      detail: JSON.stringify(call),
    });
    this._saveTasks();
    this._appendAudit();
    return task;
  }

  saveAdvisory({ taskId, hostId, advisory, actor, detail = {} }) {
    const task = this.tasks.attachAdvisory({ taskId, hostId, advisory });
    this.registry.audit.push({
      at: this.registry.now(),
      action: "model_review",
      hostId,
      actor: actor ?? null,
      detail: JSON.stringify(detail),
    });
    this._saveTasks();
    this._appendAudit();
    return task;
  }

  cancelTask(input) {
    const task = this.tasks.cancel(input);
    this._saveTasks();
    return task;
  }

  expire(nowIso) {
    const changed = this.tasks.expire(nowIso);
    if (changed.length > 0) this._saveTasks();
    return changed;
  }

  getTask(taskId) {
    return this.tasks.get(taskId);
  }

  listTasks(filter) {
    return this.tasks.list(filter);
  }

  listAudit() {
    return this.db.prepare("SELECT at, action, host_id, actor, detail FROM audit ORDER BY seq").all();
  }

  // ---- 内部 ----
  _load() {
    for (const row of this.db.prepare("SELECT payload FROM devices").all()) {
      const device = parseJson(row.payload);
      this.registry.devices.set(device.hostId, device);
    }
    for (const row of this.db.prepare("SELECT task_id, client_request_id, payload FROM tasks").all()) {
      const task = parseJson(row.payload);
      this.tasks.tasks.set(task.taskId, task);
      if (row.client_request_id) this.tasks.byClientRequest.set(row.client_request_id, task.taskId);
    }
  }

  _saveDevices() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const upsert = this.db.prepare(
        "INSERT INTO devices (host_id, payload) VALUES (?, ?) ON CONFLICT(host_id) DO UPDATE SET payload = excluded.payload"
      );
      for (const device of this.registry.list()) {
        upsert.run(device.hostId, JSON.stringify(device));
      }
      this._appendAudit();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  _saveTasks(clientRequestId = null) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const upsert = this.db.prepare(
        "INSERT INTO tasks (task_id, client_request_id, payload) VALUES (?, ?, ?) " +
          "ON CONFLICT(task_id) DO UPDATE SET client_request_id = COALESCE(tasks.client_request_id, excluded.client_request_id), payload = excluded.payload"
      );
      for (const task of this.tasks.list()) {
        upsert.run(task.taskId, clientRequestId, JSON.stringify(task));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // 审计只追加一次：插入后清空进程内缓冲，重启不会重复写入历史动作。
  _appendAudit() {
    const pending = this.registry.audit;
    if (pending.length === 0) return;
    const insert = this.db.prepare(
      "INSERT INTO audit (at, action, host_id, actor, detail) VALUES (?, ?, ?, ?, ?)"
    );
    for (const entry of pending) {
      insert.run(entry.at, entry.action, entry.hostId, entry.actor, entry.detail);
    }
    this.registry.audit = [];
  }
}
