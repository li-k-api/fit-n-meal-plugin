#!/usr/bin/env python3
"""Fit&Meal monthly CSV parser, analyzer, and offline HTML dashboard generator."""

from __future__ import annotations

import argparse
import base64
import csv
import html
import io
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

try:  # imported as a package (tests, `python -m`)
    from scripts import monthly_review
except ModuleNotFoundError:  # run as a script; also when -I/-P left scripts/ off sys.path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import monthly_review  # type: ignore[no-redef]

SCHEMA_VERSION = 4
SECTION_HEADER_RE = re.compile(r"^\[(운동|식단|체중|일일피드백|일일활동|걸음수|수면|활동)\]\s*$")
TEST_WORKOUT_KEYWORDS = ("가나다", "test", "테스트", "dummy", "샘플")

# Order matters: more specific rules come before broader ones (e.g., 제이엠 프레스 -> 팔 before 프레스 -> 가슴).
BODY_PART_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("코어", ("크런치", "플랭크", "레그 레이즈", "ab", "복근")),
    ("하체", ("스쿼트", "레그 프레스", "레그프레스", "레그 익스텐션", "레그 컬", "레그컬", "이너 타이", "아우터 타이", "어덕션", "어브덕션", "데드 리프트", "데드리프트", "런지", "카프")),
    ("팔", ("바이셉", "트라이셉", "푸시 다운", "푸시다운", "오버헤드 익스텐션", "리스트 컬", "해머 컬", "제이엠 프레스", "jm", "컬")),
    ("어깨", ("숄더", "레터럴 레이즈", "리버스 플라이", "오버헤드 프레스", "사레레", "후면")),
    ("등", ("랫 풀", "랫풀", "풀 다운", "풀다운", "로우", "풀 업", "풀업", "슈러그", "백 익스텐션", "친업")),
    ("가슴", ("벤치", "체스트", "펙덱", "딥스", "플라이", "푸시업")),
]

TRIGGER_RULES: dict[str, tuple[str, ...]] = {
    "refined_carb_flour": (
        "빵", "도넛", "과자", "초코", "초콜릿", "라면", "짜파게티", "파스타", "피자",
        "크레페", "와플", "몽쉘", "에이스", "산도", "떡볶이", "호빵", "호떡",
        "콘푸로스트", "콘플레이크", "케이크", "타르트", "붕어빵", "커스타드", "포스틱",
        "스윙칩", "찹쌀선과", "버터 난",
    ),
    "dairy": ("우유", "치즈", "라떼", "밀크티", "크림", "요거트", "아이스크림", "버터", "싸만코", "엔초", "누가바", "비비빅"),
    "spicy_high_sodium": ("떡볶이", "라면", "열라면", "라멘", "김치찌개", "짬뽕", "젓갈", "김치볶음밥"),
    "fried_processed": ("돈까스", "돈가스", "치킨", "감자튀김", "너겟", "치즈스틱", "피자", "버거", "탕수육", "스윙칩", "만두"),
    "alcohol": ("맥주", "소주", "하이네켄", "와인", "하이볼"),
    "caffeine": ("아메리카노", "라떼", "커피", "밀크티", "부스터"),
}

FEEDBACK_KEYWORD_GROUPS: dict[str, tuple[str, ...]] = {
    "sleep_fatigue": ("피곤", "피로", "늦게 자", "낮잠", "잠", "졸림", "지침", "수면"),
    "stress": ("스트레스", "고통", "회사", "압박", "예민"),
    "immune_illness": ("입술", "부르틈", "부르튼", "뾰루지", "감기", "코", "몸살", "목"),
    "skin_atopic": ("피부", "습진", "아토피", "가려", "두드러기", "붉", "발진", "각질", "손"),
}


def _to_float(val: str | None) -> float | None:
    if val is None:
        return None
    s = val.strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _to_int(val: str | None) -> int | None:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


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


def classify_body_part(exercise_name: str) -> str:
    lowered = exercise_name.strip().lower()
    for part, keywords in BODY_PART_RULES:
        for kw in keywords:
            if kw in lowered:
                return part
    return "기타"


def tag_meal_triggers(food_text: str) -> list[str]:
    lowered = food_text.lower()
    tags: list[str] = []
    for tag, keywords in TRIGGER_RULES.items():
        if any(kw in lowered for kw in keywords):
            tags.append(tag)
    return tags


