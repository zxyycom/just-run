# Proposal

让命令树只绑定命令行直接参数，由命令实现决定是否读取文件、标准输入及如何解释内容。

## Why

一份版本清单和调用者都可以有 `profile`。将文件展开到顶层再合并选项会丢失一个值；在通用 CLI 增加更多文档类型仍无法决定业务上的覆盖关系。

## Outcome

`jr inspect files.json --profile work` 交付 `{manifest: "files.json", profile: "work"}`。插件能区分调用目录和命令声明目录，按自己的格式和路径规则读取数据。现有媒体命令仍能消费文件和管道。

## Scope

### Intended Change

移除命令树的 `input: file`、`inputFields`。向本地命令目标提供独立的调用上下文，保留签名、选项、转发、帮助和动作契约。

### Resulting Impacts

旧声明在发现时明确拒绝。同步构建、查询、示例检查、说明和工作流。迁移四个媒体插件；JR 的请求命令自行读取 DSL，保留批次附件规则。

## Success Criteria

- 普通路径和 `-` 原样交付，选项按声明绑定，帮助不打开输入；旧声明不能静默改变行为。
- 源码、挂载和移位后的独立制品能区分已知目录与不可用信息，调用上下文不混入动作输入。
- 媒体命令保留文件和 stdin 的路径基准、容量和数据边界。直接动作不借用宿主 stdin。
- 验证 JR 请求、附件、查询与构建回归，记录执行平台和未覆盖项。

## Affected Owners

[命令树](../../plugins/cli/tree.ts)、[项目分派](../../src/project.ts)、[独立构建](../../plugins/build/composition.ts)、[动作上下文](../../src/model.ts)、[媒体适配](../../plugins/native-process/python.mjs)及[命令验证](../../docs/testing/projects.md)。
