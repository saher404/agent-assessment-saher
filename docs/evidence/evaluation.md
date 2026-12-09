# T08 评测与真实案例回归：实测记录

2026-12-09 17:35–17:50（上海时间）。基线部分完成；主机应急评测（`--workflow host-triage`）依赖 IR-T3/IR-T4，尚未实现，明确标记待办。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `evaluation/splits.json` | 按完整变更序列分组：dev 4 个构造序列；holdout 含真实整改序列与 3 个构造序列 |
| `evaluation/truth.json` | 人工真值（运行评测前记录），按快照与资产给出期望判定与生命周期 |
| `evaluation/data/seq-real-20261209/` | REAL-01 的四份不可变快照（sha256 与验收手册一致） |
| `evaluation/data/seq-*/` | 7 个构造序列（由 `evaluation/build-fixtures.mjs` 确定性生成，`--check` 校验） |
| `evaluation/baselines/{full,basic,without_coverage,without_rebuild_guard}.mjs` | 四个对照配置 |
| `evaluation/run.mjs` | 评测入口：固定时钟（快照采集时刻）、内存状态库、逐样本可追溯 |
| `tests/evaluation.test.mjs` | 8 个用例（真值一致、确定性、消融差异、入口行为） |

## 2. 固定条件

- 数据：真实快照 + 构造样本，均以文件形式固定；构造样本由脚本生成并可 `--check`。
- 时钟：每步使用快照的 `captured_at`（回放时钟），不随运行时间漂移。
- 策略/规则：`knowledge/assets.yml`、`knowledge/rules.yml`（`policy-v1` / `rules-v1`）。
- 模型：评测不调用模型（确定性对照）；真实模型记录另列于 T06/T07。

## 3. 留出组结果（13 个样本-资产）

```text
npm run evaluate -- --split holdout --variant full
npm run evaluate -- --split holdout --variant all
```

| 变体 | 样本 | 判定一致 | 误报 | 漏报 | 待复核 | 漏开单 | 漏关闭 | 错误关闭 |
|---|---|---|---|---|---|---|---|---|
| `full` | 13 | **13** | 0 | 0 | 3 | 0 | 0 | 0 |
| `basic` | 13 | 10 | 0 | 0 | 0 | 0 | 2 | **2** |
| `without_coverage` | 13 | 12 | 0 | 0 | 2 | 0 | 0 | 0 |
| `without_rebuild_guard` | 13 | 11 | 0 | 0 | 1 | 0 | 2 | **2** |

分母：`expected_pass=7`、`expected_violation=3`、`expected_review=3`；`expected_open=3`、`expected_kept=2`、`expected_closed=2`。
`full` 的逐样本结果全部与真值一致，包括真实整改序列 `000004 opened → 000005 kept → 000006 closed → 000007 none`。

**全部样本（dev+holdout，18 个样本-资产）**：`full` 18/18；`basic` 13/18，出现漏报 1、漏开单 1、漏关闭 2、错误关闭 2
（漏报来自 dev 组的 IPv6 样本，说明朴素基线忽略地址族；该样本不在留出组）。

## 4. 最有解释价值的退化

- `basic` 在 `lab-a-000005`（容器消失）把"没有映射"当作合规并关闭，随后 `000006` 又错过真正的关闭——**错误关闭 2 次**。
- `without_rebuild_guard` 同样在 `000005` 与构造重建序列的中段错误关闭（2 次），证明重建保护是必要的。
- `without_coverage` 在 `lab-a-000103`（IPv6 未观测）把 REVIEW 降为 PASS（判定一致 12/13），但没有触发错误关闭——说明覆盖检查的贡献是"避免误判合规"，而不是直接影响开闭。
- 三组退化都没有产生**误报**（把合规判成违规）：本数据集上，规则的方向性错误是"过于宽松"，不是"过于严格"。

## 5. REAL-01 真实案例回归（云端，真实 Guest + OctoBus + DeepSeek）

以空状态库开始，四步共用同一状态；每步回放时钟取 `captured_at`：

| 快照 | 应用运行 ID | 判定 | 生命周期 | 模型动作 | RPC | 模型响应 ID |
|---|---|---|---|---|---|---|
| `000004` | `baseline-20261209092507350-dba21b4f` | VIOLATION | opened | summarize | 1 | `dc6f4937-…` |
| `000005` | `baseline-20261209092509852-c2e5225f` | REVIEW | kept | read_previous | 2 | `3a91b184-…` |
| `000006` | `baseline-20261209092514281-c81c30be` | PASS | closed | summarize | 1 | `15dba19f-…` |
| `000007` | `baseline-20261209094511410-be0bcae1` | PASS | none | summarize | 1 | `9fa4843d-…` |

四批后状态库计数：`attempts=6`、`open_findings=0`、`closed_findings=1`、`findings_total=1`；
唯一发现为 `demo/console`，`cycle=1`，`open@lab-a-000004`，`closed@lab-a-000006`。
`000007` 的 sha256 为 `136e978ed983a688…`，与验收手册一致；报告含 `call-862165a9-…` 与模型响应 `9fa4843d-…`。
**结论：PASS**（判定、开闭、审计关联均符合 REAL-01 的四步预期）。

## 6. REAL-02 与 host-triage 评测（待办）

`IR-LIVE-20261209-01` 的人工调查与脱敏证据已归档，但应急规则/状态机（IR-T1～IR-T4）尚未实现，
因此：

```text
node evaluation/run.mjs --workflow host-triage --split holdout --variant full
→ exit 3，{"error_class":"not_implemented","message":"host-triage 评测依赖 IR-T3/IR-T4 …"}
```

这是显式的未实现错误，不是"通过"。REAL-02 的两个证据可见阶段、H01–H06 与两项单规则移除，
在 IR-T4 完成后按同一套 runner（`--workflow host-triage`）补齐。

## 7. 复跑与限制

- 复跑：`npm run evaluate -- --split holdout --variant all`；两次运行结果一致（`tests/evaluation.test.mjs` 断言）。
- 构造样本覆盖 C01/C03/C04/C05/C07/C08/C10 与重建序列；**样本量小**，指标以绝对数和分母呈现，不外推为总体性能。
- 真实样本只有一条整改序列；`full` 的 13/13 不能代表泛化能力，留出集仍需扩充。
- 评测不调用模型；真实模型选择与引用校验的证据在 `docs/evidence/t07-workflow.md` 与 `t06-model.md`。
