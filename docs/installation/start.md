# 安装与更新

首次使用先[运行 JR](#运行-jr)，无需改 PATH。要在新终端直接使用两个命令，见[全局启用与命令链接](../../plugins/install/commands.md#构建并安装-jr)。要将 JR 或应用装到指定目录，见[目录安装与升级](../../plugins/delivery/directory.md)。

已有 JR 时，先[选择操作范围](#选择操作范围)，再[安装项目](#安装项目)或[在请求中接入并查询工具](#在请求中组合管理动作)。

## 运行 jr

按手头的入口准备 `jr` 和 `global-jr`：

- **安装包**：按 [README 首装步骤](../../README.md#第一次运行)核验附件、安装并试跑。留在安装目录，按下节[定义会话函数](#临时使用两个命令)。
- **只有 `just-run.min.mjs`**：准备 Node.js 24.18+，用受信来源的同版 `SHA256SUMS.txt` 核对 SHA-256。在项目外的新目录放入文件，按下节定义函数，再按 `global-jr skill` 的示例试跑。
- **源码仓库**：按[源码准备](../development/setup.md#从本仓运行)准备依赖和源码入口。
- **已有命令链接**：两个入口都可用时，直接[检查运行环境](#检查运行环境)。只有 `global-jr` 时用 `global-jr check`；只有 `jr` 时在项目外用 `jr check`。到 `entry` 所在目录定义缺少的函数。

同一文件可启动两个入口。直接用 Node 运行时，`JR_INVOKED_AS` 未设置则默认选 `jr`：

- **`jr`** 从工作目录向上找最近的 `jr.yaml`。找到项目就只用它的命令，缺命令也不回退。找不到项目才用全局环境。
- **`global-jr`** 跳过当前项目，使用全局命令。全局清单在 `JR_HOME/jr.yaml`，`JR_HOME` 默认为 `~/.jr`。

命令来源和操作目标分开选。例如在笔记示例目录用 `global-jr run count.yaml`，全局提供 `run`，当前项目提供[请求中的动作](../execution/overview.md#从目录找到入口)。[安装依赖](#安装项目)则要加 `--in .` 才写当前目录。

### 临时使用两个命令

在含 `just-run.min.mjs` 的目录按终端选一段粘贴。源码入口按[源码准备](../development/setup.md#从本仓运行)替换第一行的文件名。若已有同名函数或别名，另开干净会话。函数记住入口的绝对路径，切换项目后仍以新目录为工作目录。关闭会话即撤销。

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
| [查直接依赖和公开入口](../../plugins/manager/query.md) | `deps --in .`、`show --in .` | 查全局环境 |
| [运行依赖的命令](../projects/commands.md#调用直接依赖的命令) | `exec --in . --from book -- notes count Hello` | 从全局直接依赖中找 `book` |
| [看展开的清单](../projects/create.md#读取展开后的清单) | `inspect --in .`，也可改传文件名 | 未传文件时从工作目录向上找最近的 `jr.yaml` |
| [执行或预览请求](../execution/overview.md#从目录找到入口) | `run --in . count.yaml`，预览换成 `preview` | 用最近清单的动作；查全局动作要显式加 `--global` |
| [管理依赖](#安装项目) | `install --in .`，`add`、`use`、`update`、`remove` 同理 | 操作全局环境 |
| [查设置](../../plugins/settings/README.md#找到插件和可填字段) | `settings list --in .` | 查全局环境的设置声明；写哪一层另由 `--scope` 指定 |

## 查阅本机文档

入口配有 README 和 Skill 文件时，`global-jr check` 的 `readme` 给出本机 [README](../../README.md) 的绝对路径。

- **完整安装或源码**：从 README 打开[项目清单](../projects/create.md)、[请求语法](../../plugins/dsl/requests.md)和[示例](../../examples/README.md)。标有“联网”的链接指向源码仓库。改写或构建示例前，连同依赖复制到自己的工作目录，保留相对路径。
- **只有单文件**：通常没有 `readme`。笔记项目等随附示例需要[完整安装](../../README.md#第一次运行)。
- **查工具自带资料**：用 `global-jr deps <别名>` 查[阅读入口](../../plugins/manager/query.md#读取查询结果)，项目依赖加 `--in .`。仅预取时按 `install` 返回的 `manifests` 找清单。

## 获取随版 Skill

运行 `global-jr skill`，从标准输出取得本版 [Just Run Skill](../../skills/just-run/SKILL.md) 的完整 Markdown。单文件也可离线读取。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 安装项目

在[使用方](../../plugins/install/dependencies.md#选择使用方)根目录按目的选一条。`--in .` 指定当前项目，省略它就管理全局环境。

- **已有声明**：用 [`global-jr install --in .` 恢复依赖](../../plugins/install/dependencies.md#恢复已有依赖)。注意 `global-jr install .` 会[构建并在本机发布](../../plugins/install/releases.md#从作者目录安装)。
- **本地源码或包**：用 [`global-jr add ../tool --in .` 接入工具](../../plugins/install/dependencies.md#直接使用源码和包)。有 `package.json` 的目录和包由 pnpm 管理。
- **JR 发行版**：[按名称](../../plugins/install/releases.md#按名称安装)用 `global-jr use stamp --source local --in .`，或[按清单](../../plugins/install/releases.md#指定发行清单)用 `global-jr use ./feed/jr.yaml --in .`。只下载不启用，改用[预取](../../plugins/install/releases.md#预取发行版)。

接入 JR 工具后，[核对安装结果](../../plugins/install/dependencies.md#核对安装结果)，再查实际绑定：

```sh
global-jr deps --in .
```

用查到的别名[运行依赖的命令](../projects/commands.md#调用直接依赖的命令)或[调用原动作](../../plugins/manager/query.md#查找并调用原动作)，都不需要把依赖公开给下游。全局接入时去掉 `--in .`，可按需[部署短命令](../../plugins/install/commands.md#管理独立命令)。

**更新或移除**：按别名[更新一个依赖](../../plugins/install/releases.md#持久切换)用 `global-jr update stamp --in .`，省略别名会更新全部依赖（含 pnpm 包）。[移除依赖](../../plugins/install/dependencies.md#移除依赖与处理失败)前先核对仍在引用它的命令和请求。

## 调用全局工具

`global-jr <命令名>` 优先匹配 `global-jr --help` 列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使某个工具也导出了 `remove`。

重名时先用 `global-jr deps` 查别名，再用 `global-jr show --from <别名> --kind cli` 查公开命令名。用 `exec` 点名调用，找不到指定依赖或命令时直接报错。

例如依赖 `notes` 提供了 `remove`，用 `global-jr exec --from notes -- remove --help` 把 `--help` 交给它。

## 托管动作换版

本机安装、更新或临时选版不切换已部署的绑定。按[管理说明](../../plugins/service/hosting/management.md#检查目标服务)核对授权和目标实例。
只查已运行的实例用 `global-jr service manage --instance studio inspect --connect-only`，将 `studio` 换成实际配置名，按结果选择换版方式：

- **`plugins` 配置绑定**：通过 `init.plugins` 或 `catalog` 指定的动作，由管理员用 [`register` 切换新提交的绑定](../../plugins/service/hosting/management.md#切换新提交的绑定)。
- **`attachments` 动态接入**：沿用原清单、依赖别名和接入名，[重新预览并核准修订](../../plugins/service/attachments.md#选择实现与换版)，再用 `attach` 启用。已授权 `dev: true` 的源码重载范围见[接入说明](../../plugins/service/attachments.md#预览并启用)。

切换后再查实际绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../../plugins/service/hosting/recovery.md#保存和恢复)。

## 在请求中组合管理动作

以下示例让一个工具项目给另一个项目接入[笔记源码](../../examples/command-tree/jr.yaml)，再按实际别名查询。先在工具项目的 `jr.yaml` 中将[随版管理动作](../../plugins/README.md#组合随版工具动作)绑定为 `manage`。

### 指定写入目标

在工具项目旁准备两个目录，相对路径从运行请求的工作目录解析：

- `in: ../app` 是要写入的使用方。在空的 `../app` 中新建 `jr.yaml`，写入 `plugins: {}`。
- `target: ../notebook` 是要接入的工具。将整个笔记示例目录复制为 `../notebook`。

[依赖写动作](../../plugins/manager/README.md#指定写入目标)不能省略使用方。全局写入须另获授权，用 `global: true` 替代 `in`。

### 读取声明

从 `add` 的[返回结果](../../plugins/install/dependencies.md#核对安装结果)取 `tools[0].alias`，交给 [`deps` 的 `alias`](../../plugins/manager/README.md#在请求中查询依赖)。两步用同一个 `in`，否则查到的可能是另一个项目。若改用 `use` 启用发行版，从 `releases` 取别名，`manifests` 给出本机清单路径。

### 接入后按别名查询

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

要在流程中先制包，按[回调参数](../../plugins/actions/binding.md#回调参数)调用[构建动作](../../plugins/build/artifacts.md#在请求中选择构建目标)，把返回的 `path` 传给 `add` 的 `target`。
