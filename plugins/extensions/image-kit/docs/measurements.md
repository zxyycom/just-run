# Image Kit：原件取数、标注与合成

| 要判断什么 | 动作与输入 | 直接读数 | 可选成品 |
| --- | --- | --- | --- |
| 点的颜色、区域的明暗 | `measure`：原件、点或裁框，可给底色 | RGBA、亮度和分区统计 | 原像素裁片、指定底色合成 |
| 透明边缘是否干净 | `measure`：带透明通道的原件 | 原始 alpha 范围和分布 | 黑白底并排、灰度蒙版 |
| 哪些帧值得复查 | `measure`：按需选 [下列指标](#可选画质指标) | 清晰度、曝光两端占比、RGB 分布、非透明框 | 可另取裁片复核 |
| 一组图里有无近重复 | `duplicates`：至少两张，可不同尺寸 | 达到相似度下限的图片对 | 仅给候选，不改原件 |
| 同取景返修改在哪里 | `compare`：同尺寸前后图，可给保护蒙版 | 变化框、像素数、保护区变化量、逐对差分 | 同尺度前后裁片、叠图、差图 |
| 哪侧停住、何时折返 | `flow`：有序图像对或帧序列 | 带符号位移、分区幅值、轨迹、有效像素数 | 将数据交给 Plot Kit 画箭头或热图 |
| 已知坐标或现成图层 | `annotate`：原图和标记列表 | 原件裁框、成品尺寸与缩放 | 标注图、透明标注层、合成图 |

## 调用

在插件目录运行 `jr image measure request.yaml`，或把 `measure` 换成上表对应动作。命令已指定动作名，JSON/YAML 中路径相对请求文件；传 `-` 时相对当前目录。依赖与解释器见 [Image Kit](../README.md)。

- `images` 可给目录或有序列表，元素是文件名或 `{file, id?, frame?, time?, crop?, group?}`。`time` 是实际时点（秒），不按帧号推算。
- 也可用 [`selection` 按拼板回执定位](../README.md#按回执回到原件)，例如 `selection: {receiptFile: board/receipt.json, ids: ['03'], crop: [10,20,60,80]}`，直接在原件取数。
- 全部点 `[x,y]`、框 `[左,上,右,下)` 用 EXIF 转正后的原件整数像素，左上为原点，向右、向下为正。单图 `crop` 优先于请求的公共 `crop`，默认全图。选区内的点仍填原图坐标。取数不缩放。`grid: [列数,行数]` 默认 `[1,1]`，按裁区逐行向右分区。
- 返回 JSON，含 `op`、`coordinates` 与 `units`。若 `images` 接收带 `receiptFile` 的上游结果，或用 `selection` 定位，顶层 `upstreamReceiptFile` 指向相应回执。
- 把上游结果整体传入 `images`，顶层 `warnings` 会保留[缺图等提醒](../README.md#jr-组合分发与验证)。先检查剩余图数与时点：`compare`、`flow` 会把缺图两侧留下的图当作相邻对。
- 按图取 `items`，每项的 `source` 是原件记录（`file,id,time,size,crop` 及传入的帧号等）。成对动作取 `pairs`，每对的 `from`、`to` 是前、后图原件记录。
- `compare`、`flow` 按输入顺序只取相邻对，转正尺寸和裁框必须相同；`dt` 是后减前的秒数，时点不全则为 `null`。
- 小表直接读数组；大表按同名字段中的 JSON 路径读取，见[复用数据与明细](#复用数据与明细)。出图或外置明细时，`outDir` 指定新目录，省略则在路径基准下新建唯一目录。图片另存 PNG，回执给绝对路径。测量中断时检查诊断所列的部分输出，换新目录重试。

## measure：点与区域

```yaml
images: [a.png]
crop: [10, 20, 60, 80]
points: [[15, 25], [21, 32]]
background: "#204080"
views: [crop, composite, blackWhite, alpha]
outDir: inspect
```

拼版和计算统一使用 8 位 RGBA。16 位灰度图（`I;16` 系列）按完整量程从 0–65535 映射到 0–255，除以 257 后四舍五入。要保留 `I;16` 灰度原值，用 [`revisit`](../README.md#按回执回到原件) 另存。

不传 `background` 测原件，包括全透明像素下的 RGB。给不透明底色时，先合成再取色与亮度；`alpha` 统计仍来自原件。

- `points` 每点有 `x,y,rgba,brightness`。亮度用 8 位灰度（约 0.299R + 0.587G + 0.114B）。
- `brightness` 是整个裁区的 `min,max,mean`，`regions` 给各区的 `box` 与亮度。
- `alpha` 除了 `min,max,mean`，还给出全透明（0）、半透明（1–254）、不透明（255）的像素数 `transparent,partial,opaque`。

`views` 只输出选中项：原件裁片、指定底色合成（需 `background`）、左黑右白并排、alpha 灰度。每项的 `views` 按名称给路径；并排图每半张各对应完整裁框。

### 可选画质指标

```yaml
images: [{file: a.png, time: 0}, {file: b.png, time: 0.1}]
metrics: [sharpness, exposure, color, alphaBounds]
background: "#808080"
```

在 `metrics` 中列出所需指标，按名称从 `items[i]` 读取，例如 `items[0].exposure.darkFraction`。除 `alphaBounds` 外，指标沿用取色时的底色。

`sharpness` 和 `exposure` 还会在 `items[i].regions` 中按 `grid` 分区计算。

| 指标 | 返回值和读法 |
| --- | --- |
| `sharpness` | 8 位灰度的拉普拉斯响应方差，另需光流所用的 NumPy 和 OpenCV。同尺度同内容下越大通常边缘越清楚，噪点也会抬高数值 |
| `exposure` | `darkFraction` 是灰度 ≤ 5 的像素占比，`brightFraction` 是 ≥ 250 的像素占比，均为 0–1。黑白背景也计入 |
| `color` | `r,g,b` 各 16 个计数，依次对应 0–15、16–31、…、240–255，各通道计数和等于裁区面积 |
| `alphaBounds` | 裁区内原件 alpha 大于 0 的像素外接框，含半透明边缘，使用原图坐标；裁区全透明返回 `null` |

## compare：逐对差分

```yaml
images: [before.png, after.png]
mask: protect.png
threshold: 2
perceptual: true
views: [before, after, overlay, diff]
outDir: changes
```

按原始 8 位 RGBA，取每像素最大的通道绝对差。严格大于 `threshold`（默认 0，范围 0–255）才计入 `changedPixels` 和原图变化框 `bbox`，无变化时框为 `null`。`meanDelta`、`maxDelta` 不扣阈值。

`protected` 单列同尺寸灰度蒙版中纯黑保护区的统计。`pairs[].regions` 按 `grid` 给出各分区的差分。`views` 可取前、后裁片、各半叠图、最大通道差灰度图。未对齐和有损编码也会造成变化。

可选 `perceptual: true` 在 `pairs[].similarity` 附加整幅裁区的视觉近似分数，不受保护蒙版和差分阈值影响。与 [近重复筛查](#duplicates全组近重复候选)使用同一算法。

## duplicates：全组近重复候选

```yaml
images: [a.png, b.jpg, a-small.png]
minSimilarity: 0.95
```

运行 `jr image duplicates request.yaml` 或调用 `$image.duplicates`。逐张与前面所有图片比较，允许尺寸不同。例中检查图对 1–2、1–3、2–3。

`pairs` 的每条记录含 `from`、`to` 和 `similarity`；无命中为 `[]`，大表按[明细路径](#复用数据与明细)读取。只保留分数大于等于 `minSimilarity`（0–1，默认 0.95）的图对。按图片数平方增加比较次数，建议按批次筛选。

先预乘 alpha，把裁区缩放到 32 × 32，再取四通道中最大的均方根误差，分数为 `1 − 误差 / 255`。全透明处的隐藏颜色不影响分数。分数为 1 只表示缩略图一致；细字、微小动作、比例差异可能被忽略，移位或裁切也可能漏掉相似图。请按原件复核，不自动删除或选用。

## flow：逐对位移与轨迹

```yaml
images:
  - {file: a.png, id: F25, frame: 25, time: 1.00}
  - {file: b.png, id: F26, frame: 26, time: 1.04}
  - {file: c.png, id: F28, frame: 28, time: 1.12}
grid: [2, 1]
step: 16
tracks: [[32, 48]]
globalMotion: compensate
```

- `pairs[0].regions` 从左到右给出 `box,validPixels,dx,dy,magnitude,speed`。三个位移量分别取有效像素的水平位移、垂直位移、向量长度的中位数。幅值是运动强弱，不是中位向量的长度。
- `pairs[0].vectors` 用前图采样位置 `x,y` 和带符号的 `dx,dy` 画箭头。`step` 是采样间距（原图 px），默认裁区长边除以 12 向上取整，1 为逐像素，0 不出向量。分区统计不依赖采样密度。
- 位移、幅值为 px/帧对；仅当实际 `dt > 0` 时给出 `speed = magnitude / dt`（px/s），否则为 `null`。
- `tracks` 传首帧种子点，返回按种子顺序排列的轨迹，每点保留帧标识、时间和原图坐标。沿各对的局部位移场取最近像素，逐帧累加，丢失后不猜位置。
- 在裁区的原始 RGB 灰度上估算 Farnebäck 光流，不按透明度加权。起点和预测落点均需有局部二维纹理（15 px 邻域的最小特征值大于 0.00001）。缺测为 `null`，静止为零位移；运镜、遮挡、跨帧大跳都会影响判断。这不是物体识别。

### 区分整体平移和局部运动

只看原始光流时省略 `globalMotion`。要判断局部是否随背景一起移动，先确认背景占多数有效纹理，且画面运动以平移为主。主体占满画面、转场、旋转、变焦或视差明显时，整体位移不能代表相机运动。开启后，顶层 `globalMotion` 记录所选模式：

- `estimate`：保留原始读数，另给 `pairs[].globalMotion`（`validPixels,dx,dy,magnitude,speed`）。取整个裁区内所有有效位移的水平、垂直中位数，幅值取该向量的长度。符号表示画面内容移动方向。无有效像素时四个运动量均为 `null`。
- `compensate`：先从每个有效向量扣除上述平移，再计算 `regions`、`vectors` 和 `series` 的位移、幅值及速度。向量起点和 `tracks` 始终用原图坐标跟随真实落点，方便复查。

生成[分区时间表](#复用数据与明细)时，两种模式都附 `globalDx,globalDy,globalMagnitude`。例如背景右移 3 px、人物右移 5 px，补偿后人物约右移 2 px。`tracks` 仍沿人物在原图上的实际位移前进。

## 复用数据与明细

传多张图片且至少有一个时点时，`measure`、`compare`、`flow` 另给分区时间表 `series`，每条有 `region`（从 1 起）、`id,time`，成对时带 `endId,endTime`。

画线时用起点 `time` 作横轴；纵轴可选平均亮度 `brightness`、`meanDelta`、`changedPixels` 或光流 `magnitude,speed,dx,dy` 中本动作给出的列。

按需开启后还可取 `sharpness,darkFraction,brightFraction` 或 `similarity`。整幅裁区的近似分数和全局运动在同一对的各区重复。保留缺值，不补等间隔时轴。

例如，在绑定了 `video` 和 `image` 的 JR 项目中，将下面的 JSON 保存为 `flow.json`，执行 `global-jr run flow.json`，读取首项 `result`。四帧取三对，每对两区，得到六条强弱记录；若跟踪未丢失，可和 `tracks[0]` 的四个位置对照：

```json
{"run":{"$image.flow":{"images":{"$video.frames":{"file":"fixture.mkv","indices":[0,1,2,3]}},"grid":[2,1],"step":0,"tracks":[[64,48]]}}}
```

| 要画什么 | Plot Kit 取数示例 |
| --- | --- |
| 左右两区运动强弱 | `select: series`，`kind: line`，`series: region`，`x: {field: time, unit: s}`，`y: {field: magnitude, unit: px/pair}` |
| 分区随时间的变化 | `select: series`，`kind: heatmap`，默认按 `time`、`region` 展开 `magnitude`；上例得到两行三列 |
| 第一对图的方向 | 先把上例 `step: 0` 换成正数导出向量，再用 `select: pairs.0.vectors`、`kind: vector`。叠层按原件范围设置两轴，如高 360 px 的整图用 `y: {domain: [360,0]}` |
| 第一个跟踪点的路径 | `select: tracks.0`，`kind: trajectory`，按数组顺序连接 `x,y` |

### 读取大表

`items`、`pairs`、`series`、`tracks` 分别以约 256 KiB 为界，单对的 `vectors` 以约 64 KiB 为界。小表直接返回数组；超限时原键返回 JSON 数组的绝对路径，并给同路径的 `File` 和条数 `Count`。

例如 `series == seriesFile`，`seriesCount` 是行数。外置 `items`、`pairs` 另附首尾原件 `range`。

把完整结果作为 Plot Kit 的 `data`，`select: series`、`pairs.0.vectors`、`tracks.0` 都能沿路径读取外置数组。自行按下标取数时，每遇到路径先读对应 JSON。只看分区时用 `step: 0` 避免导出稠密向量。

## annotate：原图坐标与透明图层

```yaml
images: [a.png]
crop: [10, 20, 110, 80]
scale: 2
layerOnly: true
marks:
  - {type: arrow, from: [15, 25], to: [85, 60], color: "#ff4000", width: 2}
outDir: arrows
```

`items[0].file` 是成品，`source.crop` 为原图裁框。原图边界坐标减去裁框左上角再乘实际 `scale: [sx,sy]` 得成品边界坐标；反向先除再加。默认原尺寸，`layerOnly: true` 仅输出透明标注层。把该层叠回原图时指定它覆盖的原图范围：

```yaml
images: [a.png]
marks:
  - {type: layer, file: arrows/001-layer.png, box: [10, 20, 110, 80]}
  - {type: line, from: [15, 25], to: [30, 55]}
  - {type: box, box: [30, 35, 60, 50], width: 1}
  - {type: text, at: [15, 20], text: A, size: 12}
  - {type: watermark, at: [20, 55], text: DRAFT, opacity: 0.4}
outDir: annotated
```

按 `marks` 顺序叠放。已有图层按 `box` 对齐，省略表示覆盖整张转正原件。像素标注在缩放前完成，图层与成品缩放都用最近邻。线宽、文字大小按原图 px。文字可指定 `font` 字体文件，中文请选覆盖对应字形的字体。颜色可用带引号的十六进制色值，`opacity` 取 0–1。
