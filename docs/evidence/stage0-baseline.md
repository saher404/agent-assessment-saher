# Stage 0：现状基线与风险回归汇总

2026-12-11，云开发机隔离网络 + 只读挂载工作树执行；固定样本、临时目录，无真实案件操作，未部署运行服务，未改动云端定时任务。

## 1. 汇总（当前提交）

| 项 | 结果 |
|---|---|
| Node 全量 | 121/121 pass（`baseline-guest:t08`，Node v22.23.1，`--network none`） |
| Python 全量 | 52/52 OK（宿主 python3.13，`-B`） |
| 生成一致性 | `tools/build-project.mjs --check` 一致 |
| 人工确认版本护栏 | 过期/缺失/非法/未来 revision 拒绝；事务内校验，拒绝不改状态；ab007a7、ca8b689 |
| 证据内容签名 | 覆盖窗口与规范化事件（排除 evidence_id）；仅授权 target 变化也产生新 revision；dbf7da7 |
| 来源/授权去重 | 主机、来源代号、授权目标/结束时间不同不合并；同事件双来源仍合并；7210072 |
| audit 会话冲突 | 不同 audit 会话不合并；缺失会话仅与唯一兼容记录合并，顺序无关；1faf9dc |
| 案件元数据幂等 | 线索/状态/窗口变化不被证据签名相同的幂等判断吞掉；9361b83 |
| 发布中断恢复 | case.json 后/manifest 后崩溃：重试自愈 manifest+index，publish_seq 单调不重复；case.json 前崩溃不留可见案件目录；fb3d0b3 |

## 2. 云端周期任务盘点（只读）

| 名称 | scheduler | 触发 | 类型 | 当前 |
|---|---|---|---|---|
| baseline-scanner / baseline-scan | `3f8ff6ce7852` | `*/15 * * * *` | cron script | enabled（测试性） |
| host-triage / host-triage-poll | `12776f315c5e` | `*/15 * * * *` | cron script | enabled（测试性） |

- 触发器来自 `agent/scheduler.js`、`agent/triage/scheduler.js`，经 `tools/build-project.mjs` 生成 `agent-compose.yml`，再由 `agent-compose up` 在 `/data/work` 下应用。
- CLI 没有单独 enable/disable 子命令；停用方式为修改调度脚本并 `agent-compose up`（或停容器），因此任何停用都必须先经用户确认，见路线图 §7。

## 3. 停用与回滚预案（未执行）

1. 停用前确认新链路已验收、记录当前 `git rev-parse HEAD`、`scheduler ls --json`、`runs` 最近记录。
2. 停用：在云机工作树移除两个 `scheduler.cron(...)` 注册（保留 `main` 手动入口）→ `node tools/build-project.mjs --check` → `docker exec -w /data/work agent-compose agent-compose up`。
3. 回滚：`git checkout <记录提交> -- agent/*/scheduler.js agent-compose.yml` → `build-project --check` → `agent-compose up`。
4. 全程不删除 `deploy/data/baseline-agent`、`deploy/data/baseline-triage`、`/var/lib/baseline-collector`、`/var/lib/host-triage`；旧报告/案件/证据保留。
5. 停用后核对：`scheduler ls` 不再显示 cron、`scheduler runs` 无新自然运行、新系统任务仍成功、历史报告仍可读。

## 4. 仍未闭环的风险（静态审阅提出，尚未修复）

- journalctl 保留范围已探测（首条 short-unix 时间戳），失败时仍保持 `ok` 并保留为未知；auth.log 已改为扫描前 50 行判定轮转。
- 历史时区仍使用采集时偏移（跨夏令时的历史窗口未校正）；syslog 跨年已修复。
- 模型上游错误正文截断后进入异常消息并可能落库。
- 规划段模型失败仍会阻塞队首案件（设计上不跳过），现已输出 `case_blocked_at_head` 指标；未加入自动降级。
- 模型响应 finishReason 未强制要求 completed。

结论：Stage 0 的主要数据一致性与发布恢复风险已有红绿回归证据；上述来源覆盖/时区/错误正文等属下一轮范围，Stage 0 暂不标“已完成”。
