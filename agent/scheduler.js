// 容器端口发布基线巡检的调度脚本。
// 运行在 agent-compose 的 scheduler runtime：不提供 import/require，
// 宿主注入全局 scheduler 对象与兼容 timer。顶层只做注册，副作用留到回调里。

const GUEST_IMAGE = "baseline-guest:t09";
const WORKSPACE_ID = "baseline-workflow";

function capabilityToken() {
  // 首选 daemon 环境注入的 capset token，避免把凭据写进生成的项目文件。
  if (typeof process !== "undefined" && process.env) {
    const fromEnv = process.env.BASELINE_CAPSET_TOKEN;
    if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
  }
  // 回退：由一次手动 main(payload) 播种到 scheduler 持久状态。
  const fromState = scheduler.state.get("baseline:capset-token");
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

function runScan(context) {
  const token = capabilityToken();
  if (!token) {
    throw new Error("缺少 capset token：daemon 环境或 scheduler state 未提供");
  }

  const hostId =
    context.payload && typeof context.payload.host_id === "string" && /^[a-z0-9-]{1,63}$/.test(context.payload.host_id)
      ? context.payload.host_id
      : "lab-a";

  const execResult = scheduler.exec({
    command: "node",
    args: ["/opt/baseline/agent/host-baseline/main.mjs"],
    cwd: "/opt/baseline",
    env: {
      BASELINE_RUN_CONTEXT: JSON.stringify(context),
      BASELINE_AGENT_ROOT: "/opt/baseline",
      BASELINE_HOST_ID: hostId,
      BASELINE_STATE_DIR: "/var/lib/baseline-agent",
      BASELINE_REPORTS_DIR: "/var/lib/baseline-agent/reports",
      BASELINE_GATEWAY_URL: "http://octobus:9000",
      BASELINE_TRIGGER: String(context.reason || "cron"),
      ...(context.snapshot_id ? { BASELINE_SNAPSHOT_ID: String(context.snapshot_id) } : {}),
      ...(context.replay_clock ? { BASELINE_REPLAY_CLOCK: String(context.replay_clock) } : {}),
    },
    sandboxEnv: {
      BASELINE_CAPSET_TOKEN: { value: token, secret: true },
    },
    // sticky：跨运行复用同一个 sandbox，状态库与报告留在它的 /workspace。
    sandboxPolicy: "sticky",
    // 宿主持久卷：状态与报告跨 sandbox、跨重启保留（T09 依赖）。
    // source 是 daemon 容器内可见的路径（compose 把宿主 deploy/data 挂到 /data）。
    volumes: [{ source: "/data/baseline-agent", target: "/var/lib/baseline-agent" }],
    timeoutMs: 180000,
    maxOutputBytes: 65536,
    title: "baseline-scan",
    guestImage: GUEST_IMAGE,
  });

  const result = buildResult(execResult, context);

  scheduler.log("baseline scan finished", {
    ok: result.ok,
    sandboxId: result.sandboxId,
    cellId: result.cellId,
    exitCode: result.exitCode,
  });

  scheduler.state.set("baseline:last-run", {
    ranAt: result.ranAt,
    sandboxId: result.sandboxId,
    cellId: result.cellId,
    ok: result.ok,
  });

  if (!result.ok) {
    // 让失败传播到外层 scheduler run，而不是伪装成成功。
    throw new Error(`baseline workflow failed: exit=${result.exitCode}`);
  }
  return result;
}

function main(payload) {
  if (payload && typeof payload.capset_token === "string" && payload.capset_token.length > 0) {
    scheduler.state.set("baseline:capset-token", payload.capset_token);
    return { seeded: true };
  }
  // 手动指定快照用于回放（T08 的真实案例回归走这条路径）。
  const snapshotId = payload && typeof payload.snapshot_id === "string" ? payload.snapshot_id : null;
  const replayClock = payload && payload.replay_clock === "wall" ? "wall" : null;
  return runScan({
    reason: "manual",
    payload: payload ?? null,
    snapshot_id: snapshotId,
    ...(replayClock ? { replay_clock: replayClock } : {}),
  });
}

// 2026-12-12：恢复受控定时触发（每 6 小时，上海时区）；手动入口 main(payload) 保留。
scheduler.cron("baseline-scan", "0 */6 * * *", function () {
  return runScan({ reason: "cron", payload: {} });
}, { timezone: "Asia/Shanghai" });
