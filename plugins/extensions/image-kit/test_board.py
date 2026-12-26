"""从插件目录执行 python -B -m unittest -v test_board。"""

import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest

from PIL import Image, ImageChops, ImageDraw

from main import execute, prepare, run
from board import options_for


class BoardTest(unittest.TestCase):
    def test_locate_with_standard_library_only(self):
        source = dict(id="M02", file="missing.png", size=[200, 100], crop=[20, 10, 100, 50])
        item = dict(id=source["id"], crop=source["crop"], rect=[5, 8, 45, 28], role="detail")
        receipt = self.root / "receipt.json"
        receipt.write_text(json.dumps(dict(op="board", images=[source], pages=[dict(items=[item])])), encoding="utf-8")
        packet = dict(op="locate", input=dict(receiptFile=str(receipt), point=[9, 11]))
        # 忽略 PYTHONPATH 和 site-packages，原件也不在场。
        result = subprocess.run([sys.executable, "-BES", "-X", "utf8", Path(__file__).with_name("main.py")],
                                input=json.dumps(packet), capture_output=True, encoding="utf-8", cwd=self.root)
        self.assertEqual(result.returncode, 0, result.stderr)
        located = json.loads(result.stdout)
        self.assertEqual(located["hits"][0]["point"], [28, 16])
        self.assertEqual(located["images"], [dict(id="M02", file="missing.png", crop=source["crop"])])

    def test_quality_preference_precedes_presets_and_explicit_output(self):
        def quality(request, preference=None):
            return options_for(request, preference)[1]["output"]["quality"]

        self.assertEqual(quality({}), 80)
        self.assertEqual(quality({}, 65), 65)
        preset = {"preset": "print", "presets": {"print": {"output": {"quality": 73}}}}
        self.assertEqual(quality(preset, 65), 73)
        self.assertEqual(quality({**preset, "output": {"quality": 92}}, 65), 92)

    def test_process_packet_quality_reaches_receipt(self):
        Image.new("RGB", (8, 8)).save(self.root / "source.png")
        result = execute({"op": "board", "input": {"baseDir": str(self.root), "images": ["source.png"]}, "quality": 65})
        receipt = json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))
        self.assertEqual(receipt["effective"]["output"]["quality"], 65)

    def test_supplement_uses_the_already_loaded_request(self):
        Image.new("RGB", (8, 8)).save(self.root / "source.png")
        source = self.root / "job.json"
        source.write_text('{"images":["source.png"], "output":{"format":"png"}}', encoding="utf-8")

        def supplement():
            # 只有展开请求后才可补值，补值后不可重读；重复补值也会失败。
            source.unlink()
            return {}

        result = execute({"op": "board", "input": {"request": str(source)}}, supplement)
        self.assertFalse(source.exists())
        receipt = json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))
        self.assertEqual(receipt["effective"]["output"]["quality"], 80)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def call(self, op, **data):
        return run(prepare(op, dict(data, baseDir=str(self.root))))

    def board(self, **data):
        result = self.call("board", **data)
        return result, json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))

    def pages_for(self, sizes, **options):
        # 同尺寸共用一份无标记原图；按回执核对最终画布和原图位置。
        images = []
        for width, height in sizes:
            file = self.root / f"{width}x{height}.png"
            if not file.exists():
                Image.new("RGB", (width, height)).save(file)
            images.append(file.name)
        _, record = self.board(images=images, label={"content": "none"}, **options)
        return record["pages"]

    def test_justified_compacts_mixed_aspects_without_upscaling(self):
        page, = self.pages_for([(32, 16), (16, 32)], layout="justified")
        self.assertEqual((page["width"], page["height"]), (40, 16))
        self.assertEqual([item["rect"] for item in page["items"]], [[0, 0, 32, 16], [32, 0, 40, 16]])

    def test_thin_strips_keep_one_pixel_under_edge_limit(self):
        for layout in ("justified", "grid"):
            for size, expected in [((128, 1), (32, 1)), ((1, 128), (1, 32))]:
                with self.subTest(layout=layout, size=size):
                    page, = self.pages_for([size], layout=layout, output={"max_edge": 32})
                    self.assertEqual(page["items"][0]["rect"], [0, 0, *expected])
                    with Image.open(page["file"]) as image:
                        self.assertEqual(image.size, expected)

    def test_channel_presets_keep_custom_hard_limits(self):
        Image.new("RGB", (32, 32)).save(self.root / "square.png")
        custom = {"print": {"output": {"quality": 90, "max_edge": 2600, "max_pixels": 1000000}}}
        _, record = self.board(images=["square.png"], preset=["antigravity", "print"], presets=custom)
        output = record["effective"]["output"]
        self.assertEqual((output["quality"], output["max_edge"], output["max_pixels"]), (90, 2400, 1000000))
        with self.assertRaisesRegex(ValueError, "内置"):
            self.board(images=["square.png"], presets={"codex": {}})

    def test_landscape_and_portrait_can_share_two_columns(self):
        # 两格各 64×64 正好用完像素预算，横竖图都能保住 36 px 短边。
        page, = self.pages_for([(160, 90), (90, 160)], columns=2, min_image_edge=36,
                               output={"max_edge": 128, "max_pixels": 8192})
        self.assertLessEqual(page["width"] * page["height"], 8192)
        self.assertEqual([(r - l, b - t) for l, t, r, b in (it["rect"] for it in page["items"])],
                         [(64, 36), (36, 64)])

    def test_matrix_spans_and_preserves_source_aspect(self):
        squares = [(128, 128)] * 6
        matrix = [[1, 2, 3, 3, 3, i] for i in (4, 5, 6)]
        page, = self.pages_for(squares, layout=matrix, output={"max_width": 120})
        self.assertEqual((page["width"], page["height"]), (120, 60))
        self.assertEqual([(i["id"], i["rect"]) for i in page["items"]], [
            ("01", [0, 20, 20, 40]), ("02", [20, 20, 40, 40]), ("03", [40, 0, 100, 60]),
            ("04", [100, 0, 120, 20]), ("05", [100, 20, 120, 40]), ("06", [100, 40, 120, 60]),
        ])
        mixed = [(90, 160)] * 2 + [(160, 90)] + squares[3:]
        # 6×3 的矩阵，每格 32×18，中间的横图正好覆盖 3×3 格。
        page, = self.pages_for(mixed, layout=matrix, output={"max_width": 192})
        self.assertEqual(page["items"][2]["rect"], [64, 0, 160, 54])
        with self.assertRaisesRegex(ValueError, "矩形"):
            self.pages_for(squares[:2], layout=[[1, 1], [1, 2]])

    def test_output_limits_intersect_allowed_sizes(self):
        squares = [(128, 128)] * 6
        page, = self.pages_for(squares, output=dict(max_width=120, max_height=80, max_pixels=5400))
        self.assertEqual((page["columns"], page["width"], page["height"]), (3, 90, 60))
        sizes = [[128, 128], [192, 108]]
        page, = self.pages_for(squares, output={"sizes": sizes})
        self.assertEqual((page["width"], page["height"]), (192, 108))
        with self.assertRaisesRegex(ValueError, "sizes"):
            self.pages_for(squares, output=dict(sizes=sizes, max_pixels=16383))

    def test_grid_balances_pages_without_violating_either_floor(self):
        squares = [(128, 128)] * 20
        params = dict(layout="grid", min_image_edge=20, output={"sizes": [[64, 64]]})
        for scale, counts, edge in [(0, [7, 7, 6], 21), (0.25, [4] * 5, 32)]:
            with self.subTest(min_scale=scale):
                pages = self.pages_for(squares, min_scale=scale, **params)
                self.assertEqual([len(p["items"]) for p in pages], counts)
                rects = [item["rect"] for p in pages for item in p["items"]]
                self.assertEqual({(r - l, b - t) for l, t, r, b in rects}, {(edge, edge)})
        with self.assertRaisesRegex(ValueError, "01.*77"):
            self.pages_for(squares[:1], min_scale=0.6, **params)

    def test_tile_savings_respect_minimum_edge(self):
        # 128 缩至 120 正好省两列和两行 4 px 图块，短边要求 42 时不能这样缩。
        for edge, tiles in [(40, 900), (42, 1024)]:
            with self.subTest(min_image_edge=edge):
                page, = self.pages_for([(64, 64)] * 9, min_image_edge=edge, cost="tiles", tile=4,
                                       output={"max_edge": 128})
                cols, rows = (page["width"] + 3) // 4, (page["height"] + 3) // 4
                self.assertEqual(cols * rows, tiles)
                for item in page["items"]:
                    left, top, right, bottom = item["rect"]
                    self.assertGreaterEqual(min(right - left, bottom - top), edge)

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
        upstream = dict(images=[], warnings=[{"id": "M01", "image": 2, "status": "missing",
                                             "note": "私有短评"}])
        with self.assertRaises(ValueError) as failure:
            self.call("board", images=upstream, outDir="empty")
        self.assertIn("M01", str(failure.exception))
        self.assertRegex(str(failure.exception), r"\bimage\b\D+2\b")
        self.assertIn("missing", str(failure.exception))
        self.assertNotIn("私有短评", str(failure.exception))
        self.assertFalse((self.root / "empty").exists())

    def test_nonfinite_yaml_frame_is_rejected_before_output(self):
        Image.new("RGB", (8, 8)).save(self.root / "frame.png")
        (self.root / "invalid.yaml").write_text(
            "images: [{file: frame.png, frame: .nan}]\noutDir: invalid\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "有限|frame"):
            self.call("board", request="invalid.yaml")
        self.assertFalse((self.root / "invalid").exists())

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
            self.board(outDir="too-narrow", **params)
        self.assertFalse((self.root / "too-narrow").exists())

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

    def test_byte_split_can_move_past_an_infeasible_matrix_boundary(self):
        # 前两张同组。若在 02 后拆页，03 宽 64 却会落入宽 32 的首格；04 可以单独成页。
        # 原页有 18432 字节独立噪声，前三张合计 15360 字节，留足 PNG 编码余量。
        images = []
        for n, width in enumerate((32, 64, 64, 32), 1):
            file = f"{n}.png"
            pixels = random.Random(n).randbytes(width * 32 * 3)
            Image.frombytes("RGB", (width, 32), pixels).save(self.root / file)
            images.append(dict(file=file, group="pair" if n <= 2 else None))
        _, record = self.board(images=images, layout=[[1, 2, 2, 3, 3, 4]], min_scale=1,
                               label={"content": "none"},
                               output=dict(format="png", max_bytes=17000, sizes=[[192, 32]]))
        self.assertEqual([[it["id"] for it in page["items"]] for page in record["pages"]],
                         [["01", "02", "03"], ["04"]])
        for page in record["pages"]:
            self.assertLessEqual(Path(page["file"]).stat().st_size, 17000)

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

        def placements(receipt):
            return [[(i["id"], i["rect"], i["label"]["text"]) for i in page["items"]]
                    for page in receipt["pages"]]

        self.assertEqual(placements(replay), placements(record))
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
