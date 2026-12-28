/**
 * Single source of truth for the five Fit&Meal nutrient indicators (1–5 scale).
 *
 * Every view (glance card, diet balance overview, nutrient heatmap, detail explanation,
 * insights story) evaluates values through this module so the same number gets the same
 * status, tone, and priority everywhere.
 */
import { tr } from "./i18n";

export type NutrientKey = "protein" | "fiber" | "refined_carb" | "fat" | "sodium";
export type NutrientStatus = "good" | "fair" | "low" | "caution" | "high" | "missing";
export type NutrientTone = "good" | "neutral" | "warn";

export interface NutrientSpec {
  readonly key: NutrientKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly goodHigh: boolean;
  /** Reference tick shown on 1–5 bars and scales. */
  readonly ref: number;
  /** At or above (goodHigh) / at or below (!goodHigh) this value is "good". */
  readonly goodThreshold: number;
  /** goodHigh only: strictly below this value is "low" (attention). */
  readonly warnBelow?: number;
  /** !goodHigh only: at or above this value is "caution" (attention). */
  readonly cautionMin?: number;
  /** !goodHigh only: at or above this value is "high" (attention). */
  readonly highMin?: number;
  readonly targetLinePct: number;
  readonly targetHint: string;
}

export interface NutrientEvaluation {
  spec: NutrientSpec;
  key: NutrientKey;
  value: number | null;
  status: NutrientStatus;
  tone: NutrientTone;
  badge: string;
  isAttention: boolean;
  /** How far past the attention threshold the value sits (positive when in attention). */
  margin: number;
}

type Pair = [ko: string, en: string];

function makeSpec(cfg: {
  key: NutrientKey;
  label: Pair;
  shortLabel: Pair;
  goodHigh: boolean;
  ref: number;
  goodThreshold: number;
  warnBelow?: number;
  cautionMin?: number;
  highMin?: number;
  targetLinePct: number;
  targetHint: Pair;
}): NutrientSpec {
  return {
    key: cfg.key,
    get label() {
      return tr(...cfg.label);
    },
    get shortLabel() {
      return tr(...cfg.shortLabel);
    },
    goodHigh: cfg.goodHigh,
    ref: cfg.ref,
    goodThreshold: cfg.goodThreshold,
    warnBelow: cfg.warnBelow,
    cautionMin: cfg.cautionMin,
    highMin: cfg.highMin,
    targetLinePct: cfg.targetLinePct,
    get targetHint() {
      return tr(...cfg.targetHint);
    },
  };
}

/** Canonical display order across all views. */
export const NUTRIENT_SPECS: readonly NutrientSpec[] = [
  makeSpec({
    key: "protein",
    label: ["단백질", "Protein"],
    shortLabel: ["단백질", "Protein"],
    goodHigh: true,
    ref: 3.0,
    goodThreshold: 3.3,
    warnBelow: 2.3,
    targetLinePct: 60,
    targetHint: ["목표 3.0+", "target 3.0+"],
  }),
  makeSpec({
    key: "fiber",
    label: ["식이섬유", "Fiber"],
    shortLabel: ["식이섬유", "Fiber"],
    goodHigh: true,
    ref: 2.5,
    goodThreshold: 3.3,
    warnBelow: 2.0,
    targetLinePct: 50,
    targetHint: ["권장 2.5+", "recommended 2.5+"],
  }),
  makeSpec({
    key: "refined_carb",
    label: ["정제탄수", "Refined carbs"],
    shortLabel: ["정제탄수", "Refined carbs"],
    goodHigh: false,
    ref: 3.3,
    goodThreshold: 2.2,
    cautionMin: 3.3,
    highMin: 3.8,
    targetLinePct: 66,
    targetHint: ["주의 3.3↑", "caution 3.3+"],
  }),
  makeSpec({
    key: "fat",
    label: ["유분·지방", "Fat"],
    shortLabel: ["지방", "Fat"],
    goodHigh: false,
    ref: 3.3,
    goodThreshold: 2.2,
    cautionMin: 3.3,
    highMin: 3.8,
    targetLinePct: 66,
    targetHint: ["주의 3.3↑", "caution 3.3+"],
  }),
  makeSpec({
    key: "sodium",
    label: ["나트륨", "Sodium"],
    shortLabel: ["나트륨", "Sodium"],
    goodHigh: false,
    ref: 3.3,
    goodThreshold: 2.2,
    cautionMin: 3.3,
    highMin: 3.8,
    targetLinePct: 66,
    targetHint: ["주의 3.3↑", "caution 3.3+"],
  }),
];

