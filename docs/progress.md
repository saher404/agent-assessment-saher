# 进度记录

格式与状态词见 [AGENTS.md](../AGENTS.md)。只把实际运行且符合退出条件的任务记为“已验证”；云机或模型凭据暂缺时，对应在线验收单列为待验。

| 任务 | 状态 | 实际变更与版本 | 验证命令及实测摘要 | 证据位置 | 未决项与下一步 |
|---|---|---|---|---|---|
| T00 | 进行中 | 新增 `.gitattributes`、`.gitignore`、`.env.example`、`deploy/compose.yml`、`deploy/versions.md`、`docs/progress.md`、`docs/evidence/index.md`；云机安装 Docker CE 29.10.1 + Compose v5.8.1（阿里云 docker-ce 镜像源） | `workbench exec ... 'uname -sm'` 退出 0（`Linux x86_64`）；`docker version` client=server=29.10.1 退出 0；`docker compose version` v5.8.1；`docker buildx imagetools inspect ghcr.io/chaitin/{octobus,agent-compose,agent-compose-guest}:latest` 三者均返回 index digest 退出 0 | `docs/aliyun-workbench.md`（连接受阻与恢复）、`deploy/versions.md`（版本与出站实测）、`docs/evidence/index.md` | 回填 amd64 digest 与实际拉取结果；上传工作树到 `/root/agent-assessment`；`docker compose config` 校验；起两个 daemon 并核对 `restart: always`；SSH 安全组方案 |
