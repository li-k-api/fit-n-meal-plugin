"""Monthly review loop (docs/monthly-review.html): snapshots, commitments, trends, pace.

Every CSV here is synthesized by make_month_csv(); no personal data is used.
"""

import contextlib
import io
import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from scripts import monthly_review as mr
from scripts.analyze_csv import analyze_csv, main

WORKOUT_HEADER = "날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초)"
MEAL_HEADER = "날짜,식사시간,식사종류,식사방식,음식,포만감,식후상태,식단점수,단백질(1-5),식이섬유(1-5),정제탄수(1-5),유분·지방(1-5),나트륨(1-5)"

PROFILE = {
    "body": {"goal": "lean_gain", "target_weight_kg": [68, 72], "focus": ["shoulder"]},
    "training": {"days_per_week": 4},
    "diet": {"improve": ["late_snack"]},
    "daily_log": {"metrics": [{"key": "skin", "label": "손피부", "scale": "1-5"}]},
}


def make_month_csv(
    start: date,
    end: date,
    *,
    period: bool = True,
    workout_every: int = 2,
    shoulder_kg: float = 40.0,
    late_night_every: int = 0,
    weight_start: float = 69.0,
    weight_per_day: float = 0.0,
    fiber: float = 2.0,
    feedback_every: int = 2,
    skin: int = 2,
) -> str:
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    lines = ["# Fit&Meal 월 데이터"]
    if period:
        lines.append(f"# 기간: {start.isoformat()} ~ {end.isoformat()}")
    lines += ["", "[운동]", WORKOUT_HEADER]
    for i, d in enumerate(days):
        if workout_every and i % workout_every == 0:
            cond = "지침" if i % (workout_every * 4) == 0 else "개운함"
            for s in range(3):
                lines.append(f"{d},60,{cond},머신 숄더 프레스,{s},{shoulder_kg},10,,N,,,90,95")
            for s in range(3):
                lines.append(f"{d},60,{cond},머신 랫 풀 다운,{s + 3},50,10,,N,,,90,100")
    lines += ["", "[식단]", MEAL_HEADER]
    for i, d in enumerate(days):
        lines.append(f"{d},08:00,아침,집밥,닭가슴살 (100g),적당함,편안함,3.5,4,{fiber},2,2,2")
        if late_night_every and i % late_night_every == 0:
            lines.append(f'{d},22:30,야식,배달·포장,"치즈 피자 (2조각)",배부름,편안함,2.0,2,1,4.5,4,4')
    lines += ["", "[체중]", "날짜,체중(kg)"]
    for i, d in enumerate(days):
        lines.append(f"{d},{weight_start + weight_per_day * i:.2f}")
    lines += ["", "[일일피드백]", "날짜,피드백"]
    for i, d in enumerate(days):
        if feedback_every and i % feedback_every == 0:
            lines.append(f'{d},"컨디션 보통. 손피부 {skin}/5"')
    return "\n".join(lines) + "\n"


