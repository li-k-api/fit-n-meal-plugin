/**
 * 한눈에 보기 (docs/workbench.html#glance): six cards that fit one screen.
 * One-line verdict → weight / workout / diet tiles → the habit that moved weight most (only when the
 * comparison is solid) → commitments → coach picks → a small data line.
 * Every card names its matching 자세히 section (`data-detail-jump="<tab>#<section id>"`).
 */
import { codeLabel, intlLocale, josa, tr, unitText } from "./i18n";
import { evaluateAllNutrients, rankNutrientBottlenecks, type NutrientEvaluation } from "./nutrients";
import { effectiveTargetWeight, effectiveWeeklySessions, fmtWeightRange, goalPrompt, isWeightTargetMet } from "./profileGoals";
import { monthLabel, type MonthlyReview } from "./monthlyReview";
import { esc, nextMonth, periodRange } from "./utils";

type Json = Record<string, any>;

export interface GlanceInput {
  analysis: Json;
  review: MonthlyReview | null | undefined;
  profile: Json | undefined;
  period: string | undefined;
  /** Metric whose "약속으로 담기" call is in flight (its button is disabled). */
  adoptBusy?: string | null;
  /** AI briefing lines; each one that is present replaces the rule line (numbers and charts stay rule-based). */
  ai?: { headline?: string; weight?: string; workout?: string; diet?: string } | null;
}

