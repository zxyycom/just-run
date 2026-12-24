# Image Kit

要交付预览图，从[第一次拼版](#第一次拼版)开始，按[输出预算](#输出预算和复现)选预设，保留回执以便[定位原件](#按回执回到原件)。只需取数或标注时，直接用[计算动作](measurements.md)。

| 想做什么 | 命令或动作 | 输入与取舍 |
| --- | --- | --- |
| 粗看构图 | `board`，默认 `overview` | 目录或有序图片列表，默认每页最多 16 张 |
| 混排横图和竖图 | `board` + `layout: justified` | 按原顺序自动换行，同一行等高、宽度随裁后比例变化 |
| 比候选 | `board` + `review` | 等格均分，短边目标 320 px；显式同组不拆页 |
| 比返修 | `board` + `detail` | 给原件裁框，目标缩放比例为 0.5；可配概览 |
| 按号找图 | `board` + `contact-sheet` | 等格、每页上限 24 张；`locate` 从号或位置还原原件 |
| 避免再次有损压缩 | `board` + `lossless` | PNG；仍可能缩放或合成背景。取原件像素用 `revisit` |
| 查颜色、透明度或画质 | [`measure`](measurements.md#可选画质指标) | 取样点、裁区或 `metrics`，如清晰度、曝光 |
| 画线、框、文字、水印或叠图 | [`annotate`](measurements.md#annotate原图坐标与透明图层) | 原件坐标与标记，或已有图层 |
| 查返修改动 | [`compare`](measurements.md#compare逐对差分) | 同尺寸相邻图，可给保护蒙版，`perceptual: true` 另算近似分数 |
| 跨尺寸查近重复 | [`duplicates`](measurements.md#duplicates全组近重复候选) | 全组两两筛查，按原件复核 |
| 查运动强弱、方向或轨迹 | [`flow`](measurements.md#flow逐对位移与轨迹) | 有序帧；用 `globalMotion` [区分整体平移和局部运动](measurements.md#区分整体平移和局部运动) |

准备 JR、Python 3.12 和 Pillow（WebP 输出需相应编码支持）。光流和 `sharpness` 另需 NumPy、OpenCV。Windows 默认调用 `python`，其余平台 `python3`。

用 `global-jr settings set @just-run/image-kit python <解释器绝对路径> --scope user` 单独指定解释器。将 `@just-run/image-kit` 换成 `--shared` 可与其他媒体插件共用。只在当前项目接入时，给设置命令加 `--project .`。

解释器依次取 `IMAGE_KIT_PYTHON`、插件专属设置、共用设置、平台默认。设置文件只读全局层和用户层。

用 `global-jr settings set @just-run/image-kit quality 90 --scope user` 修改拼版默认质量。先用内置默认，再依次应用设置、预设、请求的 `output.quality`；输出硬上限仍只收紧。

从源码运行、构建或打包前，在本插件目录执行 `global-jr install --project . --frozen-lockfile` 安装插件依赖（需 pnpm 11.9.0）。独立命令已内嵌 Node 依赖。直接调用动作读取 YAML 文件需要 PyYAML。

## 第一次拼版

在插件目录运行 `jr image --help`。以下两种方式任选其一，前者直接给目录，后者传标准输入（PowerShell）：

```powershell
jr image overview media
'{"images":"media"}' | jr image board -
```

带 `<request>` 的命令读取一份不超过 1 MiB 的 UTF-8 YAML/JSON 对象。业务参数写在顶层，`request` 只用于指定输入来源。文件内的路径以请求文件目录为基准，管道输入 `-` 以当前目录为基准。可用 `baseDir` 从该位置另选目录。

JR 动作可传 `{request: board.yaml}` 或直接传对象；后者的路径按 `baseDir` 或当前目录解析。输出只用新目录，省略 `outDir` 时在路径基准下新建唯一目录。

## 排列图片与局部对照

**对比返修**：将 [detail.yaml](examples/detail.yaml) 复制到原件旁，替换文件名和裁框，运行 `jr image board detail.yaml`（传实际路径）。示例裁区 184 × 192 px，每格左边是带红框的概览，右边是局部。比较三个部位时按 `A1, B1, A2, B2, A3, B3` 排列，逐项写 `crop`，每对用不同的 `group`，保留两列。缺最后一项不补空图。

### 原件与编号

- `images` 是目录时只看本层，按文件名自然排序（2 在 10 前）；列表保序，每项是文件名或 `{file,id?,group?,time?,frame?,name?,crop?}`。图片读取第一帧，按 EXIF 转正。点和框用转正后原件整数像素，左上原点，向右、向下为正，框 `[左,上,右,下)`，单项裁框优先。未指定裁框时不裁切。
- 省略 `id` 时按所在位置从 `"01"` 起编号。显式和自动编号合在一起必须唯一。YAML 中带前导零的编号请加引号。组名用字符串，同组连续填写。多图默认只画半透明短号，单图默认无字。匿名分发只传公开编号、成品和必要的 `guides`；完整回执包含原件路径，请勿转发。
- `label.content` 可选 `auto`、`id`、`time`、`name` 或 `none`。默认内置，短边不足 96 px、角标放不下或遮挡超过 10% 时省标。要保号用 `label: {content: id, small: outside}`；单帧保时间码用 `label: {content: time, small: outside}`，传 `time` 实际秒数。`position: outside` 强制外置，标签不计入定位矩形。长标签需给足宽度，中文需本机字形支持。

### 布局与概览

- `context: none` 只排裁区；`each` 为局部配各自概览；`shared` 要求同一原图尺寸和裁框，每页末尾追加本页首图概览，沿用原号。例如八帧同页用 `columns: 3` 和 `context: shared`，第九格是概览。概览与局部可分别点选。
- `layout: auto` 试排不同列数和画幅，优先有效画面面积；`grid` 还会尝试均分页数和保留末页格位。可用正整数 `columns` 指定列数，`per_page` 指定每页原图数上限，`gap`、`margin` 指定间距和外边距（默认 0）。图片等比居中，不放大小图；可显式 `upscale: true`。
- `layout: justified` 不传 `columns`。按裁后宽高比试排各行，尽量填满行宽，保留原图比例（像素取整），不额外裁切。不同的行可以有不同高度和张数；小图不放大、标签外置或固定画布时可能留白。同组可换行但不跨页；`each` 的概览和局部始终相邻。最低可辨尺度见[输出预算](#输出预算和复现)。
- [矩阵示例](examples/matrix.yaml)用矩阵代替 `columns` 和 `per_page`，数字按页内顺序从 1 连续编号，不等于图号。各行等长，每个数字填满一个矩形，跨格图只画一次。按原图比例选填充率高的画幅；重复使用同一版式，末页缺项留空。用 `shared` 时预留最后一个位置。

## 输出、预算和复现

内置预设见 [presets.json](presets.json)。`preset` 接受单名或有序列表。在默认值上从左到右应用预设，再应用显式参数。`label`、`output` 逐字段合并；硬上限 `output.max_*` 逐项取较小值，`output.sizes` 取交集。没有合规尺寸时报错。

| 需要的预算 | 叠加预设 | 每页的实际约束 |
| --- | --- | --- |
| 控制预览尺寸与传输量 | `codex` | 建议长边 1024 px、建议 300 KiB，允许超出并提示 |
| 按张计费且单图成本相近，优先少出页 | `antigravity` | 长边至多 2400 px，像素数至多 2,359,296 |

两者起始质量均为 80。下例另设每页 400 KiB 的硬上限。保存为 `board.yaml` 后运行 `jr image board board.yaml`，先看 `warnings`，再核对私有回执的 `effective.output` 和 `pages`。

```yaml
images: media
preset: [overview, codex]
layout: justified
gap: 4
min_image_edge: 120
label: {content: id, small: outside}
output: {max_bytes: 409600}
```

**试用组合预设**：把 [presets.yaml](examples/presets.yaml) 复制到 `media/` 的上级目录，在插件目录执行 `jr image board <请求文件路径>`。对调 `preview` 和 `delivery` 后再运行，查看两份回执的 `effective.output`：起始质量从 85 变为 80，长边硬上限始终为 1200 px。实际编码结果见 `pages`。

用 `presets` 定义内置名称以外的预设。JR 动作也可传 `{request: board.yaml, presets: {...}}`；文件内同名的自定义预设优先。需要同时约束输出时，把各预设名列在 `preset` 中，避免先用 JR 的 `$merge` 覆盖同名上限。

| 字段 | 含义 |
| --- | --- |
| `output.format`、`output.quality` | `webp`（默认）、`jpeg` 或 `png`；有损质量 1–100，默认 80。拼板在深灰底合成 |
| `output.edge`、`output.soft_bytes` | 建议长边、建议文件字节；没有几何规格时试排 1024。建议无法兼顾时看 `warnings` |
| `output` 下的 `max_width`、`max_height`、`max_edge`、`max_pixels`、`max_bytes` | 各自为每页宽、高、长边、像素积和实际编码字节的硬上限，包含间距、标签和留白 |
| `output.sizes` | 只从完整规格中选，如 `[[1536,1536],[2048,1152]]` |
| `min_image_edge`、`min_scale` | 内容短边像素、相对裁后原件的最低比例；可在单项覆盖同名字段，两者同时满足。推荐值为 `target_edge`、`target_scale` |
| `cost` | 默认 `pages`，尽量少出页，同页数保细节。已知按方块计量时用 `tiles` 和 `tile: 32`，最多略缩 1/16 试图块边界，同档保留细节 |

### 超出预算时

每个候选页实际编码最多三次，达标即停；可降质量或从原件重排略小的同版画布，固定规格不缩。仅超 `soft_bytes` 时保存并告警。仍超 `max_bytes` 时，按原顺序在靠近中点的组界拆为两页重排，继续执行同样的硬限制。不指定组的每张图各算一组；原页有 N 组时，含原页一共最多试 2N−1 个候选页。试排不保证最少页数。

输入和布局预检通过后才建目录。单图或整组不可再拆且仍不达标时非零退出，不保存超限图。按诊断找到失败回执，查看图号和编码尝试；可调整尺寸、质量或预算后换新目录重试。已保存页保留，页号连续。

## 按回执回到原件

`board` 返回 `{status, images, count, pages, outDir, receiptFile, guides, warnings}`。这里 `images` 为逐页绝对路径，`count` 是原图数，`pages` 是页数，`guides` 给出行列顺序或图号分布。私有 `receiptFile` 是 JSON：

- `preset` 记录预设名，`effective` 是生效参数。用 `{...receipt.effective, images: receipt.images}` 和新的输出目录复现。展开的 `images` 固定原号、绝对原件路径、转正尺寸、裁区、时点等，不再扫描目录。原件须保留原版本。
- 上游返回 `{images, receiptFile}` 时，把整个对象作为 `images` 传入。拼板私有回执的 `upstreamReceiptFile` 指向上游回执，例如 Video Kit 的源片与帧映射。只传图片数组会丢掉这条引用。
- `pages[]` 保存最终的 `page,file,width,height,pixels,bytes,format,attempts,rows,columns` 等。`justified` 的 `rowCounts` 是逐行位置数，`columns` 取最大值；`each` 一对算一个位置，`shared` 末尾概览单算一个。`guides` 用 `/` 分行。
- `pages[].items[]` 的 `id` 对应原件，`role` 为 image/detail/context，`crop` 是来源裁框，`rect` 是导出页的实际内容范围，`scale` 为横纵比例，`label` 记录位置和可见文字。概览另有 `mark`、`markRect`。
- 发生重分页时，`repaginations[]` 单独记录原候选页的起始页号 `page`、图号 `ids`、断点图号 `splitAfter` 和编码 `attempts`。失败时看 `failedPage`、`failedIds`、`attempts` 和 `error`；已有成品时状态为 `partial`，否则为 `failed`。

以下沿用返修示例的图号，将 `hand/receipt.json` 换成实际 `receiptFile`，点位按成品选取：

```powershell
'{"receiptFile":"hand/receipt.json","page":1,"point":[340,100]}' | jr image locate -
'{"receiptFile":"hand/receipt.json","ids":["B1","A1"],"full":true}' | jr image revisit -
```

`locate` 只读拼版回执，`ids`、`point`、`box` 三选一。按图号查时只传 `ids`，结果按请求顺序返回。按位置查时传成品像素 `point` 或 `box`，`page` 从 1 起，默认 1。留白返回空 `hits` 和 `images`；跨图框逐项返回交集，向外取整。`hits` 记录命中位置，点选返回原图点和所在图的裁区；`images` 可直接交给计算动作。可指定原件 `crop` 替代命中裁区，或用 `full: true` 取整张。`revisit` 用相同输入从转正原件另存原像素 PNG 与来源回执。`revisit` 和下述 `selection` 未命中时均报错。

`board` 和[五个计算动作](measurements.md#调用)都可用 `selection` 替代 `images`。例如执行 `jr image measure measure.yaml`，在两张原件的同一位置取色。`points` 填原件坐标；从成品点选时先用 `locate` 换算，取 `hits[].point`。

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

`board` 和五个计算动作的 `/images` 槽位接受图片数组或 `{images, receiptFile?, warnings?}`。直接嵌入 `$video.frames`、`$image.locate` 或 `$pick.read`（`view: images` 或 `regions`）时，传完整结果以保留来源和警告。普通 `jr image board request.yaml` 只读业务数据。

**接收 Pick Board 图片视图**：部分缺图时拼剩余图片。动作结果的 `warnings` 先列上游提醒，再列本次拼版提醒；私有回执只记录后者。命中的图全部缺失时，`board` 报错并列出 `id`、`image`（从 0 起）和 `status: missing`。若筛选没有命中，空列表也无法拼版；单独运行 `$pick.read` 核对筛选条件和批注类型。

在本项目目录用 `global-jr pack <新路径.tgz>` 分发可挂载的插件包；用 `global-jr build <新目录>` 分发独立命令。保持 Python 文件、`presets.json` 与 `image.mjs` 同级，在有运行依赖的机器直接用 `node <新目录>/image.mjs board board.yaml`。源码测试：`python -B -m unittest -v test_board test_measurements`，测试图只写临时目录。
