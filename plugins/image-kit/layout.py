"""只按生效参数试排，不读文件。所有矩形均为左上闭、右下开。"""

from bisect import bisect_left
from dataclasses import dataclass
from math import ceil, floor, sqrt


@dataclass(frozen=True)
class Panel:
    id: str
    size: tuple
    crop: tuple
    minimum: tuple
    target: tuple
    text: str
    badge: tuple
    role: str = "image"

    @property
    def width(self):
        return self.crop[2] - self.crop[0]

    @property
    def height(self):
        return self.crop[3] - self.crop[1]


def matrix_cells(matrix, count):
    if not matrix or not all(isinstance(row, list) and row and len(row) == len(matrix[0])
                             for row in matrix):
        raise ValueError("layout 矩阵各行必须非空且等长")
    positions = {}
    for y, row in enumerate(matrix):
        for x, n in enumerate(row):
            if type(n) is not int or not 1 <= n <= count:
                raise ValueError(f"layout 引用 {n} 超出页内位置 1..{count}")
            positions.setdefault(n, []).append((x, y))
    cells = []
    for n in range(1, len(positions) + 1):
        if n not in positions:
            raise ValueError(f"layout 缺少位置 {n}")
        points = positions[n]
        xs, ys = zip(*points)
        w, h = max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
        if w * h != len(points):
            raise ValueError(f"layout 位置 {n} 必须占满矩形")
        cells.append((min(xs), min(ys), w, h))
    return len(matrix[0]), len(matrix), cells


def fits(size, output):
    w, h = size
    return (0 < w <= output.get("max_width", w) and 0 < h <= output.get("max_height", h)
            and max(w, h) <= output.get("max_edge", max(w, h))
            and w * h <= output.get("max_pixels", w * h))


def canvas_sizes(panels, grid, options):
    output = options["output"]
    if "sizes" in output:
        return [tuple(s) for s in output["sizes"]]
    cols, rows, cells = grid
    gap, margin = options["gap"], options["margin"]
    extra_w = gap * (cols - 1) + 2 * margin
    extra_h = gap * (rows - 1) + 2 * margin
    edge = min(output.get(key, float("inf")) for key in ("max_edge", "edge", "max_pixels"))
    w = min(output.get("max_width", edge), edge)
    h = min(output.get("max_height", edge), edge)
    pixels = output.get("max_pixels", w * h)
    ratios = set()
    native_w = native_h = 0
    for p, (_, _, cw, ch) in zip(panels, cells):
        lanes = 2 if p.role == "detail" else 1
        outside = p.text and (options["label"]["position"] == "outside" or options["label"]["small"] == "outside")
        native_w = max(native_w, ceil(max(p.width * lanes, p.badge[0]) / cw))
        native_h = max(native_h, ceil((p.height + p.badge[1]) / ch))
        ratio = p.width * lanes * ch * cols / (p.height * cw * rows)
        ratios.add((ratio, 0))
        if outside:
            ratios.add((ratio, ceil(p.badge[1] * rows / ch)))
    if not options["upscale"] and not any(p.role == "detail" for p in panels):
        w, h = min(w, native_w * cols + extra_w), min(h, native_h * rows + extra_h)
    if w == h == float("inf"):
        w, h = native_w * cols + extra_w, native_h * rows + extra_h
    if w == float("inf"):
        w = max(h, native_w * cols + extra_w)
    if h == float("inf"):
        h = max(w, native_h * rows + extra_h)
    if w <= extra_w or h <= extra_h:
        return []
    ratios.add(((w - extra_w) / (h - extra_h), 0))
    sizes = set()
    for ratio, labels in ratios:
        # 以可用区比例求边界；外置文字不随图缩放，连同边距计入成品预算。
        overhead = extra_h + labels
        height = min(h - overhead, (w - extra_w) / ratio)
        if height <= 0 or extra_w * overhead >= pixels:
            continue
        if (height * ratio + extra_w) * (height + overhead) > pixels:
            b = extra_w + ratio * overhead
            height = (sqrt(b * b + 4 * ratio * (pixels - extra_w * overhead)) - b) / (2 * ratio)
        size = floor(height * ratio + 1e-8) + extra_w, floor(height + 1e-8) + overhead
        if fits(size, output):
            sizes.add(size)
    return sorted(sizes)


