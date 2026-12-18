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
| 修改 JR 本身 | 本页维护源码、自构建和验证步骤；[记录](records.md)保存取舍与依据 |

新增随版资料时，更新[资源准备动作](../scripts/resources.ts)中的页面清单和示例依赖。JR 复用根 README，可选项目各自交付说明。维护流程、工作流和决策留在源码仓库；构建时将指向这些文件的相对链接改为同一提交的联网链接，取不到 Git 修订号时标出源码路径。

资源准备还会从[服务项目](../plugins/just-run/service/jr.yaml)构建[仅含两个动作的客户端](distribution.md#随命令交付子进程入口)。修改声明或依赖后，按[排序示例](../examples/README.md#两个项目共用一次提交)只复制安装目录的客户端和示例，验证不依赖服务源码。

按[离线交付要求](records/decisions/261217-deliver-offline-usage-docs.md)，只用安装结果验证：从 `global-jr check` 的 `readme` 打开清单规范和笔记示例，核对 `--help` 的参数对象和 `--help=cli` 的命令行，运行命令和 `count.yaml`。见[首装工作流](../workflows/bootstrap.ts)。再按安装版的[联调示例](../examples/README.md#从源码联调到插件包)切换离线回调、替换依赖来源并移开作者目录，核对帮助、结果和随包资源。

### 维护随版 Skill

设计取舍、命令作用域、插件调用或请求语法变化时，检查 [Just Run Skill](../skills/just-run/SKILL.md) 是否仍能指导助手作出选择。先用已有动作完成一次任务，再只为缺少的步骤写插件。在空目录验证命令、单次与批量请求、嵌套调用和回调替换。

[skill 命令](../plugins/just-run/skill.ts)在源码中读取该文件，在[独立文件](installation.md#获取随版-skill)中读取构建时内嵌的原文。`node workflows/build.ts` 核对两轮构建后的输出与原文逐字一致。

## 维护与复跑

用 `pnpm run check` 检查类型。构建还需 Bun，`bun run build` 默认输出到 `dist/`。要使用独立目录，在仓库根运行 `node src/cli.ts build <输出目录>`。按任务选择工作流：

| 核对什么 | 从仓库根目录运行 |
| --- | --- |
| 挂载的声明是否同时控制源码和独立命令 | [`node workflows/root-manifest.ts`](../workflows/root-manifest.ts)（需要 Bun），在临时副本中更换绑定和选项名，对比两种入口的行为与帮助 |
| 跨项目挂载、环境与版本选择 | [`node workflows/mounts.ts`](../workflows/mounts.ts) · [`node workflows/environment.ts`](../workflows/environment.ts)（需要 Bun） · [`node workflows/versions.ts`](../workflows/versions.ts) |
| 模板、调用快照与进程内调度 | [`node workflows/local.ts`](../workflows/local.ts) · [`node workflows/scheduled.ts`](../workflows/scheduled.ts) |
| 清单、作用域、版本与选源 | [`node workflows/project.ts`](../workflows/project.ts) · [`node workflows/install.ts`](../workflows/install.ts) · [`node workflows/sources.ts`](../workflows/sources.ts) |
| pnpm 写入范围、冻结恢复、源码联调和短命令 | [`node workflows/pnpm.ts`](../workflows/pnpm.ts) · [`node workflows/manage-tools.ts`](../workflows/manage-tools.ts)（pnpm 11.9.0，本地包和隔离存储） |
| 直接包依赖、默认动作与交付后再挂载 | [`node workflows/package-project.ts`](../workflows/package-project.ts) · [`node workflows/plugin-package.ts`](../workflows/plugin-package.ts)（后者需 pnpm 11.9.0、Bun 和 tar） |
| 跨文件声明、原生 `$ref`、槽位和回调校验 | [`node workflows/manifest-dsl.ts`](../workflows/manifest-dsl.ts) · [`node workflows/schema-inputs.ts`](../workflows/schema-inputs.ts) |
| 命令树、文件与标准输入、单文件命令 | [`node workflows/command-tree.ts`](../workflows/command-tree.ts) · [`node workflows/structured-cli.ts`](../workflows/structured-cli.ts)（需要 Bun） |
| 项目与插件查询、制品复用、路径设置 | [`node workflows/discovery.ts`](../workflows/discovery.ts) · [`node workflows/artifact-store.ts`](../workflows/artifact-store.ts) · [`node workflows/setup.ts`](../workflows/setup.ts)（临时配置文件） |
| 安装作者项目、组合请求中的 CLI 动作 | [`node workflows/install-author.ts`](../workflows/install-author.ts) · [`node workflows/cli-plugin.ts`](../workflows/cli-plugin.ts) |
| 两轮自构建、资源、发布与首装 | [`node workflows/build.ts`](../workflows/build.ts) · [`node workflows/resources.ts`](../workflows/resources.ts) · [`node workflows/release.ts`](../workflows/release.ts) · 构建后运行 [`node workflows/bootstrap.ts <输出目录>`](../workflows/bootstrap.ts) |
| 组合运行与[独立打包](distribution.md#把固定组合打包成独立入口) | [`node workflows/composition.ts`](../workflows/composition.ts) · [`node workflows/build-composition.ts`](../workflows/build-composition.ts) |
| 回调与外部工具 | [`node workflows/declarations.ts`](../workflows/declarations.ts) · [mdpeek 对照](../examples/mdpeek/README.md) · [Decision 查询](../examples/decision/README.md) |
| Generate 安装与离线交付 | [`node workflows/generate-project.ts`](../workflows/generate-project.ts) 单独构建并安装 Generate；[托管交付](../examples/README.md#组合交付和接入工具)用 [`node workflows/delivery.ts <输出目录>`](../workflows/delivery.ts)，传入含 `just-run.min.mjs` 的构建目录。两者都需要 Bun |
| 服务回执与中断恢复 | [`node workflows/service.ts`](../workflows/service.ts) · [`node workflows/project-host.ts`](../workflows/project-host.ts)（需要 Bun） |
| 跨项目提交、同版重载与触发 | [`node workflows/service-client.ts`](../workflows/service-client.ts) · [`node workflows/host-bindings.ts`](../workflows/host-bindings.ts) · [`node workflows/host-triggers.ts`](../workflows/host-triggers.ts) |
| 托管模块及依赖副本 | [`node workflows/host-dependencies.ts`](../workflows/host-dependencies.ts) 对照可选依赖、CommonJS 与 ESM 路径解析；Windows 需允许在临时目录创建目录联接 |
| 从安装目录复用服务动作 | [`node workflows/service-delivery.ts <第二轮构建目录>`](../workflows/service-delivery.ts) 在临时目录发布、安装，核对跨项目续查、切换回调和不同轮次的采集次数 |

### 验证托管服务

`workflows/build.ts` 结束时清理临时产物。要为首装和服务交付保留第二轮构建目录，按[验证两个命令链接](#验证两个命令链接)的第一段创建 `$lab` 和 `$entry`，回到仓库根，在同一 PowerShell 会话中运行：

```powershell
node $entry build "$lab/second"
node workflows/bootstrap.ts "$lab/second"
node workflows/service-delivery.ts "$lab/second"
```

用 [`node workflows/service.ts`](../workflows/service.ts) 回环验证源码版 CLI，验证[独立文件](#独立构建-just-run)时运行 `node workflows/service.ts dist/just-run.min.mjs`。分项查看[故障停发](../workflows/faults.ts)、[恢复](../workflows/recover.ts)和[宿主保存与版本切换](../workflows/host.ts)。

**测试两版切换**：以下配置片段和步骤只对应[两版回环工作流](../workflows/project-host.ts)。在仓库根目录运行 `node workflows/project-host.ts`（需要 Bun）即可复跑。工作流自建两版[测试动作](../plugins/generate/loopback.ts)，站点和模型固定在制品中，测试清单只接受 `prompt`。这里的版本号和请求不能直接用于公开 Generate。

```yaml
init:
  limits: {submit: 1}
  plugins:
    shot: {project: ./jr.yaml, alias: media, action: generate}
catalog:
  next: {project: ./jr.yaml, alias: media, action: generate, version: 2.0.0}
```

1. **准备使用方**：让 `plugins.media` 指向发行清单，在使用方目录用与服务相同的 `JR_HOME` 执行 `global-jr install --project .`。确认 `jr.lock` 锁定 `1.0.0`，备份这份锁并保留原制品。
2. **冷启动并提交**：`init.plugins.shot` 将测试动作绑定为服务实例 `shot`。向它提交 `run: {$shot: {prompt: synthetic}}`。
3. **准备第二版**：发行清单指向 `2.0.0` 后，在使用方目录执行 `global-jr update media --project .`。用 `service manage inspect` 核对 `shot` 的 `1.0.0` 仍为 `active: true`。
4. **切换新提交**：管理员沿用原连接执行 `service manage register '{"name":"shot","alias":"next"}'`。这里的 `next` 指服务的 `catalog.next`。再查 `service manage inspect`，确认 `shot` 的 `2.0.0` 同时为 `active: true` 和 `available: true`。

[重启恢复](hosting.md#保存和恢复)按已保存的版本和摘要核对绑定。示例中，旧件缺失或同版换件时，旧版显示 `available: false`，中断的旧项为 `unconfirmed`，新版仍能接单。补齐原件再重启，工作流核对旧站 `job-1` 累计提交一次、查单两次、取件一次。

## Change 结项审查

最后验收时，对照[决策与选型调查](records.md)核对：本轮排除了哪些后续维护者可能再次采用的方案？仅凭仓库能否恢复理由和适用边界？

有长期取舍时，先查已有决策和候选，补足原有理由或记录新的判断。核对旧方向是否仍然适用，并用现行清单、文档和验证结果区分已落地的行为与待实现的方向。在验收结论中指向受影响的记录；没有新取舍时无需新增记录。
