"""从表格或矩阵出图，保存可重绘的生效请求。"""

import csv
import json
from itertools import pairwise
from math import isfinite
from pathlib import Path
import sys
import tempfile


DEFAULTS = {
    "kind": "line", "width": 1200, "height": 675, "ticks": "normal", "legend": True,
    "x": {}, "y": {}, "cmap": "viridis",
    "colors": ["#00695c", "#bf5416", "#335caf", "#a52d68", "#826412"],
}
PRESETS = {
    "compact": {"width": 960, "height": 540, "ticks": "compact", "legend": False},
    "comparison": {"legend": True, "y": {"unit": "%", "domain": [0, 100]}},
}


def merge(left, right):
    result = left.copy()
    for key, value in right.items():
        old = result.get(key)
        result[key] = merge(old, value) if isinstance(old, dict) and isinstance(value, dict) else value
    return result


def prepare(input, stdin):
    options = input.copy()
    base = Path(options.pop("baseDir", ".")).resolve()
    if "request" in options:
        name = options.pop("request")
        if name == "-":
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
        options = merge(doc, options)

    presets = options.pop("preset", [])
    if isinstance(presets, str):
        presets = [presets]
    if not isinstance(presets, list) or not all(isinstance(name, str) for name in presets):
        raise ValueError("preset 应为名称或名称数组")
    params = DEFAULTS
    for name in presets:
        if name not in PRESETS:
            raise ValueError(f"未知预设 {name}，可选 compact、comparison")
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
    if not isinstance(params["legend"], bool) or not isinstance(params.get("layer", False), bool):
        raise ValueError("legend 和 layer 需要布尔值")
    if "range" in params:
        check_limits("range", params["range"])
    if "panels" in params:
        items = params.pop("panels")
        if not isinstance(items, list) or not items or "data" in params or params.get("layer"):
            raise ValueError("panels 需要非空面板数组，不能与顶层 data 或透明图层混用")
        params.setdefault("shareY", True)
        if not isinstance(params["shareY"], bool):
            raise ValueError("shareY 需要布尔值")
        common = params.copy()
        common.pop("title", None)
        params.pop("select", None)
        params["panels"] = []
        plots = []
        shared_axes = ("x", "y") if params["shareY"] else ("x",)
        units = {}
        for i, item in enumerate(items):
            if not isinstance(item, dict) or "data" not in item:
                raise ValueError(f"panels[{i}] 需要 data")
            invalid = item.keys() - {"data", "select", "kind", "title", "x", "y", "series", "value",
                                     "unit", "step", "scale", "extent", "origin"}
            if invalid:
                raise ValueError(f"panels[{i}] 不支持 {sorted(invalid)}；共享设置请放在顶层")
            item = item.copy()
            if "select" in common:
                item.setdefault("select", common["select"])
            data = read_data(item, base)
            # 合并后无法区分原始单位和覆盖值；共享轴、色标只允许补单位，不做换算。
            matrix = data if isinstance(data, dict) else {}
            kind = item.get("kind", common["kind"])
            for key in shared_axes:
                axis = item.get(key, {})
                if not isinstance(axis, dict) or not isinstance(common[key], dict):
                    raise ValueError(f"panels[{i}] 的 {key} 需要轴配置对象")
                if "domain" in axis:
                    raise ValueError(f"panels[{i}] 的共享 {key}.domain 请放在顶层")
                default = "s" if key == "x" and kind == "waveform" else ""
                declared = axis.get("unit", common[key].get("unit", default))
                units[key] = shared_unit(i, f"{key} 轴", units.get(key), common[key].get("unit"),
                                         declared, matrix.get(key + "Unit"))
            if kind in ("heatmap", "spectrogram"):
                units["color"] = shared_unit(i, "色标", units.get("color"), common.get("unit"),
                                             item.get("unit"), matrix.get("unit"))
            params["panels"].append(item)
            plots.append((merge(common, item), data))
    else:
        plots = [(params, read_data(params, base))]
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
    """只沿 select 读取文件。回执引用最后一份文件及其内部路径，不展开上游大表。"""
    data = spec["data"]
    keys = []
    if "select" in spec:
        select = spec.pop("select")
        keys = select.split(".") if isinstance(select, str) else []
        if not keys or not all(keys):
            raise ValueError("select 需要点分隔的字段名或从 0 开始的下标")
    path = None
    for i in range(len(keys) + 1):
        if isinstance(data, str):
            path = (base / data).resolve()
            base = path.parent
            with path.open(encoding="utf-8-sig", newline="") as source:
                data = list(csv.DictReader(source)) if path.suffix.lower() == ".csv" else json.load(source)
            remaining = keys[i:]
        if i == len(keys):
            break
        key = keys[i]
        if isinstance(data, dict) and key in data:
            data = data[key]
        elif isinstance(data, list) and key.isdecimal() and int(key) < len(data):
            data = data[int(key)]
        else:
            raise ValueError(f"select {select}：找不到字段或有效下标 {key}")
    spec["data"] = str(path) if path else data
    if path and remaining:
        spec["select"] = ".".join(remaining)
    return data


