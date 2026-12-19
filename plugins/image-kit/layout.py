"""只按生效参数试排，不读文件。所有矩形均为左上闭、右下开。"""

from bisect import bisect_left
from dataclasses import dataclass
from itertools import pairwise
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

    def width_at(self, height):
        return max(1, round(self.width * height / self.height))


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


def panel_cells(panels, cells):
    # shared 概览占预留的最后一格；末页缺少的原图位置留空。
    for index, panel in enumerate(panels):
        yield panel, cells[-1 if panel.role == "context" else index]


def canvas_sizes(panels, grid, options, strict):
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
    required_w = required_h = 0
    for p, (_, _, cw, ch) in panel_cells(panels, cells):
        lanes = 2 if p.role == "detail" else 1
        outside = p.text and (options["label"]["position"] == "outside" or options["label"]["small"] == "outside")
        native_w = max(native_w, ceil(max(p.width * lanes, p.badge[0]) / cw))
        native_h = max(native_h, ceil((p.height + p.badge[1]) / ch))
        # 混合横竖图时，最宽、最高的下限可能由不同图片决定。
        low_w, low_h = p.target if strict else p.minimum
        content_w = max(low_w, round(low_h * p.width / p.height))
        content_h = max(low_h, round(low_w * p.height / p.width))
        cell_w = max(lanes * (content_w + gap) - gap, p.badge[0] if outside else 0)
        cell_h = content_h + (p.badge[1] if outside else 0)
        required_w = max(required_w, ceil((cell_w + gap) / cw))
        required_h = max(required_h, ceil((cell_h + gap) / ch))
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
    if any((p.target if strict else p.minimum) != (1, 1) for p in panels):
        minimum = required_w * cols - gap + 2 * margin, required_h * rows - gap + 2 * margin
        if minimum[0] <= w and minimum[1] <= h and fits(minimum, output):
            sizes.add(minimum)
            ratios.add(((minimum[0] - extra_w) / (minimum[1] - extra_h), 0))
    for ratio, labels in ratios:
        # 以可用区比例求边界；外置文字不随图缩放，连同边距计入成品预算。
        overhead = extra_h + labels
        height = min(h - overhead, (w - extra_w) / ratio)
        if height <= 0 or extra_w * overhead >= pixels:
            continue
        if (height * ratio + extra_w) * (height + overhead) > pixels:
            b = extra_w + ratio * overhead
            height = (sqrt(b * b + 4 * ratio * (pixels - extra_w * overhead)) - b) / (2 * ratio)
        size = (max(cols, floor(height * ratio + 1e-8)) + extra_w,
                max(rows, floor(height + 1e-8)) + overhead)
        if size[0] <= w and size[1] <= h and fits(size, output):
            sizes.add(size)
    return sorted(sizes)


def contain(w, h, width, height, upscale):
    factor = min(width / w, height / h, float("inf") if upscale else 1)
    return max(1, round(w * factor)), max(1, round(h * factor))


