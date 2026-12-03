import { tr } from "../i18n";
import { esc, fmtInt, fmtNum, fmtSigned, FLAG_LABELS, TRIGGER_LABELS, tooltipAttr } from "./shared";

export interface SplitDeltaStats {
  with_avg_delta_kg: number | null;
  with_n: number;
  without_avg_delta_kg: number | null;
  without_n: number;
}

export interface DietDayStats {
  days: number;
  avg_score: number | null;
  protein: number | null;
  fiber: number | null;
  refined_carb: number | null;
  sodium: number | null;
  late_night_day_pct: number | null;
}

export interface CorrelationsPayload {
  next_day_weight_impact?: Record<string, SplitDeltaStats>;
  workout_vs_rest_diet?: {
    workout_days?: DietDayStats;
    rest_days?: DietDayStats;
  };
  workout_vs_rest_activity?: {
    workout_days?: { days: number; avg_steps: number | null; avg_active_kcal: number | null };
    rest_days?: { days: number; avg_steps: number | null; avg_active_kcal: number | null };
  };
  trigger_lag_rates?: {
    baseline_days?: number;
    baseline_rates?: Record<string, number>;
    symptom_groups?: Record<string, { days: number; rates: Record<string, number> }>;
  };
}

interface ImpactRow {
  key: string;
  readonly label: string;
  readonly withLabel: string;
  readonly withoutLabel: string;
}

type Pair = [ko: string, en: string];

function impactRow(key: string, label: Pair, withLabel: Pair, withoutLabel: Pair): ImpactRow {
  return {
    key,
    get label() {
      return tr(...label);
    },
    get withLabel() {
      return tr(...withLabel);
    },
    get withoutLabel() {
      return tr(...withoutLabel);
    },
  };
}

const BASE_IMPACT_ROWS: ImpactRow[] = [
  impactRow("late_night", ["야식 유무", "Late-night snack"], ["야식 O", "Snack"], ["야식 X", "None"]),
  impactRow("high_sodium", ["고나트륨(≥3.3)", "High sodium (≥3.3)"], ["고염 O", "Salty"], ["고염 X", "Not salty"]),
  impactRow("high_refined_carb", ["고정제탄수(≥3.8)", "High refined carbs (≥3.8)"], ["고정제 O", "High"], ["고정제 X", "Not high"]),
  impactRow("workout_day", ["운동 수행", "Workout"], ["운동일", "Workout day"], ["휴식일", "Rest day"]),
];

const OPTIONAL_IMPACT_ROWS: ImpactRow[] = [
  impactRow("high_activity", ["활동량(1만보↑)", "Activity (10k+ steps)"], ["1만보↑", "10k+"], ["1만보 미만", "Under 10k"]),
];

