/**
 * Pure profile schema constants, types, and validation bounds shared between
 * `mcp-server/src/profile.ts` and `mcp-app/src/profileForm.ts`.
 *
 * IMPORTANT: No external dependencies (no zod, no yaml) and no Node APIs, so
 * the browser bundle stays lightweight.
 */

export const PROFILE_SCHEMA_VERSION = 1;

export const PROFILE_GOALS = ["cut", "maintain", "lean_gain", "bulk"] as const;
export type ProfileGoal = (typeof PROFILE_GOALS)[number];

export const PROFILE_SKIN_STATUSES = ["stable", "watch", "flare"] as const;
export type SkinStatus = (typeof PROFILE_SKIN_STATUSES)[number];

export const PROFILE_METRIC_SCALES = ["1-5", "h", "yn"] as const;
export type MetricScale = (typeof PROFILE_METRIC_SCALES)[number];

export const PROFILE_MEMO_KEYS = ["body", "training", "skin", "diet", "daily_log"] as const;
export type MemoKey = (typeof PROFILE_MEMO_KEYS)[number];

export const PROFILE_SECTION_KEYS = ["body", "training", "skin", "condition", "diet", "daily_log"] as const;
export type ProfileSectionKey = (typeof PROFILE_SECTION_KEYS)[number];

export interface NumericBounds {
  readonly min: number;
  readonly max: number;
  readonly integer?: boolean;
}

export const PROFILE_BOUNDS = {
  height_cm: { min: 100, max: 250 },
  target_weight_kg: { min: 30, max: 250 },
  days_per_week: { min: 1, max: 7, integer: true },
  session_min: { min: 5, max: 300 },
  split: { min: 1, max: 7, integer: true },
  skin_type_max_len: 40,
  metric_key_max_len: 30,
  metric_label_max_len: 30,
  max_list_items: 30,
  max_metrics: 12,
  pace_pct_per_week: { min: -3, max: 3 },
} as const satisfies {
  height_cm: NumericBounds;
  target_weight_kg: NumericBounds;
  days_per_week: NumericBounds;
  session_min: NumericBounds;
  split: NumericBounds;
  skin_type_max_len: number;
  metric_key_max_len: number;
  metric_label_max_len: number;
  max_list_items: number;
  max_metrics: number;
  pace_pct_per_week: NumericBounds;
};

export interface DailyLogMetric {
  key: string;
  label?: string;
  scale: MetricScale;
}

export interface CoachingProfile {
  body?: {
    height_cm?: number;
    goal?: ProfileGoal;
    target_weight_kg?: [number, number];
    focus?: string[];
  };
  training?: {
    days_per_week?: number;
    session_min?: [number, number];
    equipment?: string[];
    split?: number;
    limits?: string[];
  };
  skin?: {
    areas?: string[];
    type?: string;
    status?: SkinStatus;
  };
  condition?: {
    triggers?: string[];
  };
  diet?: {
    restrictions?: string[];
    fixed_meals?: string[];
    improve?: string[];
  };
  daily_log?: {
    metrics?: DailyLogMetric[];
  };
}

export type ProfileMemos = Partial<Record<MemoKey, string>> & { extra?: string };

export type BoundsCheckResult = "ok" | "range" | "integer" | "order";

export function validateNumberInBounds(value: number, bounds: NumericBounds): BoundsCheckResult {
  if (!Number.isFinite(value) || value < bounds.min || value > bounds.max) return "range";
  if (bounds.integer && !Number.isInteger(value)) return "integer";
  return "ok";
}

export function validateRangeInBounds(a: number, b: number, bounds: NumericBounds): BoundsCheckResult {
  const ra = validateNumberInBounds(a, bounds);
  if (ra !== "ok") return ra;
  const rb = validateNumberInBounds(b, bounds);
  if (rb !== "ok") return rb;
  if (a > b) return "order";
  return "ok";
}
