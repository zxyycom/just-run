"""拼版与从几何回执返回原件。"""

from collections import deque
from io import BytesIO
import json
from math import ceil, isfinite
from pathlib import Path
import re
import tempfile

from layout import Panel, fits, paginate, project_box, resize_page, split_page


PRESET_FILE = Path(__file__).with_name("presets.json")
LIMITS = {"max_width", "max_height", "max_edge", "max_pixels", "max_bytes"}
FORMATS = {"webp": "WEBP", "png": "PNG", "jpeg": "JPEG"}
SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".avif"}


def fields(obj, allowed, where):
    if not isinstance(obj, dict):
        raise ValueError(f"{where} 必须是对象")
    for key in obj:
        if key not in allowed:
            raise ValueError(f"{where} 未知字段 {key}")


def integer(n, name, minimum=1):
    if type(n) is not int or n < minimum:
        raise ValueError(f"{name} 必须是 ≥ {minimum} 的整数")
    return n


def scale(n, name):
    if type(n) not in (int, float) or not isfinite(n) or n < 0:
        raise ValueError(f"{name} 必须是非负数")
    return n


def merge_output(output, patch):
    """硬上限只收紧；规格取交集并保持本层顺序，其他字段后者优先。"""
    fields(patch, LIMITS | {"format", "quality", "sizes", "edge", "soft_bytes"}, "output")
    for key, value in patch.items():
        if key in LIMITS:
            integer(value, f"output.{key}")
            value = min(value, output.get(key, value))
        elif key == "sizes":
            if not isinstance(value, list) or not all(
                isinstance(size, list) and len(size) == 2 and all(type(n) is int and n > 0 for n in size)
                for size in value
            ):
                raise ValueError("output.sizes 需要 [[宽,高],...]")
            sizes = dict.fromkeys(map(tuple, value))
            if key in output:
                allowed = set(map(tuple, output[key]))
                sizes = [size for size in sizes if size in allowed]
            value = [list(size) for size in sizes]
        output[key] = value


def options_for(request, quality=None):
    config = json.loads(PRESET_FILE.read_text(encoding="utf-8"))
    builtins = config["presets"]
    default = config["default_preset"]
    defaults = config["defaults"]
    custom = request.get("presets", {})
    if not isinstance(custom, dict) or custom.keys() & builtins.keys():
        raise ValueError("presets 需为对象且不能重定义内置预设")
    if any(not isinstance(k, str) or not k.strip() or not isinstance(v, dict) for k, v in custom.items()):
        raise ValueError("presets 需要非空字符串名称和对应的预设对象")
    available = {**builtins, **custom}
    names = request.get("preset", default)
    if isinstance(names, str):
        names = [names]
    if not isinstance(names, list) or not all(isinstance(n, str) and n in available for n in names):
        raise ValueError(f"未知 preset {names}；可选 {', '.join(available)}")

    params = {k: v for k, v in request.items()
              if k not in ("images", "upstreamReceiptFile", "baseDir", "outDir", "op", "preset", "presets")}
    allowed = defaults.keys() | builtins[default].keys() | {"columns", "crop"}
    options, output, label = {}, {}, {}
    layers = [defaults]
    if quality is not None:
        layers.append({"output": {"quality": quality}})
    layers.extend([builtins[default], *(available[n] for n in names), params])
    for patch in layers:
        fields(patch, allowed, "board")
        options.update(patch)
        if "label" in patch:
            fields(patch["label"], defaults["label"], "label")
            label.update(patch["label"])
        if "output" in patch:
            merge_output(output, patch["output"])
    # 文件只展开一次；仅当预设和请求均未覆盖设置层时才向宿主取值。
    if callable(output["quality"]):
        value = output["quality"]()
        output["quality"] = defaults["output"]["quality"] if value is None else value
    options.update(output=output, label=label)
    for k in ("columns", "per_page", "tile"):
        integer(options.get(k, 1), k)
    for k in ("margin", "gap", "min_image_edge", "target_edge"):
        integer(options[k], k, 0)
    for k in ("min_scale", "target_scale"):
        scale(options[k], k)
    for k in ("quality", "edge", "soft_bytes"):
        integer(output.get(k, 1), f"output.{k}")
    if not isinstance(output["format"], str) or output["format"] not in FORMATS or output["quality"] > 100:
        raise ValueError("output.format 选 webp/png/jpeg；quality 范围 1..100")
    if "sizes" in output:
        sizes = [size for size in output["sizes"] if fits(size, output)]
        if not sizes:
            raise ValueError(f"output.sizes 交集为空或与上限冲突，请调整规格或上限：{output}")
        output["sizes"] = sizes
    elif not output.keys() & {"edge", "max_width", "max_height", "max_edge", "max_pixels"}:
        output["edge"] = config["fallback_edge"]
    if options["cost"] not in ("pages", "tiles") or type(options["upscale"]) is not bool:
        raise ValueError("cost 选 pages/tiles；upscale 需要布尔值")
    if options["context"] not in ("none", "shared", "each"):
        raise ValueError("context 选 none/shared/each")
    if isinstance(options["layout"], list):
        if "columns" in options:
            raise ValueError("layout 矩阵不能另设 columns")
    elif options["layout"] == "justified":
        if "columns" in options:
            raise ValueError("layout: justified 自动换行，不能另设 columns")
    elif options["layout"] not in ("auto", "grid"):
        raise ValueError("layout 选 auto/grid/justified 或矩阵")
    if (label["content"] not in ("auto", "none", "id", "time", "name")
            or label["position"] not in ("inside", "outside") or label["small"] not in ("omit", "outside")):
        raise ValueError("label.content 选 auto/none/id/time/name，position 选 inside/outside，small 选 omit/outside")
    return names, options