# Profile → feedback keywords (6-3B). Profile keys mirror mcp-server/src/profile.ts.
SKIN_AREA_KEYWORDS: dict[str, tuple[str, ...]] = {
    "hand": ("손",),
    "face": ("얼굴",),
    "neck": ("목 부위", "목덜미", "목 피부"),  # bare "목" already means a sore throat in immune_illness
    "inner_elbow": ("팔 접힘", "팔접힘", "팔 안쪽"),
    "legs": ("다리",),
}
TRIGGER_FEEDBACK_KEYWORDS: dict[str, tuple[str, tuple[str, ...]]] = {
    "sleep_debt": ("sleep_fatigue", ("수면 부족", "잠 부족", "못 잤")),
    "late_wakeup": ("sleep_fatigue", ("늦잠",)),
    "stress": ("stress", ("스트레스",)),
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
    raw_feedbacks: list[dict[str, str]], metrics: list[dict[str, Any]] | None
) -> dict[str, Any] | None:
    """Reads the profile's one-line daily log (e.g. "손피부 2/5, 수면 6.5h, 음주 O") into numbers.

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
            pattern = rf"{lab}\s*[:：]?\s*([OXox○×])(?![A-Za-z])"
        compiled.append((key, label, scale, re.compile(pattern)))
    if not compiled:
        return None

    series: list[dict[str, Any]] = []
    for row in sorted(raw_feedbacks, key=lambda r: r.get("날짜", "")):
        dt = row.get("날짜", "")
        text = row.get("피드백", "") or ""
        values: dict[str, Any] = {}
        for key, _label, scale, rx in compiled:
            match = rx.search(text)
            if not match:
                continue
            raw = match.group(1)
            values[key] = raw.upper() in ("O", "○") if scale == "yn" else float(raw)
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
        "feedback_days": len([r for r in raw_feedbacks if r.get("날짜")]),
    }


def extract_feedback_flags(text: str, groups: dict[str, tuple[str, ...]] | None = None) -> list[str]:
    lowered = text.lower()
    flags: list[str] = []
    for group, keywords in (groups or FEEDBACK_KEYWORD_GROUPS).items():
        if any(kw in lowered for kw in keywords):
            flags.append(group)
    return flags


def parse_fitnmeal_csv(csv_path: str | Path) -> dict[str, Any]:
    """Parse Fit&Meal multi-section CSV while preserving multiline quoted fields."""
    raw_text = Path(csv_path).read_text(encoding="utf-8-sig")
    lines = raw_text.splitlines(keepends=True)

    metadata: dict[str, str] = {}
    section_buffers: dict[str, list[str]] = defaultdict(list)
    current_section: str | None = None

    for line in lines:
        stripped = line.strip()
        if current_section is None:
            if stripped.startswith("#"):
                meta_body = stripped.lstrip("#").strip()
                if meta_body.startswith("기간:"):
                    metadata["period"] = meta_body.split(":", 1)[1].strip()
                elif meta_body.startswith("생성일:"):
                    metadata["generated_at"] = meta_body.split(":", 1)[1].strip()
                elif meta_body:
                    metadata.setdefault("title", meta_body)
                continue
        header_match = SECTION_HEADER_RE.match(stripped)
        if header_match:
            current_section = header_match.group(1)
            continue
        if current_section is not None:
            section_buffers[current_section].append(line)

    parsed_sections: dict[str, list[dict[str, str]]] = {}
    for sec in ("운동", "식단", "체중", "일일피드백", "일일활동", "걸음수", "수면", "활동"):
        buf = "".join(section_buffers.get(sec, [])).strip()
        if not buf:
            parsed_sections[sec] = []
            continue
        reader = csv.DictReader(io.StringIO(buf))
        rows: list[dict[str, str]] = []
        for row in reader:
            cleaned = {
                (k.strip() if k is not None else ""): (v.strip() if v is not None else "")
                for k, v in row.items()
                if k is not None
            }
            if any(cleaned.values()):
                rows.append(cleaned)
        parsed_sections[sec] = rows

    return {"metadata": metadata, "sections": parsed_sections}


def _build_workout_sessions(
    raw_rows: list[dict[str, str]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Group workout set rows into sessions and flag test/anomalous records."""
    warnings: list[dict[str, Any]] = []
    sessions: list[dict[str, Any]] = []

    current_session: dict[str, Any] | None = None
    prev_date: str | None = None
    prev_duration: int | None = None
    prev_set_idx: int | None = None

    for row in raw_rows:
        dt = row.get("날짜", "")
        duration = _to_int(row.get("운동시간(분)"))
        condition = row.get("운동후컨디션", "")
        exercise = row.get("운동명", "")
        set_idx = _to_int(row.get("세트순서"))
        weight = _to_float(row.get("무게(kg)")) or 0.0
        reps = _to_int(row.get("횟수")) or 0
        unilateral = row.get("단일운동", "").upper() == "Y"
        target_rest = _to_int(row.get("휴식목표(초)"))
        actual_rest = _to_int(row.get("실제휴식(초)"))

        is_new_session = (
            current_session is None
            or dt != prev_date
            or duration != prev_duration
            or (set_idx == 0 and prev_set_idx is not None and prev_set_idx >= 0)
        )
        if is_new_session:
            current_session = {
                "date": dt,
                "duration_min": duration,
                "condition": condition,
                "sets": [],
                "has_test_exercise": False,
            }
            sessions.append(current_session)

        is_test = any(kw in exercise.lower() for kw in TEST_WORKOUT_KEYWORDS)
        if is_test:
            current_session["has_test_exercise"] = True

        multiplier = 2 if unilateral else 1
        set_volume = weight * reps * multiplier
        est_1rm = weight * (1.0 + reps / 30.0) if weight > 0 and reps > 0 else 0.0

        current_session["sets"].append(
            {
                "exercise": exercise,
                "body_part": classify_body_part(exercise),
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
                    "detail": f"테스트성 운동명({', '.join(test_names)}) 포함 세션 제외 ({len(sess['sets'])}세트)",
                }
            )
            continue

        if dur is not None and dur > 180:
            warnings.append(
                {
                    "type": "duration_anomaly_high",
                    "date": sess["date"],
                    "duration_min": dur,
                    "detail": f"운동시간 이상치({dur}분 > 180분) 감지 - 세션 세트 집계는 유지하고 평균 운동시간 계산에서만 제외",
                }
            )
        elif dur == 0:
            warnings.append(
                {
                    "type": "duration_unrecorded_zero",
                    "date": sess["date"],
                    "duration_min": dur,
                    "detail": "운동시간 0분 기록(타이머 미사용 가능성) - 평균 운동시간 계산에서만 제외",
                }
            )

        clean_sets = [s for s in sess["sets"] if not s["is_test"]]
        sess["sets"] = clean_sets
        sess["total_sets"] = len(clean_sets)
        sess["total_volume_kg"] = round(sum(s["volume_kg"] for s in clean_sets), 1)
        clean_sessions.append(sess)

    return clean_sessions, warnings


