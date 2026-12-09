# IR-T2 经 OctoBus 发布应急能力：实测记录

2026-12-09 18:15–18:55（上海时间）。目标：把 IR-T1 的案件/证据发布成只读服务，建立实例与两套 capset，验证隔离与调用证据。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `services/host-evidence/{service.json,proto/triage.proto,lib/triage.mjs,bin/triage.mjs,config.schema.json,package*.json}` | `triage.v1.TriageService`：`ListCases` + `GetCaseEvidence` |
| `deploy/bootstrap-host-triage.sh` | 幂等导入服务、建 `lab-triage` 实例、建 `triage-reader`/`triage-acceptance` 两套 capset 与 token，显式收敛方法集合 |
| `deploy/probe-triage.mjs` | Guest 侧探针：合法方法、验收方法、双向交叉拒绝、基线回归，并输出 call id |
| `deploy/compose.yml` | OctoBus 只读挂载 `/var/lib/host-triage:/srv/triage:ro` |
| `tests/triage-gateway.test.mjs` | 12 个用例 |

## 2. 方法面与错误语义

- `ListCases(host_id, cursor, limit, prefix, since)`：按 `publish_seq` 升序；`cursor` 为上一页末条序号；`limit` 默认 20、最大 100；`prefix`/`since` 有界过滤。
- `GetCaseEvidence(host_id, case_id, revision, group)`：必须显式给出正整数 `revision` 与 `auth|activity|maintenance`；返回 base64 证据包与 `sha256`，并与案件修订里的摘要比对。
- 区分：空目录 → 成功零行；缺 `case.json` → `UNAVAILABLE`；未知案件/修订/证据文件 → `NOT_FOUND`；摘要冲突 → `UNAVAILABLE(reason=digest_mismatch)`；跨主机 → `PERMISSION_DENIED`；非法选择器 → `INVALID_ARGUMENT`。

## 3. 离线回归（12/12）

```text
node --test tests/triage-gateway.test.mjs  → tests 12 / pass 12 / fail 0
```

覆盖：默认清单字段、游标分页与 `total`、prefix/since、空目录、缺 `case.json`、非法 host/limit/cursor/since/prefix、三个证据组成功读取、未知案件/修订、证据缺失、摘要冲突、大小上限、案件归属不一致、配置缺项 fail-closed。

踩坑：Windows + 中文路径下 `fs.cpSync` 递归复制直接崩溃（0xC0000409），测试改用逐文件复制。

## 4. 云端隔离与真实调用

实例 `lab-triage`，capset 与方法集合（`octobus catalog`）：

| capset | 方法数 | 方法 |
|---|---|---|
| `triage-reader` | 2 | `ListCases`、`GetCaseEvidence` |
| `triage-acceptance` | 1 | `GetCaseEvidence` |
| `baseline-reader`（回归） | 2 | `GetSnapshot`、`GetChangeRecord` |

Guest 容器（`baseline-guest:t07`）内用真实 token 调用，结果（`probe_ok=true`）：

| 场景 | HTTP | 说明 |
|---|---|---|
| triage `ListCases` | 200 | 真实清单 |
| triage `GetCaseEvidence`（`IR-DRILL-20261209-01` rev4 auth） | 200 | 摘要校验通过 |
| acceptance `GetCaseEvidence` | 200 | 验收可读 |
| acceptance `ListCases` | 404 `not_found` | 方法未在 capset 中公开 |
| baseline token 调 triage | 401 `unauthenticated` | 双向交叉拒绝 |
| triage token 调 baseline | 401 `unauthenticated` | 双向交叉拒绝 |
| baseline 自身 `GetSnapshot` | 200 | 原能力未受影响 |

审计关联：7 个请求的 call id 全部在 OctoBus access.log 中找到对应行（`triage-probe/0.1.0 <call_id>`），覆盖 reader/acceptance/baseline 三个 capset。

## 5. 凭据与边界

- 两套 token 分别存于 `/root/agent-assessment/.env` 的 `TRIAGE_CAPSET_TOKEN`、`TRIAGE_ACCEPTANCE_TOKEN`；bootstrap 只从环境读取，不写进生成文件或日志。
- 服务容器只读挂载 `/srv/triage`，不接触宿主机 Docker socket、SSH 目录或基线证据卷。
- 基线 catalog 复查仍为 2 个方法，`lab-evidence` 实例状态 running。

## 6. 未决项

- IR-T3 将消费这些方法实现规则、模型与报告；Guest 侧的 token 下发方式在 IR-T4 接入调度时确定（与基线一致走 daemon 环境 + sandboxEnv）。
- 当前 `GetCaseEvidence` 只返回单个证据组；跨组时间线合成由 IR-T3 的规则代码完成。
- 验收 capset 的越界方法语义为 404（与基线一致），已在探针中固定为期望值。
