# Tasks

先冻结默认行为，再用离线模拟验证显式核验的时序、拒绝和释放边界。

## Readiness

- [ ] 0.1 核对 [#18](https://github.com/zxyycom/just-run/issues/18) 的授权前提、现有 `queryExit(port, signal)` 错误和读取次数。准备完全替换身份、管道、时钟和网络的测试现场。

## Implementation

- [ ] 1.1 在受信入口隔离单次核验和普通速率读取，明确唯一、未知、授权拒绝、父取消的结果及脱敏边界。
- [ ] 1.2 让固定查询按需核验，独立传输可用自己的剩余预算；子操作结束时释放资源。保留默认调用、单独观测与 JR 摘要。
- [ ] 1.3 更新受信 Node 类型和文档，说明调用方决定是否继续、何时无依据以及不得用事后测量补证。

## Verification

- [ ] 2.1 用合成帧对照唯一、并发同目标、冲突、缺项、时间窗、选组改变和无累计量；核对链顺序、严格速率帧和错误脱敏。
- [ ] 2.2 模拟原连接校验失败、子超时、严格拒绝、允许继续和父取消。核对取证与应用请求顺序、至多一次、无旁路、无在途资源残留。
- [ ] 2.3 运行 `bun run gate --plugin extensions/mihomo` 及 `node plugins/extensions/mihomo/test/mihomo.integration.ts`，检查旧入口、独立传输和同包类型。按[知识交接](../../docs/records/README.md#交付前反查)注明模拟范围与未覆盖环境。
