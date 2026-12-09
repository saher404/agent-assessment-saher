# 进度记录

格式与状态词见 [AGENTS.md](../AGENTS.md)。只把实际运行且符合退出条件的任务记为“已验证”；云机或模型凭据暂缺时，对应在线验收单列为待验。

| 任务 | 状态 | 实际变更与版本 | 验证命令及实测摘要 | 证据位置 | 未决项与下一步 |
|---|---|---|---|---|---|
| T01 | 进行中 | 新增 `agent-compose.yml`（由脚本生成的单一来源产物）、`agent/scheduler.js`、`agent/main.mjs`、`agent/package.json`、`tools/build-project.mjs`、`deploy/Guest.Dockerfile`、根 `package.json`；派生镜像 `baseline-guest:t01`；daemon 接入 DeepSeek（`chat_completions`、`deepseek-flash`） | `node tools/build-project.mjs --check` 一致；`agent-compose config --quiet` 退出 0；`agent-compose up` 注册 project/agent/trigger 退出 0；`scheduler trigger` 得到 run `d1d9d9e8…`，sandbox `c1591766…`、cell `64bf18aa…`、app run `baseline-20261209021649071-8754f413`，模型 `deepseek-flash` 响应 ID `3563fdf9…`、1533 tokens、`action=read_change`、退出码 0 | `docs/evidence/t01-vertical.md`、`deploy/versions.md` §7 | OctoBus 访问行待 T03；自然 tick 已验证（10:15、10:30 两次 cron run）；应用失败未传播为 run 失败（T07）；模型返回的证据引用需按契约校验（T06） |
