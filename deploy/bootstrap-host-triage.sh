#!/usr/bin/env bash
# 幂等 bootstrap：导入 host-evidence 服务包，建立 lab-triage 实例与两套 capset。
#  - triage-reader：Guest 角色，恰好 ListCases + GetCaseEvidence。
#  - triage-acceptance：验收角色，只暴露 GetCaseEvidence。
# 每个 capset 先建空集、再加 token，最后显式选方法。
#
# 用法：set -a; . ./.env; set +a; bash deploy/bootstrap-host-triage.sh
# 依赖：octobus 容器在运行；服务包已安装 node_modules；TRIAGE_CAPSET_TOKEN / TRIAGE_ACCEPTANCE_TOKEN 已设置。
set -euo pipefail

ROOT=${ROOT:-/root/agent-assessment}
SERVICE_DIR="$ROOT/services/host-evidence"
CONTAINER=${OCTOBUS_CONTAINER:-octobus}
SERVICE_ID=${SERVICE_ID:-host-evidence}
INSTANCE_ID=${INSTANCE_ID:-lab-triage}
CAPSET_ID=${CAPSET_ID:-triage-reader}
TOKEN_ID=${TOKEN_ID:-guest}
ACCEPTANCE_CAPSET=${ACCEPTANCE_CAPSET:-triage-acceptance}
ACCEPTANCE_TOKEN_ID=${ACCEPTANCE_TOKEN_ID:-acceptance}
REMOTE_PKG=${REMOTE_PKG:-/var/lib/octobus/packages/host-evidence}
TRIAGE_ROOT=${TRIAGE_ROOT:-/srv/triage}
HOST_ID=${HOST_ID:-lab-a}
MAX_EVIDENCE_BYTES=${MAX_EVIDENCE_BYTES:-1048576}
MAX_PAGE_SIZE=${MAX_PAGE_SIZE:-100}

METHODS=(
  "triage.v1.TriageService/ListCases"
  "triage.v1.TriageService/GetCaseEvidence"
)
ACCEPTANCE_METHODS=(
  "triage.v1.TriageService/GetCaseEvidence"
)

CONFIG_JSON=$(printf '{"triageRoot":"%s","hostId":"%s","allowedHosts":["%s"],"maxEvidenceBytes":%s,"maxPageSize":%s}' \
  "$TRIAGE_ROOT" "$HOST_ID" "$HOST_ID" "$MAX_EVIDENCE_BYTES" "$MAX_PAGE_SIZE")

oct() { docker exec "$CONTAINER" octobus "$@"; }
oct_stdin() { docker exec -i "$CONTAINER" octobus "$@"; }
log() { printf '== %s ==\n' "$*"; }

method_list() {
  oct capset list-methods "$1" | python3 -c 'import json,sys
data=json.load(sys.stdin)
print("\n".join(sorted((m.get("MethodFullName") or "") for m in (data.get("methods") or []) if m.get("MethodFullName"))))'
}

ensure_token() {
  local capset="$1" token_id="$2" token_value="$3"
  if oct capset list-tokens "$capset" 2>/dev/null | grep -q "$token_id"; then
    echo "token $token_id 已存在，保留（不重复下发）"
    return 0
  fi
  if [ -z "$token_value" ]; then
    echo "缺少 $capset 的 token 值" >&2
    exit 2
  fi
  if ! printf '%s' "$token_value" | oct_stdin capset add-token "$capset" "$token_id" --token-stdin 2>/tmp/add-token.err; then
    if grep -qiE 'already exists|duplicate|conflict|unique constraint|constraint failed' /tmp/add-token.err; then
      echo "token $token_id 已存在，保留（不重复下发）"
    else
      cat /tmp/add-token.err >&2
      exit 2
    fi
  fi
}

[ -d "$SERVICE_DIR" ] || { echo "缺少服务包目录: $SERVICE_DIR" >&2; exit 2; }
[ -f "$SERVICE_DIR/node_modules/@chaitin-ai/octobus-sdk/package.json" ] || {
  echo "服务包缺少 node_modules（先在包目录执行 npm ci）" >&2
  exit 2
}

log "0. daemon 状态"
oct status

