/**
 * 자세히 보기 (docs/workbench.html#detail): sections that always stay open, each with a
 * three-part explanation (무엇을 봤나 · 왜 중요한가 · 다음에 할 것) written by the rules below from the
 * analysis and the profile. Charts and their controls stay in main.ts / charts/.
 */
type Json = Record<string, any>;

export interface Explain {
  what: string;
  why: string;
  next: string;
}

const FOCUS_TO_PART: Record<string, string> = { shoulder: "어깨", chest: "가슴", back: "등", legs: "하체", arms: "팔", core: "코어" };
const PART_ORDER = ["등", "가슴", "하체", "팔", "어깨", "코어", "기타"];
const MEAL_TYPE_ORDER = ["아침", "점심", "저녁", "간식", "야식"];
const NUTRIENTS: Array<{ key: string; label: string; goodHigh: boolean; next: string }> = [
  { key: "protein", label: "단백질", goodHigh: true, next: "아침이나 간식에 계란 · 두부 · 우유 같은 단백질 식품을 하나 넣어 보세요." },
  { key: "fiber", label: "식이섬유", goodHigh: true, next: "하루 한 끼에 채소 반찬이나 과일 하나를 더해 보세요." },
  { key: "refined_carb", label: "정제탄수", goodHigh: false, next: "빵 · 과자 · 면 중 하루 한 번을 밥이나 고구마로 바꿔 보세요." },
  { key: "fat", label: "유분·지방", goodHigh: false, next: "튀김 · 가공식품을 주 1~2회만 줄여 보세요." },
  { key: "sodium", label: "나트륨", goodHigh: false, next: "국물은 건더기 위주로 먹고, 라면은 주 1회 이하로 줄여 보세요." },
];
const TRIGGER_LABELS: Record<string, string> = {
  refined_carb_flour: "정제탄수·밀가루",
  dairy: "유제품",
  spicy_high_sodium: "맵고 짠 음식",
  fried_processed: "튀김·가공식품",
  alcohol: "음주",
  caffeine: "카페인",
  late_night: "야식",
};
const IMPACT_LABELS: Record<string, string> = {
  late_night: "야식 먹은",
  high_sodium: "짜게 먹은",
  high_refined_carb: "정제탄수를 많이 먹은",
  workout_day: "운동한",
  high_activity: "1만 보 넘게 걸은",
};

