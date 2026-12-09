# 证据索引

实施阶段从空白证据目录开始，逐条填入**实际执行**的命令、版本、时间、执行视角与结果。完整数据留在服务器受控的持久卷；本目录只收脱敏摘录。验收编号见 [acceptance.md](../acceptance.md)。

## 验收矩阵执行状态

| 编号 | 验收项 | 状态 | 证据文件 / 位置 | 最近执行（上海时间） |
|---|---|---|---|---|
| A01 | 平台与项目（CLI、daemon、项目与 cron 可见） | 进行中（daemon 与 CLI 已验；项目与 cron 待 T01） | `deploy/versions.md` §5 | 2026-12-09 09:47 |
| A02 | 自然触发 + 真模型 | 已验证（cron 10:15、10:30 两次自然触发；含真实模型响应 ID） | [t01-vertical.md](t01-vertical.md)、[versions.md](../../deploy/versions.md) §7 | 2026-12-09 10:30 |
| A03 | 能力链与授权 | 未开始 | — | — |
| A04 | 网关审计 | 未开始 | — | — |
| A05 | 业务闭环 | 未开始 | — | — |
| A06 | 经验与消融 | 未开始 | — | — |
| A07 | 网络边界 | 未开始 | — | — |
| A08 | 重启与持久化 | 未开始 | — | — |
| A09 | 故障与幂等 | 未开始 | — | — |
| A10 | 仓库与面试 | 未开始 | — | — |

## 已完成的前置核查

| 项 | 结论 | 位置 |
|---|---|---|
| Workbench 连接受阻与恢复 | 沙箱禁止命名管道导致退出码 6；完整权限下 `exec` 正常 | [aliyun-workbench.md](../aliyun-workbench.md) 末节 |
| 云机基础环境 | Ubuntu 24.04.5 / 4 vCPU / 7.4 GiB / 36G 可用；Docker 29.10.1 + Compose v5.8.1 已装 | [versions.md](../../deploy/versions.md) §1 |
| 镜像与出站可达性 | ghcr.io 可达；Docker Hub 直连不可用 | [versions.md](../../deploy/versions.md) §2–§3 |
| 模型桥接 | DeepSeek 可用；沙箱只拿 scoped token，真实密钥不出 daemon | [versions.md](../../deploy/versions.md) §7 |
| T02 采集器 | 三种契约用例、并发序号、失败与时钟语义通过；云上 7 批真实快照与 `--verify` 全通过 | [t02-collector.md](t02-collector.md) |
| T01 纵向链路 | 一条 run 串起 sandbox、cell、app run ID 与真实模型调用 | [t01-vertical.md](t01-vertical.md) |
