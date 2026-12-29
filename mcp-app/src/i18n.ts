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

type Names = Record<string, readonly [ko: string, en: string]>;

const BODY_PART: Names = {
  chest: ["가슴", "Chest"],
  back: ["등", "Back"],
  legs: ["하체", "Legs"],
  arms: ["팔", "Arms"],
  shoulder: ["어깨", "Shoulders"],
  core: ["코어", "Core"],
  other: ["기타", "Other"],
};

const CONDITION: Names = {
  refreshed: ["개운함", "Refreshed"],
  normal: ["보통", "Normal"],
  tired: ["지침", "Tired"],
  unknown: ["미기록", "Not recorded"],
};

const MEAL_TYPE: Names = {
  breakfast: ["아침", "Breakfast"],
  lunch: ["점심", "Lunch"],
  dinner: ["저녁", "Dinner"],
  snack: ["간식", "Snack"],
  late_night: ["야식", "Late-night"],
  unknown: ["미분류", "Unclassified"],
};

const MEAL_STYLE: Names = {
  home_cooked: ["집밥", "Home-cooked"],
  eating_out: ["외식", "Eating out"],
  delivery: ["배달·포장", "Delivery/takeout"],
  convenience: ["가공·간편식", "Processed/convenience"],
  cafe: ["카페·디저트", "Café/dessert"],
  unknown: ["미기록", "Not recorded"],
};

const SATIETY: Names = {
  light: ["가벼움", "Light"],
  moderate: ["적당함", "Just right"],
  full: ["배부름", "Full"],
};

const POST_STATE: Names = {
  comfortable: ["편안함", "Comfortable"],
  bloated: ["더부룩함", "Bloated"],
  sleepy: ["졸림", "Sleepy"],
  upset: ["속 불편", "Upset stomach"],
};

const WORKOUT_METHOD: Names = {
  barbell: ["바벨", "Barbell"],
  dumbbell: ["덤벨", "Dumbbell"],
  machine: ["머신", "Machine"],
  cable: ["케이블", "Cable"],
  bodyweight: ["맨몸", "Bodyweight"],
  smith: ["스미스머신", "Smith machine"],
  kettlebell: ["케틀벨", "Kettlebell"],
  band: ["밴드", "Resistance band"],
  ez_bar: ["이지바", "EZ bar"],
  other: ["기타", "Other"],
};

const GOAL_STATUS: Names = {
  in_progress: ["진행중", "In progress"],
  achieved: ["달성", "Achieved"],
  ended: ["종료", "Ended"],
  missed: ["미달성", "Missed"],
  all_time_best: ["역대최고", "All-time best"],
};

const KINDS = {
  body_part: BODY_PART,
  condition: CONDITION,
  meal_type: MEAL_TYPE,
  meal_style: MEAL_STYLE,
  satiety: SATIETY,
  post_state: POST_STATE,
  workout_method: WORKOUT_METHOD,
  goal_status: GOAL_STATUS,
} as const;

export type CodeKind = keyof typeof KINDS;

/** Display name of a categorical code; a code this table doesn't know is returned as written. */
export function codeLabel(kind: CodeKind, code: string | null | undefined): string {
  if (code == null) return "";
  const entry = KINDS[kind][code];
  return entry ? entry[locale === "ko" ? 0 : 1] : code;
}

/** Body parts in display order (the order of the weekly matrix). */
export const BODY_PART_ORDER = ["chest", "back", "legs", "arms", "shoulder", "core", "other"] as const;
export const MEAL_TYPE_ORDER = ["breakfast", "lunch", "dinner", "snack", "late_night"] as const;

/** Review metric units (scripts/monthly_review.py), shown right after a number: "2.3회/주", "2.3/wk". */
const UNIT: Names = {
  per_week: ["회/주", "/wk"],
  sets_per_week: ["세트/주", " sets/wk"],
  points: ["점", " pts"],
  pct: ["%", "%"],
  pct_per_week: ["%/주", "%/wk"],
  kg: ["kg", " kg"],
  steps: ["보", " steps"],
  min_per_week: ["분/주", " min/wk"],
  kg_per_week: ["kg/주", " kg/wk"],
  meals_per_day: ["끼/일", " meals/day"],
  days: ["일", " days"],
  weeks: ["주", " weeks"],
};

/** Same, where a count reads better without "/주" ("지금 2.3회"). */
const UNIT_SHORT: Names = {
  per_week: ["회", "/wk"],
  sets_per_week: ["세트", " sets/wk"],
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
  return entry ? entry[locale === "ko" ? 0 : 1] : code;
}
