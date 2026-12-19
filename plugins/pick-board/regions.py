"""只在导出点、框时读取原图尺寸；与浏览器使用相同的 EXIF 转正方向。"""
import json
import math
import sys

from PIL import Image


def project(region):
    a = region.pop("annotation")
    with Image.open(region["file"]) as source:
        w, h = source.size
        if source.getexif().get(274) in (5, 6, 7, 8):
            w, h = h, w
    left = min(w - 1, math.floor(round(a["x"] * w, 9)))
    top = min(h - 1, math.floor(round(a["y"] * h, 9)))
    if a["type"] == "rect":
        right = min(w, math.ceil(round((a["x"] + a["w"]) * w, 9)))
        bottom = min(h, math.ceil(round((a["y"] + a["h"]) * h, 9)))
        region["crop"] = [left, top, max(left + 1, right), max(top + 1, bottom)]
    else:
        region["point"] = [left, top]
    return region


if __name__ == "__main__":
    try:
        json.dump([project(region) for region in json.load(sys.stdin)], sys.stdout)
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        sys.exit(f"无法读取图片：{error}")
