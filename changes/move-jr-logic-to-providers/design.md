# Design

按能力逐项移交根级实现，每次用一个独立调用方和 JR 自身验证。

## Context

[根清单](../../jr.yaml)组合五个项目，并直接绑定 `check` 和 `skill`。这已经是插件组合；待解决的是提供方对根项目实现的依赖。

- [管理插件](../../plugins/just-run/project/index.ts)从根级模块取得安装、查询、环境选择和 PATH 设置，还知道源码启动文件的位置。
- [项目加载](../../plugins/project/loader.ts)从安装模块导入 `findProjectSource`；[安装模块](../../plugins/install/install.ts)又从项目加载导入 `candidateCommands` 和 `listProject`。原样移动文件会保留这组双向依赖。
- [构建命令](../../plugins/build/commands.ts)调用根级作者命令分派，后者再调用构建插件。这里是职责交叉，不能仅据目录引用判定存在模块循环。
- [Runtime 包](../../packages/runtime)提供 Node 入口，执行、项目加载、服务客户端等实现仍来自根级模块。

## Goals / Non-Goals

落实[实现随能力归属](../../docs/records/decisions/261225-own-jr-implementation-by-capability.md)。范围是根项目的 54 个 TS 文件及其调用方。插件保留自己的内部模块。调度内核仍由独立仓库维护。

## Decisions

### Intended Change

管理插件组合查询、安装和命令部署。项目加载与安装都需要按锁定位依赖，建议把只读定位从安装写入流程中分离。这样查询项目不用调用安装器，安装器仍可复用公开入口检查。

以下按 `e60bd92` 的文件名列出建议归属，省略 `src/` 和 `.ts`。一行表示一组职责，不规定新增一个包。混合职责按函数拆开，再由实际调用方验证。

| 建议归属 | 当前文件 | 分界 |
| --- | --- | --- |
| JR 启动适配与 CLI | `cli`、`terminal`、`environment`、`structured` | 启动适配选环境，CLI 解释命令，管理插件定位项目 |
| 项目加载 | `manifest`、`config`、`project`、`project-entry`、`command-selection` | 按所属清单定位、挂载和解析绑定，执行交给 Runtime |
| 管理查询与 Declarations | `discovery`、`descriptions` | 管理查询选源和版本，Declarations 描述选定对象，构建方写入制品 |
| 安装与管理 | `install`、`install-release`、`install-sources`、`install-state`、`setup`、`artifact-store` | 安装器负责选版、锁和制品，管理插件负责命令部署 |
| pnpm 适配 | `install-packages`、`package-name`、`package-project`、`pnpm`、`pnpm-bundled`、`pnpm-state` | 由 pnpm 解析包，向加载和交付提供所需结果 |
| 构建与交付 | `build` | 分开发行物构建、离线部署和作者请求分派 |
| Runtime 与本地执行 | `model`、`bindings`、`request`、`native`、`depth`、`runtime`、`entrypoints` | 契约随使用方拆分，DSL 展开请求，Runtime 执行动作 |
| 调度适配 | `scheduler`、`resource-policy`、`relations`、`faults` | 将 JR 的资源、关系和故障语义交给调度内核 |
| 输入与文件传输 | `input-source`、`inputs`、`blobs` | 区分输入读取、内容摘要和托管补件，计算摘要无需服务 |
| 服务入口和连接 | `service-entry`、`client`、`instances`、`server` | 入口声明、客户端与服务进程分别验证 |
| 托管执行 | `host`、`host-control`、`host-queue`、`host-triggers`、`trigger-rules` | 实例内执行、控制和触发 |
| 托管状态 | `store`、`store-snapshot`、`catalog`、`attachments`、`hosted-archive`、`hosted-files`、`hosted-project` | 保存和恢复状态、绑定与项目文件 |

### Resulting Impacts

建议按以下顺序迁移，每步同时更新源码入口、构建配置、[领域选测](../../scripts/gate.ts)和使用说明：

1. **理顺项目依赖。** 先统一[绑定的交付标记](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)，再分离依赖定位与安装。用另一个项目安装和调用一个仅有动作的工具，核对锁与来源。
2. **分开声明与选择。** 让管理查询、独立制品查询和文档审阅复用项目描述。验证读取描述不执行被查动作。
3. **分开构建与启动。** 保留源码和制品共用的入口声明。让启动模块能直接由 Node 调用；构建一条普通命令，移到空目录验证无需 JR 管理器。
4. **移交执行和托管。** 分别验证本地请求、独立 Runtime 包、服务客户端和隔离实例的恢复。对照迁移前后的启动开销及制品依赖。
5. **核对根项目。** 检查脚本、测试、类型配置和入口生成器仍引用的旧路径。从干净检出自构建，验证 `jr`、`global-jr`、随版动作和独立安装，再移除最后的根级实现。

## Risks / Trade-offs

把所有文件移到 Runtime 会让只需解析清单的工具也可能引入托管、安装和构建实现。用最小消费项目观察实际导入与交付内容；独立启动所需的代码直接随入口提供，避免需要先启动 JR 才能解释启动声明。

## Open Questions

项目加载同时供 Node、管理和构建使用。哪些只读操作应成为 Declarations 的公开动作，哪些属于执行时的项目加载模块？先以查询清单和执行同一动作两条路径对照，再定模块位置。
