"""从本目录执行 python -B -m unittest -v test_measurements。"""

import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image

import measurements


class MeasurementsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="image-kit-")
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)

    def call(self, op, images, **options):
        request = dict(op=op, images=images, baseDir=str(self.base), **options)
        return json.loads(json.dumps(measurements.run(request), allow_nan=False))

    def test_oriented_original_and_selection_use_same_pixels_before_compositing(self):
        # 转正后原图底行从左至右为红、白、透明像素中的隐藏灰。
        raw = Image.new("RGBA", (2, 3), "red")
        raw.putpixel((1, 0), (12, 12, 12, 0))
        raw.putpixel((1, 1), (255, 255, 255, 255))
        exif = Image.Exif()
        exif[274] = 6
        raw.save(self.base / "颜色.png", exif=exif)
        crop = [1, 1, 3, 2]
        ref = dict(file=str(self.base / "颜色.png"), id="M07", crop=tuple(crop), time=1.25)
        points = [[2, 1]]
        direct = self.call("measure", ["颜色.png"], points=points, crop=crop)["items"][0]
        selected = self.call("measure", [ref], points=points, crop=[0, 0, 3, 2],
                             grid=[2, 1], outDir="unused")["items"][0]
        self.assertFalse((self.base / "unused").exists())
        self.assertEqual(selected["source"]["size"], [3, 2])
        self.assertEqual(selected["source"]["id"], "M07")
        for key in ("points", "brightness", "alpha"):
            self.assertEqual(direct[key], selected[key])
        self.assertEqual(direct["points"][0]["rgba"], [12, 12, 12, 0])
        self.assertEqual(direct["brightness"]["mean"], 133.5)
        self.assertEqual(direct["alpha"]["transparent"], 1)
        self.assertEqual([(r["box"], r["brightness"]["mean"]) for r in selected["regions"]],
                         [([1, 1, 2, 2], 255), ([2, 1, 3, 2], 12)])
        composite = self.call("measure", [ref], points=points, background="#204080",
                              views=["blackWhite", "alpha"])["items"][0]
        self.assertEqual(composite["points"][0]["rgba"], [32, 64, 128, 255])
        self.assertEqual(composite["alpha"], direct["alpha"])
        with Image.open(composite["views"]["blackWhite"]) as sides:
            self.assertEqual(sides.getpixel((1, 0)), (0, 0, 0))
            self.assertEqual(sides.getpixel((3, 0)), (255, 255, 255))
        with Image.open(composite["views"]["alpha"]) as alpha:
            self.assertEqual(alpha.getpixel((1, 0)), 0)
        with self.assertRaisesRegex(ValueError, "points"):
            self.call("measure", [ref], points=[[3, 1]])

    def test_compare_alpha_threshold_protection_and_source_bounds(self):
        image = Image.new("RGBA", (6, 4), "black")
        image.save(self.base / "a.png")
        image.putpixel((0, 0), (255, 0, 0, 255))  # 裁区外
        image.putpixel((2, 1), (0, 0, 0, 240))   # 仅 alpha，黑区受保护
        image.putpixel((4, 1), (0, 10, 0, 255))  # 等于阈值
        image.putpixel((3, 2), (0, 0, 40, 255))
        image.save(self.base / "b.png")
        mask = Image.new("L", image.size, 255)
        mask.putpixel((2, 1), 0)
        mask.save(self.base / "mask.png")
        frames = [dict(file=f"{name}.png", time=t) for name, t in zip("abb", [1, 1.25, 2])]
        first, last = self.call("compare", frames, threshold=10, mask="mask.png",
                                crop=[2, 1, 5, 3], views=["diff"])["pairs"]
        self.assertEqual((first["changedPixels"], first["bbox"]), (2, [2, 1, 4, 3]))
        self.assertEqual(first["protected"]["changedPixels"], 1)
        self.assertEqual(first["protected"]["meanDelta"], 15)
        self.assertEqual((last["dt"], last["changedPixels"], last["bbox"]), (0.75, 0, None))
        with Image.open(first["views"]["diff"]) as diff:
            self.assertEqual(diff.getpixel((1, 1)), 40)
        with self.assertRaisesRegex(ValueError, "尺寸"):
            self.call("compare", ["a.png", first["views"]["diff"]])

    def test_scaled_arrow_layer_pastes_at_original_offset_without_overwrite(self):
        original = self.base / "a.png"
        Image.new("RGB", (48, 36), "black").save(original)
        before = original.read_bytes()
        crop = [12, 9, 40, 26]
        arrow = {"type": "arrow", "from": [14, 14], "to": [36, 14], "color": "#ff0000"}
        layer = self.call("annotate", ["a.png"], marks=[arrow], crop=crop,
                          scale=2, layerOnly=True)["items"][0]
        with Image.open(layer["file"]) as image:
            self.assertEqual(image.size, (56, 34))
            self.assertEqual(image.getpixel((48, 10)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((0, 0))[3], 0)
        mark = dict(type="layer", file=layer["file"], box=layer["source"]["crop"])
        result = self.call("annotate", ["a.png"], marks=[mark], outDir="done")["items"][0]
        saved = Path(result["file"])
        with Image.open(saved) as image:
            self.assertEqual(image.getpixel((14, 14)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((36, 14)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((2, 5)), (0, 0, 0, 255))
        content = saved.read_bytes()
        with self.assertRaises(FileExistsError):
            self.call("annotate", ["a.png"], marks=[dict(mark, opacity=0)], outDir="done")
        self.assertEqual(saved.read_bytes(), content)
        self.assertEqual(original.read_bytes(), before)

    def test_signed_flow_uses_input_order_and_only_real_positive_intervals(self):
        pixels = np.random.default_rng(71).integers(0, 256, (88, 112), dtype=np.uint8)
        Image.fromarray(pixels).save(self.base / "a.png")
        Image.fromarray(np.roll(pixels, 4, axis=1)).save(self.base / "b.png")
        options = dict(crop=[8, 4, 104, 84], grid=[2, 1], step=16)
        stills = self.call("flow", ["a.png", "b.png"], **options)["pairs"][0]
        frames = [dict(file=name + ".png", id=f"F{i}", time=t, frame=i)
                  for name, i, t in [("a", 25, 1), ("b", 26, 1.04), ("a", 23, 0.92), ("a", 24, 0.96)]]
        flow = self.call("flow", frames, tracks=[[48, 44]], **options)
        forward, backward, stopped = flow["pairs"]
        self.assertEqual(flow["units"]["displacement"], "px/pair")
        self.assertEqual(flow["units"]["speed"], "px/s")
        # 折线表不得按升序时点重排、合并同幅值或将负时间差换算为速度。
        row = flow["series"][3]
        self.assertEqual((row["region"], row["time"], row["endTime"]), (2, 1.04, 0.92))
        self.assertAlmostEqual(row["magnitude"], 4, delta=0.1)
        self.assertIsNone(row["speed"])
        self.assertEqual(forward["regions"][1]["box"], [56, 4, 104, 84])
        self.assertIsNone(stills["regions"][0]["speed"])
        self.assertAlmostEqual(stills["regions"][0]["dx"], 4, delta=0.1)
        self.assertAlmostEqual(forward["regions"][0]["dx"], 4, delta=0.1)
        self.assertAlmostEqual(forward["regions"][0]["speed"], 100, delta=2)
        self.assertAlmostEqual(backward["regions"][0]["dx"], -4, delta=0.1)
        self.assertIsNone(backward["regions"][0]["speed"])
        self.assertEqual(stopped["regions"][0]["speed"], 0)
        arrow = next(v for v in forward["vectors"] if 32 <= v["x"] < 80 and 28 <= v["y"] < 60)
        self.assertAlmostEqual(arrow["dx"], 4, delta=0.1)
        self.assertAlmostEqual(arrow["dy"], 0, delta=0.1)
        track = flow["tracks"][0]
        self.assertEqual([(p["frame"], p["time"]) for p in track], [(f["frame"], f["time"]) for f in frames])
        self.assertAlmostEqual(track[1]["x"], 52, delta=0.1)
        self.assertAlmostEqual(track[2]["x"], 48, delta=0.1)

    def test_missing_motion_and_external_vectors_are_not_silent_zeroes(self):
        Image.new("L", (32, 32), "white").save(self.base / "flat.png")
        frames = [dict(file="flat.png", time=t) for t in (0, 0.05)]
        result = self.call("flow", frames, tracks=[[16, 16]], step=1)
        pair = result["pairs"][0]
        self.assertEqual(pair["regions"][0]["validPixels"], 0)
        self.assertIsNone(pair["regions"][0]["magnitude"])
        self.assertIsNone(result["tracks"][0][-1]["x"])
        self.assertEqual(pair["vectors"], pair["vectorsFile"])
        vectors = json.loads(Path(pair["vectors"]).read_text(encoding="utf-8"))
        self.assertEqual((pair["vectorsCount"], len(vectors)), (1024, 1024))
        self.assertEqual((vectors[-1]["x"], vectors[-1]["y"], vectors[-1]["dx"]), (31, 31, None))


if __name__ == "__main__":
    unittest.main()
