# 安装与更新

首次使用先[运行 JR](#运行-jr)，无需改 PATH。要在新终端直接使用两个命令，见[全局启用与命令链接](commands.md#构建并安装-jr)。

已有 JR 时，按[安装项目](#安装项目)恢复依赖或接入工具。要部署应用或升级已有安装目录，见[目录安装与升级](directory.md)。

## 运行 jr

准备 Node.js 24.18+。下载附件时，从受信来源取得同版 `SHA256SUMS.txt`，逐项核对 SHA-256。把附件放在**项目外的新目录**，避免默认入口误用已有项目的 `jr.yaml`。

- **有安装包**：在附件目录逐条运行。最后一条应返回 `ok: true` 和本版 README 的路径 `readme`。安装后保留整个 `tools/jr/`。

  ```sh
  node ./just-run.install.mjs --dir ./tools/jr
  cd ./tools/jr
  node ./just-run.min.mjs check
  ```

- **只有单文件**：在附件目录运行 `node ./just-run.min.mjs --help` 看命令，运行 `node ./just-run.min.mjs skill` 读入门说明。Skill 内的临时插件可直接试跑；笔记项目目录随完整安装交付。
- **有源码**：按[源码运行说明](../development/guide.md#从本仓运行)备齐子模块和依赖，在仓库根运行 `bun run just-run --help`。
- **已有命令链接**：两个入口都能直接调用时，跳到[检查运行环境](#检查运行环境)。只缺一个时，先用已有的 `global-jr check` 或在项目外运行 `jr check`，进入 `entry` 所在目录。

还没有两个命令时，按[临时使用两个命令](#临时使用两个命令)设置会话函数。

直接用 Node 启动时默认是 `jr`，由环境变量 `JR_INVOKED_AS` 选择入口：

- `jr` 从**工作目录**向上找最近的 `jr.yaml`，找不到项目才用全局环境。用 `jr --help` 看当前可用命令。
- `global-jr` 始终使用全局环境（`JR_HOME/jr.yaml`，`JR_HOME` 默认为 `~/.jr`）。用 `global-jr --help` 核对管理命令，尤其是自定义过全局清单时。

选定环境后，缺少命令不会转到另一环境查找。用全局命令执行本地请求时，见[从目录找到入口](../execution/overview.md#从目录找到入口)。

### 临时使用两个命令

在含 `just-run.min.mjs` 的目录，按终端选一段粘贴。若当前会话已有同名函数或别名，先另开一个干净会话。函数会记住入口的绝对路径，切换项目后仍在新目录运行。关闭会话即撤销，无需写入启动文件。

**源码用户**在仓库根操作，把第一行中的 `just-run.min.mjs` 换成 `plugins/launcher/main.ts`。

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

1. `check` 不执行目标项目插件。成功时 JSON 中 `ok` 为 `true`；核对 `entry` 是否指向预期入口。版本不符时命令以非零状态退出，对照 `node -v` 和报错中的版本要求。
2. 第二条应列出全局命令。第三条在项目中显示项目帮助，在项目外可能与第二条相同。要验证区别，按[本机 README](../../README.md#试用笔记工具)进入 `examples/command-tree/`，试 `jr notes --help` 和 `global-jr check`。
3. 要让新终端也能找到两个命令，另见[安装命令链接](commands.md#构建并安装-jr)。

## 查阅本机文档

`global-jr check` 的 `node` 和 `required` 分别是当前 Node.js 版本和该版 JR 的要求。入口配有 README 和 Skill 文件时，`readme` 给出本机 [README](../../README.md) 的绝对路径。

- **完整安装或源码**：从 README 打开[项目清单](../projects/create.md)、[请求语法](../execution/requests.md)和[示例](../../examples/README.md)。标有“联网”的链接指向源码仓库。改写或构建示例前，连同依赖复制到自己的工作目录，保留相对路径。
- **只有单文件**：缺少 `readme` 属正常情况。要读本机 README 和配套示例，请[完整安装](#运行-jr)。
- **查工具自带资料**：用 `global-jr project info <别名>` 查 `directory`，项目依赖加 `--project .`。仅预取时，按 `install` 返回的 `projects` 找本机清单。在清单所在目录查作者随附的 README 和示例。

## 获取随版 Skill

独立文件内含构建时的 [Just Run Skill](../../skills/just-run/SKILL.md)。用 `global-jr skill` 将完整 Markdown 写到标准输出。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 安装项目

先决定把工具装给谁。以下命令都用 `global-jr`，即使在项目内也要明确指定项目：

- **当前项目**：在根目录加 `--project .`，JR 不向上查找。命令参数中的相对路径从工作目录解析。新建纯 JR 项目时，在空目录的 `jr.yaml` 写 `plugins: {}`。
- **全局环境**：省略 `--project`，管理 `JR_HOME` 下的项目。切换全局 JR 版本前，为该目录下的[具名实例](../service/instances.md)逐一[核对状态兼容性](../hosting/recovery.md#升级和回退)。

项目只有 `package.json` 时可直接用 `add`、`install`、`update`、`remove`；`use` 和项目查询需要 `jr.yaml`。

**恢复已有项目**：在项目根运行 [`global-jr install --project .`](dependencies.md#恢复已有依赖)。要保持锁不变，加 `--frozen-lockfile`。注意 `global-jr install .` 把当前目录当作[作者目录](releases.md#从作者目录安装)，会执行构建和本机发布。

**添加工具**：按来源选择一条。下面的命令都在使用方根目录运行。

- [本地源码](dependencies.md#直接使用源码和包)：`global-jr add ../tool --project .`。纯 JR 项目直接引用原目录；有 `package.json` 的目录交给 pnpm。
- [插件包](../distribution/package.md#交付可组合的插件包)或 Node 包：`global-jr add ./tool.tgz --project .` 或 `global-jr add stamp@1.2.0 --project .`。pnpm 更新包声明和锁；包有 JR 清单时同时接入工具。
- [JR 发行版](releases.md#按名称安装)：`global-jr use stamp --source local --project .` 或 `global-jr use ./feed/jr.yaml --project .`。JR 自动补齐制品，写入 `jr.yaml` 和 `jr.lock`。只想先下载时，见[预取发行版](releases.md#预取发行版)。

**核对结果**：查看返回的 `file` 是否指向使用方清单。`tools` 列出源码或包的清单路径和入口，`packages` 与 `releases` 分别报告包和 JR 发行依赖的版本变化，按本次操作返回。

```sh
global-jr project list --project .
```

若列表中的别名为 `stamp`，用 `global-jr project info stamp --project .` 核对[实际目录和入口](../plugins/query.md#读取查询结果)。全局接入时，两次查询都去掉 `--project .`。要直接输入工具名，再[部署短命令](commands.md#管理独立命令)。

**更新或移除**：按别名[更新一个依赖](releases.md#安装与选版)用 `global-jr update stamp --project .`，省略别名会更新全部依赖（含 pnpm 包）。[移除依赖](dependencies.md#移除依赖与处理失败)用 `global-jr remove stamp --project .`。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时用 `global-jr project run <依赖别名> <命令名> [参数...]`。别名取自全局清单的 `plugins`，命令名取自该依赖的公开入口。找不到指定依赖或命令时直接报错。

例如 `global-jr project run notes remove --help` 将 `--help` 交给 `notes` 的 `remove`。

## 托管动作换版

本机安装、更新和临时选版都不会替管理员切换已部署的绑定。先用 `global-jr service manage inspect` 核对实例上的 `plugins` 和 `attachments`，再按原接入方式操作：

- **配置绑定**：通过 `init.plugins` 或 `catalog` 指定的动作，由管理员用 [`register` 切换新提交的绑定](../hosting/management.md#切换新提交的绑定)。
- **动态接入**：沿用原项目、依赖别名和接入名，[重新预览并核准修订](../service/attachments.md#选择实现与换版)，再用 `attach` 启用。仅显式授权 `dev: true` 的源码实现可自动重载；依赖、资源范围、清单或规则变化需重新授权。

切换后再查实际绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../hosting/recovery.md#保存和恢复)。

## 在请求中组合管理动作

将[随版项目管理插件](../../plugins/README.md#组合随版工具动作)绑定为 `manage`。按[安装项目](#安装项目)选择 `add`、`install`、`use`、`update` 或 `remove`。接入后的[链接与 PATH](commands.md#管理独立命令)另行管理。

这五个动作必须指定目标：项目用 `project: <使用方目录>`，全局目录只能用 `global: true`，二选一。相对路径从运行请求的工作目录解析。

动作返回结构化结果。查询时沿用写入目标：

- 接入 JR 工具后，从 `add` 的 `tools` 或 `use` 的 `releases` 取别名。普通 Node 库只报告 `packages` 变动。
- 查项目用 `projectInfo.name` 传别名；查入口用 `pluginInfo` 的 `alias` 和 `name` 传别名和原入口名。列表用 `projectList`、`pluginList`。
- 查发行源时用 `source` 代替项目或全局目标，不能同时指定临时 `version`。HTTPS 源查询会联网。

### 接入后按别名查询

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