def check_box(box, name, size=None):
    if not isinstance(box, (list, tuple)) or len(box) != 4 or not all(type(n) is int for n in box):
        raise ValueError(f"{name} 需要四个整数 [左,上,右,下)")
    l, t, r, b = box
    if l >= r or t >= b or (size and (l < 0 or t < 0 or r > size[0] or b > size[1])):
        raise ValueError(f"{name} {box} 为空或越出原图 {size}")
    return tuple(box)


def directory_files(directory):
    def natural(path):
        return [int(s) if s.isdecimal() else s for s in re.split(r"(\d+)", path.name.casefold())]

    files = sorted((p for p in directory.iterdir() if p.is_file() and p.suffix.lower() in SUFFIXES),
                   key=lambda p: (natural(p), p.name))
    return [str(p) for p in files]


def expand(images, base, options):
    from PIL import Image

    if not isinstance(images, list) or not images:
        raise ValueError("images 需要非空图片列表或含图片的目录")
    result, groups = {}, set()
    prev = None
    for i, raw in enumerate(images, 1):
        source = {"file": raw} if isinstance(raw, str) else raw
        fields(source, {"id", "file", "crop", "size", "time", "frame", "name", "group", "point",
                        "min_scale", "min_image_edge"}, f"images[{i-1}]")
        key = source.get("id", f"{i:02d}")
        if type(key) not in (int, str) or not str(key).strip() or str(key) in result:
            raise ValueError(f"图号 {key} 为空、无效或重复")
        key = str(key)
        group = source.get("group")
        if group is not None and not isinstance(group, str):
            raise ValueError(f"{key} group 需为字符串")
        if group and group != prev and group in groups:
            raise ValueError(f"{key} 同组 {group} 必须连续")
        groups.add(group)
        prev = group
        if not isinstance(source.get("file"), str) or not source["file"].strip():
            raise ValueError(f"{key} 缺少 file 路径")
        path = (base / source["file"]).resolve()
        try:
            with Image.open(path) as im:
                size = im.size[::-1] if im.getexif().get(274) in (5, 6, 7, 8) else im.size
        except OSError as exc:
            raise ValueError(f"{key} 读取图片失败：{exc}") from exc
        crop = check_box(source.get("crop", options.get("crop", (0, 0, *size))), f"{key} crop", size)
        if "time" in source and (type(source["time"]) not in (int, float) or not isfinite(source["time"])):
            raise ValueError(f"{key} time 必须是秒数")
        result[key] = dict(source, file=str(path), id=key, size=size, crop=crop)
    if options["context"] == "shared" and len({(s["size"], s["crop"]) for s in result.values()}) != 1:
        raise ValueError("context: shared 需要相同原图尺寸和同一裁框；不同裁框请用 each")
    return result


def label_font():
    from PIL import ImageFont

    for name in ("msyh.ttc", "NotoSansCJK-Regular.ttc", "DejaVuSans.ttf", "Arial.ttf"):
        try:
            return ImageFont.truetype(name, 16)
        except OSError:
            pass
    return ImageFont.load_default(size=16)


def label_text(source, content):
    if content == "none":
        return ""
    value = source.get(content)
    if value is None or not str(value).strip():
        raise ValueError(f"{source['id']} 缺少标签字段 {content}")
    if content == "time":
        seconds, ms = divmod(round(abs(value) * 1000), 1000)
        minutes, sec = divmod(seconds, 60)
        hours, minute = divmod(minutes, 60)
        return f"{'-' if value < 0 else ''}{hours:02}:{minute:02}:{sec:02}.{ms:03}"
    return str(value)


