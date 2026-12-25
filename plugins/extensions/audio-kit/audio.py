"""按源文件时间戳选轨、取样和对点；不把切片起点当作事件。"""

from bisect import bisect_left, bisect_right
from collections import Counter
from fractions import Fraction
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import NamedTuple


INLINE_LIMIT = 32


def request(packet):
    args = packet["input"]
    base = Path.cwd()
    if "request" in args:
        name = args["request"]
        if name == "-":
            text = packet["stdin"]
        else:
            path = Path(name).absolute()
            base = path.parent
            text = path.read_text(encoding="utf-8-sig")
        try:
            args = json.loads(text.lstrip("\ufeff"))
        except json.JSONDecodeError:
            import yaml
            try:
                args = yaml.safe_load(text)
            except yaml.YAMLError as error:
                mark = getattr(error, "problem_mark", None)
                where = f"第 {mark.line + 1} 行，第 {mark.column + 1} 列" if mark else "请检查编码"
                raise ValueError(f"{name}：无效 YAML/JSON，{where}") from error
        if not isinstance(args, dict) or "baseDir" in args:
            raise ValueError(f"{name}：须提供参数对象；baseDir 仅用于直接动作")
    elif "baseDir" in args:
        base = (base / args["baseDir"]).resolve()
    if not isinstance(args.get("file"), str) or not args["file"].strip():
        raise ValueError("file 须为本地媒体路径")
    source = (base / args["file"]).resolve()
    if not source.is_file():
        raise ValueError(f"file 不存在或不是文件：{source}")
    return args, source, base


def output_dir(base, args):
    if "outDir" not in args:
        return Path(tempfile.mkdtemp(prefix="audio-", dir=base))
    if not isinstance(args["outDir"], str) or not args["outDir"].strip():
        raise ValueError("outDir 须为新目录路径")
    path = base / args["outDir"]
    try:
        path.mkdir(parents=True)
    except FileExistsError:
        raise ValueError(f"outDir 已存在，不覆盖：{path}") from None
    return path.resolve()


def number(value, field, *, integer=False, minimum=0):
    if type(value) not in ((int,) if integer else (int, float)) or not math.isfinite(value) or value < minimum:
        kind = "整数" if integer else "数值"
        raise ValueError(f"{field} 须为不小于 {minimum} 的有限{kind}")
    return value


def run(*cmd, stage, cwd=None):
    try:
        result = subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True, check=True)
    except FileNotFoundError as error:
        raise ValueError(f"{stage}：找不到 {cmd[0]}，请检查安装和 PATH") from error
    except subprocess.CalledProcessError as error:
        raise ValueError(f"{stage}：{cmd[0]} 失败（退出码 {error.returncode}）") from error
    return result

def inspect(source):
    data = json.loads(run("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                          "-show_entries", "format=start_time:stream=index,codec_type,codec_name,"
                          "sample_rate,channels,channel_layout,start_pts,time_base:stream_tags=language",
                          "-of", "json", source, stage=f"探测音轨 {source}，请检查媒体格式").stdout)
    streams = data.get("streams", [])
    starts = {s["index"]: s["start_pts"] * Fraction(s["time_base"]) for s in streams if "start_pts" in s}
    # 容器起点只有微秒精度。只用落在该舍入区间内的流起点补精度，保留各轨真实偏移。
    reported = Fraction(data["format"].get("start_time", 0))
    origin = min((t for t in starts.values() if abs(t - reported) <= Fraction(1, 2_000_000)), default=reported)
    tracks = [{
        "track": i, "streamIndex": s["index"], "codec": s.get("codec_name"),
        "sampleRate": int(s["sample_rate"]), "channelCount": s["channels"],
        "layout": s.get("channel_layout"), "language": s.get("tags", {}).get("language"),
        "timeBase": s["time_base"],
        "trackStart": round(float(starts[s["index"]] - origin), 9) if s["index"] in starts else None,
    } for i, s in enumerate(s for s in streams if s["codec_type"] == "audio")]
    return origin, {"source": str(source), "origin": float(origin), "tracks": tracks}


class ContactBatch(NamedTuple):
    times: list
    tolerance_ms: float


