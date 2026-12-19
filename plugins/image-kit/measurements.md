# Image Kit：原件取数、标注与合成

| 要判断什么 | 动作与输入 | 直接读数 | 可选成品 |
| --- | --- | --- | --- |
| 点的颜色、区域的明暗 | `measure`：原件、点或裁框，可给底色 | RGBA、亮度和分区统计 | 原像素裁片、指定底色合成 |
| 透明边缘是否干净 | `measure`：带透明通道的原件 | 原始 alpha 范围和分布 | 黑白底并排、灰度蒙版 |
| 同取景返修改在哪里 | `compare`：同尺寸前后图，可给保护蒙版 | 变化框、像素数、保护区变化量、逐对差分 | 同尺度前后裁片、叠图、差图 |
| 哪侧停住、何时折返 | `flow`：有序图像对或帧序列 | 带符号位移、分区幅值、轨迹、有效像素数 | 将数据交给 Plot Kit 画箭头或热图 |
| 已知坐标或现成图层 | `annotate`：原图和标记列表 | 原件裁框、成品尺寸与缩放 | 标注图、透明标注层、合成图 |

## 调用

在插件目录运行 `jr image measure request.yaml`，或把 `measure` 换成上表对应动作。命令已指定动作名，JSON/YAML 中路径相对请求文件；传 `-` 时相对当前目录。依赖与解释器见 [Image Kit](README.md)。

