"""English data and English output: keywords, categorical codes, the language switch and the
read-time migration of history written before codes (analysis schema < 5)."""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts import adapter_fitnmeal, i18n
from scripts import dataset_schema as ds
from scripts import monthly_review as mr
from scripts.analyze_csv import (
    analyze_dataset,
    classify_body_part,
    contains_keyword,
    extract_feedback_flags,
    main,
    tag_meal_triggers,
)


class EnglishKeywordTest(unittest.TestCase):
    def test_body_parts_in_english(self) -> None:
        cases = {
            "Barbell Bench Press": "chest",
            "Incline Dumbbell Flyes": "chest",
            "Dips": "chest",
            "Lat Pulldown": "back",
            "Seated Cable Row": "back",
            "Pull-ups": "back",
            "Back Squat": "legs",
            "Romanian Deadlift (RDL)": "legs",
            "Leg Curl": "legs",  # before "curl" -> arms
            "Walking Lunges": "legs",
            "Hammer Curls": "arms",
            "Triceps Pushdown": "arms",
            "Overhead Press": "shoulder",
            "Lateral Raises": "shoulder",
            "Face Pull": "shoulder",  # before "pull" -> back
            "Hanging Leg Raise": "core",  # before "leg" -> legs
            "Plank": "core",
            "Cable Crunch": "core",
            "Rowing machine intervals": ds.OTHER_BODY_PART,  # "row" is a whole word only
        }
        for name, part in cases.items():
            with self.subTest(name=name):
                self.assertEqual(classify_body_part(name), part)

    def test_ascii_keywords_match_whole_words_only(self) -> None:
        self.assertFalse(contains_keyword("cable fly", "ab"))
        self.assertTrue(contains_keyword("abs circuit", "ab"))
        self.assertFalse(contains_keyword("throw", "row"))
        self.assertTrue(contains_keyword("bent-over rows", "row"))
        self.assertTrue(contains_keyword("pull-up", "pull up"))
        self.assertTrue(contains_keyword("pullups", "pullup"))
        self.assertFalse(contains_keyword("ginger tea", "gin"))
        # Korean keywords still match inside words, and an ASCII keyword next to Hangul counts as a word.
        self.assertTrue(contains_keyword("케이블ab크런치", "ab"))
        self.assertTrue(contains_keyword("머신 레그컬", "레그컬"))

    def test_meal_triggers_and_feedback_in_english(self) -> None:
        tags = tag_meal_triggers("Pepperoni pizza, 2 beers, iced latte")
        for tag in ("refined_carb_flour", "fried_processed", "alcohol", "dairy", "caffeine"):
            self.assertIn(tag, tags)
        self.assertEqual(tag_meal_triggers("Ginger tea, grilled chicken salad"), [])
        flags = extract_feedback_flags("Exhausted after a stressful deadline; itchy rash on my hands")
        self.assertEqual(set(flags), {"sleep_fatigue", "stress", "skin_atopic"})


class CategoricalCodeTest(unittest.TestCase):
    def test_to_code(self) -> None:
        self.assertEqual(ds.to_code("Late-night snack", ds.MEAL_TYPES), "late_night")
        self.assertEqual(ds.to_code("TIRED", ds.CONDITIONS), "tired")
        self.assertEqual(ds.to_code("야식", ds.MEAL_TYPES, adapter_fitnmeal.MEAL_TYPE_WORDS), "late_night")
        self.assertEqual(ds.to_code("  ", ds.MEAL_TYPES), "")
        self.assertEqual(ds.to_code("Brunch", ds.MEAL_TYPES), "Brunch")  # unknown: kept as written

    def test_english_values_in_a_fitnmeal_export(self) -> None:
        dataset = adapter_fitnmeal.dataset_from_text(
            "[운동]\n날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수\n"
            "2026-10-01,40,Tired,Bench Press,0,60,8\n"
            "[식단]\n날짜,식사시간,식사종류,식사방식,음식,포만감\n"
            "2026-10-01,23:10,Late night,Delivery,Fried chicken,Stuffed\n"
        )
        self.assertEqual(dataset["workout_sets"][0]["condition"], "tired")
        meal = dataset["meals"][0]
        self.assertEqual((meal["meal_type"], meal["meal_style"], meal["satiety"]), ("late_night", "delivery", "full"))
        res = analyze_dataset(dataset)
        self.assertEqual(res["meal"]["overall"]["late_night_count"], 1)
        self.assertEqual(res["workout"]["condition_breakdown"]["tired"]["sessions"], 1)
        self.assertEqual(res["workout"]["body_parts"]["chest"]["sets"], 1)


