from unittest import TestCase
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image

from art_match import _resolve_art
from opening import _round_status, read_board
from vision import _classify_icon, _soft_glyph, _solid, glyphs


def cell(col, kind, rarity=None, *, partial=False):
    return dict(row=0, col=col, w=1, h=1, kind=kind, rarity=rarity,
                partial=partial, item_id=None)


class UniversalBoardTests(TestCase):
    def test_ambiguous_equipment_retains_only_a_clear_category(self):
        tied = [(.68, "second", 2), (.74, "first", 2), (.37, "other", 1)]
        self.assertEqual(_resolve_art(tied), (None, 2, .74))
        self.assertIsNone(_resolve_art(tied + [(.65, "near", 0)]))
        self.assertIsNone(_resolve_art([(.63, "weak", 2)]))
        self.assertIsNone(_resolve_art([]))
        self.assertEqual(_resolve_art([(.81, "first", 2), (.68, "second", 2)]),
                         ("first", 2, .81))

    def test_bright_glyph_near_one_edge_does_not_break_a_continuous_rim(self):
        hsv = np.zeros((100, 100, 3), np.uint8)
        v = hsv[:, :, 2]
        v[4:-4, 4:-4] = 180
        v[10:-10, 10:-10] = 100
        v[-18:-13, 30:70] = 148
        self.assertTrue(_solid(hsv))
        v[-10:-4, 30:50] = 100
        self.assertFalse(_solid(hsv))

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

    def test_audio_shape_across_sizes_without_binary_threshold(self):
        # Synthetic low-contrast marks exercise the shape pass without shipping
        # game screenshots. Solid, adjacent, unlabelled rims must stay untyped.
        rgb = np.zeros((1000, 1200, 3), np.uint8)
        rgb.reshape(10, 100, 12, 100, 3)[:, 5:-5, :, 5:-5] = 23
        for col, row, w, h, labelled in [(2, 2, 2, 3, True), (9, 7, 2, 2, True),
                                         (0, 5, 2, 1, True), (4, 2, 2, 3, False)]:
            x, y = col * 100, row * 100
            tile = rgb[y:y+h*100, x:x+w*100]
            tile[4:-4, 4:-4] = (255, 220, 0)
            tile[10:-10, 10:-10] = (137, 112, 12)
            if labelled:
                # Match the fractional alignment of a downsampled board.
                x, y = w*50 - 30, h*50 - 32
                region = tile[y:y+62, x:x+62]
                mask = cv2.resize(glyphs()[0], (62, 62), interpolation=cv2.INTER_LINEAR)[..., None]
                region[:] = region * (1-mask) + 142 * mask
        with Image.fromarray(rgb) as image:
            result = read_board(image)
        self.assertEqual([(i["col"], i["row"], i["w"], i["h"], i["kind"], i["rarity"])
                          for i in result["items"]],
                         [(2, 2, 2, 3, 0, 1), (4, 2, 2, 3, None, 1),
                          (0, 5, 2, 1, 0, 1), (9, 7, 2, 2, 0, 1)])
        self.assertTrue(all(i["item_id"] is None for i in result["items"]))

    def test_soft_glyph_rejects_empty_noise_and_conflicting_votes(self):
        empty = np.full((78, 78, 3), (23, 240, 155), np.uint8)
        self.assertEqual(_soft_glyph(empty), (None, 0.0))
        noise = np.random.default_rng(17).integers(0, 256, empty.shape, dtype=np.uint8)
        self.assertEqual(_soft_glyph(noise), (None, 0.0))
        with patch("vision._glyph", side_effect=[(None, 0), (1, .81), (None, 0), (None, 0)]), \
             patch("vision._soft_glyph", return_value=(0, .95)):
            self.assertEqual(_classify_icon(empty), (None, 0.0))

    def test_round_transition_requires_a_banner_and_zero_purchases(self):
        image = Image.new("L", (1920, 1080))
        self.assertEqual(_round_status(image), {})
        image.paste(255, (740, 48, 766, 76))
        image.paste(255, (790, 48, 846, 76))
        for n in (1, 2, 3):
            digit = Image.new("L", (18, 28))
            digit.paste(255, (0, 0, 18, 6))
            digit.paste(255, (7, 6, 14, 25))
            if n == 1:
                digit.paste(255, (12, 16, 15, 21))
            else:
                digit.paste(255, (0, 20, 12, 25))
                if n == 2:
                    digit.paste(0, (12, 16, 18, 21))
                else:
                    digit.paste(255, (12, 16, 18, 21))
            image.paste(digit, (769, 48))
            image.paste(0, (1395, 910, 1568, 944))
            self.assertEqual(_round_status(image), {"round": n})
            image.paste(255, (1395, 910, 1568, 944))
            self.assertEqual(_round_status(image), {"round": n})
            image.paste(0, (1521, 921, 1527, 932))
            self.assertEqual(_round_status(image), {"round": n, "beforePurchase": True})
        self.assertEqual(_round_status(image.crop((0, 0, 1600, 1080))), {})
