# Proposal

本计划解决 [#17](https://github.com/zxyycom/just-run/issues/17)：让受信应用能在快慢帧中区分两份进程名依据的一致、冲突、缺失与异常。

## Why

原有回退在进程名存在时隐藏路径尾名。一个名称类型错误就可能使慢帧失败或快帧丢行，应用无法判断已计入总量的流量属于谁。

## Outcome

受信 Node 应用显式选择两份依据后，快慢帧对同一份连接数据给出一致的名称与状态。单个名称异常不抹去另一侧、身份、主机、实走链、计数和行序。JR 摘要与请求次数不变。

## Scope

### Intended Change

在 `observe.mjs` 的 `withProcessEvidence` 下提供慢读和连续采样，分别筛选进程名与绝对路径尾名。快帧在裁剪网络字段前标明其他字段是否有效，归类由应用决定。

### Resulting Impacts

默认入口保留原字段形状和缺名回退。用同包声明和新旧消费代码核对两种用法，区分名称异常、其他字段损坏和整帧无效。名称和路径明细不进入 JR 输出、日志、错误或历史数据。

## Success Criteria

- 对照 `Alpha.exe` 与 `Beta.exe`、仅大小写不同、单侧缺失或异常。两种证据入口可作相同判断；不从相对路径、URL 或命令行猜名称。
- 证据快帧不会因删去错误类型的网络字段而把坏行变成可信行。有效的累计量和原行序保留，缺测不等于零。
- 模拟管道核对读取次数、旧消费代码、四字段摘要与脱敏边界；不读取真实连接。

## Affected Owners

- [两份进程名的用法](../../plugins/extensions/mihomo/README.md#核对两份进程名)、[观测入口](../../plugins/extensions/mihomo/observe.ts)与[帧投影](../../plugins/extensions/mihomo/frames.ts)。
- [制品构建](../../plugins/extensions/mihomo/build.ts)、[JR 摘要契约](../../plugins/extensions/mihomo/jr.yaml)与[插件测试](../../plugins/extensions/mihomo/test)。
