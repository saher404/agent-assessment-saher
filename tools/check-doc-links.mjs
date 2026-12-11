#!/usr/bin/env node
// 文档链接检查：校验 README 与 docs/ 下的相对链接目标存在。
// 只检查仓库内相对路径；http(s)、锚点、mailto 跳过。
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (entry.name.endsWith(".md")) files.push(full);
  }
  return files;
}

const linkPattern = /\[[^\]]*\]\(([^)\s]+)\)/g;
const files = [path.join(ROOT, "README.md"), ...(await walk(path.join(ROOT, "docs")))];
const broken = [];
let checked = 0;

for (const file of files) {
  const text = await readFile(file, "utf8");
  for (const match of text.matchAll(linkPattern)) {
    const target = match[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const cleaned = decodeURI(target.split("#")[0].split("?")[0]);
    if (!cleaned) continue;
    checked += 1;
    const resolved = path.resolve(path.dirname(file), cleaned);
    let exists = false;
    try {
      exists = statSync(resolved).isFile() || statSync(resolved).isDirectory();
    } catch {
      exists = false;
    }
    if (!exists) broken.push({ file: path.relative(ROOT, file), target });
  }
}

if (broken.length > 0) {
  for (const item of broken) console.error(`broken link: ${item.file} -> ${item.target}`);
  console.error(JSON.stringify({ ok: false, checked, broken: broken.length }));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, files: files.length, checked }));
