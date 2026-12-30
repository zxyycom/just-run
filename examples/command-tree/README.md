# 从笔记工具到编辑器和书目工具

[准备 `jr` 和 `global-jr`](../../docs/composition/tools.md#运行-jr)。在空工作目录下新建 `examples/`，把本版的 `examples/command-tree/` 整个目录复制进去。
确认副本的 `examples/command-tree/` 内有[清单](jr.yaml)、[实现](text.mjs)和[请求](count.yaml)。预览也会加载模块，只用受信副本。

在笔记副本里可以[查命令](#查看清单与命令帮助)、[批量统计标题](#批量统计标题)，或[从编辑器和书目工具调用](#把新写的一步留给别人)。已有受管部署时，可另开目录[核对 JR 版本](#切换项目时核对-jr-版本)。

只用 Node 解析参数时，按 [CLI 插件说明](../../plugins/cli/README.md)准备它自己的示例。

## 查看清单与命令帮助

从含 `examples/` 的工作目录运行：

```sh
global-jr inspect examples/command-tree/jr.yaml
cd examples/command-tree
global-jr inspect
jr notes title --help
jr notes title format --help=cli
```

两次 [`inspect`](../../plugins/manager/docs/query.md#读取展开后的清单) 读到同一份清单。对照 `exports.cli.notes.commands`：`title` 已从 `$/defs/titles` 展开成子树，帮助中可见 `format`；`count <text>` 的目标仍是 `$count`。

最后一条帮助给出 `jr notes title format "Quick start" --upper`。保留引号，让带空格的标题作为一个参数传入；执行后输出 `QUICK START`。

用 `global-jr show transform --kind action --in .` 对照 `examples` 中的两份输入。`via` 只换了回调名，保留空对象占位。
执行 `transform` 时，选 `$upper` 得到 `QUICK START`，选 `$bracket` 得到 `(Quick start)`。

这里没有 `defaultCli`，所以命令行中要写 `notes`。要让 `jr` 直接接受子命令，见[指定默认命令树](../../docs/composition/commands.md#指定默认命令树)。

## 批量统计标题

在 `examples/command-tree/` 副本里把 [`count.yaml`](count.yaml) 另存为 `titles.yaml`，在原有的 `run` 下方添加同级的 [`variants`](../../plugins/dsl/docs/requests.md#同一动作的多组输入)：

```yaml
variants:
  first: {}
  second: {text: "  Notes  "}
```

```sh
global-jr preview titles.yaml
global-jr run titles.yaml
```

1. 预览中 `first` 沿用 `Quick start`，`second` 的 `sources["/text"]` 指向 `/variants/second/text`。
2. 运行返回 `[{"id":"first","result":11},{"id":"second","result":5}]`。动作去掉第二个标题的首尾空白后再计数。
3. 把第二项的 `text` 改为 `""`，预览会因 `minLength: 1` 失败。改成 `"   "` 则预览通过，运行得到 `0`：输入校验发生在函数去空白之前。

## 把新写的一步留给别人

编辑器复用笔记项目的 `transform` 去掉书名两端的空白，再用自己的[字符串回调](../../docs/composition/exports.md#从查询结果替换回调)加书名号。书目工具已有整理好的书名，直接调用编辑器的新动作即可。

在工作目录的 `examples/` 下，与 `command-tree/` 并排新建 `editor/` 和 `catalog/`。做过[根 README 的复用示例](../../README.md#在另一个项目里复用)时，可沿用那份 `editor/` 副本，只需新建 `catalog/`。

### 编辑器调用新动作

在 `editor/title.mjs` 中写：

```js
export const bookTitle = text => "《" + text + "》";
```

将 `editor/jr.yaml` 写成下面的样子。先只公开动作；若示例副本中已有 `exports.cli`，暂时移开这段，最后再加回。

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  actions:
    bookTitle: ./title.mjs#bookTitle
```

在 `editor/title.yaml` 中用 `via` 把处理后的书名交给 `bookTitle`：

```yaml
run: {$book.transform: {text: "  西游记  ", via: {$bookTitle: {}}}}
```

进入 `editor/`，先核对回调，再运行请求和笔记工具的命令：

```sh
global-jr preview title.yaml
global-jr run title.yaml
global-jr exec --in . --from book -- notes count "  Notes  "
```

预览里外层动作是 `book.transform`，`input.via` 指向本项目的 `$bookTitle`。运行得到 `《西游记》`，书名号内没有多余空格。笔记命令输出 `5`，编辑器自己使用时无需转导。

### 书目工具直接调用

回到 `examples/`，在 `catalog/jr.yaml` 中只引用编辑器：

```yaml
plugins:
  editor: ../editor/jr.yaml
```

进入 `catalog/`，分别查书目工具自己的入口和编辑器提供的入口，再调用新动作：

```sh
global-jr show --in .
global-jr deps editor --in .
global-jr show bookTitle --from editor --in .
global-jr run editor.bookTitle 红楼梦
```

书目工具的公开列表是 `[]`。编辑器的 `entries` 只有动作 `bookTitle`，按别名查到 `editor.bookTitle`，运行得到 `《红楼梦》`。

此时执行 `global-jr exec --in . --from editor -- length count "  Notes  "` 应报找不到公开命令。

### 再给书目工具提供命令

只改 `editor/jr.yaml`，在 `exports` 下与 `actions` 同级加入：

```yaml
  cli:
    length: book#cli/notes
```

留在 `catalog/`，按编辑器的挂载名查子命令、读帮助并运行：

```sh
global-jr show length --from editor --in . --path count
global-jr exec --in . --from editor -- length count --help=cli
global-jr exec --in . --from editor -- length count "  Notes  "
```

编辑器新增一棵命令树 `length`。命令内部的 `$count` 仍在笔记项目解析，结果是 `5`。书目工具没有转导它，自己的公开列表仍是 `[]`。

挂载前后，`book` 都是[编辑器的私有绑定](../../docs/composition/exports.md#路径与可见性)。在 `catalog/` 可以这样验证：

- 查询 `global-jr show book.count --from editor --in .` 或调用 `$editor.book.count` 都应失败。
- 在最后一条命令中把 `length` 换成 `book.notes`，也会报找不到公开命令。

## 切换项目时核对 JR 版本

这项演练独立运行。用 Bash 在工作区外的新空目录操作。按[找到部署](../../plugins/launcher/docs/managed.md#找到部署)设置变量 `jr`，把 `notes` 设为含本页和 `jr.yaml` 的示例目录绝对路径。

从部署中选两个不同的稳定版本，每版只有一份安装且核验通过。用实际版本号替换下面的 `0.2.0` 和 `0.3.0`。示例会创建独立的 Home 和两份项目副本。

```bash
notes=/absolute/path/to/examples/command-tree
(
  set -eu
  lab="$PWD/home"
  mkdir "$lab"
  for version in 0.2.0 0.3.0; do
    mkdir "$version"
    cp "$notes/jr.yaml" "$notes/text.mjs" "$notes/count.yaml" "$version/"
    printf '{"dependencies":{"just-run":"%s"}}\n' "$version" > "$version/package.json"
    mkdir "$version/sub"
    (
      cd "$version/sub"
      "$jr" --jr-home "$lab" --jr-explain
      "$jr" --jr-home "$lab" notes count "Quick start"
    )
  done
)
```

两个项目都应返回 `11`。对照[选版依据](../../plugins/launcher/docs/managed.md#从项目子目录核对选版)，分别核对 `host.version` 是否与目录名一致。
