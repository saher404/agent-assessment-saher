# 迁移与前端验收（2026-12-12）

## 1. 主机基线迁入 Guest

- 新增 `collector/publish_host_baseline.py`：在宿主机只读采集 15 条规则所需事实，写入
  `/var/lib/baseline-collector/snapshots/<host>/<seq>.json` 与 index；快照含 `host_facts`；
- 新增 `agent/host-baseline/main.mjs`：Guest 经 OctoBus `GetSnapshot` 取快照，调用镜像内
  `baseline.rules.evaluate` 评估 15 条规则，写 JSON/Markdown 报告；
- Guest 镜像 `baseline-guest:t09` 已包含 `baseline/` 规则包；
- 旧 `baseline-collector.timer` 已停用，新增 `agent-baseline-publish.timer`（6 小时）。

实测：

```text
snapshot=lab-a-000857  collection_status=complete
counts: pass 10 / fail 4 / unknown 1
reports: host-baseline-20261212080202322-e14fd90c.{json,md}
scheduler run baseline-scanner: succeeded（约 1.4s）
```

## 2. 主机应急真实案件

发布案件 `IR-20261212-10`（lab-a，窗口 05:00–08:00Z），Guest 经 OctoBus 拉取案件与证据：

```text
report=tr-IR-20261212-10-1-triage-rules-v1.{json,md}
OctoBus audit: capset=triage-reader, GetCaseEvidence, http_status=200,
user_agent="triage-agent/0.1.0 triage-20261212080203661-63cf6d78"
```

前端“确认结案”经 BFF → scheduler → Guest：

```text
triage_manual_actions:
  case_id=IR-20261212-10, action=confirm, operator=operator,
  from_status=open, to_status=closed, reason=授权与业务核对完成，确认结案
triage_case_state: status=closed, latest_verdict=insufficient
```

（`case.json` 是发布时的只读副本；人工动作以 Guest state.db 为准。）

## 3. 定时触发恢复

```text
scheduler ls:
  baseline-scanner / baseline-scan      cron  0 */6 * * *   next_fire_at 10:00Z
  host-triage      / host-triage-poll  cron  */15 * * * *   next_fire_at 08:15Z
```

## 4. 浏览器人工点选验收（headless Edge，真实点击）

```text
login=201 role=operator; title=安全运营 Agent · 控制台
appVisible=true; overview=项目 baseline-agent · 修订 11 · Agent 2 · Scheduler 2
runs=20; reports=30; hasDownload=true
点击“触发基线巡检” → 首行 run 变化，runTriggered=true
报告搜索 host-baseline → 4 条；下载 HTTP 200；查看正文成功
exceptions=[]（无前端异常）
```

截图：`docs/evidence/ui/bff-dashboard.png`、`bff-run-triggered.png`、`bff-report-view.png`。
复跑：`node tools/bff-browser-check.mjs`（CDP + `CONSOLE_URL`/`TOKEN_FILE`）。

## 5. 第二台真实目标机：北京 CentOS 7.9

- 在 `bj-centos79` 上只读采集 15 条规则事实，快照 `bj-centos79-000001` 经证据卷发布到 OctoBus；
- Guest `baseline-scanner` 以 `{"host_id":"bj-centos79"}` 触发：`succeeded`、904ms，
  `pass 10 / fail 4 / unknown 1`，报告 `host-baseline-20261212082012336-db4feb3b.*`；
- 真实应急案件 `IR-20261212-BJ1`（bj-centos79，窗口 00:00–08:20Z）经 OctoBus 处理：
  `insufficient`，investigation rounds=2、supplement_rpc=2、model_calls=3，
  报告 `tr-IR-20261212-BJ1-1-triage-rules-v1.*`；
- OctoBus 新增 `bj-triage` 实例（hostId=bj-centos79），`triage-reader` 绑定其两个方法；
  `lab-evidence` allowedHosts 扩为 `[lab-a, bj-centos79]`；
- BFF 主机下拉选择 `bj-centos79` 后触发基线，浏览器验收通过，报告 6 条搜索命中。

## 6. 限制

- 北京机的快照/案件已由杭州经受控 SSH 通道拉取（15 分钟 timer，forced command），见 [bj-ssh-channel.md](bj-ssh-channel.md)；
- 第二 OS 仍指 Ubuntu（当前两台均为 CentOS/Ubuntu 控制机，Ubuntu 目标机未接）；
- 人工动作未回写 `case.json`（保留发布快照），以 Guest SQLite 状态为权威；
- token 仍为长期静态值，待轮换/过期策略。
