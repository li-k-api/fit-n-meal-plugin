"""Text the Python engine writes for people: data-hygiene warnings, monthly-review labels and
messages, and the offline HTML report. Korean and English.

Everything else the engine outputs is language-neutral (codes, numbers), and the workbench UI has
its own catalog for those. The language is process-wide: the CLI sets it once from --lang (default:
the environment's locale), and library callers can call set_lang(). Library default: Korean, so
existing callers see unchanged output.

Standard library only, like the rest of scripts/.
"""

from __future__ import annotations

import os
from typing import Any

LANGS = ("ko", "en")
_lang = "ko"


def set_lang(lang: str) -> str:
    """Sets the language ("ko", "en" or "auto" for the environment's locale) and returns it."""
    global _lang
    _lang = detect_lang() if lang == "auto" else (lang if lang in LANGS else "en")
    return _lang


def get_lang() -> str:
    return _lang


def detect_lang() -> str:
    """Korean when the environment's locale is Korean, else English."""
    for var in ("LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"):
        val = os.environ.get(var)
        if val:
            return "ko" if val.lower().startswith("ko") else "en"
    return "en"


def tr(key: str, **params: Any) -> str:
    """The message `key` in the current language, formatted with `params`."""
    entry = MESSAGES[key]
    text = entry.get(_lang) or entry["en"]
    return text.format(**params) if params else text


def label(kind: str, code: str) -> str:
    """Display name of a categorical code (body part, nutrient, ...); unknown codes are shown as is."""
    table = LABELS[kind].get(code)
    if table is None:
        return code
    return table.get(_lang) or table["en"]


def month_name(month: str) -> str:
    """"2026-11" → "11월" / "Nov"."""
    m = int(month[5:7])
    if _lang == "ko":
        return f"{m}월"
    return ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")[m - 1]


def _kv(ko: str, en: str) -> dict[str, str]:
    return {"ko": ko, "en": en}


