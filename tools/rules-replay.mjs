#!/usr/bin/env node
// 用真实快照回放规则：每个快照以自身 captured_at 作为评估时钟（防止历史样本被判过期）。
// 用法：node tools/rules-replay.mjs <snapshot.json> [snapshot2.json ...]
//      node tools/rules-replay.mjs --dir <dir>
import { readFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { evaluate, loadInventory, loadRules } from "../agent/rules.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const inventory = loadInventory(path.join(root, "knowledge", "assets.yml"));
const rules = loadRules(path.join(root, "knowledge", "rules.yml"));

const args = process.argv.slice(2);
const files = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--dir") {
    const directory = args[index + 1];
    index += 1;
    for (const name of readdirSync(directory).filter((item) => item.endsWith(".json")).sort()) {
      files.push(path.join(directory, name));
    }
  } else {
    files.push(args[index]);
  }
}
if (files.length === 0) {
  console.error("用法: node tools/rules-replay.mjs <snapshot.json...> | --dir <dir>");
  process.exit(2);
}

for (const file of files) {
  const snapshot = JSON.parse(await readFile(file, "utf8"));
  const result = evaluate({ snapshot, inventory, rules, now: snapshot.captured_at });
  const summary = result.checks.map((check) => ({
    asset_key: check.asset_key,
    verdict: check.verdict,
    rules: check.rule_ids,
    missing: check.missing,
    close_eligible: check.close_eligible,
  }));
  console.log(JSON.stringify({
    snapshot_id: result.snapshot_id,
    captured_at: snapshot.captured_at,
    collection_status: snapshot.collection_status,
    checks: summary,
  }));
}
