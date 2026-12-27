from unittest import TestCase
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image

from art_match import _confirm_detail, _resolve_art, match_art
from opening import ICONS, _round_status, read_board
from vision import _classify_icon, _dashed, _groups, _rarity, _soft_glyph, _solid, glyphs


def cell(col, kind, rarity=None, *, partial=False):
    return dict(row=0, col=col, w=1, h=1, kind=kind, rarity=rarity,
                partial=partial, item_id=None)


class UniversalBoardTests(TestCase):
    def test_only_positive_empty_cells_on_uncovered_board_can_clear_marks(self):
        image = Image.new("RGB", (1200, 1000), "#19181b")
        image.paste("#000000", (100, 0, 200, 100))  # masked
        image.paste("#0e1627", (200, 0, 300, 100))  # dim blue
        image.paste("#ca3024", (305, 5, 395, 12))  # partial border
        items = [cell(4, 1, 1, partial=True), dict(cell(5, 3, 2), w=2, h=2)]
        with patch("opening.analyze_frame", return_value=dict(items=items)):
            board = read_board(image, check_screen=False)
            self.assertEqual(set(board["emptyCells"]), set(range(120))-{1, 2, 3, 4, 5, 6, 17, 18})
            self.assertNotIn("emptyCells", read_board(image, record_open=True, check_screen=False))

    def test_ambiguous_equipment_retains_only_a_clear_category(self):
        tied = [(.68, "second", 2), (.74, "first", 2), (.37, "other", 1)]
        self.assertEqual(_resolve_art(tied), (None, 2, .74))
        self.assertIsNone(_resolve_art(tied + [(.65, "near", 0)]))
        self.assertIsNone(_resolve_art([(.63, "weak", 2)]))
        self.assertIsNone(_resolve_art([]))
        self.assertEqual(_resolve_art([(.81, "first", 2), (.68, "second", 2)]),
                         ("first", 2, .81))

    def test_wide_red_card_recognizes_similar_equipment_from_central_emblem(self):
        # The game centres a small, unbadged illustration in a two-cell card.
        for ident in ("Z_024", "Z_025", "Z_026", "Z_045"):
            with self.subTest(ident=ident):
                board = np.full((100, 200, 3), [189, 48, 28], dtype=np.uint8)
                with Image.open(ICONS / (ident + ".webp")) as icon:
                    h = 88
                    w = round(h * icon.width / icon.height)
                    rgb = np.array(icon.convert("RGB").resize((w, h)))
                rgb[round(.72*h):, round(.66*w):] = board[0, 0]
                x = (200-w)//2
                board[6:94, x:x+w] = rgb
                self.assertEqual(match_art(board, (2, 1), 0, ICONS)[:2], (ident, 2))

    def test_detail_requires_agreement_and_a_clear_lead(self):
        board = np.zeros((100, 200, 3), np.uint8)
        choices = [("first", 2), ("second", 2)]
        scores = [(.61, "first", 2), (.57, "second", 2)]
        for local, expected in [([.9, .71], ("first", 2, .9)), ([.9, .87], None),
                                ([.85, .97], None), ([.72, .36], None)]:
            with self.subTest(local=local), patch("art_match._detail_score", side_effect=local):
                self.assertEqual(_confirm_detail(board, ICONS, choices, scores), expected)
        with patch("art_match._detail_score", side_effect=AssertionError):
            self.assertIsNone(_confirm_detail(board, ICONS, choices, [(.46, "first", 2)]))

    def test_bright_glyph_near_one_edge_does_not_break_a_continuous_rim(self):
        hsv = np.zeros((100, 100, 3), np.uint8)
        v = hsv[:, :, 2]
        v[4:-4, 4:-4] = 180
        v[10:-10, 10:-10] = 100
        v[-18:-13, 30:70] = 148
        self.assertTrue(_solid(hsv))
        v[-10:-4, 30:50] = 100
        self.assertFalse(_solid(hsv))

    def test_partial_needs_repeated_dashes_not_a_fragment_of_a_large_outline(self):
        zone = np.zeros((100, 100, 3), np.uint8)
        v = zone[..., 2]
        v[:] = 50
        # Upper-left cell of a dimmed 2x3, with only two intact sides.
        v[4:10, :] = 108
        v[:, 4:10] = 108
        self.assertFalse(_solid(zone))
        self.assertFalse(_dashed(zone))
        # A category icon cut off in the centre is insufficient too.
        v[35:65, 85:] = 170
        self.assertFalse(_dashed(zone))
        v[:] = 50
        for side in (v, v[::-1], v.T):
            for x in range(3, 96, 21):
                side[4:10, x:x+14] = 108
        self.assertFalse(_solid(zone))
        self.assertTrue(_dashed(zone))
        self.assertFalse(_dashed(np.vstack([zone, zone])))

    @staticmethod
    def dark_center_board():
        rgb = np.zeros((1000, 1200, 3), np.uint8)
        rgb.reshape(10, 100, 12, 100, 3)[:, 5:-5, :, 5:-5] = 23
        tile = rgb[400:700, 900:1200]
        tile[4:-4, 4:-4] = (214, 167, 24)
        cv2.circle(tile, (150, 150), 60, (12, 10, 15), -1)
        return rgb, tile

    def test_dark_center_art_matches_the_whole_item_once(self):
        # Use the shipped catalogue card, not a copy of the player's screen.
        rgb, tile = self.dark_center_board()
        with Image.open(ICONS / "S_022.webp") as icon:
            art = np.asarray(icon.convert("RGB"))[5:-5, 2:-2]
        tile[17:-17, 17:-17] = cv2.resize(art, (266, 266))
        self.assertEqual(list(map(len, _groups(cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)))), [8])
        with Image.fromarray(rgb) as image:
            result = read_board(image)
            self.assertIsNone(read_board(image, record_open=True))
        self.assertEqual(result["items"], [
            dict(row=4, col=9, w=3, h=3, kind=1, rarity=1, item_id="S_022", partial=False)])

    def test_hole_requires_unique_art_and_an_unbroken_perimeter(self):
        rgb, tile = self.dark_center_board()
        with Image.fromarray(rgb) as image:
            self.assertIsNone(read_board(image))
            with patch("vision.match_art", return_value=(None, 1, .83)) as match:
                self.assertIsNone(read_board(image))
                match.assert_called_once()
        tile[:100, :100] = 16
        with Image.fromarray(rgb) as image, patch("vision.match_art") as match:
            self.assertIsNone(read_board(image))
            match.assert_not_called()

    def test_dark_center_never_overwrites_an_independent_cell(self):
        rgb, tile = self.dark_center_board()
        tile[96:204, 96:204] = 8
        tile[104:196, 104:196] = (255, 0, 0)
        tile[110:190, 110:190] = (110, 12, 12)
        with Image.fromarray(rgb) as image, patch("vision.match_art", return_value=None) as match:
            result = read_board(image)
        self.assertEqual([call.args[1] for call in match.call_args_list], [(1, 1)])
        self.assertEqual(result["items"], [
            dict(row=5, col=10, w=1, h=1, kind=None, rarity=0, item_id=None, partial=False)])

    def test_dimmed_board_preserves_interiors_and_real_dividing_lines(self):
        hsv = np.zeros((1000, 1200, 3), np.uint8)
        hsv[..., 2] = 19
        # A dimmed blue 2x3 beside a green 3x2 and a grey 2x2.
        for row, col, w, h, hue, sat, fill, grade in (
                (0, 0, 2, 3, 115, 149, 49, 3), (0, 2, 3, 2, 73, 102, 40, 4),
                (0, 5, 2, 2, 0, 0, 54, None)):
            zone = hsv[row*100:(row+h)*100, col*100:(col+w)*100]
            zone[4:-4, 4:-4] = [hue, sat, fill+44]
            zone[10:-10, 10:-10] = [hue, sat, fill]
            zone[10:-10, 98:103, 2] = fill-5
            self.assertEqual(_rarity(zone), grade)
            self.assertTrue(_solid(zone))
        self.assertEqual(sorted(map(len, _groups(hsv))), [4, 6, 6])

    def test_dimmed_glyph_with_even_rim_keeps_its_outline(self):
        hsv = np.zeros((100, 100, 3), np.uint8)
        v = hsv[..., 2]
        v[4:-4, 4:-4] = 97
        v[10:-10, 10:-10] = 53
        v[-18:-13, 30:70] = 166
        self.assertTrue(_solid(hsv))
        v[-10:-4, 30:70] = 53
        self.assertFalse(_solid(hsv))
        self.assertFalse(_dashed(hsv))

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
