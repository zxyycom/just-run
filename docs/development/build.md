# 构建与首装演练

[文档导航](../document-navigation.md) · [源码准备](setup.md#从本仓运行) · [离线说明验收](documentation.md#核对安装结果)

从 JR 根目录运行。`bun run gate --scope distribution` 核对[组合绑定与循环](../../tests/distribution/build-composition.test.ts)、[声明与回调](../../tests/distribution/declarations.test.ts)、[发行索引与制品路径](../../tests/distribution/release.test.ts)。实际构建需要 PATH 中的 Bun，按下表选择场景；要验收指定制品或命令链接，再保留输出目录。

| 验收目标 | 命令与观察点 |
| --- | --- |
| JR 作为项目依赖 | [准备普通 Node 项目并离线复验](#将-jr-作为普通-node-项目制包)，核对 pnpm 安装后的两个命令、`JR_HOME` 切换和业务插件 |
| 共用入口按项目选宿主 | [部署受管入口](#部署受管入口)，另备普通包，用独立管理入口确认加入和默认版 |
| 两版 JR 共用一份项目锁 | [`node tests/distribution/runtime-version.integration.ts <A.mjs> <B.mjs>`](../../tests/distribution/runtime-version.integration.ts) 传入两个单文件的绝对路径，可再依次传入两个预期版本。版本须不同且均非 `0.1.0`。两版都能查询全部要求，各自只加载兼容入口 |
| 两轮自构建 | [`node tests/distribution/build.integration.ts`](../../tests/distribution/build.integration.ts) 用首轮 CLI 再构建一次，核对两轮入口、资源、内嵌 Skill 和普通项目构建。退出时清理临时产物 |
| 资源准备 | [`node tests/distribution/resources.integration.ts`](../../tests/distribution/resources.integration.ts) 核对资源更新、路径冲突和失败后保留原输出。Windows 临时目录须能创建目录联接 |
| 发行与更新 | [`node tests/distribution/release.integration.ts`](../../tests/distribution/release.integration.ts) 查两轮本地发布、历史清单、相对依赖、外置 Schema、同版换件与失败保留旧锁 |
| 全新安装 | [`node tests/distribution/bootstrap.integration.ts dist`](../../tests/distribution/bootstrap.integration.ts) 读取**完整构建目录**，在临时目录发布和安装。把 `dist` 换成实际输出目录，核对安装版帮助、命令、动作和选版 |
| 随版工具 | [`node tests/distribution/tool-actions.integration.ts dist`](../../tests/distribution/tool-actions.integration.ts) 需要完整构建目录、pnpm 11.9.0 和 tar。在另一项目改名绑定安装版工具，核对制包、离线安装、查询、失败停止点和临时 PATH 预览；移走调用方后，短命令仍通过动作提供方运行 |
| Node 库和混合包 | [`node tests/distribution/node-library.integration.ts dist`](../../tests/distribution/node-library.integration.ts) 用完整构建目录验证纯模块打包，在离线消费项目核对导入、类型和 JR 动作。省略目录时走源码 CLI |
| 安装作者项目 | [`node tests/installation/management-author.integration.ts dist`](../../tests/installation/management-author.integration.ts) 直接调用随版管理动作，安装并启用临时作者目录，再从独立入口运行命令 |
| 临时版本 | [`node tests/distribution/artifact-version.integration.ts`](../../tests/distribution/artifact-version.integration.ts) 核对临时版本及插件包的精确依赖，需 pnpm 11.9.0 和 tar |
| 本地发行 | [`node tests/distribution/artifact-build.integration.ts`](../../tests/distribution/artifact-build.integration.ts) 核对试版发行源、作者请求分派与失败边界，需 pnpm 11.9.0 和 tar |
| JR 发行候选 | 按[本机复验候选](releasing.md#本机复验候选)生成并[验收附件](../../tests/distribution/release-assets.integration.ts)，核对从 ZIP 和离线包安装、模拟受管升级和失败后保留旧版 |
| 离线交付应用 | 按[目录安装专项](../testing/entrypoints.md#从安装到查询)准备 pnpm 缓存，用同一份完整构建验证两处安装、现场覆盖和升级 |

## 将 JR 作为普通 Node 项目制包

要让消费项目用自己的 pnpm 锁选择 JR，按下列步骤准备 `just-run` 命令包。要交付单文件或带安装器的完整目录，选[独立构建](#独立构建-just-run)。

[准备源码依赖](setup.md#从本仓运行)后，在仓库根运行，指定一个**尚不存在**的输出目录。版本默认取自 [jr.yaml](../../jr.yaml)。试版时可在目录后加精确版本，如 `bun run build:node ../jr-node 0.4.0-local.1`，只影响输出副本。

```sh
bun run build:node ../jr-node
pnpm --dir ../jr-node pack
```

1. [`build:node`](../../scripts/prepare-node-project.ts) 生成 JS、交付清单和随版资料。核对输出的 `directory`、`version` 和 `bin` 中的 `jr`、`global-jr`。运行依赖写入 `package.json`，由消费方安装。
2. `pnpm pack` 从该目录选文件生成 `.tgz`。两步都不发布。只做下方离线复验时，跳过这一步。

用原包在仓库外的独立项目中[安装并核对入口](../composition/tools.md#使用项目安装的-jr)，再按[普通包的清单路径](../composition/tools.md#绑定普通-node-包中的工具动作)试用随版动作。

### 离线复验普通包

使用未安装依赖的 `build:node` 输出目录。按[隔离要求](../testing/strategy.md#隔离与证据)准备 [pnpm 11.9.0](../../plugins/install/docs/dependencies.md#pnpm-与工作区)。
将 `pnpm_config_store_dir` 和 `pnpm_config_cache_dir` 分别指向预热的存储和元数据缓存副本，备齐生产依赖和当前平台依赖。

从仓库根运行 [`node tests/distribution/node-project.integration.ts ../jr-node`](../../tests/distribution/node-project.integration.ts)。可在目录后加构建时指定的版本，核对试版号。

脚本从目录副本制包，移开临时作者目录，在独立项目中离线生成锁并按冻结锁安装生产依赖。除自检和随版资料外，还核对：

- **命令来源**：同一安装切换 `JR_HOME`，`global-jr` 运行相应全局命令，`jr` 运行同名本地命令。
- **全局短命令**：`jr check` 和 `global-jr check` 各自报告实际启动文件；用两个入口分别建链，按[分派对照](../testing/entrypoints.md#核对全局短命令)核对实际提供方。
- **宿主要求**：本地项目要求不匹配时，拒绝执行且不初始化 SQL 模块；匹配时，挂载的命令读到插件包内的 SQL 文件。
- **工具动作**：按别名绑定安装包中的构建、管理和声明查询动作，核对各自的返回值。

## 部署受管入口

在已[准备源码依赖](setup.md#从本仓运行)的仓库根运行。用 Node.js 24.18+、Bun、pnpm 11.9.0。将 `deploy` 设为仓库、工作区与 `JR_HOME` 外**尚不存在**的受信绝对路径。先按[离线复验普通包](#离线复验普通包)准备好存储与缓存副本，也要备齐部署自身的依赖。

```bash
bun run build:managed "$deploy"
pnpm --dir "$deploy" install --ignore-workspace --prod --offline --ignore-scripts --config.ignore-pnpmfile=true --config.node-linker=isolated
"$deploy/bin/jr-admin" --help
"$deploy/bin/jr-admin" status
```

[构建脚本](../../scripts/prepare-managed.ts)生成独立的模块、`package.json` 和 `bin/{jr,global-jr,jr-admin}` 三个 Node 入口。核对输出的 `directory`、`bin` 和 `dependencies`。第二步才安装部署的运行依赖；保留生成的锁，后续按锁恢复时加 `--frozen-lockfile`。

从仓库外核对 `status` 的 `dir`，首次应无宿主。**要复跑[受管入口集成测试](../testing/entrypoints.md#核对受管入口)，此时就用这个空白部署**，脚本在副本中准备候选。原目录一旦执行过 `prepare`，即使尚未加入集合也不能再用作空白部署。

实际启用时，用[普通包制备](#将-jr-作为普通-node-项目制包)得到的 `.tgz` 和独立确认的 SHA-512 SRI，按[准备候选](../../plugins/launcher/docs/managed.md#准备候选)核对调用者的 PATH、试用并确认初始默认版。部署本身不创建 `JR_HOME/bin` 链接，也不改用户 PATH。

发布普通包或完整制品时，核对[随版资料](documentation.md#核对安装结果)包含 `plugins/launcher/docs/managed.md`。
拿到该说明不代表已部署 `jr-admin`。

## 独立构建 Just Run

要生成可直接试装的 ZIP 和离线包，见[本机复验候选](releasing.md#本机复验候选)。只需构建目录或本地发行源时，用下面的命令。

[构建脚本](../../scripts/build.ts)用 Node 调用 [`@just-run/build/author`](../../plugins/build/author.ts) 的 `authorCommand`，固定传入 JR 根清单。
从其他目录运行它仍构建 JR。`global-jr build` 则查找当前目录最近的项目。两者都优先执行目标项目显式声明的 `commands.build`。

按[源码运行说明](setup.md#从本仓运行)准备依赖，用 `bun run build` 构建到默认的 `dist/`。要保留现有输出，改用新目录。第二步只在需要本地发行源时运行：

```sh
bun run build ./jr-out
bun run just-run publish ./jr-out ./jr-feed
```

- 核对第一步返回的 `path` 与 `directory` 都指向输出目录，`entries.cli` 的两个命令[共用一个文件](../../plugins/build/docs/standalone.md#示例jr-如何共用一个文件)。第二步返回发行源的 `name`、`version` 和 `manifest`。
- 只需独立命令时，第一步生成的 `just-run.min.mjs` 可单独[运行 JR](../composition/tools.md#运行-jr)并读取内嵌 Skill。Windows 示例见[验证两个命令链接](#验证两个命令链接)。
- 需要完整发行版时，保留整个输出目录。用 `node tests/distribution/bootstrap.integration.ts ./jr-out` 对构建目录验收首装。
- [可选项目](../../plugins/README.md#可选项目)按各自说明接入。供应用嵌入的 [Node 库](../testing/runtime.md#打包和消费-node-库)单独打包。

## 准备临时制品

在 JR 根目录新开 PowerShell 7.4+ 会话，确保没有同名函数或别名遮住后续链接。下列演练共用这个会话，只在临时 `JR_HOME` 安装。遇到错误先停止，确认失败步骤后再继续。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$lab = [IO.Directory]::CreateTempSubdirectory('jr-').FullName
$env:JR_HOME = Join-Path $lab home
$env:JR_INVOKED_AS = $null
bun run build "$lab/out"
$entry = Join-Path $lab out/just-run.min.mjs
node $entry check
```

从 `check` 的 `readme` 打开笔记示例和清单说明，核对它们都在 `$lab/out` 中。

若只移出单文件，把 `$entry` 改为移出后的文件路径，仍可用 `node $entry skill` 读内嵌原文，`check` 不再给出随版 README 路径。

## 验证两个命令链接

完成[临时构建](#准备临时制品)后，先让同一文件在笔记目录中分别以 `jr` 和 `global-jr` 运行：

```powershell
Push-Location examples/command-tree
try {
  node $entry notes count "Quick start"
  $env:JR_INVOKED_AS = 'global-jr'
  node $entry show
  node $entry show --in .
} finally { Pop-Location }
```

默认入口输出 `11`。切到全局入口后，空环境返回 `[]`；加 `--in .` 应列出笔记项目的命令 `notes` 和动作 `count`。

### 在临时会话中启用和撤销链接

回到仓库根，保持全局入口，发布到新的本地目录并启用。创建链接后清除入口变量，让链接各自选择启动参数：

```powershell
bun run just-run publish "$lab/out" "$lab/jr-feed"
node $entry use "$lab/jr-feed/jr.yaml"
node $entry link jr
node $entry link global-jr
$env:JR_INVOKED_AS = $null
$env:PATH = (Join-Path $env:JR_HOME bin) + [IO.Path]::PathSeparator + $env:PATH
Get-Command jr, global-jr | Select-Object Name, Source
Push-Location examples/command-tree
try {
  jr notes count "Quick start"
  global-jr show --in .
} finally { Pop-Location }
```

先看 `Get-Command` 的两个路径是否都来自临时 `JR_HOME` 下的 `bin`。后两条命令应分别输出 `11` 和笔记项目的入口列表。

创建链接时还没修改会话 PATH，`inPath: false` 并不表示创建失败。这只验证当前会话，不能证明[持久 PATH 与新终端继承](../../plugins/install/docs/commands.md#选择路径配置)。

只需一个命令时，只创建并验证对应链接。两个链接都建好后，可以分别撤销：

1. 运行 `global-jr unlink jr`，确认 `global-jr --help` 仍可用。
2. 设 `$env:JR_INVOKED_AS = 'global-jr'` 后运行 `node $entry unlink global-jr`。

关闭会话恢复原环境，临时目录仍保留。

## 保留第二轮制品

只需完成[临时构建](#准备临时制品)，无需安装或创建链接。在同一会话的 JR 根目录用第一轮文件再构建一次：

```powershell
$env:JR_INVOKED_AS = 'global-jr'
$second = Join-Path $lab second
node $entry build $second
$env:JR_INVOKED_AS = $null
$cli = Join-Path $second just-run.min.mjs
node tests/distribution/bootstrap.integration.ts $second
```

`$second` 是完整目录，`$cli` 是其中的单文件。按[托管服务制品验证](../testing/service.md#用制品复跑)选用。关闭会话会恢复环境；保留 `$lab` 到复核结束，再清理本次创建的临时目录。
