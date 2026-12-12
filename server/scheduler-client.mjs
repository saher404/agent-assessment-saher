// 只调用 agent-compose scheduler 的客户端：BFF 不再直接派发 Agent 任务。
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFileDefault = promisify(execFileCallback);

export class SchedulerError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "SchedulerError";
    this.kind = kind;
  }
}

export function createSchedulerClient({
  execFile = execFileDefault,
  container = "agent-compose",
  workdir = "/data/work",
  cli = "agent-compose",
  timeoutMs = 240000,
  maxBuffer = 8 * 1024 * 1024,
} = {}) {
  async function call(args) {
    let stdout;
    try {
      ({ stdout } = await execFile("docker", ["exec", "-w", workdir, container, cli, ...args, "--json"], {
        timeout: timeoutMs,
        maxBuffer,
      }));
    } catch (error) {
      const stderr = String(error.stderr ?? "").trim().slice(0, 400);
      throw new SchedulerError("unavailable", `scheduler 调用失败: ${stderr || error.message}`);
    }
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
    async runs(limit = 20) {
      const data = await call(["scheduler", "runs"]);
      const runs = Array.isArray(data?.runs) ? data.runs : [];
      return { project: data?.project ?? null, runs: runs.slice(0, Math.max(1, Math.min(limit, 100))) };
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
