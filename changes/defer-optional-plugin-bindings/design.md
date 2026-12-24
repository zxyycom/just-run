# Design

本草案只为明确标为可选且确实未安装的直接依赖延后回调缺包诊断，保留其他绑定检查。

## Context

[隔离复现](../../docs/records/issue-drafts/261224-optional-plugin-bindings.md)显示两处失败：列出入口时要展开依赖，执行固定组合时会[预检回调绑定](../../docs/records/decisions/261216-validate-callbacks-at-use.md)。只改 `ctx.call` 太晚，只过滤列表也不能修复执行。现有[项目引用](../../src/install-release.ts)要求 `package` 独占对象字段，不支持下文的 `optional`。

## Goals / Non-Goals

只解决 [#11](https://github.com/zxyycom/just-run/issues/11) 中同一入口按运行时参数选择回调的问题，不引入自动安装、列表筛选或通用延迟加载。能按入口分开交付的 CLI 与 Node 用法无需此语法。此提案也不是接收 [System One #12](https://github.com/zxyycom/just-run/pull/12) 或实现 Settings、OSS 的前置条件。

## Decisions

### Intended Change

1. 候选声明 `extra: {package: "@fixture/extra", optional: true}`。包管理器的安装选项不自动改变 JR 语义。仅在[提供方已声明直接依赖](../../src/package-project.ts)且确实没有安装时保留缺席状态。未声明、坏链接、包身份不符和解析失败不能折叠成缺席。
2. [项目发现与组合绑定](../../src/project.ts)列出其余可用入口，不伪造缺包的公开成员；保留提供方作用域。显式查询缺失目标和直接调用仍报错，不按名字去其他作用域查找。
3. 在[请求展开](../../src/request.ts)和[绑定预检](../../src/bindings.ts)时，只对声明的回调位置延后缺包诊断。继续检查表达式、空占位、宿主权限和已知输入。[实际取用](../../src/runtime.ts)时报缺包；已安装时保留绑定预检和双方契约校验。

### Resulting Impacts

- 用同一命令树的本地入口和改挂入口对照缺席、损坏、已安装三种状态。分别记录模块加载和回调执行次数；普通查询即使加载了模块，也不能执行刷新。补查直接动作、必需依赖和挂载来源。
- 安装、打包或服务绑定若无法保留缺席语义，应在对应边界明确拒绝，恢复时不能换源。更新[清单说明](../../docs/projects/manifest.md)、[回调说明](../../docs/plugins/binding.md#回调参数)及项目和执行测试。

## Risks / Trade-offs

提案要为现行的回调绑定预检增加例外。包缺席时无法证明它导出 `refresh`，拼写错误可能延后暴露；预览不能声称已确认该目标的契约。不能用捕获所有加载异常代替对未安装状态的判断，也不能改变[在途绑定身份](../../docs/records/decisions/261216-freeze-hosted-bindings-per-submission.md)。

## Open Questions

是否接受缺包时暂时无法检查成员拼写？若接受，确定预览如何提示。首版只支持本地直接包，还是同批支持已打包组合与托管？转 Plan 前分别验证可表达性，确定不支持的入口在哪里报错。
