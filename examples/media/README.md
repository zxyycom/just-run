# 用 JR 串联媒体复看动作

从下表复制所需的请求到独立工作目录。文件里的 `run` 或 `tasks` 由 `global-jr run` 执行；单个插件命令只读业务参数。

例如两份同名的 `again.yaml`，本页的[组合请求](again.yaml)会同时拼版。若复制的是 [Pick 业务请求](../../plugins/extensions/pick-board/examples/again.yaml)，在绑定了 `pick` 的使用方根目录用 `global-jr exec --in . --from pick -- pick create again.yaml`。

| 要交付什么 | 请求与所需别名 | 准备输入 → 核对结果 |
| --- | --- | --- |
| 带图号的总览 | [overview.yaml](overview.yaml) · `image` | 把原图放在 `media/`，留出新目录 `overview/`。看 `images` 和 `guides`，保留私有 `receiptFile` |
| 按号找原件 | [locate.yaml](locate.yaml) · `image` | 沿用上例的回执和图号，按需替换 `receiptFile` 与 `ids`。从 `hits` 查命中，从 `images` 取原件和裁框 |
| 返修差分和局部对照 | [changes.yaml](changes.yaml) · `image` | 在 `defs` 填同尺寸前后图和公共裁框。按任务 `id` 查 `difference` 的 `pairs` 和 `detail` 的 `images` |
| 左右两区的运动热图 | [motion.yaml](motion.yaml) · `video`、`image`、`plot` | 选有纹理、至少含两帧的时窗。每列对应一对相邻帧，横轴为起始帧秒数，颜色表示位移幅值。判断运镜见[整体平移与局部运动](../../plugins/extensions/image-kit/docs/measurements.md#区分整体平移和局部运动) |
| 声画时差和波形 | [contact.yaml](contact.yaml) · `video`、`audio`、`plot` | 在 `defs.file` 填源片，调整取帧时点和测量窗。查 `data.sync.contactTime` 与 `missing`，无缺项再读 `deltaMs`，正值为声晚。[多个触点另用 `contactTimes`](../../plugins/extensions/audio-kit/README.md#jr-请求与对点) |
| 旧备选和新图重新盲选 | [again.yaml](again.yaml) · `pick`、`image` | 填旧 `mapFile`、有备选的题号和新图。先核对[公开内容与改稿权限](../../plugins/extensions/pick-board/README.md#另开一轮盲选)。保管新映射，仅向可信本机用户给 `url` |
| 按批注编号看局部 | [regions.yaml](regions.yaml) · `pick`、`image` | 填已有图片批注的 `mapFile`。`pointSize` 控制点注边长，框注沿用原框。按 `images` 和 `warnings` 检查覆盖范围 |

## 在工作目录运行

1. [准备 JR](../../docs/composition/tools.md#运行-jr) 和[所选插件的依赖](../../plugins/README.md#可选项目)。在工作目录的 `jr.yaml` 中按[示例清单](jr.yaml)绑定所需别名，插件路径相对清单填写。示例清单里的 `../../plugins/` 对应源码布局。
2. 在该目录执行命令。示例中动作的相对路径以命令工作目录为准；通过 `request` 引用业务文件时，文件内路径相对该文件。
3. 以热图为例，先预览声明和已知输入，再运行以检查实际媒体和嵌套结果。运行返回任务数组；单任务读首项 `result`，多任务按 `id` 取 `result`。

```sh
global-jr preview motion.yaml
global-jr run motion.yaml
```

## 读回与重试

- **绘图**：`saved` 读 `image`、`receiptFile`；`partial` 用 `error` 和上游 `data` [重绘](../../plugins/extensions/plot-kit/README.md#读回与重绘)。只取数据时，把 `source` 下的动作直接放在 `run` 下。
- **盲选**：评选进度看 `status`，拼版看 [`board.status`](../../plugins/extensions/pick-board/examples/boards.md#拼版结果与重试)。示例保留旧候选的来源编号，旧评语留在旧批次。
- **批注**：部分缺图时仍拼其余局部。若无图可拼，单独把 `$pick.read` 动作放在 `run` 下，按[批注与缺图](../../plugins/extensions/pick-board/README.md#图片批注与缺图)区分缺原件和未命中。
