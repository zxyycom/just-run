# Tasks

先冻结默认行为，再用离线模拟验证显式核验的时序、拒绝和释放边界。

## Readiness

- [x] 0.1 核对 [#18](https://github.com/zxyycom/just-run/issues/18) 的授权前提、现有 `queryExit(port, signal)` 错误和读取次数。准备完全替换身份、管道、时钟和网络的测试现场。

## Implementation

- [x] 1.1 在受信入口隔离单次核验和普通速率读取，明确唯一、未知、授权拒绝、原连接失效和父取消的结果及脱敏边界。
- [x] 1.2 固定查询按需核验，独立入口在读取策略前绑定原连接并使用应用剩余预算。取证结束释放资源，保留默认调用、单独观测与 JR 摘要。
- [x] 1.3 更新受信 Node 类型和[核验示例](../../plugins/extensions/mihomo/README.md#在应用请求发送前核对原连接)，说明何时无依据、由应用决定是否继续，以及为何不能事后测量补证。

## Verification

- [x] 2.1 用合成帧对照唯一、并发同目标、冲突、缺项、时间窗、选组改变和无累计量；核对链顺序、严格速率帧和错误脱敏。
- [x] 2.2 模拟原连接校验失败、子超时、严格拒绝、允许继续和父取消。核对取证与应用请求顺序、至多一次、无旁路、无在途资源残留。
- [x] 2.3 运行 `bun run gate --plugin extensions/mihomo`（并入下方组合门禁）和同包专项，检查旧入口、独立传输和同包类型。按[知识交接](../../docs/records/README.md#交付前反查)注明模拟范围与未覆盖环境。

## 离线验收证据

`8377554` 实现两个具名入口。[原连接决策](../../docs/records/decisions/261231-verify-mihomo-original-connection-before-send.md)（`fd6710e`）为 `active/aligned`。旧包不提供这两个入口，向两参数查询追加选项不会启用核验。

### 合成连接对照

Linux x86_64，Node 26.8.2、Bun 1.4.4、TypeScript 7.0.2。可按[复跑指南](../../docs/testing/integrations.md#独立插件与统计库)单跑核验用例。
`feba8b1` 运行 `node --test --test-concurrency=1 plugins/extensions/mihomo/test/*.test.ts`，32/32 通过。

- 同目标并发，源端口 42000 与 42001 分开匹配。改变选组、去掉累计量，仍按原序得到 `leaf → inner → outer`；普通快帧拒绝缺测。同源好行与空链或过期行并存时为 `null`，标识重复也为 `null`。
- 固定查询依次执行 CONNECT、TLS 校验、读取连接、放行、原隧道业务 GET。握手失败或严格拒绝零业务 GET；单独取消取证后明确放行也只发一次，不跟随重定向。
- `allow` 抛错时拒绝，不回显原文。下一次默认查询不读管道，传输错误阶段仍为 `proxy` 或 `ipquery`。

独立复验区分了三种会误放行的实现：

- 读取策略或首次授权时把 A 换成同目标的 B，拒绝且零身份读取；不替换时各自匹配。
- HTTP 200 正文缺一字节后注入 `EACCES`，即使子预算耗尽也报 `MIHOMO_DENIED`，不进 `allow`、零业务 GET。普通 `ECONNRESET` 仅为未知；同时父取消则报 `AbortError`。
- 取证预算 10 ms，在首次、中途、交付前各轮授权分别试 9、10、11 ms，只有 9 ms 能交付，达到期限时严格策略零发送。独立预算 9000 ms，8999 ms 仍成功，9000 ms 为未知。

### 同包与门禁

- `feba8b1`（pnpm 11.9.0）运行 `node plugins/extensions/mihomo/test/mihomo.integration.ts`，退出 0。
  同一 Mihomo 0.1.0 包的 JR 摘要只有四字段，独立 Node 样例验证自有连接与固定查询得到不同实走链，原两参数调用仍通过。
- 补验 `2e0bcf7`、`79067c7` 和最终版的消费样例均可使用最终包，实际加载 `observe.d.mts`、`measure.d.mts` 和 `verification.d.ts`。
- `9f1f582`（WSL2，pnpm 12.4.2）运行 `bun run gate --all --plugin extensions/mihomo --plugin extensions/system-one`，退出 0。
  主线、声明检查和两插件均通过。Mihomo 目录与 `feba8b1` 无差异。

模拟身份进程、流、计时器和取消监听均释放。未验 Windows 实机、真实 Verge 管道、外部服务或部署。独立入口不代应用发送或关闭连接。
