# Plot Kit：用已有数据绘图

| 要看什么 | kind | data |
| --- | --- | --- |
| 趋势、分组差异、相关性 | `line`、`bar`、`scatter` | 含横纵两列的记录数组或 CSV 路径，分组列用 `series` |
| 同一时轴上的声音和事件 | `waveform` | 时间 `time`（秒）及 `value`，可给 `events: [{time: 2, label: 触点}]` |
| 位置强弱、频谱 | `heatmap`、`spectrogram` | 行对应 y、列对应 x 的数值矩阵；或 `{x, y, values, xUnit, yUnit, unit}`（如 Audio Kit 的频谱文件） |
| 方向或路径 | `vector`、`trajectory` | 向量记录 `{x,y,dx,dy}`，或按顺序给出的坐标点 |

## 从实验表开始

准备 Python 3.12，按 `requirements.txt` 安装依赖。默认 Windows 调用 `python`，其他系统调用 `python3`；也可用 `PLOT_KIT_PYTHON` 指定解释器。在项目目录运行 `jr plot render chart.yaml`。路径相对 YAML；将路径换成 `-` 则从标准输入读 JSON 或 YAML，路径相对当前目录。

```yaml
kind: line
data:
  - {size: 256, score: 72, group: A}
  - {size: 512, score: 90, group: A}
  - {size: 256, score: 80, group: B}
  - {size: 512, score: 88, group: B}
x: {field: size, unit: px}
y: {field: score}
series: group
preset: [compact, comparison]
width: 1200
```

- `data` 可直接给 CSV（首行为列名）或 JSON 路径。折线用空值断开缺测段。柱状图横轴可用分类名，其他坐标取数值。
- `compact` 取 960 × 540、紧凑刻度、隐藏图例。`comparison` 打开图例，纵轴固定百分制 0–100。默认 1200 × 675；预设从左到右逐字段覆盖，最后用显式参数，数组整体替换。
- 坐标轴还可填 `label` 和 `domain: [下界, 上界]`。多图比较固定轴范围，热图用同一 `cmap` 和 `range`，其他图用 `colors` 数组。
- 返回 `image` 和 `receiptFile`。回执的 `resolved` 是可直接修改的请求，`result` 记录实际轴范围、色标和路径。保持数据文件可用，执行 `jr plot render <回执路径>` 可重绘到新目录。显式 `outDir` 必须尚不存在。

## 从计算结果绘图

在使用方声明 `image` 和 `plot` 两个项目后，将下例作为 JR 请求运行。用 640 × 360 的源图，左上为原点，纵轴从上向下增加。透明层与底图对齐后可交回图像工具合成。用 `step` 抽稀向量，`scale` 乘位移长度。

```yaml
run:
  $plot.plot:
    source: {$image.flow: {images: [a.png, b.png], step: 8}}
    select: pairs.0.vectors
    kind: vector
    layer: true
    width: 640
    height: 360
    x: {domain: [0, 640]}
    y: {domain: [360, 0]}
    step: 2
    scale: 3
```

`source` 只调用一次，`select` 以点分隔字段和数组下标（例如 `channels.0.spectrumFile`）。成功同时返回上游 `data`；若绘图失败则返回 `status: partial`、`data` 和 `error`，把原结果作为 `data` 替代 `source` 即可重试。只取数时直接用计算动作。
