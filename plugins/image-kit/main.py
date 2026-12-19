"""Image Kit 的 JSON 进程入口。文件请求相对文件，直接调用相对 baseDir。"""

import json
from pathlib import Path
import sys


def parse_document(text):
    text = text.lstrip("\ufeff")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        import yaml

        try:
            return yaml.safe_load(text)
        except yaml.YAMLError as exc:
            mark = getattr(exc, "problem_mark", None)
            where = f"第 {mark.line + 1} 行，第 {mark.column + 1} 列" if mark else "请检查编码"
            raise ValueError(f"YAML 解析失败：{where}") from exc


def prepare(op, input, stdin=None):
    data = dict(input)
    base = Path(data.pop("baseDir", ".")).resolve()
    if "request" in data:
        path = data.pop("request")
        presets = data.pop("presets", {})
        if data:
            raise ValueError("request 路径不能与业务字段混用，请把参数写进请求文件")
        if path == "-":
            base = Path.cwd()
            data = parse_document(stdin)
        else:
            source = (base / path).resolve()
            base = source.parent
            data = parse_document(source.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or "baseDir" in data:
            raise ValueError(f"{path} 应为请求对象；文件或 stdin 内不设 baseDir")
        if presets:
            data["presets"] = {**presets, **data.get("presets", {})}
    if data.get("op", op) != op:
        raise ValueError(f"op 与动作 {op} 不匹配")
    if "upstreamReceiptFile" in data or "upstreamWarnings" in data:
        raise ValueError("请通过 images 对象的 receiptFile、warnings 提供上游回执和提醒")
    if "selection" in data:
        if op in ("locate", "revisit") or "images" in data:
            raise ValueError("selection 与 images 二选一，定位与复看请直接给 receiptFile")
        from board import locate

        selected = locate(data.pop("selection"), base)
        if not selected["images"]:
            raise ValueError("selection 未命中原图")
        data["images"] = selected
    images = data.get("images")
    if isinstance(images, dict):
        if not isinstance(images.get("images"), list):
            raise ValueError("images 槽位需返回数组或 {images: [...]}")
        data["images"] = images["images"]
        if "warnings" in images:
            if not isinstance(images["warnings"], list):
                raise ValueError("images.warnings 必须为数组")
            data["upstreamWarnings"] = images["warnings"]
        if "receiptFile" in images:
            receipt = images["receiptFile"]
            if not isinstance(receipt, str) or not receipt.strip():
                raise ValueError("images.receiptFile 必须为非空路径")
            data["upstreamReceiptFile"] = str((base / receipt).resolve())
    elif isinstance(images, str):
        from board import directory_files

        if not images.strip():
            raise ValueError("images 目录路径不能为空")
        data["images"] = directory_files(base / images)
    return dict(data, op=op, baseDir=str(base))


def run(request):
    request = request.copy()
    warnings = request.pop("upstreamWarnings", None)
    op = request["op"]
    if op == "board" and request.get("images") == [] and warnings:
        # 预检失败没有成品回执，诊断只带定位原图所需的字段。
        issues = [{k: w[k] for k in ("id", "image", "status") if k in w}
                  for w in warnings if isinstance(w, dict) and "status" in w]
        if issues:
            raise ValueError(f"images 没有可拼版的图片；上游 warnings: {json.dumps(issues, ensure_ascii=False)}")
    if op in ("board", "locate", "revisit"):
        import board

        result = board.run(request)
    elif op in ("measure", "annotate", "compare", "duplicates", "flow"):
        import measurements

        result = measurements.run(request)
    else:
        raise ValueError(f"未知动作 {op}")
    if warnings is not None:
        result["warnings"] = warnings + result.get("warnings", [])
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(run(prepare(**json.load(sys.stdin))), ensure_ascii=False, allow_nan=False))
    except Exception as exc:
        sys.exit(f"{type(exc).__name__}: {exc}")
