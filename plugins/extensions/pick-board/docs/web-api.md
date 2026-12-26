# Pick Board 网页接口

从[创建或重开](../README.md#先试文字评选)返回的 `/b/<随机链接ID>/` 打开页面。脚本、样式和接口都相对该地址（如 `./board.js`）。仅本机同源访问；链接持有人能取原图、揭晓和改评。不要加载远程资源、信任原始 HTML 或外链图片。

## 读取

`fetch('./state')` 返回合并后的整批 JSON，页面可见时建议每 2–3 秒轮询。`source=1` 明确揭晓，`ai=1` 取初评，二者独立；主动关闭用 `0`。盲题揭晓来源需先确认。

每次读取和保存时，省略的参数按当前题目计算：有盲题则关，否则开。响应布尔值是实际显示状态，不是用户授权。纯明选时不要把默认开启回传为 `1`，以免首次追加盲题时提前下发来源与初评。

题名、说明、候选正文和明题候选标题公开。未揭晓时，盲题候选的 `title`、所有候选的 `source` 和图片的 `file` 为空串，页面用 `id` 标识盲选项。关闭初评时题目与候选的 `ai` 均为空串。没有改稿时 `edit` 为 `null`。

```json
{
  "version": 0, "completedVersion": null, "status": "draft",
  "source": false, "ai": false, "title": "选择方向", "note": "",
  "groups": [{
    "id": "G01", "title": "第一题", "description": "", "ai": "",
    "mode": "blind", "order": "shuffle", "layout": "focus", "select": "mark", "custom": true,
    "editable": true, "tags": ["肩甲可用"], "note": "",
    "answer": "unanswered", "noneOf": [], "rank": [],
    "items": [{
      "id": "M01", "title": "", "source": "", "ai": "", "body": "模型原文",
      "edit": null, "editable": true, "custom": false, "mark": "pending",
      "note": "", "tags": [], "annotations": [],
      "images": [{"url": "./image/M01/0?v=example", "status": "ok", "file": ""}]
    }]
  }]
}
```

- **批次与题目**：`status` 为 `draft`、`completed` 或 `modified`（完成后有修改）；`answer` 为 `unanswered`、`answered` 或 `none`。题号、项号全批稳定，`noneOf` 和 `rank` 是本题项号数组。
- **候选**：`item.custom` 表示用户自填，展示 `edit ?? body`。题目配置见[创建请求](../README.md#创建请求)。
- **图片**：按数组下标从 0 定位，`status` 为 `ok`、`changed` 或 `missing`，变化或缺失时提示核对。`url` 含不透明的当前文件版本；读取与保存回执都要比较完整 URL，连续换图时 `status` 可能不变。

`annotations` 每条都有同一候选内唯一的非空字符串 `id`、`type`、`note`，可另带 `tags: string[]`：

| `type` | 其余字段 | 定位规则 |
| --- | --- | --- |
| `point` | `image, x, y` | `image` 为图片下标；按转正原图宽高归一化到 0–1，左上为原点 |
| `rect` | `image, x, y, w, h` | 同上，左上角加正宽高，框须在图内 |
| `text` | `quote, start, end, before, after` | 渲染后纯文本的 UTF-16 偏移，左闭右开。改稿后页面仅在引文与前后文唯一匹配时重定位，否则保留批注待核对 |

## 保存

`POST ./save` 沿用[读取](#读取)的开关规则。用 `Content-Type: application/json` 提交 `{version, changes:[...]}`（非空，最多 1 MiB）。串行提交，每次原子保存；成功返回与 `state` 同形的新快照，下次用其 `version`。

先提交输入，`{complete:true}` 只能放在最后一条。

错误为非 2xx `{error:"中文说明"}`。`409` 表示版本冲突、批次已换或写锁忙；保留未保存输入，重读核对后再提交。链接失效（`404`）用原映射重新打开。轮询不要覆盖正在编辑的内容。

每个 change 只传要改的字段；数组整份替换。清空用空串、空数组，撤回改稿用 null。示例（按题型使用，不是同一次请求）：

```json
[
  {"note":"整批意见"},
  {"group":"G01","note":"题目意见"},
  {"group":"G01","item":"M01","mark":"primary","tags":["肩甲可用"],"note":"短评"},
  {"group":"G01","item":"M01","edit":"改稿","annotations":[{"id":"1","type":"point","image":0,"x":0.5,"y":0.3,"note":"保留"}]},
  {"group":"G01","none":true},
  {"group":"G01","rank":["M02","M01"]},
  {"group":"G01","add":{"title":"自填","body":"文字"}},
  {"complete":true}
]
```

- `one` / `multiple` 用 `primary` / `pending`，单选自动取消旧选；`mark` 另可用 `shortlist` / `rejected`。排序题只写题级 `rank`，入榜项为 `primary`，允许部分排序或用 `[]` 清空。
- `none:true` 清空排序、否决当时全题（含筛选隐藏项），项标为 `rejected`；`none:false` 把仍属 `noneOf` 的项改回 `pending`。改标记或加入排序会将对应项移出 `noneOf`。追加不改变旧否决范围。`none`、`rank`、`add` 分条提交。
- 仅题 custom 为真时允许 add，明选 title / body 至少一项，盲选必须有公开正文。仅项 editable 为真时可 edit；无图且没有公开标题时，原文和改稿均不允许清空。完成时允许跳题。
