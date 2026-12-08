# 验收、实验与交付手册

这是供实施者执行并供考官复核的清单。实施阶段从空白证据目录开始，把实际命令、版本、时间、执行视角和结果填入 `docs/evidence/index.md`。开发者按[Workbench 接入手册](aliyun-workbench.md)进入指定阿里云实例，在云端项目目录执行命令；需要进入容器时使用部署脚本或 docker compose exec。考官按 A07 和 A10 单独核验其公钥 SSH 入口。

## 验收矩阵

| 编号 | 操作与观察点 | 通过条件和应保存的证据 |
|---|---|---|
| A01 平台与项目 | 主机查询 Docker、Compose、daemon 版本；执行 `agent-compose version`、`agent-compose project ls`、`agent-compose scheduler ls`、`octobus status` | 两个常驻服务正常，自建项目与 cron 可见，应用版本、镜像 digest 和脱敏配置可核对。保存版本清单和 CLI 摘录 |
| A02 自然触发＋真模型 | 记录下次触发时间，等待自然 tick；查 `agent-compose scheduler runs`、`agent-compose scheduler logs --run <外层运行ID>` 及 Guest cell/应用日志 | 有实际运行起止、本次 app run ID、经 daemon 发出的真实模型操作、模型标识、校验有效的业务回应。保存时间、可用的响应 ID 和调度日志。另标明手动诊断运行 |
| A03 能力链与授权 | 容器内检查 service、instance、capset、方法和 token 名。真实 Guest 对业务方法逐次执行有效令牌、无令牌、错令牌。另设临时验收 capset，只发布 GetSnapshot，测试 GetChangeRecord | 正确调用返回可校验证据；两种凭据异常失败；同一有效验收 token 访问已实现但未发布的方法失败。记录实际 HTTP/RPC 状态及 catalog；主 capset 恰含两个方法 |
| A04 网关审计 | `octobus logs --capset baseline-reader --instance lab-evidence`；将本次 call ID 与 access.log 的 user_agent、方法和时间对应 | 从报告可唯一定位一次真实业务请求。若代理覆盖 User-Agent，先修复可验证的关联方式并复测；时间窗内有多次同方法请求时，不得任意挑一条。导出两侧脱敏记录 |
| A05 业务闭环 | 隔离样本经自然触发产生发布偏差，操作者整改、重建并重新采样，下次运行再核查 | 同一期发现开出并在证据充分时关闭。报告附独立的前后证据、规则版本和字段路径。中间缺记录的回放显示待复核且原发现保持打开 |
| A06 经验和消融 | 离线留出集运行基础规则、完整规则和单项移除；挑一项对照回溯原始数据 | 逐例标签、来源、命中及状态差异可复查。完整版本仍错误或未改善的例子也保留。提供计数、分母和复跑命令 |
| A07 网络边界 | 外部验收点只测试本项目已经配置的 SSH、控制面和 OctoBus 地址/端口；主机核对安全组、`ss -lnt` 及两个 daemon 的 Docker 端口映射；Guest 只走数据面 | 考官来源可 SSH；OctoBus 无宿主机发布且公网无入口；agent-compose 控制面受鉴权保护；Guest 缺少管理令牌、宿主 socket 与证据卷。保存视角、时间和结果 |
| A08 重启与持久化 | 记下 boot ID、最新报告及打开的发现，重启服务器；等待新采样和新一次 cron，检查两个 daemon 状态及旧数据 | boot ID 已变化，无需人工拉起，至少一次新的自动运行成功，旧快照、原发现、网关日志和能力配置仍在。重启前后对照证据齐全 |
| A09 故障与幂等 | 在隔离场景注入缺证、网关失效、模型输出无效、旧批次晚到、重复触发及报告写入中断 | 归类和重试符合契约，已有发现不会被错误关闭，不产生重复周期，故障解除可恢复报告。保存一个代表性失败及恢复过程 |
| A10 仓库和面试 | 检查仓库授权、代码配置完整性、Git 历史、README 登录入口、考官公钥指纹，并从干净检出走说明 | 仓库地址及 SSH 地址、用户名、端口可提交；服务器在约定时段在线。考官能查项目、方法、报告和审计。保留 30 分钟演练提纲及 2–3 个实际复盘 |

## 平台核验要点

以下 CLI 使用固定提交中存在的语法。生产执行时，令牌从部署侧受保护的环境或输入流读取。方法选择应在令牌配置完成后进行。独立容器内运行 CLI 时，先确认其能看到要导入的本地包路径。

```sh
# 首次初始化的关键顺序。幂等、差异比对与 token 轮换由 bootstrap 脚本负责。
octobus service import baseline-evidence ./services/baseline-evidence
octobus instance create lab-evidence --service baseline-evidence --config-json '{"evidenceRoot":"/srv/evidence"}'
octobus capset create baseline-reader --name BaselineReader
printf '%s' "$BASELINE_CAPSET_TOKEN" | octobus capset add-token baseline-reader guest --token-stdin
octobus capset add-instance baseline-reader lab-evidence --no-all-methods
octobus capset select-method baseline-reader lab-evidence /baseline.v1.EvidenceService/GetSnapshot
octobus capset select-method baseline-reader lab-evidence /baseline.v1.EvidenceService/GetChangeRecord
octobus catalog baseline-reader --all --json
octobus logs --capset baseline-reader --instance lab-evidence
```