def contact_request(args, source, base):
    if "contactTimes" in args:
        points = args["contactTimes"]
        if {"contact", "contactTime"} & args.keys() or not isinstance(points, list) or not 1 <= len(points) <= 256:
            raise ValueError("contactTimes 须为 1–256 个原片秒数，不能与 contact 或 contactTime 同传")
        for point in points:
            number(point, "contactTimes")
        return ContactBatch(points, number(args.get("toleranceMs", 100), "toleranceMs"))
    if "toleranceMs" in args:
        raise ValueError("toleranceMs 仅用于 contactTimes")
    if "contact" not in args:
        return number(args["contactTime"], "contactTime") if "contactTime" in args else None
    contact = args["contact"]
    if "contactTime" in args or not isinstance(contact, dict):
        raise ValueError("contact 须为单帧回执，不能与 contactTime 同传")
    if not isinstance(contact.get("source"), str) or not source.samefile(base / contact["source"]):
        raise ValueError("contact.source 与测量对象须为同一源片")
    images = contact.get("images")
    if not isinstance(images, list) or len(images) != 1 or not isinstance(images[0], dict):
        raise ValueError("contact.images 须恰有一个触点帧")
    return number(images[0].get("time"), "contact.images[0].time")


def match_contacts(batch, times, channel, absent):
    # 按请求的十进制值计算闭区间；只在比较时转回秒，不把触点向附近的样点舍入。
    radius = Fraction(str(batch.tolerance_ms)) / 1000
    ranges = []
    for point in batch.times:
        center = Fraction(str(point))
        left = bisect_left(times, float(center - radius))
        right = bisect_right(times, float(center + radius))
        ranges.append(range(left, right))
    total = sum(map(len, ranges))
    if total > 250000:
        raise ValueError("触点与起音候选超过 250000 对，请缩小 toleranceMs 或分批对点")
    uses = Counter(i for indices in ranges for i in indices)
    rows = []
    for point, indices in zip(batch.times, ranges):
        candidates = [{"onsetTime": times[i], "deltaMs": round((times[i] - point) * 1000, 6)}
                      for i in indices]
        if not candidates:
            status = "missing"
        elif len(indices) == 1 and uses[indices[0]] == 1:
            status = "candidate"
        else:
            status = "ambiguous"
        match = candidates[0] if status == "candidate" else {"onsetTime": None, "deltaMs": None}
        rows.append({"contactTime": point, "channel": channel, "status": status, **match,
                     "missing": [] if candidates else [absent], "candidates": candidates})
    return rows, total


def alignment(target, onsets, channel, out):
    """None 表示无音轨；空序列表示有音轨但窗内没有起音。"""
    absent = "track" if onsets is None else "onsetTime"
    times = [event["time"] for event in onsets or ()]
    if isinstance(target, ContactBatch):
        rows, total = match_contacts(target, times, channel, absent)
        result = {"syncsCount": len(rows), "toleranceMs": target.tolerance_ms}
        if len(rows) <= INLINE_LIMIT and total <= INLINE_LIMIT:
            result["syncs"] = rows
        else:
            name = "syncs.json" if onsets is None else f"ch{channel}-syncs.json"
            result["syncsFile"] = write_json(out / name, rows)
        return result

    missing = []
    if target is None:
        missing.append("contactTime")
        onset = times[0] if times else None
    else:
        onset = min(times, key=lambda t: abs(t - target), default=None)
    if onset is None:
        missing.append(absent)
    return {"sync": {"contactTime": target, "onsetTime": onset, "channel": channel, "missing": missing,
                     "deltaMs": None if missing else round((onset - target) * 1000, 6)}}


