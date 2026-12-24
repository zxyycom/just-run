# 安装与更新

要把 JR 或应用安装到指定目录，见[目录安装与升级](directory.md)。安装入口不要求预先安装 JR。

首次使用先[运行 JR](#运行-jr)，长期使用可[安装两个命令](commands.md#构建并安装-jr)。已有 JR 时，按[安装项目](#安装项目)选择恢复、联调、预取或换版；找工具看[插件目录](../../plugins/README.md)。

## 运行 jr

已安装两个命令时，直接用 `jr --help` 查看当前环境，用 `global-jr --help` 查看全局命令。要试用单文件，准备 Node.js 24.18+，在文件所在目录运行 `node ./just-run.min.mjs --help`。

| 入口 | 直接用 Node 运行时的 `JR_INVOKED_AS` | 使用的环境 |
| --- | --- | --- |
| `jr` | 不设置（`defaultCli: jr`）或设为 `jr` | 从工作目录向上找最近的 `jr.yaml`，没有项目才使用全局环境 |
| `global-jr` | 设为 `global-jr` | 始终使用全局环境，在项目目录内也一样 |

选定环境后，缺少命令不会转到另一个环境查找。`global-jr run` 如何选择动作，见[从目录找到入口](../execution/overview.md#从目录找到入口)。全局清单是 `JR_HOME/jr.yaml`（`JR_HOME` 默认为 `~/.jr`）。下文使用发行版默认的全局命令；若全局清单自定义了命令，先用 `global-jr --help` 核对实际入口。

### 临时使用两个命令

只有单文件时，在文件所在目录新开 PowerShell 7.4+ 会话，粘贴以下定义。若从[源码运行](../development/guide.md#从本仓运行)，则在仓库根把第一行的路径换成 `./src/cli.ts`。函数记录入口的绝对路径，切换目录后仍按当前工作目录查找项目。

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

运行 `global-jr check` [核对入口](#检查运行环境)。函数可转发[管道中的文本输入](../../plugins/cli/README.md#用文件或标准输入调用动作)；传字面量 `--` 时写成 `'--'`。关闭会话即撤销函数。要长期使用，见[构建并安装 jr](commands.md#构建并安装-jr)。

## 检查运行环境

`global-jr check` 不执行目标项目插件。成功时返回 JSON：`ok` 为 `true`，`entry` 是实际运行的入口文件，`node` 是 Node.js 版本，`required` 是该版 JR 对 Node.js 的要求。版本不符时以非零状态退出。随版 README 和 Skill 文件都在时，还会返回本机 [`readme` 路径](#查阅本机文档)。

## 查阅本机文档

运行 `global-jr check`，按手里的文件选择入口：

| 手里的文件 | 从哪里读 |
| --- | --- |
| JR 完整发行版或源码 | 打开 `readme` 指向的 [README](../../README.md)，可离线查[清单](../projects/create.md)、[请求语法](../execution/requests.md)、[插件开发](../plugins/binding.md)和[示例](../../examples/README.md) |
| 单独的 `just-run.min.mjs` | 没有 `readme` 时，可用命令帮助和[内嵌 Skill](#获取随版-skill)。完整资料需保留同版资源目录和文件 |
| 已接入的工具 | 用 `global-jr project info <别名>` 查 `directory`，项目依赖加 `--project .`。从该目录打开作者随附的 `README.md`、示例或其他资源 |
| 只下载的项目 | `install` 返回的 `projects` 列出本机清单路径，随附资料与清单放在一起 |

发行版中标有“联网”的链接指向源码仓库。要改写示例或运行构建，先将示例连同依赖复制到自己的工作目录，保留相对路径。

## 获取随版 Skill

独立文件内含构建时的 [Just Run Skill](../../skills/just-run/SKILL.md)。运行 `global-jr skill` 会把完整 Markdown 写到标准输出。在使用默认全局命令的目录也可以运行 `jr skill` 或 `node ./just-run.min.mjs skill`。在项目内使用单文件时，按[入口选择](#运行-jr)指定 `global-jr`。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 安装项目

先选**使用方**。以下 `global-jr` 命令省略 `--project` 时管理全局环境（`JR_HOME` 下的本地项目），不是当前目录。`--project .` 指定当前目录，不向上查找；作为参数传入的相对路径仍从执行命令的工作目录解析。新建纯 JR 使用方时，在空目录的 `jr.yaml` 写 `plugins: {}`。只有 `package.json` 的项目可直接用 `add`、`install`、`update`、`remove`；`use` 和项目查询需要 `jr.yaml`。

**切换全局 JR 版本前**，为该 `JR_HOME` 下的[具名实例](../service/instances.md)逐一[核对状态兼容性](../hosting/recovery.md#升级和回退)。

| 目标 | 在使用方根目录执行 | 实际影响 |
| --- | --- | --- |
| [恢复已有依赖](dependencies.md#恢复已有依赖) | `global-jr install --project .` | 按声明和匹配的锁恢复，必要时补锁。要求锁不变时加 `--frozen-lockfile` |
| [跟随作者目录联调](dependencies.md#直接使用源码和包) | `global-jr add ../tool --project .` | 引用纯 JR 清单；有 `package.json` 的目录交给 pnpm。保留源码目录 |
| 接入[插件包](../distribution/package.md#交付可组合的插件包)或 Node 包 | `global-jr add ./tool.tgz --project .` 或 `global-jr add stamp@1.2.0 --project .` | pnpm 更新包声明和锁；包有 JR 清单时同时接入工具 |
| [预取 JR 发行版](releases.md#预取发行版) | `global-jr install stamp --source local --project .` 或 `global-jr install ./feed/jr.yaml --project .` | 仅准备制品和运行依赖，保留使用方声明、锁和链接 |
| [启用 JR 发行版](releases.md#按名称安装) | `global-jr use stamp --project .` 或 `global-jr use ./feed/jr.yaml --project .` | 自动补件，写入 `jr.yaml` 和 `jr.lock` |
| [更新一个依赖](releases.md#安装与选版) | `global-jr update stamp --project .` | 按别名在约束内切换；省略别名会更新全部，含 pnpm 依赖 |
| [移除依赖](dependencies.md#移除依赖与处理失败) | `global-jr remove stamp --project .` | 移除使用方绑定及相应锁定项，保留作者目录 |

**带目标的 `install` 先看来源**。 `install lib` 命中 `plugins.lib` 的 `package` 绑定时，pnpm 可能改写包声明、锁并切换版本。`global-jr install .` 中的点是[作者目录](releases.md#从作者目录安装)，会执行构建和本机发布；要恢复当前项目，把点写在 `--project` 后面。

接入 JR 工具后，核对返回的 `file`（使用方清单）。`tools` 列出源码或包的清单路径和入口，`packages` 与 `releases` 分别报告包和 JR 发行依赖的版本变化，按本次操作返回。用 `global-jr project list --project .` 找别名，`global-jr project info <别名> --project .` [查实际目录和入口](../../plugins/README.md#读取查询结果)。全局接入时，两次查询都去掉 `--project .`。要直接输入工具名，再[部署短命令](commands.md#管理独立命令)。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时用 `global-jr project run <依赖别名> <命令名> [参数...]`。别名取自全局清单的 `plugins`，命令名取自该依赖的公开入口。例如 `global-jr project run notes remove --help` 将 `--help` 交给 `notes` 的 `remove`。找不到指定依赖或命令时直接报错。

## 托管动作换版

本机安装、更新和临时选版都不会替管理员切换已部署的绑定。先用 `global-jr service manage inspect` 核对实例上的 `plugins` 和 `attachments`，再按原接入方式操作：

- **配置绑定**：通过 `init.plugins` 或 `catalog` 指定的动作，由管理员用 [`register` 切换新提交的绑定](../hosting/management.md#切换新提交的绑定)。
- **动态接入**：沿用原项目、依赖别名和接入名，[重新预览并核准修订](../service/attachments.md#选择实现与换版)，再用 `attach` 启用。仅显式授权 `dev: true` 的源码实现可自动重载；依赖、资源范围、清单或规则变化需重新授权。

切换后再查实际绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../hosting/recovery.md#保存和恢复)。

## 在请求中组合管理动作

将[随版项目管理插件](../../plugins/README.md#组合随版工具动作)绑定为 `manage`，按[安装项目](#安装项目)选择 `add`、`install`、`use`、`update` 或 `remove`。终端命令按命令环境选择默认目标；这五个动作要求传入 `project: <使用方目录>` 或 `global: true`，二选一。全局目录只能用 `global: true` 选择。相对路径以运行请求的工作目录为准。接入后如需部署短命令，用[链接与 PATH 动作](commands.md#管理独立命令)。

动作直接返回结构化数据。通过 `add` 接入的 JR 工具从 `tools` 取别名，通过 `use` 启用的发行依赖从 `releases` 取别名；普通 Node 库只报告 `packages` 变动。查询沿用写入目标，将别名作为 `projectInfo.name`，或将别名和原入口名作为 `pluginInfo` 的 `alias` 和 `name`。用 `projectList`、`pluginList` 查列表。查发行源时用 `source` 代替项目或全局目标，也不与临时 `version` 并用；HTTPS 源查询会联网。

下例把[笔记源码](../../examples/command-tree/jr.yaml)接入使用方，再按返回的别名查询。将笔记示例复制到工具项目旁的 `../notebook`，并在空的 `../app` 中写入 `jr.yaml`（内容为 `plugins: {}`）。在工具项目清单的 `plugins` 下，除 `manage` 外再加入：

```yaml
connect:
  module: ./connect.mjs
  callbacks: {/add: {}, /info: {}}
```

`connect.mjs` 根据前一步结果调用后一步；任何未处理的错误都会停止后续调用：

```js
export default async function connect({ project, target, add, info }, ctx) {
  const added = await ctx.call(add, { project, target });
  const tool = added.tools?.[0];
  if (!tool) throw new Error("没有接入 JR 工具");
  return ctx.call(info, { project, name: tool.alias });
}
```

将以下请求保存为 `connect.yaml`，在工具项目中运行 `global-jr run connect.yaml`。核对回执中的 `result.alias` 为 `notebook`，`result.entries` 含 `count` 动作：

```yaml
run:
  $connect:
    project: ../app
    target: ../notebook
    add: {$manage.add: {}}
    info: {$manage.projectInfo: {}}
```

要在流程中先制包，按[回调参数](../plugins/binding.md#回调参数)调用[构建动作](../distribution/build.md#在请求中选择构建目标)，把返回的 `path` 传给 `add` 的 `target`。输入已知时，可将查询动作或 `inspect` 放入只读槽位，用 `ctx.get` 取结果。
