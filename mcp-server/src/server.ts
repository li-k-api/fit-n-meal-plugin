import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  parseProfileMarkdown,
  setProfileLanguage,
  ProfileSyntaxError,
  readPaceOverride,
  serializeProfile,
  validateProfileStrict,
  type CoachingProfile,
  type ProfileMemos,
} from "./profile.js";

const execFileAsync = promisify(execFile);

/**
 * How to start Python 3 here. Windows installs from python.org or winget give `py` / `python` but no
 * `python3`, and its `python` may be the Microsoft Store stub, so each candidate is actually run and the
 * first real Python 3 wins. FITNMEAL_PYTHON (a path or command) overrides the search.
 */
type PythonCommand = { cmd: string; prefix: string[] };
let pythonCommand: Promise<PythonCommand> | null = null;

function resolvePython(): Promise<PythonCommand> {
  pythonCommand ??= (async () => {
    const override = process.env.FITNMEAL_PYTHON?.trim();
    const candidates: PythonCommand[] = override
      ? [{ cmd: override, prefix: [] }]
      : process.platform === "win32"
        ? [{ cmd: "py", prefix: ["-3"] }, { cmd: "python", prefix: [] }, { cmd: "python3", prefix: [] }]
        : [{ cmd: "python3", prefix: [] }, { cmd: "python", prefix: [] }];
    for (const c of candidates) {
      try {
        await execFileAsync(c.cmd, [...c.prefix, "-c", "import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)"], {
          timeout: 10_000,
          windowsHide: true,
        });
        return c;
      } catch {
        // not installed, the Store stub, or Python 2: try the next one
      }
    }
    pythonCommand = null; // let a later call retry once Python is installed
    const tried = candidates.map((c) => [c.cmd, ...c.prefix].join(" ")).join(", ");
    throw new Error(
      t(
        `Python 3를 찾지 못했습니다 (시도한 명령: ${tried}). Python 3를 설치하거나 FITNMEAL_PYTHON에 경로를 지정해 주세요.`,
        `Couldn't find Python 3 (tried: ${tried}). Install Python 3 or set FITNMEAL_PYTHON to its path.`,
      ),
    );
  })();
  return pythonCommand;
}

const APP_URI = "ui://fitnmeal/workbench.html";
const SECTION_MARKER_RE = /^\[(운동|식단|체중|일일피드백|일일활동|걸음수|수면|활동)\]\s*$/m;

type ThemeMode = "system" | "light" | "dark";
/** Workbench language setting; "auto" follows the host/browser locale the UI reports. */
type LanguagePref = "auto" | "ko" | "en";
type Lang = "ko" | "en";

/** Language of the text the server writes for people (errors, results); follows WorkbenchStore.lang. */
let serverLang: Lang = "ko";
const t = (ko: string, en: string): string => (serverLang === "ko" ? ko : en);

/** "ko" for a Korean BCP 47 / POSIX locale ("ko-KR", "ko_KR.UTF-8"), else "en". */
function langOf(locale: string | null | undefined): Lang {
  return (locale ?? "").toLowerCase().startsWith("ko") ? "ko" : "en";
}