/** An AI line usable on a card: non-empty, and cut at 80 characters so a long answer can't break the layout. */
function aiLine(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = v.trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

interface ImpactHabit {
  key: string;
  readonly label: string;
  readonly withText: string;
  readonly withoutText: string;
}

function impactHabit(key: string, label: [string, string], withText: [string, string], withoutText: [string, string]): ImpactHabit {
  return {
    key,
    get label() {
      return tr(...label);
    },
    get withText() {
      return tr(...withText);
    },
    get withoutText() {
      return tr(...withoutText);
    },
  };
}

/** Diet habits that can move next-morning weight, in the order ties are broken. */
const IMPACT_HABITS: ImpactHabit[] = [
  impactHabit("late_night", ["야식", "Late-night snacks"], ["야식 먹은 다음 날", "Day after a late-night snack"], ["안 먹은 다음 날", "Day after none"]),
  impactHabit("high_sodium", ["짠 식사", "Salty meals"], ["짜게 먹은 다음 날", "Day after salty meals"], ["아닌 다음 날", "Other days after"]),
  impactHabit("high_refined_carb", ["정제탄수", "Refined carbs"], ["정제탄수 많은 다음 날", "Day after lots of refined carbs"], ["아닌 다음 날", "Other days after"]),
];
const IMPACT_MIN_DAYS = 5;
const IMPACT_MIN_GAP_KG = 0.1;

const MAX_ACTIVE_PER_MONTH = 3;

function n(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function fmt(v: number | null, digits = 1): string {
  return v == null ? "-" : String(Number(v.toFixed(digits)));
}

function signed(v: number, digits = 1, unit = ""): string {
  const s = fmt(v, digits);
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${s.replace("-", "")}${unit}`;
}

function more(target: string, label = tr("자세히", "Details")): string {
  return `<button type="button" class="link-btn gl-more" data-detail-jump="${esc(target)}">${label} →</button>`;
}

function badge(text: string, tone: "good" | "warn" | "neutral"): string {
  const cls = tone === "good" ? "is-good" : tone === "warn" ? "is-warn" : "";
  return `<span class="mini-pill ${cls}">${esc(text)}</span>`;
}

/* ─── mini charts ─────────────────────────────────────────────── */

/**
 * Weight tile chart: the 7-day average as a line with a soft area under it, each day's weight as a faint dot,
 * an end marker, and the start/end dates. A target range within 1kg of the data widens the scale and shows as
 * a band; a farther one becomes an edge label ("목표 71–72kg ↑") so the line doesn't flatten.
 */
function weightMini(series: Json[], range: [number, number] | null): string {
  const rows = series
    .map((p) => ({ date: String(p.date ?? ""), day: Date.parse(String(p.date ?? "")), raw: n(p.weight_kg), avg: n(p.ma7_kg) ?? n(p.weight_kg) }))
    .filter((r): r is { date: string; day: number; raw: number | null; avg: number } => r.avg != null && Number.isFinite(r.day));
  if (rows.length < 2) return "";
  const values = rows.flatMap((r) => (r.raw != null ? [r.raw, r.avg] : [r.avg]));
  let lo = Math.min(...values) - 0.3;
  let hi = Math.max(...values) + 0.3;
  let edge: "above" | "below" | null = null;
  if (range) {
    if (range[0] <= hi + 1 && range[1] >= lo - 1) {
      lo = Math.min(lo, range[0] - 0.2);
      hi = Math.max(hi, range[1] + 0.2);
    } else {
      edge = range[0] > hi ? "above" : "below";
    }
  }
  if (hi - lo < 1.5) {
    const mid = (hi + lo) / 2;
    lo = mid - 0.75;
    hi = mid + 0.75;
  }
  const H = 60;
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 8);
  const d0 = rows[0].day;
  const span = Math.max(rows[rows.length - 1].day - d0, 1);
  const x = (day: number) => ((day - d0) / span) * 100;
  const pts = rows.map((r) => `${x(r.day).toFixed(2)},${y(r.avg).toFixed(2)}`);
  const area = `M${pts[0]} L${pts.slice(1).join(" L")} L100,${H} L0,${H} Z`;
  const dot = (cx: number, cy: number, cls: string) =>
    `<line class="${cls}" x1="${cx.toFixed(2)}" y1="${cy.toFixed(2)}" x2="${cx.toFixed(2)}" y2="${cy.toFixed(2)}" vector-effect="non-scaling-stroke" />`;
  const raws = rows.filter((r) => r.raw != null).map((r) => dot(x(r.day), y(r.raw as number), "gl-wraw")).join("");
  const last = rows[rows.length - 1];
  let band = "";
  let bandLabel = "";
  const rangeText = range ? fmtWeightRange(range) : "";
  if (range && !edge) {
    const top = y(range[1]);
    const bottom = y(range[0]);
    band = range[0] === range[1]
      ? `<line class="gl-band-edge" x1="0" x2="100" y1="${top.toFixed(2)}" y2="${top.toFixed(2)}" vector-effect="non-scaling-stroke" />`
      : `<rect class="gl-band" x="0" y="${top.toFixed(2)}" width="100" height="${(bottom - top).toFixed(2)}" /><line class="gl-band-edge" x1="0" x2="100" y1="${top.toFixed(2)}" y2="${top.toFixed(2)}" vector-effect="non-scaling-stroke" /><line class="gl-band-edge" x1="0" x2="100" y1="${bottom.toFixed(2)}" y2="${bottom.toFixed(2)}" vector-effect="non-scaling-stroke" />`;
    bandLabel = `<span class="gl-wtarget" style="top:${((top / H) * 100).toFixed(1)}%">${tr("목표", "Goal")} ${rangeText}</span>`;
  }
  const edgeLabel =
    range && edge
      ? `<span class="gl-wedge">${tr("목표", "Goal")} ${rangeText} ${edge === "above" ? tr("↑ 위쪽", "↑ above") : tr("↓ 아래쪽", "↓ below")}</span>`
      : "";
  const md = (iso: string) => {
    const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso);
    return m ? `${Number(m[1])}/${Number(m[2])}` : iso;
  };
  const label = tr(
    `7일 평균 체중 ${md(rows[0].date)} ${fmt(rows[0].avg)}kg에서 ${md(last.date)} ${fmt(last.avg)}kg${range ? `, 목표 ${rangeText}` : ""}`,
    `7-day average weight from ${fmt(rows[0].avg)} kg on ${md(rows[0].date)} to ${fmt(last.avg)} kg on ${md(last.date)}${range ? `, goal ${rangeText}` : ""}`,
  );
  return `
    <div class="gl-wchart" role="img" aria-label="${esc(label)}">
      <svg class="gl-wsvg" viewBox="0 0 100 ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="gl-warea-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="currentColor" stop-opacity="0.24" />
            <stop offset="1" stop-color="currentColor" stop-opacity="0" />
          </linearGradient>
        </defs>
        ${band}
        <path class="gl-warea" d="${area}" fill="url(#gl-warea-fill)" />
        ${raws}
        <polyline class="gl-wline" points="${pts.join(" ")}" fill="none" vector-effect="non-scaling-stroke" />
        ${dot(x(last.day), y(last.avg), "gl-wend-ring")}${dot(x(last.day), y(last.avg), "gl-wend")}
      </svg>
      ${bandLabel}
      <div class="gl-waxis num" aria-hidden="true"><span>${esc(md(rows[0].date))}</span>${edgeLabel}<span>${esc(md(last.date))}</span></div>
    </div>`;
}

function weeklyBars(sessionDates: string[], range: { start: Date; days: number }, target: number | null): string {
  const weeks = Math.ceil(range.days / 7);
  if (weeks < 1) return "";
  const counts = new Array(weeks).fill(0);
  for (const d of sessionDates) {
    const t = new Date(`${d}T00:00:00Z`).getTime();
    const idx = Math.floor((t - range.start.getTime()) / (7 * 86400000));
    if (idx >= 0 && idx < weeks) counts[idx] += 1;
  }
  const lastDays = range.days - (weeks - 1) * 7;
  const max = Math.max(...counts, target ?? 0, 1);
  const slot = 100 / weeks;
  const bw = Math.min(slot * 0.62, 16);
  const bars = counts
    .map((c, i) => {
      const h = (c / max) * 28;
      const partial = i === weeks - 1 && lastDays < 7;
      return `<rect class="gl-bar${partial ? " is-partial" : ""}" x="${(i * slot + (slot - bw) / 2).toFixed(1)}" y="${(32 - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, c ? 1.5 : 0).toFixed(1)}" rx="1.5" />`;
    })
    .join("");
  const goal = target ? `<line class="gl-goal" x1="0" x2="100" y1="${(32 - (target / max) * 28).toFixed(1)}" y2="${(32 - (target / max) * 28).toFixed(1)}" vector-effect="non-scaling-stroke" />` : "";
  const label = counts.map((c, i) => tr(`${i + 1}주차 ${c}회`, `Week ${i + 1}: ${c}`)).join(", ");
  return `<svg class="gl-mini" viewBox="0 0 100 34" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">${bars}${goal}</svg>`;
}

/**
 * Each nutrient on its 1–5 scale: the good side of `spec.ref` is shaded (above ref for protein/fiber,
 * below ref for refined carbs/fat/sodium), a tick marks `spec.ref`, and a dot marks this month.
 * The status badge uses the unified evaluation from nutrients.ts.
 */
function nutrientBars(items: NutrientEvaluation[]): string {
  const pos = (v: number) => ((Math.max(1, Math.min(5, v)) - 1) / 4) * 100;
  return `<div class="gl-nbars">${items
    .map((ev) => {
      const refPct = pos(ev.spec.ref).toFixed(1);
      const zone = ev.spec.goodHigh ? `left:${refPct}%;right:0` : `left:0;right:${(100 - Number(refPct)).toFixed(1)}%`;
      const toneCls = ev.tone === "warn" ? " is-warn" : ev.tone === "good" ? " is-good" : " is-fair";
      return `
      <div class="gl-nbar">
        <span class="gl-nbar-label">${esc(ev.spec.label)}</span>
        <span class="gl-nscale" aria-hidden="true">
          <span class="gl-nscale-zone" style="${zone}"></span>
          <span class="gl-nscale-mid" style="left:${refPct}%"></span>
          <span class="gl-nscale-dot${toneCls}" style="left:${pos(ev.value ?? 1).toFixed(1)}%"></span>
        </span>
        <span class="num gl-nbar-value">${fmt(ev.value)}</span>
        <span class="gl-nbar-state${toneCls}">${esc(ev.badge)}</span>
      </div>`;
    })
    .join("")}</div>`;
}

/* ─── cards ───────────────────────────────────────────────────── */

interface WorkoutFacts {
  perWeek: number | null;
  target: number | null;
  met: boolean | null;
  line: string;
}

function workoutFacts(wo: Json, profile: Json | undefined, analysis: Json): WorkoutFacts {
  const perWeek = n(wo.avg_sessions_per_week);
  const target = effectiveWeeklySessions(profile, analysis)?.value ?? null;
  const met = perWeek != null && target != null ? perWeek >= target - 0.25 : null;
  const parts = Object.entries((wo.body_parts ?? {}) as Record<string, Json>)
    .filter(([code]) => code !== "other")
    .map(([code, v]) => ({ code, name: codeLabel("body_part", code), share: n(v.set_share_pct) ?? 0 }));
  const focus = new Set((profile?.body?.focus ?? []) as string[]); // same codes as the body parts
  let line = "";
  if (parts.length) {
    const avg = parts.reduce((a, p) => a + p.share, 0) / parts.length;
    const lowFocus = parts.filter((p) => focus.has(p.code) && p.share < avg).sort((a, b) => a.share - b.share)[0];
    const pool = parts.filter((p) => p.code !== "core" || focus.has("core"));
    const lowest = (pool.length ? pool : parts).sort((a, b) => a.share - b.share)[0];
    if (lowFocus)
      line = tr(
        `중점 부위 ${josa(lowFocus.name, "이가")} 전체 세트의 ${fmt(lowFocus.share, 0)}%로 적어요`,
        `Focus area ${lowFocus.name} gets only ${fmt(lowFocus.share, 0)}% of all sets`,
      );
    else if (lowest)
      line = tr(
        `${josa(lowest.name, "이가")} 전체 세트의 ${fmt(lowest.share, 0)}%로 가장 적어요`,
        `${lowest.name} gets the fewest sets: ${fmt(lowest.share, 0)}% of all`,
      );
  }
  return { perWeek, target, met, line };
}

function dietFacts(meal: Json): {
  score: number | null;
  worst: NutrientEvaluation | null;
  bars: NutrientEvaluation[];
} {
  const nut = (meal.overall?.nutrients ?? {}) as Json;
  const present = evaluateAllNutrients(nut).filter((ev) => ev.value != null);
  const bad = rankNutrientBottlenecks(nut);
  const shown: NutrientEvaluation[] = bad.slice(0, 2);
  const protein = present.find((r) => r.key === "protein");
  if (protein && !shown.some((r) => r.key === "protein")) shown.unshift(protein);
  for (const r of present) if (shown.length < 3 && !shown.some((s) => s.key === r.key)) shown.push(r);
  return {
    score: n(meal.overall?.avg_score),
    worst: bad[0] ?? null,
    bars: shown.slice(0, 3),
  };
}

interface Impact {
  habit: (typeof IMPACT_HABITS)[number];
  withD: number;
  withoutD: number;
  withN: number;
  withoutN: number;
}

/** The diet habit with the largest next-day weight gap, or null when no comparison is solid enough. */
export function pickImpact(correlations: Json | undefined): Impact | null {
  const table = (correlations?.next_day_weight_impact ?? {}) as Json;
  let best: Impact | null = null;
  for (const habit of IMPACT_HABITS) {
    const row = table[habit.key] ?? {};
    const withD = n(row.with_avg_delta_kg);
    const withoutD = n(row.without_avg_delta_kg);
    const withN = n(row.with_n) ?? 0;
    const withoutN = n(row.without_n) ?? 0;
    if (withD == null || withoutD == null || withN < IMPACT_MIN_DAYS || withoutN < IMPACT_MIN_DAYS) continue;
    const gap = withD - withoutD;
    if (gap < IMPACT_MIN_GAP_KG) continue;
    if (!best || gap > best.withD - best.withoutD) best = { habit, withD, withoutD, withN, withoutN };
  }
  return best;
}

function verdictLine(w: WorkoutFacts, diet: ReturnType<typeof dietFacts>, impact: Impact | null): string {
  return tr(verdictLineKo(w, diet, impact), verdictLineEn(w, diet, impact));
}

function verdictLineEn(w: WorkoutFacts, diet: ReturnType<typeof dietFacts>, impact: Impact | null): string {
  const first =
    w.met === true
      ? "Workouts hit the target"
      : w.met === false
        ? "Workouts fell short of the target"
        : w.perWeek != null
          ? `You worked out ${fmt(w.perWeek)} times a week`
          : "";
  const second = impact
    ? `${impact.habit.label.toLowerCase()} moved your weight`
    : diet.worst
      ? `${diet.worst.spec.label.toLowerCase()} was the weak spot in your diet`
      : diet.score != null
        ? "your diet stayed balanced"
        : "";
  if (first && second) return `${first}, and ${second}.`;
  if (first) return `${first}.`;
  return second ? `${second[0].toUpperCase()}${second.slice(1)}.` : "Here's this month at a glance.";
}

function verdictLineKo(w: WorkoutFacts, diet: ReturnType<typeof dietFacts>, impact: Impact | null): string {
  const first =
    w.met === true ? "운동은 목표대로 했고" : w.met === false ? "운동은 목표보다 적었고" : w.perWeek != null ? `운동은 주 ${fmt(w.perWeek)}회 했고` : "";
  const second = impact
    ? `${josa(impact.habit.label, "이가")} 체중을 흔들었어요`
    : diet.worst
      ? `식단은 ${josa(diet.worst.spec.label, "이가")} 가장 아쉬워요`
      : diet.score != null
        ? "식단도 고르게 유지했어요"
        : "";
  if (first && second) return `${first}, ${second}`;
  return first ? `${first.replace(/고$/, "어요")}` : second || "이번 달 기록을 정리했어요";
}

function commitmentsCard(review: MonthlyReview | null | undefined): string {
  if (!review || review.error) return "";
  const c = review.commitments;
  const graded = c?.graded ?? [];
  const upcoming = c?.upcoming ?? [];
  const words: Record<string, string> = {
    achieved: tr("달성", "achieved"),
    partial: tr("부분 달성", "partly achieved"),
    missed: tr("미달", "missed"),
    insufficient_data: tr("데이터 부족", "not enough data"),
  };
  let head: string;
  let line: string;
  if (graded.length) {
    const achieved = graded.filter((g) => g.result?.grade === "achieved").length;
    head = tr(
      `${monthLabel(review.month)} 약속${review.complete ? "" : " · 중간 점검"}`,
      `${monthLabel(review.month)} commitments${review.complete ? "" : " · mid-month check"}`,
    );
    line = graded.map((g) => `${esc(g.title)} ${words[g.result?.grade ?? "insufficient_data"]}`).join(" · ");
    head += ` ${badge(tr(`${achieved}/${graded.length} 달성`, `${achieved}/${graded.length} achieved`), achieved ? "good" : "neutral")}`;
  } else if (upcoming.length) {
    head = tr(
      `${monthLabel(upcoming[0].targetMonth)} 약속 ${upcoming.length}개 진행 중`,
      `${upcoming.length} commitment${upcoming.length === 1 ? "" : "s"} in progress for ${monthLabel(upcoming[0].targetMonth)}`,
    );
    line = upcoming.map((u) => esc(u.title)).join(" · ");
  } else {
    return "";
  }
  return `
    <section class="gl-card gl-wide" data-card="commitments" aria-label="${tr("약속 진행", "Commitment progress")}">
      <div class="gl-label">${head}</div>
      <p class="gl-line">${line}</p>
      <button type="button" class="link-btn gl-more" data-nav="review">${tr("이달의 약속", "Monthly commitments")} →</button>
    </section>`;
}

/** Coach picks: suggestions with a default target (monthly_review.default_target), one click to adopt. */
function picksCard(review: MonthlyReview | null | undefined, adoptBusy: string | null | undefined): string {
  const picks = (((review as Json | null | undefined)?.suggested_metrics ?? []) as Json[]).filter((p) => p.target && p.title);
  if (!review || review.error || review.is_latest_month === false || !picks.length) return "";
  const target = nextMonth(review.month);
  const active = (review.commitments?.upcoming ?? []).filter((c) => c.targetMonth === target).length;
  const full = active >= MAX_ACTIVE_PER_MONTH;
  const rows = picks
    .slice(0, 2)
    .map(
      (p) => `
      <li class="gl-pick">
        <div class="gl-pick-text">
          <span class="gl-pick-title">${esc(p.title)}</span>
          <span class="gl-pick-meta">${tr("지금", "Now")} <span class="num">${esc(fmt(n(p.value), 2))}${esc(unitText(p.unit, true))}</span> · ${esc(p.reason_text ?? "")}</span>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-adopt-metric="${esc(p.metric)}" data-adopt-reason="${esc(p.reason ?? "")}"
          ${full || adoptBusy ? "disabled" : ""} ${full ? 'aria-describedby="gl-picks-full"' : ""}>${tr("약속으로 담기", "Make it a commitment")}</button>
      </li>`,
    )
    .join("");
  return `
    <section class="gl-card gl-wide" aria-label="${tr("코치 추천", "Coach picks")}">
      <div class="gl-label"><span>${tr(`코치 추천 · ${monthLabel(target)}에 해볼 것`, `Coach picks · to try in ${monthLabel(target)}`)}</span><span class="muted num">${tr("담은 약속", "Commitments")} ${active}/${MAX_ACTIVE_PER_MONTH}</span></div>
      <ul class="gl-picks">${rows}</ul>
      ${
        full
          ? `<p id="gl-picks-full" class="gl-line">${tr(
              `${monthLabel(target)} 약속 3개를 모두 담았어요. 하나를 그만둬야 더 담을 수 있어요.`,
              `All 3 commitments for ${monthLabel(target)} are taken. Drop one to add another.`,
            )}</p>`
          : ""
      }
      <button type="button" class="link-btn gl-more" data-nav="review">${tr("목표 숫자 바꾸기 · 이달의 약속", "Change targets · monthly commitments")} →</button>
    </section>`;
}

function progBar(pct: number | null, label: string, good: boolean): string {
  if (pct == null) return "";
  const v = Math.max(0, Math.min(100, pct));
  return `<progress class="gl-prog${good ? " is-good" : ""}" max="100" value="${v.toFixed(1)}" aria-label="${esc(label)}"></progress>`;
}

function csvGoalsCard(analysis: Json): string {
  const goals = analysis.goals as Json | undefined;
  if (!goals || !(Number(goals.count) > 0)) return "";
  const items: string[] = [];
  const gw = goals.weight as Json | null | undefined;
  if (gw && (n(gw.target_kg) != null || n(gw.start_kg) != null)) {
    const status = String(gw.status ?? "");
    const stTone = status === "achieved" ? "good" : status === "missed" ? "warn" : "neutral";
    const pct = n(gw.progress_pct);
    const val = `${gw.start_kg != null ? `${fmt(n(gw.start_kg))} → ` : ""}${fmt(n(gw.current_kg))} / ${fmt(n(gw.target_kg))}kg${pct != null ? ` (${fmt(pct, 0)}%)` : ""}`;
    const meta: string[] = [];
    const rem = n(gw.remaining_kg);
    if (rem != null) meta.push(tr(`남은 변화 ${signed(rem, 1, "kg")}`, `${signed(rem, 1, " kg")} to go`));
    if (gw.target_date) {
      const dr = n(gw.days_remaining);
      const dday = dr == null ? "" : dr > 0 ? ` (D-${dr})` : dr === 0 ? " (D-Day)" : ` (D+${Math.abs(dr)})`;
      meta.push(`${gw.target_date}${dday}`);
    }
    const req = n(gw.required_kg_per_week);
    if (req != null) meta.push(tr(`주당 ${signed(req, 2, "kg")}`, `${signed(req, 2, " kg")}/wk`));
    items.push(`<div class="gl-goal-item"><div class="gl-goal-head"><span>${tr("체중 목표", "Weight goal")}</span>${status ? badge(codeLabel("goal_status", status), stTone) : ""}</div><div class="gl-goal-val num">${esc(val)}</div>${progBar(pct, tr("체중 목표 진행률", "Weight goal progress"), status === "achieved")}${meta.length ? `<div class="gl-goal-meta num">${esc(meta.join(" · "))}</div>` : ""}</div>`);
  }
  const gwo = (goals.workout ?? {}) as Record<string, Json>;
  const woDefs: Array<[string, string, string, boolean]> = [
    ["weekly_sessions", tr("주간 운동 횟수", "Weekly workouts"), "per_week", false],
    ["weekly_duration_min", tr("주간 운동 시간", "Weekly duration"), "min_per_week", false],
    ["weekly_volume_kg", tr("주간 볼륨", "Weekly volume"), "kg_per_week", true],
  ];
  for (const [key, label, defUnit, isInt] of woDefs) {
    const g = gwo[key];
    if (!g) continue;
    const f = (v: number | null) => (v == null ? "-" : isInt ? Math.round(v).toLocaleString(intlLocale()) : fmt(v, 1));
    const unit = unitText(g.unit ?? defUnit);
    const pct = n(g.progress_pct);
    const met = Boolean(g.met);
    items.push(`<div class="gl-goal-item"><div class="gl-goal-head"><span>${esc(label)}</span>${badge(met ? tr("달성", "On target") : tr("진행중", "In progress"), met ? "good" : "neutral")}</div><div class="gl-goal-val num">${esc(`${f(n(g.actual_per_week))} / ${f(n(g.target))}${unit}`)}${pct != null ? ` (${fmt(pct, 0)}%)` : ""}</div>${progBar(pct, label, met)}</div>`);
  }
  const gm = goals.meal?.daily_meals as Json | undefined;
  if (gm) {
    const pct = n(gm.progress_pct);
    const met = Boolean(gm.met);
    const meta = [tr(`달성 ${gm.days_meeting_target ?? 0}/${gm.meal_days ?? 0}일 (${fmt(n(gm.target_hit_rate_pct), 0)}%)`, `Met ${gm.days_meeting_target ?? 0}/${gm.meal_days ?? 0}d (${fmt(n(gm.target_hit_rate_pct), 0)}%)`)];
    if (n(gm.actual_avg_per_day) != null) meta.push(tr(`전체 평균 ${fmt(n(gm.actual_avg_per_day))}끼/일`, `all meals ${fmt(n(gm.actual_avg_per_day))}/d`));
    items.push(`<div class="gl-goal-item"><div class="gl-goal-head"><span>${tr("일일 목표 끼니 (본식)", "Daily target meals (main)")}</span>${badge(met ? tr("달성", "On target") : tr("진행중", "In progress"), met ? "good" : "neutral")}</div><div class="gl-goal-val num">${esc(tr(`본식 ${fmt(n(gm.actual_main_meals_per_day))} / 목표 ${fmt(n(gm.target), 0)}끼`, `Main ${fmt(n(gm.actual_main_meals_per_day))} / ${fmt(n(gm.target), 0)}`))}${pct != null ? ` (${fmt(pct, 0)}%)` : ""}</div>${progBar(pct, tr("일일 본식 목표 진행률", "Daily main-meal progress"), met)}<div class="gl-goal-meta num">${esc(meta.join(" · "))}</div></div>`);
  }
  const streaks = (goals.streaks ?? {}) as Record<string, number>;
  const bestLabel = codeLabel("goal_status", "all_time_best");
  const streakItems = Object.entries(streaks).map(([k, v]) => {
    const text = k === "best_meal_days" ? tr(`최고 식단 연속 ${v}일`, `Best meal streak ${v}d`) : k === "best_workout_weeks" ? tr(`최고 운동 주간 연속 ${v}주`, `Best workout streak ${v}w`) : `${k} ${v}`;
    return `<span class="mini-pill num">${esc(text)} · ${esc(bestLabel)}</span>`;
  });
  return `<section class="gl-card gl-wide" data-card="csv-goals" aria-label="${tr("CSV 목표 진행률", "CSV goal progress")}"><div class="gl-label"><span>${tr("CSV 목표 진행률", "CSV goal progress")}</span><span class="muted num">${tr(`${goals.count}개 항목`, `${goals.count} items`)}</span></div>${items.length ? `<div class="gl-goals-grid">${items.join("")}</div>` : ""}${streakItems.length ? `<div class="gl-streaks">${streakItems.join("")}</div>` : ""}</section>`;
}

export function renderGlanceView(input: GlanceInput): string {
  const { analysis, review, profile } = input;
  const wo = analysis.workout ?? {};
  const meal = analysis.meal ?? {};
  const weight = analysis.weight ?? {};
  const timeline = (analysis.timeline ?? []) as Json[];
  const range = periodRange(input.period, timeline);
  const domains = analysis.available_domains ?? {};

  const w = workoutFacts(wo, profile, analysis);
  const diet = dietFacts(meal);
  const impact = pickImpact(analysis.correlations);
  const ai = input.ai ?? null;

  // Weight tile
  const ma7 = n(weight.latest_ma7_kg) ?? n(weight.latest_kg);
  const wtGoal = effectiveTargetWeight(profile, analysis);
  const target = wtGoal?.range ?? null;
  const net = n(weight.net_change_kg);
  let weightBadge = "";
  let weightLine = net != null ? tr(`한 달 ${signed(net, 1, "kg")}`, `${signed(net, 1, " kg")} this month`) : "";
  if (ma7 != null && target) {
    if (target[0] !== target[1]) {
      const inRange = ma7 >= target[0] && ma7 <= target[1];
      weightBadge = badge(inRange ? tr("범위 안", "In range") : tr("범위 밖", "Out of range"), inRange ? "good" : "warn");
      const gap = ma7 < target[0] ? target[0] - ma7 : ma7 - target[1];
      weightLine += `${weightLine ? ", " : ""}${
        inRange
          ? tr(`목표 ${target[0]}~${target[1]}kg 안`, `within the ${target[0]}–${target[1]} kg goal`)
          : tr(`목표보다 ${fmt(gap)}kg ${ma7 < target[0] ? "아래" : "위"}`, `${fmt(gap)} kg ${ma7 < target[0] ? "below" : "above"} the goal`)
      }`;
    } else {
      const met = isWeightTargetMet(ma7, target[0], wtGoal?.source === "csv" ? analysis.goals?.weight?.direction : null);
      weightBadge = badge(met ? tr("목표 달성", "On target") : tr("진행중", "In progress"), met ? "good" : "neutral");
      const src = wtGoal?.source === "csv" ? tr("CSV 목표", "CSV goal") : tr("목표", "goal");
      const rStr = fmtWeightRange(target);
      weightLine += `${weightLine ? ", " : ""}${met ? tr(`${src} ${rStr} 도달`, `reached ${src} ${rStr}`) : tr(`${src} ${rStr}까지 ${fmt(Math.abs(target[0] - ma7))}kg 남음`, `${fmt(Math.abs(target[0] - ma7))} kg to ${src} ${rStr}`)}`;
    }
  }
  const weightTile = domains.weight
    ? `
      <section class="gl-card" aria-label="${tr("체중", "Weight")}">
        <div class="gl-label"><span>${tr("체중 · 7일 평균", "Weight · 7-day avg")}</span>${weightBadge}</div>
        <div class="gl-big num">${fmt(ma7)}<small>kg</small></div>
        ${weightMini(weight.series ?? [], target)}
        <p class="gl-line">${esc(aiLine(ai?.weight) ?? weightLine)}</p>
        ${target ? "" : `<div class="gl-goal-link">${goalPrompt("body", tr("목표 체중 입력", "Set a goal weight"))}</div>`}
        ${more("comprehensive#comp-step-1")}
      </section>`
    : "";

  // Workout tile
  const sessionDates = ((wo.sessions_detail ?? []) as Json[]).map((s) => String(s.date ?? "")).filter(Boolean);
  const workoutTile = domains.workout
    ? `
      <section class="gl-card" aria-label="${tr("운동", "Workout")}">
        <div class="gl-label"><span>${tr("운동 · 주당 횟수", "Workouts · per week")}</span>${
          w.met == null ? "" : badge(w.met ? tr("목표 달성", "On target") : tr("목표 미달", "Below target"), w.met ? "good" : "warn")
        }</div>
        <div class="gl-big num">${fmt(w.perWeek)}<small>${tr("회", "")}${w.target ? ` / ${tr("목표", "target")} ${w.target}` : ""}</small></div>
        ${range ? weeklyBars(sessionDates, range, w.target) : ""}
        <p class="gl-line">${esc(aiLine(ai?.workout) ?? w.line)}</p>
        ${w.target ? "" : `<div class="gl-goal-link">${goalPrompt("training", tr("주당 목표 횟수 입력", "Set a weekly target"))}</div>`}
        ${more("workout#wo-step-1")}
      </section>`
    : "";

  // Diet tile
  const dietLine = diet.worst
    ? diet.worst.status === "low"
      ? tr(`${josa(diet.worst.spec.label, "이가")} ${fmt(diet.worst.value)}로 가장 부족해요`, `${diet.worst.spec.label} at ${fmt(diet.worst.value)} is low`)
      : diet.worst.status === "high"
        ? tr(`${josa(diet.worst.spec.label, "이가")} ${fmt(diet.worst.value)}로 가장 높아요`, `${diet.worst.spec.label} at ${fmt(diet.worst.value)} is high`)
        : tr(`${josa(diet.worst.spec.label, "이가")} ${fmt(diet.worst.value)}로 주의가 필요해요`, `${diet.worst.spec.label} at ${fmt(diet.worst.value)} needs watching`)
    : tr("5대 지표가 모두 양호·보통 범위예요", "All five indicators are in the good or fair range");
  const dietTile = domains.meal
    ? `
      <section class="gl-card" aria-label="${tr("식단", "Diet")}">
        <div class="gl-label"><span>${tr("식단 · 평균 점수", "Diet · avg score")}</span>${
          diet.score == null ? "" : badge(diet.score >= 3 ? tr("양호", "Good") : tr("개선 필요", "Needs work"), diet.score >= 3 ? "good" : "warn")
        }</div>
        <div class="gl-big num">${fmt(diet.score, 2)}<small> / 5</small></div>
        ${nutrientBars(diet.bars)}
        <p class="gl-line">${esc(aiLine(ai?.diet) ?? dietLine)}</p>
        ${more("diet#diet-step-1")}
      </section>`
    : "";

  // Impact card (hidden unless both sides have enough days and the gap is meaningful)
  let impactCard = "";
  if (impact) {
    const max = Math.max(Math.abs(impact.withD), Math.abs(impact.withoutD), 0.1);
    const bar = (v: number, cls: string) => {
      const width = (Math.abs(v) / max) * 50;
      const left = v >= 0 ? 50 : 50 - width;
      return `<span class="gl-cmp-track"><i class="${cls}" style="left:${left.toFixed(1)}%;width:${Math.max(width, 1).toFixed(1)}%"></i><b class="gl-cmp-zero"></b></span>`;
    };
    impactCard = `
      <section class="gl-card gl-wide" aria-label="${tr("이번 달 체중을 가장 흔든 습관", "The habit that moved your weight most this month")}">
        <div class="gl-label">${tr("이번 달 체중을 가장 흔든 습관", "The habit that moved your weight most this month")}</div>
        <div class="gl-cmp">
          <div class="gl-cmp-row"><span>${esc(impact.habit.withText)}</span>${bar(impact.withD, "is-warn")}<span class="num">${signed(impact.withD, 2, "kg")}</span></div>
          <div class="gl-cmp-row"><span>${esc(impact.habit.withoutText)}</span>${bar(impact.withoutD, "")}<span class="num">${signed(impact.withoutD, 2, "kg")}</span></div>
        </div>
        <p class="gl-line">${tr(
          `${impact.withN}일 vs ${impact.withoutN}일 비교 · 다음 날 아침 체중 변화 평균`,
          `${impact.withN} vs ${impact.withoutN} days · average change in next-morning weight`,
        )}</p>
        ${more("comprehensive#comp-step-2")}
      </section>`;
  }

  // Data line
  const feedbackDays = timeline.filter((t) => Boolean(t.feedback)).length;
  const warnings = Number(analysis.data_hygiene?.warning_count ?? 0);
  const counts = [
    domains.workout ? tr(`운동 ${wo.total_clean_sessions ?? 0}회`, `${wo.total_clean_sessions ?? 0} workouts`) : null,
    domains.meal ? tr(`식단 ${meal.overall?.meal_count ?? 0}끼`, `${meal.overall?.meal_count ?? 0} meals`) : null,
    domains.weight ? tr(`체중 ${weight.count ?? 0}일`, `${weight.count ?? 0} weigh-ins`) : null,
    feedbackDays ? tr(`피드백 ${feedbackDays}일`, `${feedbackDays} daily notes`) : null,
    domains.goals ? tr(`목표 ${analysis.goals?.count ?? 0}개`, `${analysis.goals?.count ?? 0} goals`) : null,
  ].filter(Boolean);

  return `
    <div class="gl">
      <section class="gl-card gl-wide gl-verdict" aria-label="${tr("이번 달 한 줄 결론", "This month in one line")}">
        ${aiLine(ai?.headline) ? `<span class="gl-src">${tr("AI 해석", "AI note")}</span>` : ""}
        <p class="gl-headline">${esc(aiLine(ai?.headline) ?? verdictLine(w, diet, impact))}</p>
        <p class="gl-sub num">${[
          ma7 != null ? tr(`체중 ${fmt(ma7)}kg`, `Weight ${fmt(ma7)} kg`) : null,
          w.perWeek != null ? tr(`운동 주 ${fmt(w.perWeek)}회`, `Workouts ${fmt(w.perWeek)}/wk`) : null,
          diet.score != null ? tr(`식단 ${fmt(diet.score, 2)}점`, `Diet ${fmt(diet.score, 2)} pts`) : null,
        ]
          .filter(Boolean)
          .join(" · ")}</p>
      </section>
      <div class="gl-tiles">${weightTile}${workoutTile}${dietTile}</div>
      ${csvGoalsCard(analysis)}
      ${impactCard}
      ${commitmentsCard(review)}
      ${picksCard(review, input.adoptBusy)}
      <p class="gl-data num">${counts.join(" · ")}${
        warnings ? ` · <button type="button" class="link-btn" data-detail-jump="comprehensive#comp-data">${tr(`데이터 확인 ${warnings}건 보기`, `See ${warnings} data note${warnings === 1 ? "" : "s"}`)}</button>` : ""
      }</p>
    </div>`;
}
