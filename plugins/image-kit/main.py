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
            raise ValueError(f"YAML 解析失败：{exc.problem} {exc.problem_mark}") from exc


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
    if "outDir" in data:
        if not isinstance(data["outDir"], str) or not data["outDir"].strip():
            raise ValueError("outDir 必须为非空路径")
        data["outDir"] = str((base / data["outDir"]).resolve())
    if "selection" in data:
        if op in ("locate", "revisit") or "images" in data:
            raise ValueError("selection 与 images 二选一，定位与复看请直接给 receiptFile")
        from board import locate

        selected = locate(data.pop("selection"), base)
        if not selected["images"]:
            raise ValueError("selection 未命中原图")
        data["images"] = selected["images"]
    return dict(data, op=op, baseDir=str(base))


def run(request):
    op = request["op"]
    if op in ("board", "locate", "revisit"):
        import board

        return board.run(request)
    if op in ("measure", "annotate", "compare", "flow"):
        import measurements

        if isinstance(request.get("images"), str):
            from board import directory_files

            request["images"] = directory_files(Path(request["baseDir"]) / request["images"])
        return measurements.run(request)
    raise ValueError(f"未知动作 {op}")


if __name__ == "__main__":
    try:
        print(json.dumps(run(prepare(**json.load(sys.stdin))), ensure_ascii=False, allow_nan=False))
    except Exception as exc:
        sys.exit(f"{type(exc).__name__}: {exc}")
