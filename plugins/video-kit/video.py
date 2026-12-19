"""按解码显示顺序选择视频帧；公开时间均以容器起点为零。"""

from bisect import bisect_left, bisect_right
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import NamedTuple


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
        return Path(tempfile.mkdtemp(prefix="video-", dir=base))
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
    return result.stdout

def probe(file, *options):
    return json.loads(run("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                          *options, "-of", "json", file, stage=f"探测视频 {file}，请检查媒体格式"))


def samples(args, times, stop):
    """保留每次请求的命中；相同画面不等于相同呈现帧。"""
    start = number(args.get("start", 0), "start")
    if "times" in args or "indices" in args:
        if {"start", "end", "step"} & args.keys() or {"times", "indices"} <= args.keys():
            raise ValueError("times、indices、start/end 窗口三选一")
        points = args.get("times", args.get("indices"))
        if not isinstance(points, list) or not 1 <= len(points) <= 256:
            raise ValueError("times 或 indices 须为 1–256 项的数组")
    elif "end" in args:
        end = number(args["end"], "end")
        if end <= start:
            raise ValueError("end 须大于 start")
        if "step" not in args:
            left, right = bisect_left(times, start), bisect_left(times, end)
            if left == right:
                raise ValueError("窗口内没有呈现帧；要取正在显示的帧请用 times")
            if right - left > 256:
                raise ValueError("最多 256 帧，请缩短窗口或指定 step")
            return [(times[i], i) for i in range(left, right)]
        # 按请求的十进制步长计数；不能先把请求点舍入到帧时钟或右端点。
        first, limit, step = (Fraction(str(v)) for v in (start, end, number(args["step"], "step")))
        if not step or (limit - first) / step > 256:
            raise ValueError("step 须大于零且窗口最多采样 256 次")
        points = [float(first + i * step) for i in range(math.ceil((limit - first) / step))]
        if points[-1] >= end or any(b <= a for a, b in zip(points, points[1:])):
            raise ValueError("step 太小，无法在窗口内表示不同的请求时点")
    elif "step" in args:
        raise ValueError("step 需要 end")
    elif "start" not in args:
        return [(times[0], 0)]
    else:
        points = [start]

    hits = []
    for point in points:
        if "indices" in args:
            index = number(point, "indices", integer=True)
            if index >= len(times):
                raise ValueError(f"indices 超出视频帧范围：{index}")
            hits.append((times[index], index))
        else:
            time = number(point, "times")
            index = bisect_right(times, time) - 1
            if index < 0 or (index == len(times) - 1 and time > times[-1] and time >= stop):
                raise ValueError(f"请求时点没有已知的呈现帧：{time} s")
            hits.append((time, index))
    return hits


class VideoInfo(NamedTuple):
    metadata: dict
    origin: Fraction
    tick: Fraction
    frames: list
    audio: list


def video_info(source, action):
    entries = "format=start_time:stream=index,time_base,start_pts"
    if action == "frames":
        entries += ":frame=best_effort_timestamp,duration,pkt_duration"
    data = probe(source, "-select_streams", "V:0", "-show_entries", entries)
    if not data.get("streams"):
        raise ValueError(f"file 缺少视频轨：{source}")
    streams = []
    stream = data["streams"][0]
    tick = Fraction(stream["time_base"])
    reported = Fraction(data["format"].get("start_time", 0))
    # 用与容器微秒起点匹配的原始 PTS 补精度。视频延后入场时，零点可能来自其他流。
    origin = stream["start_pts"] * tick if "start_pts" in stream else None
    if action == "clip" or origin is None or abs(origin - reported) > Fraction(1, 2_000_000):
        streams = probe(source, "-show_entries", "stream=codec_type,start_pts,time_base,sample_rate")["streams"]
        stamps = (s["start_pts"] * Fraction(s["time_base"]) for s in streams if "start_pts" in s)
        origin = min((t for t in stamps if abs(t - reported) <= Fraction(1, 2_000_000)), default=reported)
    result = {"source": str(source), "origin": float(origin), "streamIndex": stream["index"]}
    if action != "clip":
        result["timeBase"] = stream["time_base"]
    audio = [s for s in streams if s["codec_type"] == "audio"]
    return VideoInfo(result, origin, tick, data.get("frames", []), audio)


def validate_timeline(times, stop):
    if not isinstance(times, list) or not times:
        raise ValueError("时间轴 times 须为非空数组")
    previous = None
    for time in times:
        if type(time) not in (int, float) or not math.isfinite(time):
            raise ValueError("时间轴含无效显示时点")
        if previous is not None and time <= previous:
            raise ValueError("显示时间戳未严格递增，无法可靠对点")
        previous = time
    if type(stop) not in (int, float) or not math.isfinite(stop) or stop < times[-1]:
        raise ValueError("时间轴 stop 无效或早于末帧")


def timeline(raw, tick, origin):
    if not raw or any("best_effort_timestamp" not in f for f in raw):
        raise ValueError("没有可定位的视频帧或缺少呈现时间戳")
    times = [round(float(f["best_effort_timestamp"] * tick - origin), 9) for f in raw]
    duration = raw[-1].get("duration", raw[-1].get("pkt_duration", 0))
    stop = round(float((raw[-1]["best_effort_timestamp"] + duration) * tick - origin), 9)
    validate_timeline(times, stop)
    return times, stop


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def write_json(path, value):
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return str(path)


def read_receipt(path, source, fingerprint):
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(saved, dict) or "sourceSha256" not in saved:
            raise ValueError("不是可复用的新版取帧回执")
        if saved["source"] != str(source) or saved["sourceSha256"] != fingerprint:
            raise ValueError("源片路径不同或内容已变化")
        if type(saved["origin"]) not in (int, float) or not math.isfinite(saved["origin"]):
            raise ValueError("origin 须为有限数值")
        number(saved["streamIndex"], "streamIndex", integer=True)
        try:
            if not isinstance(saved["timeBase"], str) or Fraction(saved["timeBase"]) <= 0:
                raise ValueError
        except (ValueError, ZeroDivisionError) as error:
            raise ValueError("timeBase 须为正的时间基") from error
        if not isinstance(saved["frameCache"], dict):
            raise ValueError("帧索引无效")
        clock = Path(saved["timelineFile"])
        if not clock.is_absolute() or not clock.is_file():
            raise ValueError("时间轴缺失")
        content = clock.read_bytes()
        if hashlib.sha256(content).hexdigest() != saved["timelineSha256"]:
            raise ValueError("时间轴已变化")
        data = json.loads(content)
        validate_timeline(data["times"], data["stop"])
        info = {k: saved[k] for k in ("source", "origin", "streamIndex", "timeBase", "sourceSha256",
                                     "timelineFile", "timelineSha256")}
        return info, data["times"], data["stop"], saved["frameCache"]
    except (KeyError, TypeError, OSError, ValueError, OverflowError) as error:
        raise ValueError(f"receiptFile {path} 无法复用：{error}；请不带回执重新取帧") from error


def extract(source, indices, out, cache):
    if not indices:
        return
    select = "+".join(f"eq(n,{i})" for i in indices)
    run("ffmpeg", "-v", "error", "-xerror", "-nostdin", "-n", "-copyts", "-protocol_whitelist",
        "file", "-i", source, "-map", "0:V:0", "-vf", f"select='{select}'",
        "-fps_mode", "passthrough", "-frames:v", str(len(indices)), "frame-%03d.png", cwd=out,
        stage=f"从 {source} 提取 PNG，请检查解码和输出目录 {out}")
    for count, index in enumerate(indices, 1):
        file = out / f"frame-{count:03d}.png"
        if not file.is_file():
            raise ValueError(f"取帧结果不完整，缺少 {file}")
        cache[str(index)] = {"file": str(file), "sha256": digest(file)}


def frames(args, source, base):
    before = source.stat()
    fingerprint = digest(source)
    if "receiptFile" in args:
        name = args["receiptFile"]
        if not isinstance(name, str) or not name.strip():
            raise ValueError("receiptFile 须为已有取帧回执路径")
        info, times, stop, cache = read_receipt(base / name, source, fingerprint)
    else:
        video = video_info(source, "frames")
        times, stop = timeline(video.frames, video.tick, video.origin)
        info = {**video.metadata, "sourceSha256": fingerprint}
        cache = {}

    hits = samples(args, times, stop)
    neighbors = number(args.get("neighbors", 0), "neighbors", integer=True)
    if neighbors > 255:
        raise ValueError("neighbors 最大为 255")
    indices = sorted({i for _, n in hits
                      for i in range(max(n - neighbors, 0), min(n + neighbors + 1, len(times)))})
    if not 1 <= len(indices) <= 256:
        raise ValueError("含邻帧需 1–256 帧；请缩短窗口或减少 neighbors")
    out = output_dir(base, args)
    if "timelineFile" not in info:
        clock = out / "timeline.json"
        info["timelineFile"] = write_json(clock, {"times": times, "stop": stop})
        info["timelineSha256"] = digest(clock)
    missing = []
    for index in indices:
        item = cache.get(str(index))
        if isinstance(item, dict) and isinstance(item.get("file"), str):
            file = Path(item["file"])
            if file.is_absolute() and file.is_file() and digest(file) == item.get("sha256"):
                continue
        missing.append(index)
    extract(source, missing, out, cache)
    after = source.stat()
    if (after.st_ino, after.st_size, after.st_mtime_ns) != (before.st_ino, before.st_size, before.st_mtime_ns):
        raise ValueError("取帧期间源片已变化，不能沿用本次结果")
    result = {
        **info, "outDir": str(out), "receiptFile": str(out / "receipt.json"),
        "reusedCount": len(indices) - len(missing), "extractedCount": len(missing),
        "images": [{"file": cache[str(i)]["file"], "id": f"v0-f{i}", "time": times[i]} for i in indices],
        "mappings": [{"requested": requested, "index": i, "id": f"v0-f{i}", "time": times[i]}
                     for requested, i in hits],
        "intervals": [round(times[j] - times[i], 9) for i, j in zip(indices, indices[1:])],
    }
    selection = {k: v for k, v in args.items() if k not in ("baseDir", "file", "outDir")}
    write_json(out / "receipt.json", {**result, "request": selection, "frameCache": cache})
    return result


class FrameMetric(NamedTuple):
    index: int
    time: float
    diff: float
    score: float


def scan_metrics(lines, origin, tick, start, end):
    """按整数 PTS 还原显示时点；scdet 还可能输出额外的 lavfi.scd.time。"""
    rows = []
    previous = None
    index = 0
    for line in lines:
        if line.startswith("lavfi.scd.time="):
            continue
        try:
            header, _, stamp = line.partition("pts:")
            if not header.startswith("frame:") or int(header[6:]) != index:
                raise ValueError
            pts = int(stamp.split()[0])
            diff_key, _, diff_value = next(lines).partition("=")
            score_key, _, score_value = next(lines).partition("=")
            if diff_key != "lavfi.scd.mafd" or score_key != "lavfi.scd.score":
                raise ValueError
            diff, score = float(diff_value), float(score_value)
            if not (0 <= diff <= 100 and 0 <= score <= 100):
                raise ValueError
        except (ValueError, IndexError, StopIteration) as error:
            raise ValueError(f"FFmpeg scdet 第 {index} 帧序号、PTS 或帧差分数无效") from error
        time = round(float(pts * tick - origin), 9)
        if previous is not None and time <= previous:
            raise ValueError(f"第 {index} 帧显示时间戳未严格递增，不能定位候选")
        previous = time
        if time >= start and (end is None or time < end):
            # 窗内第一对不与窗外帧差比较，按本对帧差计分。
            rows.append(FrameMetric(index, time, diff, diff if len(rows) == 1 else score))
        index += 1
    if not rows:
        raise ValueError("窗口内没有可定位的视频帧")
    return rows


def changes(rows, scene, still, seconds):
    """每个差值属于后一帧；按连续小差、连续大差分别判定。"""
    events = []
    i = 1
    while i < len(rows):
        first = i
        if rows[i].diff <= still:
            while i < len(rows) and rows[i].diff <= still:
                i += 1
            begin, last = rows[first - 1], rows[i - 1]
            duration = round(last.time - begin.time, 9)
            if duration >= seconds:
                events.append({"kind": "still", "index": begin.index, "time": begin.time,
                               "endIndex": last.index, "end": last.time, "duration": duration})
        elif rows[i].diff >= scene:
            while i < len(rows) and rows[i].diff >= scene:
                i += 1
            if i - first == 2:
                # 只有孤立的两次大跳变才指向中间帧，这一对不再报切镜。
                middle = rows[first]
                events.append({"kind": "anomaly", "index": middle.index, "time": middle.time,
                               "beforeDiff": middle.diff, "afterDiff": rows[first + 1].diff})
            else:
                for frame in rows[first:i]:
                    if frame.score >= scene:
                        events.append({"kind": "scene", "index": frame.index, "time": frame.time,
                                       "score": frame.score})
        else:
            i += 1
    return events


def scan(args, source, base, origin, tick):
    start = number(args.get("start", 0), "start")
    end = number(args["end"], "end") if "end" in args else None
    if end is not None and end <= start:
        raise ValueError("end 须大于 start")
    scene = number(args.get("sceneThreshold", 10), "sceneThreshold")
    still = number(args.get("stillThreshold", 0.1), "stillThreshold")
    seconds = number(args.get("stillSeconds", 0.5), "stillSeconds")
    if not still < scene <= 100 or not seconds:
        raise ValueError("须满足 0 ≤ stillThreshold < sceneThreshold ≤ 100，stillSeconds > 0")
    out = output_dir(base, args)
    # 从片头计数。粗裁留一个时基单位的余量，最终按与 frames 相同的纳秒时点判断 [start,end)。
    filters = [f"settb={tick}"]
    if end is not None:
        limit = math.ceil((origin + Fraction(str(end))) / tick) + 1
        filters.append(f"trim=end_pts={limit}")
    filters.extend(["scale=160:90:flags=area", "format=gbrp", "metadata=mode=delete", "scdet",
                    "metadata=mode=print:file=metrics.txt"])
    with tempfile.TemporaryDirectory(dir=out) as temp:
        run("ffmpeg", "-v", "error", "-xerror", "-nostdin", "-copyts", "-protocol_whitelist", "file",
            "-i", source, "-map", "0:V:0", "-vf", ",".join(filters), "-fps_mode", "passthrough",
            "-f", "null", "-", cwd=temp, stage=f"扫描 {source}，请检查解码和 scdet 滤镜")
        with (Path(temp) / "metrics.txt").open(encoding="ascii") as metrics:
            rows = scan_metrics(metrics, origin, tick, start, end)
    events = changes(rows, scene, still, seconds)
    result = {"outDir": str(out), "frameCount": len(rows), "candidatesCount": len(events),
              "requested": {"start": start, "end": end}, "sceneThreshold": scene,
              "stillThreshold": still, "stillSeconds": seconds}
    if len(events) <= 32:
        result["candidates"] = events
    else:
        result["candidatesFile"] = write_json(out / "candidates.json", events)
    return result


def clip(args, source, base, origin, tick, audio_streams):
    start = number(args.get("start", 0), "start")
    end = number(args.get("end"), "end")
    if end <= start:
        raise ValueError("end 须大于 start")
    track = args.get("audioTrack", 0)
    # 在与 frames 一致的纳秒精度上裁帧、平移，再由 MKV 量化到毫秒。
    # 直接在 1/25 等源时间基上 trim、setpts 会错选边界帧，甚至得到重复 PTS。
    # 先在源时基消去整数部分，避免 TS 等非零起点的舍入跨过帧边界。
    offset = origin // tick
    residual = round((origin - offset * tick) * 10**9)
    begin, stop = (residual + math.ceil(Fraction(str(t)) * 10**9) for t in (start, end))
    video = (f"setpts=PTS-({offset}),settb=1/1000000000,"
             f"trim=start_pts={begin}:end_pts={stop},setpts=PTS-({begin})")

    audio = ["-an"]
    if track is not None:
        number(track, "audioTrack", integer=True)
        if track >= len(audio_streams) and "audioTrack" in args:
            raise ValueError(f"缺少 audioTrack={track}，共有 {len(audio_streams)} 条音轨")
    if track is not None and audio_streams:
        # 与 Audio Kit 一样向上取整到采样边界；两轨不能分别减 STARTPTS。
        rate = int(audio_streams[track]["sample_rate"])
        first, last = (math.ceil((origin + Fraction(str(t))) * rate) for t in (start, end))
        trim = f"atrim=start_pts={first}:end_pts={last},asetpts=PTS-({first})"
        audio = ["-map", f"0:a:{track}", "-af", trim, "-c:a", "pcm_s16le",
                 "-stats_enc_pre:a", "pipe:1", "-stats_enc_pre_fmt:a", "audio {pts}"]
    out = output_dir(base, args)
    file = out / "clip.mkv"
    # 读取送编帧的原始 PTS 和裁过的 PCM 样点，不能从 MKV 的毫秒时间戳反推源时点。
    stats = run("ffmpeg", "-v", "error", "-xerror", "-nostdin", "-n", "-copyts", "-protocol_whitelist",
                "file", "-i", source, "-map", "0:V:0", "-vf", video, "-fps_mode", "passthrough",
                "-enc_time_base:v", "filter", "-c:v", "ffv1", "-stats_enc_pre:v", "pipe:1",
                "-stats_enc_pre_fmt:v", "video {ptsi}", *audio, "-avoid_negative_ts", "disabled", file,
                stage=f"从 {source} 切片，请检查编码支持和输出目录 {out}")
    starts = {}
    for line in stats.decode("ascii").splitlines():
        kind, pts = line.split()
        if kind not in starts:
            stamp = int(pts) * tick if kind == "video" else Fraction(first + int(pts), rate)
            starts[kind] = round(float(stamp - origin), 9)
    if "video" not in starts:
        raise ValueError(f"窗口内没有视频帧：{start}–{end} s")
    return {"outDir": str(out), "file": str(file), "start": start, "end": end,
            "firstVideoTime": starts["video"], "firstAudioTime": starts.get("audio"),
            "audioTrack": track if "audio" in starts else None, "sourceAtZero": min(starts.values())}


def main(action, args, source, base):
    fields = {"file", "baseDir", "outDir", "start", "end"}
    fields |= {"frames": {"times", "indices", "step", "neighbors", "receiptFile"},
               "scan": {"sceneThreshold", "stillThreshold", "stillSeconds"},
               "clip": {"audioTrack"}}[action]
    if unknown := args.keys() - fields:
        raise ValueError(f"{action} 未知字段：{unknown}")
    if action == "frames":
        return frames(args, source, base)
    video = video_info(source, action)
    if action == "scan":
        result = scan(args, source, base, video.origin, video.tick)
    else:
        result = clip(args, source, base, video.origin, video.tick, video.audio)
    return {**video.metadata, **result}


def execute(packet):
    try:
        return main(sys.argv[1], *request(packet))
    except (ValueError, OSError, ImportError, OverflowError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    print(json.dumps(execute(json.load(sys.stdin)), ensure_ascii=False, allow_nan=False))
