# Pick Board · 本机评选

先看候选再揭晓来源用盲选；把说明和多张配图作为一个方案比较用明选。一份链接可混排多题。评选记录偏好，正式定版由用户决定。

同轮保留编号用[追加](#追加与完成)，旧备选与新方案重新洗牌用[另开一轮盲选](#另开一轮盲选)。按号出图或复看批注，见[配合 Image Kit](examples/boards.md)。

## 先试文字评选

需要 Node.js 24.18+、Just Run 和插件依赖。使用源码时，先恢复仓库根依赖，再在本插件目录执行 `global-jr install --in . --frozen-lockfile`（需 pnpm 11.9.0）。

下例的 `jr pick` 用于插件目录或已挂载 `pick#cli/pick` 的项目。使用独立命令时，改用 `node <制品目录>/pick.mjs`，保留整个制品目录。

把[文字示例](examples/text.yaml)复制到独立工作目录，替换下例路径：

```powershell
$batch = jr pick create D:/work/text.yaml | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '创建失败，请先检查诊断中的映射路径' }
$batch.url
```

用本机浏览器打开 `url`，选择候选、留言，等页面显示“已保存”。**链接持有人可以揭晓、查看原件和改评**，仅交给可信的本机用户。续评时保留 `mapFile` 绝对路径和 `batchId`。以下命令按需执行：

```powershell
$ref = @{mapFile=$batch.mapFile; batchId=$batch.batchId}
$saved = $ref | ConvertTo-Json | jr pick read - | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '读回失败，请核对批次' }
($ref + @{view='merged'}) | ConvertTo-Json | jr pick read -
($ref + @{version=$saved.version; group='G01'; items=@('补充方案')}) | ConvertTo-Json | jr pick append -
$ref | ConvertTo-Json | jr pick open -
```

请求文件用 YAML 或 JSON，直接写业务参数。相对路径以文件目录为基准；`-` 读标准输入时以当前目录为基准。JR 动作可传 `{request: 路径}` 或直接传对象，对象路径以 `baseDir` 或当前目录为基准。

- `create` 新建 `outDir`，省略时在路径基准下创建唯一目录。命令返回批次身份、映射路径、链接和服务进程号 `serverPid` 后退出，不等待作答。未接入拼版时 `board.status=skipped`。
- `open` 校验映射、检查原件状态并发新链接，沿用已保存的顺序与编号。读回、追加、确认完成及另出拼板可在服务关闭时执行。

## 创建请求

单题直接写题目字段，多题按 `groups` 顺序展示。题号从 `G01`、候选号从 `M01` 起，全批唯一，追加只分新号。取舍针对整个候选，批注可指向一张图或一段正文。

| 用途 | 复制后按需修改 |
| --- | --- |
| 比较文字方案，允许自填与改稿 | [text.yaml](examples/text.yaml)：替换 `items`，按需提供标签 |
| 先看图片，后看来源 | [blind.yaml](examples/blind.yaml)：把 `items` 指向图片目录 |
| 用旧备选和新图另开盲选 | [again.yaml](examples/again.yaml)：替换旧 `mapFile`、题号和新图路径 |
| 在一个链接中先盲选再明选 | [mixed.yaml](examples/mixed.yaml)：替换五个图片路径。第一题将前后对照图作为一组洗牌，第二题按整套方案选择，第三题可多选 |

| 字段 | 用法 |
| --- | --- |
| `mode` | 默认 `open` 明选，按给定顺序、并排、单选；`blind` 盲选默认洗牌、聚焦、标记。有盲题则整份评选默认关闭来源与 AI 评价，纯明选首次追加盲题也会关闭。 |
| `order`、`layout` | 顺序选 `given` / `shuffle`，布局选 `grid` / `side` / `focus` / `list`。同一 `group` 的候选须在同次列表中连续填写；洗牌时整组移动，组内保序、拼版同页。 |
| `select` | `one` 单选、`multiple` 多选、`mark` 标记（主选、备选、淘汰、待评）、`rank` 排序。主选是偏好，排序可只排部分。 |
| `items` | 目录只展开当前层图片，文件名自然排序；列表字符串按扩展名识别图片（PNG、JPEG、WebP、GIF、AVIF、BMP），其余作正文。明确路径用 `file`，多图用 `images`；需要以图片后缀结尾的文字用 `body`。 |
| `title`、`body`、`source`、`ai` | 候选标题、基础 Markdown 正文、来源与初评。题目说明用 `description`。盲题的候选标题在揭晓后显示，必须另有图片或非空正文；无图时自填、改稿及更新原文也需保留正文。题名、说明、正文是公开的，勿写入来源。 |
| `tags`、`custom`、`editable` | 题目预设标签、允许自填文字候选、允许改写正文。题级 `custom`、`editable` 可省略；显式设置只用 `true` 或 `false`。普通新题两者默认关闭。单项可另设 `editable`，原文与改稿分开保存。 |

**比较**：勾选缩略图后点“并排对比”，可固定基准图、用方向键轮换右图、同步缩放或切换底色。这些操作及筛选不改变取舍。

**批注**：图片可点注或框选，文字可划选批注。改稿后无法唯一定位的批注会保留引文和评论，并标为“待核对”。网页开发者见[接口契约](docs/web-api.md)。

## 续评和读回

先用 `mapFile` 和 `batchId` 执行 `read`，核对版本和 `warnings`。写入时一并传入读到的 `version`，遇到冲突先重读。[网页保存](docs/web-api.md#保存)成功前的编辑只在浏览器里。

| 需要什么 | `read` 请求 | 返回内容 |
| --- | --- | --- |
| 助手接收所有意见 | 不加筛选，默认 `view: diff` | 完整差异、版本及各题取舍摘要，包括未选和淘汰项的反馈 |
| 按当前顺序查看方案 | `view: merged`，或按 `group`、`ids`、`mark`、`tag` 筛选 | `groups[].items` 保留原文、改稿、初评、取舍和批注 |
| 传给下一步处理 | `view: images`，例如加 `mark: primary` | `{images, warnings}`，多图编号如 `M01-1`、`M01-2` |
| 取批注位置 | `view: regions`，可加 `pointSize: 256` | `{images, warnings}`，框注给出 `crop`，点注保留 `point: [x,y]`，指定边长时另给 `crop` |

### 图片批注与缺图

`mark` 可选 `primary`、`shortlist`、`rejected` 或 `pending`。筛选条件取交集；`diff` 只读整批。交给 Image Kit 时传整份图片视图，保留提醒。

对照批注原文时，先从整批 `read` 取得 `version`，再带这个版本分别读 `regions` 和 `merged`。

- `warnings` 如 `[{id: M01, image: 1, status: missing}]`，`image` 从 0 起。缺图跳过且不补号，`changed` 仍返回当前原件。图片视图只报筛选命中的原件；`regions` 限于命中的图片批注，同图只报一次。`diff` 和 `merged` 报告整批。
- **空列表**：单独 `read` 返回 `images: []`。有 `missing` 时按 `id` 和 `image` 找回原件；没有缺图提醒时查筛选条件，`regions` 只收图片点注和框注。
- `regions` 按转正原图像素换算，`crop: [左, 上, 右, 下]` 右下不含。点注默认用整图；`pointSize` 是正整数像素，以标注点为中心裁正方形，贴边平移，轴长不足时取该轴全长。框注不受影响。转换批注需要 Python 3 和 Pillow；见[解释器设置](#解释器设置)。
- 批注编号按原列表计数，筛选不改号。例如 `M01-2-A3` 对应候选 `M01` 的第二张图和第三条批注。用同一 `version` 读 `{mapFile, view: merged, ids: [M01]}`，在该候选 `annotations[2]` 查原坐标、`note` 和 `tags`。拼板输入不带批注正文和标签。

### 另开一轮盲选

要保留原号和本轮意见，用[追加](#追加与完成)。要混排旧备选和新候选，复制 [again.yaml](examples/again.yaml) 创建独立批次：

1. **选旧项**：用 `read` 核对旧题，把 `mapFile` 填入 `from`；可加 `batchId`、`version` 锁定版本。旧批次有多题时必填 `from.group`。`ids`、`mark`、`tag` 取交集，全部省略时选 `shortlist`（备选）；无命中时报错。
2. **核对公开内容**：旧项以最新展示稿作新正文，保留原图引用、文件检查基准和对照组。核对题名、说明、正文、标签和图片是否适合公开；仅有隐藏标题的旧项须先补正文或图片。`items` 只写新增项，可省略。
3. **确认权限**：新题继承旧题的标题、说明、布局、选择方式、预设标签和自填、改稿开关，可逐项覆盖。省略题级 `editable` 时旧项保留各自权限；显式布尔值统一覆盖继承项，新增项仍可单独设置。YAML 的 `editable:` 留空是空值，继承时省略整行。
4. **创建并核对**：运行 `jr pick create again.yaml` 取得网页链接；同时拼版见[配合 Image Kit](examples/boards.md)。`from` 要求 `blind` 和 `shuffle`，省略时自动采用。新批次从版本 0 开始，全部待评。旧批次不变，新编号可能恰好与旧号相同。

私有 `merged` 的 `previous` 指向直接来源的 `batchId`、`version`、`group` 和 `id`。示例的 `from.keepNotes: true` 还会私存旧短评、初评、标签和批注；省略则只存来源。网页揭晓后也不下发这些旧意见。

### 追加与完成

- **追加**：`append` 用 `{mapFile, group: G01, items: [...]}` 追加候选，或用 `{mapFile, groups: [...]}` 追加题目。只排列新增项。
- **更新**：`append` 可传 `updates: [{group: G01, description: 新说明}, {group: G01, item: M02, ai: 新评价, body: 修订原文}]`。用户改稿 `edit` 单独保留。
- **作答**：`answer` 区分 `unanswered`、`answered` 和 `none`。单留点评不算作答。整题否决只覆盖当时全题；追加后旧项仍为 `rejected`，新项为 `pending`。
- **完成**：允许跳题，用户可在网页确认。用户在对话中明确说选好后，助手才用 `complete` 传 `{mapFile, batchId, version}` 代为确认。状态从 `draft` 变为 `completed`；修改或追加后变为 `modified`，需重新确认。

私有映射的 `initial` 保存初始题目、顺序和原件引用，`diff` 按 `user` 和 `agent` 分段。同一方连续修改只记相对段首的净变化：恢复段首值移除字段，跨段清空则显式写空。

每次有效保存递增 `version`；用它和 `completedVersion` 核对完成后的变化，不按段数判断。

## 配合 Image Kit

创建评选时可[同时拼版或按原号另出](examples/boards.md)，也能[只拼批注局部](examples/boards.md#拼批注局部)。拼版失败时先[查回执再重试](examples/boards.md#拼版结果与重试)，无需重新建批。

## 解释器设置

用 `global-jr settings set @just-run/pick-board python <解释器绝对路径> --scope user` 单独指定解释器。将 `@just-run/pick-board` 换成 `--shared` 可与其他媒体插件共用。只在当前项目接入时，给设置命令加 `--in .`。

只有 `read` 的 `regions` 视图命中可转换的图片批注时才选择解释器。直接从 Node 调用时，用 `await read({ mapFile, view: "regions" })` 取得结果。

解释器依次取 `PICK_BOARD_PYTHON`、插件专属设置、共用设置、平台默认（Windows 为 `python`，其他系统为 `python3`）。
解释器设置文件只读受信的全局层和用户层。可写 `python: {$findPython: {}}`，由全局项目导出的 `findPython` 按需返回路径。

## 本机服务与恢复

- 只有 `create` 和 `open` 读取 `port`，复用本机服务；未运行时在 `127.0.0.1` 启动，默认端口 `41789`。
- 端口可用 `global-jr settings set @just-run/pick-board port 41890 --scope user` 修改，或用 `PICK_BOARD_PORT` 临时覆盖。须为 1024–65535 的整数；配置文件只读全局层和用户层。
- 服务在内存中用随机链接 ID 定位映射路径与批次。重启后，旧链接失效，用 `open` 取新链接。停服会影响所有批次，先确认已保存并核对 `serverPid`。
- 仅处理受信的本机请求和映射。制板者先排查画面里的来源标识，保管本机链接、原件、映射和私有回执。**盲评模型只接收匿名成品、公开盲号和评审要求**。
- 原件以绝对路径引用，不复制。大小或文件时间变化提示 `changed`，缺图提示 `missing`；这不是内容校验。换图后仍可评选和拼版，请核对批注位置。缺图在页面保留原位，拼版时跳过。
- 批次采用同目录独占锁和临时文件替换，不要手改映射。若写入进程意外中断后持续提示写锁忙，先确认没有进程仍在写该批次，备份映射并检查同名 `.lock` 目录，确认是遗留空锁后再移开。不要用旧页面覆盖已替换的批次。

## 开发验证

在本目录执行 `bun run test`，使用系统分配的临时回环端口。打包前须安装插件依赖，仅有 JR 根依赖不足。

用 `global-jr pack <新文件.tgz>` 交付可挂载插件；用 `global-jr build <新目录>` 构建独立命令。保留含服务模块和 web 资源的整个输出目录，用 `node <新目录>/pick.mjs --help` 试跑。
