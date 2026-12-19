# Pick Board 网页接口

从 `/b/<随机链接ID>/` 打开 `web/index.html`；样式脚本放在 web 下，使用相对路径（如 `./app.js`）。仅本机、同源，无 CORS。不要加载远程资源、信任原始 HTML 或外链图片。

## 读取

`fetch('./state?source=0&ai=0')` 返回合并后的整批 JSON，建议每 2–3 秒轮询（可见时）。`source=1` 揭晓，`ai=1` 取初评，二者独立。首次请求可省参数：有盲题则均关，否则均开。两开关表示实际值。所有题的来源和 AI 评价都按开关下发。组题名、说明、候选正文是公开内容；盲题候选标题仅揭晓后返回，未揭晓显示 id。明题候选标题常显。所有文本字段无值时为空串。

```json
{
  "version": 0, "completedVersion": null, "status": "draft",
  "source": false, "ai": false, "title": "选择方向", "note": "",
  "groups": [{
    "id": "G01", "title": "第一题", "description": "", "ai": "",
    "mode": "blind", "layout": "focus", "select": "mark", "custom": true,
    "editable": true, "tags": ["肩甲可用"], "note": "",
    "answer": "unanswered", "noneOf": [], "rank": [],
    "items": [{
      "id": "M01", "title": "", "source": "", "ai": "", "body": "模型原文",
      "edit": null, "editable": true, "custom": false, "mark": "pending",
      "note": "", "tags": [], "annotations": [],
      "images": [{"url": "./image/M01/0", "status": "ok", "file": ""}]
    }]
  }]
}
```

- `status` 为 draft / completed / modified（完成后有修改）；`answer` 为 unanswered / answered / none。`mode` 为 blind / open，`layout` 为 grid / side / focus / list，`select` 为 one / multiple / mark / rank。题的 tags 是可点预设。item.custom 表示用户自填；展示 `edit ?? body`。
- 题号、项号全批稳定；`noneOf` / `rank` 均为当前题的项号数组。被整题否决的项 mark 也显示 rejected。图片按数组下标从 0 定位；状态 ok / changed / missing，变化或缺失时提示核对，file 只在揭晓时返回。url 为可直接使用的相对路径，可含版本参数。
- `annotations` 为以下对象数组（每个均可另带 `tags: string[]`）：`{id, type:"point", image:0, x,y, note}`，`{id, type:"rect", image:0, x,y,w,h, note}`，`{id, type:"text", quote,start,end,before,after,note}`。id 用字符串（如 crypto.randomUUID()），图片坐标按原图宽高归一化 0–1，左上原点；文字位置按渲染后纯文本 UTF-16 偏移、左闭右开。引文重定位由页面负责。

## 保存

同样的开关参数，`POST ./save?source=0&ai=0`，Content-Type: application/json，正文 `{version, changes:[...]}`。一次原子保存，成功返回与 state 完全同形的最新快照。串行保存，先提交输入再完成。错误为非 2xx `{error:"中文说明"}`；409 旧版本或批次已换，提示刷新核对，保留未保存输入，勿强写；404 链接已失效时用映射重新打开。轮询不要覆盖正在编辑的内容。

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

- one / multiple 使用 primary / pending，单选自动取消旧选；mark 另可 shortlist / rejected；rank 用题级 rank（允许部分排序或 [] 清空）。`none:true` 清空排序、否决该题全部，`none:false` 撤销仍属整题否决的项到 pending。改标记或排序自动从 noneOf 移除正在选的项。追加不改变旧否决范围。
- 仅题 custom 为真时允许 add，title / body 至少一项；仅项 editable 为真时可 edit。完成时允许跳题。
