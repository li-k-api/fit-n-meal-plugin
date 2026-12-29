import { z } from "zod";

export const APP_URI = "ui://fitnmeal/workbench.html";
export const SECTION_MARKER_RE = /^\[(목표|운동|식단|체중|일일피드백|일일활동|걸음수|수면|활동)\]\s*$/m;

export type ThemeMode = "system" | "light" | "dark";
/** Workbench language setting; "auto" follows the host/browser locale the UI reports. */
export type LanguagePref = "auto" | "ko" | "en";
export type Lang = "ko" | "en";

export type PersonaId = "trainer" | "nutrition" | "overview";
export type TabId = "overview" | "review" | "analyze" | "insights" | "profile";
/** 개요 toggle: 한눈에 (glance) or 자세히 (detail), and the 자세히 tab. */
export type OverviewMode = "glance" | "detail";
export type DetailTab = "workout" | "diet" | "comprehensive";
export type BriefingModel = "off" | "flash" | "pro";
export type BriefingEffort = "low" | "medium" | "high";
/** Wide-layout sidebar preference (workbench >= 1080px). Narrower layouts ignore it. */
export type SidebarPref = "expanded" | "rail";

/** What happened to the month's snapshot in history/ when the CSV was analyzed (see scripts/monthly_review.py). */
export type HistoryWrite = "written" | "skipped_shorter" | "failed" | "disabled" | "skipped";

export interface DatasetMeta {
  id: string;
  filename: string;
  period: string;
  loadedAt: string;
  workoutSessions: number;
  mealCount: number;
  weightCount: number;
  /** Month key of the CSV in history/ (YYYY-MM). null: no dated records. Missing: loaded before the review loop. */
  month?: string | null;
  historyWrite?: HistoryWrite;
}

export type JsonObject = Record<string, unknown>;
/** A JSON value handed to analyze_csv.py through a temp file: [flag, value, pass as "@path"]. */
export type TempJsonArg = [flag: string, value: unknown, at?: boolean];

export interface SavedInsight {
  id: string;
  datasetId: string | null;
  datasetFilename: string | null;
  persona: PersonaId;
  title: string;
  summary: string;
  highlights: string[];
  markdown: string;
  followUpQuestions: string[];
  contextSnippet: string;
  createdAt: string;
}

export interface StoryTakeaway {
  tone: "positive" | "attention" | "neutral";
  badge: string;
  headline: string;
  detail?: string;
}

export interface ActionConclusion {
  priority: number;
  tag: string;
  title: string;
  reason: string;
  action: string;
}

/** One 자세히 section's explanation (docs/workbench.html#detail). */
export interface SectionExplain {
  what: string;
  why: string;
  next: string;
}

/**
 * AI briefing for one view. `conclusions` and `explain` are what the workbench shows since the
 * overview redesign; verdict / pillars / takeaways are kept optional so older saved briefings still load.
 */
export interface ViewStoryBundle {
  verdictTone?: "positive" | "attention" | "neutral";
  verdictHeadline?: string;
  verdictSubline?: string;
  pillars?: {
    strength: string;
    bottleneck: string;
    nextFocus: string;
  };
  takeaways?: Record<string, StoryTakeaway>;
  conclusions: ActionConclusion[];
  explain?: Record<string, SectionExplain>;
}

/** 한눈에 보기 lines: the one-line verdict and one line per tile. */
export interface GlanceBriefing {
  headline: string;
  weight?: string;
  workout?: string;
  diet?: string;
}

export interface DatasetBriefing {
  datasetId: string;
  generatedAt: string;
  glance?: GlanceBriefing;
  views: {
    comprehensive: ViewStoryBundle;
    workout: ViewStoryBundle;
    diet: ViewStoryBundle;
  };
}

export const StoryTakeawaySchema = z.object({
  tone: z.enum(["positive", "attention", "neutral"]),
  badge: z.string(),
  headline: z.string(),
  detail: z.string().optional(),
});

export const ActionConclusionSchema = z.object({
  priority: z.number().int().min(1).max(3),
  tag: z.string(),
  title: z.string(),
  reason: z.string(),
  action: z.string(),
});