def decode(source, track, origin, start, end, preroll, channel, temp, clip):
    # 同一股 PCM 同时写出数据和每包的 PTS/长度，避免仅按容器声明的轨道起点推算。
    rate = track["sampleRate"]
    first = math.ceil((origin + Fraction(str(start))) * rate)
    trim = f"atrim=start_pts={first - preroll}"
    if end is not None:
        trim += f":end_pts={math.ceil((origin + Fraction(str(end))) * rate)}"
    if clip and channel is not None:
        trim += f",pan=mono|c0=c{channel}"
    fmt, codec = ("[f=wav]../clip.wav", "pcm_s16le") if clip else ("[f=f32le]samples.raw", "pcm_f32le")
    run("ffmpeg", "-nostdin", "-n", "-xerror", "-v", "error", "-copyts", "-protocol_whitelist",
        "file", "-i", source, "-map", f"0:{track['streamIndex']}", "-af", trim,
        "-c:a", codec, "-f", "tee", fmt + "|[f=framecrc]timing.txt", cwd=temp,
        stage=f"解码 {source} 音轨 {track['track']}，请检查编码及时间窗")
    pts = None
    count = 0
    tolerance = max(1, math.ceil(Fraction(track["timeBase"]) * rate))
    with (temp / "timing.txt").open(encoding="utf-8") as timing:
        for line in timing:
            if line.startswith("#tb ") and Fraction(line.split()[-1]) != Fraction(1, rate):
                raise ValueError("PCM 时间基与采样率不一致")
            if line.startswith("#"):
                continue
            fields = line.split(",")
            stamp, size = int(fields[2]), int(fields[3])
            if pts is None:
                pts = stamp
            if abs(stamp - pts - count) > tolerance:
                raise ValueError(f"音轨时间戳不连续，不能按连续样点对点：{stamp / rate - origin:.6f} s")
            count += size
    if pts is None or pts + count <= first:
        raise ValueError("指定窗口没有音频样点，请核对 track、start、end")
    skip = max(0, first - pts)
    return pts + skip, count - skip, skip


def db(value):
    return round(20 * math.log10(value), 6) if value else None


def levels(samples):
    import numpy as np
    peak = float(max(abs(samples.min()), abs(samples.max())))
    rms = math.sqrt(np.einsum("i,i->", samples, samples, dtype=np.float64) / len(samples))
    return {"peak": peak, "rms": rms, "peakDbFS": db(peak), "rmsDbFS": db(rms)}


def loudness(temp, rate, width, channel, skip):
    # FFmpeg 7 将 loudnorm 的 JSON 报告写在诊断流中。排除起音检测的窗前保护段。
    filters = f"atrim=start_sample={skip},pan=mono|c0=c{channel},loudnorm=print_format=json"
    result = run("ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-xerror", "-f", "f32le",
                 "-ar", str(rate), "-ac", str(width), "-i", "samples.raw", "-af", filters,
                 "-f", "null", "-", cwd=temp, stage=f"声道 {channel} 响度测量，请检查 loudnorm 滤镜")
    log = result.stderr.decode("utf-8", "replace")
    try:
        report, _ = json.JSONDecoder().raw_decode(log, log.rindex("{"))
        integrated, peak = float(report["input_i"]), float(report["input_tp"])
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(f"声道 {channel}：无法读取 FFmpeg loudnorm 输入统计") from error
    return {"integratedLufs": integrated if math.isfinite(integrated) else None,
            "truePeakDbTP": peak if math.isfinite(peak) else None}


def clipping(signal, at):
    import numpy as np
    # 包含 16 位 PCM 的正满刻度。近满刻度只是信号，不能据此断言失真。
    threshold = 32767 / 32768
    count = over = 0
    first = None
    for i in range(0, len(signal), 262144):
        block = abs(signal[i:i + 262144])
        near = block >= threshold
        count += int(np.count_nonzero(near))
        over += int(np.count_nonzero(block > 1))
        if first is None and count:
            first = at(i + int(near.argmax()))
    return {"threshold": threshold, "sampleCount": count, "overCount": over,
            "ratio": count / len(signal), "firstTime": first}


def events(samples, skip, threshold, quiet, at):
    """短过零不分割；只在窗前确有足够静音或轨道首次发声时记起音。"""
    import numpy as np
    silences, onsets = [], []
    last = -1

    def gap(begin, end):
        left = max(skip, begin)
        if end - left >= quiet:
            silences.append({"start": at(left - skip), "end": at(end - skip),
                             "duration": round(at(end - skip) - at(left - skip), 9)})

    for i in range(0, len(samples), 262144):
        loud = np.flatnonzero(abs(samples[i:i + 262144]) >= threshold) + i
        if not len(loud):
            continue
        previous = np.r_[last, loud[:-1]]
        for j in np.flatnonzero((loud - previous > quiet) | (previous == -1)):
            point = int(loud[j])
            gap(int(previous[j]) + 1, point)
            if point >= skip:
                time = at(point - skip)
                interval = round(time - onsets[-1]["time"], 9) if onsets else None
                onsets.append({"sample": point - skip, "time": time, "interval": interval})
        last = int(loud[-1])
    gap(last + 1, len(samples))
    return onsets, silences


