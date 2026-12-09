# T02 快照契约与宿主采集器：实测记录

2026-12-09（上海时间）在 Windows 开发机完成离线部分；云上真实采样与 systemd 计时器见文末待办。

## 1. 交付物

| 文件 | 作用 |
|---|---|
| `schemas/snapshot.schema.json`、`schemas/change-record.schema.json` | 契约的机器可读版本（受限关键字集） |
| `knowledge/assets.yml` | 纳管资产白名单：`lab-a` 的 `demo/console` 与同名对照 `demo-b/console` |
| `collector/yamlite.py` | 标准库约束下的 YAML 子集解析器（fail-closed） |
| `collector/schema.py` | 受限 JSON Schema 校验器（未知关键字载入即报错） |
| `collector/docker_source.py` | `DockerCliSource` 与 `FixtureSource`，只投影白名单字段 |
| `collector/collect.py` | CLI：`--once` / `--verify`，锁内分配序号、原子发布、manifest/index |
| `collector/baseline-collector.service`、`.timer` | 每 5 分钟一次，`Persistent=true` |
| `deploy/install-collector.sh` | 建 `baseline` 用户并安装单元 |
| `tests/test_collector.py` 等 | 26 个用例 |

## 2. 执行结果（离线）

```text
python -m unittest discover -s tests            → Ran 26 tests in 1.045s  OK
python -m collector.collect --once \
  --fixtures tests/fixtures/docker/complete-zero-mapping \
  --root var/offline --host-id lab-a --now 2026-12-09T02:05:00Z
  → exit 0，snapshot_id lab-a-000001，sha256 f452199c71d41ff94c35ad0987a105165d442eeb08062e46834f0c783d6c51c3
python -m collector.collect --verify --root var/offline --host-id lab-a
  → exit 0，{"ok": true, "checked": 1, "problems": []}
```

`var/offline` 下的产物：`snapshots/lab-a/000001.json`（1014 B）、`manifest.jsonl`（289 B）、`index/lab-a.json`。
构造样本另存为 `samples/constructed/lab-a-000001.json`，台账在 `samples/manifest.jsonl`。

## 3. 三种契约用例（卡里要求先写）

| 用例 | 夹具 | 断言 |
|---|---|---|
| 完整运行态且零映射 | `complete-zero-mapping` | `collection_status=complete`；两个目标 `ipv4=observed`、`ipv6=disabled_verified`、`bindings=[]` |
| 地址族证据丢失 | `address-family-lost` | `collection_status=partial`；`demo` 的 `ipv4/ipv6=unknown`、`coverage_reasons.ipv4=inspect_failed`；`demo-b` 不受影响 |
| 同 ID 字节摘要被篡改 | 前一条用例后追加一个字节 | `--verify` 退出码 **4**，`problems` 指向 `lab-a-000001` |

## 4. 其他已覆盖的语义

- **序号与并发**：4 个进程同时采集同一根目录，序号恰好 `1..4`，manifest 4 行，`index.latest_seq=4`（O_EXCL 锁 + 陈旧锁回收）。
- **失败不伪装成功**：`daemon=unavailable` 时退出码 **3**，`index.last_attempt.status=failed`、`error_class=unavailable`，不产生快照与 manifest 行。
- **时钟回退**：先 `12:00` 后 `11:00` → `clock_status=backwards`，`collection_status` 降为 `partial`。
- **确定性**：同一夹具、同一 `--now`、不同根目录两次运行，SHA-256 完全一致（`f452199c…`）。
- **host 网络**：`network_mode=host` → `ipv4/ipv6=unknown`、`coverage_reasons.network_unsupported`，不做“无映射即合规”的推断。

## 5. 与计划的偏差与实现决定

- **YAML 解析**：Python 只能用标准库，因此自写 `yamlite` 子集；锚点、别名、标签、多文档、块标量、流式集合一律报错退出，不静默降级。
- **schema 校验**：自写受限校验器，遇到未实现的关键字在**载入期**报错，避免“看起来校验了”。
- **摘要位置**：计划示例把 `sha256` 放进 `EvidenceBlob`；快照文件本身不存摘要，由 index/manifest 承载，便于篡改检测。
- **契约增补**：`source`、`clock_status`、`coverage_reasons`、`check_id`、索引 `last_attempt/last_success` 已同步写入 [contracts.md](../contracts.md) §2。

## 6. 待办（云上，属同一张卡）

- 在实例上部署内部演示服务（`demo/console` 发布 `0.0.0.0:18080`，`demo-b/console` 仅回环），采集整改前/重建中/整改后三批真实样本。
- 安装 `baseline-collector.timer`，观察两次自然 5 分钟批次，确认序号递增与 `source=docker_cli`。
- 模拟部分实例不可读，确认批次记录缺项且 latest 不冒充成功。
- 保留一份真实样本与独立标注来源（`samples/` 只放构造样本，真实样本留在受控宿主机）。
