# Design

分别回答三个问题：读这段声明需要什么、当前项目能调用谁、下游能经它发现什么。用笔记工具、编辑器和书目项目验证这三者不会互相替代。

## Context

起点为 JR `ed9736d`、内核 `6f8563c`。[基线](../rebuild-jr-from-independent-plugins/resources/baseline.md)给出了缺件对照、六份迁移候选和已成立的控制样例。
实施在独立工作区进行，保留该修订作对照。基线的临时副本不是后续修改的工作区。

## Goals / Non-Goals

- 先让普通展开与声明查询脱离执行环境，再改变可见性。两步分别验收，以免把导入失败误当作未公开。
- 只改这两条路径需要的实现与制品。不重写 Runtime、安装器或调度内核，不引入通用插件容器，不合并“编写和发现”草案里的新功能。
- 不操作主线切换、远端发布、真实服务和现场安装。兼容性取舍只针对接口，不改变已受理工作的绑定或恢复规则。

## Decisions

### Intended Change

**读取不准备执行。** 沿用[清单取值约定](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)。先核对以下两条旧路径：

1. [数据读取](../../plugins/dsl/data.ts)和[文档读取](../../plugins/dsl/document.ts)从请求模块取得文本解析和大小限制，后者同时导入调度策略。
   让读数据的路径只取解析所需的实现；关系和额度仍由需要它们的入口校验。保留重复键、大小、相对来源和 Schema 内部引用规则。
2. [声明查询](../../plugins/declarations/project.ts)通过[项目加载器](../../plugins/project/loader.ts)枚举条目，导入时就依赖动作执行。
   让列表和点名查询复用同一份声明解析，执行入口才准备绑定、导入业务模块和连接服务。文档定位不需要遍历命令树。

不以把静态导入换成动态导入为完成条件。按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)核对实际导入和交付要求。

**公开按层选择。** 遵守[显式导出](../../docs/records/decisions/261226-expose-only-declared-entries.md)。笔记工具公开动作 `count` 和命令树 `notes`。编辑器绑定它为 `book`；书目项目只绑定编辑器为 `editor`。

| 操作 | 编辑器省略导出或写空导出 | 编辑器只挂载 `length: book#cli/notes` |
| --- | --- | --- |
| 编辑器请求 `$book.count`，或点名直接依赖执行 `notes count` | 均得到 5 | 仍得到 5 |
| 列出编辑器公开入口 | 空 | 只有 `length` |
| 书目项目按别名查编辑器，或调用其公开命令 | 无笔记入口 | 可查和运行 `length count` |
| 书目项目经编辑器查 `book.notes` 或调用 `$editor.book.count` | 拒绝 | 仍拒绝 |

**用法**：[project run](../../plugins/manager/jr.yaml) 增加本地项目选择。旧版不支持这里的 `--project`。

```sh
global-jr project run --project . book notes count "  Notes  "
```

选项放在别名前，命令后的参数原样转交；不指定项目时保持全局入口原有的选择。显式选错不回退到同名全局工具。
动作沿用本地绑定，点名查询用提供方范围的 `--alias`。不通过改写公开列表来实现点名调用。

原来的[两个版本示例](../../examples/project-versions.md#试用并切换项目版本)用独立脚本，不是可挂载的命令树。
本地按别名调用和查询时，`--version 2.0.0` 只选该直接依赖的精确版本，不改锁。不能要求作者先把脚本改写成动作。
没有指定直接别名时，仍按[项目选版](../../docs/installation/releases.md#临时试用)指定要替换的依赖。

### Resulting Impacts

- 公开范围由声明方决定。[命令选择](../../plugins/project/command-selection.ts)、[管理查询](../../plugins/manager/discovery.ts)、[构建组合](../../plugins/build/composition.ts)和[制品描述](../../plugins/declarations/artifact.ts)不能各自保留省略即转导的分支。
- 默认动作、默认命令必须显式公开。保留有效的源码片段挂载和冲突诊断；点名时不遍历无关依赖。只查声明不能执行配置回调、资源生成器或业务模块。
- 区分直接依赖的设置与经公开挂载带入的设置。`dev` 仍只影响默认交付，`optional` 仍只对确实缺席的可选项生效。全局工具环境的命令选择不是项目间自动转导。
- 旧示例按任务迁移：仅内部使用的保留绑定；向第三方提供命令时显式挂载；只查提供方的按别名查询。用相同输入复查源码、包、帮助、随版资料与构建产物。

## Risks / Trade-offs

- 一条失效的私有路径可能让“未公开”测试误过。先在当前项目证明同一实现可调用，再由第三方查、调，最后显式公开并复验。
- 只让列表变空会遗漏点名查询和构建时穿透；反过来，从运行表删掉私有项会破坏已公开的组合。两种错误都要能被检查检出。
- 已有[运行边界测试](../../tests/projects/runtime-boundary.test.ts)把源码片段和隐式转导放在同一例中。改成显式转导后仍需保住片段、重名、按需读取与原声明作用域的保护。

## Open Questions

无阻塞实施的产品问题。实施前按当前修订重查调用方；若必须改变全局环境选择、现存服务状态或内核接口，先分离该影响再决定范围。

## Implementation Observations

见[迁移与验证](resources/verification.md)。保留[旧版观察](../rebuild-jr-from-independent-plugins/resources/baseline.md)作为输入和失败位置的对照。
