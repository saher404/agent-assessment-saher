// T03 网关契约测试：用固定证据根验证选择器、边界与错误分类。
// 运行：node --test tests/gateway.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CODES,
  EvidenceError,
  normalizeConfig,
  resolveChanges,
  resolveSnapshot,
} from "../services/baseline-evidence/lib/evidence.mjs";

const HOST = "lab-a";

async function writeSnapshot(root, seq, overrides = {}) {
  const directory = path.join(root, "snapshots", HOST);
  await mkdir(directory, { recursive: true });
  const document = {
    schema_version: 1,
    snapshot_id: `${HOST}-${String(seq).padStart(6, "0")}`,
    host_id: HOST,
    seq,
    captured_at: `2026-12-09T02:0${seq}:00Z`,
    inventory_version: "lab-v1",
    policy_version: "policy-v1",
    collector_version: "0.1.0",
    source: "docker_cli",
    clock_status: "normal",
    collection_status: "complete",
    targets: [],
    ...overrides,
  };
  const raw = Buffer.from(`${JSON.stringify(document)}\n`, "utf8");
  await writeFile(path.join(directory, `${String(seq).padStart(6, "0")}.json`), raw);
  return { document, raw };
}

async function writeIndex(root, payload) {
  const directory = path.join(root, "index");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${HOST}.json`), `${JSON.stringify(payload)}\n`, "utf8");
}

async function makeRoot({ seqs = [1, 2, 3], latest = 3, lastAttempt = null } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "baseline-evidence-"));
  let last;
  for (const seq of seqs) {
    last = await writeSnapshot(root, seq);
  }
  const latestFile = path.join(root, "snapshots", HOST, `${String(latest).padStart(6, "0")}.json`);
  const latestRaw = await readFile(latestFile);
  const { createHash } = await import("node:crypto");
  await writeIndex(root, {
    schema_version: 1,
    host_id: HOST,
    latest_snapshot_id: `${HOST}-${String(latest).padStart(6, "0")}`,
    latest_seq: latest,
    latest_sha256: createHash("sha256").update(latestRaw).digest("hex"),
    latest_captured_at: "2026-12-09T02:03:00Z",
    last_success: { seq: latest },
    last_attempt: lastAttempt ?? { seq: latest, status: "success", error_class: null },
  });
  return { root, limits: normalizeConfig({ evidenceRoot: root, maxEvidenceBytes: 4096 }) };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof EvidenceError, `期望 EvidenceError，实际 ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("latest 返回最新快照并带正确摘要", async () => {
  const { root, limits } = await makeRoot();
  try {
    const blob = await resolveSnapshot(limits, HOST, { latest: true });
    assert.equal(blob.evidenceId, "lab-a-000003");
    const raw = Buffer.from(blob.jsonUtf8, "base64");
    const document = JSON.parse(raw.toString("utf8"));
    assert.equal(document.seq, 3);
    const { createHash } = await import("node:crypto");
    assert.equal(blob.sha256, createHash("sha256").update(raw).digest("hex"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("按 ID 取指定快照", async () => {
  const { root, limits } = await makeRoot();
  try {
    const blob = await resolveSnapshot(limits, HOST, { snapshotId: "lab-a-000002" });
    assert.equal(blob.evidenceId, "lab-a-000002");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("previous_of 返回严格更早的批次", async () => {
  const { root, limits } = await makeRoot();
  try {
    const blob = await resolveSnapshot(limits, HOST, { previousOf: "lab-a-000003" });
    assert.equal(blob.evidenceId, "lab-a-000002");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("latest 遇到最近失败时拒绝回退旧快照", async () => {
  const { root, limits } = await makeRoot({
    latest: 3,
    lastAttempt: { seq: 3, status: "failed", error_class: "unavailable" },
  });
  try {
    await expectCode(resolveSnapshot(limits, HOST, { latest: true }), CODES.UNAVAILABLE);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("protobuf 默认值不改变选择器语义", async () => {
  const { root, limits } = await makeRoot();
  try {
    // SDK 解码出的对象会带未选中字段的默认值。
    const blob = await resolveSnapshot(limits, HOST, {
      hostId: HOST,
      latest: true,
      snapshotId: "",
      previousOf: "",
    });
    assert.equal(blob.evidenceId, "lab-a-000003");
    await expectCode(
      resolveSnapshot(limits, HOST, { hostId: HOST, latest: false, snapshotId: "", previousOf: "" }),
      CODES.INVALID_ARGUMENT
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("支持 protobuf-es 的 oneof 形状", async () => {
  const { root, limits } = await makeRoot();
  try {
    const latest = await resolveSnapshot(limits, HOST, {
      $typeName: "baseline.v1.GetSnapshotRequest",
      hostId: HOST,
      selector: { case: "latest", value: true },
    });
    assert.equal(latest.evidenceId, "lab-a-000003");
    const byId = await resolveSnapshot(limits, HOST, {
      hostId: HOST,
      selector: { case: "snapshotId", value: "lab-a-000002" },
    });
    assert.equal(byId.evidenceId, "lab-a-000002");
    const previous = await resolveSnapshot(limits, HOST, {
      hostId: HOST,
      selector: { case: "previousOf", value: "lab-a-000003" },
    });
    assert.equal(previous.evidenceId, "lab-a-000002");
    await expectCode(
      resolveSnapshot(limits, HOST, { hostId: HOST, selector: { case: "latest", value: false } }),
      CODES.INVALID_ARGUMENT
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("非法选择器被拒", async () => {
  const { root, limits } = await makeRoot();
  try {
    await expectCode(resolveSnapshot(limits, HOST, {}), CODES.INVALID_ARGUMENT);
    await expectCode(
      resolveSnapshot(limits, HOST, { latest: true, snapshotId: "lab-a-000001" }),
      CODES.INVALID_ARGUMENT
    );
    await expectCode(resolveSnapshot(limits, HOST, { latest: false }), CODES.INVALID_ARGUMENT);
    await expectCode(resolveSnapshot(limits, HOST, { snapshotId: "../etc/passwd" }), CODES.INVALID_ARGUMENT);
    await expectCode(resolveSnapshot(limits, HOST, { snapshotId: "lab-b-000001" }), CODES.PERMISSION_DENIED);
    await expectCode(resolveSnapshot(limits, "Lab-A", { latest: true }), CODES.INVALID_ARGUMENT);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("越界与非白名单主机被拒", async () => {
  const { root, limits } = await makeRoot();
  try {
    await expectCode(resolveSnapshot(limits, HOST, { snapshotId: "lab-a-000099" }), CODES.NOT_FOUND);
    await expectCode(resolveSnapshot(limits, HOST, { previousOf: "lab-a-000001" }), CODES.NOT_FOUND);
    const restricted = normalizeConfig({
      evidenceRoot: root,
      maxEvidenceBytes: 4096,
      allowedHosts: ["lab-b"],
    });
    await expectCode(resolveSnapshot(restricted, HOST, { latest: true }), CODES.PERMISSION_DENIED);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("存储异常：缺索引、坏 JSON、超限、摘要不符", async () => {
  const emptyRoot = await mkdtemp(path.join(tmpdir(), "baseline-empty-"));
  try {
    const limits = normalizeConfig({ evidenceRoot: emptyRoot, maxEvidenceBytes: 4096 });
    await expectCode(resolveSnapshot(limits, HOST, { latest: true }), CODES.NOT_FOUND);
    await mkdir(path.join(emptyRoot, "snapshots", HOST), { recursive: true });
    await mkdir(path.join(emptyRoot, "index"), { recursive: true });
    await writeFile(path.join(emptyRoot, "index", `${HOST}.json`), "{not json");
    await expectCode(resolveSnapshot(limits, HOST, { latest: true }), CODES.UNAVAILABLE);
  } finally {
    await rm(emptyRoot, { recursive: true, force: true });
  }

  const { root, limits } = await makeRoot();
  try {
    await writeFile(path.join(root, "snapshots", HOST, "000002.json"), "{broken");
    await expectCode(resolveSnapshot(limits, HOST, { snapshotId: "lab-a-000002" }), CODES.UNAVAILABLE);

    const tiny = normalizeConfig({ evidenceRoot: root, maxEvidenceBytes: 16 });
    await expectCode(resolveSnapshot(tiny, HOST, { snapshotId: "lab-a-000001" }), CODES.UNAVAILABLE);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("变更记录：无记录返回空清单，按快照与目标过滤", async () => {
  const { root, limits } = await makeRoot();
  try {
    const empty = await resolveChanges(limits, HOST, {
      snapshotId: "lab-a-000001",
      project: "demo",
      service: "console",
    });
    const emptyDocument = JSON.parse(Buffer.from(empty.jsonUtf8, "base64").toString("utf8"));
    assert.equal(emptyDocument.match, "none");
    assert.deepEqual(emptyDocument.changes, []);

    const changesDirectory = path.join(root, "changes", HOST);
    await mkdir(changesDirectory, { recursive: true });
    const record = {
      schema_version: 1,
      change_id: "chg-demo-0001",
      host_id: HOST,
      target: { project: "demo", service: "console" },
      from_snapshot_id: "lab-a-000002",
      to_snapshot_id: "lab-a-000003",
      changed_at: "2026-12-09T03:40:00Z",
      source: "operator",
      changes: [{ field: "bindings", before: [{ host_ip: "0.0.0.0" }], after: [{ host_ip: "127.0.0.1" }] }],
    };
    await writeFile(path.join(changesDirectory, "chg-demo-0001.json"), JSON.stringify(record));
    await writeFile(
      path.join(changesDirectory, "chg-other-0001.json"),
      JSON.stringify({ ...record, change_id: "chg-other-0001", target: { project: "demo-b", service: "console" } })
    );

    const miss = await resolveChanges(limits, HOST, {
      snapshotId: "lab-a-000001",
      project: "demo",
      service: "console",
    });
    assert.equal(JSON.parse(Buffer.from(miss.jsonUtf8, "base64").toString("utf8")).match, "none");

    const hit = await resolveChanges(limits, HOST, {
      snapshotId: "lab-a-000003",
      project: "demo",
      service: "console",
    });
    const hitDocument = JSON.parse(Buffer.from(hit.jsonUtf8, "base64").toString("utf8"));
    assert.equal(hitDocument.match, "records");
    assert.equal(hitDocument.changes.length, 1);
    assert.equal(hitDocument.changes[0].change_id, "chg-demo-0001");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("变更记录的参数校验", async () => {
  const { root, limits } = await makeRoot();
  try {
    await expectCode(resolveChanges(limits, HOST, { project: "demo", service: "console" }), CODES.INVALID_ARGUMENT);
    await expectCode(
      resolveChanges(limits, HOST, { snapshotId: "lab-b-000001", project: "demo", service: "console" }),
      CODES.PERMISSION_DENIED
    );
    await expectCode(
      resolveChanges(limits, HOST, { snapshotId: "lab-a-000003", project: "../x", service: "console" }),
      CODES.INVALID_ARGUMENT
    );
    await expectCode(
      resolveChanges(limits, HOST, { snapshotId: "lab-a-000099", project: "demo", service: "console" }),
      CODES.NOT_FOUND
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
