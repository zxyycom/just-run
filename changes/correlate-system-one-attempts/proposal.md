# Proposal

[#27](https://github.com/zxyycom/just-run/issues/27) 的实施计划：用事先保存的尝试号逐笔核对 System One 回执与统计。

## Why

并发提交同一题单两次，回包顺序、字节数和 JR 单次调用的项名 `default` 都不能定位哪一行属于哪一次。统计已经写入而调用方没有收到结果时，事后才生成的关联号也无济于事。

## Outcome

调用方每次发送前保存一个新号，用它比对详细执行结果与选定的 SQLite 记录或 `onAttempt` 事件。即使丢失回执、发送失败或取消，只要统计已保存，就能凭原号查回。

## Scope

### Intended Change

单次文件和 `$system-one` 顶层接受可选的 `attemptId`（小写 UUID v4）。执行结果仅在 `details: true` 时原样带回；统计目标收号不要求开启详情。业务对应关系留在调用方。

### Resulting Impacts

- 请求、匹配预览、结果和统计契约同步支持尝试号。未传号的输入与执行回执保持兼容；事件省略尝试号，详细计量另按 [#28 的约定](../../docs/records/decisions/261231-measure-system-one-expanded-inputs.md)处理。
- SQLite 兼容旧行和旧写入端。保留停记优先、至多一个统计目标和预检不记录的行为。号码不交给发送通道，也不作查重键或重试依据。

## Success Criteria

- 两个不同标识、相同业务输入，倒序返回仍可唯一对应；丢掉一个回执，仅靠事前标识查回已保存尝试。
- 重号逐笔保留，不覆盖、不合并，也不把多条命中当成唯一结果。
- 对照发送前拒绝、发送中取消、传输失败和成功，能区分是否进入发送阶段。无记录不能推断未发送。
- 旧库可追加且既有行不变。无标识、停记、缺少可选包或观察失败均不改变发送次数；请求头和正文与基线相同。回调拒收不改判题结果、不回退写库。

## Affected Owners

- [按尝试号核对统计](../../plugins/extensions/system-one/README.md#按尝试号核对统计)与[离线演练](../../plugins/extensions/system-one/examples/system-one-composition.md#用事先保存的号码查回尝试)。
- [JR 入口](../../plugins/extensions/system-one/jr.yaml)、[输入与输出契约](../../plugins/extensions/system-one/resources/schemas)和[发送与观察](../../plugins/extensions/system-one/src/action.ts)。
- [目标选择与迁移](../../plugins/extensions/system-one/metrics.ts)和[统计表与插入语句](../../plugins/extensions/system-one/resources/sql)。
