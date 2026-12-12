// host-triage 业务入口（IR-T4）：点击后独立采集最近 24 小时证据 → 取 auth → 规则初判 → 模型补证（最多两次）→ 报告。
// 也承载人工确认/重开（同一状态库，留存操作者与所据修订）。

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

import { ModelError, createLiveAdapter } from "../model.mjs";
import { nowIso } from "../store.mjs";
import { createTriageGateway } from "./gateway.mjs";
import {
  analyzeTriage,
  buildTriageAnalysisContext,
  loadTriageAnalysisSchema,
  loadTriagePlanSchema,
  planTriage,
} from "./model.mjs";
import { buildTriageReport, flushTriageReports, writeEmptyCheck } from "./report.mjs";
import { runInvestigation } from "./investigation.mjs";
import { evaluateTriage, loadTriageRules } from "./rules.mjs";
import { TriageStore } from "./store.mjs";
import { collectFreshCase } from "./publication.mjs";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

export const WORKFLOW_VERSION = "0.1.0";

export function loadTriageAssets(root = ROOT) {
  return {
    rules: loadTriageRules(path.join(root, "knowledge", "triage-rules.yml")),
    planSchema: loadTriagePlanSchema(
      JSON.parse(readFileSync(path.join(root, "schemas", "triage-plan.schema.json"), "utf8"))
    ),
    analysisSchema: loadTriageAnalysisSchema(
      JSON.parse(readFileSync(path.join(root, "schemas", "triage-analysis.schema.json"), "utf8"))
    ),
    prompt: readFileSync(path.join(root, "agent", "triage", "prompts", "triage.md"), "utf8"),
    analysisPrompt: readFileSync(path.join(root, "agent", "triage", "prompts", "analysis.md"), "utf8"),
  };
}

function errorModelCall(error) {
  return {
    call_id: error.details?.callId ?? `model-error-${randomUUID()}`,
    model: error.details?.model ?? null,
    response_id: error.details?.responseId ?? null,
    action: null,
    outcome: "error",
    error_class: error.kind,
    started_at: error.details?.startedAt ?? null,
    finished_at: error.details?.finishedAt ?? null,
  };
}

export function allowedActionsFor(packages) {
  const actions = ["summarize", "human_review"];
  if (packages.activity?.document?.coverage_detail?.status !== "complete") actions.push("read_activity");
  if (packages.maintenance?.document?.coverage_detail?.status !== "complete") actions.push("read_maintenance");
  return actions;
}

function caseDocumentOf(summary, hostId) {
  return {
    case_id: summary.case_id,
    host_id: hostId,
    revision: summary.revision,
    window: summary.window,
    clue: summary.clue,
    status: "open",
  };
}

export function assertCaseHost(summary, hostId) {
  // fail-closed：摘要缺少 host_id 时无法证明归属，宁可不处理也不跨主机取证。
  if (!summary || typeof summary.host_id !== "string" || summary.host_id.length === 0) {
    const error = new Error("案件摘要缺少 host_id，拒绝处理");
    error.kind = "invalid_input";
    throw error;
  }
  if (summary.host_id !== hostId) {
    const error = new Error(`案件 ${summary.case_id} 属于主机 ${summary.host_id}，不能由 ${hostId} 处理`);
    error.kind = "forbidden";
    throw error;
  }
}

// 一个操作对应一次独立发布。既不查询队列游标，也不推进其他人工案件的游标。
export async function runOnDemand({ publish, now = nowIso(), ...options }) {
  try {
    const { summary, listCall } = await collectFreshCase({ ...options, publish, now });
    return await runCase({ ...options, summary, now, listCall, independent: true });
  } catch (error) {
    return { ok: false, error_class: error?.kind ?? "unavailable", message: "无法取得本次调查的授权证据" };
  }
}

