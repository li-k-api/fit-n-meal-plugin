"""Monthly review loop: monthly snapshots, measurable commitments, trends and goal pace.

Standard library only, like analyze_csv.py, so Antigravity (through the MCP server), Claude Code
and Codex all grade with the same rules. Spec: docs/monthly-review.html.

Files in the history directory (default `.fitnmeal-data/history/`):
  YYYY-MM.json       one snapshot per month (key metrics only, no raw food/feedback text)
  commitments.json   every commitment, across months
"""

from __future__ import annotations

import calendar
import json
import os
import re
import secrets
import statistics
import tempfile
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

try:  # imported as a package (tests, `python -m`)
    from scripts import dataset_schema as ds
    from scripts import i18n
except ModuleNotFoundError:  # imported from analyze_csv run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import dataset_schema as ds  # type: ignore[no-redef]
    import i18n  # type: ignore[no-redef]

SNAPSHOT_SCHEMA = 1
COMMITMENTS_SCHEMA = 1
REVIEW_SCHEMA = 1
MAX_ACTIVE_PER_MONTH = 3
TREND_MONTHS = 6
PACE_WINDOW_DAYS = 56
PACE_MIN_POINTS = 8
PACE_MIN_SPAN_DAYS = 14

SNAPSHOT_FILE_RE = re.compile(r"^(\d{4}-\d{2})\.json$")
MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
PERIOD_RE = re.compile(r"(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})")

BODY_PARTS = ds.BODY_PARTS  # the same codes as the profile's body.focus
NUTRIENTS: dict[str, str] = {  # code → which way is better
    "protein": "up",
    "fiber": "up",
    "refined_carb": "down",
    "fat": "down",
    "sodium": "down",
}
TRIGGER_TAGS: tuple[str, ...] = (
    "refined_carb_flour",
    "dairy",
    "spicy_high_sodium",
    "fried_processed",
    "alcohol",
    "caffeine",
)

# Fixed metrics. `min_n` is compared with the `n` stored next to each value (what `n` counts is in `n_of`).
# Labels, units and n_of are filled in per language by resolve_metric (i18n.py); `unit` is a code there
# ("per_week", "points", ...), not display text.
METRIC_CATALOG: dict[str, dict[str, Any]] = {
    "workout.sessions_per_week": {"unit": "per_week", "direction": "up", "min_n": 14, "n_of": "period_days"},
    "workout.tired_session_pct": {"unit": "pct", "direction": "down", "min_n": 4, "n_of": "condition_sessions"},
    "workout.rest_over_180_pct": {"unit": "pct", "direction": "down", "min_n": 30, "n_of": "rest_sets"},
    "meal.avg_score": {"unit": "points", "direction": "up", "min_n": 10, "n_of": "meal_days"},
    "meal.late_night_per_week": {"unit": "per_week", "direction": "down", "min_n": 10, "n_of": "meal_days"},
    "meal.snack_per_week": {"unit": "per_week", "direction": "down", "min_n": 10, "n_of": "meal_days"},
    "meal.weekend_score_gap": {"unit": "points", "direction": "down", "min_n": 3, "n_of": "weekday_weekend_days"},
    "weight.ma7_kg": {"unit": "kg", "direction": None, "min_n": 7, "n_of": "weigh_ins"},
    "weight.weekly_rate_pct": {"unit": "pct_per_week", "direction": None, "min_n": PACE_MIN_POINTS, "n_of": "weigh_ins"},
    "activity.avg_steps": {"unit": "steps", "direction": "up", "min_n": 10, "n_of": "activity_days"},
    "feedback.coverage_pct": {"unit": "pct", "direction": "up", "min_n": 7, "n_of": "period_days"},
}

# Parameterized metrics: "<family>:<param>".
METRIC_FAMILIES: dict[str, dict[str, Any]] = {
    "workout.body_part_sets": {"unit": "sets_per_week", "direction": "up", "min_n": 4, "n_of": "sessions", "params": BODY_PARTS},
    "workout.exercise_1rm": {"unit": "kg", "direction": "up", "min_n": 2, "n_of": "exercise_sessions", "params": None},
    "meal.nutrient": {"unit": "points", "direction": None, "min_n": 10, "n_of": "meal_days", "params": tuple(NUTRIENTS)},
    "meal.trigger_per_week": {"unit": "per_week", "direction": "down", "min_n": 10, "n_of": "meal_days", "params": TRIGGER_TAGS},
    "daily": {"unit": "", "direction": None, "min_n": 7, "n_of": "daily_entries", "params": None},
}

# History written before the move to codes (analysis schema < 5) keeps Korean body parts in metric ids
# ("workout.body_part_sets:어깨"), in snapshot `part` fields and display units in commitments ("회/주").
# Read-time migration maps them; files are rewritten in the new form only when they are saved anyway.
LEGACY_BODY_PARTS = {"가슴": "chest", "등": "back", "하체": "legs", "팔": "arms", "어깨": "shoulder", "코어": "core", "기타": "other"}
LEGACY_UNITS = {"회/주": "per_week", "세트/주": "sets_per_week", "점": "points", "%/주": "pct_per_week", "보": "steps"}

GOAL_PACE: dict[str, tuple[float, float]] = {
    "cut": (-1.0, -0.5),
    "maintain": (-0.25, 0.25),
    "lean_gain": (0.1, 0.25),
    "bulk": (0.25, 0.5),
}
FAST_LOSS_PCT = -1.0

GRADES = ("achieved", "partial", "missed", "insufficient_data")
GRADED_STATUSES = ("active",) + GRADES
TARGET_OPS = ("<=", ">=", "<", ">", "between")
KINDS = ("habit", "experiment")
PERSONAS = ("trainer", "nutrition", "overview")

DIET_IMPROVE_TO_METRIC = {
    "fiber": "meal.nutrient:fiber",
    "protein": "meal.nutrient:protein",
    "sodium": "meal.nutrient:sodium",
    "refined_carb": "meal.nutrient:refined_carb",
    "late_snack": "meal.late_night_per_week",
    "snack_rhythm": "meal.snack_per_week",
}


class HistoryError(Exception):
    """A history file exists but can't be read; nothing is written over it."""


# ─── small helpers ───────────────────────────────────────────────────────────


def _num(v: Any) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    return float(v)


def _r(v: float | None, digits: int = 2) -> float | None:
    return round(v, digits) if v is not None else None


def _parse_date(s: Any) -> date | None:
    if not isinstance(s, str):
        return None
    try:
        return date.fromisoformat(s.strip()[:10])
    except ValueError:
        return None


def month_of(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def month_bounds(month: str) -> tuple[date, date]:
    y, m = int(month[:4]), int(month[5:7])
    return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])


def add_months(month: str, n: int) -> str:
    y, m = int(month[:4]), int(month[5:7])
    idx = y * 12 + (m - 1) + n
    return f"{idx // 12:04d}-{idx % 12 + 1:02d}"


