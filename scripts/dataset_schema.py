"""The canonical dataset every input format is converted into before analysis.

analyze_csv.analyze_dataset() reads only this shape, so a new input (an English Fit&Meal export, a
free-form spreadsheet, notes an agent converted) needs an adapter that fills it, not a new analyzer.
Adapters live next to this file as adapter_<format>.py; adapter_fitnmeal.py is the reference.

Field names are English and fixed. Numbers are parsed (float/int, None when missing or unreadable)
and free text (exercise, food, notes) stays as written. Categorical fields hold language-neutral codes
from the vocabularies below (CONDITIONS, MEAL_TYPES, ...), so "야식" and "Late-night snack" both
arrive as "late_night"; the UI and reports translate codes back for display. A value the adapter
can't map is kept as written rather than dropped, and "" means not recorded.

Units are fixed too: kilograms, minutes, seconds, kcal. An adapter converts (lb → kg) before
filling a record, so the analyzer never sees a unit.

Standard library only, like the rest of scripts/.
"""

from __future__ import annotations

from typing import Any, TypedDict

DATASET_SCHEMA_VERSION = 1


class WorkoutSet(TypedDict):
    """One set. Consecutive sets with the same date and duration_min form a session; set_index 0
    after a non-negative index also starts one (see analyze_csv._build_workout_sessions)."""

    date: str  # YYYY-MM-DD, "" when missing
    duration_min: int | None  # the session's length, repeated on each of its sets
    condition: str  # CONDITIONS code: how the session felt afterwards
    exercise: str
    set_index: int | None  # 0-based order within the exercise
    weight_kg: float | None  # load per side when unilateral
    reps: int | None
    unilateral: bool  # volume counts both sides
    rest_target_sec: int | None
    rest_actual_sec: int | None


class Meal(TypedDict):
    date: str
    time: str  # HH:MM as recorded; may be "" or out of range
    meal_type: str  # MEAL_TYPES code
    meal_style: str  # MEAL_STYLES code
    food: str
    satiety: str  # SATIETY code
    post_state: str  # POST_STATES code: how the body felt after the meal
    score: float | None  # the source's overall meal score
    # Five nutrient indicators on a 1–5 scale (higher = more of it)
    protein: float | None
    fiber: float | None
    refined_carb: float | None
    fat: float | None
    sodium: float | None


class WeightEntry(TypedDict):
    date: str
    weight_kg: float | None


class DailyNote(TypedDict):
    """Free-text daily log. Profile metrics ("손피부 2/5") and symptom keywords are read from it."""

    date: str
    text: str


class ActivityDay(TypedDict):
    date: str
    steps: float | None
    active_kcal: float | None


class SleepNight(TypedDict):
    date: str  # the wake-up date
    sleep_minutes: float | None  # preferred over sleep_hours when both are present and positive
    sleep_hours: float | None
    deep_min: float | None
    rem_min: float | None
    light_min: float | None
    awake_min: float | None
    bedtime: str
    waketime: str
    source: str  # where the device data came from, e.g. "HealthConnect"


class Dataset(TypedDict):
    schema: int  # DATASET_SCHEMA_VERSION
    source_format: str  # the adapter that produced it, e.g. "fitnmeal_csv"
    # The source's header lines: period ("2026-11-01 ~ 2026-11-30"), generated_at, title. Passed
    # through to the analysis output as-is.
    metadata: dict[str, str]
    workout_sets: list[WorkoutSet]
    meals: list[Meal]
    weights: list[WeightEntry]
    daily_notes: list[DailyNote]
    activity: list[ActivityDay]
    sleep: list[SleepNight]
    # Data-hygiene warnings only the adapter can see (they depend on the raw text), by domain:
    # "workout", "meal" or "activity". The analysis lists each after that domain's own warnings.
    source_warnings: dict[str, list[dict[str, Any]]]