export async function runCase({
  gateway,
  adapter,
  store,
  rules,
  planSchema,
  analysisSchema,
  prompt,
  analysisPrompt,
  hostId,
  summary,
  reportDir,
  now = nowIso(),
  appRunId,
  independent = false,
  analysisAdapter = adapter,
  listCall,
}) {
  try {
    assertCaseHost(summary, hostId);
  } catch (error) {
    return {
      ok: false,
      case_id: summary?.case_id ?? null,
      revision: summary?.revision ?? null,
      error_class: error.kind ?? "forbidden",
      message: String(error.message ?? error),
    };
  }

  const attempt = store.beginAttempt({
    appRunId,
    hostId,
    caseId: summary.case_id,
    revision: summary.revision,
    rulesVersion: rules.version,
    startedAt: now,
    trigger: { kind: "triage", case_id: summary.case_id, revision: summary.revision },
  });
  if (attempt.existing && attempt.report) {
    return {
      ok: true,
      duplicate: true,
      case_id: summary.case_id,
      revision: summary.revision,
      report_id: attempt.report.report_id,
    };
  }

  const attemptId = attempt.attemptId;
  const rpcCalls = listCall ? [listCall] : [];
  const modelCalls = [];
  const packages = {};
  const caseDocument = caseDocumentOf(summary, hostId);
  const loginHistory = store.priorLoginObservations({
    hostId,
    before: summary.window?.start ?? "",
  });

  const fetchGroup = async (group) => {
    const fetched = await gateway.getCaseEvidence({hostId, caseId: summary.case_id, revision: summary.revision, group});
    const { document, sha256, call } = fetched;
    if (independent && (document.host_id !== hostId || document.case_id !== summary.case_id ||
        document.revision !== summary.revision || document.group !== group ||
        document.window?.start !== summary.window.start || document.window?.end !== summary.window.end)) {
      throw Object.assign(new Error("证据与本次调查不匹配"), {kind: "integrity"});
    }
    rpcCalls.push(call);
    return { package: { document, sha256 }, call };
  };
  const evaluate = () => evaluateTriage({ caseDocument, packages, rules, loginHistory });
  try {
    packages.auth = (await fetchGroup("auth")).package;
    const investigation = await runInvestigation({
      maxRounds: rules.maxSupplementRpc,
      packages,
      allowedActionsFor,
      plan: async (input) => {
        try {
          const planned = await planTriage({
            adapter, schema: planSchema, systemPrompt: prompt, caseDocument,
            evaluation: input.evaluation, evidenceIds: input.evidenceIds, allowedActions: input.allowedActions,
          });
          modelCalls.push(planned.call);
          return planned;
        } catch (error) {
          if (!independent || !(error instanceof ModelError)) throw error;
          modelCalls.push(errorModelCall(error));
          return { plan: { action: "human_review", reason: "规划不可用，按固定范围补齐证据" }, call: null };
        }
      },
      fetchGroup,
      evaluate,
    });
    // 人工调查固定覆盖三组。模型可决定先补哪组，提前停止也不会漏掉剩余证据。
    if (independent) {
      for (const group of ["activity", "maintenance"]) {
        if (!packages[group]) packages[group] = (await fetchGroup(group)).package;
      }
    }
    const evaluation = independent ? evaluate() : investigation.evaluation;
    const lastPlan = investigation.lastPlan;
    const lastCall = investigation.lastCall;
    const supplements = independent ? Object.keys(packages).length - 1 : investigation.supplements;

    // 研判阶段：模型基于已提交事实做解释/假设/影响；失败不改变规则结论。
    let modelAnalysis = null;
    let analysisError = null;
    try {
      const analysisContext = buildTriageAnalysisContext({
        caseDocument,
        evaluation,
        evidenceIds: Object.values(packages).map((item) => item.document.package_id),
        investigation: {
          rounds: investigation.trace.length,
          stop_reason: investigation.stopReason,
          hypotheses: investigation.hypotheses,
        },
      });
      const { analysis, call } = await analyzeTriage({
        adapter: analysisAdapter,
        schema: analysisSchema,
        systemPrompt: analysisPrompt,
        context: analysisContext,
      });
      modelAnalysis = analysis;
      modelCalls.push(call);
    } catch (error) {
      if (error instanceof ModelError) {
        analysisError = { error_class: error.kind, message: error.message };
        modelCalls.push(errorModelCall(error));
      } else {
        throw error;
      }
    }

    const report = buildTriageReport({
      appRunId,
      caseDocument,
      evaluation,
      packages,
      generatedAt: independent ? nowIso() : now,
      independent,
      caseStatus: store.getCaseState({ hostId, caseId: summary.case_id })?.status ?? "open",
      modelAnalysis,
      analysisError,
      modelCall: lastCall
        ? {
            call_id: lastCall.call_id,
            model: lastCall.model ?? null,
            response_id: lastCall.response_id ?? null,
            action: lastPlan.action,
          }
        : null,
      rpcCalls: rpcCalls.map((call) => ({
        call_id: call.call_id,
        method: call.method,
        status: call.status,
        evidence_id: call.evidence_id ?? null,
      })),
    });

    store.recordOutcome({
      attemptId,
      hostId,
      caseId: summary.case_id,
      revision: summary.revision,
      rulesVersion: rules.version,
      reportDocument: report,
      publishSeq: independent ? null : summary.publish_seq,
      rpcCalls,
      modelCalls,
      now,
    });
    const reports = flushTriageReports(store, reportDir, {
      hostId,
      caseId: summary.case_id,
    });

    return {
      ok: true,
      duplicate: false,
      ...(independent ? { host_id: hostId } : {}),
      app_run_id: appRunId,
      case_id: summary.case_id,
      revision: summary.revision,
      verdict: evaluation.verdict,
      report_id: report.report_id,
      supplement_rpc: supplements,
      rpc_calls: rpcCalls.length,
      model_calls: modelCalls.length,
      investigation: {
        rounds: investigation.trace.length,
        stop_reason: investigation.stopReason,
        hypotheses: investigation.hypotheses.length,
      },
      model_analysis: modelAnalysis ? { ok: true } : { ok: false, error_class: analysisError?.error_class ?? null },
      reports,
    };
  } catch (error) {
    const errorClass = error?.kind ?? "internal";
    store.recordFailure({
      attemptId,
      errorClass,
      message: String(error?.message ?? error),
      now,
    });
    return {
      ok: false,
      case_id: summary.case_id,
      revision: summary.revision,
      error_class: errorClass,
      message: String(error?.message ?? error),
      call_id: error?.details?.call_id ?? null,
    };
  }
}

