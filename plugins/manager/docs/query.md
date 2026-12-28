# 查依赖和入口，按别名运行命令

还不知道入口名时，先[按关键词或能力声明搜索](search.md)。已知别名或入口名，在使用方根目录用 [`global-jr`](../../launcher/README.md#临时使用两个命令) 查询。下表用 `book` 表示直接依赖的别名。

| 要查什么 | 命令 | 从结果看什么 |
| --- | --- | --- |
| 接入了哪些工具 | `global-jr deps --in .` | 直接依赖的别名、版本和来源 |
| 某个工具提供什么 | `global-jr deps book --in .` | [实际目录、入口和本版说明](#读取查询结果) |
| 搜索命中的插件是哪一版 | `global-jr show notebook --kind plugin --from book --in .` | 别名 `book` 下名为 `notebook` 的插件概况，可沿用搜索时的临时版本 |
| 本项目向外公开什么 | `global-jr show --in .` | 本层公开名；`[]` 表示没有公开命令或动作，仍可使用依赖 |
| 依赖向外公开什么 | `global-jr show --from book --in .` | [提供方的原名](#区分提供方和使用方)，可据此[运行命令](#调用直接依赖的命令)或[调用动作](#查找并调用原动作) |
| 清单里还声明了什么 | `global-jr inspect --in .` | [展开后的清单](#读取展开后的清单)，含私有绑定和作者命令 |

`deps`、`show`、`inspect` 不补装依赖、不加载业务模块、不执行示例。**`exec` 会运行目标命令，只用于受信依赖。**

查全局环境或临时选版，先[选择查询范围](#选择查询范围)。未接入工具时可[查发行源](#查询发行源)或[查独立制品](#查询交付的命令和来源)。在请求或 Node 中取得查询结果，用 [Manager 的查询动作或函数](../README.md#选择入口)。

## 试一次命令和动作

从本版 [README](../../../README.md) 所在目录复制整个 [`examples/command-tree/`](../../../examples/command-tree/jr.yaml) 到空工作目录。在副本旁新建 `app/`，把下列内容保存为 `app/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    peek: book#cli/notes
```

进入 `app/`，对照依赖和本层的公开入口：

- `global-jr deps book --in .` 返回 `name: notebook`，`entries` 中有命令 `notes` 和动作 `count`。
- `global-jr show --in .` 只列出 `peek`，因为使用方只[挂载了命令树](../../../docs/composition/commands.md#组合已有命令)。

### 区分提供方和使用方

在 `app/` 对同一条命令查两次。若结果含 `directory`，`invocation` 中的写法适用于该目录：

| 查谁的公开名 | 命令 | 调用位置和写法 |
| --- | --- | --- |
| 使用方 | `global-jr show peek --path count --in .` | 在 `app/` 用 `jr peek count` |
| 提供方 | `global-jr show notes --from book --path count --in .` | 在 `directory` 指向的 `command-tree/` 用 `jr notes count` |

从第一条结果追溯 `peek count` 的来源：

- `provider: app` 是公开 `peek` 的项目，未声明名称时取目录名。
- `declaration` 指向原声明：`provider: notebook`、`name: notes`、`alias: book`、`path: ["count"]`。
- `binding.provider` 是实际调用目标的提供方，本例也是 `notebook`，绑定其他项目的动作时可与声明方不同。

确认副本受信后，在 `app/` 运行 `jr peek count "Quick start"`，应输出 `11`。

### 查找并调用原动作

在 `app/` 用原名查动作：`global-jr show count --from book --kind action --in .`。
详情返回 `alias: book`、`declaration.name: count` 和请求中使用的 `name: book.count`。

把下面一行保存为 `app/length.yaml`。确认项目受信后，在 `app/` 运行 `global-jr run length.yaml`，首项回执的 `result` 应为 `11`：

```yaml
run: {$book.count: {text: "Quick start"}}
```

即使使用方[只声明 `plugins`](../../../docs/composition/exports.md#从另一份清单调用动作)，也可这样查询和调用。去掉 `--from book` 查的是本层公开动作，本例查不到 `count`。

## 调用直接依赖的命令

在[示例](#试一次命令和动作)的 `app/` 中，用 `global-jr show --from book --kind cli --in .` 找到原命令 `notes`。只要已绑定受信依赖，就能在使用方目录运行它，无需挂载：

```sh
global-jr exec --in . --from book -- notes count --help=cli
global-jr exec --in . --from book -- notes count "  Notes  "
```

第一条的[命令行示例](../../cli/README.md#给命令写帮助和示例)沿用 `global-jr exec --in . --from book -- notes count` 这条路径。第二条输出 `5`。

- **选依赖**：用 `--in` 选使用方，省略时沿用[当前命令环境](#选择查询范围)。`--from` 必填，只接受直接依赖别名。目录、别名或命令找不到时直接报错，不改查同名全局工具。
- **选命令**：填提供方公开的根命令名 `notes`，即使它是 `defaultCli` 也要写。不要填挂载名 `peek` 或拼成 `book.notes`。
- **转交参数**：把 `exec` 的选项放在根命令名前，可用 `--` 分隔。命令名后的 `--help`、`--in`、后续的 `--` 和空字符串等原样转交。保留工作目录、标准输出、标准错误和退出码。

## 选择查询范围

`--in DIR` 只选该目录的 `jr.yaml`，不向上找，也不切换工作目录。相对路径从调用位置算起，不能用 `--in` 指向全局目录。

省略 `--in` 时，`deps`、`show`、[`search`](search.md#限定范围) 和 `exec` 沿用[当前命令环境](../../launcher/README.md#确认用的是哪一份-jr)。`global-jr` 选全局，哪怕当前目录有清单；若项目自己提供这些命令，用 `jr` 调用时选本地。[`inspect` 按文件查找](#读取展开后的清单)。

默认的 `global-jr show` 列出全局工具的公开命令，自定义全局命令树时以该清单为准。
查全局工具的动作，先用 `global-jr deps` 找别名，再用 `global-jr show --from <别名> --kind action`。

| 要缩小的范围 | 规则 |
| --- | --- |
| 直接依赖 | `deps [别名]` 不列私有模块或普通 Node 库。先匹配别名，也可用声明名或包名；多项匹配时改用别名。缺席的可选包不列出，点名仍报错 |
| 本地插件 | `show <插件名> --kind plugin` 只查本层，加 `--from 别名` 只查该绑定。插件名取搜索结果的 `name`，不是别名；不能与 `--path`、`--source` 或 `--artifact` 并用 |
| 公开入口 | `show [名称]` 查本层，加 `--from 别名` 查直接依赖。列表和详情都能用 `--kind cli` 或 `--kind action` 筛选。只查本地动作时不展开无关命令引用 |
| 子命令 | `show <根命令名> --path "title format"` 只把根命令之后的词写成一个字符串。`--path` 隐含 `--kind cli`，只用于命令 |

[临时选版](../../install/docs/releases.md#临时试用)只适用于已锁定的 JR 发行依赖，候选须同源且已下载。本次选择不改锁，不传给子项目，也不改变入口的公开范围。

- `show --from` 和 `exec` 临时选版时，必须显式传 `--in`，版本只写精确值，如 `--in . --version 2.0.0`。放在 `exec` 的根命令名前。
- 不带 `--from` 时，只有查公开入口的 `show` 可临时选版。写 `--version 别名@精确版本`，只有一个直接依赖时可省略 `别名@`。

### 按项目核对宿主要求

`deps`、`show` 和 [`search`](search.md#限定范围) 中的 [`runtime`](../../../docs/composition/manifest.md#核对-jr-宿主版本) 只代表本层要求。沿调用路径逐层与 [`global-jr check` 的 `jr`](../../launcher/README.md#检查运行环境) 比较。
没有公开入口时，用 [`global-jr inspect --in .`](#读取展开后的清单) 查本层清单。

在[挂载示例](#试一次命令和动作)中，只给 `command-tree/jr.yaml` 顶层加 `runtime: 0.3.0`。在 `app/` 核对 `jr peek count "Quick start"` 的要求：

| 查询 | 看哪里 |
| --- | --- |
| `global-jr show peek --path count --in .` | `provider: app`，顶层没有 `runtime`；按 `declaration.alias: book` 继续查 |
| `global-jr deps book --in .` | `notebook` 要求 `runtime: 0.3.0` |
| `global-jr show notes --from book --in .` | 原命令也显示这项要求 |

对 JR 发行依赖，`deps` 显示锁定版。临时选版用 [`show --from` 指定同一版](#选择查询范围)。

### 为什么能列出入口，却查不到详情？

`show` 列出本层、全局环境或直接依赖的可见入口时，要确定来源、版本和挂载名并检查重名。按锁查询还会核对缓存锁和安装清单。

假设 `book` 的 `count` 动作引用了一份外置 Schema，只有这份契约文件缺失：

- `global-jr show --from book --in .` 仍列出 `count`。列表不解析动作契约，但若缺失的文件还提供入口名或说明，列表也会失败。
- `global-jr show count --from book --kind action --in .` 报告缺失文件。仍可查其他动作；若有同名命令，用 `--kind cli` 单查。

点查已安装版本只核对详情所需的制品，如动作的外置契约或命令的 `.mjs`。安装和调用另行检查实际制品。

### 查询发行源

用 `--source` 指定[已配置的源](../../install/docs/releases.md#默认目录与自定义源)，不能与 `--in`、`--from` 或 `--version` 并用。HTTPS 源会联网读取索引和清单。

假设本机源 `local` 收录了 `stamp`：

- `global-jr deps --source local` 列发行项目，`global-jr deps stamp --source local` 按发行名查详情。
- `global-jr show --source local --kind action` 跨发行清单列动作。查源时外置 Schema 保留引用，查子命令需取得实际制品。

## 读取展开后的清单

`inspect` 输出一份本地清单展开后的 JSON。在[示例](#试一次命令和动作)的 `app/` 比较：

- `global-jr inspect` 从工作目录向上找最近的 `jr.yaml`。这里读到 `plugins.book`，`exports.cli.peek` 仍是挂载引用 `book#cli/notes`。
- 指定文件与目录二选一：`global-jr inspect ../command-tree/jr.yaml` 与 `global-jr inspect --in ../command-tree` 都读笔记清单。

展开后的笔记清单没有顶层 `defs`。`exports.cli.notes.commands.title` 已是子树，`exports.actions.count.module` 仍是相对笔记清单的 `./text.mjs#count`。

`inspect` 也检查未用定义的展开错误，点名 `show` 成功只说明选中的入口可查。要核对实际输入，只对受信项目[预览请求](../../local/README.md#核对预览和运行结果)，预览会加载模块。

## 查询交付的命令和来源

已接入的发行版用 `show` 按运行时的名称和锁查询。只有[独立命令树](../../build/docs/artifacts.md#分发命令树)时，用 `--artifact` 直接读 `.mjs`。即使把笔记制品移到下例位置并改名，仍填原导出名 `notes`：

```sh
global-jr show notes --artifact "./moved tool/renamed.mjs" --path "title format"
```

结果的 `path` 应为 `["title","format"]`。只知道根命令时，先省略 `--path`，再按 `commands` 中的名称或别名逐层查。

`--artifact` 只查命令，可加 `--kind cli`，不能与 `--in`、`--from`、`--version` 或 `--source` 并用。

- **入口**：用 `provider`、`version` 和 `location.entry` 核对 JR 选中的制品。直接输入同名短命令时，另查[终端实际命中的文件](../../install/docs/commands.md#选择路径配置)。
- **共享文件**：返回 `location.invokedAs` 时，直接用 Node 启动要为本次调用设置 `JR_INVOKED_AS`，取该字段的值。
- **资源**：把 `resources` 中的相对路径接到 `resourceRoot` 下。复制时保留相对布局；生成式资源以[实际打包或构建结果](../../build/docs/resources.md#核对公开资源)为准。

查询按需读取内嵌描述，每层上限 8 MiB。普通脚本或旧制品缺少描述时，可查看受信命令的 `--help` 或取得带描述的版本。要重新挂载命令树，需[源码或插件包](../../../docs/composition/commands.md#选择挂载范围)。

## 读取查询结果

**依赖**：`deps` 返回摘要数组，点名返回单个对象。已接入的依赖用 `alias` 标明使用方的别名，详情中的 `directory` 指向实际目录。

- `source` 为源码清单路径、发行源名或清单地址。包依赖显示 `pnpm:包名`，实际包版本看 `packageVersion`，可与 JR 清单的 `version` 不同。
- `entries` 列命令和动作。笔记工具返回 `defaultAction: count`，所以请求中 `$book` 等同于 `$book.count`。
- `defaultCli` 和 `defaultService` 分别表示默认命令树和服务入口。要确认服务实际启用了什么，查[目标实例的绑定](../../service/docs/operations/management.md#检查目标服务)。
- 用 `deps <别名>` 查插件首页。列表不读资料，查发行源时状态为 `unknown`。

**插件**：`show <插件名> --kind plugin` 返回清单路径 `file`、目录、名称、版本、说明、插件自己的示例（若有）和公开入口 `entries`。只有模块的插件也能查到，`entries` 为空。

插件概况、依赖详情和独立命令制品的详情都用 `documentation` 标明[本版首页](../../declarations/README.md#阅读入口)。`status` 为 `available` 时打开 `entry` 指向的文件，有章节时可用 `link` 跳转。

**入口**：普通 `show` 返回[入口摘要](../../declarations/README.md#选择源码入口)数组，含 `kind`、`name`、`provider`、`version`、`description`。
有 `runtime` 时[按项目核对宿主要求](#按项目核对宿主要求)。查发行源时另有 `source`，版本取发行项目的版本。

`show <名称>` 匹配一项返回对象，多项返回数组，找不到时报错。同名命令和动作用 `--kind` 区分，跨项目同名再核对 `provider`。

| 想确认什么 | 详情中按声明读取 |
| --- | --- |
| 谁提供了入口 | `name` 和 `provider` 是当前公开名和提供方；`declaration` 记录[原声明名、提供方和版本](#区分提供方和使用方) |
| 从哪一页读起 | `docs.status` 为 `available` 时用 `docs.link` 或 `docs.entry`。没有 `docs` 时，可从[搜索结果查所属插件](search.md#逐项查契约示例和同版说明)，独立命令制品则看 `documentation` |
| 命令怎样调用 | `invocation` 给出调用方式。结构化命令的路径和下级看 `path`、`aliases`、`commands`，参数看 `mode`、`syntax`、`positional`、`options`、`exclusive` |
| 命令调用谁 | 有调用目标时，`binding` 给出 `kind`（模块、请求或动作）、`provider` 和 `version`；`binding.action` 只给公开动作名。`location.environment` 是绑定清单路径或 `embedded` |
| 动作有什么约束 | 看[动作契约](../../actions/docs/contracts.md#动作字段)中的 `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。未声明的约束保持未知 |
| 哪里有补充说明 | `help` 可来自[类型生成的参数说明](../../actions/docs/contracts.md#从声明生成帮助和校验规则)或旧声明。命令树的用法看 [`--help`](../../cli/README.md#给命令写帮助和示例) |
| 怎样试用 | 看该节点的 [`examples`](../../../docs/composition/manifest.md#编写入口示例)。动作示例保留提供方的名字，跨清单调用时要[给回调加别名](../../../docs/composition/exports.md#从另一份清单调用动作) |
| 实际文件在哪里 | 按[交付的命令和来源](#查询交付的命令和来源)核对 `location.entry`、`resourceRoot` 和 `resources` |