def run_cli(args: list[str]) -> tuple[int, dict]:
    """Runs the CLI in-process, in Korean unless the test picks a language."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = main(args if "--lang" in args else [*args, "--lang", "ko"])
    return code, json.loads(buf.getvalue())


class MonthlyReviewTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.history = self.root / "history"
        self.profile_path = self.root / "profile.json"
        self.profile_path.write_text(json.dumps(PROFILE, ensure_ascii=False), encoding="utf-8")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def write_csv(self, name: str, text: str) -> Path:
        path = self.root / name
        path.write_text(text, encoding="utf-8")
        return path

    def analyze(self, name: str, text: str, *extra: str) -> dict:
        path = self.write_csv(name, text)
        code, out = run_cli([str(path), "--profile-json", str(self.profile_path), "--history-dir", str(self.history), *extra])
        self.assertEqual(code, 0)
        return out["monthly_review"]

    def commit(self, payload, *extra: str) -> tuple[int, dict]:
        return run_cli(["--history-dir", str(self.history), "--commit", json.dumps(payload, ensure_ascii=False), *extra])


class PeriodAndSnapshotTest(MonthlyReviewTestBase):
    def snapshot_for(self, text: str, profile=PROFILE) -> dict:
        return mr.build_monthly_snapshot(analyze_csv(self.write_csv("m.csv", text), profile), profile)

    def test_full_partial_spanning_and_estimated_periods(self) -> None:
        full = self.snapshot_for(make_month_csv(date(2026, 11, 1), date(2026, 11, 30)))
        self.assertEqual((full["month"], full["complete"], full["period"]["days"]), ("2026-11", True, 30))

        partial = self.snapshot_for(make_month_csv(date(2026, 12, 1), date(2026, 12, 15)))
        self.assertEqual((partial["month"], partial["complete"]), ("2026-12", False))

        spanning = self.snapshot_for(make_month_csv(date(2026, 11, 15), date(2026, 12, 14)))
        self.assertEqual((spanning["month"], spanning["complete"]), ("2026-11", False))

        estimated = self.snapshot_for(make_month_csv(date(2026, 10, 3), date(2026, 10, 28), period=False))
        self.assertEqual(estimated["month"], "2026-10")
        self.assertTrue(estimated["period_estimated"])
        self.assertEqual(estimated["period"]["start"], "2026-10-03")

    def test_metrics_are_normalized_per_week_and_cover_profile_daily_log(self) -> None:
        snap = self.snapshot_for(make_month_csv(date(2026, 11, 1), date(2026, 11, 28), late_night_every=7, feedback_every=2))
        m = snap["metrics"]
        # 28 days = 4 weeks; late night on days 0, 7, 14, 21.
        self.assertEqual(m["meal.late_night_per_week"]["value"], 1.0)
        self.assertEqual(m["workout.sessions_per_week"]["value"], 3.5)
        self.assertEqual(m["feedback.coverage_pct"]["value"], 50.0)
        self.assertEqual(m["daily:skin"]["value"], 2.0)
        self.assertEqual(m["daily:skin"]["label"], "손피부")
        self.assertEqual(m["workout.exercise_1rm:머신 숄더 프레스"]["part"], "shoulder")
        self.assertEqual(m["workout.body_part_sets:chest"]["value"], 0.0)
        self.assertFalse(any(k.startswith("sleep.") for k in m))  # sleep is not a commitment metric (exercise + diet focus)
        self.assertEqual(len(snap["weight_points"]), 28)
        self.assertEqual(snap["profile_goal"]["goal"], "lean_gain")
        self.assertNotIn("치즈", json.dumps(snap, ensure_ascii=False))  # no raw food text

    def test_catalog_resolution(self) -> None:
        self.assertEqual(mr.resolve_metric("meal.nutrient:fiber")["direction"], "up")
        self.assertEqual(mr.resolve_metric("meal.nutrient:sodium")["direction"], "down")
        self.assertEqual(mr.resolve_metric("workout.exercise_1rm:  머신  숄더 프레스 ")["id"], "workout.exercise_1rm:머신 숄더 프레스")
        self.assertEqual(mr.resolve_metric("meal.trigger_per_week:dairy")["label"], "주당 유제품 횟수")
        for bad in ("meal.nutrient:sugar", "workout.body_part_sets:종아리", "unknown.metric", "daily:", "", None):
            self.assertIsNone(mr.resolve_metric(bad), bad)

    def test_exercise_lookup_ignores_case_and_spacing(self) -> None:
        metrics = {"workout.exercise_1rm:Machine Press": {"value": 50, "n": 3}}
        self.assertIsNotNone(mr.lookup_metric(metrics, "workout.exercise_1rm:machine  press"))


class GradingTest(unittest.TestCase):
    def grade(self, baseline, op, target, value, n=20, complete=True, metric="meal.late_night_per_week"):
        snap = {"month": "2026-12", "complete": complete, "metrics": {metric: {"value": value, "n": n}}}
        return mr.grade_commitment({"metric": metric, "baseline": baseline, "target": {"op": op, "value": target}}, snap)

    def test_four_grades(self) -> None:
        self.assertEqual(self.grade(2.3, "<=", 1.0, 0.9)["grade"], "achieved")
        partial = self.grade(2.3, "<=", 1.0, 1.6)
        self.assertEqual((partial["grade"], partial["progress_pct"]), ("partial", 54))
        self.assertEqual(self.grade(2.3, "<=", 1.0, 2.0)["grade"], "missed")
        self.assertEqual(self.grade(2.3, "<=", 1.0, 3.0)["progress_pct"], -54)  # moved the wrong way
        self.assertEqual(self.grade(2.3, "<=", 1.0, 0.5, n=4)["grade"], "insufficient_data")

    def test_boundaries_between_and_missing_baseline(self) -> None:
        self.assertEqual(self.grade(2.0, ">=", 3.0, 3.0, metric="meal.nutrient:fiber")["grade"], "achieved")
        self.assertEqual(self.grade(2.0, ">=", 3.0, 2.5, metric="meal.nutrient:fiber")["grade"], "partial")  # exactly 50%
        self.assertEqual(self.grade(2.0, ">", 3.0, 3.0, metric="meal.nutrient:fiber")["grade"], "partial")
        between = self.grade(2.0, "between", [3.5, 4.5], 2.6, metric="workout.sessions_per_week")
        self.assertEqual((between["grade"], between["progress_pct"]), ("missed", 40))  # 0.6 of the 1.5 to the lower bound
        self.assertEqual(self.grade(2.0, "between", [3.5, 4.5], 3.0, metric="workout.sessions_per_week")["grade"], "partial")
        self.assertEqual(self.grade(2.0, "between", [3.5, 4.5], 4.0, metric="workout.sessions_per_week")["grade"], "achieved")
        no_base = self.grade(None, "<=", 1.0, 1.5)
        self.assertEqual((no_base["grade"], no_base["progress_pct"]), ("missed", None))

    def test_metric_absent_from_snapshot_is_insufficient(self) -> None:
        snap = {"month": "2026-12", "complete": True, "metrics": {}}
        res = mr.grade_commitment({"metric": "workout.exercise_1rm:스쿼트", "baseline": 80, "target": {"op": ">=", "value": 85}}, snap)
        self.assertEqual(res["grade"], "insufficient_data")


class LoopTest(MonthlyReviewTestBase):
    def test_full_loop_first_month_commit_partial_then_settled(self) -> None:
        oct_review = self.analyze("oct.csv", make_month_csv(date(2026, 10, 1), date(2026, 10, 31), late_night_every=3, shoulder_kg=40))
        self.assertTrue(oct_review["is_first_month"])
        self.assertEqual(oct_review["history_write"], "written")
        self.assertIn("meal.late_night_per_week", [s["metric"] for s in oct_review["suggested_metrics"]])
        self.assertTrue((self.history / "2026-10.json").exists())

        code, out = self.commit([
            {"title": "야식 주 1회 이하", "metric": "meal.late_night_per_week", "target": {"op": "<=", "value": 1.0}, "persona": "nutrition"},
            {"title": "숄더 프레스 1RM 올리기", "metric": "workout.exercise_1rm:머신 숄더 프레스", "target": {"op": ">=", "value": 55}},
        ])
        self.assertEqual(code, 0, out)
        self.assertEqual([c["targetMonth"] for c in out["added"]], ["2026-11", "2026-11"])
        self.assertEqual(out["added"][0]["baseline"], 2.5)  # 11 late nights / 4.43 weeks

        nov_text = dict(late_night_every=10, shoulder_kg=45)
        mid = self.analyze("nov-mid.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 15), **nov_text))
        self.assertFalse(mid["complete"])
        graded = {c["metric"]: c for c in mid["commitments"]["graded"]}
        self.assertEqual(graded["meal.late_night_per_week"]["status"], "active")  # provisional only
        self.assertFalse(graded["meal.late_night_per_week"]["result"]["complete"])

        nov = self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), **nov_text))
        self.assertEqual(nov["previous_month"], "2026-10")
        graded = {c["metric"]: c for c in nov["commitments"]["graded"]}
        self.assertEqual(graded["meal.late_night_per_week"]["status"], "achieved")
        self.assertEqual(graded["workout.exercise_1rm:머신 숄더 프레스"]["status"], "achieved")
        self.assertEqual(nov["commitments"]["summary"]["achieved"], 2)

        trend = nov["trends"]["meal.late_night_per_week"]
        self.assertEqual([s["month"] for s in trend["series"]], ["2026-10", "2026-11"])
        self.assertEqual(trend["change"], "improved")
        self.assertEqual(nov["trends"]["workout.exercise_1rm:머신 숄더 프레스"]["change"], "improved")

        saved = json.loads((self.history / "commitments.json").read_text(encoding="utf-8"))
        self.assertEqual({i["status"] for i in saved["items"]}, {"achieved"})
        # An achieved metric isn't suggested again.
        self.assertNotIn("meal.late_night_per_week", [s["metric"] for s in nov["suggested_metrics"]])

    def test_shorter_csv_does_not_replace_stored_month_unless_forced(self) -> None:
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30)))
        stored = (self.history / "2026-11.json").read_text(encoding="utf-8")
        review = self.analyze("nov-mid.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 15)))
        self.assertEqual(review["history_write"], "skipped_shorter")
        self.assertEqual((self.history / "2026-11.json").read_text(encoding="utf-8"), stored)
        forced = self.analyze("nov-mid.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 15)), "--force-history-write")
        self.assertEqual(forced["history_write"], "written")
        self.assertEqual(json.loads((self.history / "2026-11.json").read_text(encoding="utf-8"))["period"]["days"], 15)

    def test_no_write_history_reads_only(self) -> None:
        review = self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30)), "--no-write-history")
        self.assertEqual(review["history_write"], "disabled")
        self.assertFalse(self.history.exists())

    def test_backfilled_older_month_joins_trends_without_touching_newer_commitments(self) -> None:
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=3))
        code, _ = self.commit({"title": "야식 줄이기", "metric": "meal.late_night_per_week", "target": {"op": "<=", "value": 1}})
        self.assertEqual(code, 0)
        oct_review = self.analyze("oct.csv", make_month_csv(date(2026, 10, 1), date(2026, 10, 31), late_night_every=2))
        self.assertEqual(oct_review["month"], "2026-10")
        self.assertEqual(oct_review["history_months"], ["2026-10", "2026-11"])
        self.assertEqual(oct_review["commitments"]["graded"], [])
        self.assertEqual(len(oct_review["commitments"]["upcoming"]), 1)  # December commitment, still active
        saved = json.loads((self.history / "commitments.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["items"][0]["status"], "active")

    def test_running_without_history_dir_keeps_the_old_output(self) -> None:
        path = self.write_csv("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30)))
        _, out = run_cli([str(path)])
        self.assertNotIn("monthly_review", out)
        self.assertFalse(self.history.exists())


class CommitValidationTest(MonthlyReviewTestBase):
    def setUp(self) -> None:
        super().setUp()
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=3))

    def item(self, i: int, metric: str = "meal.late_night_per_week") -> dict:
        return {"title": f"약속 {i}", "metric": metric, "target": {"op": "<=", "value": 1}}

    def test_unknown_metric_and_bad_target_are_rejected_per_item(self) -> None:
        code, out = self.commit([
            self.item(0, "meal.sugar_per_week"),
            {"title": "x", "metric": "meal.avg_score", "target": {"op": "~", "value": 3}},
            {"title": "x", "metric": "workout.sessions_per_week", "target": {"op": "between", "value": [5, 3]}},
            {"metric": "meal.avg_score", "target": {"op": ">=", "value": 3}},
            self.item(4),
        ])
        self.assertEqual(code, 0)
        self.assertEqual(len(out["added"]), 1)
        self.assertEqual([e["index"] for e in out["errors"]], [0, 1, 2, 3])
        self.assertIn("--list-metrics", out["errors"][0]["error"])

    def test_active_cap_is_three_per_month_but_proposed_is_not_capped(self) -> None:
        code, out = self.commit([self.item(i) for i in range(4)])
        self.assertEqual((code, len(out["added"]), len(out["errors"])), (0, 3, 1))
        code, out = self.commit(self.item(9))
        self.assertEqual(code, 1)  # nothing added
        code, out = self.commit([self.item(i) for i in range(4)], "--commit-status", "proposed")
        self.assertEqual((code, len(out["added"])), (0, 4))
        self.assertEqual({c["status"] for c in out["added"]}, {"proposed"})
        saved = json.loads((self.history / "commitments.json").read_text(encoding="utf-8"))
        self.assertTrue(all(i["acceptedAt"] is None for i in saved["items"] if i["status"] == "proposed"))

    def test_carried_from_must_exist_and_months_must_be_valid(self) -> None:
        _, first = self.commit(self.item(0))
        code, out = self.commit({**self.item(1), "carriedFrom": first["added"][0]["id"]}, "--target-month", "2027-01")
        self.assertEqual((code, out["added"][0]["carriedFrom"], out["added"][0]["targetMonth"]), (0, first["added"][0]["id"], "2027-01"))
        code, out = self.commit({**self.item(2), "carriedFrom": "cm-nope"})
        self.assertEqual(code, 1)
        code, out = self.commit(self.item(3), "--target-month", "2026-13")
        self.assertEqual(code, 1)

    def test_commit_without_any_snapshot_explains_what_to_do(self) -> None:
        code, out = run_cli(["--history-dir", str(self.root / "empty"), "--commit", json.dumps(self.item(0))])
        self.assertEqual(code, 1)
        self.assertIn("--history-dir", out["errors"][0]["error"])

    def test_unreadable_commitments_file_is_never_overwritten(self) -> None:
        path = self.history / "commitments.json"
        path.write_text("{ broken", encoding="utf-8")
        review = self.analyze("dec.csv", make_month_csv(date(2026, 12, 1), date(2026, 12, 31)))
        self.assertFalse(review["commitments"]["available"])
        self.assertTrue(any(w.startswith("commitments_unreadable") for w in review["warnings"]))
        code, _ = self.commit(self.item(0))
        self.assertEqual(code, 1)
        self.assertEqual(path.read_text(encoding="utf-8"), "{ broken")

    def test_list_metrics(self) -> None:
        code, out = run_cli(["--list-metrics"])
        self.assertEqual(code, 0)
        ids = [m["id"] for m in out["fixed"]] + [f["id"] for f in out["families"]]
        self.assertIn("meal.late_night_per_week", ids)
        self.assertIn("workout.exercise_1rm:<param>", ids)
        self.assertEqual(out["max_active_per_month"], 3)


class ServerFacingCliTest(MonthlyReviewTestBase):
    """CLI modes the MCP server calls: --review-month, --update-commitment, --history-report."""

    def setUp(self) -> None:
        super().setUp()
        self.analyze("oct.csv", make_month_csv(date(2026, 10, 1), date(2026, 10, 31), late_night_every=3))
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=5))

    def proposed(self, n: int = 1, **extra) -> list[dict]:
        items = [{"title": f"제안 {i}", "metric": "meal.late_night_per_week", "target": {"op": "<=", "value": 1}, **extra} for i in range(n)]
        code, out = self.commit(items, "--commit-status", "proposed", "--commit-month", "2026-11")
        self.assertEqual(code, 0, out)
        return out["added"]

    def update(self, payload: dict) -> tuple[int, dict]:
        return run_cli(["--history-dir", str(self.history), "--update-commitment", json.dumps(payload)])

    def test_review_month_is_read_only_and_marks_latest(self) -> None:
        before = sorted(p.name for p in self.history.iterdir())
        code, out = run_cli(["--history-dir", str(self.history), "--review-month", "2026-10", "--profile-json", str(self.profile_path)])
        review = out["monthly_review"]
        self.assertEqual((code, review["month"], review["is_latest_month"], review["history_write"]), (0, "2026-10", False, "disabled"))
        self.assertEqual(sorted(p.name for p in self.history.iterdir()), before)
        code, out = run_cli(["--history-dir", str(self.history), "--review-month", "2026-11"])
        self.assertTrue(out["monthly_review"]["is_latest_month"])
        self.assertEqual(out["monthly_review"]["previous_month"], "2026-10")
        code, out = run_cli(["--history-dir", str(self.history), "--review-month", "2026-09"])
        self.assertEqual((code, out["monthly_review"]["error"]), (1, "no_snapshot"))

    def test_proposed_shows_in_review_with_insight_link(self) -> None:
        added = self.proposed(2, insightId="ins-abc")
        self.assertEqual(added[0]["insightId"], "ins-abc")
        _, out = run_cli(["--history-dir", str(self.history), "--review-month", "2026-11"])
        self.assertEqual([c["id"] for c in out["monthly_review"]["commitments"]["proposed"]], [a["id"] for a in added])
        code, out = self.commit({"title": "x", "metric": "meal.avg_score", "target": {"op": ">=", "value": 3}, "insightId": ""})
        self.assertEqual(code, 1)

    def test_accept_drop_and_edit_target(self) -> None:
        ids = [c["id"] for c in self.proposed(4)]
        for cid in ids[:3]:
            code, out = self.update({"id": cid, "action": "accept"})
            self.assertEqual((code, out["updated"]["status"]), (0, "active"))
            self.assertIsNotNone(out["updated"]["acceptedAt"])
        code, out = self.update({"id": ids[3], "action": "accept"})
        self.assertEqual(code, 1)
        self.assertIn("3개", out["error"])

        code, out = self.update({"id": ids[0], "action": "edit_target", "target": {"op": "<=", "value": 1.5}})
        self.assertEqual(out["updated"]["target"], {"op": "<=", "value": 1.5})
        self.assertEqual(out["updated"]["edits"][0]["from"], {"op": "<=", "value": 1.0})
        code, out = self.update({"id": ids[0], "action": "edit_target", "target": {"op": "<=", "value": "많이"}})
        self.assertEqual(code, 1)

        self.assertEqual(self.update({"id": ids[1], "action": "drop"})[1]["updated"]["status"], "dropped")
        self.assertEqual(self.update({"id": ids[3], "action": "accept"})[0], 0)  # room again after the drop
        self.assertEqual(self.update({"id": ids[1], "action": "drop"})[0], 1)  # already dropped
        self.assertEqual(self.update({"id": "cm-nope", "action": "drop"})[0], 1)
        self.assertEqual(self.update({"id": ids[0], "action": "archive"})[0], 1)

        # December CSV grades the active ones; graded commitments can no longer change.
        dec = self.analyze("dec.csv", make_month_csv(date(2026, 12, 1), date(2026, 12, 31), late_night_every=10))
        self.assertEqual(len(dec["commitments"]["graded"]), 3)  # ids[0], ids[2], ids[3]; the dropped one is skipped
        self.assertEqual(self.update({"id": ids[0], "action": "drop"})[0], 1)

    def test_history_report(self) -> None:
        self.proposed(1)
        code, out = run_cli(["--history-dir", str(self.history), "--history-report", "--months", "3",
                             "--metrics", "meal.late_night_per_week,workout.exercise_1rm:머신 숄더 프레스,bogus.metric"])
        self.assertEqual(code, 0)
        self.assertEqual(out["months"], ["2026-10", "2026-11"])
        self.assertEqual(out["metrics"]["meal.late_night_per_week"]["change"], "improved")
        self.assertIn("workout.exercise_1rm:머신 숄더 프레스", out["metrics"])
        self.assertIn("unknown_metrics:bogus.metric", out["warnings"])
        self.assertIn("meal.avg_score", out["available_metrics"])
        self.assertEqual(len(out["commitments"]), 1)
        _, empty = run_cli(["--history-dir", str(self.root / "none"), "--history-report"])
        self.assertEqual(empty["months"], [])

    def test_history_only_flags_reject_csv_and_combinations(self) -> None:
        path = self.write_csv("x.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30)))
        for argv in (
            [str(path), "--history-dir", str(self.history), "--review-month", "2026-11"],
            ["--history-dir", str(self.history), "--review-month", "2026-11", "--history-report"],
            ["--review-month", "2026-11"],
        ):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                main(argv)

    def test_review_profile_is_used_by_the_review_but_not_the_analysis(self) -> None:
        review_profile = self.root / "review-profile.json"
        review_profile.write_text(json.dumps({"body": {"goal": "cut", "target_weight_kg": [60, 62]}}), encoding="utf-8")
        path = self.write_csv("dec.csv", make_month_csv(date(2026, 12, 1), date(2026, 12, 31)))
        code, out = run_cli([str(path), "--history-dir", str(self.history), "--review-profile-json", str(review_profile)])
        self.assertEqual(code, 0)
        self.assertFalse(out["profile_applied"]["used"])  # analysis untouched by review-only fields
        self.assertEqual(out["monthly_review"]["pace"]["goal"], "cut")
        _, out = run_cli(["--history-dir", str(self.history), "--review-month", "2026-12", "--review-profile-json", str(review_profile)])
        self.assertEqual(out["monthly_review"]["pace"]["target_range_kg"], [60.0, 62.0])

    def test_write_failure_is_reported_not_raised(self) -> None:
        blocked = self.root / "blocked"
        blocked.write_text("a file where the history folder should be", encoding="utf-8")
        path = self.write_csv("dec.csv", make_month_csv(date(2026, 12, 1), date(2026, 12, 31)))
        code, out = run_cli([str(path), "--history-dir", str(blocked)])
        self.assertEqual(code, 0)
        self.assertEqual(out["monthly_review"]["history_write"], "failed")
        self.assertTrue(any(w.startswith("history_write_failed") for w in out["monthly_review"]["warnings"]))


class DefaultTargetAndAdoptTest(MonthlyReviewTestBase):
    """One-click coach picks (docs/workbench.html#coach-picks)."""

    def test_default_targets_follow_the_plan_rules(self) -> None:
        t = mr.default_target
        self.assertEqual(t("meal.late_night_per_week", 4.0), {"op": "<=", "value": 2.0})
        self.assertEqual(t("meal.late_night_per_week", 1.5), {"op": "<=", "value": 0.5})  # at least one fewer
        self.assertEqual(t("meal.snack_per_week", 10.3), {"op": "<=", "value": 5.0})
        self.assertEqual(t("meal.trigger_per_week:dairy", 7.7), {"op": "<=", "value": 4.0})
        self.assertEqual(t("meal.nutrient:fiber", 1.41), {"op": ">=", "value": 1.9})
        self.assertEqual(t("meal.nutrient:protein", 2.8), {"op": ">=", "value": 3.0})  # capped at 3.0
        self.assertEqual(t("meal.nutrient:refined_carb", 3.47), {"op": "<=", "value": 3.0})
        self.assertEqual(t("meal.nutrient:sodium", 4.2), {"op": "<=", "value": 3.7})
        self.assertEqual(t("workout.sessions_per_week", 3.0, {"training": {"days_per_week": 4}}), {"op": ">=", "value": 4.0})
        self.assertEqual(t("workout.sessions_per_week", 3.0), {"op": ">=", "value": 4.0})
        self.assertEqual(t("workout.body_part_sets:어깨", 4.0), {"op": ">=", "value": 8.0})
        self.assertEqual(t("workout.body_part_sets:어깨", 6.0), {"op": ">=", "value": 12.0})
        self.assertEqual(t("feedback.coverage_pct", 36.7), {"op": ">=", "value": 60.0})
        for metric, value in (("weight.ma7_kg", 69.0), ("daily:skin", 2.0), ("meal.late_night_per_week", 0.0), ("bogus", 1.0)):
            self.assertIsNone(t(metric, value), metric)

    def test_titles(self) -> None:
        title = lambda m, v: mr.commitment_title(mr.resolve_metric(m), mr.default_target(m, v))
        self.assertEqual(title("meal.late_night_per_week", 4.0), "주당 야식 횟수 2회 이하")
        self.assertEqual(title("meal.nutrient:fiber", 1.41), "식이섬유 평균 1.9점 이상")
        self.assertEqual(title("workout.body_part_sets:어깨", 4.0), "어깨 주당 세트 8세트 이상")
        self.assertEqual(title("feedback.coverage_pct", 36.7), "일일피드백 기록률 60% 이상")

    def test_suggestions_carry_target_title_and_reason_and_worst_nutrient_comes_first(self) -> None:
        review = self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=2, fiber=1.0))
        picks = review["suggested_metrics"]
        late = next(p for p in picks if p["metric"] == "meal.late_night_per_week")
        # 15 late nights / 4.29 weeks = 3.5 a week → half, rounded to 0.5 → 2
        self.assertEqual((late["title"], late["reason_text"]), ("주당 야식 횟수 2회 이하", "프로필 개선 목표"))
        nutrients = [p["metric"] for p in picks if p["reason"] == "nutrient_bottleneck"]
        self.assertEqual(nutrients[0], "meal.nutrient:fiber")

    def adopt(self, metric: str, *extra: str) -> tuple[int, dict]:
        return run_cli(["--history-dir", str(self.history), "--adopt", metric, *extra])

    def test_adopt_saves_an_active_commitment_with_the_default_target(self) -> None:
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=2))
        code, out = self.adopt("meal.late_night_per_week", "--adopt-reason", "frequent", "--commit-month", "2026-11")
        self.assertEqual(code, 0, out)
        c = out["added"][0]
        self.assertEqual((c["status"], c["targetMonth"], c["persona"]), ("active", "2026-12", "overview"))
        self.assertEqual(c["target"], {"op": "<=", "value": 2.0})
        self.assertEqual(c["why"], "11월 3.5회 · 자주 나와요")
        self.assertEqual(c["baseline"], 3.5)

    def test_adopt_refusals(self) -> None:
        self.analyze("nov.csv", make_month_csv(date(2026, 11, 1), date(2026, 11, 30), late_night_every=2))
        self.assertEqual(self.adopt("weight.ma7_kg")[0], 1)  # no default target
        self.assertEqual(self.adopt("bogus.metric")[0], 1)
        code, out = self.adopt("meal.late_night_per_week", "--commit-month", "2026-09")
        self.assertEqual(code, 1)
        self.assertIn("2026-09", out["errors"][0]["error"])
        for metric in ("meal.late_night_per_week", "meal.nutrient:fiber", "workout.sessions_per_week"):
            self.assertEqual(self.adopt(metric)[0], 0)
        code, out = self.adopt("feedback.coverage_pct")
        self.assertEqual(code, 1)  # three active already
        self.assertIn("3개", out["errors"][0]["error"])


