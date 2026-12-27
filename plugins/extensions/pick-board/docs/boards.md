# 用 Image Kit 拼版

## 只准备输入

只准备输入无需安装 Image Kit。把下例保存为 `board.yaml`，换成[已有批次](../README.md#先试文字评选)的 `mapFile` 和候选号。相对路径从该文件所在目录算起。

```yaml
mapFile: round/pick-board.json
ids: [M03, M07]
options: {preset: [review, codex]}
```

在插件目录或已挂载 `pick` 的项目中运行 `jr pick board board.yaml`。有可用图片时返回 `board.status: ready`。`board.input` 含原件路径，仅交给受信的拼版工具。

## 用回调出图

在工作目录的 `jr.yaml` 中把 Pick Board 和 Image Kit 分别绑定为 `pick` 和 `image`，为 Image Kit 准备 Python 3.12 和 Pillow。

将下面任一份 JR 请求另存为 `render.yaml`，在工作目录执行 `global-jr run render.yaml`，读首项 `result`。JR 请求中的路径相对工作目录，业务文件中的路径相对该文件所在目录。

**创建并拼全批**：把 [again.yaml](../examples/again.yaml) 复制到工作目录，按[另开一轮盲选](../README.md#另开一轮盲选)填写旧映射、题号和新图。下例沿用业务文件中的 `options`，把 `board` 回调写在 JR 请求里。

首次建批可改为复制 [blind.yaml](../examples/blind.yaml)，按[创建请求](../README.md#创建请求)填写图片目录，把下例改为 `request: blind.yaml`。拼版包含所有题的可用图片，包括明选题。

```yaml
run:
  $pick.create:
    request: again.yaml
    board: {$image.board: {}}
```

盲评前先核对成品有无来源线索或混入的明选图。只交付获准的成品和公开盲号，映射、回执及含原件路径的诊断留在本机。

**按原号另出**：填创建时返回的 `mapFile` 和实际候选号。也可按题号、标记或标签筛选，按需指定新的 `outDir`。

```yaml
run:
  $pick.board:
    mapFile: round/pick-board.json
    ids: [M03, M07]
    options: {preset: [review, codex], output: {max_width: 1200}, min_scale: 0.25}
    board: {$image.board: {}}
```

回调收到有序的 `images`（含 `file`、`id` 和可选的 `group`、单图尺度限制）、固定的 `label: {content: id, small: outside}` 和绝对路径 `outDir`。默认在映射所在目录下新建拼版子目录。

- `create` 和 `board` 共用 `options`，写在业务文件或与 `request` 同级，二选一，仅对本次拼版生效。`preset` 默认 `review`；名称或有序列表由 Image Kit 加载。还可设 `output`、`layout`、`columns`、`per_page`、`cost`、`context`。
- `min_image_edge` 限制内容短边像素，`min_scale` 限制相对裁后原件的比例。可在 `options` 中统一设置，也可在候选的图片列表里为单图覆盖，如 `images: [{file: a.png, min_scale: 0.5}]`。

## 拼版结果与重试

先看顶层 `warnings` 核对整批原件，按号另出时也可能包含筛选范围外的提醒。顶层 `status` 是评选进度，拼版看 `board.status`：

| 情况 | 结果与下一步 |
| --- | --- |
| Image Kit 拼版成功 | `saved`；读 `board.images`、页数 `board.pages`、`board.receiptFile` 和 `board.warnings`。部分缺图时保留其余图的原号 |
| 未传回调 | `create` 返回 `skipped`；`board` 有可用图时返回 `ready`，将 `board.input` 交给 Image Kit |
| 没有可用图 | `skipped`；读 `board.reason` 和顶层 `warnings` |
| 回调失败 | 动作报错，映射已保存。用诊断中的 `mapFile` 调 `open` 重取链接，或调 `$pick.board` 带回调重试 |

绑定命令树 `start <request>` 时，可将 `request: again.yaml` 改为 `request: {$input: {}}` 接收业务文件路径。

## 拼批注局部

先按[图片批注与缺图](../README.md#图片批注与缺图)核对 `view: regions` 的结果。遇到 `changed` 时先确认批注仍对应当前原件。要复现同一版反馈，在下例的 `mapFile` 旁加上整批读回的 `version`。

下例取标为“肩甲可用”的框注裁区或点注周围的局部（每轴最多 256 像素）；若标签打在候选上，会取该项全部图片批注：

```yaml
run:
  $image.board:
    images: {$pick.read: {mapFile: round/pick-board.json, view: regions, tag: 肩甲可用, pointSize: 256}}
    preset: detail
    label: {content: id, small: outside}
```
