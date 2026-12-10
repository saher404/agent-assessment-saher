// 定时业务闭环（T07）：GetSnapshot → 校验 → 初判 → 模型规划 → 可选补证 → 重判 → 事务提交 → 报告。
// Guest 内运行；状态在持久工作区（/workspace/state），报告在其 reports 子目录。

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

import { GatewayError, createGateway } from "./gateway.mjs";
import {
  ModelError,
  analyzeFindings,
  createLiveAdapter,
  loadAnalysisSchema,
  loadPlanSchema,
  planNextStep,
} from "./model.mjs";
import { Store, nowIso } from "./store.mjs";
import { flushReports } from "./report.mjs";
import { evaluate, loadInventory, loadRules } from "./rules.mjs";
import { SchemaError, ValidationError, assertSchema, validate } from "./validate.mjs";

export const WORKFLOW_VERSION = "0.2.0";

export function loadAssets(root) {
  const inventory = loadInventory(path.join(root, "knowledge", "assets.yml"));
  const rules = loadRules(path.join(root, "knowledge", "rules.yml"));
  const snapshotSchema = JSON.parse(readFileSync(path.join(root, "schemas", "snapshot.schema.json"), "utf8"));
  const planSchema = loadPlanSchema(
    JSON.parse(readFileSync(path.join(root, "schemas", "model-plan.schema.json"), "utf8"))
  );
  const analysisSchema = loadAnalysisSchema(
    JSON.parse(readFileSync(path.join(root, "schemas", "baseline-analysis.schema.json"), "utf8"))
  );
  const prompt = readFileSync(path.join(root, "agent", "prompts", "triage.md"), "utf8");
  const analysisPrompt = readFileSync(path.join(root, "agent", "prompts", "analysis.md"), "utf8");
  assertSchema(snapshotSchema);
  return { inventory, rules, snapshotSchema, planSchema, analysisSchema, prompt, analysisPrompt };
}

function snapshotMeta(snapshot) {
  return {
    snapshot_id: snapshot.snapshot_id,
    seq: snapshot.seq,
    policy_version: snapshot.policy_version,
    host_id: snapshot.host_id,
    captured_at: snapshot.captured_at,
  };
}

function buildAnalysisContext({ snapshot, evaluation, transitions, evidenceIds }) {
  return {
    case: {
      host_id: snapshot.host_id,
      snapshot_id: snapshot.snapshot_id,
      seq: snapshot.seq,
      captured_at: snapshot.captured_at,
      collection_status: snapshot.collection_status,
      policy_version: snapshot.policy_version,
      rules_version: evaluation.rules_version,
      inventory_version: snapshot.inventory_version,
    },
    checks: evaluation.checks.map((check) => ({
      asset_key: check.asset_key,
      check_id: check.check_id,
      verdict: check.verdict,
      rule_ids: check.rule_ids,
      missing: check.missing,
      observed: {
        bindings: check.observed?.bindings ?? [],
        coverage: check.observed?.coverage ?? null,
      },
      expected: check.expected,
      transition: transitions.find((item) => item.asset_key === check.asset_key)?.transition ?? "none",
    })),
    evidence_ids: evidenceIds,
    known_limitations: [
      "公网可达性未核验：宿主防火墙、安全组、负载均衡不在证据内",
      "采集器只覆盖自管 Compose 资产，宿主进程/K8s/云服务不在范围内",
    ],
  };
}

function buildModelContext({ snapshot, evaluation, allowedActions, evidenceIds }) {
  return {
    case: {
      host_id: snapshot.host_id,
      snapshot_id: snapshot.snapshot_id,
      seq: snapshot.seq,
      captured_at: snapshot.captured_at,
      collection_status: snapshot.collection_status,
      policy_version: snapshot.policy_version,
      inventory_version: snapshot.inventory_version,
    },
    checks: evaluation.checks.map((check) => ({
      asset_key: check.asset_key,
      check_id: check.check_id,
      verdict: check.verdict,
      rule_ids: check.rule_ids,
      missing: check.missing,
      observed: {
        bindings: check.observed?.bindings ?? [],
        coverage: check.observed?.coverage ?? null,
      },
      expected: check.expected,
    })),
    allowed_actions: allowedActions,
    evidence_ids: evidenceIds,
  };
}

function errorCallFromModelError(error) {
  return {
    call_id: error.details?.callId ?? `model-error-${randomUUID()}`,
    model: error.details?.model ?? null,
    response_id: error.details?.responseId ?? null,
    outcome: "error",
    error_class: error.kind,
    usage: null,
    started_at: error.details?.startedAt ?? null,
    finished_at: error.details?.finishedAt ?? null,
  };
}

