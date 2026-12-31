# 恢复依赖与接入源码或包

先看使用方的 `jr.yaml` 和 `package.json`。已声明的依赖用 [`install` 恢复](#恢复已有依赖)，新接入源码或 Node 包用 [`add`](#直接使用源码和包)。拿到 JR 发行清单或发行名时，改用 [`use`](releases.md)。

## 选择使用方

下文使用默认的 [`global-jr`](../../launcher/README.md#临时使用两个命令)。写入前核对使用方、依赖来源和[可能共用的锁及模块](#pnpm-与工作区)。

- **本地项目**：在使用方根目录加 `--in .`。指定目录时不向上找。若实际指向全局目录（包括目录链接或联接），命令非零退出，不会改按全局执行。
  命令参数中的相对路径仍从工作目录解析。新建纯 JR 项目时，在空目录的 `jr.yaml` 写 `plugins: {}`。
- **全局环境**：省略 `--in`，管理 `JR_HOME`（默认 `~/.jr`）下的项目，即使工作目录里有清单。更换该 Home 绑定的 JR 发行版前，为其[具名实例](../../service/docs/operations/instances.md)逐一[核对状态兼容性](../../service/docs/operations/recovery.md#升级和回退)。

只有 `package.json` 的项目可用 `add`、`install`、`update`、`remove`。按目录调用 `use`、`deps`、`show` 和 `exec` 需要 `jr.yaml`。请求和 Node 调用的使用方参数不同，见[选择入口](../README.md#获得写入授权后选入口)。

### 同一全局环境的写入冲突

同一台机器上，同一个 `JR_HOME` 的全局安装写入、`link` 和 `unlink` 互斥，即使操作的是不同工具。`install <包绑定别名>` 会写入，参与互斥；`install <发行版>` 只[预取](releases.md#预取发行版)，不参与。

[全局换源](releases.md#更换发行源)只在带 `--confirm` 应用时参与互斥。若预览后发生写入，确认可能过期，须按现状重新预览。

遇到冲突的操作会报“无法独占全局安装环境”并失败。等另一项操作结束，用 `global-jr deps` 重查绑定，核对 `JR_HOME/bin` 中的相关链接，仍需改动时再重试。

其他 `JR_HOME` 和普通项目的写入不受这项限制。不要并行修改同一 [pnpm 工作区](#pnpm-与工作区)的依赖。

旧版 JR 和外部编辑器可能不参与互斥，不要同时用它们修改相关文件。查询和启动命令时，读到的声明、锁和链接可能来自不同时刻。换版时若[短命令暂时找不到](commands.md#换版时找不到命令)，先等更新结束。

## 恢复已有依赖

已有项目第一次运行或查不到已声明的依赖时，在根目录执行：

```sh
global-jr install --in .
```

不要把 `--in .` 改成位置参数 `.`：`global-jr install .` 会把当前目录当作[作者目录](releases.md#从作者目录安装)，执行构建和本机发布。

不带目标的 `install` 不必先加载项目命令树。它恢复运行依赖和[开发绑定](../../../docs/composition/manifest.md#运行依赖与作者命令)。有 `package.json` 就会调用 pnpm，即使没有 `package` 绑定。查询和执行命令不会代为安装。

JR 复用匹配的发行锁，缺锁或版本不满足声明时重新选版。遇到“来源已变化”，先核对原锁和现有声明，不要直接删锁。
若要保留新的项目声明，获准后[更新该别名](releases.md#持久切换)。若要为全局别名换源，先核实并恢复原声明，再[预览换源](releases.md#更换发行源)。

**要保留原锁**，改用 `global-jr install --in . --frozen-lockfile`。仅限无目标的 `install`。仍允许下载和写入模块；缺少所需锁、锁与声明不符或 JR 锁含未声明依赖时会失败。

| 依赖来源 | 恢复时准备 |
| --- | --- |
| pnpm | `pnpm-lock.yaml` 和可用的包来源；本地包要保留原压缩包或目录 |
| JR 发行版 | 使用方的 `jr.lock` 和[锁定的来源与制品](releases.md#按锁恢复) |
| 纯源码引用 | 保留引用的本地清单和源码，不要求发行锁；冻结锁也不会冻结目录内容 |

**只装一个包**：先看 `jr.yaml` 的 `plugins.lib` 是否为 `{package: ...}`，`package.json` 是否已声明此直接依赖。
两者都有时，`global-jr install lib --in .` 交给 pnpm，可能改动包声明、锁和实际版本。

若 `lib` 是发行依赖别名或未绑定的发行名，带目标的 `install` 改为[预取发行版](releases.md#预取发行版)。即使 `package.json` 里有同名库，也不能据此把 `install lib` 当成 `add lib`。

## 直接使用源码和包

在空工作目录并排准备 `command-tree/` 和 `app/`。前者复制[笔记项目](../../../examples/command-tree/jr.yaml)整个目录，后者只放一个 `jr.yaml`，内容为 `plugins: {}`。这个例子不需要 pnpm 或全局接入。

进入 `app/`，逐条运行。用 PowerShell 会话函数时，把分隔符 `--` 写成 `'--'`：

```sh
global-jr add ../command-tree --in .
global-jr deps notebook --in .
global-jr exec --in . --from notebook -- notes count "Quick start"
```

`add` 返回的 `tools[0].alias` 应为 `notebook`，取自笔记清单的 `name`，不是目录名。
`deps notebook` 的 `directory` 指向 `command-tree/`，`entries` 中有命令 `notes`。最后一条输出 `11`。

`add` 不把入口加入使用方的公开列表。用 `global-jr show --in . --from notebook` 查原入口。无须重新导出就能[按别名调用命令](../../manager/docs/query.md#调用直接依赖的命令)。要向下游提供命令，再[挂载命令树](../../../docs/composition/commands.md#组合已有命令)。

### 换成自己的工具

`add` 不代装作者的开发依赖。有依赖时先在受信的作者目录[恢复依赖](#恢复已有依赖)。不要把使用方自身作为目标。

在使用方运行 `global-jr add ../tool --in .`。指定本地子目录写 `./tool` 或 `file:./tool`，裸名 `tool` 会按包名交给 pnpm，可能访问包源。

| `add` 的目标 | 在使用方接入什么 |
| --- | --- |
| 只有 `jr.yaml`、没有 `package.json` 的源码目录 | 直接[引用本地清单](../../../docs/composition/exports.md#从另一份清单调用动作)。已有相同路径的绑定时沿用，否则按项目名建立别名。保留原目录，修改实现后重新调用 |
| 有 `package.json` 的目录、包名或本地 `.tgz`、`.tar.gz` | 由 pnpm 添加包依赖。例如 `global-jr add ./tool.tgz --in .` 或 `global-jr add stamp@1.2.0 --in .` |

添加本地压缩包前，JR 用系统 tar 分别读取文件列表、包根的 `package.json` 和可选的 `jr.yaml`。每次读取的输出缓冲上限为 4 MiB，按解压后的输出计。
`jr.yaml` 还须满足 [JR 文档限制](../../dsl/docs/requests.md#文件格式)。

安装后的包根有 `jr.yaml` 时，`add` 在使用方建立 [`package` 绑定](../../../docs/composition/exports.md#包依赖与默认动作)，沿用已声明的别名，否则取包名末段（如 `@team/stamp` 取 `stamp`）。没有 JR 清单的普通库只添加为 Node 依赖。试装见[源码与包对照](../../../examples/plugin-package.md#从源码联调到插件包)。

要全局接入，可在作者目录运行 `global-jr add .`。之后可[调用全局工具](../../../docs/composition/tools.md#调用全局工具)或[部署短命令](commands.md#管理独立命令)。

## 核对安装结果

命令、[管理动作](../../manager/README.md#指定写入目标)和 Node 入口返回同一类操作结果。先看来源，不要假定每次都有 `tools` 或 `lock`。

| 从哪里读 | 如何核对 |
| --- | --- |
| `file`、`lock` | 存在时分别指向使用方清单和 `jr.lock`。仅有路径不能证明本次改写了文件 |
| `manifests` | 本次准备的发行版清单路径数组，纯源码操作可为 `[]`。[预取](releases.md#预取发行版)只返回 `name`、`version` 和 `manifests` |
| `tools` | 源码或含 JR 入口的包。按 `alias`、`source` 核对绑定，看 `commands`、`actions` 和清单声明的 `version`（如有） |
| `releases` | JR 发行依赖，按 `alias` 和 `source` 查来源 |
| `packages` | 按包名 `name` 查 pnpm 结果，关联 JR 绑定时还可有 `alias`。普通库没有 JR 入口 |

`releases` 和 `packages` 用 `previousVersion`、`version` 比对操作前后。新增可无前者，移除可无后者。移除源码引用时直接复查使用方清单。

接入 JR 工具后，用 `global-jr deps --in .` 查实际绑定。若别名为 `stamp`，用 `global-jr deps stamp --in .` 核对[目录和入口](../../manager/docs/query.md#读取查询结果)。包的实际版本看 `packageVersion`。
全局接入时两次查询都去掉 `--in .`。

### 清单里的哪些内容会改？

依赖引用没变时，JR 不重写 `jr.yaml`。需要更新同一来源的引用时，只调整选源字段。例如，发行名为 `studio`，使用方已按[清单地址](releases.md#指定发行清单)声明依赖：

```yaml
plugins:
  studio: {module: ./studio/jr.yaml, dev: true, extra: {images: 6}}
```

尚未写锁时，在使用方目录运行 `global-jr use ./studio/jr.yaml --in .`，`module` 会改写为 `studio/jr.yaml`。核对 `dev`、`extra` 和无关注释仍在。再次启用同一清单，沿用原声明和锁。

`extra` 是路径绑定上的使用方数据。[具名发行绑定](releases.md#在本地项目中按名称声明依赖)和 `package` 绑定只接受各自约定的字段。具名选版只调整需要变化的 `source`、`version`；包版本由 pnpm 管理。

若使用方的 [`runtime`](../../../docs/composition/manifest.md#核对-jr-宿主版本) 引用 JR 发行绑定的 `version`，即使只更新该绑定，JR 也会在写回前复查宿主要求。与当前 JR 不符时，保留原 `jr.yaml` 和 `jr.lock`。

若改动会影响其他别名或无法保留配置，按报错中的 `plugins.<别名>` 检查引用和合并来源。要单独修改一个绑定，先把它直接写在 `plugins` 下，并解除其他声明对待改字段的引用，再重试。

## pnpm 与工作区

在 PATH 中提供 **pnpm 11.9.0**。JR 不自动安装或切换管理器。
Windows 下直接找 `pnpm.exe` 或 PATH 目录里的 `node_modules/pnpm/bin/pnpm.mjs`，不通过 `.ps1` 或 `.cmd`。

工作区在 `pnpm-workspace.yaml` 声明成员，使用根目录的共享锁和默认隔离式 `node_modules`。从根目录执行 `global-jr install --in ./apps/a` 只选成员 A，但可能改变共享锁和存储。

遇到管理器声明、成员范围、锁文件或目录重定向冲突，先核对报错中的路径，保留锁文件。[pnpm 插件](../../pnpm/README.md#什么时候会写入)禁用生命周期脚本和自定义 pnpmfile 钩子。包名可能访问配置的包源，先核对私有包来源；`--source` 只选择 JR 发行源。

### 复用随版包

完整 JR 随附可独立安装的 Node 包，例如 [Settings](../../settings/docs/development.md#从-node-调用)。非冻结的 `install` 或 `add` 可为具名项目或本地插件包直接声明的随版包**精确版本**准备 `.jr-bundled/<摘要>.tgz`。

`pnpm-workspace.yaml` 中的来源映射限定到声明依赖的包。已有来源或已锁定版本优先。换机恢复时保留这些文件、原本地插件包和 `pnpm-lock.yaml`，其他依赖照常由 pnpm 取得。单独复制 JR 命令入口不含随版包。

## 移除依赖与处理失败

先核对仍使用该别名的命令、请求和服务，再按使用方别名执行 `global-jr remove stamp --in .`。不同来源占用同一别名时，先查原绑定，再给新依赖换别名。

`remove` 删除目标别名的整条绑定，包括其附加配置。移除目录引用不会删除作者源码。
移除 `package` 绑定会交给 pnpm 移除直接依赖，多个别名共用一个包时须先处理这些引用。

全局移除用 `global-jr remove stamp`，同时清理该别名的发行锁项（如有）和归属可证的命令链接。只撤一个链接，用 [`global-jr unlink <命令名>`](commands.md#管理独立命令)，保留绑定和锁。
移除后仍有同名文件，或接入时提示会接管旧命令，先[核对原绑定和链接](commands.md#重建旧链接)。

**操作失败时**，JR 尝试逆序撤回本次对声明、锁和受管链接的改动。例如全局换版失败时，先清理本次写入的新链接，再恢复改过的锁和声明，最后恢复撤下的旧链接。

涉及 pnpm 时还会尝试从备份恢复目标和共享的模块。已下载的制品和包存储可能保留。

**提示恢复未完成或进程中断时**，不要直接重试。原链接路径已被其他文件占用时，JR 不会覆盖它来恢复旧链接。

1. 停止其他写入，保留现场、原始报错和列出的备份。核对使用方目录，全局操作还要确认 `JR_HOME`。
2. 对照操作前的记录检查 `jr.yaml`、`jr.lock` 和[实际加载的版本与来源](#核对安装结果)。全局操作还要[核对链接归属](commands.md#重建旧链接)。
3. 遇到外来改动或归属不明的文件，保留原样，不要强删或覆盖。确认要保留的绑定并处理差异后，再重试仍需执行的操作。

### 核对换源记录

确认换源后，JR 在撤链前将原声明、锁、两版制品目录和受管链接原文存入 `JR_HOME/source-switches/<编号>.json`。
记录可能含私有配置，请限制读取权限。记录和制品不会自动清理，需要[切回](releases.md#确认与切回)时保留它们和源配置。

成功后 `backup` 指向该记录，`rollback` 是编号。进程被强制终止时可能没能自动恢复。缺少内容为同一编号的 `.json.done` 时，记录只供人工核对，按上面的中断步骤检查原件和现场。
