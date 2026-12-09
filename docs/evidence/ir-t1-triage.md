# IR-T1 线索登记与宿主证据：实测记录

2026-12-09 17:54–18:05（上海时间）。目标：按白名单主机与 UTC 时间窗登记案件、发布只读证据包，覆盖 SSH 登录、会话/特权动作、维护授权三组，并把缺失、轮转、时钟偏差、重复转发显式编码。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `collector/triage_case.py` | 案件登记/采集/校验：revision 递增、旧修订保留、摘要外置、幂等重跑 |
| `collector/triage_sources.py` | journald、`/var/log/auth.log`、维护授权文件三类来源与解析；支持固定夹具 |
| `schemas/triage-case.schema.json`、`schemas/triage-evidence.schema.json` | 案件修订与证据包 v1 契约（枚举封闭、事件字段最小集） |
| `knowledge/triage-hosts.yml` | 采集主机白名单（当前 `lab-a`） |
| `tests/test_triage_collector.py`、`tests/fixtures/triage/*` | 10 个用例 + 三组夹具（正常维护、不同会话对照、模拟失陷） |
| `samples/triage/` | 入库构造样本：`manifest.jsonl`、案件/证据包、独立的 `labels.json` |

## 2. 契约要点

- 案件：`case_id/host_id/revision/created_at/window/clue/status/evidence_groups/publish_seq`；
  每次发布写 `revisions/<NNNN>.json`，`case.json` 指向最新修订。
- 证据包：`package_id/case_id/revision/group/window/coverage_detail/clock/events`，事件最小字段
  `event_id/observed_at/source/event_type/result/account_ref/session_ref/evidence_id`；
  未知值显式为 `null`，`sources` 记录跨来源去重后的来源集合。
- 摘要外置：manifest 与案件修订记录 `sha256`；`--verify` 重算，篡改返回退出码 4。
- 与基线的边界：独立根目录 `/var/lib/host-triage`、独立 manifest 与索引；基线快照 schema v1 与定时器不受影响。

## 3. 离线回归（10/10）

```text
python -m unittest discover -s tests -p 'test_triage_collector.py'
→ Ran 10 tests ... OK
```

覆盖：
1. 正常维护：3 组齐备，`auth` 中 journal 与 auth.log 的同一条登录只计一次且保留两个来源；
2. 幂等重跑不新增 revision；补入新材料后 revision 2，`revisions/0001.json` 保留；
3. `journal` 不可用 + `auth.log` 缺失 → `coverage=unavailable` 且 notes 保留原因；
4. `auth.log` 轮转 → `coverage=partial`；
5. 事件时间超出窗口 2 分钟 → `clock=skewed`，窗口外事件不进入 `events`；
6. 篡改证据文件 → `--verify` 退出码 4；
7. 主机不在白名单 → 退出码 2、`error_class=invalid_input`；
8. 失败/未知账户登录保留（不因账户白名单丢弃），原始 IP 不落盘；
9. `different-session`：两个并发会话的登录/特权动作不被合并，sudo 会话关联为 `audit-99`；
10. 标签与证据分离：证据包中没有 `label`/`verdict`，`labels.json` 单独存放。

## 4. 云端真实采集（授权演练账户）

在杭州实例上创建一次性演练账户 `triage-demo`（仅公钥登录），登录后立即采集，最后删除账户。
案件：`IR-DRILL-20261209-01`，根目录 `/var/lib/host-triage`。

```text
python3 -m collector.triage_case --collect \
  --case-file /tmp/case-drill.json --root /var/lib/host-triage \
  --schemas schemas --maintenance-file /root/triage/maintenance.json \
  --allowed-hosts knowledge/triage-hosts.yml
```

| revision | 触发 | auth | activity | maintenance | verify |
|---|---|---|---|---|---|
| 1 | 首次（时区未修） | 0 | 0 | 0 | 4/4 |
| 2 | 时区修复后（维护过滤有误） | 4 | 8 | 0 | 8/8 |
| 3 | 维护过滤修复 | 2 | 4 | 1 | 12/12 |
| 4 | auth.log RFC3339 解析后 | 1 | 3 | 1 | **16/16** |

最终修订（rev 4）：
- `auth`：1 条成功登录，`sources=["auth_log","journal"]`——真实 journald 与 auth.log 的同一登录被合并；
- `activity`：3 条（会话打开/关闭、特权动作）；
- `maintenance`：1 条工单 `CHG-DRILL-0001`，`coverage=complete`；
- `clock=trusted`，`coverage=complete`；
- 证据文件中**不含**原始私有 IP（`127.0.0.1`/`172.16.*` 均未出现），只保留 `src-<sha8>` 代号；
- `--verify` 检查 16 个文件全部通过。

过程中修正了三个真实问题：journalctl 需用 epoch（避免本地时区误解）、auth.log 为 RFC3339 带偏移、维护授权按
「覆盖案件窗口」纳入且操作者代号不参与账户白名单过滤。演练账户 `userdel -r` 后确认已不存在。

## 5. T02 回归

```text
# 云端
python3 -m unittest discover -s tests -p 'test_collector.py'   → rc=0
# 本地全量
python -m unittest discover -s tests                            → 38 tests OK
```

基线采集的夹具结果不变；应急采集使用独立根目录与 manifest，未触碰 `/var/lib/baseline-collector`。

## 6. 未决项

- IR-T2 的服务与读取接口（`ListCases`/`GetCaseEvidence`）尚待实现；当前证据包已按该消费方式组织。
- 真实样本（含原始字节）保留在受控主机的 `/var/lib/host-triage`；仓库只保留构造样本与脱敏结论。
- 演练账户的失败登录（无效用户）发生在账户删除后的重建竞态；失败行解析已补齐并有单测，真实采集的失败样本可复跑。
- 证据包不含命令参数与环境变量；如后续研判需要更多字段，必须同步契约版本与脱敏测试。