def series(ax, rows, cfg, categories):
    if not isinstance(rows, list) or not rows:
        raise ValueError("data 需要非空记录列表")
    x, y = cfg["x"]["field"], cfg["y"]["field"]
    group = cfg.get("series")
    kind = cfg["kind"]
    if kind == "vector":
        step = cfg.get("step", 1)
        if type(step) is not int or step <= 0:
            raise ValueError("step 应为正整数")
        factor = float(cfg.get("scale", 1))
    groups = {}
    for row in rows:
        if row is None and (group or kind == "bar"):
            raise ValueError("分组或柱状图须保留坐标和分组列，缺测请将数值列设为 null")
        if row is not None and not isinstance(row, dict):
            raise ValueError("每个数据点需要列名和值")
        key = str(row[group]) if group else None
        groups.setdefault(key, []).append(row)

    if kind == "bar":
        for row in rows:
            name = str(row[x])
            categories.setdefault(name, len(categories))
        ax.set_xticks(range(len(categories)), list(categories))
    def column(points, field):
        return [float("nan") if row is None or row[field] in (None, "") else float(row[field]) for row in points]

    for i, (name, points) in enumerate(groups.items()):
        style = {"label": name, "color": cfg["colors"][i % len(cfg["colors"])]}
        if kind == "vector":
            points = points[::step]

        ys = column(points, y)
        if kind == "bar":
            width = 0.8 / len(groups)
            xs = [categories[str(row[x])] + (i - (len(groups) - 1) / 2) * width for row in points]
            ax.bar(xs, ys, width=width, **style)
            continue
        xs = column(points, x)
        if kind == "vector":
            # 纹理不足处没有可靠位移。保留位置，交给 quiver 屏蔽，不能当静止的零向量。
            dx = [value * factor for value in column(points, "dx")]
            dy = [value * factor for value in column(points, "dy")]
            # 按输出像素控制线宽，避免大画布把反向的短位移都画成相同的圆点。
            ax.quiver(xs, ys, dx, dy, angles="xy", scale_units="xy", scale=1,
                      units="dots", width=1.25, minlength=0, **style)
        elif kind == "scatter":
            ax.scatter(xs, ys, **style)
        elif kind in ("line", "trajectory", "waveform"):
            ax.plot(xs, ys, marker=None if kind == "waveform" else "o", markersize=4, **style)
        else:
            raise ValueError(f"未知 kind: {kind}")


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


