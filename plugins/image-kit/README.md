# Image Kit

独立选装的 JR 项目。根据你手上的问题选入口：

| 想做什么 | 命令或动作 | 输入与取舍 |
| --- | --- | --- |
| 粗看构图 | `board`，默认 `overview` | 目录或有序图片列表，默认每页最多 16 张 |
| 比候选 | `board` + `review` | 等格均分，短边目标 320 px；显式同组不拆页 |
| 比返修 | `board` + `detail` | 给原件裁框，优先保留一半边长；可配概览 |
| 按号找图 | `board` + `contact-sheet` | 等格、每页上限 24 张；`locate` 从号或位置还原原件 |
| 避免再次有损压缩 | `board` + `lossless` | PNG；仍可能缩放或合成背景。取原件像素用 `revisit` |
| 查颜色、透明度 | `measure` | 原图点、区域和可选底色 |
| 画线、框、文字、水印或叠图 | `annotate` | 原件坐标与标记，或已有图层 |
| 返修改动、运动方向 | `compare`、`flow` | 同取景前后图或有序帧；可给蒙版、分区、实际时点 |

依赖：JR、Python 3.12、Pillow（WebP 输出需相应编码支持）；YAML 请求用 PyYAML，光流另需 NumPy、OpenCV。Windows 默认调用 `python`，其余平台 `python3`，可用 `IMAGE_KIT_PYTHON` 指定解释器路径。无需连接服务。

## 第一次拼版

在插件目录运行 `jr image --help`。以下两个命令等效，前者直接给目录，后者传标准输入（PowerShell）：

```powershell
jr image overview media
'{"images":"media"}' | jr image board -
```

也可用 `jr image board board.yaml`。七个子命令都接受 YAML/JSON 文件或 `-`，内容就是动作输入，不需要 `run` 或 `op` 外壳。文件内路径相对请求文件，标准输入相对当前目录。JR 动作直接接对象，相对路径按 `baseDir` 或当前目录；也可传 `{request: board.yaml}`。所有文件输出只用新目录，省略 `outDir` 时在上述基准目录下新建唯一目录。

将 [detail.yaml](examples/detail.yaml) 复制到原件旁，替换文件名和裁框：

```yaml
images:
  - {file: before.png, group: A, id: A1}
  - {file: after.png, group: A, id: B1}
crop: [811, 436, 995, 628]
columns: 2
preset: detail
context: each
output: {max_edge: 1024}
outDir: hand
```

每格左边是带红框的概览，右边是局部。上例裁区 184×192，两图同尺度。要比较三个部位，按 A1、B1、A2、B2、A3、B3 排列，在各项中写 `crop`，每对用不同的 `group`，保留两列。缺最后一项不补空图。同一裁框看八帧时，改用 `columns: 3, context: shared`，第九格显示本页首帧概览，不分配新号。

- `images` 是目录时只看本层，按文件名自然排序（2 在 10 前）；列表保序，每项是文件名或 `{file,id?,group?,time?,frame?,name?,crop?}`。图片读取第一帧，按 EXIF 转正。点和框用转正后原件整数像素，左上原点，向右、向下为正，框 `[左,上,右,下)`，单项裁框优先。未指定裁框时不裁切。
- 首次展开分配 `"01"` 起的图号，调用方给出的唯一号优先。YAML 中带前导零的编号请加引号。组名用字符串，同组连续填写。多图默认只画半透明短号，单图默认无字。匿名分发只传公开编号、成品和必要的 `guides`；完整回执包含原件路径，请勿转发。
- `label.content` 可选 `id/time/name/none`。时间用 `time` 实际秒数，单帧也画时分秒和毫秒，无需空占位。默认 `position: inside, small: omit`；短边不足 96 px、角标放不下或遮挡超过 10% 时省标。要保号用 `label: {content: id, small: outside}`；设 `position: outside` 强制外置。姓名等长标签需给足宽度，中文需要本机可用的中文字形。外置标签不计入定位矩形。
- `context: none` 只排裁区；`each` 为有裁框的图片配各自概览；`shared` 要求同一取景尺寸和裁框，每页末尾追加一格概览。概览与局部可分别点选。
- `layout: auto` 试排不同列数和画幅，优先有效画面面积；`grid` 还会尝试均分页数和保留末页格位。可用正整数 `columns` 指定列数，`per_page` 指定每页原图数上限，`gap`、`margin` 指定间距和外边距（默认 0）。图片等比居中，不放大小图；可显式 `upscale: true`。
- [矩阵示例](examples/matrix.yaml)用矩阵代替 `columns` 和 `per_page`，数字按页内顺序从 1 连续编号，不等于图号。各行等长，每个数字填满一个矩形，跨格图只画一次。按原图比例选填充率高的画幅；重复使用同一版式，末页缺项留空。用 `shared` 时预留最后一个位置。

