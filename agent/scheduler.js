// 容器端口发布基线巡检的调度脚本。
// 运行在 agent-compose 的 scheduler runtime：不提供 import/require，
// 宿主注入全局 scheduler 对象与兼容 timer。顶层只做注册，副作用留到回调里。

function buildResult(execResult, context) {
  return {
    ok: execResult.success === true,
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
  const execResult = scheduler.exec({
    command: "node",
    args: ["/opt/baseline/agent/main.mjs"],
    cwd: "/opt/baseline",
    env: { BASELINE_RUN_CONTEXT: JSON.stringify(context) },
    // 业务侧主机标识；模型通道由 daemon 注入的 OPENAI_BASE_URL/OPENAI_API_KEY 提供。
    sandboxEnv: {
      BASELINE_HOST_ID: { value: "lab-a" },
    },
    timeoutMs: 180000,
    maxOutputBytes: 65536,
    sandboxPolicy: "new",
    title: "baseline-scan",
    guestImage: "baseline-guest:t01",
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

  return result;
}

function main(payload) {
  return runScan({ reason: "manual", payload: payload ?? null });
}

scheduler.cron(
  "baseline-scan",
  "*/15 * * * *",
  function baselineScan() {
    return runScan({ reason: "cron", timezone: "Asia/Shanghai" });
  },
  { timezone: "Asia/Shanghai" }
);
