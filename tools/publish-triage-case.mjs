#!/usr/bin/env node
// 把一份整案评测数据（case.json + auth/activity/maintenance.json）发布到宿主机证据根。
// 用于 REAL-02 回放：服务只读该布局，工作流按 publish_seq 轮询。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import path from "node:path";

function canonical(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) {
      result[argv[index].slice(2)] = argv[index + 1];
      index += 1;
    }
  }
  return result;
}

const args = parseArgs(process.argv.slice(2));
if (!args.case || !args.root) {
  console.error("用法: node tools/publish-triage-case.mjs --case <目录> --root <证据根> [--host lab-a]");
  process.exit(2);
}
const caseDir = path.resolve(args.case);
const root = path.resolve(args.root);
const hostId = args.host || "lab-a";

const caseDocument = JSON.parse(readFileSync(path.join(caseDir, "case.json"), "utf8"));
const caseId = caseDocument.case_id;
const revision = Number(args.revision || caseDocument.revision || 1);

const indexPath = path.join(root, "index", `${hostId}.json`);
const index = existsSync(indexPath)
  ? JSON.parse(readFileSync(indexPath, "utf8"))
  : { triage_schema_version: 1, host_id: hostId, publish_seq: 0, cases: [] };
const publishSeq = Number(index.publish_seq || 0) + 1;

const evidenceDir = path.join(root, "evidence", hostId, caseId, String(revision));
mkdirSync(evidenceDir, { recursive: true });
const references = [];
for (const group of ["auth", "activity", "maintenance"]) {
  const raw = readFileSync(path.join(caseDir, `${group}.json`));
  const document = JSON.parse(raw.toString("utf8"));
  document.case_id = caseId;
  document.revision = revision;
  const bytes = Buffer.from(canonical(document), "utf8");
  const file = path.join(evidenceDir, `${group}.json`);
  writeFileSync(file, bytes);
  references.push({
    group,
    package_id: document.package_id,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    coverage: document.coverage_detail.status,
    window: document.window,
    event_count: document.event_count,
  });
}

caseDocument.host_id = hostId;
caseDocument.revision = revision;
caseDocument.publish_seq = publishSeq;
caseDocument.evidence_groups = references;

const caseRoot = path.join(root, "cases", hostId, caseId);
mkdirSync(path.join(caseRoot, "revisions"), { recursive: true });
const caseBytes = Buffer.from(canonical(caseDocument), "utf8");
const revisionRelative = path.join("cases", hostId, caseId, "revisions", `${String(revision).padStart(4, "0")}.json`);
writeFileSync(path.join(root, revisionRelative), caseBytes);
writeFileSync(path.join(caseRoot, "case.json"), caseBytes);

index.publish_seq = publishSeq;
index.latest = {
  case_id: caseId,
  revision,
  path: revisionRelative.replace(/\\/g, "/"),
  sha256: createHash("sha256").update(caseBytes).digest("hex"),
};
index.cases = [...new Set([...(index.cases || []), caseId])].sort();
mkdirSync(path.dirname(indexPath), { recursive: true });
writeFileSync(indexPath, canonical(index));

const manifest = path.join(root, "manifest.jsonl");
for (const reference of references) {
  appendFileSync(
    manifest,
    canonical({
      kind: "evidence",
      case_id: caseId,
      revision,
      group: reference.group,
      path: path.join("evidence", hostId, caseId, String(revision), `${reference.group}.json`).replace(/\\/g, "/"),
      sha256: reference.sha256,
    })
  );
}
appendFileSync(
  manifest,
  canonical({
    kind: "case",
    case_id: caseId,
    revision,
    path: revisionRelative.replace(/\\/g, "/"),
    sha256: createHash("sha256").update(caseBytes).digest("hex"),
  })
);

console.log(
  JSON.stringify({
    ok: true,
    case_id: caseId,
    revision,
    publish_seq: publishSeq,
    evidence_groups: references.map((item) => [item.group, item.coverage, item.event_count]),
  })
);
