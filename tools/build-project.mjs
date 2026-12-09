#!/usr/bin/env node
// 从 agent/scheduler.js 生成 agent-compose.yml。
//
// 原因（实机差异，见 deploy/versions.md）：部署的 agent-compose v2607.10.0 只接受
// 内联的 scheduler.script 字符串，计划文档里引用的 `provider: file` / `path` 字段
// 在该版本会被判为 unknown field。为保持单一来源，调度逻辑写在 agent/scheduler.js，
// 本工具把它内联进项目文件；`--check` 用于在部署前发现两者不一致。
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scriptPath = path.join(root, "agent", "scheduler.js");
const composePath = path.join(root, "agent-compose.yml");

const INDENT = " ".repeat(8);

function render() {
  const source = readFileSync(scriptPath, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\n+$/, "");
  const body = source
    .split("\n")
    .map((line) => (line.length === 0 ? "" : INDENT + line))
    .join("\n");
  return `# 本文件由 tools/build-project.mjs 从 agent/scheduler.js 生成，请勿手改。
# 改调度逻辑请编辑 agent/scheduler.js 后运行：npm run build:project
name: baseline-agent

agents:
  baseline-scanner:
    provider: codex
    image: baseline-guest:t07
    scheduler:
      script: |
${body}
`;
}

const expected = render();

if (process.argv.includes("--check")) {
  let actual = "";
  try {
    actual = readFileSync(composePath, "utf8");
  } catch {
    console.error("agent-compose.yml 不存在，请运行 npm run build:project");
    process.exit(1);
  }
  if (actual !== expected) {
    console.error("agent-compose.yml 与 agent/scheduler.js 不一致，请运行 npm run build:project");
    process.exit(1);
  }
  console.log("agent-compose.yml 与 agent/scheduler.js 一致");
} else {
  writeFileSync(composePath, expected);
  console.log("已生成 agent-compose.yml");
}
