# Plot Kit：用已有数据绘图

| 要看什么 | `kind` | `data` |
| --- | --- | --- |
| 趋势、分组差异、相关性 | `line`、`bar`、`scatter` | 含横纵两列的记录数组或 CSV 路径，分组列用 `series` |
| 同一时轴上的声音和事件 | `waveform` | 时间 `time`（秒）及 `value`，可给 `events: [{time: 2, label: 触点}]` |
| 各分区随时间的变化 | `heatmap` | 记录表，`x.field`、`y.field`、`value` 默认分别取 `time`、`region`、`magnitude` |
| 空间分布、频谱 | `heatmap`、`spectrogram` | 数值矩阵（行对应 y，列对应 x），或带坐标的 `{x, y, values, xUnit, yUnit, unit}`（如 Audio Kit 频谱文件） |
| 方向或路径 | `vector`、`trajectory` | 向量记录 `{x,y,dx,dy}`，或按顺序给出的坐标点 |

## 从实验表开始

准备 Just Run、Python 3.12 和 [绘图依赖](requirements.txt)。Windows 默认调用 `python`，其他系统调用 `python3`；可用 `PLOT_KIT_PYTHON` 指定解释器。在插件目录运行 `jr plot render chart.yaml`。JSON/YAML 文件内路径相对请求文件；用 `-` 读标准输入时相对当前目录。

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

- `data` 可给 CSV（首行为列名）或 JSON 路径。折线按输入顺序连接，纵轴缺测用 `null` 或空字段断开。柱状图横轴可用分类名，其他坐标取数值。
- 默认 1200 × 675。`compact` 取 960 × 540、紧凑刻度、隐藏图例。`comparison` 打开图例，纵轴设为 0–100 和 `%`，数据须已是百分数。预设从左到右逐字段覆盖，最后用显式参数，数组整体替换。上例得到 1200 × 540，显示图例。
- 坐标轴可填 `label` 和 `domain: [起点, 终点]`。多图比较固定轴范围，热图用相同的 `cmap` 和 `range: [最小值, 最大值]`，其他图用 `colors` 数组。
- 成功返回 `status: saved`、PNG 路径 `image` 和 `receiptFile`。显式 `outDir` 须为新目录；省略时在当前工作目录新建唯一目录。回执的 `resolved` 是可修改的请求，`result` 记实际轴范围、色标和路径。保留引用的数据文件，用 `jr plot render <回执路径>` 重绘。

## 从计算结果绘图

**分区热图**：已有带时点的 `image.flow` 结果时，传 `kind: heatmap` 和 `select: series`，`data` 放完整结果对象。每个时间、分区组合只收一条记录；缺格留空，重复坐标先分组或汇总。换成速度用 `value: speed` 并相应改单位。

**矩阵坐标**：`x`、`y` 数组给格心，多格按相邻坐标中点分界。只有一列或一行时，矩阵对象可分别给正数 `xStep`、`yStep` 指定该轴单格跨度，缺省为 1。声谱直接传 Audio Kit 的 `spectrumFile` 路径，保留原片秒数、频率和步长。

**向量叠层**：在使用方绑定 `image` 和 `plot` 后，将下例存为 `flow.yaml`，执行 `global-jr run flow.yaml`，读首项 `result`。两张源图均为 640 × 360，左上为原点。`layer: true` 需要两轴范围，纵轴反向以对齐原图。图像动作每隔 8 px 取样；绘图动作再每 2 条取一条，箭头长度放大 3 倍，缺测向量跳过。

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

`source` 只调用一次。`select` 先在返回值中按字段和从 0 起的下标取值，再读取选中的文件（如 `channels.0.spectrumFile`）。若上游已给 `seriesFile`，可直接用它作 `data`；需要继续索引文件内某一项时，先读出 JSON 数组。

组合成功同时返回上游结果 `data`。取数成功但绘图失败时，读 `status: partial`、`error` 和 `data`。修正绘图参数，用返回的 `data` 替换 `source`，保留适用的 `select`，换新目录重绘。

在插件目录用 `python -B -m unittest -v test_plot` 验证。`global-jr pack <新文件.tgz>` 交付可组合插件，`global-jr build <新目录>` 交付独立命令；保留配套的 `plot.py`，用 `node <新目录>/plot.mjs render chart.yaml` 运行。