export const CommitmentTargetSchema = z.object({
  op: z.enum(["<=", ">=", "<", ">", "between"]),
  value: z.union([z.number(), z.tuple([z.number(), z.number()])]).describe("A number; for between, [low, high]"),
});

export const CommitmentInputSchema = z.object({
  title: z.string().min(1).describe("The commitment as people read it (e.g. At most 1 late-night snack a week on weekends). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  why: z.string().optional().describe("One line of evidence with numbers (e.g. Nov: +0.4 kg on average the day after a late-night snack). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  metric: z
    .string()
    .describe("A metric ID from metricCatalog in fitnmeal_get_active_context (e.g. meal.late_night_per_week, workout.body_part_sets:shoulder, workout.exercise_1rm:<exercise name as recorded>)"),
  target: CommitmentTargetSchema,
  kind: z.enum(["habit", "experiment"]).optional(),
  carriedFrom: z.string().optional().describe("id of the earlier commitment this one carries over"),
});

export const SectionExplainSchema = z.object({
  what: z.string().min(1).describe("What was looked at: the numbers and sample size (days); at most 2 sentences"),
  why: z.string().min(1).describe("Why it matters: what it means against the profile's goal or a reference; at most 2 sentences"),
  next: z.string().min(1).describe("What to do next: one action for next month; at most 2 sentences"),
});

/** Section keys of each 자세히 tab (mcp-app/src/overviewView.ts renders them in this order). */
export const EXPLAIN_KEYS = {
  workout: ["frequency", "balance", "growth", "fatigue"],
  diet: ["nutrients", "meals", "rhythm", "patterns"],
  comprehensive: ["timeline", "weightImpact", "condition"],
} as const;

export const viewStorySchema = (keys: readonly string[]) =>
  z.object({
    conclusions: z.array(ActionConclusionSchema).min(1).max(3),
    explain: z
      .record(z.string(), SectionExplainSchema)
      .optional()
      .describe(`Notes per section. Keys: ${keys.join(", ")}`),
    // Pre-redesign fields: accepted so older agents keep working, no longer shown.
    verdictTone: z.enum(["positive", "attention", "neutral"]).optional(),
    verdictHeadline: z.string().optional(),
    verdictSubline: z.string().optional(),
    pillars: z.object({ strength: z.string(), bottleneck: z.string(), nextFocus: z.string() }).optional(),
    takeaways: z.record(z.string(), StoryTakeawaySchema).optional(),
  });

export const GlanceSchema = z.object({
  headline: z.string().min(1).max(80).describe("This month's one-line conclusion, about 40 Korean or 60 English characters"),
  weight: z.string().max(80).optional().describe("One line for the weight card, same length"),
  workout: z.string().max(80).optional().describe("One line for the workout card, same length"),
  diet: z.string().max(80).optional().describe("One line for the diet card, same length"),
});

/** Datasets kept in the file list; loading more drops the oldest along with its stored files. */
export const MAX_DATASETS = 15;
/** Files a dataset leaves in datasets/: CSV copy, analysis summary, AI briefing. */
export const DATASET_FILE_RE = /^([0-9a-z]+-[0-9a-f]{6})\.(csv|summary\.json|briefing\.json)$/;
/** analyze_csv.py's SCHEMA_VERSION. Older cached summaries are re-analyzed on read. */
export const ANALYSIS_SCHEMA = 6;
/** JSON arguments up to this size are passed inline to analyze_csv.py instead of via temp files. */
export const INLINE_JSON_ARG_MAX_BYTES = 4096;
export const MAX_REVIEW_CACHE = 24;

export interface PersistedState {
  activeDatasetId: string | null;
  datasets: DatasetMeta[];
  insights: SavedInsight[];
  theme: ThemeMode;
  autoAiBriefing: boolean;
  briefingModel: BriefingModel;
  briefingEffort: BriefingEffort;
  sidebar: SidebarPref;
  overviewMode: OverviewMode;
  detailTab: DetailTab;
  language: LanguagePref;
  /** The locale the UI last reported (host context or browser); resolves "auto". */
  uiLocale: string | null;
}
