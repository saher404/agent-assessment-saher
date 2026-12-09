# T03 OctoBus 证据服务与最小授权：实测记录

2026-12-09 15:00–16:05（上海时间）在阿里云杭州实例完成。目标：一个只读证据服务包、两个 unary 方法、一个 capset 精确授权，并用真实 Guest 与真实网关验证成功与拒绝。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `services/baseline-evidence/proto/evidence.proto` | `baseline.v1.EvidenceService`：`GetSnapshot`、`GetChangeRecord` → `EvidenceBlob` |
| `services/baseline-evidence/service.json` | `chaitin.octobus.service.v1`，proto 根目录、配置 schema、入口 |
| `services/baseline-evidence/config.schema.json` | `evidenceRoot`、`maxEvidenceBytes`、`allowedHosts` |
| `services/baseline-evidence/lib/evidence.mjs` | 选择器、证据读取、摘要、变更过滤（纯逻辑） |
| `services/baseline-evidence/bin/evidence.mjs` | SDK 处理器：`defineService` + `runServiceMain` |
| `services/baseline-evidence/package.json` / `package-lock.json` | 固定 `@chaitin-ai/octobus-sdk` 0.6.1 |
| `deploy/bootstrap-octobus.sh` | 幂等导入、实例、capset、token、方法收敛与自检 |
| `tests/gateway.test.mjs` | 11 个契约用例 |
| `tools/gateway-probe.mjs` | 从 Guest 发一次 Connect RPC 并输出摘要 |
| `docs/evidence/t03-catalog.json` | 真实 capset catalog（connect/grpc/mcp 各两条） |

## 2. 离线契约测试

```text
node --test tests/gateway.test.mjs  → 11 tests / 11 pass
```

覆盖：latest、按 ID、previous_of、最近失败拒绝回退、protobuf oneof 形状、平铺字段兼容、
非法选择器（空、多选、`latest:false`、路径注入）、跨主机 ID、白名单主机、未知快照、
坏 JSON、超限、摘要不符、变更记录空结果与目标过滤。

## 3. Bootstrap 幂等

```text
run1_rc=0  run2_rc=0
service list -> 1   instance list -> 1   capset list -> 1
run2: token guest 已存在，保留；GetSnapshot/GetChangeRecord 已选；无多余授权
```

`instance lab-evidence`：`status=running`，config `{"allowedHosts":["lab-a"],"evidenceRoot":"/srv/evidence","maxEvidenceBytes":1048576}`。

## 4. A03 验收矩阵（真实 Guest → 真实网关）

Guest：派生镜像 `baseline-guest:t01` 接入 `baseline-infra_baseline-net`，与 OctoBus 同网。
请求经 `POST /capsets/<capset>/connect/lab-evidence/baseline.v1.EvidenceService/<Method>`。

| 场景 | 结果 |
|---|---|
| 主 capset 有效令牌 `latest` | **200**，`lab-a-000055`，sha256 `e0b86669…` |
| 按 ID `lab-a-000004` | **200**，sha256 `5420ee988d18cfb0691749bd8020851d029e77e1521776b8188f1a2a8a744dfd`（与验收手册 REAL-01 记录一致） |
| `previousOf` `lab-a-000004` | **200**，`lab-a-000003`，sha256 `7c4b65e0…` |
| `GetChangeRecord` | **200**，`change:lab-a-000004:demo:console`，133 B |
| 无令牌 | **401** `capset token is required` |
| 错令牌 | **401** 同上 |
| 无选择器 | **400** `invalid_argument` |
| 跨主机 ID（`lab-b-000001`） | **403** `permission_denied` |
| 未知快照（`lab-a-999999`） | **404** `not_found` |
| 验收 capset（仅 GetSnapshot）取快照 | **200** |
| 验收 capset 调 `GetChangeRecord` | **404** `method is not exposed by capset` |

第 11 行是关键对照：同一 `GetChangeRecord` 在主 capset 返回 200，说明方法确实存在且已实现，
验收 capset 的失败来自授权而不是"方法不存在"，排除假阳性。

访问日志（`octobus logs`）显示每次请求的 `capset/instance/method/http_status/grpc_code/user_agent`，
例如 `200 OK .../GetChangeRecord ua=node`、`401 Unauthenticated`、`403 PermissionDenied`。

## 5. Capset catalog（脱敏摘录）

`docs/evidence/t03-catalog.json` 共 4688 B，`connect_rpc`、`grpc`、`mcp` 各恰好两条：
`baseline.v1.EvidenceService/GetSnapshot`、`/GetChangeRecord`；`backend_instance_status=running`；
descriptor `sha256:aaa01416d53c42c02c7dc02f7f74bd3204ee7e75ca3b032e834e0ad8d838b4e5`。
未见任何 token 值。

## 6. 实机踩到的五个问题（均已修）

| # | 现象 | 根因与修复 |
|---|---|---|
| 1 | `mkdir /srv/packages: Permission denied` | `/srv` 对容器内非 root 只读；服务包改放 `/var/lib/octobus/packages`，并用 `docker exec -u 0` 建目录 |
| 2 | `fork/exec …/bin/evidence.mjs: permission denied` | Windows 检出没有可执行位；bootstrap 在拷贝前 `chmod +x bin/*.mjs` |
| 3 | `token source is empty` | `docker exec` 未加 `-i`，stdin 被关；新增 `oct_stdin` 专用于从 stdin 读密钥 |
| 4 | 重复运行报 `UNIQUE constraint failed: capset_tokens…` | `list-tokens` 对值脱敏不可判重；把 unique 冲突当作幂等信号 |
| 5 | 二次运行报 `MCP tool name conflict` | `select-method` 非幂等；先读当前集合，只补缺失项，并收敛多余授权 |

另有一个协议层发现：OctoBus 把 oneof 解码成 protobuf-es 形状
`{"selector":{"case":"latest","value":true}}`，而不是平铺的 `latest`。处理器同时支持两种形状，
并新增了对应回归用例。

## 7. 未决项

- `docs/evidence/t03-catalog.json` 只含方法与端点，不含凭据；如需给考官，可再导出一份 `--md`。
- 两个角色（baseline / host-triage）的凭据隔离在 IR-T2 落地；本卡只覆盖基线 capset。
