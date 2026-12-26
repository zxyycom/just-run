# 按场景运行示例

先[准备 `jr` 和 `global-jr`](../docs/installation/start.md#运行-jr)。用 `global-jr check` 返回的 `readme` 定位本版资料根目录。把所选示例复制到空工作目录，保留 `examples/…` 的相对路径。每节从工作目录开始，只改副本。

只有 `just-run.min.mjs` 时，可先试[手写回调](plugin-callbacks.md#手写回调)或[源码联调](plugin-package.md#直接引用作者清单)，这两页给出了完整文件内容。要用随附文件，取同版完整发行版。

- **笔记工具**：用同一份 `examples/command-tree/` [查询命令](#查看清单与命令帮助)、[复用新动作](#把新写的一步留给别人)、[批量统计标题](#批量统计标题)。
- **独立试跑**：[比较三组输入](#运行三镜头示例) · [限制并发](#在当前进程调度) · [检查视频尺寸](#用已有程序检查视频尺寸) · [跨项目查结果](#两个项目共用一次提交)。
- **更多示例**：[组合、交付和接入工具](#组合交付和接入工具)。

## 查看清单与命令帮助

复制 `examples/command-tree/`，从工作目录运行：

```sh
global-jr project inspect examples/command-tree/jr.yaml
cd examples/command-tree
global-jr project inspect
jr notes title --help
```

两次 [`inspect`](../docs/projects/create.md#读取展开后的清单) 读到同一份[笔记清单](command-tree/jr.yaml)。对照 `exports.cli.notes.commands`：`title` 已从 `$/defs/titles` 展开成子树，帮助中可见 `format`；`count <text>` 的目标仍是 `$count`。

这份清单没有 `defaultCli`，所以命令行中要写 `notes`。要让 `jr` 直接接受子命令，见[指定项目默认命令树](../docs/projects/commands.md#指定项目默认命令树)。

## 把新写的一步留给别人

编辑器要去掉书名两端的空白，再加书名号。它可以复用[笔记项目](command-tree/jr.yaml)的 `transform`，只写一个加书名号的[字符串回调](../docs/projects/create.md#从查询结果替换回调)。书目工具已有整理好的书名，可以直接用这个新动作。

进入工作目录的 `examples/`，在完整的 `command-tree/` 副本旁新建 `editor/` 和 `catalog/`。已做过 [README 的复用示例](../README.md#在另一个项目里复用)时，沿用原副本，只需新建 `catalog/`。

### 编辑器调用新动作

在 `editor/title.mjs` 中写：

```js
export const bookTitle = text => "《" + text + "》";
```

将以下内容保存为 `editor/jr.yaml`。如果已做过 README 的示例，保留 `plugins`，这一步只公开新动作。已加过 `exports.cli` 时，先将它换成下面的 `actions`，稍后再加回。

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
global-jr project run --project . book notes count "  Notes  "
```

预览里外层动作是 `book.transform`，`input.via` 指向本项目的 `$bookTitle`。运行得到 `《西游记》`，书名号内没有多余空格。笔记命令输出 `5`，无需先导出。

### 书目工具直接调用

回到 `examples/`，在 `catalog/jr.yaml` 中只引用编辑器：

```yaml
plugins:
  editor: ../editor/jr.yaml
```

进入 `catalog/`，分别查书目工具自己的入口和编辑器提供的入口，再调用新动作：

```sh
global-jr plugin list --project .
global-jr project info editor --project .
global-jr plugin info bookTitle --alias editor --project .
global-jr run editor.bookTitle 红楼梦
```

书目工具的公开列表是 `[]`。编辑器的 `entries` 只有动作 `bookTitle`，按别名查到 `editor.bookTitle`，运行得到 `《红楼梦》`。

此时执行 `global-jr project run --project . editor length count "  Notes  "` 应报找不到公开命令。

### 再给书目工具提供命令

只改 `editor/jr.yaml`，在 `exports` 下与 `actions` 同级加入：

```yaml
  cli:
    length: book#cli/notes
```

留在 `catalog/`，按编辑器的挂载名查子命令、读帮助并运行：

```sh
global-jr plugin info length --alias editor --project . --path count
global-jr project run --project . editor length count --help=cli
global-jr project run --project . editor length count "  Notes  "
```

编辑器新增一棵命令树 `length`。命令内部的 `$count` 仍在笔记项目解析，结果是 `5`。书目工具没有转导它，自己的公开列表仍是 `[]`。

挂载前后，`book` 都是[编辑器的私有绑定](../docs/projects/create.md#路径与可见性)，书目工具不能直接使用：

- 查询 `global-jr plugin info book.count --alias editor --project .` 或调用 `$editor.book.count` 都应失败。
- 运行命令时也不能把 `length` 换成 `book.notes`。

## 批量统计标题

进入完整的 `examples/command-tree/` 副本。将下面的内容保存为 `titles.yaml`。它沿用 [`count.yaml`](command-tree/count.yaml) 的调用，给 [`$count` 动作](command-tree/jr.yaml)加上[两组输入](../docs/execution/requests.md#同一动作的多组输入)。这里直接调用动作，不经过命令行解析。

```yaml
run: {$count: {text: "Quick start"}}
variants:
  first: {}
  second: {text: "  Notes  "}
```

```sh
global-jr preview titles.yaml
global-jr run titles.yaml
```

1. 看预览：`first` 沿用原文，`second` 的 `sources["/text"]` 指向 `/variants/second/text`。
2. 核对结果：`[{"id":"first","result":11},{"id":"second","result":5}]`。第二个标题去掉首尾空白后有 5 个字符。
3. 把第二项的 `text` 改为 `""`，再预览会因 `minLength: 1` 失败。改成 `"   "` 则预览通过，运行得到 `0`：输入校验发生在函数去空白之前。

## 运行三镜头示例

复制 [`examples/shots.yaml`](shots.yaml)、[`examples/local.yaml`](local.yaml) 和 `examples/plugins/`。本例用离线模块模拟素材读取、上传和视频生成。

三个镜头共用的参考图、画幅和默认时长在 `run` 里写一次。看 `variants` 就能比较每个镜头的提示词，只有拉远镜头单独指定了时长。

```sh
global-jr preview --config examples/local.yaml examples/shots.yaml
global-jr run --config examples/local.yaml examples/shots.yaml
```

预览中 `wide`、`close` 都是 5 秒；`pull-back` 是 10 秒，`sources["/duration"]` 指向 `/variants/pull-back/duration`。运行得到三个模拟结果。

把 `run` 里的 `duration: 5` 改为 `duration: 6`，另存为 `examples/longer.yaml`。再次预览，前两个镜头应一起变成 6 秒，单独指定的拉远镜头仍是 10 秒。

```sh
global-jr preview --config examples/local.yaml examples/longer.yaml
```

## 在当前进程调度

复制 [`examples/managed.yaml`](managed.yaml)、[`examples/batch.yaml`](batch.yaml) 和 [`examples/plugins/count.mjs`](plugins/count.mjs)。配置共享两份 `cpu`，每次计数占一份；请求把本批限制为一份。先预览，再运行：

```sh
global-jr preview --config examples/managed.yaml examples/batch.yaml
global-jr run --config examples/managed.yaml examples/batch.yaml
```

运行时两项不能同时占用这份额度。按 `id` 核对 `first` 得到 `5`、`second` 得到 `6`。结果数组的顺序不能证明执行顺序。要验证[额度检查](../docs/execution/requests.md#调度)，把请求中的 `cpu: 1` 改成 `cpu: 0` 再预览，首项所需的一份已超过本批上限。改回 `1` 后可继续运行。

要让不同批次共享额度，见[嵌入运行时](../docs/plugins/binding.md#嵌入运行时)或[托管调度器](../docs/hosting/batches.md)。

## 用已有程序检查视频尺寸

[工具项目](video-size/tools/jr.yaml)把 `ffprobe` 绑定为 `probe`，用[一个函数](video-size/tools/check.mjs)判断第一个视频流的宽度是否达标。[编辑项目](video-size/editor/jr.yaml)给工具取名 `video`，在[请求](video-size/editor/check.yaml)里选择文件和最小宽度。

1. 复制 `examples/video-size/`，进入副本的 `editor/`。运行 `global-jr preview check.yaml`，核对动作是 `video.check`、输入包含 `$video.probe` 和 `minWidth: 1920`。预览会加载受信模块，但不会启动本例的 `ffprobe`。
2. 实际运行需要 PATH 中的 `ffprobe`。在 `check.yaml` 里把 `clip.mp4` 换成有权读取的视频路径，路径相对 `editor/`。用 `global-jr run check.yaml` 查看 `result`。
3. 只把 `minWidth` 改为 `960` 再运行。若视频宽度为 1280，两次的 `width` 都是 `1280`，`meetsMinimum` 从 `false` 变为 `true`。

这里的[原生命令](../docs/plugins/binding.md#原生命令)接受一组程序参数，适用于受信请求。若要让外部用户选择文件，用适配函数限定参数并校验路径。

## 两个项目共用一次提交

第一个项目提交排序请求，第二个项目只查结果。服务用[本机程序](service/rank/sample.mjs)生成两条候选数据，不访问外部站点。

从完整发行版复制两个目录，保留相对路径。源码试跑也要使用构建后的客户端。

- [`examples/service/`](service/jr.yaml)：服务配置、排序项目和查询项目 `reader/`。
- [`plugins/just-run/service/`](../plugins/service/jr.yaml)：客户端清单和构建出的模块。两个项目都用别名 `svc` 引用它。

在两个终端进入副本的 `examples/service/`。核对 [`service.yaml`](service/service.yaml) 的 `listen` 指向空闲回环端口。示例未设认证，仅限受信单用户环境。

第一个终端运行 `global-jr serve service.yaml`，看到 `started: true` 后保持运行。若端口已占用，不要操作已有服务，在副本中换端口重试。

在第二个终端运行以下命令。预览只核对本地的 `svc.request` 和输入。若提交中断，先到 `reader/` 执行 `global-jr run query.yaml` 查原号，不要换号重提。

```sh
global-jr plugin info request --alias svc --project .
global-jr preview request.yaml
global-jr run request.yaml
cd reader
global-jr plugin info query --alias svc --project .
global-jr run query.yaml
cd ..
```

[提交](service/request.yaml)和[查询](service/reader/query.yaml)都等待 `sample-1`。两次 `run` 的首项 `result` 都是回执：`items[0].status` 应为 `done`，`items[0].result` 为 `A`（最稳定）。

若想先取回执，只在提交请求中省略 `wait: true`，由 `reader` 等待并核对结果。

### 换排序策略，复用采集结果

将 `request.yaml` 另存为 `next.yaml`，按下表依次修改副本，每次执行 `global-jr run next.yaml`：

| 改动 | 预期结果 | `samples.log` 中的采集轮次 |
| --- | --- | --- |
| 把外层 `id` 改为 `sample-2`，把回调从 `$stable` 换为 `$fast` | 按速度选出 `B` | 仍只有一行 `1` |
| 沿用 `$fast`，把 `id` 改为 `sample-3`、`round` 改为 `2` | 仍是 `B` | 追加一行 `2` |

新的提交号表示新工作；[采集动作](service/rank/actions.mjs)用 `round` 作查重键，所以换策略不必重新采集。进入 `reader/` 重跑 `global-jr run query.yaml`，原号 `sample-1` 的结果仍是 `A`。

回到 `examples/service/`，用 `global-jr service shutdown --config service.yaml` 关闭自己启动的实例。下次从头试验用新副本。接入自己的项目见[用动作提交和查询](../docs/hosting/batch-actions.md)。

## 组合、交付和接入工具

| 目标 | 示例与准备 |
| --- | --- |
| 让使用方改名挂载、切换依赖来源 | [直接引用作者清单](plugin-package.md#直接引用作者清单) → [换成插件包](plugin-package.md#保留别名换成插件包)（pnpm、Bun、tar） → [只交付独立命令](plugin-package.md#只交付独立命令) |
| 在运行时传入回调实参 | [手写回调与声明生成](plugin-callbacks.md)，从类型声明构建需要 Bun 和 TypeScript |
| 对比源码引用、本机安装与项目锁 | [发布同一工具的两个版本](project-versions.md)，需要 PowerShell 7.4+ 和 Bun |
| 试跑余额提醒 | 按[接入说明](../docs/service/attachments.md#接入监测项目试跑余额提醒)准备自己的空实例和[监测清单](monitor/jr.yaml)，用模拟余额触发提醒 |

下列示例只在**源码仓库**中提供，完整发行版不含这些目录：

| 目标 | 示例与准备 |
| --- | --- |
| 复看本地媒体 | 在[媒体组合示例](media/README.md)选请求，按需绑定[可选插件](../plugins/README.md#可选项目) |
| 复用现有 Markdown 阅读工具 | [mdpeek](mdpeek/README.md)，任选目录发行物或插件包；自动对照需同版两种制品 |
| 将外部程序作为动作调用 | [Decision 查询](decision/README.md)，另备可执行文件 |