def project_box(box, source, target):
    """取交集后从 source 映射到 target；左右两端分别向外取整，不经浮点比例。"""
    x, y, r, b = source
    left, top, right, bottom = box
    left, top, right, bottom = max(left, x), max(top, y), min(right, r), min(bottom, b)
    if left >= right or top >= bottom:
        return None
    tx, ty, tr, tb = target
    return (tx + (left - x) * (tr - tx) // (r - x),
            ty + (top - y) * (tb - ty) // (b - y),
            tr - (r - right) * (tr - tx) // (r - x),
            tb - (b - bottom) * (tb - ty) // (b - y))


def item(panel, x, y, w, h, label, mark=None):
    rect = (x, y, x + w, y + h)
    entry = dict(id=panel.id, role=panel.role, crop=panel.crop, rect=rect,
                 scale=(w / panel.width, h / panel.height), label=label)
    if mark is not None:
        entry.update(mark=mark, markRect=project_box(mark, panel.crop, rect))
    return entry


def label_position(p, w, h, options):
    pos = options["label"]["position"] if p.text else "none"
    bw, bh = p.badge
    if pos == "inside" and (bw > w or bh > h or min(w, h) < 96 or bw * bh * 10 > w * h):
        return options["label"]["small"]
    return pos


def label_box(p, pos, x, y):
    label = {"position": pos}
    if pos in ("inside", "outside"):
        label.update(text=p.text, rect=(x, y, x + p.badge[0], y + p.badge[1]))
    return label


def overview(p):
    return Panel(p.id, p.size, (0, 0, *p.size), (1, 1), (1, 1), "", (0, 0), "context")


def arrange(panels, grid, size, options, strict):
    cols, rows, cells = grid
    gap, margin = options["gap"], options["margin"]
    width, height = size
    unit_w = (width - 2 * margin + gap) // cols
    unit_h = (height - 2 * margin + gap) // rows
    if min(unit_w, unit_h) <= gap:
        return None
    items, area = [], 0
    for p, (col, row, cw, ch) in panel_cells(panels, cells):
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
        pos = label_position(p, iw, ih, options)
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
            items.append(item(overview(p), x + (lane - ow) // 2, y + (h - oh) // 2, ow, oh,
                              {"position": "none"}, mark=p.crop))
            x += w - lane
        left, top = x + (lane - iw) // 2, y + (h - ih) // 2
        lx, ly = (left, top) if pos == "inside" else (cell_left, y + h)
        mark = panels[0].crop if p.role == "context" else None
        items.append(item(p, left, top, iw, ih, label_box(p, pos, lx, ly), mark))
        if mark is None:
            area += iw * ih
    return dict(width=width, height=height, pixels=width * height, columns=cols, rows=rows,
                area=area, items=items)


def page_panels(batch, options):
    if options["context"] == "shared":
        p = batch[0]
        return [*batch, Panel(p.id, p.size, (0, 0, *p.size), (1, 1), (1, 1),
                              p.text, p.badge, "context")]
    return batch


def row_breaks(ratios):
    """每种行数试一种断行，按累计宽高比找最近的断点；局部与概览作为一个位置。"""
    totals = [0]
    for ratio in ratios:
        totals.append(totals[-1] + ratio)
    count = len(ratios)
    for rows in range(1, count + 1):
        lengths = []
        start = 0
        for remaining in range(rows, 1, -1):
            goal = totals[start] + (totals[-1] - totals[start]) / remaining
            end = bisect_left(totals, goal, start + 1, count - remaining + 1)
            if end > start + 1 and goal - totals[end - 1] < totals[end] - goal:
                end -= 1
            lengths.append(end - start)
            start = end
        yield [*lengths, count - start]


@dataclass(frozen=True)
class Row:
    panels: list[Panel]
    ratio: float
    gaps: int
    minimum: int
    maximum: float

    def height_at(self, span):
        height = max(self.minimum, min(self.maximum, (span - self.gaps) / self.ratio))
        # 极宽图可能先受行宽限制：先按实际比例算宽，落像素时高度至少为 1。
        return height if height < 1 else floor(height + 1e-8)


def span_intervals(rows, upper, step, options):
    """外置标签转为内置时整页可能变矮；只在标签位置不变的区间内二分。"""
    cuts = {0, upper + 1}
    label = options["label"]
    if label["position"] == "inside" and label["small"] == "outside":
        spans = range(upper + 1)
        for row in rows:
            for p in row.panels:
                if not p.text:
                    continue

                def inside(index):
                    h = row.height_at(index * step)
                    return label_position(p, p.width_at(h), h, options) == "inside"

                cuts.add(bisect_left(spans, True, key=inside))
    return pairwise(sorted(cuts))


def justified(panels, options, strict, counts=None, bounds=None):
    """逐种断行试最大可用行宽，行高按该行比例和原件上限单独确定。"""
    gap = options["gap"]
    output = options["output"]
    edge = min(output.get(k, float("inf")) for k in ("edge", "max_edge", "max_pixels"))
    max_w = min(output.get("max_width", edge), edge)
    max_h = min(output.get("max_height", edge), edge)
    sizes = output.get("sizes", [bounds or (max_w, max_h)])
    ratios, floors = [], []
    for p in panels:
        ratio = p.width / p.height
        w, h = p.target if strict else p.minimum
        # 宽度取整恰好落在半像素时，round 可能向下取偶数。
        low = max(h, ceil((w - 0.5) * p.height / p.width) if w > 1 else 1)
        if p.width_at(low) < w:
            low += 1
        floors.append(0 if (w, h) == (1, 1) else low)
        ratios.append(ratio + (p.size[0] / p.size[1] if p.role == "detail" else 0))
    best = None
    for lengths in [counts] if counts else row_breaks(ratios):
        rows = []
        start = 0
        for length in lengths:
            end = start + length
            row = panels[start:end]
            low = max(floors[start:end])
            high = float("inf") if options["upscale"] else min(p.height for p in row)
            if high < low:
                break
            gaps = gap * (length - 1 + sum(p.role == "detail" for p in row))
            rows.append(Row(row, sum(ratios[start:end]), gaps, low, high))
            start = end
        if len(rows) != len(lengths):
            continue
        # 以最窄行的一个像素高为最大步长，避免整数行宽跳过竖图的可用高度。
        step = min(1, min(row.ratio for row in rows))
        for width, height in sizes:
            # 每个位置最多有两幅图各向下舍入半像素，按实际成品检查上限。
            upper = width + len(panels)
            if not options["upscale"] or height < float("inf") or upper == float("inf"):
                limit = height if height < float("inf") else max(p.height for p in panels)
                upper = min(upper, max(row.ratio * min(limit, row.maximum) + row.gaps for row in rows))
            for left, stop in span_intervals(rows, ceil(upper / step), step, options):
                right = stop - 1
                while left <= right:
                    index = (left + right) // 2
                    page = arrange_rows(rows, lengths, index * step, options)
                    if (page["width"] > width or page["height"] > height
                            or not fits((page["width"], page["height"]), output)):
                        right = index - 1
                        continue
                    left = index + 1
                    if "sizes" in output:
                        page.update(width=width, height=height, pixels=width * height)
                    # 对成片留白加重惩罚，避免横竖小图为了维持原尺寸退成一图一行。
                    fill = page["area"] / page["pixels"]
                    score = (page["area"] * fill ** 2, page["area"], -abs(page["width"] - page["height"]))
                    if not best or score > best[0]:
                        best = score, page
    return best[1] if best else None


def arrange_rows(rows, lengths, span, options):
    gap, margin = options["gap"], options["margin"]
    y, width, area = margin, 0, 0
    items = []
    for row in rows:
        scaled = row.height_at(span)
        h = max(1, scaled)
        x, extra = margin, 0
        for p in row.panels:
            if p.role == "detail":
                ow = max(1, round(p.size[0] * scaled / p.size[1]))
                items.append(item(overview(p), x, y, ow, h, {"position": "none"}, p.crop))
                x += ow + gap
            w = p.width_at(scaled)
            pos = label_position(p, w, h, options)
            outside = pos == "outside"
            slot = max(w, p.badge[0]) if outside else w
            if outside:
                extra = max(extra, p.badge[1])
            label = label_box(p, pos, x, y + h if outside else y)
            mark = rows[0].panels[0].crop if p.role == "context" else None
            items.append(item(p, x + (slot - w) // 2, y, w, h, label, mark))
            if mark is None:
                area += w * h
            x += slot + gap
        width = max(width, x - gap + margin)
        y += h + extra + gap
    height = y - gap + margin
    return dict(width=width, height=height, pixels=width * height, columns=max(lengths),
                rows=len(rows), rowCounts=lengths, area=area, items=items)


def resize_page(batch, page, options):
    """字节重试保留原版格位，禁止通过换布局或缩小固定规格绕过约束。"""
    if "sizes" in options["output"]:
        return None
    panels = page_panels(batch, options)
    cols, rows = page["columns"], page["rows"]
    size = int(page["width"] * 0.94), int(page["height"] * 0.94)
    if options["layout"] == "justified":
        smaller = justified(panels, options, False, page["rowCounts"], size)
    else:
        grid = (matrix_cells(options["layout"], cols * rows) if isinstance(options["layout"], list)
                else (cols, rows, [(n % cols, n // cols, 1, 1) for n in range(len(panels))]))
        smaller = arrange(panels, grid, size, options, False)
    if smaller and options["cost"] == "tiles":
        smaller["tiles"] = ceil(smaller["width"] / options["tile"]) * ceil(smaller["height"] / options["tile"])
    return smaller


def grid_page(panels, options, matrix, slots, strict):
    count = max(slots, len(panels))
    cols = options.get("columns")
    choices = [cols] if cols else range(1, count + 1)
    if matrix:
        choices = [matrix[0]]
    best = None
    for c in choices:
        grid = matrix or (c, ceil(count / c), [(n % c, n // c, 1, 1) for n in range(len(panels))])
        for size in canvas_sizes(panels, grid, options, strict):
            page = arrange(panels, grid, size, options, strict)
            if not page:
                continue
            # 固定矩阵保主次并优先填满分区；自动等格优先最大化有效画面。
            fill = page["area"] / page["pixels"] if matrix else 0
            score = (fill, page["area"], -page["pixels"], -abs(page["width"] - page["height"]), c)
            if not best or score > best[0]:
                best = score, page, grid
    return best[1:] if best else (None, None)


def best_page(batch, options, matrix=None, slots=0, strict=True):
    panels = page_panels(batch, options)
    if options["layout"] == "justified":
        page, grid = justified(panels, options, strict), None
    else:
        page, grid = grid_page(panels, options, matrix, slots, strict)
    if not page and not strict and "edge" in options["output"]:
        output = {k: v for k, v in options["output"].items() if k != "edge"}
        return best_page(batch, dict(options, output=output), matrix, slots, strict=False)
    if not page:
        return None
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
                    alt = (arrange(panels, grid, size, options, strict) if grid else
                           justified(panels, options, strict, page["rowCounts"], size))
                    if (alt and alt["width"] >= w * 15 // 16 and alt["height"] >= h * 15 // 16
                            and price(alt) < price(page)):
                        page = alt
        page["tiles"] = price(page)[0]
    return page


def group_ends(groups):
    return [i for i in range(1, len(groups)) if not groups[i] or groups[i] != groups[i-1]]


def split_page(batch, groups, page, options):
    """只沿组界拆分；矩阵换位可能导致子页放不下，按距中点从近到远试排。"""
    cuts = group_ends(groups)
    if not cuts:
        return []
    layout = options["layout"]
    matrix = matrix_cells(layout, page["columns"] * page["rows"]) if isinstance(layout, list) else None
    output = options["output"]

    def plan_child(child):
        if "sizes" not in output:
            # 先按原图数分摊像素，放不下才恢复整页预算。固定规格始终原样试排。
            pixels = page["pixels"] * len(child) // len(batch)
            smaller = dict(options, output=dict(output, max_pixels=pixels))
            plan = best_page(child, smaller, matrix, strict=False)
            if plan:
                return plan
        return best_page(child, options, matrix, strict=False)

    for cut in sorted(cuts, key=lambda i: abs(2 * i - len(batch))):
        left, right = batch[:cut], batch[cut:]
        first = plan_child(left)
        if not first:
            continue
        second = plan_child(right)
        if second:
            return [(left, first), (right, second)]
    raise ValueError(f"max_bytes 重分页时 {[p.id for p in batch]} 无组界可满足原版式与尺寸底线")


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
    ends = [*group_ends(groups), len(groups)]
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