LABELS: dict[str, dict[str, dict[str, str]]] = {
    "body_part": {
        "chest": _kv("가슴", "Chest"),
        "back": _kv("등", "Back"),
        "legs": _kv("하체", "Legs"),
        "arms": _kv("팔", "Arms"),
        "shoulder": _kv("어깨", "Shoulders"),
        "core": _kv("코어", "Core"),
        "other": _kv("기타", "Other"),
    },
    # Inside a metric label: "Weekly shoulder sets"
    "body_part_in_label": {
        "chest": _kv("가슴", "chest"),
        "back": _kv("등", "back"),
        "legs": _kv("하체", "leg"),
        "arms": _kv("팔", "arm"),
        "shoulder": _kv("어깨", "shoulder"),
        "core": _kv("코어", "core"),
        "other": _kv("기타", "other"),
    },
    "nutrient": {
        "protein": _kv("단백질", "Protein"),
        "fiber": _kv("식이섬유", "Fiber"),
        "refined_carb": _kv("정제탄수", "Refined carbs"),
        "fat": _kv("유분·지방", "Fat"),
        "sodium": _kv("나트륨", "Sodium"),
    },
    "trigger": {
        "refined_carb_flour": _kv("정제탄수·밀가루", "Refined carbs & flour"),
        "dairy": _kv("유제품", "Dairy"),
        "spicy_high_sodium": _kv("맵고 짠 음식", "Spicy & salty food"),
        "fried_processed": _kv("튀김·가공식품", "Fried & processed food"),
        "alcohol": _kv("음주", "Alcohol"),
        "caffeine": _kv("카페인", "Caffeine"),
    },
    # Units as shown after a value ("2.3회/주", "2.3/wk")
    "unit": {
        "per_week": _kv("회/주", "/wk"),
        "sets_per_week": _kv("세트/주", " sets/wk"),
        "points": _kv("점", " pts"),
        "pct": _kv("%", "%"),
        "pct_per_week": _kv("%/주", "%/wk"),
        "kg": _kv("kg", " kg"),
        "steps": _kv("보", " steps"),
        "min_per_week": _kv("분/주", " min/wk"),
        "kg_per_week": _kv("kg/주", " kg/wk"),
        "meals_per_day": _kv("끼/일", " meals/day"),
        "days": _kv("일", " days"),
        "weeks": _kv("주", " weeks"),
    },
    "workout_method": {
        "barbell": _kv("바벨", "Barbell"),
        "dumbbell": _kv("덤벨", "Dumbbell"),
        "machine": _kv("머신", "Machine"),
        "cable": _kv("케이블", "Cable"),
        "bodyweight": _kv("맨몸", "Bodyweight"),
        "smith": _kv("스미스머신", "Smith machine"),
        "kettlebell": _kv("케틀벨", "Kettlebell"),
        "band": _kv("밴드", "Resistance band"),
        "ez_bar": _kv("이지바", "EZ bar"),
        "other": _kv("기타", "Other"),
    },
    "goal_status": {
        "in_progress": _kv("진행중", "In progress"),
        "achieved": _kv("달성", "Achieved"),
        "ended": _kv("종료", "Ended"),
        "missed": _kv("미달성", "Missed"),
        "all_time_best": _kv("역대최고", "All-time best"),
    },
    "goal_metric": {
        "start_weight": _kv("시작체중", "Start weight"),
        "target_weight": _kv("목표체중", "Target weight"),
        "weekly_sessions": _kv("주간 운동 횟수", "Weekly workouts"),
        "weekly_duration_min": _kv("주간 운동 시간", "Weekly workout duration"),
        "weekly_volume_kg": _kv("주간 볼륨", "Weekly volume"),
        "daily_meals": _kv("일일 목표 끼니", "Daily target meals"),
        "best_meal_streak": _kv("최고 식단 연속", "Best meal streak"),
        "best_workout_week_streak": _kv("최고 운동 주간 연속", "Best workout week streak"),
    },
    # Units inside a commitment title, where the label already says "per week"
    "title_unit": {
        "per_week": _kv("회", ""),
        "sets_per_week": _kv("세트", " sets"),
        "points": _kv("점", " pts"),
        "pct": _kv("%", "%"),
        "kg": _kv("kg", " kg"),
        "steps": _kv("보", " steps"),
    },
    "target_op": {
        "<=": _kv("이하", "at most"),
        "<": _kv("미만", "under"),
        ">=": _kv("이상", "at least"),
        ">": _kv("초과", "over"),
    },
    "reason": {
        "profile_improve": _kv("프로필 개선 목표", "A goal in your profile"),
        "frequent": _kv("자주 나와요", "Comes up often"),
        "nutrient_bottleneck": _kv("가장 아쉬운 지표", "Your weakest indicator"),
        "below_profile_days": _kv("목표 횟수보다 적어요", "Below your target days"),
        "focus_part_low": _kv("중점 부위인데 적어요", "Low for a focus area"),
        "fatigue": _kv("'지침'이 잦아요", "Often 'tired'"),
        "low_coverage": _kv("기록이 적어요", "Few entries"),
    },
    "weekday_weekend": {
        "weekday": _kv("평일", "Weekday"),
        "weekend": _kv("주말", "Weekend"),
    },
}

