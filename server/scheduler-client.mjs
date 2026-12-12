// 只调用 agent-compose scheduler 的客户端：BFF 不再直接派发 Agent 任务。
// 默认通过 docker exec 调用 CLI；容器内可用 docker.sock + Engine API（无需 docker CLI）。
import { execFile as execFileCallback } from "node:child_process";
import http from "node:http";
import { promisify } from "node:util";

const execFileDefault = promisify(execFileCallback);

export class SchedulerError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "SchedulerError";
    this.kind = kind;
  }
}

export function createCliRunner({
  execFile = execFileDefault,
  container = "agent-compose",
  workdir = "/data/work",
  cli = "agent-compose",
  timeoutMs = 240000,
  maxBuffer = 8 * 1024 * 1024,
} = {}) {
  return async (args) => {
    try {
      const { stdout } = await execFile("docker", ["exec", "-w", workdir, container, cli, ...args], {
        timeout: timeoutMs,
        maxBuffer,
      });
      return stdout;
    } catch (error) {
      const stderr = String(error.stderr ?? "").trim().slice(0, 400);
      throw new SchedulerError("unavailable", `scheduler 调用失败: ${stderr || error.message}`);
    }
  };
}

function dockerRequest({ socketPath, method, path, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      { socketPath, path, method, headers: payload ? { "content-type": "application/json", "content-length": payload.length } : {} },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error("docker API timeout")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// 通过 Docker Engine API 在 agent-compose 容器内执行 CLI；BFF 容器只需挂载 docker.sock。
export function createDockerExecRunner({
  socketPath = "/var/run/docker.sock",
  container = "agent-compose",
  workdir = "/data/work",
  cli = "agent-compose",
  timeoutMs = 240000,
} = {}) {
  async function request(method, path, body) {
    try {
      return await dockerRequest({ socketPath, method, path, body, timeoutMs });
    } catch (error) {
      throw new SchedulerError("unavailable", `docker API 调用失败: ${error.message}`);
    }
  }
  return async (args) => {
    const created = await request("POST", `/containers/${encodeURIComponent(container)}/exec`, {
      Cmd: [cli, ...args],
      WorkingDir: workdir,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
    });
    if (created.status !== 201) {
      throw new SchedulerError("unavailable", `创建 exec 失败: HTTP ${created.status}`);
    }
    let execId;
    try {
      execId = JSON.parse(created.body).Id;
    } catch {
      throw new SchedulerError("invalid_output", "docker exec 响应不是 JSON");
    }
    const started = await request("POST", `/exec/${execId}/start`, { Detach: false, Tty: true });
    if (started.status !== 200) {
      throw new SchedulerError("unavailable", `启动 exec 失败: HTTP ${started.status}`);
    }
    const inspected = await request("GET", `/exec/${execId}/json`);
    let exitCode = null;
    try {
      exitCode = JSON.parse(inspected.body).ExitCode;
    } catch {
      // 保持 unknown
    }
    if (exitCode !== 0) {
      throw new SchedulerError("unavailable", `scheduler 退出码 ${exitCode}: ${started.body.trim().slice(0, 400)}`);
    }
    return started.body;
  };
}

// 平台可能省略较大的 result_json。只提取同一运行唯一、未截断的命令回执。
function investigationReceipt(run, events) {
  const completed = events.filter(e => e.run_id === run.run_id && e.agent_name === "host-triage" &&
    e.type === "scheduler.command.completed");
  if (completed.length !== 1) return null;
  const [event] = completed;
  const meta = typeof event.payload_json === "string" ? JSON.parse(event.payload_json) : event.payload_json;
  if (meta?.success !== true || meta.exitCode !== 0 || meta.stdoutTruncated !== false) return null;
  const output = JSON.parse(event.message.trim().split("\n").at(-1));
  const {ok, host_id, case_id, app_run_id, report_id, revision, reports, duplicate} = output;
  if (!ok || duplicate !== false || !app_run_id || !/^IR-OD-[0-9a-f]{24}$/.test(case_id) || revision !== 1 ||
      !Array.isArray(reports) || !report_id || !host_id) return null;
  return {ok:true, exitCode:0, stdout:JSON.stringify({ok,host_id,case_id,app_run_id,report_id,revision,reports,duplicate})};
}

export function createSchedulerClient({ runner, ...options } = {}) {
  const runCommand = runner ?? createCliRunner(options);
  const receipts = new Map();
  async function recover(run) {
    if (run.result_json != null || run.agent_name !== "host-triage" || run.status !== "succeeded" ||
        !/^[a-f0-9]{8,128}$/.test(run.run_id) || !run.run_short_id) return run;
    try {
      const payload = typeof run.payload_json === "string" ? JSON.parse(run.payload_json) : run.payload_json;
      if (payload?.case_id || (payload?.action && payload.action !== "investigate")) return run;
      if (!receipts.has(run.run_id)) {
        if (receipts.size >= 200) receipts.delete(receipts.keys().next().value);
        receipts.set(run.run_id, call(["scheduler", "logs", run.run_id])
          .then(data => investigationReceipt(run, data.events)).catch(() => null));
      }
      const receipt = await receipts.get(run.run_id);
      if (receipt) return {...run, result_json:receipt};
      receipts.delete(run.run_id);
    } catch { /* 无可靠回执时保留原记录 */ }
    return run;
  }

  async function call(args) {
    const stdout = await runCommand([...args, "--json"]);
    try {
      return JSON.parse(stdout);
    } catch {
      throw new SchedulerError("invalid_output", "scheduler 返回不是 JSON");
    }
  }

  return {
    async status() {
      return call(["status"]);
    },
    async project() {
      return call(["inspect", "project"]);
    },
    async triggers() {
      return call(["scheduler", "ls"]);
    },
    async runs(limit = 20, agent) {
      const args = ["scheduler", "runs"];
      const filtered = agent === "baseline-scanner" || agent === "host-triage";
      if (filtered) args.push("--agent", agent);
      const count = Math.max(1, Math.min(Math.trunc(limit) || 1, filtered ? 200 : 100));
      const data = await call([...args, "--limit", String(count)]);
      const runs = Array.isArray(data?.runs) ? data.runs : [];
      const selected = runs.slice(0, count);
      for (let i = 0; i < selected.length; i += 4) {
        const batch = await Promise.all(selected.slice(i, i + 4).map(recover));
        selected.splice(i, batch.length, ...batch);
      }
      return { project: data?.project ?? null, runs: selected };
    },
    async run(agent, payload = {}, { detach = false } = {}) {
      if (typeof agent !== "string" || !/^[a-z0-9-]{1,64}$/.test(agent)) {
        throw new SchedulerError("invalid_input", "agent 名称不合法");
      }
      const args = ["scheduler", "run", agent];
      if (detach) args.push("--detach");
      args.push("--payload", JSON.stringify(payload ?? {}));
      return call(args);
    },
    async trigger(agent, trigger, payload = {}) {
      if (typeof agent !== "string" || !/^[a-z0-9-]{1,64}$/.test(agent)) {
        throw new SchedulerError("invalid_input", "agent 名称不合法");
      }
      if (typeof trigger !== "string" || !/^[a-z0-9-]{1,96}$/.test(trigger)) {
        throw new SchedulerError("invalid_input", "trigger 名称不合法");
      }
      return call(["scheduler", "trigger", agent, trigger, "--payload", JSON.stringify(payload ?? {})]);
    },
    async inspectRun(runId) {
      if (typeof runId !== "string" || !/^[a-f0-9]{8,128}$/.test(runId)) {
        throw new SchedulerError("invalid_input", "run id 不合法");
      }
      return call(["scheduler", "inspect", runId]);
    },
    async logs(runId) {
      if (typeof runId !== "string" || !/^[a-f0-9]{8,128}$/.test(runId)) {
        throw new SchedulerError("invalid_input", "run id 不合法");
      }
      return call(["scheduler", "logs", runId]);
    },
  };
}
