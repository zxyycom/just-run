# Proposal

本计划解决 [#18](https://github.com/zxyycom/just-run/issues/18)：让获准的受信应用在发送业务请求前，核对原连接实际走过的链。

## Why

同一目标可有多条并发连接。当前选组可能已变，短连接也可能从事后快照消失。另做一次测量只能说明另一条连接。

## Outcome

显式选择核验时，应用在发送前得到唯一实走链或未知。原操作仍获准且连接有效时，应用可在未知时继续但不归因，或停止且不发送。默认查询的返回、错误和读取次数不变。

## Scope

### Intended Change

受信 Node 应用分别获准执行原操作和读取本机连接后，用 `queryExitWithVerification` 核验固定出口查询，或用 `verifyConnection` 核验自有 TLS 连接。
应用决定预算、映射和放行策略，不新增通用转发或 JR 动作。

### Resulting Impacts

区分单独取消取证和必须停止原操作的情形。核验只需连接集合，不降低普通速率帧的累计量要求。保留两参数调用和 JR 四字段摘要，核验不输出端点明细。

## Success Criteria

- 模拟时序中只认原连接、校验成功后且应用请求前的唯一依据。缺项、歧义、过期和子超时均不归因，当前选组不替代实际依据。
- 严格拒绝时零应用请求；允许继续时至多一次，无重连、重试、直连或重定向。取证资源按时释放，父取消停止全部工作。权限拒绝或原连接失效不能降为未知。
- 不选核验不增加读取，单独观测不触发测量。全部验收使用模拟连接与合成帧，不访问真实管道或外部服务。

## Affected Owners

- [发送前核验的用法](../../plugins/extensions/mihomo/README.md#在应用请求发送前核对原连接)、[测量入口](../../plugins/extensions/mihomo/measure.ts)、[原连接核验](../../plugins/extensions/mihomo/verification.ts)与[管道](../../plugins/extensions/mihomo/pipe.ts)。
- [普通帧](../../plugins/extensions/mihomo/frames.ts)、[制品构建](../../plugins/extensions/mihomo/build.ts)与[插件测试](../../plugins/extensions/mihomo/test)。