const SPEC_BY_KEY: Record<NutrientKey, NutrientSpec> = Object.fromEntries(
  NUTRIENT_SPECS.map((s) => [s.key, s]),
) as Record<NutrientKey, NutrientSpec>;

const SPEC_ORDER: Record<NutrientKey, number> = Object.fromEntries(
  NUTRIENT_SPECS.map((s, i) => [s.key, i]),
) as Record<NutrientKey, number>;

export function getNutrientSpec(key: NutrientKey): NutrientSpec {
  return SPEC_BY_KEY[key];
}

function statusBadge(status: NutrientStatus): string {
  switch (status) {
    case "good":
      return tr("양호", "Good");
    case "fair":
      return tr("보통", "Fair");
    case "low":
      return tr("부족", "Low");
    case "caution":
      return tr("주의", "Caution");
    case "high":
      return tr("높음", "High");
    case "missing":
      return tr("미기록", "Not recorded");
  }
}

export function evaluateNutrient(key: NutrientKey, rawValue: unknown): NutrientEvaluation {
  const spec = SPEC_BY_KEY[key];
  const value = typeof rawValue === "number" && Number.isFinite(rawValue) ? rawValue : null;
  if (value == null) {
    return {
      spec,
      key,
      value: null,
      status: "missing",
      tone: "neutral",
      badge: statusBadge("missing"),
      isAttention: false,
      margin: Number.NEGATIVE_INFINITY,
    };
  }
  if (spec.goodHigh) {
    const warnBelow = spec.warnBelow ?? 2.0;
    const status: NutrientStatus =
      value >= spec.goodThreshold ? "good" : value < warnBelow ? "low" : "fair";
    const tone: NutrientTone = status === "good" ? "good" : status === "low" ? "warn" : "neutral";
    return {
      spec,
      key,
      value,
      status,
      tone,
      badge: statusBadge(status),
      isAttention: status === "low",
      margin: warnBelow - value,
    };
  }
  const cautionMin = spec.cautionMin ?? 3.3;
  const highMin = spec.highMin ?? 3.8;
  const status: NutrientStatus =
    value >= highMin ? "high" : value >= cautionMin ? "caution" : value <= spec.goodThreshold ? "good" : "fair";
  const tone: NutrientTone =
    status === "good" ? "good" : status === "caution" || status === "high" ? "warn" : "neutral";
  return {
    spec,
    key,
    value,
    status,
    tone,
    badge: statusBadge(status),
    isAttention: status === "caution" || status === "high",
    margin: value - cautionMin,
  };
}

export function compareNutrientPriority(a: NutrientEvaluation, b: NutrientEvaluation): number {
  if (a.isAttention !== b.isAttention) return a.isAttention ? -1 : 1;
  if (a.margin !== b.margin) return b.margin - a.margin;
  return SPEC_ORDER[a.key] - SPEC_ORDER[b.key];
}

export function evaluateAllNutrients(nutrients: Record<string, unknown> | null | undefined): NutrientEvaluation[] {
  const src = nutrients ?? {};
  return NUTRIENT_SPECS.map((s) => evaluateNutrient(s.key, src[s.key]));
}

export function rankNutrientBottlenecks(nutrients: Record<string, unknown> | null | undefined): NutrientEvaluation[] {
  return evaluateAllNutrients(nutrients)
    .filter((ev) => ev.value != null && ev.isAttention)
    .sort(compareNutrientPriority);
}

export function rankNutrientsByWeakness(nutrients: Record<string, unknown> | null | undefined): NutrientEvaluation[] {
  return evaluateAllNutrients(nutrients)
    .filter((ev) => ev.value != null)
    .sort(compareNutrientPriority);
}
