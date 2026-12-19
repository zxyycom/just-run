# Image Kit

独立选装的 JR 项目。拼版与原件定位见本页；直接取数、标注或合成见[计算与标注示例](measurements.md)。

| 想做什么 | 命令或动作 | 输入与取舍 |
| --- | --- | --- |
| 粗看构图 | `board`，默认 `overview` | 目录或有序图片列表，默认每页最多 16 张 |
| 比候选 | `board` + `review` | 等格均分，短边目标 320 px；显式同组不拆页 |
| 比返修 | `board` + `detail` | 给原件裁框，优先保留一半边长；可配概览 |
| 按号找图 | `board` + `contact-sheet` | 等格、每页上限 24 张；`locate` 从号或位置还原原件 |
| 避免再次有损压缩 | `board` + `lossless` | PNG；仍可能缩放或合成背景。取原件像素用 `revisit` |
| 查颜色、透明度 | `measure` | 原图点、区域和可选底色 |
| 画线、框、文字、水印或叠图 | `annotate` | 原件坐标与标记，或已有图层 |
| 查返修改动 | `compare` | 同尺寸前后图，可给保护蒙版或分区 |
| 查运动强弱、方向或轨迹 | `flow` | 有序帧，可给分区、实际时点和跟踪起点 |

依赖：JR、Python 3.12、Pillow（WebP 输出需相应编码支持）；YAML 请求用 PyYAML，光流另需 NumPy、OpenCV。Windows 默认调用 `python`，其余平台 `python3`，可用 `IMAGE_KIT_PYTHON` 指定解释器路径。无需连接服务。

## 第一次拼版

在插件目录运行 `jr image --help`。以下两种方式任选其一，前者直接给目录，后者传标准输入（PowerShell）：

```powershell
jr image overview media
'{"images":"media"}' | jr image board -
```

除目录快捷命令 `overview` 外，表中各动作都接受 YAML/JSON 文件或 `-`，内容直接写业务参数。文件内路径相对请求文件，标准输入相对当前目录。JR 动作可传 `{request: board.yaml}` 或直接传对象；后者的路径按 `baseDir` 或当前目录解析。输出只用新目录，省略 `outDir` 时在路径基准下新建唯一目录。

## 排列图片与局部对照

**对比返修**：将 [detail.yaml](examples/detail.yaml) 复制到原件旁，替换文件名和裁框，运行 `jr image board detail.yaml`（传实际路径）。示例裁区 184 × 192 px，每格左边是带红框的概览，右边是局部。比较三个部位时按 `A1, B1, A2, B2, A3, B3` 排列，逐项写 `crop`，每对用不同的 `group`，保留两列。缺最后一项不补空图。

- `images` 是目录时只看本层，按文件名自然排序（2 在 10 前）；列表保序，每项是文件名或 `{file,id?,group?,time?,frame?,name?,crop?}`。图片读取第一帧，按 EXIF 转正。点和框用转正后原件整数像素，左上原点，向右、向下为正，框 `[左,上,右,下)`，单项裁框优先。未指定裁框时不裁切。
- 首次展开分配 `"01"` 起的图号，调用方给出的唯一号优先。YAML 中带前导零的编号请加引号。组名用字符串，同组连续填写。多图默认只画半透明短号，单图默认无字。匿名分发只传公开编号、成品和必要的 `guides`；完整回执包含原件路径，请勿转发。
- `label.content` 可选 `auto`、`id`、`time`、`name` 或 `none`。默认内置，短边不足 96 px、角标放不下或遮挡超过 10% 时省标。要保号用 `label: {content: id, small: outside}`；单帧保时间码用 `label: {content: time, small: outside}`，传 `time` 实际秒数。`position: outside` 强制外置，标签不计入定位矩形。长标签需给足宽度，中文需本机字形支持。
- `context: none` 只排裁区；`each` 为局部配各自概览；`shared` 要求同一原图尺寸和裁框，每页末尾追加本页首图概览，沿用原号。例如八帧同页用 `columns: 3` 和 `context: shared`，第九格是概览。概览与局部可分别点选。
- `layout: auto` 试排不同列数和画幅，优先有效画面面积；`grid` 还会尝试均分页数和保留末页格位。可用正整数 `columns` 指定列数，`per_page` 指定每页原图数上限，`gap`、`margin` 指定间距和外边距（默认 0）。图片等比居中，不放大小图；可显式 `upscale: true`。
- [矩阵示例](examples/matrix.yaml)用矩阵代替 `columns` 和 `per_page`，数字按页内顺序从 1 连续编号，不等于图号。各行等长，每个数字填满一个矩形，跨格图只画一次。按原图比例选填充率高的画幅；重复使用同一版式，末页缺项留空。用 `shared` 时预留最后一个位置。

## 输出、预算和复现

`preset` 接受名称或列表。普通参数依次采用默认值、从左到右的预设和显式选项；对象逐字段覆盖，数组整体替换。`output` 的硬限制取交集，建议值按普通参数处理。

**试用组合预设**：把 [presets.yaml](examples/presets.yaml) 复制到 `media/` 的上级目录，在插件目录执行 `jr image board <请求文件路径>`。对调 `preview` 和 `delivery` 后再运行，查看两份回执的 `effective.output`：起始质量从 85 变为 80，长边硬上限始终为 1200 px。实际编码结果见 `pages`。