export function renderCorrelationsBoard(
  correlations: CorrelationsPayload | null | undefined,
  tab: "impact" | "triggers",
): string {
  if (!correlations) {
    return `<p class="empty-inline">${tr("교차 상관관계 데이터를 계산할 수 없습니다.", "Not enough data to compare.")}</p>`;
  }

  if (tab === "impact") {
    const impact = correlations.next_day_weight_impact ?? {};
    const activeRows = [
      ...BASE_IMPACT_ROWS,
      ...OPTIONAL_IMPACT_ROWS.filter((r) => (impact[r.key]?.with_n ?? 0) > 0),
    ];
    const allDeltas = activeRows.flatMap((r) => {
      const s = impact[r.key];
      return [s?.with_avg_delta_kg ?? 0, s?.without_avg_delta_kg ?? 0];
    });
    const maxAbs = Math.max(...allDeltas.map((v) => Math.abs(v)), 0.4);

    const w = 600;
    const rowH = 44;
    const startY = 28;
    const h = startY + activeRows.length * rowH + 24;
    const zeroX = 358;
    const halfW = 108;

    let rowsSvg = `
      <text x="${(zeroX - 10).toFixed(1)}" y="13" text-anchor="end" class="corr-dir-label is-down">${tr("← 가벼워짐 (체중 감소)", "← Lighter (weight down)")}</text>
      <text x="${(zeroX + 10).toFixed(1)}" y="13" text-anchor="start" class="corr-dir-label is-up">${tr("무거워짐 (체중 증가) →", "Heavier (weight up) →")}</text>
      <line x1="${zeroX.toFixed(1)}" y1="20" x2="${zeroX.toFixed(1)}" y2="${h - 22}" class="corr-zero-axis" />
      <text x="${zeroX.toFixed(1)}" y="${h - 6}" text-anchor="middle" class="chart-axis">${tr("변화 없음 (0.00kg)", "No change (0.00 kg)")}</text>
    `;

    activeRows.forEach((rowDef, idx) => {
      const stat = impact[rowDef.key];
      const yBase = startY + idx * rowH;
      rowsSvg += `<text x="4" y="${yBase + 20}" class="corr-row-label">${esc(rowDef.label)}</text>`;
      if (idx > 0) {
        rowsSvg += `<line x1="0" y1="${yBase - 4}" x2="${w}" y2="${yBase - 4}" class="chart-grid" />`;
      }

      const pairs: Array<{ label: string; val: number | null; n: number; yOff: number; isWith: boolean }> = [
        { label: rowDef.withLabel, val: stat?.with_avg_delta_kg ?? null, n: stat?.with_n ?? 0, yOff: 4, isWith: true },
        {
          label: rowDef.withoutLabel,
          val: stat?.without_avg_delta_kg ?? null,
          n: stat?.without_n ?? 0,
          yOff: 22,
          isWith: false,
        },
      ];

      for (const p of pairs) {
        const yBar = yBase + p.yOff;
        if (p.val == null || p.n === 0) {
          rowsSvg += `<text x="${zeroX + 6}" y="${yBar + 10}" class="chart-axis">${esc(p.label)} ${tr("(데이터 없음)", "(no data)")}</text>`;
          continue;
        }
        const barLen = Math.max((Math.abs(p.val) / maxAbs) * halfW, 3);
        const isPos = p.val > 0;
        const bx = isPos ? zeroX : zeroX - barLen;
        const barCls = p.isWith ? (isPos ? "div-bar-warn" : "div-bar-pos") : "div-bar-muted";
        const valText = `${p.label} ${fmtSigned(p.val, 2, "kg")} ${tr(`(${p.n}일 기준)`, `(${p.n} days)`)}`;
        const textX = isPos ? zeroX + barLen + 6 : zeroX - barLen - 6;
        const anchor = isPos ? "start" : "end";
        const tipTitle = `${rowDef.label} · ${p.label}`;
        const tipLines = [
          `${tr("다음 날 평균 체중 변화", "Average next-day weight change")}: ${fmtSigned(p.val, 2, "kg")}`,
          `${tr("비교 가능 일수", "Days compared")}: ${tr(`${p.n}일`, `${p.n}`)}`,
        ];

        rowsSvg += `
          <g ${tooltipAttr(tipTitle, tipLines)}>
            <rect x="${bx.toFixed(1)}" y="${yBar}" width="${barLen.toFixed(1)}" height="12" rx="3" class="${barCls}" />
            <text x="${textX.toFixed(1)}" y="${yBar + 9.5}" text-anchor="${anchor}" class="corr-bar-text">${esc(valText)}</text>
          </g>
        `;
      }
    });

    const woDiet = correlations.workout_vs_rest_diet?.workout_days;
    const restDiet = correlations.workout_vs_rest_diet?.rest_days;
    const woAct = correlations.workout_vs_rest_activity?.workout_days;
    const restAct = correlations.workout_vs_rest_activity?.rest_days;
    const compareChips: string[] = [];
    if (woDiet && restDiet) {
      compareChips.push(`
        <div class="corr-chip">
          <span class="muted">${tr(`운동일 식단 (${woDiet.days}일)`, `Meals on workout days (${woDiet.days} days)`)}</span>
          <strong class="num">${fmtNum(woDiet.avg_score, 2)}${tr("점", " pts")} · ${tr("단백질", "protein")} ${fmtNum(woDiet.protein, 2)} · ${tr("야식", "late-night")} ${fmtNum(woDiet.late_night_day_pct, 0)}%</strong>
        </div>
        <div class="corr-chip">
          <span class="muted">${tr(`비운동일 식단 (${restDiet.days}일)`, `Meals on rest days (${restDiet.days} days)`)}</span>
          <strong class="num">${fmtNum(restDiet.avg_score, 2)}${tr("점", " pts")} · ${tr("단백질", "protein")} ${fmtNum(restDiet.protein, 2)} · ${tr("야식", "late-night")} ${fmtNum(restDiet.late_night_day_pct, 0)}%</strong>
        </div>
      `);
    }
    if (woAct && restAct && (woAct.days > 0 || restAct.days > 0)) {
      compareChips.push(`
        <div class="corr-chip corr-chip-span">
          <span class="muted">${tr(`운동일 vs 휴식일 활동량 (${woAct.days}일 / ${restAct.days}일)`, `Activity, workout vs rest days (${woAct.days} / ${restAct.days} days)`)}</span>
          <strong class="num">${tr(
            `운동일 ${fmtInt(woAct.avg_steps)}보 (${fmtInt(woAct.avg_active_kcal)}kcal) · 휴식일 ${fmtInt(restAct.avg_steps)}보 (${fmtInt(restAct.avg_active_kcal)}kcal)`,
            `Workout days ${fmtInt(woAct.avg_steps)} steps (${fmtInt(woAct.avg_active_kcal)} kcal) · rest days ${fmtInt(restAct.avg_steps)} steps (${fmtInt(restAct.avg_active_kcal)} kcal)`,
          )}</strong>
        </div>
      `);
    }
    const compareStrip = compareChips.length
      ? `<div class="corr-compare-strip">${compareChips.join("")}</div>`
      : "";

    return `
      <div class="chart-scroll-wrap">
        <svg viewBox="0 0 ${w} ${h}" class="corr-svg" role="img" aria-label="${tr("조건별 익일 체중 변화(kg) 비교 차트", "Next-day weight change (kg) by condition")}">
          ${rowsSvg}
        </svg>
      </div>
      ${compareStrip}
    `;
  }

  // Tab: triggers (D-1/D-2 Trigger x Symptom Co-occurrence)
  const lag = correlations.trigger_lag_rates;
  const baseline = lag?.baseline_rates ?? {};
  const groups = lag?.symptom_groups ?? {};
  const anySym = groups.any_symptom;
  const symptomDays = anySym?.days ?? 0;

  if (!lag || symptomDays === 0) {
    return `<p class="empty-inline">${tr(
      "피로·스트레스·면역·피부 플래그가 감지된 피드백 기록이 없어 D-1/D-2 트리거 비교를 표시할 수 없습니다.",
      "No daily notes mention fatigue, stress, immunity or skin, so there's no D-1/D-2 trigger comparison to show.",
    )}</p>`;
  }

  const triggerOrder = [
    "late_night",
    "refined_carb_flour",
    "dairy",
    "fried_processed",
    "spicy_high_sodium",
    "caffeine",
    "alcohol",
  ].sort((a, b) => {
    const liftA = (anySym?.rates?.[a] ?? 0) - (baseline[a] ?? 0);
    const liftB = (anySym?.rates?.[b] ?? 0) - (baseline[b] ?? 0);
    return liftB - liftA || (anySym?.rates?.[b] ?? 0) - (anySym?.rates?.[a] ?? 0);
  });

  const rowsHtml = triggerOrder
    .map((trig) => {
      const symRate = anySym?.rates?.[trig] ?? 0;
      const baseRate = baseline[trig] ?? 0;
      const lift = symRate - baseRate;
      const liftLabel = `${lift >= 0 ? "+" : ""}${lift.toFixed(0)}%p`;
      const isElevated = lift >= 10 && symRate > 0;
      const tipTitle = `${TRIGGER_LABELS[trig] ?? trig}`;
      const tipLines = [
        tr(
          `증상 기록일 전날·이틀 전 포함률: ${symRate.toFixed(1)}% (${symptomDays}건 기준)`,
          `In meals 1–2 days before symptom days: ${symRate.toFixed(1)}% (${symptomDays} days)`,
        ),
        tr(`평소 식단 포함률: ${baseRate.toFixed(1)}% (${lag.baseline_days ?? 0}일 기준)`, `In meals usually: ${baseRate.toFixed(1)}% (${lag.baseline_days ?? 0} days)`),
        `${tr("평소 대비 차이", "Difference from usual")}: ${liftLabel}`,
      ];

      return `
        <div class="lag-row" ${tooltipAttr(tipTitle, tipLines)}>
          <div class="lag-label">${esc(TRIGGER_LABELS[trig] ?? trig)}</div>
          <div class="lag-bars">
            <div class="lag-bar-line">
              <div class="lag-track"><div class="lag-fill-sym ${isElevated ? "is-elevated" : ""}" style="width:${Math.min(symRate, 100)}%"></div></div>
              <span class="num lag-pct">${symRate.toFixed(0)}%</span>
            </div>
            <div class="lag-bar-line">
              <div class="lag-track is-base"><div class="lag-fill-base" style="width:${Math.min(baseRate, 100)}%"></div></div>
              <span class="num lag-pct muted">${baseRate.toFixed(0)}%</span>
            </div>
          </div>
          <span class="lag-lift num ${isElevated ? "is-elevated" : ""}" title="${tr("평소 식단 대비 증감", "Change vs. usual meals")}">${esc(liftLabel)}</span>
        </div>
      `;
    })
    .join("");

  const subFlags = Object.entries(groups)
    .filter(([k]) => k !== "any_symptom")
    .map(([k, v]) => `<span class="mini-pill">${esc(FLAG_LABELS[k] ?? k)} ${tr(`${v.days}일`, `${v.days} days`)}</span>`)
    .join("");

  return `
    <div class="lag-head-meta">
      <span class="chart-legend">
        <span class="legend-item"><span class="legend-swatch is-sym"></span>${tr(`증상 전 1~2일 포함률 (${symptomDays}건)`, `1–2 days before symptoms (${symptomDays})`)}</span>
        <span class="legend-item"><span class="legend-swatch is-base"></span>${tr("평소 식단 포함률", "Usual meals")}</span>
      </span>
      <div class="lag-flag-pills">${subFlags}</div>
    </div>
    <div class="lag-list">${rowsHtml}</div>
    <p class="muted" style="margin:8px 0 0;font-size:0.76rem;">${tr(
      "※ 평소보다 높게(+) 올라간 항목일수록 위쪽에 정렬됩니다. 소표본에서는 참고용 가설로 확인하세요.",
      "※ Items that rise most above usual (+) are listed first. With few days, treat them as hypotheses.",
    )}</p>
  `;
}
