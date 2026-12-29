"""Adapter: the Fit&Meal app's monthly CSV export → the canonical dataset (dataset_schema.py).

The export is several CSV tables in one file, each under a "[섹션]" line, after "# key: value"
header lines:

    # Fit&Meal 월 데이터
    # 기간: 2026-11-01 ~ 2026-11-30
    [운동]
    날짜,운동시간(분),...

Every section and column name the adapter knows is in SECTIONS and the *_COLUMNS tables below, each
canonical field with the names it may appear under. Supporting another language of the export means
adding its names there; nothing downstream changes.
"""

from __future__ import annotations

import csv
import io
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

try:  # imported as a package (tests, `python -m`)
    from scripts import dataset_schema as ds
    from scripts import i18n
except ModuleNotFoundError:  # run as a script; also when -I/-P left scripts/ off sys.path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import dataset_schema as ds  # type: ignore[no-redef]
    import i18n  # type: ignore[no-redef]

SOURCE_FORMAT = "fitnmeal_csv"

# Canonical domain → section names, in order of preference: when a file has several of them, the
# first one with rows is used (older exports named the activity table [걸음수] or [활동]).
SECTIONS: dict[str, tuple[str, ...]] = {
    "goal": ("목표",),
    "workout": ("운동",),
    "meal": ("식단",),
    "weight": ("체중",),
    "daily_note": ("일일피드백",),
    "activity": ("일일활동", "걸음수", "활동"),
    "sleep": ("수면",),
}
ALL_SECTION_NAMES: tuple[str, ...] = tuple(name for names in SECTIONS.values() for name in names)
SECTION_HEADER_RE = re.compile(r"^\[(" + "|".join(re.escape(n) for n in ALL_SECTION_NAMES) + r")\]\s*$")

# "# 기간: ..." header lines → metadata keys. Any other non-empty header line becomes the title
# (the first one only).
METADATA_KEYS: dict[str, str] = {"기간": "period", "생성일": "generated_at"}

# Canonical field → column names it may appear under. Text fields take the first non-empty column,
# numeric ones the first column with a readable number.
WORKOUT_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("날짜",),
    "duration_min": ("운동시간(분)",),
    "condition": ("운동후컨디션",),
    "exercise": ("운동명",),
    "set_index": ("세트순서",),
    "weight_kg": ("무게(kg)",),
    "reps": ("횟수",),
    "unilateral": ("단일운동",),  # "Y" / "N"
    "rest_target_sec": ("휴식목표(초)",),
    "rest_actual_sec": ("실제휴식(초)",),
    "start_time": ("시작시각",),
    "end_time": ("종료시각",),
    "body_part": ("운동부위",),
    "method": ("운동방식",),
    "session_title": ("세션제목",),
    "from_watch": ("워치측정",),  # "Y" / "N"
}
GOAL_COLUMNS: dict[str, tuple[str, ...]] = {
    "category": ("구분",),
    "metric": ("항목",),
    "value": ("값",),
    "unit": ("단위",),
    "start_date": ("시작일",),
    "target_date": ("목표일",),
    "note": ("비고",),
}
MEAL_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("날짜",),
    "time": ("식사시간",),
    "meal_type": ("식사종류",),
    "meal_style": ("식사방식",),
    "food": ("음식",),
    "satiety": ("포만감",),
    "post_state": ("식후상태",),
    "score": ("식단점수",),
    "protein": ("단백질(1-5)",),
    "fiber": ("식이섬유(1-5)",),
    "refined_carb": ("정제탄수(1-5)",),
    "fat": ("유분·지방(1-5)",),
    "sodium": ("나트륨(1-5)",),
}
MEAL_NUTRIENT_FIELDS: tuple[str, ...] = ("protein", "fiber", "refined_carb", "fat", "sodium")
WEIGHT_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("날짜",),
    "weight_kg": ("체중(kg)",),
}
DAILY_NOTE_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("날짜",),
    "text": ("피드백",),
}
ACTIVITY_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("날짜",),
    "steps": ("걸음수", "걸음", "steps", "보행수"),
    "active_kcal": ("활동칼로리(kcal)", "활동칼로리", "active_kcal", "calories"),
}
SLEEP_COLUMNS: dict[str, tuple[str, ...]] = {
    "date": ("기상날짜", "날짜"),
    "sleep_minutes": ("총수면(분)", "수면시간(분)", "수면(분)", "sleep_minutes"),
    "sleep_hours": ("수면시간(시간)", "수면(시간)", "수면시간", "sleep_hours"),
    "deep_min": ("깊은수면(분)", "deep_minutes"),
    "rem_min": ("렘수면(분)", "rem_minutes"),
    "light_min": ("얕은수면(분)", "light_minutes"),
    "awake_min": ("깨어남(분)", "awake_minutes"),
    "bedtime": ("취침시각",),
    "waketime": ("기상시각",),
    "source": ("데이터출처",),
}


