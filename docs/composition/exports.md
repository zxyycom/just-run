# 用 jr.yaml 公开命令和动作

请求要传入一个值、取回一个结果，就公开动作；终端用户要输入命令，就公开命令。两个入口可以共用一个函数。只想临时试模块时，用[本地配置](../../plugins/local/README.md#直接绑定模块)即可。

已有清单时，可以[查公开入口](#查公开入口)、[从另一份清单调用动作](#从另一份清单调用动作)或[组合命令](commands.md)。

## 给计数函数声明入口

[准备 `jr` 和 `global-jr`](tools.md#运行-jr)。在空目录新建 `text.mjs`，写入 `export const count = ({text}) => Array.from(text.trim()).length;`。

在同一目录新建 `jr.yaml`。`exports.actions` 把具名函数公开为动作，`exports.cli` 用[命令签名](../../plugins/cli/README.md#签名与选项)把参数组成对象，再交给 `$count`：

```yaml
exports:
  actions:
    count: ./text.mjs#count
  cli:
    count <text>: $count
```

把请求保存为 `count.yaml`，直接给动作传对象：

```yaml
run: {$count: {text: "  Notes  "}}
```

在该目录先查声明，再比较两种调用。**预览也可能执行模块顶层代码，只用受信项目。**

```sh
global-jr show --in .
global-jr preview count.yaml
global-jr run count.yaml
jr count "  Notes  "
```

- 公开列表里有两个 `count`，`kind` 分别为 `action` 和 `cli`。
- 预览首项的 `input.text` 仍是 `"  Notes  "`。函数去掉空白后，请求返回 `[{"id":"default","result":5}]`，命令直接输出 `5`。

只公开动作时，省略 `exports.cli`。只公开命令时，按是否需要[动作契约](../../plugins/actions/docs/contracts.md#动作字段)选择：

- 直接调用函数：将命令目标改为 `./text.mjs#count`，省略 `exports.actions`。[函数目标](../../plugins/cli/README.md#调用目标与输出)不会套用同名动作的契约。
- 保留动作契约：把 `count` 的绑定从 `exports.actions` 移到顶层 `plugins`，命令仍用 `$count`。

## 路径与可见性

本地 `jr` 从工作目录向上找最近的 `jr.yaml`。清单里的模块和依赖路径相对[声明它们的文件](manifest.md#复用声明)定位；命令行传入的请求文件名相对[工作目录](invocation.md#从目录找到入口)定位。

每一层自己决定公开范围。只写 `plugins` 时，本层可以使用绑定；只依赖本层的项目不能沿着这些绑定继续调用。[挂载命令树](commands.md#组合已有命令)只公开命令，树里使用的动作仍由原项目提供。

[公开名称](manifest.md#公开入口与依赖)是复用约定，不是访问控制。有源码的使用方仍可直接引用模块或[源码片段](commands.md#选择挂载范围)，需自行跟进路径变动。服务访问另需授权。

## 查公开入口

下面改用[完整笔记项目](../../examples/command-tree/jr.yaml)。按[示例说明](../../examples/command-tree/README.md)复制整个 `examples/command-tree/`，进入副本。这里 `count` 是动作，也是根命令 `notes` 的子命令。

```sh
global-jr show --in .
global-jr show count --kind action --in .
global-jr show notes --path count --in .
jr notes count --help=cli
```

- 列表里有动作 `count` 和命令 `notes`。两次点名查询的 `examples[0]` 都是 `{"text":"Quick start"}`，因为它们[共用输入示例](manifest.md#复用声明)。
- 动作可直接接收这个对象；命令帮助把它显示为 `jr notes count "Quick start"`。

要追查示例来自哪里，用 [`inspect` 查看展开后的清单](../../examples/command-tree/README.md#查看清单与命令帮助)。要区分谁公开命令、谁声明命令、谁提供动作，查 [Manager 的查询结果](../../plugins/manager/docs/query.md#区分提供方和使用方)。

### 从查询结果替换回调

留在笔记副本。先查 `transform` 允许替换哪一步，再查候选动作：

```sh
global-jr show transform --kind action --in .
global-jr show upper --kind action --in .
global-jr show bracket --kind action --in .
```

`callbacks["/via"]` 要求回调接收字符串并返回字符串。`upper` 和 `bracket` 的 `schema`、`resultSchema` 都符合要求。

将 `transform` 的第一份输入示例放在 `$transform` 下，保存为 `title.yaml`：

```yaml
run: {$transform: {text: " Quick start ", via: {$upper: {}}}}
```

确认副本受信后运行：

```sh
global-jr preview title.yaml
global-jr run title.yaml
```

- 预览中 `input.via` 是 `{"$upper":{}}`。`{}` 是[回调占位](../../plugins/actions/docs/binding.md#回调参数)。
- 运行时 `transform` 才把去掉首尾空白的字符串交给 `upper`，首项的 `result` 为 `"QUICK START"`。
- 只把 `$upper` 换成 `$bracket`，再预览并运行，结果变为 `"(Quick start)"`。

## 从另一份清单调用动作

在[完整笔记副本](../../examples/command-tree/README.md) `examples/command-tree/` 旁新建 `examples/app/`。在 `app/jr.yaml` 中给笔记项目取别名 `book`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

进入 `app/`，比较自己的公开列表和依赖的动作：

```sh
global-jr show --in .
global-jr show transform --from book --kind action --in .
```

列表是 `[]`。点名查询返回 `name: book.transform`，但 `examples` 仍用笔记项目的名字。

**请求里的动作名按使用方解析**。要沿用笔记项目的回调，外层动作和回调都加上 `book.`。把下面的请求保存为 `app/` 下的 `title.yaml`：

```yaml
run: {$book.transform: {text: " Quick start ", via: {$book.bracket: {}}}}
```

确认依赖受信后，在 `app/` 核对两步：

1. `global-jr preview title.yaml`：`action` 为 `book.transform`，`input.via` 指向 `$book.bracket`。
2. `global-jr run title.yaml`：首项的 `result` 应为 `"(Quick start)"`。

若写 `$bracket`，本例会因 `app` 未绑定该动作而预览失败。要改用自己的回调，见[编辑器如何公开新动作给书目工具](../../examples/command-tree/README.md#把新写的一步留给别人)。

## 包依赖与默认动作

源码、包和 JR 发行依赖都可按别名调用默认动作。在上例的 `app/` 中，用 `global-jr deps book --in .` 核对笔记项目的 `defaultAction: count`。

- 在请求或命令目标中，`$book` 和 `$book.count` 都选中笔记项目的 `count`。两者是不同的[部署键](invocation.md#将原命令绑定到实例)。
- 提供方省略 `defaultAction` 时，即使只公开一个动作也要写全名。默认动作与模块默认导出、默认命令各自独立。

改用[已安装的直接包依赖](../../plugins/install/docs/dependencies.md#直接使用源码和包)时，按[清单写法](manifest.md#运行依赖与作者命令)保留别名，版本约束放在使用方的 `package.json`。JR 读取包根的 `jr.yaml`，不经 Node 的 `main` 或 `exports`。

要验证换包后是否仍能用原别名调用，见[从源码联调到插件包](../../examples/plugin-package.md)。