在 Guest 中通过 Connect RPC 以 `{"hostId":"lab-a","latest":true}` 请求 `GetSnapshot`；解码 `jsonUtf8` 并重算 SHA-256。随后用同一客户端省掉 Authorization 或换成无效 token 验证拒绝。测试未发布方法应保留它在同一实例上经主 capset 成功调用的对照。不要把不存在的方法、坏 JSON 或错误路由导致的失败算作权限测试通过。CLI 大小写及镜像工作目录以实际部署记录为准。[上游核对依据](upstream.md)

## 最小业务测试集

下表是**计划用例**，其中场景是否采集成功需填入样本台账。保留一组独立部署的留出序列；无法在宿主机实现的分支可用明确标为构造的单元测试覆盖。不能将其计为云上实测。

| 场景 | 可观察事实 | 预期 |
|---|---|---|
| C01 仅声明 | bridge/NAT、完整观测、只声明 expose；策略禁止宿主机发布 | PASS，报告含运行态零映射证据 |
| C02 回环差异 | 相同实际绑定 127.0.0.1，分别对两种批准策略求值 | 允许回环为 PASS，禁止任何发布为 VIOLATION |
| C03 全地址 | 明确观察到绑定 0.0.0.0，策略只允许 IPv4 回环 | VIOLATION；事实为发布范围越界，公网可达性单列为“未核验” |
| C04 双栈 | IPv4 合规，IPv6 实测存在全地址绑定 | VIOLATION，给出 IPv6 证据 |
| C05 覆盖未知 | IPv4 合规、IPv6 未采到，同一资产的 IPv6 状态也无禁用证明 | REVIEW，保留已有发现 |
| C06 重建序列 | 违规 → 容器短暂消失 → 同服务重建并全量合规 | 打开 → 保持 → 关闭，前后引用可查 |
| C07 稳定身份 | 项目 A 和 B 存在同名服务，仅 B 完成整改 | A 原发现保留；B 结果独立 |
| C08 副本缺失 | 声明两副本但只观测到一个合规副本；另做只观测到一个违规副本的对照 | 前者 REVIEW；后者保留该已确认 VIOLATION 的证据 |
| C09 顺序／重复 | 相同快照重复提交，较旧快照晚于新合规快照返回 | 不重复开单、不开倒车；历史观察保留 |
| C10 适用性 | host 网络模式，或快照已过期，或身份归属未知 | REVIEW，报告明确还需什么证据 |
| C11 可信性 | 模型声称存在未提供的证据 ID，或快照同 ID 内容已变化 | 拒绝不可信结果，运行不完整，已发布状态不变 |
| C12 崩溃恢复 | 已提交 SQLite 后报告写入失败，或两进程竞争同一输入 | 从已提交数据恢复报告，活动发现唯一 |

## 消融设计与计数

| 方案 | 固定条件 | 有意改变的判断 |
|---|---|---|
| `basic` | 相同输入、时间、策略和真值 | 朴素对照仅按当前采到的 IPv4 映射判断，并在映射消失时把旧发现视作已解除。在评测库内运行 |
| `full` | 相同条件 | 执行完整 R01–R04，显式计算覆盖状态及整改复核 |
| `without_coverage` | 保留其余逻辑 | 评估版本把未观测地址族当作无绑定，暴露 C05 的差异；保留对已明确观测到的越界绑定的判定 |
| `without_rebuild_guard` | 保留其余逻辑 | 评估版本在目标实例消失时关闭旧发现，用于检验 C06 的错误关闭 |

完整版本、单项移除共用主评估入口，退化逻辑限定在评测模式。若样本未触发相应分支，记为无差异并注明原因。人工标签有三类；在已知违规及已知合规子集上分别报告错误分类和转人工，不能把 REVIEW 隐入分母。误报率＝实际合规却判违规的数量／全部已知合规数；漏报率＝实际违规却判合规的数量／全部已知违规数；另报实际违规被转人工的数量／全部已知违规数。报告整体 REVIEW 数／全部样本数、真值为证据不足但被判合规的数量，以及错误关闭次数／全部预标注“应保持打开”的转移机会。分母为零时显示“无适用样本”。小样本同时给绝对数量。

## 证据归档和面试顺序

每轮示范在证据索引记录：代码提交、平台镜像 digest、数据标签、快照 ID 与摘要、规则与策略版本、scheduler run 与 app run、RPC call ID、模型调用、报告路径和可复核命令。文档使用受控导出的脱敏摘录；完整数据保留在服务器权限受控的持久卷。

| 时长 | 展示路线 | 考官可现场提出的复核 |
|---|---|---|
| 5 分钟 | 打开整改前后两份报告，说明谁使用、何时触发、代码和模型分工 | 找到发现对应的原始字段 |
| 10 分钟 | 展示调度、真实 Guest、能力目录、鉴权和审计 | 从报告反查一条 OctoBus 调用，说明直连后端会失去哪层授权和审计 |
| 10 分钟 | 展示有人工依据的真实误判、规则文件和留出集对照 | 在同一输入移除一条规则，解释结论为何变化 |
| 5 分钟 | 选 2–3 个实施时实际遇到的问题 | 给出故障证据、定位、修复、复测与仍存在的局限 |
