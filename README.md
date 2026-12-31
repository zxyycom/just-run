# Just Run

**让拆解和复用成为最顺手的做法。**

普通函数可以直接由 Node 调用。要从终端使用它，接入 CLI；要让 Just Run（JR）在请求里调用它，在 `jr.yaml` 中把它声明为**动作**。例如，笔记工具把统计标题长度的函数公开为 `count`。

在终端执行 `jr notes count "Quick start"` 会得到 `11`。编辑器也能直接调用 `count`，用返回的数字判断标题是否超长。

[第一次运行](#第一次运行) · [使用已有工具](#使用已有工具) · [公开与组合入口](#公开与组合入口) · [在程序中使用](#在程序中使用) · [在后台运行](#在后台运行) · [维护 JR](#维护-jr)

## 第一次运行

- **已有 `jr` 和 `global-jr`**：运行 `global-jr check`。若返回 `readme`，可直接[试用笔记工具](#试用笔记工具)。
- **已有普通包、单文件或源码**：按手里的文件[选择启动方式](docs/composition/tools.md#运行-jr)。
- **按项目选版、切换或回退默认版**：使用独立的[受管入口](plugins/launcher/docs/managed.md#找到部署)。

**首次安装固定版本**：准备 Node.js 24.18 或更新版。从[发行页](https://github.com/zxyycom/just-run/releases)下载 `just-run.install.mjs` 和同版 `SHA256SUMS.txt`，核对安装包的 SHA-256。

把安装包放在项目外的新目录，在该目录执行：

```sh
node ./just-run.install.mjs --dir ./tools/jr
cd tools/jr
```

**已有完整安装**：在项目外的安装目录（上例为 `tools/jr/`）自检并统计标题长度。只需 Node，无需联网或修改 PATH。

```sh
node ./just-run.min.mjs check
cd examples/command-tree
node ../../just-run.min.mjs notes count "Quick start"
```

`check` 返回 `ok: true` 和本版 README 的路径。`notes count` 去掉首尾空白后统计字符数，示例输出 `11`。标题只含字母、数字和空格时，替换 `Quick start` 再运行最后一行。

在 `examples/command-tree/` 找不到 `notes`，请[核对调用名](plugins/launcher/README.md#临时使用两个命令)；
在安装目录找不到 `check` 或 `run`，请[检查全局命令环境](plugins/launcher/README.md#检查运行环境)。

### 用请求文件传入标题

若仍在 `examples/command-tree/`，先执行 `cd ../..`。从安装目录运行随附的[笔记请求 `count.yaml`](examples/command-tree/count.yaml)：

```sh
node ./just-run.min.mjs run --in ./examples/command-tree ./examples/command-tree/count.yaml
```

请求中的标题是 `Quick start`，返回 `[{"id":"default","result":11}]`。

要换标题，把 `count.yaml` 另存为安装目录上一级的 `title.yaml`（上例为 `tools/title.yaml`）。
保留末行缩进，只把 `Quick start` 换成一行标题，不加外层引号。标题中的 `$`、引号和开头的 `-` 都照写。

用 UTF-8 保存后，从安装目录执行：

```sh
node ./just-run.min.mjs run --in ./examples/command-tree ../title.yaml
```

查看回执中的 `result`，例如 `Why $5 Matters` 得到 `14`。

## 试用笔记工具

后面的例子使用 `jr` 和 `global-jr`。可在完整 JR 的安装目录[为当前终端临时设置这两个命令](plugins/launcher/README.md#临时使用两个命令)。

从本版 README 所在目录把整个 [`examples/command-tree/`](examples/command-tree/jr.yaml) 复制到新的工作目录，保留 `examples/command-tree/` 这两层目录。接下来只改副本。从工作目录执行：

```sh
cd examples/command-tree
jr notes count "Quick start"
jr notes title format "Quick start" --upper
```

两条命令分别输出 `11` 和 `QUICK START`。想了解参数，试试 `jr notes title format --help=cli`。

## 运行第一个动作

留在笔记目录。`jr` 找到最近的项目后，只查这个项目的命令。这里有 `notes`，没有 `run`。用 **`global-jr run`** 选择全局的 `run` 命令，请求中的动作仍默认从当前项目查找。

```sh
global-jr show count --kind action --in .
global-jr preview count.yaml
global-jr run count.yaml
```

第一条查公开声明。预览中，`action` 为 `count`，`input` 为 `{"text":"Quick start"}`。运行后读回执中的 `result`，它就是刚才命令输出的 `11`。预览和执行都会加载模块，只对受信项目操作。

## 在另一个项目里复用

从笔记目录返回上一级 `examples/`，新建与 `command-tree/` 并列的 `editor/`。把下面的内容保存为 `editor/jr.yaml`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

进入 `editor/`，按“字符数”找动作，再用结果里的 `alias: book` 和 `name: count` 查输入示例：

```sh
global-jr search 字符数 --kind action --in .
global-jr show count --from book --kind action --in .
```

`book` 是编辑器给笔记工具起的别名。`show` 返回动作名 `book.count`。用 `examples` 中的第二组输入，把下面一行保存为 `length.yaml`：

```yaml
run: {$book.count: {text: "  Notes  "}}
```

`global-jr run length.yaml` 返回 `[{"id":"default","result":5}]`。

要改用笔记工具的原命令，运行 `global-jr exec --in . --from book -- notes count "  Notes  "`，也得到 `5`。

### 让其他项目使用编辑器的命令

在 `editor/` 执行 `global-jr inspect` 能看到 `plugins.book`。`global-jr show --in .` 返回 `[]`：编辑器可以使用笔记工具，还没有向外公开入口。只在编辑器里用就不必再改清单。

要让其他项目也能通过编辑器使用笔记命令，在 `editor/jr.yaml` 末尾另加：

```yaml
exports:
  cli:
    length: book#cli/notes
```

现在可以在 `editor/` 运行 `jr length count "  Notes  "`，仍输出 `5`。编辑器把[整棵命令树](docs/composition/commands.md#组合已有命令)公开为 `length`，没有公开计数动作。

接下来试试[从书目工具调用编辑器](examples/command-tree/README.md#把新写的一步留给别人)或[批量统计标题](examples/command-tree/README.md#批量统计标题)。

## 使用已有工具

已有脚本使用 `project` 或 `plugin` 子命令，或需重建旧短命令时，先看[命令和配置迁移](docs/releases/upgrade.md)。

- **找工具**：从[插件目录](plugins/README.md)按用途查找，或在已接入的工具里[按关键词和条件搜索](plugins/manager/docs/search.md)。用 `jr --help` 看当前命令，`global-jr deps` 查全局依赖。
- **查本版说明**：若 `global-jr check` 返回 `readme`，打开它查看本版 JR 的说明。
  在使用方根目录执行 `global-jr deps book --in .`，把 `book` 换成依赖别名。[`documentation.status`](plugins/manager/docs/query.md#读取查询结果) 为 `available` 时，打开 `documentation.entry`。
- **全局使用**：获准后用 `global-jr add ../tool` 添加受信工具。用 `global-jr <命令名>` 调用；重名时[按依赖别名调用](docs/composition/tools.md#调用全局工具)。要直接输入命令名，另行[创建短命令](plugins/install/docs/commands.md#管理独立命令)。
- **仅当前项目使用**：在使用方根目录执行 `global-jr add ../tool --in .`，再[按别名调用](plugins/install/docs/dependencies.md#直接使用源码和包)。其他来源见[接入工具](docs/composition/tools.md#接入工具)。
- **设置默认值**：在使用方根目录用 `global-jr settings list --in .` 查设置标识，再按[插件设置](plugins/settings/README.md)查可填字段、生成模板和核对取值来源。
- **交给助手**：运行 `global-jr skill`，取得与本版匹配的 [Just Run Skill](skills/just-run/SKILL.md)。

## 公开与组合入口

| 想做什么 | 下一步 |
| --- | --- |
| 给函数或程序加一个入口 | [用 jr.yaml 公开入口](docs/composition/exports.md) · [绑定动作](plugins/actions/docs/binding.md) · [组合命令](docs/composition/commands.md) |
| 组合已有动作 | [编写请求](plugins/dsl/docs/requests.md) · [让调用方选择实现](plugins/actions/docs/binding.md#回调参数) · [按场景试用](examples/README.md) |
| 交付给别人 | [插件包](plugins/build/docs/package.md) · [独立命令](plugins/build/docs/artifacts.md) · [离线安装包](plugins/delivery/docs/directory.md) |

## 在程序中使用

- **直接导入 Node 模块**：从指定发行[取得并锁定 Settings、Object Store Access 或 Metrics](docs/composition/node-modules.md)。可在仓库外用 TypeScript 试跑，无需安装或构建 JR。
- **调用本地动作**：[Node 运行库](plugins/runtime/README.md)可以直接绑定函数，也可以[按声明调用动作](plugins/runtime/README.md#按声明调用动作)。本地执行无需全局 JR。
- **连接已有服务**：按应用语言选择 [Node](plugins/runtime/README.md#连接服务) 或 [Python 和 Rust 客户端](plugins/service/docs/clients/python-rust.md)。

## 在后台运行

已有服务时，先[核对连接](plugins/service/docs/requests/batches.md#准备与连接)，再[提交任务并按回执查结果](plugins/service/docs/requests/batches.md#提交新批次)。想在本机试跑，按[计数示例](plugins/service/examples/count.md)启动临时服务。跨批次暂停、停止或重跑，见[按执行查询和控制](plugins/service/docs/requests/executions.md)。

自己部署时，先[启动实例](plugins/service/docs/operations/instances.md#第一次启动)，再[接入项目](plugins/service/docs/operations/attachments.md)。按需设置[事件触发](plugins/service/docs/operations/events.md)、[共享额度](plugins/service/docs/operations/limits.md)和[队列顺序](plugins/service/docs/operations/queue.md)。运维见[检查服务](plugins/service/docs/operations/management.md)和[备份与恢复](plugins/service/docs/operations/recovery.md)。

## 维护 JR

[设计思路](docs/architecture/principles.md) · [源码环境](docs/development/setup.md) · [测试验证](docs/testing/strategy.md) · [提交 Issue 或 PR](docs/development/contributing.md) · [文档导航](docs/document-navigation.md)
