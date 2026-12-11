# T04 基线领域判据：实测记录

2026-12-09 16:20–16:35（上海时间）。目标：把 R01–R04 做成可执行、可回归、可用真实快照回放的判据。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `knowledge/rules.yml` | 四条判据的 ID、版本、适用策略、执行器与参数（时效阈值、时钟容差） |
| `agent/rules.mjs` | 规则加载（fail-closed）、资产清单加载、快照校验、判定执行、JSON Pointer 解析 |
| `knowledge/cases.md` | 每条判据的适用条件、已知识别边界与仍为假设的部分 |
| `tests/rules.test.mjs` | 21 个断言（表驱动 + 专项） |
| `tools/rules-replay.mjs` | 用真实快照回放，评估时钟取 `captured_at` |

## 2. 离线回归

```text
node --test tests/rules.test.mjs  → tests 21 / pass 21 / fail 0
```

覆盖：R01 全地址、R01 IPv6、仅 EXPOSE 无发布、回环合规、地址族未观察、违规优先于部分覆盖、
零副本、host 网络、身份未知、快照过期、时钟回退、策略版本不可比、同名跨项目、
R04 关闭资格（可比/不可比/仍有违规）、`no_host_publish` 下回环也算违规、
规则禁用后结论变化（消融可见）、未知规则 ID / 未注册执行器 fail-closed、地址判定函数。

## 3. 真实快照回放（REAL-01 输入）

从云机取回四份不可变快照，SHA-256 与验收手册 REAL-01 表逐字一致：

| 快照 | SHA-256（前 16 位） | demo/console 判定 | 依据 |
|---|---|---|---|
| `lab-a-000004` | `5420ee988d18cfb0` | **VIOLATION** | `0.0.0.0:18080` 超出 `ipv4_loopback_only`（R01） |
| `lab-a-000005` | `74a2d7082e8f813c` | **REVIEW** | `zero_running_replicas`（R02），未把"消失"当合规 |
| `lab-a-000006` | `c3453c1cb836310f` | **PASS** | 回环 `127.0.0.1:18080`，副本完整（R03） |
| `lab-a-000007` | `136e978ed983a688` | **PASS** | 独立合规观察（R03） |

`demo-b/console` 在四批中始终 `PASS`，验证同名跨项目互不影响。
回放命令：

```sh
node tools/rules-replay.mjs --dir /path/to/real01
```

评估时钟取每份快照的 `captured_at`（按验收手册要求，避免历史样本被判过期）。

## 4. 关键实现约定

- **顺序**：时效 → 适用性（策略版本、网络、身份）→ R01 违规 → R02 覆盖 → R03 合规 → R04 关闭资格。
  "已证实违规 + 其他副本未知"因此判 VIOLATION，而不是被覆盖不足淹没。
- **规则表 fail-closed**：未知 ID、重复 ID、未注册执行器、未实现策略、缺少四条判据之一，加载即失败。
  禁用某条规则会让同一用例的结论变化（见消融用例），说明规则真的参与判定。
- **证据引用**：`{evidence_id: snapshot_id, pointer: "/targets/0/instances/0/bindings/0"}`，
  `resolvePointer()` 可回取原始值（测试断言取到 `host_ip=0.0.0.0`、`host_port=18080`）。
- **R04 只算资格**：`close_eligible` 需要 `prior.open` + 策略可比 + 资产一致；真正开闭与幂等由 T05 的事务完成。

## 5. 与契约的字面差异

契约写"仅绑定 127.0.0.1"，实现按 RFC 1122 的 `127.0.0.0/8` 判回环。本环境样本只出现 `127.0.0.1`，
两种判定结果一致；若组织要求严格只允许 `127.0.0.1`，改 `isLoopbackIPv4` 一处即可。该差异记入
[knowledge/cases.md](../../knowledge/cases.md)。

## 6. 未决项

- T05 需要用 `prior` 状态调用本执行器并落库；本卡不写状态。
- 规则文件由 Node `yaml@2.9.1` 解析，Python 采集器只读资产清单（`yamlite` 子集）；
  两套解析器对 `assets.yml` 的一致性对照留到 T08 评测。
- REAL-01 的完整断言（含关闭记录与计数）依赖 T07 的端到端流程。
