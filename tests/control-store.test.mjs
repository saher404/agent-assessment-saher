import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ControlStore } from "../server/control-store.mjs";

function withStore(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), "control-store-"));
  const file = path.join(directory, "control.db");
  try {
    fn(file, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("设备与审计跨重启保留，且审计不重复", () => {
  withStore((file) => {
    const first = new ControlStore({ path: file });
    first.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0", requestedBy: "ops" });
    first.approveDevice("lab-a", { operator: "oncall-a" });
    first.close();

    const second = new ControlStore({ path: file });
    assert.equal(second.getDevice("lab-a").state, "approved");
    assert.equal(second.getDevice("lab-a").platform, "ubuntu");
    assert.deepEqual(
      second.listAudit().map((row) => row.action),
      ["request", "approve"]
    );
    second.revokeDevice("lab-a", { operator: "oncall-b", reason: "退役" });
    assert.equal(second.listAudit().length, 3, "重启后追加动作不应重复旧记录");
    second.close();

    const third = new ControlStore({ path: file });
    assert.equal(third.getDevice("lab-a").state, "revoked");
    assert.equal(third.getDevice("lab-a").revokeReason, "退役");
    assert.throws(() => third.assertApproved("lab-a"), (error) => error.kind === "forbidden");
    third.close();
  });
});

test("任务进度与幂等键跨重启保留", () => {
  withStore((file) => {
    const first = new ControlStore({ path: file, idFactory: () => "fixed-1" });
    const created = first.createTask({
      workflow: "baseline",
      hostIds: ["lab-a"],
      policyVersion: "policy-v1",
      requestedBy: "ops",
      clientRequestId: "req-1",
    });
    assert.equal(created.duplicate, false);
    const claimed = first.claimTask({ hostId: "lab-a" });
    assert.equal(claimed.task.status, "dispatched");
    first.close();

    const second = new ControlStore({ path: file });
    assert.equal(second.getTask(created.task.taskId).hosts["lab-a"].status, "dispatched");
    const duplicate = second.createTask({
      workflow: "baseline",
      hostIds: ["lab-a"],
      policyVersion: "policy-v1",
      clientRequestId: "req-1",
    });
    assert.equal(duplicate.duplicate, true, "重启后幂等键仍生效");
    assert.equal(duplicate.task.taskId, created.task.taskId);

    second.startTask({ taskId: created.task.taskId, hostId: "lab-a" });
    const done = second.reportTask({
      taskId: created.task.taskId,
      hostId: "lab-a",
      status: "succeeded",
      resultRef: "reports/a",
    });
    assert.equal(done.status, "succeeded");
    second.close();

    const third = new ControlStore({ path: file });
    assert.equal(third.getTask(created.task.taskId).status, "succeeded");
    assert.equal(third.listTasks({ hostId: "lab-a" }).length, 1);
    assert.equal(third.listTasks({ hostId: "lab-b" }).length, 0);
    third.close();
  });
});

test("租约超时状态持久化", () => {
  withStore((file) => {
    let now = "2026-12-11T00:00:00Z";
    const first = new ControlStore({ path: file, now: () => now });
    const { task } = first.createTask({ workflow: "alert", hostIds: ["lab-a"], policyVersion: "p" });
    first.claimTask({ hostId: "lab-a", leaseMs: 1000 });
    first.close();

    now = "2026-12-11T00:00:05Z";
    const second = new ControlStore({ path: file, now: () => now });
    const changed = second.expire();
    assert.deepEqual(changed, [{ taskId: task.taskId, hostId: "lab-a" }]);
    assert.equal(second.getTask(task.taskId).status, "timed_out");
    second.close();

    const third = new ControlStore({ path: file, now: () => now });
    assert.equal(third.getTask(task.taskId).status, "timed_out");
    third.close();
  });
});
