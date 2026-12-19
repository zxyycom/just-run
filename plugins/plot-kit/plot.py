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
    "x": {"field": "x"}, "y": {"field": "y"}, "cmap": "viridis",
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
    if options.get("kind") == "waveform":
        params = merge(params, {"x": {"field": "time", "unit": "s"}, "y": {"field": "value"}})
    for name in presets:
        if name not in PRESETS:
            raise ValueError(f"未知预设 {name}，可选 compact、comparison")
        params = merge(params, PRESETS[name])
    output = options.pop("outDir", None)
    if output is not None and (not isinstance(output, str) or not output.strip()):
        raise ValueError("outDir 应为新目录")
    params = merge(params, options)
    for axis in ("x", "y"):
        spec = params[axis]
        if not isinstance(spec, dict) or not isinstance(spec.get("field"), str):
            raise ValueError(f"{axis}.field 需要列名")
    for side in ("width", "height"):
        if type(params[side]) is not int or not 1 <= params[side] <= 16384:
            raise ValueError(f"{side} 需要 1–16384 的整数像素")
    if not isinstance(params["colors"], list) or not params["colors"]:
        raise ValueError("colors 需要非空颜色数组")
    if not isinstance(params["legend"], bool) or not isinstance(params.get("layer", False), bool):
        raise ValueError("legend 和 layer 需要布尔值")
    data = params["data"]
    if "select" in params:
        select = params.pop("select")
        keys = select.split(".") if isinstance(select, str) else []
        if not keys or not all(keys):
            raise ValueError("select 需要点分隔的字段名或从 0 开始的下标")
        for key in keys:
            if isinstance(data, dict) and key in data:
                data = data[key]
            elif isinstance(data, list) and key.isdecimal() and int(key) < len(data):
                data = data[int(key)]
            else:
                raise ValueError(f"select {select}：找不到字段或有效下标 {key}")
    if isinstance(data, str):
        path = (base / data).resolve()
        params["data"] = str(path)
        with path.open(encoding="utf-8-sig", newline="") as source:
            data = list(csv.DictReader(source)) if path.suffix.lower() == ".csv" else json.load(source)
    else:
        params["data"] = data
    if params["kind"] == "heatmap" and isinstance(data, list) and data and isinstance(data[0], dict):
        for axis, field in (("x", "time"), ("y", "region")):
            if "field" not in options.get(axis, {}):
                params[axis] = {**params[axis], "field": field}
        data = heat_table(data, params)
    return params, data, presets, (base / output).resolve() if output else None


def series(ax, rows, cfg):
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
        categories = list(dict.fromkeys(str(row[x]) for row in rows))
        index = {key: i for i, key in enumerate(categories)}
        ax.set_xticks(range(len(index)), categories)
    def column(points, field):
        return [float("nan") if row is None or row[field] in (None, "") else float(row[field]) for row in points]

    for i, (name, points) in enumerate(groups.items()):
        style = {"label": name, "color": cfg["colors"][i % len(cfg["colors"])]}
        if kind == "vector":
            points = points[::step]

        ys = column(points, y)
        if kind == "bar":
            width = 0.8 / len(groups)
            xs = [index[str(row[x])] + (i - (len(groups) - 1) / 2) * width for row in points]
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
    for event in cfg.get("events", []):
        ax.axvline(float(event["time"]), color="#a52d68", linestyle="--", label=event["label"])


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


def draw(cfg, data):
    import numpy as np
    import matplotlib as mpl
    from matplotlib.figure import Figure
    from matplotlib.backends.backend_agg import FigureCanvasAgg

    mpl.rcParams["font.sans-serif"] = ["Microsoft YaHei", "Noto Sans CJK SC", "DejaVu Sans"]
    mpl.rcParams["text.parse_math"] = False
    width, height = cfg["width"], cfg["height"]
    layer = cfg.get("layer", False)
    fig = Figure(figsize=(width / 100, height / 100), dpi=100, layout=None if layer else "constrained")
    FigureCanvasAgg(fig)
    if layer:
        if not all("domain" in cfg[a] for a in ("x", "y")):
            raise ValueError("透明图层需要 x.domain 与 y.domain 指定原图范围")
        ax = fig.add_axes([0, 0, 1, 1])
        ax.set_axis_off()
    else:
        ax = fig.subplots()
        ax.set_title(cfg.get("title", ""))
    result = {}
    if cfg["kind"] in ("heatmap", "spectrogram"):
        if isinstance(data, dict):
            axes = {k: {"values": data[k], "unit": data.get(k + "Unit", ""),
                        "step": data.get(k + "Step", 1)} for k in ("x", "y")}
            cfg = merge({**axes, "unit": data.get("unit", "")}, cfg)
            data = data["values"]
        matrix = np.asarray(data, dtype=float)
        if matrix.ndim != 2 or not matrix.size or not np.isfinite(matrix).any():
            raise ValueError("热图需要非空数值矩阵，缺测用 null")
        low, high = cfg.get("range", (None, None))
        if "values" in cfg["x"] or "values" in cfg["y"]:
            edges = [cell_edges(cfg[k]["values"], cfg[k].get("step", 1)) for k in ("x", "y")]
            mesh = ax.pcolormesh(*edges, matrix, shading="flat", cmap=cfg["cmap"], vmin=low, vmax=high)
        else:
            mesh = ax.imshow(matrix, aspect="auto", interpolation="nearest",
                             origin=cfg.get("origin", "lower"), extent=cfg.get("extent"),
                             cmap=cfg["cmap"], vmin=low, vmax=high)
        if not layer and cfg["legend"]:
            fig.colorbar(mesh, ax=ax, label=cfg.get("unit", ""))
        result["range"] = list(mesh.get_clim())
    else:
        series(ax, data, cfg)
        if not layer:
            ax.grid(axis="y", alpha=0.2)
            if cfg["legend"] and ax.get_legend_handles_labels()[0]:
                ax.legend()
    for key, limits, label in (("x", ax.set_xlim, ax.set_xlabel), ("y", ax.set_ylim, ax.set_ylabel)):
        spec = cfg[key]
        if "domain" in spec:
            low, high = spec["domain"]
            if low == high:
                raise ValueError(f"{key}.domain 两端不能相同")
            limits(low, high)
        if not layer:
            suffix = f' ({spec["unit"]})' if spec.get("unit") else ""
            label(spec.get("label", spec["field"]) + suffix)
            if cfg["ticks"] == "compact" and not (key == "x" and cfg["kind"] == "bar"):
                ax.locator_params(axis=key, nbins=5)
    result.update(x=list(ax.get_xlim()), y=list(ax.get_ylim()))
    return fig, result


def main(payload):
    params, data, presets, out = prepare(payload["input"], payload.get("stdin"))
    fig, result = draw(params, data)
    if out:
        out.mkdir(parents=True, exist_ok=False)
    else:
        out = Path(tempfile.mkdtemp(prefix="plot-", dir=Path.cwd()))
    image, receipt = out / "plot.png", out / "receipt.json"
    result["image"] = str(image)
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
