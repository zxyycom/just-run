# 构建和发布工具

在受信的作者项目根目录操作。还在修改源码时，先[引用目录联调](installation.md#直接使用源码和包)，不用构建。交付时按使用方需要选择：

| 使用方要做什么 | 作者执行 | 交给使用方 |
| --- | --- | --- |
| 改名挂载命令树、组合动作 | [`global-jr pack`](#交付可组合的插件包) | 插件包 `.tgz`，用 `global-jr add` 接入，依赖由 pnpm 解析 |
| 直接用 Node 运行独立命令 | [`global-jr build`](#分发命令树) | mini 包：入口 `.mjs` 和所需资源，无需安装 JR |
| 按 JR 发行源下载、启用和选版 | [`global-jr build` 后执行 `global-jr publish`](#构建与发布) | 发行清单及制品，保留公开动作、可逐层查询的独立命令、服务入口与规则，不提供可再挂载的树 |

下文说明默认操作。若项目在顶层 `commands` 中声明了同名[作者请求](plugins.md#项目入口)，则由该请求决定输出位置和格式。

## 查询交付的命令和来源

用同一个公开名查根，再沿 `commands` 选择下一层。`--path` 不写根名，允许子命令别名。以[笔记项目](../examples/command-tree/jr.yaml)的 `notes` 为例，下面分别查询作者目录、改名后的独立制品和已在隔离环境启用的发行版：

```sh
global-jr plugin info notes --project "./command tree"
global-jr plugin info notes --project "./command tree" --path "title format"
global-jr plugin info notes --artifact "./moved tool/renamed.mjs" --path "title format"
global-jr plugin info notes --path "title format"
```

- 源码和 `pack` 的插件包使用清单里的命令树。用 `add` 接入后，按[使用方实际名称](../plugins/README.md#读取查询结果)查；只查依赖本身时用 `--alias <直接依赖别名>` 和提供方的公开名。
- 对默认构建的命令树，`build` 把分层描述放在同一个 `.mjs` 末尾。`--artifact` 只读指定文件，名称仍填原导出名，不与项目、别名、来源、选版选项并用。共享文件按[启动入口](#输出文件与入口选择)区分不同导出。返回 `location.invokedAs` 时，用 Node 直接运行前须把 `JR_INVOKED_AS` 设为该值。每层公开描述上限为 8 MiB。单独移动时保留所需资源的相对布局。
- `publish` 和安装沿用制品的完整摘要。已启用的发行版按正常分派选取制品；用 `--project <目录>` 查使用方，临时选已下载版本可加 `--version 别名@版本`。同目录的旧 `build.json` 不参与查询。`--source` 只查发行清单，不下载制品，不能代替安装后的深层查询。

核对同名工具时先看 `location.entry`、`project` 和 `version`：入口是本次 JR 选中的清单或可执行文件，不代表系统 PATH 中的所有同名命令。`declaration` 记录原项目、版本和规范命令路径；`invocation` 使用本次名称和子命令别名。`binding` 区分模块、请求、命名动作，只公开可对外引用的动作名。源码或包的 `location.environment` 指向绑定清单；独立和安装制品的 `embedded` 表示构建时已经固定的绑定。要确认某个公开动作能否在当前项目单独使用，另查 `global-jr plugin info <动作名> --kind action --alias <别名> --project .`。

`positional`、`options` 和 `examples` 只描述当前层。文件输入的 `inputFields` 指明字段类型；`inputBase` 区分命令行工作目录与输入文件目录。`resources` 列出声明的随包路径，`resourceRoot` 给出本次定位的根目录。把示例引用的资源相对路径接到该根下再传给命令；普通字符串和样例对象不改写。源项目的生成式资源须先打包或构建才有最终清单。不要把私有信息写入帮助、默认值或公开样例。

查不到子命令时核对上一层的 `commands`；提示动作未安装或未公开时核对使用方、别名和锁定版本。旧脚本仍按原方式执行，可尝试 `--help`；若提示未提供结构化命令树，需取得带描述的新制品。能查询不代表可以用 `别名#cli/命令` 重新挂载；组合仍用源码或插件包。见[离线验证](../workflows/descriptions.ts)。

## 交付可组合的插件包

准备 [pnpm 11.9.0](installation.md#pnpm-与工作区)、Bun 和 tar。项目根需要有带包名和精确版本的 `package.json` 及提供公开入口的 [`jr.yaml`](projects.md)。包版本取自 `package.json`；要让 JR 也报告同一版本，在 `jr.yaml` 写 `version: ./package.json#/version`。

**打包前核对**：

- pnpm 先按 `files` 和忽略规则选文件。包含 `jr.yaml`、实现及其相对导入、组合请求、外置 Schema 和引用的数据。生成或重排资料用 [`resources`](#随项目交付资源)。有 `publishConfig.directory` 时，进入实际交付项目打包。
- JR 项目依赖用包内相对清单路径或 `{package: 包名}`，不能引用作者机器上的相邻项目或 JR 发行源。运行库和引用的包须已安装并列入 `dependencies` 或 `optionalDependencies`；只有开发或对等依赖声明不够。`.tgz` 不包含这些外部依赖的安装结果。
- 用 JS/TS 模块或 YAML 请求作为入口。`pack` 在临时副本中检查引用和导出，保留命令树；需要转换时（如包内 TypeScript）在入口同目录生成 `.mjs` 并改写副本中的绑定。

**打包与验收**：

1. 在作者目录[恢复依赖](installation.md#恢复依赖与使用-jr-发行源)，再执行 `global-jr pack ../tool.tgz`。省略输出路径时写入 `dist/`，返回的 `file` 是压缩包路径。已有同名包时另选新路径。
2. 把包放在使用方目录旁，在使用方执行 `global-jr add ../tool.tgz --project .`。用 `global-jr project list --project .` 查看[依赖别名](projects.md#包依赖与默认动作)。保留本地压缩包，供日后按锁恢复。
3. 在没有作者目录的环境复跑挂载后的帮助、命令、请求和资源读取。见[同一项目从源码切换到包](../examples/README.md#从源码联调到插件包)。

### 模块与资源定位

`pack` 和默认 mini 构建需要能静态确定随包交付的模块。优先写静态 `import`；`import()` 和 `require()` 用字面量路径。构建会拒绝 `createRequire`、无法确定目标的动态加载，以及合并后会固化作者机路径的本地 `require.resolve()`。

宿主可以用 `node:url` 的 `pathToFileURL(file).href` 加载调用方提供的文件。这种文件是运行时输入，不是要打进 mini 的运行库。

合并模块可能改变 `import.meta` 的位置。`pack` 转换时，只在入口同目录的模块使用 `import.meta`；默认 mini 构建时，只在项目或实际提供方根目录的模块使用它。把资源定位代码放在符合条件的入口，按输出布局声明 `resources`，或在构建前内联数据。见[读取 guide.txt 的示例](../examples/README.md#从源码联调到插件包)。

## 分发命令树

默认 `build` 需要 Bun，按项目显式声明的 `exports` 构建。将[笔记项目](../examples/command-tree/jr.yaml)的 `command-tree/` 目录复制到空工作目录，进入副本构建：

```sh
global-jr build
node dist/notes.mjs title format --help
node dist/notes.mjs title format "Quick start" --upper
node dist/notes.mjs count "Quick start"
```

这个例子没有外置资源，只交付笔记命令时可以单独复制 `dist/notes.mjs`。`format` 的帮助默认显示参数对象，换成 [`--help=cli`](../plugins/cli/README.md#给命令写帮助和示例) 可查看完整命令行。后两条分别输出 `QUICK START` 和 `11`。要让其他项目继续调用计数动作，可[交付插件包](#交付可组合的插件包)或[发布 JR 发行版](#构建与发布)。

`count <text>` 的目标是 `$count`，所以输入须满足 `schema`，返回值须满足 `resultSchema`。例如 `node dist/notes.mjs count ""` 传入空字符串，违反 `minLength: 1`，退出 `1`；省略 `<text>` 则是参数错误，退出 `2`。直接指向函数的 `format` 不会套用别的动作声明。

### 随命令交付子进程入口

在 JR **源码仓库**中，`plugins/just-run/service/jr.yaml` 提供 `batch` 命令树。把它挂载为 `jobs` 后，独立的 `jobs submit --start --config service.yaml …` 也能启动服务。调度项目用 `buildWorkers: {service: ./child.ts}` 指定内部入口，调用方只需挂载需要的命令。

JR 完整发行版中同路径的[客户端清单](../plugins/just-run/service/jr.yaml)只提供 [`request` 和 `query` 动作](hosting.md#用动作提交和查询)，须与同级 `actions.mjs` 一起复制，不能挂载 `batch`。这是已构建的交付物，直接引用即可；再次打包可能被[静态加载检查](#模块与资源定位)拒绝。单文件 `just-run.min.mjs` 包含 `serve`、`service` 和 `batch` 命令，不含这份可引用的项目。

构建插件按命令树中每个调用目标的声明项目收集入口。同名入口须指向同一文件。子进程通过 IPC 启动同一制品时，用 `--jr-worker <入口名>` 选择模块，后接该模块需要的参数。普通调用仍进入公开命令树。

## 构建与发布

使用默认构建插件时，准备 Bun，在清单中填写 `name`、精确的 `version` 和 `description`。在受信的项目目录依次执行以下步骤：

1. `global-jr build [输出目录]` 默认写入 `dist/`。核对入口产物和 `build.json`。
2. `global-jr publish [制品目录] [发行目录]` 默认从 `dist/` 发布到 `feed/`。插件核对清单、`build.json` 和制品摘要，按版本保存文件，保留各版清单，更新含 `versions` 索引的发行清单 `feed/jr.yaml`，其中列出公开入口、制品地址和 SHA-256。同一发行目录保留各版制品，版本号不可复用。
3. 使用方可以[安装发行清单](installation.md#指定发行清单)。要支持按名称安装，按[目录源或 HTTPS 索引](installation.md#默认目录与自定义源)的布局提供发行版。完整操作见[在本机发布两个版本](../examples/project-versions.md)。

默认构建会检查公开动作的输入、结果和回调 Schema，把引用的 JSON 或 YAML 契约写入交付声明。使用方无需访问作者目录。

提供[服务入口](projects.md#声明服务入口)时，`pack` 保留包内清单的声明；默认 `build` 在 `build.json` 的 `exports` 中保留 `services` 和 `triggers`，`publish` 将它们和 `defaultService` 写入发行清单。安装或选版后，由管理员通过使用方清单和依赖别名[重新预览并确认接入](attachments.md#选择实现与换版)，规则才会随入口启用。

发布前，把制品仍需使用的项目依赖指向可安装的发行清单。安装时 `jr` 读取清单和制品，不执行目标项目的安装脚本。

自定义 `commands.pack`、`commands.build` 或 `commands.publish` 可使用 `devPlugins`。公开命令树或组合在运行时调用的动作应放在 `plugins` 或 `exports.actions`，不能只写在 `devPlugins`。

## 随项目交付资源

要让用户从[安装目录](installation.md#查阅本机文档)离线阅读，把 `README.md` 放在包根目录，并按相对路径带上文档、示例清单、请求和模块。在 `jr.yaml` 顶层声明 `resources`：

- `pack` 将资源补入压缩包。与 pnpm 已收录文件同路径时，内容必须一致。映射和生成动作只在作者端处理。
- `build` 将项目和实际用到的提供方资源写入输出目录，`build.json` 的 `resources` 记录路径和 SHA-256。`publish` 保留目录结构和摘要。交付 mini 包时，按原布局把运行所需资源与 `.mjs` 一起复制到空目录，断网用 Node 试跑；缺少依赖时先修复构建，不要求用户安装作者环境。

**保持原路径**时，列出项目内的文件和目录。目录会递归收集，发布前核对其中的文件：

```yaml
resources: [./README.md, ./docs/usage.md, ./images/]
```

**调整路径**时，用 `resources: ./resources.yaml` 指向一份 YAML 或 JSON 映射。键是包内路径，值是相对项目根的源路径。要原样交付映射文件本身，写 `resources: [./resources.yaml]`。

```yaml
README.md: ./docs/start.md
assets/logo.png: ./images/logo.png
```

**按版本生成内容**时，用 `resources: {call: ./resources.ts#prepare}` 指定受信的构建动作。例如：

```ts
export function prepare({ version }: { version: string }) {
  return {
    "README.md": { content: "# Notes " + version + "\n" },
    "assets/logo.png": "./images/logo.png",
  };
}
```

动作接收 `{root, version}`（项目根目录和版本），返回包内路径到源路径或 `{content: 字符串}` 的映射。二进制先在项目内生成文件，再返回路径。[从作者目录安装](installation.md#从作者目录安装)也执行资源准备动作；安装发行清单只取已生成的文件。

三种写法都需遵守以下路径约束：

- 源文件和目录须在项目内，路径不用 `..`，不经符号链接。将 `build` 输出放在独立目录，避开源码和资源。用 `pack` 时把最终压缩包放在递归收集的资源目录之外。
- 包内路径用正斜杠分隔。避免大小写冲突、文件与目录同名，以及占用入口文件、`build.json` 或包根的 `jr.yaml`、`jr.lock`。

## 把固定组合打包成独立入口

`exports.cli`、`exports.actions` 和命令树的 `call` 都可指向 YAML 组合请求。独立打包要求每份请求只含单个 `run`，不带 `tasks`、`variants` 或 `schedule`。可调用本地 JS/TS 函数、固定组合或直接依赖项目在 `exports.actions` 中公开的相应动作。

构建按当前项目选版，把命令树各目标和固定请求用到的函数编入制品。已嵌入的依赖别名记在 `build.json` 的 `embedded` 中，发行时省去对应运行依赖。其他项目依赖仍须指向发行清单。

命令树和固定组合内嵌的动作可用 `slots`、`callbacks` 和 `uses`。本地准入沿用项目额度，内层调用继承外层约束。选中的动作带 `hosted: true` 或命中 `deployment` 时，构建会指出绑定位置；用 [`openProject()`](../packages/runtime/README.md) 按部署调用。含 `declaration` 或 `native` 的动作使用[项目内的动态组合](plugins.md#项目入口)。

**文件输入**：mini 可用 [`input: file`](../plugins/cli/README.md#用文件或标准输入调用动作) 传数据，但不能直接指向声明了槽位或回调的动作，即使样本中只有普通值。让 `call` 指向固定的 YAML 请求，在请求里写明调用目标，用 `{$input: {}}` 读取文件值。若要让数据文件决定调用哪个动作，保留普通 JR 命令树，用插件包交付。

### 在固定组合中传入回调

在空目录中创建以下三个文件。命令 `size` 用普通槽位 `/args` 取得命令行参数，再把第一个参数传给回调 `/measure`。回调路径本身就是槽位，无需再写入 `slots`。

`jr.yaml`：

```yaml
plugins:
  read:
    module: ./text.mjs#read
    slots: [/args]
    callbacks:
      /measure: {schema: {type: string}, resultSchema: {type: integer}}
  count:
    module: ./text.mjs#count
    schema: {type: string, minLength: 1}
    resultSchema: {type: integer, minimum: 0}
exports:
  cli: {size: ./size.yaml}
```

`size.yaml`：

```yaml
run: {$read: {args: {$input: {}}, measure: {$count: {}}}}
```

`text.mjs`：

```js
export async function read({ args, measure }, ctx) {
  const [text] = await ctx.get(args);
  return ctx.call(measure, text);
}

export const count = text => text.length;
```

运行 `global-jr build`，再运行 `node dist/size.mjs hello`，应输出 `5`。只复制 `size.mjs` 到空目录也能运行。

构建时检查回调目标是否已绑定、表达式是否为单键调用且占位为 `{}`。即使分支未选中，目标也要能打包。普通槽位预检原输入；回调的 `{}` 不参加实参校验。只有执行 `ctx.call` 时才按[回调契约](plugins.md#回调参数)检查实参（调用方、目标）和结果（目标、调用方）。例如传入空字符串会在 `$count` 的 `schema` 处失败。见[独立打包工作流](../workflows/build-composition.ts)。

## 运行时与启动参数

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

- `module` 指定[运行时](../plugins/build/standalone.ts)，导出 `runCommand`、`runAction`、`runFixed` 和 `writeTerminal`。命令树使用 `input: file` 时还需导出 `readCommandInput`，由 `runCommand` 接收为第五个参数。构建插件还会把运行时打包进制品，供后续构建使用。只指定 `module` 可将整项简写为路径。`module` 和 `start` 都指向本地 JS/TS 文件，相对路径以清单所在目录为准。
- 省略 `start` 时，制品直接把命令行参数交给命令树并输出终端结果。指定后，启动模块须具名导出 `start(defaultCommand, options)`，自行处理参数和输出。`await defaultCommand(args)` 接收字符串数组，返回含 `stdout`、`stderr` 和 `exitCode` 的结果。多个入口共用制品且包含默认入口时，可从 `defaultCommand.defaultCli` 读取默认入口名。
- `options` 是可选的 JSON 对象，只有指定 `start` 才能填写。填写时作为第二个参数传给启动函数，省略时只传 `defaultCommand`。上例的 [JR 启动模块](../plugins/build/start.ts)按 `environment` 选择最近项目（`nearest`）或全局环境（`global`），并把选择传给管理命令。
- `file` 是可选的输出文件名，须以 `.mjs` 结尾且不含目录。JR 在 `defs.runtime.file` 中声明一次，[构建请求](../requests/build.yaml)直接沿用。[从作者目录安装](installation.md#从作者目录安装)使用内置构建插件，也只打包一次。

用独立的 JR 构建其他项目仍需 Bun 和目标项目的源码依赖。

### 输出文件与入口选择

默认构建按 `buildRuntime.<命令>.file` 确定输出名，省略时用 `<命令>.mjs`。自定义构建请求可用构建动作的 `cli` 映射覆盖输出名。例如 JR 的[构建请求](../requests/build.yaml)中，`$pack` 是[根清单](../jr.yaml)给独立构建动作起的名字，和交付 `.tgz` 的 `global-jr pack` 命令不同。

多个命令树导出指向同一文件时，展开后的命令树、调用目标的绑定、运行时 `module` 和启动模块 `start` 都必须相同，只有启动参数 `options` 可以不同。显式指定同名文件也要满足这些条件。

共享文件启动时按 `JR_INVOKED_AS` 选择本文件对应的公开命令名，传入该命令的启动参数。未设置时使用清单的 `defaultCli`。显式指定的名称不属于本组，或未指定名称且本组没有可用的 `defaultCli`，都拒绝启动。文件名不参与选择。只包含一个命令树入口的制品仍可改名后直接运行，无需设置 `defaultCli`。
