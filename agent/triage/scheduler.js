// host-triage 调度脚本：每 15 分钟轮询已发布案件；无案件时不调模型。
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

  const hostId =
    context.payload && typeof context.payload.host_id === "string" && /^[a-z0-9-]{1,63}$/.test(context.payload.host_id)
      ? context.payload.host_id
      : "lab-a";
  const instance =
    context.payload && typeof context.payload.instance === "string" && /^[a-z0-9-]{1,63}$/.test(context.payload.instance)
      ? context.payload.instance
      : hostId === "bj-centos79"
        ? "bj-triage"
        : "lab-triage";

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
    volumes: [{ source: "/data/baseline-triage", target: "/var/lib/triage-agent" }],
    timeoutMs: 180000,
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
  return result;
}

function main(payload) {
  if (payload && typeof payload.capset_token === "string" && payload.capset_token.length > 0) {
    scheduler.state.set("triage:capset-token", payload.capset_token);
    return { seeded: true };
  }
  return runTriage({ reason: "manual", payload: payload ?? {} });
}

// 2026-12-12：恢复受控定时触发（每 15 分钟轮询，无案件时空闲）；手动入口 main(payload) 保留。
scheduler.cron("host-triage-poll", "*/15 * * * *", function () {
  return runTriage({ reason: "cron", payload: {} });
}, { timezone: "Asia/Shanghai" });
