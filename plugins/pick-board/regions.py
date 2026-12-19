"""只在导出点、框时读取原图尺寸；与浏览器使用相同的 EXIF 转正方向。"""
import json
import math
import sys
from functools import lru_cache

from PIL import Image


@lru_cache(maxsize=None)
def oriented_size(file):
    with Image.open(file) as source:
        width, height = source.size
        if source.getexif().get(274) in (5, 6, 7, 8):
            return height, width
        return width, height


def point_span(pixel, size, limit):
    # 贴边先平移，原图这一轴不足时才缩短。右端不含。
    length = min(size, limit)
    start = min(max(0, pixel - length // 2), limit - length)
    return start, start + length


def project(region, point_size):
    a = region.pop("annotation")
    w, h = oriented_size(region["file"])
    left = min(w - 1, math.floor(round(a["x"] * w, 9)))
    top = min(h - 1, math.floor(round(a["y"] * h, 9)))
    if a["type"] == "rect":
        right = min(w, math.ceil(round((a["x"] + a["w"]) * w, 9)))
        bottom = min(h, math.ceil(round((a["y"] + a["h"]) * h, 9)))
        region["crop"] = [left, top, max(left + 1, right), max(top + 1, bottom)]
    else:
        region["point"] = [left, top]
        if point_size is not None:
            x0, x1 = point_span(left, point_size, w)
            y0, y1 = point_span(top, point_size, h)
            region["crop"] = [x0, y0, x1, y1]
    return region


if __name__ == "__main__":
    results = []
    request = json.load(sys.stdin)
    for region in request["regions"]:
        try:
            results.append(project(region, request.get("pointSize")))
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            # 只在原图读取失败时向调用方提供可展示的诊断，不带路径和批注正文。
            print(f"无法读取图片 {region['id']}：{type(error).__name__}", file=sys.stderr)
            sys.exit(3)
    json.dump(results, sys.stdout)
