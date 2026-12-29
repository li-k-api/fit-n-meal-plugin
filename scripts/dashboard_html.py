"""Standalone offline HTML dashboard renderer for Fit&Meal analysis results."""

from __future__ import annotations

import base64
import html
import sys
from pathlib import Path
from typing import Any

try:  # imported as a package (tests, `python -m`)
    from scripts import i18n
except ModuleNotFoundError:  # run as a script; also when -I/-P left scripts/ off sys.path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import i18n  # type: ignore[no-redef]


def _load_logo_data_uri() -> str | None:
    logo_path = Path(__file__).resolve().parent.parent / "mcp-app" / "src" / "assets" / "logo-mark.png"
    if not logo_path.is_file():
        return None
    encoded = base64.b64encode(logo_path.read_bytes()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _svg_weight_chart(series: list[dict[str, Any]]) -> str:
    if len(series) < 2:
        return f"<p class='muted'>{html.escape(i18n.tr('html.weight_short'))}</p>"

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
            f"<title>{html.escape(i18n.tr('html.weight_dot', date=p['date'], kg=p['weight_kg'], ma=p['ma7_kg']))}</title></circle>"
        )

    x_labels = [
        f"<text x='{x_pos(0):.1f}' y='{h - 8}' font-size='11' fill='var(--muted)' font-family='var(--mono)'>{series[0]['date'][5:]}</text>",
        f"<text x='{x_pos(len(series) - 1):.1f}' y='{h - 8}' text-anchor='end' font-size='11' fill='var(--muted)' font-family='var(--mono)'>{series[-1]['date'][5:]}</text>",
    ]

    return (
        f"<svg viewBox='0 0 {w} {h}' class='chart-svg' role='img' aria-label='{html.escape(i18n.tr('html.weight_chart_aria'))}'>"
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


def _fmt_dday(days: int) -> str:
    if days > 0:
        return f"D-{days}"
    if days == 0:
        return "D-Day"
    return f"D+{abs(days)}"


def _render_goals_card(goals: dict[str, Any] | None) -> str:
    if not goals or not goals.get("count"):
        return ""
    esc = html.escape
    t = i18n.tr
    items: list[str] = []

    def _bar(pct: float | None, good: bool) -> str:
        if pct is None:
            return ""
        w = max(0.0, min(100.0, float(pct)))
        cls = "bar-fill is-positive" if good else "bar-fill"
        return f"<div class='bar-track'><div class='{cls}' style='width:{w:.1f}%'></div></div>"

    gw = goals.get("weight")
    if gw and (gw.get("target_kg") is not None or gw.get("start_kg") is not None):
        status = gw.get("status") or ""
        pill_cls = "status-pill is-good" if status == "achieved" else ("status-pill" if status == "missed" else "status-pill is-neutral")
        pill = f"<span class='{pill_cls}'>{esc(i18n.label('goal_status', status))}</span>" if status else ""
        start = f"{gw['start_kg']:.1f} → " if gw.get("start_kg") is not None else ""
        cur = f"{gw['current_kg']:.1f}" if gw.get("current_kg") is not None else "-"
        tgt = f"{gw['target_kg']:.1f}" if gw.get("target_kg") is not None else "-"
        pct = gw.get("progress_pct")
        pct_str = f" ({pct:.0f}%)" if pct is not None else ""
        sub = ""
        rem = gw.get("remaining_kg")
        if rem is not None and gw.get("target_date") and gw.get("days_remaining") is not None:
            sub = t("html.goals_weight_sub_date", rem=f"{rem:+.1f}", date=gw["target_date"], dday=_fmt_dday(int(gw["days_remaining"])))
        elif rem is not None:
            sub = t("html.goals_weight_sub_rem", rem=f"{rem:+.1f}")
        items.append(
            f"<div class='goal-item'>"
            f"<div class='goal-head'><span>{esc(i18n.label('goal_metric', 'target_weight'))}</span>{pill}</div>"
            f"<div class='goal-val num'>{esc(f'{start}{cur} / {tgt}kg{pct_str}')}</div>"
            f"{_bar(pct, status == 'achieved')}"
            + (f"<div class='goal-sub num'>{esc(sub)}</div>" if sub else "")
            + "</div>"
        )

    gwo = goals.get("workout") or {}
    for key, def_unit, is_int in (
        ("weekly_sessions", "per_week", False),
        ("weekly_duration_min", "min_per_week", False),
        ("weekly_volume_kg", "kg_per_week", True),
    ):
        g = gwo.get(key)
        if not g:
            continue
        met = bool(g.get("met"))
        pill_cls = "status-pill is-good" if met else "status-pill is-neutral"
        pill = f"<span class='{pill_cls}'>{esc(t('html.goals_met' if met else 'html.goals_in_progress'))}</span>"
        unit = i18n.label("unit", g.get("unit") or def_unit)
        def _fv(v: Any) -> str:
            if v is None:
                return "-"
            return f"{int(round(float(v))):,}" if is_int else f"{float(v):.1f}"
        pct = g.get("progress_pct")
        pct_str = f" ({pct:.0f}%)" if pct is not None else ""
        actual_txt = _fv(g.get("actual_per_week"))
        target_txt = _fv(g.get("target"))
        val_txt = f"{actual_txt} / {target_txt}{unit}{pct_str}"
        items.append(
            f"<div class='goal-item'>"
            f"<div class='goal-head'><span>{esc(i18n.label('goal_metric', key))}</span>{pill}</div>"
            f"<div class='goal-val num'>{esc(val_txt)}</div>"
            f"{_bar(pct, met)}"
            f"</div>"
        )

    gm = (goals.get("meal") or {}).get("daily_meals")
    if gm:
        met = bool(gm.get("met"))
        pill_cls = "status-pill is-good" if met else "status-pill is-neutral"
        pill = f"<span class='{pill_cls}'>{esc(t('html.goals_met' if met else 'html.goals_in_progress'))}</span>"
        pct = gm.get("progress_pct")
        val = t(
            "html.goals_meal_val",
            main=f"{gm['actual_main_meals_per_day']:.1f}" if gm.get("actual_main_meals_per_day") is not None else "-",
            target=f"{float(gm['target']):g}",
            pct=f"{pct:.0f}" if pct is not None else "-",
        )
        sub = t(
            "html.goals_meal_sub",
            hit=gm.get("days_meeting_target") or 0,
            days=gm.get("meal_days") or 0,
            rate=f"{gm['target_hit_rate_pct']:.0f}" if gm.get("target_hit_rate_pct") is not None else "0",
            all=f"{gm['actual_avg_per_day']:.1f}" if gm.get("actual_avg_per_day") is not None else "-",
        )
        items.append(
            f"<div class='goal-item'>"
            f"<div class='goal-head'><span>{esc(i18n.label('goal_metric', 'daily_meals'))}</span>{pill}</div>"
            f"<div class='goal-val num'>{esc(val)}</div>"
            f"{_bar(pct, met)}"
            f"<div class='goal-sub num'>{esc(sub)}</div>"
            f"</div>"
        )

    streaks = goals.get("streaks") or {}
    streak_pills: list[str] = []
    best_lbl = i18n.label("goal_status", "all_time_best")
    if streaks.get("best_meal_days") is not None:
        streak_pills.append(
            f"<span class='status-pill is-neutral num'>{esc(i18n.label('goal_metric', 'best_meal_streak'))} "
            f"{esc(str(streaks['best_meal_days']) + i18n.label('unit', 'days'))} · {esc(best_lbl)}</span>"
        )
    if streaks.get("best_workout_weeks") is not None:
        streak_pills.append(
            f"<span class='status-pill is-neutral num'>{esc(i18n.label('goal_metric', 'best_workout_week_streak'))} "
            f"{esc(str(streaks['best_workout_weeks']) + i18n.label('unit', 'weeks'))} · {esc(best_lbl)}</span>"
        )

    streak_html = (
        f"<div class='streak-strip'><span class='muted'>{esc(t('html.goals_streaks'))}</span>{''.join(streak_pills)}</div>"
        if streak_pills
        else ""
    )
    grid_html = f"<div class='goals-grid'>{''.join(items)}</div>" if items else ""
    return f"<div class='card goals-card'><h2>{esc(t('html.goals_title'))}</h2>{grid_html}{streak_html}</div>"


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
        bp_val = i18n.tr("html.bp_row", sets=info["sets"], pct=info["set_share_pct"], vol=f"{int(info['volume_kg']):,}")
        bp_rows.append(
            f"<div class='bar-row'>"
            f"<span class='bar-label'>{html.escape(i18n.label('body_part', bp))}</span>"
            f"<div class='bar-track'><div class='bar-fill' style='width:{min(info['set_share_pct'] * 2.2, 100):.1f}%'></div></div>"
            f"<span class='bar-val num'>{html.escape(bp_val)}</span>"
            f"</div>"
        )

    low, high = i18n.tr("html.status_low"), i18n.tr("html.status_high")

    def _nut_status(key: str, *, good_high: bool, warn_below: float | None = None) -> str | None:
        val = nutrients.get(key)
        if val is None:
            return None
        if good_high:
            return low if warn_below is not None and val < warn_below else None
        return high if val >= 3.3 else None

    nut_defs = [
        ("protein", _nut_status("protein", good_high=True, warn_below=2.3)),
        ("fiber", _nut_status("fiber", good_high=True, warn_below=2.0)),
        ("refined_carb", _nut_status("refined_carb", good_high=False)),
        ("fat", _nut_status("fat", good_high=False)),
        ("sodium", _nut_status("sodium", good_high=False)),
    ]
    nut_rows = []
    for key, status in nut_defs:
        label = html.escape(i18n.label("nutrient", key))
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
        f"<li><strong>{html.escape(w.get('date', i18n.tr('html.all_dates')))}</strong>: {html.escape(w['detail'])}</li>"
        for w in hygiene["warnings"]
    ) or f"<li>{html.escape(i18n.tr('html.no_hygiene'))}</li>"

    fb_cards = []
    for item in timeline:
        if not item.get("feedback"):
            continue
        w_str = f"{item['weight']['weight_kg']}kg" if item.get("weight") else "-"
        wo_str = (
            i18n.tr(
                "html.fb_sets",
                parts=", ".join(i18n.label("body_part", bp) for bp in item["workout"]["body_parts"]),
                sets=item["workout"]["total_sets"],
            )
            if item.get("workout")
            else i18n.tr("html.rest_day")
        )
        m_info = item.get("meal") or {}
        tags_str = ", ".join(i18n.label("trigger", t) for t in m_info.get("trigger_tags") or []) or i18n.tr("html.no_tags")
        fb_cards.append(
            f"<div class='fb-item'>"
            f"<div class='fb-head'><span><strong>{html.escape(item['date'])}</strong></span>"
            f"<span class='muted num'>{html.escape(i18n.tr('html.fb_meta', w=w_str, wo=wo_str, tags=tags_str))}</span></div>"
            f"<div class='fb-body'>{html.escape(item['feedback']).replace(chr(10), '<br>')}</div>"
            f"</div>"
        )

    net_delta = weight.get("net_change_kg")
    delta_str = f"{net_delta:+.1f}kg" if net_delta is not None else "-"
    avg_dur = workout.get("avg_valid_duration_min")
    med_rest = workout.get("rest_analytics", {}).get("median_sec")
    t = i18n.tr
    esc = html.escape
    period = esc(meta.get("period", "-"))
    late_wk = f"<td>{esc(t('html.times', n=wk['late_night_count']))}</td>"
    late_we = f"<td>{esc(t('html.times', n=we['late_night_count']))}</td>"
    logo_uri = _load_logo_data_uri()
    logo_img = (
        f"<img src='{logo_uri}' alt='' width='28' height='28' class='brand-logo' aria-hidden='true'/>"
        if logo_uri
        else ""
    )

    return f"""<!DOCTYPE html>
<html lang="{t('html.lang')}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <title>{t('html.title')} ({esc(meta.get('period', ''))})</title>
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
      --state-positive: light-dark(#15803d, #4ade80);
      --state-positive-tint: light-dark(#ecfdf3, #112a1d);
      --state-positive-border: light-dark(#86efac, #1f5c3a);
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
    .bar-fill.is-positive {{ background:var(--state-positive); }}
    .bar-val {{ display:inline-flex; align-items:center; gap:6px; justify-content:flex-end; color:var(--muted); font-size:0.84rem; white-space:nowrap; }}
    .status-pill {{ padding:1px 6px; border-radius:999px; border:1px solid var(--state-attention-border); background:var(--state-attention-tint); color:var(--state-attention); font-size:0.72rem; font-weight:700; }}
    .status-pill.is-good {{ border-color:var(--state-positive-border); background:var(--state-positive-tint); color:var(--state-positive); }}
    .status-pill.is-neutral {{ border-color:var(--border); background:var(--subtle); color:var(--muted); }}
    .goals-card {{ margin-bottom:16px; }}
    .goals-grid {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:12px 18px; }}
    .goal-item {{ display:flex; flex-direction:column; gap:5px; }}
    .goal-head {{ display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:0.84rem; font-weight:600; color:var(--muted); }}
    .goal-val {{ font-size:0.94rem; font-weight:700; }}
    .goal-sub {{ font-size:0.78rem; color:var(--muted); }}
    .streak-strip {{ display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-top:12px; padding-top:10px; border-top:1px solid var(--border); }}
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
    <div class="page-head">{logo_img}<h1>{t('html.title')}</h1></div>
    <div class="muted">{t('html.meta', period=period, generated=esc(meta.get('generated_at', '-')), source=esc(analysis['source_file']))}</div>

    <div class="kpis">
      <div class="card"><div class="kpi-label"><span class="dot workout"></span>{esc(t('html.kpi_sessions'))}</div><div class="kpi-val num">{esc(t('html.kpi_sessions_val', n=workout['total_clean_sessions'], sets=workout['total_sets']))}</div><div class="muted num">{esc(t('html.kpi_sessions_sub', dur=avg_dur or '-', rest=med_rest or '-'))}</div></div>
      <div class="card"><div class="kpi-label"><span class="dot diet"></span>{esc(t('html.kpi_meal'))}</div><div class="kpi-val num">{overall_meal.get('avg_score', '-')} / 5.0</div><div class="muted num">{esc(t('html.kpi_meal_sub', n=overall_meal['meal_count'], late=overall_meal['late_night_count']))}</div></div>
      <div class="card"><div class="kpi-label"><span class="dot weight"></span>{esc(t('html.kpi_weight'))}</div><div class="kpi-val num">{weight.get('latest_kg', '-')} kg <span class="muted">({delta_str})</span></div><div class="muted num">{esc(t('html.kpi_weight_sub', ma=weight.get('latest_ma7_kg', '-'), lo=weight.get('min_kg', '-'), hi=weight.get('max_kg', '-')))}</div></div>
    </div>

    {_render_goals_card(analysis.get('goals'))}

    <div class="card warn-box">
      <h2>{esc(t('html.hygiene'))}</h2>
      <ul style="margin:0;padding-left:18px;">{hygiene_items}</ul>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <h2>{esc(t('html.weight_chart'))}</h2>
      {_svg_weight_chart(weight.get('series', []))}
    </div>

    <div class="grid-2">
      <div class="card">
        <h2>{esc(t('html.bp_volume'))}</h2>
        {''.join(bp_rows)}
      </div>
      <div class="card">
        <h2>{esc(t('html.nutrients'))}</h2>
        {''.join(nut_rows)}
      </div>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <h2>{esc(t('html.weekday_weekend'))}</h2>
      <table>
        <thead><tr><th>{esc(t('html.th_group'))}</th><th>{esc(t('html.th_meals'))}</th><th>{esc(t('html.th_score'))}</th><th>{esc(i18n.label('nutrient', 'protein'))}</th><th>{esc(i18n.label('nutrient', 'fiber'))}</th><th>{esc(i18n.label('nutrient', 'refined_carb'))}</th><th>{esc(i18n.label('nutrient', 'sodium'))}</th><th>{esc(t('html.th_late'))}</th></tr></thead>
        <tbody class="num">
          <tr><td>{esc(i18n.label('weekday_weekend', 'weekday'))}</td><td>{wk['meal_count']}</td><td>{wk['avg_score']}</td><td>{wk['nutrients']['protein']}</td><td>{wk['nutrients']['fiber']}</td><td>{wk['nutrients']['refined_carb']}</td><td>{wk['nutrients']['sodium']}</td>{late_wk}</tr>
          <tr><td>{esc(i18n.label('weekday_weekend', 'weekend'))}</td><td>{we['meal_count']}</td><td>{we['avg_score']}</td><td>{we['nutrients']['protein']}</td><td>{we['nutrients']['fiber']}</td><td>{we['nutrients']['refined_carb']}</td><td>{we['nutrients']['sodium']}</td>{late_we}</tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>{esc(t('html.feedback'))}</h2>
      {''.join(fb_cards) or f'<p class="muted">{esc(t("html.no_feedback"))}</p>'}
    </div>
  </div>
</body>
</html>
"""
