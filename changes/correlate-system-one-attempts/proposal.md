# Proposal

为 [#27](https://github.com/zxyycom/just-run/issues/27) 规划发送前可保存的本地标识，逐次关联 System One 调用和统计。

## Why

并发提交同一题单两次，回包顺序、字节数和外层 `default` 都不能定位哪一行属于哪一次。统计已经写入而调用方没有收到结果时，事后才生成的关联号也无济于事。

## Outcome

调用方在发送前为每次尝试保留不同的不透明标识。可用它比对返回详情与本次选定的 SQLite 记录或 `onAttempt` 事件。丢失回包、发送失败或取消时，仍能找到已经写入的那一次。

## Scope

### Intended Change

在 System One 的单次输入、详情和脱敏统计中支持可选关联。仅供本地核对，不作为执行查重键、外部请求号、重试依据或题单分组名。

### Resulting Impacts

严格的请求、结果及回调 Schema 和旧统计库要兼容未指定标识的调用。保留停记、单目标、预检无记录、写入失败不重发。不得把关联号放进供应商请求。

## Success Criteria

- 两个不同标识、相同业务输入，倒序返回仍可唯一对应；丢掉一个回执，仅靠事前标识查回已保存尝试。
- 对照发送前拒绝、发送中取消、传输失败和成功，能区分是否进入发送阶段。无记录不能推断未发送。
- 旧库可追加且既有行不变。无标识、停记、缺少可选包或观察失败均不改变发送次数；请求头和正文与基线相同。

## Affected Owners

[发送与观察](../../plugins/extensions/system-one/src/action.ts)、[统计目标](../../plugins/extensions/system-one/metrics.ts)、[契约](../../plugins/extensions/system-one/resources/schemas)、[统计表](../../plugins/extensions/system-one/resources/sql)、[插件用法](../../plugins/extensions/system-one/README.md#可选统计)。
