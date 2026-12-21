# 开发与验证 Just Run

## 从本仓运行

准备 Node.js 24.18+ 和 pnpm。要复跑包管理或插件打包工作流，使用 [pnpm 11.9.0](installation.md#pnpm-与工作区)。首次获取源码时一并取回调度内核：

```sh
git clone --recurse-submodules https://github.com/zxyycom/just-run.git
cd just-run
```

已有检出或切换版本后，在仓库根运行 `git submodule update --init --recursive`。在根目录用 `pnpm install --frozen-lockfile` 恢复依赖，运行 `node src/cli.ts --help` 查看帮助。

要用源码提供 `jr` 和 `global-jr`，按[临时使用两个命令](installation.md#临时使用两个命令)设置会话函数，入口选 `./src/cli.ts`。随后从仓库根按[笔记教程](../README.md#试用笔记工具)试用命令和动作。

下文的 `node src/cli.ts …` 均从仓库根执行。

## 维护根清单

其他项目会直接仿写 JR 的 YAML。修改清单、构建请求或示例时，按[范本选择原则](records/decisions/261217-treat-jr-yaml-as-a-project-example.md)在普通项目中试用。比如，声明新命令可参考[笔记项目](../examples/command-tree/jr.yaml)；需要把原始参数交给下游时，再参考根入口的[参数转发](../plugins/cli/README.md#转交原始参数)。

[package.json](../package.json) 管理 Node 依赖和开发脚本。修改 `jr` 命令时按以下步骤核对：

1. [根清单](../jr.yaml)的 `exports.cli.jr` 和 `exports.cli.global-jr` 都引用 `$/defs/cli`。`defs.cli.commands` 合并[项目管理](../plugins/just-run/project/jr.yaml)、[构建发布](../plugins/build/jr.yaml)、[本地执行](../plugins/just-run/local/jr.yaml)和[调度服务](../plugins/just-run/service/jr.yaml)的命令。签名、帮助和动作绑定由提供命令的项目维护。
2. 在仓库根运行 `node src/cli.ts run --help` 核对本地执行项目的签名。用 `node src/cli.ts project inspect plugins/just-run/local/jr.yaml` 查看该项目的[声明](projects.md#读取展开后的清单)。命令动作接收具名字段；根转发用 `argv: true` 保留原始参数。
3. 顶层 `commands` 选择[构建](../requests/build.yaml)和[发布](../requests/publish.yaml)请求；请求用到的开发依赖在 `devPlugins` 声明。共享文件名由 `defs.runtime.file` 指定。交付前[重新构建](#独立构建-just-run)，按[安装示例](#验证两个命令链接)核对同一个文件在同一目录下的两种管理范围。

普通项目可直接按[分发命令树](distribution.md#分发命令树)构建，省去 JR 自构建的 `devPlugins`、`commands`、请求文件和 `buildRuntime`。默认构建可静态打包业务模块；声明了 [`resources.call`](distribution.md#随项目交付资源) 时会执行资源准备动作。自定义构建请求还会加载项目动作和开发依赖。

## 独立构建 Just Run

按[源码运行说明](#从本仓运行)准备依赖，另备 Bun。在仓库根运行 `node src/cli.ts build <输出目录>`。两个命令共用一个 `just-run.min.mjs`，单独复制它可运行 JR 和读取 Skill。要生成供安装用的完整发行版，保留整个输出目录，运行 `node src/cli.ts publish <输出目录> <新发行目录>`。

正式发布前用干净检出构建，确认[发行文档](#维护使用说明)引用的源码提交可访问。

源码和独立文件都默认启动 `jr`；设 `JR_INVOKED_AS=global-jr` 选择全局入口。按[临时目录示例](#验证两个命令链接)验证两个入口和各自的链接。可选项目如 [Generate](../plugins/generate/jr.yaml) 需[单独构建和安装](../plugins/generate/README.md#从源码试跑)。

### 验证两个命令链接

要验证一个文件的两个入口及安装后的链接，准备好源码依赖和 Bun，在仓库根新开 PowerShell 7.4+ 会话，避免同名函数遮住稍后创建的链接：

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
$env:JR_INVOKED_AS = $null
node src/cli.ts build "$lab/out"
$entry = Join-Path $lab out/just-run.min.mjs
Push-Location examples/command-tree
try {
  node $entry notes count "Quick start"
  $env:JR_INVOKED_AS = 'global-jr'
  node $entry plugin list
  node $entry plugin list --project .
} finally { Pop-Location }
```

默认入口在笔记项目中输出 `11`。切到全局入口后，空的全局环境返回 `[]`；加 `--project .` 应列出笔记项目的命令 `notes` 和动作 `count`。运行 `node $entry check`，打开 `readme` 指向的入口，核对笔记示例和清单说明都在 `out/` 中。

在同一会话中保持全局入口，回到仓库根发布并分别创建链接。验证前清除入口变量，让链接各自选择启动参数：

```powershell
node src/cli.ts publish "$lab/out" "$lab/jr-feed"
node $entry use "$lab/jr-feed/jr.yaml"
node $entry link jr
node $entry link global-jr
$env:JR_INVOKED_AS = $null
$env:PATH = (Join-Path $env:JR_HOME bin) + [IO.Path]::PathSeparator + $env:PATH
Push-Location examples/command-tree
try {
  jr notes count "Quick start"
  global-jr plugin list --project .
} finally { Pop-Location }
```

`use` 启用项目。两条命令应分别输出 `11` 和笔记项目的入口列表。这里先创建链接，再临时修改会话 PATH；`link` 返回 `inPath: false` 并不表示创建失败。这只验证当前会话，不证明[持久 PATH 与新终端继承](installation.md#选择路径配置)。

只需一个命令时，只创建并验证对应链接。运行 `global-jr unlink jr` 后，`global-jr --help` 仍可用。要撤销剩下的链接，设 `$env:JR_INVOKED_AS = 'global-jr'` 后运行 `node $entry unlink global-jr`。关闭会话恢复原环境，临时目录仍保留。

## 维护使用说明

先选一个真实的使用方，写清它要复用哪个动作、哪些选择会变、怎样确认结果。用公开声明和随版说明试一次；遇到缺口，先分辨是入口难找、契约含糊，还是实现确实做不到。新设计与现行用法分开记录。

按读者手里的文件选择正文位置：

| 读者要做什么 | 完整说明放在哪里 |
| --- | --- |
| 选工具、安装或运行 | [根 README](../README.md) 引导选用；[安装说明](installation.md)和[插件查询](../plugins/README.md)从已有入口出发 |
| 开发自己的项目 | [清单](projects.md)、[请求语法](request-syntax.md)、[动作契约](plugins.md)和[构建发布](distribution.md)维护通用规则；插件自己的用法随项目维护 |
| 在程序里调用 | [Node 包](../packages/runtime/README.md)提供独立的 JS/TS 用法，包内链接只指向随包文件；[Python/Rust 客户端](clients.md)说明受信连接、协议与续查 |
| 部署和维护服务 | [实例](instances.md)管连接与身份，[接入](attachments.md)管授权与订阅，[托管](hosting.md)管批次、触发条件与恢复 |
| 修改 JR 本身 | 本页维护源码、自构建和验证步骤；[记录](records.md)保存取舍与依据 |

新增随版资料时，更新[资源准备动作](../scripts/resources.ts)中的页面清单和示例依赖。JR 复用根 README，可选项目各自交付说明。`examples` 是声明中的使用样例；样例引用的文件要单独随 `resources` 交付，按[实际制品](distribution.md#查询交付的命令和来源)的 `resourceRoot` 复核。维护流程、工作流和决策留在源码仓库；构建时将指向这些文件的相对链接改为同一提交的联网链接，取不到 Git 修订号时标出源码路径。

资源准备从[服务项目](../plugins/just-run/service/jr.yaml)单独构建 [`request` 和 `query` 客户端](distribution.md#随命令交付子进程入口)，也构建 [events](../plugins/events/jr.yaml) 和 [time](../plugins/time/jr.yaml) 动作。只复制交付目录里的项目和示例，按[跨项目续查](../examples/README.md#两个项目共用一次提交)与[监测示例](attachments.md#试跑余额提醒)核对，不依赖服务源码。

按[离线交付要求](records/decisions/261217-deliver-offline-usage-docs.md)，只用安装结果验证：从 `global-jr check` 的 `readme` 打开清单规范和笔记示例，核对 `--help` 的参数对象和 `--help=cli` 的命令行，运行命令和 `count.yaml`。见[首装工作流](../workflows/bootstrap.ts)。再按安装版的[联调示例](../examples/README.md#从源码联调到插件包)切换离线回调、替换依赖来源并移开作者目录，核对帮助、结果和随包资源。

### 维护随版 Skill

设计取舍、命令作用域、插件调用或请求语法变化时，检查 [Just Run Skill](../skills/just-run/SKILL.md) 是否仍能指导助手作出选择。先用已有动作完成一次任务，再只为缺少的步骤写插件。在空目录验证命令、单次与批量请求、嵌套调用和回调替换。

[skill 命令](../plugins/just-run/skill.ts)在源码中读取该文件，在[独立文件](installation.md#获取随版-skill)中读取构建时内嵌的原文。`node workflows/build.ts` 核对两轮构建后的输出与原文逐字一致。

## 维护与复跑

为应用提供 ESM 库时，准备 pnpm 11.9.0 和 Bun，在仓库根运行 `pnpm run pack:runtime <新输出目录>`。交付生成的 `just-run-runtime-<版本>.tgz`，其中含类型、示例和[调用说明](../packages/runtime/README.md)。CLI 发行版带说明和示例，Node 库单独打包。

用 `pnpm run check` 检查类型。构建还需 Bun，`bun run build` 默认输出到 `dist/`。要使用独立目录，在仓库根运行 `node src/cli.ts build <输出目录>`。按任务选择工作流：

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| 挂载的声明是否同时控制源码和独立命令 | [`node workflows/root-manifest.ts`](../workflows/root-manifest.ts)（需要 Bun），在临时副本中更换绑定和选项名，对比两种入口的行为与帮助 |
| 公开声明与示例 | [`node workflows/capabilities.ts`](../workflows/capabilities.ts) 只读检查随仓声明。另跑 `node workflows/capabilities.ts count transform` 检查预览、错误定位与回调；追加 `package` 验证脱离作者目录的插件包、改名挂载和独立命令（pnpm 11.9.0、Bun、tar） |
| 交付后按路径查询命令 | [`node workflows/descriptions.ts`](../workflows/descriptions.ts) 对照源码、包、移位的独立命令与安装版，核对选版、示例资源和旧制品诊断；另验能否挂载（离线 pnpm、Bun、tar） |
| 定向查找与重复调用 | [`node workflows/targeted-loading.ts`](../workflows/targeted-loading.ts) 对照查询和执行，检查重名、循环、并发首调与契约复用；[`node workflows/runtime-boundary.ts`](../workflows/runtime-boundary.ts) 验证跨项目转导和不同入口失败后的初始化次数 |
| 跨项目挂载、环境与版本选择 | [`node workflows/mounts.ts`](../workflows/mounts.ts) · [`node workflows/environment.ts`](../workflows/environment.ts)（需要 Bun） · [`node workflows/versions.ts`](../workflows/versions.ts) |
| 模板、调用快照与进程内调度 | [`node workflows/local.ts`](../workflows/local.ts) · [`node workflows/scheduled.ts`](../workflows/scheduled.ts) |
| 清单、作用域、版本与选源 | [`node workflows/project.ts`](../workflows/project.ts) · [`node workflows/install.ts`](../workflows/install.ts) · [`node workflows/sources.ts`](../workflows/sources.ts) |
| pnpm 写入范围、冻结恢复、源码联调和短命令 | [`node workflows/pnpm.ts`](../workflows/pnpm.ts) · [`node workflows/manage-tools.ts`](../workflows/manage-tools.ts)（pnpm 11.9.0，本地包和隔离存储） |
| 直接包依赖、默认动作与交付后再挂载 | [`node workflows/package-project.ts`](../workflows/package-project.ts) · [`node workflows/plugin-package.ts`](../workflows/plugin-package.ts)（后者需 pnpm 11.9.0、Bun 和 tar） |
| 跨文件声明、原生 `$ref`、槽位和回调校验 | [`node workflows/manifest-dsl.ts`](../workflows/manifest-dsl.ts) · [`node workflows/schema-inputs.ts`](../workflows/schema-inputs.ts) |
| 命令树、文件与标准输入、单文件命令 | [`node workflows/command-tree.ts`](../workflows/command-tree.ts) · [`node workflows/structured-cli.ts`](../workflows/structured-cli.ts)（需要 Bun） |
| 调用目录与附件 | [`node workflows/inputs-invocation.ts`](../workflows/inputs-invocation.ts) 查同名文件、`baseDir`、stdin 冲突、1 MiB 边界与取消清理；[`node workflows/inputs.ts`](../workflows/inputs.ts) 查摘要去重、损坏补件与中断清理 |
| 项目与插件查询、制品复用、路径设置 | [`node workflows/discovery.ts`](../workflows/discovery.ts) · [`node workflows/artifact-store.ts`](../workflows/artifact-store.ts) · [`node workflows/setup.ts`](../workflows/setup.ts)（临时配置文件） |
| 安装作者项目、组合请求中的 CLI 动作 | [`node workflows/install-author.ts`](../workflows/install-author.ts) · [`node workflows/cli-plugin.ts`](../workflows/cli-plugin.ts) |
| 两轮自构建、资源、发布与首装 | [`node workflows/build.ts`](../workflows/build.ts) · [`node workflows/resources.ts`](../workflows/resources.ts) · [`node workflows/release.ts`](../workflows/release.ts) · 构建后运行 [`node workflows/bootstrap.ts <输出目录>`](../workflows/bootstrap.ts) |
| 组合运行与[独立打包](distribution.md#把固定组合打包成独立入口) | [`node workflows/composition.ts`](../workflows/composition.ts) · [`node workflows/build-composition.ts`](../workflows/build-composition.ts) · [固定组合准入](../workflows/fixed-admission.ts) |
| 回调与外部工具 | [`node workflows/declarations.ts`](../workflows/declarations.ts) · [mdpeek 对照](../examples/mdpeek/README.md) · [Decision 查询](../examples/decision/README.md) |
| 取帧、图像计算、音频测量与重绘 | [`node workflows/media-tools.ts`](../workflows/media-tools.ts) 在临时项目用合成片段验证时点、分区与数据重用。按[各插件说明](../plugins/README.md#可选项目)准备 Python、FFmpeg、Pillow、NumPy、OpenCV 和 Matplotlib；绘图可单独指定 `PLOT_KIT_PYTHON` |
| Generate 安装与离线交付 | [`node workflows/generate-project.ts`](../workflows/generate-project.ts) 单独构建并安装 Generate；[托管交付](../examples/README.md#组合交付和接入工具)用 [`node workflows/delivery.ts <输出目录>`](../workflows/delivery.ts)，传入含 `just-run.min.mjs` 的构建目录。两者都需要 Bun |
| 独立应用复用项目动作 | [`node workflows/consumer.ts`](../workflows/consumer.ts) 从项目外运行[测试命令](../workflows/consumer-cli.ts)，对照本地组合和双进程共享额度，区分停止等待与撤销申请、并发合并与成功缓存，闲退后查原单 |
| Generate 必需额度排队 | [`node workflows/generate-queue.ts`](../workflows/generate-queue.ts) 用离线替身核对撤销、发前复核、停发与原号接续，确认受理不明不重发、外部请求为零 |
| 媒体输入与进程寿命 | [CLI 与宿主输入](../workflows/media-stdin.ts) · [排队与失联](../workflows/native-processes.ts) · [借用与闲退](../workflows/native-idle.ts) · [四类媒体的复验方法和成本对照](resources/native-process-cost.md) |

### 验证程序接口和接入

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| JS/TS 包外消费 | [`node workflows/embed-runtime.ts`](../workflows/embed-runtime.ts) 在空目录离线装包、运行随包示例和严格类型检查，核对三种环境、合成应用、取消、关闭和丢回执后续查（pnpm 11.9.0、Bun）。加 `--cost` 额外测首次和重复调用 |
| 常驻应用与数据 | [`node workflows/lifecycle.ts`](../workflows/lifecycle.ts) 核对共享、依赖回滚与关闭；[`node workflows/data-access.ts`](../workflows/data-access.ts) 对照不同提供方、修订冲突与借用 |
| 数据交接与调用成本 | [`node workflows/handoff.ts`](../workflows/handoff.ts) 对照传值、借用、增量与漏报恢复；[分开测量](#测量交接与绑定成本)外部调用、回执、编码和 Worker |
| Python/Rust 互查原单 | [`node workflows/clients.ts`](../workflows/clients.ts) 提取[文档](clients.md)中首个 `python`、`toml`、`rust` 代码块，在临时目录离线装包、编译并用回环服务互查。需 Python 3.11+、pip、venv、预装的[构建依赖](../clients/python/pyproject.toml)及支持 2024 edition 的 Rust、Cargo 和离线依赖缓存 |
| 服务回执与中断恢复 | [`node workflows/service.ts`](../workflows/service.ts) · [`node workflows/project-host.ts`](../workflows/project-host.ts)（需要 Bun） |
| 跨项目提交、同版重载与触发 | [`node workflows/service-client.ts`](../workflows/service-client.ts) · [`node workflows/host-bindings.ts`](../workflows/host-bindings.ts) · [`node workflows/host-triggers.ts`](../workflows/host-triggers.ts) |
| 空实例与接入 | [`node workflows/instances.ts`](../workflows/instances.ts) 核对启停、身份和受限上报；[`node workflows/attachments.ts`](../workflows/attachments.ts) 核对预览、授权、开发重载与退出 |
| 按需启动与安全闲退 | [`node workflows/idle.ts`](../workflows/idle.ts) 用测试时钟和临时回环实例检查保活、健康检查不续期、检查点故障、手动常驻和重启续查 |
| 接入归档与交付 | [`node workflows/attachment-archive.ts`](../workflows/attachment-archive.ts) 移开原项目，核对依赖、声明资源、缺件隔离、原批和待办恢复；[`node workflows/attachment-delivery.ts`](../workflows/attachment-delivery.ts) 在临时目录打包、发布到本地目录并安装，移开作者目录后验证两种来源的入口、规则和随包程序（离线 pnpm、Bun、tar） |
| 时间和事件 | [`node workflows/events.ts`](../workflows/events.ts) 对比进程内回调、可控时钟、服务持久订阅、受限上报与只读采样 |
| 托管模块及依赖副本 | [`node workflows/host-dependencies.ts`](../workflows/host-dependencies.ts) 对照可选依赖、CommonJS 与 ESM 路径解析 |
| 从安装目录复用服务动作 | [`node workflows/service-delivery.ts <第二轮构建目录>`](../workflows/service-delivery.ts) 在临时目录发布、安装，核对跨项目续查、切换回调和不同轮次的采集次数 |

在 Windows 上，`host-bindings`、`host-dependencies` 和 `attachment-archive` 需要在临时目录中创建目录联接。

### 核对工作量与性能

按[复杂度优先的决策](records/decisions/261219-analyze-cost-before-tuning.md)，在设计与验收时依次回答三个问题：

1. **规模由什么决定？** 写清一次准备、单次操作及最坏情况下访问的对象和保留的数据。分别增加相关输入、无关输入和长期存活对象，区分必要输出与额外扫描。
2. **实际做了多少工作？** 固定输入序列和预期结果，对照修改前后的候选检查、重试、复制字节或存活记录数。改变算法时同时核对次序、失败语义、占用和恢复结果。
3. **是否值得改变实现？** 记录运行环境、样本规模和预热方法，分开看冷启动、稳态和整条路径。按问题选择吞吐、尾延迟或内存指标，说明收益与额外维护成本。小改动可以用已有代表性样本说明边界。

### 测量交接与绑定成本

在仓库根运行 [`node workflows/handoff-cost.ts`](../workflows/handoff-cost.ts)。同一个[宽度判断函数](../examples/video-size/tools/check.mjs)分别调用本地函数、原生命令和临时回环服务。每条路径各执行 3 次，核对提供方收到的字符串数组、等于下限、低于下限和无效宽度的结果。无需视频文件或 `ffprobe`。

运行 `node workflows/handoff-cost.ts --cost` 追加以下对照。保存运行环境和输出，按各组的预热、样本数、P50、P95 和范围比较；吞吐按计时段串行换算。

| 对照 | 如何读数 |
| --- | --- |
| 回执 | 查询同一已完成批次，另计终端 JSON 再编码和解析。固定第二项排队，统计 1 次或 4 次查询加一次完整终态的 JSON 字节。`projectedStatusThenFullBytes` 是只查状态再取全量的推算，现有接口仍返回完整回执 |
| [子进程](../workflows/support/handoff-probe.mjs) | 逐行 JSON，分别跑空操作和宽度判断。每次启动与复用进程各调用 7 次；前者总耗时含启动，后者单列启动。写入、读回（含业务）、解码和验收分列，不含进程退出 |
| [编码与 Worker](../workflows/support/handoff-measure.ts) | JSON 与 `node:v8` 只测本地字节往返。单读者比较复制与转移，双读者比较两份复制与一次复制到共享缓冲。`copyBytes` 按消息语义算，`readBytes` 仍计每个读者的遍历。它们不是 JR 新增的传输协议 |

**增量读取**另看 `handoff.ts` 的完整快照读取次数和收到的变化字段数。它依赖已知的顶层替换；内存提供方写入仍准备完整快照，消费者还须核对修订，内容校验也可能遍历整表。

**绑定成本**分开核对[目录](../src/catalog.ts)、[派发](../src/host.ts)与[调用](../src/runtime.ts)。同一修订有 `A` 个可见绑定、`B` 批普通提交时，快照的绑定表和批次引用共 `O(A + B)` 项。切版或授权范围不同要另计各份修订；完整快照仍保存批次、调用和结果。

普通托管派发时，无槽根动作只需自身；声明槽位或回调的根动作保留原可见范围，供替换实参解析新目标。固定表可共享，每项按实际取用的不同绑定数 `K` 隔离插件接收者，复制 `O(K)` 项。另计槽位遍历和实参校验。

项目动态补绑只写本次调用的副本。显式重跑含槽且带查重键的根动作时，还要复制原表以绕过根键。用[宿主工作流](../workflows/host.ts)核对共享、切版和原单接续。

### 验证资源调度与保存

先按[内核工作流](../vendor/scheduler-core/workflows/README.md#组合与等待)核对换算和准入。再回到 JR 仓库根目录，分别执行 `node workflows/<名称>.ts`。用独占临时目录、合成动作和回环地址，不复用已部署的实例、状态或凭据。

核对适配边界：带 `limits` 的配置用 [`loadConfig`](../src/config.ts)，带 `schedule` 的请求用 [`expandRequest`](../src/request.ts)。旧的 `loadRegistry` 和 `expand` 分别只返回绑定和任务，遇到上述字段会拒绝。[JR 调度适配](../src/scheduler.ts)新建和恢复都用 [`host` 模式](../vendor/scheduler-core/docs/resources/state.md#初次超限模式)，由 JR 负责初次超限与旧单例外。对照 [`Dispatch` 和 `Lease`](../src/model.ts) 检查动作看到的结果，不把内核票据当成业务回执。

| 验收边界 | 工作流 |
| --- | --- |
| 项目入口与本地准入 | [entrypoints](../workflows/entrypoints.ts) 对照直绑命令、YAML、`run` 和 `openProject` 的选源、超限与嵌套取消；[entrypoints-cost](../workflows/entrypoints-cost.ts) 分开看首调和后续 100 次的环境、调度器及连接创建数 |
| 跨进程协调 | [entrypoints-service](../workflows/entrypoints-service.ts) 查默认与具名实例、拒绝、断线后查原单；[external-lease](../workflows/external-lease.ts) 查两个外部进程和托管任务争用同一池、撤销、降额与重启归还 |
| 组合与授权 | [resource-policy](../workflows/resource-policy.ts) 查映射、汇合和批内限制；[host-bindings](../workflows/host-bindings.ts) 查组合激活时的越权、溢出和换版隔离 |
| 准入和控制 | [scheduled](../workflows/scheduled.ts) 查旧通知接口和共享等待者；[quota-usage](../workflows/quota-usage.ts) 查优先级、互等、撤销与降额；[host-usage](../workflows/host-usage.ts) 从宿主管理入口查暂停、撤销和组合子批 |
| [跨批改序](hosting.md#跨批调整派发顺序) | [reorder](../workflows/reorder.ts) 用临时宿主核对初次派发、动态申请和前置放行后的执行顺序，检查并发冲突、暂停、重开和旧绑定 |
| [Generate 单卡派单](../plugins/generate/README.md#单卡派单渠道) | [generate-window](../workflows/generate-window.ts) 用模拟渠道核对补件期间的占用、开跑后补位、重开接回原申请、取件前归还额度和成败原号 |
| 兼容与接续 | [recover](../workflows/recover.ts) 对照旧零容量快照与新申请，核对重启不重置截止时间、丢失获配通知不重扣 |
| 实例与动作共池 | [instance-usage](../workflows/instance-usage.ts) 查共享、取消、关闭和未确认释放；[embed-runtime](../workflows/embed-runtime.ts) 查包外示例和类型 |
| [同批前置关系](request-syntax.md#同批前置关系) | [relations](../workflows/relations.ts) 用进程内宿主对照 `tasks` 和 `variants`，核对预览与接管校验、无人查询时的派发、失败阻断与清理、单项和整批停止、重启接续与重跑 |
| 宿主提交与恢复 | [store](../workflows/store.ts) 查关系计划变更后的快照一致性、独占、缺段、损坏和换代中断；[persistence](../workflows/persistence.ts) 查原单接续和外发次数；[persistence-cost](../workflows/persistence-cost.ts) 对照完整与增量保存 |

按[工作量优先](#核对工作量与性能)读数：争用时先对齐获配次序、次数和最终占用，再比较 `attempts` 和 `checksIncludingInitial`。内核样本的 `checks` 不含 JR 的初次派发。保存时先核对恢复内容，再分开比较稳态写入字节、含初始和关闭快照的总量、编码、保存与重开耗时。减少写入不等于省去宿主构造和比较完整快照的成本。

### 验证托管服务

`workflows/build.ts` 结束时清理临时产物。要保留第二轮构建目录，按[验证两个命令链接](#验证两个命令链接)的第一段创建 `$lab` 和 `$entry`，回到仓库根，在同一 PowerShell 会话中运行。注意 `entrypoints`、`entrypoints-service`、`idle`、`instances` 和 `attachment-delivery` 接受 **CLI 文件**，其余示例接受**完整目录**：

```powershell
node $entry build "$lab/second"
node workflows/entrypoints.ts "$lab/second/just-run.min.mjs"
node workflows/entrypoints-service.ts "$lab/second/just-run.min.mjs"
node workflows/idle.ts "$lab/second/just-run.min.mjs"
node workflows/instances.ts "$lab/second/just-run.min.mjs"
node workflows/attachment-delivery.ts "$lab/second/just-run.min.mjs"
node workflows/events.ts "$lab/second"
node workflows/clients.ts "$lab/second"
node workflows/bootstrap.ts "$lab/second"
node workflows/service-delivery.ts "$lab/second"
```

用 [`node workflows/service.ts`](../workflows/service.ts) 回环验证源码版 CLI，验证[独立文件](#独立构建-just-run)时运行 `node workflows/service.ts dist/just-run.min.mjs`。分项查看[故障停发](../workflows/faults.ts)、[恢复](../workflows/recover.ts)和[宿主保存与版本切换](../workflows/host.ts)。

**区分两条恢复路径**：

- [配置绑定](hosting.md#切换新提交的绑定)：[两版回环工作流](../workflows/project-host.ts)自建两版[测试动作](../plugins/generate/loopback.ts)。更新锁后，`shot` 仍使用 `1.0.0`；管理员按 `catalog.next` 注册后，新提交切到 `2.0.0`。重启时旧件缺失或摘要不符，旧版显示 `available: false`，中断项为 `unconfirmed`。补齐原件再重启，核对旧站 `job-1` 累计提交一次、查单两次、取件一次。
- [动态接入](hosting.md#保存和恢复)：[归档工作流](../workflows/attachment-archive.ts)移开安装目录后仍能用受信归档接续。反向核对：归档缺件或同路径变更时，即使安装目录可用，也不能加载替代实现。

## Change 结项审查

最后验收时，对照[决策与选型调查](records.md)核对：本轮排除了哪些后续维护者可能再次采用的方案？仅凭仓库能否恢复理由和适用边界？

有长期取舍时，先查已有决策和候选，补足原有理由或记录新的判断。核对旧方向是否仍然适用，并用现行清单、文档和验证结果区分已落地的行为与待实现的方向。在验收结论中指向受影响的记录；没有新取舍时无需新增记录。