# ── Categorical vocabularies ─────────────────────────────────────
# The codes a categorical field may hold. Adapters map their source's wording onto these; matching is
# case-insensitive and also accepts the code itself and the English words listed, so an English
# export or a hand-made sheet that writes "Tired" or "late night" maps without an adapter table.

CONDITIONS: dict[str, tuple[str, ...]] = {
    "refreshed": ("refreshed", "fresh", "great", "good"),
    "normal": ("normal", "okay", "ok", "average"),
    "tired": ("tired", "exhausted", "fatigued", "drained"),
}
MEAL_TYPES: dict[str, tuple[str, ...]] = {
    "breakfast": ("breakfast",),
    "lunch": ("lunch",),
    "dinner": ("dinner", "supper"),
    "snack": ("snack", "snacks"),
    "late_night": ("late_night", "late night", "late-night", "late-night snack", "late night snack", "midnight snack"),
}
MEAL_STYLES: dict[str, tuple[str, ...]] = {
    "home_cooked": ("home_cooked", "home cooked", "home-cooked", "homemade", "home"),
    "eating_out": ("eating_out", "eating out", "eat out", "restaurant", "dine out", "dining out"),
    "delivery": ("delivery", "takeout", "take-out", "takeaway", "delivery/takeout"),
    "convenience": ("convenience", "processed", "ready meal", "instant", "packaged", "convenience food"),
    "cafe": ("cafe", "café", "dessert", "cafe/dessert"),
}
SATIETY: dict[str, tuple[str, ...]] = {
    "light": ("light", "not full", "hungry"),
    "moderate": ("moderate", "satisfied", "just right"),
    "full": ("full", "stuffed", "too full"),
}
POST_STATES: dict[str, tuple[str, ...]] = {
    "comfortable": ("comfortable", "fine", "good"),
    "bloated": ("bloated", "heavy"),
    "sleepy": ("sleepy", "drowsy"),
    "upset": ("upset", "indigestion", "upset stomach"),
}
BODY_PARTS: tuple[str, ...] = ("chest", "back", "legs", "arms", "shoulder", "core")  # + "other"
OTHER_BODY_PART = "other"
UNKNOWN = "unknown"  # what the analysis reports for a categorical field left blank


def to_code(value: str, vocabulary: dict[str, tuple[str, ...]], source_words: dict[str, str] | None = None) -> str:
    """The vocabulary code for `value`: from the adapter's own `source_words` first, then the code
    names and English words. Blank stays blank; anything unrecognized is returned as written."""
    raw = value.strip()
    if not raw:
        return ""
    if source_words and raw in source_words:
        return source_words[raw]
    folded = raw.casefold()
    for code, words in vocabulary.items():
        if folded == code or folded in words:
            return code
    return raw


def new_dataset(source_format: str, metadata: dict[str, str] | None = None) -> Dataset:
    return {
        "schema": DATASET_SCHEMA_VERSION,
        "source_format": source_format,
        "metadata": dict(metadata or {}),
        "workout_sets": [],
        "meals": [],
        "weights": [],
        "daily_notes": [],
        "activity": [],
        "sleep": [],
        "source_warnings": {},
    }


# ── Value parsing shared by adapters ─────────────────────────────


def to_float(val: str | None) -> float | None:
    if val is None:
        return None
    s = val.strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def to_int(val: str | None) -> int | None:
    f = to_float(val)
    return int(round(f)) if f is not None else None


def first_number(row: dict[str, str], columns: tuple[str, ...]) -> float | None:
    """The first of `columns` that the row has with a readable number."""
    for col in columns:
        if row.get(col):
            val = to_float(row[col])
            if val is not None:
                return val
    return None


def first_int(row: dict[str, str], columns: tuple[str, ...]) -> int | None:
    f = first_number(row, columns)
    return int(round(f)) if f is not None else None


def first_text(row: dict[str, str], columns: tuple[str, ...]) -> str:
    """The first of `columns` that the row has non-empty, else ""."""
    for col in columns:
        if row.get(col):
            return row[col]
    return ""