export async function runWorkflow({
  gateway,
  model,
  store,
  assets,
  hostId,
  selector = { latest: true },
  now = nowIso(),
  reportDir,
  appRunId = `baseline-${now.replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`,
  trigger = { kind: "cron" },
  replayClock = "wall",
  logger = () => {},
}) {
  const attemptId = store.createAttempt({ appRunId, startedAt: now, trigger });
  const rpcCalls = [];
  const modelCalls = [];
  const evidenceIds = [];
  let snapshot = null;
  let snapshotSha = null;

  try {
    const fetched = await gateway.getSnapshot(selector, { hostId });
    snapshot = fetched.snapshot;
    snapshotSha = fetched.sha256;
    rpcCalls.push(fetched.call);
    evidenceIds.push(snapshot.snapshot_id);

    validate(snapshot, assets.snapshotSchema);

    // 回放历史快照时用采集时刻作为判定时钟，避免把历史样本误判为过期。
    const clock = replayClock === "snapshot" ? snapshot.captured_at : now;

    const evaluation = evaluate({
      snapshot,
      inventory: assets.inventory,
      rules: assets.rules,
      now: clock,
      priorByAsset: store.priorByAsset(),
    });

    const needsReview = evaluation.checks.some((check) => check.verdict === "REVIEW");
    const allowedActions = needsReview
      ? ["summarize", "read_previous", "read_change", "human_review"]
      : ["summarize", "human_review"];

    const context = buildModelContext({ snapshot, evaluation, allowedActions, evidenceIds });
    const { plan, call } = await planNextStep({
      adapter: model,
      schema: assets.planSchema,
      systemPrompt: assets.prompt,
      context,
      allowedActions,
      evidenceIds,
    });
    modelCalls.push(call);

    // 最多一次追加业务 RPC；补证只解释上下文，最终判定仍由确定性判据给出。
    let supplement = null;
    if (plan.action === "read_previous") {
      const previous = await gateway.getSnapshot({ previousOf: snapshot.snapshot_id }, { hostId });
      rpcCalls.push(previous.call);
      supplement = { method: "GetSnapshot", previous_of: snapshot.snapshot_id, evidence_id: previous.evidenceId };
      evidenceIds.push(previous.evidenceId);
    } else if (plan.action === "read_change") {
      const targetCheck = evaluation.checks.find((check) => check.verdict === "REVIEW") ?? evaluation.checks[0];
      if (targetCheck) {
        const change = await gateway.getChangeRecord({
          hostId,
          snapshotId: snapshot.snapshot_id,
          project: targetCheck.project,
          service: targetCheck.service,
        });
        rpcCalls.push(change.call);
        supplement = { method: "GetChangeRecord", evidence_id: change.evidenceId };
        evidenceIds.push(change.evidenceId);
      }
    }

    const finalEvaluation = evaluate({
      snapshot,
      inventory: assets.inventory,
      rules: assets.rules,
      now: clock,
      priorByAsset: store.priorByAsset(),
    });

    const transitions = store.applyEvaluation({
      attemptId,
      evaluation: { snapshot: snapshotMeta(snapshot), checks: finalEvaluation.checks },
      now,
      rpcCalls,
      modelCalls,
    });

    // 研判阶段：模型基于已提交事实做解释/风险分析；失败不覆盖规则结论。
    let modelAnalysis = null;
    let analysisError = null;
    try {
      const context = buildAnalysisContext({
        snapshot,
        evaluation: finalEvaluation,
        transitions,
        evidenceIds,
      });
      const { analysis, call: analysisCall } = await analyzeFindings({
        adapter: model,
        schema: assets.analysisSchema,
        systemPrompt: assets.analysisPrompt,
        context,
      });
      modelAnalysis = analysis;
      store.recordAnalysis({ attemptId, analysis, modelCall: analysisCall, now });
    } catch (error) {
      if (error instanceof ModelError) {
        analysisError = { error_class: error.kind, message: error.message };
        store.recordAnalysis({
          attemptId,
          errorClass: error.kind,
          message: error.message,
          modelCall: errorCallFromModelError(error),
          now,
        });
      } else {
        throw error;
      }
    }

    store.finishAttempt({
      attemptId,
      runStatus: "success",
      snapshotId: snapshot.snapshot_id,
      snapshotSha256: snapshotSha,
      policyVersion: snapshot.policy_version,
      rulesVersion: finalEvaluation.rules_version,
      finishedAt: now,
    });
    const reports = flushReports(store, reportDir, attemptId);

    const summary = {
      ok: true,
      workflow: "baseline",
      workflow_version: WORKFLOW_VERSION,
      app_run_id: appRunId,
      attempt_id: attemptId,
      snapshot_id: snapshot.snapshot_id,
      snapshot_sha256: snapshotSha,
      policy_version: snapshot.policy_version,
      rules_version: finalEvaluation.rules_version,
      checks: finalEvaluation.checks.map((check) => ({
        asset_key: check.asset_key,
        verdict: check.verdict,
        rule_ids: check.rule_ids,
        missing: check.missing,
        close_eligible: check.close_eligible,
        transition: transitions.find((item) => item.asset_key === check.asset_key)?.transition ?? "none",
      })),
      model_plan: plan,
      supplement,
      rpc_calls: rpcCalls.map((call) => ({
        call_id: call.call_id,
        method: call.method,
        status: call.status,
        evidence_id: call.evidence_id,
      })),
      model_call: {
        call_id: call.call_id,
        model: call.model,
        response_id: call.response_id,
      },
      model_analysis: modelAnalysis ? { ok: true } : { ok: false, error_class: analysisError?.error_class ?? null },
      reports,
    };
    logger("baseline workflow succeeded", {
      app_run_id: appRunId,
      snapshot_id: snapshot.snapshot_id,
      verdicts: summary.checks.map((check) => check.verdict),
    });
    return { exitCode: 0, summary, attemptId };
  } catch (error) {
    if (error instanceof ModelError) {
      modelCalls.push(errorCallFromModelError(error));
      store.recordDiagnostics({ attemptId, rpcCalls, modelCalls });
      store.finishAttempt({
        attemptId,
        runStatus: "incomplete",
        errorClass: error.kind,
        message: error.message,
        snapshotId: snapshot?.snapshot_id ?? null,
        snapshotSha256: snapshotSha,
        finishedAt: now,
      });
      return {
        exitCode: 3,
        attemptId,
        error: { error_class: error.kind, message: error.message, call_id: error.details?.callId ?? null },
      };
    }
    if (error instanceof GatewayError) {
      rpcCalls.push({
        call_id: error.details?.call_id ?? `call-error-${randomUUID()}`,
        method: error.details?.method ?? "unknown",
        status: error.details?.status ?? null,
        error_class: error.kind,
        duration_ms: error.details?.duration_ms ?? null,
        evidence_id: null,
      });
      store.recordDiagnostics({ attemptId, rpcCalls, modelCalls });
      store.finishAttempt({
        attemptId,
        runStatus: "incomplete",
        errorClass: error.kind,
        message: error.message,
        snapshotId: snapshot?.snapshot_id ?? null,
        snapshotSha256: snapshotSha,
        finishedAt: now,
      });
      return {
        exitCode: 3,
        attemptId,
        error: { error_class: error.kind, message: error.message, call_id: error.details?.call_id ?? null },
      };
    }
    if (error instanceof ValidationError || error instanceof SchemaError) {
      store.recordDiagnostics({ attemptId, rpcCalls, modelCalls });
      store.finishAttempt({
        attemptId,
        runStatus: "incomplete",
        errorClass: "invalid_input",
        message: error.message,
        snapshotId: snapshot?.snapshot_id ?? null,
        snapshotSha256: snapshotSha,
        finishedAt: now,
      });
      return {
        exitCode: 2,
        attemptId,
        error: { error_class: "invalid_input", message: error.message, call_id: null },
      };
    }
    throw error;
  }
}