def parse_sections(raw_text: str) -> tuple[dict[str, str], dict[str, list[dict[str, str]]]]:
    """Splits the export into header metadata and rows per section name, keeping multiline quoted
    fields intact. Rows whose cells are all empty are dropped; keys and values are stripped."""
    raw_text = raw_text.lstrip("\ufeff")
    metadata: dict[str, str] = {}
    section_buffers: dict[str, list[str]] = defaultdict(list)
    current_section: str | None = None

    for line in raw_text.splitlines(keepends=True):
        stripped = line.strip()
        if current_section is None and stripped.startswith("#"):
            meta_body = stripped.lstrip("#").strip()
            for label, key in METADATA_KEYS.items():
                if meta_body.startswith(f"{label}:"):
                    metadata[key] = meta_body.split(":", 1)[1].strip()
                    break
            else:
                if meta_body:
                    metadata.setdefault("title", meta_body)
            continue
        header_match = SECTION_HEADER_RE.match(stripped)
        if header_match:
            current_section = header_match.group(1)
            continue
        if current_section is not None:
            section_buffers[current_section].append(line)

    sections: dict[str, list[dict[str, str]]] = {}
    for name in ALL_SECTION_NAMES:
        buf = "".join(section_buffers.get(name, [])).strip()
        rows: list[dict[str, str]] = []
        if buf:
            for row in csv.DictReader(io.StringIO(buf)):
                cleaned = {
                    (k.strip() if k is not None else ""): (v.strip() if v is not None else "")
                    for k, v in row.items()
                    if k is not None
                }
                if any(cleaned.values()):
                    rows.append(cleaned)
        sections[name] = rows
    return metadata, sections


# The app's wording for categorical values → dataset_schema codes. English words and the codes
# themselves are recognized by dataset_schema.to_code without being listed here.
CONDITION_WORDS = {"개운함": "refreshed", "보통": "normal", "지침": "tired"}
MEAL_TYPE_WORDS = {"아침": "breakfast", "점심": "lunch", "저녁": "dinner", "간식": "snack", "야식": "late_night"}
MEAL_STYLE_WORDS = {
    "집밥": "home_cooked",
    "외식": "eating_out",
    "배달·포장": "delivery",
    "가공·간편식": "convenience",
    "카페·디저트": "cafe",
}
SATIETY_WORDS = {"가벼움": "light", "적당함": "moderate", "배부름": "full"}
POST_STATE_WORDS = {"편안함": "comfortable", "더부룩함": "bloated", "졸림": "sleepy"}
BODY_PART_WORDS = {
    "가슴": "chest",
    "등": "back",
    "하체": "legs",
    "둔근": "legs",
    "엉덩이": "legs",
    "팔": "arms",
    "이두": "arms",
    "삼두": "arms",
    "전완": "arms",
    "어깨": "shoulder",
    "코어": "core",
    "복근": "core",
    "기타": "other",
}
WORKOUT_METHOD_WORDS = {
    "바벨": "barbell",
    "덤벨": "dumbbell",
    "머신": "machine",
    "케이블": "cable",
    "맨몸": "bodyweight",
    "스미스": "smith",
    "스미스머신": "smith",
    "케틀벨": "kettlebell",
    "밴드": "band",
    "이지바": "ez_bar",
    "기타": "other",
}
GOAL_CATEGORY_WORDS = {
    "체중": "weight",
    "운동": "workout",
    "식단": "meal",
    "연속기록": "streak",
}
GOAL_METRIC_WORDS = {
    "시작체중": "start_weight",
    "목표체중": "target_weight",
    "주간운동횟수": "weekly_sessions",
    "주간운동시간": "weekly_duration_min",
    "주간볼륨": "weekly_volume_kg",
    "일일목표끼니": "daily_meals",
    "최고식단연속": "best_meal_streak",
    "최고운동주간연속": "best_workout_week_streak",
}
GOAL_UNIT_WORDS = {
    "kg": "kg",
    "회/주": "per_week",
    "분/주": "min_per_week",
    "kg/주": "kg_per_week",
    "끼/일": "meals_per_day",
    "일": "days",
    "주": "weeks",
}
GOAL_NOTE_WORDS = {
    "진행중": "in_progress",
    "달성": "achieved",
    "종료": "ended",
    "미달성": "missed",
    "역대최고": "all_time_best",
}