export async function runPoll({
  gateway,
  adapter,
  store,
  rules,
  planSchema,
  analysisSchema,
  prompt,
  analysisPrompt,
  hostId,
  reportDir,
  now = nowIso(),
  appRunId = `triage-${now.replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`,
  limit = 5,
  maxCases = 5,
}) {
  const cursorRow = store.getCursor(hostId);
  const cursor = cursorRow ? String(cursorRow.last_publish_seq) : "";
  let page;
  try {
    page = await gateway.listCases({ hostId, cursor, limit });
  } catch (error) {
    return {
      ok: false,
      idle: false,
      error_class: error?.kind ?? "internal",
      message: String(error?.message ?? error),
      call_id: error?.details?.call_id ?? null,
    };
  }

  const cases = page.cases.slice(0, maxCases);
  if (cases.length === 0) {
    const reports = writeEmptyCheck(reportDir, { hostId, appRunId, now, cursor: cursorRow?.last_publish_seq ?? 0, page });
    return {
      ok: true,
      idle: true,
      host_id: hostId,
      app_run_id: appRunId,
      report_id: appRunId,
      reports,
      cursor: cursorRow?.last_publish_seq ?? 0,
      next_cursor: page.next_cursor ?? "",
      total: page.total ?? 0,
    };
  }

  const results = [];
  for (const summary of cases) {
    const result = await runCase({
      gateway,
      adapter,
      store,
      rules,
      planSchema,
      analysisSchema,
      prompt,
      analysisPrompt,
      hostId,
      summary,
      reportDir,
      now,
      appRunId,
    });
    results.push(result);
    if (!result.ok) {
      // The head case is retried on the next poll by design; make that visible instead of silent.
      const blocked = {
        case_id: result.case_id ?? summary.case_id,
        revision: result.revision ?? summary.revision,
        error_class: result.error_class ?? "internal",
      };
      console.error(JSON.stringify({ event: "case_blocked_at_head", ...blocked }));
      return {
        ok: false,
        idle: false,
        cursor: cursorRow?.last_publish_seq ?? 0,
        blocked_case: blocked,
        results,
      };
    }
  }
  return { ok: true, idle: false, results };
}