/** What to cut down, for "… 횟수를 줄여 보세요". */
const IMPACT_HABIT_NAMES: Record<string, string> = {
  late_night: "야식",
  high_sodium: "짠 식사",
  high_refined_carb: "정제탄수 많은 식사",
};

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function n(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function fmt(v: number | null | undefined, digits = 1): string {
  return v == null ? "-" : String(Number(v.toFixed(digits)));
}

function kg(v: number, digits = 2): string {
  const s = fmt(Math.abs(v), digits);
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${s}kg`;
}

function hourLabel(h: number | null): string {
  if (h == null) return "-";
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return mm ? `${hh}시 ${mm}분` : `${hh}시`;
}

/** 이/가, 은/는, 을/를 after a Korean word. */
function josa(word: string, pair: "이가" | "은는" | "을를"): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const batchim = code >= 0 && code <= 11171 ? code % 28 !== 0 : false;
  return `${word}${batchim ? pair[0] : pair[1]}`;
}

function focusParts(profile: Json | undefined): Set<string> {
  return new Set(((profile?.body?.focus ?? []) as string[]).map((f) => FOCUS_TO_PART[f] ?? f));
}

export function periodRange(period: string | undefined, timeline: Json[]): { start: Date; days: number } | null {
  const m = /(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/.exec(period ?? "");
  let start: Date | null = null;
  let end: Date | null = null;
  if (m) {
    start = new Date(`${m[1]}T00:00:00Z`);
    end = new Date(`${m[2]}T00:00:00Z`);
  } else {
    const dates = timeline.map((t) => String(t.date ?? "")).filter(Boolean).sort();
    if (dates.length) {
      start = new Date(`${dates[0]}T00:00:00Z`);
      end = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
    }
  }
  if (!start || !end || Number.isNaN(start.getTime()) || end < start) return null;
  return { start, days: Math.round((end.getTime() - start.getTime()) / 86400000) + 1 };
}

/** Sessions per 7-day block from the period start (the last block may be shorter). */
export function weeklySessionCounts(sessionDates: string[], range: { start: Date; days: number }): Array<{ label: string; count: number; days: number }> {
  const weeks = Math.ceil(range.days / 7);
  const out = Array.from({ length: weeks }, (_, i) => {
    const s = new Date(range.start.getTime() + i * 7 * 86400000);
    const days = Math.min(7, range.days - i * 7);
    const e = new Date(s.getTime() + (days - 1) * 86400000);
    const md = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    return { label: `${i + 1}주차 · ${md(s)}~${md(e)}`, count: 0, days };
  });
  for (const d of sessionDates) {
    const idx = Math.floor((new Date(`${d}T00:00:00Z`).getTime() - range.start.getTime()) / (7 * 86400000));
    if (idx >= 0 && idx < weeks) out[idx].count += 1;
  }
  return out;
}

/* ─── section frame ───────────────────────────────────────────── */

export function renderExplain(e: Explain | null, isAi = false): string {
  if (!e) return "";
  return `
    <div class="dt-explain"${isAi ? ' data-source="ai"' : ""}>
      ${isAi ? '<span class="dt-explain-src">AI 해석</span>' : ""}
      <div><b>무엇을 봤나</b><p>${esc(e.what)}</p></div>
      <div><b>왜 중요한가</b><p>${esc(e.why)}</p></div>
      <div><b>다음에 할 것</b><p>${esc(e.next)}</p></div>
    </div>`;
}

export function renderDetailSection(o: {
  id: string;
  kicker: string;
  question: string;
  controlsHtml?: string;
  bodyHtml: string;
  explain?: Explain | null;
  /** The explanation came from the AI briefing (shown with an "AI 해석" tag). */
  explainIsAi?: boolean;
  guideHtml?: string;
}): string {
  return `
    <section id="${esc(o.id)}" class="section-box col-12 dt-section" aria-labelledby="${esc(o.id)}-q">
      <div class="section-head">
        <div class="step-head-main">
          <div class="step-kicker">${esc(o.kicker)}</div>
          <h2 class="step-question" id="${esc(o.id)}-q" tabindex="-1">${esc(o.question)}</h2>
        </div>
        ${o.controlsHtml ?? ""}
      </div>
      ${o.bodyHtml}
      ${renderExplain(o.explain ?? null, o.explainIsAi)}
      ${o.guideHtml ? `<details class="chart-guide"><summary>이 차트 보는 법</summary><div class="chart-guide-body">${o.guideHtml}</div></details>` : ""}
    </section>`;
}

export function renderCoachConclusions(o: {
  id: string;
  kicker: string;
  conclusions: Array<{ priority: number; title: string; reason: string; action: string }>;
  persona: string;
  ctaLabel: string;
  isAi: boolean;
}): string {
  const rows = o.conclusions
    .map(
      (c) => `
      <li class="dt-conclusion">
        <span class="dt-conclusion-no num" aria-hidden="true">${c.priority}</span>
        <div>
          <p class="dt-conclusion-title">${esc(c.title)}</p>
          <p class="dt-conclusion-reason">${esc(c.reason)}</p>
          <p class="dt-conclusion-action"><strong>실행</strong> ${esc(c.action)}</p>
        </div>
      </li>`,
    )
    .join("");
  return `
    <section id="${esc(o.id)}" class="section-box col-12 dt-section" aria-labelledby="${esc(o.id)}-q">
      <div class="section-head">
        <div class="step-head-main">
          <div class="step-kicker">${esc(o.kicker)}</div>
          <h2 class="step-question" id="${esc(o.id)}-q" tabindex="-1">코치 결론</h2>
        </div>
        <span class="muted" style="font-size:0.75rem">${o.isAi ? "AI 맞춤 해석" : "기록 기반 자동 요약"}</span>
      </div>
      <ol class="dt-conclusions">${rows}</ol>
      <button type="button" class="btn btn-sm" data-launch-coach="${esc(o.persona)}">${esc(o.ctaLabel)}</button>
    </section>`;
}

/** Weekly session bars with counts, week ranges and the profile target line. */
export function renderWeeklySessionsChart(weeks: Array<{ label: string; count: number; days: number }>, target: number | null): string {
  if (!weeks.length) return '<p class="empty-inline">운동 기록이 없습니다.</p>';
  const max = Math.max(...weeks.map((w) => w.count), target ?? 0, 1);
  const rows = weeks
    .map((w) => {
      const pct = (w.count / max) * 100;
      const partial = w.days < 7;
      return `
        <div class="dt-wk">
          <span class="dt-wk-label num">${esc(w.label)}${partial ? ` <span class="muted">(${w.days}일)</span>` : ""}</span>
          <span class="dt-wk-track">
            <i class="${partial ? "is-partial" : ""}" style="width:${pct.toFixed(1)}%"></i>
            ${target ? `<b class="dt-wk-goal" style="left:${((target / max) * 100).toFixed(1)}%"></b>` : ""}
          </span>
          <span class="dt-wk-count num">${w.count}회</span>
        </div>`;
    })
    .join("");
  return `<div class="dt-weeks" role="list">${rows}</div>${target ? `<p class="muted dt-weeks-legend">세로선: 프로필 목표 주 ${target}회</p>` : ""}`;
}

/* ─── 운동 ────────────────────────────────────────────────────── */

export function explainWorkoutFrequency(wo: Json, profile: Json | undefined, weeks: Array<{ label: string; count: number; days: number }>): Explain {
  const sessions = n(wo.total_clean_sessions) ?? 0;
  const perWeek = n(wo.avg_sessions_per_week);
  const target = n(profile?.training?.days_per_week);
  const full = weeks.filter((w) => w.days === 7);
  const low = full.length ? full.reduce((a, b) => (b.count < a.count ? b : a)) : null;
  const what = `${sessions}회 운동, 주 ${fmt(perWeek)}회. 회당 평균 ${fmt(n(wo.avg_sets_per_session))}세트 · ${fmt(n(wo.avg_valid_duration_min), 0)}분.`;
  let why: string;
  let next: string;
  if (target != null && perWeek != null) {
    const met = perWeek >= target - 0.25;
    why = met
      ? `프로필 목표 주 ${target}회를 채웠어요.${low && low.count < target ? ` 다만 ${low.label.split(" · ")[0]}는 ${low.count}회로 적었어요.` : ""}`
      : `프로필 목표 주 ${target}회보다 ${fmt(target - perWeek)}회 적어요.${low ? ` 가장 적은 주는 ${low.label.split(" · ")[0]} ${low.count}회예요.` : ""}`;
    next = met ? "빈도는 지금처럼 유지하고, 늘릴 것은 횟수보다 부위 균형이에요." : `운동하는 요일을 미리 정해 주 ${target}회를 먼저 채워 보세요.`;
  } else {
    why = "주당 목표가 없어 달성 여부는 판단하지 않았어요. 횟수가 꾸준한지는 위 막대로 볼 수 있어요.";
    next = "프로필의 운동 환경에 주당 목표 횟수를 넣으면 목표 대비로 보여드려요.";
  }
  return { what, why, next };
}

export function explainBodyBalance(wo: Json, profile: Json | undefined): Explain | null {
  const parts = Object.entries((wo.body_parts ?? {}) as Record<string, Json>)
    .map(([name, v]) => ({ name, share: n(v.set_share_pct) ?? 0, days: n(v.days) ?? 0 }))
    .sort((a, b) => PART_ORDER.indexOf(a.name) - PART_ORDER.indexOf(b.name));
  if (!parts.length) return null;
  const what = `세트 비중: ${parts.map((p) => `${p.name} ${fmt(p.share, 0)}%`).join(" · ")}.`;
  const focus = focusParts(profile);
  const avg = parts.reduce((a, p) => a + p.share, 0) / parts.length;
  const lowFocus = parts.filter((p) => focus.has(p.name) && p.share < avg).sort((a, b) => a.share - b.share)[0];
  const pool = parts.filter((p) => p.name !== "기타" && (p.name !== "코어" || focus.has("코어")));
  const lowest = [...pool].sort((a, b) => a.share - b.share)[0];
  if (lowFocus) {
    return {
      what,
      why: `${josa(lowFocus.name, "은는")} 프로필 중점 부위인데 비중이 ${fmt(lowFocus.share, 0)}%이고, 한 달에 ${lowFocus.days}일만 했어요.`,
      next: `${lowFocus.name} 운동을 주 1회 고정하고 3~4세트부터 늘려 보세요.`,
    };
  }
  const top = [...pool].sort((a, b) => b.share - a.share)[0];
  return {
    what,
    why:
      lowest && top && top.share - lowest.share >= 15
        ? `${josa(top.name, "이가")} ${fmt(top.share, 0)}%로 가장 많고 ${josa(lowest.name, "은는")} ${fmt(lowest.share, 0)}%로 가장 적어요.`
        : "부위가 비교적 고르게 나뉘어 있어요.",
    next: lowest && top && top.share - lowest.share >= 15 ? `${lowest.name} 세트를 주 2~3세트만 더해 균형을 맞춰 보세요.` : "지금 분할을 유지하세요.",
  };
}

export function explainExerciseGrowth(wo: Json): Explain | null {
  const series = Object.entries((wo.exercise_series ?? {}) as Record<string, Json>)
    .map(([name, v]) => ({ name, trend: n(v.trend_pct), sessions: n(v.sessions) ?? 0 }))
    .filter((s) => s.sessions >= 2 && s.trend != null);
  if (!series.length) {
    return {
      what: "같은 종목을 두 번 이상 기록한 경우가 아직 없어요.",
      why: "추정 최대 무게(1RM)는 같은 종목의 기록이 쌓여야 비교할 수 있어요.",
      next: "주력 종목 4~6개를 정해 매번 같은 운동명으로 기록해 보세요.",
    };
  }
  const up = series.filter((s) => (s.trend ?? 0) >= 5).sort((a, b) => (b.trend ?? 0) - (a.trend ?? 0));
  const down = series.filter((s) => (s.trend ?? 0) <= -10).sort((a, b) => (a.trend ?? 0) - (b.trend ?? 0));
  const what = `2회 이상 기록한 종목 ${series.length}개 중 늘어난 종목 ${up.length}개, 줄어든 종목 ${down.length}개 (첫 기록 대비 추정 최대 무게).`;
  const why = up.length
    ? `${josa(up[0].name, "이가")} ${fmt(up[0].trend, 0)}%로 가장 많이 늘었어요.${down.length ? ` ${josa(down[0].name, "은는")} ${fmt(Math.abs(down[0].trend ?? 0), 0)}% 줄었는데, 무게보다 횟수를 바꾼 날이 섞였을 수 있어요.` : ""}`
    : down.length
      ? `${josa(down[0].name, "이가")} ${fmt(Math.abs(down[0].trend ?? 0), 0)}% 줄었어요. 무게 대신 횟수를 바꾼 날이 섞였을 수 있어요.`
      : "대부분 종목이 비슷한 무게를 유지하고 있어요.";
  const next = up.length
    ? `${josa(up[0].name, "은는")} 다음 주 2.5kg 올리거나 같은 무게로 1~2회 더 해 보세요.`
    : "주력 종목 하나를 골라 같은 무게에서 횟수를 1~2회씩 늘려 보세요.";
  return { what, why, next };
}

export function explainFatigue(wo: Json): Explain | null {
  const cb = (wo.condition_breakdown ?? {}) as Record<string, Json>;
  const fresh = cb["개운함"] ?? {};
  const tired = cb["지침"] ?? {};
  const unrec = n(cb["미기록"]?.sessions) ?? 0;
  const rest = wo.rest_analytics ?? {};
  const measured = n(rest.measured_sets) ?? 0;
  const over = n(rest.buckets?.over_180s) ?? 0;
  const overPct = measured ? Math.round((over / measured) * 100) : 0;
  const tiredN = n(tired.sessions) ?? 0;
  const freshN = n(fresh.sessions) ?? 0;
  if (!tiredN && !freshN && !measured) return null;
  const what = `개운함 ${freshN} · 지침 ${tiredN} · 미기록 ${unrec}세션. 세트 사이 휴식은 중간값 ${fmt(n(rest.median_sec), 0)}초, 3분을 넘긴 세트 ${overPct}%.`;
  const tv = n(tired.avg_volume_kg);
  const fv = n(fresh.avg_volume_kg);
  let why: string;
  let next: string;
  if (tiredN && tv != null && fv != null && tv > fv * 1.2) {
    why = `'지침'으로 끝난 날은 평균 볼륨이 ${Math.round(tv).toLocaleString("ko-KR")}kg으로 개운한 날보다 ${Math.round((tv / fv - 1) * 100)}% 많았어요. 피로는 운동량에서 왔을 가능성이 커요.`;
    // Same figure as the coach conclusion (insightsEngine: 85% of the tired-session volume, at least 10,000kg).
    next = `한 세션 볼륨을 ${Math.round(Math.max(tv * 0.85, 10000)).toLocaleString("ko-KR")}kg 근처로 맞추고, 무거운 날 다음 날은 가볍게 가 보세요.`;
  } else if (overPct >= 20) {
    why = `3분 넘게 쉰 세트가 ${overPct}%라 운동 시간이 길어지고 집중이 흐려질 수 있어요.`;
    next = "타이머로 세트 사이 휴식을 90~120초 안에 맞춰 보세요.";
  } else {
    why = tiredN ? "'지침' 세션이 있지만 운동량과 뚜렷하게 연결되지는 않아요." : "'지침'으로 끝난 세션이 없어 강도는 무리 없는 편이에요.";
    next = "지금 강도를 유지하면서 컨디션 기록을 이어가세요.";
  }
  if (unrec >= Math.max(3, (tiredN + freshN) / 2)) {
    why += ` 컨디션을 안 적은 세션이 ${unrec}회라 판단이 거칠어요.`;
  }
  return { what, why, next };
}

/* ─── 식단 ────────────────────────────────────────────────────── */

export function explainNutrients(meal: Json): Explain | null {
  const overall = meal.overall ?? {};
  const nut = (overall.nutrients ?? {}) as Json;
  const rows = NUTRIENTS.map((d) => ({ ...d, value: n(nut[d.key]) })).filter((r) => r.value != null) as Array<(typeof NUTRIENTS)[number] & { value: number }>;
  if (!rows.length) return null;
  const what = `${rows.map((r) => `${r.label} ${fmt(r.value)}`).join(" · ")} (${overall.days ?? 0}일, ${overall.meal_count ?? 0}끼, 5점 만점).`;
  const ranked = rows
    .map((r) => ({ ...r, badness: r.goodHigh ? 3 - r.value : r.value - 3 }))
    .filter((r) => r.badness > 0)
    .sort((a, b) => b.badness - a.badness);
  const wvw = meal.weekday_vs_weekend ?? {};
  const wd = n(wvw.weekday?.avg_score);
  const we = n(wvw.weekend?.avg_score);
  const weekend = wd != null && we != null && wd - we >= 0.15 ? ` 주말 점수가 평일보다 ${fmt(wd - we, 2)}점 낮아요.` : "";
  if (!ranked.length) return { what, why: `5대 지표가 고르게 3점 안팎이에요.${weekend}`, next: "지금 균형을 유지하세요." };
  const worst = ranked[0];
  return {
    what,
    why: `${josa(worst.label, "이가")} ${fmt(worst.value)}로 ${worst.goodHigh ? "기준 3.0보다 낮아 가장 부족해요" : "기준 3.0보다 높아 가장 줄일 만해요"}.${weekend}`,
    next: worst.next,
  };
}

export function explainProblemMeals(meal: Json): Explain | null {
  const types = (meal.by_meal_type ?? {}) as Record<string, Json>;
  const list = MEAL_TYPE_ORDER.filter((t) => types[t] && n(types[t].avg_score) != null).map((t) => ({ name: t, score: n(types[t].avg_score) as number, count: n(types[t].meal_count) ?? 0 }));
  if (!list.length) return null;
  const total = list.reduce((a, b) => a + b.count, 0) || 1;
  const what = `끼니별 평균 점수: ${list.map((l) => `${l.name} ${fmt(l.score, 2)}`).join(" · ")}.`;
  const worst = [...list].filter((l) => l.count >= 3).sort((a, b) => a.score - b.score)[0] ?? list[0];
  const styles = Object.entries((meal.by_meal_style ?? {}) as Record<string, Json>)
    .filter(([name, v]) => name !== "미기록" && (n(v.meal_count) ?? 0) >= 5)
    .map(([name, v]) => ({ name, score: n(v.avg_score) ?? 5, count: n(v.meal_count) ?? 0 }))
    .sort((a, b) => a.score - b.score);
  const styleNote = styles[0] ? ` 식사 방식으로는 ${josa(styles[0].name, "이가")} ${fmt(styles[0].score, 2)}점으로 가장 낮아요.` : "";
  const next =
    worst.name === "간식"
      ? "간식을 과자 대신 견과 · 과일 · 요거트 중 하나로 바꿔 보세요."
      : worst.name === "야식"
        ? "야식은 21시 이전으로 당기거나, 먹더라도 단백질 위주로 골라 보세요."
        : `${worst.name} 한 끼만 단백질과 채소가 있는 메뉴로 바꿔 보세요.`;
  return {
    what,
    why: `${josa(worst.name, "이가")} ${fmt(worst.score, 2)}점으로 가장 낮고, 전체 끼니의 ${Math.round((worst.count / total) * 100)}%를 차지해요.${styleNote}`,
    next,
  };
}

export function explainRhythm(meal: Json): Explain | null {
  const win = meal.eating_window ?? {};
  const hours = (meal.snack_latenight_hours ?? {}) as Record<string, number>;
  const late = n(meal.overall?.late_night_count) ?? 0;
  const lateDays = n(meal.late_night_day_count) ?? 0;
  if (n(win.avg_first_hour) == null && !Object.keys(hours).length) return null;
  const what = `첫 끼 평균 ${hourLabel(n(win.avg_first_hour))}, 마지막 끼 ${hourLabel(n(win.avg_last_hour))}, 하루 식사 시간 ${fmt(n(win.avg_span_hours))}시간. 야식 ${late}회(${lateDays}일).`;
  const sorted = Object.entries(hours).sort((a, b) => b[1] - a[1]);
  const top = sorted.length ? sorted[0][1] : 0;
  const peaks = sorted.filter(([, c]) => c === top).map(([h]) => Number(h.slice(0, 2))).sort((a, b) => a - b);
  // On a tie, night hours decide the advice: they are the ones that move next-day weight.
  const peakHour = peaks.length ? (peaks.find((h) => h >= 21) ?? peaks[0]) : null;
  const why = peaks.length
    ? `간식 · 야식이 ${peaks.map((h) => `${h}시대`).join("와 ")}에 가장 많이 몰려요(${peaks.length > 1 ? "각 " : ""}${top}회).${lateDays >= 8 ? ` 한 달에 ${lateDays}일 야식을 먹었어요.` : ""}`
    : "간식 · 야식 시간이 특정 시간대에 몰리지 않아요.";
  const next =
    peakHour != null && peakHour >= 21
      ? "마지막 끼를 21시 전으로 당기고, 그 뒤에 배고프면 우유나 과일처럼 가벼운 것으로 정해 두세요."
      : peakHour != null
        ? `${peakHour}시 전후에 먹을 간식을 미리 정해 두면 즉흥 간식이 줄어요.`
        : "지금 식사 리듬을 유지하세요.";
  return { what, why, next };
}

export function explainPatterns(meal: Json): Explain | null {
  const tags = Object.entries((meal.trigger_tag_counts ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]);
  if (!tags.length) return null;
  const days = n(meal.overall?.days) ?? 0;
  const top = tags[0];
  const label = TRIGGER_LABELS[top[0]] ?? top[0];
  return {
    what: `자주 나온 재료: ${tags
      .slice(0, 4)
      .map(([k, c]) => `${TRIGGER_LABELS[k] ?? k} ${c}회`)
      .join(" · ")}.`,
    why: days ? `${josa(label, "이가")} 기록한 ${days}일 동안 하루 평균 ${fmt(top[1] / days)}번 나왔어요. 습관이 된 음식일수록 바꾸면 효과가 커요.` : `${josa(label, "이가")} 가장 자주 나왔어요.`,
    next: `${label} 음식 중 가장 자주 먹는 하나만 골라 대체해 보세요.`,
  };
}

/* ─── 체중 ──────────────────────────────────────────────────── */

export function explainTimeline(analysis: Json, profile: Json | undefined): Explain | null {
  const w = analysis.weight ?? {};
  if (!n(w.count)) return null;
  const late = n(analysis.meal?.late_night_day_count);
  const what = `체중 ${fmt(n(w.start_kg))} → ${fmt(n(w.latest_kg))}kg (${kg(n(w.net_change_kg) ?? 0, 1)}), 7일 평균 ${fmt(n(w.latest_ma7_kg))}kg. 운동 ${analysis.workout?.total_clean_sessions ?? 0}회${late != null ? ` · 야식 ${late}일` : ""}.`;
  const lo = n(w.min_kg);
  const hi = n(w.max_kg);
  const tr = profile?.body?.target_weight_kg;
  const ma7 = n(w.latest_ma7_kg);
  const goal = Array.isArray(tr) && ma7 != null ? (ma7 >= tr[0] && ma7 <= tr[1] ? ` 7일 평균은 목표 ${tr[0]}~${tr[1]}kg 안이에요.` : ` 7일 평균은 목표 ${tr[0]}~${tr[1]}kg 밖이에요.`) : "";
  return {
    what,
    why: `하루 체중은 ${fmt(lo)}~${fmt(hi)}kg 사이에서 ${fmt(hi != null && lo != null ? hi - lo : null)}kg 오르내렸어요. 하루 변화는 대부분 수분이라 7일 평균 선으로 판단하는 게 정확해요.${goal}`,
    next: "체중이 뛴 날을 눌러 전날 무엇을 먹었는지 확인해 보세요.",
  };
}

export function explainWeightImpact(correlations: Json | undefined): Explain | null {
  const table = (correlations?.next_day_weight_impact ?? {}) as Record<string, Json>;
  const rows = Object.entries(table)
    .map(([key, v]) => ({ key, w: n(v.with_avg_delta_kg), wo: n(v.without_avg_delta_kg), wn: n(v.with_n) ?? 0, won: n(v.without_n) ?? 0 }))
    .filter((r) => r.w != null && r.wo != null && r.wn > 0 && r.won > 0) as Array<{ key: string; w: number; wo: number; wn: number; won: number }>;
  if (!rows.length) return null;
  // Only comparisons with 5+ days on both sides are worth reading; the rest are counted, not listed.
  const listed = rows.filter((r) => IMPACT_LABELS[r.key] && r.wn >= 5 && r.won >= 5);
  const skipped = rows.length - listed.length;
  const what =
    (listed.length
      ? listed.map((r) => `${IMPACT_LABELS[r.key]} 다음 날 ${kg(r.w)} (${r.wn}일) vs 아닌 날 ${kg(r.wo)} (${r.won}일)`).join(" · ")
      : "양쪽 모두 5일 이상 비교할 수 있는 습관이 없어요") + (skipped ? ` · 기록이 5일 미만인 비교 ${skipped}개는 제외` : "");
  const solid = rows.filter((r) => r.wn >= 5 && r.won >= 5 && r.key !== "workout_day" && r.key !== "high_activity" && r.w - r.wo >= 0.1).sort((a, b) => b.w - b.wo - (a.w - a.wo));
  if (!solid.length) {
    return {
      what: `${what}.`,
      why: "비교할 날이 5일보다 적거나 차이가 0.1kg 미만이라, 체중을 뚜렷하게 흔든 식습관은 이번 달엔 없어요.",
      next: "다음 달에도 같은 방식으로 기록하면 비교할 날이 늘어 판단이 정확해져요.",
    };
  }
  const top = solid[0];
  const name = IMPACT_HABIT_NAMES[top.key] ?? top.key;
  return {
    what: `${what}.`,
    why: `${IMPACT_LABELS[top.key]} 다음 날 아침 체중이 평균 ${fmt(top.w - top.wo, 2)}kg 더 무거웠어요. 대부분 수분 · 글리코겐 영향이라 며칠 안에 돌아오지만, 자주 반복되면 7일 평균도 올라가요.`,
    next: `${name} 횟수를 이번 달보다 줄여 보고, 다음 달 이 표에서 차이가 줄었는지 확인해 보세요.`,
  };
}

export function explainCondition(analysis: Json): Explain | null {
  const timeline = (analysis.timeline ?? []) as Json[];
  const fb = timeline.filter((t) => Boolean(t.feedback));
  if (!fb.length) return null;
  const symptomDays = fb.filter((t) => (t.feedback_flags ?? []).length > 0).length;
  const lag = analysis.correlations?.trigger_lag_rates ?? {};
  const base = (lag.baseline_rates ?? {}) as Record<string, number>;
  const sym = (lag.symptom_groups?.any_symptom?.rates ?? {}) as Record<string, number>;
  // Foods seen on fewer than 3 days in the month (e.g. 2 drinks) can't carry a "자주 겹쳤다" claim.
  const baseDays = n(lag.baseline_days) ?? 0;
  const lifts = Object.keys(sym)
    .filter((k) => ((base[k] ?? 0) * baseDays) / 100 >= 3)
    .map((k) => ({ k, lift: (sym[k] ?? 0) - (base[k] ?? 0), s: sym[k] ?? 0, b: base[k] ?? 0 }))
    .sort((a, b) => b.lift - a.lift);
  const top = lifts[0];
  const days = n(lag.symptom_groups?.any_symptom?.days) ?? symptomDays;
  const why =
    top && top.lift >= 10 && days >= 3
      ? `증상이 있던 날 1~2일 전에 ${josa(TRIGGER_LABELS[top.k] ?? top.k, "이가")} ${Math.round(top.s)}%로 평소(${Math.round(top.b)}%)보다 자주 겹쳤어요. 진단이 아니라 기록에서 보이는 단서예요.`
      : "증상 직전에 특별히 자주 겹친 음식은 보이지 않아요. 피로 · 스트레스 같은 생활 요인일 수 있어요.";
  return {
    what: `피드백 ${fb.length}일 중 피로 · 면역 · 피부 같은 신호가 적힌 날 ${symptomDays}일.`,
    why,
    next: "증상이 없는 날도 한 줄 남기면 평소와 비교가 정확해져요.",
  };
}
