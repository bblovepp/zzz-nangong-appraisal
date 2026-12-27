import unittest
from unittest.mock import patch

from PIL import Image

from mean_ocr import _from_lines, _reread_record_amounts, parse_mean_text, read_mean_clues, won_reveals


def line(y, text, x=120, height=10):
    return dict(x=x, y=y, bottom=y+height, text=text)


def read_layout(passes, boxes=None):
    image = Image.new("RGB", (320, 200))
    views = [(image, box) for box in boxes or [(0, 0, 320, 200)]*len(passes)]
    with patch("mean_ocr._readings", return_value=views), \
         patch("mean_ocr._reread_record_amounts", return_value=[]), \
         patch("mean_ocr.recognize_frames", return_value=(passes, "")):
        return read_mean_clues(image)


class MeanClueTests(unittest.TestCase):
    def test_journal_events_constrain_board_without_adding_group_prices(self):
        lines = [line(15, "竞拍线索：显示所有A级藏品的轮廓。"),
                 line(42, "个人线索：随机显示1件最高品质的藏品的轮廓。"),
                 line(70, "公共线索：髓机1件占相最多癥品的价值为480,000。")]
        events = [dict(kind="gradeOutlines", value="2"),
                  dict(kind="highestOutline", value=1),
                  dict(kind="largestPrice", value=480000)]
        result = read_layout([lines, lines])
        self.assertEqual(result["boardEvents"], events)
        self.assertFalse(result["candidates"])
        self.assertNotIn("facts", result)
        self.assertNotIn("boardEvents", read_layout([lines, []]))
        other = lines[:2]+[line(70, "公共线索：随机1件占格最多藏品的价值为430,000。")]
        self.assertEqual(read_layout([lines, other])["boardEvents"], events[:2])

    def test_unpurchased_or_ambiguous_clues_do_not_constrain_board(self):
        lines = [line(15, "显示所有A级藏品的轮廓。"),
                 line(36, "个人线索：随机显示1件最高品质的藏品的品类。"),
                 line(58, "公共线索：随机1件占格最多藏品的价值为？"),
                 line(80, "竞拍线索：随机2件占格最多藏品的价值为480,000。")]
        self.assertNotIn("boardEvents", read_layout([lines, lines]))

    def test_round_information_keeps_count_mean_total_and_tiles_distinct(self):
        lines = [line(15, "公共线索：所有S级藏品的平均单件价值为610,384.62。"),
                 line(38, "抢拍线索：所有S级臧品的总数量为13件。"),
                 line(65, "个人线索：所有S级藏品的总占格数为39格。"),
                 line(90, "竞拍线索：所有B级癥品的总数量为3件。"),
                 line(120, "公共线索：珠宝饰品类藏品的总价值为345,000。")]
        result = read_layout([lines, lines])
        self.assertEqual(result["candidates"][0]["value"], "610384.62")
        self.assertEqual([(f["kind"], f["quality"], f["category"], f["value"]) for f in result["facts"]],
                         [("count","1","",13), ("tiles","1","",39), ("count","3","",3), ("total","","4",345000)])

    def test_round_drops_conflicts_sample_prices_and_invalid_counts(self):
        sample = [line(15, "个人线索：随机选择3件"), line(28, "A级藏品的总价值为500,000。"),
                  line(60, "公共线索：所有Z级藏品的总数量为121件。"),
                  line(80, "竞拍线索：所有B级藏品的总数量为3格。"),
                  line(100, "个人线索：所有藏品的总占格数为2格。"),
                  line(125, "公共线索：所有S级藏品的总数量为9件。")]
        other = sample[:-1]+[line(125, "公共线索：所有S级藏品的总数量为8件。")]
        self.assertNotIn("facts", read_layout([sample,other]))

    def test_latest_flash_bid_mean_above_older_gold_mean(self):
        def record(label, subject, amount="592,700。"):
            return [line(20, label + "线索：所有" + subject + "，其平均单件价值为"),
                    line(33, amount),
                    line(82, "个人线索：所有S级藏品的平均单件价值为610,384.62。")]

        first = record("0抢拍", "占格恰好为4格的癥品")
        second = record("枪拍", "占相恰好为4相的品")
        result = read_layout([first, second])
        self.assertEqual(result["latestIndex"], 0)
        self.assertEqual([(c["shape"], c["quality"], c["value"]) for c in result["candidates"]],
                         [("2x2", "", "592700"), ("", "1", "610384.62")])
        self.assertTrue(result["candidates"][0]["text"].startswith("抢拍线索:"))
        second[1] = line(33, "592,100。")
        conflict = read_layout([first, second])
        self.assertIsNone(conflict["latestIndex"])
        self.assertEqual([c["value"] for c in conflict["candidates"]], ["610384.62"])
        self.assertFalse(parse_mean_text("抢拍线索：随机选择4件藏品的平均单件价值为592,700。"))

    def test_wrapped_mean_recovers_clipped_public_label_without_losing_other_clues(self):
        first = [line(20, "共线索：所有占格恰好为6格的臧品，其平均单件价值为"),
                 line(33, "96,678.57。"),
                 line(65, "个人线索：显示珠宝饰品类藏品的轮廓。"),
                 line(90, "竞拍线索：所有C级藏品的总数量为7件。"),
                 line(115, "公共线索：所有C级藏品的总价值为19,400。")]
        second = [line(20, "公共线索：所有占相恰好为6相的品，其平均单件价值为"), *first[1:]]
        result = read_layout([first, second])
        mean, = result["candidates"]
        self.assertTrue(mean["text"].startswith("公共线索:"))
        self.assertEqual((mean["shape"], mean["value"], mean["precision"]), ("a6", "96678.57", 2))
        self.assertEqual(result["latestIndex"], 0)
        self.assertEqual(result["revealed"], ["4"])
        self.assertEqual([(f["kind"], f["value"]) for f in result["facts"]],
                         [("count", 7), ("total", 19400)])

    def test_clipped_label_still_requires_matching_complete_readings(self):
        header = "共线索：所有占格恰好为6格的藏品，其平均单件价值为"
        first = [line(20, header), line(33, "96,678.57。")]
        parsed, = parse_mean_text("0" + header + "96,678.57。")
        self.assertTrue(parsed["text"].startswith("公共线索:"))
        for other in ([], [first[0], line(33, "96,678.51。")],
                      [line(20, header.replace("6格", "4格")), first[1]],
                      [line(20, header.replace("单件", "单")), first[1]]):
            self.assertFalse(read_layout([first, other])["candidates"])
        for prefix in ("共线索：随机选择3件", "随机选择3件共线索："):
            self.assertFalse(parse_mean_text(prefix + "A级藏品的平均单件价值为96,678.57。"))

    def test_small_journal_reread_still_requires_agreement(self):
        image = Image.new("RGB", (1280, 720))
        initial = [line(285, "竞拍线索：所有C级藏品的总数0为7件。", x=747, height=18),
                   line(330, "公共线索：所有C级藏品的总价值为19,4。", x=747, height=18)]
        frames = [(image, (0, 0, 1280, 720))] * 2
        def enlarged(n):
            return [line(773, f"竞拍线索：所有C级藏品的总数量为{n}件。", x=64, height=76),
                    line(963, "公共线索：所有C级藏品的总价值为19,400。", x=64, height=76)]
        for n, expected in ((7, [7, 19400]), (1, [19400])):
            passes = [([initial, initial], ""), ([enlarged(7), enlarged(n)], "")]
            with patch("mean_ocr._readings", return_value=frames), \
                 patch("mean_ocr.recognize_frames", side_effect=passes):
                result = read_mean_clues(image)
            self.assertEqual([f["value"] for f in result["facts"]], expected)
            self.assertFalse(result["candidates"])

    def test_wrapped_one_cell_mean_and_collection_keep_their_own_prices(self):
        public = "公共线索：所有占格恰好为1格的臧品，其平均单件价值为"
        upper = [line(20, public), line(33, "78,945.83。")]
        for name in ("收藏纪念", "收臧纪念", "收癥纪念", "收纪念"):
            lower = line(75, f"个人线索：{name}类臧品的平均单件价值为420,000。")
            with self.subTest(name=name):
                two = upper + [lower]
                result = read_layout([two, two])
                self.assertEqual([(c["shape"], c["category"], c["value"]) for c in result["candidates"]],
                                 [("1x1", "", "78945.83"), ("", "1", "420000")])
                self.assertEqual(result["latestIndex"], 0)

        damaged = [line(20, public.replace("单件价值", "单价值")), upper[1], lower]
        result = read_layout([damaged, damaged])
        self.assertEqual([c["value"] for c in result["candidates"]], ["420000"])
        self.assertIsNone(result["latestIndex"])
        self.assertEqual(parse_mean_text(public + "\n个人线索：420,000。"), [])

    def test_reread_includes_wrapped_amount_only_within_same_card(self):
        # The first line has no price digits. Its '1' is the size, not a price.
        header = line(20, "公共线索：所有占格恰好为1格的藏品，其平均单价值为")
        image = Image.new("RGB", (400, 130))
        for second, expected in ((line(34, "78,945.83。"), True),
                                 (line(75, "78,945.83。"), False),
                                 (line(34, "个人线索：420,000。"), False)):
            with self.subTest(second=second), patch("mean_ocr.recognize_frames", return_value=([], "")) as reader:
                _reread_record_amounts(image, [[header, second]], 120, [])
                self.assertEqual(reader.called, expected)
                if expected:
                    first_view = reader.call_args.args[0][0]
                    self.assertGreater(first_view.height, 40)

    def test_jewelry_name_and_wrapped_decimal_in_record(self):
        for subject in ("珠宝饰品类藏品", "洙宝饰品类癥品", "侏宝饰品类臧品", "宝饰品类品", "床宝饰品类品"):
            with self.subTest(subject=subject):
                clue, = parse_mean_text(f"个人线索：{subject}的平均单恽价值为32，\n908.33。")
                self.assertEqual((clue["category"], clue["value"], clue["precision"]), ("4", "32908.33", 2))
        for sentence in ("饰品类藏品的单件均价为32,908.33。",
                         "其他宝饰品类藏品的单件均价为32,908.33。",
                         "随机选择3件珠宝饰品类藏品的单件均价为32,908.33。",
                         "洙宝饰品类藏品的平均单件价值为32，\n90&33。",
                         "洙宝饰品类藏品的平均单件价值为32，"):
            self.assertEqual(parse_mean_text(sentence), [])

    def test_industrial_goods_record_requires_full_price_and_item_scope(self):
        for scope in ("工业物资藏品", "工物资品", "工韭物资癥品", "工业物资臧品", "工物资藩品"):
            with self.subTest(scope=scope):
                clue, = parse_mean_text(f"个人线索：{scope}的平均单件价值为66,083.33。")
                self.assertEqual((clue["category"], clue["value"], clue["precision"]), ("3", "66083.33", 2))
        for text in ("工业物资藏品的平均单件价值为66,08333。",
                     "工资品的平均单件价值为66,083.33。",
                     "随机选择2件工物资癥品的平均单件价值为66,083.33。",
                     "工业物资藏品的总价值为66,083.33。"):
            self.assertEqual(parse_mean_text(text), [])

    def test_single_snipped_record_rejoins_numeric_continuation(self):
        image = Image.new("RGB", (420, 65))
        first = [line(12, "个人线索：", x=12), line(27, "908.33。", x=12),
                 line(12, "洙宝饰品类癥品的平均单件价值为32，", x=82)]
        views = [(image, (0, 0, 420, 65))] * 2
        with patch("mean_ocr._readings", return_value=views), \
             patch("mean_ocr.recognize_frames", return_value=([first, first], "")):
            result = read_mean_clues(image)
        clue, = result["candidates"]
        self.assertEqual((clue["category"], clue["value"]), ("4", "32908.33"))
        self.assertNotIn("latestIndex", result)

    def test_quality_keeps_decimal_places_and_units(self):
        clue, = parse_mean_text("所有紫色藏品的平均单件价值为128,812.50。")
        self.assertEqual((clue["quality"], clue["value"], clue["precision"]), ("2", "128812.50", 2))
        clue, = parse_mean_text("所有A级藏品的平均单件价值为12.881250万。")
        self.assertEqual((clue["unit"], clue["value"], clue["precision"]), ("wan", "12.881250", 2))

    def test_label_free_snip_requires_two_complete_reads_of_the_decimal(self):
        image = Image.new("RGB", (1000, 80))
        views = [(image, (0, 0, 1000, 80))] * 2
        sentence = "所有A级臧品的平均单件价值为"
        fused = [line(10, sentence + "204，409℃9。")]
        good = [line(10, sentence + "204，409·09。")]
        conflict = [line(10, sentence + "204，409·89。")]
        for extra, expected in (([fused, good], []), ([good, good], ["204409.09"]),
                                ([good, good, conflict], [])):
            with self.subTest(expected=expected), patch("mean_ocr._readings", return_value=views), \
                 patch("mean_ocr.recognize_frames", return_value=([fused, fused], "")), \
                 patch("mean_ocr._reread_record_amounts", return_value=extra) as reread:
                result = read_mean_clues(image)
                reread.assert_called_once()
                self.assertEqual([c["value"] for c in result["candidates"]], expected)
                if expected:
                    self.assertEqual(result["candidates"][0]["quality"], "2")
                    self.assertNotIn("latestIndex", result)

    def test_wide_snip_rereads_fit_windows_ocr_dimensions(self):
        def read(frames, with_layout):
            self.assertTrue(with_layout)
            self.assertTrue(all(max(frame.size) <= 3900 for frame in frames))
            self.assertGreater(len({frame.size for frame in frames}), 1)
            return [[] for _ in frames], ""
        rows = [[line(20, "所有A级藏品的平均单件价值为204，409℃9。", x=0, height=25)]]
        with patch("mean_ocr.recognize_frames", side_effect=read) as recognize:
            _reread_record_amounts(Image.new("RGB", (4000, 72)), rows, 0, [])
            recognize.assert_called_once()

    def test_wrapped_number_and_scope(self):
        clue, = parse_mean_text("个人线索：音像文件类藏品的平均单件价值为736，\n285·71。")
        self.assertEqual((clue["category"], clue["value"]), ("0", "736285.71"))
        clue, = parse_mean_text("所有占格恰好为2格的藏品，\n其平均单件价值为128,812\n.50。")
        self.assertEqual((clue["shape"], clue["value"]), ("a2", "128812.50"))

    def test_scope_and_metric_exclusions(self):
        for line in ["所有藏品占格每格的均价为45,000.17。",
                     "所有紫色藏品的平均占格数为2.13。", "收藏纪念类藏品的总价值为35,000。",
                     "参考估值45,000。", "随机选择3件藏品，其平均单件价值为72,000。",
                     "随机选择3件\nA级藏品的平均单件价值为100,000.00。",
                     "所有占格恰好为3格的藏品，其平均单件价值为30000。",
                     "所有藏品的平均单件价值为？\n6,000"]:
            with self.subTest(line=line):
                self.assertEqual(parse_mean_text(line), [])
        standalone, = parse_mean_text("随机选择3件\n个人线索：所有金色藏品的平均单件价值为50000。")
        self.assertEqual(standalone["quality"], "1")

    def test_distant_numeric_line_does_not_complete_preview(self):
        self.assertEqual(_from_lines([
            dict(text="所有藏品的平均单件价值为", x=10,y=10,bottom=35),
            dict(text="6000", x=10,y=130,bottom=155),
        ]), [])

    def test_pc_purchase_card_and_record_with_dropped_glyph(self):
        for line in ("战术装备类品的平均单件价值为111，\n500。",
                     "个人线索：战术装备类癥品的平均单件价值为111，500。",
                     "战术装备类臧品\n的平均单件价值为111，500。"):
            with self.subTest(line=line):
                clue, = parse_mean_text(line)
                self.assertEqual((clue["category"], clue["quality"], clue["value"]),
                                 ("2", "", "111500"))
        for line in ("所有A级品的平均单件价值为？", "战术装备类品的总价值为111,500。",
                     "战术装备类品的平均单件价值为111，", "类品的平均单件价值为111,500。"):
            self.assertEqual(parse_mean_text(line), [])

    def test_agreement_per_scope(self):
        # One inconsistent decimal should not supplant the other intact clue.
        text = "个人线索：所有金色藏品的平均单件价值为60000。"
        a = "所有紫色藏品的平均单件价值为128,812.50。"
        b = a.replace("812.50", "812.58")
        ocr = [[dict(text=x) for x in (text, value)] for value in (a, a, b)]
        with patch("mean_ocr.recognize_frames", return_value=(ocr, "")):
            result = read_mean_clues(Image.new("RGB", (320, 80)))
        self.assertEqual([c["quality"] for c in result["candidates"]], ["1"])

    def test_purchase_prices_and_unrevealed_means_report_what_is_visible(self):
        purchase = ["本局投入 0", "随机显示2件藏品的品质。", "6,000", "本鸵已购 0/1"]
        hidden = ["所有金色藏品的平均单件价值为？", "6,000"]
        for lines, hint in ((purchase, "购买费用"), (hidden, "问号")):
            with self.subTest(lines=lines):
                readings = [[{"text": line} for line in lines]] * 2
                with patch("mean_ocr.recognize_frames", return_value=(readings, "")):
                    result = read_mean_clues(Image.new("RGB", (320, 80)))
                self.assertEqual(result["candidates"], [])
                self.assertIn(hint, result["message"])

    def test_total_requires_agreement_and_keeps_mean_empty(self):
        def read(passes):
            readings = [[{"text": line} for line in lines] for lines in passes]
            with patch("mean_ocr.recognize_frames", return_value=(readings, "")):
                return read_mean_clues(Image.new("RGB", (320, 80)))

        wrapped = ["音像件类臧品的总价值为2,362,", "500。"]
        clear = ["公共线索：音像文件类品的总价值为2,362,500。"]
        result = read([clear, wrapped])
        self.assertEqual(result["candidates"], [])
        self.assertTrue(result["recognizedInfo"])
        self.assertIn("音像文件类藏品合计 2,362,500 原币", result["message"])
        self.assertIn("件数", result["message"])
        for passes in ([clear, ["音像文件类藏品的总价值为2,363,500。"]],
                       [clear, ["音像文件类藏品的总价值为2,362,"]],
                       [["音像文件类藏品的总价值为？", "6,000。"]] * 2,
                       [["随机选择2件", "音像文件类藏品的总价值为2,362,500。"]] * 2):
            with self.subTest(passes=passes):
                result = read(passes)
                self.assertEqual(result["candidates"], [])
                self.assertNotRegex(result["message"], r"\d")
                self.assertIn("总价", result["message"])
        with_mean = clear + ["战术装备类藏品的平均单件价值为111,500。"]
        result = read([with_mean, with_mean])
        self.assertEqual([c["value"] for c in result["candidates"]], ["111500"])

    def test_record_uses_original_row_after_crop_scale_and_column_order(self):
        header = "所有占格恰好为4格的癥品，其平均单件价值为"
        old = "所有S级藏品的平均单件价值为370,909.09。"
        first = [line(120, old, x=170), line(40, "竞拍线索："), line(55, "225,300。"),
                 line(120, "个人线索："), line(40, header, x=170)]
        second = [dict(x=(l["x"]-90)*2, y=(l["y"]-30)*2, bottom=(l["bottom"]-30)*2,
                       text=l["text"]) for l in reversed(first)]
        result = read_layout([first, second], [(0, 0, 320, 200), (90, 30, 250, 130)])
        self.assertEqual(result["latestIndex"], 0)
        self.assertEqual([(c["value"], c["shape"], c["quality"]) for c in result["candidates"]],
                         [("225300", "2x2", ""), ("370909.09", "", "1")])

    def test_same_scope_in_two_rows_vs_conflicting_readings_in_one_row(self):
        def rows(new, old):
            return [line(110, f"个人线索：所有S级藏品的平均单件价值为{old}。"),
                    line(30, f"竞拍线索：所有S级藏品的平均单件价值为{new}。")]
        matching = rows("120,000", "100,000")
        confirmed = read_layout([matching, matching])
        self.assertEqual([c["value"] for c in confirmed["candidates"]], ["120000", "100000"])
        self.assertEqual(confirmed["latestIndex"], 0)
        for newer in ("120,800", "？", "120,"):
            with self.subTest(newer=newer):
                partial = read_layout([matching, rows(newer, "100,000")])
                self.assertEqual([c["value"] for c in partial["candidates"]], ["100000"])
                self.assertIsNone(partial["latestIndex"])
                self.assertTrue(partial["message"])

    def test_purchase_cards_have_no_timestamp_and_totals_follow_records(self):
        plain = "所有金色藏品的平均单件价值为"
        shop = [line(25, "本局投入 0， 本轮已购 1/1"), line(60, plain+"60000。"),
                line(100, plain+"70000。")]
        result = read_layout([shop, shop])
        self.assertEqual(len(result["candidates"]), 2)
        self.assertNotIn("latestIndex", result)
        old = "个人线索：音像文件类藏品的总价值为100,000。"
        new = "公共线索：音像文件类藏品的总价值为120,000。"
        record = [line(120, old), line(40, new)]
        result = read_layout([record, record])
        self.assertIn("120,000", result["message"])
        self.assertNotIn("100,000", result["message"])
        result = read_layout([record, [line(120, old), line(40, new.replace("120", "121"))]])
        self.assertNotRegex(result["message"], r"\d")
        self.assertNotIn("facts", result)

    def test_isolated_amount_pass_does_not_crop_a_wrapped_random_sample(self):
        rows = [line(10, "随机选择3件"), line(22, "A级藏品的平均单件价值为37，909℃9。")]
        with patch("mean_ocr.recognize_frames") as recognize:
            self.assertEqual(_reread_record_amounts(Image.new("RGB", (320, 200)), [rows], 120, []), [])
            recognize.assert_not_called()

    def test_item_guide_average_explained_without_count_inference(self):
        def guide(amount):
            return [line(20, "980,000", x=140), line(160, "所有癥品平均价值：", x=100),
                    line(160, amount, x=210)]
        result = read_layout([guide("01,260,000"), guide("1,260,000")])
        self.assertEqual(result["candidates"], [])
        self.assertTrue(result["recognizedInfo"])
        self.assertIn("候选藏品的均价 1,260,000 原币", result["message"])
        small = [line(160, "斯有繾品平均价值：", x=100), line(160, "01,260,000", x=210)]
        self.assertIn("1,260,000 原币", read_layout([small, small])["message"])
        result = read_layout([guide("1,260,000"), guide("1,280,000")])
        self.assertIn("图鉴", result["message"])
        self.assertNotRegex(result["message"], r"\d")
        self.assertNotIn("recognizedInfo", result)

    def test_quality_tiles_require_explicit_quality_and_never_fill_item_count_or_price(self):
        z = "个人线索：所有Z级癥品的总占格数为2格。"
        s = "个人线索：所有金色藏品的总占格数为61格。"
        new = [line(20, z), line(65, s)]
        lost_z = [line(20, "个人线索：所有藏品的总占格数为2格。"), line(65, s)]
        result = read_layout([new, lost_z, new, lost_z])
        self.assertEqual(result["candidates"], [])
        self.assertTrue(result["recognizedInfo"])
        self.assertIn("Z 级藏品共占 2 格，S 级藏品共占 61 格", result["message"])
        small = [line(20, z.replace("总占", "恙占")), line(65, s.replace("所有", "斯有"))]
        self.assertIn("Z 级藏品共占 2 格，S 级藏品共占 61 格", read_layout([new, small])["message"])
        only_missing = read_layout([lost_z, lost_z])
        self.assertNotIn("2 格", only_missing["message"])
        mean = line(90, "公共线索：所有A级藏品的平均单件价值为60000。")
        result = read_layout([new+[mean], new+[mean]])
        self.assertEqual([clue["value"] for clue in result["candidates"]], ["60000"])

    def test_latest_tile_total_and_rejection_of_hidden_conflicting_or_wrong_quantity(self):
        new = "个人线索：所有Z级藏品的总占格数为2格。"
        old = "公共线索：所有Z级藏品的总占格数为3格。"
        matching = [line(20, new), line(65, old)]
        result = read_layout([matching, matching])
        self.assertIn("2 格", result["message"])
        self.assertNotIn("3 格", result["message"])
        for text in (new.replace("2格", "？"), new.replace("2格", "121格"), new.replace("2格", "4格")):
            mixed = [line(20, text), line(65, old)]
            result = read_layout([matching, mixed])
            self.assertEqual(result["candidates"], [])
            self.assertNotRegex(result["message"], r"\d")
            self.assertNotIn("recognizedInfo", result)
        counts = [line(20, "个人线索：所有Z级藏品的总数量为2件。")]
        self.assertNotIn("共占", read_layout([counts, counts])["message"])

    def test_whole_category_requires_a_record_and_two_consistent_reads(self):
        rows = [
            line(12, "公共线索·已揭示音像文件品类下全部藏品的完整信息。"),
            line(36, "个人线索：显示收藏纪念类藏品的轮廓。"),
            line(60, "已揭示工韭物资品类不全部臧品的品质和鸵廓。"),
            line(84, "个人线索·显烁战术装类品的驼廓。"),
            line(108, "竞拍线索：已揭示珠宝饰品品类下全部藏品的品质与轮廓。"),
            line(132, "公共线索：所有S级藏品的总占格数为49格。"),
            line(156, "个人线索：服饰日帛类品的平均单件价值为55,338.89。"),
        ]
        result = read_layout([rows, rows])
        self.assertEqual(result["revealed"], ["0", "1", "2", "3", "4"])
        self.assertEqual(result["facts"][0]["value"], 49)
        self.assertEqual(result["candidates"][0]["category"], "5")
        self.assertNotIn("revealed", read_layout([rows, rows[5:]]))
        conflict = [line(12, "公共线索：显示工业物资类藏品的轮廓。"), *rows[5:]]
        self.assertNotIn("0", read_layout([rows, rows, conflict])["revealed"])

    def test_only_outlines_or_complete_information_close_a_category(self):
        rows = [
            line(12, "公共线索：已揭示战术装备品类下全部藏品的品质与品类信息。"),
            line(38, "个人线索：随机显示1件收藏纪念类藏品的轮廓。"),
            line(64, "竞拍线索：已揭示音像文件品类下全部藏品的品质。"),
            line(90, "个人线索：显示所有S级藏品的轮廓。"),
            line(116, "公共线索：随机显示6件藏品的品类。"),
        ]
        self.assertNotIn("revealed", read_layout([rows, rows]))
        card = [line(40, "显示收藏纪念类藏品的轮廓。")]
        self.assertNotIn("revealed", read_layout([card, card]))

    def test_auction_offer_needs_a_green_check_and_matching_category_votes(self):
        frame = Image.new("RGB", (1920, 1080))
        title = "显示收藏纪念类藏品的轮廓。"
        with patch("mean_ocr.recognize_frames") as ocr:
            self.assertEqual(won_reveals(frame), [])
            ocr.assert_not_called()
            # A green rectangle is not the award stamp.
            frame.paste((20, 230, 80), (1670, 300, 1815, 424))
            self.assertEqual(won_reveals(frame), [])
            ocr.assert_not_called()
            frame.paste((0, 0, 0), (1717, 337, 1760, 367))
            ocr.return_value = ([title, ""], "")
            self.assertEqual(won_reveals(frame), [])
            ocr.return_value = ([title, title, "显示工业物资类藏品的轮廓。"], "")
            self.assertEqual(won_reveals(frame), [])
            ocr.return_value = ([title, title, "", ""], "")
            self.assertEqual(won_reveals(frame), ["1"])

    def test_whole_outlines_accept_both_word_orders_and_missing_class_suffix(self):
        rows = [
            line(12, "竞拍线索：显示工业物资藏品的轮廓。"),
            line(36, "个人线索：已揭示音像文件品类下全部藏品的轮廓和品类。"),
            line(60, "公共线索：显示收藏纪念类全部藏品的品类与轮廓。"),
            line(84, "已揭示日用服饰品类下全部藏品的品质与品类信息。"),
            line(108, "个人线索：随机显示战术装备类1件藏品的轮廓。"),
            line(132, "公共线索：显示所有珠宝饰品类藏品的轮廓、品质和品类。"),
        ]
        result = read_layout([rows, rows])
        self.assertEqual(result["revealed"], ["0", "1", "3", "4"])
        self.assertEqual(result["identified"], ["5"])
        other = [line(12, "竞拍线索：已示日服饰品类不全部臧品的品质与品类。"),
                 line(60, "个人线索：随机显示2件藏品的轮廓。")]
        one = read_layout([other, other])
        self.assertEqual(one["identified"], ["5"])
        self.assertNotIn("revealed", one)
        self.assertNotIn("identified", read_layout([other, []]))

    def test_only_the_awarded_shop_rows_vote_for_their_own_titles(self):
        frame = Image.new("RGB", (1920, 1080))
        for dy in (218, 436):
            frame.paste((20, 230, 80), (1670, 300+dy, 1815, 424+dy))
            frame.paste((0, 0, 0), (1717, 337+dy, 1760, 367+dy))
        a = "显示工业物资藏品的轮廓。"
        b = "显示音像文件类藏品的轮廓。"
        with patch("mean_ocr.recognize_frames") as ocr:
            ocr.return_value = ([a, "", "", "", a, "", "", ""], "")
            self.assertEqual(won_reveals(frame), [])
            self.assertEqual(len(ocr.call_args.args[0]), 8)
            ocr.return_value = ([a, a, "", "", b, "", b, ""], "")
            self.assertEqual(won_reveals(frame), ["0", "3"])
            ocr.return_value = ([a, a, "", b, "随机显示1件音像文件类藏品的轮廓。", "", "", ""], "")
            self.assertEqual(won_reveals(frame), [])

    def test_single_entry_requires_explicit_completed_reveal(self):
        for text, key in [
            ("已揭示音像文件品类下全部藏品的品质和轮廓。", "revealed"),
            ("个人线索：已揭示音像文件品类下全部藏品的品类信息。", "identified"),
        ]:
            rows = [line(15, text)]
            self.assertEqual(read_layout([rows, rows])[key], ["0"])
            self.assertNotIn(key, read_layout([rows, []]))
        offer = [line(15, "显示音像文件品类藏品的轮廓。")]
        self.assertNotIn("revealed", read_layout([offer, offer]))

    def test_small_record_keeps_grade_and_labels_distinct(self):
        a = [line(12, "个人线索：所朽S藩品的总占相数为30格。"),
             line(45, "竟拍线索：已隔示日服饰品类不全部藩品的品质与品类"),
             line(90, "公共线索：随机显示3件藏品的品质。")]
        b = [line(12, "个人线索：所有S级品的总占相数为30格。"),
             line(45, "竞拍线索,已揭示日服饰品类不全部潼品的品质与品类"),
             a[-1]]
        result = read_layout([a, b])
        self.assertEqual(result["identified"], ["5"])
        self.assertNotIn("revealed", result)
        self.assertEqual(result["facts"][0]["quality"], "1")
        self.assertEqual(result["facts"][0]["value"], 30)
        self.assertNotIn("facts", read_layout([a, [line(12, "个人线索：所有藏品的总占格数为30格。")]]))
