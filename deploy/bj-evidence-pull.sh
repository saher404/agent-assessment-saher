#!/bin/bash
# 杭州侧拉取北京目标机证据（经专用密钥 + forced command）。
# 用法：bj-evidence-pull.sh [baseline|triage|all]
set -euo pipefail

KEY="/root/.ssh/agent-evidence_ed25519"
KNOWN="/root/.ssh/known_hosts_bj"
TARGET="${BJ_TARGET:-root@8.141.14.89}"
MODE="${1:-all}"
BASELINE_ROOT="/var/lib/baseline-collector"
TRIAGE_ROOT="/var/lib/host-triage"

pull() {
  ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN" \
    -o ConnectTimeout=8 "$TARGET" "$1"
}

pull_baseline() {
  local tmp
  tmp="$(mktemp -d)"
  pull baseline | tar -xzf - -C "$tmp"
  install -d -m 755 "$BASELINE_ROOT/snapshots/bj-centos79" "$BASELINE_ROOT/index"
  cp -a "$tmp/snapshots/bj-centos79/." "$BASELINE_ROOT/snapshots/bj-centos79/"
  cp -a "$tmp/index/bj-centos79.json" "$BASELINE_ROOT/index/bj-centos79.json"
  chown -R root:root "$BASELINE_ROOT/snapshots/bj-centos79" "$BASELINE_ROOT/index/bj-centos79.json"
  chmod -R a+rX "$BASELINE_ROOT/snapshots/bj-centos79" "$BASELINE_ROOT/index"
  chmod 644 "$BASELINE_ROOT/snapshots/bj-centos79/"*.json "$BASELINE_ROOT/index/bj-centos79.json"
  rm -rf "$tmp"
}

pull_triage() {
  exec 9>"$TRIAGE_ROOT/.publish-bj-centos79.lock"
  flock -w 55 9
  install -d -m 755 "$TRIAGE_ROOT/cases/bj-centos79" "$TRIAGE_ROOT/evidence/bj-centos79"
  pull triage | tar -xzf - -C "$TRIAGE_ROOT"
  chmod -R a+rX "$TRIAGE_ROOT/cases/bj-centos79" "$TRIAGE_ROOT/evidence/bj-centos79"
}

case "$MODE" in
  baseline) pull_baseline ;;
  triage) pull_triage ;;
  all) pull_baseline; pull_triage ;;
  *) echo "usage: $0 [baseline|triage|all]" >&2; exit 2 ;;
esac
echo "bj evidence pull ok: $MODE" >&2
