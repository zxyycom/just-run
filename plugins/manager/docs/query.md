# 查依赖和入口，按别名运行命令

下表使用默认的 [`global-jr`](../../launcher/README.md#临时使用两个命令)。在使用方根目录运行，`book` 是这份清单给直接依赖取的别名。

| 想知道什么 | 命令 |
| --- | --- |
| 接入了什么，[实际选中哪一版](#读取查询结果)？ | `global-jr deps --in .` 列直接依赖，`global-jr deps book --in .` 查来源和入口 |
| [自己向外提供什么](#试一次命令和动作)？ | `global-jr show --in .` 列公开入口，`global-jr show peek --in .` 查详情 |
| [依赖还提供什么](#查找并调用原动作)？ | `global-jr show --in . --from book` 看提供方的列表，`--kind action` 只查动作 |
| [怎样调用依赖的原命令](#调用直接依赖的命令)？ | `global-jr exec --in . --from book -- notes count "Quick start"` |
| [清单展开后写了什么](#读取展开后的清单)？ | `global-jr inspect --in .` 看声明，含私有绑定和作者命令 |

`deps`、`show`、`inspect` 不补装依赖、不加载业务模块、不执行示例。**`exec` 会执行目标命令，只用于受信依赖。**

- 要查全局环境或发行源，先[选择查询范围](#选择查询范围)。只有独立命令文件时，[按原导出名查制品](#查询交付的命令和来源)。
- 要在请求中按别名选来源和版本，用[管理动作](../README.md#在请求中查询依赖)。已有清单绝对路径时，可直接用 [Declarations](../../declarations/README.md) 的 `describe` 查概况、`entry` 查入口、`documentation` 批量定位说明。
- 使用旧的 `project` 或 `plugin` 命令时，先[迁移脚本和结果字段](../../../docs/releases/upgrade.md#迁移旧脚本)。

## 试一次命令和动作

将同版源码或完整发行版中的 [`examples/command-tree/`](../../../examples/command-tree/jr.yaml) 整个目录复制到空工作目录，保留目录名。在它旁边新建 `app/`，保存以下清单为 `app/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    peek: book#cli/notes
```

确认副本受信后，在 `app/` 运行：

```sh
global-jr show --in .
global-jr deps book --in .
global-jr show peek --path count --in .
jr peek count "Quick start"
```

第一条只列出命令 `peek`。第二条返回 `alias: book`、`name: notebook` 和实际目录 `directory`，`entries` 中有原命令 `notes` 和动作 `count`。

第三条查的是 `app` 公开的 `peek count`。对照三处来源：

| 结果字段 | 本例的值 | 说明 |
| --- | --- | --- |
| `provider` | `app` | 以 `peek` 公开命令的项目，未声明 `name` 时取目录名 |
| `declaration.provider` | `notebook` | 原命令 `notes` 的声明方；`declaration.alias` 是 `book`，`declaration.path` 是 `["count"]` |
| `binding.provider` | `notebook` | 实际绑定的 `count` 动作来自这里；换成另一依赖的动作时可与声明方不同 |

最后一条运行挂载后的命令，输出 `11`。

### 查找并调用原动作

要在请求中计数，用依赖别名查提供方的**原动作名**：

```sh
global-jr show count --from book --kind action --in .
```

`global-jr show --in . --from book --kind action` 列出原名 `count`；点名查询返回 `alias: book`、`name: book.count` 和 `declaration.name: count`。

把下面一行保存为 `app/length.yaml`，仍在 `app/` 运行 `global-jr run length.yaml`，返回数组中首项的 `result` 应为 `11`。

```yaml
run: {$book.count: {text: "Quick start"}}
```

`peek` 只给命令树改名。使用方没有公开 `count`，去掉 `--from book` 就查不到它。

若像[编辑器示例](../../../README.md#在另一个项目里复用)一样只保留 `plugins`，`global-jr show --in .` 返回 `[]`，但按别名查询和调用 `$book.count` 都不变。

## 区分提供方和使用方

在[计数示例](#试一次命令和动作)的 `app/` 中，对同一个命令查两次：

- `global-jr show peek --in .` 返回使用方的调用方式 `jr peek`。
- `global-jr show notes --from book --kind cli --in .` 返回提供方目录 `directory` 和在**该目录**使用的 `jr notes`。这不是让你在 `app/` 里运行 `jr notes`。

需要自己的命令名才[挂载命令树](../../../docs/composition/commands.md#组合已有命令)。要在 `app/` 原地运行提供方的命令，用下面的 `exec`。

## 调用直接依赖的命令

先查别名，再按提供方的**根命令名**执行。仍在 `app/` 运行，哪怕清单里只有 `plugins` 也可以：

```sh
global-jr deps --in .
global-jr show --in . --from book --kind cli
global-jr exec --in . --from book -- notes count --help=cli
global-jr exec --in . --from book -- notes count "  Notes  "
```

前两条分别找到 `book` 和 `notes`。第三条显示从使用方目录可复制的命令行，包含 `global-jr exec --in . --from book -- notes count "Quick start"`。最后一条输出 `5`。

- **选择依赖**：`--in .` 选使用方，`--from book` 必填，只接受该使用方的直接依赖别名。省略 `--in` 时沿用[当前命令环境](#选择查询范围)。指定目录、别名或命令找不到时直接报错，不改查同名全局工具。
- **选择命令**：`notes` 是提供方公开的根命令名，即使它是 `defaultCli` 也不能省略。不要写使用方的挂载名 `peek`，也不要拼成 `book.notes`。
- **转交参数**：把 `exec` 的选项放在根命令名前。分隔符 `--` 可以省略。从根命令名之后开始，`--help`、`--in`、后续的 `--` 和空字符串等都原样交给目标。`exec` 不切换工作目录，保留目标的标准输出、标准错误和退出码。
- **临时选版**：要[试用同源已下载的发行版](../../install/docs/releases.md#临时试用)，在根命令名前同时传 `--in . --version 2.0.0`。只写精确版本，不加别名前缀。选择只作用于该直接依赖，不改锁，也不传给它的依赖。

## 选择查询范围

**指定目录**：`--in DIR` 只查该目录的 `jr.yaml`，不向上找，也不切换工作目录。目录相对调用位置解析，不能用 `--in` 指向全局环境。在子目录中把 `.` 换成使用方根目录。

- `deps [别名]` 查直接依赖，不列私有模块或普通 Node 库。先匹配别名，也可用声明名或包名；匹配多项时改用别名。缺席的可选包不出现在列表中，点名仍报错。
- `show [名称]` 默认查本层公开名。用 `--from 别名` 查直接依赖的原公开名，不要求本层转导。`--kind cli` 或 `--kind action` 可限定列表和详情的种类。只查本地动作时不展开无关的命令引用。
- `show <根命令名> --path "title format"` 查子命令。只把根命令之后的词写成一个字符串，多级用空格分隔。`--path` 隐含 `--kind cli`，不能用于动作。
- `show --version` [临时选版](../../install/docs/releases.md#临时试用)时，带 `--from` 就和 [`exec`](#调用直接依赖的命令) 一样，必须指定 `--in`，版本只填精确值。不带 `--from` 时用 `别名@精确版本`；只有一个直接依赖时可省略 `别名@`。选版不会公开依赖的入口。

**省略目录**：`deps`、`show` 和 `exec` 沿用当前命令环境。用 `global-jr` 时查全局，即使当前目录有清单。若本地清单自己提供这些命令，用 `jr` 调用时选本地环境。[`inspect` 的默认范围不同](#读取展开后的清单)。

默认全局环境的 `show` 列出已接入工具的公开命令。自定义了全局命令树时，以该清单公开的入口为准。要查全局工具的动作，先用 `global-jr deps` 找别名，再用 `global-jr show --from <别名> --kind action`。

例如，全局[接入笔记工具](../../install/docs/dependencies.md#直接使用源码和包)后，用 `global-jr deps notebook` 核对来源，再运行 `global-jr notes count "Quick start"` 得到 `11`。与管理命令重名时，用 `global-jr exec --from notebook -- notes count "Quick start"` 点名依赖。

### 查询发行源

用 `--source` 代替 `--in` 查询一个[已配置的源](../../install/docs/releases.md#默认目录与自定义源)，不与 `--from` 或 `--version` 并用。假设本机源 `local` 收录了 `stamp`：

```sh
global-jr deps --source local
global-jr deps stamp --source local
global-jr show --source local --kind action
```

前两条按发行名查列表和详情，第三条跨发行清单列动作。查源只读发行声明；HTTPS 源会联网读取索引和清单，外置 Schema 保留引用。查子命令需取得实际制品。

确认来源后再[启用工具](../../install/docs/releases.md#按名称安装)或[在使用方声明依赖](../../install/docs/releases.md#在本地项目中按名称声明依赖)。

## 读取展开后的清单

`inspect` 查一份本地清单，不查发行源。进入[计数示例](#试一次命令和动作)的 `app/`，比较以下三条命令：

```sh
global-jr inspect
global-jr inspect ../command-tree/jr.yaml
global-jr inspect --in ../command-tree
```

- **省略目标**：即使使用 `global-jr`，也从工作目录向上找最近的 `jr.yaml`。第一条读的是 `app/jr.yaml`，能看到 `plugins.book` 和 `exports.cli.peek`，挂载引用仍是 `book#cli/notes`。
- **指定目标**：文件名与 `--in` 二选一，相对路径从工作目录算起。`--in` 只读指定目录的 `jr.yaml`。后两条都读笔记清单，返回展开后的 JSON，顶层没有 `defs`。`exports.cli.notes.commands.title` 已是整组命令，`exports.actions.count.module` 仍是 `./text.mjs#count`，相对笔记清单定位。

`inspect` 也会检查未用定义的展开错误。点名 `show` 成功不表示整份清单都能展开。反过来，`inspect` 能读到的私有绑定和自定义字段也不一定是公开入口。要核对实际调用的输入，只对受信项目[预览请求](../../local/README.md#核对预览和运行结果)，预览会加载模块。

## 查询交付的命令和来源

先查根命令，再按 `commands` 中的名称或别名逐层查。以[笔记项目](../../../examples/command-tree/jr.yaml)为例，按手里的内容选一组命令。前两条从含 `examples/` 的 JR 资料根目录执行：

```sh
global-jr show notes --in "./examples/command-tree"
global-jr show notes --in "./examples/command-tree" --path "title format"

# 已将构建产物移动并改名，仍用原导出名
global-jr show notes --artifact "./moved tool/renamed.mjs" --path "title format"

# 已在当前全局环境启用发行版
global-jr show notes --path "title format"
```

**独立制品**：`--artifact` 只用于 `show` 查询独立命令树的 `.mjs` 文件。即使文件改名，也填原导出名。

可以加 `--path` 或 `--kind cli`，不能与 `--in`、`--from`、`--version`、`--source` 或 `--kind action` 并用。查询按需读取内嵌描述，每层上限 8 MiB。复制时保留资源的相对布局。

已启用的发行版按运行时的名称和锁选取制品。带结构化描述的独立命令也能查子命令；普通脚本或旧制品缺少描述时，可查看受信命令的 `--help`，或取得带描述的版本。要用 `别名#cli/命令` 重新挂载，选[源码或插件包](../../install/docs/dependencies.md#直接使用源码和包)。

## 读取查询结果

`show` 不带名称时返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`provider` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。

`deps` 不带别名时返回依赖摘要数组。`deps <别名>` 返回单个对象，其中 `entries` 列出提供方的命令和动作。
详情中的 `defaultCli`、`defaultAction` 和 `defaultService` 分别表示默认命令树、动作和服务入口，只读取实际返回的字段。例如在[联调示例](../../../examples/plugin-package.md#从源码联调到插件包)的 `app/` 中，`global-jr deps lib --in .` 返回 `defaultAction: route`，请求中的 `$lib` 就等同于 `$lib.route`。

查本地服务声明用 [`global-jr inspect <提供方清单>`](../../../docs/composition/manifest.md#声明服务入口)；通过使用方别名接入时查[接入预览](../../service/docs/operations/attachments.md#选择实现与换版)，实际启用情况查 [`global-jr service manage inspect`](../../service/docs/operations/management.md#管理服务)。

若 `documentation.status` 为 `available`，打开 `documentation.entry` 阅读本版说明。独立命令只认制品内记录的入口映射；查发行源时没有本机阅读入口，状态为 `unknown`。

已接入依赖的 `alias` 对应使用方清单里的别名，`directory` 指向实际目录。按 `source` 区分来源：

- 源码按清单路径定位，JR 发行依赖显示源名或清单地址。
- 包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

`show <名称>` 找不到入口时报错，匹配一项时返回对象，多项时返回数组。同名命令和动作用 `--kind` 区分。跨项目同名时还要核对 `provider`。字段按声明提供：

| 要看什么 | 读取什么 |
| --- | --- |
| 实际名称与来源 | `name` 是查询范围内的入口名。`provider` 是公开入口的提供方，`declaration` 给出原声明方、版本和声明名。结构化命令的规范路径和挂载别名见[查询示例](#试一次命令和动作) |
| 结构化命令 | `invocation` 给出当前入口的调用方式；`path`、`aliases` 和 `commands` 列出路径、别名和直接子命令。参数看 `mode`、`syntax`、`positional`、`options`、`exclusive` |
| 动作 | `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。没有声明的约束不猜测。按[笔记示例](../../../docs/composition/exports.md#从查询结果替换回调)替换一步 |
| 试用输入 | `help` 与该节点的 [`examples`](../../../docs/composition/manifest.md#编写入口示例)。动作示例仍用提供方的名字，跨清单复用时别忘了给[回调加上别名](../../../docs/composition/exports.md#从另一份清单调用动作) |
| 结构化命令的调用目标 | 有调用目标的节点可查 `binding.kind`（模块、请求或动作）、`binding.provider` 和 `binding.version`。`binding.action` 只给出可公开引用的动作名。`location.environment` 是绑定清单路径或构建时已固定的 `embedded` |
| 实际制品 | `location.entry`、`provider` 和 `version` 确认 JR 选中的入口，PATH 中同名工具的优先级由终端决定。共享制品返回 `location.invokedAs` 时，直接用 Node 启动前将 `JR_INVOKED_AS` 设为该值 |
| 随包资源 | 把 `resources` 的相对路径接到 `resourceRoot` 下再传给命令。生成式资源的完整清单以[打包或构建结果](../../build/docs/resources.md#核对公开资源)为准 |

在[笔记项目](../../../examples/command-tree/jr.yaml)中，用 `global-jr show count --kind action --in .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。

要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](../../cli/README.md#给命令写帮助和示例)。
