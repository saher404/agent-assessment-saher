#!/usr/bin/env bash
# 幂等 bootstrap：导入 baseline-evidence 服务包，建立实例与 capset，
# 先保护空 capset 再授权，方法集合精确收敛到两个。
#
# 用法：bash deploy/bootstrap-octobus.sh
# 依赖：octobus 容器在运行；服务包已安装 node_modules；BASELINE_CAPSET_TOKEN 已设置。
set -euo pipefail

ROOT=${ROOT:-/root/agent-assessment}
SERVICE_DIR="$ROOT/services/baseline-evidence"
CONTAINER=${OCTOBUS_CONTAINER:-octobus}
SERVICE_ID=${SERVICE_ID:-baseline-evidence}
INSTANCE_ID=${INSTANCE_ID:-lab-evidence}
CAPSET_ID=${CAPSET_ID:-baseline-reader}
TOKEN_ID=${TOKEN_ID:-guest}
REMOTE_PKG=${REMOTE_PKG:-/var/lib/octobus/packages/baseline-evidence}
EVIDENCE_ROOT=${EVIDENCE_ROOT:-/srv/evidence}
ALLOWED_HOSTS=${ALLOWED_HOSTS:-lab-a}
MAX_EVIDENCE_BYTES=${MAX_EVIDENCE_BYTES:-1048576}

METHODS=(
  "baseline.v1.EvidenceService/GetSnapshot"
  "baseline.v1.EvidenceService/GetChangeRecord"
)

CONFIG_JSON=$(printf '{"evidenceRoot":"%s","maxEvidenceBytes":%s,"allowedHosts":["%s"]}' \
  "$EVIDENCE_ROOT" "$MAX_EVIDENCE_BYTES" "$ALLOWED_HOSTS")

oct() { docker exec "$CONTAINER" octobus "$@"; }
# 需要从 stdin 读取密钥的命令必须加 -i，否则 docker exec 会关闭 stdin。
oct_stdin() { docker exec -i "$CONTAINER" octobus "$@"; }

log() { printf '== %s ==\n' "$*"; }

[ -d "$SERVICE_DIR" ] || { echo "缺少服务包目录: $SERVICE_DIR" >&2; exit 2; }
[ -f "$SERVICE_DIR/node_modules/@chaitin-ai/octobus-sdk/package.json" ] || {
  echo "服务包缺少 node_modules（先在包目录执行 npm ci）" >&2
  exit 2
}

log "0. daemon 状态"
oct status

