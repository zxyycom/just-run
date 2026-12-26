# Proposal

让消费插件只校验自己需要的输入。

## Why

同一动作增加一项其他插件的数据后，[`findAction` 仍可读，`callAction` 却拒绝调用](../../docs/records/investigations/261226-manifest-field-loss.md#读取和校验的对照)。
独立执行器把整条共享声明当成自己的参数。

## Outcome

项目可自行约定取值位置。新增无关数据时，原动作的实参、执行位置和结果不变；消费方仍能严格校验自己的对象。

## Scope

### Intended Change

收窄独立动作调用对共享声明的检查，保留该调用方式必须拒绝的限制。

### Resulting Impacts

对照普通请求、依赖引用、服务与回调契约，区分共享声明和专用输入的校验责任。

## Success Criteria

- 不同项目从各自约定的位置取出相同配置，消费方得到相同值，也能拒绝无效子项。
- 原动作增加未登记的数据仍可执行，数据既能单独取出，也不会进入动作实参。
- 受限目标仍在加载实现前拒绝，错误能定位到约束来源。

## Affected Owners

[Actions](../../plugins/actions/README.md)、[本地请求](../../plugins/local/README.md)、[绑定契约](../../plugins/contracts/bindings.ts)和[项目约定](../../docs/composition/manifest.md)。
