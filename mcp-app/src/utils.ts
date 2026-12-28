import { localizedTable } from "./i18n";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function periodRange(
  period: string | undefined,
  timeline: Array<Record<string, any>>,
): { start: Date; days: number } | null {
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

export function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + m;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** "2026-11-01 ~ 2026-11-30" → "2026-11", spanning months → "2026-10~11". */
export function shortPeriod(period: string): string {
  const [start = "", end = ""] = period.split("~").map((s) => s.trim());
  const s = start.slice(0, 7);
  const e = end.slice(0, 7);
  if (!s) return period;
  if (!e || e === s) return s;
  return e.slice(0, 4) === s.slice(0, 4) ? `${s}~${e.slice(5)}` : `${s}~${e}`;
}

export const TRIGGER_LABELS = localizedTable({
  late_night: ["야식(21시 이후)", "Late-night (after 9 pm)"],
  refined_carb_flour: ["정제탄수·밀가루", "Refined carbs & flour"],
  dairy: ["유제품", "Dairy"],
  fried_processed: ["튀김·가공식", "Fried & processed"],
  spicy_high_sodium: ["매운·고나트륨", "Spicy & salty"],
  caffeine: ["카페인", "Caffeine"],
  alcohol: ["알코올", "Alcohol"],
});
