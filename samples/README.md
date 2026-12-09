# 样本台账

## 目录约定

- `samples/manifest.jsonl`：**已入库**的样本台账，一行一条，字段与运行时
  `$BASELINE_SNAPSHOT_ROOT/manifest.jsonl` 相同，但 `path` 指向本目录下的样本文件。
- `samples/constructed/`：由固定样本（`tests/fixtures/docker/*`）生成的**构造样本**，
  `source` 字段为 `fixtures`，只能用于回归与演示，**不得计入云上实测**。
- 云上真实样本保存在受控宿主的 `/var/lib/baseline-collector`（`source` 为 `docker_cli`），
  不进入仓库；交接时只导出脱敏摘录到 `docs/evidence/`。

## 当前内容

| 文件 | 来源 | 说明 |
|---|---|---|
| `constructed/lab-a-000001.json` | `fixtures` | 完整运行态且零映射（demo/console 与 demo-b/console 均合规） |

复现命令（仓库根）：

```sh
python -m collector.collect --once \
  --fixtures tests/fixtures/docker/complete-zero-mapping \
  --root /tmp/baseline-samples --host-id lab-a --now 2026-12-09T02:05:00Z
python -m collector.collect --verify --root /tmp/baseline-samples --host-id lab-a
```
