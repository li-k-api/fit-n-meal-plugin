import { codeLabel, tr } from "../i18n";
import { BODY_PART_ORDER, esc, fmtInt, fmtNum, tooltipAttr } from "./shared";
import { goalTag } from "../profileGoals";

export interface SessionDetail {
  date: string;
  duration_min: number | null;
  condition: string;
  total_sets: number;
  total_volume_kg: number;
  avg_rest_sec: number | null;
  body_parts: string[];
  body_part_sets: Record<string, number>;
  primary_body_part: string;
  start_time?: string | null;
  end_time?: string | null;
  session_title?: string | null;
  from_watch?: boolean;
}

export interface WeeklySplitMatrix {
  body_parts: string[];
  weeks: Array<{
    week_key: string;
    label: string;
    total_sets: number;
    total_volume_kg: number;
    cells: Record<string, { sets: number; volume_kg: number; days: number }>;
  }>;
}

export interface RestAnalytics {
  measured_sets?: number;
  mean_sec?: number | null;
  median_sec?: number | null;
  p90_sec?: number | null;
  buckets?: {
    under_60s?: number;
    "60_to_120s"?: number;
    "120_to_180s"?: number;
    over_180s?: number;
  };
  target_compliance?: {
    measured_sets: number;
    within_target_15pct_count: number;
    compliance_pct: number;
  } | null;
}