def panel_for(source, options, font):
    crop, size = source["crop"], source["size"]
    w, h = crop[2] - crop[0], crop[3] - crop[1]
    edge = integer(source.get("min_image_edge", options["min_image_edge"]), "min_image_edge", 0)
    ratio = scale(source.get("min_scale", options["min_scale"]), "min_scale")
    minimum = tuple(max(1, edge, ceil(length * ratio)) for length in (w, h))
    target = tuple(max(low, min(length, max(options["target_edge"], ceil(length * options["target_scale"]))))
                   for low, length in zip(minimum, (w, h)))
    text = label_text(source, options["label"]["content"])
    if not text:
        badge = (0, 0)
    else:
        x, y, r, b = font.getbbox(text)
        badge = (r - x + 10, b - y + 8)
    detail = options["context"] == "each" and crop != (0, 0, *size)
    return Panel(source["id"], size, crop, minimum, target, text, badge, "detail" if detail else "image")


def original(source):
    from PIL import Image, ImageOps

    with Image.open(source["file"]) as im:
        image = ImageOps.exif_transpose(im)
    if tuple(source["size"]) != image.size:
        raise ValueError(f"{source['id']} 原图尺寸已变，请重新拼版")
    return image


def to_rgba(image):
    # Pillow 直接将 16 位灰度转 RGBA 会把所有大于 255 的值截成白色。
    # 拼版和测量统一按完整量程四舍五入到 8 位，revisit 仍保存原位深。
    if image.mode.startswith("I;16"):
        image = image.convert("I").point(lambda value: value / 257 + 0.5)
    return image.convert("RGBA")


def outline_box(draw, box, color, width):
    # 仅 Pillow 的 rectangle 右下闭合；极窄框直接填满，避免描边越出裁区。
    left, top, right, bottom = box
    pixels = (left, top, right - 1, bottom - 1)
    if min(right - left, bottom - top) <= 2 * width:
        draw.rectangle(pixels, fill=color)
    else:
        draw.rectangle(pixels, outline=color, width=width)


def render(page, sources, font):
    from PIL import Image, ImageDraw

    if Image.MAX_IMAGE_PIXELS and page["pixels"] > Image.MAX_IMAGE_PIXELS:
        raise ValueError(f"画布超过 Pillow 安全像素数 {Image.MAX_IMAGE_PIXELS}，请调小尺寸或分页")
    canvas = Image.new("RGB", (page["width"], page["height"]), "#242424")
    draw = ImageDraw.Draw(canvas, "RGBA")
    for entry in page["items"]:
        x, y, r, b = entry["rect"]
        image = to_rgba(original(sources[entry["id"]]).crop(entry["crop"]))
        if image.size != (r - x, b - y):
            image = image.resize((r - x, b - y), Image.Resampling.LANCZOS)
        canvas.paste(image, (x, y), image)
        if "markRect" in entry:
            outline_box(draw, entry["markRect"], "#ff2828", 2)
        label = entry["label"]
        if "text" in label:
            l, t, right, bottom = label["rect"]
            draw.rectangle((l, t, right - 1, bottom - 1), fill=(0, 0, 0, 156))
            dx, dy, _, _ = font.getbbox(label["text"])
            draw.text((l + 5 - dx, t + 4 - dy), label["text"], font=font, fill="white")
    return canvas


def encode(batch, page, sources, font, options, attempts):
    output = options["output"]
    fmt = output["format"]
    quality = output["quality"]
    hard = output.get("max_bytes", float("inf"))
    goal = min(hard, output.get("soft_bytes", hard))
    canvas = render(page, sources, font)
    saved = None
    for attempt in range(3):
        data = BytesIO()
        args = {} if fmt == "png" else {"quality": quality}
        canvas.save(data, format=FORMATS[fmt], **args)
        encoded = data.getvalue()
        actual = dict(format=fmt, bytes=len(encoded), **args)
        attempts.append(dict(width=page["width"], height=page["height"], **actual))
        if len(encoded) <= hard and (not saved or len(encoded) < saved[0]["bytes"]):
            saved = {**page, **actual}, encoded
        if len(encoded) <= goal or attempt == 2:
            break
        reduce_quality = fmt != "png" and quality > 1
        if reduce_quality:
            quality = max(1, quality - 5)
        if not reduce_quality or attempt == 1:
            smaller = resize_page(batch, page, options)
            if smaller:
                page = smaller
                canvas = render(page, sources, font)
            elif not reduce_quality:
                break
    return saved


