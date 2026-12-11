# Stage 3：CentOS 7.9 真机日志来源验证

2026-12-12（上海时间）。对象：用户提供的华北2 CentOS 7.9 测试机（`i-2zeezoit7p4nxpkyl0xy`）。
方式：上传 `git archive` 快照，用系统自带 **Python 3.6.8** 调用 `collector.triage_sources.HostSources.read()`
读取 2026-12-11 全天窗口；只输出聚合计数，不落盘日志正文。

## 1. 结果

```json
{
  "platform_family": "rhel",
  "auth_path": "/var/log/secure",
  "auth_status": "ok",
  "auth_lines": 3748,
  "retained_from": null,
  "parsed_events_sample": 33,
  "journal_status": "ok",
  "journal_records": 651,
  "maintenance_status": "not_configured"
}
```

- 平台识别为 `rhel`，按平台选择 `/var/log/secure`（不是 Debian 的 `/var/log/auth.log`）。
- 解析样本：前 500 行中识别出 33 个白名单事件（登录/会话/提权类）；不对原始行做二次导出。
- journald 可用，窗口内 651 条原始记录（后续在 Guest 侧按证据组解析/脱敏）。
- 维护授权未配置（`not_configured`），符合该测试机未提供授权文件的事实。

## 2. 兼容性修复

- `collector/triage_sources.py` 原先使用 `from __future__ import annotations` 与 `text=True`/`capture_output`
  （Python 3.7+），在 CentOS 7.9 的 3.6.8 上无法导入；已改为 3.6 兼容写法，本机 3.14 测试仍全量通过。
- 运行脚本需 `PYTHONPATH` 指向仓库根（脚本不在仓库内时）。

## 3. 限制

- 只验证“来源读取+事件解析”路径，未安装常驻 Agent、未接入控制面、未执行案件流程。
- 未提供维护授权文件；未验证跨年/轮转场景在该机的实际文件（由单元测试覆盖）。
- 原始日志留在该机，仓库只保存上述聚合结果。