/** The server process's locale, for when no UI has reported one yet (agents calling tools directly). */
function envLocale(): string {
  for (const v of ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"]) {
    if (process.env[v]) return process.env[v] as string;
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}
type PersonaId = "trainer" | "nutrition" | "overview";
type TabId = "overview" | "review" | "analyze" | "insights" | "profile";
/** 개요 toggle: 한눈에 (glance) or 자세히 (detail), and the 자세히 tab. */
type OverviewMode = "glance" | "detail";
type DetailTab = "workout" | "diet" | "comprehensive";
type BriefingModel = "off" | "flash" | "pro";
type BriefingEffort = "low" | "medium" | "high";
/** Wide-layout sidebar preference (workbench >= 1080px). Narrower layouts ignore it. */
type SidebarPref = "expanded" | "rail";

/** What happened to the month's snapshot in history/ when the CSV was analyzed (see scripts/monthly_review.py). */
type HistoryWrite = "written" | "skipped_shorter" | "failed" | "disabled" | "skipped";

interface DatasetMeta {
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

type JsonObject = Record<string, unknown>;
/** A JSON value handed to analyze_csv.py through a temp file: [flag, value, pass as "@path"]. */
type TempJsonArg = [flag: string, value: unknown, at?: boolean];

interface SavedInsight {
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

interface StoryTakeaway {
  tone: "positive" | "attention" | "neutral";
  badge: string;
  headline: string;
  detail?: string;
}

interface ActionConclusion {
  priority: number;
  tag: string;
  title: string;
  reason: string;
  action: string;
}

/** One 자세히 section's explanation (docs/workbench.html#detail). */
interface SectionExplain {
  what: string;
  why: string;
  next: string;
}

/**
 * AI briefing for one view. `conclusions` and `explain` are what the workbench shows since the
 * overview redesign; verdict / pillars / takeaways are kept optional so older saved briefings still load.
 */
interface ViewStoryBundle {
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
interface GlanceBriefing {
  headline: string;
  weight?: string;
  workout?: string;
  diet?: string;
}

interface DatasetBriefing {
  datasetId: string;
  generatedAt: string;
  glance?: GlanceBriefing;
  views: {
    comprehensive: ViewStoryBundle;
    workout: ViewStoryBundle;
    diet: ViewStoryBundle;
  };
}

const StoryTakeawaySchema = z.object({
  tone: z.enum(["positive", "attention", "neutral"]),
  badge: z.string(),
  headline: z.string(),
  detail: z.string().optional(),
});

const ActionConclusionSchema = z.object({
  priority: z.number().int().min(1).max(3),
  tag: z.string(),
  title: z.string(),
  reason: z.string(),
  action: z.string(),
});

const CommitmentTargetSchema = z.object({
  op: z.enum(["<=", ">=", "<", ">", "between"]),
  value: z.union([z.number(), z.tuple([z.number(), z.number()])]).describe("A number; for between, [low, high]"),
});

const CommitmentInputSchema = z.object({
  title: z.string().min(1).describe("The commitment as people read it (e.g. At most 1 late-night snack a week on weekends). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  why: z.string().optional().describe("One line of evidence with numbers (e.g. Nov: +0.4 kg on average the day after a late-night snack). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  metric: z
    .string()
    .describe("A metric ID from metricCatalog in fitnmeal_get_active_context (e.g. meal.late_night_per_week, workout.body_part_sets:shoulder, workout.exercise_1rm:<exercise name as recorded>)"),
  target: CommitmentTargetSchema,
  kind: z.enum(["habit", "experiment"]).optional(),
  carriedFrom: z.string().optional().describe("id of the earlier commitment this one carries over"),
});

const SectionExplainSchema = z.object({
  what: z.string().min(1).describe("What was looked at: the numbers and sample size (days); at most 2 sentences"),
  why: z.string().min(1).describe("Why it matters: what it means against the profile's goal or a reference; at most 2 sentences"),
  next: z.string().min(1).describe("What to do next: one action for next month; at most 2 sentences"),
});

/** Section keys of each 자세히 tab (mcp-app/src/main.ts renders them in this order). */
const EXPLAIN_KEYS = {
  workout: ["frequency", "balance", "growth", "fatigue"],
  diet: ["nutrients", "meals", "rhythm", "patterns"],
  comprehensive: ["timeline", "weightImpact", "condition"],
} as const;

const viewStorySchema = (keys: readonly string[]) =>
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

const GlanceSchema = z.object({
  headline: z.string().min(1).max(80).describe("This month's one-line conclusion, about 40 Korean or 60 English characters"),
  weight: z.string().max(80).optional().describe("One line for the weight card, same length"),
  workout: z.string().max(80).optional().describe("One line for the workout card, same length"),
  diet: z.string().max(80).optional().describe("One line for the diet card, same length"),
});

/** Datasets kept in the file list; loading more drops the oldest along with its stored files. */
const MAX_DATASETS = 15;
/** Files a dataset leaves in datasets/: CSV copy, analysis summary, AI briefing. */
const DATASET_FILE_RE = /^([0-9a-z]+-[0-9a-f]{6})\.(csv|summary\.json|briefing\.json)$/;

interface PersistedState {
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

/** The language analysis text is written in: the setting, else the UI's locale, else the server's. */
function effectiveLang(state: Pick<PersistedState, "language" | "uiLocale">): Lang {
  if (state.language !== "auto") return state.language;
  return langOf(state.uiLocale ?? envLocale());
}

function parseCliArgs(argv: string[]): { pluginRoot: string; dataDir: string; profilePath: string | null } {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const inferredRoot = path.resolve(selfDir, "../..");
  let pluginRoot = process.env.PLUGIN_ROOT || inferredRoot;
  let dataDir = process.env.PLUGIN_DATA || path.join(pluginRoot, ".fitnmeal-data");
  // Tests and harnesses point this at a temp file so they never touch the user's real profile.
  let profilePath: string | null = process.env.FITNMEAL_PROFILE_PATH || null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plugin-root" && argv[i + 1]) {
      pluginRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--plugin-root=")) {
      pluginRoot = arg.slice("--plugin-root=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--profile-path" && argv[i + 1]) {
      profilePath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--profile-path=")) {
      profilePath = arg.slice("--profile-path=".length);
    }
  }

  const resolvedRoot = existsSync(pluginRoot) ? realpathSync(pluginRoot) : path.resolve(pluginRoot);
  return {
    pluginRoot: resolvedRoot,
    dataDir: path.resolve(dataDir),
    profilePath: profilePath ? path.resolve(profilePath) : null,
  };
}

class ProfileValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`${t("프로필 값이 올바르지 않습니다", "Invalid profile values")}: ${issues.join(" / ")}`);
    this.name = "ProfileValidationError";
  }
}

/** analyze_csv.py's SCHEMA_VERSION. Older cached summaries are re-analyzed on read. */
const ANALYSIS_SCHEMA = 5;
/** JSON arguments up to this size are passed inline to analyze_csv.py instead of via temp files. */
const INLINE_JSON_ARG_MAX_BYTES = 4096;
const MAX_REVIEW_CACHE = 24;

type FileStamp = { mtimeNs: bigint; size: bigint };

interface CachedProfile {
  mtimeNs: bigint;
  size: bigint;
  lang: Lang;
  markdown: string;
  profile: CoachingProfile;
  memos: ProfileMemos;
  hasFrontmatter: boolean;
  issues: string[];
  analysisSubset: Record<string, unknown> | null;
  analysisHash: string;
  reviewSubset: JsonObject | null;
  reviewHash: string;
}

interface CachedAnalysis {
  mtimeNs: bigint;
  size: bigint;
  full: Record<string, unknown>;
  compact: Record<string, unknown>;
}

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

class WorkbenchStore {
  /** Language of the text the analyzer writes (warnings, review labels). Cached summaries in another language are re-analyzed. */
  lang: Lang = "ko";
  readonly pluginRoot: string;
  readonly dataDir: string;
  readonly datasetsDir: string;
  /** Monthly snapshots + commitments (scripts/monthly_review.py). Survives dataset deletion and the 15 cap. */
  readonly historyDir: string;
  readonly statePath: string;
  /** Single source of truth: `<plugin root>/user-profile.md` (gitignored), the file skills and README use. */
  readonly profilePath: string;
  /** Pre-6-1 location; migrated once by ensureInitialized(). */
  readonly legacyProfilePath: string;

  private initPromise: Promise<void> | null = null;
  private readonly inMutation = new AsyncLocalStorage<boolean>();
  private mutationTail: Promise<void> = Promise.resolve();
  private stateCache: { mtimeNs: bigint; size: bigint; state: PersistedState } | null = null;
  private profileCache: CachedProfile | null = null;
  private profileInFlight: Promise<CachedProfile> | null = null;
  private profileEpoch = 0;
  private analysisCache = new Map<string, CachedAnalysis>();
  private briefingCache = new Map<string, { mtimeNs: bigint; size: bigint; briefing: DatasetBriefing }>();
  private reviewCache = new Map<string, JsonObject | null>();

  constructor(pluginRoot: string, dataDir: string, profilePath: string | null = null) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.datasetsDir = path.join(dataDir, "datasets");
    this.historyDir = path.join(dataDir, "history");
    this.statePath = path.join(dataDir, "state.json");
    this.profilePath = profilePath ?? path.join(pluginRoot, "user-profile.md");
    this.legacyProfilePath = path.join(dataDir, "profile.md");
  }

  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inMutation.getStore()) return fn();
    const run = this.mutationTail.then(() => this.inMutation.run(true, fn));
    this.mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async updateState<T>(mutator: (state: PersistedState) => T | Promise<T>): Promise<{ state: PersistedState; result: T }> {
    return this.runExclusive(async () => {
      const state = await this.readState();
      const result = await mutator(state);
      await this.writeState(state);
      return { state, result };
    });
  }

  private async statFile(filePath: string): Promise<FileStamp | null> {
    try {
      const st = await fs.stat(filePath, { bigint: true });
      return { mtimeNs: st.mtimeNs, size: st.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  }

  ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.doEnsureInitialized().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async doEnsureInitialized(): Promise<void> {
    await fs.mkdir(this.datasetsDir, { recursive: true });
    if (!existsSync(this.statePath)) {
      const initial: PersistedState = {
        activeDatasetId: null,
        datasets: [],
        insights: [],
        theme: "system",
        autoAiBriefing: true,
        briefingModel: "flash",
        briefingEffort: "medium",
        sidebar: "expanded",
        overviewMode: "glance",
        detailTab: "workout",
        language: "auto",
        uiLocale: null,
      };
      await this.writeFileAtomic(this.statePath, JSON.stringify(initial, null, 2));
    }
    await this.migrateLegacyProfile();
    if (!existsSync(this.profilePath)) {
      // The workbench language isn't known before the first UI call, so the server's own locale picks the example.
      const exampleName = langOf(envLocale()) === "ko" ? "user-profile.example.md" : "user-profile.example.en.md";
      const exampleProfile = path.join(this.pluginRoot, "templates", exampleName);
      let seedText = "# Fit&Meal coaching profile\n\n- Height/weight:\n- Goal:\n- Workouts per week:\n- Health/skin notes:\n";
      if (existsSync(exampleProfile)) {
        seedText = await fs.readFile(exampleProfile, "utf-8");
      }
      await this.writeFileAtomic(this.profilePath, seedText);
    }
  }

  async readState(): Promise<PersistedState> {
    await this.ensureInitialized();
    const st = await this.statFile(this.statePath);
    if (st && this.stateCache && this.stateCache.mtimeNs === st.mtimeNs && this.stateCache.size === st.size) {
      const cachedState = structuredClone(this.stateCache.state);
      this.setLang(effectiveLang(cachedState));
      return cachedState;
    }
    const raw = await fs.readFile(this.statePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const legacyAuto = typeof parsed.autoAiBriefing === "boolean" ? parsed.autoAiBriefing : true;
    const briefingModel: BriefingModel =
      parsed.briefingModel === "off" || parsed.briefingModel === "flash" || parsed.briefingModel === "pro"
        ? parsed.briefingModel
        : legacyAuto
          ? "flash"
          : "off";
    const briefingEffort: BriefingEffort =
      parsed.briefingEffort === "low" || parsed.briefingEffort === "medium" || parsed.briefingEffort === "high"
        ? parsed.briefingEffort
        : "medium";
    const state: PersistedState = {
      activeDatasetId: parsed.activeDatasetId ?? null,
      datasets: Array.isArray(parsed.datasets) ? parsed.datasets : [],
      insights: Array.isArray(parsed.insights) ? parsed.insights : [],
      theme: parsed.theme === "light" || parsed.theme === "dark" ? parsed.theme : "system",
      autoAiBriefing: briefingModel !== "off",
      briefingModel,
      briefingEffort,
      // Older state files have no `sidebar`; anything unexpected falls back to the expanded default.
      sidebar: parsed.sidebar === "rail" ? "rail" : "expanded",
      overviewMode: parsed.overviewMode === "detail" ? "detail" : "glance",
      detailTab: parsed.detailTab === "diet" || parsed.detailTab === "comprehensive" ? parsed.detailTab : "workout",
      language: parsed.language === "ko" || parsed.language === "en" ? parsed.language : "auto",
      uiLocale: typeof parsed.uiLocale === "string" && parsed.uiLocale ? parsed.uiLocale : null,
    };
    if (st) {
      this.stateCache = { mtimeNs: st.mtimeNs, size: st.size, state: structuredClone(state) };
    }
    this.setLang(effectiveLang(state));
    return state;
  }

  /** Switches the analyzer language; the metric catalog is cached per language. */
  private setLang(lang: Lang): void {
    if (lang !== this.lang) this.metricCatalogCache = null;
    this.lang = lang;
    serverLang = lang;
    setProfileLanguage(lang);
  }

  async writeState(state: PersistedState): Promise<void> {
    this.setLang(effectiveLang(state));
    await this.writeFileAtomic(this.statePath, JSON.stringify(state, null, 2));
    const st = await this.statFile(this.statePath);
    this.stateCache = st ? { mtimeNs: st.mtimeNs, size: st.size, state: structuredClone(state) } : null;
  }

  /**
   * Before 6-1 the workbench edited `<data dir>/profile.md` (seeded once from user-profile.md) while
   * skills read `user-profile.md`, so edits never reached them. Fold the legacy copy into the root
   * file once: the newer one wins, the loser is backed up in the data dir, and the legacy file is
   * renamed so this never runs again.
   */
  private async migrateLegacyProfile(): Promise<void> {
    if (!existsSync(this.legacyProfilePath)) return;
    const legacy = await fs.readFile(this.legacyProfilePath, "utf-8");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    if (!existsSync(this.profilePath)) {
      await this.writeFileAtomic(this.profilePath, legacy);
    } else {
      const current = await fs.readFile(this.profilePath, "utf-8");
      if (current.trim() !== legacy.trim()) {
        const [legacyStat, currentStat] = await Promise.all([fs.stat(this.legacyProfilePath), fs.stat(this.profilePath)]);
        if (legacyStat.mtimeMs > currentStat.mtimeMs) {
          await fs.writeFile(path.join(this.dataDir, `user-profile.backup-${stamp}.md`), current, "utf-8");
          await this.writeFileAtomic(this.profilePath, legacy);
        } else {
          await fs.writeFile(path.join(this.dataDir, `profile.legacy-${stamp}.md`), legacy, "utf-8");
        }
      }
    }
    await fs.rename(this.legacyProfilePath, `${this.legacyProfilePath}.migrated`);
  }

  private async writeFileAtomic(filePath: string, text: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmp, text, "utf-8");
      await fs.rename(tmp, filePath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  async readProfile(): Promise<string> {
    await this.ensureInitialized();
    return fs.readFile(this.profilePath, "utf-8");
  }

  private async getCachedProfile(): Promise<CachedProfile> {
    await this.ensureInitialized();
    const st = await this.statFile(this.profilePath);
    if (
      st &&
      this.profileCache &&
      this.profileCache.mtimeNs === st.mtimeNs &&
      this.profileCache.size === st.size &&
      this.profileCache.lang === this.lang
    ) {
      return this.profileCache;
    }
    if (this.profileInFlight) return this.profileInFlight;

    const epoch = this.profileEpoch;
    const targetLang = this.lang;
    const promise = (async (): Promise<CachedProfile> => {
      const markdown = await fs.readFile(this.profilePath, "utf-8");
      const afterSt = (await this.statFile(this.profilePath)) ?? st;
      let parsed: { profile: CoachingProfile; memos: ProfileMemos; hasFrontmatter: boolean; issues: string[] };
      try {
        parsed = parseProfileMarkdown(markdown);
      } catch (err) {
        const msg = err instanceof ProfileSyntaxError ? err.message : String(err);
        parsed = { profile: {}, memos: {}, hasFrontmatter: true, issues: [msg] };
      }

      const analysisSubsetObj: Record<string, unknown> = {};
      for (const key of ["skin", "condition", "daily_log"] as const) {
        if (parsed.profile[key]) analysisSubsetObj[key] = parsed.profile[key];
      }
      const hasAnalysisSubset = Object.keys(analysisSubsetObj).length > 0;
      const analysisSubset = hasAnalysisSubset ? analysisSubsetObj : null;
      const analysisHash = hasAnalysisSubset
        ? crypto.createHash("sha256").update(stableStringify(analysisSubsetObj)).digest("hex").slice(0, 12)
        : "none";

      const reviewSubsetObj: JsonObject = {};
      for (const key of ["body", "training", "diet"] as const) {
        if (parsed.profile[key]) reviewSubsetObj[key] = parsed.profile[key];
      }
      const pace = readPaceOverride(markdown);
      if (pace) reviewSubsetObj.body = { ...((reviewSubsetObj.body as JsonObject | undefined) ?? {}), pace_pct_per_week: pace };
      const hasReviewSubset = Object.keys(reviewSubsetObj).length > 0;
      const reviewSubset = hasReviewSubset ? reviewSubsetObj : null;
      const reviewHash = hasReviewSubset
        ? crypto.createHash("sha256").update(stableStringify(reviewSubsetObj)).digest("hex").slice(0, 12)
        : "none";

      const entry: CachedProfile = {
        mtimeNs: afterSt?.mtimeNs ?? -1n,
        size: afterSt?.size ?? -1n,
        lang: targetLang,
        markdown,
        profile: parsed.profile,
        memos: parsed.memos,
        hasFrontmatter: parsed.hasFrontmatter,
        issues: parsed.issues,
        analysisSubset,
        analysisHash,
        reviewSubset,
        reviewHash,
      };
      if (this.profileEpoch === epoch && this.lang === targetLang && afterSt) {
        this.profileCache = entry;
      }
      return entry;
    })().finally(() => {
      if (this.profileInFlight === promise) this.profileInFlight = null;
    });

    this.profileInFlight = promise;
    return promise;
  }

  private invalidateProfileCache(): void {
    this.profileEpoch += 1;
    this.profileCache = null;
    this.profileInFlight = null;
  }

  /** Structured view for the UI and analysis. A broken file yields an empty profile plus an issue. */
  async readProfileParsed(): Promise<{
    markdown: string;
    profile: CoachingProfile;
    memos: ProfileMemos;
    hasFrontmatter: boolean;
    issues: string[];
  }> {
    const c = await this.getCachedProfile();
    return {
      markdown: c.markdown,
      profile: structuredClone(c.profile),
      memos: { ...c.memos },
      hasFrontmatter: c.hasFrontmatter,
      issues: [...c.issues],
    };
  }

  /** Raw markdown save (markdown mode). Broken YAML is rejected and the existing file is kept. */
  async writeProfile(markdown: string): Promise<string[]> {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const parsed = parseProfileMarkdown(markdown); // throws ProfileSyntaxError
      await this.writeFileAtomic(this.profilePath, markdown);
      this.invalidateProfileCache();
      return parsed.issues;
    });
  }

  /** Structured save (form mode). Invalid fields reject the save; unknown keys in the file survive. */
  async writeProfileStructured(profile: unknown, memos: ProfileMemos): Promise<void> {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const { profile: valid, issues } = validateProfileStrict(profile);
      if (issues.length) throw new ProfileValidationError(issues);
      const previous = await fs.readFile(this.profilePath, "utf-8").catch(() => "");
      await this.writeFileAtomic(this.profilePath, serializeProfile(valid, memos, previous));
      this.invalidateProfileCache();
    });
  }

  /**
   * The profile fields the Python analyzer uses (keywords, daily-log metrics), plus a hash of them.
   * Cached summaries carry the hash; a mismatch (profile edited since) triggers a re-analysis.
   */
  async analysisProfile(): Promise<{ subset: Record<string, unknown> | null; hash: string }> {
    const c = await this.getCachedProfile();
    return { subset: c.analysisSubset, hash: c.analysisHash };
  }

  /** Profile fields only the monthly review uses (goal pace, focus, suggestions). Passed separately from
   *  analysisProfile() so editing them neither changes the analysis nor triggers a re-analysis. */
  async reviewProfile(): Promise<JsonObject | null> {
    const c = await this.getCachedProfile();
    return c.reviewSubset;
  }

  private async reviewProfileInfo(): Promise<{ subset: JsonObject | null; hash: string }> {
    const c = await this.getCachedProfile();
    return { subset: c.reviewSubset, hash: c.reviewHash };
  }

  /**
   * Runs scripts/analyze_csv.py. Small JSON arguments are passed inline; large ones go through temp
   * files in the data dir. A non-zero exit that still printed JSON (validation errors) resolves with
   * that code; anything else rejects.
   */
  async runScript(args: string[], jsonArgs: TempJsonArg[] = []): Promise<{ code: number; json: JsonObject }> {
    const scriptPath = path.join(this.pluginRoot, "scripts", "analyze_csv.py");
    await this.readState(); // keeps this.lang in step with the saved language setting
    const full = [scriptPath, ...args, "--lang", this.lang];
    const temps: string[] = [];
    try {
      for (const [flag, value, at] of jsonArgs) {
        if (value == null) continue;
        const serialized = JSON.stringify(value);
        if (Buffer.byteLength(serialized, "utf-8") <= INLINE_JSON_ARG_MAX_BYTES) {
          full.push(flag, serialized);
        } else {
          await fs.mkdir(this.dataDir, { recursive: true });
          const tmp = path.join(this.dataDir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
          await fs.writeFile(tmp, serialized, "utf-8");
          temps.push(tmp);
          full.push(flag, at ? `@${tmp}` : tmp);
        }
      }
      try {
        const py = await resolvePython();
        const { stdout } = await execFileAsync(py.cmd, [...py.prefix, ...full], {
          maxBuffer: 10 * 1024 * 1024,
          windowsHide: true,
          // Windows pipes otherwise default to the ANSI code page (cp949), which garbles Korean JSON
          env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        });
        return { code: 0, json: JSON.parse(stdout) as JsonObject };
      } catch (err) {
        const e = err as { code?: unknown; stdout?: unknown };
        if (typeof e.code === "number" && typeof e.stdout === "string" && e.stdout.trim()) {
          try {
            return { code: e.code, json: JSON.parse(e.stdout) as JsonObject };
          } catch {
            // not JSON: fall through to the original error
          }
        }
        throw err;
      }
    } finally {
      await Promise.all(temps.map((t) => fs.rm(t, { force: true })));
    }
  }

  /** `history`: also save the month's snapshot to history/ and grade its commitments (result in
   *  `monthly_review`); `force` replaces a stored snapshot that covers more days. */
  async runAnalyzer(csvPath: string, history?: { force?: boolean }): Promise<JsonObject> {
    const { subset, hash } = await this.analysisProfile();
    const args = [csvPath, "--format", "json"];
    const jsonArgs: TempJsonArg[] = [["--profile-json", subset]];
    if (history) {
      args.push("--history-dir", this.historyDir);
      if (history.force) args.push("--force-history-write");
      jsonArgs.push(["--review-profile-json", await this.reviewProfile()]);
    }
    const { code, json } = await this.runScript(args, jsonArgs);
    if (code !== 0) throw new Error(t(`분석기가 실패했습니다 (exit ${code}).`, `The analyzer failed (exit ${code}).`));
    json.profile_hash = hash;
    return json;
  }

  async patchDatasetMeta(datasetId: string, patch: Partial<DatasetMeta>): Promise<void> {
    await this.updateState((state) => {
      const meta = state.datasets.find((d) => d.id === datasetId);
      if (!meta) return;
      Object.assign(meta, patch);
    });
  }

  private async historyDirSignature(): Promise<string> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.historyDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return "empty";
      throw err;
    }
    const jsonFiles = entries.filter((name) => name.endsWith(".json")).sort();
    if (jsonFiles.length === 0) return "empty";
    const stats = await Promise.all(
      jsonFiles.map(async (name) => {
        const st = await this.statFile(path.join(this.historyDir, name));
        return `${name}:${st?.mtimeNs ?? -1n}:${st?.size ?? -1n}`;
      }),
    );
    return stats.join("|");
  }

  /** The `monthly_review` of a dataset's month, from history files (no CSV re-analysis, nothing written). */
  async readReview(meta: DatasetMeta | null): Promise<JsonObject | null> {
    if (!meta?.month) return null;
    try {
      const [sig, revProf] = await Promise.all([this.historyDirSignature(), this.reviewProfileInfo()]);
      const cacheKey = `${meta.month}::${this.lang}::${revProf.hash}::${sig}`;
      if (this.reviewCache.has(cacheKey)) {
        const cached = this.reviewCache.get(cacheKey) ?? null;
        return cached ? structuredClone(cached) : null;
      }
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--review-month", meta.month],
        [["--review-profile-json", revProf.subset]],
      );
      const review = (json.monthly_review as JsonObject | undefined) ?? null;
      setBoundedCache(this.reviewCache, cacheKey, review ? structuredClone(review) : null, MAX_REVIEW_CACHE);
      return review;
    } catch (err) {
      console.error("[fitnmeal] monthly review failed:", err);
      return null;
    }
  }

  /** Re-runs a dataset's CSV with history writing (optionally forced) and records the outcome on its meta. */
  async writeDatasetHistory(datasetId: string, force: boolean): Promise<JsonObject | null> {
    return this.runExclusive(async () => {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (!existsSync(csvPath)) throw new Error(t("워크벤치에 저장된 CSV 사본이 없습니다. CSV를 다시 불러와 주세요.", "The workbench has no saved copy of this CSV. Load the CSV again."));
      const review = takeReview(await this.runAnalyzer(csvPath, { force }));
      await this.patchDatasetMeta(datasetId, reviewMeta(review));
      return review;
    });
  }

  /** Datasets loaded before the review loop have no `month`: save their snapshots once, oldest first,
   *  so past months show up in trends. A shorter CSV never replaces a longer stored month. */
  async backfillHistory(): Promise<number> {
    const state = await this.readState();
    const pending = state.datasets.filter((d) => d.month === undefined).reverse();
    for (const meta of pending) {
      try {
        await this.writeDatasetHistory(meta.id, false);
      } catch (err) {
        console.error(`[fitnmeal] saving the monthly record of ${meta.filename} failed:`, err);
        await this.patchDatasetMeta(meta.id, { month: null, historyWrite: "failed" });
      }
    }
    return pending.length;
  }

  /** Saves commitments from an insight as `proposed`; the user accepts them in the workbench. */
  async proposeCommitments(items: JsonObject[], sourceMonth: string): Promise<{ added: JsonObject[]; errors: JsonObject[] }> {
    return this.runExclusive(async () => {
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--commit-status", "proposed", "--commit-month", sourceMonth],
        [["--commit", items, true]],
      );
      return {
        added: Array.isArray(json.added) ? (json.added as JsonObject[]) : [],
        errors: Array.isArray(json.errors) ? (json.errors as JsonObject[]) : [],
      };
    });
  }

  /** "약속으로 담기" on a coach pick: Python picks the default target and title (monthly_review.default_target). */
  async adoptSuggestion(metric: string, sourceMonth: string, reason?: string): Promise<{ added: JsonObject[]; errors: JsonObject[] }> {
    return this.runExclusive(async () => {
      const args = ["--history-dir", this.historyDir, "--adopt", metric, "--commit-month", sourceMonth];
      if (reason) args.push("--adopt-reason", reason);
      const { json } = await this.runScript(args, [["--review-profile-json", await this.reviewProfile()]]);
      return {
        added: Array.isArray(json.added) ? (json.added as JsonObject[]) : [],
        errors: Array.isArray(json.errors) ? (json.errors as JsonObject[]) : [],
      };
    });
  }

  async updateCommitment(update: { id: string; action: string; target?: unknown }): Promise<JsonObject> {
    return this.runExclusive(async () => {
      const { code, json } = await this.runScript(["--history-dir", this.historyDir], [["--update-commitment", update, true]]);
      if (code !== 0) throw new Error(typeof json.error === "string" ? json.error : t("약속을 바꾸지 못했습니다.", "Couldn't change the commitment."));
      return json.updated as JsonObject;
    });
  }

  async historyReport(months?: number, metrics?: string[]): Promise<JsonObject> {
    const args = ["--history-dir", this.historyDir, "--history-report"];
    if (months) args.push("--months", String(months));
    if (metrics?.length) args.push("--metrics", metrics.join(","));
    return (await this.runScript(args)).json;
  }

  private metricCatalogCache: JsonObject | null = null;

  async metricCatalog(): Promise<JsonObject | null> {
    if (!this.metricCatalogCache) {
      try {
        this.metricCatalogCache = (await this.runScript(["--list-metrics"])).json;
      } catch (err) {
        console.error("[fitnmeal] couldn't read the metric catalog:", err);
        return null;
      }
    }
    return this.metricCatalogCache;
  }

  /** "기록 초기화": moves history/ aside (never deletes it) so the loop starts fresh. */
  async resetHistory(): Promise<string | null> {
    return this.runExclusive(async () => {
      if (!existsSync(this.historyDir)) return null;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backup = `${this.historyDir}.reset-${stamp}`;
      await fs.rename(this.historyDir, backup);
      this.reviewCache.clear();
      return backup;
    });
  }

  async loadCsvText(
    filename: string,
    csvText: string,
  ): Promise<{ meta: DatasetMeta; analysis: Record<string, unknown>; review: JsonObject | null }> {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const normalized = csvText.replace(/^\uFEFF/, "");
      if (!SECTION_MARKER_RE.test(normalized)) {
        throw new Error(
          t(
            "유효한 Fit&Meal CSV 형식이 아닙니다. [운동], [식단], [체중], [일일피드백] 섹션 헤더 중 하나 이상이 포함되어야 합니다.",
            "Not a valid Fit&Meal CSV. It needs at least one of the section headers [운동], [식단], [체중] or [일일피드백].",
          ),
        );
      }

      const safeBase = path.basename(filename || "dataset.csv").replace(/[^\w.\-가-힣]/g, "_");
      const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
      const csvPath = path.join(this.datasetsDir, `${id}.csv`);
      const summaryPath = path.join(this.datasetsDir, `${id}.summary.json`);

      await this.writeFileAtomic(csvPath, normalized);
      let analysis: Record<string, unknown>;
      try {
        analysis = await this.runAnalyzer(csvPath, {});
      } catch (err) {
        await fs.rm(csvPath, { force: true });
        throw err;
      }
      // The review depends on commitments and other months, so it is recomputed on demand, never cached.
      const review = takeReview(analysis);

      analysis.source_file = safeBase;
      await this.writeFileAtomic(summaryPath, JSON.stringify(analysis, null, 2));
      const summaryStat = await this.statFile(summaryPath);
      if (summaryStat) {
        setBoundedCache(
          this.analysisCache,
          id,
          {
            mtimeNs: summaryStat.mtimeNs,
            size: summaryStat.size,
            full: analysis,
            compact: compactAnalysisForUi(analysis),
          },
          MAX_DATASETS,
        );
      }

      const metadata = (analysis.metadata as Record<string, string> | undefined) ?? {};
      const workout = (analysis.workout as Record<string, unknown> | undefined) ?? {};
      const mealOverall = ((analysis.meal as Record<string, unknown> | undefined)?.overall as Record<string, unknown> | undefined) ?? {};
      const weight = (analysis.weight as Record<string, unknown> | undefined) ?? {};

      const meta: DatasetMeta = {
        id,
        filename: safeBase,
        period: metadata.period || t("기간 미기재", "period not stated"),
        loadedAt: new Date().toISOString(),
        workoutSessions: Number(workout.total_clean_sessions ?? 0),
        mealCount: Number(mealOverall.meal_count ?? 0),
        weightCount: Number(weight.count ?? 0),
        ...reviewMeta(review),
      };

      const state = await this.readState();
      const all = [meta, ...state.datasets];
      state.datasets = all.slice(0, MAX_DATASETS);
      state.activeDatasetId = meta.id;
      // A new month opens on the summary, whatever mode was used last.
      state.overviewMode = "glance";
      await this.writeState(state);
      await Promise.all(all.slice(MAX_DATASETS).map((d) => this.removeDatasetFiles(d.id)));

      return { meta, analysis, review };
    });
  }

  /** Removes a dataset from the list and deletes its stored CSV copy, summary and briefing.
   *  When it was the active one, the most recent remaining dataset becomes active. */
  async deleteDataset(datasetId: string): Promise<boolean> {
    return this.runExclusive(async () => {
      const state = await this.readState();
      if (!state.datasets.some((d) => d.id === datasetId)) return false;
      state.datasets = state.datasets.filter((d) => d.id !== datasetId);
      if (state.activeDatasetId === datasetId) {
        state.activeDatasetId = state.datasets[0]?.id ?? null;
      }
      await this.writeState(state);
      await this.removeDatasetFiles(datasetId);
      return true;
    });
  }

  private async removeDatasetFiles(datasetId: string): Promise<void> {
    this.analysisCache.delete(datasetId);
    this.briefingCache.delete(datasetId);
    await Promise.all(
      ["csv", "summary.json", "briefing.json"].map((ext) =>
        fs.rm(path.join(this.datasetsDir, `${datasetId}.${ext}`), { force: true }),
      ),
    );
  }

  /** Deletes stored files of datasets no longer in the list (left behind by versions that dropped
   *  datasets past the cap without cleaning up). Run once at startup, before any CSV load is in flight. */
  async pruneOrphanDatasetFiles(): Promise<number> {
    return this.runExclusive(async () => {
      const state = await this.readState();
      const known = new Set(state.datasets.map((d) => d.id));
      const entries = await fs.readdir(this.datasetsDir);
      const orphans = entries.filter((name) => {
        const m = DATASET_FILE_RE.exec(name);
        return m !== null && !known.has(m[1]);
      });
      await Promise.all(orphans.map((name) => fs.rm(path.join(this.datasetsDir, name), { force: true })));
      return orphans.length;
    });
  }

  private async loadAnalysisEntry(datasetId: string | null): Promise<CachedAnalysis | null> {
    if (!datasetId) return null;
    const summaryPath = path.join(this.datasetsDir, `${datasetId}.summary.json`);
    const [st, { hash }] = await Promise.all([this.statFile(summaryPath), this.analysisProfile()]);
    if (!st) {
      this.analysisCache.delete(datasetId);
      return null;
    }
    const isFresh = (data: Record<string, unknown>, targetHash: string, targetLang: Lang) =>
      Number(data.schema_version ?? 1) >= ANALYSIS_SCHEMA &&
      (data.lang ?? "ko") === targetLang &&
      (data.profile_hash ?? "none") === targetHash;

    const cached = this.analysisCache.get(datasetId);
    if (cached && cached.mtimeNs === st.mtimeNs && cached.size === st.size && isFresh(cached.full, hash, this.lang)) {
      return cached;
    }

    const raw = await fs.readFile(summaryPath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // Re-analyze old schemas, summaries in another language and ones computed with a different profile (edited since).
    if (!isFresh(parsed, hash, this.lang)) {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (existsSync(csvPath)) {
        return this.runExclusive(async () => {
          const [curSt, { hash: curHash }] = await Promise.all([this.statFile(summaryPath), this.analysisProfile()]);
          if (!curSt) {
            this.analysisCache.delete(datasetId);
            return null;
          }
          const curCached = this.analysisCache.get(datasetId);
          if (
            curCached &&
            curCached.mtimeNs === curSt.mtimeNs &&
            curCached.size === curSt.size &&
            isFresh(curCached.full, curHash, this.lang)
          ) {
            return curCached;
          }
          try {
            const upgraded = await this.runAnalyzer(csvPath);
            if (typeof parsed.source_file === "string" && parsed.source_file) {
              upgraded.source_file = parsed.source_file;
            }
            await this.writeFileAtomic(summaryPath, JSON.stringify(upgraded, null, 2));
            const upgradedSt = await this.statFile(summaryPath);
            const entry: CachedAnalysis = {
              mtimeNs: upgradedSt?.mtimeNs ?? curSt.mtimeNs,
              size: upgradedSt?.size ?? curSt.size,
              full: upgraded,
              compact: compactAnalysisForUi(upgraded),
            };
            if (upgradedSt) setBoundedCache(this.analysisCache, datasetId, entry, MAX_DATASETS);
            return entry;
          } catch {
            return {
              mtimeNs: curSt.mtimeNs,
              size: curSt.size,
              full: parsed,
              compact: compactAnalysisForUi(parsed),
            };
          }
        });
      }
      return {
        mtimeNs: st.mtimeNs,
        size: st.size,
        full: parsed,
        compact: compactAnalysisForUi(parsed),
      };
    }

    const entry: CachedAnalysis = {
      mtimeNs: st.mtimeNs,
      size: st.size,
      full: parsed,
      compact: compactAnalysisForUi(parsed),
    };
    setBoundedCache(this.analysisCache, datasetId, entry, MAX_DATASETS);
    return entry;
  }

  async readAnalysis(datasetId: string | null): Promise<Record<string, unknown> | null> {
    const entry = await this.loadAnalysisEntry(datasetId);
    return entry ? entry.full : null;
  }

  async readCompactAnalysis(datasetId: string | null): Promise<Record<string, unknown> | null> {
    const entry = await this.loadAnalysisEntry(datasetId);
    return entry ? entry.compact : null;
  }

  async readBriefing(datasetId: string | null): Promise<DatasetBriefing | null> {
    if (!datasetId) return null;
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    const st = await this.statFile(briefingPath);
    if (!st) {
      this.briefingCache.delete(datasetId);
      return null;
    }
    const cached = this.briefingCache.get(datasetId);
    if (cached && cached.mtimeNs === st.mtimeNs && cached.size === st.size) {
      return cached.briefing;
    }
    try {
      const raw = await fs.readFile(briefingPath, "utf-8");
      const briefing = JSON.parse(raw) as DatasetBriefing;
      setBoundedCache(this.briefingCache, datasetId, { mtimeNs: st.mtimeNs, size: st.size, briefing }, MAX_DATASETS);
      return briefing;
    } catch {
      return null;
    }
  }

  async writeBriefing(datasetId: string, views: DatasetBriefing["views"], glance?: GlanceBriefing): Promise<DatasetBriefing> {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const briefing: DatasetBriefing = {
        datasetId,
        generatedAt: new Date().toISOString(),
        ...(glance ? { glance } : {}),
        views,
      };
      const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
      await this.writeFileAtomic(briefingPath, JSON.stringify(briefing, null, 2));
      const st = await this.statFile(briefingPath);
      if (st) {
        setBoundedCache(this.briefingCache, datasetId, { mtimeNs: st.mtimeNs, size: st.size, briefing }, MAX_DATASETS);
      }
      return briefing;
    });
  }

  async findPresets(): Promise<{ localCsvName: string | null }> {
    let localCsvName: string | null = null;
    try {
      const entries = await fs.readdir(this.pluginRoot);
      const csvs = entries.filter((f) => /^fitnmeal_.*\.csv$/i.test(f)).sort().reverse();
      if (csvs.length > 0) localCsvName = csvs[0];
    } catch {
      localCsvName = null;
    }
    return { localCsvName };
  }

  async buildUiPayload(preferredTab?: TabId): Promise<Record<string, unknown>> {
    let state = await this.readState();
    let activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
    if (!activeMeta && state.datasets.length > 0) {
      const updated = await this.updateState((s) => {
        const existing = s.datasets.find((d) => d.id === s.activeDatasetId) ?? null;
        if (!existing && s.datasets.length > 0) {
          s.activeDatasetId = s.datasets[0].id;
        }
        return s.datasets.find((d) => d.id === s.activeDatasetId) ?? null;
      });
      state = updated.state;
      activeMeta = updated.result;
    }

    const [profileInfo, presets, compactAnalysis, briefing, review] = await Promise.all([
      this.readProfileParsed(),
      this.findPresets(),
      activeMeta ? this.readCompactAnalysis(activeMeta.id) : Promise.resolve(null),
      activeMeta ? this.readBriefing(activeMeta.id) : Promise.resolve(null),
      this.readReview(activeMeta),
    ]);
    const profileMarkdown = profileInfo.markdown;

    return {
      activeDataset: activeMeta,
      datasets: state.datasets,
      analysis: compactAnalysis,
      briefing,
      review,
      autoAiBriefing: state.briefingModel !== "off",
      briefingModel: state.briefingModel,
      briefingEffort: state.briefingEffort,
      profileMarkdown,
      profile: profileInfo.profile,
      profileMemos: profileInfo.memos,
      profileHasFrontmatter: profileInfo.hasFrontmatter,
      profileIssues: profileInfo.issues,
      insights: state.insights,
      theme: state.theme,
      sidebar: state.sidebar,
      overviewMode: state.overviewMode,
      detailTab: state.detailTab,
      language: state.language,
      lang: this.lang,
      presets,
      preferredTab: preferredTab ?? null,
    };
  }
}

