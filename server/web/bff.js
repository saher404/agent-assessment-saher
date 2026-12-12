const $ = (id) => document.getElementById(id);
let csrf = "";
let role = "";

function message(text, isError = true) {
  const el = $("message");
  el.textContent = text || "";
  el.style.color = isError ? "#a33a3a" : "#1c6b3a";
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.method && options.method !== "GET" && csrf) headers["x-csrf-token"] = csrf;
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  if (response.status === 204) return null;
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      detail = body?.error?.message ?? detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return response;
}

async function jsonApi(path, options) {
  const response = await api(path, options);
  return response.json();
}

function setLoggedIn(loggedIn) {
  $("login-panel").hidden = loggedIn;
  $("app").hidden = !loggedIn;
  $("who").hidden = !loggedIn;
  if (loggedIn) $("role-label").textContent = `角色：${role}`;
}

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text ?? "";
  return td;
}

async function loadOverview() {
  const data = await jsonApi("/api/v1/overview");
  const project = data.project;
  const wrap = $("overview");
  wrap.textContent = "";
  const p = document.createElement("p");
  p.textContent = project
    ? `项目 ${project.name ?? "-"} · 修订 ${project.current_revision ?? "-"} · Agent ${project.agent_count ?? "-"} · Scheduler ${project.scheduler_count ?? "-"}`
    : "未读取到项目";
  wrap.appendChild(p);
  for (const agent of data.agents ?? []) {
    const line = document.createElement("p");
    line.className = "muted";
    line.textContent = `· ${agent.name}（${agent.image}，scheduler ${agent.scheduler_enabled ? "enabled" : "disabled"}）`;
    wrap.appendChild(line);
  }
  for (const id of ["run-host", "case-host"]) {
    const select = $(id);
    if (select.options.length > 0) continue;
    for (const host of data.hosts ?? []) {
      const option = document.createElement("option");
      option.value = host;
      option.textContent = host;
      select.appendChild(option);
    }
  }
}

function runRow(run) {
  const tr = document.createElement("tr");
  tr.appendChild(cell(run.run_short_id ?? run.short_id ?? run.id ?? "-"));
  tr.appendChild(cell(run.agent_name ?? "-"));
  tr.appendChild(cell(run.trigger_source ?? run.trigger_kind ?? "-"));
  tr.appendChild(cell(run.status ?? "-"));
  tr.appendChild(cell(run.started_at ?? "-"));
  tr.appendChild(cell(run.duration_ms == null ? "-" : `${run.duration_ms} ms`));
  return tr;
}

async function loadRuns() {
  const data = await jsonApi("/api/v1/runs?limit=20");
  const body = $("runs").querySelector("tbody");
  body.textContent = "";
  for (const run of data.runs ?? []) body.appendChild(runRow(run));
}

async function triggerRun(agent, payload, label) {
  message(`正在触发 ${label}…`, false);
  try {
    const data = await jsonApi("/api/v1/runs", {
      method: "POST",
      body: JSON.stringify({ agent, payload: { ...payload, host_id: $("run-host").value } }),
    });
    const run = data.run ?? {};
    message(`${label} 完成：${run.status ?? "unknown"}（${run.short_id ?? run.id ?? "-"}）`, false);
    await loadRuns();
  } catch (error) {
    message(error.message);
  }
}

function reportRow(report) {
  const tr = document.createElement("tr");
  tr.appendChild(cell(report.name));
  tr.appendChild(cell(report.host ?? "-"));
  tr.appendChild(cell(report.workflow));
  tr.appendChild(cell(`${report.size} B`));
  tr.appendChild(cell(report.updated_at));
  tr.appendChild(cell(report.verdict ?? report.status ?? "-"));
  const actions = document.createElement("td");
  const download = document.createElement("a");
  download.href = `/api/v1/reports/${report.workflow}/${encodeURIComponent(report.name)}?download=1`;
  download.textContent = "下载";
  download.style.marginRight = "10px";
  actions.appendChild(download);
  const view = document.createElement("button");
  view.className = "link";
  view.textContent = "查看";
  view.onclick = async () => {
    try {
      const response = await api(`/api/v1/reports/${report.workflow}/${encodeURIComponent(report.name)}`);
      $("report-view").hidden = false;
      $("report-view").textContent = await response.text();
    } catch (error) {
      message(error.message);
    }
  };
  actions.appendChild(view);
  tr.appendChild(actions);
  return tr;
}

async function loadReports() {
  const workflow = $("report-workflow").value;
  const query = $("report-q").value.trim();
  const params = new URLSearchParams();
  if (workflow) params.set("workflow", workflow);
  if (query) params.set("q", query);
  const data = await jsonApi(`/api/v1/reports${params.toString() ? `?${params}` : ""}`);
  const body = $("reports").querySelector("tbody");
  body.textContent = "";
  for (const report of data.reports ?? []) body.appendChild(reportRow(report));
}

async function submitCase(action, form) {
  const caseId = $("case-id").value.trim();
  const reason = $("case-reason").value.trim();
  const hostId = $("case-host").value;
  const revision = Number($("case-revision").value) || 1;
  if (!caseId || !reason) {
    message("请填写案件 ID 与原因");
    return;
  }
  message(`正在提交 ${action}…`, false);
  try {
    const data = await jsonApi(`/api/v1/cases/${encodeURIComponent(caseId)}/${action}`, {
      method: "POST",
      body: JSON.stringify({ reason, revision, hostId }),
    });
    message(`已提交：${data.run?.status ?? "unknown"}`, false);
    await loadRuns();
  } catch (error) {
    message(error.message);
  }
  form.reset();
}

async function restoreSession() {
  try {
    const data = await jsonApi("/api/v1/session");
    csrf = data.csrf;
    role = data.role;
    setLoggedIn(true);
    await Promise.all([loadOverview(), loadRuns(), loadReports()]);
  } catch {
    setLoggedIn(false);
  }
}

restoreSession();

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  message("");
  try {
    const data = await jsonApi("/api/v1/session", {
      method: "POST",
      body: JSON.stringify({ token: $("token").value }),
    });
    csrf = data.csrf;
    role = data.role;
    setLoggedIn(true);
    await Promise.all([loadOverview(), loadRuns(), loadReports()]);
  } catch (error) {
    message(error.message);
  }
});

$("logout").addEventListener("click", async () => {
  try {
    await api("/api/v1/session", { method: "DELETE" });
  } catch {
    // ignore
  }
  csrf = "";
  role = "";
  setLoggedIn(false);
});

$("run-baseline").addEventListener("click", () => triggerRun("baseline-scanner", {}, "基线巡检"));
$("run-triage").addEventListener("click", () => triggerRun("host-triage", {}, "应急轮询"));
$("refresh-runs").addEventListener("click", () => loadRuns().catch((error) => message(error.message)));
$("refresh-reports").addEventListener("click", () => loadReports().catch((error) => message(error.message)));
$("report-workflow").addEventListener("change", () => loadReports().catch((error) => message(error.message)));
$("report-q").addEventListener("keydown", (event) => {
  if (event.key === "Enter") loadReports().catch((error) => message(error.message));
});

$("case-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = event.submitter?.dataset?.action ?? "confirm";
  submitCase(action, event.currentTarget);
});