class PaceTest(unittest.TestCase):
    def snaps(self, month: str, start: date, days: int, w0: float, per_day: float, goal=None) -> dict:
        pts = [[(start + timedelta(days=i)).isoformat(), round(w0 + per_day * i, 3)] for i in range(days)]
        return {month: {"month": month, "metrics": {"weight.ma7_kg": {"value": pts[-1][1], "n": days}},
                        "weight_points": pts, "profile_goal": {"goal": goal} if goal else None}}

    def test_lean_gain_in_range_and_eta(self) -> None:
        # +0.15%/week at ~66kg ≈ +0.0141 kg/day
        snaps = self.snaps("2026-11", date(2026, 11, 1), 30, 66.0, 66.0 * 0.0015 / 7)
        pace = mr.compute_pace(snaps, "2026-11", {"body": {"goal": "lean_gain", "target_weight_kg": [68, 72]}})
        self.assertEqual(pace["assessment"], "in_range")
        self.assertAlmostEqual(pace["weekly_rate_pct"], 0.15, places=2)
        self.assertFalse(pace["in_target"])
        self.assertGreater(pace["eta_weeks"], 10)

    def test_fast_cut_warns_and_wrong_direction_has_no_eta(self) -> None:
        snaps = self.snaps("2026-11", date(2026, 11, 1), 21, 80.0, -0.15)  # ≈ −1.4%/week
        pace = mr.compute_pace(snaps, "2026-11", {"body": {"goal": "cut", "target_weight_kg": [82, 84]}})
        self.assertEqual(pace["assessment"], "too_fast")
        self.assertIn("fast_loss", pace["warnings"])
        self.assertIsNone(pace["eta_weeks"])  # moving away from the target range

    def test_too_few_points_or_short_span_is_insufficient(self) -> None:
        pace = mr.compute_pace(self.snaps("2026-11", date(2026, 11, 1), 7, 70, 0.05), "2026-11", {"body": {"goal": "bulk"}})
        self.assertEqual((pace["assessment"], pace["weekly_rate_pct"]), ("insufficient_data", None))

    def test_window_spans_months_and_custom_range_and_goal_history(self) -> None:
        snaps = {**self.snaps("2026-10", date(2026, 10, 20), 12, 70, 0.0, goal="cut"),
                 **self.snaps("2026-11", date(2026, 11, 1), 5, 70, 0.0, goal="maintain")}
        profile = {"body": {"goal": "maintain", "pace_pct_per_week": [-0.1, 0.1]}}
        pace = mr.compute_pace(snaps, "2026-11", profile)
        self.assertEqual(pace["window"]["points"], 17)
        self.assertEqual(pace["recommended"], [-0.1, 0.1])
        self.assertEqual(pace["assessment"], "in_range")
        self.assertEqual(pace["goal_history"], [{"month": "2026-10", "goal": "cut"}])

    def test_csv_goals_fallback_and_profile_priority(self) -> None:
        snaps = self.snaps("2026-12", date(2026, 12, 1), 20, 69.0, 0.02, goal="lean_gain")
        snaps["2026-12"]["csv_goals"] = {
            "weight": {"start_kg": 69.0, "target_kg": 72.0, "start_date": "2026-12-01", "target_date": "2027-04-30", "status": "in_progress"},
            "weekly_sessions": 4.0,
        }
        # Profile overrides CSV when both are present.
        pace_prof = mr.compute_pace(snaps, "2026-12", {"body": {"goal": "lean_gain", "target_weight_kg": [70, 71]}})
        self.assertEqual((pace_prof["target_range_kg"], pace_prof["target_source"]), ([70.0, 71.0], "profile"))
        self.assertEqual(mr.default_target("workout.sessions_per_week", 2.0, {"training": {"days_per_week": 5}}, snapshot=snaps["2026-12"]), {"op": ">=", "value": 5.0})

        # Without profile targets, active CSV [목표] fills in.
        pace_csv = mr.compute_pace(snaps, "2026-12", {"body": {"goal": "lean_gain"}})
        self.assertEqual((pace_csv["target_range_kg"], pace_csv["target_source"]), ([72.0, 72.0], "csv"))
        self.assertEqual(mr.default_target("workout.sessions_per_week", 2.0, None, snapshot=snaps["2026-12"]), {"op": ">=", "value": 4.0})

        # Ended/achieved CSV weight goal is ignored as fallback.
        snaps["2026-12"]["csv_goals"]["weight"]["status"] = "achieved"
        pace_none = mr.compute_pace(snaps, "2026-12", {"body": {"goal": "lean_gain"}})
        self.assertEqual((pace_none["target_range_kg"], pace_none["target_source"]), (None, None))


if __name__ == "__main__":
    unittest.main()
