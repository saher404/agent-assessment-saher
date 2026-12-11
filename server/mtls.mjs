// mTLS 包装（Stage 1）：TLS 服务端要求客户端证书，并把证书指纹挂到 req 交由 API 绑定设备。
// 证书链仅信任本项目 CA；已撤销/未绑定设备在业务层被拒绝，连接本身仍可建立以便返回明确错误。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";

export function createMtlsServer({ handler, keyPath, certPath, caPath }) {
  const server = https.createServer(
    {
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
      ca: readFileSync(caPath),
      requestCert: true,
      // 暴露到公网时必须在 TLS 层拒绝非本 CA 签发的客户端证书，避免无证书连接进入应用层。
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    },
    (req, res) => {
      const peer = req.socket.getPeerCertificate?.();
      const hasCert = Boolean(peer && peer.raw && peer.raw.length > 0);
      // Agent 接口必须携带客户端证书；操作员/查看者走 bearer，允许不带证书。
      if (req.url.startsWith("/api/v1/agent") && !hasCert) {
        res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: { kind: "unauthenticated", message: "缺少客户端证书" } }));
        return;
      }
      if (hasCert) req.deviceFingerprint = createHash("sha256").update(peer.raw).digest("hex");
      handler(req, res);
    }
  );
  return server;
}

export async function listenMtls(server, { host = "127.0.0.1", port = 0 } = {}) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return { host: address.address, port: address.port, baseUrl: `https://${address.address}:${address.port}` };
}
