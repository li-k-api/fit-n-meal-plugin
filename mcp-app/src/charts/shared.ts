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
  return Math.round(Number(val)).toLocaleString("ko-KR");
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

export const BODY_PART_ORDER = ["가슴", "등", "하체", "팔", "어깨", "코어", "기타"] as const;

export const TRIGGER_LABELS: Record<string, string> = {
  late_night: "야식(21시 이후)",
  refined_carb_flour: "정제탄수·밀가루",
  dairy: "유제품",
  fried_processed: "튀김·가공식",
  spicy_high_sodium: "매운·고나트륨",
  caffeine: "카페인",
  alcohol: "알코올",
};

export const FLAG_LABELS: Record<string, string> = {
  sleep_fatigue: "피로·수면",
  stress: "스트레스",
  immune_illness: "면역(입술/감기)",
  skin_atopic: "피부·습진",
};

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