/** JSON with object keys sorted, so equal profiles always hash the same. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Removes `monthly_review` from an analysis (it is never cached in summary.json) and returns it. */
function takeReview(analysis: JsonObject): JsonObject | null {
  const review = analysis.monthly_review;
  delete analysis.monthly_review;
  return review && typeof review === "object" ? (review as JsonObject) : null;
}

function reviewMeta(review: JsonObject | null): Pick<DatasetMeta, "month" | "historyWrite"> {
  const month = review && !review.error && typeof review.month === "string" ? review.month : null;
  const write = review?.history_write;
  const historyWrite: HistoryWrite =
    write === "written" || write === "skipped_shorter" || write === "failed" || write === "disabled" ? write : "skipped";
  return { month, historyWrite };
}

const MONTH_LABEL_RE = /^(\d{4})-(\d{2})$/;
function monthLabel(month: unknown): string {
  const m = typeof month === "string" ? MONTH_LABEL_RE.exec(month) : null;
  if (!m) return String(month ?? "");
  const en = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return t(`${Number(m[2])}월`, en);
}

/** One line about the active month's commitments, for text summaries. Empty when there's nothing to say. */
function reviewLine(review: JsonObject | null | undefined): string {
  if (!review || review.error) return "";
  const c = (review.commitments ?? {}) as { graded?: unknown[]; summary?: Record<string, number>; upcoming?: unknown[] };
  const parts: string[] = [];
  if (c.graded?.length) {
    const s = c.summary ?? {};
    const scope = review.complete
      ? t("채점", "graded")
      : t(`중간 점검(${String(review.through ?? "")}까지)`, `mid-month check (through ${String(review.through ?? "")})`);
    parts.push(
      t(
        `${monthLabel(review.month)} 약속 ${scope}: 달성 ${s.achieved ?? 0} · 부분 ${s.partial ?? 0} · 미달 ${s.missed ?? 0} · 데이터 부족 ${s.insufficient_data ?? 0}`,
        `${monthLabel(review.month)} commitments ${scope}: achieved ${s.achieved ?? 0} · partly ${s.partial ?? 0} · missed ${s.missed ?? 0} · not enough data ${s.insufficient_data ?? 0}`,
      ),
    );
  } else if (review.is_first_month) {
    parts.push(t(`${monthLabel(review.month)}이 첫 기록이라 기준선으로 저장됐습니다.`, `${monthLabel(review.month)} is the first record, saved as the baseline.`));
  }
  if (c.upcoming?.length) parts.push(t(`다음 달 진행 중 약속 ${c.upcoming.length}개`, `${c.upcoming.length} commitment(s) in progress for next month`));
  return parts.join(" / ");
}