def normalize_exercise(name: str) -> str:
    return " ".join(str(name).split())


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def new_commitment_id() -> str:
    return f"cm-{int(time.time() * 1000):x}-{secrets.token_hex(2)}"


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        for attempt in range(5):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                # Windows refuses to replace a file another process (a reader, antivirus) has open
                if attempt == 4:
                    raise
                time.sleep(0.05 * (attempt + 1))
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


# ─── metric catalog ──────────────────────────────────────────────────────────


def canonical_metric_id(metric_id: str) -> str:
    """Maps a pre-code metric id ("workout.body_part_sets:어깨") to its current form."""
    family, sep, param = metric_id.partition(":")
    if sep and family == "workout.body_part_sets" and param.strip() in LEGACY_BODY_PARTS:
        return f"{family}:{LEGACY_BODY_PARTS[param.strip()]}"
    return metric_id


def resolve_metric(metric_id: Any) -> dict[str, Any] | None:
    """Catalog entry for a metric id (label and n_of in the current language), or None when it isn't
    in the catalog."""
    if not isinstance(metric_id, str) or not metric_id.strip():
        return None
    metric_id = canonical_metric_id(metric_id.strip())
    if metric_id in METRIC_CATALOG:
        spec = METRIC_CATALOG[metric_id]
        return {"id": metric_id, **spec, "label": i18n.tr(f"metric.{metric_id}"), "n_of": i18n.tr(f"n_of.{spec['n_of']}")}
    family, sep, param = metric_id.partition(":")
    if not sep or family not in METRIC_FAMILIES:
        return None
    param = param.strip()
    spec = METRIC_FAMILIES[family]
    if not param or (spec["params"] is not None and param not in spec["params"]):
        return None
    out = {k: v for k, v in spec.items() if k != "params"}
    out["id"] = f"{family}:{normalize_exercise(param) if family == 'workout.exercise_1rm' else param}"
    out["n_of"] = i18n.tr(f"n_of.{spec['n_of']}")
    if family == "meal.nutrient":
        out.update(label=i18n.tr("metric.meal.nutrient", p=i18n.label("nutrient", param)), direction=NUTRIENTS[param])
    elif family == "meal.trigger_per_week":
        out["label"] = i18n.tr("metric.meal.trigger_per_week", p=i18n.label("trigger", param))
    elif family == "workout.body_part_sets":
        out["label"] = i18n.tr("metric.workout.body_part_sets", p=i18n.label("body_part_in_label", param))
    else:
        out["label"] = i18n.tr(f"metric.{family}", p=param)
    return out


def metric_catalog_listing() -> dict[str, Any]:
    """What `--list-metrics` prints: every fixed metric and every parameterized family."""
    fixed = [resolve_metric(mid) for mid in METRIC_CATALOG]
    families = []
    for fam, spec in METRIC_FAMILIES.items():
        entry = {k: v for k, v in spec.items() if k != "params"}
        entry["id"] = f"{fam}:<param>"
        entry["label"] = i18n.tr(f"metric.{fam}", p="{p}")
        entry["n_of"] = i18n.tr(f"n_of.{spec['n_of']}")
        if fam == "meal.nutrient":
            entry["params"] = {k: {"label": i18n.label("nutrient", k), "direction": d} for k, d in NUTRIENTS.items()}
        elif fam == "meal.trigger_per_week":
            entry["params"] = {k: i18n.label("trigger", k) for k in TRIGGER_TAGS}
        elif fam == "workout.body_part_sets":
            entry["params"] = {k: i18n.label("body_part", k) for k in BODY_PARTS}
        elif fam == "workout.exercise_1rm":
            entry["params"] = i18n.tr("catalog.exercise_params")
        else:
            entry["params"] = i18n.tr("catalog.daily_params")
        families.append(entry)
    return {
        "schema": SNAPSHOT_SCHEMA,
        "fixed": fixed,
        "families": families,
        "target_ops": list(TARGET_OPS),
        "max_active_per_month": MAX_ACTIVE_PER_MONTH,
    }


def lookup_metric(metrics: dict[str, Any], metric_id: str) -> dict[str, Any] | None:
    """Snapshot entry for a metric; exercise names match ignoring case and extra spaces."""
    metric_id = canonical_metric_id(metric_id)
    hit = metrics.get(metric_id)
    if hit is not None:
        return hit
    family, sep, param = metric_id.partition(":")
    if sep and family == "workout.exercise_1rm":
        want = normalize_exercise(param).casefold()
        for key, entry in metrics.items():
            fam2, _, p2 = key.partition(":")
            if fam2 == family and normalize_exercise(p2).casefold() == want:
                return entry
    return None


# ─── period & snapshot ───────────────────────────────────────────────────────


def resolve_period(analysis: dict[str, Any]) -> dict[str, Any] | None:
    """Month key and coverage from `# 기간:`; falls back to the record dates (then `estimated`)."""
    start = end = None
    estimated = False
    m = PERIOD_RE.search(str((analysis.get("metadata") or {}).get("period") or ""))
    if m:
        start, end = _parse_date(m.group(1)), _parse_date(m.group(2))
    if not start or not end or end < start:
        dates = sorted(d for d in (_parse_date(e.get("date")) for e in analysis.get("timeline") or []) if d)
        if not dates:
            return None
        start, end, estimated = dates[0], dates[-1], True

    # The month holding most of the period's days (ties go to the later month).
    counts: dict[str, int] = {}
    d = start
    while d <= end:
        counts[month_of(d)] = counts.get(month_of(d), 0) + 1
        d += timedelta(days=1)
    month = max(counts, key=lambda k: (counts[k], k))
    first, last = month_bounds(month)
    days = (end - start).days + 1
    return {
        "month": month,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "days": days,
        "weeks": round(days / 7.0, 2),
        "complete": start <= first and end >= last,
        "estimated": estimated,
    }


def _ols_weekly_rate_pct(points: list[tuple[date, float]]) -> float | None:
    if len(points) < 2:
        return None
    t0 = points[0][0]
    xs = [(d - t0).days for d, _ in points]
    ys = [w for _, w in points]
    mx, my = statistics.mean(xs), statistics.mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0 or my == 0:
        return None
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    return slope * 7.0 / my * 100.0


def _pace_points_ok(points: list[tuple[date, float]]) -> bool:
    return len(points) >= PACE_MIN_POINTS and (points[-1][0] - points[0][0]).days >= PACE_MIN_SPAN_DAYS


