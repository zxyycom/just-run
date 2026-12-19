# Pick Board · 本机评选

要先看候选再揭晓来源，用盲选；要把说明和多张配图当作一个方案比较，用明选。一份链接可混排多道题。评选是反馈，不代表正式定版。

## 先试文字评选

需要 Node.js 24.18+、Just Run 和本包声明的 `yaml`。源码仓库恢复根依赖后，从本目录执行；使用方以 `pick` 为依赖别名时可挂载 `pick#cli/pick`。把[文字示例](examples/text.yaml)复制到独立工作目录，替换下例路径：

```powershell
$batch = jr pick create D:/work/text.yaml | ConvertFrom-Json
$batch.url
```

用本机浏览器打开 `url`，选择候选、留言，等页面显示“已保存”。**链接持有人可以揭晓、查看原件和改评**，仅交给可信的本机用户。续评时保留 `mapFile` 绝对路径和 `batchId`。以下命令按需执行：

```powershell
$ref = @{mapFile=$batch.mapFile; batchId=$batch.batchId}
$saved = $ref | ConvertTo-Json | jr pick read - | ConvertFrom-Json
($ref + @{view='merged'}) | ConvertTo-Json | jr pick read -
($ref + @{version=$saved.version; group='G01'; items=@('补充方案')}) | ConvertTo-Json | jr pick append -
$ref | ConvertTo-Json | jr pick open -
```

请求文件用 YAML 或 JSON，直接写业务参数。相对路径按文件目录解释；`-` 读标准输入时按当前目录解释。JR 动作另可传 `{request: 路径}` 或直接传对象，后者的路径按 `baseDir` 或当前目录解析。

- `create` 新建 `outDir`，省略时在路径基准下创建唯一目录。命令返回批次身份、映射路径、链接和服务进程号 `serverPid` 后退出，不等待作答。未接入拼版时 `board.status=skipped`。
- `open` 校验映射、检查原件状态并发新链接，沿用已保存的顺序与编号。读回、追加、确认完成及另出拼板可在服务关闭时执行。

## 创建请求

单题直接写题目字段，多题按 `groups` 列表顺序展示。题号从 `G01` 起，候选号从 `M01` 起，全批唯一，追加只分新号。取舍针对整个候选，批注可以指向其中一张图或一段正文。

| 用途 | 复制后按需修改 |
| --- | --- |
| 比较文字方案，允许自填与改稿 | [text.yaml](examples/text.yaml)：替换 `items`，按需提供标签 |
| 先看图片，后看来源 | [blind.yaml](examples/blind.yaml)：把 `items` 指向图片目录 |
| 在一个链接中先盲选再明选 | [mixed.yaml](examples/mixed.yaml)：替换五个图片路径。第一题将前后对照图作为一组洗牌，第二题按整套方案选择，第三题可多选 |

| 字段 | 用法 |
| --- | --- |
| `mode` | 默认 `open` 明选，按给定顺序、并排、单选；`blind` 盲选默认洗牌、聚焦、标记。有盲题则整份评选默认关闭来源与 AI 评价，纯明选首次追加盲题也会关闭。 |
| `order`、`layout` | 顺序选 `given` / `shuffle`，布局选 `grid` / `side` / `focus` / `list`。同一 `group` 的候选须在同次列表中连续填写；洗牌时整组移动，组内保序、拼版同页。 |
| `select` | `one` 单选、`multiple` 多选、`mark` 标记（主选、备选、淘汰、待评）、`rank` 排序。主选是偏好，排序可只排部分。 |
| `items` | 目录只展开当前层图片，文件名自然排序；列表字符串按扩展名识别图片（PNG、JPEG、WebP、GIF、AVIF、BMP），其余作正文。明确路径用 `file`，多图用 `images`；需要以图片后缀结尾的文字用 `body`。 |
| `title`、`body`、`source`、`ai` | 候选标题、基础 Markdown 正文、来源与初评。题目说明用 `description`。盲题的候选标题在揭晓后显示，必须另有图片或非空正文；无图时自填、改稿及更新原文也需保留正文。题名、说明、正文是公开的，勿写入来源。 |
| `tags`、`custom`、`editable` | 题目预设标签、允许自填文字候选、允许改写正文。单项可另设 `editable`。原文与改稿分开保存。 |

**比较**：勾选缩略图后点“并排对比”，可固定基准图、用方向键轮换右图、同步缩放或切换白天／黑夜底色。勾选、筛选和缩放不改变取舍。

**批注**：图片可点注或框选，文字可划选批注。改稿后仅在引文及相邻文字唯一匹配时重新定位批注，否则保留引文和评论并标为“待核对”。保存、批注坐标及开关详见[网页接口](web-api.md)。

