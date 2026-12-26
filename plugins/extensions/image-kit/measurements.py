"""在转正原件上取数、标注或合成。请求与结果见 docs/measurements.md。"""

import json
import math
import tempfile
from contextlib import ExitStack
from functools import reduce
from itertools import pairwise
from pathlib import Path
from typing import NamedTuple

from PIL import Image, ImageChops, ImageColor, ImageDraw, ImageFont, ImageOps, ImageStat

from board import check_box, outline_box, to_rgba


def _path(base, value, field):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} 应为非空文件或目录路径")
    return (base / value).resolve()


def _number(value, field):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f"{field} 应为有限数值")
    return value


def _integer(value, field, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{field} 应为 {minimum}–{maximum} 的整数")
    return value


def _list(value, field):
    if not isinstance(value, list):
        raise ValueError(f"{field} 应为数组")
    return value


def _xy(value, field):
    if not isinstance(value, (list, tuple)) or len(value) != 2 or not all(type(n) is int for n in value):
        raise ValueError(f"{field} 应为 2 个整数")
    return value


def _point(value, box, field):
    x, y = _xy(value, field)
    l, t, r, b = box
    if not (l <= x < r and t <= y < b):
        raise ValueError(f"{field} {value} 不在原图裁框 {box} 内")
    return x - l, y - t


def _color(value, field):
    if isinstance(value, list) and len(value) in (3, 4):
        return tuple(_integer(c, field, 0, 255) for c in value) + (255,) * (4 - len(value))
    if isinstance(value, str):
        try:
            return ImageColor.getcolor(value, "RGBA")
        except ValueError:
            pass
    raise ValueError(f"{field} 应为 RGB、RGBA 数组或颜色字符串，如 #ff4000")


def _read(path, mask=False):
    try:
        with Image.open(path) as image:
            if mask and image.mode not in ("1", "L"):
                raise ValueError(f"mask 必须是单通道灰度图：{path}")
            upright = ImageOps.exif_transpose(image)
            return upright.convert("L") if mask else to_rgba(upright)
    except OSError as exc:
        raise ValueError(f"读取图片失败 {path}：{exc}") from exc


class Frame(NamedTuple):
    source: dict
    rgba: Image.Image

    @property
    def crop(self):
        return self.source["crop"]

    def regions(self, grid):
        cols, rows = grid
        w, h = self.rgba.size
        if not (1 <= cols <= w and 1 <= rows <= h):
            raise ValueError(f"grid 应为正的 [列数,行数] 且不超过裁区 {w}×{h}")
        left, top = self.crop[:2]
        for row in range(rows):
            for col in range(cols):
                l, r = w * col // cols, w * (col + 1) // cols
                t, b = h * row // rows, h * (row + 1) // rows
                yield [left + l, top + t, left + r, top + b], (l, t, r, b)


def _frame(base, raw, index, crop):
    spec = {"file": raw} if isinstance(raw, str) else raw
    if not isinstance(spec, dict):
        raise ValueError(f"images[{index}] 应为文件名或含 file 的对象")
    path = _path(base, spec.get("file"), f"images[{index}].file")
    for key in ("id", "frame", "group"):
        if key != "id" and spec.get(key) is None:
            continue
        if key in spec and (type(spec[key]) not in (str, int) or not str(spec[key]).strip()):
            raise ValueError(f"images[{index}].{key} 应为非空字符串或整数")
    time = spec.get("time")
    if time is not None:
        _number(time, f"images[{index}].time")
    image = _read(path)
    size = list(image.size)
    area = spec.get("crop", crop)
    box = [0, 0, *size] if area is None else list(check_box(area, f"images[{index}].crop", size))
    source = dict(file=str(path), id=spec.get("id", f"{index + 1:02}"), time=time, size=size, crop=box)
    for key in ("frame", "group"):
        if spec.get(key) is not None:
            source[key] = spec[key]
    return Frame(source, image if box == [0, 0, *size] else image.crop(box))


class Outputs:
    """只在首次写文件时独占新目录。长序列和稠密向量逐行写出，不积累所有帧。"""

    def __init__(self, base, request):
        self.base = base
        self.target = _path(base, request["outDir"], "outDir") if "outDir" in request else None
        self.directory = None

    def path(self, name):
        if self.directory is None:
            if self.target is None:
                self.directory = Path(tempfile.mkdtemp(prefix="image-", dir=self.base))
            else:
                try:
                    self.target.mkdir(parents=True, exist_ok=False)
                except FileExistsError as exc:
                    raise FileExistsError(f"outDir 已存在，请换新目录：{self.target}") from exc
                self.directory = self.target
        return self.directory / name

    def png(self, index, kind, image):
        path = self.path(f"{index:03}-{kind}.png")
        with path.open("xb") as file:
            image.save(file, "PNG")
        return str(path)

    def rows(self, key, records, name, limit=256 * 1024, *, series=False):
        """主表和时间表独立计量，超过各自预算后逐行写入。"""
        with ExitStack() as files:
            table = _Table(self, files, name, limit)
            timeline = _Table(self, files, "series", limit) if series else None
            for record in records:
                table.append(record)
                if timeline:
                    for row in _series_rows(record):
                        timeline.append(row)
            result = table.finish(key)
            if timeline:
                result.update(timeline.finish("series"))
            return result


class _Table:
    def __init__(self, out, files, name, limit):
        self.out = out
        self.files = files
        self.name = name
        self.remaining = limit
        self.buffer = []
        self.file = None
        self.count = 0

    def append(self, row):
        if not self.count:
            self.first = row
        self.last = row
        self.count += 1
        line = json.dumps(row, ensure_ascii=False, allow_nan=False)
        if self.file is None:
            self.remaining -= len(line.encode("utf-8")) + 2
            if self.remaining >= 0:
                self.buffer.append(row)
                return
            path = self.out.path(self.name + ".json")
            self.file = self.files.enter_context(path.open("x", encoding="utf-8"))
            self.file.write("[")
            for item in self.buffer:
                json.dump(item, self.file, ensure_ascii=False, allow_nan=False)
                self.file.write(",\n")
            self.buffer.clear()
        else:
            self.file.write(",\n")
        self.file.write(line)

    def finish(self, key):
        if self.file is None:
            return {key: self.buffer}
        self.file.write("]\n")
        path = self.file.name
        summary = {key: path, key + "File": path, key + "Count": self.count}
        if key in ("items", "pairs"):
            summary["range"] = {"from": self.first.get("source") or self.first["from"],
                                "to": self.last.get("source") or self.last["to"]}
        return summary


def _stats(histogram):
    stats = ImageStat.Stat(histogram)
    low, high = stats.extrema[0]
    return dict(min=low, max=high, mean=stats.mean[0])


def _background(rgba, color):
    return Image.alpha_composite(Image.new("RGBA", rgba.size, color), rgba)


def _source_bounds(bounds, crop):
    return [v + crop[i % 2] for i, v in enumerate(bounds)] if bounds else None


def _luma(gray, metrics):
    hist = gray.histogram()
    values = dict(brightness=_stats(hist))
    if "exposure" in metrics:
        pixels = gray.width * gray.height
        values["exposure"] = dict(darkFraction=sum(hist[:6]) / pixels, brightFraction=sum(hist[250:]) / pixels)
    if "sharpness" in metrics:
        import cv2
        import numpy as np

        values["sharpness"] = float(cv2.Laplacian(np.asarray(gray), cv2.CV_32F).var())
    return values


def _measure(frame, points, color, grid, views, metrics, out, index):
    rgba = frame.rgba
    sampled = _background(rgba, color) if color else rgba
    gray = sampled.convert("L")
    alpha = rgba.getchannel("A")
    hist = alpha.histogram()
    overall = _luma(gray, metrics)
    values = []
    for point in points:
        xy = _point(point, frame.crop, "points")
        values.append(dict(x=point[0], y=point[1], rgba=list(sampled.getpixel(xy)), brightness=gray.getpixel(xy)))
    regions = [dict(box=box, **(overall if box == frame.crop else _luma(gray.crop(local), metrics)))
               for box, local in frame.regions(grid)]
    item = dict(source=frame.source, points=values, **overall, regions=regions,
                alpha=dict(**_stats(hist), transparent=hist[0], partial=sum(hist[1:-1]), opaque=hist[-1]))
    if "color" in metrics:
        counts = sampled.histogram()
        item["color"] = {name: [sum(counts[i:i + 16]) for i in range(start, start + 256, 16)]
                         for name, start in zip("rgb", (0, 256, 512))}
    if "alphaBounds" in metrics:
        item["alphaBounds"] = _source_bounds(alpha.getbbox(), frame.crop)
    if views:
        pictures = {"crop": rgba, "composite": sampled, "alpha": alpha}
        if "blackWhite" in views:
            sides = Image.new("RGB", (rgba.width * 2, rgba.height))
            sides.paste(_background(rgba, "black"))
            sides.paste(_background(rgba, "white"), (rgba.width, 0))
            pictures["blackWhite"] = sides
        item["views"] = {key: out.png(index, key, pictures[key]) for key in views}
    return item


def _delta_stats(delta, threshold, box, mask=None):
    hist = delta.histogram(mask)
    total = sum(hist)
    changed = delta.point([255 * (i > threshold) for i in range(256)])
    if mask is not None:
        changed = ImageChops.darker(changed, mask)
    return dict(totalPixels=total, changedPixels=sum(hist[threshold + 1:]),
                bbox=_source_bounds(changed.getbbox(), box),
                meanDelta=sum(i * n for i, n in enumerate(hist)) / total if total else None,
                maxDelta=next((i for i in range(255, -1, -1) if hist[i]), None))


def _thumbnail(frame):
    # 预乘 alpha，避免透明区隐藏的 RGB 干扰视觉候选。
    return frame.rgba.convert("RGBa").resize((32, 32), Image.Resampling.LANCZOS)


def _similarity(a, b):
    return 1 - max(ImageStat.Stat(ImageChops.difference(a, b)).rms) / 255


def _duplicates(request, frames, result):
    minimum = _number(request.get("minSimilarity", 0.95), "minSimilarity")
    if not 0 <= minimum <= 1:
        raise ValueError("minSimilarity 应在 0–1 之间")
    result["minSimilarity"] = minimum
    result["units"]["similarity"] = "0-1"
    previous = []
    for frame in frames:
        thumb = _thumbnail(frame)
        for source, other in previous:
            score = _similarity(other, thumb)
            if score >= minimum:
                yield {"from": source, "to": frame.source, "similarity": score}
        previous.append((frame.source, thumb))


def _compare(first, second, threshold, mask, grid, views, out, index):
    a, b = first.rgba, second.rgba
    delta = reduce(ImageChops.lighter, ImageChops.difference(a, b).split())
    overall = _delta_stats(delta, threshold, first.crop)
    regions = [dict(box=box, **(overall if box == first.crop else _delta_stats(delta.crop(local), threshold, box)))
               for box, local in first.regions(grid)]
    result = dict(overall, regions=regions)
    if mask is not None:
        if list(mask.size) != first.source["size"]:
            raise ValueError(f"mask 尺寸 {mask.size} 与原图 {first.source['size']} 不同")
        protected = mask.crop(first.crop).point([255] + [0] * 255)
        result["protected"] = _delta_stats(delta, threshold, first.crop, protected)
    if views:
        pictures = {"before": a, "after": b, "diff": delta}
        if "overlay" in views:
            pictures["overlay"] = Image.blend(a, b, 0.5)
        result["views"] = {key: out.png(index, key, pictures[key]) for key in views}
    return result


def _motion(dx, dy, magnitude, dt):
    speed = magnitude / dt if magnitude is not None and dt is not None and dt > 0 else None
    if speed is not None and not math.isfinite(speed):
        raise ValueError("time 间隔过小，无法计算有限的 speed")
    return dict(dx=dx, dy=dy, magnitude=magnitude, speed=speed)


def _flow(first, second, dt, grid, step, tracks, global_motion, out, index):
    import cv2
    import numpy as np

    a, b = (np.asarray(f.rgba.convert("L")) for f in (first, second))
    h, w = a.shape
    left, top = first.crop[:2]
    # 无纹理的零场不能证明静止；两端都要能在局部观察到二维纹理。
    if np.array_equal(a, b):
        field = np.zeros((h, w, 2), dtype=np.float32)
    else:
        field = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 3, 15, 3, 5, 1.2, 0)
    target = field.copy()
    target[:, :, 0] += np.arange(w)
    target[:, :, 1] += np.arange(h)[:, None]
    valid = cv2.cornerMinEigenVal(a, 15) > 1e-5
    valid &= cv2.remap(cv2.cornerMinEigenVal(b, 15), target, None, cv2.INTER_NEAREST) > 1e-5
    del target

    def sample(x, y):
        u, v = round(x) - left, round(y) - top
        if not (0 <= u < w and 0 <= v < h and valid[v, u]):
            return _motion(None, None, None, dt)
        dx, dy = map(float, field[v, u])
        return _motion(dx, dy, math.hypot(dx, dy), dt)

    # 跟踪点必须先用真实落点推进，否则去除平移后会在下一帧采错位置。
    for track in tracks:
        x, y = track[-1]["x"], track[-1]["y"]
        if x is not None:
            motion = sample(x, y)
            if motion["dx"] is None:
                x = y = None
            else:
                x += motion["dx"]
                y += motion["dy"]
        track.append(_track_point(second, x, y))

    result = {}
    if global_motion:
        count = int(valid.sum())
        shift = _motion(None, None, None, dt)
        if count:
            dx, dy = map(float, np.median(field[valid], axis=0, overwrite_input=True))
            shift = _motion(dx, dy, math.hypot(dx, dy), dt)
            if global_motion == "compensate":
                field -= (dx, dy)
        result["globalMotion"] = dict(validPixels=count, **shift)

    regions = []
    for box, (l, t, r, btm) in first.regions(grid):
        samples = field[t:btm, l:r][valid[t:btm, l:r]]
        dx = dy = magnitude = None
        if len(samples):
            dx, dy = map(float, np.median(samples, axis=0))
            magnitude = float(np.median(np.hypot(samples[:, 0], samples[:, 1])))
        regions.append(dict(box=box, validPixels=len(samples), **_motion(dx, dy, magnitude, dt)))

    interval = math.ceil(max(w, h) / 12) if step is None else step
    result.update(regions=regions, step=interval)
    if interval:
        vectors = (dict(x=x, y=y, **sample(x, y))
                   for y in range(top + min(interval, h) // 2, top + h, interval)
                   for x in range(left + min(interval, w) // 2, left + w, interval))
        result.update(out.rows("vectors", vectors, f"{index:03}-vectors", 64 * 1024))
    return result


def _track_point(frame, x, y):
    ref = {key: frame.source[key] for key in ("id", "time", "frame") if key in frame.source}
    return dict(**ref, x=x, y=y)


def _font(mark, base, text):
    size = _integer(mark.get("size", 18), "size", 1, 4096)
    if "font" in mark:
        return ImageFont.truetype(str(_path(base, mark["font"], "font")), size)
    if text.isascii():
        return ImageFont.load_default(size)
    for name in ("msyh.ttc", "PingFang.ttc", "NotoSansCJK-Regular.ttc"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    raise ValueError("请用 font 指定包含标注文字的字体文件")


def _mark(frame, mark, base):
    if not isinstance(mark, dict):
        raise ValueError("标记应为含 type 的对象")
    kind = mark.get("type")
    layer = Image.new("RGBA", frame.rgba.size)
    draw = ImageDraw.Draw(layer)
    color = _color(mark.get("color", "#ff4000"), "color")
    width = _integer(mark.get("width", 2), "width", 1, 4096)
    opacity = _number(mark.get("opacity", 0.35 if kind == "watermark" else 1), "opacity")
    if not 0 <= opacity <= 1:
        raise ValueError("opacity 应在 0–1 之间")
    if kind in ("line", "arrow"):
        x, y = _point(mark.get("from"), frame.crop, "from")
        u, v = _point(mark.get("to"), frame.crop, "to")
        draw.line((x, y, u, v), color, width)
        if kind == "arrow":
            distance = math.hypot(u - x, v - y)
            if not distance:
                raise ValueError("箭头 from 和 to 不能重合")
            factor = min(0.5, max(6, 4 * width) / distance)
            dx, dy = (u - x) * factor, (v - y) * factor
            draw.polygon([(u, v), (u - dx + dy / 2, v - dy - dx / 2),
                          (u - dx - dy / 2, v - dy + dx / 2)], color)
    elif kind in ("box", "layer"):
        size = frame.source["size"]
        default = [0, 0, *size] if kind == "layer" else None
        l, t, r, b = check_box(mark.get("box", default), "box", size)
        x, y = l - frame.crop[0], t - frame.crop[1]
        if kind == "box":
            outline_box(draw, (x, y, x + r - l, y + b - t), color, width)
        else:
            overlay = _read(_path(base, mark.get("file"), "layer.file"))
            layer.paste(overlay.resize((r - l, b - t), Image.Resampling.NEAREST), (x, y))
    elif kind in ("text", "watermark"):
        x, y = _point(mark.get("at"), frame.crop, "at")
        text = mark.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text 应为非空文字")
        font = _font(mark, base, text)
        l, t, _, _ = draw.textbbox((0, 0), text, font=font)
        draw.text((x - l, y - t), text, color, font=font)
    else:
        raise ValueError("type 应为 line、arrow、box、text、watermark 或 layer")
    if opacity != 1:
        layer.putalpha(layer.getchannel("A").point(lambda a: round(a * opacity)))
    return layer


def _annotate(frame, marks, scale, layer_only, out, index):
    w, h = frame.rgba.size
    size = [max(1, round(w * scale)), max(1, round(h * scale))]
    if size[0] * size[1] > Image.MAX_IMAGE_PIXELS:
        raise ValueError(f"缩放成品 {size} 过大，请减小 scale 或缩小裁区")
    image = Image.new("RGBA", (w, h)) if layer_only else frame.rgba.copy()
    for i, mark in enumerate(marks):
        try:
            image.alpha_composite(_mark(frame, mark, out.base))
        except (OSError, ValueError) as exc:
            raise ValueError(f"marks[{i}]：{exc}") from exc
    image = image.resize(size, Image.Resampling.NEAREST)
    path = out.png(index, "layer" if layer_only else "annotated", image)
    return dict(source=frame.source, file=path, size=size, scale=[size[0] / w, size[1] / h])


_OPTIONS = {
    "measure": {"points", "grid", "background", "views", "metrics"},
    "annotate": {"marks", "scale", "layerOnly"},
    "compare": {"threshold", "grid", "mask", "views", "perceptual"},
    "duplicates": {"minSimilarity"},
    "flow": {"step", "grid", "tracks", "globalMotion"},
}


def _choices(request, key, allowed):
    values = _list(request.get(key, []), key)
    if any(v not in allowed for v in values) or len(values) != len(set(values)):
        raise ValueError(f"{key} 应从 {allowed} 中选择，不得重复")
    return values


def _items(request, frames, out, result):
    if request["op"] == "annotate":
        marks = _list(request.get("marks"), "marks")
        scale = _number(request.get("scale", 1), "scale")
        layer_only = request.get("layerOnly", False)
        if not marks or scale <= 0 or not isinstance(layer_only, bool):
            raise ValueError("marks 不能为空，scale 应为正数，layerOnly 应为布尔值")
        for i, frame in enumerate(frames, 1):
            yield _annotate(frame, marks, scale, layer_only, out, i)
        return

    points = _list(request.get("points", []), "points")
    color = _color(request["background"], "background") if "background" in request else None
    views = _choices(request, "views", ("crop", "composite", "blackWhite", "alpha"))
    metrics = _choices(request, "metrics", ("sharpness", "exposure", "color", "alphaBounds"))
    if (color and color[3] != 255) or ("composite" in views and not color):
        raise ValueError("请用 background 指定不透明的合成底色")
    result["background"] = list(color) if color else None
    result["units"].update(brightness="0-255", rgba="0-255")
    if "sharpness" in metrics:
        result["units"]["sharpness"] = "gray²"
    if "exposure" in metrics:
        result["units"]["exposure"] = "0-1"
    if "color" in metrics:
        result["units"]["color"] = "pixels"
    for i, frame in enumerate(frames, 1):
        yield _measure(frame, points, color, result["grid"], views, metrics, out, i)


def _adjacent(frames):
    for first, second in pairwise(frames):
        a, b = first.source, second.source
        if a["size"] != b["size"] or first.crop != second.crop:
            raise ValueError(f"{a['id']} → {b['id']} 需要相同的原图尺寸和裁框 crop")
        dt = None
        if a["time"] is not None and b["time"] is not None:
            dt = _number(b["time"] - a["time"], f"{a['id']} → {b['id']} 的 time 差值")
        yield first, second, dt


def _comparisons(request, frames, out, result):
    threshold = _integer(request.get("threshold", 0), "threshold", 0, 255)
    views = _choices(request, "views", ("before", "after", "overlay", "diff"))
    perceptual = request.get("perceptual", False)
    if not isinstance(perceptual, bool):
        raise ValueError("perceptual 应为布尔值")
    mask = None
    if "mask" in request:
        path = _path(out.base, request["mask"], "mask")
        mask = _read(path, mask=True)
        result["mask"] = str(path)
    result["threshold"] = threshold
    result["units"]["delta"] = "0-255"
    previous = None
    if perceptual:
        result["units"]["similarity"] = "0-1"

    for i, (first, second, dt) in enumerate(_adjacent(frames), 1):
        data = _compare(first, second, threshold, mask, result["grid"], views, out, i)
        if perceptual:
            if previous is None:
                previous = _thumbnail(first)
            current = _thumbnail(second)
            data["similarity"] = _similarity(previous, current)
            previous = current
        yield {"from": first.source, "to": second.source, "dt": dt, **data}


def _flows(request, frames, out, result):
    step = _integer(request["step"], "step", 0, 2**31 - 1) if "step" in request else None
    seeds = _list(request.get("tracks", []), "tracks")
    global_motion = request.get("globalMotion")
    if "globalMotion" in request:
        if global_motion not in ("estimate", "compensate"):
            raise ValueError("globalMotion 应为 estimate 或 compensate")
        result["globalMotion"] = global_motion
    result["units"].update(displacement="px/pair", magnitude="px/pair", speed="px/s")

    tracks = []
    for i, (first, second, dt) in enumerate(_adjacent(frames), 1):
        if i == 1:
            for point in seeds:
                _point(point, first.crop, "tracks")
                tracks.append([_track_point(first, *point)])
        data = _flow(first, second, dt, result["grid"], step, tracks, global_motion, out, i)
        yield {"from": first.source, "to": second.source, "dt": dt, **data}
    if tracks:
        result.update(out.rows("tracks", tracks, "tracks"))


def _series_rows(record):
    """时间表只投影本次已算出的分区读数，整对指标在各区重复。"""
    start = record.get("source") or record["from"]
    common = dict(id=start["id"], time=start["time"])
    if "to" in record:
        end = record["to"]
        common.update(endId=end["id"], endTime=end["time"])
    if "globalMotion" in record:
        shift = record["globalMotion"]
        common.update(globalDx=shift["dx"], globalDy=shift["dy"], globalMagnitude=shift["magnitude"])
    if "similarity" in record:
        common["similarity"] = record["similarity"]

    for i, region in enumerate(record["regions"], 1):
        row = dict(common, region=i)
        if "brightness" in region:
            row["brightness"] = region["brightness"]["mean"]
            row.update(region.get("exposure", {}))
            if "sharpness" in region:
                row["sharpness"] = region["sharpness"]
        elif "magnitude" in region:
            row.update(magnitude=region["magnitude"], speed=region["speed"], dx=region["dx"], dy=region["dy"])
        else:
            row.update(meanDelta=region["meanDelta"], changedPixels=region["changedPixels"])
        yield row


def run(request: dict) -> dict:
    """返回可 JSON 序列化的数据；请求无效抛 ValueError，写文件失败抛 OSError。"""
    op = request.get("op")
    if not isinstance(op, str) or op not in _OPTIONS:
        raise ValueError(f"op 应为 {'、'.join(_OPTIONS)}")
    unknown = request.keys() - {"op", "baseDir", "images", "upstreamReceiptFile", "crop", "outDir"} - _OPTIONS[op]
    if unknown:
        raise ValueError(f"{op} 未知参数：{', '.join(sorted(unknown))}")
    if not isinstance(request.get("baseDir"), str) or not Path(request["baseDir"]).is_absolute():
        raise ValueError("baseDir 必须是绝对目录")
    base = Path(request["baseDir"]).resolve()
    if not base.is_dir():
        raise ValueError(f"baseDir 目录不存在：{base}")
    images = _list(request.get("images"), "images")
    paired = op in ("flow", "compare", "duplicates")
    minimum = 2 if paired else 1
    if len(images) < minimum:
        raise ValueError(f"{op} 的 images 至少需要 {minimum} 张有序图片")
    frames = (_frame(base, raw, i, request.get("crop")) for i, raw in enumerate(images))
    result = dict(op=op, units=dict(position="px", time="s"),
                  coordinates=dict(reference="exif-transposed", origin="top-left", x="right", y="down",
                                   box="[left,top,right,bottom)"))
    if "upstreamReceiptFile" in request:
        result["upstreamReceiptFile"] = request["upstreamReceiptFile"]
    if op in ("measure", "compare", "flow"):
        result["grid"] = _xy(request.get("grid", [1, 1]), "grid")
    out = Outputs(base, request)
    key = "pairs" if paired else "items"
    if op == "duplicates":
        rows = _duplicates(request, frames, result)
    elif op == "compare":
        rows = _comparisons(request, frames, out, result)
    elif op == "flow":
        rows = _flows(request, frames, out, result)
    else:
        rows = _items(request, frames, out, result)
    series = "grid" in result and len(images) > 1 and any(
        isinstance(image, dict) and image.get("time") is not None for image in images
    )
    try:
        result.update(out.rows(key, rows, key, series=series))
    except (OSError, ValueError) as exc:
        if out.directory is not None:
            raise ValueError(f"{op} 未完成，部分输出在 {out.directory}：{exc}") from exc
        raise
    if out.directory is not None:
        result["outDir"] = str(out.directory)
    return result
