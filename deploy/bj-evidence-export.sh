#!/bin/bash
# 北京目标机 forced-command 证据导出器。
# 由 authorized_keys 的 command= 调用；只接受 baseline/triage/case 三类请求，
# 输出 tar.gz 到 stdout，日志走 stderr。不提供交互 shell。
set -euo pipefail
umask 077

REQ="${SSH_ORIGINAL_COMMAND:-}"
HOST_ID="bj-centos79"
TRIAGE_ROOT="/var/lib/host-triage"
REPO="/opt/agent-assessment"

case "$REQ" in
  baseline)
    cd "$REPO"
    python3 -m collector.publish_host_baseline --root /tmp/agent-evidence-baseline --host-id "$HOST_ID" >&2
    tar -C /tmp/agent-evidence-baseline -czf - "snapshots/$HOST_ID" "index/$HOST_ID.json"
    ;;
  triage)
    cd "$TRIAGE_ROOT"
    tar -czf - "cases/$HOST_ID" "evidence/$HOST_ID" "index/$HOST_ID.json"
    ;;
  case\ *)
    PAYLOAD="${REQ#case }"
    if [ "${#PAYLOAD}" -gt 8192 ]; then
      echo "case payload too large" >&2
      exit 2
    fi
    SPEC=/tmp/agent-evidence-case.json
    printf '%s' "$PAYLOAD" | base64 -d > "$SPEC"
    python3 - "$SPEC" <<'PY'
import json, re, sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    spec = json.load(handle)
if spec.get("host_id") != "bj-centos79":
    raise SystemExit("host_id must be bj-centos79")
if not re.match(r"^IR-[A-Za-z0-9-]{1,60}$", str(spec.get("case_id", ""))):
    raise SystemExit("invalid case_id")
window = spec.get("window") or {}
if not window.get("start") or not window.get("end"):
    raise SystemExit("window required")
PY
    cd "$REPO"
    python3 -m collector.triage_case --collect --case-file "$SPEC" --root "$TRIAGE_ROOT" \
      --schemas schemas --auth-log /var/log/secure >&2
    cd "$TRIAGE_ROOT"
    tar -czf - "cases/$HOST_ID" "evidence/$HOST_ID" "index/$HOST_ID.json"
    ;;
  *)
    echo "unsupported request: only baseline|triage|case <base64>" >&2
    exit 2
    ;;
esac
