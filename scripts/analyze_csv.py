#!/usr/bin/env python3
"""Fit&Meal analyzer and offline HTML dashboard generator.

Reading input is the adapters' job (adapter_*.py → dataset_schema.Dataset); this file analyzes the
canonical dataset, whatever produced it."""

from __future__ import annotations

import argparse
import functools
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

try:  # imported as a package (tests, `python -m`)
    from scripts import adapter_fitnmeal, dashboard_html, i18n, monthly_review
    from scripts import dataset_schema as ds
except ModuleNotFoundError:  # run as a script; also when -I/-P left scripts/ off sys.path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import adapter_fitnmeal  # type: ignore[no-redef]
    import dashboard_html  # type: ignore[no-redef]
    import dataset_schema as ds  # type: ignore[no-redef]
    import i18n  # type: ignore[no-redef]
    import monthly_review  # type: ignore[no-redef]

# Re-export offline HTML renderer for backward compatibility.
_load_logo_data_uri = dashboard_html._load_logo_data_uri
_svg_weight_chart = dashboard_html._svg_weight_chart
render_html_dashboard = dashboard_html.render_html_dashboard

SCHEMA_VERSION = 6  # 6: CSV [목표] section and 6 new [운동] columns (start/end time, body_part, method, session_title, from_watch)
TEST_WORKOUT_KEYWORDS = ("가나다", "test", "테스트", "dummy", "샘플")

# Keywords are matched case-insensitively. Korean ones match anywhere in the text; ASCII ones only as
# whole words (plural "s"/"es" allowed, space or hyphen optional inside), so "ab" doesn't hit "cable"
# and "row" doesn't hit "throw". See contains_keyword().
#
# Order matters: more specific rules come before broader ones (e.g., 제이엠 프레스 -> 팔 before 프레스 -> 가슴,
# "leg curl" -> legs before "curl" -> arms).
BODY_PART_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("core", (
        "크런치", "플랭크", "레그 레이즈", "ab", "복근",
        "crunch", "plank", "leg raise", "knee raise", "abs", "sit up", "russian twist", "ab wheel", "rollout",
        "dead bug", "hollow hold", "wood chop", "oblique",
    )),
    ("legs", (
        "스쿼트", "레그 프레스", "레그프레스", "레그 익스텐션", "레그 컬", "레그컬", "이너 타이", "아우터 타이", "어덕션", "어브덕션", "데드 리프트", "데드리프트", "런지", "카프",
        "squat", "leg press", "leg extension", "leg curl", "adduction", "abduction", "adductor", "abductor", "deadlift",
        "dead lift", "rdl", "lunge", "calf", "calves", "hip thrust", "glute", "hamstring", "step up", "good morning",
    )),
    ("arms", (
        "바이셉", "트라이셉", "푸시 다운", "푸시다운", "오버헤드 익스텐션", "리스트 컬", "해머 컬", "제이엠 프레스", "jm", "컬",
        "bicep", "biceps", "tricep", "triceps", "push down", "pushdown", "overhead extension", "skull crusher",
        "wrist curl", "hammer curl", "jm press", "kickback", "curl",
    )),
    ("shoulder", (
        "숄더", "레터럴 레이즈", "리버스 플라이", "오버헤드 프레스", "사레레", "후면",
        "shoulder", "lateral raise", "front raise", "reverse fly", "rear delt", "delt", "overhead press", "ohp",
        "military press", "arnold press", "face pull", "upright row",
    )),
    ("back", (
        "랫 풀", "랫풀", "풀 다운", "풀다운", "로우", "풀 업", "풀업", "슈러그", "백 익스텐션", "친업",
        "lat pull", "lat pulldown", "pulldown", "pull down", "row", "pull up", "pullup", "chin up", "chinup",
        "shrug", "back extension", "lat", "pullover",
    )),
    ("chest", (
        "벤치", "체스트", "펙덱", "딥스", "플라이", "푸시업",
        "bench", "chest", "pec deck", "pec", "dip", "fly", "flye", "flies", "push up", "pushup", "crossover",
    )),
]

TRIGGER_RULES: dict[str, tuple[str, ...]] = {
    "refined_carb_flour": (
        "빵", "도넛", "과자", "초코", "초콜릿", "라면", "짜파게티", "파스타", "피자",
        "크레페", "와플", "몽쉘", "에이스", "산도", "떡볶이", "호빵", "호떡",
        "콘푸로스트", "콘플레이크", "케이크", "타르트", "붕어빵", "커스타드", "포스틱",
        "스윙칩", "찹쌀선과", "버터 난",
        "bread", "toast", "bagel", "donut", "doughnut", "cookie", "cracker", "chocolate", "ramen", "instant noodle",
        "pasta", "spaghetti", "pizza", "crepe", "waffle", "pancake", "cake", "cheesecake", "cupcake", "tart",
        "pastry", "pastries", "croissant", "muffin", "cereal", "cornflakes", "naan", "biscuit", "pretzel", "brownie",
        "scone", "tteokbokki",
    ),
    "dairy": (
        "우유", "치즈", "라떼", "밀크티", "크림", "요거트", "아이스크림", "버터", "싸만코", "엔초", "누가바", "비비빅",
        "milk", "cheese", "cheesecake", "latte", "milk tea", "cream", "yogurt", "yoghurt", "ice cream", "butter",
        "milkshake", "cappuccino", "mozzarella", "parmesan", "cheddar",
    ),
    "spicy_high_sodium": (
        "떡볶이", "라면", "열라면", "라멘", "김치찌개", "짬뽕", "젓갈", "김치볶음밥",
        "spicy", "ramen", "instant noodle", "tteokbokki", "kimchi stew", "kimchi fried rice", "jjamppong", "hot pot",
        "pickle", "salted fish",
    ),
    "fried_processed": (
        "돈까스", "돈가스", "치킨", "감자튀김", "너겟", "치즈스틱", "피자", "버거", "탕수육", "스윙칩", "만두",
        "fried", "fries", "nugget", "cutlet", "tonkatsu", "schnitzel", "burger", "hamburger", "hot dog", "sausage",
        "bacon", "pizza", "chips", "crisps", "cheese stick", "mozzarella stick", "tempura", "dumpling", "spring roll",
        "sweet and sour pork",
    ),
    "alcohol": (
        "맥주", "소주", "하이네켄", "와인", "하이볼",
        "beer", "soju", "wine", "whisky", "whiskey", "highball", "cocktail", "vodka", "sake", "makgeolli", "gin",
        "rum", "tequila", "lager", "champagne", "alcohol",
    ),
    "caffeine": (
        "아메리카노", "라떼", "커피", "밀크티", "부스터",
        "coffee", "americano", "latte", "espresso", "cappuccino", "cold brew", "milk tea", "energy drink", "matcha",
        "booster",
    ),
}

FEEDBACK_KEYWORD_GROUPS: dict[str, tuple[str, ...]] = {
    "sleep_fatigue": (
        "피곤", "피로", "늦게 자", "낮잠", "잠", "졸림", "지침", "수면",
        "tired", "fatigue", "fatigued", "exhausted", "sleepy", "drowsy", "nap", "slept late", "stayed up", "sleep",
        "insomnia",
    ),
    "stress": (
        "스트레스", "고통", "회사", "압박", "예민",
        "stress", "stressed", "stressful", "anxious", "anxiety", "pressure", "overwhelmed", "irritable", "deadline",
    ),
    "immune_illness": (
        "입술", "부르틈", "부르튼", "뾰루지", "감기", "코", "몸살", "목",
        "chapped lips", "cold sore", "pimple", "cold", "flu", "runny nose", "stuffy nose", "sore throat", "fever",
        "cough", "body ache",
    ),
    "skin_atopic": (
        "피부", "습진", "아토피", "가려", "두드러기", "붉", "발진", "각질", "손",
        "skin", "eczema", "atopic", "dermatitis", "itchy", "itch", "itching", "hives", "rash", "redness", "flaky",
    ),
}


def _round_or_none(val: float | None, digits: int = 2) -> float | None:
    return round(val, digits) if val is not None else None


def _parse_hour_float(time_str: str | None) -> float | None:
    if not time_str or ":" not in time_str:
        return None
    parts = time_str.strip().split(":", 1)
    try:
        hour = int(parts[0])
        minute = int(parts[1])
    except ValueError:
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return round(hour + minute / 60.0, 2)


@functools.lru_cache(maxsize=None)
def _ascii_keyword_re(keyword: str) -> re.Pattern[str]:
    words = [re.escape(w) for w in re.split(r"[\s-]+", keyword.strip()) if w]
    return re.compile(r"(?<![a-z0-9])" + r"[\s-]?".join(words) + r"(?:s|es)?(?![a-z0-9])")


def contains_keyword(lowered_text: str, keyword: str) -> bool:
    """`keyword` in already-lowercased text: anywhere for Korean, as a whole word for ASCII."""
    kw = keyword.lower()
    if kw.isascii():
        return _ascii_keyword_re(kw).search(lowered_text) is not None
    return kw in lowered_text


def classify_body_part(exercise_name: str) -> str:
    """A dataset_schema.BODY_PARTS code, or "other"."""
    lowered = exercise_name.strip().lower()
    for part, keywords in BODY_PART_RULES:
        for kw in keywords:
            if contains_keyword(lowered, kw):
                return part
    return ds.OTHER_BODY_PART


def tag_meal_triggers(food_text: str) -> list[str]:
    lowered = food_text.lower()
    tags: list[str] = []
    for tag, keywords in TRIGGER_RULES.items():
        if any(contains_keyword(lowered, kw) for kw in keywords):
            tags.append(tag)
    return tags


# Profile → feedback keywords (6-3B). Profile keys mirror mcp-server/src/profile.ts.
SKIN_AREA_KEYWORDS: dict[str, tuple[str, ...]] = {
    "hand": ("손", "hand"),
    "face": ("얼굴", "face"),
    "neck": ("목 부위", "목덜미", "목 피부", "neck"),  # bare "목" already means a sore throat in immune_illness
    "inner_elbow": ("팔 접힘", "팔접힘", "팔 안쪽", "inner elbow", "elbow crease"),
    "legs": ("다리", "leg"),
}
TRIGGER_FEEDBACK_KEYWORDS: dict[str, tuple[str, tuple[str, ...]]] = {
    "sleep_debt": ("sleep_fatigue", ("수면 부족", "잠 부족", "못 잤", "lack of sleep", "short on sleep", "didn't sleep", "couldn't sleep")),
    "late_wakeup": ("sleep_fatigue", ("늦잠", "overslept", "slept in", "woke up late")),
    "stress": ("stress", ("스트레스", "stress")),
}