def _domain_rows(sections: dict[str, list[dict[str, str]]], domain: str) -> list[dict[str, str]]:
    for name in SECTIONS[domain]:
        if sections.get(name):
            return sections[name]
    return []


def _text(row: dict[str, str], cols: dict[str, tuple[str, ...]], field: str) -> str:
    return ds.first_text(row, cols[field])


def _num(row: dict[str, str], cols: dict[str, tuple[str, ...]], field: str) -> float | None:
    return ds.first_number(row, cols[field])


def _int(row: dict[str, str], cols: dict[str, tuple[str, ...]], field: str) -> int | None:
    return ds.first_int(row, cols[field])


def _workout_set(row: dict[str, str]) -> ds.WorkoutSet:
    c = WORKOUT_COLUMNS
    return {
        "date": _text(row, c, "date"),
        "duration_min": _int(row, c, "duration_min"),
        "condition": ds.to_code(_text(row, c, "condition"), ds.CONDITIONS, CONDITION_WORDS),
        "exercise": _text(row, c, "exercise"),
        "set_index": _int(row, c, "set_index"),
        "weight_kg": _num(row, c, "weight_kg"),
        "reps": _int(row, c, "reps"),
        "unilateral": _text(row, c, "unilateral").upper() == "Y",
        "rest_target_sec": _int(row, c, "rest_target_sec"),
        "rest_actual_sec": _int(row, c, "rest_actual_sec"),
        "start_time": _text(row, c, "start_time"),
        "end_time": _text(row, c, "end_time"),
        "body_part": ds.to_code(_text(row, c, "body_part"), ds.BODY_PART_VOCAB, BODY_PART_WORDS),
        "method": ds.to_code(_text(row, c, "method"), ds.WORKOUT_METHODS, WORKOUT_METHOD_WORDS),
        "session_title": _text(row, c, "session_title"),
        "from_watch": _text(row, c, "from_watch").upper() == "Y",
    }


def _goal_entry(row: dict[str, str]) -> ds.GoalEntry:
    c = GOAL_COLUMNS
    return {
        "category": ds.to_code(_text(row, c, "category"), ds.GOAL_CATEGORIES, GOAL_CATEGORY_WORDS),
        "metric": ds.to_code(_text(row, c, "metric"), ds.GOAL_METRICS, GOAL_METRIC_WORDS),
        "value": _num(row, c, "value"),
        "unit": ds.to_code(_text(row, c, "unit"), ds.GOAL_UNITS, GOAL_UNIT_WORDS),
        "start_date": _text(row, c, "start_date"),
        "target_date": _text(row, c, "target_date"),
        "note": ds.to_code(_text(row, c, "note"), ds.GOAL_NOTES, GOAL_NOTE_WORDS),
    }