class LanguageSwitchTest(unittest.TestCase):
    def tearDown(self) -> None:
        i18n.set_lang("ko")

    def test_review_text_follows_the_language(self) -> None:
        i18n.set_lang("en")
        spec = mr.resolve_metric("meal.late_night_per_week")
        self.assertEqual((spec["label"], spec["unit"], spec["n_of"]), ("Late-night snacks per week", "per_week", "days with meals"))
        self.assertEqual(mr.commitment_title(spec, {"op": "<=", "value": 2.0}), "Late-night snacks per week: at most 2")
        body = mr.resolve_metric("workout.body_part_sets:shoulder")
        self.assertEqual(mr.commitment_title(body, {"op": ">=", "value": 12.0}), "Weekly shoulder sets: at least 12 sets")
        self.assertEqual(i18n.label("workout_method", "barbell"), "Barbell")
        self.assertEqual(i18n.label("goal_status", "in_progress"), "In progress")
        self.assertEqual(i18n.label("goal_metric", "weekly_volume_kg"), "Weekly volume")
        self.assertEqual(i18n.label("unit", "meals_per_day"), " meals/day")
        i18n.set_lang("ko")  # labels are resolved in the language current at the time
        spec = mr.resolve_metric("meal.late_night_per_week")
        self.assertEqual(mr.commitment_title(spec, {"op": "<=", "value": 2.0}), "주당 야식 횟수 2회 이하")
        self.assertEqual(i18n.label("workout_method", "barbell"), "바벨")
        self.assertEqual(i18n.label("goal_status", "in_progress"), "진행중")
        self.assertEqual(i18n.label("goal_metric", "weekly_volume_kg"), "주간 볼륨")
        self.assertEqual(i18n.label("unit", "meals_per_day"), "끼/일")

    def test_auto_detects_the_locale(self) -> None:
        import os
        from unittest import mock

        with mock.patch.dict(os.environ, {"LC_ALL": "", "LC_MESSAGES": "", "LANG": "ko_KR.UTF-8"}):
            self.assertEqual(i18n.set_lang("auto"), "ko")
        with mock.patch.dict(os.environ, {"LC_ALL": "en_US.UTF-8"}):
            self.assertEqual(i18n.set_lang("auto"), "en")

    def test_cli_lang_does_not_leak(self) -> None:
        i18n.set_lang("ko")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.csv"
            path.write_text("[체중]\n날짜,체중(kg)\n2026-10-01,70\n", encoding="utf-8")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                main([str(path), "--lang", "en"])
        self.assertEqual(json.loads(buf.getvalue())["lang"], "en")
        self.assertEqual(i18n.get_lang(), "ko")


class LegacyHistoryTest(unittest.TestCase):
    """History files written before codes still grade, trend and suggest."""

    def test_snapshots_and_commitments_are_migrated_on_read(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            hist = Path(tmp)
            (hist / "2026-10.json").write_text(json.dumps({
                "schema": mr.SNAPSHOT_SCHEMA,
                "month": "2026-10",
                "metrics": {
                    "workout.body_part_sets:어깨": {"value": 3.0, "n": 12},
                    "workout.exercise_1rm:숄더 프레스": {"value": 40.0, "n": 4, "part": "어깨"},
                },
            }, ensure_ascii=False), encoding="utf-8")
            (hist / "commitments.json").write_text(json.dumps({
                "schema": mr.COMMITMENTS_SCHEMA,
                "items": [{"id": "c1", "metric": "workout.body_part_sets:어깨", "unit": "세트/주", "status": "active"}],
            }, ensure_ascii=False), encoding="utf-8")

            snaps, warnings = mr.load_snapshots(hist)
            self.assertEqual(warnings, [])
            metrics = snaps["2026-10"]["metrics"]
            self.assertEqual(metrics["workout.body_part_sets:shoulder"]["value"], 3.0)
            self.assertEqual(metrics["workout.exercise_1rm:숄더 프레스"]["part"], "shoulder")
            item = mr.load_commitments(hist)["items"][0]
            self.assertEqual((item["metric"], item["unit"]), ("workout.body_part_sets:shoulder", "sets_per_week"))
            # Ids typed the old way (agents, saved links) still resolve.
            self.assertEqual(mr.resolve_metric("workout.body_part_sets:어깨")["id"], "workout.body_part_sets:shoulder")
            self.assertEqual(mr.lookup_metric(metrics, "workout.body_part_sets:어깨")["value"], 3.0)


if __name__ == "__main__":
    unittest.main()
