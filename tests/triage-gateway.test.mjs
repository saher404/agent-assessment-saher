// IR-T2 只读案件服务：清单游标、固定修订/证据组、跨主机与摘要冲突。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODES,
  TriageError,
  getCaseEvidence,
  listCases,
  normalizeConfig,
} from "../services/host-evidence/lib/triage.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAMPLE = path.join(ROOT, "samples", "triage");
const LIMITS = normalizeConfig({ triageRoot: SAMPLE, hostId: "lab-a", maxPageSize: 100 });
const CASE = "IR-LAB-AUTH-0001";

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof TriageError, `应为 TriageError，实际 ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

// Windows + 中文路径下 cpSync 会崩溃（0xC0000409），改用逐文件复制。
function copyTree(source, target) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else copyFileSync(from, to);
  }
}

async function withCopy(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), "triage-svc-"));
  copyTree(SAMPLE, directory);
  try {
    return await fn(directory, (config = {}) =>
      normalizeConfig({ triageRoot: directory, hostId: "lab-a", ...config })
    );
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function seedExtraCases(directory) {
  const caseDir = path.join(directory, "cases", "lab-a", CASE);
  const base = JSON.parse(readFileSync(path.join(caseDir, "case.json"), "utf8"));
  for (const [seq, id] of [
    [2, "IR-LAB-AUTH-0002"],
    [3, "IR-LAB-AUTH-0003"],
    [4, "IR-LAB-AUTH-0004"],
  ]) {
    const document = { ...base, case_id: id, publish_seq: seq };
    const target = path.join(directory, "cases", "lab-a", id);
    mkdirSync(path.join(target, "revisions"), { recursive: true });
    writeFileSync(path.join(target, "case.json"), `${JSON.stringify(document)}\n`);
    writeFileSync(path.join(target, "revisions", "0001.json"), `${JSON.stringify(document)}\n`);
  }
}

test("ListCases：默认清单与字段", async () => {
  const page = await listCases(LIMITS, { hostId: "lab-a" });
  assert.equal(page.total, 1);
  assert.equal(page.nextCursor, "");
  assert.equal(page.cases.length, 1);
  const item = page.cases[0];
  assert.equal(item.caseId, CASE);
  assert.equal(item.revision, 1);
  assert.equal(item.status, "open");
  assert.equal(item.clueType, "ssh_login");
  assert.equal(item.publishSeq, 1);
});

test("ListCases：游标分页与 total", async () => {
  await withCopy(async (directory, limitsOf) => {
    seedExtraCases(directory);
    const limits = limitsOf();
    const first = await listCases(limits, { hostId: "lab-a", limit: 2 });
    assert.equal(first.total, 4);
    assert.deepEqual(first.cases.map((item) => item.caseId), [CASE, "IR-LAB-AUTH-0002"]);
    assert.equal(first.nextCursor, "2");

    const second = await listCases(limits, { hostId: "lab-a", limit: 2, cursor: first.nextCursor });
    assert.deepEqual(second.cases.map((item) => item.caseId), ["IR-LAB-AUTH-0003", "IR-LAB-AUTH-0004"]);
    assert.equal(second.nextCursor, "");

    const empty = await listCases(limits, { hostId: "lab-a", cursor: "4" });
    assert.equal(empty.cases.length, 0);
    assert.equal(empty.nextCursor, "");
  });
});

test("ListCases：前缀与 since 过滤", async () => {
  await withCopy(async (directory, limitsOf) => {
    seedExtraCases(directory);
    const limits = limitsOf();
    const prefixed = await listCases(limits, { hostId: "lab-a", prefix: "IR-LAB-AUTH-0002" });
    assert.deepEqual(prefixed.cases.map((item) => item.caseId), ["IR-LAB-AUTH-0002"]);
    const filtered = await listCases(limits, { hostId: "lab-a", since: "2026-12-09T18:00:01Z" });
    assert.equal(filtered.total, 0);
    const all = await listCases(limits, { hostId: "lab-a", since: "2026-12-09T18:00:00Z" });
    assert.equal(all.total, 4);
  });
});

test("ListCases：空目录是成功零行，缺 case.json 是数据不可用", async () => {
  const empty = mkdtempSync(path.join(tmpdir(), "triage-empty-"));
  try {
    const limits = normalizeConfig({ triageRoot: empty, hostId: "lab-a" });
    const page = await listCases(limits, { hostId: "lab-a" });
    assert.deepEqual(page, { cases: [], nextCursor: "", total: 0 });
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }

  await withCopy(async (directory, limitsOf) => {
    rmSync(path.join(directory, "cases", "lab-a", CASE, "case.json"));
    await expectCode(listCases(limitsOf(), { hostId: "lab-a" }), CODES.UNAVAILABLE);
  });
});

test("ListCases：非法参数与跨主机", async () => {
  await expectCode(listCases(LIMITS, {}), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "LAB-A" }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-b" }), CODES.PERMISSION_DENIED);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", limit: 101 }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", limit: -1 }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", cursor: "abc" }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", since: "2026-12-09" }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", prefix: "a/b" }), CODES.INVALID_ARGUMENT);
  await expectCode(listCases(LIMITS, { hostId: "lab-a", limit: 1.5 }), CODES.INVALID_ARGUMENT);
});

test("GetCaseEvidence：三个证据组都能固定读取", async () => {
  const caseDocument = JSON.parse(
    readFileSync(path.join(SAMPLE, "cases", "lab-a", CASE, "case.json"), "utf8")
  );
  for (const group of ["auth", "activity", "maintenance"]) {
    const result = await getCaseEvidence(LIMITS, {
      hostId: "lab-a",
      caseId: CASE,
      revision: 1,
      group,
    });
    assert.equal(result.revision, 1);
    assert.equal(result.group, group);
    assert.equal(result.evidenceId, `ev-${CASE}-1-${group}`);
    const reference = caseDocument.evidence_groups.find((item) => item.group === group);
    assert.equal(result.sha256, reference.sha256);
    const document = JSON.parse(Buffer.from(result.jsonUtf8, "base64").toString("utf8"));
    assert.equal(document.package_id, result.evidenceId);
    assert.equal(document.group, group);
    assert.equal(result.eventCount, reference.event_count);
    assert.equal(document.event_count, reference.event_count);
  }
  const auth = await getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: CASE, revision: 1, group: "auth" });
  assert.equal(auth.eventCount, 1);
});

test("GetCaseEvidence：非法选择器", async () => {
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: CASE, revision: 1, group: "other" }),
    CODES.INVALID_ARGUMENT
  );
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: CASE, revision: 1 }),
    CODES.INVALID_ARGUMENT
  );
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: CASE, revision: 0, group: "auth" }),
    CODES.INVALID_ARGUMENT
  );
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: "../../etc", revision: 1, group: "auth" }),
    CODES.INVALID_ARGUMENT
  );
});

test("GetCaseEvidence：未知案件与未知修订是 404", async () => {
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: "IR-LAB-NOPE-0001", revision: 1, group: "auth" }),
    CODES.NOT_FOUND
  );
  await expectCode(
    getCaseEvidence(LIMITS, { hostId: "lab-a", caseId: CASE, revision: 9, group: "auth" }),
    CODES.NOT_FOUND
  );
});

test("GetCaseEvidence：证据文件缺失是 404，摘要冲突是 UNAVAILABLE", async () => {
  await withCopy(async (directory, limitsOf) => {
    const file = path.join(directory, "evidence", "lab-a", CASE, "1", "auth.json");
    rmSync(file);
    await expectCode(
      getCaseEvidence(limitsOf(), { hostId: "lab-a", caseId: CASE, revision: 1, group: "auth" }),
      CODES.NOT_FOUND
    );
  });

  await withCopy(async (directory, limitsOf) => {
    const file = path.join(directory, "evidence", "lab-a", CASE, "1", "auth.json");
    writeFileSync(file, `${readFileSync(file, "utf8")} `);
    await expectCode(
      getCaseEvidence(limitsOf(), { hostId: "lab-a", caseId: CASE, revision: 1, group: "auth" }),
      CODES.UNAVAILABLE
    );
  });
});

test("GetCaseEvidence：大小上限", async () => {
  await withCopy(async (directory, limitsOf) => {
    await expectCode(
      getCaseEvidence(limitsOf({ maxEvidenceBytes: 1024 }), {
        hostId: "lab-a",
        caseId: CASE,
        revision: 1,
        group: "activity",
      }),
      CODES.UNAVAILABLE
    );
  });
});

test("案件元数据归属不一致时拒绝", async () => {
  await withCopy(async (directory, limitsOf) => {
    const file = path.join(directory, "cases", "lab-a", CASE, "case.json");
    const document = JSON.parse(readFileSync(file, "utf8"));
    document.host_id = "lab-b";
    writeFileSync(file, `${JSON.stringify(document)}\n`);
    await expectCode(listCases(limitsOf(), { hostId: "lab-a" }), CODES.UNAVAILABLE);
  });
  await withCopy(async (directory, limitsOf) => {
    const file = path.join(directory, "cases", "lab-a", CASE, "revisions", "0001.json");
    const document = JSON.parse(readFileSync(file, "utf8"));
    document.revision = 2;
    writeFileSync(file, `${JSON.stringify(document)}\n`);
    await expectCode(
      getCaseEvidence(limitsOf(), { hostId: "lab-a", caseId: CASE, revision: 1, group: "auth" }),
      CODES.UNAVAILABLE
    );
  });
});

test("配置缺项 fail-closed", () => {
  assert.throws(() => normalizeConfig({}), /triageRoot/);
  assert.throws(() => normalizeConfig({ triageRoot: "/tmp" }), /hostId/);
  assert.throws(
    () => normalizeConfig({ triageRoot: "/tmp", hostId: "lab-a", allowedHosts: ["lab-b"] }),
    /allowedHosts/
  );
});