function compactAnalysisForUi(analysis: Record<string, unknown>): Record<string, unknown> {
  // Keep structuredContent safely below the 1 MiB MCP App trajectory limit
  const serialized = JSON.stringify(analysis);
  if (Buffer.byteLength(serialized, "utf-8") < 650_000) {
    return analysis;
  }
  const cloned = { ...analysis };
  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...(cloned.workout as Record<string, unknown>) };
    delete wo.all_exercises;
    cloned.workout = wo;
  }
  if (cloned.meal && typeof cloned.meal === "object") {
    const ml = { ...(cloned.meal as Record<string, unknown>) };
    if (Array.isArray(ml.meal_events)) {
      ml.meal_events = ml.meal_events.map((ev: Record<string, unknown>) => ({
        ...ev,
        food: typeof ev.food === "string" && ev.food.length > 60 ? `${ev.food.slice(0, 57)}...` : ev.food,
      }));
    }
    cloned.meal = ml;
  }
  if (Buffer.byteLength(JSON.stringify(cloned), "utf-8") < 650_000) {
    return cloned;
  }
  if (Array.isArray(cloned.timeline) && cloned.timeline.length > 45) {
    cloned.timeline = cloned.timeline.slice(-45);
    const keepDates = new Set(
      (cloned.timeline as Array<Record<string, unknown>>)
        .map((t) => t.date)
        .filter((d): d is string => typeof d === "string"),
    );
    if (cloned.meal && typeof cloned.meal === "object") {
      const ml = cloned.meal as Record<string, unknown>;
      if (Array.isArray(ml.meal_events)) {
        ml.meal_events = ml.meal_events.filter(
          (ev: Record<string, unknown>) => typeof ev.date === "string" && keepDates.has(ev.date),
        );
      }
    }
  }
  return cloned;
}

