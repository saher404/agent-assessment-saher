#!/usr/bin/env node
// 生成 T08 评测用的构造样本（确定性；--check 校验已提交文件与生成结果一致）。
// 真实样本在 evaluation/data/seq-real-20261209/，不由本脚本生成。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, "evaluation", "data");

const COMPLETE = { identity: "known", ipv4: "observed", ipv6: "disabled_verified", replicas: "complete" };
const PORT = [{ container_port: 8080, protocol: "tcp" }];

function target({
  project = "demo",
  checkId = "demo-console-host-publish",
  bindings = [],
  coverage = COMPLETE,
  reasons = null,
  networkMode = "bridge_nat",
  expectedReplicas = 1,
  instances = undefined,
} = {}) {
  const resolved =
    instances ??
    [
      {
        instance_ref: "replica-1",
        state: "running",
        network_mode: networkMode,
        declared_ports: PORT,
        bindings,
      },
    ];
  const result = {
    project,
    service: "console",
    check_id: checkId,
    coverage,
    expected_replicas: expectedReplicas,
    instances: resolved,
  };
  if (reasons) result.coverage_reasons = reasons;
  return result;
}

function snapshot({ seq, capturedAt, targets, collectionStatus = "complete" }) {
  return {
    schema_version: 1,
    snapshot_id: `lab-a-${String(seq).padStart(6, "0")}`,
    host_id: "lab-a",
    seq,
    captured_at: capturedAt,
    inventory_version: "lab-v1",
    policy_version: "policy-v1",
    collector_version: "0.1.0",
    source: "fixtures",
    clock_status: "normal",
    collection_status: collectionStatus,
    targets,
  };
}

const BIND_LOOPBACK = { container_port: 8080, protocol: "tcp", host_ip: "127.0.0.1", host_port: 18080 };
const BIND_ALL = { container_port: 8080, protocol: "tcp", host_ip: "0.0.0.0", host_port: 18080 };
const BIND_V6 = { container_port: 8080, protocol: "tcp", host_ip: "::", host_port: 18080 };

const SEQUENCES = {
  "seq-declared-only": [
    snapshot({
      seq: 100,
      capturedAt: "2026-12-09T03:00:00Z",
      targets: [target({ bindings: [] })],
    }),
  ],
  "seq-ipv6": [
    snapshot({
      seq: 101,
      capturedAt: "2026-12-09T03:01:00Z",
      targets: [target({ bindings: [BIND_V6] })],
    }),
  ],
  "seq-host-network": [
    snapshot({
      seq: 102,
      capturedAt: "2026-12-09T03:02:00Z",
      targets: [target({ networkMode: "host", instances: [
        {
          instance_ref: "replica-1",
          state: "running",
          network_mode: "host",
          declared_ports: PORT,
          bindings: [],
        },
      ] })],
    }),
  ],
  "seq-coverage-gap": [
    snapshot({
      seq: 103,
      capturedAt: "2026-12-09T03:03:00Z",
      collectionStatus: "partial",
      targets: [
        target({
          coverage: { identity: "known", ipv4: "observed", ipv6: "unknown", replicas: "complete" },
          reasons: { ipv6: "ipv6_unproven" },
          bindings: [],
        }),
      ],
    }),
  ],
  "seq-cross-project": [
    snapshot({
      seq: 104,
      capturedAt: "2026-12-09T03:04:00Z",
      targets: [
        target({ bindings: [BIND_ALL] }),
        target({ project: "demo-b", checkId: "demo-b-console-host-publish", bindings: [BIND_LOOPBACK] }),
      ],
    }),
  ],
  "seq-partial-violation": [
    snapshot({
      seq: 105,
      capturedAt: "2026-12-09T03:05:00Z",
      collectionStatus: "partial",
      targets: [
        target({
          bindings: [BIND_ALL],
          coverage: { identity: "known", ipv4: "observed", ipv6: "unknown", replicas: "partial" },
          reasons: { replicas: "replicas_missing", ipv6: "replicas_missing" },
        }),
      ],
    }),
  ],
  "seq-rebuild": [
    snapshot({
      seq: 106,
      capturedAt: "2026-12-09T03:06:00Z",
      targets: [target({ bindings: [BIND_ALL] })],
    }),
    snapshot({
      seq: 107,
      capturedAt: "2026-12-09T03:07:00Z",
      collectionStatus: "partial",
      targets: [
        target({
          instances: [],
          coverage: { identity: "known", ipv4: "unknown", ipv6: "unknown", replicas: "partial" },
          reasons: { replicas: "not_running", ipv4: "replicas_missing", ipv6: "replicas_missing" },
        }),
      ],
    }),
    snapshot({
      seq: 108,
      capturedAt: "2026-12-09T03:08:00Z",
      targets: [target({ bindings: [BIND_LOOPBACK] })],
    }),
  ],
};

function render(sequenceName, snapshots) {
  return snapshots.map((item, index) => ({
    path: path.join(DATA, sequenceName, `${String(index + 1).padStart(2, "0")}.json`),
    content: `${JSON.stringify(item, null, 2)}\n`,
  }));
}

const checkOnly = process.argv.includes("--check");
let problems = 0;
for (const [name, snapshots] of Object.entries(SEQUENCES)) {
  for (const file of render(name, snapshots)) {
    if (checkOnly) {
      if (!existsSync(file.path) || readFileSync(file.path, "utf8") !== file.content) {
        console.error(`不一致: ${file.path}`);
        problems += 1;
      }
    } else {
      mkdirSync(path.dirname(file.path), { recursive: true });
      writeFileSync(file.path, file.content);
    }
  }
}
if (checkOnly) {
  console.log(problems === 0 ? "构造样本与生成结果一致" : `发现 ${problems} 处不一致`);
  process.exit(problems === 0 ? 0 : 1);
}
console.log(`已生成 ${Object.keys(SEQUENCES).length} 个构造序列`);