def write_json(path, value):
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, allow_nan=False, separators=(",", ":"))
    return str(path)


def analyze(samples, skip, channel, config, at, out):
    import numpy as np
    signal = samples[skip:]
    stats = {"channel": channel, **levels(signal)}
    if not math.isfinite(stats["rms"]):
        raise ValueError(f"声道 {channel} 有非有限样值")
    if config["loudness"]:
        stats["clipping"] = clipping(signal, at)
    onsets, silences = events(samples, skip, 10 ** (config["thresholdDb"] / 20),
                              config["silenceSamples"], at)
    window, hop = config["windowSamples"], config["hopSamples"]
    rows, columns = [], []
    if config["spectrum"] or config["bands"]:
        if len(signal) < window:
            raise ValueError("时段不足一个完整频谱窗，请缩短 windowMs")
        taper = np.hanning(window + 1)[:-1]
        freq = np.fft.rfftfreq(window, 1 / config["sampleRate"])
        weights = np.full(len(freq), 2.0)
        weights[0] = 1
        if window % 2 == 0:
            weights[-1] = 1
        masks = [(lo <= freq) & (freq < hi) for lo, hi in config["bands"]]
        if any(not mask.any() for mask in masks):
            raise ValueError("bands 有频带不含 FFT 频点，请加长 windowMs 或放宽频带")
    for i in range(0, len(signal), hop):
        part = signal[i:i + window]
        row = {"time": at(i), "end": at(i + len(part)), **levels(part)}
        if len(part) == window and (config["spectrum"] or config["bands"]):
            magnitude = abs(np.fft.rfft(part * taper))
            if config["spectrum"]:
                columns.append((magnitude * weights / taper.sum()).tolist())
            if config["bands"]:
                power = weights * magnitude**2 / (window * (taper @ taper))
                row["bandPower"] = [float(power[mask].sum()) for mask in masks]
        rows.append(row)
    for name, values in (("levels", rows), ("onsets", onsets), ("silences", silences)):
        stats[name + "Count"] = len(values)
        stats[name + "File"] = write_json(out / f"ch{channel}-{name}.json", values)
        if len(values) <= INLINE_LIMIT:
            stats[name] = values
    if config["waveform"]:
        path = out / f"ch{channel}-waveform.json"
        with path.open("x", encoding="utf-8") as file:
            file.write("[")
            for i, sample in enumerate(signal):
                if i:
                    file.write(",")
                file.write(json.dumps({"time": at(i), "value": float(sample)}))
            file.write("]")
        stats["waveformFile"] = str(path)
    if config["spectrum"]:
        stats["spectrumFile"] = write_json(out / f"ch{channel}-spectrum.json", {
            "x": [at(i * hop) for i in range(len(columns))], "y": freq.tolist(),
            "xStep": hop / config["sampleRate"], "yStep": config["sampleRate"] / window,
            "values": list(zip(*columns)), "xUnit": "s", "yUnit": "Hz", "unit": "FS",
        })
    return stats, onsets


def settings(args, rate, options):
    config = {"sampleRate": rate, "thresholdDb": number(args.get("thresholdDb", -50), "thresholdDb", minimum=-180)}
    if config["thresholdDb"] > 0:
        raise ValueError("thresholdDb 须在 -180 到 0 dBFS 之间")
    for key, default in (("window", 40), ("hop", 20), ("silence", 10)):
        ms = number(args.get(key + "Ms", default), key + "Ms")
        count = round(ms * rate / 1000)
        if not (4 if key == "window" else 1) <= count <= 10 * rate:
            raise ValueError(f"{key}Ms 对应样点过少或超过 10 秒")
        config[key + "Samples"] = count
    bands = args.get("bands", [])
    if not isinstance(bands, list):
        raise ValueError("bands 须为 [低频 Hz, 高频 Hz] 列表")
    for pair in bands:
        if (not isinstance(pair, list) or len(pair) != 2
                or not number(pair[0], "bands") < number(pair[1], "bands") <= rate / 2):
            raise ValueError(f"bands 每项须满足 0 ≤ 低频 < 高频 ≤ {rate / 2} Hz")
    return {**config, **options, "bands": bands}


