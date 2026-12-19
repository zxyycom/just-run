"""从表格或矩阵出图，保存可重绘的生效请求。"""

import csv
import json
from itertools import pairwise
from math import isfinite
from pathlib import Path
import sys
import tempfile
from typing import NamedTuple, TYPE_CHECKING

if TYPE_CHECKING:
    from numpy import ndarray


DEFAULTS = {
    "kind": "line", "width": 1200, "height": 675, "ticks": "normal", "legend": True,
    "x": {}, "y": {}, "cmap": "viridis",
    "colors": ["#00695c", "#bf5416", "#335caf", "#a52d68", "#826412"],
}
PRESETS = {
    "compact": {"width": 960, "height": 540, "ticks": "compact", "legend": False},
    "comparison": {"legend": True, "y": {"unit": "%", "domain": [0, 100]}},
}
HEAT_KINDS = ("heatmap", "spectrogram")
SERIES_KINDS = ("line", "trajectory", "waveform", "bar", "scatter", "vector")
PANEL_KEYS = {"data", "select", "kind", "title", "x", "y", "series", "value",
              "unit", "step", "scale", "extent", "origin"}
INLINE_BYTES = 256 * 1024


class Heatmap(NamedTuple):
    values: "ndarray"
    edges: tuple[list, list] | None


class Panel(NamedTuple):
    config: dict
    data: list | Heatmap


def merge(left, right):
    result = left.copy()
    for key, value in right.items():
        old = result.get(key)
        result[key] = merge(old, value) if isinstance(old, dict) and isinstance(value, dict) else value
    return result


def read_request(name, base, stdin):
    if name == "-":
        if not isinstance(stdin, str):
            raise ValueError("request 为 - 时需要标准输入")
        content = stdin
    else:
        path = (base / name).resolve()
        base = path.parent
        content = path.read_text(encoding="utf-8-sig")
    # YAML 解析器会把 JSON 的 1e-5 等合法数值当作字符串。
    try:
        doc = json.loads(content.lstrip("\ufeff"))
    except json.JSONDecodeError:
        import yaml
        try:
            doc = yaml.safe_load(content)
        except yaml.YAMLError as exc:
            mark = getattr(exc, "problem_mark", None)
            where = f"第 {mark.line + 1} 行，第 {mark.column + 1} 列" if mark else "请检查编码"
            raise ValueError(f"{name}：无效 YAML/JSON，{where}") from exc
    if isinstance(doc, dict) and "resolved" in doc and "result" in doc:
        doc = doc["resolved"]
    if not isinstance(doc, dict) or "baseDir" in doc:
        raise ValueError(f"{name}：须提供参数对象；baseDir 仅用于直接动作")
    if "source" in doc or "request" in doc:
        raise ValueError(f"{name}：请求文件只接受 data 或 panels，source 和 request 仅用于直接动作")
    return doc, base


def prepare(options, stdin):
    options = options.copy()
    base = Path(options.pop("baseDir", ".")).resolve()
    if "request" in options:
        doc, base = read_request(options.pop("request"), base, stdin)
        options = merge(doc, options)

    presets = options.pop("preset", [])
    if isinstance(presets, str):
        presets = [presets]
    if not isinstance(presets, list) or not all(isinstance(name, str) for name in presets):
        raise ValueError("preset 应为名称或名称数组")
    params = DEFAULTS
    for name in presets:
        if name not in PRESETS:
            raise ValueError(f"未知预设 {name}，可选 {'、'.join(PRESETS)}")
        params = merge(params, PRESETS[name])
    output = options.pop("outDir", None)
    if output is not None and (not isinstance(output, str) or not output.strip()):
        raise ValueError("outDir 应为新目录")
    params = merge(params, options)
    for side in ("width", "height"):
        if type(params[side]) is not int or not 1 <= params[side] <= 16384:
            raise ValueError(f"{side} 需要 1–16384 的整数像素")
    if not isinstance(params["colors"], list) or not params["colors"]:
        raise ValueError("colors 需要非空颜色数组")
    for key in ("legend", "layer", "shareY"):
        if key in params and not isinstance(params[key], bool):
            raise ValueError(f"{key} 需要布尔值")
    if "range" in params:
        check_limits("range", params["range"])
    plots = prepare_panels(params, base)
    return params, plots, presets, (base / output).resolve() if output else None


