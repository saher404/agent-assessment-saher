# Stage 0：同步与人工确认版本护栏

2026-12-11，在指定云开发机工作树实施，固定样本和临时数据库测试，无真实案件操作。

## 同步

云机 HEAD 原为 9164b1d，origin 引用过期。fetch 后实际落后 main 八个提交；16 个代码/测试/新增文件与 origin/main 的 Git blob 一致，README 与 296f41f 一致。用包含未跟踪文件的 stash `sync-preserve-20261211` 保存旧工作，随后 ff-only 快进到 f9dec72。stash 保留，未 reset、未强推、未删除真实数据。

## 红绿测试

新增 stale revision confirmation is rejected：r1 已解释后收到 r2 可疑，再使用 r1 确认。修复前出现 Missing expected exception（6 pass / 1 fail），证实旧版确认未拒绝。修复后人工操作要求正整数 revision，并在写事务内读取和比较 latest_revision；目标状态和工作流测试 14/14 通过。

## 运行环境

宿主无 npm/node，最初 npm test 返回 127；使用已有 baseline-guest:t08 的 Node v22.23.1，只读挂载工作树并禁用网络运行固定测试。同步前 Node 119/119、build --check 通过；同步后宿主 python3 -B unittest 全量 40/40。上述既有回归不代表其它风险已修复。

## 未完成

签名字段、冲突去重、发布原子性、来源覆盖及更广泛并发负测待完成；本次修复尚未更新业务镜像或运行服务，两个测试 cron 保持启用。新多主机控制面、基线、告警和自主应急扩展尚未实现。
