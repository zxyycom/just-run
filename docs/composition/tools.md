# 从启动 JR 到接入和组合工具

先确认用的是哪一份 JR，再选哪个项目要用工具。下面用笔记工具试两种做法：[在当前项目接入并组合动作](#接入工具)，或[用一个请求给另一个项目接入工具](#在请求中组合管理动作)。

## 运行 JR

准备 Node.js 24.18+。按手里的文件选择入口，不必先改 PATH：

- **安装包**：按 [README 首装步骤](../../README.md#第一次运行)核验、安装并试跑。在安装目录[临时使用两个命令](../../plugins/launcher/README.md#临时使用两个命令)。已有安装目录要升级时，先看[目录安装与升级](../../plugins/delivery/docs/directory.md)。
- **只有 `just-run.min.mjs`**：用受信来源的同版 `SHA256SUMS.txt` 核对 SHA-256。将文件放在项目外的新目录，按[会话函数](../../plugins/launcher/README.md#临时使用两个命令)准备 `jr` 和 `global-jr`。
- **源码仓库**：先[准备源码环境](../development/setup.md#从本仓运行)，用 `plugins/launcher/main.ts` 作入口。
- **已有命令**：直接用 `global-jr check`，只有 `jr` 时在项目外用 `jr check`。[核对入口和版本](../../plugins/launcher/README.md#检查运行环境)，按需补齐另一个命令。

确认 `global-jr check` 返回 `ok: true`，且 `entry` 指向预期文件。要在新终端直接使用这两个命令，另按[全局启用 JR](../../plugins/install/docs/commands.md#全局启用-jr)分别创建链接。

## 查阅本机文档

从 `global-jr check` 返回的 `readme` 打开本版 [README](../../README.md)，离线查[项目清单](exports.md)、[请求语法](../../plugins/dsl/docs/requests.md)和[示例](../../examples/README.md)。标有“联网”的链接指向源码仓库。

没有 `readme` 时，先用下面的 Skill 试跑；笔记示例和随版管理动作需要[完整安装](../../README.md#第一次运行)。查工具自带的说明，用 `global-jr deps <别名> --in .` 找[阅读入口](../../plugins/manager/docs/query.md#读取查询结果)，全局工具省略 `--in .`。

### 获取随版 Skill

运行 `global-jr skill`，从标准输出取得本版 [Just Run Skill](../../skills/just-run/SKILL.md) 的完整 Markdown。单文件也可离线读取。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

## 选择操作范围

用 `jr --help` 和 `global-jr --help` 对照[项目命令和全局命令](../../plugins/launcher/README.md#确认用的是哪一份-jr)。

**全局命令也能操作本地项目**。在笔记项目里，`global-jr run count.yaml` 用笔记动作，`global-jr install` 却会管理全局依赖。

下表使用默认的 `global-jr`。`--in .` 指定当前目录，不向上找，也不改变工作目录。人在子目录时，改填使用方根目录。

| 要做什么 | 在使用方根目录执行 | 省略 `--in .` 时 |
| --- | --- | --- |
| [查依赖和入口](../../plugins/manager/docs/query.md) | `global-jr deps --in .`、`global-jr show --in .` | 查全局环境 |
| [运行依赖命令](../../plugins/manager/docs/query.md#调用直接依赖的命令) | `global-jr exec --in . --from notebook -- notes count Hello` | 在全局依赖中找 `notebook` |
| [恢复依赖](../../plugins/install/docs/dependencies.md#恢复已有依赖) | `global-jr install --in .` | 管理全局环境；`add`、`use`、`update`、`remove` 同理 |
| [看展开的清单](../../plugins/manager/docs/query.md#读取展开后的清单) | `global-jr inspect --in .` | 未指定文件时找最近的 `jr.yaml` |
| [执行或预览请求](invocation.md#从目录找到入口) | `global-jr run --in . count.yaml`，预览换成 `preview` | 用最近清单的动作；选全局动作加 `--global` |
| [查设置](../../plugins/settings/README.md#找到插件和可填字段) | `global-jr settings list --in .` | 查全局设置声明；写入层另由 `--scope` 指定 |

## 接入工具

在使用方根目录用 `global-jr deps --in .` 查直接依赖。已接入的工具可[按别名调用](../../plugins/manager/docs/query.md#调用直接依赖的命令)。要改动依赖，先核对来源和写入权限：

- 清单已声明：用 [`global-jr install --in .` 恢复](../../plugins/install/docs/dependencies.md#恢复已有依赖)。**不要写成 `global-jr install .`**，位置参数 `.` 会触发[作者目录构建和本机发布](../../plugins/install/docs/releases.md#从作者目录安装)。
- 新增依赖：源码或包用 [`add`](../../plugins/install/docs/dependencies.md#直接使用源码和包)，JR 发行版用 [`use`](../../plugins/install/docs/releases.md)。[预取发行版](../../plugins/install/docs/releases.md#预取发行版)只备好文件，未启用时从结果的 `manifests` 找本机清单。
- 已有依赖要换版：先[试用候选](../../plugins/install/docs/releases.md#临时试用)，再[按别名更新](../../plugins/install/docs/releases.md#持久切换)。`update` 省略别名会更新全部依赖，含 pnpm 包。

### 在项目中组合笔记动作

在新的工作目录里并排准备两个目录：把本版的 [`examples/command-tree/`](../../examples/command-tree/jr.yaml) 整个复制为 `command-tree/`，再建 `app/`，在 `app/jr.yaml` 写入 `plugins: {}`。只改副本。

进入 `app/`，接入笔记源码，查实际别名和动作参数：

```sh
global-jr add ../command-tree --in .
global-jr deps notebook --in .
global-jr show transform --from notebook --kind action --in .
```

确认 `add` 的 `tools[0].alias` 为 `notebook`，`deps` 的 `directory` 指向笔记副本，`show` 返回 `name: notebook.transform`。

在 `app/` 保存以下 `title.yaml`。外层动作和[回调](../../plugins/actions/docs/binding.md#回调参数)都来自笔记项目，两个名字都加上 `notebook.`：

```yaml
run:
  $notebook.transform:
    text: "  Notes  "
    via: {$notebook.upper: {}}
```

仍在 `app/` 中执行 `global-jr preview title.yaml`，确认选中 `notebook.transform`，再执行 `global-jr run title.yaml`。预览和运行都会加载模块，只用受信项目。

`transform` 去掉首尾空白，把标题交给 `upper`，首项回执的 `result` 应为 `NOTES`。还可以[换一个回调](exports.md#从另一份清单调用动作)再试。

此时 `global-jr show --in .` 仍返回 `[]`。供自己调用不必公开入口。要让下游也能用笔记命令，再[挂载命令树](commands.md#组合已有命令)。

## 调用全局工具

要在不同目录使用同一条命令，先确认获准修改全局环境。在笔记副本的上一级逐条执行：

```sh
global-jr add ./command-tree
global-jr deps notebook
global-jr notes count "Quick start"
```

从第二条核对笔记项目的实际目录。最后一条应输出 `11`。要直接输入 `notes`，另行[创建命令链接](../../plugins/install/docs/commands.md#管理独立命令)。

默认的 `global-jr` 优先匹配帮助列出的子命令，再查依赖的公开命令。**`global-jr remove stamp` 会移除依赖 `stamp`**，即使工具也导出了 `remove`。

重名时用 `global-jr deps` 查别名，`global-jr show --from <别名> --kind cli` 查原名，再用 [`exec` 点名调用](../../plugins/manager/docs/query.md#调用直接依赖的命令)。

例如，若另一个工具的别名是 `archive`，它提供 `remove`，用 `global-jr exec --from archive -- remove --help` 查看该命令的帮助。

## 在请求中组合管理动作

用完整安装提供的 `add` 和 `deps` 给另一个项目接入笔记工具。在新的工作目录里并排准备三个目录：

- `command-tree/`：复制完整的[笔记项目](../../examples/command-tree/jr.yaml)。
- `app/`：要写入的使用方，新建 `app/jr.yaml`，填入 `plugins: {}`。
- `tools/`：运行请求的项目。在 `tools/jr.yaml` 中[绑定随版管理动作为 `manage`](../../plugins/README.md#组合随版工具动作)。

进入 `tools/`，先用 `global-jr deps manage --in .` 确认 `directory` 指向本版管理动作目录，`entries` 包含 `add` 和 `deps`。

### 接入后按别名查询

让 `add` [写入指定使用方](../../plugins/manager/README.md#指定写入目标)，把[安装结果](../../plugins/install/docs/dependencies.md#核对安装结果)中的别名交给 [`deps` 查询](../../plugins/manager/README.md#在请求中查询依赖)。两步传同一个 `in`，否则可能查到另一项目。

在 `tools/jr.yaml` 的 `plugins` 下，与 `manage` 同级加入：

```yaml
connect:
  module: ./connect.mjs
  callbacks: {/add: {}, /lookup: {}}
```

将函数保存为 `tools/connect.mjs`。它用前一步的结果调用后一步，接入失败时不会继续查询：

```js
export default async function connect({ in: directory, target, add, lookup }, ctx) {
  const added = await ctx.call(add, { in: directory, target });
  const tool = added.tools?.[0];
  if (!tool) throw new Error("没有接入 JR 工具");
  return ctx.call(lookup, { in: directory, alias: tool.alias });
}
```

将请求保存为 `tools/connect.yaml`。下面两个相对路径都从运行请求的工作目录算起：

```yaml
run:
  $connect:
    in: ../app
    target: ../command-tree
    add: {$manage.add: {}}
    lookup: {$manage.deps: {}}
```

获准写入 `app/` 后，在 `tools/` 运行 `global-jr run connect.yaml`。首项回执的 `result.alias` 应为 `notebook`，`result.entries` 应含 `count` 动作。

查询失败不会撤销前一步已成功的接入，重试前先查 `global-jr deps --in ../app`。

若先[调用构建动作制包](../../plugins/build/docs/artifacts.md#在请求中选择构建目标)，把返回的包文件 `path` 传给 `add` 的 `target`。改用 `use` 启用发行版时，从 `releases` 取别名。

## 托管动作换版

本机[试用或切换版本](../../plugins/install/docs/releases.md#安装与选版)不会切换已部署的绑定。[移除依赖](../../plugins/install/docs/dependencies.md#移除依赖与处理失败)前也要核对服务是否仍需原件。

先[核对授权和目标实例](../../plugins/service/docs/operations/management.md#检查目标服务)。只查已运行的实例用 `global-jr service manage --instance studio inspect --connect-only`，把 `studio` 换成实际配置名。

- `plugins` 中按配置开放的动作：由管理员从 `catalog` 选候选，用 [`register` 切换新提交的绑定](../../plugins/service/docs/operations/management.md#切换新提交的绑定)。
- `attachments` 动态接入：沿用原清单、别名和接入名，[重新预览并核准修订](../../plugins/service/docs/operations/attachments.md#选择实现与换版)，再用 `attach`。已授权 `dev: true` 的源码重载另看[生效范围](../../plugins/service/docs/operations/attachments.md#预览并启用)。

切换后再查绑定和修订。在途任务和已登记待办沿用原绑定，保留[恢复所需的旧版文件](../../plugins/service/docs/operations/recovery.md#保存和恢复)。