export function renderFatigueRestChart(workout: {
  sessions_detail?: SessionDetail[];
  rest_analytics?: RestAnalytics;
}): string {
  const sessions = (workout.sessions_detail ?? []).filter((s) => s.avg_rest_sec != null);
  const rest = workout.rest_analytics ?? {};

  const w = 400;
  const h = 232;
  const padL = 48;
  const padR = 16;
  const padT = 24;
  const padB = 42;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  let scatterSvg = "";
  if (sessions.length > 0) {
    const rests = sessions.map((s) => s.avg_rest_sec as number);
    const vols = sessions.map((s) => s.total_volume_kg);
    const minR = Math.max(Math.min(...rests, 60) - 15, 0);
    const maxR = Math.max(...rests, 150) + 15;
    const minV = 0;
    const maxV = Math.max(...vols, 12000) * 1.12;

    const xR = (r: number) => padL + ((r - minR) / Math.max(maxR - minR, 20)) * plotW;
    const yV = (v: number) => padT + (1 - (v - minV) / Math.max(maxV - minV, 1000)) * plotH;

    // Fatigue guide zone (>= 120s & >= 10,000kg)
    const x120 = Math.min(Math.max(xR(120), padL), w - padR);
    const y10k = Math.min(Math.max(yV(10000), padT), padT + plotH);
    const zoneW = Math.max(w - padR - x120, 0);
    const zoneH = Math.max(y10k - padT, 0);

    if (zoneW > 8 && zoneH > 8) {
      scatterSvg += `<rect x="${x120.toFixed(1)}" y="${padT}" width="${zoneW.toFixed(1)}" height="${zoneH.toFixed(1)}" class="fatigue-zone-box" />`;
      scatterSvg += `<text x="${(w - padR - 4).toFixed(1)}" y="${padT + 11}" text-anchor="end" class="fatigue-zone-label">${tr("피로 주의 구역 (1만kg↑ · 2분↑)", "Fatigue zone (10t+ · 2 min+)")}</text>`;
    }

    scatterSvg += `<text x="${padL}" y="12" class="chart-axis-title">${tr("세션 총 볼륨 (톤)", "Session volume (t)")}</text>`;

    for (const vStep of [0, maxV * 0.5, maxV]) {
      const y = yV(vStep);
      scatterSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid" />`;
      scatterSvg += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis">${(vStep / 1000).toFixed(0)}t</text>`;
    }
    for (const rStep of [Math.round(minR), 120, Math.round(maxR)]) {
      if (rStep < minR || rStep > maxR) continue;
      const x = xR(rStep);
      scatterSvg += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" class="chart-grid" />`;
      scatterSvg += `<text x="${x.toFixed(1)}" y="${padT + plotH + 13}" text-anchor="middle" class="chart-axis">${rStep}${tr("초", "s")}</text>`;
    }
    scatterSvg += `<text x="${(padL + plotW / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle" class="chart-axis-title">${tr("세트 간 평균 휴식시간 (초)", "Average rest between sets (s)")}</text>`;

    for (const s of sessions) {
      const cx = xR(s.avg_rest_sec as number);
      const cy = yV(s.total_volume_kg);
      const radius = Math.min(Math.max(4.5 + (s.total_sets - 10) * 0.28, 4.5), 10);
      const titlePart = s.session_title ? s.session_title : codeLabel("body_part", s.primary_body_part);
      const tipTitle = `${s.date} · ${titlePart} (${codeLabel("condition", s.condition)})`;
      const timeRange = s.start_time && s.end_time ? tr(`${s.start_time}~${s.end_time}`, `${s.start_time}–${s.end_time}`) : (s.start_time ?? "");
      const metaBits = [timeRange ? tr(`시간: ${timeRange}`, `Time: ${timeRange}`) : "", s.from_watch ? tr("워치 측정", "Watch") : ""].filter(Boolean);
      const tipLines = [
        ...(metaBits.length ? [metaBits.join(" · ")] : []),
        tr(`총 볼륨: ${fmtInt(s.total_volume_kg)}kg (${s.total_sets}세트)`, `Total volume: ${fmtInt(s.total_volume_kg)} kg (${s.total_sets} sets)`),
        tr(`평균 실제휴식: ${fmtNum(s.avg_rest_sec, 1)}초`, `Average actual rest: ${fmtNum(s.avg_rest_sec, 1)} s`),
        `${tr("수행 부위", "Body parts")}: ${s.body_parts.map((bp) => codeLabel("body_part", bp)).join(", ")}`,
        tr("클릭하면 해당일 상세가 열립니다", "Click to open that day"),
      ];
      const attrs = `data-select-date="${esc(s.date)}" role="button" tabindex="0" aria-label="${esc(tipTitle)}" ${tooltipAttr(tipTitle, tipLines)}`;

      if (s.condition === "tired") {
        const r = radius + 1.5;
        scatterSvg += `<polygon points="${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx - r).toFixed(1)},${(cy + r * 0.85).toFixed(1)} ${(cx + r).toFixed(1)},${(cy + r * 0.85).toFixed(1)}" class="bubble-tired" ${attrs} />`;
      } else if (s.condition === "refreshed") {
        scatterSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" class="bubble-ok" ${attrs} />`;
      } else {
        scatterSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" class="bubble-unknown" ${attrs} />`;
      }
    }
  } else {
    scatterSvg = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" class="chart-axis">${tr("실제 휴식시간 기록이 없습니다.", "No actual rest times recorded.")}</text>`;
  }

  // Right: Rest Buckets
  const buckets = rest.buckets ?? {};
  const bucketDefs = [
    { label: tr("< 60초", "< 60 s"), val: buckets.under_60s ?? 0 },
    { label: tr("60~120초", "60–120 s"), val: buckets["60_to_120s"] ?? 0 },
    { label: tr("120~180초", "120–180 s"), val: buckets["120_to_180s"] ?? 0 },
    { label: tr("> 180초", "> 180 s"), val: buckets.over_180s ?? 0 },
  ];
  const totalMeasured = Math.max(
    bucketDefs.reduce((acc, b) => acc + b.val, 0),
    1,
  );
  const maxBucket = Math.max(...bucketDefs.map((b) => b.val), 1);

  const bucketsHtml = bucketDefs
    .map((b) => {
      const pct = (b.val / totalMeasured) * 100;
      const barW = (b.val / maxBucket) * 100;
      return `
        <div class="rest-bucket-row">
          <span class="num">${esc(b.label)}</span>
          <div class="meter-track"><div class="meter-fill" style="width:${barW.toFixed(1)}%"></div></div>
          <span class="num muted">${b.val} (${pct.toFixed(0)}%)</span>
        </div>
      `;
    })
    .join("");

  const comp = rest.target_compliance;
  const compLine = comp
    ? tr(
        `목표 준수율 <strong>${comp.compliance_pct}%</strong> (${comp.within_target_15pct_count}/${comp.measured_sets}세트)`,
        `Within target <strong>${comp.compliance_pct}%</strong> (${comp.within_target_15pct_count}/${comp.measured_sets} sets)`,
      )
    : tr("목표 휴식시간 기록 없음", "No target rest times recorded");

  return `
    <div class="fatigue-split">
      <div class="fatigue-scatter-pane">
        <div class="chart-scroll-wrap">
          <svg viewBox="0 0 ${w} ${h}" class="fatigue-svg" role="img" aria-label="${tr("세션 총 볼륨 대 평균 실제 휴식시간 및 운동후 컨디션 산점도", "Session volume vs. average actual rest, by post-workout condition")}">
            ${scatterSvg}
          </svg>
        </div>
        <div class="chart-legend" style="margin-top:4px;flex-wrap:wrap;">
          <span class="legend-item"><span class="legend-dot is-ok"></span>${codeLabel("condition", "refreshed")}</span>
          <span class="legend-item"><span class="legend-tri is-tired"></span>${codeLabel("condition", "tired")}</span>
          <span class="legend-item"><span class="legend-dot is-unknown"></span>${codeLabel("condition", "unknown")}</span>
          <span class="muted" style="font-size:0.72rem;">${tr("· 도형 크기 = 세트 수", "· size = number of sets")}</span>
        </div>
      </div>
      <div class="fatigue-hist-pane">
        <div class="rest-kpi-row">
          <div><span class="muted">${tr("중앙값", "Median")}</span><strong class="num">${rest.median_sec ?? "-"}${tr("초", " s")}</strong></div>
          <div><span class="muted">${tr("상위 90%", "90th pct")}</span><strong class="num">${rest.p90_sec ?? "-"}${tr("초", " s")}</strong></div>
        </div>
        <div class="rest-bucket-list">${bucketsHtml}</div>
        <div class="muted" style="margin-top:8px;font-size:0.78rem;">${compLine}</div>
      </div>
    </div>
  `;
}