log "1. 导入服务包（幂等更新）"
chmod +x "$SERVICE_DIR"/bin/*.mjs
docker exec -u 0 "$CONTAINER" sh -c "mkdir -p $(dirname "$REMOTE_PKG") && rm -rf $REMOTE_PKG"
docker cp "$SERVICE_DIR" "$CONTAINER:$REMOTE_PKG"
oct service import "$SERVICE_ID" "$REMOTE_PKG" --build never

log "2. 实例（幂等）"
if oct instance get "$INSTANCE_ID" >/dev/null 2>&1; then
  echo "实例已存在，跳过创建（配置以首次创建为准）"
else
  oct instance create "$INSTANCE_ID" --service "$SERVICE_ID" --config-json "$CONFIG_JSON"
fi
oct instance start "$INSTANCE_ID" >/dev/null 2>&1 || true
status=$(oct instance get "$INSTANCE_ID" | python3 -c 'import json,sys; print(json.load(sys.stdin)["Status"])' 2>/dev/null || echo unknown)
echo "instance_status=$status"
if [ "$status" != "running" ] && [ "$status" != "starting" ]; then
  echo "实例未进入运行状态，停止后续授权步骤" >&2
  exit 3
fi

log "3. triage-reader：空 capset → token → 绑定 → 方法"
if ! oct capset get "$CAPSET_ID" >/dev/null 2>&1; then
  oct capset create "$CAPSET_ID" --name TriageReader
fi
ensure_token "$CAPSET_ID" "$TOKEN_ID" "${TRIAGE_CAPSET_TOKEN:-}"
if oct capset list-instances "$CAPSET_ID" 2>/dev/null | grep -q "$INSTANCE_ID"; then
  echo "实例已绑定"
else
  oct capset add-instance "$CAPSET_ID" "$INSTANCE_ID" --no-all-methods
fi
have=$(method_list "$CAPSET_ID")
for method in "${METHODS[@]}"; do
  if printf '%s\n' "$have" | grep -qxF "$method"; then
    echo "已选: $method"
  else
    oct capset select-method "$CAPSET_ID" "$INSTANCE_ID" "/$method" >/dev/null
    echo "新增: $method"
  fi
done
current=$(method_list "$CAPSET_ID")
extras=$(printf '%s\n' "$current" | grep -vxF -e "${METHODS[0]}" -e "${METHODS[1]}" || true)
if [ -n "$extras" ]; then
  while IFS= read -r extra; do
    echo "移除多余授权: $extra"
    oct capset unselect-method "$CAPSET_ID" "$INSTANCE_ID" "/$extra" || true
  done <<<"$extras"
fi
actual=$(method_list "$CAPSET_ID")
expected=$(printf '%s\n' "${METHODS[@]}" | sort)
echo "reader actual:"; printf '%s\n' "$actual"
if [ "$actual" != "$expected" ]; then
  echo "triage-reader 方法集合不符合预期" >&2
  exit 3
fi

log "4. triage-acceptance：仅 GetCaseEvidence"
if ! oct capset get "$ACCEPTANCE_CAPSET" >/dev/null 2>&1; then
  oct capset create "$ACCEPTANCE_CAPSET" --name TriageAcceptance
fi
ensure_token "$ACCEPTANCE_CAPSET" "$ACCEPTANCE_TOKEN_ID" "${TRIAGE_ACCEPTANCE_TOKEN:-}"
if oct capset list-instances "$ACCEPTANCE_CAPSET" 2>/dev/null | grep -q "$INSTANCE_ID"; then
  echo "实例已绑定"
else
  oct capset add-instance "$ACCEPTANCE_CAPSET" "$INSTANCE_ID" --no-all-methods
fi
have=$(method_list "$ACCEPTANCE_CAPSET")
for method in "${ACCEPTANCE_METHODS[@]}"; do
  if printf '%s\n' "$have" | grep -qxF "$method"; then
    echo "已选: $method"
  else
    oct capset select-method "$ACCEPTANCE_CAPSET" "$INSTANCE_ID" "/$method" >/dev/null
    echo "新增: $method"
  fi
done
current=$(method_list "$ACCEPTANCE_CAPSET")
extras=$(printf '%s\n' "$current" | grep -vxF -e "${ACCEPTANCE_METHODS[0]}" || true)
if [ -n "$extras" ]; then
  while IFS= read -r extra; do
    echo "移除多余授权: $extra"
    oct capset unselect-method "$ACCEPTANCE_CAPSET" "$INSTANCE_ID" "/$extra" || true
  done <<<"$extras"
fi
actual=$(method_list "$ACCEPTANCE_CAPSET")
echo "acceptance actual:"; printf '%s\n' "$actual"
if [ "$actual" != "${ACCEPTANCE_METHODS[0]}" ]; then
  echo "triage-acceptance 方法集合不符合预期" >&2
  exit 3
fi

log "5. catalog（reader / acceptance）"
oct catalog "$CAPSET_ID" --all --json
oct catalog "$ACCEPTANCE_CAPSET" --all --json

log "6. 基线 catalog 复查（应仍为两个方法）"
oct catalog baseline-reader --all --json
