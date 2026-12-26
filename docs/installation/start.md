# 安装与更新

首次使用先[运行 JR](#运行-jr)，无需改 PATH。要在新终端直接使用两个命令，见[全局启用与命令链接](commands.md#构建并安装-jr)。

已有 JR 时，按[安装项目](#安装项目)恢复依赖或接入工具。要部署应用或升级已有安装目录，见[目录安装与升级](directory.md)。

## 运行 jr

按手头的入口准备 `jr` 和 `global-jr`：

- **安装包**：按 [README 首装步骤](../../README.md#第一次运行)核验附件、安装并试跑。留在安装目录，按下节[定义会话函数](#临时使用两个命令)。
- **只有 `just-run.min.mjs`**：准备 Node.js 24.18+，用受信来源的同版 `SHA256SUMS.txt` 核对 SHA-256。在项目外的新目录放入文件，按下节定义函数，再按 `global-jr skill` 的示例试跑。
- **源码仓库**：按[开发指南](../development/guide.md#从本仓运行)准备依赖和源码入口。
- **已有命令链接**：两个入口都可用时，直接[检查运行环境](#检查运行环境)。只有 `global-jr` 时用 `global-jr check`；只有 `jr` 时在项目外用 `jr check`。到 `entry` 所在目录定义缺少的函数。

同一文件可启动两个入口。直接用 Node 运行时，`JR_INVOKED_AS` 未设置则默认选 `jr`：

- **`jr`** 从工作目录向上找最近的 `jr.yaml`。找到项目就只用它的命令，缺命令也不回退。找不到项目才用全局环境。
- **`global-jr`** 跳过当前项目，使用全局命令。全局清单在 `JR_HOME/jr.yaml`，`JR_HOME` 默认为 `~/.jr`。

命令来源和操作目标分开选。例如在笔记示例目录用 `global-jr run count.yaml`，全局提供 `run`，当前项目提供[请求中的动作](../execution/overview.md#从目录找到入口)。[安装依赖](#安装项目)则要加 `--project .` 才写当前项目。

### 临时使用两个命令

在含 `just-run.min.mjs` 的目录按终端选一段粘贴。源码入口按[开发指南](../development/guide.md#从本仓运行)替换第一行的文件名。若已有同名函数或别名，另开干净会话。函数记住入口的绝对路径，切换项目后仍以新目录为工作目录。关闭会话即撤销。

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

PowerShell 函数可转发[管道中的文本输入](../../plugins/cli/inputs.md#用文件或标准输入调用动作)；传字面量 `--` 时写成 `'--'`。

## 检查运行环境

在同一会话中执行：

```sh
global-jr check
global-jr --help
jr --help
```

`check` 成功时 JSON 中 `ok` 为 `true`。核对 `entry` 是否指向预期文件、`node` 是否满足 `required`。版本不符时命令以非零状态退出，对照 `node -v` 和报错中的要求。自检不验证业务插件。

后两条分别列出全局和当前环境的命令。在项目外两者可能相同。要验证区别，在[笔记示例](../../README.md#试用笔记工具)目录重跑这两条命令。自定义过全局命令树时，以 `global-jr --help` 为准。

## 查阅本机文档

入口配有 README 和 Skill 文件时，`global-jr check` 的 `readme` 给出本机 [README](../../README.md) 的绝对路径。

- **完整安装或源码**：从 README 打开[项目清单](../projects/create.md)、[请求语法](../execution/requests.md)和[示例](../../examples/README.md)。标有“联网”的链接指向源码仓库。改写或构建示例前，连同依赖复制到自己的工作目录，保留相对路径。
- **只有单文件**：通常没有 `readme`。笔记项目等随附示例需要[完整安装](../../README.md#第一次运行)。
- **查工具自带资料**：用 `global-jr project info <别名>` 查 `directory`，项目依赖加 `--project .`。仅预取时按 `install` 返回的 `projects` 找清单。到清单旁查 README 和示例。

## 获取随版 Skill

运行 `global-jr skill`，从标准输出取得本版 [Just Run Skill](../../skills/just-run/SKILL.md) 的完整 Markdown。单文件也可离线读取。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 安装项目

先决定把工具装给谁。以下命令都用 `global-jr`，即使在项目内也要明确指定项目：

- **当前项目**：在根目录加 `--project .`，JR 不向上查找。命令参数中的相对路径从工作目录解析。新建纯 JR 项目时，在空目录的 `jr.yaml` 写 `plugins: {}`。
- **全局环境**：省略 `--project`，管理 `JR_HOME` 下的项目。切换全局 JR 版本前，为该目录下的[具名实例](../service/instances.md)逐一[核对状态兼容性](../hosting/recovery.md#升级和回退)。

项目只有 `package.json` 时可直接用 `add`、`install`、`update`、`remove`；`use` 和项目查询需要 `jr.yaml`。

**恢复已有项目**：在项目根运行 [`global-jr install --project .`](dependencies.md#恢复已有依赖)。要保持锁不变，加 `--frozen-lockfile`。注意 `global-jr install .` 把当前目录当作[作者目录](releases.md#从作者目录安装)，会执行构建和本机发布。

**添加工具**：在使用方项目根按来源选一条。

- [本地源码](dependencies.md#直接使用源码和包)：`global-jr add ../tool --project .`。纯 JR 项目直接引用原目录；有 `package.json` 的目录交给 pnpm。
- [插件包](../distribution/package.md#交付可组合的插件包)或 Node 包：`global-jr add ./tool.tgz --project .` 或 `global-jr add stamp@1.2.0 --project .`。pnpm 更新包声明和锁；包有 JR 清单时同时接入工具。
- [JR 发行版](releases.md#按名称安装)：`global-jr use stamp --source local --project .` 或 `global-jr use ./feed/jr.yaml --project .`。写入声明和锁，自动补齐制品。只下载见[预取](releases.md#预取发行版)。

**核对结果**：检查返回的 `file` 是否指向使用方清单。`tools` 列出接入的清单和入口，`packages`、`releases` 分别报告包和 JR 发行依赖的版本变化。

```sh
global-jr project list --project .
```

若列表中的别名为 `stamp`，用 `global-jr project info stamp --project .` 核对[实际目录和入口](../plugins/query.md#读取查询结果)。全局接入时，两次查询都去掉 `--project .`。要直接输入工具名，再[部署短命令](commands.md#管理独立命令)。

**在本项目使用**：用 `global-jr project run --project . <别名> <命令名> [参数...]` [运行直接依赖的命令](../projects/commands.md#调用直接依赖的命令)。请求中写 `$别名.动作名`。这两种用法都不需要把依赖公开给下游。

**更新或移除**：按别名[更新一个依赖](releases.md#安装与选版)用 `global-jr update stamp --project .`，省略别名会更新全部依赖（含 pnpm 包）。[移除依赖](dependencies.md#移除依赖与处理失败)用 `global-jr remove stamp --project .`。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时用 `global-jr project run <依赖别名> <命令名> [参数...]`。别名取自全局清单的 `plugins`，命令名取自该依赖的公开入口。找不到指定依赖或命令时直接报错。

例如 `global-jr project run notes remove --help` 将 `--help` 交给 `notes` 的 `remove`。

## 托管动作换版

本机安装、更新或临时选版不切换已部署的绑定。按[管理说明](../hosting/management.md#检查目标服务)核对授权和目标实例。
只查已运行的实例用 `global-jr service manage --instance studio inspect --connect-only`，将 `studio` 换成实际配置名，按结果选择换版方式：

- **`plugins` 配置绑定**：通过 `init.plugins` 或 `catalog` 指定的动作，由管理员用 [`register` 切换新提交的绑定](../hosting/management.md#切换新提交的绑定)。
- **`attachments` 动态接入**：沿用原项目、依赖别名和接入名，[重新预览并核准修订](../service/attachments.md#选择实现与换版)，再用 `attach` 启用。仅显式授权 `dev: true` 的源码实现可自动重载；依赖、资源范围、清单或规则变化需重新授权。

切换后再查实际绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../hosting/recovery.md#保存和恢复)。

## 在请求中组合管理动作

将[随版项目管理插件](../../plugins/README.md#组合随版工具动作)绑定为 `manage`。按[安装项目](#安装项目)选择 `add`、`install`、`use`、`update` 或 `remove`。接入后的[链接与 PATH](commands.md#管理独立命令)另行管理。

这五个动作必须指定目标：项目用 `project: <使用方目录>`，全局目录只能用 `global: true`，二选一。相对路径从运行请求的工作目录解析。

动作返回结构化结果。查询时沿用写入目标：

- 接入 JR 工具后，从 `add` 的 `tools` 或 `use` 的 `releases` 取别名。普通 Node 库只报告 `packages` 变动。
- 查项目用 `projectInfo.name` 传别名；查入口用 `pluginInfo` 的 `alias` 和 `name` 传别名和原入口名。列表用 `projectList`、`pluginList`。
- 查发行源时用 `source` 代替项目或全局目标，不能同时指定临时 `version`。HTTPS 源查询会联网。

### 接入后按别名查询

下例接入[笔记源码](../../examples/command-tree/jr.yaml)后按别名查询。把整个示例复制到工具项目旁的 `../notebook`，在空的 `../app` 中新建 `jr.yaml`，写入 `plugins: {}`。

在工具项目的 `plugins` 下保留 `manage`，按同级缩进加入：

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
