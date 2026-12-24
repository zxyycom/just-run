# 构建和发布工具

在受信的作者项目根目录操作。还在修改源码时，先[引用目录联调](../installation/dependencies.md#直接使用源码和包)，不用构建。交付时按使用方需要选择：

| 使用方要做什么 | 作者执行 | 交给使用方 |
| --- | --- | --- |
| 在同平台离线安装整个应用 | [`global-jr bundle`](../installation/directory.md#制作应用包) | 单个自带安装入口的压缩包，目标机预装兼容 Node |
| 改名挂载命令树、组合动作 | [`global-jr pack`](package.md#交付可组合的插件包) | 插件包 `.tgz`，用 `global-jr add` 接入，依赖由 pnpm 解析 |
| 直接用 Node 运行独立命令 | [`global-jr build`](#分发命令树) | mini 包：入口 `.mjs` 和所需资源，无需安装 JR |
| 按 JR 发行源下载、启用和选版 | [`global-jr build` 后执行 `global-jr publish`](#构建与发布) | 发行清单及制品，保留公开动作、可逐层查询的独立命令、服务入口与规则，不提供可再挂载的树 |

先在作者目录[恢复依赖](../installation/dependencies.md#恢复已有依赖)，核对 `jr.yaml` 顶层的 `commands`。以下操作使用默认插件；同名[作者请求](../plugins/binding.md#项目入口)会接管相应命令，决定输出位置和格式。构建和[准备资源](resources.md)可能执行作者代码。自定义 `commands.pack`、`commands.build` 和 `commands.publish` 可用 `devPlugins`；运行时需要的动作放在 `plugins` 或 `exports.actions`。

## 分发命令树

默认 `build` 需要 Bun，按项目显式声明的 `exports` 构建。将[笔记项目](../../examples/command-tree/jr.yaml)的 `command-tree/` 目录复制到空工作目录，进入副本，在新的输出目录中构建并试跑：

```sh
global-jr build
node dist/notes.mjs title format --help
node dist/notes.mjs title format "Quick start" --upper
node dist/notes.mjs count "Quick start"
```

这个例子没有外置资源，只交付笔记命令时可以单独复制 `dist/notes.mjs`。`format` 的帮助默认显示参数对象，换成 [`--help=cli`](../../plugins/cli/README.md#给命令写帮助和示例) 可查看完整命令行。后两条分别输出 `QUICK START` 和 `11`。要让其他项目继续调用计数动作，可[交付插件包](package.md#交付可组合的插件包)或[发布 JR 发行版](#构建与发布)。

`count <text>` 的目标是 `$count`，所以输入须满足 `schema`，返回值须满足 `resultSchema`。例如 `node dist/notes.mjs count ""` 传入空字符串，违反 `minLength: 1`，退出 `1`；省略 `<text>` 则是参数错误，退出 `2`。直接指向函数的 `format` 不会套用别的动作声明。

要查询复制或改名后的文件，按[独立制品查询规则](../../plugins/README.md#查询交付的命令和来源)用原导出名查 `--artifact`。能查子命令不代表能重新挂载命令树；后者需要源码或插件包。

按需扩展独立命令：[把组合请求编入制品](composition.md) · [随命令交付子进程入口](standalone.md#随命令交付子进程入口) · [自定义启动和共享文件](standalone.md#运行时与启动参数)。

## 构建与发布

要让使用方按 JR 版本安装，在作者清单中填写 `name`、精确的 `version`、`description` 和公开入口。把制品运行时仍需引用的项目依赖指向可安装的发行清单。检查[资源与加载方式](resources.md)，准备 Bun，再按顺序执行：

1. `global-jr build [输出目录]` 默认写入 `dist/`。用独立目录，避免覆盖同名输出。核对入口文件和 `build.json` 中的导出、文件摘要、资源和已嵌入的依赖。默认构建会检查公开动作的输入、结果和回调 Schema，把引用的 JSON 或 YAML 契约写入交付声明。
2. `global-jr publish [制品目录] [发行目录]` 默认从 `dist/` 发布到本地 `feed/`。发布会校验清单、构建记录和制品摘要，写入 `feed/<版本>/` 下的清单与制品，再更新 `feed/jr.yaml` 的公开入口、制品地址、SHA-256 和 `versions` 索引。已有版本保留，版本号不可复用。
3. 核对返回的 `name`、`version`、`manifest`。交付整个发行目录，保留相对布局和依赖地址。默认发布只写本地发行目录，不上传制品，也不切换使用方的锁。让使用方[按清单启用](../installation/releases.md#指定发行清单)，或按[目录源或 HTTPS 索引](../installation/releases.md#默认目录与自定义源)组织发行版，供按名称安装。

例如，把新的笔记项目副本和空目录 `app/` 并排放置，在 `app/jr.yaml` 写入 `plugins: {}`。以下命令都在笔记项目副本中执行，用 `--project ../app` 指定验收用的使用方：

```sh
global-jr build dist
global-jr publish dist feed
global-jr use ./feed/jr.yaml --project ../app
global-jr project info notebook --project ../app
global-jr plugin info notebook.notes --project ../app --path "title format"
```

核对使用方选中 `notebook@1.0.0`，并能读到 `format` 的 `upper` 选项。要验证版本切换，见[在本机发布两个版本](../../examples/project-versions.md)。若改用 [`install .` 或 `use .`](../installation/releases.md#从作者目录安装)，JR 会走内置构建和本机发布，跳过自定义构建与发布请求。

### 交付服务入口

提供[服务入口](../projects/manifest.md#声明服务入口)时，`pack` 保留包内清单的声明；默认 `build` 在 `build.json` 的 `exports` 中保留 `services` 和 `triggers`，`publish` 将它们和 `defaultService` 写入发行清单。要启用入口和规则，管理员用使用方清单和依赖别名[预览并接入](../service/attachments.md#选择实现与换版)。已有部署按[原接入方式换版](../installation/start.md#托管动作换版)。
