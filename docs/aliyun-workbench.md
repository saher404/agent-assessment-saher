# 阿里云开发机与 Workbench CLI 连接

## 已确定的环境和实测状态

| 项目 | 记录 |
|---|---|
| 开发目标 | 用户指定的阿里云实例 `i-bp1dx00nhy56mp5aofqf`，华东 1（杭州），地域参数 `cn-hangzhou` |
| 开发位置 | 源码编辑、依赖安装、构建、单元测试、无模型回放、联调、部署和采样均在该实例完成。Windows 工作站通过 Workbench 发起操作，保存规划文档和经脱敏的交接材料 |
| 本机工具 | 已在当前 Windows 用户目录安装 Workbench CLI **v1.0.6**，commit `a1c3d17`。安装前核对了官方 ZIP 的 SHA-256，实测值为 `95b356629ed071fa6c5887d3136f9d86d55dec3202b97b6b268c0b59f0cd4588` |
| 本机执行入口 | PowerShell 中使用 `$env:LOCALAPPDATA\Programs\workbench\workbench.exe`，可直接按路径调用 |
| 连接实测 | **已通过。** 2026-12-08 18:57:11（上海时间），对上述实例执行 `uname -sm`，远端返回 `Linux x86_64`。本机 CLI 与远端命令退出码均为 0，标准错误为空 |
| 远端身份与系统 | 18:57:31 再次执行只读检查。当前 Workbench 登录用户为 `root`，家目录 `/root`；系统为 Ubuntu 24.04.5 LTS，内核 `6.8.0-151-generic` |
| 开发机资源 | 系统报告 4 个在线逻辑 CPU；MemTotal 为 7,707,132 kB（约 7.35 GiB）；根文件系统显示 40G，其中可用 36G。磁盘数据为本次检查时的值 |
| 开发起点 | 当前账户下约定的工作树路径为 `/root/agent-assessment`，检查时目录尚未创建，当前登录环境的 PATH 中未找到 `docker`。T00 负责初始化或检出仓库，并安装、验证 Docker Engine 和 Compose 插件 |

## 一次性配置

在当前 Windows 用户自己的 PowerShell 中运行以下命令。第一行兼容尚未把 Workbench 加入 PATH 的环境。

```powershell
$wb = Join-Path $env:LOCALAPPDATA 'Programs\workbench\workbench.exe'
& $wb version
& $wb config
```

