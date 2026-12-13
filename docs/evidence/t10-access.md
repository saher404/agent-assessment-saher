# T10 · 考官 SSH 入口（A07/A10）

2026-12-11（上海时间）。视角：Workbench CLI 在杭州实例上的只读核对，以及一次考官公钥追加。
私钥、密钥原文与会话 ID 不入库；本文只记录指纹与可复核命令。

**2026-12-13 复核**　重新从提供的 ED25519 公钥计算 SHA-256 指纹，与服务器授权清单精确匹配 1 条。公钥认证已启用，授权目录与文件的权限分别为 700 和 600。此次只读比对，不涉及私钥、外部网络登录或修改授权。

**2026-12-13 连接参数复核**　通过杭州 ECS 实例清单确认公网地址，按考官公钥所在账户确认用户名。`sshd -T` 显示端口为 `22`、允许 `root` 登录且已启用公钥认证，`ss -lnt` 确认该端口正在监听。考官来源的网络可达性和私钥登录仍由考官侧核验。

## 1. 实例与 sshd 实测

| 项 | 实测 |
|---|---|
| SSH 登录信息 | [README 中的地址、用户名和端口](../../README.md#考官-ssh-登录信息) |
| 主机名 | `iZbp1dx00nhy56mp5aofqfZ` |
| 监听 | `0.0.0.0:22` / `[::]:22`；7410、18080、18081 仅回环 |
| `sshd -T` | `port 22`、`permitrootlogin yes`、`pubkeyauthentication yes`、口令认证关闭 |
| 主机密钥 | ED25519 `SHA256:MKs9…`；RSA `SHA256:OqZ4…` |

## 2. 考官公钥

- 来源：考官提供的 `SSH 公钥.txt`（留在仓库外材料目录，不入库）。
- 类型与长度：`ssh-ed25519`，解码 51 字节；备注 `CT-interview-xy-access`。
- 指纹：`SHA256:w59gf6u379xQnpdNqYMxtb/MNs4+gvKeG02A1o1B0m4`。
- 幂等追加：本地校验公钥行格式后，以 base64 传入远端 `base64 -d >> /root/.ssh/authorized_keys`，
  避开命令行引号解析问题；随后 `chmod 700 ~/.ssh`、`chmod 600 ~/.ssh/authorized_keys`。

追加后 `ssh-keygen -lf /root/.ssh/authorized_keys`：

```text
2048 SHA256:2VFU… (RSA)                                        # 原有运维公钥
256  SHA256:w59gf6u379xQnpdNqYMxtb/MNs4+gvKeG02A1o1B0m4 CT-interview-xy-access (ED25519)
2 /root/.ssh/authorized_keys
```

权限：`700_root_/root/.ssh`、`600_root_/root/.ssh/authorized_keys`。

## 3. 未完成与限制

- 安全组规则未核对、未修改：本机没有云 API 凭据，Workbench CLI 不管理安全组；需按考官来源
  CIDR 放行 22/TCP，并保留 Workbench 管理通道。
- 考官网络可达性与真实登录未验证：需考官侧用对应私钥实测；工作站侧 TCP 探测受透明代理影响
  （见 [access.md](access.md) §5）。
- 本次只追加公钥，未改 sshd 配置、未开放新端口、未改动其他账户。

## 4. 复跑命令

在 Workbench 完整权限下执行：

```bash
ssh-keygen -lf /root/.ssh/authorized_keys
sshd -T | grep -E 'port|permitrootlogin|pubkeyauthentication'
ss -lntp
```
