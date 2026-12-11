import assert from "node:assert/strict";
import test from "node:test";

import { AuthError, TokenDirectory, deviceIdentity } from "../server/auth.mjs";
import { EnvelopeError, NonceCache, createEnvelope, verifyEnvelope } from "../server/envelope.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { DeviceRegistry, RegistryError } from "../server/registry.mjs";
import { TaskError, TaskStore } from "../server/tasks.mjs";

const SECRET = "s".repeat(40);

function clock(start = "2026-12-11T00:00:00Z") {
  let value = Date.parse(start);
  return {
    now: () => new Date(value).toISOString(),
    advance: (ms) => {
      value += ms;
    },
  };
}

test("设备注册只能进入 pending，批准前不可用", () => {
  const registry = new DeviceRegistry();
  const device = registry.request({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0", requestedBy: "ops" });
  assert.equal(device.state, "pending");
  assert.throws(() => registry.assertApproved("lab-a"), (error) => error.kind === "forbidden");
  registry.approve("lab-a", { operator: "oncall-a" });
  assert.equal(registry.get("lab-a").state, "approved");
  assert.throws(() => registry.request({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" }), (error) => error.kind === "conflict");
});

test("设备平台白名单与撤销后拒绝", () => {
  const registry = new DeviceRegistry();
  assert.throws(() => registry.request({ hostId: "lab-a", platform: "windows", agentVersion: "1" }), (error) => error.kind === "invalid_input");
  registry.request({ hostId: "lab-a", platform: "centos", agentVersion: "1" });
  registry.approve("lab-a", { operator: "oncall-a" });
  registry.revoke("lab-a", { operator: "oncall-b", reason: "退役" });
  assert.throws(() => registry.assertApproved("lab-a"), (error) => error.kind === "forbidden");
  assert.throws(() => registry.approve("lab-a", { operator: "oncall-a" }), (error) => error.kind === "conflict");
  assert.deepEqual(
    registry.audit.map((item) => item.action),
    ["request", "approve", "revoke"]
  );
});

test("任务凭据绑定主机、workflow 与有效期", () => {
  const now = Date.parse("2026-12-11T00:00:00Z");
  const { token } = createEnvelope({
    secret: SECRET,
    taskId: "task-1",
    hostId: "lab-a",
    workflow: "baseline",
    policyVersion: "policy-v1",
    scope: { windowMinutes: 60 },
    now,
  });
  const payload = verifyEnvelope({ secret: SECRET, token, expectedHostId: "lab-a", now: now + 1000 });
  assert.equal(payload.workflow, "baseline");
  assert.equal(payload.policyVersion, "policy-v1");
  assert.throws(
    () => verifyEnvelope({ secret: SECRET, token, expectedHostId: "lab-b", now: now + 1000 }),
    (error) => error instanceof EnvelopeError && error.kind === "forbidden"
  );
  assert.throws(
    () => verifyEnvelope({ secret: SECRET, token, expectedHostId: "lab-a", now: now + 6 * 60 * 1000 }),
    (error) => error.kind === "forbidden"
  );
  assert.throws(
    () => verifyEnvelope({ secret: "x".repeat(40), token, expectedHostId: "lab-a", now }),
    (error) => error.kind === "forbidden"
  );
});

test("任务凭据 nonce 不能重放", () => {
  const now = Date.parse("2026-12-11T00:00:00Z");
  const { token } = createEnvelope({ secret: SECRET, taskId: "t", hostId: "lab-a", workflow: "alert", policyVersion: "p", now });
  const cache = new NonceCache({ now: () => now });
  const payload = verifyEnvelope({ secret: SECRET, token, expectedHostId: "lab-a", now });
  cache.consume(payload);
  assert.throws(() => cache.consume(payload), (error) => error.kind === "forbidden");
});

test("RBAC：viewer 不能创建任务，操作员受主机范围限制", () => {
  const directory = new TokenDirectory([
    { token: "operator-token-0001", role: "operator", hosts: ["lab-a"] },
    { token: "viewer-token-000001", role: "viewer" },
  ]);
  const operator = directory.identify("operator-token-0001");
  directory.authorize(operator, "task:create", ["lab-a"]);
  assert.throws(() => directory.authorize(operator, "task:create", ["lab-b"]), (error) => error.kind === "forbidden");

  const viewer = directory.identify("viewer-token-000001");
  assert.throws(() => directory.authorize(viewer, "task:create", ["lab-a"]), (error) => error.kind === "forbidden");
  assert.throws(() => directory.identify("bad"), (error) => error.kind === "unauthenticated");

  const agent = deviceIdentity({ hostId: "lab-a", state: "approved" });
  directory.authorize(agent, "task:claim", ["lab-a"]);
  assert.throws(() => directory.authorize(agent, "task:create", ["lab-a"]), (error) => error instanceof AuthError);
  assert.throws(() => deviceIdentity({ hostId: "lab-a", state: "revoked" }), (error) => error.kind === "forbidden");
});

test("任务状态机：逐主机推进、部分成功与幂等创建", () => {
  const time = clock();
  let seq = 0;
  const store = new TaskStore({ now: time.now, idFactory: () => `id-${++seq}` });
  const created = store.create({
    workflow: "baseline",
    hostIds: ["lab-a", "lab-b"],
    policyVersion: "policy-v1",
    requestedBy: "ops",
    clientRequestId: "req-1",
  });
  assert.equal(created.task.status, "queued");
  const duplicate = store.create({
    workflow: "baseline",
    hostIds: ["lab-a", "lab-b"],
    policyVersion: "policy-v1",
    clientRequestId: "req-1",
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.task.taskId, created.task.taskId);

  const claimA = store.claim({ hostId: "lab-a" });
  assert.equal(claimA.task.status, "dispatched");
  assert.throws(() => store.claim({ hostId: "lab-a" }), (error) => error.kind === "not_found");

  store.start({ taskId: created.task.taskId, hostId: "lab-a" });
  store.report({ taskId: created.task.taskId, hostId: "lab-a", status: "succeeded", resultRef: "reports/a" });
  const claimB = store.claim({ hostId: "lab-b" });
  store.report({ taskId: claimB.task.taskId, hostId: "lab-b", status: "failed", errorClass: "gateway_unavailable" });
  const final = store.get(created.task.taskId);
  assert.equal(final.status, "partial");
  assert.equal(final.hosts["lab-a"].status, "succeeded");
  assert.equal(final.hosts["lab-b"].errorClass, "gateway_unavailable");
});

test("任务取消、租约超时与非法上报", () => {
  const time = clock();
  let seq = 0;
  const store = new TaskStore({ now: time.now, idFactory: () => `id-${++seq}` });
  const { task } = store.create({ workflow: "host-triage", hostIds: ["lab-a"], policyVersion: "p" });
  store.claim({ hostId: "lab-a", leaseMs: 1000 });
  time.advance(2000);
  assert.deepEqual(store.expire(), [{ taskId: task.taskId, hostId: "lab-a" }]);
  assert.equal(store.get(task.taskId).status, "timed_out");
  assert.throws(() => store.report({ taskId: task.taskId, hostId: "lab-a", status: "succeeded" }), (error) => error.kind === "conflict");

  const second = store.create({ workflow: "alert", hostIds: ["lab-a"], policyVersion: "p" }).task;
  const cancelled = store.cancel({ taskId: second.taskId, actor: "oncall-a" });
  assert.equal(cancelled.status, "cancelled");
  assert.throws(() => store.cancel({ taskId: second.taskId, actor: "oncall-a" }), (error) => error.kind === "conflict");
  assert.throws(() => store.create({ workflow: "unknown", hostIds: ["lab-a"], policyVersion: "p" }), (error) => error instanceof TaskError);
});


test("心跳只对已批准设备生效，且可持久化", async () => {
  const store = new ControlStore();
  try {
    store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" });
    assert.throws(() => store.touchDevice("lab-a"), (error) => error.kind === "forbidden");
    store.approveDevice("lab-a", { operator: "ops" });
    const touched = store.touchDevice("lab-a", { at: "2026-12-12T00:00:00Z" });
    assert.equal(touched.lastSeenAt, "2026-12-12T00:00:00Z");
  } finally {
    store.close();
  }
});
