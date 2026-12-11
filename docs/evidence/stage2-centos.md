# Stage 2：CentOS 7.9 真实主机只读基线

2026-12-12（上海时间）。对象：用户提供的阿里云华北2（北京）CentOS 7.9 测试机（`i-2zeezoit7p4nxpkyl0xy`）。
执行方式：上传 `git archive` 快照到 `/tmp/agent-test`，用系统自带 Python **3.6.8** 运行 `python3 -m baseline.run`；只读命令，未安装软件、未改配置、未整改。

## 1. 环境

| 项 | 值 |
|---|---|
| OS | CentOS Linux release 7.9.2009 (Core) |
| 内核 | 3.10.0-1160.119.1.el7.x86_64 |
| Python | 3.6.8（系统自带；需要 3.6 兼容，已修复 `subprocess.run` 的 3.7+ 参数） |
| firewalld | 已安装（0.6.3）但未运行（`firewall-cmd --state` → stderr `not running`，退出 252） |

## 2. 结果（第一次 = 生成哈希参考）

```text
platform: centos 7, family=rhel, eol=true
coverage: 13/13 ok（含 firewall 与 file_hashes）
counts: pass 9 / fail 4 / unknown 1
fail: OS-001（EOL）、SSH-001（root 登录）、SSH-002（密码登录）、FW-001（firewalld 未运行）
unknown: FILE-002（首次生成哈希参考，无比较对象）
```

第二次（同一参考）：

```text
counts: pass 10 / fail 4（FILE-002 → pass，其余不变）
```

关键点：

- EOL 由代码判定为 `eol=true`，OS-001 fail；不暗示仍有厂商安全更新。
- firewalld 未运行被识别为“可观察的未启用”，规则 fail，而不是采集失败 unknown（修复了 `firewall-cmd --state` 的 252/`not running` 语义）。
- `/tmp`、`/var/tmp`、`/dev/shm` 或已删除文件启动的进程：未发现（PROC-001 pass）。
- 敏感文件权限与关键文件哈希：pass；哈希参考仅含路径与 SHA-256，留在该机 `/tmp/bj-centos79-hashes.json`。

## 3. 限制

- 只做只读基线；未安装 Agent、未接入控制面、未验证 triage 采集。
- EOL 风险按用户提供测试机的事实记录；生产接入需用户单独确认。
- 未覆盖 Debian；Ubuntu 24.04 证据见 [stage2-devbox.md](stage2-devbox.md)。
- 原始证据留在测试机 `/tmp`，仓库只收脱敏摘要。
