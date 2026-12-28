# Design

JR 和插件都先准备可交给 pnpm 的目录。仓库脚本保留宿主目录供检查，通用 `pack` 使用临时目录，仍交付压缩包和回执。

## Context

[常规构建决策](../../docs/records/decisions/261228-prepare-publishable-node-projects.md)确定了分工。[仓库根包](../../package.json)是私有开发项目，版本和启动入口由[根清单](../../jr.yaml)声明。

在 `ebf5d07`，只数 `plugins/*/package.json`，25 个包中 23 个既私有又无版本，`dependencies` 中有 101 处 `link:`。
[调度适配](../../plugins/execution/scheduling/scheduler.ts)还引用插件目录外的内核。只改 TS 后缀或保留所有包名导入都会把仓库布局留给使用方。

## Goals / Non-Goals

按[实际入口](../../docs/records/decisions/261226-verify-independence-per-entry.md)交付默认宿主，保留独立库的公开导出和业务插件的组合能力。不要求内部包各自发布，不合并开发锁，不改全局绑定、命令链接或服务。独立命令和离线安装包仍是[另外的交付目标](../../plugins/distribution/README.md#选择交付方式)。

## Decisions

### Intended Change

**本仓宿主。** [`build:node`](../../scripts/prepare-node-project.ts)只接受新目录。以根清单版本或显式试版号生成 `package.json` 和 `jr.yaml`，两个入口共用启动逻辑。除模块导入外，脚本还从清单收集启动策略、子清单和工作进程，另备[随版工具](../../scripts/tool-actions.ts)和[使用资料](../../scripts/guides.ts)。

[模块转换](../../scripts/node-modules.ts)按源码布局逐文件输出，用 Node 擦除 TS 类型，将指向本仓链接包和同包子路径的导入改为相对引用。共享模块只处理一次；第三方运行依赖写入包清单，遇到同名不同版时报错。这里只处理本仓使用的导入形式，不作为任意插件的转译器。

**通用插件与库。** [Build](../../plugins/build/package.ts)与 [pnpm 适配](../../plugins/pnpm/pnpm.ts)分三步协作：

1. 在作者目录用 `pnpm pack --dry-run` 取得文件表。工作区或 `publishConfig` 需要原上下文时，另制临时包，只读 pnpm 生成的发布清单，不由 JR 换算依赖协议。
2. Build 只复制选中素材，在临时目录准备 JR 清单、模块、声明和资源。对生成文件按需补充 `files`，不扩大作者目录的选取范围。
3. pnpm 从准备好的目录制包。Build 核对包名、版本和最终文件表；有遗漏或多余文件时失败，不解开交付包补件。用法见[插件制包](../../plugins/build/docs/package.md#检查包内文件与依赖)。

### Resulting Impacts

- 普通宿主按源码相对路径提供工具清单，不依赖完整发行目录的 `tool-actions.mjs` 或 `just-run.min.mjs`。核对改名绑定后能调用，且宿主根不恢复[开发绑定](../../docs/records/decisions/261225-scope-dev-plugins-to-delivery.md)。
- [宿主版本](../../docs/records/decisions/261228-check-runtime-against-active-host.md)看实际入口；`JR_HOME` 选全局环境；`jr`、`global-jr` 只预设[命令查找范围](../../docs/architecture/assembly.md#区分两个启动入口)。每次只换一项，核对 `global-jr check` 的 `entry`、`jr` 和同名命令结果。
- [来源解析](../../plugins/sources/source.ts)仍按使用方别名选源码、pnpm 包或 JR 发行依赖。pnpm 锁不替代 `jr.lock`。对照搜索、点查和实际返回值；必需包缺失或旧锁与新来源冲突时不能从别处补齐。

## Risks / Trade-offs

- 源码能跑不代表安装后能跑。计数样本用 `link:` 指向包外 TS 时，Node 和 JR 都返回 `5`。
  仅含 TS 的原包能安装，Node 导入却报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`。改用 JS 原包后两者都返回 `5`。
- 两个模块都导出 `run`，一个读 SQL，另一个用 `yaml` 渲染。静态合为单入口时，移走渲染依赖连 SQL 也读不了；按源模块制包和 Bun 多入口原型只在调用渲染时失败。分开输出能避免新增加载关系，不能拆开[源码已有的共享依赖](../../docs/records/investigations/261227-trace-runtime-and-attachment-failures.md#为什么只选-check-仍然无法托管)。

## Open Questions

是否需要让普通插件作者直接保留交付目录？本次不新增公开参数。自动选版和全局回退由 `select-project-jr`、`switch-global-jr-safely` 另议。

## Implementation Observations

2026-12-28，基于 `ebf5d07` 的工作区，Linux x86_64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
本次按 Linux 实测验收，使用隔离用户目录、`JR_HOME` 和离线存储。Windows 未实跑；该平台的命令入口须在 Windows 上[单独复验](../../docs/development/build.md#离线复验普通包)。

### 默认宿主的 pnpm 原包

- 目录准备拒绝非法版本和已有输出。生产依赖仅 `ajv`、`semver`、`typescript`、`yaml`，没有私有链接。
- [安装复验](../../tests/distribution/node-project.integration.ts)分别用 0.3.0、0.4.0-local.1 冻结恢复，核对本地双入口、安装路径、同名命令、Skill 及 20 个文档入口。
- 搜索、点查、重挂、动作和 SQL 读取通过；改名绑定 Distribution、Manager、Declarations 后可调用。
- 试版自检、清单和项目调用一致。未知宿主的拒绝行为用[缺少根描述的单文件副本](../../tests/distribution/runtime-version.integration.ts)另验。
- [模块测试](../../tests/distribution/node-project.test.ts)覆盖私有子路径、CommonJS、同名导出、按需初始化及外置版本冲突。[双项目对照](../../docs/records/investigations/261228-switch-jr-environments.md#对照三换成两个安装版宿主)另验三种来源、缺件和旧锁冲突，以及只升级一方、另一方按原锁恢复。
- 另用自带 JS 和声明的业务包核对 Node 导入及类型正反例。默认动作执行了 `key`；绑定后可调用 `key`、`resume`、`cancel`，具名函数不继承钩子。此例未生成类型或演练中断恢复。
- 安装版 CLI 构建笔记命令得到 `11`，发布到临时本地源成功。[接入演练](../../tests/distribution/attachment-delivery.integration.ts)用安装版制包、构建、发布和接入，再由测试宿主核对触发结果。
- 直接派生安装包的服务工作进程，独占回环端口。IPC 就绪，两次健康检查为同一实例，试版按自身版本校验，关闭后正常退出。未启动具名或常驻服务。

### 通用插件制包

- [策略集成](../../tests/distribution/package-policy.integration.ts)选一个动作、内联一项依赖并生成资源。解出交付件后用 pnpm 再制包，文件集合、包清单和模块与资源内容一致。另验工作区 `catalog:`、根许可证和发布配置改指另一份 TypeScript 源码时拒绝制包。
- 两成员离线工作区中，库版本 1.7.3，插件依赖 `workspace:^`。插件试版 1.2.2 的交付清单写入 `^1.7.3`，作者清单未改。
- [插件包](../../tests/distribution/plugin-package.integration.ts)、[临时版本](../../tests/distribution/artifact-version.integration.ts)、[库消费](../../tests/distribution/node-library.integration.ts)集成通过。移开作者目录后命令重挂、回调、资源、独立导入和严格类型消费可用。

### 既有交付与限额验证

- `node --test --test-concurrency=1 tests/distribution/*.test.ts` 通过 106 项；`build`、`resources`、`release` 集成通过。
- 完整发行版另验[首装](../../tests/distribution/bootstrap.integration.ts)、[工具动作](../../tests/distribution/tool-actions.integration.ts)、[离线双目录安装](../../tests/distribution/project-delivery.integration.ts)和[服务重启恢复](../../tests/distribution/delivery.integration.ts)，均通过。
- 在 `0967f3d` 复跑 `build:node` 和试版普通包安装，以及 `build` 和完整发行版首装，均通过。
- 宿主准备不调用 tsc。早期跨包 `tsc --preserveSymlinks` 实验触及环境 6 GiB 上限，未取得有效结果，不重跑。
  另查根配置的 459 个源码入口时，跟踪停在 `immutable@5.1.9` 声明，单查该声明也触及 375 MiB 实验限额，不能据此推断两次原因相同。
- 后续按进程组限额、超时停止、串行验证。7 个改动入口的单线程类型检查不代表全仓门禁。[低内存门禁](../../docs/testing/strategy.md#选择检查)串行运行所选检查与测试文件，类型检查跳过声明文件内部；不能替代默认门禁，也不限制单个进程的内存。
