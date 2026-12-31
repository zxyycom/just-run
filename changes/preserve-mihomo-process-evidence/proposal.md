# Proposal

按 [#17](https://github.com/zxyycom/just-run/issues/17) 规划两种连接帧的进程名依据，让受信应用能区分一致、冲突、缺失与单字段异常。

## Why

目前有进程名就丢弃路径提供的第二份依据。一处名称类型错误还可能使慢帧失败或快帧丢行，调用方无法保守归类已计入总量的流量。

## Outcome

两种观测入口对同一份合成连接保留足够且一致的最少依据，单字段异常不抹去身份、主机、实走链、计数和顺序。公开 JR 摘要与请求次数不变。

## Scope

### Intended Change

只在 Mihomo 受信 Node 观测入口分别处理名称与路径尾名。在快帧裁剪字段前保留归因是否可信的判断依据，不把应用归类移入插件。

### Resulting Impacts

复核旧字段、制品类型和消费代码。区分名称异常、其他归因字段损坏和整帧无效，不扩充 JR 输出、日志、错误或历史数据。

## Success Criteria

- 对照 `Alpha.exe` 与 `Beta.exe`、仅大小写不同、单侧缺失或异常。两入口可作相同判断；不从相对路径、URL 或命令行猜名称。
- 快帧不会因删去错误类型的网络字段而把坏行变成可信行。有效的累计量和原行序保留，缺测不等于零。
- 模拟管道核对读取次数、旧消费代码、四字段摘要与脱敏边界；不读取真实连接。

## Affected Owners

[帧投影](../../plugins/extensions/mihomo/frames.ts)、[观测入口](../../plugins/extensions/mihomo/observe.ts)、[制品构建](../../plugins/extensions/mihomo/build.ts)、[说明](../../plugins/extensions/mihomo/README.md)和[插件测试](../../plugins/extensions/mihomo/test)。
