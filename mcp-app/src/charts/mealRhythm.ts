import { codeLabel, tr } from "../i18n";
import { esc, fmtHour, fmtNum, TRIGGER_LABELS, tooltipAttr } from "./shared";

export interface MealEvent {
  date: string;
  time: string;
  hour_float: number | null;
  weekday_idx: number | null;
  meal_type: string;
  meal_style: string;
  score: number | null;
  nutrients?: Record<string, number | null>;
  satiety?: string;
  trigger_tags: string[];
  food: string;
}

const WEEKDAY_PAIRS: Array<[string, string]> = [
  ["월", "Mon"],
  ["화", "Tue"],
  ["수", "Wed"],
  ["목", "Thu"],
  ["금", "Fri"],
  ["토", "Sat"],
  ["일", "Sun"],
];
/** Weekday short names in the current language, Monday first. */
const weekdayLabel = (i: number) => tr(...WEEKDAY_PAIRS[i]);

function scoreTierClass(score: number | null): string {
  if (score == null) return "is-neutral";
  if (score >= 3.3) return "is-good";
  if (score >= 2.6) return "is-mid";
  return "is-low";
}

function renderMealGlyph(cx: number, cy: number, mealType: string, cls: string, extraAttrs: string): string {
  if (mealType === "late_night") {
    // Triangle
    return `<polygon points="${cx.toFixed(1)},${(cy - 5).toFixed(1)} ${(cx - 4.8).toFixed(1)},${(cy + 4).toFixed(1)} ${(cx + 4.8).toFixed(1)},${(cy + 4).toFixed(1)}" class="rhythm-glyph ${cls}" ${extraAttrs} />`;
  }
  if (mealType === "snack") {
    // Diamond
    return `<polygon points="${cx.toFixed(1)},${(cy - 4.8).toFixed(1)} ${(cx + 4.8).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + 4.8).toFixed(1)} ${(cx - 4.8).toFixed(1)},${cy.toFixed(1)}" class="rhythm-glyph ${cls}" ${extraAttrs} />`;
  }
  // Regular meal circle
  return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.1" class="rhythm-glyph ${cls}" ${extraAttrs} />`;
}

