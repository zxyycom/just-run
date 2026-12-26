"""Image Kit 的 JSON 进程入口。文件请求相对文件，直接调用相对 baseDir。"""

import json
from pathlib import Path
import sys


def parse_document(text):
    if not isinstance(text, str):
        raise ValueError("request: - 需要 YAML/JSON 标准输入")
    text = text.lstrip("\ufeff")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        import yaml

        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError as exc:
            mark = getattr(exc, "problem_mark", None)
            where = f"第 {mark.line + 1} 行，第 {mark.column + 1} 列" if mark else "请检查编码"
            raise ValueError(f"YAML 解析失败：{where}") from exc
    # YAML 可能隐式生成日期、集合等对象，不能等到写成品回执时才失败。
    try:
        json.dumps(data, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValueError("请求只接受 JSON 兼容值和有限数值；日期等文本请加引号") from exc
    return data


def prepare(op, input, stdin=None):
    if not isinstance(input, dict):
        raise ValueError("input 应为请求对象")
    data = input.copy()
    directory = data.pop("baseDir", ".")
    if not isinstance(directory, str) or not directory.strip():
        raise ValueError("baseDir 应为非空目录路径")
    base = Path(directory).resolve()
    if "request" in data:
        path = data.pop("request")
        if not isinstance(path, str) or not path.strip():
            raise ValueError("request 应为非空文件路径或 -")
        presets = data.pop("presets", {}) if op == "board" else {}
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
        if op == "board":
            local = data.get("presets", {})
            if not isinstance(presets, dict) or not isinstance(local, dict):
                raise ValueError("presets 需为对象")
            if presets:
                data["presets"] = presets | local
    if not all(isinstance(key, str) for key in data):
        raise ValueError("请求字段名必须为字符串")
    if data.get("op", op) != op:
        raise ValueError(f"op 与动作 {op} 不匹配")
    if "upstreamReceiptFile" in data or "upstreamWarnings" in data:
        raise ValueError("请通过 images 对象的 receiptFile、warnings 提供上游回执和提醒")
    if op in ("locate", "revisit") and ("images" in data or "selection" in data):
        raise ValueError("定位与复看请直接给 receiptFile")
    if "selection" in data:
        if "images" in data:
            raise ValueError("selection 与 images 二选一")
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


def run(request, quality=None):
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

        result = board.run(request, quality)
    elif op in ("measure", "annotate", "compare", "duplicates", "flow"):
        import measurements

        result = measurements.run(request)
    else:
        raise ValueError(f"未知动作 {op}")
    if warnings is not None:
        result["warnings"] = warnings + result.get("warnings", [])
    return result


def execute(packet, supplement=None):
    try:
        packet = packet.copy()
        quality = packet.pop("quality", None)
        if supplement is not None:
            quality = lambda: supplement().get("quality")
        return run(prepare(**packet), quality)
    except Exception as exc:
        sys.exit(f"{type(exc).__name__}: {exc}")


def read_fields():
    print("?", end="", flush=True)
    fields = json.loads(sys.stdin.readline())
    if not isinstance(fields, dict):
        raise ValueError("补充设置应为对象")
    return fields


if __name__ == "__main__":
    if sys.argv[1:] == ["--deferred"]:
        result = execute(json.loads(sys.stdin.readline()), read_fields)
    else:
        result = execute(json.load(sys.stdin))
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