def shared_unit(index, name, *values):
    if any(value is not None and not isinstance(value, str) for value in values):
        raise ValueError(f"panels[{index}]：{name}单位需要字符串")
    units = {value for value in values if value}
    if len(units) > 1:
        raise ValueError(f"panels[{index}]：共享{name}的单位不一致，请先统一单位")
    return next(iter(units), "")


def check_limits(name, limits):
    if (not isinstance(limits, list) or len(limits) != 2
            or not all(type(n) in (int, float) and isfinite(n) for n in limits)
            or limits[0] == limits[1] or (name == "range" and limits[0] > limits[1])):
        raise ValueError(f"{name} 需要两个不同的有限数值，色标须从小到大")


def read_data(spec, base):
    """沿 select 取数，把回执定位到最后打开的文件，或直接保留选出的内联数据。"""
    data = spec["data"]
    keys = []
    if "select" in spec:
        select = spec.pop("select")
        keys = select.split(".") if isinstance(select, str) else []
        if not keys or not all(keys):
            raise ValueError("select 需要点分隔的字段名或从 0 开始的下标")

    path = None
    start = 0
    # 最后选中的值也可能是路径，例如 channels.0.spectrumFile。
    for index in range(len(keys) + 1):
        if isinstance(data, str):
            path = (base / data).resolve()
            base = path.parent
            with path.open(encoding="utf-8-sig", newline="") as source:
                data = list(csv.DictReader(source)) if path.suffix.lower() == ".csv" else json.load(source)
            start = index
        if index == len(keys):
            break
        key = keys[index]
        if isinstance(data, dict) and key in data:
            data = data[key]
        elif isinstance(data, list) and key.isdecimal() and (position := int(key)) < len(data):
            data = data[position]
        else:
            raise ValueError(f"select {select}：找不到字段或有效下标 {key}")
    spec["data"] = str(path) if path else data
    if path and start < len(keys):
        spec["select"] = ".".join(keys[start:])
    return data


def prepare_panel(cfg, data):
    kind = cfg["kind"]
    table = kind == "heatmap" and isinstance(data, list) and data and isinstance(data[0], dict)
    if table:
        fields = ("time", "region")
    elif kind == "waveform":
        fields = ("time", "value")
    elif kind in SERIES_KINDS or kind in HEAT_KINDS:
        fields = ("x", "y")
    else:
        raise ValueError(f"未知 kind: {kind}")

    for key, field in zip(("x", "y"), fields):
        axis = cfg[key]
        if not isinstance(axis, dict) or not isinstance(axis.get("field", field), str):
            raise ValueError(f"{key}.field 需要列名")
        if "domain" in axis:
            check_limits(f"{key}.domain", axis["domain"])
        cfg[key] = {"field": field, **axis}

    if kind == "waveform":
        cfg["x"].setdefault("unit", "s")
    if kind in HEAT_KINDS:
        data = heatmap_data(heat_table(data, cfg) if table else data, cfg)
    elif not isinstance(data, list) or not data:
        raise ValueError("data 需要非空记录列表")
    return Panel(cfg, data)


