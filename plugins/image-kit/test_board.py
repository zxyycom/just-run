"""从插件目录执行 python -B -m unittest -v test_board。"""

import json
from pathlib import Path
import random
import tempfile
import unittest

from PIL import Image, ImageDraw

from board import options_for, panel_for
from layout import paginate
from main import prepare, run


def plan(sizes, **params):
    _, options = options_for(dict(params, label={"content": "none"}))
    panels = [panel_for(dict(size=s, crop=(0, 0, *s), id=f"M{i:02}"), options, None)
              for i, s in enumerate(sizes, 1)]
    return [page for _, page in paginate(panels, [None] * len(sizes), options)]


class LayoutTest(unittest.TestCase):
    def test_matrix_and_integer_output_limits(self):
        squares = [(2048, 2048)] * 6
        matrix = [[1, 2, 3, 3, 3, i] for i in (4, 5, 6)]
        page, = plan(squares, layout=matrix, output={"max_width": 1200})
        self.assertEqual((page["width"], page["height"], page["area"]), (1200, 600, 560000))
        self.assertEqual(page["items"][2]["rect"], (400, 0, 1000, 600))
        mixed = [(900, 1600)] * 2 + [(1600, 900)] + squares[3:]
        page, = plan(mixed, layout=matrix, output={"max_width": 1200})
        self.assertAlmostEqual(page["width"] / page["height"], 32 / 9, delta=0.02)
        with self.assertRaisesRegex(ValueError, "矩形"):
            plan(squares, layout=[[1, 1], [1, 2]])
        limits = dict(max_width=1200, max_height=800, max_pixels=540000)
        page, = plan(squares, output=limits)
        self.assertEqual((page["columns"], page["width"], page["height"]), (3, 900, 600))
        sizes = [[1536, 1536], [2048, 1152]]
        page, = plan(squares, output=dict(sizes=sizes))
        self.assertEqual(page["width"], 2048)
        with self.assertRaisesRegex(ValueError, "sizes"):
            plan(squares, output=dict(sizes=sizes, max_pixels=2300000))

    def test_floors_balancing_and_tile_boundary(self):
        squares = [(2048, 2048)] * 20
        params = dict(preset="review", min_image_edge=320, output={"sizes": [[1024, 1024]]})
        for scale, counts, edge in [(0, [7, 7, 6], 341), (0.25, [4] * 5, 512)]:
            pages = plan(squares, min_scale=scale, **params)
            self.assertEqual([len(p["items"]) for p in pages], counts)
            self.assertEqual({r - l for p in pages for l, _, r, _ in [i["rect"] for i in p["items"]]}, {edge})
        with self.assertRaisesRegex(ValueError, "M01.*1229"):
            plan(squares, min_scale=0.6, **params)
        for edge, tiles in [(320, 900), (340, 1024)]:
            page, = plan(squares[:9], min_image_edge=edge, cost="tiles", output=dict(max_edge=1024))
            self.assertEqual(page["tiles"], tiles)


class BoardTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def call(self, op, **data):
        return run(prepare(op, dict(data, baseDir=str(self.root))))

    def board(self, **data):
        result = self.call("board", **data)
        return result, json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))

    def test_detail_geometry_to_original_measurement(self):
        crop = [811, 436, 995, 628]
        for n, name in enumerate(("before", "after")):
            im = Image.new("RGB", (1536, 1024), "white")
            ImageDraw.Draw(im).line((840, 490, 950, 490 + n * 38), fill="black", width=4)
            im.save(self.root / f"{name}.png")
        example = Path(__file__).parent / "examples/detail.yaml"
        (self.root / "board.yaml").write_bytes(example.read_bytes())
        result, record = self.board(request="board.yaml")
        page, = record["pages"]
        context, detail, _, second = page["items"]
        self.assertEqual((max(page["width"], page["height"]), detail["scale"], second["scale"]),
                         (1024, [1, 1], [1, 1]))
        l, t, r, b = context["markRect"]
        self.assertLessEqual((r - l) * 2, 184)
        self.assertLessEqual((b - t) * 2, 192)
        ref = dict(receiptFile=result["receiptFile"], box=detail["rect"])
        actual = self.call("measure", selection=ref, points=[[840, 490]])["items"][0]
        direct = self.call("measure", images=["before.png"], crop=crop, points=[[840, 490]])["items"][0]
        self.assertEqual(actual["points"], direct["points"])
        self.assertEqual(actual["brightness"], direct["brightness"])
        ref["box"] = [detail["rect"][0], 0, page["width"], page["height"]]
        self.assertEqual([h["id"] for h in self.call("locate", **ref)["hits"]], ["A1", "B1", "B1"])
        miss = self.call("locate", receiptFile=result["receiptFile"], point=[0, 0])
        self.assertEqual(miss["images"], [])

    def test_directory_snapshot_orientation_and_revisit(self):
        for i in range(18, 0, -1):
            im = Image.new("RGB", (8, 4), (i, 0, 0))
            im.putpixel((7, 0), (i, 1, 0))
            exif = Image.Exif()
            exif[274] = 6
            im.save(self.root / f"帧{i}.png", exif=exif)
        result, record = self.board(images=".")
        self.assertEqual(result["pages"], 2)
        self.assertEqual(Path(record["images"][2]["file"]).name, "帧3.png")
        Image.new("RGB", (8, 4)).save(self.root / "帧0.png")
        (self.root / "board-away").mkdir()
        Path(result["images"][0]).rename(self.root / "board-away/preview.webp")
        ref = {"receiptFile": result["receiptFile"]}
        pieces = self.call("revisit", ids=["12", "03", "07"], crop=[3, 7, 4, 8], **ref)
        for path, n in zip(pieces["images"], (12, 3, 7)):
            with Image.open(path) as piece:
                self.assertEqual(piece.getpixel((0, 0)), (n, 1, 0))
        with self.assertRaisesRegex(ValueError, "M99"):
            self.call("locate", ids=["M99"], **ref)

    def test_group_and_explicit_labels_replay(self):
        Image.new("RGB", (64, 48), "white").save(self.root / "secret.png")
        images = [dict(file="secret.png", id=f"M{n:02}", group=g, time=n / 10)
                  for n, g in enumerate("AABB", 1)]
        custom = {"one": {"output": {"max_edge": 640}}, "two": {"output": {"max_edge": 480}}}
        result, record = self.board(images=images, preset=["review", "two", "one"], presets=custom,
                                    per_page=3, label={"small": "outside"}, output={"max_edge": 512})
        self.assertEqual(record["effective"]["output"]["max_edge"], 480)
        self.assertEqual([len(p["items"]) for p in record["pages"]], [2, 2])
        self.assertEqual([it["label"]["text"] for p in record["pages"] for it in p["items"]],
                         ["M01", "M02", "M03", "M04"])
        _, replay = self.board(images=record["images"], **record["effective"])
        self.assertEqual([p["items"] for p in replay["pages"]], [p["items"] for p in record["pages"]])
        _, single = self.board(images=images[:1], context="each", label=dict(content="time", small="outside"))
        item, = single["pages"][0]["items"]
        self.assertEqual((item["label"]["text"], item["label"]["position"]), ("00:00:00.100", "outside"))
        with self.assertRaisesRegex(ValueError, "outDir"):
            self.board(images=images, outDir=result["outDir"])

    def test_actual_encoded_limit_preserves_completed_pages(self):
        Image.new("RGB", (64, 64), "red").save(self.root / "plain.png")
        Image.frombytes("RGB", (64, 64), random.Random(18).randbytes(12288)).save(self.root / "noise.png")
        with self.assertRaisesRegex(ValueError, "max_bytes"):
            self.board(images=["plain.png", "noise.png"], per_page=1, outDir="attempt",
                       label={"content": "none"}, output=dict(max_bytes=512))
        receipt = json.loads((self.root / "attempt/receipt.json").read_text(encoding="utf-8"))
        self.assertEqual(receipt["status"], "partial")
        saved, = receipt["pages"]
        self.assertEqual(saved["bytes"], Path(saved["file"]).stat().st_size)
        self.assertLessEqual(saved["bytes"], 512)
        self.assertFalse((self.root / "attempt/board-02.webp").exists())
