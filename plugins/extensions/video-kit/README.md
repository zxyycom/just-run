# Video Kit：按原片时点取帧与切片

| 要回答的问题 | 先取什么 | 还需要什么 |
| --- | --- | --- |
| 哪一帧闪了、切了、停了？ | [`scan` 找候选](#初筛切镜异常帧和静止区间)，`frames` 按显示序号取帧，再[凭取帧回执补帧](#凭回执补帧) | 把取帧结果整体交给 Image Kit 的 `images`，算帧差、分区亮度或光流 |
| 停住的是哪一侧、是否折返？ | 缩短时间窗，逐帧或用 `neighbors` 补前后帧 | 位移方向与幅值分开读；可用 Plot Kit 画分区曲线或向量 |
| 声音早了还是晚了？ | 找到触点帧的 `time`，用 Audio Kit 比对起音 | 用 `clip` 合封原速短片核对，不能从稀疏抽样推断连续动作 |

准备 Python 3、FFmpeg 与 ffprobe（建议 FFmpeg 7+，在 PATH）。直接调用动作读取 YAML 文件另需 PyYAML。

解释器依次取 `VIDEO_KIT_PYTHON`、插件专属设置、共用设置、平台默认（Windows 为 `python`，其他平台为 `python3`）。
解释器设置文件只读受信的全局层和用户层。可写 `python: {$findPython: {}}`，由全局项目导出的 `findPython` 按需返回路径。

当前项目已接入插件时，可在项目根写用户设置。将路径换成解释器绝对路径；全局接入时去掉 `--in .`，跨插件共用时把 `@just-run/video-kit` 换成 `--shared`。

```sh
global-jr settings set @just-run/video-kit python "/opt/python/bin/python3" --scope user --in .
```

## 命令

- **JR 源码**：按仓库 `docs/development/guide.md`「从本仓运行」准备依赖和两个命令，进入本插件目录。
- **独立命令**：准备 Node.js，进入输出目录并保留 `video.py`。把下文的 `jr video` 换成 `node ./video.mjs`。仍需上述 Python 和媒体工具。

在当前目录准备本地短片 `shot.mp4`。PowerShell 示例：

```powershell
jr video --help
'{"file":"shot.mp4","start":1,"end":5,"stillSeconds":0.4}' | jr video scan -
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

命令读取一份不超过 1 MiB 的 UTF-8 YAML/JSON 对象。业务参数写在顶层，`request` 只用于指定输入来源。文件内的路径以请求文件目录为基准，管道输入 `-` 以当前目录为基准。可用 `baseDir` 从该位置另选目录。

直接传参调用动作时，`baseDir` 默认是当前目录。`outDir` 必须不存在；省略则在同一基准目录创建唯一子目录。回执中的文件路径均为绝对路径。解码失败可能留下本次目录，请换新目录重试。

## 初筛切镜、异常帧和静止区间

`scan` 只需 `file`，可用原片秒数 `start`、`end` 限定 `[start,end)`，默认从 0 到片尾。

把候选的 `index`（从 0 起的原片显示序号）放入 `frames` 的 `indices` 数组，配合 `neighbors` 看前后帧。`time` 是相对容器起点的实际呈现秒数。

读 `frameCount`、`candidatesCount`；至多 32 条时直接读 `candidates`，更多时读 `candidatesFile` 指向的 JSON 数组。按 `kind` 区分：

| `kind` | 筛查依据与定位 |
| --- | --- |
| `scene` | 切镜分数 `score` 达到 `sceneThreshold`（默认 10），定位变化后的帧 |
| `anomaly` | 孤立的连续两次大帧差，`beforeDiff` 和 `afterDiff` 都达到 `sceneThreshold`；定位中间帧，不再把这两次跳变另算切镜 |
| `still` | 相邻帧平均绝对差不超过 `stillThreshold`（默认 0.1）且持续至少 `stillSeconds`（默认 0.5）。`index/time` 到 `endIndex/end` 都是已观察帧，`duration` 为两端时差，不推算末帧时长 |

阈值须满足 `0 ≤ stillThreshold < sceneThreshold ≤ 100`，`stillSeconds` 大于 0。FFmpeg 从片头解码计数，用 160 × 90 彩色缩略帧做 `scdet`，按流时间基换算整数 PTS。

只比较窗内相邻帧，首对以本对帧差计分。检查窗首切镜时，将 `start` 提前至少一帧。

分数是筛查线索。快速运动或连续切镜也可能触发异常，微小局部动作可能被缩图掩盖。确认卡顿还需原速回看。

## 帧与时间轴

`frames` 选择第一条非封面视频流。只给 `file` 取第一帧。时间单位为秒，原片零点见 `origin`（容器起点，能匹配时用流起始 PTS 补足精度）。首次取帧扫描全片的解码显示时间戳，按显示序号提取，不用标称帧率反推时点。

| 选法 | 含义 |
| --- | --- |
| `start`、`end` | 取呈现起点在 `[start,end)` 的所有帧，`start` 默认 0。25 fps 且起点对齐时，上例得到 1、1.04、1.08、1.12 秒四帧 |
| 加 `step` | 从 `start` 起每隔指定秒数请求一次，不采终点；按请求时刻正在显示的帧命中，可能早于窗起点 |
| `times: [1.01, 1.02]` | 同样按显示时刻命中。只传 `start` 等同于请求该单一时点。最后一帧缺时长时不推测片尾 |
| `indices: [12, 15]` | 按从 0 开始的显示序号选帧，不与时窗、`times` 混用 |
| `neighbors: 1` | 每个命中前后各补一帧，可超出请求时窗，在片头片尾截断。单次最多 256 个请求点，含邻帧最多 256 张，过长请分段 |

时间戳缺失或非严格递增时取帧失败。成功后 `receiptFile` 指向输出目录的 `receipt.json`，保存取帧结果及选帧参数 `request`。
保留此文件和原帧，可按 `source`、`streamIndex`、`origin` 和 `timeBase` 回查源片。

- **查请求命中**：`mappings` 按请求顺序列 `{requested,index,id,time}`，不含补出的邻帧。`requested` 是请求秒数，按序号或逐帧时直接记该帧时间。`time` 才是实际呈现起点。
- **算相邻帧对**：`images` 按呈现顺序列 `{file,id,time}`，含邻帧。`id` 如 `v0-f25` 对应源片显示序号 25。
  多次命中同一帧只写一张图，不同帧即使像素相同也分开保留。`intervals[i]` 是 `images[i]` 到下一张的实际秒差。

### 凭回执补帧

1. **取候选帧**：把 `scan` 的候选序号交给 `frames`。保留 `frames` 返回的 `receiptFile`、全片时间轴 `timelineFile` 和 PNG。
2. **补邻帧**：传同一个 `file`、上次取帧的 `receiptFile` 和本次选帧条件，可跳过全片 ffprobe 帧扫描。
3. **查覆盖**：`reusedCount`、`extractedCount` 分别是复用和新取张数。`images` 和 `mappings` 只描述本次请求；继续补帧用新回执，其中 `frameCache` 保留累计索引。

以下 Node 示例假定 `jr` 已[绑定 `video`](#jr-请求与程序调用)。

```js
import { readFile } from "node:fs/promises";
const file = "shot.mp4";
const scan = await jr.call("video.scan", {file});
const events = scan.candidates ?? JSON.parse(await readFile(scan.candidatesFile, "utf8"));
if (events.length) {
  const indices = [events[0].index];
  const take = await jr.call("video.frames", {file, indices});
  const more = await jr.call("video.frames", {file, indices, receiptFile: take.receiptFile, neighbors: 2});
  console.log(more.reusedCount, more.extractedCount, more.images);
}
```

复用仍须顺序读取源片核对 SHA-256，缺图时 FFmpeg 从头解码到所需位置。

已有 PNG 通过校验后直接引用原路径，缺失或改动的图只在新目录补取；全命中不运行 FFmpeg。保留前序目录和时间轴，只用可信的本地回执。源片路径或内容变化、时间轴丢失或不一致、回执缺少校验信息时，省略 `receiptFile` 重新取帧。

## 原速回看

`clip` 必填 `end`，`start` 默认 0。按 `[start,end)` 转为 MKV（FFV1 视频、16 位 PCM 音频）。
默认带第一条音轨（如有）；`audioTrack` 从 0 选轨，`null` 只保留视频。两轨使用相同偏移，保留延迟。

查 `firstVideoTime`、`firstAudioTime`（无音频为 `null`）和 `sourceAtZero`：从短片开头播放的秒数加 `sourceAtZero` 即对应原片秒数，受 MKV 毫秒时间基限制。

## JR 请求与程序调用

在使用方 `jr.yaml` 声明 `plugins: {video: ../video-kit/jr.yaml}`。在使用方根目录运行 `global-jr exec --in . --from video -- video frames frames.yaml`。两个 `video` 分别是依赖别名和公开命令名，无需重新导出。

也可将下例存为 `take.yaml`，执行 `global-jr run take.yaml` 后读首项 `result.images`：

```yaml
run:
  $video.frames: {file: shot.mp4, indices: [25, 26, 27, 28]}
```

要算光流，在 Node 运行时再绑定 `image`。

要把单个触点交给 Audio Kit，绑定 `audio` 后给 `audio.measure` 传同一 `file` 和 `contact: take`，此时 `take.images` 必须恰有一张。下面是多帧光流示例：

```js
const take = await jr.call("video.frames", {file: "shot.mp4", start: 1, end: 1.16});
// 传完整取帧结果，保留上游回执路径。
const flow = await jr.call("image.flow", {images: take, grid: [2, 1]});
console.log(flow.upstreamReceiptFile);
```

## 单独交付与验证

在 JR 仓库的插件源码目录用 `node --test tests/video.test.mjs` 验证。交付时准备 Bun，选择新的输出路径：

- **给其他项目组合**：另备 pnpm 11.9.0 和 tar。执行 `global-jr pack ../video-kit.tgz`，将包放在使用方项目旁。
  使用方在项目根运行 `global-jr add ../video-kit.tgz --in .`。
- **直接用 Node 运行**：执行 `global-jr build ../video-mini`，用上面的 `frames.yaml` 试跑：

  ```sh
  node ../video-mini/video.mjs frames frames.yaml
  ```
