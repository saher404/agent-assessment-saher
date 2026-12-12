// 单次发布通知仅传主机与随机编号。证据、案件详情始终从 OctoBus 获取。
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";

const SOCKET = "/run/triage-publisher/request.sock";
const DAY = 86400000;

export function requestPublication({hostId, caseId}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(SOCKET);
    const fail = () => {
      socket.destroy();
      reject(Object.assign(new Error("未能完成本次证据采集"), {kind: "unavailable"}));
    };
    let reply = "";
    socket.setTimeout(60000, fail);
    socket.once("error", fail);
    socket.once("connect", () => socket.write(`${hostId} ${caseId}\n`));
    socket.on("data", chunk => {
      reply += chunk.toString("ascii");
      if (reply.length > 8) fail();
      else if (reply.includes("\n")) {
        if (reply !== "OK\n") return fail();
        socket.destroy();
        resolve();
      }
    });
    socket.once("end", () => { if (reply !== "OK\n") fail(); });
  });
}

export async function collectFreshCase({hostId, gateway, publish = requestPublication, now}) {
  if (!["lab-a", "bj-centos79"].includes(hostId)) throw new Error("未授权的目标主机");
  const caseId = `IR-OD-${randomBytes(12).toString("hex")}`;
  const started = Date.parse(now);
  await publish({hostId, caseId});
  const page = await gateway.listCases({hostId, prefix: caseId, cursor: "", limit: 1});
  const item = page.cases[0];
  const end = Date.parse(item?.window?.end);
  if (page.cases.length !== 1 || item.case_id !== caseId || item.host_id !== hostId || item.revision !== 1 ||
      !Number.isFinite(started) || end - Date.parse(item.window?.start) !== DAY || end < started - 2000 || end > started + 60000) {
    throw Object.assign(new Error("本次案件未发布或主机、时间窗不符"), {kind: "integrity"});
  }
  return {summary:item, listCall:page.call};
}
