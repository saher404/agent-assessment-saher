# 进度记录

格式与状态词见 [AGENTS.md](../AGENTS.md)。只把实际运行且符合退出条件的任务记为“已验证”；云机或模型凭据暂缺时，对应在线验收单列为待验。

| 任务 | 状态 | 实际变更与版本 | 验证命令及实测摘要 | 证据位置 | 未决项与下一步 |
|---|---|---|---|---|---|
| T00 | 进行中 | 新增 `.gitattributes`、`.gitignore`、`.env.example`、`deploy/compose.yml`、`deploy/README.md`、`deploy/versions.md`、`docs/progress.md`、`docs/evidence/index.md`；云机装 Docker CE 29.10.1 + Compose v5.8.1；工作树上传至 `/root/agent-assessment` | `workbench exec uname -sm` 退出 0；`docker version` client=server=29.10.1；`docker compose version` v5.8.1；`docker buildx imagetools inspect` 三个题面镜像均返回 index digest，amd64 平台 digest 与体积已入表（163.0/201.7/1758.2 MiB）；`docker compose --env-file .env -f deploy/compose.yml config` 退出码 **0**，`restart: always`×2、仅 1 处 `published: 127.0.0.1:7410`、octobus 无宿主端口；云端 `git status` 干净、`git log` 首条 `ed08610` | `docs/aliyun-workbench.md`（连接受阻与恢复）、`deploy/versions.md`（版本、digest、出站与搬运实测）、`deploy/README.md`（部署命令）、`docs/evidence/index.md` | 镜像仍在拉取：ghcr 直连被限速 24–54 KB/s；16 并发生效后实测 153 KiB/s，实例后台脚本 `/tmp/pull-t00.sh` 顺序拉取 octobus（163 MiB）+ agent-compose（202 MiB），预计约 40 分钟；guest（1.76 GiB）留到 T01。完成后再 `docker compose up -d` 并核对两个 daemon 的 `restart: always`；随后配置 SSH 安全组 |
