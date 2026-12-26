from unittest import TestCase
from unittest.mock import patch

from PIL import Image
from opening import read_board


def cell(col, kind, rarity=None, *, partial=False):
    return dict(row=0, col=col, w=1, h=1, kind=kind, rarity=rarity,
                partial=partial, item_id=None)


class UniversalBoardTests(TestCase):
    def test_ignore_dimmed_dialog(self):
        with patch('opening.analyze_frame') as analyze:
            self.assertIsNone(read_board(Image.new('RGB', (1920, 1080), '#333333')))
            analyze.assert_not_called()

    @patch('opening.analyze_frame')
    def test_categories_hints_and_cut_column(self, detect):
        detect.return_value = {'items': [cell(k, k) for k in range(6)] + [
            cell(6, None, 0), cell(7, 3, 2, partial=True), cell(8, None, partial=True),
            dict(cell(9, 1), w=2), cell(11, 4)]}
        with Image.new('RGB',(1200,1000),'#151515') as im:
            board = read_board(im, True)
            self.assertEqual([a['kind'] for a in board['items'][:6]], list(range(6)))
            self.assertEqual(len(board['items']), 8)
            self.assertIsNone(board['items'][-1]['w'])
            self.assertIsNone(board['items'][-1]['h'])
            self.assertEqual(board['items'][-1]['rarity'], 2)
            full = read_board(im)
            self.assertEqual(len(full['items']), 10)
            self.assertFalse(full['covered'])
