# 交付复核 · 2026 年 12 月 13 日

## Web 操作示例

[Web 登录地址](../../README.md#web-控制台登录地址)与杭州控制机公网地址及 BFF 的 HTTPS 端口一致。杭州机回环请求返回了登录表单。工作站访问公网入口时，证书链校验返回 `PartialChain`，未输入令牌或验证公网登录。

[README 图文流程](../../README.md#3-web-控制台使用流程)中的七张截图由 Edge 加载当前 `server/web/bff.html`、`bff.css`、`bff.js` 生成。浏览器请求在本地拦截，使用固定样本，时间显示为北京时间。截图中的主机活动、报告摘要和操作员身份仅用于演示。没有使用生产令牌，也没有提交真实案件动作。

- 登录表单与运营总览展示两台主机、两个执行角色和一个基线定时任务。
- 点击一次「立即排查」只产生一次模拟调度，自动打开示例运行 `db904b8ac571` 的报告。按主机筛选后再用运行编号查询，核对两种入口的下载链接一致。
- 从运行列表打开基线报告，核对运行编号 `a8f2c16b930e`。从案件页填写 `IR-LAB-AUTH-0001`、修订 1 和处置原因，截图止于提交前。
- [运行架构](../images/architecture.svg)按实际数据读取方向绘制。采集通知仅返回发布结果，业务数据经 OctoBus 只读获取。相关入口见[采集通知](../../agent/triage/publication.mjs)和[取证客户端](../../agent/triage/gateway.mjs)。

## 在线运行与审计

对照既有报告中记录的调用编号、应用运行标识与网关审计，核对 Connect 协议与成功状态。下表为真实运行，独立于截图示例。原始日志和凭据保留在部署环境。

| 运行编号 | 主机与任务 | 审计匹配 |
| --- | --- | --- |
| `bf3c34bbe37f` | lab-a 定时基线巡检 | 1/1，GetSnapshot |
| `488169887ee5` | lab-a 手动排查 | 4/4，ListCases 一次及 GetCaseEvidence 三次 |
| `f5e9d578118c` | bj-centos79 手动排查 | 4/4，同上 |

两次真实排查的维护授权覆盖均为部分，未观察到已完成的特权操作，结论均为证据不足。详见[双主机报告复核](triage-depth.md)。

## 保持证据相同，只改变一项判据

在隔离环境中读取 [H01](../../evaluation/data/triage/h01/) 的三组证据。原始样本判为 `explained`。只在内存中把维护批准的目标改为另一台示例主机，重算样本摘要，然后固定这份输入调用两次 [evaluateTriage](../../agent/triage/rules.mjs)。

| 是否要求授权目标一致 | 结果 | 含义 |
| --- | --- | --- |
| 是，使用现行规则 | `suspected` | 另一台主机的批准记录不能解释本机操作。 |
| 否，仅在对照实验中切换 `requireTargetMatch` | `explained` | 忽略目标会将本机操作误判为已授权。 |

两次执行前后的证据内容一致。该实验没有改写线上规则。另用 `node evaluation/run.mjs --workflow host-triage --split all --variant all` 复跑固定样本。完整输入判定一致 9/9，去掉会话字段后为 6/9，清空授权记录后为 7/9。后两项改变的是输入材料。样本用于验证规则行为，不能外推为生产准确率。

## 系统设计图复核

2026-12-14 在本地浏览器使用 Mermaid 11.12.2 渲染 [README 第 2 节](../../README.md#2-系统设计)的四张流程图和一张时序图。五张图均生成 SVG。复核范围如下。

- 对照[基线调度](../../agent/scheduler.js)和[应急调度](../../agent/triage/scheduler.js)，确认只有基线注册定时任务。两个 Guest 通过 OctoBus 读取证据，模型请求均由 Guest 发起。
- 对照[网关授权和审计记录](octobus-authorization-audit.md)，核对两个服务包、三个实例、两个业务能力集和四个只读方法。取证时序以 `GetCaseEvidence` 成功读取一组证据为例。
- 对照[规划循环](../../agent/triage/investigation.mjs)和[独立排查入口](../../agent/triage/main.mjs)，核对模型补证的两轮上限及提前停止后补取剩余证据组的分支。

## 发布边界

[考官 SSH 登录信息](../../README.md#考官-ssh-登录信息)列出杭州控制机的地址、用户名和端口。[服务器端复核](t10-access.md)已确认公钥授权与端口监听。考官使用自己持有的私钥验证外部登录。Web 控制台使用单独签发的访问令牌。私钥和令牌均不入库。此次文档整理沿用已验证的 [X22](manual-triage.md)、[X23](independent-triage.md)、[X24](triage-depth.md) 部署，不改变调度、服务或业务数据。