export function applyManualAction({ store, hostId, caseId, action, operatorRef, reason, revision }) {
  if (typeof operatorRef !== "string" || operatorRef.length === 0) {
    throw new Error("必须提供操作者代号");
  }
  if (action !== "confirm" && action !== "reopen") {
    throw new Error("action 只能是 confirm 或 reopen");
  }
  return store.recordManualAction({
    hostId,
    caseId,
    action,
    operatorRef,
    reason: reason ?? null,
    basedOnRevision: revision,
  });
}

export async function runCli(env = process.env) {
  const hostId = env.TRIAGE_HOST_ID || "lab-a";
  const stateDir = env.TRIAGE_STATE_DIR || "/var/lib/triage-agent";
  const reportDir = env.TRIAGE_REPORTS_DIR || path.join(stateDir, "reports");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(reportDir, { recursive: true });

  const store = new TriageStore(path.join(stateDir, "state.db"));
  const appRunId = `triage-${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`;
  const payload = env.TRIAGE_PAYLOAD ? JSON.parse(env.TRIAGE_PAYLOAD) : {};

  try {
    if (payload.action === "confirm" || payload.action === "reopen") {
      const state = applyManualAction({
        store,
        hostId,
        caseId: payload.case_id,
        action: payload.action,
        operatorRef: payload.operator,
        reason: payload.reason,
        revision: payload.revision,
      });
      console.log(JSON.stringify({ ok: true, manual: true, case_id: payload.case_id, status: state.status }));
      return 0;
    }

    const assets = loadTriageAssets();
    const gateway = createTriageGateway({
      baseUrl: env.TRIAGE_GATEWAY_URL,
      token: env.TRIAGE_CAPSET_TOKEN,
      instance: env.TRIAGE_INSTANCE || "lab-triage",
      appRunId,
      timeoutMs: Number(env.TRIAGE_GATEWAY_TIMEOUT_MS ?? 5000),
      maxEvidenceBytes: Number(env.TRIAGE_MAX_EVIDENCE_BYTES ?? 1048576),
    });
    const modelOptions = {
      baseUrl: env.OPENAI_BASE_URL,
      apiKey: env.OPENAI_API_KEY,
      model: env.TRIAGE_MODEL || "deepseek-flash",
    };
    const adapter = createLiveAdapter({ ...modelOptions, timeoutMs: Number(env.TRIAGE_PLAN_TIMEOUT_MS ?? 15000) });
    const analysisAdapter = createLiveAdapter({ ...modelOptions, timeoutMs: Number(env.TRIAGE_MODEL_TIMEOUT_MS ?? 80000) });

    if (typeof payload.case_id === "string" && payload.case_id.length > 0) {
      const page = await gateway.listCases({ hostId, cursor: "", limit: 100, prefix: payload.case_id });
      const summary = page.cases.find((item) => item.case_id === payload.case_id);
      if (!summary) {
        console.error(JSON.stringify({ ok: false, error_class: "not_found", message: "案件不存在" }));
        return 2;
      }
      const result = await runCase({
        gateway,
        adapter,
        analysisAdapter,
        store,
        ...assets,
        hostId,
        summary,
        reportDir,
        appRunId,
      });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 3;
    }

    if (payload.action && payload.action !== "investigate") throw new Error("未知排查动作");
    const result = await runOnDemand({ gateway, adapter, analysisAdapter, store, ...assets, hostId, reportDir, appRunId });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 3;
  } finally {
    store.close();
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  runCli()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error_class: "internal", message: String(error?.message ?? error) }));
      process.exit(1);
    });
}
