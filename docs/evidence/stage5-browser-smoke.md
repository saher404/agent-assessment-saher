# Stage 5：控制台浏览器冒烟（2026-12-12）

本机演示环境（`http://127.0.0.1:8787`，仓库外 `.control-plane/` 数据）。使用 **Microsoft Edge 158 headless** +
CDP（`tools/browser-smoke.mjs`）在真实浏览器上下文完成：

```text
dom.title=安全运营控制台
tabs=[devices,tasks,alerts,audit]，登录表单与令牌输入存在
POST /api/v1/session → 201，返回 CSRF
GET /api/v1/devices（cookie）→ 200
POST /api/v1/devices/request 无 CSRF → 403
POST /api/v1/devices/request 带 CSRF → 201
```

判定：登录、cookie 会话、CSRF 双提交、读请求与 DOM 渲染均在真实浏览器成立。设备 `browser-smoke` 作为本次冒烟的
测试数据写入本机演示库（非云端）。

## 复跑

```powershell
# 先启动带调试端口的无头浏览器，再运行脚本
msedge --headless=new --remote-debugging-port=9222 --user-data-dir=<临时目录> about:blank
$env:CONSOLE_URL="http://127.0.0.1:8787"
$env:CDP_PORT="9222"
$env:TOKEN_FILE=".control-plane/tokens.json"
node tools/browser-smoke.mjs
```

限制：无头浏览器只覆盖登录/会话/CSRF与 DOM 存在性；未覆盖设备审批、任务发布、报告下载等交互流程的人工验收。