def extract_metrics(analysis: dict[str, Any], period: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Catalog metric values for one analysis. Domains with no data are left out entirely."""
    weeks = period["weeks"] or 1.0
    domains = analysis.get("available_domains") or {}
    out: dict[str, dict[str, Any]] = {}

    def put(mid: str, value: float | None, n: int, digits: int = 2, **extra: Any) -> None:
        out[mid] = {"value": _r(value, digits), "n": int(n), **extra}

    wo = analysis.get("workout") or {}
    if domains.get("workout"):
        sessions = int(wo.get("total_clean_sessions") or 0)
        put("workout.sessions_per_week", sessions / weeks, period["days"], 1)
        parts = wo.get("body_parts") or {}
        for bp in BODY_PARTS:
            put(f"workout.body_part_sets:{bp}", float((parts.get(bp) or {}).get("sets") or 0) / weeks, sessions, 1)
        for name, ex in (wo.get("all_exercises") or {}).items():
            rm = _num(ex.get("best_est_1rm_kg"))
            if rm is not None:
                put(f"workout.exercise_1rm:{normalize_exercise(name)}", rm, int(ex.get("sessions") or 0), 1, part=ex.get("body_part"))
        cb = wo.get("condition_breakdown") or {}
        recorded = sum(int((v or {}).get("sessions") or 0) for k, v in cb.items() if k != ds.UNKNOWN)
        if recorded:
            tired = int((cb.get("tired") or {}).get("sessions") or 0)
            put("workout.tired_session_pct", tired / recorded * 100.0, recorded, 1)
        rest = wo.get("rest_analytics") or {}
        measured = int(rest.get("measured_sets") or 0)
        if measured:
            over = int((rest.get("buckets") or {}).get("over_180s") or 0)
            put("workout.rest_over_180_pct", over / measured * 100.0, measured, 1)

    meal = analysis.get("meal") or {}
    if domains.get("meal"):
        overall = meal.get("overall") or {}
        mdays = int(overall.get("days") or 0)
        put("meal.avg_score", _num(overall.get("avg_score")), mdays)
        put("meal.late_night_per_week", float(overall.get("late_night_count") or 0) / weeks, mdays, 1)
        put("meal.snack_per_week", float(overall.get("snack_count") or 0) / weeks, mdays, 1)
        for key in NUTRIENTS:
            put(f"meal.nutrient:{key}", _num((overall.get("nutrients") or {}).get(key)), mdays)
        tags = meal.get("trigger_tag_counts") or {}
        for tag in TRIGGER_TAGS:
            put(f"meal.trigger_per_week:{tag}", float(tags.get(tag) or 0) / weeks, mdays, 1)
        wvw = meal.get("weekday_vs_weekend") or {}
        wd, we = wvw.get("weekday") or {}, wvw.get("weekend") or {}
        wd_s, we_s = _num(wd.get("avg_score")), _num(we.get("avg_score"))
        put(
            "meal.weekend_score_gap",
            wd_s - we_s if wd_s is not None and we_s is not None else None,
            min(int(wd.get("days") or 0), int(we.get("days") or 0)),
        )

    weight = analysis.get("weight") or {}
    if domains.get("weight"):
        count = int(weight.get("count") or 0)
        put("weight.ma7_kg", _num(weight.get("latest_ma7_kg")), count)
        pts = [(d, w) for d, w in ((_parse_date(p.get("date")), _num(p.get("weight_kg"))) for p in weight.get("series") or []) if d and w]
        pts.sort()
        put("weight.weekly_rate_pct", _ols_weekly_rate_pct(pts) if _pace_points_ok(pts) else None, len(pts), 3)

    act = analysis.get("activity") or {}
    if domains.get("activity"):
        put("activity.avg_steps", _num(act.get("avg_steps")), int(act.get("count") or 0), 0)

    # Feedback days inside the period (timeline dates can spill past it).
    p_start, p_end = _parse_date(period["start"]), _parse_date(period["end"])
    fb_days = sum(
        1
        for e in analysis.get("timeline") or []
        if e.get("feedback") and (d := _parse_date(e.get("date"))) and p_start <= d <= p_end
    )
    put("feedback.coverage_pct", min(100.0, fb_days / period["days"] * 100.0), period["days"], 1)

    dm = analysis.get("daily_metrics") or {}
    for key, entry in (dm.get("summary") or {}).items():
        scale = entry.get("scale")
        value = _num(entry.get("yes_pct")) if scale == "yn" else _num(entry.get("avg"))
        put(f"daily:{key}", value, int(entry.get("count") or 0), label=entry.get("label"), scale=scale)

    return out


def build_monthly_snapshot(
    analysis: dict[str, Any], profile: dict[str, Any] | None = None, generated_at: str | None = None
) -> dict[str, Any] | None:
    """Compact month summary written to `history/YYYY-MM.json`. None when the CSV has no dated records."""
    period = resolve_period(analysis)
    if period is None:
        return None
    weight_points = [
        [p["date"], p["weight_kg"]]
        for p in (analysis.get("weight") or {}).get("series") or []
        if _parse_date(p.get("date")) and _num(p.get("weight_kg"))
    ]
    body = (profile or {}).get("body") or {}
    raw_goals = analysis.get("goals") or {}
    csv_goals: dict[str, Any] | None = None
    if raw_goals.get("count"):
        gw = raw_goals.get("weight")
        gwo = raw_goals.get("workout") or {}
        gml = raw_goals.get("meal") or {}
        csv_goals = {
            "weight": (
                {
                    "start_kg": gw.get("start_kg"),
                    "target_kg": gw.get("target_kg"),
                    "start_date": gw.get("start_date"),
                    "target_date": gw.get("target_date"),
                    "status": gw.get("status"),
                }
                if gw
                else None
            ),
            "weekly_sessions": (gwo.get("weekly_sessions") or {}).get("target"),
            "weekly_duration_min": (gwo.get("weekly_duration_min") or {}).get("target"),
            "weekly_volume_kg": (gwo.get("weekly_volume_kg") or {}).get("target"),
            "daily_meals": (gml.get("daily_meals") or {}).get("target"),
            "streaks": dict(raw_goals.get("streaks") or {}),
        }
    return {
        "schema": SNAPSHOT_SCHEMA,
        "month": period["month"],
        "period": {k: period[k] for k in ("start", "end", "days", "weeks")},
        "complete": period["complete"],
        "period_estimated": period["estimated"],
        "source_file": analysis.get("source_file"),
        "generated_at": generated_at or _now_iso(),
        "metrics": extract_metrics(analysis, period),
        "weight_points": weight_points,
        "profile_goal": {"goal": body.get("goal"), "target_weight_kg": body.get("target_weight_kg")} if body else None,
        "csv_goals": csv_goals,
    }


# ─── history files ───────────────────────────────────────────────────────────


def load_snapshots(history_dir: Path) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """Every readable `YYYY-MM.json`; unreadable ones are reported and skipped."""
    snaps: dict[str, dict[str, Any]] = {}
    warnings: list[str] = []
    if not history_dir.is_dir():
        return snaps, warnings
    for path in sorted(history_dir.iterdir()):
        m = SNAPSHOT_FILE_RE.match(path.name)
        if not m:
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            warnings.append(f"snapshot_unreadable:{path.name}")
            continue
        if not isinstance(data, dict) or data.get("schema") != SNAPSHOT_SCHEMA or data.get("month") != m.group(1):
            warnings.append(f"snapshot_unsupported:{path.name}")
            continue
        snaps[m.group(1)] = _migrate_snapshot(data)
    return snaps, warnings


def _migrate_snapshot(data: dict[str, Any]) -> dict[str, Any]:
    metrics = data.get("metrics")
    if isinstance(metrics, dict):
        migrated: dict[str, Any] = {}
        for key, entry in metrics.items():
            if isinstance(entry, dict) and entry.get("part") in LEGACY_BODY_PARTS:
                entry = {**entry, "part": LEGACY_BODY_PARTS[entry["part"]]}
            migrated[canonical_metric_id(key)] = entry
        data["metrics"] = migrated
    return data


def load_commitments(history_dir: Path) -> dict[str, Any]:
    path = history_dir / "commitments.json"
    if not path.exists():
        return {"schema": COMMITMENTS_SCHEMA, "items": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise HistoryError(i18n.tr("err.commitments_unreadable", err=err)) from err
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise HistoryError(i18n.tr("err.commitments_no_items"))
    if data.get("schema") != COMMITMENTS_SCHEMA:
        raise HistoryError(i18n.tr("err.commitments_schema", schema=repr(data.get("schema"))))
    for item in data["items"]:
        if isinstance(item, dict):
            if isinstance(item.get("metric"), str):
                item["metric"] = canonical_metric_id(item["metric"])
            if item.get("unit") in LEGACY_UNITS:
                item["unit"] = LEGACY_UNITS[item["unit"]]
    return data


# ─── grading ─────────────────────────────────────────────────────────────────


def _meets(actual: float, op: str, value: Any) -> bool:
    if op == "between":
        lo, hi = value
        return lo <= actual <= hi
    return {"<=": actual <= value, ">=": actual >= value, "<": actual < value, ">": actual > value}[op]


def _progress(actual: float, baseline: float | None, op: str, value: Any, met: bool) -> float | None:
    if baseline is None:
        return None
    if op == "between":
        lo, hi = value
        if lo <= baseline <= hi:
            return 1.0 if met else 0.0
        ref = lo if baseline < lo else hi
    else:
        ref = value
    if ref == baseline:
        return 1.0 if met else 0.0
    return (actual - baseline) / (ref - baseline)


def grade_commitment(commitment: dict[str, Any], snapshot: dict[str, Any], evaluated_at: str | None = None) -> dict[str, Any]:
    """Result for one commitment against the target month's snapshot (docs/monthly-review.html#grading)."""
    spec = resolve_metric(commitment.get("metric"))
    entry = lookup_metric(snapshot.get("metrics") or {}, commitment.get("metric", "")) if spec else None
    target = commitment.get("target") or {}
    op, tval = target.get("op"), target.get("value")
    value = _num((entry or {}).get("value"))
    n = int((entry or {}).get("n") or 0)
    result: dict[str, Any] = {
        "value": value,
        "n": n,
        "min_n": spec["min_n"] if spec else None,
        "progress_pct": None,
        "complete": bool(snapshot.get("complete")),
        "month": snapshot.get("month"),
        "evaluatedAt": evaluated_at or _now_iso(),
    }
    if spec is None or value is None or n < spec["min_n"] or op not in TARGET_OPS:
        result["grade"] = "insufficient_data"
        return result
    met = _meets(value, op, tval)
    progress = _progress(value, _num(commitment.get("baseline")), op, tval, met)
    result["progress_pct"] = round(progress * 100) if progress is not None else None
    if met:
        result["grade"] = "achieved"
    elif progress is not None and progress >= 0.5:
        result["grade"] = "partial"
    else:
        result["grade"] = "missed"
    return result


def grade_month(doc: dict[str, Any], snapshot: dict[str, Any], evaluated_at: str | None = None) -> list[dict[str, Any]]:
    """Grades (in place) the commitments whose targetMonth is the snapshot's month. Returns them.

    A partial month leaves the status `active` with a provisional result; a complete month settles it.
    Re-uploading the same month re-grades settled commitments too. Proposed and dropped ones are skipped.
    """
    graded = []
    for item in doc.get("items") or []:
        if item.get("targetMonth") != snapshot.get("month") or item.get("status") not in GRADED_STATUSES:
            continue
        item["result"] = grade_commitment(item, snapshot, evaluated_at)
        item["status"] = item["result"]["grade"] if item["result"]["complete"] else "active"
        graded.append(item)
    return graded


# ─── adding commitments ──────────────────────────────────────────────────────


def _validate_target(target: Any) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(target, dict) or target.get("op") not in TARGET_OPS:
        return None, i18n.tr("err.target_op", ops=", ".join(TARGET_OPS))
    op, value = target["op"], target.get("value")
    if op == "between":
        if not (isinstance(value, list) and len(value) == 2 and all(_num(v) is not None for v in value)) or value[0] > value[1]:
            return None, i18n.tr("err.target_between")
        return {"op": op, "value": [float(value[0]), float(value[1])]}, None
    if _num(value) is None:
        return None, i18n.tr("err.target_value")
    return {"op": op, "value": float(value)}, None


def add_commitments(
    doc: dict[str, Any],
    items: list[Any],
    snapshots: dict[str, dict[str, Any]],
    *,
    source_month: str | None = None,
    target_month: str | None = None,
    status: str = "active",
    now: str | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Validates and appends commitments (in place). Returns (added, errors); errors carry the item index.

    `baseline` comes from the source month's snapshot (default: the latest one). Active commitments are
    capped at MAX_ACTIVE_PER_MONTH per target month; proposed ones are not capped here (they are capped
    when accepted).
    """
    if status not in ("active", "proposed"):
        raise ValueError("status must be 'active' or 'proposed'")
    now = now or _now_iso()
    added: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []

    if source_month is None:
        source_month = max(snapshots) if snapshots else None
    if source_month is not None and not MONTH_RE.match(source_month):
        return [], [{"index": None, "error": i18n.tr("err.month_format", month=repr(source_month))}]
    if target_month is None:
        if source_month is None:
            return [], [{"index": None, "error": i18n.tr("err.no_source_month")}]
        target_month = add_months(source_month, 1)
    if not MONTH_RE.match(target_month):
        return [], [{"index": None, "error": i18n.tr("err.month_format", month=repr(target_month))}]
    source_metrics = (snapshots.get(source_month) or {}).get("metrics") or {} if source_month else {}
    known_ids = {i.get("id") for i in doc.get("items") or []}

    def active_count() -> int:
        return sum(1 for i in doc["items"] if i.get("targetMonth") == target_month and i.get("status") == "active")

    for idx, raw in enumerate(items):
        if not isinstance(raw, dict):
            errors.append({"index": idx, "error": i18n.tr("err.item_not_object")})
            continue
        title = str(raw.get("title") or "").strip()
        if not title:
            errors.append({"index": idx, "error": i18n.tr("err.title_required")})
            continue
        spec = resolve_metric(raw.get("metric"))
        if spec is None:
            errors.append({"index": idx, "error": i18n.tr("err.unknown_metric_hint", metric=repr(raw.get("metric")))})
            continue
        target, err = _validate_target(raw.get("target"))
        if err:
            errors.append({"index": idx, "error": err})
            continue
        kind = raw.get("kind") or "habit"
        if kind not in KINDS:
            errors.append({"index": idx, "error": i18n.tr("err.kind", kinds=", ".join(KINDS))})
            continue
        persona = raw.get("persona")
        if persona is not None and persona not in PERSONAS:
            errors.append({"index": idx, "error": i18n.tr("err.persona", personas=", ".join(PERSONAS))})
            continue
        insight_id = raw.get("insightId")
        if insight_id is not None and not (isinstance(insight_id, str) and 0 < len(insight_id) <= 64):
            errors.append({"index": idx, "error": i18n.tr("err.insight_id")})
            continue
        carried = raw.get("carriedFrom")
        if carried is not None and carried not in known_ids:
            errors.append({"index": idx, "error": i18n.tr("err.carried_from", carried=repr(carried))})
            continue
        if status == "active" and active_count() >= MAX_ACTIVE_PER_MONTH:
            errors.append({"index": idx, "error": i18n.tr("err.max_active", month=target_month, max=MAX_ACTIVE_PER_MONTH)})
            continue
        base_entry = lookup_metric(source_metrics, spec["id"])
        item = {
            "id": new_commitment_id(),
            "status": status,
            "kind": kind,
            "persona": persona,
            "title": title,
            "why": str(raw.get("why") or "").strip() or None,
            "metric": spec["id"],
            "metric_label": (base_entry or {}).get("label") or spec["label"],
            "unit": spec["unit"],
            "baseline": _num((base_entry or {}).get("value")),
            "target": target,
            "sourceMonth": source_month,
            "targetMonth": target_month,
            "carriedFrom": carried,
            "insightId": insight_id,
            "createdAt": now,
            "acceptedAt": now if status == "active" else None,
            "result": None,
        }
        doc["items"].append(item)
        known_ids.add(item["id"])
        added.append(item)
    return added, errors


# ─── trends, pace, suggestions ───────────────────────────────────────────────


def _focus_parts(profile: dict[str, Any] | None) -> list[str]:
    return [v for v in ((profile or {}).get("body") or {}).get("focus") or [] if isinstance(v, str)]


def _representative_exercise(metrics: dict[str, Any], parts: list[str]) -> str | None:
    """Most-trained exercise of the first focus part that has one; else the most-trained overall."""
    exercises = [(k, v) for k, v in metrics.items() if k.startswith("workout.exercise_1rm:")]
    for part in parts:
        hits = [kv for kv in exercises if kv[1].get("part") == part]
        if hits:
            return max(hits, key=lambda kv: (kv[1].get("n") or 0, kv[0]))[0]
    if exercises:
        return max(exercises, key=lambda kv: (kv[1].get("n") or 0, kv[0]))[0]
    return None


def build_trends(
    snapshots: dict[str, dict[str, Any]], month: str, metric_ids: list[str]
) -> dict[str, dict[str, Any]]:
    months = sorted(m for m in snapshots if m <= month)[-TREND_MONTHS:]
    trends: dict[str, dict[str, Any]] = {}
    for mid in metric_ids:
        spec = resolve_metric(mid)
        if spec is None:
            continue
        series = []
        for m in months:
            entry = lookup_metric(snapshots[m].get("metrics") or {}, mid)
            if entry is not None and entry.get("value") is not None:
                series.append({"month": m, "value": entry["value"], "n": entry.get("n"), "complete": bool(snapshots[m].get("complete"))})
        if not series:
            continue
        label = spec["label"]
        if mid.startswith("daily:"):
            last = lookup_metric(snapshots[months[-1]].get("metrics") or {}, mid) or {}
            label = last.get("label") or label
        trend: dict[str, Any] = {"label": label, "unit": spec["unit"], "direction": spec["direction"], "series": series, "delta": None, "change": None}
        usable = [s for s in series if (s["n"] or 0) >= spec["min_n"]]
        if len(usable) >= 2 and usable[-1]["month"] == month:
            prev, cur = usable[-2]["value"], usable[-1]["value"]
            delta = cur - prev
            trend["delta"] = _r(delta, 3)
            threshold = max(abs(prev) * 0.03, 0.05)
            if abs(delta) < threshold:
                trend["change"] = "flat"
            elif spec["direction"] is None:
                trend["change"] = "up" if delta > 0 else "down"
            else:
                trend["change"] = "improved" if (delta > 0) == (spec["direction"] == "up") else "worsened"
        trends[spec["id"]] = trend
    return trends


def _effective_target_weight(
    profile: dict[str, Any] | None, snapshot: dict[str, Any] | None
) -> tuple[list[float] | None, str | None]:
    """user-profile.md takes priority; fall back to an in-progress CSV [목표] target weight."""
    target = ((profile or {}).get("body") or {}).get("target_weight_kg")
    if isinstance(target, list) and len(target) == 2 and all(_num(v) is not None for v in target):
        return [float(target[0]), float(target[1])], "profile"
    csv_w = ((snapshot or {}).get("csv_goals") or {}).get("weight") or {}
    csv_t = _num(csv_w.get("target_kg"))
    if csv_w.get("status") == "in_progress" and csv_t is not None:
        return [csv_t, csv_t], "csv"
    return None, None


def _effective_days_per_week(
    profile: dict[str, Any] | None, snapshot: dict[str, Any] | None
) -> tuple[float | None, str | None]:
    """user-profile.md takes priority; fall back to CSV [목표] weekly_sessions."""
    days = _num(((profile or {}).get("training") or {}).get("days_per_week"))
    if days is not None and days > 0:
        return days, "profile"
    csv_days = _num(((snapshot or {}).get("csv_goals") or {}).get("weekly_sessions"))
    if csv_days is not None and csv_days > 0:
        return csv_days, "csv"
    return None, None


def compute_pace(
    snapshots: dict[str, dict[str, Any]], month: str, profile: dict[str, Any] | None
) -> dict[str, Any]:
    body = (profile or {}).get("body") or {}
    goal = body.get("goal") if body.get("goal") in GOAL_PACE else None
    rec = GOAL_PACE.get(goal) if goal else None
    custom = body.get("pace_pct_per_week")
    if isinstance(custom, list) and len(custom) == 2 and all(_num(v) is not None for v in custom) and custom[0] <= custom[1]:
        rec = (float(custom[0]), float(custom[1]))
    target_range, target_source = _effective_target_weight(profile, snapshots.get(month))

    # Points from every month up to this one; a later snapshot wins for a repeated date.
    by_date: dict[date, float] = {}
    for m in sorted(x for x in snapshots if x <= month):
        for d_s, w in snapshots[m].get("weight_points") or []:
            d, wv = _parse_date(d_s), _num(w)
            if d and wv:
                by_date[d] = wv
    month_end = month_bounds(month)[1]
    pts = sorted((d, w) for d, w in by_date.items() if d <= month_end)
    if pts:
        cutoff = pts[-1][0] - timedelta(days=PACE_WINDOW_DAYS - 1)
        pts = [p for p in pts if p[0] >= cutoff]

    out: dict[str, Any] = {
        "goal": goal,
        "recommended": list(rec) if rec else None,
        "target_range_kg": target_range,
        "target_source": target_source,
        "window": {"start": pts[0][0].isoformat(), "end": pts[-1][0].isoformat(), "points": len(pts)} if pts else None,
        "weekly_rate_pct": None,
        "kg_per_week": None,
        "current_kg": None,
        "assessment": "insufficient_data",
        "in_target": None,
        "eta_weeks": None,
        "warnings": [],
        "goal_history": [
            {"month": m, "goal": (snapshots[m].get("profile_goal") or {}).get("goal")}
            for m in sorted(x for x in snapshots if x <= month)
            if (snapshots[m].get("profile_goal") or {}).get("goal") not in (None, goal)
        ],
    }
    ma7 = lookup_metric((snapshots.get(month) or {}).get("metrics") or {}, "weight.ma7_kg")
    current = _num((ma7 or {}).get("value")) or (pts[-1][1] if pts else None)
    out["current_kg"] = _r(current, 2)
    if target_range and current is not None:
        out["in_target"] = target_range[0] <= current <= target_range[1]
    if not _pace_points_ok(pts):
        return out

    rate = _ols_weekly_rate_pct(pts)
    if rate is None:
        return out
    out["weekly_rate_pct"] = round(rate, 3)
    if current is not None:
        out["kg_per_week"] = round(rate * current / 100.0, 3)
    if rate < FAST_LOSS_PCT:
        out["warnings"].append("fast_loss")

    if rec is None:
        out["assessment"] = "no_goal"
    elif rec[0] <= rate <= rec[1]:
        out["assessment"] = "in_range"
    elif goal in ("lean_gain", "bulk"):
        out["assessment"] = "too_fast" if rate > rec[1] else "too_slow"
    elif goal == "cut":
        out["assessment"] = "too_fast" if rate < rec[0] else "too_slow"
    else:
        out["assessment"] = "gaining" if rate > rec[1] else "losing"

    if target_range and current is not None:
        if out["in_target"]:
            out["eta_weeks"] = 0.0
        else:
            gap = (target_range[0] if current < target_range[0] else target_range[1]) - current
            kgw = out["kg_per_week"] or 0.0
            if abs(rate) >= 0.05 and kgw != 0 and (gap > 0) == (kgw > 0):
                out["eta_weeks"] = round(gap / kgw, 1)
    return out


def suggest_metrics(
    snapshot: dict[str, Any], profile: dict[str, Any] | None, taken: set[str], limit: int = 5
) -> list[dict[str, Any]]:
    """Commitment candidates with room to improve. Profile `diet.improve` items come first."""
    metrics = snapshot.get("metrics") or {}
    cands: list[tuple[float, str, str]] = []  # (priority, metric, reason); lower comes first

    def val(mid: str) -> float | None:
        e = lookup_metric(metrics, mid)
        if not e or e.get("value") is None:
            return None
        spec = resolve_metric(mid)
        return e["value"] if spec and (e.get("n") or 0) >= spec["min_n"] else None

    improve = [DIET_IMPROVE_TO_METRIC[k] for k in ((profile or {}).get("diet") or {}).get("improve") or [] if k in DIET_IMPROVE_TO_METRIC]
    for mid in improve:
        if val(mid) is not None:
            cands.append((0, mid, "profile_improve"))
    if (v := val("meal.late_night_per_week")) is not None and v >= 1.5:
        cands.append((1, "meal.late_night_per_week", "frequent"))
    for key, direction in NUTRIENTS.items():
        v = val(f"meal.nutrient:{key}")
        if v is not None and ((direction == "up" and v < 3.0) or (direction == "down" and v > 3.0)):
            # Worst nutrient first within the same priority (fiber 1.4 before protein 2.5).
            cands.append((1 + 0.1 / (1 + abs(v - 3.0)), f"meal.nutrient:{key}", "nutrient_bottleneck"))
    days, _ = _effective_days_per_week(profile, snapshot)
    if days and (v := val("workout.sessions_per_week")) is not None and v < days - 0.5:
        cands.append((1, "workout.sessions_per_week", "below_profile_days"))
    part_vals = {bp: val(f"workout.body_part_sets:{bp}") for bp in BODY_PARTS}
    known = [v for v in part_vals.values() if v is not None]
    if known:
        avg = statistics.mean(known)
        for part in _focus_parts(profile):
            if part_vals.get(part) is not None and part_vals[part] < avg:
                cands.append((1, f"workout.body_part_sets:{part}", "focus_part_low"))
    if (v := val("workout.tired_session_pct")) is not None and v >= 30:
        cands.append((2, "workout.tired_session_pct", "fatigue"))
    if (v := val("feedback.coverage_pct")) is not None and v < 60:
        cands.append((2, "feedback.coverage_pct", "low_coverage"))

    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for _, mid, reason in sorted(cands, key=lambda c: c[0]):
        if mid in seen or mid in taken:
            continue
        seen.add(mid)
        spec = resolve_metric(mid)
        value = lookup_metric(metrics, mid)["value"]
        target = default_target(mid, value, profile, snapshot=snapshot)
        out.append({
            "metric": mid,
            "label": spec["label"],
            "unit": spec["unit"],
            "value": value,
            "reason": reason,
            "reason_text": _reason_text(reason),
            "target": target,
            "title": commitment_title(spec, target) if target else None,
        })
        if len(out) >= limit:
            break
    return out


# ─── default targets (docs/workbench.html#coach-picks) ──────────────────────

def _reason_text(reason: str | None) -> str:
    return i18n.label("reason", reason) if reason in i18n.LABELS["reason"] else i18n.tr("reason.default")


def _half(v: float) -> float:
    return round(v * 2) / 2


def default_target(
    metric_id: str, value: Any, profile: dict[str, Any] | None = None, *, snapshot: dict[str, Any] | None = None
) -> dict[str, Any] | None:
    """A target one month can reach from `value` ("한 달에 닿을 만한 거리"). None: no sensible default
    (weight, 1-line daily log), so the metric can't be adopted with one click."""
    v = _num(value)
    spec = resolve_metric(metric_id)
    if v is None or spec is None:
        return None
    family = metric_id.partition(":")[0]
    if metric_id in ("meal.late_night_per_week", "meal.snack_per_week") or family == "meal.trigger_per_week":
        if v <= 0:
            return None
        return {"op": "<=", "value": max(0.0, min(_half(v / 2), _half(v - 1)))}
    if family == "meal.nutrient":
        if spec["direction"] == "up":
            return {"op": ">=", "value": round(min(v + 0.5, max(3.0, v)), 1)} if v < 3.0 else {"op": ">=", "value": round(v, 1)}
        return {"op": "<=", "value": round(max(v - 0.5, 3.0), 1)} if v > 3.0 else {"op": "<=", "value": round(v, 1)}
    if metric_id == "meal.avg_score":
        return {"op": ">=", "value": round(min(v + 0.3, 4.0), 1)}
    if metric_id == "meal.weekend_score_gap":
        return {"op": "<=", "value": round(max(v / 2, 0.1), 2)} if v > 0.1 else None
    if metric_id == "workout.sessions_per_week":
        days, _ = _effective_days_per_week(profile, snapshot)
        return {"op": ">=", "value": float(days) if days and days > v else float(int(v) + 1)}
    if family == "workout.body_part_sets":
        return {"op": ">=", "value": float(round(max(v * 2, v + 4)))}
    if family == "workout.exercise_1rm":
        return {"op": ">=", "value": _half(v * 1.05)}
    if metric_id == "workout.tired_session_pct":
        return {"op": "<=", "value": float(max(round(v - 15), 10))} if v > 10 else None
    if metric_id == "workout.rest_over_180_pct":
        return {"op": "<=", "value": float(max(round(v / 2), 5))} if v > 5 else None
    if metric_id == "feedback.coverage_pct":
        return {"op": ">=", "value": float(min(5 * round((v + 25) / 5), 80))} if v < 80 else None
    if metric_id == "activity.avg_steps":
        return {"op": ">=", "value": float(round(v + 1000, -2))}
    return None


def _title_unit(unit: str) -> str:
    return i18n.label("title_unit", unit) if unit in i18n.LABELS["title_unit"] else unit


def commitment_title(spec: dict[str, Any], target: dict[str, Any]) -> str:
    """"주당 야식 횟수 2회 이하" / "Late-night snacks per week: at most 2"."""
    v = target["value"]
    num = f"{int(v):,}" if float(v).is_integer() else f"{v:g}"
    word = i18n.label("target_op", target["op"]) if target["op"] in i18n.LABELS["target_op"] else ""
    return i18n.tr("commitment.title", label=spec["label"], num=num, unit=_title_unit(spec["unit"]), word=word).strip()


def adopt_suggestion(
    doc: dict[str, Any],
    metric_id: str,
    snapshots: dict[str, dict[str, Any]],
    profile: dict[str, Any] | None = None,
    *,
    source_month: str | None = None,
    reason: str | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """One-click "약속으로 담기": the metric's default target and title, saved as active for next month."""
    source_month = source_month or (max(snapshots) if snapshots else None)
    spec = resolve_metric(metric_id)
    if spec is None:
        return [], [{"index": 0, "error": i18n.tr("err.unknown_metric", metric=repr(metric_id))}]
    entry = lookup_metric((snapshots.get(source_month) or {}).get("metrics") or {}, spec["id"]) if source_month else None
    value = _num((entry or {}).get("value"))
    target = default_target(spec["id"], value, profile, snapshot=snapshots.get(source_month) if source_month else None)
    if target is None:
        return [], [{"index": 0, "error": i18n.tr("err.no_default_target")}]
    why = i18n.tr("commitment.why", month=i18n.month_name(source_month), value=f"{value:g}", unit=_title_unit(spec["unit"]))
    if reason:
        why += f" · {i18n.label('reason', reason) if reason in i18n.LABELS['reason'] else reason}"
    item = {"title": commitment_title(spec, target), "why": why, "metric": spec["id"], "target": target, "persona": "overview"}
    return add_commitments(doc, [item], snapshots, source_month=source_month, status="active")


def adopt_from_cli(
    history_dir: Path,
    metric_id: str,
    profile: dict[str, Any] | None = None,
    *,
    source_month: str | None = None,
    reason: str | None = None,
) -> dict[str, Any]:
    snapshots, warnings = load_snapshots(history_dir)
    doc = load_commitments(history_dir)
    if source_month is not None and source_month not in snapshots:
        return {"added": [], "errors": [{"index": 0, "error": i18n.tr("err.no_month_record", month=source_month)}], "warnings": warnings}
    added, errors = adopt_suggestion(doc, metric_id, snapshots, profile, source_month=source_month, reason=reason)
    if added:
        atomic_write_json(history_dir / "commitments.json", doc)
    return {"added": [_public(i) for i in added], "errors": errors, "warnings": warnings, "history_dir": str(history_dir)}


# ─── the review ──────────────────────────────────────────────────────────────


def _public(item: dict[str, Any]) -> dict[str, Any]:
    return {k: item.get(k) for k in (
        "id", "status", "kind", "persona", "title", "why", "metric", "metric_label", "unit",
        "baseline", "target", "sourceMonth", "targetMonth", "carriedFrom", "insightId",
        "createdAt", "acceptedAt", "edits", "result",
    )}


def build_monthly_review(
    snapshot: dict[str, Any],
    snapshots: dict[str, dict[str, Any]],
    doc: dict[str, Any] | None,
    profile: dict[str, Any] | None,
    *,
    evaluated_at: str | None = None,
) -> dict[str, Any]:
    """The `monthly_review` block. Grades `doc` in place (the caller decides whether to persist it).

    `snapshots` may or may not include the current month; the given `snapshot` is used for it.
    `doc` None means commitments couldn't be read: grading is skipped.
    """
    month = snapshot["month"]
    all_snaps = {**snapshots, month: snapshot}
    months = sorted(all_snaps)
    earlier = [m for m in months if m < month]

    graded = grade_month(doc, snapshot, evaluated_at) if doc is not None else []
    items = (doc or {}).get("items") or []
    upcoming = [i for i in items if (i.get("targetMonth") or "") > month and i.get("status") == "active"]
    proposed = [i for i in items if (i.get("targetMonth") or "") > month and i.get("status") == "proposed"]
    summary = {g: 0 for g in GRADES}
    for i in graded:
        summary[(i.get("result") or {}).get("grade", "insufficient_data")] += 1

    metrics = snapshot.get("metrics") or {}
    trend_ids = ["weight.ma7_kg", "workout.sessions_per_week", "meal.avg_score", "meal.late_night_per_week"]
    rep = _representative_exercise(metrics, _focus_parts(profile))
    if rep:
        trend_ids.append(rep)
    for i in graded + upcoming:
        if i.get("metric") and i["metric"] not in trend_ids:
            trend_ids.append(i["metric"])

    taken = {i.get("metric") for i in upcoming + proposed}
    taken |= {i.get("metric") for i in graded if i.get("status") == "achieved"}

    return {
        "schema": REVIEW_SCHEMA,
        "month": month,
        "complete": bool(snapshot.get("complete")),
        "through": (snapshot.get("period") or {}).get("end"),
        "period_estimated": bool(snapshot.get("period_estimated")),
        "previous_month": earlier[-1] if earlier else None,
        "history_months": months,
        "is_first_month": not earlier,
        "commitments": {
            "graded": [_public(i) for i in graded],
            "summary": summary,
            "upcoming": [_public(i) for i in upcoming],
            "proposed": [_public(i) for i in proposed],
            "available": doc is not None,
        },
        "trends": build_trends(all_snaps, month, trend_ids),
        "pace": compute_pace(all_snaps, month, profile),
        "suggested_metrics": suggest_metrics(snapshot, profile, taken),
    }


def run_history(
    analysis: dict[str, Any],
    history_dir: Path,
    profile: dict[str, Any] | None = None,
    *,
    write: bool = True,
    force: bool = False,
) -> dict[str, Any]:
    """Builds the snapshot, writes history files when allowed, and returns the `monthly_review` block.

    The snapshot is not written over a stored one that covers more days unless `force` (the stored month
    stays the reference); commitments are then graded only for display, not saved.
    """
    snapshot = build_monthly_snapshot(analysis, profile)
    if snapshot is None:
        return {"schema": REVIEW_SCHEMA, "error": "period_unknown", "history_write": "skipped"}
    snapshots, warnings = load_snapshots(history_dir)
    try:
        doc: dict[str, Any] | None = load_commitments(history_dir)
    except HistoryError as err:
        doc = None
        warnings.append(f"commitments_unreadable:{err}")

    stored = snapshots.get(snapshot["month"])
    if not write:
        status = "disabled"
    elif stored and not force and (stored.get("period") or {}).get("days", 0) > snapshot["period"]["days"]:
        status = "skipped_shorter"
    else:
        status = "written"

    review = build_monthly_review(snapshot, snapshots, doc, profile)
    if status == "written":
        try:
            atomic_write_json(history_dir / f"{snapshot['month']}.json", snapshot)
            if doc is not None and review["commitments"]["graded"]:
                atomic_write_json(history_dir / "commitments.json", doc)
        except OSError as err:
            status = "failed"
            warnings.append(f"history_write_failed:{err}")
    review["history_write"] = status
    review["history_dir"] = str(history_dir)
    review["warnings"] = warnings
    return review


def commit_from_cli(
    history_dir: Path,
    payload: Any,
    *,
    source_month: str | None = None,
    target_month: str | None = None,
    status: str = "active",
) -> dict[str, Any]:
    """`--commit`: validate, add and save. Payload is one commitment object or a list of them."""
    items = payload if isinstance(payload, list) else [payload]
    snapshots, warnings = load_snapshots(history_dir)
    doc = load_commitments(history_dir)
    added, errors = add_commitments(doc, items, snapshots, source_month=source_month, target_month=target_month, status=status)
    if added:
        atomic_write_json(history_dir / "commitments.json", doc)
    return {"added": [_public(i) for i in added], "errors": errors, "warnings": warnings, "history_dir": str(history_dir)}


# ─── read-only review, updates, report (MCP server) ─────────────────────────


def review_for_month(history_dir: Path, month: str, profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """The `monthly_review` of a stored month, from history files only (no CSV, nothing written)."""
    if not MONTH_RE.match(month or ""):
        return {"schema": REVIEW_SCHEMA, "error": "invalid_month", "month": month}
    snapshots, warnings = load_snapshots(history_dir)
    snapshot = snapshots.get(month)
    if snapshot is None:
        return {"schema": REVIEW_SCHEMA, "error": "no_snapshot", "month": month, "history_months": sorted(snapshots), "warnings": warnings}
    try:
        doc: dict[str, Any] | None = load_commitments(history_dir)
    except HistoryError as err:
        doc = None
        warnings.append(f"commitments_unreadable:{err}")
    review = build_monthly_review(snapshot, snapshots, doc, profile)
    review["history_write"] = "disabled"
    review["history_dir"] = str(history_dir)
    review["warnings"] = warnings
    review["is_latest_month"] = month == max(snapshots)
    return review


UPDATE_ACTIONS = ("accept", "drop", "edit_target")


def update_commitment(doc: dict[str, Any], commitment_id: Any, action: Any, target: Any = None, now: str | None = None) -> dict[str, Any]:
    """accept (proposed → active, capped), drop (proposed/active → dropped), edit_target (proposed/active).

    Changes `doc` in place and returns the item; raises ValueError with a user-facing message otherwise.
    """
    now = now or _now_iso()
    item = next((i for i in doc.get("items") or [] if i.get("id") == commitment_id), None)
    if item is None:
        raise ValueError(i18n.tr("err.commitment_not_found", id=repr(commitment_id)))
    if action not in UPDATE_ACTIONS:
        raise ValueError(i18n.tr("err.action", actions=", ".join(UPDATE_ACTIONS)))
    status = item.get("status")
    if action == "accept":
        if status != "proposed":
            raise ValueError(i18n.tr("err.accept_proposed_only"))
        month = item.get("targetMonth")
        active = sum(1 for i in doc["items"] if i.get("targetMonth") == month and i.get("status") == "active")
        if active >= MAX_ACTIVE_PER_MONTH:
            raise ValueError(i18n.tr("err.max_active", month=month, max=MAX_ACTIVE_PER_MONTH))
        item["status"], item["acceptedAt"] = "active", now
    elif action == "drop":
        if status not in ("proposed", "active"):
            raise ValueError(i18n.tr("err.drop_graded"))
        item["status"], item["droppedAt"] = "dropped", now
    else:
        if status not in ("proposed", "active"):
            raise ValueError(i18n.tr("err.edit_graded"))
        new_target, err = _validate_target(target)
        if err:
            raise ValueError(err)
        item.setdefault("edits", []).append({"at": now, "from": item.get("target"), "to": new_target})
        item["target"] = new_target
    return item


def update_from_cli(history_dir: Path, payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError(i18n.tr("err.update_payload"))
    doc = load_commitments(history_dir)
    item = update_commitment(doc, payload.get("id"), payload.get("action"), payload.get("target"))
    atomic_write_json(history_dir / "commitments.json", doc)
    return {"updated": _public(item), "history_dir": str(history_dir)}


def history_report(history_dir: Path, months: int = TREND_MONTHS, metric_ids: list[str] | None = None) -> dict[str, Any]:
    """Multi-month series and past commitments, for questions like "지난 3달 어깨 1RM 어땠어?"."""
    snapshots, warnings = load_snapshots(history_dir)
    try:
        items = load_commitments(history_dir)["items"]
    except HistoryError as err:
        items = []
        warnings.append(f"commitments_unreadable:{err}")
    if not snapshots:
        return {"months": [], "metrics": {}, "available_metrics": [], "commitments": [_public(i) for i in items], "warnings": warnings}
    months = max(1, min(int(months), 24))
    latest = max(snapshots)
    window = sorted(snapshots)[-months:]
    in_window = {m: snapshots[m] for m in window}
    available = sorted({k for m in window for k in (snapshots[m].get("metrics") or {})})
    if metric_ids:
        unknown = [m for m in metric_ids if resolve_metric(m) is None]
        if unknown:
            warnings.append("unknown_metrics:" + ",".join(unknown))
        wanted = [m for m in metric_ids if resolve_metric(m) is not None]
    else:
        wanted = ["weight.ma7_kg", "workout.sessions_per_week", "meal.avg_score", "meal.late_night_per_week", "feedback.coverage_pct"]
    trends = build_trends(in_window, latest, wanted)
    for t in trends.values():
        if len(t["series"]) > 0 and t["series"][-1]["month"] != latest:
            t["change"] = None
    items_sorted = sorted(items, key=lambda i: (i.get("targetMonth") or "", i.get("createdAt") or ""), reverse=True)
    return {
        "months": window,
        "complete": {m: bool(snapshots[m].get("complete")) for m in window},
        "metrics": trends,
        "available_metrics": available,
        "commitments": [_public(i) for i in items_sorted if (i.get("targetMonth") or "") >= window[0]][:30],
        "warnings": warnings,
    }
