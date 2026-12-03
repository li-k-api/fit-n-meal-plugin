import { codeLabel, tr } from "../i18n";
import { esc, fmtHour, fmtNum, TRIGGER_LABELS, tooltipAttr } from "./shared";
import { goalTag } from "../profileGoals";

type Pair = [ko: string, en: string];

interface NutrientDef {
  key: NutrientSpec["key"];
  label: Pair;
  goodHigh: boolean;
  targetLinePct: number;
  targetHint: Pair;
}

/** A nutrient spec in the current language. */
function spec(d: NutrientDef): NutrientSpec {
  return { key: d.key, label: tr(...d.label), goodHigh: d.goodHigh, targetLinePct: d.targetLinePct, targetHint: tr(...d.targetHint) };
}

interface NutrientSpec {
  key: "protein" | "fiber" | "refined_carb" | "fat" | "sodium";
  label: string;
  goodHigh: boolean;
  targetLinePct: number;
  targetHint: string;
}

const GOOD_HIGH_SPECS: NutrientDef[] = [
  { key: "protein", label: ["단백질", "Protein"], goodHigh: true, targetLinePct: 60, targetHint: ["목표 3.0+", "target 3.0+"] },
  { key: "fiber", label: ["식이섬유", "Fiber"], goodHigh: true, targetLinePct: 50, targetHint: ["권장 2.5+", "recommended 2.5+"] },
];

const KEEP_LOW_SPECS: NutrientDef[] = [
  { key: "refined_carb", label: ["정제탄수", "Refined carbs"], goodHigh: false, targetLinePct: 66, targetHint: ["주의 3.3↑", "caution 3.3+"] },
  { key: "fat", label: ["유분·지방", "Fat"], goodHigh: false, targetLinePct: 66, targetHint: ["주의 3.3↑", "caution 3.3+"] },
  { key: "sodium", label: ["나트륨", "Sodium"], goodHigh: false, targetLinePct: 66, targetHint: ["주의 3.3↑", "caution 3.3+"] },
];

function classifyNutrientStatus(
  spec: NutrientSpec,
  val: number | null | undefined,
): { badge: string; toneClass: string } {
  const good = tr("양호", "Good");
  const fair = tr("보통", "Fair");
  if (val == null) return { badge: tr("미기록", "Not recorded"), toneClass: "" };
  if (spec.goodHigh) {
    if (val >= 3.3) return { badge: good, toneClass: "is-positive" };
    if (spec.key === "fiber" && val < 2.0) return { badge: tr("부족", "Low"), toneClass: "is-attention" };
    if (spec.key === "protein" && val < 2.3) return { badge: tr("부족", "Low"), toneClass: "is-attention" };
    return { badge: fair, toneClass: "" };
  }
  if (val >= 3.8) return { badge: tr("높음", "High"), toneClass: "is-attention" };
  if (val >= 3.3) return { badge: tr("주의", "Caution"), toneClass: "is-attention" };
  if (val <= 2.2) return { badge: good, toneClass: "is-positive" };
  return { badge: fair, toneClass: "" };
}

