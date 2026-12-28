# Design

本草案讨论离线单包如何按文件的实际用途判定安装条件，不预设新增协议或要求应用合并为一个 JS 文件。

## Context

[常规 Node 交付](../../docs/records/decisions/261228-prepare-publishable-node-projects.md)允许使用方用 pnpm 恢复依赖。本案针对目标机不能恢复依赖、需随包带齐运行文件的场景，修复平台误判无需先改变常规制包。

[Delivery](../../plugins/delivery/bundle.ts)已区分本地模块、资源和[按锁交付的发行快照](../../plugins/delivery/releases.ts)。[归档器](../../plugins/delivery/archive.ts)却会按文件名限制可移植性，[受管目录检查](../../plugins/delivery/managed.ts)也可能把同名样本当成清单。现行规则见[目标平台与可移植性](../../plugins/delivery/docs/directory.md#目标平台与可移植性)。

## Goals / Non-Goals

让打包、安装和升级对同一份内容采用一致的目标要求。保留独立入口、可组合清单、外置资源和[项目自己的依赖](../../docs/records/decisions/261224-separate-jr-and-project-dependencies.md)。不要求目标机安装 Bun，不由 JR 校验 SQL 方言。

## Decisions

### Intended Change

按[交付目标决策](../../docs/records/decisions/261225-derive-installation-targets-from-artifacts.md)，已知冲突优先于可移植声明；证据不足时保留目标限制。优先验证以下改法：

1. 收集时复用已锁发行模块。对本地 JS 仍用 Bun 分析导入，按原布局交付。需要按路径读取的文件沿用[资源清单](../../plugins/build/docs/resources.md)，不靠内联特定插件的 SQL 解决一般问题。
2. 在已有收集和读取步骤中，结合 `deliveryPortable`、实际依赖、快照和布局判定目标。取消普通文本的后缀准入表，只按消费关系识别真正的清单，不增加一轮磁盘遍历。
3. 归档保留路径、权限、摘要和载荷；安装端复核内容和目标环境。先验证读端，再放宽写端。不新增公开中间制品或目录安装命令。

### Resulting Impacts

- 用本地静态导入、原路径读取资源和按锁交付插件做对照。移走源码与构建缓存后，核对组合、启动、资源内容、构建次数和重复字节。
- 比较改名的真实子清单与同名坏样本。同一文件兼作资源和入口时仍检查运行约束。保留原生模块、平台快照、生产锁限制和链接布局反例。
- 核对[安装入口](../../plugins/delivery/install.ts)自解、独立 `--from`、纯 JR 的 `--source` 及原地升级。混用新打包器与旧 `--jr` 不得产生随包安装器读不了的包。旧格式 1 不追溯放宽，既有格式 2 仍可读，升级失败保留旧版。
- 用同一份制品在 Windows、Linux 试装并运行，不用改写平台字段代替。

## Risks / Trade-offs

二次合并可能改变 `import.meta.url` 的基准，或重复打入同一依赖。限制安装平台时要区分缺少声明、已知冲突和证据不足，指出来源。

## Open Questions

- 只用现有清单和布局能否复原文件用途？先用上述反例证明缺哪项事实，再讨论新增元数据。
- 打包端怎样确认随包安装器支持新判据？仅放宽文本判定不预设升格式；旧入口不能读时需确定兼容提示或保守输出策略。

## Implementation Observations

JR `ebf5d07`，Linux x86_64，Node 26.8.2，Bun 1.4.4。以下为隔离实验，不是新的公开用法。

### 同一组合能否跳过编译和归档

用 `bun run build <新目录>` 构建 JR，按[发行依赖夹具](../../tests/distribution/delivery-releases.test.ts)准备 TXT、SQL 两组本地发行件。
插件只编译一次，YAML 动作调用它按相对路径读取 `SELECT 1;`，不执行 SQL。安装依赖后移走发行源，清空 PATH，用绝对路径运行 Node。

| 对照 | 结果 |
| --- | --- |
| 原项目执行 `global-jr run --in <项目> <请求>` | 两组成功；换空 `JR_HOME` 后都提示缺件。锁不含代码 |
| 用 `bundle` 制作应用包 | 两组安装后的插件与原件字节一致。改用导入相邻模块的本地 JS 入口，缺 Bun 时打包失败，恢复 Bun 后两模块仍原样交付 |
| 移走作者项目和缓存，只复制收集所得 `project/`，另备同版 `just-run.min.mjs` | 在新目录、空 `JR_HOME` 下均可调用。SQL 组未压缩的 `project/` 为 6 个文件、833 字节，`jr/` 为 162 个文件、7,165,257 字节 |
| 直接运行暂存目录的 `start.mjs jr run` | 缺安装清单，被拒绝 |

另将 `collectBundle` 的结果直接交给 `installTree`，与正常自解安装对照。每组两份安装的 245 个受管条目相同，`start.mjs jr run` 均返回 `SELECT 1;`，**目标要求却可能不同**：

| 资源 | 直接安装，未传目标 | 自解安装 |
| --- | --- | --- |
| TXT | `1/linux-x64` | `2/any` |
| SQL | `1/linux-x64` | `1/linux-x64` |

`collectBundle` 不返回合并后的可移植声明，`installTree` 默认本机；归档路径由 `writeArchive` 继续判定。
把归档目标传给直接安装后，两边安装清单完全一致，不能据此说两条路径已能独立得到相同要求。未覆盖第三方 Node 包、跨版本 JR、真实服务、升级或跨系统运行。

### 强制合并两次时的资源定位

复制 [schema.sql](../../plugins/extensions/object-store/index/schema.sql) 到独立目录。用 `bun build --target=node --format=esm` 先构建插件 `lib.mjs`，再构建引用它的应用 `main.mjs`，对照 metafile 和最终 Node 输出：

| 插件怎样取 SQL | 第一次构建的输入 | 仅用 Node 运行最终入口 |
| --- | --- | --- |
| `readFileSync(new URL("./schema.sql", import.meta.url))` | 仅插件源码 | 缺文件报 ENOENT，把 SQL 放到最终入口旁后字节一致 |
| `import data from "./schema.sql" with {type:"text"}` | 插件源码及 SQL | 不带外置 SQL 也能输出相同内容 |

只验证了这两个最小样本，未改动真实插件，也不能由此推断 Node 可直接运行构建专用导入语法。
