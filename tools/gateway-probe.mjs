#!/usr/bin/env node
// A03 辅助探针：从 Guest 内对 OctoBus Connect RPC 发一次请求并输出结果摘要。
// 用法（在 Guest 或同网络容器内）：
//   GATEWAY_URL=http://octobus:9000 CAPSET_ID=baseline-reader INSTANCE_ID=lab-evidence \
//   GATEWAY_TOKEN=... node tools/gateway-probe.mjs baseline.v1.EvidenceService/GetSnapshot '{"hostId":"lab-a","latest":true}'
const baseUrl = process.env.GATEWAY_URL;
const capsetId = process.env.CAPSET_ID;
const instanceId = process.env.INSTANCE_ID;
const token = process.env.GATEWAY_TOKEN;
const method = process.argv[2];
const body = process.argv[3] ?? "{}";

if (!baseUrl || !capsetId || !instanceId || !method) {
  console.error("missing GATEWAY_URL/CAPSET_ID/INSTANCE_ID/method");
  process.exit(2);
}

const url = `${baseUrl.replace(/\/+$/, "")}/capsets/${capsetId}/connect/${instanceId}/${method}`;
const headers = { "content-type": "application/json" };
if (token) headers.authorization = `Bearer ${token}`;

try {
  const response = await fetch(url, { method: "POST", headers, body });
  const text = await response.text();
  const summary = { status: response.status, ok: response.ok };
  try {
    const payload = JSON.parse(text);
    if (payload.evidenceId !== undefined) summary.evidenceId = payload.evidenceId;
    if (payload.sha256 !== undefined) summary.sha256 = payload.sha256;
    if (payload.code !== undefined) summary.error = { code: payload.code, message: payload.message };
    if (payload.jsonUtf8 !== undefined) summary.payloadBytes = Buffer.from(payload.jsonUtf8, "base64").length;
  } catch {
    summary.body = text.slice(0, 200);
  }
  console.log(JSON.stringify(summary));
} catch (error) {
  console.log(JSON.stringify({ status: 0, ok: false, error: { code: "TRANSPORT", message: String(error) } }));
  process.exit(1);
}