function renderNutrientGroup(
  title: string,
  dirHint: string,
  defs: NutrientDef[],
  nutrients: Record<string, number | null>,
  goalKeys: Set<string>,
): string {
  const rows = defs
    .map(spec)
    .map((spec) => {
      const val = nutrients[spec.key];
      const pct = val != null ? Math.min(Math.max((val / 5) * 100, 0), 100) : 0;
      const { badge, toneClass } = classifyNutrientStatus(spec, val);
      const fillClass = toneClass === "is-attention" ? "meter-fill is-attention" : toneClass === "is-positive" ? "meter-fill is-positive" : "meter-fill";
      const tipLines = [
        `${tr("전체 평균", "Overall average")}: ${fmtNum(val, 2)} / 5.0 (${badge})`,
        spec.goodHigh
          ? tr(`높을수록 좋은 지표 (${spec.targetHint})`, `Higher is better (${spec.targetHint})`)
          : tr(`낮을수록 좋은 지표 (${spec.targetHint})`, `Lower is better (${spec.targetHint})`),
      ];
      return `
        <div class="diet-nut-row" ${tooltipAttr(spec.label, tipLines)}>
          <div class="diet-nut-label">
            <span>${esc(spec.label)}${goalKeys.has(spec.key) ? goalTag("목표") : ""}</span>
            <span class="muted" style="font-size:0.7rem;">${esc(spec.targetHint)}</span>
          </div>
          <div class="meter-track diet-track-ref">
            <div class="${fillClass}" style="width:${pct.toFixed(1)}%"></div>
            <span class="diet-ref-tick" style="left:${spec.targetLinePct}%" aria-hidden="true"></span>
          </div>
          <div class="metric-val-wrap num">
            <strong>${fmtNum(val, 2)}</strong>
            <span class="mini-pill ${toneClass === "is-attention" ? "is-warn" : toneClass === "is-positive" ? "is-good" : ""}">${esc(badge)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="diet-group-block">
      <div class="diet-group-head">
        <strong>${esc(title)}</strong>
        <span class="muted">${esc(dirHint)}</span>
      </div>
      <div class="diet-nut-list">${rows}</div>
    </div>
  `;
}

/** `goalKeys`: nutrients the profile marks as improvement goals (tagged "목표"). */
export function renderDietBalanceOverview(meal: Record<string, any>, goalKeys: Set<string> = new Set()): string {
  const overall = meal?.overall ?? {};
  const nuts = (overall.nutrients ?? {}) as Record<string, number | null>;
  const wk = meal?.weekday_vs_weekend?.weekday ?? {};
  const we = meal?.weekday_vs_weekend?.weekend ?? {};

  const leftHtml = `
    <div class="diet-balance-pane">
      ${renderNutrientGroup(tr("채워야 할 영양소", "Eat more of"), tr("↑ 높을수록 좋음 (5점 만점)", "↑ higher is better (out of 5)"), GOOD_HIGH_SPECS, nuts, goalKeys)}
      ${renderNutrientGroup(tr("줄여야 할 영양소", "Cut back on"), tr("↓ 낮을수록 좋음 (5점 만점)", "↓ lower is better (out of 5)"), KEEP_LOW_SPECS, nuts, goalKeys)}
    </div>
  `;

  const wkLnPct = wk.meal_count ? Math.round(((wk.late_night_count ?? 0) / wk.meal_count) * 100) : 0;
  const weLnPct = we.meal_count ? Math.round(((we.late_night_count ?? 0) / we.meal_count) * 100) : 0;
  const compareMetrics: Array<{
    label: string;
    wkText: string;
    weText: string;
    diffText: string;
    warnWeekend?: boolean;
  }> = [
    {
      label: tr("평균 식단점수", "Average meal score"),
      wkText: `${fmtNum(wk.avg_score, 2)}${tr("점", "")}`,
      weText: `${fmtNum(we.avg_score, 2)}${tr("점", "")}`,
      diffText:
        wk.avg_score != null && we.avg_score != null
          ? `${we.avg_score - wk.avg_score >= 0 ? "+" : ""}${(we.avg_score - wk.avg_score).toFixed(2)}`
          : "-",
      warnWeekend: wk.avg_score != null && we.avg_score != null && we.avg_score - wk.avg_score <= -0.1,
    },
    {
      label: tr("야식 빈도(비율)", "Late-night snacks (share)"),
      wkText: `${wk.late_night_count ?? 0}${tr("회", "")} (${wkLnPct}%)`,
      weText: `${we.late_night_count ?? 0}${tr("회", "")} (${weLnPct}%)`,
      diffText: `${weLnPct - wkLnPct >= 0 ? "+" : ""}${weLnPct - wkLnPct}%p`,
      warnWeekend: weLnPct > wkLnPct + 3,
    },
    {
      label: tr("정제탄수 ↓", "Refined carbs ↓"),
      wkText: fmtNum(wk.nutrients?.refined_carb, 2),
      weText: fmtNum(we.nutrients?.refined_carb, 2),
      diffText:
        wk.nutrients?.refined_carb != null && we.nutrients?.refined_carb != null
          ? `${we.nutrients.refined_carb - wk.nutrients.refined_carb >= 0 ? "+" : ""}${(we.nutrients.refined_carb - wk.nutrients.refined_carb).toFixed(2)}`
          : "-",
      warnWeekend:
        wk.nutrients?.refined_carb != null &&
        we.nutrients?.refined_carb != null &&
        we.nutrients.refined_carb - wk.nutrients.refined_carb >= 0.25,
    },
    {
      label: tr("단백질 ↑", "Protein ↑"),
      wkText: fmtNum(wk.nutrients?.protein, 2),
      weText: fmtNum(we.nutrients?.protein, 2),
      diffText:
        wk.nutrients?.protein != null && we.nutrients?.protein != null
          ? `${we.nutrients.protein - wk.nutrients.protein >= 0 ? "+" : ""}${(we.nutrients.protein - wk.nutrients.protein).toFixed(2)}`
          : "-",
      warnWeekend:
        wk.nutrients?.protein != null &&
        we.nutrients?.protein != null &&
        we.nutrients.protein - wk.nutrients.protein <= -0.2,
    },
    {
      label: tr("식이섬유 ↑", "Fiber ↑"),
      wkText: fmtNum(wk.nutrients?.fiber, 2),
      weText: fmtNum(we.nutrients?.fiber, 2),
      diffText:
        wk.nutrients?.fiber != null && we.nutrients?.fiber != null
          ? `${we.nutrients.fiber - wk.nutrients.fiber >= 0 ? "+" : ""}${(we.nutrients.fiber - wk.nutrients.fiber).toFixed(2)}`
          : "-",
      warnWeekend:
        wk.nutrients?.fiber != null &&
        we.nutrients?.fiber != null &&
        we.nutrients.fiber - wk.nutrients.fiber <= -0.1,
    },
  ];

  const compareRows = compareMetrics
    .map(
      (m) => `
      <tr>
        <th scope="row">${esc(m.label)}</th>
        <td class="num">${esc(m.wkText)}</td>
        <td class="num">${esc(m.weText)}</td>
        <td class="num"><span class="mini-pill ${m.warnWeekend ? "is-warn" : ""}">${esc(m.diffText)}</span></td>
      </tr>
    `,
    )
    .join("");

  const rightHtml = `
    <div class="diet-compare-pane">
      <div class="diet-group-head">
        <strong>${tr("평일 vs 주말 습관 비교", "Weekday vs weekend habits")}</strong>
        <span class="muted num">${tr(`평일 ${wk.meal_count ?? 0}끼 · 주말 ${we.meal_count ?? 0}끼`, `Weekday ${wk.meal_count ?? 0} meals · weekend ${we.meal_count ?? 0} meals`)}</span>
      </div>
      <div class="table-scroll-wrap">
        <table class="data-table weekday-compare-table">
          <thead>
            <tr>
              <th scope="col">${tr("비교 항목", "Measure")}</th>
              <th scope="col" class="num">${tr("평일", "Weekday")}</th>
              <th scope="col" class="num">${tr("주말", "Weekend")}</th>
              <th scope="col" class="num">${tr("주말 차이", "Weekend gap")}</th>
            </tr>
          </thead>
          <tbody>${compareRows}</tbody>
        </table>
      </div>
    </div>
  `;

  return `<div class="diet-balance-grid">${leftHtml}${rightHtml}</div>`;
}

export function renderDietPatternSummary(meal: Record<string, any>): string {
  const overall = meal?.overall ?? {};
  const mealCount = Math.max(Number(overall.meal_count ?? 0), 1);
  const tagCounts = Object.entries((meal?.trigger_tag_counts ?? {}) as Record<string, number>);
  const ew = meal?.eating_window ?? {};
  const satiety = Object.entries((meal?.satiety_counts ?? {}) as Record<string, number>);

  const maxTag = Math.max(...tagCounts.map(([, c]) => c), 1);
  const tagsHtml =
    tagCounts.length > 0
      ? `<div class="pattern-bar-list">${tagCounts
          .map(([tag, count]) => {
            const sharePct = Math.round((count / mealCount) * 100);
            const barW = (count / maxTag) * 100;
            const isTop = sharePct >= 30;
            return `
              <div class="pattern-row" ${tooltipAttr(TRIGGER_LABELS[tag] ?? tag, [tr(`전체 ${mealCount}끼 중 ${count}회 포함 (${sharePct}%)`, `In ${count} of ${mealCount} meals (${sharePct}%)`)])}>
                <span class="pattern-label">${esc(TRIGGER_LABELS[tag] ?? tag)}</span>
                <div class="meter-track"><div class="meter-fill ${isTop ? "is-attention" : ""}" style="width:${barW.toFixed(1)}%"></div></div>
                <span class="num muted pattern-val">${count}${tr("회", "×")} (${sharePct}%)</span>
              </div>
            `;
          })
          .join("")}</div>`
      : `<p class="empty-inline">${tr("반복 감지된 특이 원재료 태그가 없습니다.", "No recurring ingredient tags found.")}</p>`;

  // Eating Window visual bar (05:00..24:00 scale)
  let windowHtml = `<p class="empty-inline">${tr("식사 시각 데이터가 부족합니다.", "Not enough meal times.")}</p>`;
  if (ew.avg_first_hour != null && ew.avg_last_hour != null) {
    const startPct = Math.min(Math.max(((ew.avg_first_hour - 5) / 19) * 100, 0), 100);
    const endPct = Math.min(Math.max(((ew.avg_last_hour - 5) / 19) * 100, startPct + 4), 100);
    windowHtml = `
      <div class="window-summary-box">
        <div class="window-meta-row">
          <span class="num">${tr(
            `<strong>${fmtHour(ew.avg_first_hour)}</strong> 첫끼 ~ <strong>${fmtHour(ew.avg_last_hour)}</strong> 마지막끼`,
            `First meal <strong>${fmtHour(ew.avg_first_hour)}</strong> – last meal <strong>${fmtHour(ew.avg_last_hour)}</strong>`,
          )}</span>
          <span class="mini-pill ${ew.avg_span_hours >= 12 ? "is-warn" : "is-good"} num">${tr(`평균 ${fmtNum(ew.avg_span_hours, 1)}시간 창`, `${fmtNum(ew.avg_span_hours, 1)} h window on average`)}</span>
        </div>
        <div class="window-bar-track" aria-hidden="true">
          <div class="window-bar-fill" style="left:${startPct.toFixed(1)}%;width:${(endPct - startPct).toFixed(1)}%"></div>
        </div>
        <div class="window-axis-labels num muted">
          <span>05:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
        </div>
        <div class="muted num" style="font-size:0.75rem;margin-top:4px;">
          ${tr(
            `12시간 이상 섭취일 ${ew.over_12h_days ?? 0}일 / ${ew.measured_days ?? 0}일${ew.after_midnight_count ? ` · 자정 이후 기록 ${ew.after_midnight_count}회` : ""}`,
            `Eating over 12 h on ${ew.over_12h_days ?? 0} of ${ew.measured_days ?? 0} days${ew.after_midnight_count ? ` · ${ew.after_midnight_count} after midnight` : ""}`,
          )}
        </div>
      </div>
    `;
  }

  const totalSat = satiety.reduce((acc, [, v]) => acc + v, 0);
  const satietyHtml =
    satiety.length > 0
      ? `<div class="satiety-pill-row">${satiety
          .sort((a, b) => b[1] - a[1])
          .map(([lbl, cnt]) => {
            const pct = totalSat ? Math.round((cnt / totalSat) * 100) : 0;
            return `<span class="mini-pill ${lbl === "full" ? "is-warn" : lbl === "moderate" ? "is-good" : ""}">${esc(codeLabel("satiety", lbl))} ${cnt}${tr("회", "×")} (${pct}%)</span>`;
          })
          .join("")}</div>`
      : "";

  return `
    <div class="diet-pattern-stack">
      <div>
        <div class="diet-group-head">
          <strong>${tr("반복 등장한 식단 패턴 · 원재료", "Recurring patterns · ingredients")}</strong>
          <span class="muted">${tr("자주 겹치는 습관 Top", "Most frequent")}</span>
        </div>
        ${tagsHtml}
      </div>
      <div>
        <div class="diet-group-head">
          <strong>${tr("하루 식사 시간 창 &amp; 포만감", "Daily eating window &amp; fullness")}</strong>
          <span class="muted">${tr("공복 유지 여력", "Room for fasting")}</span>
        </div>
        ${windowHtml}
        ${satietyHtml}
      </div>
    </div>
  `;
}
