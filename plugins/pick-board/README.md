# Pick Board · 本机评选

要先看画面再看来源，用盲选；要比较说明与多张配图组成的方案，用明选。一份链接可混排多道题。评选是反馈，不代表正式定版。

## 先试文字评选

需要 Node.js 24.18+、Just Run 和本包声明的 `yaml`。源码仓库恢复根依赖后，从本目录执行；使用方可将 `pick#cli/pick` 挂到自己的命令树。把[文字示例](examples/text.yaml)复制到独立工作目录，替换下例路径：

```powershell
$batch = jr pick create D:/work/text.yaml | ConvertFrom-Json
$batch.url
```

用本机浏览器打开 `url`，选择候选、留言，等页面显示“已保存”。续评请保存私有的 `mapFile` 绝对路径和 `batchId`，服务重启后链接会失效。以下命令按需执行：

```powershell
$ref = @{mapFile=$batch.mapFile; batchId=$batch.batchId}
$saved = $ref | ConvertTo-Json | jr pick read - | ConvertFrom-Json
($ref + @{view='merged'}) | ConvertTo-Json | jr pick read -
($ref + @{version=$saved.version; group='G01'; items=@('补充方案')}) | ConvertTo-Json | jr pick append -
$ref | ConvertTo-Json | jr pick open -
```

- 命令接收一个 YAML/JSON 请求文件路径或 `-`。文件内路径按该文件目录解析；标准输入按当前目录。JR 动作可传 `{request: 路径}`，也可直接传业务对象，直接调用的相对路径按 `baseDir` 或当前目录解析。不要在业务文件内套 `request`、`run` 或回调。
- `create` 以独占方式创建 `outDir`，默认在路径基准下新建唯一目录。返回 `mapFile`、`batchId`、`url`、`serverPid`、`version`、`completedVersion`、`status`、`warnings` 和 `board`，不等待网页作答。未接入拼版时 `board.status=skipped`。
- `open` 只校验映射、检查原件状态并发新链接，不重新扫目录、打乱或出图。读回、追加、确认完成及另出拼板都不需要启动服务。

## 创建请求

[最短图片盲选](examples/blind.yaml)用 `mode: blind` 和 `items: media/`。多题按列表顺序展示，例如：

```yaml
title: 织锦方向
groups:
  - title: 整体造型
    mode: blind
    layout: grid
    tags: [肩甲可用, 轮廓清晰]
    items:
      - {file: a.png, group: 前后, source: 第一版}
      - {file: b.png, group: 前后, source: 第二版}
      - c.png
  - title: 配色
    description: 按整套方案选择
    ai: 建议比较侧面的高光。
    editable: true
    items:
      - title: 白金
        images: [front.png, side.png]
        body: 亮面为主，金色只留在关节。
      - {title: 青铜, body: 大面积压暗，保留轮廓高光。}
  - title: 后续调整
    select: multiple
    custom: true
    items: [加强肩部层次, 减少装饰密度, 调整头身比例]
```

单题把题目字段直接放在顶层。题号从 `G01` 起，候选号从 `M01` 起，全批唯一，追加只分新号。取舍针对整个候选，批注可指向其中一张图或一段正文。

| 字段 | 用法 |
| --- | --- |
| `mode` | 默认 `open` 明选，按给定顺序、并排、单选；`blind` 盲选默认洗牌、聚焦、标记。有盲题则整份评选默认关闭来源与 AI 评价，纯明选首次追加盲题也会关闭。 |
| `order`、`layout` | 顺序选 `given` / `shuffle`，布局选 `grid` / `side` / `focus` / `list`。同一 `group` 的候选须在同次列表中连续填写；洗牌时整组移动，组内保序、拼版同页。 |
| `select` | `one` 单选、`multiple` 多选、`mark` 标记（主选、备选、淘汰、待评）、`rank` 排序。主选是偏好，排序可只排部分。 |
| `items` | 目录只展开当前层图片，文件名自然排序；列表字符串按扩展名识别图片（PNG、JPEG、WebP、GIF、AVIF、BMP），其余作正文。明确路径用 `file`，多图用 `images`；需要以图片后缀结尾的文字用 `body`。 |
| `title`、`body`、`source`、`ai` | 候选标题、基础 Markdown 正文、来源与初评。题目说明用 `description`。盲题的候选标题在揭晓后显示，必须另有图片或非空正文；无图时自填、改稿及更新原文也需保留正文。题名、说明、正文是公开的，勿写入来源。 |
| `tags`、`custom`、`editable` | 题目预设标签、允许自填文字候选、允许改写正文。单项可另设 editable。原文与改稿分开保存。 |

勾选缩略图后点“并排对比”，可固定基准图、用方向键轮换右图、同步缩放或切换白天／黑夜底色。勾选、筛选和缩放不改变取舍。图片可点注或框选，文字可划选批注。改稿后仅在引文及相邻文字唯一匹配时重新定位批注，否则保留引文和评论并标为“待核对”。保存、批注坐标及开关详见[网页接口](web-api.md)。

## 续评和读回

`mapFile` 指向一份私有 JSON。`initial` 固定初始题目和原件映射，`diff` 按 `user` / `agent` 分段，连续同一方的改动合并。每段的 `groups.G01.items.M01` 只记相对段首变化的字段；撤回到段首值会删除该字段，跨段清空则显式写空。每次有效保存递增 `version`。

