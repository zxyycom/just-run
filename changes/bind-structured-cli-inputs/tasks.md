# Tasks

核对直接参数的边界，迁移命令实现，再以源码、独立制品和媒体入口验收。

## Readiness

- [x] 0.1 核对 CLI 分派、构建、使用清单与兼容决策；确认四个媒体插件 15 个命令及独立的 JR 请求路径。

## Implementation

- [x] 1.1 移除文件绑定、描述和构建分支，拒绝旧声明，直接命令目标可取得独立调用上下文。
- [x] 1.2 迁移媒体命令及 JR 请求读取职责，保留直接动作隔离、文件和管道行为。
- [x] 1.3 更新文档、随版 Skill 和受影响的回归工作流。

## Verification

- [x] 2.1 验证直接参数、帮助、诊断、目录与标准输入隔离及 JR 请求、附件。
- [x] 2.2 对照源码、挂载、查询、独立构建和媒体命令，检查未覆盖边界。
- [x] 2.3 检查类型、文档链接、变更差异和 Change 结构，记录证据。

## 测试审查

按本次改动涉及的七个工作流逐项核对，按行为归组，不按断言行数统计。

- `command-tree`、`inputs-invocation`：保留同名命令和已移除字段的对照。将原打包失败用例移到顶层声明拆分处，与子命令分别核对诊断。用打开次数区分帮助、原样传参和消费流；单独观察求键、只读子调用及直接执行的上下文。
- `structured-cli`、`descriptions`：源码从使用方子目录经别名调用，移位制品通过管道接收相同数据；对照目录、别名、同名字段和查询结果。制品中的路径泄漏、查询时提前执行和插件字段覆盖分别有独立观察。
- `package-project`、`plugin-package`：保留包与源码的别名、具名目标、缺件裁剪以及移走作者目录后从管道读文本。移除无包依赖的临时发送项目，不再测试由输入文档选择回调；固定组合和动态回调另由 `build-composition`、`targeted-loading` 验证。
- `media-stdin`：用进程传输替身观察交付的原值和拒绝前零发送，区分刚好 1 MiB 与多一字节。保留真实取色，用三份同名异色文件区分调用目录、请求目录和相对 `baseDir`。嵌入与复用动作分别核对零次打开宿主 stdin。

## 验证记录

Windows PowerShell，Node.js 24.20.0、Bun 1.4.0、pnpm 11.9.0。下列工作流在仓库根目录用 `node workflows/<名称>.ts` 运行。

- 上述七项和 `cli-plugin`、`mounts`、`inputs`、`build-composition`、`targeted-loading`、`entrypoints`、`runtime-boundary`、`schema-inputs`、`embed-runtime`、`build` 通过。覆盖两轮自构建、随版 Skill、离线消费运行库、JR 请求和附件。
- `capabilities` 检查 26 个项目、178 个公开入口；另跑 `node workflows/capabilities.ts count transform`。在临时项目试读[命令示例](../../plugins/cli/README.md#用文件或标准输入调用动作)和[随版示例](../../skills/just-run/SKILL.md#读取文件或管道)，文件和管道均保留内外两层 `profile`，随版示例均返回 `8`。
- 首次打包缺少插件目录的直接依赖。对 image-kit、video-kit、audio-kit、plot-kit 的实际目录执行 `global-jr install --project ./plugins/<项目> --frozen-lockfile`。复核时沙箱的 pnpm 存储位置与已有安装不同，安装保护阻止了重建。沿用本机原存储重跑，四处均解析到各自的 `node_modules` 下的 `yaml@2.8.2`，锁文件摘要未变。从各插件原目录执行 `global-jr pack <新路径.tgz>`，核对四份压缩包内的清单、适配器和依赖声明。
- 在仓库外的空项目用 `global-jr install --project .` 离线安装上述四个本地包。核对随包说明和使用方解析出的 `yaml`，分别挂载 image measure、audio tracks、video frames 和 plot render，管道传入 `request: nested.yaml`，均由插件拒绝并返回非零。包项目测试所需的 Windows 目录联接在沙箱中被拒，改在本机隔离目录复跑通过。
- `media-tools` 与 `node workflows/native-media.ts 2` 通过，绘图用 uv 离线隔离的 Python 3.12 和 plot-kit 声明的依赖。另用 `node --input-type=module -e` 配合临时 JR_HOME 和合成数据，核对 15 个命令拒绝嵌套 `request`，对照全部 15 个命令的源码 JSON 文件和移位制品管道输出，含绘图回执重绘。
- `bun run docs` 审阅页面结构；`bun run gate`、`bun run change check changes/bind-structured-cli-inputs`、`git diff --check --ignore-submodules` 核对类型、链接、计划结构与差异。未运行全仓及跨平台测试，未替换全局 JR 或发布制品。
