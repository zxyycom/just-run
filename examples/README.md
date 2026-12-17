# 按场景运行示例

先[准备 jr 和 global-jr](../docs/installation.md#运行-jr)。下面各节可单独运行，命令块从包含 `examples/` 的目录开始。使用安装版时，先把整个 `examples/` 复制到空工作目录，在副本上试用。最后一节标明了需要另备的工具或源码。

## 查看清单与命令帮助

```sh
global-jr project inspect examples/command-tree/jr.yaml
cd examples/command-tree
global-jr project inspect
jr notes title --help
```

两次 [`inspect`](../docs/projects.md#读取展开后的清单) 读到同一份[笔记清单](command-tree/jr.yaml)。对照 `exports.cli.notes.commands`：`title` 已从 `$/defs/titles` 展开成子树，帮助中可见 `format`；`count <text>` 的目标仍是 `$count`。

这份清单没有 `defaultCli`，所以命令行中要写 `notes`。要让 `jr` 直接接受子命令，见[指定项目默认命令树](../docs/projects.md#指定项目默认命令树)。

## 批量统计标题

在 [`count.yaml`](command-tree/count.yaml) 的单次调用上加 `variants`，就能复用 [`notes count <text>`](command-tree/jr.yaml) 的动作约束。将以下内容另存为 `examples/command-tree/titles.yaml`：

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

## 运行三镜头示例

[请求](shots.yaml)在 `run` 中写一次参考图、画幅和时长，再用 `variants` 给三个镜头分别写提示词。[本地配置](local.yaml)选择模拟模块。

```sh
global-jr preview --config examples/local.yaml examples/shots.yaml
global-jr run --config examples/local.yaml examples/shots.yaml
```

预览中 `wide`、`close` 都是 5 秒；`pull-back` 是 10 秒，`sources["/duration"]` 指向 `/variants/pull-back/duration`。运行得到三个模拟结果。

## 在当前进程调度

[配置](managed.yaml)共享两份 `cpu`，每次计数占一份；[请求](batch.yaml)把本批限制为一份。两项依次取得名额，结果分别为 5 和 6。

```sh
global-jr run --config examples/managed.yaml examples/batch.yaml
```

要让不同批次共享额度，见[嵌入运行时](../docs/plugins.md#嵌入运行时)或[托管调度器](../docs/hosting.md)。

## 组合、交付和接入工具

| 目标 | 示例与准备 |
| --- | --- |
| 在运行时传入回调实参 | [手写回调与声明生成](plugin-callbacks.md)，生成声明需要 Bun |
| 对比源码引用、本机安装与项目锁 | [发布同一工具的两个版本](project-versions.md)，需要 PowerShell 7.4+ 和 Bun |
| 复用现有 Markdown 阅读工具 | [mdpeek](mdpeek/README.md)，另备工具源码和构建产物 |
| 将外部程序作为动作调用 | [Decision 查询](decision/README.md)，另备可执行文件 |
| 试用 Generate 的公开命令和动作 | 已启用 Generate 时打开[项目随附的 README](../docs/installation.md#查阅本机文档)，用同目录的 `offline.mjs` 试跑；有源码时见[构建和试跑](../plugins/generate/README.md#从源码试跑) |
| 验证上传、提交和恢复 | [Generate 回环试跑](generate/README.md)，使用本地模拟服务。[托管交付工作流](../workflows/delivery.ts)另用 Bun 将[绑定工厂](../plugins/generate/index.ts)打包为临时的 `factories.mjs`，供[生成](hosted/generate.mjs)和[上传](hosted/upload.mjs)模块导入 |