def prepare_panels(params, base):
    if "panels" not in params:
        data = read_data(params, base)
        plot = prepare_panel(params, data)
        if params.get("layer") and not all("domain" in params[a] for a in ("x", "y")):
            raise ValueError("透明图层需要 x.domain 与 y.domain 指定原图范围")
        return [plot]

    items = params.pop("panels")
    if not isinstance(items, list) or not items or "data" in params or params.get("layer"):
        raise ValueError("panels 需要非空面板数组，不能与顶层 data 或透明图层混用")
    shared_axes = ("x", "y") if params.setdefault("shareY", True) else ("x",)
    # select 在读取前继承，读完只保留各面板可重绘的剩余路径。总标题不下发。
    selection = {"select": params.pop("select")} if "select" in params else {}
    common = params.copy()
    common.pop("title", None)
    params["panels"] = []
    plots = []
    units = {}
    for i, item in enumerate(items):
        if not isinstance(item, dict) or "data" not in item:
            raise ValueError(f"panels[{i}] 需要 data")
        invalid = item.keys() - PANEL_KEYS
        if invalid:
            raise ValueError(f"panels[{i}] 不支持 {sorted(invalid)}；共享设置请放在顶层")
        spec = {**selection, **item}
        data = read_data(spec, base)
        plot = prepare_panel(merge(common, spec), data)
        cfg = plot.config
        matrix = data if isinstance(data, dict) else {}
        # 合并值不能掩盖顶层或原始测量单位。缺省值允许补齐，不做换算。
        for key in shared_axes:
            if not isinstance(common[key], dict):
                raise ValueError(f"panels[{i}] 的 {key} 需要轴配置对象")
            if "domain" in item.get(key, {}):
                raise ValueError(f"panels[{i}] 的共享 {key}.domain 请放在顶层")
            units[key] = shared_unit(i, f"{key} 轴", units.get(key), common[key].get("unit"),
                                     cfg[key].get("unit"), matrix.get(key + "Unit"))
        if isinstance(plot.data, Heatmap):
            units["color"] = shared_unit(i, "色标", units.get("color"), common.get("unit"),
                                         cfg.get("unit"), matrix.get("unit"))
        params["panels"].append(spec)
        plots.append(plot)
    if len({plot.config["kind"] == "bar" for plot in plots}) > 1:
        raise ValueError("bar 分类横轴不能与数值横轴共享")
    return plots


def column(points, field, factor=1):
    # 缺测保留原位，折线在此断开，quiver 也不会把它当作零位移。
    return [float("nan") if row is None or row[field] in (None, "") else float(row[field]) * factor
            for row in points]


def series(ax, rows, cfg, categories):
    x, y = cfg["x"]["field"], cfg["y"]["field"]
    group = cfg.get("series")
    kind = cfg["kind"]
    groups = {}
    for row in rows:
        if row is None and (group or kind == "bar"):
            raise ValueError("分组或柱状图须保留坐标和分组列，缺测请将数值列设为 null")
        if row is not None and not isinstance(row, dict):
            raise ValueError("每个数据点需要列名和值")
        if kind == "bar":
            categories.setdefault(str(row[x]), len(categories))
        key = str(row[group]) if group else None
        groups.setdefault(key, []).append(row)

    if kind == "vector":
        step = cfg.get("step", 1)
        if type(step) is not int or step <= 0:
            raise ValueError("step 应为正整数")
        factor = float(cfg.get("scale", 1))
    for i, (name, points) in enumerate(groups.items()):
        style = {"label": name, "color": cfg["colors"][i % len(cfg["colors"])]}
        if kind == "bar":
            width = 0.8 / len(groups)
            offset = (i - (len(groups) - 1) / 2) * width
            xs = [categories[str(row[x])] + offset for row in points]
            ax.bar(xs, column(points, y), width=width, **style)
        elif kind == "vector":
            points = points[::step]
            # 按输出像素控制线宽，避免大画布把反向的短位移都画成相同的圆点。
            ax.quiver(column(points, x), column(points, y), column(points, "dx", factor),
                      column(points, "dy", factor), angles="xy", scale_units="xy", scale=1,
                      units="dots", width=1.25, minlength=0, **style)
        elif kind == "scatter":
            ax.scatter(column(points, x), column(points, y), **style)
        else:
            marker = None if kind == "waveform" else "o"
            ax.plot(column(points, x), column(points, y), marker=marker, markersize=4, **style)