def draw_panel(ax, cfg, data, categories):
    import numpy as np

    layer = cfg.get("layer", False)
    if not layer:
        ax.set_title(cfg.get("title", ""))
    table = cfg["kind"] == "heatmap" and isinstance(data, list) and data and isinstance(data[0], dict)
    fields = ("time", "region") if table else ("time", "value") if cfg["kind"] == "waveform" else ("x", "y")
    for key, field in zip(("x", "y"), fields):
        if not isinstance(cfg[key], dict) or not isinstance(cfg[key].get("field", field), str):
            raise ValueError(f"{key}.field 需要列名")
        cfg[key] = {"field": field, **cfg[key]}
        if "domain" in cfg[key]:
            check_limits(f"{key}.domain", cfg[key]["domain"])
    if cfg["kind"] == "waveform":
        cfg["x"].setdefault("unit", "s")
    if table:
        data = heat_table(data, cfg)
    mesh = None
    if cfg["kind"] in ("heatmap", "spectrogram"):
        if isinstance(data, dict):
            for key in ("x", "y"):
                cfg[key].setdefault("unit", data.get(key + "Unit", ""))
            cfg.setdefault("unit", data.get("unit", ""))
            edges = [cell_edges(cfg[k].get("values", data[k]), cfg[k].get("step", data.get(k + "Step", 1)))
                     for k in ("x", "y")]
            data = data["values"]
        elif "values" in cfg["x"] or "values" in cfg["y"]:
            edges = [cell_edges(cfg[k]["values"], cfg[k].get("step", 1)) for k in ("x", "y")]
        else:
            edges = None
        matrix = np.asarray(data, dtype=float)
        if matrix.ndim != 2 or not matrix.size or not np.isfinite(matrix).any():
            raise ValueError("热图需要非空数值矩阵，缺测用 null")
        if edges:
            mesh = ax.pcolormesh(*edges, matrix, shading="flat", cmap=cfg["cmap"])
        else:
            mesh = ax.imshow(matrix, aspect="auto", interpolation="nearest",
                             origin=cfg.get("origin", "lower"), extent=cfg.get("extent"),
                             cmap=cfg["cmap"])
    else:
        series(ax, data, cfg, categories)
        if not layer:
            ax.grid(axis="y", alpha=0.2)
    for event in cfg.get("events", []):
        ax.axvline(float(event["time"]), color="#a52d68", linestyle="--", label=event["label"])
    if not layer:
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
    import matplotlib as mpl
    from matplotlib.figure import Figure
    from matplotlib.backends.backend_agg import FigureCanvasAgg

    mpl.rcParams["font.sans-serif"] = ["Microsoft YaHei", "Noto Sans CJK SC", "DejaVu Sans"]
    mpl.rcParams["text.parse_math"] = False
    width, height = params["width"], params["height"]
    layer = params.get("layer", False)
    share_y = params.get("shareY", True)
    fig = Figure(figsize=(width / 100, height / 100), dpi=100, layout=None if layer else "constrained")
    FigureCanvasAgg(fig)
    if layer:
        if not all("domain" in params[a] for a in ("x", "y")):
            raise ValueError("透明图层需要 x.domain 与 y.domain 指定原图范围")
        axes = [fig.add_axes([0, 0, 1, 1])]
        axes[0].set_axis_off()
    else:
        axes = list(fig.subplots(len(plots), sharex=True, sharey=share_y, squeeze=False)[:, 0])
        if "panels" in params and params.get("title"):
            fig.suptitle(params["title"])
    if len({cfg["kind"] == "bar" for cfg, _ in plots}) > 1:
        raise ValueError("bar 分类横轴不能与数值横轴共享")
    categories = {}
    meshes = [draw_panel(ax, cfg, data, categories) for ax, (cfg, data) in zip(axes, plots)]
    # imshow 默认按最后一张图的边界截取；所有数据就位后再让共享轴合并范围。
    if len(plots) > 1:
        axes[0].autoscale(axis="both" if share_y else "x")
    for ax, (cfg, _) in zip(axes, plots):
        for key, limits in (("x", ax.set_xlim), ("y", ax.set_ylim)):
            if "domain" in cfg[key]:
                limits(*cfg[key]["domain"])

    heat = [m for m in meshes if m is not None]
    result = {}
    if heat:
        units = {cfg["unit"] for (cfg, _), m in zip(plots, meshes) if m is not None and cfg.get("unit")}
        bounds = [m.get_clim() for m in heat]
        low, high = params.get("range", (min(a for a, b in bounds), max(b for a, b in bounds)))
        norm = mpl.colors.Normalize(low, high)
        for mesh in heat:
            mesh.set_norm(norm)
        if not layer and params["legend"]:
            fig.colorbar(heat[0], ax=axes, label=next(iter(units), ""))
        result["range"] = list(heat[0].get_clim())
    result["x"] = list(axes[0].get_xlim())
    if share_y or "panels" not in params:
        result["y"] = list(axes[0].get_ylim())
    if "panels" in params:
        result["panels"] = []
        for ax, (cfg, _), mesh in zip(axes, plots, meshes):
            info = dict(kind=cfg["kind"], x=list(ax.get_xlim()), y=list(ax.get_ylim()))
            if mesh is not None:
                info["range"] = list(mesh.get_clim())
            result["panels"].append(info)
    return fig, result


def main(payload):
    params, plots, presets, out = prepare(payload["input"], payload.get("stdin"))
    fig, result = draw(params, plots)
    if out:
        out.mkdir(parents=True, exist_ok=False)
    else:
        out = Path(tempfile.mkdtemp(prefix="plot-", dir=Path.cwd()))
    image, receipt = out / "plot.png", out / "receipt.json"
    result["image"] = str(image)
    for i, item in enumerate(params.get("panels", [params])):
        if not isinstance(item["data"], str):
            encoded = json.dumps(item["data"], allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
            if len(encoded) > 256 * 1024:
                path = out / f"data-{i}.json"
                with path.open("xb") as file:
                    file.write(encoded)
                item["data"] = str(path)
    content = json.dumps({"preset": presets, "resolved": params, "result": result},
                         allow_nan=False, ensure_ascii=False, indent=2)
    with image.open("xb") as file:
        fig.savefig(file, format="png", transparent=params.get("layer", False))
    with receipt.open("x", encoding="utf-8") as file:
        file.write(content + "\n")
    return {"status": "saved", **result, "receiptFile": str(receipt)}


if __name__ == "__main__":
    try:
        print(json.dumps(main(json.load(sys.stdin)), allow_nan=False))
    except ModuleNotFoundError as exc:
        sys.exit(f"缺少 {exc.name}，按 requirements.txt 安装绘图依赖或设置 PLOT_KIT_PYTHON")
    except KeyError as exc:
        sys.exit(f"缺少字段 {exc}，核对 data、select 与坐标列")
    except (ValueError, OSError, TypeError, IndexError) as exc:
        sys.exit(f"绘图失败：{exc}")
