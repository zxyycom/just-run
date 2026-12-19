"""Render a table or matrix once, keeping the resolved request for replay."""

import csv
import json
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
        import yaml
        doc = yaml.safe_load(content)
        if not isinstance(doc, dict):
            raise ValueError("request 需要 YAML 或 JSON 对象")
        if "resolved" in doc and "result" in doc:
            doc = doc["resolved"]
        options = merge(doc, options)

    presets = options.pop("preset", [])
    if isinstance(presets, str):
        presets = [presets]
    if not isinstance(presets, list):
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
    data = params["data"]
    for key in params.pop("select", "").split("."):
        if key:
            data = data[int(key)] if isinstance(data, list) else data[key]
    if isinstance(data, str):
        path = (base / data).resolve()
        params["data"] = str(path)
        with path.open(encoding="utf-8-sig", newline="") as source:
            data = list(csv.DictReader(source)) if path.suffix.lower() == ".csv" else json.load(source)
    else:
        params["data"] = data
    return params, data, presets, (base / output).resolve() if output else None


def series(ax, rows, cfg):
    if not isinstance(rows, list) or not rows:
        raise ValueError("data 需要非空记录列表")
    x, y = cfg["x"]["field"], cfg["y"]["field"]
    group = cfg.get("series")
    kind = cfg["kind"]
    groups = {}
    for row in rows:
        if row is not None and not isinstance(row, dict):
            raise ValueError("每个数据点需要列名和值")
        key = str(row[group]) if group else None
        groups.setdefault(key, []).append(row)

    if kind == "bar":
        categories = list(dict.fromkeys(str(row[x]) for row in rows))
        index = {key: i for i, key in enumerate(categories)}
        ax.set_xticks(range(len(index)), categories)
    for i, (name, points) in enumerate(groups.items()):
        style = {"label": name, "color": cfg["colors"][i % len(cfg["colors"])]}
        ys = [float("nan") if row is None or row[y] in (None, "") else float(row[y]) for row in points]
        if kind == "bar":
            width = 0.8 / len(groups)
            xs = [index[str(row[x])] + (i - (len(groups) - 1) / 2) * width for row in points]
            ax.bar(xs, ys, width=width, **style)
            continue
        xs = [float("nan") if row is None or row[x] in (None, "") else float(row[x]) for row in points]
        if kind == "vector":
            step = cfg.get("step", 1)
            if type(step) is not int or step <= 0:
                raise ValueError("step 应为正整数")
            factor = float(cfg.get("scale", 1))
            # 纹理不足处没有可靠位移。保留位置，交给 quiver 屏蔽，不能当静止的零向量。
            dx = [float(row["dx"]) * factor if row["dx"] is not None else float("nan") for row in points[::step]]
            dy = [float(row["dy"]) * factor if row["dy"] is not None else float("nan") for row in points[::step]]
            ax.quiver(xs[::step], ys[::step], dx, dy, angles="xy", scale_units="xy", scale=1, **style)
        elif kind == "scatter":
            ax.scatter(xs, ys, **style)
        elif kind in ("line", "trajectory", "waveform"):
            ax.plot(xs, ys, marker=None if kind == "waveform" else "o", markersize=4, **style)
        else:
            raise ValueError(f"未知 kind: {kind}")
    for event in cfg.get("events", []):
        ax.axvline(float(event["time"]), color="#a52d68", linestyle="--", label=event["label"])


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
            cfg = merge({"x": {"values": data["x"], "unit": data.get("xUnit", "")},
                         "y": {"values": data["y"], "unit": data.get("yUnit", "")},
                         "unit": data.get("unit", "")}, cfg)
            data = data["values"]
        matrix = np.asarray(data, dtype=float)
        if matrix.ndim != 2 or not matrix.size or not np.isfinite(matrix).any():
            raise ValueError("热图需要非空数值矩阵，缺测用 null")
        low, high = cfg.get("range", (None, None))
        if "values" in cfg["x"] or "values" in cfg["y"]:
            mesh = ax.pcolormesh(cfg["x"]["values"], cfg["y"]["values"], matrix,
                                 shading="nearest", cmap=cfg["cmap"], vmin=low, vmax=high)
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
