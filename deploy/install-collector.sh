#!/usr/bin/env bash
# 在宿主机安装采集器与 systemd 定时器。可重复执行。
#
# 用法：sudo bash deploy/install-collector.sh [/root/agent-assessment]
set -euo pipefail

SRC=${1:-/root/agent-assessment}
DEST=/opt/baseline-collector
STATE=/var/lib/baseline-collector

if [ ! -d "$SRC/collector" ]; then
  echo "找不到源码目录: $SRC/collector" >&2
  exit 2
fi

# 采集用户：系统账户，只通过 docker 组获得运行态只读能力。
if ! id baseline >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin baseline
fi
usermod -aG docker baseline

install -d -m 0755 "$DEST"
install -d -m 0755 "$DEST/collector" "$DEST/knowledge" "$DEST/schemas"
cp -r "$SRC/collector/." "$DEST/collector/"
cp "$SRC/knowledge/assets.yml" "$DEST/knowledge/assets.yml"
cp "$SRC"/schemas/*.json "$DEST/schemas/"

install -d -o baseline -g baseline -m 0750 "$STATE"

install -m 0644 "$SRC/collector/baseline-collector.service" /etc/systemd/system/baseline-collector.service
install -m 0644 "$SRC/collector/baseline-collector.timer" /etc/systemd/system/baseline-collector.timer
systemctl daemon-reload
systemctl enable --now baseline-collector.timer

echo "== 单元状态 =="
systemctl is-enabled baseline-collector.timer
systemctl list-timers baseline-collector.timer --no-pager
echo "== 手动跑一批（诊断）=="
sudo -u baseline env BASELINE_SNAPSHOT_ROOT="$STATE" \
  bash -c "cd $DEST && /usr/bin/python3 -m collector.collect --once"
