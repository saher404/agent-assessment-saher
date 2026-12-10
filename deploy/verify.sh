#!/usr/bin/env bash
# T09 验收脚本：版本、边界、能力面、数据与隔离检查。只读；不打印任何密钥。
# 用法：bash deploy/verify.sh [--json]
set -u
ROOT=${ROOT:-/root/agent-assessment}
OCTOBUS=${OCTOBUS_CONTAINER:-octobus}
COMPOSE=${COMPOSE_CONTAINER:-agent-compose}
JSON=${1:-}
FAIL=0

section() { printf '\n## %s\n' "$*"; }
ok() { printf 'OK   %s\n' "$*"; }
bad() { printf 'FAIL %s\n' "$*"; FAIL=1; }

section "boot"
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id)
echo "boot_id=$BOOT_ID"
echo "uptime=$(uptime -p)"
echo "kernel=$(uname -r)"

section "versions"
docker --version
docker compose version | head -1
docker exec "$COMPOSE" agent-compose version 2>&1 | head -2
docker exec "$OCTOBUS" octobus version 2>&1 | head -2
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}}' | grep -E 'baseline-guest|octobus|agent-compose' || true

section "services"
docker ps --format '{{.Names}}\t{{.Status}}' | sort
for name in docker baseline-collector.timer; do
  systemctl is-active "$name" >/dev/null 2>&1 && ok "$name active" || bad "$name not active"
done
systemctl list-timers --all 2>/dev/null | grep -E 'baseline-collector' || echo "no baseline-collector timer"

section "listeners"
ss -lntp 2>/dev/null | awk 'NR==1 || /:(22|7410|9000|18080|18081)\s/'
echo "--- docker published ports ---"
docker ps --format '{{.Names}}\t{{.Ports}}'
OCTOBUS_PORTS=$(docker port "$OCTOBUS" 2>/dev/null || true)
if [ -z "$OCTOBUS_PORTS" ]; then ok "OctoBus 无宿主端口发布"; else bad "OctoBus 有宿主端口: $OCTOBUS_PORTS"; fi
COMPOSE_PORTS=$(docker port "$COMPOSE" 2>/dev/null || true)
printf 'agent-compose ports: %s\n' "${COMPOSE_PORTS:-<none>}"

section "control-plane auth"
NOAUTH=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:7410/ 2>/dev/null || echo 000)
AUTH=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Authorization: Bearer ${AGENT_COMPOSE_AUTH_TOKEN:-}" http://127.0.0.1:7410/ 2>/dev/null || echo 000)
[ "$NOAUTH" != "000" ] || bad "control plane 不可达"
[ "$NOAUTH" = "401" ] || bad "无鉴权请求返回 $NOAUTH（期望 401）"
[ "$AUTH" != "401" ] || bad "带令牌请求被拒"
printf 'noauth=%s auth=%s\n' "$NOAUTH" "$AUTH"

section "capsets"
python3 - "$OCTOBUS" <<'PY'
import json, subprocess, sys
container = sys.argv[1]
for capset in ("baseline-reader", "triage-reader", "triage-acceptance", "baseline-acceptance"):
    proc = subprocess.run(["docker", "exec", container, "octobus", "catalog", capset, "--all", "--json"], capture_output=True, text=True)
    if proc.returncode != 0:
        print(capset, "missing"); continue
    try:
        data = json.loads(proc.stdout)
    except Exception:
        print(capset, "unparsable"); continue
    methods = sorted({item.get("method_full_name") or item.get("MethodFullName") or "" for item in (data.get("connect_rpc") or [])})
    print(capset, "methods=", methods)
PY

section "data"
python3 - "$ROOT" <<'PY'
import json, os, sqlite3, sys
root = sys.argv[1]
base = "/var/lib/baseline-collector"
if os.path.exists(os.path.join(base, "index", "lab-a.json")):
    index = json.load(open(os.path.join(base, "index", "lab-a.json")))
    print("baseline_index latest=", index.get("latest_seq"), index.get("latest_snapshot_id"))
    print("baseline_attempts:", index.get("last_attempt"))
tri = "/var/lib/host-triage"
if os.path.exists(os.path.join(tri, "index", "lab-a.json")):
    index = json.load(open(os.path.join(tri, "index", "lab-a.json")))
    print("triage_index publish_seq=", index.get("publish_seq"), "cases=", len(index.get("cases") or []))
for label, path in (("baseline", os.path.join(root, "deploy/data/baseline-agent/state.db")), ("triage", os.path.join(root, "deploy/data/baseline-triage/state.db"))):
    if not os.path.exists(path):
        print(label, "state missing"); continue
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    if label == "baseline":
        print("baseline attempts=", db.execute("select count(*) from attempts").fetchone()[0],
              "open_findings=", db.execute("select count(*) from findings where status='open'").fetchone()[0],
              "reports_jobs=", db.execute("select count(*) from report_jobs").fetchone()[0])
    else:
        print("triage reports=", db.execute("select count(*) from triage_reports").fetchone()[0],
              "states=", db.execute("select count(*) from triage_case_state").fetchone()[0])
        cursor = db.execute("select last_publish_seq from triage_cursor").fetchone()
        print("triage cursor=", cursor[0] if cursor else None)
PY

section "guest isolation"
docker run --rm --entrypoint sh baseline-guest:t08 -c '
  test ! -e /var/run/docker.sock && echo "docker.sock absent" || echo "docker.sock PRESENT"
  test ! -e /srv/evidence && echo "evidence volume absent" || echo "evidence volume PRESENT"
  for name in AGENT_COMPOSE_AUTH_TOKEN OCTOBUS_BOOTSTRAP_ADMIN_TOKEN LLM_API_KEY; do
    if printenv "$name" >/dev/null 2>&1; then echo "$name PRESENT"; else echo "$name absent"; fi
  done
' 2>&1

section "result"
if [ "$FAIL" -eq 0 ]; then echo "VERIFY_OK boot_id=$BOOT_ID"; else echo "VERIFY_FAILED boot_id=$BOOT_ID"; fi
exit "$FAIL"
