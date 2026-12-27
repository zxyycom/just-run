# Design

按调用方需要的结果分开加载路径，旧入口转导同一份实现。

## Context

在各包目录用 Node.js 26.8.2 分进程导入包名或子路径。导入前注册 `registerHooks({ load })`，记录以下源码加载基线。

| 入口 | 实际加载 |
| --- | --- |
| Contracts `/json`、`/slots`，Capabilities，DSL 根，Settings `/schema` | 均加载 [model.ts](../../plugins/contracts/model.ts) |
| Actions `/bind`、Local `/modules` | 经 [bindings.ts](../../plugins/contracts/bindings.ts) 加载槽位解析 |
| Schema 根与 `/preflight` | 根加载模型，预检还加载绑定错误和槽位解析 |
| DSL `/document` | 不加载 Contracts |

## Goals / Non-Goals

按[使用入口组合能力](../../docs/records/decisions/261226-compose-capabilities-without-a-project-model.md)，稳定基础值与槽位导出。
保持同步调用、校验时机和执行限制。不重排无关类型，不以减少安装量为目标。

## Decisions

### Intended Change

1. **值和指针。** 在 Contracts 内集中 `Json`、`object`、`plainObject`、`isStringArray`、`text`、`child`、`pointerParts`、`jsonPointer`。
   值工具不引入运行依赖；[`/json`](../../plugins/contracts/json.ts) 复用它们做复制与摘要。动作名、模块名、额度和调度仍由原模块处理。
2. **通用槽位。** [`/slots`](../../plugins/contracts/slots.ts) 用值工具校验路径、识别声明位置的调用，绑定类型只用 `import type`。
   保留 `inputPaths`、`nested` 等导出及返回语义，不识别具体附件来源。
3. **模块与选项。** `bindModule` 只用 `checkPlugin` 检查默认导出和钩子，沿用传入选项。`/bindings` 仍导出同一函数。
   [清单](../../plugins/actions/declarations.ts)与 [Runtime](../../plugins/runtime/bindings.ts) 共用 `readBindingOptions`。
   两者都校验槽位、回调和额度。清单可读外置 Schema；代码装配只收内联值，不接受 `opaque`。
4. **校验与预检。** [Schema 根](../../plugins/schema/schema.ts)只用值工具与 Ajv，保留按对象复用编译结果、同步限制和已知错误筛选。
   保持根导出，`validate` 仍接受待定路径和定位函数。
   [`/preflight`](../../plugins/schema/preflight.ts) 判定待取槽位、递归检查任务、报告缺包并在取用后复验。

跨包优先复用已有导出。确需隔离加载时，可在原包增加轻量子路径，不直接引用其他包的私有文件。

### Resulting Impacts

- **调用方。** 迁移 Capabilities、DSL 展开、Settings 声明和 Runtime 数据入口；复查来源、构建、通信与脚本中的值导入。
  [Manager](../../plugins/manager/search.ts) 仍负责选择候选和合并配置，复用匹配函数，不读取候选 Schema。
- **引导。** [dev-plugins.ts](../../scripts/dev-plugins.ts) 在安装前相对导入无依赖源码。同步最小文件集到两份夹具：
  [setup](../../tests/projects/development-setup.test.ts) 和 [gate](../../tests/projects/development-gate.test.ts)。
- **身份。** Local、Execution 和托管组合在同一模块图中共用唯一的 `compose`；`OptionalPackageMissing` 保持同一构造器。
- **声明。** [Runtime](../../plugins/runtime/tsconfig.json) 与 [Settings](../../plugins/settings/tsconfig.build.json)
  显式列出模型文件，构建都用 `noResolve`。按声明引用补齐输入，检查内联结果无悬空引用。

## Risks / Trade-offs

转导和模块缓存会掩盖间接加载。按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)分别验收加载、源码恢复和制品。
Actions 仍声明 DSL、Schema，执行另需可选 peer。Capabilities 源码仍依赖 Contracts，随版目录交付的是动作。
若现有依赖下无法兼容旧入口，先列出失败场景并确认范围，不直接改依赖或契约。

## Open Questions

无。
