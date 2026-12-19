# Audio Kit：选轨、测量与音画对点

| 要回答的问题 | 先读什么 | 补查或复听 |
| --- | --- | --- |
| 哪一轨断声、爆音、左右不平衡？ | `tracks` 找轨，`measure` 比各声道电平、峰值与静音段 | `waveform` 导出样点，`clip` 另存单声道或全声道 WAV |
| 两声是否分开，哪段频带变了？ | 起音间隔和 `levels[].bandPower` 的分带功率 | 短静音查 `silenceMs`；频带变化用 `spectrum` 取时频矩阵画声谱，再回听 |
| 撞击声早了还是晚了？ | 同源画面触点、声音起点与 `sync.deltaMs` | 画共轴波形，回看原片或用 Video Kit 原速合封短片 |

独立 Just Run 选装项目。需要 Python 3 和 ffprobe；回听、测量另需 FFmpeg（建议 7+），测量用 NumPy，YAML 请求用 PyYAML。Windows 默认 `python`，其他平台 `python3`；可用 `AUDIO_KIT_PYTHON` 指定解释器。无需其他 Kit 即可测量或给出时差。

## 命令

在插件目录运行。PowerShell 示例用本地 `shot.mp4`，先查轨，再按需回听或测量：

```powershell
'{"file":"shot.mp4"}' | jr audio tracks -
'{"file":"shot.mp4","track":0,"channel":0,"start":1.5,"end":2.5}' | jr audio clip -
jr audio measure measure.yaml
```

`measure.yaml` 示例：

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

传 YAML/JSON 文件时路径相对请求文件，`-` 相对当前目录。直接动作可给 `baseDir`，默认当前目录。写入使用新 `outDir`，省略时在基准目录创建唯一子目录；回执路径为绝对路径。失败后若有部分输出，换目录重试。

## 选择、计量与回听

- `tracks` 只需 `file`，列出编码、声道数、布局、采样率和 `trackStart`（相对原片零点的秒数，流未声明时为 `null`）。用 `track` 选一条音轨（从 0 起，默认 0），区别于全局 `streamIndex`。`channel` 也从 0 起；不传则分别测量全部声道，或保留全声道回听。
- `start` 默认 0，`end` 默认到音轨结束，按原片秒数截取 `[start,end)`。原片零点见 `origin`（容器起点，能匹配时用流起始 PTS 补足精度）。保留音轨偏移，不补造静音。`requested` 为请求窗，`start/end` 是实际样点范围。时刻按解码 PCM 的 PTS 定位，时戳断裂超过时间基容差会报错。
- `clip` 返回原采样率 16 位 PCM WAV 的 `file`；回听时间加 `start` 即原片秒数。`measure` 用浮点 PCM 计量，不从回听副本计算。
- `channels` 每项保留原声道编号。`peak`、`rms` 是满刻度归一化样本峰值和均方根，`peakDbFS`、`rmsDbFS` 是对应 dBFS（零值为 `null`，不是 0 dBFS）。不代表 LUFS、真峰值或听感。
- `levels` 分窗给 `time`、`end`（原片秒）与上述指标，窗长 `windowMs` 默认 40，步长 `hopMs` 默认 20。末尾不完整窗只算电平。`analysis` 记录按采样率折算的实际窗长、步长及静音时长（样点）。
- `silences` 记录绝对样值连续低于 `thresholdDb`（默认 −50 dBFS）至少 `silenceMs`（默认 10 ms）的窗内区间。`onsets` 是首个达阈值或满足静音时长后重新达阈值的样点，`sample` 相对实际窗首，`time` 为原片秒，`interval` 为与上一起音的秒差。会提前读取静音时长以排除窗首的持续声。短于静音间隔的两声可能被合并；混音中阈值候选不等于已确认的声源。

## 明细与复用

`levels`、`silences`、`onsets` 各自保留 `…Count` 和完整 JSON 的 `…File`，不超过 32 条时也直接返回数组。较大结果只传路径：

- `waveform: true` → `waveformFile`，记录数组 `[{time,value},…]`（原片秒、归一化样值）。
- `spectrum: true` → `spectrumFile`，JSON 对象中的 `x` 是完整窗起点（s），`y` 是频率（Hz）。`xStep` 为实际步长（秒），`yStep` 为频点间距（Hz），供单列或单行绘图确定跨度。`values[频率行][时间列]` 是周期 Hann 窗单边幅值（FS，除以窗和，非直流与非奈奎斯特分量乘二）。单位见 `xUnit`、`yUnit` 和 `unit`。
- `bands` 给出多个 `[低频,高频)`（Hz），完整窗的 `levels[].bandPower` 按相同顺序给各带单边均方功率（FS²，按窗平方和归一化）。每带需含 FFT 频点，上界至多为采样率的一半。测频带或频谱至少要一个完整窗。
- 每声道至多 250000 个分析步、1000000 个波形样点、2000000 个频谱格（按步数乘频点数估算）。长录音先选窗；只查电平或起音时不用开波形或频谱。

## JR 请求与对点

使用方 `jr.yaml` 可独立绑定 `plugins: {audio: ../audio-kit/jr.yaml}`。在已绑定该别名的 Node 运行时：

```js
const result = await jr.call("audio.measure", {
  file: "shot.mp4", channel: 0, start: 1.8, end: 2.3, contactTime: 2
});
console.log(result.sync);
```

`channels[i].sync` 取该声道窗内距触点最近的起音，顶层 `sync` 只对应第一个返回的声道。`deltaMs = (onsetTime − contactTime) × 1000`，正值表示声晚。触点 2.000 s、声音 2.080 s 即 +80 ms。无触点时列首个起音；缺触点、缺起音或源片没有音轨时列 `sync.missing`，时差留 `null`。无音轨时 `channels` 为空；有轨但选错轨号或采样窗为空则报错。

已有同一源片的单帧回执时，可用 `contact` 代替 `contactTime`。下例另行绑定 `video`，在 JR 请求中现场取帧。存为 `sync.yaml`，用 `global-jr preview sync.yaml` 预检，`global-jr run sync.yaml` 执行，读首项 `result.sync`。触点由调用者选定，以实际呈现时点而非请求秒数计算。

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

已有 `spectrumFile` 时，把路径直接作为 Plot Kit 的 `data` 重绘。要一次取得测量和图，另行绑定 `plot`，用下面的 JR 请求调用一次 `measure`，从返回的 `data` 复用测量结果：

```yaml
run:
  $plot.plot:
    kind: spectrogram
    select: channels.0.spectrumFile
    source:
      $audio.measure: {file: shot.mp4, channel: 0, start: 1.8, end: 2.3, spectrum: true}
```

## 单独交付与验证

在插件源码目录执行 `node --test tests/*.test.mjs`。JR 源码版 `node ../../src/cli.ts audio --help` 等同 `jr audio --help`，仅执行管理命令时设 `JR_INVOKED_AS=global-jr`。

- `global-jr pack ../audio-kit.tgz`：生成插件包；使用方执行 `global-jr add ../audio-kit.tgz --project .`。
- `global-jr build ../audio-mini`：保留输出目录中的 `audio.py`，直接运行 `node ../audio-mini/audio.mjs measure measure.yaml`。两种交付均需上述本机依赖。