MESSAGES: dict[str, dict[str, str]] = {
    # ── data-hygiene warnings (analysis.data_hygiene.warnings[].detail) ──
    "warn.test_workout_excluded": _kv(
        "테스트성 운동명({names}) 포함 세션 제외 ({sets}세트)",
        "Excluded a session with test-like exercise names ({names}), {sets} sets",
    ),
    "warn.duration_anomaly_high": _kv(
        "운동시간 이상치({dur}분 > 180분) 감지 - 세션 세트 집계는 유지하고 평균 운동시간 계산에서만 제외",
        "Unusual session length ({dur} min > 180 min): its sets still count; left out of the average duration only",
    ),
    "warn.duration_unrecorded_zero": _kv(
        "운동시간 0분 기록(타이머 미사용 가능성) - 평균 운동시간 계산에서만 제외",
        "Session length recorded as 0 min (timer probably not used): left out of the average duration only",
    ),
    "warn.mixed_nutrient_precision": _kv(
        "식단 5대 지표가 기간 중 정수(1-5)에서 소수점 형태로 전환됨 - float으로 통합 파싱 처리",
        "The five nutrient indicators switched from whole numbers (1–5) to decimals during the period; both are read as decimals",
    ),
    "warn.activity_kcal_partial_low": _kv(
        "활동칼로리 이상 저수치({kcal}kcal, 걸음수 {steps}보) 감지 - 일별 기록은 유지하고 평균 활동칼로리 계산에서만 제외",
        "Unusually low active calories ({kcal} kcal with {steps} steps): the day is kept; left out of the average active calories only",
    ),
    # ── monthly review: metric catalog ──
    "metric.workout.sessions_per_week": _kv("주당 운동 횟수", "Workouts per week"),
    "metric.workout.tired_session_pct": _kv("'지침' 세션 비율", "'Tired' sessions"),
    "metric.workout.rest_over_180_pct": _kv("3분 초과 휴식 세트 비율", "Sets with rest over 3 min"),
    "metric.meal.avg_score": _kv("식단 평균 점수", "Average meal score"),
    "metric.meal.late_night_per_week": _kv("주당 야식 횟수", "Late-night snacks per week"),
    "metric.meal.snack_per_week": _kv("주당 간식 횟수", "Snacks per week"),
    "metric.meal.weekend_score_gap": _kv("평일−주말 식단 점수 차", "Weekday − weekend meal score gap"),
    "metric.weight.ma7_kg": _kv("체중 7일 평균", "Weight, 7-day average"),
    "metric.weight.weekly_rate_pct": _kv("주당 체중 변화율", "Weekly weight change"),
    "metric.activity.avg_steps": _kv("하루 평균 걸음 수", "Average daily steps"),
    "metric.feedback.coverage_pct": _kv("일일피드백 기록률", "Daily note coverage"),
    "metric.workout.body_part_sets": _kv("{p} 주당 세트", "Weekly {p} sets"),
    "metric.workout.exercise_1rm": _kv("{p} 추정 1RM", "{p} est. 1RM"),
    "metric.meal.nutrient": _kv("{p} 평균", "{p} average"),
    "metric.meal.trigger_per_week": _kv("주당 {p} 횟수", "{p} per week"),
    "metric.daily": _kv("{p}", "{p}"),
    "n_of.period_days": _kv("기간 일수", "days in the period"),
    "n_of.condition_sessions": _kv("컨디션 기록 세션", "sessions with a condition"),
    "n_of.rest_sets": _kv("휴식 측정 세트", "sets with measured rest"),
    "n_of.meal_days": _kv("식단 기록일", "days with meals"),
    "n_of.weekday_weekend_days": _kv("평일·주말 중 적은 쪽 기록일", "meal days, weekday or weekend, whichever is fewer"),
    "n_of.weigh_ins": _kv("체중 측정", "weigh-ins"),
    "n_of.activity_days": _kv("활동 기록일", "days with activity"),
    "n_of.sessions": _kv("운동 세션", "workout sessions"),
    "n_of.exercise_sessions": _kv("해당 종목 세션", "sessions of that exercise"),
    "n_of.daily_entries": _kv("일일 기록", "daily entries"),
    "catalog.exercise_params": _kv(
        "CSV의 운동명 그대로 (예: workout.exercise_1rm:머신 숄더 프레스)",
        "The exercise name as recorded (e.g. workout.exercise_1rm:Machine Shoulder Press)",
    ),
    "catalog.daily_params": _kv(
        "프로필 daily_log.metrics의 key (예: daily:skin)",
        "A key from the profile's daily_log.metrics (e.g. daily:skin)",
    ),
    "reason.default": _kv("개선 여지가 커요", "Most room to improve"),
    "commitment.title": _kv("{label} {num}{unit} {word}", "{label}: {word} {num}{unit}"),
    "commitment.why": _kv("{month} {value}{unit}", "{month}: {value}{unit}"),
    # ── monthly review: errors ──
    "err.commitments_unreadable": _kv("commitments.json을 읽을 수 없습니다: {err}", "Can't read commitments.json: {err}"),
    "err.commitments_no_items": _kv(
        "commitments.json 형식이 올바르지 않습니다 (items 배열 없음).",
        "commitments.json is malformed (no items array).",
    ),
    "err.commitments_schema": _kv(
        "지원하지 않는 commitments.json 스키마입니다: {schema}",
        "Unsupported commitments.json schema: {schema}",
    ),
    "err.target_op": _kv("target.op은 {ops} 중 하나여야 합니다.", "target.op must be one of {ops}."),
    "err.target_between": _kv(
        "between의 target.value는 [작은 값, 큰 값] 형태여야 합니다.",
        "For between, target.value must be [low, high].",
    ),
    "err.target_value": _kv("target.value는 숫자여야 합니다.", "target.value must be a number."),
    "err.month_format": _kv("월 형식이 올바르지 않습니다: {month} (YYYY-MM)", "Invalid month: {month} (YYYY-MM)"),
    "err.no_source_month": _kv(
        "기준 월을 알 수 없습니다. 먼저 CSV를 --history-dir와 함께 분석하세요.",
        "No source month yet. Analyze a CSV with --history-dir first.",
    ),
    "err.item_not_object": _kv("약속은 객체여야 합니다.", "Each commitment must be an object."),
    "err.title_required": _kv("title이 필요합니다.", "title is required."),
    "err.unknown_metric_hint": _kv(
        "카탈로그에 없는 지표입니다: {metric}. --list-metrics로 목록을 확인하세요.",
        "Not a catalog metric: {metric}. See --list-metrics for the list.",
    ),
    "err.unknown_metric": _kv("카탈로그에 없는 지표입니다: {metric}", "Not a catalog metric: {metric}"),
    "err.kind": _kv("kind는 {kinds} 중 하나여야 합니다.", "kind must be one of {kinds}."),
    "err.persona": _kv("persona는 {personas} 중 하나여야 합니다.", "persona must be one of {personas}."),
    "err.insight_id": _kv("insightId는 64자 이하 문자열이어야 합니다.", "insightId must be a string of at most 64 characters."),
    "err.carried_from": _kv("carriedFrom이 가리키는 약속이 없습니다: {carried}", "carriedFrom points to no commitment: {carried}"),
    "err.max_active": _kv(
        "{month} 진행 중 약속이 이미 {max}개입니다. 하나를 그만둔 뒤 담아주세요.",
        "{month} already has {max} active commitments. Drop one before adding another.",
    ),
    "err.no_default_target": _kv(
        "이 지표는 기본 목표를 정할 수 없어 바로 담을 수 없습니다. 코칭을 받아 목표를 정해 주세요.",
        "This metric has no default target, so it can't be added in one click. Set a target with a coach first.",
    ),
    "err.no_month_record": _kv("{month} 월간 기록이 없습니다.", "No monthly record for {month}."),
    "err.commitment_not_found": _kv("약속을 찾지 못했습니다: {id}", "Commitment not found: {id}"),
    "err.action": _kv("action은 {actions} 중 하나여야 합니다.", "action must be one of {actions}."),
    "err.accept_proposed_only": _kv("제안됨 상태의 약속만 담을 수 있습니다.", "Only proposed commitments can be accepted."),
    "err.drop_graded": _kv("채점이 끝난 약속은 그만둘 수 없습니다.", "A graded commitment can't be dropped."),
    "err.edit_graded": _kv("채점이 끝난 약속은 목표를 바꿀 수 없습니다.", "A graded commitment's target can't be changed."),
    "err.update_payload": _kv(
        "--update-commitment는 {{id, action, target?}} 객체를 받습니다.",
        "--update-commitment takes an {{id, action, target?}} object.",
    ),
    # ── offline HTML report ──
    "html.lang": _kv("ko", "en"),
    "html.title": _kv("Fit&Meal 월간 리포트", "Fit&Meal Monthly Report"),
    "html.meta": _kv("기간: {period} · 생성일: {generated} · 원본: {source}", "Period: {period} · Generated: {generated} · Source: {source}"),
    "html.weight_short": _kv("체중 데이터가 충분하지 않습니다.", "Not enough weight data."),
    "html.weight_dot": _kv("{date}: {kg}kg (7일평균 {ma}kg)", "{date}: {kg} kg (7-day avg {ma} kg)"),
    "html.weight_chart_aria": _kv("체중 및 7일 이동평균 추이 차트", "Weight and 7-day moving average"),
    "html.bp_row": _kv("{sets}세트 ({pct}%) · {vol}kg", "{sets} sets ({pct}%) · {vol} kg"),
    "html.status_low": _kv("부족", "Low"),
    "html.status_high": _kv("높음", "High"),
    "html.all_dates": _kv("전체", "All"),
    "html.no_hygiene": _kv("감지된 데이터 이상 없음", "No data issues found"),
    "html.fb_sets": _kv("{parts} ({sets}세트)", "{parts} ({sets} sets)"),
    "html.rest_day": _kv("휴식", "Rest"),
    "html.no_tags": _kv("특이태그 없음", "No notable tags"),
    "html.fb_meta": _kv("체중 {w} · 운동 {wo} · 식단태그 [{tags}]", "Weight {w} · Workout {wo} · Meal tags [{tags}]"),
    "html.kpi_sessions": _kv("운동 세션 (정제 후)", "Workout sessions (cleaned)"),
    "html.kpi_sessions_val": _kv("{n}회 / {sets}세트", "{n} sessions / {sets} sets"),
    "html.kpi_sessions_sub": _kv("평균 {dur}분 · 휴식 중앙값 {rest}초", "Avg {dur} min · median rest {rest} s"),
    "html.kpi_meal": _kv("평균 식단 점수", "Average meal score"),
    "html.kpi_meal_sub": _kv("총 {n}끼 · 야식 {late}회", "{n} meals · {late} late-night snacks"),
    "html.kpi_weight": _kv("체중 추이 (가벼운 요약)", "Weight trend (quick look)"),
    "html.kpi_weight_sub": _kv(
        "7일 이동평균 {ma}kg · 범위 {lo}~{hi}kg",
        "7-day average {ma} kg · range {lo}–{hi} kg",
    ),
    "html.hygiene": _kv("데이터 품질 진단 (Data Hygiene)", "Data hygiene"),
    "html.weight_chart": _kv("체중 추이 (일일 기록 점선 · 7일 이동평균 실선)", "Weight trend (daily: dashed · 7-day average: solid)"),
    "html.bp_volume": _kv("부위별 운동 볼륨", "Volume by body part"),
    "html.nutrients": _kv("식단 5대 영양 지표 평균 (1~5)", "Five nutrient indicators, average (1–5)"),
    "html.weekday_weekend": _kv("평일 vs 주말 식단 비교", "Weekday vs weekend meals"),
    "html.th_group": _kv("구분", ""),
    "html.th_meals": _kv("끼니수", "Meals"),
    "html.th_score": _kv("평균 점수", "Avg score"),
    "html.th_late": _kv("야식", "Late-night"),
    "html.times": _kv("{n}회", "{n}"),
    "html.feedback": _kv("일일 피드백 & 컨디션 타임라인", "Daily notes & condition timeline"),
    "html.no_feedback": _kv("피드백 기록이 없습니다.", "No daily notes."),
    "html.goals_title": _kv("목표 진행률 요약", "Goal progress summary"),
    "html.goals_weight_sub_date": _kv("남은 변화 {rem}kg · 목표일 {date} ({dday})", "{rem} kg to go · target {date} ({dday})"),
    "html.goals_weight_sub_rem": _kv("남은 변화 {rem}kg", "{rem} kg to go"),
    "html.goals_meal_val": _kv("본식 {main} / 목표 {target}끼 ({pct}%)", "Main {main} / {target} ({pct}%)"),
    "html.goals_meal_sub": _kv("달성 {hit}/{days}일 ({rate}%) · 전체 평균 {all}끼/일", "Met {hit}/{days}d ({rate}%) · all meals avg {all}/d"),
    "html.goals_streaks": _kv("연속 기록", "Streaks"),
    "html.goals_met": _kv("달성", "On target"),
    "html.goals_in_progress": _kv("진행중", "In progress"),
}
