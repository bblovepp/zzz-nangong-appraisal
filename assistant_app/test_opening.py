import unittest
from unittest.mock import patch

from PIL import Image

from opening import read_opening


def lot(col, kind=1, partial=False):
    return dict(row=1,col=col,w=2,h=1,kind=kind,rarity=None,item_id=None,partial=partial)


class OpeningTests(unittest.TestCase):
    def test_ignore_non_board_and_clue_snips(self):
        for size in [(1920,1080), (1540,215), (1200,1000)]:
            with self.subTest(size=size):
                self.assertIsNone(read_opening(Image.new('RGB',size,'#151515')))

    @patch('opening.analyze_frame')
    def test_record_overlay_and_dashed_clues(self, detect):
        detect.return_value = dict(items=[lot(0),lot(3,partial=True),lot(7,None),lot(9,4),lot(10,4)])
        frame = Image.new('RGB',(1920,1080),'#151515')
        full = read_opening(frame)
        self.assertFalse(full['covered'])
        self.assertEqual([i['col'] for i in full['items']], [0])
        journal = read_opening(frame, True)
        self.assertTrue(journal['covered'])
        self.assertEqual([i['col'] for i in journal['items']], [0])
        detect.return_value = dict(items=[lot(1,2),lot(2,partial=True),dict(lot(5,4),rarity=0)])
        self.assertIsNone(read_opening(frame))
        detect.return_value = dict(items=[lot(10)])
        self.assertIsNone(read_opening(frame, True))
        self.assertEqual(read_opening(frame)['items'][0]['col'],10)
