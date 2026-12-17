# 构建和发布工具

在作者目录运行 `global-jr build`，把 [`jr.yaml` 的公开入口](projects.md#项目清单)打包成制品。要交付固定版本，再用 `global-jr publish` 生成发行清单。只想在本机使用自己的命令，可以[直接安装作者目录](installation.md#从作者目录安装)。

## 独立构建 Just Run

按[源码运行说明](development.md#从本仓运行)准备依赖，另备 Bun。在仓库根运行 `node src/cli.ts build <输出目录>`。只需复制 `just-run.min.mjs` 就能在源码目录外用 Node 运行 JR。发布时还需保留 `build.json`：其中 `exports.cli.jr` 和 `exports.cli.global-jr` 的 `module` 都是 `just-run.min.mjs`，`files` 中只有这一份制品。

源码和独立文件都默认启动 `jr`；设 `JR_INVOKED_AS=global-jr` 选择全局入口。按[临时目录示例](installation.md#构建并安装-jr)验证两个入口和各自的链接。可选项目如 [Generate](../plugins/generate/jr.yaml) 需[单独构建和安装](../plugins/generate/README.md#从源码试跑)。

### 获取随版 Skill

独立文件内含构建时的 [Just Run Skill](../skills/just-run/SKILL.md)。运行 `global-jr skill` 会把完整 Markdown 写到标准输出。在使用默认全局命令的目录也可以运行 `jr skill` 或 `node ./just-run.min.mjs skill`。在项目内使用单文件时，按[入口选择](installation.md#运行-jr)指定 `global-jr`。

可以直接把输出交给助手阅读。要让支持 Skill 的客户端持续发现它，按客户端约定将原文（含开头的元数据）保存到技能目录下的 `just-run/SKILL.md`。升级 JR 后重新取出并核对差异；JR 不会自动改写客户端里的副本。

### 运行时与启动参数

普通命令树使用默认运行时。需要自定义时，在顶层 `buildRuntime` 下用已导出的命令树名称作键。[JR 根清单](../jr.yaml)的两个导出都引用 `$/defs/cli`，启动时只区分 `options.environment`。以下是相关片段：

```yaml
defaultCli: jr
defs:
  runtime:
    file: just-run.min.mjs
    module: ./plugins/build/standalone.ts
    start: ./plugins/build/start.ts
buildRuntime:
  jr:
    $merge: [$/defs/runtime, {options: {environment: nearest}}]
  global-jr:
    $merge: [$/defs/runtime, {options: {environment: global}}]
```

- `module` 指定[运行时](../plugins/build/standalone.ts)，导出 `runCommand`、`runAction`、`runFixed` 和 `writeTerminal`。构建插件还会把运行时打包进制品，供后续构建使用。只指定 `module` 可将整项简写为路径。`module` 和 `start` 都指向本地 JS/TS 文件，相对路径以清单所在目录为准。
- 省略 `start` 时，制品直接把命令行参数交给命令树并输出终端结果。指定后，启动模块须具名导出 `start(defaultCommand, options)`，自行处理参数和输出。`await defaultCommand(args)` 接收字符串数组，返回含 `stdout`、`stderr` 和 `exitCode` 的结果。
- `options` 是可选的 JSON 对象，只有指定 `start` 才能填写。填写时作为第二个参数传给启动函数，省略时只传 `defaultCommand`。上例的 [JR 启动模块](../plugins/build/start.ts)按 `environment` 选择最近项目（`nearest`）或全局环境（`global`），并把选择传给管理命令。
- `file` 是可选的输出文件名，须以 `.mjs` 结尾且不含目录。JR 在 `defs.runtime.file` 中声明一次，[构建请求](../requests/build.yaml)直接沿用。[从作者目录安装](installation.md#从作者目录安装)使用内置构建插件，也只打包一次。

用独立的 JR 构建其他项目仍需 Bun 和目标项目的源码依赖。

### 输出文件与入口选择

构建插件按命令确定输出名，优先使用构建请求中 `$pack.cli` 对该命令的显式映射，其次用 `buildRuntime.<命令>.file`，两者都省略时用 `<命令>.mjs`。

多个命令树导出指向同一文件时，展开后的命令树、调用目标的绑定、运行时 `module` 和启动模块 `start` 都必须相同，只有启动参数 `options` 可以不同。否则构建失败，即使通过 `$pack.cli` 显式指定同名文件也一样。

共享文件启动时按 `JR_INVOKED_AS` 选择本文件对应的公开命令名，传入该命令的启动参数。未设置时使用清单的 `defaultCli`。显式指定的名称不属于本组，或未指定名称且本组没有可用的 `defaultCli`，都拒绝启动。文件名不参与选择。只包含一个命令树入口的制品仍可改名后直接运行，无需设置 `defaultCli`。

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
