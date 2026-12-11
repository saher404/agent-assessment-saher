#!/usr/bin/env node
// 设备/服务端证书签发 CLI（Stage 1/5）：调用 server/ca.mjs 生成 CA、服务端或设备证书。
// 私钥写入 --out-dir，仓库不保存；输出只含指纹与路径。
import { mkdirSync } from "node:fs";
import path from "node:path";

import { createCa, issueDeviceCertificate, issueServerCertificate } from "../server/ca.mjs";

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const outDir = arg("out-dir");
if (!outDir) {
  console.error(JSON.stringify({ ok: false, error: "缺少 --out-dir" }));
  process.exit(2);
}
const caDir = arg("ca-dir", path.join(outDir, "ca"));
const hostId = arg("host-id");
const serverMode = process.argv.includes("--server");
const extraSans = [];
for (let index = 0; index < process.argv.length; index += 1) {
  if (process.argv[index] === "--san" && process.argv[index + 1]) extraSans.push(process.argv[index + 1]);
}

mkdirSync(outDir, { recursive: true });
const ca = createCa({ dir: caDir });
const result = serverMode
  ? issueServerCertificate({ ca, dir: path.join(outDir, "server"), extraSans })
  : hostId
    ? issueDeviceCertificate({ ca, hostId, dir: path.join(outDir, hostId) })
    : null;

if (!result) {
  console.error(JSON.stringify({ ok: false, error: "需要 --host-id 或 --server" }));
  process.exit(2);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      ca: ca.certPath,
      fingerprint: result.fingerprint,
      cert: result.certPath,
      key: result.keyPath,
    },
    null,
    2
  )
);
