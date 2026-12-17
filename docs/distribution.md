# 构建和发布工具

在作者目录运行 `global-jr build`，把 [`jr.yaml` 的公开入口](projects.md#项目清单)打包成制品。要交付固定版本，再用 `global-jr publish` 生成发行清单。只想在本机使用自己的命令，可以[直接安装作者目录](installation.md#从作者目录安装)。

## 独立构建 Just Run

在仓库根按[源码运行说明](development.md#从本仓运行)准备依赖，另备 Bun。用 `node src/cli.ts build <输出目录>` 构建 [Just Run 根清单](../jr.yaml)声明的 `jr`。构建插件将命令树和它调用的实现打进 `just-run.min.mjs`。用 Node 在源码目录外运行这个文件即可；它仍会按需读取使用方的清单。可直接照[临时目录示例](installation.md#构建并安装-jr)验证。

普通命令树使用默认运行时。要为构建工具指定运行时，在顶层 `buildRuntime` 下用已导出的命令树名称作键。例如[根清单](../jr.yaml)中的 `jr`：

```yaml
buildRuntime:
  jr:
    module: ./plugins/build/standalone.ts
    start: ./plugins/build/start.ts
```

每项可写运行时路径，或写 `{module, start?}` 对象。路径简写等价于只填 `module`。`module` 和 `start` 都指向本地 JS/TS 文件，相对路径以清单所在目录为准。

- `module` 提供命令树使用的[运行时](../plugins/build/standalone.ts)，导出 `runCommand`、`runAction`、`runFixed` 和 `writeTerminal`。构建插件还会把它单独打包进制品，供后续构建使用。用独立的 `jr` 构建其他项目仍需 Bun 和目标项目的源码依赖。
- 省略 `start` 时，制品直接把命令行参数交给命令树并输出终端结果。指定后，启动模块须具名导出 `start(defaultCommand)`，自行处理参数和输出。`await defaultCommand(args)` 接收字符串数组，返回含 `stdout`、`stderr` 和 `exitCode` 的结果。[JR 的启动模块](../plugins/build/start.ts)先按环境查找命令，需要时再调用默认命令树。

可选项目如 [Generate](../plugins/generate/jr.yaml) 有自己的清单，需[单独构建和安装](../plugins/generate/README.md#从源码试跑)。

## 分发命令树

准备 Bun，在[笔记项目](../examples/command-tree/jr.yaml)目录中构建，直接用 Node 验证独立入口：

```sh
global-jr build
node dist/notes.mjs title format --help
node dist/notes.mjs title format "Quick start" --upper
node dist/notes.mjs count "Quick start"
```

只交付命令时，可以单独复制 `dist/notes.mjs`。帮助按层级展示，后两条分别输出 `QUICK START` 和 `11`。命令树和源码使用同一套[分派、参数与终端约定](../plugins/cli/README.md)。要让其他项目也能调用 `$count`，请[发布整个项目](#构建与发布)。

`count <text>` 的目标是 `$count`，所以输入须满足 `schema`，返回值须满足 `resultSchema`。例如 `node dist/notes.mjs count ""` 传入空字符串，违反 `minLength: 1`，退出 `1`；省略 `<text>` 则是参数错误，退出 `2`。直接指向函数的 `format` 不会套用别的动作声明。

### 随命令交付子进程入口

把[调度项目](../plugins/just-run/service/jr.yaml)的 `batch` 挂载为 `jobs` 后，独立的 `jobs submit --start --config service.yaml …` 也能启动服务。调度项目用 `buildWorkers: {service: ./child.ts}` 指定内部入口，调用方只需挂载需要的命令。

构建插件按命令树中每个调用目标的声明项目收集入口。同名入口须指向同一文件。子进程通过 IPC 启动同一制品时，用 `--jr-worker <入口名>` 选择模块，后接该模块需要的参数。普通调用仍进入公开命令树。

## 构建与发布

使用默认构建插件时，准备 Bun，在清单中填写 `name`、精确的 `version` 和 `description`。在受信的项目目录依次执行以下步骤：

1. `global-jr build [输出目录]` 默认写入 `dist/`。核对入口产物和 `build.json`。
2. `global-jr publish [制品目录] [发行目录]` 默认从 `dist/` 发布到 `feed/`。插件核对清单、`build.json` 和制品摘要，按版本保存文件，保留各版清单，更新含 `versions` 索引的发行清单 `feed/jr.yaml`，其中列出公开入口、制品地址和 SHA-256。同一发行目录保留各版制品，版本号不可复用。
3. 使用方可以[安装发行清单](installation.md#指定发行清单)。要支持按名称安装，按[目录源或 HTTPS 索引](installation.md#默认目录与自定义源)的布局提供发行版。完整操作见[在本机发布两个版本](../examples/project-versions.md)。

默认构建会检查公开动作的输入、结果和回调 Schema，把声明中引用的 `.json` 内容写入交付契约。使用方无需访问作者目录。

发布前，把制品仍需使用的项目依赖指向可安装的发行清单。安装时 `jr` 读取清单和制品，不执行目标项目的安装脚本。

作者可用顶层 `commands.build` 和 `commands.publish` 指定自己的[组合请求](plugins.md#项目入口)，替换对应的[默认构建插件](../plugins/build/index.ts)。这类请求可使用 `devPlugins`。公开命令树或组合在运行时调用的动作应放在 `plugins` 或 `exports.actions`，不能只写在 `devPlugins`。输出位置和制品格式由自定义请求决定。

## 把固定组合打包成独立入口

`exports.cli`、`exports.actions` 和命令树的 `call` 都可指向 YAML 组合请求。独立打包要求每份请求只含单个 `run`，不带 `tasks`、`variants` 或 `schedule`。可调用本地 JS/TS 函数、固定组合或直接依赖项目在 `exports.actions` 中公开的相应动作。

构建按当前项目选版，把命令树各目标和固定请求用到的函数编入制品。已嵌入的依赖别名记在 `build.json` 的 `embedded` 中，发行时省去对应运行依赖。其他项目依赖仍须指向发行清单。

内部动作可用 `slots` 声明嵌套调用，通过 `ctx.get` 和 `ctx.call` 按需取值。组合内仍校验实际输入和返回值，见[独立打包示例](../workflows/build-composition.ts)。命令树和固定组合要内嵌的动作不支持 `callbacks`、`uses`、`declaration` 或 `native`；需要这些能力或动态调度时，使用[项目内的动态组合](plugins.md#项目入口)。