用 `presets` 定义内置名称以外的预设。JR 动作也可传 `{request: board.yaml, presets: {...}}`；文件内同名的自定义预设优先。需要同时约束输出时，把各预设名列在 `preset` 中，避免先用 JR 的 `$merge` 覆盖同名上限。

| 字段 | 含义 |
| --- | --- |
| `output.format`、`output.quality` | `webp`（默认）、`jpeg` 或 `png`；有损质量 1–100，默认 80。拼板在深灰底合成 |
| `output.edge`、`output.soft_bytes` | 建议长边、建议文件字节；没有几何规格时试排 1024。建议无法兼顾时看 `warnings` |
| `output.max_width/max_height/max_edge/max_pixels/max_bytes` | 各自为每页宽、高、长边、像素积和实际编码字节的硬上限，包含间距、标签和留白 |
| `output.sizes` | 只从完整规格中选，如 `[[1536,1536],[2048,1152]]` |
| `min_image_edge`、`min_scale` | 内容短边像素、相对裁后原件的最低比例；可在单项覆盖同名字段，两者同时满足。推荐值为 `target_edge`、`target_scale` |
| `cost` | 默认 `pages`，尽量少出页，同页数保细节。已知按方块计量时用 `tiles` 和 `tile: 32`，最多略缩 1/16 试图块边界，同档保留细节 |

逐页实际编码，达标即停，最多三次；可降质量或从原件重排略小的同版画布，固定规格不缩。仍超硬上限时非零退出，不保存超限图。此时只说明本次尝试未达标，可调整规格或质量。输入和布局预检通过后才建目录。出图中途失败，诊断指向含已保存页和失败原因的回执，重试换新目录。

## 按回执回到原件

`board` 返回 `{status, images, count, pages, outDir, receiptFile, guides, warnings}`。这里 `images` 为逐页绝对路径，`count` 是原图数，`pages` 是页数，`guides` 给出行列顺序或图号分布。私有 `receiptFile` 是 JSON：

- `preset` 记录预设名，`effective` 是生效参数。用 `{...receipt.effective, images: receipt.images}` 和新的输出目录复现。展开的 `images` 固定原号、绝对原件路径、转正尺寸、裁区、时点等，不再扫描目录。原件须保留原版本。
- 上游返回 `{images, receiptFile}` 时，把整个对象作为 `images` 传入。拼板私有回执的 `upstreamReceiptFile` 指向上游回执，例如 Video Kit 的源片与帧映射。只传图片数组会丢掉这条引用。
- `pages[]` 保存 `file,width,height,pixels,bytes,format,attempts,rows,columns` 等；`items[]` 的 `id` 对应原件，`role` 为 image/detail/context，`crop` 是来源裁框，`rect` 是导出页的实际内容范围，`scale` 为横纵比例，`label` 记录位置和可见文字。概览另有 `mark`、`markRect`。

以下沿用返修示例的图号，将 `hand/receipt.json` 换成实际 `receiptFile`，点位按成品选取：

```powershell
'{"receiptFile":"hand/receipt.json","page":1,"point":[340,100]}' | jr image locate -
'{"receiptFile":"hand/receipt.json","ids":["B1","A1"],"full":true}' | jr image revisit -
```

`locate` 只读回执，无需拼板仍在原处。用 `ids` 按指定顺序取原号，或用从 1 开始的 `page`（默认 1）和成品像素 `point` 或 `box`。留白不命中，跨图框逐项返回交集，向外取整。`hits` 记录命中位置，点选返回原图点和所在图的裁区；`images` 可直接交给计算动作。可指定原件 `crop` 替代命中裁区，或用 `full: true` 取整张。`revisit` 用相同输入从转正原件另存原像素 PNG 与来源回执。

`board`、`measure`、`annotate`、`compare`、`flow` 都可用 `selection` 替代 `images`。例如执行 `jr image measure measure.yaml`，在两张原件的同一位置取色。`points` 填原件坐标；从成品点选时先用 `locate` 换算，取 `hits[].point`。

```yaml
selection: {receiptFile: hand/receipt.json, ids: [A1, B1]}
points: [[842, 490]]
```

## JR 组合、分发与验证

在消费项目的 `jr.yaml` 以 `image` 为别名引用本插件清单；需要命令时挂载 `'image#cli/image'`。以下是 **JR 请求**，需另绑定有 `frames` 动作的 `video` 项目。用 `global-jr preview request.yaml` 预检，`global-jr run request.yaml` 执行：

```yaml
run:
  $image.board:
    images: {$video.frames: {file: shot.mp4, indices: [3, 4, 5]}}
    label: {content: time, small: outside}
    output: {max_edge: 2048, quality: 85}
```

`board`、`measure`、`annotate`、`compare`、`flow` 的 `/images` 槽位可调用返回 `{images: [...]}` 或数组的动作，如 `$video.frames`、`$image.locate` 或 `$pick.read`（`view: images`）。子动作按自身声明写文件。普通 `jr image board request.yaml` 只处理数据，不执行文件内的 JR 表达式。

在本项目目录用 `global-jr pack <新路径.tgz>` 分发可挂载的插件包；用 `global-jr build <新目录>` 分发独立命令。保持 Python 文件与 `image.mjs` 同级，在有运行依赖的机器直接用 `node <新目录>/image.mjs board board.yaml`。源码测试：`python -B -m unittest -v test_board test_measurements`，测试图只写临时目录。
