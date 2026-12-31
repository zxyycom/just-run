# Design

把调用方事先保存的标识带过发送边界，不靠事后推断，也不改变通道收到的数据。

## Context

[离线请求](../../plugins/extensions/system-one/examples/offline/request.yaml)可替换发送通道。`decide` 在发送阶段结束时通知观察方，[SQLite 写入](../../plugins/extensions/system-one/metrics.ts)才生成 `request_id`。显式回调与本地库二选一，前者拿不到库内主键。

## Goals / Non-Goals

解决单次尝试归属，不建立统一追踪服务，不把 System One 统计当成服务端事件日志或供应商受理凭证。调用方用无业务含义的随机号，自己维护与业务的对应关系。

## Decisions

### Intended Change

- 拟由调用方逐次生成不同的随机 ID，作为受格式与长度限制的可选输入。发送前拒绝非法值。只在指定时传给统计目标，在详细结果中原样返回。未指定时不新增必填项，不记录题名或任意标签。
- 关联字段与 SQLite 行主键分离，不复用为去重键。误用同一标识时不能覆盖或合并记录，查询给出多条时不得猜测唯一结果。调用者负责重试时另取新号。
- 在 System One 选择统计目标后处理自身表的兼容；拟用可空字段，先验证旧库升级和旧写入端。`CREATE TABLE IF NOT EXISTS` 不能补齐旧列。保持原有单次写入边界和超时。

### Resulting Impacts

同步 [JR 入口](../../plugins/extensions/system-one/jr.yaml)、文件输入与运行时校验、结果及 [Attempt](../../plugins/extensions/system-one/resources/schemas/attempt.schema.json) 约束，兼顾严格的旧回调。用合成通道捕获完整发送对象，确认本地字段未穿透。和 [#28](https://github.com/zxyycom/just-run/issues/28) 共享的表与契约须核对先后落地的组合，不能要求先有字节统计。

## Risks / Trade-offs

任意字符串可能携带隐私。示例只用随机标识；不向异常日志复制输入。统计写入是可选副作用，丢失、失败、取消均不证明供应商是否受理，不能据此自动补发。

## Open Questions

实施前确认现有输入留给本地字段的位置、合法标识格式和并发首次写旧库的兼容路径。若已有统计目标拒收扩展字段，需明确选择新契约的条件。
