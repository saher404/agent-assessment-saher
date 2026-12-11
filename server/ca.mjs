// 设备证书签发（Stage 1）：用本机 OpenSSL 生成 CA、服务端证书与设备客户端证书。
// 指纹为证书 DER 的 SHA-256（小写十六进制），用于把 mTLS 身份绑定到 hostId。
// 私钥只落在调用方指定的目录，不进入仓库、报告或日志。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export class CaError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "CaError";
    this.kind = kind;
  }
}

const OPENSSL = process.env.OPENSSL_BIN || "openssl";

function run(args) {
  try {
    return execFileSync(OPENSSL, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw new CaError("openssl_failed", `openssl ${args[0]} 失败: ${error.stderr?.toString?.() ?? error.message}`);
  }
}

export function opensslAvailable() {
  try {
    execFileSync(OPENSSL, ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function genKey(file) {
  run(["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", file]);
}

export function createCa({ dir, commonName = "control-plane-ca" }) {
  mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, "ca.key");
  const certPath = path.join(dir, "ca.pem");
  if (!existsSync(keyPath)) genKey(keyPath);
  if (!existsSync(certPath)) {
    run(["req", "-x509", "-new", "-key", keyPath, "-sha256", "-days", "3650", "-subj", `/CN=${commonName}`, "-out", certPath]);
  }
  return { keyPath, certPath, certPem: readFileSync(certPath, "utf8") };
}

const SAN_PATTERN = /^(IP:[0-9a-fA-F:.]+|DNS:[A-Za-z0-9*.-]+)$/;

export function normalizeSans(extraSans = []) {
  const result = ["IP:127.0.0.1", "DNS:localhost"];
  for (const raw of extraSans) {
    const value = String(raw).trim();
    if (!SAN_PATTERN.test(value)) throw new CaError("invalid_input", `非法 SAN: ${raw}`);
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

export function issueServerCertificate({ ca, dir, commonName = "control-plane", extraSans = [] }) {
  mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, "server.key");
  const csrPath = path.join(dir, "server.csr");
  const certPath = path.join(dir, "server.pem");
  const extPath = path.join(dir, "server.ext");
  genKey(keyPath);
  run(["req", "-new", "-key", keyPath, "-subj", `/CN=${commonName}`, "-out", csrPath]);
  writeFileSync(
    extPath,
    `basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=${normalizeSans(extraSans).join(",")}\n`,
    "utf8"
  );
  run([
    "x509", "-req", "-in", csrPath, "-CA", ca.certPath, "-CAkey", ca.keyPath,
    "-CAcreateserial", "-days", "90", "-sha256", "-extfile", extPath, "-out", certPath,
  ]);
  return { keyPath, certPath, fingerprint: certificateFingerprint(certPath) };
}

export function issueDeviceCertificate({ ca, hostId, dir, days = 90 }) {
  mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, `${hostId}.key`);
  const csrPath = path.join(dir, `${hostId}.csr`);
  const certPath = path.join(dir, `${hostId}.pem`);
  const extPath = path.join(dir, `${hostId}.ext`);
  genKey(keyPath);
  run(["req", "-new", "-key", keyPath, "-subj", `/CN=${hostId}`, "-out", csrPath]);
  writeFileSync(
    extPath,
    "basicConstraints=CA:FALSE\nextendedKeyUsage=clientAuth\nkeyUsage=digitalSignature,keyEncipherment\n",
    "utf8"
  );
  run([
    "x509", "-req", "-in", csrPath, "-CA", ca.certPath, "-CAkey", ca.keyPath,
    "-CAcreateserial", "-days", String(days), "-sha256", "-extfile", extPath, "-out", certPath,
  ]);
  return { keyPath, certPath, fingerprint: certificateFingerprint(certPath), commonName: hostId };
}

export function certificateFingerprint(certPath) {
  const der = execFileSync(OPENSSL, ["x509", "-in", certPath, "-outform", "DER"], { stdio: ["ignore", "pipe", "ignore"] });
  return createHash("sha256").update(der).digest("hex");
}

export function certificateSubject(certPath) {
  const output = run(["x509", "-in", certPath, "-noout", "-subject"]);
  const match = /CN\s*=\s*([^,/\n]+)/.exec(output);
  return match ? match[1].trim() : null;
}

export function certificateTrustedBy({ ca, certPath }) {
  try {
    execFileSync(OPENSSL, ["verify", "-CAfile", ca.certPath, certPath], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
