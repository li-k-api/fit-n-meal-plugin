import { intlLocale, localizedTable } from "../i18n";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function fmtNum(val: number | null | undefined, digits = 1): string {
  if (val == null || Number.isNaN(Number(val))) return "-";
  return Number(val).toFixed(digits);
}

export function fmtInt(val: number | null | undefined): string {
  if (val == null || Number.isNaN(Number(val))) return "-";
  return Math.round(Number(val)).toLocaleString(intlLocale());
}

export function fmtSigned(val: number | null | undefined, digits = 2, unit = ""): string {
  if (val == null || Number.isNaN(Number(val))) return "-";
  const num = Number(val);
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(digits)}${unit}`;
}

export function fmtHour(hourFloat: number | null | undefined): string {
  if (hourFloat == null || Number.isNaN(Number(hourFloat))) return "-";
  const totalMin = Math.round(hourFloat * 60);
  const hh = Math.floor(totalMin / 60) % 24;
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export { BODY_PART_ORDER } from "../i18n";

export const TRIGGER_LABELS = localizedTable({
  late_night: ["야식(21시 이후)", "Late-night (after 9 pm)"],
  refined_carb_flour: ["정제탄수·밀가루", "Refined carbs & flour"],
  dairy: ["유제품", "Dairy"],
  fried_processed: ["튀김·가공식", "Fried & processed"],
  spicy_high_sodium: ["매운·고나트륨", "Spicy & salty"],
  caffeine: ["카페인", "Caffeine"],
  alcohol: ["알코올", "Alcohol"],
});

export const FLAG_LABELS = localizedTable({
  sleep_fatigue: ["피로·수면", "Fatigue & sleep"],
  stress: ["스트레스", "Stress"],
  immune_illness: ["면역(입술/감기)", "Immune (lips, colds)"],
  skin_atopic: ["피부·습진", "Skin & eczema"],
});

export function tooltipAttr(title: string, lines: string[]): string {
  const cleanLines = lines.filter((l) => l.trim().length > 0);
  return `data-tip-title="${esc(title)}" data-tip-body="${esc(cleanLines.join("\n"))}"`;
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}