在交互提示中配置有目标实例权限的 RAM 身份。使用临时凭据时，最后一行改为 `& $wb config --mode StsToken`；已有阿里云 CLI 档案时可用 `--mode AliyunCLI`。配置保存在当前 Windows 用户的 `~/.workbench/config.json`，凭据仅在本机私下输入。`& $wb config list` 可检查档案是否存在。后续交接只记录档案名、地域和实例 ID。[阿里云凭据配置文档](https://help.aliyun.com/zh/ecs/user-guide/install-and-configure-workbench-cli-credentials)

在其他 Windows 工作站重新安装时，阿里云控制台给出的安装命令为 `irm https://workbench-cli.oss-cn-hangzhou.aliyuncs.com/install.ps1 | iex`。本机采用同一官方 OSS 发布的 ZIP，强制核对校验清单后安装到当前用户目录。安装地址中的杭州是下载站地域；本项目使用杭州地域的依据是用户确认的实例信息。[官方安装入口](https://help.aliyun.com/zh/ecs/user-guide/connect-to-an-instance-through-workbench-cli/)

## 只读复测

在 PowerShell 运行。命令明确指定用户提供的实例和地域，其他账号或其他默认地域不会影响目标选择。

```powershell
$wb = Join-Path $env:LOCALAPPDATA 'Programs\workbench\workbench.exe'
$instanceId = 'i-bp1dx00nhy56mp5aofqf'
$region = 'cn-hangzhou'
$raw = & $wb exec -i $instanceId -r $region -c 'uname -sm' --timeout 15 --output json
$cliExit = $LASTEXITCODE
$result = $raw | ConvertFrom-Json -ErrorAction Stop
if ($cliExit -ne 0) { throw "Workbench failed ($cliExit): $($result.message)" }
if ($null -eq $result.exit_code -or $result.exit_code -ne 0 -or $result.output -notmatch '^Linux\s+\S+') {
    throw 'The remote Linux probe did not return the expected result.'
}
$result.output.Trim()
```

**通过条件**　CLI 和远端的退出码均为 0，标准输出是实际的 Linux 内核名与架构。记录上海时间、实例、地域、CLI 版本、命令、返回值和退出码。实例列表能显示目标，仅证明查询权限。复测成功后再读取登录用户和发行版。

```powershell
& $wb exec -i $instanceId -r $region -c 'id -un' --output json
& $wb exec -i $instanceId -r $region -c 'cat /etc/os-release' --output json
& $wb connect -i $instanceId -r $region
```

最后一行供人工进入交互会话。自动化使用 `exec`，每次调用都有独立 shell，工作目录和上次的 `export` 不会延续。本次已核对当前用户家目录为 `/root`。T00 建立 `/root/agent-assessment` 工作树后，可按下例进入项目；若改用专门的开发账户，应同步记录其工作树绝对路径。

```powershell
& $wb exec -i $instanceId -r $region -c 'git -C ~/agent-assessment status --short --branch' --output json
& $wb exec -i $instanceId -r $region -c 'cd ~/agent-assessment && npm test' --output json
```

## 文件、权限与排障

- 支持 `upload <本地文件> <远端路径>` 和 `download <远端文件> <本地路径>`，两者均显式加 `-i $instanceId -r $region`。传输现有规划材料或取回脱敏报告前核对路径；传输走 OSS，实例还需能访问相应地域的 OSS 内网端点。保存的原始云凭据、SSH 私钥和完整运行数据不属于交接资料。[官方命令参考](https://help.aliyun.com/zh/ecs/user-guide/use-workbench-cli-to-manage-ecs-instances)
- 首次测试曾因缺少本机凭据配置返回退出码 4。用户在同一 Windows 账户完成配置后，原实例、地域和命令复测成功。若其他工作站遇到 `config file not found`，先检查调用 CLI 与完成配置的是同一用户。认证后仍被拒时核对 profile 和 RAM 权限；随后检查云助手、Workbench 网络和 SSH 端口。官方说明首次连接可能自动为 Workbench 服务来源配置内网 SSH 规则。[官方连接前提](https://help.aliyun.com/zh/ecs/user-guide/connect-to-an-instance-through-workbench-cli/)
- 考官验收另走题面指定的 SSH 公钥入口。保留指定账户的 `authorized_keys`、限考官来源的 SSH 规则及可达地址；单独验证该入口。Workbench 的成功记录用于开发连接核验。
- 参数已根据本机 `version`、`config --help`、`exec --help`、`connect --help`、`upload --help` 和 `download --help` 核对。技能入口和可复查的源文件见[用户提供的 Qoder 条目](https://qoder.com/zh/marketplace/skill?id=93f1344a-67ac-4b3e-841a-d570466e5e58)及[阿里云官方 Skill 源文档](https://github.com/aliyun/alibabacloud-aiops-skills/blob/bd0b2ff2294d6b1caeca6f41e2f6219958ebfc2b/skills/developertools/solutions/alibabacloud-workbench-cli/SKILL.md)。

## 2026-12-08/09 连接受阻实测与恢复

| 时间（上海） | 操作 | 结果 |
|---|---|---|
| 2026-12-08 18:57 | 用户本机 PowerShell 执行 `uname -sm` | 成功，退出码 0，`Linux x86_64` |
| 2026-12-08 19:12 | 沙箱内执行同一条 `workbench exec` | 退出码 **6**，`cannot connect to daemon (is it running?): open \\.\pipe\workbench-rpc-<SID>: Access is denied`，毫秒级返回 |
| 2026-12-08 19:13:21 | `~/.workbench/log/daemon.log` | 旧会话 `s-91azv7fbqee5n7dr7` 的 WSS 被强制关闭（`198.18.0.1 -> 198.18.1.128:443`，本地 TUN 代理 fake-IP 段），会话标记 BROKEN |
| 2026-12-08 19:17 / 19:20 | 完整权限执行 `exec`、`list ecs`、`session list` | 均退出码 0；新会话 `s-3qsyjbh58sl8ae3b1` OPEN；实例 `Running`；`uname`、`uptime` 原文返回 |
| 2026-12-08 19:19 | 沙箱内用 .NET `NamedPipeClientStream` 直接连接同名管道 | `UnauthorizedAccessException: 对路径的访问被拒绝`；同一探针在完整权限下 connect OK |

**结论**　`exit 6` 不是凭据、地域或云端故障。Workbench CLI 先经本机命名管道（`\\.\pipe\workbench-rpc-<SID>`）与 daemon 通信，DSH 的 Windows 受限沙箱禁止程序打开命名管道，CLI 拿不到 daemon，按上游定义包装为 `ExitDaemonUnreach(6)`。凭据（`~/.workbench/config.json`，AK 模式）有效：`workbench list ecs -r cn-hangzhou` 退出码 0 并列出目标实例。`workbench daemon start` 报 `IPC listen failed: Access is denied` 是单例冲突（daemon 已在运行），不是故障。

**操作规则**　agent 侧执行任何 `workbench` 命令须在完整权限下；判断连通性以 `exec` 是否返回远端原文为准，`daemon status` 输出不足以定论。用户本机 PowerShell 不受该限制，这是 18:57 手动复测成功的原因。

**次要发现**　本机流量经本地 TUN 代理（`198.18.0.0/15` fake-IP）。建议为 `*.aliyuncs.com`、`ecs-workbench.aliyun.com` 配置直连以减少长会话被重置；CLI 下次调用会新建会话，无需手工修复。

**云机实测（2026-12-09 00:11，只读）**　`Ubuntu 24.04.5 LTS`，4 vCPU，7.4 GiB，根分区 40G（可用 36G）；`git`、`python3` 已装，`docker`、`node` 未装；出站实测 `download.docker.com` 200、`ghcr.io` 301（HTTP 可达）、`mirrors.aliyun.com` 301，而 `registry-1.docker.io` 连接失败——Docker Hub 直连受限，拉取官方镜像前需配置镜像加速器或改用 `ghcr.io`。