let appHtmlCache: { target: string; mtimeNs: bigint; size: bigint; text: string } | null = null;

async function readAppHtml(pluginRoot: string): Promise<string> {
  const overridePath = process.env.FITNMEAL_APP_HTML;
  const target = overridePath ? path.resolve(overridePath) : path.join(pluginRoot, "mcp-app", "dist", "index.html");
  const st = await fs.stat(target, { bigint: true });
  if (appHtmlCache && appHtmlCache.target === target && appHtmlCache.mtimeNs === st.mtimeNs && appHtmlCache.size === st.size) {
    return appHtmlCache.text;
  }
  const text = await fs.readFile(target, "utf-8");
  appHtmlCache = { target, mtimeNs: st.mtimeNs, size: st.size, text };
  return text;
}

function makeTextSummary(payload: Record<string, unknown>): string {
  const active = payload.activeDataset as DatasetMeta | null;
  const insights = (payload.insights as SavedInsight[]) ?? [];
  if (!active) {
    return t(
      "Fit&Meal Workbench가 열렸습니다. 현재 불러온 CSV가 없으므로 사이드 패널에서 로컬 CSV를 드래그앤드롭하거나 샘플 데이터를 선택하세요.",
      "Fit&Meal Workbench is open. No CSV is loaded yet: drag a local CSV onto the side panel or pick one there.",
    );
  }
  return [
    `${t("Fit&Meal Workbench 활성 데이터", "Fit&Meal Workbench active data")}: ${active.filename} (${active.period})`,
    t(
      `운동 ${active.workoutSessions}회 · 식단 ${active.mealCount}끼 · 체중 ${active.weightCount}일 · 저장된 인사이트 ${insights.length}건`,
      `${active.workoutSessions} workouts · ${active.mealCount} meals · ${active.weightCount} weigh-ins · ${insights.length} saved insights`,
    ),
    reviewLine(payload.review as JsonObject | null),
  ]
    .filter(Boolean)
    .join("\n");
}