export function renderMealRhythmChart(events: MealEvent[], mode: "date" | "weekday"): string {
  const timed = (events ?? []).filter((e) => e.hour_float != null);
  if (timed.length === 0) {
    return `<p class="empty-inline">${tr("식사 시간 정보가 포함된 식단 기록이 없습니다.", "No meals with a recorded time.")}</p>`;
  }

  const w = 640;
  const h = 282;
  const padL = 44;
  const scatterR = 492;
  const histL = 514;
  const histR = 626;
  const padT = 16;
  const padB = 30;
  const plotH = h - padT - padB;
  const scatterW = scatterR - padL;

  const yHour = (hr: number) => padT + (Math.min(Math.max(hr, 0), 24) / 24) * plotH;

  // Late-night danger shading: 00:00..02:00 and 21:00..24:00
  const y2 = yHour(2);
  const y21 = yHour(21);
  const y24 = yHour(24);
  const zonesSvg = `
    <rect x="${padL}" y="${padT}" width="${scatterW}" height="${(y2 - padT).toFixed(1)}" class="rhythm-danger-band" />
    <rect x="${padL}" y="${y21.toFixed(1)}" width="${scatterW}" height="${(y24 - y21).toFixed(1)}" class="rhythm-danger-band" />
    <text x="${(padL + 6).toFixed(1)}" y="${(padT + 11.5).toFixed(1)}" text-anchor="start" class="rhythm-zone-label">${tr("새벽 야식 (00~02시)", "After midnight (00–02)")}</text>
    <text x="${(padL + 6).toFixed(1)}" y="${(yHour(8) + 3).toFixed(1)}" text-anchor="start" class="rhythm-band-hint">${codeLabel("meal_type", "breakfast")}</text>
    <text x="${(padL + 6).toFixed(1)}" y="${(yHour(12.5) + 3).toFixed(1)}" text-anchor="start" class="rhythm-band-hint">${codeLabel("meal_type", "lunch")}</text>
    <text x="${(padL + 6).toFixed(1)}" y="${(yHour(19) + 3).toFixed(1)}" text-anchor="start" class="rhythm-band-hint">${codeLabel("meal_type", "dinner")}</text>
    <text x="${(padL + 6).toFixed(1)}" y="${(y21 + 12).toFixed(1)}" text-anchor="start" class="rhythm-zone-label">${tr("야식 주의 구간 (21시 이후)", "Late-night zone (after 21:00)")}</text>
  `;

  // Horizontal hour grid lines
  let gridSvg = "";
  for (const hr of [0, 6, 9, 12, 15, 18, 21, 24]) {
    const y = yHour(hr);
    gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${scatterR}" y2="${y.toFixed(1)}" class="chart-grid" />`;
    gridSvg += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis">${String(hr).padStart(2, "0")}:00</text>`;
  }

  let columnsSvg = "";
  let pointsSvg = "";

  if (mode === "date") {
    const dates = Array.from(new Set(timed.map((e) => e.date))).sort();
    const stepX = dates.length > 1 ? scatterW / dates.length : scatterW;
    const xByDate = new Map(dates.map((d, i) => [d, padL + (i + 0.5) * stepX]));

    // Daily eating window connector lines (>= 05:00)
    for (const d of dates) {
      const cx = xByDate.get(d)!;
      const dayHours = timed
        .filter((e) => e.date === d && (e.hour_float as number) >= 5.0)
        .map((e) => e.hour_float as number);
      if (dayHours.length >= 2) {
        const minH = Math.min(...dayHours);
        const maxH = Math.max(...dayHours);
        columnsSvg += `<line x1="${cx.toFixed(1)}" y1="${yHour(minH).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yHour(maxH).toFixed(1)}" class="rhythm-window-line" />`;
      }
    }

    const labelEvery = dates.length > 16 ? 2 : 1;
    dates.forEach((d, idx) => {
      if (idx % labelEvery === 0 || idx === dates.length - 1) {
        columnsSvg += `<text x="${xByDate.get(d)!.toFixed(1)}" y="${h - 8}" text-anchor="middle" class="chart-axis">${esc(d.slice(5))}</text>`;
      }
    });

    for (const ev of timed) {
      const cx = xByDate.get(ev.date) ?? padL;
      const cy = yHour(ev.hour_float as number);
      const cls = scoreTierClass(ev.score);
      const tipTitle = `${ev.date} ${ev.time} · ${codeLabel("meal_type", ev.meal_type)}`;
      const tags = ev.trigger_tags.map((t) => TRIGGER_LABELS[t] ?? t).join(", ");
      const tipLines = [
        tr(
          `점수: ${fmtNum(ev.score, 2)}점 | 방식: ${codeLabel("meal_style", ev.meal_style)}`,
          `Score: ${fmtNum(ev.score, 2)} | source: ${codeLabel("meal_style", ev.meal_style)}`,
        ),
        `${tr("메뉴", "Food")}: ${ev.food}`,
        tags ? `${tr("트리거", "Triggers")}: ${tags}` : "",
        tr("클릭하면 해당 날짜 상세가 열립니다", "Click to open that day"),
      ];
      const attrs = `data-select-date="${esc(ev.date)}" role="button" tabindex="0" aria-label="${esc(`${tipTitle} ${ev.food}`)}" ${tooltipAttr(tipTitle, tipLines)}`;
      pointsSvg += renderMealGlyph(cx, cy, ev.meal_type, cls, attrs);
    }
  } else {
    const stepX = scatterW / 7;
    const xByWd = (wd: number) => padL + (wd + 0.5) * stepX;

    WEEKDAY_PAIRS.map((_, i) => weekdayLabel(i)).forEach((lbl, wd) => {
      const cx = xByWd(wd);
      columnsSvg += `<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${y24.toFixed(1)}" class="chart-grid" />`;
      columnsSvg += `<text x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle" class="chart-axis">${lbl}</text>`;
    });

    // Deterministic slight horizontal jitter within same weekday + hour bucket so points don't overlap completely
    const slotCounts = new Map<string, number>();
    for (const ev of timed) {
      const wd = ev.weekday_idx ?? 0;
      const bucketKey = `${wd}-${Math.round((ev.hour_float as number) * 2)}`;
      const seen = slotCounts.get(bucketKey) ?? 0;
      slotCounts.set(bucketKey, seen + 1);
      const offset = ((seen % 5) - 2) * 5.2;
      const cx = xByWd(wd) + offset;
      const cy = yHour(ev.hour_float as number);
      const cls = scoreTierClass(ev.score);
      const tipTitle = `${tr(`${weekdayLabel(wd)}요일`, weekdayLabel(wd))} (${ev.date}) ${ev.time} · ${codeLabel("meal_type", ev.meal_type)}`;
      const tipLines = [
        tr(
          `점수: ${fmtNum(ev.score, 2)}점 | 방식: ${codeLabel("meal_style", ev.meal_style)}`,
          `Score: ${fmtNum(ev.score, 2)} | source: ${codeLabel("meal_style", ev.meal_style)}`,
        ),
        `${tr("메뉴", "Food")}: ${ev.food}`,
      ];
      const attrs = `data-select-date="${esc(ev.date)}" role="button" tabindex="0" aria-label="${esc(`${tipTitle} ${ev.food}`)}" ${tooltipAttr(tipTitle, tipLines)}`;
      pointsSvg += renderMealGlyph(cx, cy, ev.meal_type, cls, attrs);
    }
  }

  // Right-side 24h Density Histogram (12 x 2-hour buckets)
  const buckets = Array.from({ length: 12 }, (_, idx) => ({
    startHr: idx * 2,
    regular: 0,
    snackLate: 0,
  }));
  for (const ev of timed) {
    const bIdx = Math.min(Math.floor((ev.hour_float as number) / 2), 11);
    if (ev.meal_type === "snack" || ev.meal_type === "late_night") {
      buckets[bIdx].snackLate += 1;
    } else {
      buckets[bIdx].regular += 1;
    }
  }
  const maxBucket = Math.max(...buckets.map((b) => b.regular + b.snackLate), 1);
  const histW = histR - histL - 18;
  const binH = plotH / 12;

  let histSvg = `
    <text x="${histL}" y="${padT - 3}" class="chart-axis">${tr("시간대 밀도 (끼니)", "Meals per hour")}</text>
    <line x1="${histL}" y1="${padT}" x2="${histL}" y2="${y24.toFixed(1)}" class="chart-axis-line" />
  `;
  for (const b of buckets) {
    const total = b.regular + b.snackLate;
    const by = yHour(b.startHr) + 2;
    const bh = Math.max(binH - 4, 6);
    const regW = (b.regular / maxBucket) * histW;
    const snkW = (b.snackLate / maxBucket) * histW;
    const tipTitle = `${String(b.startHr).padStart(2, "0")}:00 ~ ${String(b.startHr + 2).padStart(2, "0")}:00`;
    const tipLines = [tr(`총 ${total}회 (본식 ${b.regular} · 간식/야식 ${b.snackLate})`, `${total} total (meals ${b.regular} · snacks/late-night ${b.snackLate})`)];

    histSvg += `<g ${tooltipAttr(tipTitle, tipLines)}>`;
    if (regW > 0) {
      histSvg += `<rect x="${histL}" y="${by.toFixed(1)}" width="${regW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" class="rhythm-hist-reg" />`;
    }
    if (snkW > 0) {
      histSvg += `<rect x="${(histL + regW).toFixed(1)}" y="${by.toFixed(1)}" width="${snkW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" class="rhythm-hist-snk" />`;
    }
    if (total > 0) {
      histSvg += `<text x="${(histL + regW + snkW + 4).toFixed(1)}" y="${(by + bh / 2 + 3.5).toFixed(1)}" class="chart-axis">${total}</text>`;
    }
    histSvg += `</g>`;
  }

  return `
    <div class="chart-scroll-wrap">
      <svg viewBox="0 0 ${w} ${h}" class="meal-rhythm-svg" role="img" aria-label="${tr("24시간 식사 리듬 및 시간대별 간식·야식 밀도 매트릭스", "24-hour meal rhythm with snack and late-night density by hour")}">
        ${zonesSvg}
        ${gridSvg}
        ${columnsSvg}
        ${pointsSvg}
        ${histSvg}
      </svg>
    </div>
    <div class="rhythm-legend-footer">
      <span class="chart-legend">
        <strong>${tr("모양:", "Shape:")}</strong>
        <span>● ${tr("본식", "Meal")}</span>
        <span>◆ ${codeLabel("meal_type", "snack")}</span>
        <span>▲ ${codeLabel("meal_type", "late_night")}</span>
      </span>
      <span class="chart-legend">
        <strong>${tr("점수 색:", "Score color:")}</strong>
        <span class="legend-item"><span class="legend-dot is-score-good"></span>${tr("3.3↑ 양호", "3.3+ good")}</span>
        <span class="legend-item"><span class="legend-dot is-score-mid"></span>${tr("2.6~3.2 보통", "2.6–3.2 fair")}</span>
        <span class="legend-item"><span class="legend-dot is-score-low"></span>${tr("2.6↓ 주의", "Under 2.6 low")}</span>
      </span>
    </div>
  `;
}
