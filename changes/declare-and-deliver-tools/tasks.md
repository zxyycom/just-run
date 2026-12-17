# Tasks

按 [6 条成功标准](proposal.md#success-criteria)复核 `d90fd9d`。类型检查、24 个工作流和仅改根清单绑定的隔离对照均通过。

## Readiness

- [x] 0.1 核对[设计决策](../../docs/records.md)、请求展开、清单、分派、构建、锁与源的职责。验证用临时项目和独立 `JR_HOME`，路径写入仅用临时 `--profile`。

## Implementation

- [x] 1.1 [DSL](../../plugins/dsl/index.ts) 与[请求展开](../../src/request.ts)共享引用和合并，区分动作、字面值和槽位，保留来源与预算。
- [x] 1.2 [命令树](../../plugins/cli/tree.ts)解析多级签名、分层帮助和参数转交；[独立命令](../../plugins/build/composition.ts)保留动作的输入与结果约束。
- [x] 1.3 [查询](../../src/discovery.ts)区分全局启用、当前项目与指定源；摘要和详情分开，保留全部同名匹配，不推测示例。
- [x] 1.4 [内容仓](../../src/artifact-store.ts)跨版共享制品，锁独立；[路径管理](../../src/setup.ts)支持预览和撤销。
- [x] 1.5 同步[笔记示例](../../examples/command-tree/jr.yaml)、[查询指南](../../plugins/README.md)和[随版 Skill](../../skills/just-run/SKILL.md)的列表、详情与帮助用法。
- [x] 1.6 [根清单](../../jr.yaml)声明直接绑定、挂载、作者命令与双入口；[静态检查](../../src/manifest.ts)只展开本地声明。
- [x] 1.7 [构建插件](../../plugins/build/index.ts)支持 JR 单文件双入口、再构建与首装；[Generate](../../plugins/generate/jr.yaml)独立交付。
- [x] 1.8 内置签名和选项由各提供方声明，动作接收具名字段，不重复解析；保留[项目命令转发](../../src/environment.ts)和[快捷输入](../../plugins/just-run/local/jr.yaml)。

## Verification

按[维护与复跑](../../docs/development.md#维护与复跑)在 JR 根运行 `node workflows/<名称>.ts`。首装与托管交付使用同一新建构建目录。

- [x] 2.1 标准 1、2：用 `manifest-dsl`、`local`、`scheduled` 核对引用、来源及调度；用 `command-tree`、`structured-cli`、`cli-plugin`、`build-composition` 对照帮助不执行、参数、输入与结果校验、输出和退出码。
- [x] 2.2 标准 3、4：用 `sources`、`discovery`、`environment`、`install`、`versions` 核对选源、同名详情、安装与独立选版；用 `artifact-store`、`setup` 核对复用、损坏修复及配置保留。复查相关工作流及 `pnpm run check`。
- [x] 2.3 标准 1–6：对照实现、工作流与指南复核示例。用 `build` 查两轮自构建，另以 `node src/cli.ts build <临时输出目录>` 准备完整发行件，用 `bootstrap` 和 `delivery`（均传入该目录）核对首装、离线示例和托管交付，另跑 `generate-project`。重启后续查原单，未重复上传或提交。
- [x] 2.4 标准 5：用 `manifest-dsl`、`mounts` 和 [root-manifest](../../workflows/root-manifest.ts) 核对同名定义、静态读取不加载模块及挂载改绑。另在隔离副本中只把根清单的 `check.call` 改为 `./plugins/just-run/skill.ts`；分别以源码和重建单文件运行 `global-jr check`，确认输出从自检 JSON 变为 `global-jr skill` 原文。
- [x] 2.5 标准 6：`root-manifest` 在本地执行项目把 `run` 改绑到 `preview`，以 `--settings` 传入 `config`。对照源码和单文件的帮助及失败退出；核对新选项确实选中 `configured`，其 `input` 为字面 `--help`、无 `result`。用 `environment`、`bootstrap` 复查转发与安装，用 `service`、`recover`、`project-host` 复查调度与托管恢复。