def main(action, args, source, base):
    fields = {"file", "baseDir"}
    if action != "tracks":
        fields.update(["track", "channel", "start", "end", "outDir"])
    if action == "measure":
        fields.update(["thresholdDb", "silenceMs", "windowMs", "hopMs", "spectrum", "bands",
                       "waveform", "loudness", "contactTime", "contact", "contactTimes", "toleranceMs"])
    if unknown := args.keys() - fields:
        raise ValueError(f"{action} 未知字段：{unknown}")
    origin, info = inspect(source)
    if action == "tracks":
        return info
    tracks = info.pop("tracks")
    track = number(args.get("track", 0), "track", integer=True)
    channel = number(args["channel"], "channel", integer=True) if "channel" in args else None
    start = number(args.get("start", 0), "start")
    end = number(args["end"], "end") if "end" in args else None
    if end is not None and end <= start:
        raise ValueError("end 须大于 start")
    if action == "measure":
        target = contact_request(args, source, base)
        options = {key: args.get(key, False) for key in ("waveform", "spectrum", "loudness")}
        for key, value in options.items():
            if not isinstance(value, bool):
                raise ValueError(f"{key} 须为布尔值")
        if not tracks:
            needs_file = isinstance(target, ContactBatch) and len(target.times) > INLINE_LIMIT
            out = output_dir(base, args) if needs_file else None
            return {**info, "track": track, "channels": [], **alignment(target, None, channel, out)}
    if track >= len(tracks):
        raise ValueError(f"缺少 track={track}，共有 {len(tracks)} 条音轨")
    info.update(tracks[track])
    rate, width = info["sampleRate"], info["channelCount"]
    if rate <= 0 or width <= 0:
        raise ValueError(f"音轨 {track} 缺少有效的采样率或声道数：{source}")
    if channel is not None and channel >= width:
        raise ValueError(f"channel={channel} 越界，该轨有 {width} 个声道，从 0 开始")
    clip = action == "clip"
    config = {} if clip else settings(args, rate, options)
    out = output_dir(base, args)
    with tempfile.TemporaryDirectory(dir=out) as folder:
        temp = Path(folder)
        pts, count, skip = decode(source, info, origin, start, end,
                                  config.get("silenceSamples", 0), channel, temp, clip)
        first_time = float(Fraction(pts, rate) - origin)

        def at(index):
            return round(first_time + index / rate, 9)

        info.update(outDir=str(out), requested={"start": start, "end": end},
                    start=at(0), end=at(count), sampleCount=count)
        if clip:
            return {**info, "file": str(out / "clip.wav"), "channel": channel}
        import numpy as np
        import mmap
        selected = [channel] if channel is not None else range(width)
        hops = math.ceil(count / config["hopSamples"])
        cells = hops * (1 + config["windowSamples"] // 2)
        if hops > 250000 or (config["waveform"] and count > 1000000) or (config["spectrum"] and cells > 2000000):
            raise ValueError("序列过长，请分段缩短 start/end 或增大 hopMs；上限见 README")
        with (temp / "samples.raw").open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as raw:
            if len(raw) != (count + skip) * width * 4:
                raise ValueError("解码样点数与声道或时间戳不一致")
            samples = np.ndarray((count + skip, width), dtype="<f4", buffer=raw)
            results = []
            for c in selected:
                stats, onsets = analyze(samples[:, c], skip, c, config, at, out)
                sync = alignment(target, onsets, c, out)
                if not results:
                    summary = sync
                if config["loudness"]:
                    stats["loudness"] = loudness(temp, rate, width, c, skip)
                results.append({**stats, **sync})
        return {**info, "analysis": config, "channels": results, **summary}


def execute(packet):
    try:
        return main(sys.argv[1], *request(packet))
    except (ValueError, OSError, ImportError, OverflowError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    print(json.dumps(execute(json.load(sys.stdin)), ensure_ascii=False, allow_nan=False))
