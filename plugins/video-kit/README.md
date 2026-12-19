# Video Kit：按原片时点取帧与切片

| 要回答的问题 | 先取什么 | 还需要什么 |
| --- | --- | --- |
| 哪一帧闪了、停了？ | `frames` 取连续 PNG、实际时点和帧间隔 | 把 `images` 交给 Image Kit 算帧差、分区亮度或光流 |
| 停住的是哪一侧、是否折返？ | 缩短时间窗，逐帧或用 `neighbors` 补前后帧 | 位移方向与幅值分开读；可用 Plot Kit 画分区曲线或向量 |
| 声音早了还是晚了？ | 找到触点帧的 `time`，用 Audio Kit 比对起音 | 用 `clip` 合封原速短片核对，不能从稀疏抽样推断连续动作 |

这是独立的 Just Run 选装项目。取帧和切片只需 Python 3、FFmpeg 与 ffprobe（建议 FFmpeg 7+，在 PATH）；YAML 请求另需 PyYAML。Windows 默认 `python`，其他平台 `python3`，可用 `VIDEO_KIT_PYTHON` 指定解释器。无需安装其他 Kit。

## 命令

在本项目目录中运行；先准备本地短片 `shot.mp4`。PowerShell 示例：

```powershell
jr video --help
'{"file":"shot.mp4","times":[2.01],"neighbors":1}' | jr video frames -
'{"file":"shot.mp4","start":1.5,"end":2.5}' | jr video clip -
```

也可将以下内容保存为 `frames.yaml`，执行 `jr video frames frames.yaml`：

```yaml
file: shot.mp4
start: 1
end: 1.16
outDir: frames-a
```

相对路径以请求文件目录为准，标准输入 `-` 以当前目录为准。直接动作接受 `baseDir`，省略则用当前目录。`outDir` 必须不存在；省略则在同一基准目录创建唯一子目录。回执中的文件路径均为绝对路径。解码失败可能留下本次目录，请换新目录重试。

## 帧与时间轴

`frames` 选择第一条非封面视频流。只给 `file` 取第一帧。时间单位为秒，原片零点见 `origin`（容器起点，能匹配时用流起始 PTS 补足精度）。取帧扫描全片的解码显示时间戳，按显示序号提取，不用标称帧率反推时点。

| 选法 | 含义 |
| --- | --- |
| `start`、`end` | 取呈现起点在 `[start,end)` 的所有帧，`start` 默认 0。25 fps 且起点对齐时，上例得到 1、1.04、1.08、1.12 秒四帧 |
| 加 `step` | 从 `start` 起每隔指定秒数请求一次，不采终点；按请求时刻正在显示的帧命中，可能早于窗起点 |
| `times: [1.01, 1.02]` | 同样按显示时刻命中。只传 `start` 等同于请求该单一时点。最后一帧缺时长时不推测片尾 |
| `indices: [12, 15]` | 按从 0 开始的显示序号选帧，不与时窗、`times` 混用 |
| `neighbors: 1` | 每个命中前后各补一帧，可超出请求时窗，在片头片尾截断。单次最多 256 个请求点，含邻帧最多 256 张，过长请分段 |

时间戳缺失或非严格递增时取帧失败。成功后 `receiptFile` 指向输出目录的 `receipt.json`，保存取帧结果及选帧参数 `request`。保留此文件和原帧，可按 `source`、`streamIndex`、`origin` 和 `timeBase` 回查源片。

- **查请求命中**：`mappings` 按请求顺序列 `{requested,index,id,time}`，不含补出的邻帧。`requested` 是请求秒数，按序号或逐帧时直接记该帧时间。`time` 才是实际呈现起点。
- **算相邻帧对**：`images` 按呈现顺序列 `{file,id,time}`，含邻帧。`id` 如 `v0-f25` 对应源片显示序号 25。多次命中同一帧只写一张图，不同帧即使像素相同也分开保留。`intervals[i]` 是 `images[i]` 到下一张的实际秒差。

`clip` 必填 `end`，`start` 默认 0。按 `[start,end)` 转为 MKV（FFV1 视频、16 位 PCM 音频）。默认带第一条音轨（如有）；`audioTrack` 从 0 选轨，`null` 只保留视频。两轨使用相同偏移，保留延迟。查 `firstVideoTime`、`firstAudioTime`（无音频为 `null`）和 `sourceAtZero`：从短片开头播放的秒数加 `sourceAtZero` 即对应原片秒数，受 MKV 毫秒时间基限制。

## JR 请求与程序调用

在使用方 `jr.yaml` 声明 `plugins: {video: ../video-kit/jr.yaml}`，省略 `exports` 时可用 `jr video.video frames frames.yaml` 调命令。或将下例存为 `take.yaml`，执行 `global-jr run take.yaml` 后读首项 `result.images`：

```yaml
run:
  $video.frames: {file: shot.mp4, indices: [25, 26, 27, 28]}
```

Node 运行时已绑定上述别名时，直接消费业务值：

```js
const take = await jr.call("video.frames", {file: "shot.mp4", start: 1, end: 1.16});
// 若另行绑定了 Image Kit，传完整取帧结果，保留上游回执路径。
const flow = await jr.call("image.flow", {images: take, grid: [2, 1]});
console.log(flow.upstreamReceiptFile);
```

## 单独交付与验证

在插件源码目录执行 `node --test tests/*.test.mjs`。使用 JR 源码入口时，`node ../../src/cli.ts video --help` 对应 `jr video --help`；仅运行管理命令时设 `JR_INVOKED_AS=global-jr`。

- `global-jr pack ../video-kit.tgz`：生成可组合插件包，使用方在自己的项目执行 `global-jr add ../video-kit.tgz --project .`。
- `global-jr build ../video-mini`：保留输出目录中配套的 `video.py`，直接运行 `node ../video-mini/video.mjs frames frames.yaml`。两种交付均需上述本机媒体工具。
