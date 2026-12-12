# 前端 BFF 部署（agent-compose / OctoBus 架构）

BFF 只做三件事：**登录鉴权、触发 agent-compose scheduler、展示 Guest 报告**。
它不派发 Agent 任务、不直接调用模型、不访问 OctoBus 后端。

## 1. 前置

- `agent-compose` daemon 运行中，项目 `baseline-agent` 含 `baseline-scanner` 与 `host-triage`；
- `octobus` 运行中，Guest 的 capset 已授权（见 [upstream.md](upstream.md)）；
- 报告卷：`/root/agent-assessment/deploy/data/{baseline-agent,baseline-triage}/reports`；
- 操作员令牌文件：`/root/control-plane/tokens.json`（`[{token,role}]`，至少 operator/viewer 各一）；
- 服务端证书：`/root/control-plane/pki/server/server.{key,pem}`。

### 应急排查的宿主采集器

在杭州控制机项目根目录安装一次本地按需发布单元。部署前确认本机证据根目录、北京受限发布通道以及两台主机对应的 OctoBus 实例可用。目录和套接字仅允许宿主与挂载到该目录的应急 Guest 使用。服务没有 TCP 监听和定时触发器。

```bash
install -d -m 0700 deploy/data/triage-publisher
install -m 0644 deploy/systemd/agent-triage-publish.socket deploy/systemd/agent-triage-publish@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now agent-triage-publish.socket
systemctl is-active agent-triage-publish.socket
```

调度脚本将 `/data/triage-publisher` 挂载至 Guest 的 `/run/triage-publisher`。仅传递固定格式的发布请求和完成回执。Guest 经 OctoBus 只读获取证据，BFF 只调用 scheduler 并只读展示报告。详见[应急契约](host-triage.md)。

## 2. 首次启动

下列示例用于新部署。已有 `agent-bff` 时，按第 4 节核对即可。BFF 在进程内缓存静态资源和登录会话。替换页面或服务端文件后，须在获准的发布窗口重启 BFF 才能完整载入新版，原会话会失效。仅更新文档无需重启。

```bash
docker run -d --name agent-bff --restart always \
  -p 127.0.0.1:8790:8790 -p 46443:46443 \
  -v /root/agent-assessment:/app:ro \
  -v /root/agent-assessment/deploy/data:/data-reports:ro \
  -v /root/control-plane/tokens.json:/run/secrets/tokens.json:ro \
  -v /root/control-plane/pki:/pki:ro \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -w /app \
  -e BFF_TOKENS_FILE=/run/secrets/tokens.json \
  -e BFF_DATA_DIR=/data-reports \
  -e BFF_PORT=8790 -e BFF_HOST=0.0.0.0 \
  -e BFF_HTTPS_PORT=46443 -e BFF_HTTPS_HOST=0.0.0.0 \
  -e BFF_HTTPS_KEY=/pki/server/server.key -e BFF_HTTPS_CERT=/pki/server/server.pem \
  -e BFF_SCHEDULER_TRANSPORT=docker \
  --entrypoint node baseline-guest:t09 server/bff-standalone.mjs
```

## 3. 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `BFF_TOKENS_FILE` | 是 | 操作员/查看者令牌 JSON |
| `BFF_DATA_DIR` | 是 | 报告根目录（只读挂载） |
| `BFF_PORT` / `BFF_HOST` | 是 | 回环 HTML/JSON 端口（默认 8790） |
| `BFF_HTTPS_PORT` / `BFF_HTTPS_HOST` | 否 | 浏览器 HTTPS 监听（当前 46443） |
| `BFF_HTTPS_KEY` / `BFF_HTTPS_CERT` | HTTPS 时必填 | 服务端证书 |
| `BFF_SCHEDULER_TRANSPORT` | 否 | `docker` 表示用 Docker Engine API（容器内推荐）；缺省为 docker CLI |
| `BFF_SCHEDULER_CONTAINER` | 否 | 默认 `agent-compose` |
| `BFF_SCHEDULER_WORKDIR` | 否 | 默认 `/data/work` |
| `BFF_SCHEDULER_TIMEOUT_MS` | 否 | 单次 scheduler 调用超时，默认 240000 |
| `BFF_HOSTS` | 否 | 前端可选目标主机，默认 `lab-a,bj-centos79` |

## 4. 验证

### 只读复核已有运行

1. 在控制机用 `curl -kfsS https://127.0.0.1:46443/healthz` 检查本机匿名健康接口，预期返回 `{"ok":true}`。这里的 `-k` 仅用于回环匿名检查。
2. 在浏览器确认 `https://<杭州控制机>:46443` 的证书和主机名可信，再用已有会话或操作员身份进入「运营总览」。核对「目标主机」可选 `lab-a` 与 `bj-centos79`。只读复核期间不提交巡检、排查或案件操作。
3. 在「运行记录」找到已关联的成功基线巡检，记下运行编号，点击「查看报告」。再到「报告中心」输入同一编号，点击「查询」。两处应打开同一份报告，列表中的目标主机、研判来源、风险等级和摘要应与报告一致。规则兜底和暂无研判应分别标明。
4. 核对北京时间、表格和可折叠的逐条明细。「下载原文」保留文件中的原始时间与编号。遇到未关联的旧报告，按报告编号查找，参见 [README 的关联范围](../README.md)。

5. 核对「已启用定时任务」为 1，基线每 6 小时巡检，应急排查仅手动触发。在「报告中心」搜索 `96ea47a6d9cd`，应显示 `bj-centos79` 独立调查报告。旧版空任务无需补写报告。运行编号关联范围见 README。

### 获准后验证新任务

操作员在「运营总览」选定授权主机，点击「立即巡检」。任务完成后用新运行编号重复第 3、4 步。此操作会创建真实调度记录和报告，可能由 Guest 调用模型。发布验证范围见 [X19](evidence/bff-console-zh.md) 和 [X20](evidence/bff-run-reports.md)。

操作员选择主机后点击「立即排查」。留在总览等待自动打开报告。再次排查同一主机，确认运行编号、案件编号和报告文件均不同。按编号查找，核对主机、时间窗、证据覆盖和研判来源。若采集失败，先核对 `agent-triage-publish.socket` 以及相应证据发布服务。见 [X23](evidence/independent-triage.md)。

复核 [X24 调查报告](evidence/triage-depth.md) 时，可直接搜索 `488169887ee5` 或 `f5e9d578118c`。核对来源表、值班核实事项、可展开的完整时间线与证据引用。手动验证可复用已有报告，无需再次触发采集。

## 5. 安全与排障

- BFF 挂载 `docker.sock` 等价于管理员权限，只应部署在受控主机并限制来源地址；
  后续可替换为受限 daemon API/本地代理，避免长期持有 socket。
- 控制台使用自签 CA。证书不受信任或主机名不匹配时，请先核实证书，不要提交登录凭据。公网访问仅对授权来源开放。
- 若触发返回 502：确认 `agent-compose` 容器名、daemon 状态与 `agent-compose ls`；
  若报告为空：确认 `deploy/data` 挂载路径与 Guest 报告目录。
- 直连 Agent 的 mTLS 控制面（8788/8787）已停止，不属于本架构；不要再把它作为产品入口。
