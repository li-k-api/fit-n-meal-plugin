"""The canonical dataset seam: adapter_fitnmeal → dataset_schema.Dataset → analyze_dataset."""

import unittest

from scripts import adapter_fitnmeal
from scripts.analyze_csv import analyze_dataset
from scripts.dataset_schema import DATASET_SCHEMA_VERSION, new_dataset

EXPORT = """# Fit&Meal 월 데이터
# 기간: 2026-10-01 ~ 2026-10-07
# 생성일: 2026-10-08
# 추가 주석

[운동]
날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초)
2026-10-01,45,보통,데드리프트,0,100,5,,N,,,180,200
2026-10-01,45,보통,데드리프트,1,abc,5.6,,y,,,,
,,,,,,,,,,,,

[식단]
날짜,식사시간,식사종류,식사방식,음식,포만감,식후상태,식단점수,단백질(1-5),식이섬유(1-5),정제탄수(1-5),유분·지방(1-5),나트륨(1-5)
2026-10-01,07:30,아침,집밥,"현미밥,
계란",적당함,편안함,4.1,4,3,2,2,2
2026-10-02,01:30,야식,,치킨,,,1.5,3.5,1,3,5,x

[체중]
날짜,체중(kg)
2026-10-01,80.2
2026-10-03,

[일일피드백]
날짜,피드백
2026-10-02,"스트레스 심함"

[걸음수]
날짜,걸음,활동칼로리
2026-10-01,5000,300

[일일활동]
날짜,걸음수,활동칼로리(kcal)

[수면]
날짜,수면시간(시간),깊은수면(분)
2026-10-02,7.5,80
"""


class FitnmealAdapterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.ds = adapter_fitnmeal.dataset_from_text(EXPORT)

    def test_envelope_and_metadata(self) -> None:
        self.assertEqual(self.ds["schema"], DATASET_SCHEMA_VERSION)
        self.assertEqual(self.ds["source_format"], "fitnmeal_csv")
        self.assertEqual(
            self.ds["metadata"],
            {"title": "Fit&Meal 월 데이터", "period": "2026-10-01 ~ 2026-10-07", "generated_at": "2026-10-08"},
        )

    def test_workout_sets_are_typed_and_blank_rows_dropped(self) -> None:
        sets = self.ds["workout_sets"]
        self.assertEqual(len(sets), 2)
        self.assertEqual(
            sets[0],
            {
                "date": "2026-10-01", "duration_min": 45, "condition": "normal", "exercise": "데드리프트",
                "set_index": 0, "weight_kg": 100.0, "reps": 5, "unilateral": False,
                "rest_target_sec": 180, "rest_actual_sec": 200,
                "start_time": "", "end_time": "", "body_part": "", "method": "", "session_title": "",
                "from_watch": False,
            },
        )
        self.assertEqual(self.ds["goals"], [])
        self.assertIsNone(sets[1]["weight_kg"])  # "abc"
        self.assertEqual(sets[1]["reps"], 6)  # rounded
        self.assertTrue(sets[1]["unilateral"])  # "y"
        self.assertIsNone(sets[1]["rest_target_sec"])

    def test_meals_keep_multiline_food_and_parse_nutrients(self) -> None:
        breakfast, late = self.ds["meals"]
        self.assertEqual(breakfast["food"], "현미밥,\n계란")
        self.assertEqual(breakfast["protein"], 4.0)
        self.assertEqual(late["meal_style"], "")
        self.assertIsNone(late["sodium"])  # "x"
        # Whole-number and decimal indicators in one export → the adapter-only hygiene warning.
        self.assertEqual([w["type"] for w in self.ds["source_warnings"]["meal"]], ["mixed_nutrient_precision"])

    def test_other_domains(self) -> None:
        self.assertEqual(self.ds["weights"], [
            {"date": "2026-10-01", "weight_kg": 80.2},
            {"date": "2026-10-03", "weight_kg": None},
        ])
        self.assertEqual(self.ds["daily_notes"], [{"date": "2026-10-02", "text": "스트레스 심함"}])
        # [일일활동] is preferred but empty here, so the older [걸음수] table and its column names are used.
        self.assertEqual(self.ds["activity"], [{"date": "2026-10-01", "steps": 5000.0, "active_kcal": 300.0}])
        night = self.ds["sleep"][0]
        self.assertEqual((night["date"], night["sleep_minutes"], night["sleep_hours"]), ("2026-10-02", None, 7.5))
        self.assertEqual(night["bedtime"], "")

    def test_text_without_sections_gives_an_empty_dataset(self) -> None:
        ds = adapter_fitnmeal.dataset_from_text("date,exercise\n2026-10-01,squat\n")
        self.assertEqual(ds["workout_sets"], [])
        self.assertEqual(ds["goals"], [])
        self.assertEqual(ds["source_warnings"], {})

    def test_v2_goals_and_21col_workout_with_bom_and_custom_anchors(self) -> None:
        v2_export = """\ufeff# Fit&Meal 주간 데이터
# 기간: 2026-11-30 ~ 2026-12-06
# 생성일: 2026-12-29

[목표]
구분,항목,값,단위,시작일,목표일,비고
체중,시작체중,69.4,kg,2026-12-02,2027-04-30,진행중
체중,목표체중,71.5,kg,2026-12-02,2027-04-30,진행중
체중,목표체중,68,kg,2026-08-01,2026-11-01,달성
체중,목표체중,67,kg,2026-05-01,2026-07-31,미달성
체중,목표체중,70,kg,2026-01-01,2026-04-30,종료
운동,주간운동횟수,4,회/주,2026-11-30,,
운동,주간운동시간,200,분/주,2026-11-30,,
운동,주간볼륨,35000,kg/주,2026-11-30,,
식단,일일목표끼니,3,끼/일,2026-11-30,,
연속기록,최고식단연속,35,일,,,역대최고
연속기록,최고운동주간연속,10,주,,,역대최고

[운동]
날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초),평균심박(bpm),최대심박(bpm),시작시각,종료시각,운동부위,운동방식,세션제목,워치측정
2026-11-30,44,개운함,머신 바이셉 컬,0,20,10,,Y,,,,60,120,140,07:07,07:52,이두,머신,팔 데이,Y
2026-11-30,44,개운함,머신 시티드 딥스,1,35,10,,N,,,,46,,,07:07,07:52,삼두,머신,팔 데이,y
2026-12-01,30,보통,덤벨 리스트 컬,0,5,20,,Y,,,,45,,,06:30,07:00,전완,덤벨,,N
2026-12-02,20,보통,플랭크,0,0,60,,N,,,,,,,08:00,08:20,복근,맨몸,,
2026-12-03,30,보통,힙 쓰러스트,0,60,10,,N,,,,,,,09:00,09:30,둔근,바벨,,
2026-12-04,30,보통,글루트 브리지,0,0,15,,N,,,,,,,09:00,09:30,엉덩이,맨몸,,
2026-12-05,25,보통,폼롤러 스트레칭,0,0,10,,N,,,,,,,10:00,10:25,재활,기타,회복 세션,N
2026-12-06,20,Tired,Cable Wood Chop,0,15,12,,N,,,,,,,11:00,11:20,Abs,Cable,Core,Y
"""
        d = adapter_fitnmeal.dataset_from_text(v2_export)
        self.assertEqual(d["metadata"]["title"], "Fit&Meal 주간 데이터")
        self.assertEqual(d["metadata"]["period"], "2026-11-30 ~ 2026-12-06")
        self.assertEqual(len(d["goals"]), 11)
        self.assertEqual(
            d["goals"][0],
            {
                "category": "weight", "metric": "start_weight", "value": 69.4, "unit": "kg",
                "start_date": "2026-12-02", "target_date": "2027-04-30", "note": "in_progress",
            },
        )
        self.assertEqual([g["note"] for g in d["goals"][1:5]], ["in_progress", "achieved", "missed", "ended"])
        self.assertEqual(d["goals"][9]["note"], "all_time_best")
        self.assertEqual(d["goals"][10]["metric"], "best_workout_week_streak")

        sets = d["workout_sets"]
        self.assertEqual(sets[0]["start_time"], "07:07")
        self.assertEqual(sets[0]["end_time"], "07:52")
        self.assertEqual(sets[0]["body_part"], "arms")  # 이두 -> arms
        self.assertEqual(sets[0]["method"], "machine")
        self.assertEqual(sets[0]["session_title"], "팔 데이")
        self.assertTrue(sets[0]["from_watch"])
        self.assertEqual(sets[1]["body_part"], "arms")  # 삼두 -> arms
        self.assertTrue(sets[1]["from_watch"])  # lowercase y
        self.assertEqual(sets[2]["body_part"], "arms")  # 전완 -> arms
        self.assertFalse(sets[2]["from_watch"])
        self.assertEqual(sets[3]["body_part"], "core")  # 복근 -> core
        self.assertEqual(sets[4]["body_part"], "legs")  # 둔근 -> legs
        self.assertEqual(sets[5]["body_part"], "legs")  # 엉덩이 -> legs
        self.assertEqual(sets[6]["body_part"], "재활")  # custom anchor preserved
        self.assertEqual(sets[6]["method"], "other")
        self.assertEqual(sets[7]["body_part"], "core")  # English Abs -> core
        self.assertEqual(sets[7]["method"], "cable")  # English Cable -> cable
        self.assertEqual(sets[7]["condition"], "tired")


