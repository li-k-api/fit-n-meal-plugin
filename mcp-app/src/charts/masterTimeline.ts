import { codeLabel, localizedTable, tr } from "../i18n";
import { addDaysIso, esc, fmtInt, fmtNum, fmtSigned, FLAG_LABELS, TRIGGER_LABELS, tooltipAttr } from "./shared";

export interface WeightPoint {
  date: string;
  weight_kg: number;
  ma7_kg: number;
  delta_kg?: number | null;
}

export interface TimelineEntry {
  date: string;
  weight?: WeightPoint | null;
  workout?: {
    sessions: number;
    body_parts: string[];
    body_part_sets?: Record<string, number>;
    total_sets: number;
    total_volume_kg: number;
    duration_min?: number | null;
    avg_rest_sec?: number | null;
    conditions: string[];
    start_time?: string | null;
    end_time?: string | null;
    session_titles?: string[];
    from_watch?: boolean;
  } | null;
  meal?: {
    meal_count: number;
    avg_score: number | null;
    had_late_night: boolean;
    snack_count?: number;
    trigger_tags: string[];
    nutrients?: Record<string, number | null>;
  } | null;
  feedback?: string | null;
  feedback_flags?: string[];
  activity?: { steps: number; active_kcal?: number | null } | null;
  steps?: { count: number } | null;
  sleep?: {
    hours: number;
    total_min?: number;
    deep_min?: number | null;
    rem_min?: number | null;
    light_min?: number | null;
    awake_min?: number | null;
    bedtime?: string | null;
    waketime?: string | null;
  } | null;
}

const FLAG_SHORT_LABELS = localizedTable({
  skin_atopic: ["피부", "Skin"],
  immune_illness: ["면역", "Imm"],
  sleep_fatigue: ["피로", "Tired"],
  stress: ["스트", "Stress"],
});

function pickFeedbackShortLabel(flags: string[], hasText: boolean): string {
  for (const key of ["skin_atopic", "immune_illness", "sleep_fatigue", "stress"]) {
    if (flags.includes(key)) return FLAG_SHORT_LABELS[key];
  }
  return hasText ? tr("메모", "Note") : "";
}

