# Design

优先复用 Bun 和现有交付清单，让安装器核对交付结果，不再根据每个文件的后缀推测用途。本草案尚未选定新协议。

## Context

[Build](../../plugins/build/compile.ts) 已用 `bun build --target=node --format=esm` 生成模块及依赖报告。
[完整 JR](../../scripts/resources.ts) 分开构建安装器、应用启动器和随版入口。对应用源码，[Delivery](../../plugins/delivery/bundle.ts) 用 Bun 分析导入，但按原布局复制模块；已发行插件则[按锁复制快照](../../plugins/delivery/releases.ts)。

因此“在构建机上合并 JS”和“让目标机只用 Node 装好一个完整应用”不是同一项工作。[可组合插件与独立命令](../../docs/records/decisions/261218-preserve-composition-in-plugin-packages.md)也不是同一种产物。

## Goals / Non-Goals

优先减少重复打包、重复解析和按文件名猜用途。保留独立入口、可供组合的清单、离线资源和[项目自己的依赖](../../docs/records/decisions/261224-separate-jr-and-project-dependencies.md)。
不把 Bun 变成目标机前提，不要求所有应用打成一个 JS，不把 SQL 方言校验交给 JR。

## Decisions

### Intended Change

先比较两种做法，不预设需要新的资源类型、扫描器或清单格式：

1. 插件按入口用 Bun 生成 Node 模块。仅实现内部使用的固定数据可在这一层内联。应用消费已构建入口；需要单文件的入口才尝试再合并。
2. 需要按路径读取或独立分发的资源保持外置，沿用[资源清单](../../plugins/build/docs/resources.md)和相对布局。离线包可包含许多文件，无需把它们都编译成 JS。

用两条路径共同检验更小的改法：复用 `deliveryPortable` 和实际交付的模块、依赖、快照与布局约束；删除普通文本的后缀准入表。真正的清单按消费关系检查，同名样本不应被强制解析。

以不改插件写法的外置资源作为基线。若只删掉重复的文件名判断就能满足全部反例，优先选它，不增加二次构建环节。仅给 object-store 内联 SQL 不能解决普通项目的外置资源问题。

### Resulting Impacts

- 先在不添加字段的条件下，比较“最小应用 + 静态导入”“原路径读取资源”“按锁交付插件”。移走源码和构建缓存，检查组合、启动、资源内容、构建次数和重复字节。
- 用改名的真实子清单与同名坏样本做反向对照；同一路径既是资源又是运行入口时仍检查运行约束。保留原生模块、平台快照、生产锁限制和链接布局反例。不能因声明可移植就忽略已知冲突。
- 同时检查[归档](../../plugins/delivery/archive.ts)、[安装](../../plugins/delivery/install.ts)和[受管目录](../../plugins/delivery/managed.ts)。先验证读取端，再让写端输出新判定。混用新打包器与旧 `--jr` 时不得生成连自己都无法展开的包。
- 旧格式 1 不追溯放宽，既有格式 2 仍可读。比较自解、独立 `--from`、纯 JR 的 `--source` 和原地升级；失败保旧。最终用同一份制品在 Windows、Linux 试装并运行，不能用改写平台字段代替。

## Risks / Trade-offs

二次合并可能改变 `import.meta.url` 的基准，或把同一依赖打进多个入口。构建成功并不证明运行期文件齐全。
若剩余不确定性确实限制平台，打包结果应区分缺少声明、已知限制和证据不足，指出来源。遵守[交付目标决策](../../docs/records/decisions/261225-derive-installation-targets-from-artifacts.md)。

## Open Questions

- 仅凭既有清单和布局，安装器能否区分必须解析的清单与普通样本？先用对照证明缺了哪项事实，再讨论新增元数据。
- 哪些产物可以直接复用，哪些必须保留原文件？在独立 Node 库、源码调用和托管组合中验证，不能只测最终 CLI。
- 如何让打包端知道随包安装器支持哪种判据？仅放宽文本判定不预设升格式；若旧入口不能读，需先确定兼容提示或保守输出策略。

## Implementation Observations

Linux x86_64，Bun 1.4.4，Node 26.8.2。复制 [真实 schema.sql](../../plugins/extensions/object-store/index/schema.sql) 到独立测试目录，模拟一个插件导出读取函数。

先将插件入口构建成 `lib.mjs`，再由引用该库的应用构建 `main.mjs`。两次均用 `bun build --target=node --format=esm` 并读取 metafile。

| 插件怎样取 SQL | 第一次构建的输入 | 仅用 Node 运行最终入口 |
| --- | --- | --- |
| `readFileSync(new URL("./schema.sql", import.meta.url))` | 仅插件源码 | 缺文件报 ENOENT，把 SQL 放到最终入口旁后字节一致 |
| `import data from "./schema.sql" with {type:"text"}` | 插件源码及 SQL | 不带外置 SQL 也能输出相同内容 |

只证明上述两种最小样例的差别。没有改动真实插件，也没证明源码可以直接交给 Node 解释构建专用导入语法。
