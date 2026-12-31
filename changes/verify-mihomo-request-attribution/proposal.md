# Proposal

按 [#18](https://github.com/zxyycom/just-run/issues/18) 规划可选的连接归属核验，让明确获准的受信进程能在发出业务请求前决定本次连接的归属是否已知。

## Why

当前选项与事后观测不能证明某次短连接的实际归属。另一次测量只能说明另一条连接，调用方需要在原操作中作出决定。

## Outcome

显式选择核验时，调用方在发送前得到可核对的唯一依据或未知，并可选择继续但不归因，或停止且不发送。未选择时返回、错误和额外读取均与现有行为一致。

## Scope

### Intended Change

只覆盖受信 Node 进程内的固定出口查询和调用方自有、已获准的原连接。由调用方决定预算与继续策略，插件不提供通用转发或新 JR 动作。

### Resulting Impacts

区分单次取证取消和整次操作取消。核验只需连接集合，不降低普通速率帧校验要求。保留既有两参数调用与公开摘要，核验不输出端点明细。

## Success Criteria

- 模拟时序中只认原连接、校验成功后且应用请求前的唯一依据。缺项、歧义、过期和子超时均不归因，当前选组不替代实际依据。
- 严格拒绝时零应用请求；允许继续时至多一次，无重连、重试、直连或重定向。取证资源按时释放，父取消停止全部工作。
- 不选核验不增加读取，单独观测不触发测量。全部验收使用模拟连接与合成帧，不访问真实管道或外部服务。

## Affected Owners

[测量入口](../../plugins/extensions/mihomo/measure.ts)、[帧读取](../../plugins/extensions/mihomo/frames.ts)、[管道](../../plugins/extensions/mihomo/pipe.ts)、[受信用法](../../plugins/extensions/mihomo/README.md)、[制品与测试](../../plugins/extensions/mihomo/test)。