def _meal(row: dict[str, str]) -> ds.Meal:
    c = MEAL_COLUMNS
    meal: dict[str, Any] = {field: _text(row, c, field) for field in ("date", "time", "food")}
    meal["meal_type"] = ds.to_code(_text(row, c, "meal_type"), ds.MEAL_TYPES, MEAL_TYPE_WORDS)
    meal["meal_style"] = ds.to_code(_text(row, c, "meal_style"), ds.MEAL_STYLES, MEAL_STYLE_WORDS)
    meal["satiety"] = ds.to_code(_text(row, c, "satiety"), ds.SATIETY, SATIETY_WORDS)
    meal["post_state"] = ds.to_code(_text(row, c, "post_state"), ds.POST_STATES, POST_STATE_WORDS)
    meal["score"] = _num(row, c, "score")
    for field in MEAL_NUTRIENT_FIELDS:
        meal[field] = _num(row, c, field)
    return meal  # type: ignore[return-value]


def _nutrient_precision_warning(rows: list[dict[str, str]]) -> dict[str, Any] | None:
    """The app once recorded the five indicators as whole numbers, later with decimals. Both parse
    the same; the switch is reported so a reader knows why early values look coarser."""
    has_int_only = has_decimal = False
    for row in rows:
        for field in MEAL_NUTRIENT_FIELDS:
            raw = ds.first_text(row, MEAL_COLUMNS[field])
            if raw:
                if "." in raw:
                    has_decimal = True
                else:
                    has_int_only = True
    if has_int_only and has_decimal:
        return {"type": "mixed_nutrient_precision", "detail": i18n.tr("warn.mixed_nutrient_precision")}
    return None


def _sleep_night(row: dict[str, str]) -> ds.SleepNight:
    c = SLEEP_COLUMNS
    night: dict[str, Any] = {field: _text(row, c, field) for field in ("date", "bedtime", "waketime", "source")}
    for field in ("sleep_minutes", "sleep_hours", "deep_min", "rem_min", "light_min", "awake_min"):
        night[field] = _num(row, c, field)
    return night  # type: ignore[return-value]


def dataset_from_text(raw_text: str) -> ds.Dataset:
    metadata, sections = parse_sections(raw_text)
    dataset = ds.new_dataset(SOURCE_FORMAT, metadata)

    dataset["goals"] = [_goal_entry(r) for r in _domain_rows(sections, "goal")]
    dataset["workout_sets"] = [_workout_set(r) for r in _domain_rows(sections, "workout")]
    meal_rows = _domain_rows(sections, "meal")
    dataset["meals"] = [_meal(r) for r in meal_rows]
    dataset["weights"] = [
        {"date": _text(r, WEIGHT_COLUMNS, "date"), "weight_kg": _num(r, WEIGHT_COLUMNS, "weight_kg")}
        for r in _domain_rows(sections, "weight")
    ]
    dataset["daily_notes"] = [
        {"date": _text(r, DAILY_NOTE_COLUMNS, "date"), "text": _text(r, DAILY_NOTE_COLUMNS, "text")}
        for r in _domain_rows(sections, "daily_note")
    ]
    dataset["activity"] = [
        {
            "date": _text(r, ACTIVITY_COLUMNS, "date"),
            "steps": _num(r, ACTIVITY_COLUMNS, "steps"),
            "active_kcal": _num(r, ACTIVITY_COLUMNS, "active_kcal"),
        }
        for r in _domain_rows(sections, "activity")
    ]
    dataset["sleep"] = [_sleep_night(r) for r in _domain_rows(sections, "sleep")]

    precision = _nutrient_precision_warning(meal_rows)
    if precision:
        dataset["source_warnings"]["meal"] = [precision]
    return dataset


def load(csv_path: str | Path) -> ds.Dataset:
    return dataset_from_text(Path(csv_path).read_text(encoding="utf-8-sig"))