def build_feedback_groups(
    profile: dict[str, Any] | None,
) -> tuple[dict[str, tuple[str, ...]], dict[str, list[str]]]:
    """Default keyword groups plus words from the profile (skin areas/type, known triggers).

    Returns the groups and, for transparency, which words were added per group.
    Without a profile the groups are exactly FEEDBACK_KEYWORD_GROUPS.
    """
    groups = {k: tuple(v) for k, v in FEEDBACK_KEYWORD_GROUPS.items()}
    added: dict[str, list[str]] = {}
    if not profile:
        return groups, added

    def add(group: str, words: tuple[str, ...]) -> None:
        new = [w for w in words if isinstance(w, str) and w.strip() and w not in groups[group]]
        if new:
            groups[group] = groups[group] + tuple(new)
            added.setdefault(group, []).extend(new)

    skin = profile.get("skin") or {}
    for area in skin.get("areas") or []:
        add("skin_atopic", SKIN_AREA_KEYWORDS.get(area, (str(area),)))
    if skin.get("type"):
        add("skin_atopic", (str(skin["type"]),))
    for trigger in (profile.get("condition") or {}).get("triggers") or []:
        if trigger in TRIGGER_FEEDBACK_KEYWORDS:
            group, words = TRIGGER_FEEDBACK_KEYWORDS[trigger]
            add(group, words)
    return groups, added


def parse_daily_metrics(
    daily_notes: list[ds.DailyNote], metrics: list[dict[str, Any]] | None
) -> dict[str, Any] | None:
    """Reads the profile's one-line daily log (e.g. "손피부 2/5, 수면 6.5h, 음주 O"; "skin 2/5,
    sleep 6.5h, alcohol Y") into numbers.

    Lines that don't follow the format are simply skipped (they still feed keyword flags).
    Returns None when the profile defines no metrics.
    """
    if not metrics:
        return None
    compiled: list[tuple[str, str, str, re.Pattern[str]]] = []
    for m in metrics:
        label = str(m.get("label") or m.get("key") or "").strip()
        key = str(m.get("key") or label).strip()
        scale = m.get("scale")
        if not label or scale not in ("1-5", "h", "yn"):
            continue
        lab = re.escape(label)
        if scale == "1-5":
            pattern = rf"{lab}\s*[:：]?\s*([1-5](?:\.\d+)?)\s*/\s*5"
        elif scale == "h":
            pattern = rf"{lab}\s*[:：]?\s*(\d{{1,2}}(?:\.\d+)?)\s*(?:h|시간)"
        else:
            pattern = rf"{lab}\s*[:：]?\s*([OXoxYyNn○×])(?![A-Za-z])"
        compiled.append((key, label, scale, re.compile(pattern)))
    if not compiled:
        return None

    series: list[dict[str, Any]] = []
    for note in sorted(daily_notes, key=lambda n: n["date"]):
        dt = note["date"]
        text = note["text"]
        values: dict[str, Any] = {}
        for key, _label, scale, rx in compiled:
            match = rx.search(text)
            if not match:
                continue
            raw = match.group(1)
            values[key] = raw.upper() in ("O", "○", "Y") if scale == "yn" else float(raw)
        if dt and values:
            series.append({"date": dt, "values": values})

    summary: dict[str, Any] = {}
    for key, label, scale, _rx in compiled:
        vals = [s["values"][key] for s in series if key in s["values"]]
        entry: dict[str, Any] = {"label": label, "scale": scale, "count": len(vals)}
        if vals:
            if scale == "yn":
                yes = sum(1 for v in vals if v)
                entry.update(yes_count=yes, yes_pct=round(yes / len(vals) * 100))
            else:
                entry.update(
                    avg=round(sum(vals) / len(vals), 2), min=min(vals), max=max(vals), latest=vals[-1]
                )
        summary[key] = entry

    return {
        "metrics": [{"key": k, "label": l, "scale": sc} for k, l, sc, _ in compiled],
        "series": series,
        "summary": summary,
        "days_with_any": len(series),
        "feedback_days": len([n for n in daily_notes if n["date"]]),
    }


def extract_feedback_flags(text: str, groups: dict[str, tuple[str, ...]] | None = None) -> list[str]:
    lowered = text.lower()
    flags: list[str] = []
    for group, keywords in (groups or FEEDBACK_KEYWORD_GROUPS).items():
        if any(contains_keyword(lowered, kw) for kw in keywords):
            flags.append(group)
    return flags