async function main(): Promise<void> {
  const { pluginRoot, dataDir, profilePath } = parseCliArgs(process.argv.slice(2));
  const store = new WorkbenchStore(pluginRoot, dataDir, profilePath);
  await store.ensureInitialized();
  try {
    const pruned = await store.pruneOrphanDatasetFiles();
    if (pruned > 0) console.error(`[fitnmeal] removed ${pruned} dataset file(s) no longer listed.`);
  } catch (err) {
    console.error("[fitnmeal] dataset file cleanup failed:", err);
  }

  const server = new McpServer({
    name: "fit-n-meal-coach",
    version: "0.2.0",
  });

  registerAppResource(
    server,
    "Fit&Meal Coach Workbench",
    APP_URI,
    {},
    async () => {
      const htmlText = await readAppHtml(pluginRoot);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: htmlText,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "open_fitnmeal_workbench",
    {
      title: "Fit&Meal Coach",
      description:
        "Opens the interactive Fit&Meal coaching workbench (from the side panel + menu or the sidebar). Also call it to show newly saved insights in the UI right away.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Dataset ID to switch to (omit to keep the active one)"),
        tab: z
          .enum(["overview", "review", "analyze", "insights", "profile"])
          .optional()
          .describe("Tab to show first (overview | review (monthly commitments) | analyze | insights | profile)"),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Fit&Meal Coach" },
            { type: "global", title: "Fit&Meal Coach" },
          ],
        },
      },
    },
    async (args: { datasetId?: string; tab?: TabId }) => {
      if (args.datasetId) {
        const targetId = args.datasetId;
        await store.updateState((state) => {
          if (state.datasets.some((d) => d.id === targetId)) {
            state.activeDatasetId = targetId;
          }
        });
      }
      const payload = await store.buildUiPayload(args.tab);
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_load_csv",
    {
      title: "Load Fit&Meal CSV",
      description: "Saves CSV text dropped or chosen in the UI and aggregates it with the Python analyzer.",
      inputSchema: z.object({
        filename: z.string().optional(),
        csvText: z.string().optional(),
        preset: z.enum(["local_latest"]).optional(),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ["app"],
        },
      },
    },
    async (args: { filename?: string; csvText?: string; preset?: "local_latest" }) => {
      try {
        let filename = args.filename || "uploaded.csv";
        let csvText = args.csvText || "";

        if (args.preset === "local_latest") {
          const presets = await store.findPresets();
          if (!presets.localCsvName) {
            return {
              isError: true,
              content: [{ type: "text", text: t("워크스페이스에서 fitnmeal_*.csv 파일을 찾지 못했습니다.", "No fitnmeal_*.csv file in the workspace.") }],
            };
          }
          filename = presets.localCsvName;
          csvText = await fs.readFile(path.join(pluginRoot, filename), "utf-8");
        }

        if (!csvText.trim()) {
          return {
            isError: true,
            content: [{ type: "text", text: t("비어 있는 CSV입니다. Fit&Meal에서 내보낸 CSV를 선택해 주세요.", "The CSV is empty. Choose a CSV exported from Fit&Meal.") }],
          };
        }

        await store.loadCsvText(filename, csvText);
        const payload = await store.buildUiPayload("overview");
        return {
          content: [{ type: "text", text: makeTextSummary(payload) }],
          structuredContent: payload,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: msg }],
        };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_select_dataset",
    {
      title: "Select Dataset",
      description: "Makes one of the saved datasets the active one.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const { result: found } = await store.updateState((state) => {
        if (!state.datasets.some((d) => d.id === datasetId)) return false;
        state.activeDatasetId = datasetId;
        return true;
      });
      if (!found) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      const payload = await store.buildUiPayload("overview");
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_save_profile",
    {
      title: "Save User Profile",
      description:
        "Saves the coaching profile (user-profile.md). Form mode sends profile (structured fields) + memos (per-section notes); markdown mode sends the raw profileMarkdown. On a YAML syntax error or invalid field values the existing file is kept and an error is returned.",
      inputSchema: z.object({
        profileMarkdown: z.string().optional(),
        profile: z.record(z.string(), z.unknown()).optional(),
        memos: z.record(z.string(), z.string()).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { profileMarkdown?: string; profile?: Record<string, unknown>; memos?: Record<string, string> }) => {
      const fail = (text: string, issues: string[] = []) => ({
        isError: true,
        content: [{ type: "text" as const, text }],
        structuredContent: { saved: false, issues },
      });
      const structured = args.profile !== undefined || args.memos !== undefined;
      if (structured === (args.profileMarkdown !== undefined)) {
        return fail(t("profile/memos(폼 모드) 또는 profileMarkdown(마크다운 모드) 중 하나만 보내야 합니다.", "Send either profile/memos (form mode) or profileMarkdown (markdown mode), not both."));
      }
      let warnings: string[] = [];
      try {
        if (structured) await store.writeProfileStructured(args.profile ?? {}, (args.memos ?? {}) as ProfileMemos);
        else warnings = await store.writeProfile(args.profileMarkdown ?? "");
      } catch (err) {
        if (err instanceof ProfileSyntaxError) return fail(err.message, [err.message]);
        if (err instanceof ProfileValidationError) return fail(err.message, err.issues);
        throw err;
      }
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: warnings.length
              ? t(`프로필이 저장되었습니다. 확인할 점: ${warnings.join(" / ")}`, `Profile saved. Please check: ${warnings.join(" / ")}`)
              : t("프로필이 저장되었습니다.", "Profile saved."),
          },
        ],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_save_prefs",
    {
      title: "Save UI Preferences",
      description: "Persists UI preferences: theme (system | light | dark), AI briefing model and effort, wide-screen sidebar (expanded | rail), overview mode (glance | detail) and detail tab.",
      inputSchema: z.object({
        theme: z.enum(["system", "light", "dark"]).optional(),
        autoAiBriefing: z.boolean().optional(),
        briefingModel: z.enum(["off", "flash", "pro"]).optional(),
        briefingEffort: z.enum(["low", "medium", "high"]).optional(),
        sidebar: z.enum(["expanded", "rail"]).optional(),
        overviewMode: z.enum(["glance", "detail"]).optional(),
        detailTab: z.enum(["workout", "diet", "comprehensive"]).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: {
      theme?: ThemeMode;
      autoAiBriefing?: boolean;
      briefingModel?: BriefingModel;
      briefingEffort?: BriefingEffort;
      sidebar?: SidebarPref;
      overviewMode?: OverviewMode;
      detailTab?: DetailTab;
    }) => {
      const { state } = await store.updateState((s) => {
        if (args.theme) s.theme = args.theme;
        if (args.briefingModel) {
          s.briefingModel = args.briefingModel;
          s.autoAiBriefing = args.briefingModel !== "off";
        } else if (typeof args.autoAiBriefing === "boolean") {
          s.autoAiBriefing = args.autoAiBriefing;
          s.briefingModel = args.autoAiBriefing ? (s.briefingModel === "off" ? "flash" : s.briefingModel) : "off";
        }
        if (args.briefingEffort) {
          s.briefingEffort = args.briefingEffort;
        }
        if (args.sidebar) {
          s.sidebar = args.sidebar;
        }
        if (args.overviewMode) s.overviewMode = args.overviewMode;
        if (args.detailTab) s.detailTab = args.detailTab;
      });
      return {
        content: [{ type: "text", text: t("환경설정이 저장되었습니다.", "Preferences saved.") }],
        structuredContent: {
          theme: state.theme,
          autoAiBriefing: state.autoAiBriefing,
          briefingModel: state.briefingModel,
          briefingEffort: state.briefingEffort,
          sidebar: state.sidebar,
          overviewMode: state.overviewMode,
          detailTab: state.detailTab,
        },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_set_language",
    {
      title: "Set Workbench Language",
      description:
        "Sets the workbench language (auto | ko | en) and reports the UI's locale, which resolves auto. Returns the full workbench payload, re-analyzed in the new language when it changed.",
      inputSchema: z.object({
        language: z.enum(["auto", "ko", "en"]).optional(),
        uiLocale: z.string().max(35).optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { language?: LanguagePref; uiLocale?: string }) => {
      const payload = await store.runExclusive(async () => {
        const state = await store.readState();
        if (args.language) state.language = args.language;
        if (args.uiLocale) state.uiLocale = args.uiLocale;
        await store.writeState(state);
        return store.buildUiPayload();
      });
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_get_briefing",
    {
      title: "Get Dataset AI Briefing",
      description: "Returns the AI chart-notes and conclusions briefing JSON saved for a dataset.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const briefing = await store.readBriefing(datasetId);
      return {
        content: [{ type: "text", text: briefing ? t("브리핑 준비 완료", "Briefing ready") : t("브리핑 생성 대기 중", "Waiting for the briefing") }],
        structuredContent: { datasetId, ready: Boolean(briefing), briefing },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_delete_dataset",
    {
      title: "Delete Dataset",
      description:
        "Removes a loaded dataset from the list and deletes the workbench's copy of the CSV, its analysis summary and AI briefing. The original CSV file and saved insights stay.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const removed = await store.deleteDataset(datasetId);
      if (!removed) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      const payload = await store.buildUiPayload();
      return {
        content: [{ type: "text", text: t("데이터셋이 삭제되었습니다.", "Dataset deleted.") }],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_update_commitment",
    {
      title: "Update Commitment",
      description:
        "Accepts a monthly commitment (accept: proposed → active, at most 3 a month), drops it (drop), or changes its target (edit_target).",
      inputSchema: z.object({
        id: z.string(),
        action: z.enum(["accept", "drop", "edit_target"]),
        target: CommitmentTargetSchema.optional(),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { id: string; action: "accept" | "drop" | "edit_target"; target?: unknown }) => {
      try {
        const updated = await store.updateCommitment(args);
        const payload = await store.buildUiPayload();
        const verb = {
          accept: t("약속으로 담았습니다", "Added as a commitment"),
          drop: t("그만뒀습니다", "Dropped"),
          edit_target: t("목표를 바꿨습니다", "Target changed"),
        }[args.action];
        return {
          content: [{ type: "text", text: `'${String(updated.title ?? args.id)}' ${verb}.` }],
          structuredContent: payload,
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_adopt_suggestion",
    {
      title: "Adopt Coach Pick",
      description:
        "Adds a coach pick from the glance view as an active commitment for next month in one click. The target comes from the metric's default rule; the 3-a-month limit applies. Only possible from the latest month's data.",
      inputSchema: z.object({
        metric: z.string().describe("metric from review.suggested_metrics"),
        reason: z.string().optional().describe("reason from review.suggested_metrics (for the why text)"),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { metric: string; reason?: string }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const review = await store.readReview(activeMeta);
      const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
      if (!activeMeta?.month || !review || review.error)
        return fail(t("이 데이터의 월간 기록이 없어 약속을 담을 수 없습니다.", "This data has no monthly record, so no commitment can be added."));
      if (review.is_latest_month === false) {
        const latest = (review.history_months as string[] | undefined)?.at(-1);
        return fail(t(`약속은 가장 최근 달(${monthLabel(latest)}) 데이터에서 담을 수 있습니다.`, `Commitments can only be added from the latest month's data (${monthLabel(latest)}).`));
      }
      try {
        const { added, errors } = await store.adoptSuggestion(args.metric, activeMeta.month, args.reason);
        if (!added.length) return fail(String(errors[0]?.error ?? t("약속을 담지 못했습니다.", "Couldn't add the commitment.")));
        const payload = await store.buildUiPayload();
        const c = added[0];
        return {
          content: [
            {
              type: "text",
              text: t(
                `${monthLabel(c.targetMonth)} 약속으로 담았어요: ${String(c.title)}. 목표 숫자는 이달의 약속에서 바꿀 수 있어요.`,
                `Added as a ${monthLabel(c.targetMonth)} commitment: ${String(c.title)}. You can change the target in Monthly commitments.`,
              ),
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_replace_history_month",
    {
      title: "Replace Monthly Snapshot",
      description:
        "Saves the month's record again from the dataset's CSV. It overwrites even a saved record covering a longer period, so call it only after the user confirms.",
      inputSchema: z.object({ datasetId: z.string().optional().describe("Omit for the active dataset") }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { datasetId?: string }) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId || !state.datasets.some((d) => d.id === targetId)) {
        return { isError: true, content: [{ type: "text", text: t("해당 데이터셋을 찾지 못했습니다.", "Dataset not found.") }] };
      }
      try {
        const review = await store.writeDatasetHistory(targetId, true);
        const payload = await store.buildUiPayload();
        return {
          content: [{ type: "text", text: t(`${monthLabel(review?.month)} 월간 기록을 이 CSV 기준으로 다시 저장했습니다.`, `Saved the ${monthLabel(review?.month)} monthly record again from this CSV.`) }],
          structuredContent: payload,
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  registerAppTool(
    server,
    "fitnmeal_reset_history",
    {
      title: "Reset Monthly Review History",
      description:
        "Resets monthly snapshots and commitments. Nothing is deleted: the old records move to history.reset-<time> in the data folder.",
      inputSchema: z.object({ confirm: z.literal(true) }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async () => {
      const backup = await store.resetHistory();
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: backup
              ? t(`월별 기록과 약속을 초기화했습니다. 이전 기록은 ${path.basename(backup)}에 보관됩니다.`, `Monthly records and commitments were reset. The old records are kept in ${path.basename(backup)}.`)
              : t("초기화할 기록이 없습니다.", "There are no records to reset."),
          },
        ],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_get_insight_ids",
    {
      title: "Get Saved Insight IDs",
      description:
        "Returns the IDs of saved insights so the UI can check whether a new insight arrived without rebuilding the full workbench payload.",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async () => {
      const state = await store.readState();
      const insightIds = state.insights.map((i) => i.id);
      return {
        content: [{ type: "text", text: `${insightIds.length}` }],
        structuredContent: {
          insightIds,
          latestId: insightIds[0] ?? null,
        },
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_delete_insight",
    {
      title: "Delete Saved Insight",
      description: "Deletes a saved insight card.",
      inputSchema: z.object({ insightId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ insightId }: { insightId: string }) => {
      await store.updateState((state) => {
        state.insights = state.insights.filter((item) => item.id !== insightId);
      });
      const payload = await store.buildUiPayload("insights");
      return {
        content: [{ type: "text", text: t("인사이트가 삭제되었습니다.", "Insight deleted.") }],
        structuredContent: payload,
      };
    },
  );

  server.registerTool(
    "fitnmeal_get_active_context",
    {
      title: "Get Active Fit&Meal Context",
      description:
        "Returns the analysis JSON of the CSV active in the Fit&Meal workbench, the user profile, recent insights, the monthly review (monthlyReview: last month's grades, monthly trends, goal pace, candidate commitments), the metrics usable for commitments (metricCatalog), and workbenchLanguage (ko | en): write everything you save back in that language. Call it first when handling an analysis request from the workbench. Categories in the JSON are codes (late_night, tired, shoulder, ...); write them as plain words.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]).optional(),
        focusAreas: z.array(z.string()).optional(),
      }),
    },
    async (args: { persona?: PersonaId; focusAreas?: string[] }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const [analysis, profileInfo] = await Promise.all([
        activeMeta ? store.readAnalysis(activeMeta.id) : Promise.resolve(null),
        store.readProfileParsed(),
      ]);
      const { markdown: profileMarkdown, profile, issues: profileIssues } = profileInfo;

      if (!activeMeta || !analysis) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  hasActiveDataset: false,
                  workbenchLanguage: store.lang,
                  message:
                    "No CSV is loaded in the workbench. Upload one in the side panel, or run scripts/analyze_csv.py on a local file path.",
                  profileMarkdown,
                  profile,
                  profileIssues,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const [briefing, monthlyReview, metricCatalog] = await Promise.all([
        store.readBriefing(activeMeta.id),
        store.readReview(activeMeta),
        store.metricCatalog(),
      ]);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                hasActiveDataset: true,
                workbenchLanguage: store.lang,
                hasBriefing: Boolean(briefing),
                requestedPersona: args.persona ?? null,
                requestedFocusAreas: args.focusAreas ?? [],
                activeDataset: activeMeta,
                profileMarkdown,
                profile,
                profileIssues,
                analysis,
                monthlyReview,
                metricCatalog,
                recentInsights: state.insights.slice(0, 5).map((i) => ({
                  id: i.id,
                  persona: i.persona,
                  title: i.title,
                  summary: i.summary,
                  createdAt: i.createdAt,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "fitnmeal_save_insight",
    {
      title: "Save Coaching Insight to Workbench",
      description:
        "Saves the agent's coaching insight and suggested follow-up questions to the workbench, in workbenchLanguage. Then call open_fitnmeal_workbench(tab='insights') to show the card in the open side panel right away.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]),
        title: z.string().describe("A title that reads at a glance"),
        summary: z.string().describe("2–3 sentence summary"),
        highlights: z.array(z.string()).min(1).max(6).describe("3–5 key-point bullets"),
        markdown: z.string().describe("The full coaching text with specific numbers and prescriptions"),
        followUpQuestions: z
          .array(z.string())
          .min(1)
          .max(5)
          .describe("2–4 suggested questions the user could ask next about this result"),
        contextSnippet: z
          .string()
          .optional()
          .describe("Summary of key numbers and hypotheses attached as chat context for follow-up questions"),
        commitments: z
          .array(CommitmentInputSchema)
          .max(3)
          .optional()
          .describe(
            "1–3 measurable commitment proposals for next month, only with metricCatalog metrics. Saved as proposed; the user picks which to keep in the workbench. Saved only for the latest month's data.",
          ),
      }),
    },
    async (args: {
      persona: PersonaId;
      title: string;
      summary: string;
      highlights: string[];
      markdown: string;
      followUpQuestions: string[];
      contextSnippet?: string;
      commitments?: JsonObject[];
    }) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
        const snippet =
          args.contextSnippet?.trim() ||
          `[${args.persona}] ${args.title}\n${t("요약", "Summary")}: ${args.summary}\n${t("핵심", "Key points")}:\n${args.highlights.map((h) => `- ${h}`).join("\n")}`;

        const item: SavedInsight = {
          id: `ins-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
          datasetId: activeMeta?.id ?? null,
          datasetFilename: activeMeta?.filename ?? null,
          persona: args.persona,
          title: args.title,
          summary: args.summary,
          highlights: args.highlights,
          markdown: args.markdown,
          followUpQuestions: args.followUpQuestions,
          contextSnippet: snippet,
          createdAt: new Date().toISOString(),
        };

        // Save commitment proposals before publishing the insight ID to state.json so lightweight
        // insight-ID polling never reads the new insight before its proposals are on disk.
        const notes: string[] = [];
        if (args.commitments?.length) {
          const review = await store.readReview(activeMeta);
          if (!activeMeta?.month || !review || review.error) {
            notes.push("The active dataset has no monthly record, so the commitment proposals weren't saved.");
          } else if (review.is_latest_month === false) {
            const latest = (review.history_months as string[] | undefined)?.at(-1);
            notes.push(`Commitment proposals are only saved from the latest month's data (${latest}); these weren't saved.`);
          } else {
            const items = args.commitments.map((c) => ({ ...c, persona: args.persona, insightId: item.id }));
            const { added, errors } = await store.proposeCommitments(items, activeMeta.month);
            if (added.length) {
              notes.push(`Saved ${added.length} commitment proposal(s); the user picks which to keep in the workbench.`);
            }
            for (const e of errors) {
              const idx = typeof e.index === "number" ? ` #${e.index + 1}` : "";
              notes.push(`Commitment proposal${idx} rejected: ${String(e.error)}`);
            }
          }
        }

        const latestState = await store.readState();
        latestState.insights = [item, ...latestState.insights].slice(0, 20);
        await store.writeState(latestState);

        return {
          content: [
            {
              type: "text" as const,
              text: [
                `Insight '${item.title}' saved to the workbench (id: ${item.id}). Call open_fitnmeal_workbench(tab="insights") to update the side panel right away.`,
                ...notes,
              ].join("\n"),
            },
          ],
        };
      });
    },
  );

  server.registerTool(
    "fitnmeal_get_history",
    {
      title: "Get Fit&Meal Monthly History",
      description:
        "Returns multi-month metric trends and past commitments from the saved monthly records. Use it for questions like 'How did my shoulder 1RM go over the last 3 months?' or 'How many commitments did I keep?'. Metric IDs follow metricCatalog.",
      inputSchema: z.object({
        months: z.number().int().min(1).max(24).optional().describe("최근 몇 달 (기본 6)"),
        metrics: z
          .array(z.string())
          .max(12)
          .optional()
          .describe("Metric IDs (omit for weight, workouts, meal score, late-night snacks, note coverage)"),
      }),
    },
    async (args: { months?: number; metrics?: string[] }) => {
      try {
        const report = await store.historyReport(args.months, args.metrics);
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );

  server.registerTool(
    "fitnmeal_save_briefing",
    {
      title: "Save AI Chart Briefing for Workbench Overview",
      description:
        "Saves to a CSV dataset the glance view's one-line conclusion and card lines (glance), and for the three detail tabs (workout, diet, weight) the per-section notes (explain: what · why · next) and coach conclusions (1–3). Write them in workbenchLanguage. Empty slots are filled with the workbench's rule-based text.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Target dataset ID (omit for the active dataset)"),
        glance: GlanceSchema.optional().describe("The glance view's one-line conclusion and the weight, workout and diet card lines"),
        comprehensive: viewStorySchema(EXPLAIN_KEYS.comprehensive).describe(
          `Weight tab: conclusions + explain(${EXPLAIN_KEYS.comprehensive.join(", ")})`,
        ),
        workout: viewStorySchema(EXPLAIN_KEYS.workout).describe(`Workout tab: conclusions + explain(${EXPLAIN_KEYS.workout.join(", ")})`),
        diet: viewStorySchema(EXPLAIN_KEYS.diet).describe(`Diet tab: conclusions + explain(${EXPLAIN_KEYS.diet.join(", ")})`),
      }),
    },
    async (args: {
      datasetId?: string;
      glance?: GlanceBriefing;
      comprehensive: ViewStoryBundle;
      workout: ViewStoryBundle;
      diet: ViewStoryBundle;
    }) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const targetId = args.datasetId || state.activeDatasetId;
        if (!targetId) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: "There's no active dataset, so the briefing can't be saved." }],
          };
        }
        // Keep only the section keys each tab renders, and say which ones were dropped.
        const ignored: string[] = [];
        const clean = (view: keyof typeof EXPLAIN_KEYS, story: ViewStoryBundle): ViewStoryBundle => {
          if (!story.explain) return story;
          const allowed = EXPLAIN_KEYS[view] as readonly string[];
          const explain = Object.fromEntries(
            Object.entries(story.explain).filter(([k]) => {
              if (allowed.includes(k)) return true;
              ignored.push(`${view}.${k}`);
              return false;
            }),
          );
          return { ...story, explain };
        };
        const saved = await store.writeBriefing(
          targetId,
          {
            comprehensive: clean("comprehensive", args.comprehensive),
            workout: clean("workout", args.workout),
            diet: clean("diet", args.diet),
          },
          args.glance,
        );
        return {
          content: [
            {
              type: "text" as const,
              text: [
                `AI briefing saved for dataset ${saved.datasetId}. The workbench UI updates automatically.`,
                ignored.length ? `Unknown explain keys were ignored: ${ignored.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            },
          ],
        };
      });
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // After connecting, so a slow backfill never delays the first tool call.
  store
    .backfillHistory()
    .then((n) => {
      if (n > 0) console.error(`[fitnmeal] saved monthly records for ${n} existing dataset(s).`);
    })
    .catch((err) => console.error("[fitnmeal] monthly record backfill failed:", err));
}

main().catch((err) => {
  console.error("[fitnmeal-mcp] fatal:", err);
  process.exit(1);
});
