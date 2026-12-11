// 控制台前端（无框架）：令牌保存在 sessionStorage；所有调用走同源 API。
const CSRF_KEY = "control-plane-csrf";
const state = { csrf: sessionStorage.getItem(CSRF_KEY) || "" };

const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $("status").textContent = text;
}

function showError(message) {
  const box = $("error");
  box.textContent = message;
  box.hidden = false;
  setTimeout(() => {
    box.hidden = true;
  }, 6000);
}

async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(method !== "GET" && state.csrf ? { "x-csrf-token": state.csrf } : {}),
      ...(options.headers || {}),
    },
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message = payload?.error?.message || payload?.error?.kind || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

async function loadDevices() {
  const { devices } = await api("/api/v1/devices");
  const rows = $("device-rows");
  rows.textContent = "";
  for (const device of devices) {
    const tr = document.createElement("tr");
    const cells = [device.hostId, device.platform, device.state, device.lastSeenAt ?? "-"];
    for (const value of cells) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    const actions = document.createElement("td");
    if (device.state === "pending") {
      const approve = document.createElement("button");
      approve.textContent = "批准";
      approve.onclick = async () => {
        try {
          await api(`/api/v1/devices/${device.hostId}/approve`, { method: "POST", body: JSON.stringify({}) });
          await loadDevices();
        } catch (error) {
          showError(error.message);
        }
      };
      actions.appendChild(approve);
    } else if (device.state === "approved") {
      const revoke = document.createElement("button");
      revoke.textContent = "撤销";
      revoke.onclick = async () => {
        const reason = prompt("撤销原因（可留空）") || "";
        try {
          await api(`/api/v1/devices/${device.hostId}/revoke`, {
            method: "POST",
            body: JSON.stringify({ reason }),
          });
          await loadDevices();
        } catch (error) {
          showError(error.message);
        }
      };
      actions.appendChild(revoke);

      const rotate = document.createElement("button");
      rotate.textContent = "轮换证书";
      rotate.onclick = async () => {
        const fingerprint = prompt("新的设备证书 SHA-256 指纹") || "";
        if (!fingerprint) return;
        try {
          await api(`/api/v1/devices/${device.hostId}/rotate-certificate`, {
            method: "POST",
            body: JSON.stringify({ fingerprint }),
          });
          await loadDevices();
        } catch (error) {
          showError(error.message);
        }
      };
      actions.appendChild(rotate);
    }
    tr.appendChild(actions);
    rows.appendChild(tr);
  }
}

async function loadTasks() {
  const { tasks } = await api("/api/v1/tasks");
  const rows = $("task-rows");
  rows.textContent = "";
  for (const task of tasks) {
    const tr = document.createElement("tr");
    const cells = [task.taskId, task.workflow, task.status, task.hostIds.join(", ")];
    for (const value of cells) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    const actions = document.createElement("td");
    const view = document.createElement("button");
    view.textContent = "查看报告";
    view.onclick = async () => {
      try {
        const markdown = await api(`/api/v1/tasks/${task.taskId}/report?format=md`);
        $("report").textContent = markdown;
      } catch (error) {
        showError(error.message);
      }
    };
    actions.appendChild(view);
    if (!["succeeded", "failed", "partial", "cancelled", "timed_out"].includes(task.status)) {
      const cancel = document.createElement("button");
      cancel.textContent = "取消";
      cancel.onclick = async () => {
        try {
          await api(`/api/v1/tasks/${task.taskId}/cancel`, { method: "POST", body: JSON.stringify({}) });
          await loadTasks();
        } catch (error) {
          showError(error.message);
        }
      };
      actions.appendChild(cancel);
    }
    tr.appendChild(actions);
    rows.appendChild(tr);
  }
}