class AnalyzeDatasetTest(unittest.TestCase):
    """A dataset built by hand, as a future non-CSV adapter would, goes through the same analysis."""

    def test_hand_built_dataset(self) -> None:
        ds = new_dataset("test", {"period": "2026-10-01 ~ 2026-10-14"})
        base = {"condition": "", "unilateral": False, "rest_target_sec": None, "rest_actual_sec": None}
        ds["workout_sets"] = [
            {**base, "date": "2026-10-01", "duration_min": 50, "exercise": "스쿼트", "set_index": 0, "weight_kg": 60.0, "reps": 10},
            {**base, "date": "2026-10-01", "duration_min": 50, "exercise": "스쿼트", "set_index": 1, "weight_kg": 60.0, "reps": 8},
            {**base, "date": "2026-10-08", "duration_min": 40, "exercise": "벤치 프레스", "set_index": 0, "weight_kg": 40.0, "reps": 10},
        ]
        ds["weights"] = [{"date": "2026-10-01", "weight_kg": 70.0}, {"date": "2026-10-08", "weight_kg": 69.4}]
        ds["source_warnings"] = {"workout": [{"type": "from_adapter", "detail": "x"}]}

        res = analyze_dataset(ds, source_file="manual")
        self.assertEqual(res["source_file"], "manual")
        self.assertEqual(res["workout"]["total_clean_sessions"], 2)
        self.assertEqual(res["workout"]["avg_sessions_per_week"], 1.0)  # 2 sessions over the 14-day period
        self.assertEqual(res["weight"]["net_change_kg"], -0.6)
        self.assertEqual(
            res["available_domains"],
            {"workout": True, "meal": False, "weight": True, "feedback": False,
             "activity": False, "steps": False, "sleep": False, "goals": False},
        )
        self.assertEqual([w["type"] for w in res["data_hygiene"]["warnings"]], ["from_adapter"])


if __name__ == "__main__":
    unittest.main()
