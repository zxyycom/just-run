# 按场景运行示例

先[准备 jr 和 global-jr](../docs/installation.md#运行-jr)。用 `global-jr check` 找到本版 README，从它所在的目录按需复制示例到空工作目录，保留相对路径。未另行说明时从工作目录运行。要试托管，见[两个项目共用一次提交](#两个项目共用一次提交)；要交付工具，见[从源码联调到插件包](#从源码联调到插件包)。

复看本地媒体时，从[源码中的媒体组合示例](media/README.md)选请求，按示例绑定所需的[可选插件](../plugins/README.md#可选项目)。

## 查看清单与命令帮助

复制 `examples/command-tree/`：

```sh
global-jr project inspect examples/command-tree/jr.yaml
cd examples/command-tree
global-jr project inspect
jr notes title --help
```

两次 [`inspect`](../docs/projects.md#读取展开后的清单) 读到同一份[笔记清单](command-tree/jr.yaml)。对照 `exports.cli.notes.commands`：`title` 已从 `$/defs/titles` 展开成子树，帮助中可见 `format`；`count <text>` 的目标仍是 `$count`。

这份清单没有 `defaultCli`，所以命令行中要写 `notes`。要让 `jr` 直接接受子命令，见[指定项目默认命令树](../docs/projects.md#指定项目默认命令树)。

## 批量统计标题

沿用 `examples/command-tree/` 副本。在 [`count.yaml`](command-tree/count.yaml) 的单次调用上加 `variants`，就能复用 [`notes count <text>`](command-tree/jr.yaml) 的动作约束。将以下内容另存为 `examples/command-tree/titles.yaml`：

```yaml
run: {$count: {text: "Quick start"}}
variants:
  first: {}
  second: {text: "  Notes  "}
```

```sh
cd examples/command-tree
global-jr preview titles.yaml
global-jr run titles.yaml
```

若已在[根教程](../README.md#运行第一个动作)的笔记目录中，跳过 `cd`。预览中 `second` 的 `sources["/text"]` 指向 `/variants/second/text`。运行返回 `[{"id":"first","result":11},{"id":"second","result":5}]`，第二个标题去掉首尾空白后有 5 个字符。把第二项的 `text` 改为 `""`，再预览会因 `minLength: 1` 失败。要改命令用法，见[签名与选项](../plugins/cli/README.md)。

## 用已有程序检查视频尺寸

[工具项目](video-size/tools/jr.yaml)把 `ffprobe` 绑定为 `probe`，用[一个函数](video-size/tools/check.mjs)判断第一个视频流的宽度是否达标。[编辑项目](video-size/editor/jr.yaml)给工具取名 `video`，在[请求](video-size/editor/check.yaml)里选择文件和最小宽度。

1. 复制 `examples/video-size/`，进入副本的 `editor/`。运行 `global-jr preview check.yaml`，核对动作是 `video.check`、输入包含 `$video.probe` 和 `minWidth: 1920`。预览不启动外部程序。
2. 实际运行需要 PATH 中的 `ffprobe`。在 `check.yaml` 里把 `clip.mp4` 换成有权读取的视频路径，路径相对 `editor/`。用 `global-jr run check.yaml` 查看 `result`。
3. 只把 `minWidth` 改为 `960` 再运行。若视频宽度为 1280，两次的 `width` 都是 `1280`，`meetsMinimum` 从 `false` 变为 `true`。

这里的[原生命令](../docs/plugins.md#原生命令)接受一组程序参数，适用于受信请求。若要让外部用户选择文件，用适配函数限定参数并校验路径。

## 两个项目共用一次提交

第一个项目提交排序请求，第二个项目只查结果。服务用[本机程序](service/rank/sample.mjs)生成两条候选数据，不访问外部站点。

从**完整发行版**复制两份目录，保持以下布局。只有 `just-run.min.mjs` 时缺少客户端项目和示例；从源码试跑可先[构建到新目录](../docs/development.md#独立构建-just-run)，再从构建结果复制。

- [`examples/service/`](service/jr.yaml)：整个目录，含服务配置、排序项目和第二个使用方 `reader/`。
- [`plugins/just-run/service/`](../plugins/just-run/service/jr.yaml)：客户端清单 `jr.yaml` 和同级的 `actions.mjs`。两个使用方都以 `svc` 引用这份清单。

在两个终端进入副本的 `examples/service/`。核对 [`service.yaml`](service/service.yaml) 的 `listen` 指向空闲回环端口。示例未设认证，仅限受信单用户环境。第一个终端运行 `global-jr serve service.yaml`，看到 `started: true` 后保持运行。若端口已占用，不要操作已有服务，在副本中换端口重试。

在第二个终端运行：

```sh
global-jr plugin info svc.request --project .
global-jr preview request.yaml
global-jr run request.yaml
cd reader
global-jr run query.yaml
cd ..
```

[提交](service/request.yaml)和[查询](service/reader/query.yaml)都等待 `sample-1`。两次 `run` 的首项 `result` 都是这批的回执：核对 `items[0].status` 为 `done`，`items[0].result` 为 `A`（最稳定）。若想先取回执，只在提交请求中省略 `wait: true`，由 `reader` 等待并核对结果。

将 `request.yaml` 另存为 `next.yaml`，按下表依次修改副本，每次执行 `global-jr run next.yaml`：

| 改动 | 预期结果 | `samples.log` 中的采集轮次 |
| --- | --- | --- |
| 把 `id` 改为 `sample-2`，把回调从 `$stable` 换为 `$fast` | 按速度选出 `B` | 仍只有一行 `1` |
| 沿用 `$fast`，把 `id` 改为 `sample-3`、`round` 改为 `2` | 仍是 `B` | 追加一行 `2` |

新的提交号表示新工作；[采集动作](service/rank/actions.mjs)用 `round` 作查重键，所以换策略不必重新采集。再到 `reader/` 查原号仍是 `A`。回到 `examples/service/`，用 `global-jr service shutdown --config service.yaml` 关闭自己启动的实例。下次从头试验用新副本。接入自己的项目见[用动作提交和查询](../docs/hosting.md#用动作提交和查询)。

## 从源码联调到插件包

在现有项目和 pnpm 工作区之外的空目录中新建相邻的 `stamp/` 和 `app/`。前者处理文本，后者给命令改名、选择离线发送动作。先只用 JR，切换到插件包时再准备打包工具。

### 直接引用作者清单

**提供方**：在 `stamp/package.json` 写 `{"name":"stamp","version":"1.0.0","files":["jr.yaml","act.mjs"]}`，在 `stamp/guide.txt` 写 `v1`。把以下函数保存为 `stamp/act.mjs`：

```js
import { readFileSync } from "node:fs";
export const echo = ({ text }) => text.trim().toUpperCase();
export const route = (input, ctx) => ctx.call(input.via, echo(input));
export const guide = () => readFileSync(new URL("./guide.txt", import.meta.url), "utf8").trim();
```

`stamp/jr.yaml` 公开命令树和两个动作。版本取自包清单，回调的实参和返回值共用同一份契约：

```yaml
name: stamp
version: ./package.json#/version
resources: [./guide.txt]
defaultAction: route
defs:
  text: {type: string, minLength: 1}
exports:
  cli:
    stamp:
      commands:
        echo <text>:
          call: $echo
          examples: [{text: " hello "}]
        guide: ./act.mjs#guide
  actions:
    echo: {module: ./act.mjs#echo, resultSchema: $/defs/text}
    route:
      module: ./act.mjs#route
      callbacks:
        /via: {schema: $/defs/text, resultSchema: $/defs/text}
```

**使用方**：在 `app/offline.mjs` 写 `export const a = s => "a:" + s; export const b = s => "b:" + s;`。在 `app/jr.yaml` 中把 `stamp` 挂到 `review check`：

```yaml
plugins:
  lib: ../stamp/jr.yaml
  a: ./offline.mjs#a
  b: ./offline.mjs#b
exports:
  cli:
    review:
      commands:
        check: lib#cli/stamp
```

在 `app/send.yaml` 写 `run: {$lib: {text: " hello ", via: {$a: {}}}}`。以下命令在 `app/` 执行：

```sh
global-jr project info lib --project .
jr review check echo --help=cli
jr review check echo " hello "
jr review check guide
global-jr preview send.yaml
global-jr run send.yaml
```

核对 `directory` 指向 `stamp/`。帮助中的示例应是下一行的 `jr review check echo " hello "`，执行得到 `HELLO`。`guide` 输出 `v1`，请求的 `result` 是 `a:HELLO`。

1. 在 `send.yaml` 中只把 `$a` 换成 `$b`，再运行请求得到 `b:HELLO`。把默认动作 `$lib` 写全为 `$lib.route`，结果不变。
2. 把 `stamp/guide.txt` 改成 `v2`，不改版本号。在 `app/` 重跑 `jr review check guide`，应读到 `v2`。

### 保留别名，换成插件包

准备 [pnpm、Bun 和 tar](../docs/distribution.md#交付可组合的插件包)。下面保留 `lib`，所以挂载和请求都不用改。

1. 在 `stamp/` 运行 `global-jr pack ../stamp.tgz`。
2. 给 `app/` 增加 `package.json`（内容为 `{"private":true}`），把 `app/jr.yaml` 中的 `lib` 一行换成 `lib: {package: stamp}`。在 `app/` 执行 `global-jr add ../stamp.tgz --project .`。
3. 将这个示例的 `stamp/` 临时改名。在 `app/` 复跑上面的命令：`source` 应为 `pnpm:stamp`，`packageVersion` 为 `1.0.0`。帮助和命令路径不变，`guide` 仍读到 `v2`，请求仍返回 `b:HELLO`。

### 只交付独立命令

在 `app/` 运行 `global-jr build ../mini`。把 `mini/` 中的 `review.mjs` 和 `guide.txt` 一起复制到空目录，在那里断网运行 `node review.mjs check guide`，应输出 `v2`。这里交付的是 `review` 命令树，不含使用方单独运行的 `send.yaml`；需要把回调也打进去时，见[固定组合](../docs/distribution.md#在固定组合中传入回调)。

## 运行三镜头示例

复制 [`examples/shots.yaml`](shots.yaml)、[`examples/local.yaml`](local.yaml) 和 `examples/plugins/`。请求在 `run` 中写一次参考图、画幅和时长，再用 `variants` 给三个镜头分别写提示词。本地配置选择模拟模块。

```sh
global-jr preview --config examples/local.yaml examples/shots.yaml
global-jr run --config examples/local.yaml examples/shots.yaml
```

预览中 `wide`、`close` 都是 5 秒；`pull-back` 是 10 秒，`sources["/duration"]` 指向 `/variants/pull-back/duration`。运行得到三个模拟结果。

## 在当前进程调度

复制 [`examples/managed.yaml`](managed.yaml)、[`examples/batch.yaml`](batch.yaml) 和 [`examples/plugins/count.mjs`](plugins/count.mjs)。配置共享两份 `cpu`，每次计数占一份；请求把本批限制为一份。两项依次取得名额，结果分别为 5 和 6。

```sh
global-jr run --config examples/managed.yaml examples/batch.yaml
```

要让不同批次共享额度，见[嵌入运行时](../docs/plugins.md#嵌入运行时)或[托管调度器](../docs/hosting.md)。

## 组合、交付和接入工具

| 目标 | 示例与准备 |
| --- | --- |
| 在运行时传入回调实参 | [手写回调与声明生成](plugin-callbacks.md)，从类型声明构建需要 Bun 和 TypeScript |
| 对比源码引用、本机安装与项目锁 | [发布同一工具的两个版本](project-versions.md)，需要 PowerShell 7.4+ 和 Bun |
| 复用现有 Markdown 阅读工具 | [mdpeek](mdpeek/README.md)，另备工具源码和构建产物 |
| 将外部程序作为动作调用 | [Decision 查询](decision/README.md)，另备可执行文件 |
| 试用 Generate 的公开命令和动作 | 已启用 Generate 时打开[项目随附的 README](../docs/installation.md#查阅本机文档)，用同目录的 `offline.mjs` 试跑；有源码时见[构建和试跑](../plugins/generate/README.md#从源码试跑) |
| 验证上传、提交和恢复 | [Generate 回环试跑](generate/README.md)，使用本地模拟服务。[托管交付工作流](../workflows/delivery.ts)另用 Bun 将[绑定工厂](../plugins/generate/index.ts)打包为临时的 `factories.mjs`，供[生成](hosted/generate.mjs)和[上传](hosted/upload.mjs)模块导入 |
