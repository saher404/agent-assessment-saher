# 进度记录

格式与状态词见 [AGENTS.md](../AGENTS.md)。只把实际运行且符合退出条件的任务记为“已验证”；云机或模型凭据暂缺时，对应在线验收单列为待验。

| 任务 | 状态 | 实际变更与版本 | 验证命令及实测摘要 | 证据位置 | 未决项与下一步 |
|---|---|---|---|---|---|
| T00 | 已验证 | 新增 `.gitattributes`、`.gitignore`、`.env.example`、`deploy/compose.yml`、`deploy/README.md`、`deploy/versions.md`、`docs/progress.md`、`docs/evidence/index.md`；云机装 Docker CE 29.10.1 + Compose v5.8.1；工作树上传至 `/root/agent-assessment`；三个题面镜像按 digest 拉到本地 | `workbench exec uname -sm` 退出 0；`docker version` client=server=29.10.1；`docker buildx imagetools inspect` 三镜像均返回 index digest，amd64 digest 与体积入表；`docker compose config` 退出码 **0**；`docker compose up -d` 退出码 **0**，两容器 Up、`RestartPolicy=always`，octobus 无宿主端口、agent-compose 仅 `127.0.0.1:7410`；无令牌 401 / 带令牌 404；`octobus status` → `{"services":0,"status":"ok"}`；容器内 `agent-compose version` → `v2607.10.0` | `docs/aliyun-workbench.md`、`deploy/versions.md` §1–§5、`deploy/README.md`、`docs/evidence/index.md` | SSH 安全组规则未读取到（Workbench CLI 不管理安全组），宿主 sshd 监听 `0.0.0.0:22` 需按约定来源收紧；`.env` 中 `LLM_*` 为空，真实模型调用留到 T01 的在线验收。下一步 **T01**：建 `agent-compose.yml`、`agent/scheduler.js`、派生 Guest 镜像，跑通定时→Guest→模型→OctoBus 的最小链路 |
