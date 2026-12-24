# Design

本计划只为明确标为可选且确实未安装的直接依赖延后回调缺包诊断，保留其他绑定检查。

## Context

[隔离复现](../../docs/records/issue-drafts/261224-optional-plugin-bindings.md)显示两处失败：列出入口时要展开依赖，执行固定组合时会[预检回调绑定](../../docs/records/decisions/261216-validate-callbacks-at-use.md)。只改 `ctx.call` 太晚，只过滤列表也不能修复执行。基线的[项目引用](../../src/install-release.ts)要求 `package` 独占对象字段，不支持下文的 `optional`。

## Goals / Non-Goals

解决 [#11](https://github.com/zxyycom/just-run/issues/11) 中同一入口按实际执行路径选择回调的问题，覆盖源码与安装后的插件包。作者不必穷举功能与依赖的对应关系。运行时允许缺席，交付时仍可要求带齐实现。选择制品内容归 `unify-artifact-builds`；能按入口独立交付的 CLI 和 Node 用法无需可选绑定。

## Decisions

### Intended Change

1. 采用声明 `extra: {package: "@fixture/extra", optional: true}`。包管理器的安装选项不自动改变 JR 语义。仅在[提供方已声明直接依赖](../../src/package-project.ts)且确实没有安装时保留缺席状态。未声明、坏链接、包身份不符和解析失败不能折叠成缺席。
2. [项目发现与组合绑定](../../src/project.ts)和 [Settings 发现](../../plugins/settings/discovery.ts)保留其余可用入口及设置。缺包时只知道声明的别名和包名，不能推断它导出的成员。显式查询缺失目标和直接调用仍报错，不能改从使用方或全局环境取同名实现。
3. 在[请求展开](../../src/request.ts)和[绑定预检](../../src/bindings.ts)时，只对声明的回调位置延后缺包诊断。继续检查表达式、空占位、宿主权限和已知输入。[实际取用](../../src/runtime.ts)时报缺包；已安装时保留绑定预检和双方契约校验。

### Resulting Impacts

- 用同一命令树的本地入口和改挂入口对照缺席、损坏、已安装三种状态。分别记录模块加载和回调执行次数；普通查询即使加载了模块，也不能执行刷新。补查直接动作、必需依赖和挂载来源。
- [插件包](../../plugins/build/package.ts)保留声明，消费项目通过[按锁省略](../../docs/installation/directory.md#准备生产依赖)选择是否安装。复验接入、发现和调用；另与构建计划联合验证独立命令与离线应用。不能保留绑定身份的托管入口在接入时明确拒绝，恢复时不能换源。
- 更新[清单说明](../../docs/projects/manifest.md)、[回调说明](../../docs/plugins/binding.md#回调参数)及项目和执行测试。用同名目标既作可选回调又被直接调用的请求，验证直接调用仍严格检查。

## Risks / Trade-offs

为现行的回调绑定预检增加例外。包缺席时无法证明它导出 `refresh`，拼写错误可能延后暴露；预览不能声称已确认该目标的契约。不能用捕获所有加载异常代替对未安装状态的判断，也不能改变[在途绑定身份](../../docs/records/decisions/261216-freeze-hosted-bindings-per-submission.md)。

## Open Questions

无。

## Implementation Observations

缺席回调在预览项的 `unverifiedCallbacks` 中给出目标、别名和包名，未受影响的项保留原形状。托管接入需要固定身份，遇到缺席即拒绝。入口发现和预览不能替代实际取用检查。

在[双消费项目联验](../../tests/distribution/optional-plugin.integration.ts)的临时副本中分别记录模块初始化和执行次数。已安装时，预览、检查与本地查询的独立进程合计加载两次，调用零次；再请求刷新，增加一次加载和一次调用。省略时两者均为零，即使消费方自己装了同名包。加载次数用于说明本轮观察，不约束后续加载优化。
