# Just Run

**让拆解和复用成为最顺手的做法。**

Just Run（JR）让你把函数或程序中的一步公开为**动作**。例如，笔记工具把统计标题长度的函数公开为 `count`。

在终端执行 `jr notes count "Quick start"` 会得到 `11`。编辑器也能直接调用 `count`，用返回的数字判断标题是否超长。

[第一次运行](#第一次运行) · [使用已有工具](#使用已有工具) · [接入自己的项目](#接入自己的项目) · [在后台运行](#在后台运行) · [维护 JR](#维护-jr)

## 第一次运行

已经能用 `jr` 和 `global-jr`？运行 `global-jr check`，如果返回了 `readme`，可直接[试用笔记工具](#试用笔记工具)。只有单文件或源码时，先[选择启动方式](docs/installation/start.md#运行-jr)。

首次安装需要 **Node.js 24.18 或更新版**。从[发行页](https://github.com/zxyycom/just-run/releases)下载 `just-run.install.mjs` 和同版 `SHA256SUMS.txt`，核对安装包的 SHA-256。

把安装包放在项目外的新目录，在该目录执行：

```sh
node ./just-run.install.mjs --dir ./tools/jr
cd tools/jr
node ./just-run.min.mjs check
node ./just-run.min.mjs run --project ./examples/command-tree ./examples/command-tree/count.yaml
```

`check` 返回 `ok: true` 和本版 README 的路径。最后一条命令运行随附的[笔记请求](examples/command-tree/count.yaml)，返回 `[{"id":"default","result":11}]`。这些命令只用 Node，不需要联网或修改 PATH。

## 试用笔记工具

后面的例子使用 `jr` 和 `global-jr`。如果按上面的步骤安装，留在 `tools/jr/`，按[临时使用两个命令](docs/installation/start.md#临时使用两个命令)设置当前终端即可。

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
global-jr plugin info count --kind action --project .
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

`book` 是编辑器给笔记项目起的别名。进入 `editor/`，按别名查动作、运行笔记命令：

```sh
global-jr plugin info count --alias book --project .
global-jr project run --project . book notes count "  Notes  "
```

查询返回动作名 `book.count`，命令输出 `5`。要直接使用动作，把下面一行保存为 `editor/` 下的 `length.yaml`：

```yaml
run: {$book.count: {text: "  Notes  "}}
```

`global-jr run length.yaml` 返回 `[{"id":"default","result":5}]`。**只在编辑器里用，到这里就够了。**

因为没写 `exports`，用 `global-jr plugin list --project .` 查编辑器的公开入口，结果仍是 `[]`。

要让其他项目也能通过编辑器使用笔记命令，在 `editor/jr.yaml` 末尾另加：

```yaml
exports:
  cli:
    length: book#cli/notes
```

现在可以在 `editor/` 运行 `jr length count "  Notes  "`，仍输出 `5`。编辑器把[整棵命令树](docs/projects/commands.md#组合已有命令)公开为 `length`，没有公开计数动作。

接下来试试[从书目工具调用编辑器](examples/README.md#把新写的一步留给别人)或[批量统计标题](examples/README.md#批量统计标题)。

## 使用已有工具

- **找工具**：从[插件目录](plugins/README.md)按用途查找。用 `jr --help` 查看当前环境的命令，用 `global-jr plugin list` 查看全局环境已有的工具。
- **全局使用**：`global-jr add ../tool` 添加受信的本地工具。用 `global-jr <命令名>` 调用。与管理命令重名时，[按依赖别名调用](docs/installation/start.md#调用全局工具)。
- **仅当前项目使用**：在使用方根目录执行 `global-jr add ../tool --project .`，再[按别名调用](docs/installation/dependencies.md#直接使用源码和包)。其他来源见[安装与更新](docs/installation/start.md#安装项目)。
- **设置默认值**：按[插件设置](plugins/settings/README.md)查可填字段、生成模板和核对取值来源。
- **交给助手**：运行 `global-jr skill`，取得与本版匹配的 [Just Run Skill](skills/just-run/SKILL.md)。

## 接入自己的项目

| 想做什么 | 下一步 |
| --- | --- |
| 给函数或程序加一个入口 | [写项目清单](docs/projects/create.md) · [绑定动作](docs/plugins/binding.md) · [声明命令](docs/projects/commands.md) |
| 组合已有动作 | [编写请求](docs/execution/requests.md) · [让调用方选择实现](docs/plugins/binding.md#回调参数) · [按场景试用](examples/README.md) |
| 交付给别人 | [插件包](docs/distribution/package.md) · [独立命令](docs/distribution/build.md) · [离线安装包](docs/installation/directory.md) |

## 在程序中使用

- **调用本地动作**：[Node 运行库](plugins/runtime/README.md)可以直接绑定函数，也可以[打开已有项目](plugins/runtime/README.md#打开项目)。本地执行无需全局 JR。
- **连接已有服务**：按应用语言选择 [Node](plugins/runtime/README.md#连接服务) 或 [Python 和 Rust 客户端](docs/service/clients.md)。

## 在后台运行

已有服务时，先[核对连接](docs/hosting/batches.md#准备与连接)，再[提交任务并按回执查结果](docs/hosting/batches.md#提交新批次)。想在本机试跑，按[计数示例](docs/hosting/batches.md#本机示例)启动临时服务。跨批次暂停、停止或重跑，见[按执行查询和控制](docs/hosting/executions.md)。

自己部署时，先[启动实例](docs/service/instances.md#第一次启动)，再[接入项目](docs/service/attachments.md)。按需设置[事件触发](docs/hosting/events.md)、[共享额度](docs/hosting/limits.md)和[队列顺序](docs/hosting/queue.md)。运维见[检查服务](docs/hosting/management.md)和[备份与恢复](docs/hosting/recovery.md)。

## 维护 JR

[设计思路](docs/development/philosophy.md) · [开发与验证](docs/development/guide.md) · [提交 Issue 或 PR](docs/development/contributing.md) · [维护文档导航](docs/document-navigation.md)
