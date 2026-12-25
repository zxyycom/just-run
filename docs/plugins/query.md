# 查询项目、命令和动作

用 `project` 查项目和依赖，用 `plugin` 查公开入口。查询前先选择项目、全局环境、发行源或独立制品。

## 试一次命令和动作

先[准备两个入口](../installation/start.md#运行-jr)。从完整发行版复制整个 [`examples/command-tree/`](../../examples/command-tree/jr.yaml) 目录到空工作目录，保留目录名。在它旁边新建 `app/`，使 `app/jr.yaml` 能通过 `../command-tree/jr.yaml` 找到依赖。

把下面的清单保存为 `app/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    peek: book#cli/notes
```

在 `app/` 运行：

```sh
global-jr plugin list --project .
global-jr project info book --project .
global-jr plugin info peek --path count --project .
jr peek count "Quick start"
```

前两条分别列出使用方和提供方的公开入口：使用方只有命令 `peek`，依赖 `book` 的 `entries` 中有原命令 `notes` 和动作 `count`。

第三条的 `declaration` 指向 `notebook` 的 `notes`。最后一条输出 `11`。

### 查找并调用原动作

要在请求中计数，用依赖别名查提供方的**原动作名**：

```sh
global-jr plugin info count --alias book --kind action --project .
```

结果的 `name` 是 `book.count`。把下面一行保存为 `app/length.yaml`，仍在 `app/` 运行 `global-jr run length.yaml`，返回数组中首项的 `result` 应为 `11`。

```yaml
run: {$book.count: {text: "Quick start"}}
```

这里的 `peek` 只给命令树改名。使用方的 [`exports`](../projects/create.md#路径与可见性) 只公开了 `peek`，因此去掉 `--alias book` 就查不到 `count`。使用方自己的请求仍能调用 `$book.count`。另见[编辑器引用](../../README.md#在另一个项目里复用)。

## 选择查询范围

在含 `jr.yaml` 的项目根目录，用 `plugin` 查使用方的公开入口，用 `project` 查直接依赖及其别名：

```sh
global-jr plugin list --project .
global-jr project list --project .
```

- **查使用方公开的命令或动作**：`global-jr plugin info <入口名> --project .`。
- **查直接依赖**：`global-jr project info <别名> --project .`。即使没有重新导出，也能[按依赖别名查动作](#区分提供方和使用方)。
- **查全局环境**：以上命令省略 `--project .`。不确定工具是否已启用时，先查 `global-jr project list`。

**项目范围**：`--project .` 要求当前目录有 `jr.yaml`，不向上查找。在子目录用 `--project <项目根目录>`。最近项目本身提供 `plugin` 管理命令时，`jr plugin list` 默认查该项目。

查同一来源已下载的另一版 JR 发行依赖时，在 `plugin list` 或 `plugin info` 上加 [`--version 别名@版本`](../installation/releases.md#临时试用)。

**全局范围**：默认全局环境的 `plugin list` 列出依赖提供的命令。若 `JR_HOME/jr.yaml` 自定义了命令，则按该清单的公开入口查询。

例如，已将[笔记项目接入默认全局环境](../installation/dependencies.md#直接使用源码和包)时，用 `global-jr project info notebook` 查项目，用 `global-jr plugin info notes` 查命令，运行 `global-jr notes count "Quick start"` 得到 `11`。

全局子命令优先。工具与管理命令重名时，用 [`global-jr project run <依赖别名> <命令名> …`](../installation/start.md#调用全局工具) 指定工具。

**指定源**：`project` 和 `plugin` 的 `list`、`info` 可用 `--source` 查一个[已配置的源](../installation/releases.md#默认目录与自定义源)，与 `--project` 互斥。

例如，已配置名为 `local` 的源时，用 `global-jr project list --source local` 列项目，用 `global-jr plugin list --source local` 列入口。

HTTPS 源会读取索引和发行清单，外置 Schema 保留引用。查源只读发行声明；要逐层查子命令，取得实际制品后再查。

选定后按项目名和源名[启用工具](../installation/releases.md#按名称安装)，或[在使用方中声明依赖](../installation/releases.md#在本地项目中按名称声明依赖)供本地请求调用。

### 从公开入口查到实际输入

查询不补装依赖、不加载业务模块、不执行示例。要查私有绑定和作者命令，用 [`global-jr project inspect <清单路径>`](../projects/create.md#读取展开后的清单)。

核对实际输入时，只对受信项目[预览请求](../execution/overview.md#从请求得到结果)，预览会加载模块。

## 区分提供方和使用方

`plugin info` 默认按当前范围的实际名称查。加 `--alias` 时只查指定的直接依赖，填提供方的原公开名。查询时 `--alias`、`--source`、`--version` 三者最多选一个。

使用方显式声明了 `exports` 时，按依赖别名查命令会显示提供方目录中的用法。比较[计数示例](#试一次命令和动作)的 `app/` 中两次查询：

- `global-jr plugin info peek --project .` 返回使用方的调用方式 `jr peek`。
- `global-jr plugin info notes --alias book --kind cli --project .` 返回提供方目录 `directory` 和在该目录使用的 `jr notes`。

要在使用方直接用 `jr notes`，就[按该名称挂载命令树](../projects/commands.md#组合已有命令)。若 `app/jr.yaml` 只写 `plugins`，依赖的公开入口[自动带上别名前缀](../projects/create.md#路径与可见性)，此时用 `jr book.notes count "Quick start"`。

在[联调示例](../../examples/plugin-package.md#从源码联调到插件包)的 `app/` 中，用 `global-jr project info lib --project .` 查 `defaultAction`。它是 `route`，所以请求中的 `$lib` 等同于 `$lib.route`。

## 查询交付的命令和来源

先查根命令，按 `commands` 中的名称或别名逐层查。`--path` 只写根命令以后的词，多级路径用空格分隔。以[笔记项目](../../examples/command-tree/jr.yaml)为例，按手里的内容选一组命令。前两条从含 `examples/` 的 JR 资料根目录执行：

```sh
global-jr plugin info notes --project "./examples/command-tree"
global-jr plugin info notes --project "./examples/command-tree" --path "title format"

# 已将构建产物移动并改名，仍用原导出名
global-jr plugin info notes --artifact "./moved tool/renamed.mjs" --path "title format"

# 已在当前全局环境启用发行版
global-jr plugin info notes --path "title format"
```

**独立制品**：`--artifact` 只用于 `plugin info` 查询独立命令树的 `.mjs` 文件。即使文件改名，也填原导出名。

可以加 `--path` 或 `--kind cli`，不能与 `--project`、`--alias`、`--version`、`--source` 或 `--kind action` 并用。查询按需读取内嵌描述，每层上限 8 MiB。复制时保留资源的相对布局。

已启用的发行版按运行时的名称和锁选取制品。带结构化描述的独立命令也能查子命令；普通脚本或旧制品缺少描述时，可查看受信命令的 `--help`，或取得带描述的版本。要用 `别名#cli/命令` 重新挂载，选[源码或插件包](../installation/dependencies.md#直接使用源码和包)。

## 读取查询结果

`plugin list` 返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`project` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。

`project info` 的 `entries` 列出提供方的命令和动作。按声明读取 `defaultCli`、`defaultAction` 和 `defaultService`，分别表示默认命令树、动作和服务入口。

查本地服务声明用 [`global-jr project inspect <提供方清单>`](../projects/manifest.md#声明服务入口)；通过使用方别名接入时查[接入预览](../service/attachments.md#选择实现与换版)，实际启用情况查 [`global-jr service manage inspect`](../hosting/management.md#管理服务)。

查已接入的项目时，`alias` 对应使用方清单里的别名，`directory` 指向[本机资料](../installation/start.md#查阅本机文档)所在的实际目录。路径引用的 `source` 是清单路径；JR 发行依赖显示源名或清单地址；包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

`plugin info` 只匹配一项时返回对象；命令和动作同名或多个项目命中时返回数组。用 `--kind cli` 或 `--kind action` 消除同名歧义；`--path` 隐含 `cli`。字段按声明提供：

| 要看什么 | 读取什么 |
| --- | --- |
| 实际名称与来源 | `name` 是查询范围内的入口名。`declaration` 给出原项目、版本、声明名和规范路径；命令挂载还会标明别名、原路径 |
| 结构化命令 | `invocation` 给出当前入口的调用方式；`path`、`aliases` 和 `commands` 列出路径、别名和直接子命令。参数看 `mode`、`syntax`、`positional`、`options`、`exclusive`；文件和管道的用法看 `help` 与 `examples` |
| 动作 | `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。没有声明的约束不猜测。按[笔记示例](../projects/create.md#从查询结果替换回调)替换一步 |
| 试用输入 | `help` 与该节点的 [`examples`](../projects/create.md#查公开入口) |
| 调用目标 | `binding` 标明模块、请求或命名动作，只公开可对外引用的动作名。`location.environment` 是绑定清单路径或构建时已固定的 `embedded` |
| 实际制品 | `location.entry`、`project` 和 `version` 确认 JR 选中的入口，PATH 中同名工具的优先级由终端决定。共享制品返回 `location.invokedAs` 时，直接用 Node 启动前将 `JR_INVOKED_AS` 设为该值 |
| 随包资源 | 把 `resources` 的相对路径接到 `resourceRoot` 下再传给命令。生成式资源的完整清单以[打包或构建结果](../distribution/resources.md#核对公开资源)为准 |

在[笔记项目](../../examples/command-tree/jr.yaml)中，用 `global-jr plugin info count --project .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。

要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](../../plugins/cli/README.md#给命令写帮助和示例)。

## 在请求中查询指定项目描述

将 [Declarations](../../plugins/declarations/jr.yaml) 作为依赖绑定后，调用 `$别名.describe`，输入 `{file: 清单绝对路径}`。结果包括项目身份、默认入口和 `entries` 公开入口摘要。需要详情时调用 `$别名.entry`，输入同一 `file`、公开入口 `name`，可选 `kind` 和命令子路径 `path`（字符串数组）。`documentation.status` 为 `available` 时，`entry` 是实际可读的绝对路径；`unavailable` 表示默认入口不存在或不可读，`unknown` 表示该来源没有足够信息确认。源码的默认入口是清单同目录的 `README.md`；打包或构建时，静态资源映射决定它在交付目录中的位置。未提供该资源时为 `unavailable`；生成式资源在构建后没有可确认的来源映射，以及旧制品没有映射记录时为 `unknown`。管理动作的 `project info` 对已安装依赖复用同一描述，先按别名选择实际来源和版本。发行源的远程摘要没有本机阅读入口，状态为 `unknown`。

独立命令查询返回的 `documentation` 以制品携带的入口映射为准；旧制品未携带映射时为 `unknown`，不会把资源列表中的任意 Markdown 猜成入口。查询不运行被查项目的业务模块、设置或资源生成器。
