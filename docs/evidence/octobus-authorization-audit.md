# OctoBus 授权链与审计核对（2026-12-12）

## 1. 范围

核对 `service → instance → capset → token/方法绑定`，并抽查 Guest 真实调用的访问日志。
所有命令在控制宿主机执行，输出中的 token 已脱敏。

## 2. service

```text
octobus status            -> services: 2, status: ok
octobus service list      -> baseline-evidence, host-evidence
```

| service | 方法 | 说明 |
|---|---|---|
| `baseline-evidence` | `baseline.v1.EvidenceService/GetSnapshot`、`GetChangeRecord` | 只读快照/变更 |
| `host-evidence` | `triage.v1.TriageService/ListCases`、`GetCaseEvidence` | 只读案件/证据组 |

每个服务恰好两个 unary 方法，无写接口。

## 3. instance

| instance | service | config 关键项 |
|---|---|---|
| `lab-evidence` | baseline-evidence | `evidenceRoot=/srv/evidence`，`allowedHosts=[lab-a, bj-centos79]`，`maxEvidenceBytes=1048576` |
| `lab-triage` | host-evidence | `triageRoot=/srv/triage`，`hostId=lab-a`，`allowedHosts=[lab-a]`，`maxPageSize=100` |
| `bj-triage` | host-evidence | `triageRoot=/srv/triage`，`hostId=bj-centos79`，`allowedHosts=[bj-centos79]`，`maxPageSize=100` |

实例只挂载只读证据卷；`/srv/evidence`、`/srv/triage` 不写回。实例监听在内部地址，不对公网发布。

## 4. capset 与方法绑定（最小权限）

| capset | 方法 |
|---|---|
| `baseline-reader` | GetSnapshot、GetChangeRecord |
| `triage-reader` | ListCases、GetCaseEvidence |
| `baseline-acceptance` | GetSnapshot |
| `triage-acceptance` | GetCaseEvidence |

- `baseline-reader` 绑定 `lab-evidence`；`triage-reader` 绑定 `lab-triage` 与 `bj-triage`；
- `IncludeAllMethods=false`，未出现多余方法；
- token 清单存在且已脱敏；当前 token 为长期静态值，**没有过期/自动轮换证据**，列为后续整改项。

## 5. 访问审计（真实 Guest 调用）

```json
{"ts":"2026-12-12T08:01:54Z","protocol":"connect","capset":"baseline-reader",
 "service":"baseline-evidence","instance":"lab-evidence",
 "method":"baseline.v1.EvidenceService/GetSnapshot",
 "route":"/capsets/baseline-reader/connect/lab-evidence/baseline.v1.EvidenceService/GetSnapshot",
 "http_status":200,"grpc_code":"OK","duration_ms":10,
 "user_agent":"baseline-agent/0.2.0 host-baseline-20261212080154172-abcdaf6a call-..."}
```

```json
{"ts":"2026-12-12T08:02:03Z","protocol":"connect","capset":"triage-reader",
 "service":"host-evidence","instance":"lab-triage",
 "method":"triage.v1.TriageService/GetCaseEvidence",
 "route":"/capsets/triage-reader/connect/lab-triage/triage.v1.TriageService/GetCaseEvidence",
 "http_status":200,"grpc_code":"OK","duration_ms":5,
 "user_agent":"triage-agent/0.1.0 triage-20261212080203661-63cf6d78 call-..."}
```

审计记录包含时间、capset、service、instance、method、route、状态码、耗时、来源地址与 user-agent，
可从 Guest 报告中的 call_id 关联到 OctoBus 访问日志。

## 6. 边界与缺口

- OctoBus 9000 端口未发布到宿主机/公网（`curl 127.0.0.1:9000` 无响应），Guest 经内部 `baseline-net` 访问。
- BFF 不调用 OctoBus，只触发 scheduler 与读报告；证据访问只发生在 Guest。
- 缺口：token 轮换/过期、访问日志保留周期与导出、按人/按角色的审计视图尚未实现。
- 演示命令：`octobus service list`、`instance get`、`capset list-methods/list-instances/list-tokens`、`logs --limit`。