def analyze_workouts(raw_rows: list[dict[str, str]]) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    clean_sessions, warnings = _build_workout_sessions(raw_rows)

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

    sessions_detail: list[dict[str, Any]] = []
    weekly_buckets: dict[str, dict[str, Any]] = {}
    present_body_parts: set[str] = set()

    for sess in clean_sessions:
        dt = sess["date"]
        by_date[dt].append(sess)
        cond_key = sess["condition"] or "미기록"
        sess_rests = [st["actual_rest_sec"] for st in sess["sets"] if st["actual_rest_sec"] is not None]
        bp_set_counts: Counter[str] = Counter(st["body_part"] for st in sess["sets"])
        bp_vol_totals: Counter[str] = Counter()
        for st in sess["sets"]:
            bp_vol_totals[st["body_part"]] += st["volume_kg"]
        present_body_parts.update(bp_set_counts.keys())
        primary_bp = (
            max(
                bp_set_counts.items(),
                key=lambda item: (item[1], bp_vol_totals[item[0]], item[0]),
            )[0]
            if bp_set_counts
            else "기타"
        )
        avg_sess_rest = round(statistics.mean(sess_rests), 1) if sess_rests else None

        sessions_detail.append(
            {
                "date": dt,
                "duration_min": sess["duration_min"],
                "condition": cond_key,
                "total_sets": sess["total_sets"],
                "total_volume_kg": sess["total_volume_kg"],
                "avg_rest_sec": avg_sess_rest,
                "body_parts": sorted(bp_set_counts.keys()),
                "body_part_sets": dict(bp_set_counts),
                "primary_body_part": primary_bp,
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
                "body_parts": sorted(bp_set_counts.keys()),
            }
        )

        for st in sess["sets"]:
            bp = st["body_part"]
            body_part_stats[bp]["sets"] += 1
            body_part_stats[bp]["volume_kg"] += st["volume_kg"]
            body_part_stats[bp]["sessions"].add(dt)

            exercise_history[st["exercise"]].append(
                {
                    "date": dt,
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
        exercises_out[ex_name] = {
            "body_part": classify_body_part(ex_name),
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
            "total_sets": ex_meta["total_sets"],
            "sessions": sess_count,
            "max_weight_kg": ex_meta["max_weight_kg"],
            "best_est_1rm_kg": ex_meta["best_est_1rm_kg"],
            "trend_pct": trend_pct,
            "points": points,
            "latest_sets": latest_sets,
        }

    base_bp_order = ["가슴", "등", "하체", "팔", "어깨", "코어"]
    matrix_body_parts = list(base_bp_order)
    if "기타" in present_body_parts:
        matrix_body_parts.append("기타")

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

    summary = {
        "total_clean_sessions": clean_count,
        "workout_days": len(by_date),
        "active_weeks": active_weeks,
        "avg_sessions_per_week": round(clean_count / active_weeks, 1) if active_weeks else None,
        "total_sets": total_sets,
        "avg_sets_per_session": round(total_sets / clean_count, 1) if clean_count else None,
        "total_volume_kg": round(total_volume, 1),
        "avg_volume_per_session_kg": round(total_volume / clean_count, 1) if clean_count else None,
        "avg_valid_duration_min": round(statistics.mean(valid_durations), 1) if valid_durations else None,
        "body_parts": body_parts_out,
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
        "top_exercises": dict(list(exercises_out.items())[:15]),
        "all_exercises": exercises_out,
    }
    return summary, warnings, by_date


def analyze_meals(raw_rows: list[dict[str, str]]) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    warnings: list[dict[str, Any]] = []
    meals: list[dict[str, Any]] = []
    by_date: dict[str, list[dict[str, Any]]] = defaultdict(list)

    has_int_only = False
    has_decimal = False

    nutrient_keys = [
        ("단백질(1-5)", "protein"),
        ("식이섬유(1-5)", "fiber"),
        ("정제탄수(1-5)", "refined_carb"),
        ("유분·지방(1-5)", "fat"),
        ("나트륨(1-5)", "sodium"),
    ]

    for row in raw_rows:
        dt = row.get("날짜", "")
        score = _to_float(row.get("식단점수"))
        nutrients: dict[str, float | None] = {}
        for col, key in nutrient_keys:
            raw_val = row.get(col, "")
            val = _to_float(raw_val)
            nutrients[key] = val
            if raw_val:
                if "." in raw_val:
                    has_decimal = True
                else:
                    has_int_only = True

        food = row.get("음식", "")
        tags = tag_meal_triggers(food)
        parsed_dt = datetime.strptime(dt, "%Y-%m-%d").date() if dt else None
        is_weekend = parsed_dt.weekday() >= 5 if parsed_dt else False
        time_str = row.get("식사시간", "")

        meal_obj = {
            "date": dt,
            "time": time_str,
            "hour_float": _parse_hour_float(time_str),
            "weekday_idx": parsed_dt.weekday() if parsed_dt else None,
            "meal_type": row.get("식사종류", "") or "미분류",
            "meal_style": row.get("식사방식", "") or "미기록",
            "food": food,
            "satiety": row.get("포만감", ""),
            "post_state": row.get("식후상태", ""),
            "score": score,
            "nutrients": nutrients,
            "trigger_tags": tags,
            "is_weekend": is_weekend,
        }
        meals.append(meal_obj)
        by_date[dt].append(meal_obj)

    if has_int_only and has_decimal:
        warnings.append(
            {
                "type": "mixed_nutrient_precision",
                "detail": "식단 5대 지표가 기간 중 정수(1-5)에서 소수점 형태로 전환됨 - float으로 통합 파싱 처리",
            }
        )

    def _agg_subset(items: list[dict[str, Any]]) -> dict[str, Any]:
        scores = [m["score"] for m in items if m["score"] is not None]
        nut_avgs: dict[str, float | None] = {}
        for _, key in nutrient_keys:
            vals = [m["nutrients"][key] for m in items if m["nutrients"][key] is not None]
            nut_avgs[key] = round(statistics.mean(vals), 2) if vals else None
        days = len({m["date"] for m in items if m["date"]})
        return {
            "meal_count": len(items),
            "days": days,
            "avg_score": round(statistics.mean(scores), 2) if scores else None,
            "nutrients": nut_avgs,
            "late_night_count": sum(1 for m in items if m["meal_type"] == "야식"),
            "snack_count": sum(1 for m in items if m["meal_type"] == "간식"),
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
        if m["meal_type"] in ("간식", "야식") and ":" in m["time"]:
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
        if any(m["meal_type"] == "야식" for m in day_items):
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


def analyze_weights(raw_rows: list[dict[str, str]]) -> dict[str, Any]:
    points: list[dict[str, Any]] = []
    for row in raw_rows:
        dt = row.get("날짜", "")
        w = _to_float(row.get("체중(kg)"))
        if dt and w is not None:
            points.append({"date": dt, "weight_kg": round(w, 2)})

    points.sort(key=lambda x: x["date"])
    if not points:
        return {"count": 0, "series": []}

    # 7-day rolling average by calendar window + measurement-to-measurement delta
    parsed_dates = [datetime.strptime(p["date"], "%Y-%m-%d").date() for p in points]
    for idx, p in enumerate(points):
        cur_d = parsed_dates[idx]
        window_vals = [
            points[j]["weight_kg"]
            for j, d_j in enumerate(parsed_dates)
            if cur_d - timedelta(days=6) <= d_j <= cur_d
        ]
        p["ma7_kg"] = round(statistics.mean(window_vals), 2)
        p["delta_kg"] = round(p["weight_kg"] - points[idx - 1]["weight_kg"], 2) if idx > 0 else None

    weights_only = [p["weight_kg"] for p in points]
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


def _first_numeric_value(row: dict[str, str], keys: tuple[str, ...]) -> float | None:
    for key in keys:
        if key in row and row[key]:
            val = _to_float(row[key])
            if val is not None:
                return val
    return None


def analyze_activity(raw_rows: list[dict[str, str]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Parse daily activity records ([일일활동]: steps + active calories) and flag sync outliers."""
    warnings: list[dict[str, Any]] = []
    by_date: dict[str, dict[str, Any]] = {}
    for row in raw_rows:
        dt = row.get("날짜", "")
        steps_val = _first_numeric_value(row, ("걸음수", "걸음", "steps", "보행수"))
        kcal_val = _first_numeric_value(row, ("활동칼로리(kcal)", "활동칼로리", "active_kcal", "calories"))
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
                    "detail": f"활동칼로리 이상 저수치({kcal_int}kcal, 걸음수 {steps_int:,}보) 감지 - 일별 기록은 유지하고 평균 활동칼로리 계산에서만 제외",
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


def analyze_sleep(raw_rows: list[dict[str, str]]) -> dict[str, Any]:
    """Parse daily sleep records ([수면]: wake date, bed/wake times, total/deep/REM/light/awake mins)."""
    by_date: dict[str, dict[str, Any]] = {}
    for row in raw_rows:
        dt = row.get("기상날짜") or row.get("날짜") or ""
        total_min_val = _first_numeric_value(row, ("총수면(분)", "수면시간(분)", "수면(분)", "sleep_minutes"))
        if total_min_val is not None and total_min_val > 0:
            total_min = int(round(total_min_val))
            hours = round(total_min / 60.0, 2)
        else:
            hours_val = _first_numeric_value(row, ("수면시간(시간)", "수면(시간)", "수면시간", "sleep_hours"))
            if hours_val is None or hours_val <= 0:
                continue
            hours = round(hours_val, 2)
            total_min = int(round(hours * 60))

        if not dt or not (0 < hours <= 24):
            continue

        deep_val = _first_numeric_value(row, ("깊은수면(분)", "deep_minutes"))
        rem_val = _first_numeric_value(row, ("렘수면(분)", "rem_minutes"))
        light_val = _first_numeric_value(row, ("얕은수면(분)", "light_minutes"))
        awake_val = _first_numeric_value(row, ("깨어남(분)", "awake_minutes"))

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
            "bedtime": row.get("취침시각") or None,
            "waketime": row.get("기상시각") or None,
            "total_min": total_min,
            "hours": hours,
            "deep_min": deep_min,
            "rem_min": rem_min,
            "light_min": light_min,
            "awake_min": awake_min,
            "deep_rem_pct": deep_rem_pct,
            "source": row.get("데이터출처") or None,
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
    raw_feedbacks: list[dict[str, str]],
    activity_summary: dict[str, Any] | None = None,
    sleep_summary: dict[str, Any] | None = None,
    feedback_groups: dict[str, tuple[str, ...]] | None = None,
) -> list[dict[str, Any]]:
    weights_by_date = {p["date"]: p for p in weight_summary.get("series", [])}
    feedback_by_date = {row.get("날짜", ""): row.get("피드백", "") for row in raw_feedbacks if row.get("날짜")}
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
            "had_late_night": any(m["meal_type"] == "야식" for m in day_meals),
            "snack_count": sum(1 for m in day_meals if m["meal_type"] == "간식"),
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
            bps = sorted({st["body_part"] for s in day_workouts for st in s["sets"]})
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
            workout_info = {
                "sessions": len(day_workouts),
                "body_parts": bps,
                "body_part_sets": dict(bp_sets),
                "total_sets": sum(s["total_sets"] for s in day_workouts),
                "total_volume_kg": round(sum(s["total_volume_kg"] for s in day_workouts), 1),
                "duration_min": sum(valid_durs) if valid_durs else None,
                "avg_rest_sec": round(statistics.mean(rests), 1) if rests else None,
                "conditions": [s["condition"] for s in day_workouts if s["condition"]],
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
            "steps": {"count": act_pt["steps"]} if act_pt else None,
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


def analyze_csv(csv_path: str | Path, profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """`profile`: optional structured profile (see mcp-server/src/profile.ts). Without it the
    result is identical to the profile-less analysis (offline HTML dashboard keeps working)."""
    parsed = parse_fitnmeal_csv(csv_path)
    sections = parsed["sections"]
    feedback_groups, keywords_added = build_feedback_groups(profile)

    workout_summary, workout_warnings, workouts_by_date = analyze_workouts(sections["운동"])
    meal_summary, meal_warnings, meals_by_date = analyze_meals(sections["식단"])
    weight_summary = analyze_weights(sections["체중"])
    activity_rows = sections.get("일일활동") or sections.get("걸음수") or sections.get("활동") or []
    activity_summary, activity_warnings = analyze_activity(activity_rows)
    sleep_summary = analyze_sleep(sections.get("수면") or [])
    timeline = build_cross_timeline(
        workouts_by_date,
        meals_by_date,
        weight_summary,
        sections["일일피드백"],
        activity_summary=activity_summary,
        sleep_summary=sleep_summary,
        feedback_groups=feedback_groups,
    )
    correlations = compute_correlations(timeline)

    # Sessions per week over the CSV's period, the same basis the monthly review uses. Counting the
    # calendar weeks that have a workout overstates the weeks (Nov 2026 touches 6 of them).
    period_days = _period_days(parsed["metadata"], timeline)
    if period_days and workout_summary["total_clean_sessions"]:
        workout_summary["avg_sessions_per_week"] = round(workout_summary["total_clean_sessions"] / (period_days / 7.0), 1)
        workout_summary["sessions_per_week_basis"] = "period"
    else:
        workout_summary["sessions_per_week_basis"] = "active_weeks"
    daily_metrics = parse_daily_metrics(
        sections.get("일일피드백", []), ((profile or {}).get("daily_log") or {}).get("metrics")
    )

    available_domains = {
        "workout": workout_summary["total_clean_sessions"] > 0,
        "meal": meal_summary["overall"]["meal_count"] > 0,
        "weight": weight_summary.get("count", 0) > 0,
        "feedback": len(sections.get("일일피드백", [])) > 0,
        "activity": activity_summary.get("count", 0) > 0,
        "steps": activity_summary.get("count", 0) > 0,
        "sleep": sleep_summary.get("count", 0) > 0,
    }

    all_warnings = workout_warnings + meal_warnings + activity_warnings

    return {
        "schema_version": SCHEMA_VERSION,
        "source_file": str(Path(csv_path).name),
        "metadata": parsed["metadata"],
        "available_domains": available_domains,
        "data_hygiene": {
            "warning_count": len(all_warnings),
            "warnings": all_warnings,
        },
        "workout": workout_summary,
        "meal": meal_summary,
        "weight": weight_summary,
        "activity": activity_summary,
        "steps": activity_summary,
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


def _load_logo_data_uri() -> str | None:
    logo_path = Path(__file__).resolve().parent.parent / "mcp-app" / "src" / "assets" / "logo-mark.png"
    if not logo_path.is_file():
        return None
    encoded = base64.b64encode(logo_path.read_bytes()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _svg_weight_chart(series: list[dict[str, Any]]) -> str:
    if len(series) < 2:
        return "<p class='muted'>체중 데이터가 충분하지 않습니다.</p>"

    w, h = 680, 220
    pad_l, pad_r, pad_t, pad_b = 46, 20, 20, 34
    plot_w = w - pad_l - pad_r
    plot_h = h - pad_t - pad_b
    base_y = pad_t + plot_h

    vals = [p["weight_kg"] for p in series] + [p["ma7_kg"] for p in series]
    min_v = min(vals) - 0.4
    max_v = max(vals) + 0.4
    span_v = max(max_v - min_v, 0.5)

    def x_pos(i: int) -> float:
        return pad_l + (i / (len(series) - 1)) * plot_w

    def y_pos(v: float) -> float:
        return pad_t + (1.0 - (v - min_v) / span_v) * plot_h

    raw_pts = " ".join(f"{x_pos(i):.1f},{y_pos(p['weight_kg']):.1f}" for i, p in enumerate(series))
    ma_coords = [(x_pos(i), y_pos(p["ma7_kg"])) for i, p in enumerate(series)]
    ma_pts = " ".join(f"{x:.1f},{y:.1f}" for x, y in ma_coords)
    ma_area = (
        f"M {' L '.join(f'{x:.1f},{y:.1f}' for x, y in ma_coords)} "
        f"L {ma_coords[-1][0]:.1f},{base_y:.1f} L {ma_coords[0][0]:.1f},{base_y:.1f} Z"
    )

    grid_lines = []
    for step in range(4):
        v = min_v + (span_v * step / 3.0)
        y = y_pos(v)
        grid_lines.append(
            f"<line x1='{pad_l}' y1='{y:.1f}' x2='{w - pad_r}' y2='{y:.1f}' stroke='var(--border)' stroke-dasharray='3,3'/>"
            f"<text x='{pad_l - 8}' y='{y + 4:.1f}' text-anchor='end' font-size='11' fill='var(--muted)' font-family='var(--mono)'>{v:.1f}</text>"
        )

    dots = []
    for i, p in enumerate(series):
        cx, cy = x_pos(i), y_pos(p["weight_kg"])
        dots.append(
            f"<circle cx='{cx:.1f}' cy='{cy:.1f}' r='3.5' fill='var(--domain-weight)' stroke='var(--card)' stroke-width='1.6'>"
            f"<title>{html.escape(p['date'])}: {p['weight_kg']}kg (7일평균 {p['ma7_kg']}kg)</title></circle>"
        )

    x_labels = [
        f"<text x='{x_pos(0):.1f}' y='{h - 8}' font-size='11' fill='var(--muted)' font-family='var(--mono)'>{series[0]['date'][5:]}</text>",
        f"<text x='{x_pos(len(series) - 1):.1f}' y='{h - 8}' text-anchor='end' font-size='11' fill='var(--muted)' font-family='var(--mono)'>{series[-1]['date'][5:]}</text>",
    ]

    return (
        f"<svg viewBox='0 0 {w} {h}' class='chart-svg' role='img' aria-label='체중 및 7일 이동평균 추이 차트'>"
        "<defs><linearGradient id='dashWeightArea' x1='0' y1='0' x2='0' y2='1'>"
        "<stop offset='0%' stop-color='var(--domain-weight)' stop-opacity='0.18'/>"
        "<stop offset='100%' stop-color='var(--domain-weight)' stop-opacity='0'/>"
        "</linearGradient></defs>"
        + "".join(grid_lines)
        + f"<path d='{ma_area}' fill='url(#dashWeightArea)'/>"
        + f"<polyline fill='none' stroke='var(--rule-strong)' stroke-width='1.6' stroke-dasharray='2.5,2.5' opacity='0.72' points='{raw_pts}'/>"
        + f"<polyline fill='none' stroke='var(--domain-weight)' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round' points='{ma_pts}'/>"
        + "".join(dots)
        + "".join(x_labels)
        + "</svg>"
    )


def render_html_dashboard(analysis: dict[str, Any]) -> str:
    meta = analysis["metadata"]
    workout = analysis["workout"]
    meal = analysis["meal"]
    weight = analysis["weight"]
    hygiene = analysis["data_hygiene"]
    timeline = analysis["timeline"]

    overall_meal = meal["overall"]
    nutrients = overall_meal.get("nutrients", {})

    bp_rows = []
    for bp, info in workout.get("body_parts", {}).items():
        bp_rows.append(
            f"<div class='bar-row'>"
            f"<span class='bar-label'>{html.escape(bp)}</span>"
            f"<div class='bar-track'><div class='bar-fill' style='width:{min(info['set_share_pct'] * 2.2, 100):.1f}%'></div></div>"
            f"<span class='bar-val num'>{info['sets']}세트 ({info['set_share_pct']}%) · {int(info['volume_kg']):,}kg</span>"
            f"</div>"
        )

    nut_defs = [
        ("단백질", "protein", None),
        ("식이섬유", "fiber", "부족" if (nutrients.get("fiber") or 0.0) < 2.0 else None),
        ("정제탄수", "refined_carb", "높음" if (nutrients.get("refined_carb") or 0.0) >= 3.3 else None),
        ("유분·지방", "fat", None),
        ("나트륨", "sodium", "높음" if (nutrients.get("sodium") or 0.0) >= 3.3 else None),
    ]
    nut_rows = []
    for label, key, status in nut_defs:
        val = nutrients.get(key) or 0.0
        pct = min(val / 5.0 * 100.0, 100.0)
        fill_cls = "bar-fill is-attention" if status else "bar-fill"
        badge_html = f"<span class='status-pill'>{status}</span>" if status else ""
        nut_rows.append(
            f"<div class='bar-row'>"
            f"<span class='bar-label'>{label}</span>"
            f"<div class='bar-track'><div class='{fill_cls}' style='width:{pct:.1f}%'></div></div>"
            f"<span class='bar-val num'>{badge_html}{val:.2f} / 5.0</span>"
            f"</div>"
        )

    wk = meal["weekday_vs_weekend"]["weekday"]
    we = meal["weekday_vs_weekend"]["weekend"]

    hygiene_items = "".join(
        f"<li><strong>{html.escape(w.get('date', '전체'))}</strong>: {html.escape(w['detail'])}</li>"
        for w in hygiene["warnings"]
    ) or "<li>감지된 데이터 이상 없음</li>"

    fb_cards = []
    for item in timeline:
        if not item.get("feedback"):
            continue
        w_str = f"{item['weight']['weight_kg']}kg" if item.get("weight") else "-"
        wo_str = (
            f"{', '.join(item['workout']['body_parts'])} ({item['workout']['total_sets']}세트)"
            if item.get("workout")
            else "휴식"
        )
        m_info = item.get("meal") or {}
        tags_str = ", ".join(m_info.get("trigger_tags") or []) or "특이태그 없음"
        fb_cards.append(
            f"<div class='fb-item'>"
            f"<div class='fb-head'><span><strong>{html.escape(item['date'])}</strong></span>"
            f"<span class='muted num'>체중 {w_str} · 운동 {html.escape(wo_str)} · 식단태그 [{html.escape(tags_str)}]</span></div>"
            f"<div class='fb-body'>{html.escape(item['feedback']).replace(chr(10), '<br>')}</div>"
            f"</div>"
        )

    net_delta = weight.get("net_change_kg")
    delta_str = f"{net_delta:+.1f}kg" if net_delta is not None else "-"
    avg_dur = workout.get("avg_valid_duration_min")
    med_rest = workout.get("rest_analytics", {}).get("median_sec")
    logo_uri = _load_logo_data_uri()
    logo_img = (
        f"<img src='{logo_uri}' alt='' width='28' height='28' class='brand-logo' aria-hidden='true'/>"
        if logo_uri
        else ""
    )

    return f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <title>Fit&Meal 월간 리포트 ({html.escape(meta.get('period', ''))})</title>
  <style>
    :root {{
      color-scheme: light dark;
      --bg: light-dark(#f8fafd, #0b0e17);
      --card: light-dark(#ffffff, #131724);
      --subtle: light-dark(#f1f5f9, #181e2e);
      --track: light-dark(#e2e8f0, #1c2336);
      --text: light-dark(#0f172a, #ffffff);
      --muted: light-dark(#5f6f86, #7c8ba1);
      --border: light-dark(#e5eaf1, #262a36);
      --rule-strong: light-dark(#848b96, #707884);
      --accent: #0361ff;
      --brand-cyan: light-dark(#24d5fe, #38bdf8);
      --brand-grad: linear-gradient(90deg, #0361ff 0%, var(--brand-cyan) 100%);
      --domain-workout: light-dark(#0284c7, #38bdf8);
      --domain-diet: light-dark(#0361ff, #38bdf8);
      --domain-weight: light-dark(#4f46e5, #6366f1);
      --state-attention: light-dark(#b04a00, #f59e0b);
      --state-attention-tint: light-dark(#fef1da, #352b20);
      --state-attention-border: light-dark(#f5c98a, #6d4d1a);
      --shadow-card: light-dark(0 2px 10px rgba(15, 23, 42, 0.04), none);
      --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
    }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; font-family:"Pretendard",-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.55; -webkit-font-smoothing:antialiased; }}
    .wrap {{ max-width:1080px; margin:0 auto; padding:28px 18px 60px; }}
    .page-head {{ display:flex; align-items:center; gap:10px; margin-bottom:6px; }}
    .brand-logo {{ width:28px; height:28px; object-fit:contain; flex-shrink:0; }}
    h1 {{ margin:0; font-size:1.55rem; letter-spacing:-0.02em; }}
    h2 {{ margin:0 0 14px; font-size:1.06rem; letter-spacing:-0.01em; }}
    .muted {{ color:var(--muted); font-size:0.88rem; }}
    .num {{ font-variant-numeric:tabular-nums; }}
    .kpis {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:14px; margin:20px 0; }}
    .card {{ background:var(--card); border:1px solid var(--border); border-radius:14px; padding:18px; box-shadow:var(--shadow-card); }}
    .kpi-label {{ display:inline-flex; align-items:center; gap:6px; color:var(--muted); font-size:0.86rem; font-weight:600; }}
    .dot {{ width:7px; height:7px; border-radius:999px; display:inline-block; }}
    .dot.workout {{ background:var(--domain-workout); }}
    .dot.diet {{ background:var(--domain-diet); }}
    .dot.weight {{ background:var(--domain-weight); }}
    .kpi-val {{ font-size:1.5rem; font-weight:700; margin-top:4px; letter-spacing:-0.02em; }}
    .grid-2 {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:16px; margin-bottom:16px; }}
    .bar-row {{ display:grid; grid-template-columns:72px 1fr auto; align-items:center; gap:10px; margin:9px 0; font-size:0.9rem; }}
    .bar-label {{ font-weight:600; }}
    .bar-track {{ background:var(--track); height:9px; border-radius:999px; overflow:hidden; min-width:80px; }}
    .bar-fill {{ background:var(--brand-grad); height:100%; border-radius:999px; }}
    .bar-fill.is-attention {{ background:var(--state-attention); }}
    .bar-val {{ display:inline-flex; align-items:center; gap:6px; justify-content:flex-end; color:var(--muted); font-size:0.84rem; white-space:nowrap; }}
    .status-pill {{ padding:1px 6px; border-radius:999px; border:1px solid var(--state-attention-border); background:var(--state-attention-tint); color:var(--state-attention); font-size:0.72rem; font-weight:700; }}
    .chart-svg {{ width:100%; height:auto; display:block; }}
    .fb-item {{ border:1px solid var(--border); padding:11px 13px; margin:10px 0; background:var(--subtle); border-radius:12px; }}
    .fb-head {{ display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px; margin-bottom:4px; }}
    .warn-box {{ background:var(--state-attention-tint); border-color:var(--state-attention-border); margin-bottom:16px; }}
    .warn-box h2 {{ color:var(--state-attention); }}
    table {{ width:100%; border-collapse:collapse; font-size:0.9rem; }}
    th, td {{ padding:8px 6px; border-bottom:1px solid var(--border); text-align:left; }}
    th {{ color:var(--muted); font-size:0.82rem; }}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="page-head">{logo_img}<h1>Fit&Meal 월간 리포트</h1></div>
    <div class="muted">기간: {html.escape(meta.get('period', '-'))} · 생성일: {html.escape(meta.get('generated_at', '-'))} · 원본: {html.escape(analysis['source_file'])}</div>

    <div class="kpis">
      <div class="card"><div class="kpi-label"><span class="dot workout"></span>운동 세션 (정제 후)</div><div class="kpi-val num">{workout['total_clean_sessions']}회 / {workout['total_sets']}세트</div><div class="muted num">평균 {avg_dur or '-'}분 · 휴식 중앙값 {med_rest or '-'}초</div></div>
      <div class="card"><div class="kpi-label"><span class="dot diet"></span>평균 식단 점수</div><div class="kpi-val num">{overall_meal.get('avg_score', '-')} / 5.0</div><div class="muted num">총 {overall_meal['meal_count']}끼 · 야식 {overall_meal['late_night_count']}회</div></div>
      <div class="card"><div class="kpi-label"><span class="dot weight"></span>체중 추이 (가벼운 요약)</div><div class="kpi-val num">{weight.get('latest_kg', '-')} kg <span class="muted">({delta_str})</span></div><div class="muted num">7일 이동평균 {weight.get('latest_ma7_kg', '-')}kg · 범위 {weight.get('min_kg', '-')}~{weight.get('max_kg', '-')}kg</div></div>
    </div>

    <div class="card warn-box">
      <h2>데이터 품질 진단 (Data Hygiene)</h2>
      <ul style="margin:0;padding-left:18px;">{hygiene_items}</ul>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <h2>체중 추이 (일일 기록 점선 · 7일 이동평균 실선)</h2>
      {_svg_weight_chart(weight.get('series', []))}
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>부위별 운동 볼륨</h2>
        {''.join(bp_rows)}
      </div>
      <div class="card">
        <h2>식단 5대 영양 지표 평균 (1~5)</h2>
        {''.join(nut_rows)}
      </div>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <h2>평일 vs 주말 식단 비교</h2>
      <table>
        <thead><tr><th>구분</th><th>끼니수</th><th>평균 점수</th><th>단백질</th><th>식이섬유</th><th>정제탄수</th><th>나트륨</th><th>야식</th></tr></thead>
        <tbody class="num">
          <tr><td>평일</td><td>{wk['meal_count']}</td><td>{wk['avg_score']}</td><td>{wk['nutrients']['protein']}</td><td>{wk['nutrients']['fiber']}</td><td>{wk['nutrients']['refined_carb']}</td><td>{wk['nutrients']['sodium']}</td><td>{wk['late_night_count']}회</td></tr>
          <tr><td>주말</td><td>{we['meal_count']}</td><td>{we['avg_score']}</td><td>{we['nutrients']['protein']}</td><td>{we['nutrients']['fiber']}</td><td>{we['nutrients']['refined_carb']}</td><td>{we['nutrients']['sodium']}</td><td>{we['late_night_count']}회</td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>일일 피드백 & 컨디션 타임라인</h2>
      {''.join(fb_cards) or '<p class="muted">피드백 기록이 없습니다.</p>'}
    </div>
  </div>
</body>
</html>
"""


def _read_json_arg(value: str) -> Any:
    """A JSON value given inline or as `@path`."""
    text = Path(value[1:]).read_text(encoding="utf-8") if value.startswith("@") else value
    return json.loads(text)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Analyze Fit&Meal exported monthly CSV.")
    parser.add_argument("csv_path", nargs="?", help="Path to Fit&Meal exported CSV file")
    parser.add_argument("--format", choices=("json",), default="json", help="Stdout output format")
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

    def load_review_profile(base: dict[str, Any] | None) -> dict[str, Any] | None:
        extra = json.loads(Path(args.review_profile_json).read_text(encoding="utf-8")) if args.review_profile_json else None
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
                base = json.loads(Path(args.profile_json).read_text(encoding="utf-8")) if args.profile_json else None
                out = {"monthly_review": monthly_review.review_for_month(history_dir, args.review_month, load_review_profile(base))}
                code = 0 if "error" not in out["monthly_review"] else 1
            elif args.adopt is not None:
                base = json.loads(Path(args.profile_json).read_text(encoding="utf-8")) if args.profile_json else None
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

    profile = None
    if args.profile_json:
        profile = json.loads(Path(args.profile_json).read_text(encoding="utf-8"))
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