def guide_for(page, number, matrix):
    ids = [it["id"] for it in page["items"] if it["role"] != "context"]
    rows, cols = page["rows"], page["columns"]
    if matrix == "justified":
        if page["items"][-1]["role"] == "context":
            ids.append(ids[0] + "概览")
        lines, start = [], 0
        for count in page["rowCounts"]:
            lines.append(" ".join(ids[start:start + count]))
            start += count
        return f"第 {number} 页，{rows} 行，逐行向右：" + " / ".join(lines)
    prefix = f"第 {number} 页，{rows} 行 {cols} 列"
    if isinstance(matrix, list):
        slots = dict(enumerate(ids, 1))
        if page["items"][-1]["role"] == "context":
            slots[max(map(max, matrix))] = ids[0] + "概览"
        cells = [[slots.get(n, "·") for n in row] for row in matrix]
        return f"{prefix}：" + " / ".join(" ".join(row) for row in cells)
    if len(ids) == rows * cols and all(k.isdecimal() and int(k) == int(ids[0]) + i for i, k in enumerate(ids)):
        return f"{prefix}，从 {ids[0]} 起逐行向右"
    suffix = f"；末格为 {ids[0]} 概览" if page["items"][-1]["role"] == "context" else ""
    return f"{prefix}，逐行向右：" + " ".join(ids) + suffix


def new_dir(request):
    if "outDir" not in request:
        return Path(tempfile.mkdtemp(prefix="image-", dir=request["baseDir"]))
    if not isinstance(request["outDir"], str) or not request["outDir"].strip():
        raise ValueError("outDir 必须为非空路径")
    target = (Path(request["baseDir"]) / request["outDir"]).resolve()
    try:
        target.mkdir(parents=True)
    except FileExistsError as exc:
        raise ValueError(f"outDir 已存在，须换新目录：{target}") from exc
    return target


def save_receipt(path, record):
    with path.open("x", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2, allow_nan=False)


def board(request, quality=None):
    names, options = options_for(request, quality)
    sources = expand(request.get("images"), Path(request["baseDir"]), options)
    if options["label"]["content"] == "auto":
        options["label"]["content"] = "id" if len(sources) > 1 else "none"
    font = label_font()
    panels = [panel_for(s, options, font) for s in sources.values()]
    pending = deque(paginate(panels, [s.get("group") for s in sources.values()], options))
    folder = new_dir(request)
    receipt = folder / "receipt.json"
    pages, warnings = [], []
    record = dict(op="board", preset=names, effective=options, images=list(sources.values()),
                  pages=pages, warnings=warnings, status="saved")
    if "upstreamReceiptFile" in request:
        record["upstreamReceiptFile"] = request["upstreamReceiptFile"]
    try:
        while pending:
            batch, plan = pending.popleft()
            number = len(pages) + 1
            attempts = []
            saved = encode(batch, plan, sources, font, options, attempts)
            if saved is None:
                groups = [sources[p.id].get("group") for p in batch]
                parts = split_page(batch, groups, plan, options)
                if not parts:
                    unit = f"组 {groups[0]} " if groups[0] else "单图 "
                    hard = options["output"]["max_bytes"]
                    raise ValueError(f"{unit}{[p.id for p in batch]} 不可再拆，{len(attempts)} 次编码未达 "
                                     f"max_bytes={hard}，最小 {min(a['bytes'] for a in attempts)} 字节；"
                                     "可调整尺寸、质量或上限")
                record.setdefault("repaginations", []).append(dict(
                    page=number, ids=[p.id for p in batch], splitAfter=parts[0][0][-1].id, attempts=attempts))
                pending.extendleft(reversed(parts))
                continue
            page, data = saved
            file = folder / f"board-{number:02d}.{page['format']}"
            with file.open("xb") as f:
                f.write(data)
            page.update(page=number, file=str(file), attempts=attempts, guide=guide_for(page, number, options["layout"]))
            pages.append(page)
            if page["bytes"] > options["output"].get("soft_bytes", page["bytes"]):
                warnings.append(f"第 {number} 页超过 soft_bytes 建议，已满足硬限制")
            if "edge" in options["output"] and max(page["width"], page["height"]) > options["output"]["edge"]:
                warnings.append(f"第 {number} 页超过建议长边，保留硬底线")
            for p, entry in zip(batch, (it for it in page["items"] if it["role"] != "context")):
                l, t, r, b = entry["rect"]
                if r - l < p.target[0] or b - t < p.target[1]:
                    warnings.append(f"{p.id} 未达推荐尺度，保留硬底线")
    except Exception as exc:
        record.update(status="partial" if pages else "failed", error=str(exc), failedPage=number,
                      failedIds=[p.id for p in batch], attempts=attempts)
        save_receipt(receipt, record)
        raise ValueError(f"第 {number} 页失败：{exc}；已保存 {len(pages)} 页，回执 {receipt}") from exc
    save_receipt(receipt, record)
    return dict(status="saved", images=[p["file"] for p in pages], count=len(sources), pages=len(pages),
                outDir=str(folder), receiptFile=str(receipt), guides=[p["guide"] for p in pages], warnings=warnings)


