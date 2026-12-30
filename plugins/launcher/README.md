# 选择项目命令或全局命令

先确定**启动哪一份 JR**，再由它选择**到哪里找命令**：

- 要让同一个 `jr` 在不同项目中按锁或范围换版，用[受管入口](docs/managed.md)。已部署时先用 `jr --jr-explain` 查依据，改默认版用独立的 `jr-admin`。
- 直调[项目安装的普通包](../../docs/composition/tools.md#使用项目安装的-jr)、[源码或单文件](#临时使用两个命令)时，宿主固定。只运行一棵固定命令树可用[独立命令](../build/docs/artifacts.md#分发命令树)。

## 确认用的是哪一份 JR

用 `global-jr check` [核对全局宿主](#检查运行环境)。受管入口还要在项目里用 [`jr --jr-explain`](docs/managed.md#从项目子目录核对选版) 查项目拟用的宿主。

要比较命令列表，在受信项目中分别运行 `jr --help` 和 `global-jr --help`：

- `jr`（`nearest`）从工作目录向上找最近的 `jr.yaml`。找到项目就只查它的命令，即使没有匹配项也不回退。找不到项目才选全局环境。
- `global-jr`（`global`）直接选全局环境。全局清单是 `JR_HOME/jr.yaml`，`JR_HOME` 默认是 `~/.jr`。自定义了全局命令时，以该清单为准。

例如在[笔记项目](../../examples/command-tree/jr.yaml)目录，`jr notes count "Quick start"` 输出 `11`，`jr check` 则找不到命令。用 `global-jr check` 检查 JR 本身。

启动器不替命令选[操作对象](../../docs/composition/tools.md#选择操作范围)。仍在笔记目录运行 `global-jr run count.yaml`，全局提供 `run`，笔记项目提供动作，首项回执的 `result` 为 `11`。

## 临时使用两个命令

准备 Node.js 24.18+。若项目已安装[普通 Node 包](../../docs/composition/tools.md#使用项目安装的-jr)，直接用项目内的两个命令，跳到[检查运行环境](#检查运行环境)。

在含已核验的 `just-run.min.mjs` 的目录，按终端选一段。用[源码入口](../../docs/development/setup.md#从本仓运行)时，在仓库根把第一行的文件名换成 `plugins/launcher/main.ts`。

直接用 Node 运行该文件时，未设置 `JR_INVOKED_AS` 默认选 `jr`。以下函数记录入口的绝对路径，逐次指定调用名。切换目录后仍用同一文件，工作目录随终端变化。若有同名函数或别名，另开干净会话；关闭会话即撤销。

**Bash**：

```bash
jrEntry="$PWD/just-run.min.mjs"
jr() { JR_INVOKED_AS=jr node "$jrEntry" "$@"; }
global-jr() { JR_INVOKED_AS=global-jr node "$jrEntry" "$@"; }
```

**PowerShell 7.4+**：

```powershell
$jrEntry = (Resolve-Path ./just-run.min.mjs).Path
function jr {
  $previous = $env:JR_INVOKED_AS
  try {
    $env:JR_INVOKED_AS = $MyInvocation.MyCommand.Name
    if ($MyInvocation.ExpectingInput) { $input | node $jrEntry @args }
    else { node $jrEntry @args }
  } finally { $env:JR_INVOKED_AS = $previous }
}
${function:global-jr} = ${function:jr}
```

PowerShell 函数可转发[管道中的文本输入](../cli/docs/inputs.md#用文件或标准输入调用动作)；传字面量 `--` 时写成 `'--'`。

## 检查运行环境

在同一会话中执行。下例使用默认全局命令；若 `JR_HOME/jr.yaml` 自己定义了命令，可在临时会话中将 `JR_HOME` 指向独立的空目录再试。

```sh
global-jr check
global-jr --help
jr --help
```

`check` 返回 JSON。先看 `entry`（实际启动文件的绝对路径）和 `jr`（本次 JR 宿主版本）。只有 `jr` 命令时，在项目外运行 `jr check`。

[普通 Node 包](../../docs/composition/tools.md#使用项目安装的-jr)的两个入口分别报告各自的启动文件。在项目外用 `jr link` 或 `global-jr link` [为源码或包创建短命令](../install/docs/commands.md#管理独立命令)，新链接都用同包的 `global-jr` 分派。

要换宿主，直调目标版入口或用[受管入口的按次参数](docs/managed.md#按次指定版本和环境)。`JR_HOME` 选择全局环境，[`--version`](../install/docs/releases.md#临时试用) 临时选择发行依赖。

| 启动方式 | `jr` 的来源 | 查找随版资料的位置 |
| --- | --- | --- |
| 源码或普通 Node 包 | `just-run` 宿主根清单 `jr.yaml` 中的 `version` | 宿主清单所在目录 |
| 单文件（含完整安装中的入口） | 单文件根描述中发布方 `just-run` 的版本 | 单文件所在目录 |

`ok: true` 表示已确认 JR 版本，且当前 `node` 版本满足 `required`。业务插件的[宿主要求](../../docs/composition/manifest.md#核对-jr-宿主版本)另行核对。
自检失败时命令非零退出。宿主版本未知时按上表核对来源；Node.js 版本不符时对照 `node -v` 和报错中的要求。

只有同时找到 `README.md` 和 `skills/just-run/SKILL.md` 时才返回 `readme`。它指向本版 README，不能据此断定全部示例齐备。

后两条帮助用于对照[命令环境](#确认用的是哪一份-jr)，在项目外可能相同。要在新终端也直接输入命令名，另行[启用并创建链接](../install/docs/commands.md#全局启用-jr)。

## 在 Node 中选择启动方式

要按工作目录或全局环境选择命令，将 `@just-run/launcher` 和它的依赖按[同版源码布局](../../docs/development/setup.md#单独消费源码入口)放置，分别按锁恢复。只查入口或分派独立脚本，可直接用 [Manager](../manager/README.md#准备源码依赖)。

Launcher 用 `@just-run/local/command` 运行命令树，Local 须能解析 `@just-run/cli`。Launcher 也把 [Manager 的四个可选 peer](../manager/README.md#哪些操作还要补依赖)列为生产依赖。分包安装时，从实际导入方核对链接。

例如，要分派作者命令，在 **Manager** 源码目录运行下行，输出应指向同版 Build 的 `author.ts`。只在 Launcher 目录解析成功还不够。

```sh
node --input-type=module -e 'console.log(import.meta.resolve("@just-run/build/author"))'
```

### 试一次环境选择

切到 Launcher 源码包根，用它的 [`jr.yaml`](jr.yaml) 试分派，无需全局安装：

```sh
node --input-type=module <<'JS'
import { runEnvironment } from "@just-run/launcher";

const fallback = async () => ({ stdout: "", stderr: "没有全局命令\n", exitCode: 1 });
const result = await runEnvironment(["--help"], "nearest", fallback);
console.log(result.exitCode, (result.stdout || result.stderr).trim());
JS
```

应输出 `0 launcher：check`。把 `"nearest"` 改为 `"global"`，若 `JR_HOME` 指向空目录，就会调用示例的 `fallback`，输出 `1 没有全局命令`。

`runEnvironment(args, environment, fallback)` 返回终端结果。分派失败可能抛错，取得结果后仍要检查 `exitCode`。

结构化命令的输出在 `stdout` 和 `stderr` 中。独立脚本直接继承标准流，输出不再收集进返回值。

只有选到全局环境，且没有全局清单或其中没有自己的命令时，才调用 `fallback(args)`。只声明依赖不算自定义命令。清单指定 `defaultCli` 时运行该命令树，否则按公开命令和作者命令分派。

## 让源码和制品共用启动策略

启动源码时，从 `@just-run/launcher/source` 导入 `startSource`。用 `await startSource(file)` 指定宿主清单路径；省略时从启动器包的上级目录向上查找。

源码入口和[共用一个文件的命令](../build/docs/standalone.md#输出文件与入口选择)按 `JR_INVOKED_AS` 选择 `buildRuntime` 中的启动参数，未指定时用 `defaultCli`。改文件名不会切换入口。

按 [JR 的示例](../build/docs/standalone.md#示例jr-如何共用一个文件)将 `start` 指向 `@just-run/launcher` 的根入口。
`start(defaultCommand, options)` 读取进程参数，按 `options.environment`（`nearest` 或 `global`）分派并写出终端结果。

挂载 [`check`](jr.yaml) 时，须由能[确认版本](#检查运行环境)的 JR 入口启动，并在 `options.node` 提供有效的 Node.js 版本范围。

直接调用 `runEnvironment` 时，第四个参数可传 `{ launcherEntry, sourceManifest, launcherOptions, globalLauncherEntry }`：

- `launcherEntry` 是本次实际启动文件。自检据此和 `sourceManifest` 定位入口与资料，读取 `launcherOptions.node`。这些参数不设置 JR 宿主版本。
- `globalLauncherEntry` 是供源码或包短命令使用的全局分派入口。`startSource(file, { globalLauncherEntry })` 也接受它。
  传入 Node 可直接运行的绝对路径；复用自身时，确认该文件在 `JR_INVOKED_AS=global-jr` 下能全局分派 `exec`。

启动器不从文件名或 PATH 推断全局入口。宿主未提供时，可改用[固定了入口的管理动作](../manager/README.md#指定写入目标)，或[直接调用 Install](../install/docs/commands.md#从请求或-node-宿主管理链接)。
