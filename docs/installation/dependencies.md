# 恢复依赖与接入源码或包

在[使用方](start.md#安装项目)根目录执行。以下命令用 `--project .` 指定当前目录；省略时管理全局环境。需要的是 JR 发行清单或源中的项目时，见[预取与选版](releases.md)。

## 恢复已有依赖

已有项目第一次运行或找不到依赖时，先在根目录执行：

```sh
global-jr install --project .
```

开发绑定写在 `plugins` 中并标记 `dev: true`；它只影响默认交付，不影响安装、锁定、调用或导出。`dev: false` 和省略标记按普通绑定处理。顶层 `devPlugins` 不再受支持，请迁移到 `plugins` 并检查 `exports`，避免隐式公开不希望暴露的入口。

无目标的 `install` 无需先解析项目命令树。它复用与声明匹配的锁，必要时补锁。有 `package.json` 就会调用 [pnpm](#pnpm-与工作区)，即使没有 `package` 绑定。查询和执行命令不会隐式安装。

要复现已有版本，改用 `global-jr install --project . --frozen-lockfile`。该选项只用于无目标的 `install`，要求声明与锁匹配；缺锁或不匹配时先核对版本和来源。它允许下载和写入模块，保持锁不变。

| 依赖来源 | 恢复时准备 |
| --- | --- |
| pnpm | `pnpm-lock.yaml` 和可用的包来源；本地包要保留原压缩包或目录 |
| JR 发行版 | 使用方的 `jr.lock` 和[锁定的来源与制品](releases.md#按锁恢复) |
| 纯源码引用 | 保留引用的本地清单和源码，不要求发行锁；冻结锁也不会冻结目录内容 |

**要安装单个包时**，先看 `jr.yaml` 的 `plugins.lib`。若为 `{package: ...}`，`global-jr install lib --project .` 由 pnpm 安装，可能改动包声明、锁和实际版本。若为 JR 发行依赖或未绑定的名称，则[预取发行版](releases.md#预取发行版)。首次添加包用 `add`。

## 直接使用源码和包

先用随版示例试一次，不需要 pnpm 或全局接入：

在空工作目录并排准备 `command-tree/` 和 `app/`。前者复制[笔记项目](../../examples/command-tree/jr.yaml)整个目录，后者只放一个 `jr.yaml`，内容为 `plugins: {}`。

进入 `app/`，逐条运行：

```sh
global-jr add ../command-tree --project .
global-jr project info notebook --project .
jr notebook.notes count "Quick start"
```

`add` 返回的 `tools[0].alias` 应为 `notebook`，取自笔记清单的 `name`，不是目录名。`project info` 的 `directory` 指向 `command-tree/`，`entries` 中有命令 `notes`。最后一条输出 `11`。

这里的**使用方**没有声明 `exports`，所以用 `别名.命令名` 调用。已有 `exports` 的使用方可以[自行挂载并改名](../projects/commands.md#组合已有命令)。试装候选包也可用独立的使用方，见[源码与包对照](../../examples/plugin-package.md#从源码联调到插件包)。

换成自己的工具时，先看作者目录。`add` 不代装作者的开发依赖，有依赖时先在受信的作者目录运行 `global-jr install --project .`。

在使用方运行 `global-jr add ../tool --project .`；若要全局接入，可在作者目录运行 `global-jr add .`。

指定本地子目录写 `./tool`。裸名 `tool` 会按包名交给 pnpm，可能访问包源。

- 工具目录只有 `jr.yaml`、没有 `package.json` 时，直接[引用本地清单](../projects/create.md#本地项目)，无需 pnpm。保留原目录，修改实现后重新调用即可。
- Node 目录、包名和本地 `.tgz` 或 `.tar.gz` 由 pnpm 管理。接入压缩包还需系统 tar。包根有 `jr.yaml` 时，`add` 在使用方建立 [`package` 绑定](../projects/create.md#包依赖与默认动作)，沿用已声明的别名，否则取包名末段（如 `@team/stamp` 取 `stamp`）。没有 JR 清单的普通库只添加为 Node 依赖。

## pnpm 与工作区

完整 JR 随附可独立安装的 Node 包，例如 [Settings](../../plugins/settings/development.md#从-node-调用)。首次安装具名项目或接入本地插件包时，如果它直接声明了随版包的精确版本，JR 会为匹配的版本准备 `.jr-bundled/<摘要>.tgz`，并在 `pnpm-workspace.yaml` 中将来源映射限定到声明依赖的包。已有来源或已锁定版本优先。

换机恢复时保留这些文件、原本地插件包和 `pnpm-lock.yaml`，其他依赖照常由 pnpm 取得。单独复制 JR 命令入口不含随版包。

在 PATH 中提供 **pnpm 11.9.0**。Windows 下 JR 直接找 `pnpm.exe` 或 PATH 目录里的 `node_modules/pnpm/bin/pnpm.mjs`，不通过 `.ps1` 或 `.cmd`。JR 不自动安装或切换管理器。

工作区在 `pnpm-workspace.yaml` 声明成员，使用根目录的共享锁和默认隔离式 `node_modules`。在根目录运行 `global-jr install --project ./apps/a` 只恢复成员 A，但可能改变共享锁和存储。

遇到管理器声明、成员范围、锁文件或目录重定向冲突，先核对报错中的路径，保留锁文件。

JR 调用 pnpm 时禁用生命周期脚本和自定义 pnpmfile 钩子。包名可能访问配置的包源，先核对私有包来源；`--source` 只选择 JR 发行源。预览会加载模块，构建也可能执行作者代码，只操作受信项目。

## 移除依赖与处理失败

按使用方别名执行 `global-jr remove stamp --project .`。先核对仍引用该别名的命令和请求。不同来源占用同一别名时，先核对原绑定，再给新依赖换别名。全局移除还会撤销该工具的受管链接；只撤销链接用 [`unlink`](commands.md#管理独立命令)。移除目录引用不会删除作者源码。

**操作失败时**，JR 尝试撤回本次声明、锁和受管链接的改动；涉及 pnpm 时还会从备份恢复目标和共享的 `node_modules`。已下载的制品和包存储可能保留。不要并行编辑同一工作区的依赖；遇到并发修改或恢复失败，保留报错中的备份，复查声明、锁、实际加载版本和原命令再重试。