def contain(w, h, width, height, upscale):
    factor = min(width / w, height / h, float("inf") if upscale else 1)
    return max(1, round(w * factor)), max(1, round(h * factor))


def item(panel, x, y, w, h, label):
    return dict(id=panel.id, role=panel.role, crop=panel.crop, rect=(x, y, x + w, y + h),
                scale=(w / panel.width, h / panel.height), label=label)


def arrange(panels, grid, size, options, strict):
    cols, rows, cells = grid
    gap, margin = options["gap"], options["margin"]
    width, height = size
    unit_w = (width - 2 * margin + gap) // cols
    unit_h = (height - 2 * margin + gap) // rows
    if min(unit_w, unit_h) <= gap:
        return None
    items, area = [], 0
    for p, (col, row, cw, ch) in zip(panels, cells):
        x, y = margin + col * unit_w, margin + row * unit_h
        w, h = unit_w * cw - gap, unit_h * ch - gap
        if isinstance(options["layout"], list):
            # 跨格矩形按分区边界取整，不能在每行各损失一个像素。
            span_w, span_h = width - 2 * margin + gap, height - 2 * margin + gap
            x = margin + col * span_w // cols
            y = margin + row * span_h // rows
            w = margin + (col + cw) * span_w // cols - gap - x
            h = margin + (row + ch) * span_h // rows - gap - y
        cell_left = x
        lane = (w - gap) // 2 if p.role == "detail" else w
        if lane <= 0:
            return None
        iw, ih = contain(p.width, p.height, lane, h, options["upscale"])
        bw, bh = p.badge
        pos = options["label"]["position"] if p.text else "none"
        if pos == "inside" and (bw > iw or bh > ih or min(iw, ih) < 96 or bw * bh * 10 > iw * ih):
            pos = options["label"]["small"]
        if pos == "outside":
            if h <= bh or w < bw:
                return None
            h -= bh
            iw, ih = contain(p.width, p.height, lane, h, options["upscale"])
        low_w, low_h = p.target if strict else p.minimum
        if iw < low_w or ih < low_h:
            return None
        if p.role == "detail":
            # 概览与局部共用原号；只用局部判定底线和比较有效面积。
            ow, oh = contain(*p.size, lane, h, False)
            ctx = Panel(p.id, p.size, (0, 0, *p.size), (), (), "", (), "context")
            preview = item(ctx, x + (lane - ow) // 2, y + (h - oh) // 2, ow, oh, {"position": "none"})
            preview["mark"] = p.crop
            items.append(preview)
            x += w - lane
        left, top = x + (lane - iw) // 2, y + (h - ih) // 2
        label = {"position": pos}
        if pos in ("inside", "outside"):
            lx, ly = (left, top) if pos == "inside" else (cell_left, y + h)
            label.update(text=p.text, rect=(lx, ly, lx + bw, ly + bh))
        entry = item(p, left, top, iw, ih, label)
        if p.role == "context":
            entry["mark"] = panels[0].crop
        else:
            area += iw * ih
        items.append(entry)
    return dict(width=width, height=height, pixels=width * height, columns=cols, rows=rows,
                area=area, items=items)


def page_panels(batch, options):
    if options["context"] == "shared":
        p = batch[0]
        return [*batch, Panel(p.id, p.size, (0, 0, *p.size), (1, 1), (1, 1),
                              p.text, p.badge, "context")]
    return batch


def resize_page(batch, page, options):
    """字节重试保留原版格位，禁止通过换布局或缩小固定规格绕过约束。"""
    if "sizes" in options["output"]:
        return None
    panels = page_panels(batch, options)
    cols, rows = page["columns"], page["rows"]
    if isinstance(options["layout"], list):
        grid = matrix_cells(options["layout"], cols * rows)
    else:
        grid = cols, rows, [(n % cols, n // cols, 1, 1) for n in range(len(panels))]
    size = int(page["width"] * 0.94), int(page["height"] * 0.94)
    smaller = arrange(panels, grid, size, options, False)
    if smaller and options["cost"] == "tiles":
        smaller["tiles"] = ceil(size[0] / options["tile"]) * ceil(size[1] / options["tile"])
    return smaller


def best_page(batch, options, matrix=None, slots=0, strict=True):
    panels = page_panels(batch, options)
    count = max(slots, len(panels))
    cols = options.get("columns")
    choices = [cols] if cols else range(1, count + 1)
    if matrix:
        choices = [matrix[0]]
    best = None
    for c in choices:
        grid = matrix or (c, ceil(count / c), [(n % c, n // c, 1, 1) for n in range(len(panels))])
        for size in canvas_sizes(panels, grid, options):
            page = arrange(panels, grid, size, options, strict)
            if not page:
                continue
            # 固定矩阵保主次并优先填满分区；自动等格优先最大化有效画面。
            fill = page["area"] / page["pixels"] if matrix else 0
            score = (fill, page["area"], -page["pixels"], -abs(page["width"] - page["height"]), c)
            if not best or score > best[0]:
                best = score, page, grid
    if not best and not strict and "edge" in options["output"]:
        output = {k: v for k, v in options["output"].items() if k != "edge"}
        return best_page(batch, dict(options, output=output), matrix, slots, strict=False)
    if not best:
        return None
    _, page, grid = best
    if options["cost"] == "tiles":
        tile = options["tile"]
        def price(p):
            return ceil(p["width"] / tile) * ceil(p["height"] / tile), -p["area"]

        if "sizes" not in options["output"]:
            # 最多略缩 1/16，只试图块边界；同档保留较大的有效画面。
            w, h = page["width"], page["height"]
            for length in (w, h):
                for edge in range((length - 1) // tile * tile, ceil(length * 15 / 16) - 1, -tile):
                    size = w * edge // length, h * edge // length
                    alt = arrange(panels, grid, size, options, strict)
                    if alt and price(alt) < price(page):
                        page = alt
        page["tiles"] = price(page)[0]
    return page


def paginate(panels, groups, options):
    """先整组试排。等格页尽量均分，末页保留相同格子，不重排输入。"""
    matrix = None
    shared = int(options["context"] == "shared")
    limit = options["per_page"]
    if isinstance(options["layout"], list):
        matrix = matrix_cells(options["layout"], len(panels) + shared)
        limit = len(matrix[2]) - shared
        if limit < 1:
            raise ValueError("layout 没有局部图位置")
    batches, start = [], 0
    ends = [i for i in range(1, len(groups)) if not groups[i] or groups[i] != groups[i-1]]
    ends.append(len(groups))
    end_index = 0
    while start < len(panels):
        last = end_index
        while last + 1 < len(ends) and ends[last + 1] <= start + limit:
            last += 1
        page = None
        for k in range(last, end_index - 1, -1):
            batch = panels[start:ends[k]]
            if len(batch) > limit:
                break
            page = best_page(batch, options, matrix)
            if page is not None:
                break
            if k == end_index:
                page = best_page(batch, options, matrix, strict=False)
        if not page:
            needs = ", ".join(f"{p.id} 至少 {p.minimum[0]}×{p.minimum[1]}" for p in batch)
            raise ValueError(f"同页放不下：{needs}；检查分组、标签、列数、每页 {limit} 张上限、"
                             f"min_image_edge/min_scale 和 output={options['output']}")
        batches.append((batch, page))
        start, end_index = ends[k], k + 1
    if len(batches) > 1 and options["layout"] == "grid":
        sizes = [len(b) for b, _ in batches]
        result = []
        start = 0
        for remaining in range(len(batches), 0, -1):
            goal = start + ceil((len(panels) - start) / remaining)
            end = ends[bisect_left(ends, goal)]
            result.append(panels[start:end])
            start = end
        if all(result) and max(map(len, result)) <= max(sizes):
            slots = max(map(len, result)) + shared
            balanced = [(b, best_page(b, options, slots=slots)) for b in result]
            if all(page for _, page in balanced):
                return balanced
    return batches
