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

命令来源和操作目标分开选。例如在笔记示例目录用 `global-jr run count.yaml`，全局提供 `run`，当前项目提供[请求中的动作](../execution/overview.md#从目录找到入口)。[安装依赖](#安装项目)则要加 `--in .` 才写当前目录。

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

## 选择操作范围

以下是默认 `global-jr` 的用法。`--in DIR` 不改变工作目录，也不向上寻找别的清单。

| 要做什么 | 指定目录 | 省略目录时 |
| --- | --- | --- |
| [查直接依赖和公开入口](../plugins/query.md) | `deps --in .`、`show --in .` | 查全局环境 |
| [运行依赖的命令](../projects/commands.md#调用直接依赖的命令) | `exec --in . --from book -- notes count Hello` | 从全局直接依赖中找 `book` |
| [看展开的清单](../projects/create.md#读取展开后的清单) | `inspect --in .`，也可改传文件名 | 未传文件时从工作目录向上找最近的 `jr.yaml` |
| [执行或预览请求](../execution/overview.md#从目录找到入口) | `run --in . count.yaml`，预览换成 `preview` | 用最近清单的动作；查全局动作要显式加 `--global` |
| [管理依赖](#安装项目) | `install --in .`，`add`、`use`、`update`、`remove` 同理 | 操作全局环境 |
| [查设置](../../plugins/settings/README.md#找到插件和可填字段) | `settings list --in .` | 查全局环境的设置声明；写哪一层另由 `--scope` 指定 |

## 查阅本机文档

入口配有 README 和 Skill 文件时，`global-jr check` 的 `readme` 给出本机 [README](../../README.md) 的绝对路径。

- **完整安装或源码**：从 README 打开[项目清单](../projects/create.md)、[请求语法](../execution/requests.md)和[示例](../../examples/README.md)。标有“联网”的链接指向源码仓库。改写或构建示例前，连同依赖复制到自己的工作目录，保留相对路径。
- **只有单文件**：通常没有 `readme`。笔记项目等随附示例需要[完整安装](../../README.md#第一次运行)。
- **查工具自带资料**：用 `global-jr deps <别名>` 查 `directory`，项目依赖加 `--in .`。仅预取时按 `install` 返回的 `manifests` 找清单。到清单旁查 README 和示例。

## 获取随版 Skill

运行 `global-jr skill`，从标准输出取得本版 [Just Run Skill](../../skills/just-run/SKILL.md) 的完整 Markdown。单文件也可离线读取。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 安装项目

先决定把工具装给谁。以下命令都用 `global-jr`，即使在项目内也要明确指定项目：

- **当前项目**：在根目录加 `--in .`，JR 不向上查找。命令参数中的相对路径从工作目录解析。新建纯 JR 项目时，在空目录的 `jr.yaml` 写 `plugins: {}`。
- **全局环境**：省略 `--in`，管理 `JR_HOME` 下的项目。切换全局 JR 版本前，为该目录下的[具名实例](../service/instances.md)逐一[核对状态兼容性](../hosting/recovery.md#升级和回退)。

项目只有 `package.json` 时可直接用 `add`、`install`、`update`、`remove`；`use`、`deps`、`show` 和 `exec` 按目录查找时需要 `jr.yaml`。

**恢复已有项目**：在项目根运行 [`global-jr install --in .`](dependencies.md#恢复已有依赖)。要保持锁不变，加 `--frozen-lockfile`。注意 `global-jr install .` 把当前目录当作[作者目录](releases.md#从作者目录安装)，会执行构建和本机发布。

**添加工具**：在使用方项目根按来源选一条。

- [本地源码](dependencies.md#直接使用源码和包)：`global-jr add ../tool --in .`。纯 JR 项目直接引用原目录；有 `package.json` 的目录交给 pnpm。
- [插件包](../distribution/package.md#交付可组合的插件包)或 Node 包：`global-jr add ./tool.tgz --in .` 或 `global-jr add stamp@1.2.0 --in .`。pnpm 更新包声明和锁；包有 JR 清单时同时接入工具。
- [JR 发行版](releases.md#按名称安装)：`global-jr use stamp --source local --in .` 或 `global-jr use ./feed/jr.yaml --in .`。写入声明和锁，自动补齐制品。只下载见[预取](releases.md#预取发行版)。

**核对结果**：有 `file` 时检查它是否指向使用方清单。按[返回字段](#在请求中组合管理动作)区分源码、包和发行版。接入 JR 工具后，再查实际绑定：

```sh
global-jr deps --in .
```

若列表中的别名为 `stamp`，用 `global-jr deps stamp --in .` 核对[实际目录和入口](../plugins/query.md#读取查询结果)。全局接入时，两次查询都去掉 `--in .`。要直接输入工具名，再[部署短命令](commands.md#管理独立命令)。

**在本项目使用**：用 `global-jr exec --in . --from <别名> -- <命令名> [参数...]` [运行直接依赖的命令](../projects/commands.md#调用直接依赖的命令)。请求中写 `$别名.动作名`。这两种用法都不需要把依赖公开给下游。

**更新或移除**：按别名[更新一个依赖](releases.md#安装与选版)用 `global-jr update stamp --in .`，省略别名会更新全部依赖（含 pnpm 包）。[移除依赖](dependencies.md#移除依赖与处理失败)用 `global-jr remove stamp --in .`。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时先用 `global-jr deps` 查别名，再用 `global-jr show --from <别名> --kind cli` 查公开命令名。用 `exec` 点名调用，找不到指定依赖或命令时直接报错。

例如依赖 `notes` 提供了 `remove`，用 `global-jr exec --from notes -- remove --help` 把 `--help` 交给它。

## 托管动作换版

本机安装、更新或临时选版不切换已部署的绑定。按[管理说明](../hosting/management.md#检查目标服务)核对授权和目标实例。
只查已运行的实例用 `global-jr service manage --instance studio inspect --connect-only`，将 `studio` 换成实际配置名，按结果选择换版方式：

- **`plugins` 配置绑定**：通过 `init.plugins` 或 `catalog` 指定的动作，由管理员用 [`register` 切换新提交的绑定](../hosting/management.md#切换新提交的绑定)。
- **`attachments` 动态接入**：沿用原项目、依赖别名和接入名，[重新预览并核准修订](../service/attachments.md#选择实现与换版)，再用 `attach` 启用。仅显式授权 `dev: true` 的源码实现可自动重载；依赖、资源范围、清单或规则变化需重新授权。

切换后再查实际绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../hosting/recovery.md#保存和恢复)。

## 在请求中组合管理动作

将[随版管理动作](../../plugins/README.md#组合随版工具动作)绑定为 `manage`。以下示例的 `.` 指运行请求时的工作目录，不是请求文件的目录。动作直接返回业务值，`global-jr run` 把它放在回执的 `result` 中。参数不合法或操作失败时抛错。

### 指定写入目标

`install`、`add`、`use`、`update`、`remove` 必须显式指定目标：`in: <使用方目录>` 或 `global: true`，二选一。

不能用 `global: false` 代替目录，也不能让 `in` 指向全局目录。未获全局写入授权时不要传 `global: true`。

| 动作 | 本地输入示例 | 效果 |
| --- | --- | --- |
| `$manage.install` | `{in: ., frozenLockfile: true}` | 按已有锁恢复；`frozenLockfile` 只用于不带 `target` 的恢复 |
| `$manage.add` | `{in: ., target: ../notebook}` | 接入受信目录或包 |
| `$manage.use` | `{in: ., target: stamp, source: local}` | 启用发行依赖并写锁 |
| `$manage.update` | `{in: ., target: stamp}` | 按约束更新；`latest: true` 允许越界，省略 `target` 更新全部 |
| `$manage.remove` | `{in: ., target: stamp}` | 移除绑定，不删除原作者目录 |

返回字段按操作提供，并非每次都有全部字段：

- `file`、`lock` 是使用方清单和 JR 锁路径。`manifests`（原 `projects`）是本次准备的发行版清单路径数组，纯源码操作可为 `[]`。
- `tools` 中每项给出 `alias`、`source`、`version`、`commands`、`actions`。接入源码后从这里取别名。普通 Node 库没有 JR 入口，只看 `packages`。
- `releases` 报告 JR 发行依赖的 `alias` 和 `source`，`packages` 按包名 `name` 报告。版本看 `previousVersion` 和 `version`，新增可无前者，移除可无后者。
- 用 `$manage.install` 传 `{in: ., target: stamp, source: local}` [预取发行版](releases.md#预取发行版)时，返回 `name`、`version`、`manifests`，不建立绑定。按包别名安装和从作者目录构建另有副作用。

[短命令和 PATH](commands.md#管理独立命令)另用 `link`、`unlink`、`setup` 管理，不接受 `in`。

### 读取声明

查询时显式沿用写入目标。以下动作可放入只读槽位，用 `ctx.get` 取结果：

| 动作 | 输入示例 | 返回值 |
| --- | --- | --- |
| `$manage.deps` | `{in: ., alias: book}` | 直接依赖的来源、版本、目录和入口；省略 `alias` 返回列表 |
| `$manage.show` | `{in: ., from: book, name: count, kind: action}` | 这里是 `book.count` 的契约；省略 `name` 返回摘要列表，省略 `from` 查本层公开入口 |
| `$manage.inspect` | `{in: .}` 或 `{file: ../app/jr.yaml}` | 展开后的清单；`file` 不能与 `in` 或 `global` 并用 |

`deps` 和 `show` 可用 `source` 改查发行源，`show` 可用 `artifact` 查独立命令；这两种来源都不能和 `in`、`global` 并用。HTTPS 源会联网。`path`、`version` 及同名多项结果见[查询规则](../plugins/query.md#选择查询范围)。

### 接入后按别名查询

下例接入[笔记源码](../../examples/command-tree/jr.yaml)后按别名查询。把整个示例复制到工具项目旁的 `../notebook`，在空的 `../app` 中新建 `jr.yaml`，写入 `plugins: {}`。

在工具项目的 `plugins` 下保留 `manage`，按同级缩进加入：

```yaml
connect:
  module: ./connect.mjs
  callbacks: {/add: {}, /lookup: {}}
```

`connect.mjs` 根据前一步结果调用后一步；任何未处理的错误都会停止后续调用：

```js
export default async function connect({ in: directory, target, add, lookup }, ctx) {
  const added = await ctx.call(add, { in: directory, target });
  const tool = added.tools?.[0];
  if (!tool) throw new Error("没有接入 JR 工具");
  return ctx.call(lookup, { in: directory, alias: tool.alias });
}
```

将以下请求保存为 `connect.yaml`，在工具项目中运行 `global-jr run connect.yaml`。核对回执中的 `result.alias` 为 `notebook`，`result.entries` 含 `count` 动作：

```yaml
run:
  $connect:
    in: ../app
    target: ../notebook
    add: {$manage.add: {}}
    lookup: {$manage.deps: {}}
```

要在流程中先制包，按[回调参数](../plugins/binding.md#回调参数)调用[构建动作](../distribution/build.md#在请求中选择构建目标)，把返回的 `path` 传给 `add` 的 `target`。
