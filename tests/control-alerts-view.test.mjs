import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { AlertViewError, listAlertReports, readAlertReport } from "../server/alerts-view.mjs";
import { ControlStore } from "../server/control-store.mjs";

const TOKENS = [{ token: "viewer-token-000001", role: "viewer" }];
const SECRET = "s" * 40;

const REPORT = {
  metrics: { input: 3, kept: 2, suppressed: 1, suppressed_by_reason: { duplicate_window: 1 }, high_severity_input: 1, high_severity_kept: 1 },
  groups: [{ group_id: "grp-001" }],
  rejected: [{ line: 1, kind: "invalid_input" }],
  records: [
    { alert_id: "a1", fingerprint: "f1", severity: "high", decision: "kept", reason: null },
    { alert_id: "a2", fingerprint: "f2", severity: "medium", decision: "suppressed", reason: "duplicate_window", duplicate_of: "a1" },
    { alert_id: "a3", fingerprint: "f3", severity: "medium", decision: "kept", reason: null, raw: { secret: "x" } },
  ],
  raw: { title: "should not leak" },
};

function directoryWithReport() {
  const directory = mkdtempSync(path.join(tmpdir(), "alerts-view-"));
  writeFileSync(path.join(directory, "report.json"), JSON.stringify(REPORT));
  writeFileSync(path.join(directory, "bad.json"), "{not-json");
  writeFileSync(path.join(directory, "notes.txt"), "ignored");
  return directory;
}

test("列表只返回白名单字段，不含原始告警", () => {
  const directory = directoryWithReport();
  const reports = listAlertReports(directory);
  assert.equal(reports.length, 2);
  const report = reports.find((item) => item.name === "report.json");
  assert.equal(report.input, 3);
  assert.equal(report.suppressed_by_reason.duplicate_window, 1);
  assert.equal(report.rejected, 1);
  assert.equal(report.records, undefined, "列表不返回逐条记录");
  assert.equal(JSON.stringify(report).includes("should not leak"), false);
});

test("详情返回白名单记录，剥离未知字段", () => {
  const directory = directoryWithReport();
  const detail = readAlertReport(directory, "report.json");
  assert.equal(detail.records.length, 3);
  assert.equal(detail.records[1].decision, "suppressed");
  assert.equal(detail.records[1].duplicate_of, "a1");
  assert.equal(detail.records[2].raw, undefined);
  assert.equal(JSON.stringify(detail).includes("should not leak"), false);
});

test("非法名称与缺失目录被拒绝", () => {
  const directory = directoryWithReport();
  assert.throws(() => readAlertReport(directory, "../report.json"), AlertViewError);
  assert.throws(() => readAlertReport(directory, "missing.json"), (error) => error.kind === "not_found");
  assert.throws(() => listAlertReports(null), (error) => error.kind === "configuration");
});

test("API：查看者读取告警报告；无配置时 404", async () => {
  const directory = directoryWithReport();
  const store = new ControlStore();
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, alertsDir: directory });
  const { baseUrl } = await listen(server);
  try {
    const listResponse = await fetch(`${baseUrl}/api/v1/alerts/reports`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json();
    assert.equal(list.reports.length, 2);

    const detail = await fetch(`${baseUrl}/api/v1/alerts/reports/report.json`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(detail.status, 200);

    const anonymous = await fetch(`${baseUrl}/api/v1/alerts/reports`);
    assert.equal(anonymous.status, 401);

    const traversal = await fetch(`${baseUrl}/api/v1/alerts/reports/..%2Freport.json`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.ok([400, 404].includes(traversal.status), `traversal status ${traversal.status}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }

  const noDir = createApiServer({ store: new ControlStore(), tokens: TOKENS, secret: SECRET, alertsDir: null });
  const instance = await listen(noDir);
  try {
    const response = await fetch(`${instance.baseUrl}/api/v1/alerts/reports`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(response.status, 404);
  } finally {
    await new Promise((resolve) => noDir.close(resolve));
  }
});
