// 应急排查只接受 main(payload) 手动触发。案件证据同步与排查分别运行。
// 运行在 agent-compose scheduler runtime（无 import/require，宿主注入 scheduler）。

const GUEST_IMAGE = "baseline-guest:t09";

function capabilityToken() {
  if (typeof process !== "undefined" && process.env) {
    const fromEnv = process.env.TRIAGE_CAPSET_TOKEN;
    if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
  }
  const fromState = scheduler.state.get("triage:capset-token");
  return typeof fromState === "string" ? fromState : "";
}

function buildResult(execResult, context) {
  return {
    ok: execResult.success === true && execResult.exitCode === 0,
    ranAt: new Date().toISOString(),
    context: context,
    sandboxId: execResult.sandboxId || "",
    cellId: execResult.cellId || "",
    exitCode: execResult.exitCode,
    stdout: execResult.stdout || "",
    stderr: execResult.stderr || "",
  };
}

function runTriage(context) {
  const token = capabilityToken();
  if (!token) {
    throw new Error("缺少 triage capset token：daemon 环境或 scheduler state 未提供");
  }

  const hostId = context.payload.host_id ?? "lab-a";
  if (hostId !== "lab-a" && hostId !== "bj-centos79") throw new Error("未知目标主机");
  const instance = hostId === "bj-centos79" ? "bj-triage" : "lab-triage";

  const execResult = scheduler.exec({
    command: "node",
    args: ["/opt/baseline/agent/triage/main.mjs"],
    cwd: "/opt/baseline",
    env: {
      TRIAGE_HOST_ID: hostId,
      TRIAGE_INSTANCE: instance,
      TRIAGE_STATE_DIR: "/var/lib/triage-agent",
      TRIAGE_REPORTS_DIR: "/var/lib/triage-agent/reports",
      TRIAGE_GATEWAY_URL: "http://octobus:9000",
      TRIAGE_PAYLOAD: JSON.stringify(context.payload ?? {}),
    },
    sandboxEnv: {
      TRIAGE_CAPSET_TOKEN: { value: token, secret: true },
    },
    sandboxPolicy: "sticky",
    volumes: [
      { source: "/data/baseline-triage", target: "/var/lib/triage-agent" },
      { source: "/data/triage-publisher", target: "/run/triage-publisher", readOnly: true },
    ],
    timeoutMs: 220000,
    maxOutputBytes: 65536,
    title: "host-triage",
    guestImage: GUEST_IMAGE,
  });

  const result = buildResult(execResult, context);
  scheduler.log("host triage finished", {
    ok: result.ok,
    sandboxId: result.sandboxId,
    cellId: result.cellId,
    exitCode: result.exitCode,
  });
  scheduler.state.set("triage:last-run", {
    ranAt: result.ranAt,
    sandboxId: result.sandboxId,
    cellId: result.cellId,
    ok: result.ok,
  });
  if (!result.ok) {
    throw new Error(`host triage workflow failed: exit=${result.exitCode}`);
  }
  // 保持手动调查的调度回执短小。完整研判与证据引用保存在 Guest 的报告中。
  if (!context.payload.action || context.payload.action === "investigate") {
    const output = JSON.parse(result.stdout.trim().split("\n").pop());
    if (output.ok && output.host_id === hostId && output.case_id && output.report_id && output.app_run_id) {
      const receipt = {
        ok: true, host_id: hostId, case_id: output.case_id, revision: output.revision,
        duplicate: output.duplicate, app_run_id: output.app_run_id, report_id: output.report_id,
        reports: output.reports.map(function (file) { return file.split("/").pop(); }),
      };
      return { ok: true, exitCode: 0, stdout: JSON.stringify(receipt) };
    }
  }
  return result;
}

function main(payload) {
  if (payload && typeof payload.capset_token === "string" && payload.capset_token.length > 0) {
    scheduler.state.set("triage:capset-token", payload.capset_token);
    return { seeded: true };
  }
  return runTriage({ reason: "manual", payload: payload ?? {} });
}