export function renderWeightSparkChart(series: WeightPoint[]): string {
  if (!series || series.length < 2) {
    return `<p class="empty-inline">${tr("체중 추이를 그리려면 최소 2일 이상의 기록이 필요합니다.", "The weight trend needs at least 2 days of records.")}</p>`;
  }

  const w = 520;
  const h = 156;
  const padL = 40;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baseY = padT + plotH;

  const vals = series.flatMap((p) => [p.weight_kg, p.ma7_kg]);
  const minV = Math.min(...vals) - 0.35;
  const maxV = Math.max(...vals) + 0.35;
  const spanV = Math.max(maxV - minV, 0.5);

  const xPos = (i: number) => padL + (i / (series.length - 1)) * plotW;
  const yPos = (v: number) => padT + (1 - (v - minV) / spanV) * plotH;

  const rawPoints = series.map((p, i) => `${xPos(i).toFixed(1)},${yPos(p.weight_kg).toFixed(1)}`).join(" ");
  const maCoords = series.map((p, i) => ({ x: xPos(i), y: yPos(p.ma7_kg) }));
  const maPoints = maCoords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");

  const firstX = maCoords[0].x.toFixed(1);
  const lastX = maCoords[maCoords.length - 1].x.toFixed(1);
  const maAreaPath = `M ${maCoords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" L ")} L ${lastX},${baseY.toFixed(1)} L ${firstX},${baseY.toFixed(1)} Z`;

  const gridLines: string[] = [];
  for (let step = 0; step < 3; step += 1) {
    const val = minV + (spanV * step) / 2;
    const y = yPos(val);
    gridLines.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid" />`,
      `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis">${val.toFixed(1)}</text>`,
    );
  }

  const dots = series
    .map((p, i) => {
      const cx = xPos(i).toFixed(1);
      const cy = yPos(p.weight_kg).toFixed(1);
      return `<circle cx="${cx}" cy="${cy}" r="3.2" class="chart-dot"><title>${esc(p.date)}: ${p.weight_kg}kg (${tr("7일 평균", "7-day avg")} ${p.ma7_kg}kg)</title></circle>`;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" class="weight-svg" role="img" aria-label="${tr("체중 및 7일 이동평균 추이 차트", "Weight and 7-day moving average")}">
      <defs>
        <linearGradient id="fitnmealWeightArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--domain-weight)" stop-opacity="0.18" />
          <stop offset="100%" stop-color="var(--domain-weight)" stop-opacity="0" />
        </linearGradient>
      </defs>
      ${gridLines.join("")}
      <path d="${maAreaPath}" fill="url(#fitnmealWeightArea)" />
      <polyline fill="none" class="chart-line-raw" points="${rawPoints}" />
      <polyline fill="none" class="chart-line-ma" points="${maPoints}" />
      ${dots}
      <text x="${xPos(0).toFixed(1)}" y="${h - 6}" class="chart-axis">${esc(series[0].date.slice(5))}</text>
      <text x="${xPos(series.length - 1).toFixed(1)}" y="${h - 6}" text-anchor="end" class="chart-axis">${esc(series[series.length - 1].date.slice(5))}</text>
    </svg>
  `;
}

export function renderMasterTimeline(timeline: TimelineEntry[], selectedDate: string | null): string {
  if (!timeline || timeline.length === 0) {
    return `<p class="empty-inline">${tr("타임라인을 구성할 일별 기록이 없습니다.", "No daily records to build a timeline.")}</p>`;
  }

  const hasSteps = timeline.some((t) => (t.activity?.steps ?? t.steps?.count) != null);

  const w = 1000;
  const padL = 96;
  const padR = 20;
  const plotW = w - padL - padR;
  const n = timeline.length;
  const stepX = n > 1 ? plotW / n : plotW;
  const xCenter = (i: number) => padL + (i + 0.5) * stepX;

  // Track vertical regions (base 4 tracks + optional steps track)
  const t1Top = 22;
  const t1Bot = 104;
  const t2Top = 124;
  const t2Bot = 194;
  const t3Top = 214;
  const t3Bot = 272;
  const t4Top = 290;
  const t4Bot = 314;

  let curBottom = t4Bot;
  const tStepsTop = hasSteps ? curBottom + 16 : 0;
  const tStepsBot = hasSteps ? tStepsTop + 44 : 0;
  if (hasSteps) curBottom = tStepsBot;

  const axisY = curBottom + 18;
  const h = axisY + 12;

  // D-2 ~ D-Day highlight band
  let bandHtml = "";
  if (selectedDate) {
    const d0 = selectedDate;
    const d1 = addDaysIso(selectedDate, -1);
    const d2 = addDaysIso(selectedDate, -2);
    const bandIndices = timeline
      .map((t, idx) => (t.date === d2 || t.date === d1 || t.date === d0 ? idx : -1))
      .filter((idx) => idx >= 0);

    if (bandIndices.length > 0) {
      const minIdx = Math.min(...bandIndices);
      const maxIdx = Math.max(...bandIndices);
      const bx = padL + minIdx * stepX;
      const bw = (maxIdx - minIdx + 1) * stepX;
      bandHtml += `<rect x="${bx.toFixed(1)}" y="12" width="${bw.toFixed(1)}" height="${curBottom - 6}" rx="6" class="tl-band" />`;

      const tagLabels: Array<{ dt: string; text: string }> = [
        { dt: d2, text: "D-2" },
        { dt: d1, text: "D-1" },
        { dt: d0, text: "D-Day" },
      ];
      for (const tag of tagLabels) {
        const idx = timeline.findIndex((t) => t.date === tag.dt);
        if (idx >= 0) {
          const cx = xCenter(idx);
          const isDay = tag.text === "D-Day";
          if (isDay) {
            bandHtml += `<rect x="${(padL + idx * stepX + 1).toFixed(1)}" y="12" width="${Math.max(stepX - 2, 4).toFixed(1)}" height="${curBottom - 6}" rx="4" class="tl-band-active" />`;
          }
          bandHtml += `<text x="${cx.toFixed(1)}" y="14" text-anchor="middle" class="tl-band-tag ${isDay ? "is-dday" : ""}">${tag.text}</text>`;
        }
      }
    }
  }

  // Track 1: Weight + MA7
  const weightEntries = timeline
    .map((t, idx) => ({ idx, w: t.weight }))
    .filter((item): item is { idx: number; w: WeightPoint } => Boolean(item.w));
  let track1Svg = "";
  if (weightEntries.length >= 2) {
    const vals = weightEntries.flatMap((e) => [e.w.weight_kg, e.w.ma7_kg]);
    const minV = Math.min(...vals) - 0.35;
    const maxV = Math.max(...vals) + 0.35;
    const spanV = Math.max(maxV - minV, 0.6);
    const yW = (v: number) => t1Top + (1 - (v - minV) / spanV) * (t1Bot - t1Top);

    for (const v of [minV + 0.25, (minV + maxV) / 2, maxV - 0.25]) {
      const y = yW(v);
      track1Svg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="chart-grid" />`;
      track1Svg += `<text x="${padL - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="chart-axis">${v.toFixed(1)}</text>`;
    }

    const rawPts = weightEntries.map((e) => `${xCenter(e.idx).toFixed(1)},${yW(e.w.weight_kg).toFixed(1)}`).join(" ");
    const maCoords = weightEntries.map((e) => ({ x: xCenter(e.idx), y: yW(e.w.ma7_kg) }));
    const maPts = maCoords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
    const areaPath = `M ${maCoords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" L ")} L ${maCoords[maCoords.length - 1].x.toFixed(1)},${t1Bot} L ${maCoords[0].x.toFixed(1)},${t1Bot} Z`;

    const dots = weightEntries
      .map((e) => {
        const cx = xCenter(e.idx).toFixed(1);
        const cy = yW(e.w.weight_kg).toFixed(1);
        const delta = e.w.delta_kg ?? 0;
        const isJump = Math.abs(delta) >= 0.7;
        const labelY = delta > 0 ? Number(cy) - 9 : Number(cy) + 15;
        const ring = isJump
          ? `<circle cx="${cx}" cy="${cy}" r="6.2" class="tl-jump-ring ${delta > 0 ? "is-up" : "is-down"}" /><text x="${cx}" y="${labelY.toFixed(1)}" text-anchor="middle" class="tl-jump-label">${fmtSigned(delta, 1, "kg")}</text>`
          : "";
        return `${ring}<circle cx="${cx}" cy="${cy}" r="${isJump ? 3.8 : 2.8}" class="chart-dot" />`;
      })
      .join("");

    track1Svg += `
      <defs>
        <linearGradient id="masterWeightArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--domain-weight)" stop-opacity="0.18" />
          <stop offset="100%" stop-color="var(--domain-weight)" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#masterWeightArea)" />
      <polyline fill="none" class="chart-line-raw" points="${rawPts}" />
      <polyline fill="none" class="chart-line-ma" points="${maPts}" />
      ${dots}
    `;
  } else {
    track1Svg = `<text x="${padL + 12}" y="${(t1Top + t1Bot) / 2}" class="chart-axis">${tr("체중 기록 부족", "Not enough weigh-ins")}</text>`;
  }

  // Track 2: Workout Volume Bars + Condition Glyphs
  const maxVol = Math.max(...timeline.map((t) => t.workout?.total_volume_kg ?? 0), 1000);
  const barW = Math.min(Math.max(stepX * 0.56, 8), 22);
  let track2Svg = `
    <line x1="${padL}" y1="${t2Top}" x2="${w - padR}" y2="${t2Top}" class="chart-grid" />
    <line x1="${padL}" y1="${t2Bot}" x2="${w - padR}" y2="${t2Bot}" class="chart-axis-line" />
    <text x="${padL - 8}" y="${t2Top + 8}" text-anchor="end" class="chart-axis">${Math.round(maxVol / 1000)}t</text>
    <text x="${padL - 8}" y="${t2Bot}" text-anchor="end" class="chart-axis">0</text>
  `;
  for (let i = 0; i < n; i += 1) {
    const wo = timeline[i].workout;
    if (!wo) continue;
    const cx = xCenter(i);
    const barH = Math.max((wo.total_volume_kg / maxVol) * (t2Bot - t2Top - 14), 4);
    const y = t2Bot - barH;
    const cond = wo.conditions[0] ?? "unknown";
    const isTired = cond === "tired";
    const isFresh = cond === "refreshed";
    track2Svg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" class="tl-wo-bar ${isTired ? "is-tired" : ""}" />`;

    const gy = Math.max(y - 7, t2Top + 6);
    if (isTired) {
      track2Svg += `<polygon points="${cx.toFixed(1)},${(gy - 4.5).toFixed(1)} ${(cx - 4.5).toFixed(1)},${(gy + 3.5).toFixed(1)} ${(cx + 4.5).toFixed(1)},${(gy + 3.5).toFixed(1)}" class="glyph-tired" />`;
    } else if (isFresh) {
      track2Svg += `<circle cx="${cx.toFixed(1)}" cy="${gy.toFixed(1)}" r="3.6" class="glyph-fresh" />`;
    } else {
      track2Svg += `<circle cx="${cx.toFixed(1)}" cy="${gy.toFixed(1)}" r="3.2" class="glyph-unrecorded" />`;
    }
  }

  // Track 3: Meal Avg Score + Late-Night Markers
  const yScore = (s: number) => t3Top + (1 - (Math.min(Math.max(s, 1), 5) - 1) / 4) * (t3Bot - t3Top);
  let track3Svg = `
    <line x1="${padL}" y1="${yScore(3.5).toFixed(1)}" x2="${w - padR}" y2="${yScore(3.5).toFixed(1)}" class="chart-grid" />
    <line x1="${padL}" y1="${yScore(2.5).toFixed(1)}" x2="${w - padR}" y2="${yScore(2.5).toFixed(1)}" class="chart-grid" />
    <line x1="${padL}" y1="${t3Bot}" x2="${w - padR}" y2="${t3Bot}" class="chart-axis-line" />
    <text x="${padL - 8}" y="${t3Top + 6}" text-anchor="end" class="chart-axis">5.0</text>
    <text x="${padL - 8}" y="${t3Bot}" text-anchor="end" class="chart-axis">1.0</text>
  `;
  const mealPts: string[] = [];
  let mealDots = "";
  for (let i = 0; i < n; i += 1) {
    const ml = timeline[i].meal;
    if (!ml || ml.meal_count === 0 || ml.avg_score == null) continue;
    const cx = xCenter(i);
    const cy = yScore(ml.avg_score);
    mealPts.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
    mealDots += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3" class="tl-meal-dot ${ml.avg_score < 2.6 ? "is-low" : ""}" />`;
    if (ml.had_late_night) {
      const ly = t3Bot - 6;
      mealDots += `<polygon points="${cx.toFixed(1)},${(ly - 4.5).toFixed(1)} ${(cx + 4.5).toFixed(1)},${ly.toFixed(1)} ${cx.toFixed(1)},${(ly + 4.5).toFixed(1)} ${(cx - 4.5).toFixed(1)},${ly.toFixed(1)}" class="glyph-latenight" />`;
    }
  }
  if (mealPts.length >= 2) {
    track3Svg += `<polyline fill="none" class="tl-meal-line" points="${mealPts.join(" ")}" />`;
  }
  track3Svg += mealDots;

  // Track 4: Feedback & Symptom Flags + X-axis Labels
  let track4Svg = `<line x1="${padL}" y1="${t4Bot}" x2="${w - padR}" y2="${t4Bot}" class="chart-axis-line" />`;
  const labelEvery = n > 18 ? 2 : 1;
  for (let i = 0; i < n; i += 1) {
    const entry = timeline[i];
    const cx = xCenter(i);
    if (i % labelEvery === 0 || i === n - 1 || entry.date === selectedDate) {
      track4Svg += `<text x="${cx.toFixed(1)}" y="${axisY}" text-anchor="middle" class="chart-axis ${entry.date === selectedDate ? "is-selected-axis" : ""}">${esc(entry.date.slice(5))}</text>`;
    }
    const flags = entry.feedback_flags ?? [];
    if (entry.feedback || flags.length > 0) {
      const hasSymptom = flags.some((f) => f === "immune_illness" || f === "skin_atopic");
      const pillCls = hasSymptom ? "tl-fb-pill is-symptom" : flags.length > 0 ? "tl-fb-pill is-warn" : "tl-fb-pill";
      const badgeLabel = pickFeedbackShortLabel(flags, Boolean(entry.feedback));
      track4Svg += `<rect x="${(cx - 13).toFixed(1)}" y="${t4Top + 3}" width="26" height="14" rx="7" class="${pillCls}" />`;
      track4Svg += `<text x="${cx.toFixed(1)}" y="${t4Top + 13}" text-anchor="middle" class="tl-fb-count">${esc(badgeLabel)}</text>`;
    }
  }

  // Optional Track 5: Daily Activity / Steps (auto-rendered when CSV contains [일일활동] or [걸음수])
  let trackStepsSvg = "";
  if (hasSteps) {
    const maxSteps = Math.max(
      ...timeline.map((t) => t.activity?.steps ?? t.steps?.count ?? 0),
      12000,
    );
    const y10k = tStepsBot - (10000 / maxSteps) * (tStepsBot - tStepsTop - 4);
    trackStepsSvg += `
      <line x1="${padL}" y1="${tStepsTop}" x2="${w - padR}" y2="${tStepsTop}" class="chart-grid" />
      <line x1="${padL}" y1="${y10k.toFixed(1)}" x2="${w - padR}" y2="${y10k.toFixed(1)}" class="tl-steps-ref-line" />
      <line x1="${padL}" y1="${tStepsBot}" x2="${w - padR}" y2="${tStepsBot}" class="chart-axis-line" />
      <text x="${padL - 8}" y="${tStepsTop + 8}" text-anchor="end" class="chart-axis">${Math.round(maxSteps / 1000)}k</text>
      <text x="${padL - 8}" y="${(y10k + 3).toFixed(1)}" text-anchor="end" class="chart-axis">${tr("1만", "10k")}</text>
      <text x="${padL - 8}" y="${tStepsBot}" text-anchor="end" class="chart-axis">0</text>
    `;
    for (let i = 0; i < n; i += 1) {
      const st = timeline[i].activity?.steps ?? timeline[i].steps?.count;
      if (st == null) continue;
      const cx = xCenter(i);
      const bh = Math.max((st / maxSteps) * (tStepsBot - tStepsTop - 4), 3);
      trackStepsSvg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(tStepsBot - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" class="tl-steps-bar ${st >= 10000 ? "is-goal" : ""}" />`;
    }
  }

  // Track Titles on Left Margin (plain Korean labels)
  const trackLabels = `
    <text x="6" y="${t1Top + 12}" class="tl-track-title">${tr("체중 (kg)", "Weight (kg)")}</text>
    <text x="6" y="${t1Top + 26}" class="tl-track-sub">${tr("7일 평균 추세", "7-day avg trend")}</text>
    <text x="6" y="${t2Top + 12}" class="tl-track-title">${tr("운동량", "Workload")}</text>
    <text x="6" y="${t2Top + 26}" class="tl-track-sub">${tr("볼륨 · 후 컨디션", "Volume · how it felt")}</text>
    <text x="6" y="${t3Top + 12}" class="tl-track-title">${tr("식단 점수", "Meal score")}</text>
    <text x="6" y="${t3Top + 26}" class="tl-track-sub">${tr("◆ 야식 여부", "◆ late-night snack")}</text>
    <text x="6" y="${t4Top + 14}" class="tl-track-title">${tr("컨디션 메모", "Condition notes")}</text>
    ${hasSteps ? `<text x="6" y="${tStepsTop + 14}" class="tl-track-title">${tr("일일활동", "Activity")}</text><text x="6" y="${tStepsTop + 28}" class="tl-track-sub">${tr("걸음수 · 1만보선", "Steps · 10k line")}</text>` : ""}
  `;

  // Interactive Hit Columns (crosshair + tooltip + click to open Day Inspector)
  const hitCols = timeline
    .map((entry, i) => {
      const cx = xCenter(i);
      const colX = padL + i * stepX;
      const wLine = entry.weight
        ? tr(
            `체중: ${entry.weight.weight_kg}kg (7일평균 ${entry.weight.ma7_kg}kg${entry.weight.delta_kg != null ? `, 전일대비 ${fmtSigned(entry.weight.delta_kg, 1, "kg")}` : ""})`,
            `Weight: ${entry.weight.weight_kg} kg (7-day avg ${entry.weight.ma7_kg} kg${entry.weight.delta_kg != null ? `, ${fmtSigned(entry.weight.delta_kg, 1, " kg")} vs. the day before` : ""})`,
          )
        : tr("체중: 미측정", "Weight: not weighed");
      const woExtra = entry.workout
        ? [
            entry.workout.start_time && entry.workout.end_time
              ? tr(`${entry.workout.start_time}~${entry.workout.end_time}`, `${entry.workout.start_time}–${entry.workout.end_time}`)
              : (entry.workout.start_time ?? ""),
            entry.workout.session_titles?.length ? entry.workout.session_titles.join(", ") : "",
            entry.workout.from_watch ? tr("워치", "Watch") : "",
          ].filter(Boolean)
        : [];
      const woLine = entry.workout
        ? `${tr("운동", "Workout")}: ${entry.workout.body_parts.map((bp) => codeLabel("body_part", bp)).join("+")} ${entry.workout.total_sets}${tr("세트", " sets")} · ${fmtInt(entry.workout.total_volume_kg)}kg (${entry.workout.conditions[0] ? codeLabel("condition", entry.workout.conditions[0]) : tr("컨디션 미기록", "condition not recorded")})${woExtra.length ? ` · ${woExtra.join(" · ")}` : ""}`
        : tr("운동: 휴식", "Workout: rest");
      const ml = entry.meal;
      const mLine =
        ml && ml.meal_count > 0
          ? tr(
              `식단: ${ml.meal_count}끼 · 평균 ${fmtNum(ml.avg_score, 2)}점${ml.had_late_night ? " · 야식 O" : ""}`,
              `Meals: ${ml.meal_count} · avg ${fmtNum(ml.avg_score, 2)} pts${ml.had_late_night ? " · late-night snack" : ""}`,
            )
          : tr("식단: 미기록", "Meals: not recorded");
      const triggersStr =
        ml && ml.trigger_tags.length > 0
          ? `${tr("태그", "Tags")}: ${ml.trigger_tags.map((t) => TRIGGER_LABELS[t] ?? t).join(", ")}`
          : "";
      const fbStr = entry.feedback
        ? `${tr("피드백(", "Note (")}${(entry.feedback_flags ?? []).map((f) => FLAG_LABELS[f] ?? f).join(", ") || tr("일반", "general")}): ${entry.feedback.replace(/\s+/g, " ").slice(0, 68)}`
        : "";
      const actSteps = entry.activity?.steps ?? entry.steps?.count;
      const actKcal = entry.activity?.active_kcal;
      const slp = entry.sleep;
      const extraLines = [
        actSteps != null
          ? tr(
              `일일활동: ${fmtInt(actSteps)}보${actKcal != null ? ` · 활동 ${fmtInt(actKcal)}kcal` : ""}`,
              `Activity: ${fmtInt(actSteps)} steps${actKcal != null ? ` · ${fmtInt(actKcal)} active kcal` : ""}`,
            )
          : "",
        slp?.hours != null
          ? tr(
              `수면: ${fmtNum(slp.hours, 1)}시간${slp.deep_min != null && slp.rem_min != null ? ` (깊은 ${slp.deep_min}분 · 렘 ${slp.rem_min}분)` : ""}`,
              `Sleep: ${fmtNum(slp.hours, 1)} h${slp.deep_min != null && slp.rem_min != null ? ` (deep ${slp.deep_min} min · REM ${slp.rem_min} min)` : ""}`,
            )
          : "",
      ].filter(Boolean);
      const aria = `${entry.date} ${tr("상세 보기", "details")} (${wLine}, ${woLine})`;

      return `<rect x="${colX.toFixed(1)}" y="14" width="${stepX.toFixed(1)}" height="${curBottom - 10}" class="tl-hit-col" data-tl-date="${esc(entry.date)}" data-select-date="${esc(entry.date)}" data-tl-x="${cx.toFixed(1)}" role="button" tabindex="0" aria-label="${esc(aria)}" ${tooltipAttr(entry.date, [wLine, woLine, mLine, triggersStr, ...extraLines, fbStr, tr("클릭하여 전날~당일 상세 비교 열기", "Click to compare this day with the days before")])} />`;
    })
    .join("");

  return `
    <div class="chart-scroll-wrap">
      <svg viewBox="0 0 ${w} ${h}" class="master-tl-svg" role="img" aria-label="${tr("체중, 운동 볼륨, 식단 점수, 피드백 동기화 타임라인", "Timeline of weight, workout volume, meal score and notes")}">
        ${trackLabels}
        ${bandHtml}
        ${track1Svg}
        ${track2Svg}
        ${track3Svg}
        ${track4Svg}
        ${trackStepsSvg}
        <line id="timeline-crosshair" x1="0" y1="14" x2="0" y2="${curBottom}" class="chart-crosshair" opacity="0" />
        ${hitCols}
      </svg>
    </div>
  `;
}
