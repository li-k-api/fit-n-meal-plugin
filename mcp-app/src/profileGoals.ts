/**
 * Profile goals → analysis views (6-3A). Pure functions: compare the structured profile with the
 * analysis summary and return small HTML fragments. Nothing here is computed in Python.
 */
import { tr } from "./i18n";
import type { ProfileData } from "./profileForm";

/** Profile diet.improve keys → nutrient keys of the diet balance chart. */
const IMPROVE_TO_NUTRIENT: Record<string, string> = {
  fiber: "fiber",
  protein: "protein",
  sodium: "sodium",
  refined_carb: "refined_carb",
};

/** Profile focus areas. Their keys are the analysis's body-part codes (analyze_csv.py), so they compare directly. */
export function focusBodyParts(profile: ProfileData | undefined): Set<string> {
  return new Set(profile?.body?.focus ?? []);
}

export function goalNutrients(profile: ProfileData | undefined): Set<string> {
  return new Set((profile?.diet?.improve ?? []).map((v) => IMPROVE_TO_NUTRIENT[v]).filter(Boolean));
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Link that opens the profile screen at a section when a goal is missing. */
export function goalPrompt(section: "body" | "training" | "diet" | "daily_log", text: string): string {
  return `<button type="button" class="link-btn goal-prompt" data-goto-profile="${section}">${esc(text)} →</button>`;
}

/** Small tag placed next to a chart row label that matches a profile goal. */
export function goalTag(kind: "목표" | "중점"): string {
  return `<span class="goal-tag">${kind === "목표" ? tr("목표", "Goal") : tr("중점", "Focus")}</span>`;
}

/* ─── Daily-log metrics (6-3B): parsed by analyze_csv.py from the profile's one-line format ── */

interface MetricSummary {
  label: string;
  scale: "1-5" | "h" | "yn";
  count: number;
  avg?: number;
  min?: number;
  max?: number;
  latest?: number;
  yes_count?: number;
  yes_pct?: number;
}
interface DailyMetrics {
  metrics: Array<{ key: string; label: string; scale: "1-5" | "h" | "yn" }>;
  series: Array<{ date: string; values: Record<string, number | boolean> }>;
  summary: Record<string, MetricSummary>;
  days_with_any: number;
  feedback_days: number;
}

/** Sparkline per numeric metric (+ O/X counts), shown at the top of the condition step. */
export function dailyMetricTrendHtml(dm: DailyMetrics | null | undefined): string {
  if (!dm || dm.days_with_any === 0) return "";
  const rows = dm.metrics
    .map((m) => {
      const s = dm.summary[m.key];
      if (!s || !s.count) return "";
      if (m.scale === "yn") {
        return `
          <div class="dm-row">
            <span class="dm-label">${esc(m.label)}</span>
            <span class="dm-yn num">${tr(`O ${s.yes_count}일 / ${s.count}일`, `Yes ${s.yes_count} / ${s.count} days`)} (${s.yes_pct}%)</span>
          </div>`;
      }
      const points = dm.series.filter((p) => typeof p.values[m.key] === "number");
      const vals = points.map((p) => p.values[m.key] as number);
      // 1–5 scores use the fixed scale; hours use the data range so small changes stay visible.
      const lo = m.scale === "1-5" ? 1 : Math.min(...vals) - 0.5;
      const hi = m.scale === "1-5" ? 5 : Math.max(...vals) + 0.5;
      const n = points.length;
      const xy = points.map((p, i) => {
        const x = n === 1 ? 50 : (i / (n - 1)) * 100;
        const y = 36 - (((p.values[m.key] as number) - lo) / (hi - lo || 1)) * 32;
        return [x, y] as const;
      });
      const unit = m.scale === "1-5" ? "/5" : "h";
      const desc = tr(
        `${m.label} ${n}일: 평균 ${s.avg}${unit}, 최저 ${s.min}${unit}, 최고 ${s.max}${unit}, 최근 ${s.latest}${unit}`,
        `${m.label}, ${n} days: average ${s.avg}${unit}, low ${s.min}${unit}, high ${s.max}${unit}, latest ${s.latest}${unit}`,
      );
      return `
        <div class="dm-row">
          <span class="dm-label">${esc(m.label)}</span>
          <svg class="dm-spark" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="${esc(desc)}">
            ${
              n > 1
                ? `<polyline points="${xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}" />`
                : `<line x1="48" x2="52" y1="${xy[0][1].toFixed(1)}" y2="${xy[0][1].toFixed(1)}" />`
            }
          </svg>
          <span class="dm-stat num">${tr("평균", "Avg")} <strong>${s.avg}${unit}</strong> · ${s.min}–${s.max}${unit} · ${tr(`${n}일`, `${n} days`)}</span>
        </div>`;
    })
    .join("");
  return `
    <div class="dm-block">
      <div class="dm-head"><strong>${tr("일일 기록 수치", "Daily log numbers")}</strong><span class="muted num">${tr(
        `${dm.days_with_any} / ${dm.feedback_days}일 형식 기록`,
        `${dm.days_with_any} / ${dm.feedback_days} days in the log format`,
      )}</span></div>
      ${rows}
    </div>`;
}
