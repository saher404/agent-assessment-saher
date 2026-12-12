#!/bin/bash
# 杭州侧向北京目标机发布一个应急案件并拉取证据。
# 用法：bj-publish-case.sh <case.json>；JSON 必须 host_id=bj-centos79。
set -euo pipefail
SPEC="${1:?usage: $0 <case.json>}"
KEY="/root/.ssh/agent-evidence_ed25519"
KNOWN="/root/.ssh/known_hosts_bj"
TARGET="${BJ_TARGET:-root@8.141.14.89}"
TRIAGE_ROOT="/var/lib/host-triage"

python3 - "$SPEC" <<'PY'
import json, re, sys
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    spec = json.load(handle)
if spec.get("host_id") != "bj-centos79":
    raise SystemExit("case host_id must be bj-centos79")
if not re.match(r"^IR-[A-Za-z0-9-]{1,60}$", str(spec.get("case_id", ""))):
    raise SystemExit("invalid case_id")
PY
PAYLOAD="$(base64 -w0 < "$SPEC")"
install -d -m 755 "$TRIAGE_ROOT/cases/bj-centos79" "$TRIAGE_ROOT/evidence/bj-centos79"
ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN" \
  -o ConnectTimeout=8 "$TARGET" "case $PAYLOAD" | tar -xzf - -C "$TRIAGE_ROOT"
chmod -R a+rX "$TRIAGE_ROOT/cases/bj-centos79" "$TRIAGE_ROOT/evidence/bj-centos79"
echo "bj case published: $SPEC" >&2