export function renderWeeklySplitChart(
  workout: {
    weekly_body_part_matrix?: WeeklySplitMatrix;
    body_parts?: Record<string, { sets: number; set_share_pct: number; volume_kg: number; volume_share_pct: number; days: number }>;
  },
  metric: "sets" | "volume",
  /** Body parts the profile marks as focus (tagged "중점"). */
  focusParts: Set<string> = new Set(),
): string {
  const matrix = workout.weekly_body_part_matrix;
  const bpMap = workout.body_parts ?? {};

  let matrixHtml = "";
  if (matrix && matrix.weeks && matrix.weeks.length > 0) {
    const allCellVals = matrix.weeks.flatMap((wk) =>
      matrix.body_parts.map((bp) => (metric === "sets" ? wk.cells[bp]?.sets ?? 0 : wk.cells[bp]?.volume_kg ?? 0)),
    );
    const maxVal = Math.max(...allCellVals, 1);

    const headCols = matrix.weeks
      .map((wk) => `<th scope="col" class="num">${esc(wk.label.split(" ")[0])}<span class="wk-sub">${esc(wk.label.split(" ")[1] ?? "")}</span></th>`)
      .join("");

    const bodyRows = matrix.body_parts
      .map((bp) => {
        const cells = matrix.weeks
          .map((wk) => {
            const c = wk.cells[bp] ?? { sets: 0, volume_kg: 0, days: 0 };
            const val = metric === "sets" ? c.sets : c.volume_kg;
            const ratio = val / maxVal;
            const tier = val === 0 ? "split-empty" : ratio >= 0.68 ? "split-high" : ratio >= 0.34 ? "split-mid" : "split-low";
            const text = val === 0 ? "—" : metric === "sets" ? `${c.sets}` : `${(c.volume_kg / 1000).toFixed(1)}t`;
            const tipTitle = `${wk.label} · ${codeLabel("body_part", bp)}`;
            const tipLines = [
              val === 0
                ? tr("해당 주간 수행 기록 없음 (공백)", "Nothing this week (gap)")
                : tr(`${c.sets}세트 · ${fmtInt(c.volume_kg)}kg · ${c.days}일`, `${c.sets} sets · ${fmtInt(c.volume_kg)} kg · ${c.days} days`),
            ];
            return `<td class="split-cell ${tier}" ${tooltipAttr(tipTitle, tipLines)}><span class="num">${text}</span></td>`;
          })
          .join("");
        return `<tr><th scope="row">${esc(codeLabel("body_part", bp))}${focusParts.has(bp) ? goalTag("중점") : ""}</th>${cells}</tr>`;
      })
      .join("");

    matrixHtml = `
      <div class="table-scroll-wrap" tabindex="0" role="region" aria-label="${tr("주차별 부위 분할 히트맵", "Weekly body-part split heatmap")}">
        <table class="split-table">
          <caption class="visually-hidden">${tr(
            `주차별 부위별 ${metric === "sets" ? "세트 수" : "볼륨(kg)"} 분포`,
            `${metric === "sets" ? "Sets" : "Volume (kg)"} by body part and week`,
          )}</caption>
          <thead>
            <tr><th scope="col">${tr("부위", "Body part")}</th>${headCols}</tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `;
  } else {
    matrixHtml = `<p class="empty-inline">${tr("주차별 분할 데이터가 없습니다.", "No weekly split data.")}</p>`;
  }

  // Dual Share Comparison: Set Share (%) vs Volume Share (%)
  const orderedParts = Object.entries(bpMap).sort(([a], [b]) => {
    const ia = BODY_PART_ORDER.indexOf(a as (typeof BODY_PART_ORDER)[number]);
    const ib = BODY_PART_ORDER.indexOf(b as (typeof BODY_PART_ORDER)[number]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const maxShare = Math.max(
    ...orderedParts.flatMap(([, info]) => [info.set_share_pct ?? 0, info.volume_share_pct ?? 0]),
    30,
  );

  const shareRows = orderedParts
    .map(([bp, info]) => {
      const setW = (info.set_share_pct / maxShare) * 100;
      const volW = (info.volume_share_pct / maxShare) * 100;
      const tipTitle = tr(`${codeLabel("body_part", bp)} 비중 비교`, `${codeLabel("body_part", bp)}: share comparison`);
      const tipLines = [
        tr(`세트 비중: ${info.set_share_pct}% (${info.sets}세트, ${info.days}일)`, `Set share: ${info.set_share_pct}% (${info.sets} sets, ${info.days} days)`),
        tr(`볼륨 비중: ${info.volume_share_pct}% (${fmtInt(info.volume_kg)}kg)`, `Volume share: ${info.volume_share_pct}% (${fmtInt(info.volume_kg)} kg)`),
      ];
      return `
        <div class="dual-bar-row" ${tooltipAttr(tipTitle, tipLines)}>
          <span class="dual-bp">${esc(codeLabel("body_part", bp))}</span>
          <div class="dual-tracks">
            <div class="dual-line">
              <div class="meter-track"><div class="meter-fill is-sets" style="width:${setW.toFixed(1)}%"></div></div>
              <span class="num dual-pct">${info.set_share_pct}%</span>
            </div>
            <div class="dual-line">
              <div class="meter-track"><div class="meter-fill is-vol" style="width:${volW.toFixed(1)}%"></div></div>
              <span class="num dual-pct muted">${info.volume_share_pct}%</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    ${matrixHtml}
    <div class="dual-share-block">
      <div class="dual-share-head">
        <span style="font-size:0.8rem;font-weight:700;">${tr("세트 비중(%) vs 볼륨 비중(%)", "Set share (%) vs volume share (%)")}</span>
        <span class="chart-legend">
          <span class="legend-item"><span class="legend-swatch is-sets"></span>${tr("세트 %", "Sets %")}</span>
          <span class="legend-item"><span class="legend-swatch is-vol"></span>${tr("볼륨 %", "Volume %")}</span>
        </span>
      </div>
      <div class="dual-bar-list">${shareRows}</div>
      <p class="muted" style="margin:8px 0 0;font-size:0.74rem;">${tr(
        "※ 볼륨%가 세트%보다 훨씬 크면 고중량 위주(예: 하체), 반대면 저중량·고립 운동 비중이 높은 부위입니다.",
        "※ Volume % well above set % means heavy work (e.g. legs); the reverse means lighter, isolation-heavy work.",
      )}</p>
    </div>
  `;
}
