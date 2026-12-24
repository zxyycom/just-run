# 恢复依赖与接入源码或包

在[使用方](start.md#安装项目)根目录执行。以下命令用 `--project .` 指定当前目录；省略时管理全局环境。需要的是 JR 发行清单或源中的项目时，见[预取与选版](releases.md)。

## 恢复已有依赖

已有项目第一次运行或找不到依赖时，先在根目录执行：

```sh
global-jr install --project .
```

无目标的 `install` 无需先解析项目命令树。它复用与声明匹配的锁，必要时补锁。有 `package.json` 就会调用 [pnpm](#pnpm-与工作区)，即使没有 `package` 绑定。查询和执行命令不会隐式安装。

要复现已有版本，改用 `global-jr install --project . --frozen-lockfile`。该选项只用于无目标的 `install`，要求声明与锁匹配；缺锁或不匹配时先核对版本和来源。它允许下载和写入模块，保持锁不变。

| 依赖来源 | 恢复时准备 |
| --- | --- |
| pnpm | `pnpm-lock.yaml` 和可用的包来源；本地包要保留原压缩包或目录 |
| JR 发行版 | 使用方的 `jr.lock` 和[锁定的来源与制品](releases.md#按锁恢复) |
| 纯源码引用 | 保留引用的本地清单和源码，不要求发行锁；冻结锁也不会冻结目录内容 |

**要安装单个包时**，先看 `jr.yaml` 的 `plugins.lib`。若为 `{package: ...}`，`global-jr install lib --project .` 由 pnpm 安装，可能改动包声明、锁和实际版本。若为 JR 发行依赖或未绑定的名称，则[预取发行版](releases.md#预取发行版)。首次添加包用 `add`。

## 直接使用源码和包

`add` 不代装作者的开发依赖。有依赖时先在受信的作者目录运行 `global-jr install --project .`。再用 `global-jr add .` 接入全局环境，或在使用方运行 `global-jr add ../tool --project .`。保留原目录，修改实现后重新调用即可。

**指定本地子目录**：写 `./tool`。裸名 `tool` 会按包名交给 pnpm，可能访问包源。

- 工具目录只有 `jr.yaml`、没有 `package.json` 时，直接[引用本地清单](../projects/create.md#本地项目)，无需 pnpm。
- Node 目录、包名和本地 `.tgz` 或 `.tar.gz` 由 pnpm 管理。接入压缩包还需系统 tar。包根有 `jr.yaml` 时，`add` 在使用方建立 [`package` 绑定](../projects/create.md#包依赖与默认动作)，沿用已声明的别名，否则取包名末段（如 `@team/stamp` 取 `stamp`）。没有 JR 清单的普通库只添加为 Node 依赖。

例：在空白使用方（`jr.yaml` 只写 `plugins: {}`）旁放一份[笔记项目](../../examples/command-tree/jr.yaml)副本 `command-tree/`。在使用方运行：

```sh
global-jr add ../command-tree --project .
global-jr project info notebook --project .
jr notebook.notes count "Quick start"
```

`notebook` 是依赖别名，`notes` 是命令名，结果为 `11`。这里没有声明 `exports`，所以按别名公开。已有 `exports` 的项目可[自行挂载并改名](../projects/commands.md#组合已有命令)。只想试装候选包，也用独立的使用方目录，见[源码与包对照](../../examples/plugin-package.md#从源码联调到插件包)。

## pnpm 与工作区

完整 JR 随附可独立安装的 Node 包，例如 [Settings](../../plugins/settings/README.md#从-node-调用)。首次安装具名项目或接入本地插件包时，如果它直接声明了随版包的精确版本，JR 会为匹配的版本准备 `.jr-bundled/<摘要>.tgz`，并在 `pnpm-workspace.yaml` 中将来源映射限定到声明依赖的包。已有来源或已锁定版本优先。

换机恢复时保留这些文件、原本地插件包和 `pnpm-lock.yaml`，其他依赖照常由 pnpm 取得。单独复制 JR 命令入口不含随版包。

在 PATH 中提供 **pnpm 11.9.0**。Windows 下 JR 直接找 `pnpm.exe` 或 PATH 目录里的 `node_modules/pnpm/bin/pnpm.mjs`，不通过 `.ps1` 或 `.cmd`。JR 不自动安装或切换管理器。

工作区用 `pnpm-workspace.yaml` 声明成员，使用根目录的共享锁和默认隔离式 `node_modules`。例如在根目录运行 `global-jr install --project ./apps/a` 只恢复成员 A，不给相邻成员补装依赖；共享锁和存储可能变化。遇到管理器声明、成员范围、锁文件或目录重定向冲突，先核对报错中的路径，不要删锁重试。

JR 调用 pnpm 时禁用生命周期脚本和自定义 pnpmfile 钩子。包名可能访问配置的包源，先核对私有包来源；`--source` 只选择 JR 发行源。预览会加载模块，构建也可能执行作者代码，只操作受信项目。

## 移除依赖与处理失败

按使用方别名执行 `global-jr remove stamp --project .`。先核对仍引用该别名的命令和请求。不同来源占用同一别名时，先核对原绑定，再给新依赖换别名。全局移除还会撤销该工具的受管链接；只撤销链接用 [`unlink`](commands.md#管理独立命令)。移除目录引用不会删除作者源码。

**操作失败时**，JR 尝试撤回本次声明、锁和受管链接的改动；涉及 pnpm 时还会从备份恢复目标和共享的 `node_modules`。已下载的制品和包存储可能保留。不要并行编辑同一工作区的依赖；遇到并发修改或恢复失败，保留报错中的备份，复查声明、锁、实际加载版本和原命令再重试。