log "1. 导入服务包（幂等更新）"
# Windows 检出没有可执行位；OctoBus 直接 fork/exec 入口脚本，必须先赋权。
chmod +x "$SERVICE_DIR"/bin/*.mjs
# /srv 对容器内非 root 用户只读；服务包放到数据卷目录，用 root 建父目录。
docker exec -u 0 "$CONTAINER" sh -c "mkdir -p $(dirname "$REMOTE_PKG") && rm -rf $REMOTE_PKG"
docker cp "$SERVICE_DIR" "$CONTAINER:$REMOTE_PKG"
oct service import "$SERVICE_ID" "$REMOTE_PKG" --build never

log "2. 实例（幂等）"
if oct instance get "$INSTANCE_ID" >/dev/null 2>&1; then
  echo "实例已存在，跳过创建（配置以首次创建为准）"
else
  oct instance create "$INSTANCE_ID" --service "$SERVICE_ID" --config-json "$CONFIG_JSON"
fi
# 上次失败或已停止的实例需要显式拉起。
oct instance start "$INSTANCE_ID" >/dev/null 2>&1 || true
status=$(oct instance get "$INSTANCE_ID" | python3 -c 'import json,sys; print(json.load(sys.stdin)["Status"])' 2>/dev/null || echo unknown)
echo "instance_status=$status"
if [ "$status" != "running" ] && [ "$status" != "starting" ]; then
  echo "实例未进入运行状态，停止后续授权步骤" >&2
  exit 3
fi

log "3. capset 与 token（先建空 capset，再加 token）"
if ! oct capset get "$CAPSET_ID" >/dev/null 2>&1; then
  oct capset create "$CAPSET_ID" --name BaselineReader
fi
if oct capset list-tokens "$CAPSET_ID" 2>/dev/null | grep -q "$TOKEN_ID"; then
  echo "token $TOKEN_ID 已存在，保留（不重复下发）"
else
  if [ -z "${BASELINE_CAPSET_TOKEN:-}" ]; then
    echo "缺少 BASELINE_CAPSET_TOKEN，无法创建新 token" >&2
    exit 2
  fi
  # list-tokens 对值做脱敏，无法据此判断是否已存在；以"已存在"错误作为幂等信号。
  if ! printf '%s' "$BASELINE_CAPSET_TOKEN" | oct_stdin capset add-token "$CAPSET_ID" "$TOKEN_ID" --token-stdin 2>/tmp/add-token.err; then
    if grep -qiE 'already exists|duplicate|conflict|unique constraint|constraint failed' /tmp/add-token.err; then
      echo "token $TOKEN_ID 已存在，保留（不重复下发）"
    else
      cat /tmp/add-token.err >&2
      exit 2
    fi
  fi
fi

log "4. 绑定实例并收敛方法集合"
if oct capset list-instances "$CAPSET_ID" 2>/dev/null | grep -q "$INSTANCE_ID"; then
  echo "实例已绑定"
else
  oct capset add-instance "$CAPSET_ID" "$INSTANCE_ID" --no-all-methods
fi

# select-method 对已选方法会报 "MCP tool name conflict"，因此只补缺失项。
have=$(oct capset list-methods "$CAPSET_ID" | python3 -c 'import json,sys; print("\n".join(sorted((m.get("MethodFullName") or "") for m in (json.load(sys.stdin).get("methods") or []))))')
for method in "${METHODS[@]}"; do
  if printf '%s\n' "$have" | grep -qxF "$method"; then
    echo "已选: $method"
  else
    oct capset select-method "$CAPSET_ID" "$INSTANCE_ID" "/$method" >/dev/null
    echo "新增: $method"
  fi
done

# 已有额外授权时报告并收敛本项目管理的绑定（实际值以 JSON 的 MethodFullName 为准）。
current=$(oct capset list-methods "$CAPSET_ID")
extras=$(printf '%s' "$current" | python3 -c 'import json,sys
expected={"baseline.v1.EvidenceService/GetSnapshot","baseline.v1.EvidenceService/GetChangeRecord"}
data=json.load(sys.stdin)
for item in data.get("methods") or []:
    name=item.get("MethodFullName")
    if name and name not in expected:
        print(name)')
if [ -n "$extras" ]; then
  while IFS= read -r extra; do
    echo "移除多余授权: $extra"
    oct capset unselect-method "$CAPSET_ID" "$INSTANCE_ID" "/$extra" || true
  done <<<"$extras"
fi

log "5. 校验方法集合（应恰好两个）"
actual=$(oct capset list-methods "$CAPSET_ID" | python3 -c 'import json,sys; print("\n".join(sorted((m.get("MethodFullName") or "") for m in (json.load(sys.stdin).get("methods") or []))))')
expected=$(printf '%s\n' "${METHODS[@]}" | sort)
echo "actual:"; printf '%s\n' "$actual"
if [ "$actual" != "$expected" ]; then
  echo "方法集合不符合预期" >&2
  printf 'expected:\n%s\n' "$expected" >&2
  exit 3
fi

log "6. token 清单（脱敏）"
oct capset list-tokens "$CAPSET_ID" | sed -E 's/[A-Za-z0-9_-]{12,}/<redacted>/g'

log "7. catalog"
oct catalog "$CAPSET_ID" --all --json
