# Plot Kit：用已有数据绘图

| 要看什么 | `kind` | `data` |
| --- | --- | --- |
| 趋势、分组差异、相关性 | `line`、`bar`、`scatter` | 含横纵两列的记录数组或 CSV 路径，分组列用 `series` |
| 同一时轴上的声音和事件 | `waveform` | 时间 `time`（秒）及 `value`，可给 `events: [{time: 2, label: 触点}]` |
| 各分区随时间的变化 | `heatmap` | 记录表，`x.field`、`y.field`、`value` 默认分别取 `time`、`region`、`magnitude` |
| 空间分布、频谱 | `heatmap`、`spectrogram` | 数值矩阵（行对应 y，列对应 x），或带坐标的 `{x, y, values, xUnit, yUnit, unit}`（如 Audio Kit 频谱文件） |
| 方向或路径 | `vector`、`trajectory` | 向量记录 `{x,y,dx,dy}`，或按顺序给出的坐标点 |

JR 动作的输入四选一：`request` 给请求文件或回执路径，`data` 画单图，[`panels`](#多份数据共轴比较) 做共轴比较，[`source`](#从计算结果绘图) 调用上游动作取数。重绘和失败处理见[读回与重绘](#读回与重绘)。

## 从实验表开始

准备 Just Run、Python 3.12 和[绘图依赖](requirements.txt)。Windows 默认调用 `python`，其他系统调用 `python3`。

用 `global-jr settings set @just-run/plot-kit python <解释器绝对路径> --scope user` 单独指定解释器。将 `@just-run/plot-kit` 换成 `--shared` 可与其他媒体插件共用。只在当前项目接入时，给设置命令加 `--in .`。

解释器依次取 `PLOT_KIT_PYTHON`、插件专属设置、共用设置、平台默认。
解释器设置文件只读受信的全局层和用户层。可写 `python: {$findPython: {}}`，由全局项目导出的 `findPython` 按需返回路径。

从源码运行、构建或打包前，在本插件目录执行 `global-jr install --in . --frozen-lockfile` 安装插件依赖（需 pnpm 11.9.0）。独立命令已内嵌 Node 依赖。

将以下内容保存为 `chart.yaml`，在插件目录运行 `jr plot render chart.yaml`。命令读取一份不超过 1 MiB 的 UTF-8 YAML/JSON 对象，直接传 `data` 或 `panels`。

文件内的路径以请求文件目录为基准，管道输入 `-` 以当前目录为基准。可用 `baseDir` 从该位置另选目录。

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
- 坐标轴可填 `label` 和 `domain: [起点, 终点]`。热图用 `cmap` 和 `range: [最小值, 最大值]`，其他图用 `colors` 数组。

## 多份数据共轴比较

用 `panels` 代替顶层 `data` 或 `source`，按数组顺序从上到下画在一张 PNG 上。以下请求可直接存为 `compare.yaml`，运行 `jr plot render compare.yaml`。两图在第 2 秒都取值 2，应为同色；横轴覆盖 0.5–3.5 秒，色标覆盖 0–4。

```yaml
kind: heatmap
select: series
x: {unit: s}
unit: px/pair
panels:
  - title: A
    data:
      series: [{time: 1, region: 1, magnitude: 0}, {time: 2, region: 1, magnitude: 2}]
  - title: B
    data:
      series: [{time: 2, region: 1, magnitude: 2}, {time: 3, region: 1, magnitude: 4}]
```

已有两份光流结果时，把上例每个面板的 `data` 换成各自完整结果。`select: series` 对内联数组和外置 JSON 路径都适用。

### 只共用时间轴

波形和频谱的纵轴量纲不同，设 `shareY: false`。用同一段音频核对触点时，把下面的两个路径换成实际的 `waveformFile`、`spectrumFile`，调整时窗和事件时间：

```yaml
shareY: false
x: {label: 原片时间, unit: s, domain: [1.8, 2.3]}
events: [{time: 2, label: 触点}]
panels:
  - {title: 波形, kind: waveform, data: wave.json, y: {domain: [-1, 1]}}
  - {title: 频谱, kind: spectrogram, data: spectrum.json, y: {label: 频率}}
```

### 共享范围和单位

- 每项必填 `data`，可分别写 `title`、`kind`、`select`、`x`、`y`、`value`、`series` 等。顶层 `title` 是总标题，`width`、`height` 是整图尺寸。面板只读已有数据；透明叠层 `layer` 用单图。
- x 轴始终共享，y 轴默认共享。共享范围按全部面板自动确定，或在顶层用 `x.domain`、`y.domain` 指定；`shareY: false` 时每项可单独给 `y.domain`。事件线按相同 x 坐标画在每个面板。请先统一时间原点和单位，绘图不重采样、不换算单位。分类柱图只与柱图比较。
- 所有热图与频谱共用顶层 `cmap` 和取值范围，即使 `shareY: false` 也一样。`legend: true` 时显示一根色标。默认按全组有效值取范围；跨次比较可显式固定 `range`。
- 共用轴与色标时，矩阵的 `xUnit`、`yUnit`、`unit` 与面板、顶层声明必须一致。显式单位可以补缺，已有单位冲突会报错。秒与毫秒先换算；光流幅值与频谱能量分别出图。
- 结果顶层给共享的 `x`、共享时的 `y`、有热图时的 `range`；`panels` 按输入顺序列出 `kind`、实际 `x`、`y` 和适用的 `range`。回执保存各面板的取数依据。

## 从计算结果绘图

**分区热图**：已有带时点的 `image.flow` 结果时，传 `kind: heatmap` 和 `select: series`，`data` 放完整结果对象。每个时间、分区组合只收一条记录；缺格留空，重复坐标先分组或汇总。至少需要一个有效读数。换成速度用 `value: speed` 并相应改单位。

**矩阵坐标**：`x`、`y` 数组给格心，各轴须严格递增或严格递减，多格按相邻坐标中点分界。只有一列或一行时，矩阵对象可分别给正数 `xStep`、`yStep` 指定该轴单格跨度，缺省为 1。

声谱可直接传 Audio Kit 的 `spectrumFile`，保留原片秒数、频率和步长。

**向量叠层**：在使用方绑定 `image` 和 `plot` 后，将下例存为 `flow.yaml`，执行 `global-jr run flow.yaml`，读首项 `result`。两张源图均为 640 × 360，左上为原点。`layer: true` 需要两轴范围，纵轴反向以对齐原图。

图像动作每隔 8 px 取样；绘图动作再每 2 条取一条，箭头长度放大 3 倍，缺测向量跳过。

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

`source` 是 JR 动作槽位，只调用一次。业务文件用 `data` 或 `panels` 传已有数据。`select` 按点分隔字段和从 0 起的数组下标。

沿途遇到文件路径就读入，再继续取值：`pairs.0.vectors` 允许 `pairs` 和 `vectors` 各自为 JSON 路径，`channels.0.spectrumFile` 可直接读取频谱。文件内相对路径以该文件所在目录为准。

## 读回与重绘

- **`saved`**：读 PNG 路径 `image` 和 `receiptFile`，用了 `source` 还会得到原始上游结果 `data`。显式 `outDir` 须为新目录；省略时在当前工作目录新建唯一目录。
- **`partial`**：仅当 `source` 已取数、后续绘图失败且调用未取消时返回。按 `error` 修正请求，用返回的 `data` 替换 `source`，保留适用的 `select`，换新目录重绘。上游失败、取消或直接用 `data`、`panels` 绘图失败时，动作报错。
- **复用回执**：运行 `jr plot render <回执路径>`。回执的 `result` 记录实际范围与路径。要改参数，另存 `resolved` 为新请求，保留其中引用的数据文件和剩余 `select` 路径。单份内联数据紧凑编码超过 256 KiB 时另存为 `data-序号.json`（从 0 起）。

## 单独验证与交付

在插件目录用装有绘图依赖的 Python 执行 `python -B -m unittest -v test_plot`。用 `global-jr pack <新文件.tgz>` 交付可组合插件，或用 `global-jr build <新目录>` 交付独立命令，保留配套的 `plot.py`。

将上面的 `compare.yaml` 放在临时目录，在该目录执行 `node <构建目录>/plot.mjs render compare.yaml`，核对共享范围和两个面板；再用返回的 `receiptFile` 替换 `compare.yaml` 运行，确认生成新目录且范围一致。无需其他媒体插件或运行中的服务。