def _build_workout_sessions(
    workout_sets: list[ds.WorkoutSet],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Group workout set rows into sessions and flag test/anomalous records."""
    warnings: list[dict[str, Any]] = []
    sessions: list[dict[str, Any]] = []

    current_session: dict[str, Any] | None = None
    prev_date: str | None = None
    prev_duration: int | None = None
    prev_set_idx: int | None = None
    prev_start_time: str | None = None

    for wset in workout_sets:
        dt = wset["date"]
        duration = wset["duration_min"]
        condition = wset["condition"]
        exercise = wset["exercise"]
        set_idx = wset["set_index"]
        weight = wset["weight_kg"] or 0.0
        reps = wset["reps"] or 0
        unilateral = wset["unilateral"]
        target_rest = wset["rest_target_sec"]
        actual_rest = wset["rest_actual_sec"]
        start_time = wset.get("start_time") or ""
        end_time = wset.get("end_time") or ""
        csv_body_part = wset.get("body_part") or ""
        method = wset.get("method") or ""
        session_title = wset.get("session_title") or ""
        from_watch = bool(wset.get("from_watch", False))

        is_new_session = (
            current_session is None
            or dt != prev_date
            or duration != prev_duration
            or (set_idx == 0 and prev_set_idx is not None and prev_set_idx >= 0)
            or (bool(start_time) and bool(prev_start_time) and start_time != prev_start_time)
        )
        if is_new_session:
            current_session = {
                "date": dt,
                "duration_min": duration,
                "condition": condition,
                "start_time": start_time,
                "end_time": end_time,
                "session_title": session_title,
                "from_watch": from_watch,
                "sets": [],
                "has_test_exercise": False,
            }
            sessions.append(current_session)
        else:
            if not current_session["start_time"] and start_time:
                current_session["start_time"] = start_time
            if not current_session["end_time"] and end_time:
                current_session["end_time"] = end_time
            if not current_session["session_title"] and session_title:
                current_session["session_title"] = session_title
            current_session["from_watch"] = current_session["from_watch"] or from_watch

        is_test = any(kw in exercise.lower() for kw in TEST_WORKOUT_KEYWORDS)
        if is_test:
            current_session["has_test_exercise"] = True

        multiplier = 2 if unilateral else 1
        set_volume = weight * reps * multiplier
        est_1rm = weight * (1.0 + reps / 30.0) if weight > 0 and reps > 0 else 0.0
        resolved_body_part = csv_body_part if csv_body_part else classify_body_part(exercise)

        current_session["sets"].append(
            {
                "exercise": exercise,
                "body_part": resolved_body_part,
                "method": method,
                "set_order": set_idx,
                "weight_kg": weight,
                "reps": reps,
                "unilateral": unilateral,
                "volume_kg": round(set_volume, 2),
                "est_1rm": round(est_1rm, 2),
                "target_rest_sec": target_rest,
                "actual_rest_sec": actual_rest,
                "is_test": is_test,
            }
        )
        prev_date = dt
        prev_duration = duration
        prev_set_idx = set_idx
        prev_start_time = start_time

    clean_sessions: list[dict[str, Any]] = []
    for sess in sessions:
        dur = sess["duration_min"]
        test_names = sorted({s["exercise"] for s in sess["sets"] if s["is_test"]})
        if test_names:
            warnings.append(
                {
                    "type": "test_workout_excluded",
                    "date": sess["date"],
                    "duration_min": dur,
                    "detail": i18n.tr("warn.test_workout_excluded", names=", ".join(test_names), sets=len(sess["sets"])),
                }
            )
            continue

        if dur is not None and dur > 180:
            warnings.append(
                {
                    "type": "duration_anomaly_high",
                    "date": sess["date"],
                    "duration_min": dur,
                    "detail": i18n.tr("warn.duration_anomaly_high", dur=dur),
                }
            )
        elif dur == 0:
            warnings.append(
                {
                    "type": "duration_unrecorded_zero",
                    "date": sess["date"],
                    "duration_min": dur,
                    "detail": i18n.tr("warn.duration_unrecorded_zero"),
                }
            )

        clean_sets = [s for s in sess["sets"] if not s["is_test"]]
        sess["sets"] = clean_sets
        sess["total_sets"] = len(clean_sets)
        sess["total_volume_kg"] = round(sum(s["volume_kg"] for s in clean_sets), 1)
        clean_sessions.append(sess)

    return clean_sessions, warnings


_PART_RANK = {p: i for i, p in enumerate((*ds.BODY_PARTS, ds.OTHER_BODY_PART))}


def _sorted_parts(parts: Any) -> list[str]:
    """Body-part codes in the fixed display order (chest, back, legs, arms, shoulder, core, other)."""
    return sorted(parts, key=lambda p: (_PART_RANK.get(p, len(_PART_RANK)), p))


def analyze_workouts(workout_sets: list[ds.WorkoutSet]) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    clean_sessions, warnings = _build_workout_sessions(workout_sets)

    body_part_stats: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"sets": 0, "volume_kg": 0.0, "sessions": set()}
    )
    exercise_history: dict[str, list[dict[str, Any]]] = defaultdict(list)
    all_rests: list[int] = []
    target_rest_pairs: list[tuple[int, int]] = []
    condition_sessions: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)

    valid_durations = [
        s["duration_min"]
        for s in clean_sessions
        if s["duration_min"] is not None and 0 < s["duration_min"] <= 180
    ]
    total_valid_duration_min = sum(valid_durations)
    method_stats: dict[str, dict[str, Any]] = defaultdict(lambda: {"sets": 0, "volume_kg": 0.0})

    sessions_detail: list[dict[str, Any]] = []
    weekly_buckets: dict[str, dict[str, Any]] = {}
    present_body_parts: set[str] = set()

    for sess in clean_sessions:
        dt = sess["date"]
        by_date[dt].append(sess)
        cond_key = sess["condition"] or ds.UNKNOWN
        sess_rests = [st["actual_rest_sec"] for st in sess["sets"] if st["actual_rest_sec"] is not None]
        bp_set_counts: Counter[str] = Counter(st["body_part"] for st in sess["sets"])
        bp_vol_totals: Counter[str] = Counter()
        for st in sess["sets"]:
            bp_vol_totals[st["body_part"]] += st["volume_kg"]
        present_body_parts.update(bp_set_counts.keys())
        primary_bp = (
            max(
                bp_set_counts.items(),
                key=lambda item: (item[1], bp_vol_totals[item[0]], -_PART_RANK.get(item[0], len(_PART_RANK))),
            )[0]
            if bp_set_counts
            else ds.OTHER_BODY_PART
        )
        avg_sess_rest = round(statistics.mean(sess_rests), 1) if sess_rests else None
        start_time = sess.get("start_time") or ""
        end_time = sess.get("end_time") or ""
        session_title = sess.get("session_title") or ""
        from_watch = bool(sess.get("from_watch", False))

        sessions_detail.append(
            {
                "date": dt,
                "duration_min": sess["duration_min"],
                "condition": cond_key,
                "total_sets": sess["total_sets"],
                "total_volume_kg": sess["total_volume_kg"],
                "avg_rest_sec": avg_sess_rest,
                "body_parts": _sorted_parts(bp_set_counts.keys()),
                "body_part_sets": dict(bp_set_counts),
                "primary_body_part": primary_bp,
                "start_time": start_time or None,
                "end_time": end_time or None,
                "start_hour_float": _parse_hour_float(start_time),
                "end_hour_float": _parse_hour_float(end_time),
                "session_title": session_title or None,
                "from_watch": from_watch,
            }
        )

        if dt:
            d_obj = datetime.strptime(dt, "%Y-%m-%d").date()
            week_key = (d_obj - timedelta(days=d_obj.weekday())).isoformat()
            wk_entry = weekly_buckets.setdefault(
                week_key,
                {
                    "total_sets": 0,
                    "total_volume_kg": 0.0,
                    "cells": defaultdict(lambda: {"sets": 0, "volume_kg": 0.0, "days": set()}),
                },
            )
            wk_entry["total_sets"] += sess["total_sets"]
            wk_entry["total_volume_kg"] += sess["total_volume_kg"]
            for st in sess["sets"]:
                bp_cell = wk_entry["cells"][st["body_part"]]
                bp_cell["sets"] += 1
                bp_cell["volume_kg"] += st["volume_kg"]
                bp_cell["days"].add(dt)

        condition_sessions[cond_key].append(
            {
                "date": dt,
                "sets": sess["total_sets"],
                "volume_kg": sess["total_volume_kg"],
                "duration_min": sess["duration_min"],
                "avg_rest_sec": avg_sess_rest,
                "body_parts": _sorted_parts(bp_set_counts.keys()),
            }
        )

        for st in sess["sets"]:
            bp = st["body_part"]
            body_part_stats[bp]["sets"] += 1
            body_part_stats[bp]["volume_kg"] += st["volume_kg"]
            body_part_stats[bp]["sessions"].add(dt)
            if st.get("method"):
                method_stats[st["method"]]["sets"] += 1
                method_stats[st["method"]]["volume_kg"] += st["volume_kg"]

            exercise_history[st["exercise"]].append(
                {
                    "date": dt,
                    "body_part": bp,
                    "method": st.get("method") or "",
                    "weight_kg": st["weight_kg"],
                    "reps": st["reps"],
                    "est_1rm": st["est_1rm"],
                    "volume_kg": st["volume_kg"],
                    "actual_rest_sec": st["actual_rest_sec"],
                }
            )
            if st["actual_rest_sec"] is not None:
                all_rests.append(st["actual_rest_sec"])
                if st["target_rest_sec"] is not None:
                    target_rest_pairs.append((st["target_rest_sec"], st["actual_rest_sec"]))

    total_sets = sum(v["sets"] for v in body_part_stats.values())
    total_volume = sum(v["volume_kg"] for v in body_part_stats.values())

    body_parts_out: dict[str, Any] = {}
    for bp, info in sorted(body_part_stats.items(), key=lambda item: item[1]["sets"], reverse=True):
        body_parts_out[bp] = {
            "sets": info["sets"],
            "set_share_pct": round((info["sets"] / total_sets * 100.0), 1) if total_sets else 0.0,
            "volume_kg": round(info["volume_kg"], 1),
            "volume_share_pct": round((info["volume_kg"] / total_volume * 100.0), 1) if total_volume else 0.0,
            "days": len(info["sessions"]),
        }

    exercises_out: dict[str, Any] = {}
    exercise_series_candidates: list[tuple[str, list[dict[str, Any]], int]] = []
    for ex_name, entries in sorted(exercise_history.items(), key=lambda x: len(x[1]), reverse=True):
        weights = [e["weight_kg"] for e in entries]
        e1rms = [e["est_1rm"] for e in entries]
        sess_count = len({e["date"] for e in entries})
        bp_counts = Counter(e["body_part"] for e in entries if e.get("body_part"))
        if bp_counts:
            max_bp_count = max(bp_counts.values())
            resolved_bp = next(
                (e["body_part"] for e in reversed(entries) if bp_counts.get(e.get("body_part")) == max_bp_count),
                classify_body_part(ex_name),
            )
        else:
            resolved_bp = classify_body_part(ex_name)
        method_counts = Counter(e["method"] for e in entries if e.get("method"))
        resolved_method = method_counts.most_common(1)[0][0] if method_counts else None
        exercises_out[ex_name] = {
            "body_part": resolved_bp,
            "method": resolved_method,
            "total_sets": len(entries),
            "sessions": sess_count,
            "max_weight_kg": max(weights) if weights else 0.0,
            "best_est_1rm_kg": round(max(e1rms), 1) if e1rms else 0.0,
            "first_date": entries[0]["date"],
            "latest_date": entries[-1]["date"],
            "latest_max_weight_kg": max(
                e["weight_kg"] for e in entries if e["date"] == entries[-1]["date"]
            ),
        }
        exercise_series_candidates.append((ex_name, entries, sess_count))

    exercise_series_candidates.sort(
        key=lambda item: (item[2] >= 2, len(item[1]), item[2]), reverse=True
    )
    exercise_series: dict[str, Any] = {}
    for ex_name, entries, sess_count in exercise_series_candidates[:20]:
        by_ex_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for entry in entries:
            by_ex_date[entry["date"]].append(entry)
        points: list[dict[str, Any]] = []
        for ex_dt in sorted(by_ex_date.keys()):
            day_entries = by_ex_date[ex_dt]
            day_rests = [e["actual_rest_sec"] for e in day_entries if e["actual_rest_sec"] is not None]
            points.append(
                {
                    "date": ex_dt,
                    "max_weight_kg": max(e["weight_kg"] for e in day_entries),
                    "best_est_1rm_kg": round(max(e["est_1rm"] for e in day_entries), 1),
                    "total_volume_kg": round(sum(e["volume_kg"] for e in day_entries), 1),
                    "sets": len(day_entries),
                    "avg_rest_sec": round(statistics.mean(day_rests), 1) if day_rests else None,
                }
            )
        first_e1rm = points[0]["best_est_1rm_kg"] if points else 0.0
        last_e1rm = points[-1]["best_est_1rm_kg"] if points else 0.0
        trend_pct = (
            round(((last_e1rm - first_e1rm) / first_e1rm * 100.0), 1)
            if len(points) >= 2 and first_e1rm > 0
            else None
        )
        latest_dt = points[-1]["date"]
        latest_sets = [
            {
                "weight_kg": e["weight_kg"],
                "reps": e["reps"],
                "rest_sec": e["actual_rest_sec"],
            }
            for e in by_ex_date[latest_dt]
        ]
        ex_meta = exercises_out[ex_name]
        exercise_series[ex_name] = {
            "body_part": ex_meta["body_part"],
            "method": ex_meta["method"],
            "total_sets": ex_meta["total_sets"],
            "sessions": sess_count,
            "max_weight_kg": ex_meta["max_weight_kg"],
            "best_est_1rm_kg": ex_meta["best_est_1rm_kg"],
            "trend_pct": trend_pct,
            "points": points,
            "latest_sets": latest_sets,
        }

    matrix_body_parts = list(ds.BODY_PARTS)
    extra_parts = sorted(p for p in present_body_parts if p not in ds.BODY_PARTS and p != ds.OTHER_BODY_PART)
    matrix_body_parts.extend(extra_parts)
    if ds.OTHER_BODY_PART in present_body_parts:
        matrix_body_parts.append(ds.OTHER_BODY_PART)

    weekly_weeks: list[dict[str, Any]] = []
    for idx, week_key in enumerate(sorted(weekly_buckets.keys())):
        wk = weekly_buckets[week_key]
        cells_out: dict[str, dict[str, Any]] = {}
        for bp in matrix_body_parts:
            raw_cell = wk["cells"].get(bp)
            cells_out[bp] = {
                "sets": raw_cell["sets"] if raw_cell else 0,
                "volume_kg": round(raw_cell["volume_kg"], 1) if raw_cell else 0.0,
                "days": len(raw_cell["days"]) if raw_cell else 0,
            }
        weekly_weeks.append(
            {
                "week_key": week_key,
                "label": f"W{idx + 1} ({week_key[5:]})",
                "total_sets": wk["total_sets"],
                "total_volume_kg": round(wk["total_volume_kg"], 1),
                "cells": cells_out,
            }
        )
    weekly_body_part_matrix = {
        "body_parts": matrix_body_parts,
        "weeks": weekly_weeks,
    }

    sorted_rests = sorted(all_rests)
    p90_rest = sorted_rests[int(0.9 * (len(sorted_rests) - 1))] if sorted_rests else None
    rest_buckets = {
        "under_60s": sum(1 for r in all_rests if r < 60),
        "60_to_120s": sum(1 for r in all_rests if 60 <= r <= 120),
        "120_to_180s": sum(1 for r in all_rests if 120 < r <= 180),
        "over_180s": sum(1 for r in all_rests if r > 180),
    }
    target_compliance = None
    if target_rest_pairs:
        within = sum(1 for tgt, act in target_rest_pairs if act <= tgt * 1.15)
        target_compliance = {
            "measured_sets": len(target_rest_pairs),
            "within_target_15pct_count": within,
            "compliance_pct": round(within / len(target_rest_pairs) * 100.0, 1),
        }

    condition_summary: dict[str, Any] = {}
    for cond, items in condition_sessions.items():
        rests = [i["avg_rest_sec"] for i in items if i["avg_rest_sec"] is not None]
        condition_summary[cond] = {
            "sessions": len(items),
            "avg_sets": round(statistics.mean(i["sets"] for i in items), 1),
            "avg_volume_kg": round(statistics.mean(i["volume_kg"] for i in items), 1),
            "avg_rest_sec": round(statistics.mean(rests), 1) if rests else None,
            "dates": [i["date"] for i in items],
        }

    active_weeks = len(weekly_weeks)
    clean_count = len(clean_sessions)

    method_total_sets = sum(v["sets"] for v in method_stats.values())
    method_total_vol = sum(v["volume_kg"] for v in method_stats.values())
    method_breakdown: dict[str, Any] = {}
    if method_total_sets > 0:
        for m_code, info in sorted(method_stats.items(), key=lambda item: item[1]["sets"], reverse=True):
            method_breakdown[m_code] = {
                "sets": info["sets"],
                "set_share_pct": round(info["sets"] / method_total_sets * 100.0, 1),
                "volume_kg": round(info["volume_kg"], 1),
                "volume_share_pct": round(info["volume_kg"] / method_total_vol * 100.0, 1) if method_total_vol else 0.0,
            }

    watch_count = sum(1 for s in clean_sessions if s.get("from_watch"))
    watch_analytics = {
        "watch_sessions": watch_count,
        "total_sessions": clean_count,
        "watch_session_pct": round(watch_count / clean_count * 100.0, 1) if clean_count else 0.0,
    }

    start_hours = [h for h in (_parse_hour_float(s.get("start_time")) for s in clean_sessions) if h is not None]
    end_hours = [h for h in (_parse_hour_float(s.get("end_time")) for s in clean_sessions) if h is not None]
    tod_buckets = {"morning": 0, "afternoon": 0, "evening": 0, "late_night": 0}
    for h in start_hours:
        if 5.0 <= h < 12.0:
            tod_buckets["morning"] += 1
        elif 12.0 <= h < 18.0:
            tod_buckets["afternoon"] += 1
        elif 18.0 <= h < 22.0:
            tod_buckets["evening"] += 1
        else:
            tod_buckets["late_night"] += 1
    time_of_day = {
        "recorded_sessions": len(start_hours),
        "avg_start_hour": round(statistics.mean(start_hours), 2) if start_hours else None,
        "avg_end_hour": round(statistics.mean(end_hours), 2) if end_hours else None,
        "buckets": tod_buckets,
    }

    summary = {
        "total_clean_sessions": clean_count,
        "workout_days": len(by_date),
        "active_weeks": active_weeks,
        "avg_sessions_per_week": round(clean_count / active_weeks, 1) if active_weeks else None,
        "total_sets": total_sets,
        "avg_sets_per_session": round(total_sets / clean_count, 1) if clean_count else None,
        "total_volume_kg": round(total_volume, 1),
        "avg_volume_per_session_kg": round(total_volume / clean_count, 1) if clean_count else None,
        "total_valid_duration_min": total_valid_duration_min,
        "avg_duration_per_week_min": round(total_valid_duration_min / active_weeks, 1) if active_weeks else None,
        "avg_volume_per_week_kg": round(total_volume / active_weeks, 1) if active_weeks else None,
        "avg_valid_duration_min": round(statistics.mean(valid_durations), 1) if valid_durations else None,
        "body_parts": body_parts_out,
        "method_breakdown": method_breakdown,
        "watch_analytics": watch_analytics,
        "time_of_day": time_of_day,
        "rest_analytics": {
            "measured_sets": len(all_rests),
            "mean_sec": round(statistics.mean(all_rests), 1) if all_rests else None,
            "median_sec": round(statistics.median(all_rests), 1) if all_rests else None,
            "p90_sec": p90_rest,
            "buckets": rest_buckets,
            "target_compliance": target_compliance,
        },
        "condition_breakdown": condition_summary,
        "sessions_detail": sorted(sessions_detail, key=lambda s: s["date"]),
        "weekly_body_part_matrix": weekly_body_part_matrix,
        "exercise_series": exercise_series,
        "all_exercises": exercises_out,
    }
    return summary, warnings, by_date


def analyze_meals(meal_records: list[ds.Meal]) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    warnings: list[dict[str, Any]] = []
    meals: list[dict[str, Any]] = []
    by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)

    nutrient_keys = ("protein", "fiber", "refined_carb", "fat", "sodium")

    for rec in meal_records:
        dt = rec["date"]
        nutrients: dict[str, float | None] = {key: rec[key] for key in nutrient_keys}  # type: ignore[literal-required]

        food = rec["food"]
        tags = tag_meal_triggers(food)
        parsed_dt = datetime.strptime(dt, "%Y-%m-%d").date() if dt else None
        is_weekend = parsed_dt.weekday() >= 5 if parsed_dt else False
        time_str = rec["time"]

        meal_obj = {
            "date": dt,
            "time": time_str,
            "hour_float": _parse_hour_float(time_str),
            "weekday_idx": parsed_dt.weekday() if parsed_dt else None,
            "meal_type": rec["meal_type"] or ds.UNKNOWN,
            "meal_style": rec["meal_style"] or ds.UNKNOWN,
            "food": food,
            "satiety": rec["satiety"],
            "post_state": rec["post_state"],
            "score": rec["score"],
            "nutrients": nutrients,
            "trigger_tags": tags,
            "is_weekend": is_weekend,
        }
        meals.append(meal_obj)
        by_date[dt].append(meal_obj)

    def _agg_subset(items: list[dict[str, Any]]) -> dict[str, Any]:
        scores = [m["score"] for m in items if m["score"] is not None]
        nut_avgs: dict[str, float | None] = {}
        for key in nutrient_keys:
            vals = [m["nutrients"][key] for m in items if m["nutrients"][key] is not None]
            nut_avgs[key] = round(statistics.mean(vals), 2) if vals else None
        days = len({m["date"] for m in items if m["date"]})
        return {
            "meal_count": len(items),
            "days": days,
            "avg_score": round(statistics.mean(scores), 2) if scores else None,
            "nutrients": nut_avgs,
            "late_night_count": sum(1 for m in items if m["meal_type"] == "late_night"),
            "snack_count": sum(1 for m in items if m["meal_type"] == "snack"),
        }

    by_type: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_style: dict[str, list[dict[str, Any]]] = defaultdict(list)
    trigger_counts: Counter[str] = Counter()
    snack_hours: Counter[str] = Counter()

    for m in meals:
        by_type[m["meal_type"]].append(m)
        by_style[m["meal_style"]].append(m)
        for t in m["trigger_tags"]:
            trigger_counts[t] += 1
        if m["meal_type"] in ("snack", "late_night") and ":" in m["time"]:
            hour = m["time"].split(":", 1)[0].zfill(2)
            snack_hours[f"{hour}:00"] += 1

    weekday_meals = [m for m in meals if not m["is_weekend"]]
    weekend_meals = [m for m in meals if m["is_weekend"]]

    meal_events = [
        {
            "date": m["date"],
            "time": m["time"],
            "hour_float": m["hour_float"],
            "weekday_idx": m["weekday_idx"],
            "meal_type": m["meal_type"],
            "meal_style": m["meal_style"],
            "score": m["score"],
            "nutrients": m["nutrients"],
            "satiety": m["satiety"],
            "trigger_tags": m["trigger_tags"],
            "food": m["food"],
        }
        for m in sorted(meals, key=lambda x: (x["date"], x["time"]))
    ]

    satiety_counts: Counter[str] = Counter()
    for m in meals:
        if m["satiety"]:
            satiety_counts[m["satiety"]] += 1

    # Eating window across dates (daytime meals >= 05:00; post-midnight 00:00..04:59 counted separately)
    first_hours: list[float] = []
    last_hours: list[float] = []
    spans: list[float] = []
    after_midnight_count = 0
    late_night_days = 0
    for dt_key, day_items in by_date.items():
        if not dt_key:
            continue
        if any(m["meal_type"] == "late_night" for m in day_items):
            late_night_days += 1
        hrs = [m["hour_float"] for m in day_items if m["hour_float"] is not None]
        after_midnight_count += sum(1 for h in hrs if h < 5.0)
        day_hrs = [h for h in hrs if h >= 5.0]
        if day_hrs:
            f_h = min(day_hrs)
            l_h = max(day_hrs)
            first_hours.append(f_h)
            last_hours.append(l_h)
            if len(day_hrs) >= 2:
                spans.append(l_h - f_h)

    eating_window = {
        "measured_days": len(spans),
        "avg_first_hour": round(statistics.mean(first_hours), 2) if first_hours else None,
        "avg_last_hour": round(statistics.mean(last_hours), 2) if last_hours else None,
        "avg_span_hours": round(statistics.mean(spans), 1) if spans else None,
        "over_12h_days": sum(1 for sp in spans if sp >= 12.0),
        "after_midnight_count": after_midnight_count,
    }

    overall_agg = _agg_subset(meals)
    overall_days = overall_agg["days"]

    summary = {
        "overall": overall_agg,
        "avg_meals_per_day": round(len(meals) / overall_days, 1) if overall_days else None,
        "late_night_day_count": late_night_days,
        "eating_window": eating_window,
        "satiety_counts": dict(satiety_counts),
        "weekday_vs_weekend": {
            "weekday": _agg_subset(weekday_meals),
            "weekend": _agg_subset(weekend_meals),
        },
        "by_meal_type": {k: _agg_subset(v) for k, v in by_type.items()},
        "by_meal_style": {k: _agg_subset(v) for k, v in by_style.items()},
        "trigger_tag_counts": dict(trigger_counts.most_common()),
        "snack_latenight_hours": dict(sorted(snack_hours.items())),
        "meal_events": meal_events,
    }
    return summary, warnings, by_date


def analyze_weights(entries: list[ds.WeightEntry]) -> dict[str, Any]:
    by_date: dict[str, list[float]] = defaultdict(list)
    for entry in entries:
        dt = entry["date"]
        w = entry["weight_kg"]
        if not dt or w is None or w <= 0:
            continue
        try:
            iso = date.fromisoformat(dt.strip()[:10]).isoformat()
        except ValueError:
            continue
        by_date[iso].append(w)

    if not by_date:
        return {"count": 0, "series": []}

    # Collapse same-date multiple measurements to a single daily average so series,
    # delta_kg, ma7_kg, timeline, and correlations stay 1-to-1 consistent.
    points: list[dict[str, Any]] = [
        {"date": iso, "weight_kg": round(statistics.mean(by_date[iso]), 2)}
        for iso in sorted(by_date.keys())
    ]

    # O(N) sliding window in exact integer hundredths to avoid floating-point drift.
    parsed_dates = [date.fromisoformat(p["date"]) for p in points]
    scaled = [round(p["weight_kg"] * 100) for p in points]
    left = 0
    window_sum_100 = 0
    for idx, p in enumerate(points):
        cur_d = parsed_dates[idx]
        window_sum_100 += scaled[idx]
        cutoff = cur_d - timedelta(days=6)
        while parsed_dates[left] < cutoff:
            window_sum_100 -= scaled[left]
            left += 1
        window_len = idx - left + 1
        q, r = divmod(window_sum_100, window_len)
        if r * 2 > window_len or (r * 2 == window_len and q % 2 == 1):
            q += 1
        p["ma7_kg"] = q / 100
        p["delta_kg"] = (scaled[idx] - scaled[idx - 1]) / 100 if idx > 0 else None

    min_pt = min(points, key=lambda x: x["weight_kg"])
    max_pt = max(points, key=lambda x: x["weight_kg"])

    return {
        "count": len(points),
        "start_date": points[0]["date"],
        "start_kg": points[0]["weight_kg"],
        "latest_date": points[-1]["date"],
        "latest_kg": points[-1]["weight_kg"],
        "latest_ma7_kg": points[-1]["ma7_kg"],
        "min_kg": min_pt["weight_kg"],
        "min_date": min_pt["date"],
        "max_kg": max_pt["weight_kg"],
        "max_date": max_pt["date"],
        "net_change_kg": round(points[-1]["weight_kg"] - points[0]["weight_kg"], 2),
        "series": points,
    }


def analyze_activity(days: list[ds.ActivityDay]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Daily activity (steps + active calories), flagging sync outliers."""
    warnings: list[dict[str, Any]] = []
    by_date: dict[str, dict[str, Any]] = {}
    for day in days:
        dt = day["date"]
        steps_val = day["steps"]
        kcal_val = day["active_kcal"]
        if not dt or steps_val is None or steps_val < 0:
            continue
        steps_int = int(round(steps_val))
        kcal_int = int(round(kcal_val)) if kcal_val is not None and kcal_val >= 0 else None
        is_kcal_outlier = kcal_int is not None and steps_int >= 3000 and 0 < kcal_int < 20
        if is_kcal_outlier:
            warnings.append(
                {
                    "type": "activity_kcal_partial_low",
                    "date": dt,
                    "detail": i18n.tr("warn.activity_kcal_partial_low", kcal=kcal_int, steps=f"{steps_int:,}"),
                }
            )
        by_date[dt] = {
            "date": dt,
            "steps": steps_int,
            "active_kcal": kcal_int,
            "kcal_valid": kcal_int is not None and not is_kcal_outlier,
        }

    if not by_date:
        return {"count": 0, "series": []}, warnings

    series_raw = [by_date[dt] for dt in sorted(by_date.keys())]
    step_vals = [p["steps"] for p in series_raw]
    valid_kcals = [p["active_kcal"] for p in series_raw if p["kcal_valid"] and p["active_kcal"] is not None]
    min_pt = min(series_raw, key=lambda x: x["steps"])
    max_pt = max(series_raw, key=lambda x: x["steps"])

    series_out = [
        {"date": p["date"], "steps": p["steps"], "active_kcal": p["active_kcal"]}
        for p in series_raw
    ]

    summary = {
        "count": len(series_out),
        "avg_steps": round(statistics.mean(step_vals)),
        "max_steps": max_pt["steps"],
        "max_steps_date": max_pt["date"],
        "min_steps": min_pt["steps"],
        "min_steps_date": min_pt["date"],
        "over_10k_days": sum(1 for s in step_vals if s >= 10000),
        "avg_active_kcal": round(statistics.mean(valid_kcals)) if valid_kcals else None,
        "series": series_out,
    }
    return summary, warnings


def analyze_sleep(nights: list[ds.SleepNight]) -> dict[str, Any]:
    """Nightly sleep (wake date, bed/wake times, total/deep/REM/light/awake minutes)."""
    by_date: dict[str, dict[str, Any]] = {}
    for night in nights:
        dt = night["date"]
        total_min_val = night["sleep_minutes"]
        if total_min_val is not None and total_min_val > 0:
            total_min = int(round(total_min_val))
            hours = round(total_min / 60.0, 2)
        else:
            hours_val = night["sleep_hours"]
            if hours_val is None or hours_val <= 0:
                continue
            hours = round(hours_val, 2)
            total_min = int(round(hours * 60))

        if not dt or not (0 < hours <= 24):
            continue

        deep_val = night["deep_min"]
        rem_val = night["rem_min"]
        light_val = night["light_min"]
        awake_val = night["awake_min"]

        deep_min = int(round(deep_val)) if deep_val is not None and deep_val >= 0 else None
        rem_min = int(round(rem_val)) if rem_val is not None and rem_val >= 0 else None
        light_min = int(round(light_val)) if light_val is not None and light_val >= 0 else None
        awake_min = int(round(awake_val)) if awake_val is not None and awake_val >= 0 else None
        deep_rem_pct = (
            round((deep_min + rem_min) / total_min * 100.0, 1)
            if deep_min is not None and rem_min is not None and total_min > 0
            else None
        )

        by_date[dt] = {
            "date": dt,
            "bedtime": night["bedtime"] or None,
            "waketime": night["waketime"] or None,
            "total_min": total_min,
            "hours": hours,
            "deep_min": deep_min,
            "rem_min": rem_min,
            "light_min": light_min,
            "awake_min": awake_min,
            "deep_rem_pct": deep_rem_pct,
            "source": night["source"] or None,
        }

    if not by_date:
        return {"count": 0, "series": []}

    series = [by_date[dt] for dt in sorted(by_date.keys())]
    hrs = [p["hours"] for p in series]
    deeps = [p["deep_min"] for p in series if p["deep_min"] is not None]
    rems = [p["rem_min"] for p in series if p["rem_min"] is not None]
    dr_pcts = [p["deep_rem_pct"] for p in series if p["deep_rem_pct"] is not None]

    return {
        "count": len(series),
        "avg_hours": round(statistics.mean(hrs), 1),
        "min_hours": round(min(hrs), 1),
        "max_hours": round(max(hrs), 1),
        "avg_deep_min": round(statistics.mean(deeps)) if deeps else None,
        "avg_rem_min": round(statistics.mean(rems)) if rems else None,
        "avg_deep_rem_pct": round(statistics.mean(dr_pcts), 1) if dr_pcts else None,
        "under_6h_days": sum(1 for h in hrs if h < 6.0),
        "series": series,
    }


def build_cross_timeline(
    workouts_by_date: dict[str, list[dict[str, Any]]],
    meals_by_date: dict[str, list[dict[str, Any]]],
    weight_summary: dict[str, Any],
    daily_notes: list[ds.DailyNote],
    activity_summary: dict[str, Any] | None = None,
    sleep_summary: dict[str, Any] | None = None,
    feedback_groups: dict[str, tuple[str, ...]] | None = None,
) -> list[dict[str, Any]]:
    weights_by_date = {p["date"]: p for p in weight_summary.get("series", [])}
    feedback_by_date = {n["date"]: n["text"] for n in daily_notes if n["date"]}
    activity_by_date = {p["date"]: p for p in (activity_summary or {}).get("series", [])}
    sleep_by_date = {p["date"]: p for p in (sleep_summary or {}).get("series", [])}

    all_dates = sorted(
        set(workouts_by_date.keys())
        | set(meals_by_date.keys())
        | set(weights_by_date.keys())
        | set(feedback_by_date.keys())
        | set(activity_by_date.keys())
        | set(sleep_by_date.keys())
    )

    daily_meal_tags: dict[str, dict[str, Any]] = {}
    nutrient_fields = ("protein", "fiber", "refined_carb", "fat", "sodium")
    for dt in all_dates:
        day_meals = meals_by_date.get(dt, [])
        tags = sorted({t for m in day_meals for t in m["trigger_tags"]})
        scores = [m["score"] for m in day_meals if m["score"] is not None]
        nut_avgs: dict[str, float | None] = {}
        for nf in nutrient_fields:
            vals = [m["nutrients"][nf] for m in day_meals if m["nutrients"].get(nf) is not None]
            nut_avgs[nf] = round(statistics.mean(vals), 2) if vals else None
        valid_hours = [m["hour_float"] for m in day_meals if m.get("hour_float") is not None]
        regular_hours = [h for h in valid_hours if h >= 5.0]
        first_hour = min(regular_hours) if regular_hours else (min(valid_hours) if valid_hours else None)
        last_hour = max(valid_hours) if valid_hours else None
        daily_meal_tags[dt] = {
            "meal_count": len(day_meals),
            "avg_score": round(statistics.mean(scores), 2) if scores else None,
            "had_late_night": any(m["meal_type"] == "late_night" for m in day_meals),
            "snack_count": sum(1 for m in day_meals if m["meal_type"] == "snack"),
            "trigger_tags": tags,
            "nutrients": nut_avgs,
            "first_meal_hour": first_hour,
            "last_meal_hour": last_hour,
        }

    timeline: list[dict[str, Any]] = []
    for dt in all_dates:
        day_workouts = workouts_by_date.get(dt, [])
        workout_info = None
        if day_workouts:
            bps = _sorted_parts({st["body_part"] for s in day_workouts for st in s["sets"]})
            bp_sets = Counter(st["body_part"] for s in day_workouts for st in s["sets"])
            valid_durs = [
                s["duration_min"]
                for s in day_workouts
                if s["duration_min"] is not None and 0 < s["duration_min"] <= 180
            ]
            rests = [
                st["actual_rest_sec"]
                for s in day_workouts
                for st in s["sets"]
                if st["actual_rest_sec"] is not None
            ]
            start_times = [s["start_time"] for s in day_workouts if s.get("start_time")]
            end_times = [s["end_time"] for s in day_workouts if s.get("end_time")]
            session_titles = list(dict.fromkeys(s["session_title"] for s in day_workouts if s.get("session_title")))
            workout_info = {
                "sessions": len(day_workouts),
                "body_parts": bps,
                "body_part_sets": dict(bp_sets),
                "total_sets": sum(s["total_sets"] for s in day_workouts),
                "total_volume_kg": round(sum(s["total_volume_kg"] for s in day_workouts), 1),
                "duration_min": sum(valid_durs) if valid_durs else None,
                "avg_rest_sec": round(statistics.mean(rests), 1) if rests else None,
                "conditions": [s["condition"] for s in day_workouts if s["condition"]],
                "start_time": min(start_times) if start_times else None,
                "end_time": max(end_times) if end_times else None,
                "session_titles": session_titles,
                "from_watch": any(s.get("from_watch") for s in day_workouts),
            }

        fb_text = feedback_by_date.get(dt, "")
        fb_flags = extract_feedback_flags(fb_text, feedback_groups) if fb_text else []

        act_pt = activity_by_date.get(dt)
        slp_pt = sleep_by_date.get(dt)

        entry: dict[str, Any] = {
            "date": dt,
            "weight": weights_by_date.get(dt),
            "workout": workout_info,
            "meal": daily_meal_tags.get(dt),
            "feedback": fb_text or None,
            "feedback_flags": fb_flags,
            "activity": (
                {"steps": act_pt["steps"], "active_kcal": act_pt["active_kcal"]}
                if act_pt
                else None
            ),
            "sleep": (
                {
                    "hours": slp_pt["hours"],
                    "total_min": slp_pt["total_min"],
                    "deep_min": slp_pt["deep_min"],
                    "rem_min": slp_pt["rem_min"],
                    "light_min": slp_pt["light_min"],
                    "awake_min": slp_pt["awake_min"],
                    "bedtime": slp_pt["bedtime"],
                    "waketime": slp_pt["waketime"],
                }
                if slp_pt
                else None
            ),
        }

        if fb_flags:
            d_obj = datetime.strptime(dt, "%Y-%m-%d").date()
            d1 = (d_obj - timedelta(days=1)).isoformat()
            d2 = (d_obj - timedelta(days=2)).isoformat()
            entry["delayed_context"] = {
                "d_minus_1": daily_meal_tags.get(d1),
                "d_minus_2": daily_meal_tags.get(d2),
            }

        timeline.append(entry)

    return timeline


def compute_correlations(timeline: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute cross-domain correlations across weight, meals, workouts, and delayed symptoms."""
    by_date = {entry["date"]: entry for entry in timeline if entry.get("date")}

    def _split_delta_stats(pairs: list[tuple[bool, float]]) -> dict[str, Any]:
        with_vals = [d for flag, d in pairs if flag]
        without_vals = [d for flag, d in pairs if not flag]
        return {
            "with_avg_delta_kg": round(statistics.mean(with_vals), 2) if with_vals else None,
            "with_n": len(with_vals),
            "without_avg_delta_kg": round(statistics.mean(without_vals), 2) if without_vals else None,
            "without_n": len(without_vals),
        }

    late_night_pairs: list[tuple[bool, float]] = []
    high_sodium_pairs: list[tuple[bool, float]] = []
    high_refined_pairs: list[tuple[bool, float]] = []
    workout_day_pairs: list[tuple[bool, float]] = []
    high_activity_pairs: list[tuple[bool, float]] = []

    for entry in timeline:
        dt = entry.get("date")
        cur_w = (entry.get("weight") or {}).get("weight_kg")
        if not dt or cur_w is None:
            continue
        next_dt = (datetime.strptime(dt, "%Y-%m-%d").date() + timedelta(days=1)).isoformat()
        next_w = ((by_date.get(next_dt) or {}).get("weight") or {}).get("weight_kg")
        if next_w is None:
            continue
        delta = round(next_w - cur_w, 2)
        meal_info = entry.get("meal") or {}
        if meal_info.get("meal_count", 0) > 0:
            late_night_pairs.append((bool(meal_info.get("had_late_night")), delta))
            nuts = meal_info.get("nutrients") or {}
            if nuts.get("sodium") is not None:
                high_sodium_pairs.append((nuts["sodium"] >= 3.3, delta))
            if nuts.get("refined_carb") is not None:
                high_refined_pairs.append((nuts["refined_carb"] >= 3.8, delta))
        workout_day_pairs.append((entry.get("workout") is not None, delta))
        act_info = entry.get("activity")
        if act_info and act_info.get("steps") is not None:
            high_activity_pairs.append((act_info["steps"] >= 10000, delta))

    meal_days = [e for e in timeline if (e.get("meal") or {}).get("meal_count", 0) > 0]
    wo_meal_days = [e for e in meal_days if e.get("workout") is not None]
    rest_meal_days = [e for e in meal_days if e.get("workout") is None]

    def _agg_diet_days(items: list[dict[str, Any]]) -> dict[str, Any]:
        scores = [e["meal"]["avg_score"] for e in items if e["meal"].get("avg_score") is not None]
        def _mean_nut(k: str) -> float | None:
            vals = [e["meal"]["nutrients"].get(k) for e in items if (e["meal"].get("nutrients") or {}).get(k) is not None]
            return round(statistics.mean(vals), 2) if vals else None
        ln_days = sum(1 for e in items if e["meal"].get("had_late_night"))
        return {
            "days": len(items),
            "avg_score": round(statistics.mean(scores), 2) if scores else None,
            "protein": _mean_nut("protein"),
            "fiber": _mean_nut("fiber"),
            "refined_carb": _mean_nut("refined_carb"),
            "sodium": _mean_nut("sodium"),
            "late_night_day_pct": round(ln_days / len(items) * 100.0, 1) if items else None,
        }

    trigger_keys = (
        "late_night",
        "refined_carb_flour",
        "dairy",
        "fried_processed",
        "spicy_high_sodium",
        "caffeine",
        "alcohol",
    )

    def _day_has_trigger(meal_dict: dict[str, Any] | None, trig: str) -> bool:
        if not meal_dict or meal_dict.get("meal_count", 0) == 0:
            return False
        if trig == "late_night":
            return bool(meal_dict.get("had_late_night"))
        return trig in (meal_dict.get("trigger_tags") or [])

    baseline_rates: dict[str, float] = {}
    for trig in trigger_keys:
        if meal_days:
            cnt = sum(1 for e in meal_days if _day_has_trigger(e.get("meal"), trig))
            baseline_rates[trig] = round(cnt / len(meal_days) * 100.0, 1)
        else:
            baseline_rates[trig] = 0.0

    symptom_groups: dict[str, Any] = {}
    for g_key in ("any_symptom", "sleep_fatigue", "stress", "immune_illness", "skin_atopic"):
        if g_key == "any_symptom":
            matched = [e for e in timeline if e.get("feedback_flags")]
        else:
            matched = [e for e in timeline if g_key in (e.get("feedback_flags") or [])]
        if g_key != "any_symptom" and not matched:
            continue
        rates: dict[str, float] = {}
        for trig in trigger_keys:
            if not matched:
                rates[trig] = 0.0
                continue
            hits = 0
            for e in matched:
                d_ctx = e.get("delayed_context") or {}
                if _day_has_trigger(d_ctx.get("d_minus_1"), trig) or _day_has_trigger(d_ctx.get("d_minus_2"), trig):
                    hits += 1
            rates[trig] = round(hits / len(matched) * 100.0, 1)
        symptom_groups[g_key] = {
            "days": len(matched),
            "rates": rates,
        }

    act_days = [e for e in timeline if (e.get("activity") or {}).get("steps") is not None]
    wo_act_days = [e for e in act_days if e.get("workout") is not None]
    rest_act_days = [e for e in act_days if e.get("workout") is None]

    def _agg_act_days(items: list[dict[str, Any]]) -> dict[str, Any]:
        steps_list = [e["activity"]["steps"] for e in items]
        kcals = [
            e["activity"]["active_kcal"]
            for e in items
            if e["activity"].get("active_kcal") is not None
            and not (e["activity"]["steps"] >= 3000 and 0 < e["activity"]["active_kcal"] < 20)
        ]
        return {
            "days": len(items),
            "avg_steps": round(statistics.mean(steps_list)) if steps_list else None,
            "avg_active_kcal": round(statistics.mean(kcals)) if kcals else None,
        }

    return {
        "next_day_weight_impact": {
            "late_night": _split_delta_stats(late_night_pairs),
            "high_sodium": _split_delta_stats(high_sodium_pairs),
            "high_refined_carb": _split_delta_stats(high_refined_pairs),
            "workout_day": _split_delta_stats(workout_day_pairs),
            "high_activity": _split_delta_stats(high_activity_pairs),
        },
        "workout_vs_rest_diet": {
            "workout_days": _agg_diet_days(wo_meal_days),
            "rest_days": _agg_diet_days(rest_meal_days),
        },
        "workout_vs_rest_activity": {
            "workout_days": _agg_act_days(wo_act_days),
            "rest_days": _agg_act_days(rest_act_days),
        },
        "trigger_lag_rates": {
            "baseline_days": len(meal_days),
            "baseline_rates": baseline_rates,
            "symptom_groups": symptom_groups,
        },
    }


def compute_workout_timing_context(
    sessions_detail: list[dict[str, Any]],
    meals_by_date: dict[str, list[dict[str, Any]]],
    sleep_summary: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Link workout start/end times with same-day meal times and sleep wake/bed times."""
    timed_sessions = [s for s in sessions_detail if s.get("start_hour_float") is not None]
    if not timed_sessions:
        return None

    fasted_sessions = 0
    meal_linked_sessions = 0
    pre_meal_gaps_min: list[int] = []
    post_meal_gaps_min: list[int] = []
    post_meal_within_2h = 0
    late_evening_sessions_count = 0
    post_wake_gaps_min: list[int] = []
    pre_bed_gaps_min: list[int] = []

    sleep_series = (sleep_summary or {}).get("series") or []
    sleep_by_date = {p["date"]: p for p in sleep_series if p.get("date")}

    for sess in timed_sessions:
        dt = sess.get("date") or ""
        start_h = float(sess["start_hour_float"])
        end_h = float(sess["end_hour_float"]) if sess.get("end_hour_float") is not None else None
        if (end_h if end_h is not None else start_h) >= 21.0:
            late_evening_sessions_count += 1

        day_meals = meals_by_date.get(dt) or []
        valid_meal_hours = [m["hour_float"] for m in day_meals if m.get("hour_float") is not None]
        if valid_meal_hours:
            meal_linked_sessions += 1
            pre = [h for h in valid_meal_hours if 5.0 <= h < start_h]
            if not pre:
                fasted_sessions += 1
            else:
                pre_meal_gaps_min.append(round((start_h - max(pre)) * 60))
            if end_h is not None:
                post = [h for h in valid_meal_hours if h >= end_h]
                if post:
                    gap = round((min(post) - end_h) * 60)
                    post_meal_gaps_min.append(gap)
                    if gap <= 120:
                        post_meal_within_2h += 1

        if sleep_by_date and dt:
            slp_wake = sleep_by_date.get(dt)
            if slp_wake:
                wake_h = _parse_hour_float(slp_wake.get("waketime"))
                if wake_h is not None and 0.0 <= (start_h - wake_h) <= 6.0:
                    post_wake_gaps_min.append(round((start_h - wake_h) * 60))
            if end_h is not None:
                try:
                    next_dt = (date.fromisoformat(dt) + timedelta(days=1)).isoformat()
                except ValueError:
                    next_dt = ""
                slp_bed = sleep_by_date.get(next_dt) if next_dt else None
                if slp_bed:
                    bed_h = _parse_hour_float(slp_bed.get("bedtime"))
                    if bed_h is not None:
                        bed_adj = bed_h + 24.0 if bed_h < 12.0 else bed_h
                        if 0.0 <= (bed_adj - end_h) <= 12.0:
                            pre_bed_gaps_min.append(round((bed_adj - end_h) * 60))

    meal_timing = {
        "measured_sessions": meal_linked_sessions,
        "fasted_sessions": fasted_sessions,
        "fasted_pct": round(fasted_sessions / meal_linked_sessions * 100.0, 1) if meal_linked_sessions else None,
        "avg_pre_meal_gap_min": round(statistics.mean(pre_meal_gaps_min)) if pre_meal_gaps_min else None,
        "post_meal_sessions": len(post_meal_gaps_min),
        "avg_post_meal_gap_min": round(statistics.mean(post_meal_gaps_min)) if post_meal_gaps_min else None,
        "post_meal_within_2h_pct": (
            round(post_meal_within_2h / len(post_meal_gaps_min) * 100.0, 1) if post_meal_gaps_min else None
        ),
    }

    sleep_timing = (
        {
            "post_wake_sessions": len(post_wake_gaps_min),
            "avg_post_wake_gap_min": round(statistics.mean(post_wake_gaps_min)) if post_wake_gaps_min else None,
            "pre_bed_sessions": len(pre_bed_gaps_min),
            "avg_pre_bed_gap_min": round(statistics.mean(pre_bed_gaps_min)) if pre_bed_gaps_min else None,
        }
        if sleep_by_date
        else None
    )

    return {
        "measured_sessions": len(timed_sessions),
        "late_evening_sessions_count": late_evening_sessions_count,
        "meal_timing": meal_timing,
        "sleep_timing": sleep_timing,
    }


def analyze_goals(
    goal_entries: list[ds.GoalEntry],
    workout_summary: dict[str, Any],
    meal_summary: dict[str, Any],
    meals_by_date: dict[str, list[dict[str, Any]]],
    weight_summary: dict[str, Any],
    period_days: int | None,
) -> dict[str, Any]:
    """Compute progress solely against the CSV's [목표] entries (independent of user-profile.md)."""
    if not goal_entries:
        return {"count": 0, "weight": None, "workout": {}, "meal": {}, "streaks": {}, "entries": []}

    weight_entries = [g for g in goal_entries if g.get("category") == "weight"]
    active_weight_entries = [g for g in weight_entries if g.get("note") == "in_progress"]
    chosen_weight_entries = active_weight_entries or weight_entries

    weight_goal: dict[str, Any] | None = None
    start_entry = next((g for g in reversed(chosen_weight_entries) if g.get("metric") == "start_weight" and g.get("value") is not None), None)
    target_entry = next((g for g in reversed(chosen_weight_entries) if g.get("metric") == "target_weight" and g.get("value") is not None), None)
    if start_entry or target_entry:
        start_kg = float(start_entry["value"]) if start_entry and start_entry["value"] is not None else None
        target_kg = float(target_entry["value"]) if target_entry and target_entry["value"] is not None else None
        current_kg = weight_summary.get("latest_kg")
        current_ma7_kg = weight_summary.get("latest_ma7_kg")
        ref_entry = target_entry or start_entry
        start_date = (ref_entry or {}).get("start_date") or ""
        target_date = (ref_entry or {}).get("target_date") or ""
        status = (ref_entry or {}).get("note") or ""

        direction: str | None = None
        if start_kg is not None and target_kg is not None:
            if target_kg > start_kg:
                direction = "gain"
            elif target_kg < start_kg:
                direction = "loss"
            else:
                direction = "maintain"

        remaining_kg: float | None = None
        progress_pct: float | None = None
        if target_kg is not None and current_kg is not None:
            remaining_kg = round(target_kg - current_kg, 2)
            if start_kg is not None and target_kg != start_kg:
                progress_pct = round((current_kg - start_kg) / (target_kg - start_kg) * 100.0, 1)

        days_remaining: int | None = None
        required_kg_per_week: float | None = None
        latest_wt_date = weight_summary.get("latest_date")
        if target_date and latest_wt_date:
            try:
                days_remaining = (date.fromisoformat(target_date[:10]) - date.fromisoformat(latest_wt_date[:10])).days
                if days_remaining > 0 and remaining_kg is not None:
                    required_kg_per_week = round(remaining_kg / (days_remaining / 7.0), 3)
            except ValueError:
                days_remaining = None

        weight_goal = {
            "start_kg": start_kg,
            "target_kg": target_kg,
            "current_kg": current_kg,
            "current_ma7_kg": current_ma7_kg,
            "direction": direction,
            "remaining_kg": remaining_kg,
            "progress_pct": progress_pct,
            "start_date": start_date or None,
            "target_date": target_date or None,
            "days_remaining": days_remaining,
            "required_kg_per_week": required_kg_per_week,
            "status": status or None,
        }

    workout_actual_keys = {
        "weekly_sessions": "avg_sessions_per_week",
        "weekly_duration_min": "avg_duration_per_week_min",
        "weekly_volume_kg": "avg_volume_per_week_kg",
    }
    workout_goals: dict[str, Any] = {}
    for g in goal_entries:
        metric = g.get("metric")
        val = g.get("value")
        if g.get("category") != "workout" or metric not in workout_actual_keys or val is None or val <= 0:
            continue
        target = float(val)
        actual = workout_summary.get(workout_actual_keys[metric])
        workout_goals[metric] = {
            "target": target,
            "actual_per_week": actual,
            "progress_pct": round(actual / target * 100.0, 1) if actual is not None else None,
            "met": (actual >= target) if actual is not None else None,
            "start_date": g.get("start_date") or None,
            "unit": g.get("unit") or None,
        }

    meal_goals: dict[str, Any] = {}
    main_meal_types = ("breakfast", "lunch", "dinner")
    for g in goal_entries:
        if g.get("category") != "meal" or g.get("metric") != "daily_meals":
            continue
        val = g.get("value")
        if val is None or val <= 0:
            continue
        target = float(val)
        dated_days = [dm for dt, dm in meals_by_date.items() if dt and dm]
        main_counts = [sum(1 for m in dm if m["meal_type"] in main_meal_types) for dm in dated_days]
        all_counts = [len(dm) for dm in dated_days]
        actual_main = round(statistics.mean(main_counts), 1) if main_counts else None
        days_met = sum(1 for c in main_counts if c >= target)
        days_met_all = sum(1 for c in all_counts if c >= target)
        meal_goals["daily_meals"] = {
            "target": target,
            "basis": "main_meals",
            "actual_main_meals_per_day": actual_main,
            "actual_avg_per_day": meal_summary.get("avg_meals_per_day"),
            "meal_days": len(main_counts),
            "days_meeting_target": days_met,
            "days_meeting_target_all": days_met_all,
            "target_hit_rate_pct": round(days_met / len(main_counts) * 100.0, 1) if main_counts else None,
            "progress_pct": round(actual_main / target * 100.0, 1) if actual_main is not None else None,
            "met": (actual_main >= target) if actual_main is not None else None,
            "start_date": g.get("start_date") or None,
            "unit": g.get("unit") or None,
        }

    streaks: dict[str, Any] = {}
    for g in goal_entries:
        if g.get("category") != "streak" or g.get("value") is None:
            continue
        metric = g.get("metric")
        ival = int(round(float(g["value"])))
        if metric == "best_meal_streak":
            streaks["best_meal_days"] = ival
        elif metric == "best_workout_week_streak":
            streaks["best_workout_weeks"] = ival
        elif metric:
            streaks[metric] = ival

    return {
        "count": len(goal_entries),
        "weight": weight_goal,
        "workout": workout_goals,
        "meal": meal_goals,
        "streaks": streaks,
        "entries": list(goal_entries),
    }


def _period_days(metadata: dict[str, str], timeline: list[dict[str, Any]]) -> int | None:
    """Days in `# 기간:`; without it, the span of the record dates (as the monthly review estimates)."""
    m = re.search(r"(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})", metadata.get("period") or "")
    try:
        if m:
            start, end = date.fromisoformat(m.group(1)), date.fromisoformat(m.group(2))
            if end >= start:
                return (end - start).days + 1
        dates = sorted(date.fromisoformat(e["date"]) for e in timeline if e.get("date"))
    except ValueError:
        return None
    return (dates[-1] - dates[0]).days + 1 if dates else None


def load_dataset(csv_path: str | Path) -> ds.Dataset:
    """Reads an input file into the canonical dataset (scripts/dataset_schema.py). Only the Fit&Meal
    export is read today; other formats get an adapter of their own and a branch here."""
    return adapter_fitnmeal.load(csv_path)


def analyze_csv(csv_path: str | Path, profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """`profile`: optional structured profile (see mcp-server/src/profile.ts). Without it the
    result is identical to the profile-less analysis (offline HTML dashboard keeps working)."""
    return analyze_dataset(load_dataset(csv_path), profile, source_file=Path(csv_path).name)


def analyze_dataset(
    dataset: ds.Dataset, profile: dict[str, Any] | None = None, source_file: str = ""
) -> dict[str, Any]:
    """Everything after reading: the whole analysis from a canonical dataset, whatever its source."""
    feedback_groups, keywords_added = build_feedback_groups(profile)
    daily_notes = dataset["daily_notes"]

    workout_summary, workout_warnings, workouts_by_date = analyze_workouts(dataset["workout_sets"])
    meal_summary, meal_warnings, meals_by_date = analyze_meals(dataset["meals"])
    weight_summary = analyze_weights(dataset["weights"])
    activity_summary, activity_warnings = analyze_activity(dataset["activity"])
    sleep_summary = analyze_sleep(dataset["sleep"])
    timeline = build_cross_timeline(
        workouts_by_date,
        meals_by_date,
        weight_summary,
        daily_notes,
        activity_summary=activity_summary,
        sleep_summary=sleep_summary,
        feedback_groups=feedback_groups,
    )
    correlations = compute_correlations(timeline)
    correlations["workout_timing_context"] = compute_workout_timing_context(
        workout_summary["sessions_detail"], meals_by_date, sleep_summary
    )

    # Sessions/duration/volume per week over the CSV's period, the same basis the monthly review uses.
    # Counting the calendar weeks that have a workout overstates the weeks (Nov 2026 touches 6 of them).
    period_days = _period_days(dataset["metadata"], timeline)
    if period_days and workout_summary["total_clean_sessions"]:
        period_weeks = period_days / 7.0
        workout_summary["avg_sessions_per_week"] = round(workout_summary["total_clean_sessions"] / period_weeks, 1)
        workout_summary["avg_duration_per_week_min"] = round(workout_summary["total_valid_duration_min"] / period_weeks, 1)
        workout_summary["avg_volume_per_week_kg"] = round(workout_summary["total_volume_kg"] / period_weeks, 1)
        workout_summary["sessions_per_week_basis"] = "period"
    else:
        workout_summary["sessions_per_week_basis"] = "active_weeks"
    goals_summary = analyze_goals(
        dataset.get("goals") or [],
        workout_summary,
        meal_summary,
        meals_by_date,
        weight_summary,
        period_days,
    )
    daily_metrics = parse_daily_metrics(daily_notes, ((profile or {}).get("daily_log") or {}).get("metrics"))

    available_domains = {
        "workout": workout_summary["total_clean_sessions"] > 0,
        "meal": meal_summary["overall"]["meal_count"] > 0,
        "weight": weight_summary.get("count", 0) > 0,
        "feedback": len(daily_notes) > 0,
        "activity": activity_summary.get("count", 0) > 0,
        "steps": activity_summary.get("count", 0) > 0,
        "sleep": sleep_summary.get("count", 0) > 0,
        "goals": goals_summary["count"] > 0,
    }

    source_warnings = dataset["source_warnings"]
    all_warnings = (
        workout_warnings
        + source_warnings.get("workout", [])
        + meal_warnings
        + source_warnings.get("meal", [])
        + activity_warnings
        + source_warnings.get("activity", [])
    )

    return {
        "schema_version": SCHEMA_VERSION,
        "lang": i18n.get_lang(),
        "source_file": source_file,
        "metadata": dataset["metadata"],
        "available_domains": available_domains,
        "data_hygiene": {
            "warning_count": len(all_warnings),
            "warnings": all_warnings,
        },
        "goals": goals_summary,
        "workout": workout_summary,
        "meal": meal_summary,
        "weight": weight_summary,
        "activity": activity_summary,
        "sleep": sleep_summary,
        "timeline": timeline,
        "correlations": correlations,
        "daily_metrics": daily_metrics,
        "profile_applied": {
            "used": bool(profile),
            "feedback_keywords_added": keywords_added,
            "daily_metrics_configured": len((daily_metrics or {}).get("metrics", [])),
        },
    }


def _read_json_arg(value: str) -> Any:
    """A JSON value given inline or as `@path`."""
    text = Path(value[1:]).read_text(encoding="utf-8") if value.startswith("@") else value
    return json.loads(text)


def _read_profile_arg(value: str | None) -> dict[str, Any] | None:
    """A profile JSON object given as a file path, `@path`, or inline `{...}` JSON."""
    if not value:
        return None
    stripped = value.lstrip()
    if stripped.startswith("{"):
        try:
            if Path(value).exists():
                return json.loads(Path(value).read_text(encoding="utf-8"))
        except OSError:
            pass
        return json.loads(stripped)
    path = Path(value[1:] if value.startswith("@") else value)
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Analyze Fit&Meal exported monthly CSV.")
    parser.add_argument("csv_path", nargs="?", help="Path to Fit&Meal exported CSV file")
    parser.add_argument("--format", choices=("json",), default="json", help="Stdout output format")
    parser.add_argument(
        "--lang",
        choices=("auto", *i18n.LANGS),
        default="auto",
        help="Language of the text in the output (warnings, review labels, HTML). auto: from the locale",
    )
    parser.add_argument("--html", metavar="OUT_PATH", help="Optional path to write standalone HTML dashboard")
    parser.add_argument(
        "--profile-json",
        metavar="PATH",
        help="Optional structured profile (JSON) for personalized keywords and daily-log metrics",
    )
    review = parser.add_argument_group("monthly review (docs/monthly-review.html)")
    review.add_argument(
        "--history-dir",
        metavar="DIR",
        help="Monthly history folder (e.g. .fitnmeal-data/history): saves this month's snapshot, grades "
        "its commitments and adds `monthly_review` to the JSON",
    )
    review.add_argument("--no-write-history", action="store_true", help="With --history-dir: read only, write nothing")
    review.add_argument(
        "--review-profile-json",
        metavar="PATH",
        help="Profile fields only the review uses (body, training, diet), merged over --profile-json. Kept "
        "separate so they don't change the analysis output",
    )
    review.add_argument(
        "--force-history-write",
        action="store_true",
        help="With --history-dir: replace the stored snapshot even if it covers more days",
    )
    review.add_argument("--list-metrics", action="store_true", help="Print the commitment metric catalog as JSON")
    review.add_argument(
        "--commit",
        metavar="JSON",
        help="Save commitments (one object or a list; inline JSON or @file) into --history-dir. No CSV needed",
    )
    review.add_argument("--commit-month", metavar="YYYY-MM", help="With --commit: month the baseline comes from (default: latest snapshot)")
    review.add_argument("--target-month", metavar="YYYY-MM", help="With --commit: month to grade in (default: the month after)")
    review.add_argument(
        "--commit-status", choices=("active", "proposed"), default="active", help="With --commit: initial status"
    )
    review.add_argument("--review-month", metavar="YYYY-MM", help="Print a stored month's monthly_review (read only, no CSV)")
    review.add_argument(
        "--update-commitment", metavar="JSON", help='Accept, drop or edit a commitment: {"id", "action", "target"?}'
    )
    review.add_argument("--history-report", action="store_true", help="Print multi-month series and past commitments")
    review.add_argument(
        "--adopt",
        metavar="METRIC",
        help="One-click commitment: the metric's default target for next month, saved as active (with --commit-month)",
    )
    review.add_argument("--adopt-reason", metavar="CODE", help="With --adopt: suggestion reason code for the why text")
    review.add_argument("--months", type=int, default=6, help="With --history-report: how many recent months (max 24)")
    review.add_argument("--metrics", metavar="IDS", help="With --history-report: comma-separated metric ids")
    args = parser.parse_args(argv)
    previous_lang = i18n.get_lang()
    i18n.set_lang(args.lang)
    try:
        return _run(parser, args, argv)
    finally:
        i18n.set_lang(previous_lang)  # main() is also called in-process (tests)


def _run(parser: argparse.ArgumentParser, args: argparse.Namespace, argv: list[str] | None) -> int:

    def load_review_profile(base: dict[str, Any] | None) -> dict[str, Any] | None:
        extra = _read_profile_arg(args.review_profile_json)
        merged = {**(base or {}), **(extra or {})}
        return merged or None

    if args.list_metrics:
        print(json.dumps(monthly_review.metric_catalog_listing(), ensure_ascii=False, indent=2))
        return 0

    history_only = [
        flag
        for flag, on in (
            ("--review-month", args.review_month),
            ("--update-commitment", args.update_commitment is not None),
            ("--history-report", args.history_report),
            ("--adopt", args.adopt is not None),
        )
        if on
    ]
    if history_only:
        if len(history_only) > 1 or args.commit is not None:
            parser.error("use one of --commit, --review-month, --update-commitment, --history-report, --adopt at a time")
        if not args.history_dir:
            parser.error(f"{history_only[0]} needs --history-dir")
        if args.csv_path:
            parser.error(f"{history_only[0]} doesn't take a CSV")
        history_dir = Path(args.history_dir)
        try:
            if args.review_month:
                base = _read_profile_arg(args.profile_json)
                out = {"monthly_review": monthly_review.review_for_month(history_dir, args.review_month, load_review_profile(base))}
                code = 0 if "error" not in out["monthly_review"] else 1
            elif args.adopt is not None:
                base = _read_profile_arg(args.profile_json)
                out = monthly_review.adopt_from_cli(
                    history_dir, args.adopt, load_review_profile(base), source_month=args.commit_month, reason=args.adopt_reason
                )
                code = 0 if out["added"] else 1
            elif args.update_commitment is not None:
                out, code = monthly_review.update_from_cli(history_dir, _read_json_arg(args.update_commitment)), 0
            else:
                ids = [m.strip() for m in (args.metrics or "").split(",") if m.strip()]
                out, code = monthly_review.history_report(history_dir, args.months, ids or None), 0
        except (OSError, ValueError, monthly_review.HistoryError) as err:
            out, code = {"error": str(err)}, 1
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return code

    if args.commit is not None:
        if not args.history_dir:
            parser.error("--commit needs --history-dir")
        if args.csv_path:
            parser.error("--commit doesn't take a CSV; analyze the CSV first with --history-dir")
        try:
            payload = _read_json_arg(args.commit)
            outcome = monthly_review.commit_from_cli(
                Path(args.history_dir),
                payload,
                source_month=args.commit_month,
                target_month=args.target_month,
                status=args.commit_status,
            )
        except (OSError, ValueError, monthly_review.HistoryError) as err:
            print(json.dumps({"added": [], "errors": [{"index": None, "error": str(err)}]}, ensure_ascii=False, indent=2))
            return 1
        print(json.dumps(outcome, ensure_ascii=False, indent=2))
        return 0 if outcome["added"] or not outcome["errors"] else 1

    if not args.csv_path:
        parser.error("csv_path is required (unless --list-metrics or --commit)")

    profile = _read_profile_arg(args.profile_json)
    result = analyze_csv(args.csv_path, profile)

    if args.history_dir:
        result["monthly_review"] = monthly_review.run_history(
            result,
            Path(args.history_dir),
            load_review_profile(profile),
            write=not args.no_write_history,
            force=args.force_history_write,
        )

    if args.html:
        out_path = Path(args.html)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(render_html_dashboard(result), encoding="utf-8")

    if args.format == "json" and not args.html:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    elif args.html and "--format" in (argv or sys.argv[1:]):
        print(json.dumps(result, ensure_ascii=False, indent=2))

    return 0


def _utf8_stdio() -> None:
    """Print JSON as UTF-8 everywhere: on Windows a piped stdout defaults to the ANSI code page (cp949)."""
    for stream in (sys.stdout, sys.stderr):
        if (getattr(stream, "encoding", "") or "").lower().replace("-", "") != "utf8" and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")


if __name__ == "__main__":
    _utf8_stdio()
    raise SystemExit(main())
