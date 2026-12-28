/**
 * Workbench language: the current locale and display names for the analysis's categorical codes.
 *
 * The analyzer (scripts/analyze_csv.py, schema ≥ 5) reports categories as language-neutral codes
 * (condition "tired", meal_type "late_night", body part "shoulder", unit "per_week"); this module turns
 * them into words. Unknown codes (a value the adapter couldn't map) are shown as written.
 */
export type Locale = "ko" | "en";
/** The language setting: "auto" follows the host's locale (or the browser's). */
export type LanguagePref = "auto" | Locale;

let locale: Locale = "ko";

export function getLocale(): Locale {
  return locale;
}

export function setLocale(next: Locale): void {
  locale = next;
  if (typeof document !== "undefined") document.documentElement.lang = next;
}

/** The locale a setting resolves to, given the host's BCP 47 locale (or the browser's). */
export function resolveLocale(pref: LanguagePref, hostLocale: string | undefined): Locale {
  if (pref !== "auto") return pref;
  const tag = hostLocale || (typeof navigator !== "undefined" ? navigator.language : "") || "en";
  return tag.toLowerCase().startsWith("ko") ? "ko" : "en";
}

/**
 * A lookup table whose values follow the current language: each read goes through tr, so a table built
 * once at module load still answers in the language chosen later.
 */
export function localizedTable(table: Record<string, [ko: string, en: string]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, pair] of Object.entries(table)) {
    Object.defineProperty(out, key, { enumerable: true, get: () => tr(pair[0], pair[1]) });
  }
  return out;
}

/** The current locale's text of a pair written side by side: tr("저장", "Save"). */
export function tr(ko: string, en: string): string {
  return locale === "ko" ? ko : en;
}

/** BCP 47 tag for Intl formatting (numbers, dates). */
export function intlLocale(): string {
  return locale === "ko" ? "ko-KR" : "en-US";
}

const TRAILING_PARENS_RE = /(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+$/;
const TRAILING_PUNCT_RE = /[\s.,!?;:'"”’)\]}>~·…]+$/;

/**
 * Appends a Korean particle (이/가, 은/는, 을/를) based on the last meaningful character.
 * Strips trailing parentheticals, quotes, and punctuation; handles Hangul syllables and ASCII
 * digits, and falls back to `이(가)` / `은(는)` / `을(를)` for English or other characters.
 */
export function josa(word: string, pair: "이가" | "은는" | "을를"): string {
  const trimmed = word.trim();
  if (!trimmed) return word;
  const withoutParens = trimmed.replace(TRAILING_PARENS_RE, "").trim();
  const core = (withoutParens || trimmed).replace(TRAILING_PUNCT_RE, "");
  if (!core) return `${word}${pair[0]}(${pair[1]})`;
  const last = core[core.length - 1];
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) {
    return `${word}${code % 28 !== 0 ? pair[0] : pair[1]}`;
  }
  if (last >= "0" && last <= "9") {
    return `${word}${"013678".includes(last) ? pair[0] : pair[1]}`;
  }
  return `${word}${pair[0]}(${pair[1]})`;
}

type Names = Record<string, { ko: string; en: string }>;

const BODY_PART: Names = {
  chest: { ko: "가슴", en: "Chest" },
  back: { ko: "등", en: "Back" },
  legs: { ko: "하체", en: "Legs" },
  arms: { ko: "팔", en: "Arms" },
  shoulder: { ko: "어깨", en: "Shoulders" },
  core: { ko: "코어", en: "Core" },
  other: { ko: "기타", en: "Other" },
};

const CONDITION: Names = {
  refreshed: { ko: "개운함", en: "Refreshed" },
  normal: { ko: "보통", en: "Normal" },
  tired: { ko: "지침", en: "Tired" },
  unknown: { ko: "미기록", en: "Not recorded" },
};

const MEAL_TYPE: Names = {
  breakfast: { ko: "아침", en: "Breakfast" },
  lunch: { ko: "점심", en: "Lunch" },
  dinner: { ko: "저녁", en: "Dinner" },
  snack: { ko: "간식", en: "Snack" },
  late_night: { ko: "야식", en: "Late-night" },
  unknown: { ko: "미분류", en: "Unclassified" },
};

const MEAL_STYLE: Names = {
  home_cooked: { ko: "집밥", en: "Home-cooked" },
  eating_out: { ko: "외식", en: "Eating out" },
  delivery: { ko: "배달·포장", en: "Delivery/takeout" },
  convenience: { ko: "가공·간편식", en: "Processed/convenience" },
  cafe: { ko: "카페·디저트", en: "Café/dessert" },
  unknown: { ko: "미기록", en: "Not recorded" },
};

const SATIETY: Names = {
  light: { ko: "가벼움", en: "Light" },
  moderate: { ko: "적당함", en: "Just right" },
  full: { ko: "배부름", en: "Full" },
};

const POST_STATE: Names = {
  comfortable: { ko: "편안함", en: "Comfortable" },
  bloated: { ko: "더부룩함", en: "Bloated" },
  sleepy: { ko: "졸림", en: "Sleepy" },
  upset: { ko: "속 불편", en: "Upset stomach" },
};

const KINDS = {
  body_part: BODY_PART,
  condition: CONDITION,
  meal_type: MEAL_TYPE,
  meal_style: MEAL_STYLE,
  satiety: SATIETY,
  post_state: POST_STATE,
} as const;

export type CodeKind = keyof typeof KINDS;

/** Display name of a categorical code; a code this table doesn't know is returned as written. */
export function codeLabel(kind: CodeKind, code: string | null | undefined): string {
  if (code == null) return "";
  const entry = KINDS[kind][code];
  return entry ? entry[locale] : code;
}

/** Body parts in display order (the order of the weekly matrix). */
export const BODY_PART_ORDER = ["chest", "back", "legs", "arms", "shoulder", "core", "other"] as const;
export const MEAL_TYPE_ORDER = ["breakfast", "lunch", "dinner", "snack", "late_night"] as const;

/** Review metric units (scripts/monthly_review.py), shown right after a number: "2.3회/주", "2.3/wk". */
const UNIT: Names = {
  per_week: { ko: "회/주", en: "/wk" },
  sets_per_week: { ko: "세트/주", en: " sets/wk" },
  points: { ko: "점", en: " pts" },
  pct: { ko: "%", en: "%" },
  pct_per_week: { ko: "%/주", en: "%/wk" },
  kg: { ko: "kg", en: " kg" },
  steps: { ko: "보", en: " steps" },
};

/** Same, where a count reads better without "/주" ("지금 2.3회"). */
const UNIT_SHORT: Names = {
  per_week: { ko: "회", en: "/wk" },
  sets_per_week: { ko: "세트", en: " sets/wk" },
};

/** Commitments saved before units became codes still carry the Korean text. */
const LEGACY_UNITS: Record<string, string> = { "회/주": "per_week", "세트/주": "sets_per_week", 점: "points", "%/주": "pct_per_week", 보: "steps" };

export function unitCode(unit: string | null | undefined): string {
  const u = unit ?? "";
  return LEGACY_UNITS[u] ?? u;
}

export function unitText(unit: string | null | undefined, short = false): string {
  const code = unitCode(unit);
  const entry = (short && UNIT_SHORT[code]) || UNIT[code];
  return entry ? entry[locale] : code;
}
