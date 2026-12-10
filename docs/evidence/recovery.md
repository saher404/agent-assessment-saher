# T09 · 故障注入与整机重启（A08/A09）

2026-12-10 09:45–10:30（北京时间）。所有动作限本项目云机与隔离演示资产；重启前保存了状态快照与当前
Workbench 会话，未修改演示资产。

## 1. 故障注入（隔离/真实调度）

| 场景 | 注入方式 | 机器可读结果 | 恢复 |
|---|---|---|---|
| 坏令牌 | scheduler state 播种无效 capset token，触发基线 | 运行 `failed`；状态库 `attempts` 新增 `incomplete / unauthenticated` | 重新播种真实 token → 下一次运行 `succeeded` |
| 只读取数失败 | `docker stop octobus` 后触发应急轮询 | 运行 `failed`，退出码 3；游标不前进 | `docker start octobus` → 下一次轮询 `succeeded`（空闲） |
| 模型暂不可用 | 临时把 daemon `LLM_API_ENDPOINT` 指向不可达地址并重建 agent-compose | 运行 `failed`；`attempts` 新增 `incomplete / unavailable` | 恢复 `.env` 并重建 → 下一次运行 `succeeded` |
| 过期快照 | 指定 `lab-a-000004` 并用墙钟回放 | 成功运行，判定 `REVIEW`（`stale_snapshot`），`transition=duplicate` | 历史发现不变（`open=0`、`closed=1`） |
| 重复触发/旧版本/报告中断 | 状态机与工作流单测（重复页、旧修订晚到、崩溃前提交） | `tests/triage-state` / `tests/state` 覆盖 | 幂等收敛 |

状态库最近四条（重启前）：

```text
success            (恢复)
incomplete unavailable   (模型不可用)
success            (恢复)
incomplete unauthenticated (坏令牌)
```

报告与发现未被失败运行改写；`recordFailure` 只写尝试记录。

## 2. 整机重启（A08）

重启前：

```text
boot_id=1da70656-c6a3-4e12-b978-908dcc93132a
latest snapshot=lab-a-000258
attempts=78  open_findings=0  closed_findings=1
triage reports=10  states=7  cursor=13
```

执行 `nohup sh -c 'sleep 2; reboot'`，之后**未手工启动任何服务**，等待自然恢复。

重启后：

```text
boot_id=803893ae-50f8-46e2-a60d-287113cb46de   （已变化）
uptime 11 minutes
docker ps：octobus / agent-compose / demo 容器全部 Up
systemctl：docker active，baseline-collector.timer active（下次 10:06，最近 10:01）
```

自然触发（未手工触发）：

- `scheduler runs`：02:15:00Z 基线与应急各一次，`succeeded`；
- 基线：`attempts` 新增 `2026-12-10T02:15:01Z success`，快照 `lab-a-000259`；
  新报告 `baseline-20261210021501990-299efcc2.json`（`PASS/PASS`）；
- 网关：`2026-12-10T02:15:02Z 200 GetSnapshot`，UA
  `baseline-agent/0.2.0 baseline-20261210021501990-299efcc2 call-db5bf366-...`；
- 采样器：新快照继续产生（索引 `latest=261`）；
- 应急：`{"ok":true,"idle":true,"cursor":13,"total":7}`，**未新增报告、未调用模型**；
- 历史：关闭的发现 `demo closed open@lab-a-000004 closed@lab-a-000006` 仍在，报告 77 份，
  基线 capset 方法、应急 capset 方法与两套 token 均可用（重启后 probe 重新验证）；
- 旧案件与旧报告：`triage_reports=10`、`triage_case_state=7`、`cursor=13` 不变。

## 3. 结论

- A08 PASS：boot ID 变化、服务自动恢复、自然 cron 成功、旧状态/证据/能力配置保留；
- A09 PASS：四类故障均有机器可读错误、失败不改写历史发现，解除后下一次运行成功；
- A07 的宿主/鉴权/隔离通过，外部探测受工作站透明代理限制，考官 SSH 待 T10。
