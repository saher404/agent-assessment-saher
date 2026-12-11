"""基线 Agent 常驻入口（Stage 2/5）：用设备证书轮询控制面任务。

只处理 workflow=baseline；其它任务由 AgentClient 回传 unsupported_workflow。
凭据只从参数/文件读取，不写入日志；输出仅包含 ok/idle/error_class 与任务 ID。
"""

import argparse
import json
import sys
import time

from baseline.agent import AgentClient, AgentError, https_transport
from baseline.collect import Collector
from baseline.runner import subprocess_runner

EXIT_OK = 0
EXIT_CONFIG = 2
EXIT_RUNTIME = 1


def build_agent(args):
    transport = https_transport(args.control_url, args.key, args.cert, args.ca)
    return AgentClient(
        transport,
        host_id=args.host_id,
        collector_factory=lambda: Collector(subprocess_runner, host_id=args.host_id).collect(),
        agent_version=args.agent_version,
    )


def main(argv=None, sleep=time.sleep, build=None):
    parser = argparse.ArgumentParser(description="基线 Agent 常驻轮询")
    parser.add_argument("--control-url", required=True)
    parser.add_argument("--host-id", required=True)
    parser.add_argument("--key", required=True)
    parser.add_argument("--cert", required=True)
    parser.add_argument("--ca", required=True)
    parser.add_argument("--agent-version", default="0.4.0-stage2")
    parser.add_argument("--interval", type=int, default=60)
    parser.add_argument("--max-runs", type=int, default=0, help="0 表示不限")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    if args.interval < 1 or args.max_runs < 0:
        print(json.dumps({"event": "agent_config_error", "error": "interval 必须 ≥1，max_runs 必须 ≥0"}))
        return EXIT_CONFIG
    if not args.control_url.startswith("https://"):
        print(json.dumps({"event": "agent_config_error", "error": "control-url 必须是 https://"}))
        return EXIT_CONFIG

    agent = (build or build_agent)(args)
    runs = 0
    failed = 0
    while True:
        try:
            result = agent.run_once()
        except AgentError as error:
            print(json.dumps({"event": "agent_error", "kind": error.kind}))
            failed += 1
            result = {"ok": False, "idle": False, "error_class": error.kind}
        except Exception as error:  # 常驻进程不让单次异常退出
            print(json.dumps({"event": "agent_error", "kind": "internal", "message": str(error)[:200]}))
            failed += 1
            result = {"ok": False, "idle": False, "error_class": "internal"}
        runs += 1
        print(
            json.dumps(
                {
                    "event": "agent_run",
                    "ok": bool(result.get("ok")),
                    "idle": bool(result.get("idle")),
                    "error_class": result.get("error_class"),
                    "task_id": result.get("task_id"),
                }
            )
        )
        if args.once or (args.max_runs and runs >= args.max_runs):
            break
        sleep(args.interval)
    return EXIT_OK if failed == 0 else EXIT_RUNTIME


if __name__ == "__main__":
    sys.exit(main())
