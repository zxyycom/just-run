"""从本目录执行 python -B -m unittest -v test_measurements。"""

import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image, ImageFilter

from main import prepare, run


class MeasurementsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="image-kit-")
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)

    def call(self, op, images, **options):
        request = prepare(op, dict(images=images, baseDir=str(self.base), **options))
        return json.loads(json.dumps(run(request), allow_nan=False))

    def test_oriented_original_and_selection_use_same_pixels_before_compositing(self):
        # 转正后原图底行从左至右为红、白、透明像素中的隐藏灰。
        raw = Image.new("RGBA", (2, 3), "red")
        raw.putpixel((1, 0), (12, 12, 12, 0))
        raw.putpixel((1, 1), (255, 255, 255, 255))
        exif = Image.Exif()
        exif[274] = 6
        raw.save(self.base / "颜色.png", exif=exif)
        crop = [1, 1, 3, 2]
        ref = dict(file=str(self.base / "颜色.png"), id="M07", crop=crop, time=1.25)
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

    def test_upstream_warnings_survive_board_and_measurement(self):
        Image.new("RGB", (64, 64), "red").save(self.base / "a.png")
        warning = {"id": "M02", "image": 1, "status": "missing"}
        upstream = dict(images=["a.png"], receiptFile="original.json", warnings=[warning])
        board = self.call("board", upstream, output={"format": "png", "soft_bytes": 1})
        receipt = json.loads(Path(board["receiptFile"]).read_text(encoding="utf-8"))
        self.assertEqual(Path(receipt["upstreamReceiptFile"]), self.base / "original.json")
        self.assertTrue(any("soft_bytes" in w for w in receipt["warnings"]))
        self.assertEqual(board["warnings"], [warning, *receipt["warnings"]])
        measured = self.call("measure", board)
        self.assertEqual(measured["warnings"], board["warnings"])
        self.assertEqual(measured["upstreamReceiptFile"], board["receiptFile"])
        self.assertTrue(Path(measured["items"][0]["source"]["file"]).samefile(board["images"][0]))

    def test_opt_in_metrics_use_sampled_colors_and_original_alpha(self):
        image = Image.new("RGBA", (12, 10), (255, 0, 0, 0))
        image.paste("white", (4, 3, 8, 7))
        image.putpixel((3, 2), (0, 0, 0, 1))  # 极淡的边缘也要进入原件 alpha 框。
        for x, gray in enumerate((5, 6, 249, 250), 4):
            image.putpixel((x, 3), (gray, gray, gray, 255))
        image.save(self.base / "edge.png")
        image.filter(ImageFilter.GaussianBlur(1)).save(self.base / "soft.png")
        frames = [dict(file="edge.png", time=0), dict(file="soft.png", time=1)]
        result = self.call("measure", frames, background="black", crop=[2, 1, 10, 9],
                           metrics=["sharpness", "exposure", "color", "alphaBounds"])
        item, soft = result["items"]
        self.assertEqual(item["alphaBounds"], [3, 2, 8, 7])
        # 黑底 48 点、纯白 12 点，四个灰阶中只有 5 和 250 计入曝光两端。
        self.assertEqual(item["exposure"], {"darkFraction": 49 / 64, "brightFraction": 13 / 64})
        self.assertEqual(item["color"]["r"], [50] + [0] * 14 + [14])
        self.assertGreater(item["sharpness"], soft["sharpness"])
        self.assertEqual(result["series"][0]["sharpness"], item["sharpness"])
        clear = self.call("measure", ["edge.png"], crop=[0, 0, 2, 2], metrics=["alphaBounds"])["items"][0]
        self.assertIsNone(clear["alphaBounds"])
        self.assertNotIn("sharpness", clear)

    def test_external_tables_keep_keys_count_and_order(self):
        Image.new("L", (48, 32), 23).save(self.base / "a.png")
        frames = [dict(file="a.png", time=t) for t in (2, 1, 4)]
        result = self.call("compare", frames, grid=[48, 32])

        def read_table(key, count):
            self.assertEqual(result[key], result[key + "File"])
            rows = json.loads(Path(result[key]).read_text(encoding="utf-8"))
            self.assertEqual((result[key + "Count"], len(rows)), (count, count))
            return rows

        pairs = read_table("pairs", 2)
        self.assertEqual([(p["from"]["time"], p["to"]["time"]) for p in pairs], [(2, 1), (1, 4)])
        self.assertEqual((result["range"]["from"]["time"], result["range"]["to"]["time"]), (2, 4))
        rows = read_table("series", 3072)
        self.assertEqual([(rows[i]["time"], rows[i]["endTime"], rows[i]["region"])
                          for i in (0, 1535, 1536, -1)], [(2, 1, 1), (2, 1, 1536), (1, 4, 1), (1, 4, 1536)])

    def test_visual_candidates_include_non_adjacent_resizes_but_not_flat_color_collisions(self):
        Image.new("RGB", (40, 40), "red").save(self.base / "a.png")
        Image.new("RGB", (40, 40), "blue").save(self.base / "b.png")
        Image.new("RGB", (20, 20), (250, 0, 0)).save(self.base / "c.png")
        images = ["a.png", "b.png", "c.png"]
        candidate, = self.call("duplicates", images)["pairs"]
        self.assertEqual((candidate["from"]["id"], candidate["to"]["id"]), ("01", "03"))
        self.assertAlmostEqual(candidate["similarity"], 1 - 5 / 255)
        exact, = self.call("duplicates", images + ["a.png"], minSimilarity=1)["pairs"]
        self.assertEqual((exact["from"]["id"], exact["to"]["id"], exact["similarity"]), ("01", "04", 1))
        # 透明区隐藏色不同，逐像素差异仍在，视觉比较应忽略。
        for name, red in [("a", 0), ("b", 255)]:
            Image.new("RGBA", (2, 2), (red, 0, 0, 0)).save(self.base / f"hidden-{name}.png")
        pair, = self.call("compare", ["hidden-a.png", "hidden-b.png"], perceptual=True)["pairs"]
        self.assertEqual((pair["changedPixels"], pair["similarity"]), (4, 1))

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

    def test_pan_compensation_preserves_local_motion_and_source_tracks(self):
        rng = np.random.default_rng(12)
        scene = rng.integers(0, 256, (150, 228), dtype=np.uint8)
        tile = rng.integers(0, 256, (52, 54), dtype=np.uint8)
        # 非循环取景：背景平移 (3,2)，中央贴片额外向右移动 3 px。
        for i, (x, y) in enumerate(((5, 4), (2, 2))):
            frame = scene[y:y + 144, x:x + 216].copy()
            frame[46 + 2*i:98 + 2*i, 81 + 6*i:135 + 6*i] = tile
            Image.fromarray(frame).save(self.base / f"{i}.png")
        frames = [dict(file=f"{i}.png", time=i / 20) for i in range(2)]
        raw = self.call("flow", frames, grid=[3, 3], globalMotion="estimate", step=0)
        result = self.call("flow", frames, grid=[3, 3], globalMotion="compensate", step=24, tracks=[[108, 72]])
        pair = result["pairs"][0]
        self.assertAlmostEqual(raw["series"][0]["dx"], 3, delta=0.1)
        self.assertAlmostEqual(raw["series"][0]["globalDy"], 2, delta=0.1)
        self.assertAlmostEqual(pair["globalMotion"]["dx"], 3, delta=0.1)
        self.assertAlmostEqual(pair["globalMotion"]["dy"], 2, delta=0.1)
        self.assertLess(result["series"][0]["magnitude"], 0.1)
        self.assertAlmostEqual(result["series"][4]["dx"], 3, delta=0.4)
        arrows = [v for v in pair["vectors"] if 94 <= v["x"] <= 122 and 58 <= v["y"] <= 86]
        self.assertTrue(arrows, "贴片内部应有采样向量")
        for arrow in arrows:
            self.assertAlmostEqual(arrow["dx"], 3, delta=0.2)
            self.assertAlmostEqual(arrow["dy"], 0, delta=0.2)
        tracked = result["tracks"][0][1]
        self.assertAlmostEqual(tracked["x"], 114, delta=0.2)
        self.assertAlmostEqual(tracked["y"], 74, delta=0.2)

    def test_missing_motion_and_external_vectors_are_not_silent_zeroes(self):
        Image.new("L", (32, 32), "white").save(self.base / "flat.png")
        frames = [dict(file="flat.png", time=t) for t in (0, 0.05)]
        result = self.call("flow", frames, tracks=[[16, 16]], step=1, globalMotion="compensate")
        pair = result["pairs"][0]
        self.assertIsNone(pair["globalMotion"]["dx"])
        self.assertEqual(pair["regions"][0]["validPixels"], 0)
        self.assertIsNone(pair["regions"][0]["magnitude"])
        self.assertIsNone(result["tracks"][0][-1]["x"])
        self.assertEqual(pair["vectors"], pair["vectorsFile"])
        vectors = json.loads(Path(pair["vectors"]).read_text(encoding="utf-8"))
        self.assertEqual((pair["vectorsCount"], len(vectors)), (1024, 1024))
        self.assertEqual((vectors[-1]["x"], vectors[-1]["y"], vectors[-1]["dx"]), (31, 31, None))


if __name__ == "__main__":
    unittest.main()
