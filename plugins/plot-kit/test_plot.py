import json
from pathlib import Path
import tempfile
import unittest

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
                            y={"field": "score"}, series="group", preset=["compact", "comparison"], width=1200)
        receipt = json.loads(Path(first["receiptFile"]).read_text(encoding="utf-8"))
        self.assertEqual(first["y"], [0, 100])
        self.assertEqual(receipt["resolved"]["y"], {"field": "score", "unit": "%", "domain": [0, 100]})
        self.assertTrue(receipt["resolved"]["legend"])
        second = self.render("copy", request=first["receiptFile"])
        with Image.open(first["image"]) as chart, Image.open(second["image"]) as copy:
            self.assertEqual(chart.size, (1200, 540))
            self.assertEqual(chart.tobytes(), copy.tobytes())
        with self.assertRaises(FileExistsError):
            self.render("chart", request=first["receiptFile"])

    def test_vector_layer_retains_source_coordinates(self):
        params = dict(kind="vector", layer=True, width=128, height=80,
                      x={"domain": [0, 128]}, y={"domain": [80, 0]})
        with self.assertRaisesRegex(KeyError, "dx"):
            self.render("missing", **params, data=[dict(x=10, y=15, magnitude=40)])
        result = self.render("layer", **params, data=[dict(x=10, y=15, dx=40, dy=0),
                                                    dict(x=90, y=60, dx=None, dy=None)])
        with Image.open(result["image"]) as image:
            left, top, right, bottom = image.getchannel("A").getbbox()
            self.assertAlmostEqual(left, 10, delta=1)
            self.assertAlmostEqual(right, 50, delta=1)
            self.assertAlmostEqual((top + bottom) / 2, 15, delta=1)

    def test_time_frequency_coordinates_and_scale(self):
        matrix = dict(x=[2, 2.25], y=[100, 200], values=[[0.25, None], [1, 0.5]])
        result = self.render("audio", data=matrix, kind="spectrogram")
        self.assertEqual(result["x"], [1.875, 2.375])
        self.assertEqual(result["y"], [50, 250])
        self.assertEqual(result["range"], [0.25, 1.0])


if __name__ == "__main__":
    unittest.main()