## 续评和读回

先用 `mapFile` 和 `batchId` 执行 `read`，核对版本和 `warnings`。写入时一并传入读到的 `version`，遇到冲突先重读。[网页保存](web-api.md#保存)成功前的编辑只在浏览器里。

| 需要什么 | `read` 请求 | 返回内容 |
| --- | --- | --- |
| 助手接收所有意见 | 不加筛选，默认 `view: diff` | 完整差异、版本及各题取舍摘要，包括未选和淘汰项的反馈 |
| 按当前顺序查看方案 | `view: merged`，或按 `group`、`ids`、`mark`、`tag` 筛选 | `groups[].items` 保留原文、改稿、初评、取舍和批注 |
| 传给下一步处理 | `view: images`，例如加 `mark: primary` | 可用原件数组，多图编号如 `M01-1`、`M01-2` |
| 取批注位置 | `view: regions` | 框注返回转正原图的 `crop: [左,上,右,下]`（右下不含），点注保留全图和 `point: [x,y]` |

后两种视图跳过缺图，只返回数组。换算批注坐标需 Python 3 与 Pillow，可用 `PICK_BOARD_PYTHON` 指定解释器。筛选 `mark` 可用 `primary`、`shortlist`、`rejected` 或 `pending`。

### 追加与完成

- **追加**：`append` 用 `{mapFile, group: G01, items: [...]}` 追加候选，或用 `{mapFile, groups: [...]}` 追加题目。只排列新增项。另开一轮用 `create`。
- **更新**：`append` 可传 `updates: [{group: G01, description: 新说明}, {group: G01, item: M02, ai: 新评价, body: 修订原文}]`。用户改稿 `edit` 单独保留。
- **作答**：`answer` 区分 `unanswered`、`answered` 和 `none`。单留点评不算作答。整题否决只覆盖当时全题；追加后旧项仍为 `rejected`，新项为 `pending`。
- **完成**：允许跳题。用户可以直接在网页确认。如果用户改在对话中明确说选好了，助手才用 `complete` 传 `{mapFile, batchId, version}` 代为确认。批次 `status` 从 `draft` 变为 `completed`，后续修改或追加变为 `modified`，需重新确认。

私有映射中的 `initial` 保存初始题目、顺序和原件引用，`diff` 按 `user` 和 `agent` 分段。连续同一方的修改合入末段，只记相对段首的变化。恢复到段首值会移除对应字段，跨段清空则显式写空。每次有效保存递增 `version`；用它和 `completedVersion` 核对完成后的变化，不按段数判断。

## 配合 Image Kit

使用方清单在 `plugins` 绑定别名 `pick` 和 `image`。把 `board` 回调放在 JR 调用表达式里，业务文件只放评选参数。下列 JR 请求分别保存，用 `global-jr run <请求文件>` 执行，从首项 `result` 读结果。将 `blind.yaml` 换成业务文件路径，`round/pick-board.json` 换成创建返回的 `mapFile`，编号按该批候选填写：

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

- `create` 和 `open` 复用本机服务，未运行时在 `127.0.0.1:41789` 启动。端口被其他程序占用时，用 `PICK_BOARD_PORT` 指定独立端口。服务在内存中用随机链接 ID 定位映射路径与批次。重启后，旧链接失效，用 `open` 取新链接。停服会影响所有批次，先确认已保存并核对 `serverPid`。
- 仅处理受信的本机请求和映射。制板者先排查画面里的来源标识，保管本机链接、原件、映射和私有回执。**盲评模型只接收匿名成品、公开盲号和评审要求。**
- 原件按绝对路径引用，不复制。大小或文件时间变化提示 `changed`，缺图提示 `missing`；仅作提醒，不是内容校验。换图后仍可评选和另出拼板，请核对批注位置。缺图在页面保留原位，交给拼版时跳过。
- 批次采用同目录独占锁和临时文件替换，不要手改映射。若写入进程意外中断后持续提示写锁忙，先确认没有进程仍在写该批次，备份映射并检查同名 `.lock` 目录，确认是遗留空锁后再移开。不要用旧页面覆盖已替换的批次。

## 开发验证

在本目录执行 `node --test tests/*.test.mjs web/*.test.mjs`，使用系统分配的临时回环端口。打包前在插件目录执行 `pnpm install --frozen-lockfile --ignore-scripts` 恢复直接依赖，仅有 JR 根依赖不足以打包。用 `global-jr pack <新文件.tgz>` 交付可挂载插件；用 `global-jr build <新目录>` 构建独立命令，连同服务模块和 web 等资源保留整个输出目录，用 `node <新目录>/pick.mjs --help` 试跑。