export async function runCli(env = process.env) {
  const root = env.BASELINE_AGENT_ROOT || "/opt/baseline";
  const hostId = env.BASELINE_HOST_ID || "lab-a";
  const stateDir = env.BASELINE_STATE_DIR || "/workspace/state";
  const reportDir = env.BASELINE_REPORTS_DIR || path.join(stateDir, "reports");
  mkdirSync(stateDir, { recursive: true });

  const assets = loadAssets(root);
  const store = new Store(path.join(stateDir, "state.db"));
  const appRunId = `baseline-${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`;
  const gateway = createGateway({
    baseUrl: env.BASELINE_GATEWAY_URL,
    token: env.BASELINE_CAPSET_TOKEN,
    appRunId,
    timeoutMs: Number(env.BASELINE_GATEWAY_TIMEOUT_MS ?? 5000),
  });
  const model = createLiveAdapter({
    baseUrl: env.OPENAI_BASE_URL,
    apiKey: env.OPENAI_API_KEY,
    model: env.BASELINE_MODEL || "deepseek-flash",
    timeoutMs: Number(env.BASELINE_MODEL_TIMEOUT_MS ?? 60000),
  });
  const selector = env.BASELINE_SNAPSHOT_ID
    ? { snapshotId: env.BASELINE_SNAPSHOT_ID }
    : { latest: true };
  const replayClock = env.BASELINE_SNAPSHOT_ID && env.BASELINE_REPLAY_CLOCK !== "wall" ? "snapshot" : "wall";

  try {
    const result = await runWorkflow({
      gateway,
      model,
      store,
      assets,
      hostId,
      selector,
      reportDir,
      appRunId,
      trigger: { kind: env.BASELINE_TRIGGER || "cron", snapshot_selector: selector },
      replayClock,
      logger: (message, payload) => console.error(JSON.stringify({ message, payload })),
    });
    if (result.summary) console.log(JSON.stringify(result.summary));
    else console.log(JSON.stringify({ ok: false, app_run_id: appRunId, ...result.error }));
    return result.exitCode;
  } finally {
    store.close();
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  runCli()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error_class: "internal", message: String(error?.message ?? error) }));
      process.exit(1);
    });
}
