# 按场景运行示例

**直接导入 Node 包**：按[公开模块示例](../docs/composition/node-modules.md)在仓库外编译 TypeScript。用 `main.mts` 读取设置、识别 PNG 和读写统计，用 `confirm.mts` 离线核对索引与出链。

**使用 JR**：先[准备 `jr` 和 `global-jr`](../docs/composition/tools.md#运行-jr)。从 `global-jr check` 返回的 `readme` 所在目录取本版文件。把选中的文件和目录一起复制到空工作目录，保留相对路径，只改副本。**预览也会加载模块，只用受信的文件。**

只有 `just-run.min.mjs` 时，可照着[手写回调](plugin-callbacks.md#手写回调)或[源码联调](plugin-package.md#直接引用作者清单)创建全部文件。需要随附材料时，取同版完整发行版。

| 要验证什么 | 从哪里开始 |
| --- | --- |
| 同一份笔记清单怎样提供命令和动作 | 复制整个 [`examples/command-tree/`](command-tree/jr.yaml)，[查看命令帮助](command-tree/README.md#查看清单与命令帮助)或[批量统计标题](command-tree/README.md#批量统计标题) |
| 怎样让第三个项目复用编辑器的新动作 | 沿用笔记副本，[给书目工具公开动作和命令](command-tree/README.md#把新写的一步留给别人) |
| 如何比较输入、限制并发或调用本机程序 | [模拟三个镜头](#运行三镜头示例) · [限制本批额度](#在当前进程调度) · [检查视频尺寸](#用已有程序检查视频尺寸) |
| 如何让服务接管工作 | 在受信单用户环境[启动本机计数服务](../plugins/service/examples/count.md)，或用完整发行版[跨项目查结果、换排序策略](service/README.md) |
| 如何分发和接入工具 | [切换依赖来源、试用不同版本和接入项目](#组合交付和接入工具) |

## 运行三镜头示例

复制 [`examples/shots.yaml`](shots.yaml)、[`examples/local.yaml`](local.yaml) 和整个 `examples/plugins/`。素材读取、上传和视频生成均由离线模块模拟。从含 `examples/` 的工作目录执行：

```sh
global-jr preview --config examples/local.yaml examples/shots.yaml
global-jr run --config examples/local.yaml examples/shots.yaml
```

三个镜头在 `run` 中共用参考图、画幅和默认时长，`variants` 分别给出提示词。
预览中 `wide`、`close` 都是 5 秒，`pull-back` 是 10 秒，后者的 `sources["/duration"]` 指向 `/variants/pull-back/duration`。

运行得到三个模拟结果，`result.media[0].value` 都是 `offline://image-host-a/eagle/ABC123`。

把 `run` 里的 `duration: 5` 改为 `duration: 6`，另存为 `examples/longer.yaml`。再次预览，前两个镜头应一起变成 6 秒，单独指定的拉远镜头仍是 10 秒。

```sh
global-jr preview --config examples/local.yaml examples/longer.yaml
```

## 在当前进程调度

复制 [`examples/managed.yaml`](managed.yaml)、[`examples/batch.yaml`](batch.yaml) 和 [`examples/plugins/count.mjs`](plugins/count.mjs)。从含 `examples/` 的工作目录执行：

```sh
global-jr preview --config examples/managed.yaml examples/batch.yaml
global-jr run --config examples/managed.yaml examples/batch.yaml
```

按 `id` 核对 `first` 得到 `5`、`second` 得到 `6`。配置提供两份 `cpu`，每次计数占一份。请求把本批限制为一份，所以两项不能同时占用额度。结果数组的顺序不能证明执行顺序。

要验证[额度检查](../plugins/execution/docs/scheduling.md#限制本批用量)，把请求中的 `cpu: 1` 改成 `cpu: 0` 再预览，首项所需的一份会超过本批上限。试完改回 `1`。

要在多批之间共享额度，可将同一请求和计数模块[交给服务执行](../plugins/service/examples/count.md)，或在应用中[嵌入运行时](../plugins/actions/docs/binding.md#嵌入运行时)。

## 用已有程序检查视频尺寸

复制整个 `examples/video-size/`，进入副本的 [`editor/`](video-size/editor/jr.yaml)。它引用[工具项目](video-size/tools/jr.yaml)，用[检查函数](video-size/tools/check.mjs)判断第一个视频流的宽度是否达标。

1. 运行 `global-jr preview check.yaml`，核对 `action` 为 `video.check`、输入包含 `$video.probe` 和 `minWidth: 1920`。[预览](../plugins/native-process/README.md#先预览视频检查请求)不启动 `ffprobe`。
2. 实际运行需要 PATH 中的 `ffprobe`。在 [`check.yaml`](video-size/editor/check.yaml) 中把 `clip.mp4` 换成有权读取的视频路径，相对 `editor/` 定位。运行 `global-jr run check.yaml` 查看 `result`。
3. 只把 `minWidth` 改为 `960` 再运行。若视频宽度为 1280，两次的 `width` 都是 `1280`，`meetsMinimum` 从 `false` 变为 `true`。

这里的[原生命令](../plugins/actions/docs/binding.md#原生命令)接受一组程序参数，适用于受信请求。让外部用户选择文件时，用适配函数限定参数并校验路径。

## 组合、交付和接入工具

| 目标 | 示例与准备 |
| --- | --- |
| 让使用方改名挂载、切换依赖来源 | [直接引用作者清单](plugin-package.md#直接引用作者清单) → [换成插件包](plugin-package.md#保留别名换成插件包)（pnpm、Bun、tar） → [只交付独立命令](plugin-package.md#只交付独立命令) |
| 在运行时传入回调实参 | [手写回调与声明生成](plugin-callbacks.md)，从类型声明构建需要 Bun 和 TypeScript |
| 对比源码引用、本机安装与项目锁 | [发布同一工具的两个版本](project-versions.md)，需要 PowerShell 7.4+ 和 Bun |
| 试跑余额提醒 | 按[接入说明](../plugins/service/docs/operations/attachments.md#接入监测项目试跑余额提醒)准备自己的空实例和[监测清单](monitor/jr.yaml)，用模拟余额触发提醒 |

下列示例只在**源码仓库**中提供，完整发行版不含这些目录：

| 目标 | 示例与准备 |
| --- | --- |
| 复看本地媒体 | 在[媒体组合示例](media/README.md)选请求，按需绑定[可选插件](../plugins/README.md#可选项目) |
| 复用现有 Markdown 阅读工具 | [mdpeek](mdpeek/README.md)，任选目录发行物或插件包；自动对照需同版两种制品 |
| 将外部程序作为动作调用 | [Decision 查询](decision/README.md)，另备可执行文件 |
