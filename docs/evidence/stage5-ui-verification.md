# Stage 5：前端可用性验证（2026-12-12）

本机演示环境（`http://127.0.0.1:8787`），数据库来自云端备份
`control-plane-20261211T183737Z`（3 设备、5 任务、真实报告），告警目录含
`holdout-full.json`（8 条、2 抑制）。使用 **Microsoft Edge 158 headless + CDP** 登录并逐页截图。

## 1. 验证结果

| 页面 | 数据 | 结果 |
|---|---|---|
| 登录/会话 | operator 登录 201，CSRF 生效 | 通过 |
| 设备 | 3 台（`lab-a`、`bj-centos79`、`devbox`），最近心跳列 | 通过 |
| 任务 | 5 个（2 dispatched、3 succeeded），发布表单 | 通过 |
| 任务报告 | Markdown 在页面内渲染 | 通过 |
| 告警 | 1 份报告：输入 8 / 保留 6 / 抑制 2（duplicate_window、maintenance_window） | 通过 |
| 告警明细 | 逐条 alert_id/severity/decision/reason | 通过 |
| 审计 | 6 条记录 | 通过 |
| JS 异常 | 0 | 通过 |

DOM 统计：`deviceRows=3 taskRows=5 alertRows=1 auditRows=6`，`#error` 未显示。

## 2. 截图

- [设备页](ui/devices.png)
- [任务页](ui/tasks.png)
- [任务报告](ui/tasks-detail.png)
- [告警页](ui/alerts.png)
- [告警明细](ui/alerts-detail.png)
- [审计页](ui/audit.png)

## 3. 未覆盖（需人工交互）

- 设备“批准/撤销/轮换证书”的实际提交（按钮已渲染）；
- 发布/取消任务与 CSV 导出下载；
- 退出登录后的会话失效；
- 真实浏览器窗口的缩放/可访问性检查。

## 4. 复跑

```powershell
# 本机演示（数据在 .control-plane/，令牌也在其中）
$env:CONTROL_SECRET=(Get-Content .control-plane/secret.txt)
$env:CONTROL_TOKENS_FILE="$PWD/.control-plane/tokens.json"
$env:CONTROL_DB="$PWD/.control-plane/control.db"
$env:CONTROL_ALERTS_DIR="$PWD/.control-plane/alerts"
$env:CONTROL_PORT="8787"
node server/standalone.mjs

# 另一个终端：无头截图
msedge --headless=new --window-size=1400,1000 --remote-debugging-port=9222 --user-data-dir=<临时目录> about:blank
$env:CONSOLE_URL="http://127.0.0.1:8787"; $env:CDP_PORT="9222"; $env:TOKEN_FILE=".control-plane/tokens.json"; $env:OUT_DIR="docs/evidence/ui"
node tools/browser-shots.mjs
```
