"""按解码显示顺序选择视频帧；公开时间均以容器起点为零。"""

from bisect import bisect_left, bisect_right
from fractions import Fraction
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile


def request():
    packet = json.load(sys.stdin)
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


def run(*cmd, cwd=None):
    result = subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True)
    if result.returncode:
        reason = result.stderr.decode("utf-8", "replace").strip()[-1200:]
        raise ValueError(f"{cmd[0]} 失败 ({result.returncode})：{reason}")
    return result.stdout


def probe(file, *options):
    return json.loads(run("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                          *options, "-of", "json", file))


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


def frames(args, source, base, data, stream, origin):
    raw = data.get("frames", [])
    if not raw or any("best_effort_timestamp" not in f for f in raw):
        raise ValueError("没有可定位的视频帧或缺少呈现时间戳")
    tick = Fraction(stream["time_base"])
    times = [round(float(f["best_effort_timestamp"] * tick - origin), 9) for f in raw]
    if any(b <= a for a, b in zip(times, times[1:])):
        raise ValueError("显示时间戳未严格递增，无法可靠对点")
    duration = raw[-1].get("duration", raw[-1].get("pkt_duration", 0))
    stop = round(times[-1] + float(duration * tick), 9)
    hits = samples(args, times, stop)
    neighbors = number(args.get("neighbors", 0), "neighbors", integer=True)
    if neighbors > 255:
        raise ValueError("neighbors 最大为 255")
    indices = sorted({i for _, n in hits
                      for i in range(max(n - neighbors, 0), min(n + neighbors + 1, len(times)))})
    if not 1 <= len(indices) <= 256:
        raise ValueError("含邻帧需 1–256 帧；请缩短窗口或减少 neighbors")
    out = output_dir(base, args)
    select = "+".join(f"eq(n,{i})" for i in indices)
    run("ffmpeg", "-v", "error", "-xerror", "-nostdin", "-n", "-copyts", "-protocol_whitelist",
        "file", "-i", source, "-map", "0:V:0", "-vf", f"select='{select}'",
        "-fps_mode", "passthrough", "-frames:v", str(len(indices)), "frame-%03d.png", cwd=out)
    images = []
    for count, index in enumerate(indices, 1):
        file = out / f"frame-{count:03d}.png"
        if not file.is_file():
            raise ValueError(f"取帧结果不完整，缺少 {file}")
        images.append({"file": str(file), "id": f"v0-f{index}", "time": times[index]})
    return {
        "outDir": str(out), "images": images, "timeBase": stream["time_base"],
        "mappings": [{"requested": requested, "index": i, "id": f"v0-f{i}", "time": times[i]}
                     for requested, i in hits],
        "intervals": [round(times[j] - times[i], 9) for i, j in zip(indices, indices[1:])],
    }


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
                "-stats_enc_pre_fmt:v", "video {ptsi}", *audio, "-avoid_negative_ts", "disabled", file)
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
    fields |= {"times", "indices", "step", "neighbors"} if action == "frames" else {"audioTrack"}
    if unknown := args.keys() - fields:
        raise ValueError(f"{action} 未知字段：{unknown}")
    entries = "format=start_time:stream=index,time_base,start_pts"
    if action == "frames":
        entries += ":frame=best_effort_timestamp,duration,pkt_duration"
    data = probe(source, "-select_streams", "V:0", "-show_entries", entries)
    if not data.get("streams"):
        raise ValueError(f"file 缺少视频轨：{source}")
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
    if action == "clip":
        audio = [s for s in streams if s["codec_type"] == "audio"]
        return {**result, **clip(args, source, base, origin, tick, audio)}
    result.update(frames(args, source, base, data, stream, origin))
    receipt = Path(result["outDir"]) / "receipt.json"
    result["receiptFile"] = str(receipt)
    selection = {k: v for k, v in args.items() if k not in ("baseDir", "file", "outDir")}
    with receipt.open("x", encoding="utf-8") as file:
        json.dump({**result, "request": selection}, file, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return result


if __name__ == "__main__":
    try:
        result = main(sys.argv[1], *request())
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except (ValueError, OSError, ImportError, OverflowError) as error:
        sys.exit(str(error))