- **追加**：`append` 传 `{mapFile, group: G01, items: [...]}`，或 `{mapFile, groups: [...]}`。也可传 `updates: [{group: G01, description: 新说明}, {group: G01, item: M02, ai: 新评价, body: 修订原文}]`，不会改写用户的 edit。新列表按该题规则单独排列，不插回旧号。另一轮实验请重新 create。
- **完整差异**：无筛选的 `read` 默认返回 `diff`、版本、警告和各题取舍摘要。`answer` 为 `unanswered`、`answered` 或 `none`；单留点评不算作答。整题否决的 `noneOf` 覆盖当时全题，追加后旧项仍为 `rejected`，新项 `pending`。
- **合并态**：`view: merged` 按展示顺序返回 `groups[].items`，含原文、`edit`、初评、取舍及全部批注。按题号 `group`、候选号 `ids: [M03, M07]`、`mark`（`primary` / `shortlist` / `rejected` / `pending`）或 `tag` 筛选时默认用此视图，保持原序。
- **复用原件**：`view: images` 返回可用图片数组，适合配合 `mark: primary`。多图候选编号如 `M01-1`、`M01-2`。`view: regions` 按图片批注返回原件及转正后的像素坐标：框注给 `crop: [左,上,右,下]`（右下不含），点注保留全图和 `point: [x,y]`。只有换算坐标才需要 Python 3 与 Pillow，可设 `PICK_BOARD_PYTHON`。两种数组都跳过缺图且不含整批警告，先用普通 `read` 核对原件。
- **完成**：用户可在网页点完成；若在对话中明确说已选好，则用 `complete` 传 `{mapFile, batchId, version}`。用 `read` 看到的已保存版本，浏览器中未提交的输入不计入。允许跳题。`status` 从 `draft` 变为 `completed`；后续修改或追加变为 `modified`，需重新确认。写入建议带 `batchId` 和 `version`，冲突先重读。

## 配合 Image Kit

使用方清单在 `plugins` 绑定别名 `pick` 和 `image`。把 `board` 回调放在 JR 调用表达式里，业务文件只放评选参数。下列 JR 请求分别保存，用 `global-jr run <请求文件>` 执行，从首项 `result` 读结果：

```yaml
run: {$pick.create: {request: blind.yaml, board: {$image.board: {}}}}
```

```yaml
run:
  $pick.board:
    mapFile: round/pick-board.json
    ids: [M03, M07]
    options: {output: {max_width: 1200}}
    board: {$image.board: {}}
```

创建时拼全批可用图片（含明选题），另出时可按题号、候选号、标记或标签筛选。回调收到有序的 `images: [{file,id,group?}]`、`preset: review`、`label: {content: id, small: outside}` 和绝对路径 `outDir`。另出可指定新 `outDir` 和 `options`（`preset`、`output`、`layout`、`columns`、`per_page`、`cost`、`context`）。

- 回调成功看 `board.images` 和 `board.receiptFile`。无可用图时 `board.status=skipped`；单独运行 `jr pick board` 有图时返回 `board.status=ready` 和 `board.input`，供 Image Kit 拼版。
- 回调失败时按报错保留的映射，用 `open` 重开、`board` 加回调另出。绑定命令树 `start <request>` 时，可将第一份请求中的 `request: blind.yaml` 改为 `request: {$input: {}}` 来接收业务文件路径。

要拼批注局部，用 `view: regions`。下例取标为“肩甲可用”的框注裁区或点注对应的整图；若标签打在候选上，会取该项全部图片批注：

```yaml
run:
  $image.board:
    images: {$pick.read: {mapFile: round/pick-board.json, view: regions, tag: 肩甲可用}}
    preset: detail
```

## 本机服务与恢复

- 首次 create / open 在固定 `127.0.0.1:41789` 启动 Node 子进程，其后复用。服务只在内存保存随机链接 ID 与映射路径、批次身份。重启后用 open 取新链接。端口不属本工具时不接管；隔离环境可用 `PICK_BOARD_PORT` 指定独立端口。确认所有用户保存、核对 serverPid 确属本次服务后再由操作者结束该进程，同一服务的所有链接都会失效。
- 仅处理受信的本机请求和映射。持有链接的人可以揭晓、看原件和改评；原件本身也可能带有标识或元数据。**盲评模型只接收匿名成品、公开盲号和评审要求**，不要转发本机链接、原图、映射或私有回执。
- 原件按绝对路径引用，不复制。大小或文件时间变化提示 changed，缺图提示 missing；仅作提醒，不是内容校验。换图后仍可评选和另出拼板，请核对批注位置。缺图在页面保留原位，交给拼版时跳过。
- 批次采用同目录独占锁和临时文件替换，不要手改映射。若写入进程意外中断后持续提示写锁忙，先确认没有进程仍在写该批次，备份映射并检查同名 `.lock` 目录，确认是遗留空锁后再移开。不要用旧页面覆盖已替换的批次。

## 开发验证

在本目录执行 `node --test tests/*.test.mjs web/*.test.mjs`，使用系统分配的临时回环端口。打包前在插件目录执行 `pnpm install --frozen-lockfile --ignore-scripts` 恢复直接依赖，仅有 JR 根依赖不足以打包。用 `global-jr pack <新文件.tgz>` 交付可挂载插件；用 `global-jr build <新目录>` 构建独立命令，连同服务模块和 web 等资源保留整个输出目录，用 `node <新目录>/pick.mjs --help` 试跑。