async function loadAlerts() {
  const { reports } = await api("/api/v1/alerts/reports");
  const rows = $("alert-rows");
  rows.textContent = "";
  for (const report of reports) {
    const tr = document.createElement("tr");
    const cells = [
      report.name,
      report.input ?? "-",
      report.kept ?? "-",
      report.suppressed ?? "-",
      Object.entries(report.suppressed_by_reason || {})
        .map(([reason, count]) => `${reason}:${count}`)
        .join(", ") || "-",
    ];
    for (const value of cells) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.appendChild(td);
    }
    const actions = document.createElement("td");
    const view = document.createElement("button");
    view.textContent = "查看";
    view.onclick = async () => {
      try {
        const detail = await api(`/api/v1/alerts/reports/${encodeURIComponent(report.name)}`);
        $("alert-detail").textContent = JSON.stringify(
          detail.records.map((item) => ({
            alert_id: item.alert_id,
            severity: item.severity,
            decision: item.decision,
            reason: item.reason,
          })),
          null,
          2
        );
      } catch (error) {
        showError(error.message);
      }
    };
    actions.appendChild(view);
    if (task.status === "succeeded") {
      const review = document.createElement("button");
      review.textContent = "模型研判";
      review.onclick = async () => {
        try {
          const hostId = task.hostIds.find((host) => task.hosts[host]?.status === "succeeded");
          const result = await api(`/api/v1/tasks/${task.taskId}/review`, {
            method: "POST",
            body: JSON.stringify({ hostId }),
          });
          $("report").textContent = JSON.stringify(result, null, 2);
        } catch (error) {
          showError(error.message);
        }
      };
      actions.appendChild(review);
    }
    tr.appendChild(actions);
    rows.appendChild(tr);
  }
}

async function loadAudit() {
  const { rows } = await api("/api/v1/audit?limit=50");
  const body = $("audit-rows");
  body.textContent = "";
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const value of [row.at, row.action, row.host_id ?? "-", row.actor ?? "-", row.detail ?? ""]) {
      const td = document.createElement("td");
      td.textContent = String(value);
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
}

function showApp() {
  $("login").hidden = true;
  $("logout").hidden = false;
  $("app").hidden = false;
  setStatus("已登录");
  loadDevices().catch((error) => showError(error.message));
  loadTasks().catch((error) => showError(error.message));
  loadAlerts().catch((error) => showError(error.message));
  loadAudit().catch((error) => showError(error.message));
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const response = await fetch("/api/v1/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: $("token").value.trim() }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
    state.csrf = payload.csrf;
    sessionStorage.setItem(CSRF_KEY, state.csrf);
    $("token").value = "";
    showApp();
  } catch (error) {
    showError(error.message);
  }
});

$("logout").addEventListener("click", async () => {
  try {
    await api("/api/v1/session", { method: "DELETE" });
  } catch (error) {
    showError(error.message);
  }
  state.csrf = "";
  sessionStorage.removeItem(CSRF_KEY);
  location.reload();
});

for (const button of document.querySelectorAll("nav button")) {
  button.addEventListener("click", () => {
    for (const section of ["devices", "tasks", "alerts", "audit"]) {
      $(section).hidden = section !== button.dataset.tab;
    }
  });
}

$("refresh-devices").addEventListener("click", () => loadDevices().catch((error) => showError(error.message)));
$("refresh-tasks").addEventListener("click", () => loadTasks().catch((error) => showError(error.message)));
$("refresh-alerts").addEventListener("click", () => loadAlerts().catch((error) => showError(error.message)));
$("refresh-audit").addEventListener("click", () => loadAudit().catch((error) => showError(error.message)));

$("device-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/v1/devices/request", {
      method: "POST",
      body: JSON.stringify({
        hostId: $("device-host").value.trim(),
        platform: $("device-platform").value,
        agentVersion: $("device-version").value.trim(),
      }),
    });
    $("device-host").value = "";
    await loadDevices();
  } catch (error) {
    showError(error.message);
  }
});

$("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const hostIds = $("task-hosts")
    .value.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const workflow = $("task-workflow").value;
  const scope = {};
  if (workflow === "host-triage") {
    const caseId = (prompt("案件 ID（IR- 前缀）") || "").trim();
    if (!caseId) return;
    const toUtc = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");
    const now = new Date();
    const start = (prompt("窗口开始（UTC，YYYY-MM-DDTHH:MM:SSZ）", toUtc(new Date(now.getTime() - 3600 * 1000))) || "").trim();
    const end = (prompt("窗口结束（UTC，YYYY-MM-DDTHH:MM:SSZ）", toUtc(now)) || "").trim();
    const accounts = (prompt("允许出现的账号（逗号分隔）", "root") || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    scope.case_id = caseId;
    scope.revision = 1;
    scope.window = { start, end };
    scope.groups = ["auth", "activity"];
    scope.allowed_accounts = accounts;
  }
  try {
    await api("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify({
        workflow,
        hostIds,
        policyVersion: $("task-policy").value.trim(),
        scope,
      }),
    });
    await loadTasks();
  } catch (error) {
    showError(error.message);
  }
});

if (state.csrf) showApp();
