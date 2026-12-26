# 查依赖、命令和动作

| 想知道什么 | 在使用方根目录运行 |
| --- | --- |
| 接入了什么，实际选中哪一版？ | `global-jr deps --in .` 列直接依赖，`global-jr deps book --in .` 查别名 `book` 的来源和入口 |
| 自己向外提供什么？ | `global-jr show --in .` 列公开入口，`global-jr show peek --in .` 查详情 |
| 依赖还提供什么？ | `global-jr show --in . --from book` 看提供方的列表，`--kind action` 只查动作 |
| 怎样调用依赖的原命令？ | `global-jr exec --in . --from book -- notes count "Quick start"` |
| 清单展开后写了什么？ | `global-jr inspect --in .` 看声明，含私有绑定和作者命令 |

[试一次命令和动作](#试一次命令和动作) · [选择查询范围](#选择查询范围) · [读取查询结果](#读取查询结果) · [迁移旧脚本](#迁移旧脚本)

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

依赖的列表用原名 `count`；点名查询返回 `alias: book`、`name: book.count` 和 `declaration.name: count`。

把下面一行保存为 `app/length.yaml`，仍在 `app/` 运行 `global-jr run length.yaml`，返回数组中首项的 `result` 应为 `11`。

```yaml
run: {$book.count: {text: "Quick start"}}
```

`peek` 只给命令树改名。使用方没有公开 `count`，去掉 `--from book` 就查不到它。

若像[编辑器示例](../../README.md#在另一个项目里复用)一样只保留 `plugins`，`global-jr show --in .` 返回 `[]`，但按别名查询和调用 `$book.count` 都不变。

## 选择查询范围

**指定目录**：`--in DIR` 只查该目录的 `jr.yaml`，不向上找，也不切换工作目录。在子目录中把 `.` 换成使用方根目录。指定目录、别名或入口不存在时直接报错。

- `deps [别名]` 查直接依赖，不列私有模块或普通 Node 库。先匹配别名，也可用声明名或包名；匹配多项时改用别名。缺席的可选包不出现在列表中，点名仍报错。
- `show [名称]` 默认查本层公开名。加 `--from 别名` 查这个直接依赖的原公开名，不要求本层转导。加 `--kind cli` 或 `--kind action` 可限定列表和详情的种类。
- [临时试用已下载的版本](../installation/releases.md#临时试用)：`show` 用 `--version 别名@版本`；已经用 `--from` 点名时，必须显式指定 `--in`，版本只填精确值。两种方式都不改锁。

**省略目录**：`deps`、`show` 和 `exec` 沿用当前命令环境。用 `global-jr` 时查全局，即使当前目录有清单。若本地清单自己提供这些命令，用 `jr` 调用时选本地环境。

默认全局环境的 `show` 列出已接入工具的公开命令。自定义了全局命令树时，以该清单公开的入口为准。

要查全局工具的动作，先用 `global-jr deps` 找别名，再用 `global-jr show --from <别名> --kind action`。

例如，全局[接入笔记工具](../installation/dependencies.md#直接使用源码和包)后，用 `global-jr deps notebook` 核对来源，再运行 `global-jr notes count "Quick start"` 得到 `11`。与管理命令重名时，[用 `exec` 点名依赖](../installation/start.md#调用全局工具)。

**指定发行源**：用 `--source` 代替 `--in` 查询一个[已配置的源](../installation/releases.md#默认目录与自定义源)，不与 `--from` 或 `--version` 并用。假设本机源 `local` 收录了 `stamp`：

```sh
global-jr deps --source local
global-jr deps stamp --source local
global-jr show --source local --kind action
```

前两条按发行名查列表和详情，第三条跨发行清单列动作。查源只读发行声明；HTTPS 源会联网读取索引和清单，外置 Schema 保留引用。查子命令需取得实际制品。

确认来源后再[启用工具](../installation/releases.md#按名称安装)或[在使用方声明依赖](../installation/releases.md#在本地项目中按名称声明依赖)。

### 从公开入口查到实际输入

查询不补装依赖、不加载业务模块、不执行示例。查本地动作时，`show --kind action` 不展开无关的命令引用。

要检查整份声明的展开结果，用 [`global-jr inspect <清单路径>`](../projects/create.md#读取展开后的清单)。省略文件和 `--in` 时，即使使用 `global-jr`，`inspect` 也从工作目录向上找最近的清单。

核对实际输入时，只对受信项目[预览请求](../execution/overview.md#从请求得到结果)，预览会加载模块。

## 区分提供方和使用方

比较[计数示例](#试一次命令和动作)的 `app/` 中两次查询：

- `global-jr show peek --in .` 返回使用方的调用方式 `jr peek`。
- `global-jr show notes --from book --kind cli --in .` 返回提供方目录 `directory` 和在该目录使用的 `jr notes`。

留在使用方目录时，运行 `global-jr exec --in . --from book -- notes count --help=cli`。帮助中的命令可在原地复制执行，无需挂载。

要让使用方自己提供 `jr notes`，才[按该名称挂载命令树](../projects/commands.md#组合已有命令)。

在[联调示例](../../examples/plugin-package.md#从源码联调到插件包)的 `app/` 中，用 `global-jr deps lib --in .` 查 `defaultAction`。它是 `route`，所以请求中的 `$lib` 等同于 `$lib.route`。

## 查询交付的命令和来源

先查根命令，按 `commands` 中的名称或别名逐层查。`--path` 只写根命令以后的词，多级路径用空格分隔。以[笔记项目](../../examples/command-tree/jr.yaml)为例，按手里的内容选一组命令。前两条从含 `examples/` 的 JR 资料根目录执行：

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

已启用的发行版按运行时的名称和锁选取制品。带结构化描述的独立命令也能查子命令；普通脚本或旧制品缺少描述时，可查看受信命令的 `--help`，或取得带描述的版本。要用 `别名#cli/命令` 重新挂载，选[源码或插件包](../installation/dependencies.md#直接使用源码和包)。

## 读取查询结果

`show` 不带名称时返回入口摘要数组。按 `kind`（`cli` 或 `action`）、`name`、`provider` 和 `version` 定位入口，`description` 说明用途。查源时还有 `source`。

`deps` 不带别名时返回依赖摘要数组。`deps <别名>` 返回单个对象，其中 `entries` 列出提供方的命令和动作。
按声明读取 `defaultCli`、`defaultAction` 和 `defaultService`，分别表示默认命令树、动作和服务入口。

查本地服务声明用 [`global-jr inspect <提供方清单>`](../projects/manifest.md#声明服务入口)；通过使用方别名接入时查[接入预览](../service/attachments.md#选择实现与换版)，实际启用情况查 [`global-jr service manage inspect`](../hosting/management.md#管理服务)。

查已接入的依赖时，`alias` 对应使用方清单里的别名，详情的 `directory` 指向[本机资料](../installation/start.md#查阅本机文档)所在的实际目录。按 `source` 区分来源：

- 源码按清单路径定位，JR 发行依赖显示源名或清单地址。
- 包依赖显示 `pnpm:包名`，另有实际的 `packageVersion`，不一定等于 JR 清单的 `version`。

`show <名称>` 找不到入口时报错，匹配一项时返回对象，多项时返回数组。`--kind cli` 或 `--kind action` 限定种类，`--path` 隐含 `cli`。跨项目同名时还要核对 `provider`。字段按声明提供：

| 要看什么 | 读取什么 |
| --- | --- |
| 实际名称与来源 | `name` 是查询范围内的入口名。`provider` 是公开入口的提供方，`declaration` 给出原声明方、版本和声明名。结构化命令的规范路径和挂载别名见[查询示例](#试一次命令和动作) |
| 结构化命令 | `invocation` 给出当前入口的调用方式；`path`、`aliases` 和 `commands` 列出路径、别名和直接子命令。参数看 `mode`、`syntax`、`positional`、`options`、`exclusive`；文件和管道的用法看 `help` 与 `examples` |
| 动作 | `schema`、`resultSchema`、`callbacks`、`slots`、`opaque`、`readOnly`、`uses`。没有声明的约束不猜测。按[笔记示例](../projects/create.md#从查询结果替换回调)替换一步 |
| 试用输入 | `help` 与该节点的 [`examples`](../projects/create.md#查公开入口) |
| 结构化命令的调用目标 | 有调用目标的节点可查 `binding.kind`（模块、请求或动作）、`binding.provider` 和 `binding.version`。`binding.action` 只给出可公开引用的动作名。`location.environment` 是绑定清单路径或构建时已固定的 `embedded` |
| 实际制品 | `location.entry`、`provider` 和 `version` 确认 JR 选中的入口，PATH 中同名工具的优先级由终端决定。共享制品返回 `location.invokedAs` 时，直接用 Node 启动前将 `JR_INVOKED_AS` 设为该值 |
| 随包资源 | 把 `resources` 的相对路径接到 `resourceRoot` 下再传给命令。生成式资源的完整清单以[打包或构建结果](../distribution/resources.md#核对公开资源)为准 |

在[笔记项目](../../examples/command-tree/jr.yaml)中，用 `global-jr show count --kind action --in .` 查动作的输入约束，用 `jr notes count --help` 查命令参数。

要看 `format` 的对象示例，用 `jr notes title format --help`；要复制命令，改用 [`--help=cli`](../../plugins/cli/README.md#给命令写帮助和示例)。

## 在请求中查询指定项目描述

- **已有清单绝对路径**：绑定 [Declarations](../../plugins/declarations/README.md)，用 `describe` 查项目、`entry` 查公开入口。批量定位说明用 `documentation`，传 `files` 数组，按输入顺序读取每项的 `status` 和可用时的 `entry`。
- **只有依赖别名**：绑定[随版管理动作](../installation/start.md#读取声明)，调用 `deps` 并传 `{in: ., alias: book}`。它先选定实际来源和版本，再返回描述。

项目详情的 `documentation.status` 为 `available` 时，打开 `documentation.entry`。独立命令只认制品内记录的入口映射。查发行源时没有本机阅读入口，状态为 `unknown`。

## 迁移旧脚本

旧命令没有别名。下表省略共同前缀 `global-jr`，用 `--in` 选目录、`--from` 选直接依赖。

| 旧写法 | 新写法 |
| --- | --- |
| `project list --project .`、`project info book --project .` | `deps --in .`、`deps book --in .` |
| `plugin list --project .`、`plugin info count --alias book --project .` | `show --in .`、`show count --from book --in .` |
| `project run --project . book notes count Hello` | `exec --in . --from book -- notes count Hello` |
| `project inspect ./jr.yaml` | `inspect ./jr.yaml` |

- 读取入口来源时，把原来的 `project` 改为同层的 `provider`，分别核对[公开入口、声明和绑定](#读取查询结果)。请求参数见[随版管理动作](../installation/start.md#读取声明)。
- Node 宿主从 [`@just-run/runtime/actions`](../../plugins/runtime/README.md#按声明调用动作) 导入 `openActions`，用 `openActions({ in: "." })` 代替按目录打开的 `openProject`。
- 旧短命令仍使用旧参数时，按[重建旧链接](../installation/commands.md#重建旧链接)处理。