## 输出、预算和复现

`preset` 可以是名称或数组，先按默认值、再按列出顺序、最后按显式参数合并。对象逐字段覆盖，数组整体替换。例外：`output` 的硬限制只能收紧，多个 `sizes` 取交集。项目可用 `presets` 注入自定义名称，不修改内置预设。JR 也可传 `{request: board.yaml, presets: {...}}`，文件内的同名自定义预设优先。例如：

```yaml
images: media/
presets:
  preview:
    cost: pages
    output: {edge: 1024, soft_bytes: 307200, quality: 80}
preset: [review, preview]
output: {max_edge: 1200, max_bytes: 409600}
```

| 字段 | 含义 |
| --- | --- |
| `output.format`、`quality` | webp（默认）、jpeg 或 png；有损质量 1–100，默认 80。拼板在深灰底合成 |
| `output.edge`、`soft_bytes` | 建议长边、建议文件字节；没有几何规格时试排 1024。建议无法兼顾时看 `warnings` |
| `output.max_width/max_height/max_edge/max_pixels/max_bytes` | 各自为每页宽、高、长边、像素积和实际编码字节的硬上限，包含间距、标签和留白 |
| `output.sizes` | 只从完整规格中选，如 `[[1536,1536],[2048,1152]]` |
| `min_image_edge`、`min_scale` | 内容短边像素、相对裁后原件的最低比例；可在单项覆盖同名字段，两者同时满足。推荐值为 `target_edge`、`target_scale` |
| `cost` | 默认 `pages`，尽量少出页，同页数保细节。已知按方块计量时用 `tiles` 和 `tile: 32`，最多略缩 1/16 试图块边界，同档保留细节 |

逐页实际编码，达标即停，最多三次；可降质量或从原件重排略小的同版画布，固定规格不缩。未达硬上限则非零退出，不保存超限图；不代表别的参数也无解。读图或布局校验失败时不会新建结果目录。出图中途失败，诊断指向带已保存页和失败原因的回执，重试换新目录。

## 按回执回到原件

`board` 返回 `{status, images, count, pages, outDir, receiptFile, guides, warnings}`。这里 `images` 为逐页绝对路径，`pages` 是页数，`guides` 给出行列顺序或图号分布。私有 `receiptFile` 是 JSON：

- `preset` 记录预设名，`effective` 是生效参数。用 `{...receipt.effective, images: receipt.images}` 和新的输出目录复现。展开的 `images` 固定原号、绝对原件路径、转正尺寸、裁区、时点等，不再扫描目录。原件须保留原版本。
- `pages[]` 保存 `file,width,height,pixels,bytes,format,attempts,rows,columns` 等；`items[]` 的 `id` 对应原件，`role` 为 image/detail/context，`crop` 是来源裁框，`rect` 是导出页的实际内容范围，`scale` 为横纵比例，`label` 记录位置和可见文字。概览另有 `mark`、`markRect`。

```powershell
'{"receiptFile":"hand/receipt.json","page":1,"point":[340,100]}' | jr image locate -
'{"receiptFile":"hand/receipt.json","ids":["B1","A1"],"full":true}' | jr image revisit -
```

`locate` 只读回执，无需拼板仍在原处。用 `ids` 按指定顺序取原号，或用从 1 开始的 `page`（默认 1）和成品像素 `point` 或 `box`。留白不命中，跨图框逐项返回交集，向外取整。`hits` 记录命中位置，点选返回原图点和所在图的裁区；`images` 可直接交给计算动作。可指定原件 `crop` 替代命中裁区，或用 `full: true` 取整张。`revisit` 用相同输入从转正原件另存原像素 PNG 与来源回执。

`board/measure/annotate/compare/flow` 都可用 `selection` 替代 `images`。例如将以下请求交给 `jr image measure measure.yaml`，直接在原件取色，不受拼板标签或编码干扰。完整的计算与标注示例见 [measurements.md](measurements.md)。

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

上述五个动作的 `/images` 槽位可调用返回 `{images: [...]}` 或直接返回数组的动作，如 `$image.locate` 或 `$pick.read`（`view: images`）。子动作依原声明执行，需要写文件时也会创建它自己的产物。普通 `image board request.yaml` 等命令只处理数据，不执行文件内的 JR 表达式。

在本项目目录用 `global-jr pack <新路径.tgz>` 分发可挂载的插件包；用 `global-jr build <新目录>` 分发独立命令。保持 Python 文件与 `image.mjs` 同级，在有运行依赖的机器直接用 `node <新目录>/image.mjs board board.yaml`。源码测试：`python -B -m unittest -v test_board test_measurements`，测试图只写临时目录。
