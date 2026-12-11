"""只读命令执行器：固定命令、无 shell、超时与缺失分类。

只接受 `baseline.collect.COMMANDS` 中的命令，拒绝任意命令/路径；
输出不写日志，调用方决定如何保存。
"""

import subprocess

from baseline.collect import COMMANDS

DEFAULT_TIMEOUT = 20

ALLOWED = {tuple(command) for command in COMMANDS.values()}


class RunnerError(ValueError):
    pass


def is_allowed(command):
    return tuple(command) in ALLOWED


def subprocess_runner(command, timeout=DEFAULT_TIMEOUT):
    if not is_allowed(command):
        raise RunnerError(f"命令不在只读清单内: {command}")
    try:
        completed = subprocess.run(
            list(command),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError:
        return {"status": "missing", "stdout": "", "stderr": "not found"}
    except subprocess.TimeoutExpired:
        return {"status": "error", "stdout": "", "stderr": "timeout"}
    except OSError as error:
        return {"status": "error", "stdout": "", "stderr": str(error)}
    status = "ok" if completed.returncode == 0 else ("missing" if completed.returncode in (126, 127) else "error")
    return {
        "status": status,
        "stdout": completed.stdout or "",
        "stderr": (completed.stderr or "")[:400],
        "returncode": completed.returncode,
    }
