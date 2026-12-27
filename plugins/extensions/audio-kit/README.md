# Audio Kit：选轨、测量与音画对点

| 要回答的问题 | 先读什么 | 补查或复听 |
| --- | --- | --- |
| 哪一轨断声、爆音、左右不平衡？ | `tracks` 找轨，`measure` 比各声道电平、峰值与静音段 | `measure` 加 `waveform: true` 导出样点，`clip` 另存单声道或全声道 WAV |
| 哪个声道接近满刻度、真峰值多高？ | `measure` 加 [`loudness: true`](#可选响度真峰值和削波信号) | 从各声道的 `clipping.firstTime` 附近复听，核对波形 |
| 两声是否分开，哪段频带变了？ | 起音间隔和 `levels[].bandPower` 的分带功率 | 短静音查 `silenceMs`；频带变化用 `spectrum` 取时频矩阵画声谱，再回听 |
| 撞击声早了还是晚了？ | [单点用 `contactTime`，多点用 `contactTimes`](#jr-请求与对点) | 画共轴波形，回看原片或用 Video Kit 原速合封短片 |

准备 Python 3 和 ffprobe。回听、测量另需 FFmpeg（建议 7+），测量用 NumPy。直接调用动作读取 YAML 文件另需 PyYAML。

解释器依次取 `AUDIO_KIT_PYTHON`、插件专属设置、共用设置、平台默认（Windows 为 `python`，其他平台为 `python3`）。
解释器设置文件只读受信的全局层和用户层。可写 `python: {$findPython: {}}`，由全局项目导出的 `findPython` 按需返回路径。

当前项目已接入插件时，可在项目根写用户设置。将路径换成解释器绝对路径；全局接入时去掉 `--in .`，跨插件共用时把 `@just-run/audio-kit` 换成 `--shared`。

```sh
global-jr settings set @just-run/audio-kit python "/opt/python/bin/python3" --scope user --in .
```

## 命令

- **JR 源码**：按仓库 `docs/development/setup.md`「从本仓运行」准备依赖和两个命令，进入本插件目录。
- **独立命令**：准备 Node.js，进入输出目录并保留 `audio.py`。把下文的 `jr audio` 换成 `node ./audio.mjs`。仍需上述 Python 和媒体工具。

在当前目录准备本地 `shot.mp4`。用 PowerShell 查轨、回听或测量：

```powershell
'{"file":"shot.mp4"}' | jr audio tracks -
'{"file":"shot.mp4","track":0,"channel":0,"start":1.5,"end":2.5}' | jr audio clip -
'{"file":"shot.mp4","channel":0,"loudness":true,"contactTimes":[1,2],"toleranceMs":100}' | jr audio measure -
```

也可将以下内容保存为 `measure.yaml`，执行 `jr audio measure measure.yaml`：

```yaml
file: shot.mp4
track: 0
channel: 0
start: 1.5
end: 2.5
contactTime: 2
waveform: true
spectrum: true
bands: [[100, 500], [500, 2000]]
```

命令读取一份不超过 1 MiB 的 UTF-8 YAML/JSON 对象。业务参数写在顶层，`request` 只用于指定输入来源。文件内的路径以请求文件目录为基准，管道输入 `-` 以当前目录为基准。可用 `baseDir` 从该位置另选目录。

直接传参调用动作时，`baseDir` 默认是当前目录。写入使用新 `outDir`，省略时在基准目录创建唯一子目录；回执路径为绝对路径。失败后若有部分输出，换目录重试。

## 选择、计量与回听

- `tracks` 只需 `file`，列出编码、声道数、布局、采样率和 `trackStart`（相对原片零点的秒数，流未声明时为 `null`）。无音轨时返回空的 `tracks` 数组。
- `measure` 和 `clip` 用 `track` 选一条音轨（从 0 起，默认 0），区别于全局 `streamIndex`。
  `channel` 也从 0 起；不传则分别测量全部声道，或保留全声道回听。
- `start` 默认 0，`end` 默认到音轨结束，按原片秒数截取 `[start,end)`。原片零点见 `origin`（容器起点，能匹配时用流起始 PTS 补足精度）。
- 回执的 `requested` 是请求窗，`start/end` 是实际样点范围。保留音轨偏移，不补造静音。
  时刻按解码 PCM 的 PTS 定位，时戳断裂超过时间基容差会报错。
- `clip` 返回原采样率 16 位 PCM WAV 的 `file`；回听时间加 `start` 即原片秒数。`measure` 用浮点 PCM 计量，不从回听副本计算。
- `channels` 每项保留原声道编号。`peak`、`rms` 是满刻度归一化样本峰值和均方根，`peakDbFS`、`rmsDbFS` 是对应 dBFS（零值为 `null`，不是 0 dBFS）。不代表 LUFS、真峰值或听感。
- `levels` 分窗给 `time`、`end`（原片秒）与上述指标，窗长 `windowMs` 默认 40，步长 `hopMs` 默认 20。末尾不完整窗只算电平。`analysis` 记录按采样率折算的实际窗长、步长及静音时长（样点）。
- `silences` 记录绝对样值连续低于 `thresholdDb`（默认 −50 dBFS）至少 `silenceMs`（默认 10 ms）的窗内区间。
- `onsets` 是首个达阈值或满足静音时长后重新达阈值的样点，`sample` 相对实际窗首，`time` 为原片秒，`interval` 为与上一起音的秒差。

为排除窗首持续声，会提前读取静音时长。短于静音间隔的两声可能被合并；混音中阈值候选不等于已确认的声源。

### 可选响度、真峰值和削波信号

`loudness: true` 按声道复用实际测量窗内的浮点样点，不含检测起音的窗前样点。在 `channels` 中按原声道编号 `channel` 找结果，数组下标只表示返回顺序。

- `channels[i].loudness` 下的 `integratedLufs` 和 `truePeakDbTP` 分别取 FFmpeg `loudnorm` 的输入综合响度（LUFS）和输入真峰值（dBTP）。
  每个选中声道单独按单声道测量，不代表节目混合响度。静音、时长不足等造成的非有限读数为 `null`；滤镜不可用会报错。
- `channels[i].clipping` 记录各声道接近或超过满刻度的情况：
  - `sampleCount` 统计绝对值至少达到 `threshold`（32767/32768，含 16 位 PCM 正满刻度）的样点。`ratio` 为它们占该声道窗内样点的比例。
  - `firstTime` 为首次达到的原片秒数（无则为 `null`）。`overCount` 只数绝对值严格大于 1 的样点。
  - 近满刻度、样点越界和真峰值越界是不同信号，不能单凭计数断言削波失真。

## 明细与复用

每个 `channels[i]` 的 `levels`、`silences`、`onsets` 各有条数和完整 JSON 路径（如 `levelsCount`、`levelsFile`）；各自不超过 32 条时另附同名数组。

波形和频谱按需生成，始终按路径取。

- `waveform: true` → `waveformFile`，记录数组 `[{time,value},…]`（原片秒、归一化样值）。
- `spectrum: true` → `spectrumFile`，JSON 中的 `x` 是完整窗起点（s），`y` 是频率（Hz）。
  - `xStep` 为实际步长（秒），`yStep` 为频点间距（Hz），供单列或单行绘图确定跨度。
  - `values[频率行][时间列]` 是周期 Hann 窗单边幅值（FS，除以窗和，非直流与非奈奎斯特分量乘二）。单位见 `xUnit`、`yUnit` 和 `unit`。
- `bands` 给出多个 `[低频,高频)`（Hz），完整窗的 `levels[].bandPower` 按相同顺序给各带单边均方功率（FS²，按窗平方和归一化）。每带需含 FFT 频点，上界至多为采样率的一半。测频带或频谱至少要一个完整窗。
- 每声道至多 250000 个分析步、1000000 个波形样点、2000000 个频谱格（按步数乘频点数估算）。长录音先选窗；只查电平或起音时不用开波形或频谱。

## JR 请求与对点

单点读 `sync`，多点读 `syncs` 或 `syncsFile`。顶层结果对应首个返回声道，逐声道判断时读 `channels[i]` 下的同名字段。
使用方可在 `jr.yaml` 绑定 `plugins: {audio: ../audio-kit/jr.yaml}`。

### 已知一个触点

在[测量请求](#命令)中填 `contactTime`（原片秒数）。`channels[i].sync` 取该声道测量窗内距触点最近的起音。
`deltaMs = (onsetTime − contactTime) × 1000`，正值表示声晚。触点 2.000 s、声音 2.080 s 即 +80 ms。

无触点时列首个起音。缺触点、缺起音或源片没有音轨时列 `sync.missing`，时差留 `null`。无音轨时 `channels` 为空；有轨但选错轨号或采样窗为空则报错。

### 核对多个触点

改传 `contactTimes`（1–256 个原片秒数，与 `contactTime`、`contact` 互斥）。
`toleranceMs` 只用于多触点，默认 100，即比较前后各 100 ms，包含边界；0 只取同时起音。请把触点前后的搜索范围包含在测量窗内，窗外声音不参与。

在已绑定 `audio` 的 Node 运行时，按返回形式取完整结果：

```js
import { readFile } from "node:fs/promises";
const batch = await jr.call("audio.measure", {
  file: "shot.mp4", channel: 0, contactTimes: [1, 2], toleranceMs: 100
});
const rows = batch.syncs ?? JSON.parse(await readFile(batch.syncsFile, "utf8"));
for (const row of rows) console.log(row.contactTime, row.status, row.candidates);
```

每声道按请求顺序返回多点结果。每行的 `candidates` 按起音先后保留 `onsetTime` 与带符号的 `deltaMs`：

- `candidate`：仅一个候选且未落入其他触点范围，才填行上的 `onsetTime` 和 `deltaMs`。这只是时间邻近，仍需辨认声源。
- `ambiguous`：多个起音、同一起音可能对应多个触点（包括重复触点）时，不强行配对，行上两值为 `null`。
- `missing`：无候选或无音轨，行上两值为 `null`，`missing` 区分 `onsetTime` 和 `track`。

`syncsCount` 为触点数。触点或候选对超过 32 时，改读 `syncsFile` 指向的完整 JSON 数组。每声道超过 250000 对请缩小容差或分批。

### 以命中帧对点

`contact` 接收同一源片的取帧结果对象，读取 `source` 和唯一一项 `images[0].time`。有 `receiptFile` 时先读 JSON；核对邻帧需另取一批。

下例另行绑定 `video`，在 JR 请求中现场取帧。
存为 `sync.yaml`，用 `global-jr preview sync.yaml` 预检，`global-jr run sync.yaml` 执行，读首项 `result.sync`。触点由调用者选定，以实际呈现时点而非请求秒数计算。

```yaml
run:
  $audio.measure:
    file: shot.mp4
    start: 1.8
    end: 2.3
    channel: 0
    contact:
      $video.frames: {file: shot.mp4, times: [2.01]}
```

### 复用频谱

已有 `spectrumFile` 可直接作为 Plot Kit 的 `data` 重绘。

需要同时测量和绘图时绑定 `audio` 和 `plot`，用下例从 `result.data` 复用测量结果。
绘图 `status` 为 `saved` 时读 `image`；为 `partial` 时读 `error` 和 `data`，例如无音轨时 `data.channels` 为空。

```yaml
run:
  $plot.plot:
    kind: spectrogram
    select: channels.0.spectrumFile
    source:
      $audio.measure: {file: shot.mp4, channel: 0, start: 1.8, end: 2.3, spectrum: true}
```

## 单独交付与验证

在 JR 仓库的插件源码目录用 `node --test tests/audio.test.mjs` 验证。交付时准备 Bun，选择新的输出路径：

- **给其他项目组合**：另备 pnpm 11.9.0 和 tar。执行 `global-jr pack ../audio-kit.tgz`，将包放在使用方项目旁。
  使用方在项目根运行 `global-jr add ../audio-kit.tgz --in .`。
- **直接用 Node 运行**：执行 `global-jr build ../audio-mini`，用上面的 `measure.yaml` 试跑：

  ```sh
  node ../audio-mini/audio.mjs measure measure.yaml
  ```
