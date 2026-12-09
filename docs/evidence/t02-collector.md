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

## 6. 云上真实采样（2026-12-09 11:34–11:42）

演示服务：`deploy/demo`（`demo/console`，发布 `0.0.0.0:18080`）与 `deploy/demo-b`（同名服务、不同项目，仅 `127.0.0.1:18081`）。采集器按 `deploy/install-collector.sh` 安装，`baseline` 用户 + `docker` 组，systemd timer 每 5 分钟。

| 快照 | 产生方式 | status | 关键观察 |
|---|---|---|---|
| `lab-a-000001` | 11:34 timer 自然 tick（修复前） | partial | 误判 `network_unsupported`（见下方偏差 1） |
| `lab-a-000002` | 11:34 安装脚本诊断批次（修复前） | partial | 同上 |
| `lab-a-000003` | 11:37 修复后手动批次 | **complete** | demo `0.0.0.0:18080`、demo-b `127.0.0.1:18081` |
| `lab-a-000004` | 11:39 timer 自然 tick（修复后） | **complete** | `source=docker_cli`，绑定同上 |
| `lab-a-000005` | 11:40 整改中：`docker compose stop` | partial | `replicas=not_running`、`bindings=[]`，未把"消失"当成"观测到零" |
| `lab-a-000006` | 11:40 整改后：`compose.remediated.yml up -d` | **complete** | demo 改为 `127.0.0.1:18080` |
| `lab-a-000007` | 11:42 恢复 docker 组后 | **complete** | 采集恢复，序号继续递增 |

`--verify` 对 6 份快照（随后 7 份）全部通过：`{"ok": true, "checked": 7, "problems": []}`。

### 失败不伪装成功（真实模拟）

临时 `gpasswd -d baseline docker` 使运行态不可读：

```text
collect_rc=3
{"ok": false, "error_class": "unavailable", "message": "docker version … permission denied … unix:///var/run/docker.sock"}
latest_seq_before=6 latest_seq_after=6
last_attempt={"status":"failed","error_class":"unavailable","seq":6,...}
last_success_seq=6   snapshot_count=6
```

即 latest 仍指向 6 号成功快照，但 `last_attempt.status=failed` 明确暴露最近失败；恢复组后下一批为 `lab-a-000007`。

### 偏差 1：Compose 用户网络的 `NetworkMode`

真实数据显示 Compose 用户自定义网络下 `HostConfig.NetworkMode` 是**网络名**（`demo_default`），不是 `bridge`；最初映射把它判成 `other` → `network_unsupported` → 连续两批 `partial`。修复为按网络驱动判断（`docker network inspect` 的 `Driver=="bridge"` 才算 `bridge_nat`），并补了 `user-network` 与 `macvlan-network` 两个夹具与用例（28 个用例全绿）。前两批 partial 快照保留为历史，不做改写。

## 7. 当前运行态

- `baseline-collector.timer`：enabled，每 5 分钟；单元文件见 `collector/baseline-collector.{service,timer}`。
- 状态目录：`/var/lib/baseline-collector`（`snapshots/lab-a/*.json`、`index/lab-a.json`、`manifest.jsonl`），属主 `baseline`。
- 演示服务保持在整改后状态（仅回环），`demo-b` 始终回环，作为稳定身份对照。
