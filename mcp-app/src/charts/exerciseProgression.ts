import { BODY_PART_ORDER, esc, fmtInt, fmtNum, fmtSigned, tooltipAttr } from "./shared";

export interface ExerciseSeriesPoint {
  date: string;
  max_weight_kg: number;
  best_est_1rm_kg: number;
  total_volume_kg: number;
  sets: number;
  avg_rest_sec: number | null;
}

export interface ExerciseSeriesEntry {
  body_part: string;
  total_sets: number;
  sessions: number;
  max_weight_kg: number;
  best_est_1rm_kg: number;
  trend_pct: number | null;
  points: ExerciseSeriesPoint[];
  latest_sets: Array<{ weight_kg: number; reps: number; rest_sec: number | null }>;
}

export function renderExerciseExplorer(
  workout: { exercise_series?: Record<string, ExerciseSeriesEntry> },
  bodyPartFilter: string,
  selectedExercise: string | null,
  canUpdateContext: boolean,
  attachedContextId: string | null,
): string {
  const seriesMap = workout.exercise_series ?? {};
  const allEntries = Object.entries(seriesMap);
  if (allEntries.length === 0) {
    return '<p class="empty-inline">종목별 추이를 그릴 운동 기록이 없습니다.</p>';
  }

  const availableParts = Array.from(new Set(allEntries.map(([, v]) => v.body_part))).sort((a, b) => {
    const ia = BODY_PART_ORDER.indexOf(a as (typeof BODY_PART_ORDER)[number]);
    const ib = BODY_PART_ORDER.indexOf(b as (typeof BODY_PART_ORDER)[number]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const filterChips = ["전체", ...availableParts]
    .map((bp) => {
      const active = bodyPartFilter === bp;
      return `<button type="button" class="chip-toggle ex-filter-chip" data-ex-filter="${esc(bp)}" aria-pressed="${active}">${esc(bp)}</button>`;
    })
    .join("");

  const filtered = allEntries.filter(([, v]) => bodyPartFilter === "전체" || v.body_part === bodyPartFilter);
  const activeKey =
    selectedExercise && filtered.some(([k]) => k === selectedExercise)
      ? selectedExercise
      : filtered[0]?.[0] ?? allEntries[0][0];
  const activeData = seriesMap[activeKey];

  const listHtml = filtered
    .map(([name, info]) => {
      const isSelected = name === activeKey;
      const trendStr =
        info.trend_pct != null
          ? `<span class="ex-trend num ${info.trend_pct > 0 ? "is-up" : info.trend_pct < 0 ? "is-down" : ""}">${info.trend_pct > 0 ? "▲" : info.trend_pct < 0 ? "▼" : "—"} ${Math.abs(info.trend_pct).toFixed(1)}%</span>`
          : `<span class="ex-trend muted num">${info.sessions}회</span>`;
      return `
        <button type="button" class="ex-row" data-ex-select="${esc(name)}" aria-pressed="${isSelected}">
          <div class="ex-row-top">
            <span class="ex-name">${esc(name)}</span>
            ${trendStr}
          </div>
          <div class="ex-row-sub num muted">
            <span>${esc(info.body_part)} · ${info.sessions}세션 ${info.total_sets}세트</span>
            <span>1RM ${info.best_est_1rm_kg}kg</span>
          </div>
        </button>
      `;
    })
    .join("");

  // Detail Progression SVG
  let detailSvg = "";
  const pts = activeData?.points ?? [];
  if (pts.length >= 1) {
    const w = 420;
    const h = 188;
    const padL = 44;
    const padR = 18;
    const padT = 18;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseY = padT + plotH;

    const e1rms = pts.map((p) => p.best_est_1rm_kg);
    const maxWts = pts.map((p) => p.max_weight_kg);
    const allKg = [...e1rms, ...maxWts];
    const minK = Math.max(Math.min(...allKg) - 6, 0);
    const maxK = Math.max(...allKg) + 6;
    const spanK = Math.max(maxK - minK, 10);
    const maxVol = Math.max(...pts.map((p) => p.total_volume_kg), 100);

    const xP = (i: number) => (pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW);
    const yK = (v: number) => padT + (1 - (v - minK) / spanK) * plotH;

    let grid = "";
    for (const step of [0, 0.5, 1]) {
      const val = minK + spanK * step;
      const y = yK(val);
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid" />`;
      grid += `<text x="${padL - 8}" y="${(step === 0 ? y - 2 : y + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis">${val.toFixed(0)}</text>`;
    }

    const barW = pts.length === 1 ? 34 : Math.min(Math.max(plotW / pts.length * 0.45, 10), 26);
    const bars = pts
      .map((p, i) => {
        const bh = Math.max((p.total_volume_kg / maxVol) * (plotH * 0.55), 3);
        const cx = xP(i);
        return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(baseY - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" class="ex-vol-bar" />`;
      })
      .join("");

    const e1rmLine = pts.length >= 2
      ? `<polyline fill="none" class="ex-line-1rm" points="${pts.map((p, i) => `${xP(i).toFixed(1)},${yK(p.best_est_1rm_kg).toFixed(1)}`).join(" ")}" />`
      : "";
    const wtLine = pts.length >= 2
      ? `<polyline fill="none" class="ex-line-wt" points="${pts.map((p, i) => `${xP(i).toFixed(1)},${yK(p.max_weight_kg).toFixed(1)}`).join(" ")}" />`
      : "";

    const dots = pts
      .map((p, i) => {
        const cx = xP(i);
        const cy1 = yK(p.best_est_1rm_kg);
        const cy2 = yK(p.max_weight_kg);
        const tipTitle = `${activeKey} (${p.date})`;
        const tipLines = [
          `추정 1회 최대중량(1RM): ${p.best_est_1rm_kg}kg | 최고 무게: ${p.max_weight_kg}kg`,
          `총 볼륨: ${fmtInt(p.total_volume_kg)}kg (${p.sets}세트)${p.avg_rest_sec != null ? ` · 휴식 ${p.avg_rest_sec}초` : ""}`,
        ];
        return `
          <g ${tooltipAttr(tipTitle, tipLines)}>
            <circle cx="${cx.toFixed(1)}" cy="${cy2.toFixed(1)}" r="3.2" class="ex-dot-wt" />
            <circle cx="${cx.toFixed(1)}" cy="${cy1.toFixed(1)}" r="4.2" class="ex-dot-1rm" />
            <text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" class="chart-axis">${esc(p.date.slice(5))}</text>
          </g>
        `;
      })
      .join("");

    detailSvg = `
      <svg viewBox="0 0 ${w} ${h}" class="ex-svg" role="img" aria-label="${esc(activeKey)} 추정 1RM 및 최고 무게 추이 차트">
        ${grid}
        ${bars}
        ${wtLine}
        ${e1rmLine}
        ${dots}
      </svg>
    `;
  }

  const latestSets = activeData?.latest_sets ?? [];
  const setsPills = latestSets
    .map((s, idx) => `<span class="set-pill num">S${idx + 1}: ${s.weight_kg}kg×${s.reps}</span>`)
    .join("");

  const ctxId = `ex-${activeKey}`;
  const attached = attachedContextId === ctxId;
  const exSnippet = activeData
    ? `[종목 과부하 점검: ${activeKey} (${activeData.body_part})]\n수행: ${activeData.sessions}세션 ${activeData.total_sets}세트 | 최고 무게 ${activeData.max_weight_kg}kg | 최고 추정 1RM ${activeData.best_est_1rm_kg}kg${activeData.trend_pct != null ? ` (${fmtSigned(activeData.trend_pct, 1, "%")})` : ""}\n최근 세션(${pts[pts.length - 1]?.date ?? "-"}) 세트: ${latestSets.map((s) => `${s.weight_kg}kg×${s.reps}`).join(", ")}`
    : "";

  const attachBtn = canUpdateContext
    ? `<button type="button" class="btn btn-sm ${attached ? "btn-attached" : ""}" data-attach-ctx="${esc(ctxId)}" data-snippet="${esc(exSnippet)}">
        <span>${attached ? "종목 컨텍스트 첨부됨" : "이 종목 과부하 질문 첨부"}</span>
      </button>`
    : "";

  let exSummaryNote = "";
  if (activeData) {
    if (pts.length >= 2 && activeData.trend_pct != null) {
      if (activeData.trend_pct > 2) {
        exSummaryNote = `${activeData.sessions}세션 동안 추정 1회 최대중량이 +${activeData.trend_pct.toFixed(1)}% 올라 점진적 과부하가 잘 진행 중입니다.`;
      } else if (activeData.trend_pct < -2) {
        exSummaryNote = `${activeData.sessions}세션 기준 추정 최대중량이 ${activeData.trend_pct.toFixed(1)}% 내려가 피로 누적 또는 무게 조절이 필요합니다.`;
      } else {
        exSummaryNote = `${activeData.sessions}세션 동안 중량이 유사하게 유지 중입니다. 다음 세션에서 1~2회 반복을 늘려보세요.`;
      }
    } else {
      exSummaryNote = `아직 ${activeData.sessions}세션만 기록되어, 다음 세션이 쌓이면 성장 추세를 비교할 수 있습니다.`;
    }
  }

  return `
    <div class="ex-filter-row">${filterChips}</div>
    <div class="exercise-explorer">
      <div class="ex-list" role="listbox" aria-label="종목 선택">${listHtml}</div>
      <div class="ex-detail">
        <div class="ex-detail-head">
          <div>
            <strong style="font-size:0.9rem;">${esc(activeKey)}</strong>
            <span class="muted num" style="margin-left:6px;">추정 1회 최대중량(1RM) ${fmtNum(activeData?.best_est_1rm_kg, 1)}kg · 최고 ${fmtNum(activeData?.max_weight_kg, 1)}kg</span>
          </div>
          ${attachBtn}
        </div>
        ${exSummaryNote ? `<div class="ex-summary-note">${esc(exSummaryNote)}</div>` : ""}
        ${detailSvg}
        <div class="chart-legend" style="margin-top:2px;">
          <span class="legend-item"><span class="legend-swatch is-1rm"></span>추정 1회 최대중량(1RM)</span>
          <span class="legend-item"><span class="legend-swatch is-wt"></span>최고 무게</span>
          <span class="legend-item"><span class="legend-swatch is-volbar"></span>세션 볼륨</span>
        </div>
        ${
          setsPills
            ? `<div class="ex-latest-sets"><span class="muted" style="font-size:0.75rem;">최근 세션(${esc(pts[pts.length - 1]?.date ?? "-")})</span><div class="set-pill-strip">${setsPills}</div></div>`
            : ""
        }
      </div>
    </div>
  `;
}
