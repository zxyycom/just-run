import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image
from plot import main


class PlotTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def render(self, directory, **options):
        return main({"input": {**options, "outDir": str(self.root / directory)}})

    def test_preset_replay_and_new_destination(self):
        table = self.root / "记录.csv"
        table.write_text("size,score,group\n256,72,A\n512,90,A\n256,80,B\n512,88,B\n", encoding="utf-8")
        first = self.render("chart", data=str(table), kind="line", x={"field": "size"},
                            y={"field": "score"}, series="group", colors=["red", "blue"],
                            preset=["compact", "comparison"], width=1200)
        receipt = json.loads(Path(first["receiptFile"]).read_text(encoding="utf-8"))
        resolved = receipt["resolved"]
        self.assertEqual((resolved["y"]["field"], resolved["y"]["unit"]), ("score", "%"))
        self.assertTrue(resolved["legend"])
        self.assertTrue(table.samefile(resolved["data"]))
        second = self.render("copy", request=first["receiptFile"])
        for result in (first, second):
            self.assertEqual(result["y"], [0, 100])
            with Image.open(result["image"]) as chart:
                self.assertEqual(chart.size, (1200, 540))
                red, _, blue = np.asarray(chart.convert("RGB"), dtype=np.int16).transpose(2, 0, 1)
                # 两条折线都应横跨画幅，零星图例不能替代曲线。
                for line in (red - blue, blue - red):
                    self.assertGreater((line > 100).any(axis=0).sum(), chart.width / 2)
        with self.assertRaises(FileExistsError):
            self.render("chart", request=first["receiptFile"])

        # 在已能重绘的 data 请求上只增加 source，不能静默沿用文件中的旧数据。
        mixed = self.root / "mixed.json"
        mixed.write_text(json.dumps({**resolved, "source": {"$image.measure": {}}}), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "source"):
            self.render("mixed", request=str(mixed))
        self.assertFalse((self.root / "mixed").exists())

    def test_grouped_lines_do_not_connect_across_missing_samples(self):
        # 交错写入两条轨迹。上方 A 缺中点，下方 B 连续；各自两端都有数据。
        rows = [{"time": t, "v": v, "track": name} for t, a in [(1, 3), (2, 3), (5, None), (8, 3), (9, 3)]
                for name, v in [("A", a), ("B", 1)]]
        result = self.render("lines", kind="line", data=rows, series="track", layer=True,
                             width=100, height=80, x={"field": "time", "domain": [0, 10]},
                             y={"field": "v", "domain": [0, 4]})
        with Image.open(result["image"]) as image:
            alpha = image.getchannel("A")
            self.assertIsNotNone(alpha.crop((5, 15, 15, 25)).getbbox())
            self.assertIsNotNone(alpha.crop((85, 15, 95, 25)).getbbox())
            self.assertIsNone(alpha.crop((30, 10, 70, 50)).getbbox())
            self.assertIsNotNone(alpha.crop((25, 55, 35, 65)).getbbox())

    def test_vector_layer_retains_source_coordinates(self):
        params = dict(kind="vector", layer=True, width=128, height=80,
                      x={"domain": [0, 128]}, y={"domain": [80, 0]})
        with self.assertRaisesRegex((KeyError, ValueError), "dx"):
            self.render("missing", **params, data=[dict(x=10, y=15, magnitude=40)])
        result = self.render("layer", **params, data=[dict(x=10, y=15, dx=40, dy=0),
                                                    dict(x=90, y=60, dx=None, dy=None)])
        with Image.open(result["image"]) as image:
            left, top, right, bottom = image.getchannel("A").getbbox()
            self.assertAlmostEqual(left, 10, delta=1)
            self.assertAlmostEqual(right, 50, delta=1)
            self.assertAlmostEqual((top + bottom) / 2, 15, delta=1)

    def test_short_opposite_vectors_on_full_hd_layer(self):
        # 三个起点横坐标相同。比较各行实际着色范围，不规定箭头形状或静止点样式。
        rows = [dict(x=960, y=y, dx=dx, dy=0) for y, dx in [(200, 4), (540, -4), (880, 0)]]
        result = self.render("short", kind="vector", data=rows, layer=True, width=1920, height=1080,
                             x={"domain": [0, 1920]}, y={"domain": [1080, 0]})
        with Image.open(result["image"]) as image:
            alpha = image.getchannel("A")
            for row in rows:
                y, dx = row["y"], row["dx"]
                bounds = alpha.crop((0, y - 20, 1920, y + 20)).getbbox()
                if dx == 0 and bounds is None:
                    continue
                self.assertIsNotNone(bounds, row)
                left, _, right, _ = bounds
                self.assertAlmostEqual((left + right) / 2, 960 + dx / 2, delta=1, msg=row)

    def test_single_spectrum_column_has_width_and_visible_energy(self):
        # 时间轴不能从一列推断步长；色标固定，上半部 0.75 比下半部 0.25 亮。
        for name, options, domain in [("hop", {"xStep": 0.25}, [1.875, 2.125]),
                                      ("default", {}, [1.5, 2.5])]:
            with self.subTest(name=name):
                data = dict(x=[2], y=[100, 200], values=[[0.25], [0.75]], **options)
                result = self.render(name, kind="spectrogram", data=data, legend=False, cmap="gray",
                                     range=[0, 1], width=480, height=320)
                self.assertEqual(result["x"], domain)
                with Image.open(result["image"]) as image:
                    gray = np.asarray(image.convert("L"), dtype=np.int16)
                    # 两块色带应占据可见面积且高频在上，不依赖坐标轴字体和留白。
                    high, low = (np.where(np.abs(gray - tone) <= 3)[0] for tone in (191, 64))
                    self.assertGreater(high.size, gray.size / 8)
                    self.assertGreater(low.size, gray.size / 8)
                    self.assertLess(np.median(high), np.median(low))

    def test_flow_series_maps_three_frame_pairs_to_two_region_rows(self):
        # 四帧产生三个起点。分区 2 中间缺测；零位移则必须有色，不是透明空格。
        rows = [dict(time=t, region=r, magnitude=v) for t, r, v in [
            (0.04, 1, 0), (0.04, 2, 4), (0.08, 1, 2), (0.08, 2, None), (0.12, 1, 4), (0.12, 2, 0),
        ]]
        result = self.render("flow", kind="heatmap", data={"series": rows}, select="series",
                             width=90, height=60, layer=True, cmap="gray", range=[0, 4],
                             x={"domain": [0.02, 0.14]}, y={"domain": [0.5, 2.5]})
        with Image.open(result["image"]) as image:
            gray = image.convert("LA")
            for y, expected in [(15, [255, None, 0]), (45, [0, 128, 255])]:
                for x, value in zip((15, 45, 75), expected, strict=True):
                    color, alpha = gray.getpixel((x, y))
                    self.assertEqual(alpha, 0 if value is None else 255)
                    if value is not None:
                        self.assertAlmostEqual(color, value, delta=1)

    def test_matrix_cell_edges_from_data_or_explicit_axes(self):
        matrix = dict(x=[2, 2.25], y=[100, 200], values=[[0.25, None], [1, 0.5]])
        result = self.render("audio", data=matrix, kind="spectrogram")
        self.assertEqual(result["x"], [1.875, 2.375])
        self.assertEqual(result["y"], [50, 250])
        self.assertEqual(result["range"], [0.25, 1.0])

        # 格心只在坐标轴上给出；单格默认跨度为 1。
        cell = self.render("cell", kind="heatmap", data={"values": [[1]]},
                           x={"values": [2]}, y={"values": [3]})
        self.assertEqual(cell["x"], [1.5, 2.5])
        self.assertEqual(cell["y"], [2.5, 3.5])

    def test_flow_panels_share_coordinate_union_and_color_across_files(self):
        # 只有 t=2 的值相同，但在各自的局部色标中分别是最大值、最小值。
        a = [dict(time=1, region=1, magnitude=0), dict(time=2, region=1, magnitude=2)]
        b = [dict(time=2, region=2, magnitude=2), dict(time=3, region=2, magnitude=4)]
        table = self.root / "series.json"
        table.write_text(json.dumps(b), encoding="utf-8")
        result = self.render("compare", kind="heatmap", select="series", cmap="gray", legend=False,
                             panels=[{"data": {"series": a}}, {"data": {"series": str(table)}}])
        self.assertEqual((result["x"], result["y"], result["range"]), ([0.5, 3.5], [0.5, 2.5], [0, 4]))
        self.assertEqual(len(result["panels"]), 2)
        for panel in result["panels"]:
            for key in ("x", "y", "range"):
                self.assertEqual(panel[key], result[key])
        with Image.open(result["image"]) as image:
            gray = np.asarray(image.convert("L"))
            # 同一时间格在两面板的横向范围相同；排除零散刻度文字。
            spans = []
            for half in np.array_split(gray, 2):
                columns = np.flatnonzero(((half >= 126) & (half <= 129)).sum(axis=0) > len(half) / 6)
                self.assertGreater(len(columns), image.width / 5)
                spans.append((columns[0], columns[-1]))
            np.testing.assert_allclose(spans[0], spans[1], atol=1)
        receipt = json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))
        self.assertTrue(table.samefile(receipt["resolved"]["panels"][1]["data"]))

    def test_waveform_and_spectrum_mark_the_same_original_time(self):
        spectrum = dict(x=[2, 2.5], y=[100, 200], values=[[0, 1], [1, 0]], xUnit="s", yUnit="Hz")
        samples = [dict(time=1, value=-1), dict(time=4, value=1)]
        result = self.render("sync", shareY=False, x={"domain": [1, 4], "unit": "s"},
                             cmap="gray", colors=["black"], legend=False,
                             events=[dict(time=2, label="hit")], panels=[
                                 dict(kind="waveform", data=samples, y={"domain": [-1, 1]}),
                                 dict(kind="spectrogram", data=spectrum)])
        self.assertEqual([p["y"] for p in result["panels"]], [[-1, 1], [50, 250]])
        self.assertEqual([p["x"] for p in result["panels"]], [[1, 4], [1, 4]])
        with Image.open(result["image"]) as image:
            rgb = np.asarray(image.convert("RGB"), dtype=np.int16)
            # 波形和频谱都是灰阶，只有事件线带色。2 s 在 [1, 4] 的三分之一处。
            marker = np.ptp(rgb, axis=2) > 50
            positions = []
            for half in np.array_split(marker, 2):
                counts = half.sum(axis=0)
                self.assertGreater(counts.max(), len(half) / 6)
                positions.append(int(counts.argmax()))
            self.assertAlmostEqual(*positions, delta=1)
            self.assertAlmostEqual(positions[0] / image.width, 1 / 3, delta=0.08)

    def test_select_through_external_pairs_keeps_only_replay_reference(self):
        folder = self.root / "flow"
        folder.mkdir()
        inline = [dict(x=2, y=3, dx=1, dy=0)]
        external = [dict(x=2, y=30, dx=-1, dy=0)]
        (folder / "vectors.json").write_text(json.dumps(external), encoding="utf-8")
        pairs = folder / "pairs.json"
        pairs.write_text(json.dumps([dict(vectors=inline), dict(vectors="vectors.json")]), encoding="utf-8")
        data = {"pairs": "flow/pairs.json"}
        result = self.render("vectors", baseDir=str(self.root), kind="vector", shareY=False,
                             panels=[dict(data=data, select=f"pairs.{i}.vectors") for i in (0, 1)])
        receipt = json.loads(Path(result["receiptFile"]).read_text(encoding="utf-8"))
        first, second = receipt["resolved"]["panels"]
        self.assertTrue(pairs.samefile(first["data"]))
        self.assertEqual(first["select"], "0.vectors")
        self.assertTrue((folder / "vectors.json").samefile(second["data"]))
        replay = self.render("vector-copy", request=result["receiptFile"])
        for rendered in (result, replay):
            top, bottom = rendered["panels"]
            self.assertTrue(top["y"][0] <= 3 <= top["y"][1])
            self.assertLess(top["y"][1], bottom["y"][0])
            self.assertTrue(bottom["y"][0] <= 30 <= bottom["y"][1])
        with self.assertRaisesRegex(ValueError, r"pairs\.2\.vectors"):
            self.render("bad", baseDir=str(self.root), data=data, select="pairs.2.vectors", kind="vector")

    def test_shared_units_cannot_hide_conflicting_matrix_units(self):
        first = dict(x=[1], y=[1], values=[[1]], xUnit="s", yUnit="Hz", unit="FS")
        for field, unit, reason in [("xUnit", "ms", "x.*单位|单位.*x"),
                                    ("yUnit", "kHz", "y.*单位|单位.*y"), ("unit", "dB", "色标")]:
            with self.subTest(field=field):
                with self.assertRaisesRegex(ValueError, reason):
                    self.render(field, kind="heatmap", x={"unit": "s"}, y={"unit": "Hz"}, unit="FS",
                                panels=[dict(data=first), dict(data={**first, field: unit})])
                self.assertFalse((self.root / field).exists())

    def test_incompatible_units_do_not_silently_share_a_colorbar(self):
        with self.assertRaisesRegex(ValueError, "色标"):
            self.render("conflict", kind="heatmap", panels=[
                dict(data=[[1]], unit="px/s"), dict(data=[[3]], unit="px/pair")])
        self.assertFalse((self.root / "conflict").exists())


if __name__ == "__main__":
    unittest.main()
