from concurrent.futures import ThreadPoolExecutor
import os
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image
from mean_server import MeanHistory, record_signature


def clue(value, shape="", unit="coin"):
    return dict(mode="full", text=f"{shape} 均价 {value}", value=value, unit=unit,
                precision=0, quality="", category="", shape=shape)


class MeanHistoryTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = patch.dict(os.environ, LOCALAPPDATA=directory.name)
        env.start()
        self.addCleanup(env.stop)
        self.history = MeanHistory()

    def test_batch_order_repeated_value_and_scope(self):
        a, b, c = clue("512250", "2x2"), clue("11000"), clue("22000")
        self.assertEqual(self.history.record({"candidates": [a, b, c], "latestIndex": 1}), [b, a, c])
        again = dict(clue("51.225", "2x2", unit="wan"), text="同一线索的另一种显示")
        self.assertEqual(self.history.record({"candidates": [again]}), [again, b, c])
        different_scope = clue("512250", "1x1")
        self.assertEqual(self.history.record({"candidates": [different_scope]}), [different_scope, again, b])
        self.assertEqual(MeanHistory().read(), [different_scope, again, b])

    def test_only_successful_messages_are_stored(self):
        initial = clue("512250", "2x2")
        self.history.record({"candidates": [initial]})
        info = {"text": "金色藏品合计 120,000 原币。"}
        self.assertEqual(self.history.record({"candidates": [], "recognizedInfo": True, "message": info["text"]}),
                         [info, initial])
        self.assertEqual(self.history.record({"candidates": [], "message": "识别失败"}), [info, initial])

    def test_clear_drops_saved_and_buffered_entries(self):
        self.history.read([clue("123000")])
        self.history.pending = [clue("456000")]
        self.history.clear()
        self.assertEqual(self.history.read(), [])
        self.assertEqual(MeanHistory().read(), [])

    def test_watch_ignores_board_and_countdown_but_not_the_price(self):
        im = Image.new('RGB', (1920, 1080), '#171717')
        self.assertIsNone(record_signature(im))
        im.paste('#feee00', (1020, 35, 1280, 97))
        im.paste('#ffa933', (1550, 185, 1710, 215))
        sig = record_signature(im)
        self.assertTrue(sig)
        im.paste('white', (0, 0, 1000, 1080))
        self.assertEqual(record_signature(im), sig)
        im.paste('black', (1650, 185, 1655, 215))
        self.assertNotEqual(record_signature(im), sig)

    def test_independent_writers_preserve_all_three(self):
        entries = [clue(str(n)) for n in (1000, 2000, 3000)]
        with ThreadPoolExecutor(3) as executor:
            list(executor.map(lambda entry: MeanHistory().record({"candidates": [entry]}), entries))
        self.assertCountEqual(MeanHistory().read(), entries)

    def test_storage_error_keeps_records_and_retries(self):
        self.history.path.parent.write_text("目录暂不可用", encoding="utf-8")
        a, b = clue("1000"), clue("2000")
        self.assertEqual(self.history.record({"candidates": [a]}), [a])
        self.assertEqual(self.history.read(), [a])
        self.history.path.parent.unlink()
        self.assertEqual(self.history.record({"candidates": [b]}), [b, a])
        self.assertEqual(MeanHistory().read(), [b, a])


if __name__ == "__main__":
    unittest.main()
