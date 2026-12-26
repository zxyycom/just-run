# 恢复依赖与接入源码或包

项目已有声明时，[恢复依赖](#恢复已有依赖)。第一次接入工具，按来源选择：本地源码和 Node 包用 [`add`](#直接使用源码和包)，JR 发行清单或源中的项目用 [`use`](releases.md)。

## 选择使用方

使用方是要写入声明和锁的项目。下文使用[默认的 `global-jr`](../../docs/installation/start.md#运行-jr)：

- **本地项目**：在根目录加 `--in .`。指定目录时不向上查找，命令参数中的相对路径仍从工作目录解析。新建纯 JR 项目时，在空目录的 `jr.yaml` 写 `plugins: {}`。
- **全局环境**：省略 `--in`，管理 `JR_HOME` 下的项目，即使工作目录里有清单。切换全局 JR 版本前，为该目录下的[具名实例](../service/instances.md)逐一[核对状态兼容性](../service/hosting/recovery.md#升级和回退)。

只有 `package.json` 的项目可用 `add`、`install`、`update`、`remove`；按目录调用 `use`、`deps`、`show` 和 `exec` 需要 `jr.yaml`。在请求中写依赖时，必须[显式指定使用方](../manager/README.md#指定写入目标)。

## 恢复已有依赖

已有项目第一次运行或找不到依赖时，先在根目录执行：

```sh
global-jr install --in .
```

不要把 `--in .` 改成位置参数 `.`：`global-jr install .` 会把当前目录当作[作者目录](releases.md#从作者目录安装)，执行构建和本机发布。

无目标的 `install` 无需先解析项目命令树。它复用与声明匹配的锁，必要时补锁，也恢复[开发绑定](../../docs/projects/manifest.md#运行依赖与作者命令)。有 `package.json` 就会调用 [pnpm](#pnpm-与工作区)，即使没有 `package` 绑定。查询和执行命令不会隐式安装。

要复现已有版本，改用 `global-jr install --in . --frozen-lockfile`。该选项只用于无目标的 `install`，要求声明与锁匹配；缺锁或不匹配时先核对版本和来源。它允许下载和写入模块，保持锁不变。

| 依赖来源 | 恢复时准备 |
| --- | --- |
| pnpm | `pnpm-lock.yaml` 和可用的包来源；本地包要保留原压缩包或目录 |
| JR 发行版 | 使用方的 `jr.lock` 和[锁定的来源与制品](releases.md#按锁恢复) |
| 纯源码引用 | 保留引用的本地清单和源码，不要求发行锁；冻结锁也不会冻结目录内容 |

**要安装单个包时**，先看 `jr.yaml` 的 `plugins.lib`。若为 `{package: ...}`，`global-jr install lib --in .` 由 pnpm 安装，可能改动包声明、锁和实际版本。若为 JR 发行依赖或未绑定的名称，则[预取发行版](releases.md#预取发行版)。首次添加包用 `add`。

## 直接使用源码和包

在空工作目录并排准备 `command-tree/` 和 `app/`。前者复制[笔记项目](../../examples/command-tree/jr.yaml)整个目录，后者只放一个 `jr.yaml`，内容为 `plugins: {}`。这个例子不需要 pnpm 或全局接入。

进入 `app/`，逐条运行：

```sh
global-jr add ../command-tree --in .
global-jr deps notebook --in .
global-jr exec --in . --from notebook -- notes count "Quick start"
```

`add` 返回的 `tools[0].alias` 应为 `notebook`，取自笔记清单的 `name`，不是目录名。`deps notebook` 的 `directory` 指向 `command-tree/`，`entries` 中有命令 `notes`。最后一条输出 `11`。

`add` 不会把命令或动作加入使用方的公开列表。用 `global-jr show --in . --from notebook` 查原入口。无论使用方是否声明 `exports`，都能[按别名运行依赖命令](../../docs/projects/commands.md#调用直接依赖的命令)。要向下游提供命令，再[挂载并改名](../../docs/projects/commands.md#组合已有命令)。试装候选包见[源码与包对照](../../examples/plugin-package.md#从源码联调到插件包)。

### 换成自己的工具

`add` 不代装作者的开发依赖，有依赖时先在受信的作者目录[恢复依赖](#恢复已有依赖)。

在使用方运行 `global-jr add ../tool --in .`；若要全局接入，可在作者目录运行 `global-jr add .`。之后可[调用全局工具](../../docs/installation/start.md#调用全局工具)或[部署短命令](commands.md#管理独立命令)。

指定本地子目录写 `./tool`。裸名 `tool` 会按包名交给 pnpm，可能访问包源。

- 工具目录只有 `jr.yaml`、没有 `package.json` 时，直接[引用本地清单](../../docs/projects/create.md#本地项目)，无需 pnpm。保留原目录，修改实现后重新调用即可。
- 有 `package.json` 的目录、包名和本地 `.tgz` 或 `.tar.gz` 由 pnpm 管理。例如 `global-jr add ./tool.tgz --in .` 或 `global-jr add stamp@1.2.0 --in .`。接入压缩包还需系统 tar。

包根有 `jr.yaml` 时，`add` 在使用方建立 [`package` 绑定](../../docs/projects/create.md#包依赖与默认动作)，沿用已声明的别名，否则取包名末段（如 `@team/stamp` 取 `stamp`）。没有 JR 清单的普通库只添加为 Node 依赖。

## 核对安装结果

命令和[管理动作](../manager/README.md#指定写入目标)按操作返回以下字段：

- `file`、`lock` 是使用方清单和 JR 锁路径。`manifests` 是本次准备的发行版清单路径数组，纯源码操作可为 `[]`。[预取](releases.md#预取发行版)只返回 `name`、`version` 和 `manifests`。
- `tools` 中每项给出 `alias`、`source`、`version`、`commands`、`actions`。接入源码后从这里取别名。普通 Node 库没有 JR 入口，只看 `packages`。
- `releases` 报告 JR 发行依赖的 `alias` 和 `source`，`packages` 按包名 `name` 报告。版本看 `previousVersion` 和 `version`，新增可无前者，移除可无后者。

接入 JR 工具后，用 `global-jr deps --in .` 查实际绑定。若别名为 `stamp`，用 `global-jr deps stamp --in .` 核对[实际目录和入口](../manager/query.md#读取查询结果)。全局接入时两次查询都去掉 `--in .`。

## pnpm 与工作区

完整 JR 随附可独立安装的 Node 包，例如 [Settings](../settings/development.md#从-node-调用)。首次安装具名项目或接入本地插件包时，如果它直接声明了随版包的精确版本，JR 会为匹配的版本准备 `.jr-bundled/<摘要>.tgz`，并在 `pnpm-workspace.yaml` 中将来源映射限定到声明依赖的包。已有来源或已锁定版本优先。

换机恢复时保留这些文件、原本地插件包和 `pnpm-lock.yaml`，其他依赖照常由 pnpm 取得。单独复制 JR 命令入口不含随版包。

在 PATH 中提供 **pnpm 11.9.0**。Windows 下 JR 直接找 `pnpm.exe` 或 PATH 目录里的 `node_modules/pnpm/bin/pnpm.mjs`，不通过 `.ps1` 或 `.cmd`。JR 不自动安装或切换管理器。

工作区在 `pnpm-workspace.yaml` 声明成员，使用根目录的共享锁和默认隔离式 `node_modules`。在根目录运行 `global-jr install --in ./apps/a` 只恢复成员 A，但可能改变共享锁和存储。

遇到管理器声明、成员范围、锁文件或目录重定向冲突，先核对报错中的路径，保留锁文件。

JR 调用 pnpm 时禁用生命周期脚本和自定义 pnpmfile 钩子。包名可能访问配置的包源，先核对私有包来源；`--source` 只选择 JR 发行源。预览会加载模块，构建也可能执行作者代码，只操作受信项目。

## 移除依赖与处理失败

先核对仍引用该别名的命令和请求，再按使用方别名执行 `global-jr remove stamp --in .`。不同来源占用同一别名时，先核对原绑定，再给新依赖换别名。

移除目录引用不会删除作者源码。全局移除还会撤销该工具的受管链接；只撤销链接用 [`unlink`](commands.md#管理独立命令)。

**操作失败时**，JR 尝试撤回本次声明、锁和受管链接的改动；涉及 pnpm 时还会从备份恢复目标和共享的 `node_modules`。已下载的制品和包存储可能保留。不要并行编辑同一工作区的依赖；遇到并发修改或恢复失败，保留报错中的备份，复查声明、锁、实际加载版本和原命令再重试。
