# 构建和发布工具

用 `global-jr build` [分发独立命令](#分发命令树)，或再用 `global-jr publish` [写入本地发行源](#构建与发布)。需要重新挂载命令树、导入 Node 库或离线安装时，先[选择交付方式](../../distribution/README.md#选择交付方式)。

## 作者请求与内置实现

在受信的作者项目根目录[恢复依赖](../../install/docs/dependencies.md#恢复已有依赖)。构建和[准备资源](resources.md)可能执行作者代码。先核对 `jr.yaml` 顶层的 `commands`：

- `build`、`pack`、`publish` 优先执行同名[作者请求](../../actions/docs/binding.md#项目入口)，只展开选中的作者命令。请求用 `{$input: {}}` 取得清单绝对路径 `file` 和参数数组 `args`，自行决定输出位置和格式。
- 未声明同名请求时，命令使用内置实现。要直接用内置实现并取得制品路径，调用[构建动作](#在请求中选择构建目标)。`bundle` 另按[应用目录](../../distribution/README.md#用已有制品制作离线包)选择作者请求。

## 分发命令树

默认 `build` 需要 Bun，按项目显式声明的 `exports` 构建。将[笔记项目](../../../examples/command-tree/jr.yaml)的 `command-tree/` 目录复制到空工作目录，进入副本，在新的输出目录中构建并试跑：

```sh
global-jr build
node dist/notes.mjs title format --help
node dist/notes.mjs title format "Quick start" --upper
node dist/notes.mjs count "Quick start"
```

`format` 的帮助默认显示参数对象，换成 [`--help=cli`](../../cli/README.md#给命令写帮助和示例) 可查看完整命令行。后两条分别输出 `QUICK START` 和 `11`。

`count <text>` 的目标是 `$count`，所以输入须满足 `schema`，返回值须满足 `resultSchema`。

例如 `node dist/notes.mjs count ""` 传入空字符串，违反 `minLength: 1`，退出 `1`；省略 `<text>` 则是参数错误，退出 `2`。直接指向函数的 `format` 不会套用别的动作声明。

独立命令的 mini 包由入口 `.mjs` 和[所需资源](resources.md)组成。笔记命令没有外置资源，单独复制 `dist/notes.mjs` 即可。文件改名后，用 [`--artifact` 查询子命令](../../manager/docs/query.md#查询交付的命令和来源)时仍填原导出名 `notes`。

使用方要在请求里调用计数动作，可[交付插件包](package.md#交付可组合的插件包)或[发布 JR 发行版](#构建与发布)。发行版中的独立命令可逐层查询，但要重新挂载命令树，须交付源码或插件包。

按需扩展独立命令：[把组合请求编入制品](composition.md) · [随命令交付子进程入口](standalone.md#随命令交付子进程入口) · [自定义启动和共享文件](standalone.md#运行时与启动参数)。

## 构建与发布

要让使用方按 JR 版本安装，在作者清单中填写 `name`、精确的 `version`、`description` 和公开入口。随版交付的外部项目依赖须指向可安装的发行清单。

先[检查哪些清单数据会交付](#哪些清单数据会交付)和[资源与加载方式](resources.md)，准备 Bun，再按顺序执行：

1. `global-jr build [输出目录]` 默认写入 `dist/`。用独立目录，避免覆盖同名输出。核对入口文件和 `build.json` 中的导出、文件摘要、资源和已嵌入的依赖。

   默认构建会检查公开动作的输入、结果和回调 Schema，把引用的 JSON 或 YAML 契约写入交付声明。
   `build.json` 可以超过 1 MiB。其中 `files` 下各入口的 `inputs` 记录模块依赖，发布时不写入发行清单。

2. `global-jr publish [制品目录] [发行目录]` 默认从 `dist/` 发布到本地 `feed/`。发布会校验源清单、构建记录、交付声明和制品摘要。已有版本保留，版本号不可复用。

   版本清单 `feed/<版本>/jr.yaml` 和发行索引 `feed/jr.yaml` 各限 1 MiB，须分别通过[解析和展开检查](../../dsl/docs/requests.md#文件格式)。
   两份清单都通过后，JR 才把版本清单和制品放入 `feed/<版本>/`，再更新索引中的公开入口、制品地址、SHA-256 和 `versions`。

   若超限，按报错的清单核对内联后重复的契约和相对地址。例如，同一依赖在版本目录中的地址可能比索引里多一级 `../`。

3. 核对返回的 `name`、`version`、`manifest`。交付整个发行目录，保留相对布局和依赖地址。默认发布只写本地发行目录，不上传制品，也不切换使用方的锁。让使用方[按清单启用](../../install/docs/releases.md#指定发行清单)，或按[目录源或 HTTPS 索引](../../install/docs/releases.md#默认目录与自定义源)组织发行版，供按名称安装。

例如，把新的笔记项目副本和空目录 `app/` 并排放置，在 `app/jr.yaml` 写入 `plugins: {}`。以下命令都在笔记项目副本中执行，用 `--in ../app` 指定验收用的使用方：

```sh
global-jr build dist
global-jr publish dist feed
global-jr use ./feed/jr.yaml --in ../app
global-jr deps notebook --in ../app
global-jr show notes --from notebook --in ../app --path "title format"
global-jr exec --in ../app --from notebook -- notes title format "Quick start" --upper
```

核对使用方选中 `notebook@1.0.0`，能读到 `format` 的 `upper` 选项，命令输出 `QUICK START`。这里按依赖别名调用制品，`app` 本身没有导出命令。

要验证版本切换，见[在本机发布两个版本](../../../examples/project-versions.md)。若改用 [`install .` 或 `use .`](../../install/docs/releases.md#从作者目录安装)，JR 会走内置构建和本机发布，跳过自定义构建与发布请求。

### 哪些清单数据会交付？

**构建前移出凭据和私有配置**。发行清单默认保留展开后的顶层字段、自定义导出组和所选入口的附加数据。只选一个动作时，`exports.catalog` 这样的自定义组也会完整保留。

按默认输出路径核对：

| 看哪里 | 核对什么 |
| --- | --- |
| `dist/build.json` | `manifest` 是源清单摘要。`exports` 含制品模块路径、内联契约和自定义组；构建回执的 `entries` 只列交付入口 |
| `feed/<版本>/jr.yaml` 和 `feed/jr.yaml` | 两份清单都沿用构建后的 `exports`、`settings` 和 `documentation`。实际资源文件列入 `artifacts`，只有后者含 `versions` 索引 |
| [安装后的清单](../../install/docs/releases.md#按锁恢复) | 附加数据仍在原位置。例如 `exports.catalog.commands` 保留原值，不会新增命令或收集其中的路径 |

两份发行清单都移除顶层 `commands`、`buildRuntime`、`buildWorkers`、`deployment` 和 `defaultCli`。命令树和启动选项已编入独立模块。需要重新挂载树时，改用[插件包](package.md)。

[阅读入口](resources.md#让入口跟随交付路径)保留原 `docs`。映射成功时，同层 `documentation.entry` 记录交付文件的相对路径。插件首页的章节另存为 `documentation.fragment`，动作和命令的章节取自各自的 `docs`。

[点查独立命令](../../manager/docs/query.md#查询交付的命令和来源)时，从内嵌描述读取插件首页与各层命令的映射，无需 `build.json`。

`plugins` 只保留仍需安装的发行依赖。已内联的绑定、开发绑定和未交付的本地可选包绑定不再列出。只选部分入口时，即使入口没用到某个未内联的必选项目依赖，也要为它提供发行清单。

相对地址按各自清单所在目录换算。对象绑定去掉 `dev`，更新 `module`，其余数据保留。

### 交付服务入口

提供[服务入口](../../../docs/composition/manifest.md#声明服务入口)时，`pack` 保留包内清单的声明；默认 `build` 在 `build.json` 的 `exports` 中保留 `services` 和 `triggers`，`publish` 将它们和 `defaultService` 写入发行清单。

用 `entries` 选择部分入口时，只保留所需公开动作均已交付的服务，以及这些服务引用的触发规则。发布时，`defaultAction` 和 `defaultService` 只在对应入口仍交付时保留。要保留独立导出的规则，使用全量构建。

要启用入口和规则，管理员用使用方清单和依赖别名[预览并接入](../../service/docs/operations/attachments.md#选择实现与换版)。已有部署按[原接入方式换版](../../../docs/composition/tools.md#托管动作换版)。

## 在请求中选择构建目标

将[随版构建插件](../../distribution/README.md#核对动作来源和项目版本)绑定为 `builder`。用 `$builder.build` 生成制品，再[准备发行源或校验附件](#准备本地发行源和附件)。

例如准备 Bun，将[笔记示例](../../../examples/command-tree/jr.yaml)所在的整个目录复制为工具项目下的 `./notebook`。在工具项目中保存以下请求为 `build-notes.yaml`，执行 `global-jr run build-notes.yaml`：

```yaml
run:
  $builder.build:
    directory: ./notebook
    out: ./notes-dist
    entries: {cli: [notes]}
```

首项回执的 `result.path` 指向 `notes-dist/`。运行 `node ./notes-dist/notes.mjs count "Quick start"`，应输出 `11`。

`directory`、`out`、`jr` 的相对路径按运行请求时的工作目录解析。要构建多种配置，可用 [`variants`](../../dsl/docs/requests.md#同一动作的多组输入)分别指定输出位置和选择项。

成功返回 `target` 和 `path`（独立构建目录或打包文件），失败抛异常。独立构建还返回相对目录的 `files`、`resources`，以及实际交付的 `entries`、`bindings` 和 `packages`。

已有完整 JR 构建目录时，随版动作可用 `target: bundle` [制作离线包](../../distribution/README.md#用已有制品制作离线包)。

### 从源码构建或制包

`build` 和 `pack` 都须用 `directory` 指定源码目录。用 `entries.cli`、`entries.actions` 按公开名选入口，省略 `entries` 则选全部。

试构建可传精确的 `version`（如 `1.1.0-rc.1`），只覆盖本次根项目的制品和资源生成版本。要核对或写回源码，用[版本动作](versions.md)。

- **`target: build`（默认）**：`out` 为目录。用 [`bindings`](composition.md#选择可选回调的交付方式) 按 JR 别名控制交付。`packages` 按直接 Node 包名指定 `inline`，要求制品实际编入该包的模块，不能指定 `external`。
- **`target: pack`**：`out` 为目录或新 `.tgz` 文件。可用 [`entries.modules` 选 Node 子路径](package.md#给同一实现增加-jr-动作)，为 TypeScript 模块指定 [`tsconfig`](package.md#生成-typescript-模块声明)。
  用 [`bindings` 和 `packages`](package.md#选择入口和内联库) 选入开发绑定或内联库，用 [`dependencies`](package.md#临时指定版本与跟随依赖) 固定直接运行依赖的版本。

## 准备本地发行源和附件

完成[笔记项目构建](#在请求中选择构建目标)后，按交付方式选择请求。在工具项目根目录保存并运行，以下相对路径均从该目录解析。

### 写入本地发行源

`directory` 指向源码，`dir` 指向已有制品，`feed` 指定发行目录。省略后两项时分别使用源码目录下的 `dist/` 和 `feed/`。若构建时指定了临时版本，发布时也要传相同的 `version`。

保存为 `publish-notes.yaml`，执行 `global-jr run publish-notes.yaml`：

```yaml
run:
  $builder.publish:
    directory: ./notebook
    dir: ./notes-dist
    feed: ./notes-feed
```

核对结果中的 `name` 为 `notebook`、`version` 为 `1.0.0`、`manifest` 指向 `notes-feed/jr.yaml`。校验、同版冲突和交付范围见[构建与发布](#构建与发布)。

### 生成和复核附件摘要

只交付独立命令时，将以下请求保存为 `notes-sums.yaml`，执行 `global-jr run notes-sums.yaml`：

```yaml
run:
  $builder.checksums:
    dir: ./notes-dist
    files: [notes.mjs]
```

动作按文件名排序，在已有目录 `dir` 中新建 `SHA256SUMS.txt`，返回清单路径 `path` 和摘要映射 `digests`。已有清单时创建失败。

`files` 至少列出一个同目录普通文件的名称。名称可用字母、数字、`_`、`.`、`@`、`+`、`-` 和内部空格，不能以点结尾或使用设备保留名。忽略大小写后须互不重复，且不能选中 `SHA256SUMS.txt` 本身。

交付前在 `files` 同级加 `verify: true` 再运行，按相同附件集合重算并逐字核对清单；缺件、换件或清单不符均报错。

只核对发行源顶层清单时，用 `dir: ./notes-feed` 和 `files: [jr.yaml]`。要覆盖版本目录，先归档整个发行源，再对归档生成并复核摘要。

## 迁移旧请求

构建、发布和版本动作的 `directory` 指向源码目录。直接绑定源码函数 `pack` 或 `release` 时，`invocation: {$input: {}}` 传入作者调用参数，绑定须声明 `slots: [/invocation]`。

两种输入都兼容 `project`，读取时不回写，也不能与对应的新键并传。接收旧调用参数的绑定须保留 `/project` 槽位。