- `images` 可给目录或有序列表，元素是文件名或 `{file, id?, frame?, time?, crop?, group?}`。`time` 是实际时点（秒），不按帧号推算。也可用 [`selection` 按拼板回执定位](README.md#按回执回到原件)，例如 `selection: {receiptFile: board/receipt.json, ids: ['03'], crop: [10,20,60,80]}`，直接在原件取数。
- 全部点 `[x,y]`、框 `[左,上,右,下)` 用 EXIF 转正后的原件整数像素，左上为原点，向右、向下为正。单图 `crop` 优先于请求的公共 `crop`，默认全图。选区内的点仍填原图坐标。取数不缩放。`grid: [列数,行数]` 默认 `[1,1]`，按裁区逐行向右分区。
- 返回 JSON，含 `op`、`coordinates` 与 `units`。若 `images` 接收带 `receiptFile` 的上游结果，或用 `selection` 定位，顶层 `upstreamReceiptFile` 指向相应回执。
- 单图动作取 `items`，每项的 `source` 是原件记录（`file,id,time,size,crop` 及传入的帧号等）。成对动作取 `pairs`，每对的 `from`、`to` 是前、后图原件记录，`dt` 是后减前的秒数，时点不全则为 `null`。只取相邻对，不重排、不配准；转正尺寸和裁框必须相同。
- 只取少量数据不建目录。出图或外置明细时，`outDir` 指定新目录，省略则在路径基准下新建唯一目录。图片另存 PNG，回执给绝对路径。直接调用 Python 的 `measurements.run(request: dict) -> dict` 时，传展开的 `images` 列表、`op` 和绝对目录 `baseDir`。

## measure：点与区域

```yaml
images: [a.png]
crop: [10, 20, 60, 80]
points: [[15, 25], [21, 32]]
background: "#204080"
views: [crop, composite, blackWhite, alpha]
outDir: inspect
```

拼版和计算统一使用 8 位 RGBA。16 位灰度图（`I;16` 系列）按完整量程从 0–65535 映射到 0–255，除以 257 后四舍五入。要保留 `I;16` 灰度原值，用 [`revisit`](README.md#按回执回到原件) 另存。

不传 `background` 测原件，包括全透明像素下的 RGB。给不透明底色时，先合成再取色与亮度；`alpha` 统计仍来自原件。

- `points` 每点有 `x,y,rgba,brightness`。亮度用 8 位灰度（约 0.299R + 0.587G + 0.114B）。
- `brightness` 是整个裁区的 `min,max,mean`，`regions` 给各区的 `box` 与亮度。
- `alpha` 除了 `min,max,mean`，还给出全透明（0）、半透明（1–254）、不透明（255）的像素数 `transparent,partial,opaque`。

`views` 只输出选中项：原件裁片、指定底色合成（需 `background`）、左黑右白并排、alpha 灰度。每项的 `views` 按名称给路径；并排图每半张各对应完整裁框。

## compare：逐对差分

```yaml
images: [before.png, after.png]
mask: protect.png
threshold: 2
views: [before, after, overlay, diff]
outDir: changes
```

按原始 8 位 RGBA，取每像素最大的通道绝对差。严格大于 `threshold`（默认 0，范围 0–255）才计入 `changedPixels` 和原图变化框 `bbox`，无变化时框为 `null`。`meanDelta`、`maxDelta` 不扣阈值。`protected` 单列同尺寸灰度蒙版中纯黑保护区的统计。`regions` 提供同一时间段内各分区的差分。`views` 可取前、后裁片、各半叠图、最大通道差灰度图。未对齐和有损编码也会造成变化。

## flow：逐对位移与轨迹

```yaml
images:
  - {file: a.png, id: F25, frame: 25, time: 1.00}
  - {file: b.png, id: F26, frame: 26, time: 1.04}
  - {file: c.png, id: F28, frame: 28, time: 1.12}
grid: [2, 1]
step: 16
tracks: [[32, 48]]
```

- `pairs[0].regions` 从左到右给出 `box,validPixels,dx,dy,magnitude,speed`。三个位移量分别取有效像素的水平位移、垂直位移、向量长度的中位数。幅值是运动强弱，不是中位向量的长度。
- `pairs[0].vectors` 用前图采样位置 `x,y` 和带符号的 `dx,dy` 画箭头。`step` 是采样间距（原图 px），默认裁区长边除以 12 向上取整，1 为逐像素，0 不出向量。分区统计不依赖采样密度。位移、幅值为 px/帧对；仅当实际 `dt > 0` 时给出 `speed = magnitude / dt`（px/s），否则为 `null`。
- `tracks` 传首帧种子点，返回按种子顺序排列的轨迹，每点保留帧标识、时间和原图坐标。沿各对的局部位移场取最近像素，逐帧累加，丢失后不猜位置。
- 在裁区的原始 RGB 灰度上估算 Farnebäck 光流，不按透明度加权。起点和预测落点均需有局部二维纹理（15 px 邻域的最小特征值大于 0.00001）。缺测为 `null`，静止为零位移；运镜、遮挡、跨帧大跳都会影响判断。这不是物体识别。

## 复用数据与明细

传多张图片且至少有一个时点时，三种取数动作另给分区时间表 `series`，每条有 `region`（从 1 起）、`id,time`，成对时带 `endId,endTime`。画线时用起点 `time` 作横轴；纵轴可选平均亮度 `brightness`、`meanDelta`、`changedPixels` 或光流 `magnitude,speed,dx,dy` 中本动作给出的列。保留缺值，不补等间隔时轴。

例如，在绑定了 `video` 和 `image` 的 JR 项目中，将下面的 JSON 保存为 `flow.json`，执行 `global-jr run flow.json`，读取首项 `result`。四帧取三对，每对两区，得到六条强弱记录；位移变化可和 `tracks[0]` 的四个位置对照：

```json
{"run":{"$image.flow":{"images":{"$video.frames":{"file":"fixture.mkv","indices":[0,1,2,3]}},"grid":[2,1],"step":0,"tracks":[[64,48]]}}}
```

| 要画什么 | Plot Kit 取数示例 |
| --- | --- |
| 左右两区运动强弱 | `select: series`，`kind: line`，`series: region`，`x: {field: time, unit: s}`，`y: {field: magnitude, unit: px/pair}` |
| 分区随时间的变化 | `select: series`，`kind: heatmap`，默认按 `time`、`region` 展开 `magnitude`；上例得到两行三列 |
| 第一对图的方向 | 先把上例 `step: 0` 换成正数导出向量，再用 `select: pairs.0.vectors`、`kind: vector`。叠层按原件范围设置两轴，如高 360 px 的整图用 `y: {domain: [360,0]}` |
| 第一个跟踪点的路径 | `select: tracks.0`，`kind: trajectory`，按数组顺序连接 `x,y` |

单对向量超过约 64 KiB 时，`vectors` 改给 JSON 数组路径，同时标出 `vectorsFile,vectorsCount`，绘图仍可选同一字段。`items`、`pairs`、`series`、`tracks` 各自超过约 256 KiB 时，改给同名加 `File` 和 `Count` 的字段，例如 `pairsFile,pairsCount`。前两种附首尾原件 `range`。读取外置数组再按原索引选项；表格文件可直接传给绘图。使用明细时保留外层时间与单位。大图逐像素导出可能很大，只比较各区时设 `step: 0`。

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
