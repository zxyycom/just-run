# 媒体复看请求

这些是 JR 组合请求。按下表选一行，把请求复制到工作目录，在该目录的 `jr.yaml` 按[示例清单](jr.yaml)绑定所需别名，将插件路径改成相对该清单的实际路径。按[各插件说明](../../plugins/README.md#可选项目)准备依赖。直接动作里的相对路径按命令工作目录解释；用 `request` 引用业务文件时，文件内路径相对该文件。

在工作目录先预览，再运行。`preview` 核对声明和已知输入，嵌套调用的实际结果要等 `run`。输出是任务数组，单项读首项 `result`，多项按 `id` 找 `result`。

```sh
global-jr preview motion.yaml
global-jr run motion.yaml
```

| 选择请求 | 需要的别名 | 替换输入与读回 |
| --- | --- | --- |
| [总览](overview.yaml) → [回查](locate.yaml) | `image` | 填图片目录；将总览返回的 `receiptFile` 和图号填入回查请求，从 `hits`、`images` 找回原件和裁区 |
| [差分与局部对照](changes.yaml) | `image` | 填同尺寸原图和共同裁框；查 `difference` 的 `pairs` 与 `detail` 的 `images` |
| [分区光流热图](motion.yaml) | `video`、`image`、`plot` | 选至少两帧的时窗。每行一个分区，横轴为帧对起始秒数。辨别运镜见[整体平移与局部运动](../../plugins/image-kit/measurements.md#区分整体平移和局部运动) |
| [声画对点和波形](contact.yaml) | `video`、`audio`、`plot` | 指定同一源片、测量窗和已核实触点。先查 `data.sync.missing` 再读 `data.sync.deltaMs`，正值表示声晚。多触点见[多点匹配](../../plugins/audio-kit/README.md#jr-请求与对点) |
| [新一轮盲选](again.yaml) | `pick`、`image` | 填旧 `mapFile`、题号与新图。核对[继承与改稿权限](../../plugins/pick-board/README.md#另开一轮盲选)，保管新映射，仅向可信本机用户提供 `url`；静态图看 `board.status` |
| [批注复看](regions.yaml) | `pick`、`image` | 填已保存图片批注的 `mapFile`。`pointSize` 指定点注裁区边长；框注按原框。读 `images` 和 `warnings`，缺图处理见下文 |

## 读回与重试

- **批注复看**：部分缺失时拼剩余原件，读顶层 `warnings`。命中的图全部缺失时，`image.board` 报错并列出候选号 `id`、图片序号 `image`（从 0 起）和 `status: missing`。若只是没有命中，单独运行内层 `$pick.read`，按[图片批注与缺图](../../plugins/pick-board/README.md#图片批注与缺图)核对标签和批注类型。
- **绘图**：`saved` 读 `image`，`partial` 读 `error` 与上游 `data`。用这份 `data` 替换 `source`，保留适用的 `select` [重新绘图](../../plugins/plot-kit/README.md#读回与重绘)。只取数据时，把 `source` 下的调用直接放到 `run` 下。