def heat_table(rows, cfg):
    """按两个坐标展开长表。缺测位置留空，重复位置需要调用者先选择或汇总。"""
    x = cfg["x"]["field"]
    y = cfg["y"]["field"]
    value = cfg.get("value", "magnitude")
    points = {}
    for row in rows:
        key = float(row[x]), float(row[y])
        if key in points:
            raise ValueError(f"热图坐标 {key} 重复，请先分组或汇总")
        points[key] = None if row[value] == "" else row[value]
    xs = sorted({p[0] for p in points})
    ys = sorted({p[1] for p in points})
    return {"x": xs, "y": ys, "values": [[points.get((a, b)) for a in xs] for b in ys]}


def cell_edges(centers, step):
    # 单行或单列没有可推断的相邻间距，优先使用测量步长。
    if not isinstance(centers, list) or not centers or not all(type(v) in (int, float) and isfinite(v) for v in centers):
        raise ValueError("矩阵坐标需要非空有限数值数组")
    if len(centers) == 1:
        if type(step) not in (int, float) or not isfinite(step) or step <= 0:
            raise ValueError("单格步长需为正数")
        return [centers[0] - step / 2, centers[0] + step / 2]
    if not (all(a < b for a, b in pairwise(centers)) or all(a > b for a, b in pairwise(centers))):
        raise ValueError("矩阵坐标需严格递增或递减，不得重复")
    mids = [(a + b) / 2 for a, b in pairwise(centers)]
    return [2 * centers[0] - mids[0], *mids, 2 * centers[-1] - mids[-1]]


def heatmap_data(data, cfg):
    import numpy as np

    if isinstance(data, dict):
        metadata = data
        data = metadata["values"]
        for key in ("x", "y"):
            cfg[key].setdefault("unit", metadata.get(key + "Unit", ""))
        cfg.setdefault("unit", metadata.get("unit", ""))
    else:
        metadata = {}

    matrix = np.asarray(data, dtype=float)
    if matrix.ndim != 2 or not matrix.size or not np.isfinite(matrix).any():
        raise ValueError("热图需要非空数值矩阵，缺测用 null")
    if not metadata and not any("values" in cfg[k] for k in ("x", "y")):
        return Heatmap(matrix, None)

    def edges(key, size):
        axis = cfg[key]
        centers = axis.get("values", metadata.get(key))
        if not isinstance(centers, list) or len(centers) != size:
            raise ValueError(f"热图 {key} 轴需要 {size} 个格心坐标，与矩阵维度一致")
        return cell_edges(centers, axis.get("step", metadata.get(key + "Step", 1)))

    rows, cols = matrix.shape
    return Heatmap(matrix, (edges("x", cols), edges("y", rows)))


def draw_panel(ax, plot, categories):
    cfg, data = plot
    layer = cfg.get("layer", False)
    mesh = None
    if isinstance(data, Heatmap):
        if data.edges:
            mesh = ax.pcolormesh(*data.edges, data.values, shading="flat", cmap=cfg["cmap"])
        else:
            mesh = ax.imshow(data.values, aspect="auto", interpolation="nearest", cmap=cfg["cmap"],
                             origin=cfg.get("origin", "lower"), extent=cfg.get("extent"))
    else:
        series(ax, data, cfg, categories)
        if not layer:
            ax.grid(axis="y", alpha=0.2)
    for event in cfg.get("events", []):
        ax.axvline(float(event["time"]), color="#a52d68", linestyle="--", label=event["label"])
    if layer:
        return mesh

    ax.set_title(cfg.get("title", ""))
    if cfg["legend"] and ax.get_legend_handles_labels()[0]:
        ax.legend()
    for key, label in (("x", ax.set_xlabel), ("y", ax.set_ylabel)):
        spec = cfg[key]
        suffix = f' ({spec["unit"]})' if spec.get("unit") else ""
        label(spec.get("label", spec["field"]) + suffix)
        if cfg["ticks"] == "compact" and not (key == "x" and cfg["kind"] == "bar"):
            ax.locator_params(axis=key, nbins=5)
    return mesh