def locate(request, base):
    fields(request, {"op", "baseDir", "outDir", "receiptFile", "ids", "page", "point", "box", "crop", "full"},
           "定位")
    if not isinstance(request.get("receiptFile"), str) or not request["receiptFile"].strip():
        raise ValueError("请提供拼版 receiptFile")
    path = (base / request["receiptFile"]).resolve()
    record = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(record, dict) or record.get("op") != "board":
        raise ValueError(f"{path} 不是 board 回执")
    sources = {s["id"]: s for s in record["images"]}
    images, hits = [], []
    if sum(key in request for key in ("ids", "point", "box")) != 1:
        raise ValueError("请指定 ids、point、box 三者之一")
    if "ids" in request:
        ids = request["ids"]
        if not isinstance(ids, list) or not ids or "page" in request:
            raise ValueError("ids 需要非空图号列表，不搭配 page")
        for key in ids:
            if str(key) not in sources:
                raise ValueError(f"回执中没有图号 {key}")
            hits.append(dict(id=str(key), crop=sources[str(key)]["crop"]))
    else:
        number = integer(request.get("page", 1), "page")
        if number > len(record["pages"]):
            raise ValueError(f"回执中没有第 {number} 页")
        if "point" in request:
            point = request["point"]
            if not isinstance(point, list) or len(point) != 2 or not all(type(n) is int for n in point):
                raise ValueError("point 需要整数像素 [x,y]")
            x, y = point
            box = (x, y, x + 1, y + 1)
        else:
            box = check_box(request["box"], "box")
        for entry in record["pages"][number - 1]["items"]:
            region = project_box(box, entry["rect"], entry["crop"])
            if region:
                hit = dict(id=entry["id"], page=number, role=entry["role"], crop=region)
                if "point" in request:
                    hit.update(point=region[:2], crop=entry["crop"])
                hits.append(hit)
    if type(request.get("full", False)) is not bool or (request.get("full") and "crop" in request):
        raise ValueError("full 需要布尔值，true 与 crop 互斥")
    for hit in hits:
        src = sources[hit["id"]]
        crop = (0, 0, *src["size"]) if request.get("full") else request.get("crop", hit["crop"])
        item = {k: src[k] for k in ("file", "id", "time", "frame", "group", "point") if k in src}
        images.append(dict(item, crop=list(check_box(crop, f"{hit['id']} crop", src["size"]))))
    return dict(receiptFile=str(path), hits=hits, images=images)


def revisit(request, selected):
    from PIL import Image, ImageOps

    if not selected["images"]:
        raise ValueError("未命中原图，未建目录")
    folder = new_dir(request)
    receipt = folder / "receipt.json"
    files = []
    record = dict(status="saved", op="revisit", selection=selected, images=files)
    try:
        for i, source in enumerate(selected["images"], 1):
            file = folder / f"crop-{i:03d}.png"
            with Image.open(source["file"]) as im:
                piece = ImageOps.exif_transpose(im)
                check_box(source["crop"], "crop", piece.size)
                piece = piece.crop(source["crop"])
                if piece.mode not in ("RGB", "RGBA", "L", "LA", "I;16"):
                    piece = piece.convert("RGBA")
                with file.open("xb") as f:
                    piece.save(f, format="PNG")
            files.append(str(file))
    except Exception as exc:
        record.update(status="partial" if files else "failed", error=str(exc))
        save_receipt(receipt, record)
        raise ValueError(f"{source['id']} 复看失败：{exc}；回执 {receipt}") from exc
    save_receipt(receipt, record)
    return dict(status="saved", images=files, outDir=str(folder), receiptFile=str(receipt))


def run(request, quality=None):
    if request["op"] == "board":
        return board(request, quality)
    selected = locate(request, Path(request["baseDir"]))
    if request["op"] == "locate":
        return selected
    if request["op"] == "revisit":
        return revisit(request, selected)
    raise ValueError("op 应为 board、locate 或 revisit")
