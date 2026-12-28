import json
import tempfile
import unittest
from pathlib import Path

from scripts.analyze_csv import (
    analyze_csv,
    classify_body_part,
    main,
    render_html_dashboard,
    tag_meal_triggers,
)

SAMPLE_CSV = """# Fit&Meal 월 데이터
# 기간: 2026-11-01 ~ 2026-11-10
# 생성일: 2026-11-10

[운동]
날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초)
2026-11-01,371,,가나다,0,30,10,,N,,,,
2026-11-02,60,개운함,벤치 프레스,0,40,10,,N,,,90,85
2026-11-02,60,개운함,덤벨 리버스 리스트 컬,1,5,20,,Y,,,60,60
2026-11-03,0,지침,스쿼트,0,60,10,,N,,,,150

[식단]
날짜,식사시간,식사종류,식사방식,음식,포만감,식후상태,식단점수,단백질(1-5),식이섬유(1-5),정제탄수(1-5),유분·지방(1-5),나트륨(1-5)
2026-11-02,08:00,아침,집밥,닭가슴살 (100g),적당함,편안함,3.96,4,1,1,1,1
2026-11-02,22:30,야식,배달·포장,"치즈 피자 (2조각), 맥주 (1잔)",배부름,편안함,2.20,2.5,1.2,4.5,4.1,4.0

[체중]
날짜,체중(kg)
2026-11-01,69.0
2026-11-02,68.8
2026-11-03,69.5

[일일피드백]
날짜,피드백
2026-11-03,"어제 너무 늦게 자서 피곤함.
입술 부르틈과 손 습진 약간 올라옴"
"""


class AnalyzeCsvTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.csv_path = Path(self.tmp_dir.name) / "sample.csv"
        self.csv_path.write_text(SAMPLE_CSV, encoding="utf-8")

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def test_body_part_classification(self) -> None:
        self.assertEqual(classify_body_part("스미스머신 제이엠 프레스"), "arms")
        self.assertEqual(classify_body_part("벤치 프레스"), "chest")
        self.assertEqual(classify_body_part("머신 랫 풀 다운"), "back")
        self.assertEqual(classify_body_part("머신 레그 프레스"), "legs")
        self.assertEqual(classify_body_part("머신 레그 컬"), "legs")
        self.assertEqual(classify_body_part("머신 레터럴 레이즈"), "shoulder")
        self.assertEqual(classify_body_part("머신 크런치"), "core")

    def test_trigger_tagging(self) -> None:
        tags = tag_meal_triggers("치즈 피자 (2조각), 맥주 (1잔), 아이스 아메리카노")
        self.assertIn("refined_carb_flour", tags)
        self.assertIn("dairy", tags)
        self.assertIn("fried_processed", tags)
        self.assertIn("alcohol", tags)
        self.assertIn("caffeine", tags)

    def test_analyze_csv_end_to_end(self) -> None:
        res = analyze_csv(self.csv_path)

        # Data hygiene flags: test workout excluded, 0-min duration, mixed int/float
        warning_types = {w["type"] for w in res["data_hygiene"]["warnings"]}
        self.assertIn("test_workout_excluded", warning_types)
        self.assertIn("duration_unrecorded_zero", warning_types)
        self.assertIn("mixed_nutrient_precision", warning_types)

        # Clean workouts: 2026-11-01 test session excluded -> 2 sessions, 3 sets
        wo = res["workout"]
        self.assertEqual(wo["total_clean_sessions"], 2)
        self.assertEqual(wo["total_sets"], 3)
        # Volume: (40*10) + (5*20*2 unilateral) + (60*10) = 400 + 200 + 600 = 1200
        self.assertEqual(wo["total_volume_kg"], 1200.0)
        self.assertEqual(wo["all_exercises"]["스쿼트"]["best_est_1rm_kg"], 80.0)

        # Weight rolling average
        wt = res["weight"]
        self.assertEqual(wt["count"], 3)
        self.assertEqual(wt["latest_kg"], 69.5)
        self.assertEqual(wt["latest_ma7_kg"], 69.1)

        # Multiline feedback + D-1 delayed context
        fb_entry = next(item for item in res["timeline"] if item["date"] == "2026-11-03")
        self.assertIn("입술 부르틈", fb_entry["feedback"])
        self.assertIn("skin_atopic", fb_entry["feedback_flags"])
        self.assertIn("immune_illness", fb_entry["feedback_flags"])
        self.assertTrue(fb_entry["delayed_context"]["d_minus_1"]["had_late_night"])
        self.assertIn("alcohol", fb_entry["delayed_context"]["d_minus_1"]["trigger_tags"])

    def test_cli_html_and_json(self) -> None:
        out_html = Path(self.tmp_dir.name) / "dash.html"
        exit_code = main([str(self.csv_path), "--html", str(out_html), "--lang", "ko"])
        self.assertEqual(exit_code, 0)
        html_text = out_html.read_text(encoding="utf-8")
        self.assertIn("Fit&Meal 월간 리포트", html_text)
        self.assertIn("<svg", html_text)

        # Render directly and validate JSON serializability
        res = analyze_csv(self.csv_path)
        self.assertTrue(json.dumps(res, ensure_ascii=False))
        self.assertIn("데이터 품질 진단", render_html_dashboard(res))

    def test_schema_v2_desktop_analytics(self) -> None:
        res = analyze_csv(self.csv_path)
        self.assertEqual(res["schema_version"], 5)
        self.assertEqual(res["lang"], "ko")

        domains = res["available_domains"]
        self.assertTrue(domains["workout"])
        self.assertTrue(domains["meal"])
        self.assertTrue(domains["weight"])
        self.assertTrue(domains["feedback"])
        self.assertFalse(domains["activity"])
        self.assertFalse(domains["steps"])
        self.assertFalse(domains["sleep"])

        wo = res["workout"]
        self.assertEqual(len(wo["sessions_detail"]), 2)
        self.assertEqual(wo["active_weeks"], 1)
        # 2 clean sessions over the 10-day period (not over the 1 calendar week that has workouts).
        self.assertEqual(wo["avg_sessions_per_week"], 1.4)
        self.assertEqual(wo["sessions_per_week_basis"], "period")
        self.assertEqual(wo["sessions_detail"][0]["primary_body_part"], "chest")
        self.assertIn("chest", wo["weekly_body_part_matrix"]["body_parts"])
        self.assertGreaterEqual(len(wo["weekly_body_part_matrix"]["weeks"]), 1)
        self.assertIn("벤치 프레스", wo["exercise_series"])
        self.assertEqual(len(wo["exercise_series"]["벤치 프레스"]["latest_sets"]), 1)

        events = res["meal"]["meal_events"]
        self.assertEqual(len(events), 2)
        self.assertAlmostEqual(events[0]["hour_float"], 8.0)
        self.assertEqual(events[1]["meal_type"], "late_night")
        self.assertEqual(res["meal"]["late_night_day_count"], 1)
        self.assertEqual(res["meal"]["satiety_counts"]["moderate"], 1)
        self.assertEqual(res["meal"]["satiety_counts"]["full"], 1)
        self.assertAlmostEqual(res["meal"]["eating_window"]["avg_span_hours"], 14.5)

        wt_series = res["weight"]["series"]
        self.assertIsNone(wt_series[0]["delta_kg"])
        self.assertAlmostEqual(wt_series[1]["delta_kg"], -0.2)
        self.assertAlmostEqual(wt_series[2]["delta_kg"], 0.7)

        day2 = next(item for item in res["timeline"] if item["date"] == "2026-11-02")
        self.assertIn("nutrients", day2["meal"])
        self.assertIsNotNone(day2["workout"]["avg_rest_sec"])

        corr = res["correlations"]
        self.assertEqual(corr["next_day_weight_impact"]["late_night"]["with_n"], 1)
        self.assertAlmostEqual(corr["next_day_weight_impact"]["late_night"]["with_avg_delta_kg"], 0.7)
        self.assertEqual(corr["trigger_lag_rates"]["symptom_groups"]["any_symptom"]["days"], 1)
        self.assertEqual(corr["trigger_lag_rates"]["symptom_groups"]["any_symptom"]["rates"]["late_night"], 100.0)

    def test_optional_activity_and_sleep_sections(self) -> None:
        ext_csv = SAMPLE_CSV + """
[일일활동]
날짜,걸음수,활동칼로리(kcal)
2026-11-01,8565,2
2026-11-02,8400,250
2026-11-03,12400,550

[수면]
기상날짜,취침시각,기상시각,총수면(분),깊은수면(분),렘수면(분),얕은수면(분),깨어남(분),데이터출처
2026-11-02,23:30,07:00,450,90,110,240,10,HealthConnect
2026-11-03,01:00,06:30,330,60,70,190,10,HealthConnect
"""
        ext_path = Path(self.tmp_dir.name) / "ext.csv"
        ext_path.write_text(ext_csv, encoding="utf-8")
        res = analyze_csv(ext_path)
        self.assertTrue(res["available_domains"]["activity"])
        self.assertTrue(res["available_domains"]["steps"])
        self.assertTrue(res["available_domains"]["sleep"])
        warning_types = {w["type"] for w in res["data_hygiene"]["warnings"]}
        self.assertIn("activity_kcal_partial_low", warning_types)
        self.assertEqual(res["activity"]["avg_steps"], 9788)
        self.assertEqual(res["activity"]["avg_active_kcal"], 400)
        self.assertEqual(res["activity"]["over_10k_days"], 1)
        self.assertEqual(res["sleep"]["avg_hours"], 6.5)
        self.assertEqual(res["sleep"]["avg_deep_min"], 75)
        self.assertEqual(res["sleep"]["avg_rem_min"], 90)
        self.assertEqual(res["sleep"]["under_6h_days"], 1)
        day2 = next(item for item in res["timeline"] if item["date"] == "2026-11-02")
        self.assertEqual(day2["activity"]["steps"], 8400)
        self.assertEqual(day2["activity"]["active_kcal"], 250)
        self.assertEqual(day2["sleep"]["hours"], 7.5)
        self.assertEqual(day2["sleep"]["deep_min"], 90)

    def test_empty_sleep_header_only(self) -> None:
        header_only_sleep = SAMPLE_CSV + """
[수면]
기상날짜,취침시각,기상시각,총수면(분),깊은수면(분),렘수면(분),얕은수면(분),깨어남(분),데이터출처
"""
        p = Path(self.tmp_dir.name) / "sleep_empty.csv"
        p.write_text(header_only_sleep, encoding="utf-8")
        res = analyze_csv(p)
        self.assertFalse(res["available_domains"]["sleep"])
        self.assertEqual(res["sleep"]["count"], 0)

    # ── Profile personalization (6-3B) ─────────────────────────
    METRIC_FEEDBACK_CSV = SAMPLE_CSV.replace(
        """[일일피드백]
날짜,피드백
""",
        """[일일피드백]
날짜,피드백
2026-11-01,"손피부 2/5 (약간 건조), 수면 6.5h, 스트레스 3/5, 음주 O"
2026-11-02,"손피부 4.5/5, 수면: 7시간, 스트레스 2/5, 음주 X"
2026-11-04,"그냥 피곤함 (형식 없음)"
2026-11-05,"팔 접힘 오돌토돌"
""",
    )
    PROFILE = {
        "skin": {"areas": ["inner_elbow"], "type": "습진", "status": "stable"},
        "condition": {"triggers": ["late_wakeup"]},
        "daily_log": {
            "metrics": [
                {"key": "skin", "label": "손피부", "scale": "1-5"},
                {"key": "sleep", "label": "수면", "scale": "h"},
                {"key": "stress", "label": "스트레스", "scale": "1-5"},
                {"key": "alcohol", "label": "음주", "scale": "yn"},
            ]
        },
    }

    def _metric_csv(self) -> Path:
        p = Path(self.tmp_dir.name) / "metrics.csv"
        p.write_text(self.METRIC_FEEDBACK_CSV, encoding="utf-8")
        return p

    def test_daily_metrics_parsed_from_profile_format(self) -> None:
        res = analyze_csv(self._metric_csv(), self.PROFILE)
        dm = res["daily_metrics"]
        self.assertEqual(dm["days_with_any"], 2, "unformatted lines are skipped")
        self.assertEqual(dm["summary"]["skin"]["count"], 2)
        self.assertEqual(dm["summary"]["skin"]["avg"], 3.25)
        self.assertEqual(dm["summary"]["skin"]["latest"], 4.5)
        self.assertEqual(dm["summary"]["sleep"]["avg"], 6.75, "'6.5h' and '7시간' both parse")
        self.assertEqual(dm["summary"]["alcohol"]["yes_count"], 1)
        self.assertEqual(dm["summary"]["alcohol"]["yes_pct"], 50)
        self.assertEqual(dm["series"][0], {"date": "2026-11-01", "values": {"skin": 2.0, "sleep": 6.5, "stress": 3.0, "alcohol": True}})

    def test_profile_keywords_personalize_feedback_flags(self) -> None:
        plain = analyze_csv(self._metric_csv())
        personal = analyze_csv(self._metric_csv(), self.PROFILE)
        day = lambda res: next(t for t in res["timeline"] if t["date"] == "2026-11-05")
        self.assertNotIn("skin_atopic", day(plain)["feedback_flags"])
        self.assertIn("skin_atopic", day(personal)["feedback_flags"], "profile area '팔 안쪽' adds 팔 접힘")
        self.assertIn("팔 접힘", personal["profile_applied"]["feedback_keywords_added"]["skin_atopic"])
        self.assertEqual(personal["profile_applied"]["daily_metrics_configured"], 4)

    def test_without_profile_output_is_unchanged(self) -> None:
        res = analyze_csv(self._metric_csv())
        self.assertIsNone(res["daily_metrics"])
        self.assertFalse(res["profile_applied"]["used"])
        self.assertEqual(res["profile_applied"]["feedback_keywords_added"], {})

    def test_cli_profile_json(self) -> None:
        profile_path = Path(self.tmp_dir.name) / "profile.json"
        profile_path.write_text(json.dumps(self.PROFILE, ensure_ascii=False), encoding="utf-8")
        import contextlib
        import io

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            main([str(self._metric_csv()), "--format", "json", "--profile-json", str(profile_path)])
        out = json.loads(buf.getvalue())
        self.assertEqual(out["daily_metrics"]["summary"]["stress"]["avg"], 2.5)
        self.assertTrue(out["profile_applied"]["used"])

        inline_buf = io.StringIO()
        inline_json = json.dumps(self.PROFILE, ensure_ascii=False)
        with contextlib.redirect_stdout(inline_buf):
            main([str(self._metric_csv()), "--format", "json", "--profile-json", inline_json])
        inline_out = json.loads(inline_buf.getvalue())
        self.assertEqual(inline_out["daily_metrics"]["summary"]["stress"]["avg"], 2.5)
        self.assertTrue(inline_out["profile_applied"]["used"])

    def test_weight_same_date_multiple_measurements_and_sliding_window(self) -> None:
        from datetime import date, timedelta
        import statistics
        from scripts.analyze_csv import analyze_weights

        # Same-date averaging keeps timeline, delta_kg, ma7_kg, and correlations aligned.
        multi_csv = SAMPLE_CSV.replace(
            """[체중]
날짜,체중(kg)
2026-11-01,69.0
2026-11-02,68.8
2026-11-03,69.5""",
            """[체중]
날짜,체중(kg)
2026-11-01,69.0
2026-11-02,68.4
2026-11-02,69.2
2026-11-03,69.4
2026-11-03,69.6
2026-11-03,0""",
        )
        p = Path(self.tmp_dir.name) / "multi_weight.csv"
        p.write_text(multi_csv, encoding="utf-8")
        res = analyze_csv(p)
        wt = res["weight"]
        self.assertEqual(wt["count"], 3)
        self.assertEqual(len(wt["series"]), 3)
        self.assertAlmostEqual(wt["series"][1]["weight_kg"], 68.8)
        self.assertAlmostEqual(wt["series"][1]["delta_kg"], -0.2)
        self.assertAlmostEqual(wt["series"][2]["weight_kg"], 69.5)
        self.assertAlmostEqual(wt["series"][2]["delta_kg"], 0.7)
        self.assertAlmostEqual(wt["latest_ma7_kg"], 69.1)
        day2 = next(t for t in res["timeline"] if t["date"] == "2026-11-02")
        self.assertEqual(day2["weight"], wt["series"][1])
        self.assertAlmostEqual(
            res["correlations"]["next_day_weight_impact"]["late_night"]["with_avg_delta_kg"],
            0.7,
        )

        # Sliding-window boundary check: inclusive 6-day cutoff and >6-day gap reset.
        gap_res = analyze_weights([
            {"date": "2026-11-01", "weight_kg": 70.0},
            {"date": "2026-11-07", "weight_kg": 77.0},  # 6 days later: 11-01 is still in window
            {"date": "2026-11-08", "weight_kg": 71.0},  # 7 days after 11-01: 11-01 drops out
            {"date": "2026-11-20", "weight_kg": 68.0},  # gap > 6 days: resets to self
        ])
        self.assertAlmostEqual(gap_res["series"][1]["ma7_kg"], 73.5)
        self.assertAlmostEqual(gap_res["series"][2]["ma7_kg"], 74.0)
        self.assertAlmostEqual(gap_res["series"][3]["ma7_kg"], 68.0)

        # 120-day equivalence check against an exact rational brute-force reference.
        from fractions import Fraction
        start = date(2026, 1, 1)
        raw_entries = [
            {"date": (start + timedelta(days=i)).isoformat(), "weight_kg": round(70.0 + (i % 7) * 0.13 + (i * 0.01), 2)}
            for i in range(120)
            if i % 11 != 5
        ]
        fast = analyze_weights(raw_entries)["series"]
        parsed = [date.fromisoformat(e["date"]) for e in raw_entries]
        for idx, row in enumerate(fast):
            cur_d = parsed[idx]
            ref_vals = [Fraction(str(raw_entries[j]["weight_kg"])) for j, d_j in enumerate(parsed) if cur_d - timedelta(days=6) <= d_j <= cur_d]
            self.assertEqual(row["ma7_kg"], float(round(sum(ref_vals) / len(ref_vals), 2)))

    def test_duplicate_keys_removed_with_compat_preserved(self) -> None:
        ext_csv = SAMPLE_CSV + """
[일일활동]
날짜,걸음수,활동칼로리(kcal)
2026-11-02,8400,250
"""
        p = Path(self.tmp_dir.name) / "dedup.csv"
        p.write_text(ext_csv, encoding="utf-8")
        res = analyze_csv(p)
        self.assertNotIn("steps", res)
        self.assertNotIn("top_exercises", res["workout"])
        self.assertIn("all_exercises", res["workout"])
        self.assertIn("activity", res)
        self.assertTrue(res["available_domains"]["steps"])
        for entry in res["timeline"]:
            self.assertNotIn("steps", entry)
        day2 = next(t for t in res["timeline"] if t["date"] == "2026-11-02")
        self.assertEqual(day2["activity"]["steps"], 8400)


if __name__ == "__main__":
    unittest.main()