def draw(params, plots):
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.colors import Normalize
    from matplotlib.figure import Figure

    width, height = params["width"], params["height"]
    layer = params.get("layer", False)
    share_y = params.get("shareY", True)
    fig = Figure(figsize=(width / 100, height / 100), dpi=100, layout=None if layer else "constrained")
    FigureCanvasAgg(fig)
    if layer:
        axes = [fig.add_axes([0, 0, 1, 1])]
        axes[0].set_axis_off()
    else:
        axes = list(fig.subplots(len(plots), sharex=True, sharey=share_y, squeeze=False)[:, 0])
        if "panels" in params and params.get("title"):
            fig.suptitle(params["title"])

    categories = {}
    heat = []
    unit = ""
    for ax, plot in zip(axes, plots, strict=True):
        mesh = draw_panel(ax, plot, categories)
        if mesh is not None:
            heat.append(mesh)
            unit = plot.config.get("unit") or unit
    if categories:
        axes[0].set_xticks(range(len(categories)), list(categories))
    # imshow 默认按最后一张图的边界截取；所有数据就位后再合并范围、应用显式范围。
    if len(plots) > 1:
        axes[0].autoscale(axis="both" if share_y else "x")
    for ax, plot in zip(axes, plots):
        for key, limits in (("x", ax.set_xlim), ("y", ax.set_ylim)):
            if "domain" in plot.config[key]:
                limits(*plot.config[key]["domain"])

    result = {"x": list(axes[0].get_xlim())}
    if share_y or "panels" not in params:
        result["y"] = list(axes[0].get_ylim())
    if heat:
        bounds = params.get("range")
        if bounds is None:
            lows, highs = zip(*(mesh.get_clim() for mesh in heat))
            bounds = min(lows), max(highs)
        norm = Normalize(*bounds)
        for mesh in heat:
            mesh.set_norm(norm)
        if not layer and params["legend"]:
            fig.colorbar(heat[0], ax=axes, label=unit)
        result["range"] = list(heat[0].get_clim())
    if "panels" in params:
        result["panels"] = []
        for ax, plot in zip(axes, plots):
            kind = plot.config["kind"]
            info = dict(kind=kind, x=list(ax.get_xlim()), y=list(ax.get_ylim()))
            if isinstance(plot.data, Heatmap):
                info["range"] = result["range"]
            result["panels"].append(info)
    return fig, result


def receipt_content(out, params, presets, result):
    for i, item in enumerate(params.get("panels", [params])):
        if isinstance(item["data"], str):
            continue
        encoded = json.dumps(item["data"], allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
        if len(encoded) > INLINE_BYTES:
            table = out / f"data-{i}.json"
            with table.open("xb") as file:
                file.write(encoded)
            item["data"] = str(table)
    return json.dumps({"preset": presets, "resolved": params, "result": result},
                      allow_nan=False, ensure_ascii=False, indent=2)


def main(payload):
    import matplotlib as mpl

    params, plots, presets, out = prepare(payload["input"], payload.get("stdin"))
    with mpl.rc_context({"font.sans-serif": ["Microsoft YaHei", "Noto Sans CJK SC", "DejaVu Sans"],
                         "text.parse_math": False}):
        fig, result = draw(params, plots)
        if out:
            out.mkdir(parents=True, exist_ok=False)
        else:
            out = Path(tempfile.mkdtemp(prefix="plot-", dir=Path.cwd()))
        image, receipt = out / "plot.png", out / "receipt.json"
        result["image"] = str(image)
        content = receipt_content(out, params, presets, result)
        with image.open("xb") as file:
            fig.savefig(file, format="png", transparent=params.get("layer", False))
    with receipt.open("x", encoding="utf-8") as file:
        file.write(content + "\n")
    return {"status": "saved", **result, "receiptFile": str(receipt)}


def execute(packet):
    try:
        return main(packet)
    except ModuleNotFoundError as exc:
        sys.exit(f"缺少 {exc.name}，按 requirements.txt 安装绘图依赖或设置 PLOT_KIT_PYTHON")
    except KeyError as exc:
        sys.exit(f"缺少字段 {exc}，核对 data、select 与坐标列")
    except (ValueError, OSError, TypeError, IndexError) as exc:
        sys.exit(f"绘图失败：{exc}")


if __name__ == "__main__":
    print(json.dumps(execute(json.load(sys.stdin)), allow_nan=False))
