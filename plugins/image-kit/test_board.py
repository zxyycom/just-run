"""从插件目录执行 python -B -m unittest -v test_board。"""

import json
from pathlib import Path
import random
import tempfile
import unittest

from PIL import Image, ImageChops, ImageDraw

from board import options_for, panel_for
from layout import paginate
from main import prepare, run


def plan(sizes, **params):
    _, options = options_for(dict(params, label={"content": "none"}))
    panels = [panel_for(dict(size=s, crop=(0, 0, *s), id=f"M{i:02}"), options, None)
              for i, s in enumerate(sizes, 1)]
    return [page for _, page in paginate(panels, [None] * len(sizes), options)]


class LayoutTest(unittest.TestCase):
    def test_justified_compacts_mixed_aspects_without_upscaling(self):
        page, = plan([(320, 160), (160, 320)], layout="justified")
        self.assertEqual([entry["rect"] for entry in page["items"]], [(0, 0, 320, 160), (320, 0, 400, 160)])
        self.assertEqual(page["pixels"], page["area"])

    def test_channel_presets_keep_custom_hard_limits(self):
        _, options = options_for(dict(preset=["antigravity", "print"], presets={
            "print": {"output": {"quality": 90, "max_edge": 2600, "max_pixels": 1000000}}
        }))
        self.assertEqual(options["output"], dict(format="webp", quality=90, max_edge=2400, max_pixels=1000000))
        with self.assertRaisesRegex(ValueError, "内置"):
            options_for(dict(presets={"codex": {}}))

    def test_landscape_and_portrait_can_share_two_columns(self):
        # 横图需 640×360，竖图需 360×640。两格各 640×640 正好用完像素预算。
        page, = plan([(1600, 900), (900, 1600)], columns=2, min_image_edge=360,
                     output={"max_edge": 1280, "max_pixels": 819200})
        self.assertLessEqual(page["width"] * page["height"], 819200)
        self.assertEqual([(r - l, b - t) for l, t, r, b in (it["rect"] for it in page["items"])],
                         [(640, 360), (360, 640)])

    def test_matrix_and_integer_output_limits(self):
        squares = [(2048, 2048)] * 6
        matrix = [[1, 2, 3, 3, 3, i] for i in (4, 5, 6)]
        page, = plan(squares, layout=matrix, output={"max_width": 1200})
        self.assertEqual((page["width"], page["height"]), (1200, 600))
        self.assertEqual([(i["id"], tuple(i["rect"])) for i in page["items"]], [
            ("M01", (0, 200, 200, 400)), ("M02", (200, 200, 400, 400)),
            ("M03", (400, 0, 1000, 600)), ("M04", (1000, 0, 1200, 200)),
            ("M05", (1000, 200, 1200, 400)), ("M06", (1000, 400, 1200, 600)),
        ])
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
        self.assertEqual((page["width"], page["height"]), (2048, 1152))
        with self.assertRaisesRegex(ValueError, "sizes"):
            plan(squares, output=dict(sizes=sizes, max_pixels=2300000))

    def test_floors_balancing_and_tile_boundary(self):
        squares = [(2048, 2048)] * 20
        params = dict(preset="review", min_image_edge=320, output={"sizes": [[1024, 1024]]})
        for scale, counts, edge in [(0, [7, 7, 6], 341), (0.25, [4] * 5, 512)]:
            pages = plan(squares, min_scale=scale, **params)
            self.assertEqual([len(p["items"]) for p in pages], counts)
            rects = [item["rect"] for p in pages for item in p["items"]]
            self.assertEqual({(r - l, b - t) for l, t, r, b in rects}, {(edge, edge)})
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

    def test_justified_can_fit_by_moving_label_inside(self):
        # 90 px 时外置角标会超高；到 96 px 后可内置，仍有可行解。
        Image.new("RGB", (128, 128)).save(self.root / "square.png")
        _, record = self.board(images=["square.png"], layout="justified", min_image_edge=90,
                               label={"content": "id", "small": "outside"},
                               output={"max_width": 100, "max_height": 100})
        page, = record["pages"]
        item, = page["items"]
        self.assertEqual((page["width"], page["height"], item["rect"]), (100, 100, [0, 0, 100, 100]))
        self.assertEqual((item["label"]["position"], item["label"]["text"]), ("inside", "01"))

    def test_all_missing_regions_keep_the_upstream_warning(self):
        upstream = dict(images=[], warnings=[{"id": "M01", "image": 0, "status": "missing"}])
        with self.assertRaises(ValueError) as failure:
            self.call("board", images=upstream, outDir="empty")
        self.assertIn("M01", str(failure.exception))
        self.assertRegex(str(failure.exception), r"\bimage\b\D+0\b")
        self.assertIn("missing", str(failure.exception))
        self.assertFalse((self.root / "empty").exists())

    def test_justified_wrap_and_locate_with_outside_labels(self):
        # 两行宽高比之和都是 3；第一行净宽 300，第二行少一个间距。
        images = []
        for n, width in enumerate([400, 100, 100, 200, 400], 1):
            file = f"{n}.png"
            Image.new("RGB", (width + 10, 210), "red").save(self.root / file)
            images.append(dict(file=file, crop=[10, 10, width + 10, 210], group="set"))
        params = dict(images=images, preset="codex", layout="justified", gap=2, margin=3,
                      label={"position": "outside"}, min_scale=0.5, min_image_edge=50,
                      output=dict(max_width=310, max_height=290, max_pixels=89900))
        result, record = self.board(**params)
        self.assertEqual(record["effective"]["output"]["soft_bytes"], 307200)
        page, = record["pages"]
        self.assertEqual(page["rowCounts"], [3, 2])
        self.assertIn("01 02 03 / 04 05", result["guides"][0])
        self.assertLessEqual(page["pixels"], 89900)
        items = page["items"]
        self.assertEqual([it["id"] for it in items], ["01", "02", "03", "04", "05"])
        self.assertEqual([it["rect"] for it in items[:3]],
                         [[3, 3, 203, 103], [205, 3, 255, 103], [257, 3, 307, 103]])
        ref = dict(receiptFile=result["receiptFile"])
        hit, = self.call("locate", point=[230, 53], **ref)["hits"]
        self.assertEqual((hit["id"], hit["point"]), ("02", (60, 110)))
        self.assertEqual(self.call("locate", point=items[1]["label"]["rect"][:2], **ref)["hits"], [])
        params["output"]["max_width"] = 309
        with self.assertRaisesRegex(ValueError, "同页放不下"):
            self.board(**params)

    def test_byte_split_keeps_groups_and_page_numbers(self):
        # 每张独立噪声包含 3072 字节；固定画布下两张可存，三张不能。
        images = []
        for n, group in enumerate([None, "pair", "pair", None], 1):
            file = f"noise{n}.png"
            Image.frombytes("RGB", (32, 32), random.Random(n).randbytes(3072)).save(self.root / file)
            images.append(dict(file=file, group=group))
        params = dict(layout="justified", min_image_edge=32, label={"content": "none"},
                      output=dict(format="png", max_bytes=7000, sizes=[[128, 32]]))
        result, record = self.board(images=images, **params)
        self.assertEqual(result["pages"], 3)
        self.assertEqual([[it["id"] for it in page["items"]] for page in record["pages"]],
                         [["01"], ["02", "03"], ["04"]])
        for n, (page, file) in enumerate(zip(record["pages"], result["images"], strict=True), 1):
            self.assertEqual((page["page"], page["file"]), (n, file))
            path = Path(file)
            self.assertEqual(page["bytes"], path.stat().st_size)
            self.assertLessEqual(page["bytes"], 7000)
            with Image.open(path) as im:
                self.assertEqual(im.size, (128, 32))
        self.assertGreater(min(a["bytes"] for a in record["repaginations"][0]["attempts"]), 7000)
        hit, = self.call("locate", receiptFile=result["receiptFile"], page=2, point=[40, 4])["hits"]
        self.assertEqual(hit["id"], "03")
        params["output"]["max_bytes"] = 4000
        with self.assertRaisesRegex(ValueError, "pair.*max_bytes=4000"):
            self.board(images=images[:3], outDir="blocked", **params)
        failed = json.loads((self.root / "blocked/receipt.json").read_text(encoding="utf-8"))
        self.assertEqual((failed["status"], failed["failedPage"], failed["failedIds"]),
                         ("partial", 2, ["02", "03"]))
        saved, = failed["pages"]
        self.assertEqual([saved["page"], saved["items"][0]["id"]], [1, "01"])
        self.assertEqual(list((self.root / "blocked").glob("*.png")), [Path(saved["file"])])

    def test_16bit_gray_is_scaled_for_preview_and_measurement_only(self):
        Image.new("I;16", (1, 1), 32768).save(self.root / "gray.png")
        result, _ = self.board(images=["gray.png"], preset="lossless")
        with Image.open(result["images"][0]) as preview:
            self.assertEqual(preview.convert("RGB").getpixel((0, 0)), (128, 128, 128))
        ref = dict(receiptFile=result["receiptFile"], ids=["01"])
        item, = self.call("measure", selection=ref, points=[[0, 0]])["items"]
        self.assertEqual(item["points"][0]["rgba"], [128, 128, 128, 255])
        with Image.open(self.call("revisit", **ref)["images"][0]) as original:
            self.assertEqual(original.getpixel((0, 0)), 32768)

    def test_shared_context_keeps_last_matrix_slot_on_incomplete_page(self):
        Image.new("RGB", (8, 8), "white").save(self.root / "frame.png")
        result, record = self.board(images=["frame.png"] * 3, layout=[[1, 2, 3]], context="shared",
                                    crop=[2, 2, 6, 6], label={"content": "none"}, output={"sizes": [[24, 8]]})
        _, last = record["pages"]
        self.assertEqual([(it["id"], it["role"]) for it in last["items"]], [("03", "image"), ("03", "context")])
        ref = dict(receiptFile=result["receiptFile"], page=2)
        self.assertEqual(self.call("locate", point=[12, 4], **ref)["hits"], [])
        hit, = self.call("locate", point=[20, 4], **ref)["hits"]
        self.assertEqual((hit["id"], hit["role"]), ("03", "context"))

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
        # 原件 (895,490) 落在横线中点，不在斜线上。检查实际编码后的两格，容许有损误差。
        with Image.open(result["images"][0]) as image:
            self.assertEqual(image.size, (page["width"], page["height"]))
            gray = image.convert("L")
            self.assertLess(gray.crop(detail["rect"]).getpixel((84, 54)), 64)
            self.assertGreater(gray.crop(second["rect"]).getpixel((84, 54)), 192)
        ref = dict(receiptFile=result["receiptFile"], box=detail["rect"])
        actual, = self.call("measure", selection=ref, points=[[895, 490]])["items"]
        self.assertEqual((actual["source"]["id"], actual["source"]["crop"]), ("A1", crop))
        self.assertEqual(actual["points"][0]["rgba"], [0, 0, 0, 255])
        ref["box"] = [detail["rect"][0], 0, page["width"], page["height"]]
        self.assertEqual([h["id"] for h in self.call("locate", **ref)["hits"]], ["A1", "B1", "B1"])

    def test_detail_pairs_stay_on_rows_and_unpaired_last_item_is_visible(self):
        Image.new("RGB", (64, 48), "white").save(self.root / "piece.png")
        ids = ["A1", "B1", "A2", "B2", "A3", "B3"]
        items = [dict(file="piece.png", id=key, group=key[1]) for key in ids]
        for count in (6, 5):
            with self.subTest(count=count):
                _, record = self.board(images=items[:count], preset="detail", context="each",
                                       crop=[16, 8, 48, 40], columns=2, output={"max_edge": 192})
                page, = record["pages"]
                details = [it for it in page["items"] if it["role"] == "detail"]
                self.assertEqual([it["id"] for it in details], ids[:count])
                rows = {}
                for item in details:
                    left, top, right, bottom = item["rect"]
                    self.assertTrue(0 <= left < right <= page["width"] and 0 <= top < bottom <= page["height"])
                    rows.setdefault(top, []).append((left, item["id"]))
                self.assertEqual([[key for _, key in sorted(row)] for _, row in sorted(rows.items())],
                                 [["A1", "B1"], ["A2", "B2"], ids[4:count]])

    def test_thin_context_mark_and_lookup_round_outward(self):
        Image.new("RGB", (10, 10), "white").save(self.root / "small.png")
        result, record = self.board(images=["small.png"], crop=[2, 3, 3, 4], context="each",
                                    output={"sizes": [[12, 6]], "format": "png"})
        context, _ = record["pages"][0]["items"]
        # 左侧 6×6 的概览中，[1.2,1.8,1.8,2.4) 覆盖一列两行。
        self.assertEqual(context["markRect"], [1, 1, 2, 3])
        with Image.open(result["images"][0]) as image:
            preview = image.crop(context["rect"])
            self.assertEqual(ImageChops.difference(preview, Image.new("RGB", (6, 6), "white")).getbbox(),
                             (1, 1, 2, 3))
        hit, = self.call("locate", receiptFile=result["receiptFile"], box=[1, 1, 2, 3])["images"]
        self.assertEqual(hit["crop"], [1, 1, 4, 5])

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
        for path, n in zip(pieces["images"], (12, 3, 7), strict=True):
            with Image.open(path) as piece:
                self.assertEqual(piece.getpixel((0, 0)), (n, 1, 0))
        with self.assertRaisesRegex(ValueError, "M99"):
            self.call("locate", ids=["M99"], **ref)

    def test_group_and_explicit_labels_replay(self):
        Image.new("RGB", (64, 48), "white").save(self.root / "secret.png")
        images = [dict(file="secret.png", id=f"M{n:02}", group=g, time=n / 10)
                  for n, g in [(3, "A"), (7, "B"), (12, "B")]]
        custom = {"one": {"output": {"max_edge": 640}}, "two": {"output": {"max_edge": 480}}}
        result, record = self.board(images=images, preset=["review", "two", "one"], presets=custom,
                                    per_page=2, label={"small": "outside"}, output={"max_edge": 512})
        self.assertEqual(record["effective"]["output"]["max_edge"], 480)
        self.assertEqual([[it["label"]["text"] for it in p["items"]] for p in record["pages"]],
                         [["M03"], ["M07", "M12"]])
        _, replay = self.board(images=record["images"], **record["effective"])
        self.assertEqual([p["items"] for p in replay["pages"]], [p["items"] for p in record["pages"]])
        timed, single = self.board(images=images[:1], context="each", label=dict(content="time", small="outside"))
        item, = single["pages"][0]["items"]
        self.assertEqual((item["label"]["text"], item["label"]["position"]), ("00:00:00.300", "outside"))
        miss = self.call("locate", receiptFile=timed["receiptFile"], point=item["label"]["rect"][:2])
        self.assertEqual(miss["images"], [])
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
        self.assertEqual(list((self.root / "attempt").glob("*.webp")), [Path(saved["file"])])
