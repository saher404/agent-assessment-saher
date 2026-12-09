# 基线巡检报告 · lab-a-000006

## 运行

- 应用运行 ID：`baseline-20261209092514281-c81c30be`
- 运行状态：`success`
- 开始 / 结束：2026-12-09T09:25:14Z / 2026-12-09T09:25:14Z
- 快照：`lab-a-000006`（sha256 `c3453c1cb836310fb5a830e0c6c00236d9d12a3398442fa16ecd6a5e133b5105`）
- 策略 / 规则版本：`policy-v1` / `rules-v1`

## 检查项

| 资产键 | 判定 | 生命周期 | 发现 ID | 缺失 |
|---|---|---|---|---|
| `lab-a/demo/console/demo-console-host-publish/8080/tcp` | PASS | closed | `f-7897e8c2b0a01dba` | - |
| `lab-a/demo-b/console/demo-b-console-host-publish/8080/tcp` | PASS | none | `-` | - |

## 证据引用

- `lab-a/demo/console/demo-console-host-publish/8080/tcp`：`lab-a-000006#/targets/0`、`lab-a-000006#/targets/0/coverage`、`lab-a-000006#/targets/0/instances/0/bindings/0`
- `lab-a/demo-b/console/demo-b-console-host-publish/8080/tcp`：`lab-a-000006#/targets/1`、`lab-a-000006#/targets/1/coverage`、`lab-a-000006#/targets/1/instances/0/bindings/0`

## 网关与模型调用

- RPC `call-c7e39b4e-77b4-4e36-a064-a5985f4ee40d` baseline.v1.EvidenceService/GetSnapshot → 200（evidence `lab-a-000006`）
- 模型 `deepseek-flash`，本地调用 `model-41e0d058-f5fe-4a1d-9be8-752bcd448f40`，供应商响应 ID `15dba19f-7f11-40b3-8a37-7aa446e2214a`

