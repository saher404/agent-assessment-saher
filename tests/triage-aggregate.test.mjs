import assert from "node:assert/strict";
import test from "node:test";

import { AggregateError, aggregateCases } from "../agent/triage/aggregate.mjs";

function caseOf(overrides = {}) {
  return {
    case_id: "IR-1",
    host_id: "lab-a",
    revision: 1,
    verdict: "insufficient",
    window: { start: "2026-12-11T00:00:00Z", end: "2026-12-11T01:00:00Z" },
    source_refs: [],
    ...overrides,
  };
}

test("共享来源代号建立主机间关联", () => {
  const result = aggregateCases(
    [
      caseOf({ case_id: "IR-1", host_id: "lab-a", verdict: "suspected", source_refs: ["src-1", "src-2"] }),
      caseOf({ case_id: "IR-2", host_id: "lab-b", verdict: "insufficient", source_refs: ["src-1"] }),
    ],
    { incidentId: "INC-9" }
  );
  assert.equal(result.incident_id, "INC-9");
  assert.equal(result.risk, "medium");
  assert.deepEqual(result.links.shared_sources, [{ source_ref: "src-1", hosts: ["lab-a", "lab-b"] }]);
  assert.equal(result.hosts.length, 2);
});

test("无共享来源时不做关联", () => {
  const result = aggregateCases([
    caseOf({ case_id: "IR-1", host_id: "lab-a", source_refs: ["src-1"] }),
    caseOf({ case_id: "IR-2", host_id: "lab-b", source_refs: ["src-9"] }),
  ]);
  assert.deepEqual(result.links.shared_sources, []);
  assert.ok(result.notes.some((note) => note.includes("关联未成立")));
});

test("同一案件只保留较新修订", () => {
  const result = aggregateCases([
    caseOf({ revision: 1, verdict: "insufficient" }),
    caseOf({ revision: 3, verdict: "suspected", source_refs: ["src-1"] }),
  ]);
  assert.equal(result.hosts.length, 1);
  assert.equal(result.hosts[0].revision, 3);
  assert.equal(result.hosts[0].verdict, "suspected");
});

test("风险取最大结论，但不输出单一 verdict", () => {
  const result = aggregateCases([
    caseOf({ case_id: "IR-1", host_id: "lab-a", verdict: "confirmed" }),
    caseOf({ case_id: "IR-2", host_id: "lab-b", verdict: "explained" }),
  ]);
  assert.equal(result.risk, "high");
  assert.equal(result.verdict, undefined, "聚合层不得给出单一判定");
  assert.equal(result.hosts[0].verdict, "confirmed");
  assert.equal(result.hosts[1].verdict, "explained");
});

test("单主机案件不做跨主机关联", () => {
  const result = aggregateCases([caseOf({ verdict: "explained" })]);
  assert.equal(result.risk, "low");
  assert.ok(result.notes.some((note) => note.includes("仅一个主机")));
});

test("非法输入被拒绝", () => {
  assert.throws(() => aggregateCases([{ host_id: "lab-a", verdict: "suspected" }]), AggregateError);
  assert.throws(() => aggregateCases([caseOf({ verdict: "unknown" })]), AggregateError);
});
