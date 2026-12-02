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
    throw new Error(`Python 3를 찾지 못했습니다 (시도한 명령: ${tried}). Python 3를 설치하거나 FITNMEAL_PYTHON에 경로를 지정해 주세요.`);
  })();
  return pythonCommand;
}

const APP_URI = "ui://fitnmeal/workbench.html";
const SECTION_MARKER_RE = /^\[(운동|식단|체중|일일피드백|일일활동|걸음수|수면|활동)\]\s*$/m;

type ThemeMode = "system" | "light" | "dark";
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
  value: z.union([z.number(), z.tuple([z.number(), z.number()])]).describe("숫자, between이면 [작은 값, 큰 값]"),
});

const CommitmentInputSchema = z.object({
  title: z.string().min(1).describe("사람이 읽는 약속 (예: 주말 야식 주 1회 이하로)"),
  why: z.string().optional().describe("근거 한 줄, 수치 포함 (예: 11월 야식 다음 날 체중 평균 +0.4kg)"),
  metric: z
    .string()
    .describe("fitnmeal_get_active_context의 metricCatalog 지표 ID (예: meal.late_night_per_week, workout.exercise_1rm:머신 숄더 프레스)"),
  target: CommitmentTargetSchema,
  kind: z.enum(["habit", "experiment"]).optional(),
  carriedFrom: z.string().optional().describe("이어가는 지난 약속의 id"),
});

const SectionExplainSchema = z.object({
  what: z.string().min(1).describe("무엇을 봤나: 근거 숫자와 표본(일수), 2문장 이내"),
  why: z.string().min(1).describe("왜 중요한가: 프로필 목표나 기준과 비교한 의미, 2문장 이내"),
  next: z.string().min(1).describe("다음에 할 것: 다음 달 행동 하나, 2문장 이내"),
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
      .describe(`섹션별 해설. 키: ${keys.join(", ")}`),
    // Pre-redesign fields: accepted so older agents keep working, no longer shown.
    verdictTone: z.enum(["positive", "attention", "neutral"]).optional(),
    verdictHeadline: z.string().optional(),
    verdictSubline: z.string().optional(),
    pillars: z.object({ strength: z.string(), bottleneck: z.string(), nextFocus: z.string() }).optional(),
    takeaways: z.record(z.string(), StoryTakeawaySchema).optional(),
  });

const GlanceSchema = z.object({
  headline: z.string().min(1).max(80).describe("이번 달 한 줄 결론, 40자 안팎"),
  weight: z.string().max(80).optional().describe("체중 카드 한 줄, 40자 안팎"),
  workout: z.string().max(80).optional().describe("운동 카드 한 줄, 40자 안팎"),
  diet: z.string().max(80).optional().describe("식단 카드 한 줄, 40자 안팎"),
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
    super(`프로필 값이 올바르지 않습니다: ${issues.join(" / ")}`);
    this.name = "ProfileValidationError";
  }
}

class WorkbenchStore {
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

  constructor(pluginRoot: string, dataDir: string, profilePath: string | null = null) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.datasetsDir = path.join(dataDir, "datasets");
    this.historyDir = path.join(dataDir, "history");
    this.statePath = path.join(dataDir, "state.json");
    this.profilePath = profilePath ?? path.join(pluginRoot, "user-profile.md");
    this.legacyProfilePath = path.join(dataDir, "profile.md");
  }

  async ensureInitialized(): Promise<void> {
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
      };
      await fs.writeFile(this.statePath, JSON.stringify(initial, null, 2), "utf-8");
    }
    await this.migrateLegacyProfile();
    if (!existsSync(this.profilePath)) {
      const exampleProfile = path.join(this.pluginRoot, "templates", "user-profile.example.md");
      let seedText = "# Fit&Meal 개인 코칭 프로필\n\n- 키/체중:\n- 목표 체형:\n- 주당 운동:\n- 건강/피부 메모:\n";
      if (existsSync(exampleProfile)) {
        seedText = await fs.readFile(exampleProfile, "utf-8");
      }
      await this.writeFileAtomic(this.profilePath, seedText);
    }
  }

  async readState(): Promise<PersistedState> {
    await this.ensureInitialized();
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
    return {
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
    };
  }

  async writeState(state: PersistedState): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.statePath, JSON.stringify(state, null, 2), "utf-8");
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
    const tmp = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, text, "utf-8");
    await fs.rename(tmp, filePath);
  }

  async readProfile(): Promise<string> {
    await this.ensureInitialized();
    return fs.readFile(this.profilePath, "utf-8");
  }

  /** Structured view for the UI and analysis. A broken file yields an empty profile plus an issue. */
  async readProfileParsed(): Promise<{
    markdown: string;
    profile: CoachingProfile;
    memos: ProfileMemos;
    hasFrontmatter: boolean;
    issues: string[];
  }> {
    const markdown = await this.readProfile();
    try {
      return { markdown, ...parseProfileMarkdown(markdown) };
    } catch (err) {
      const msg = err instanceof ProfileSyntaxError ? err.message : String(err);
      return { markdown, profile: {}, memos: {}, hasFrontmatter: true, issues: [msg] };
    }
  }

  /** Raw markdown save (markdown mode). Broken YAML is rejected and the existing file is kept. */
  async writeProfile(markdown: string): Promise<string[]> {
    await this.ensureInitialized();
    const parsed = parseProfileMarkdown(markdown); // throws ProfileSyntaxError
    await this.writeFileAtomic(this.profilePath, markdown);
    return parsed.issues;
  }

  /** Structured save (form mode). Invalid fields reject the save; unknown keys in the file survive. */
  async writeProfileStructured(profile: unknown, memos: ProfileMemos): Promise<void> {
    await this.ensureInitialized();
    const { profile: valid, issues } = validateProfileStrict(profile);
    if (issues.length) throw new ProfileValidationError(issues);
    const previous = await fs.readFile(this.profilePath, "utf-8").catch(() => "");
    await this.writeFileAtomic(this.profilePath, serializeProfile(valid, memos, previous));
  }

  /**
   * The profile fields the Python analyzer uses (keywords, daily-log metrics), plus a hash of them.
   * Cached summaries carry the hash; a mismatch (profile edited since) triggers a re-analysis.
   */
  async analysisProfile(): Promise<{ subset: Record<string, unknown> | null; hash: string }> {
    const { profile } = await this.readProfileParsed();
    const subset: Record<string, unknown> = {};
    for (const key of ["skin", "condition", "daily_log"] as const) {
      if (profile[key]) subset[key] = profile[key];
    }
    if (Object.keys(subset).length === 0) return { subset: null, hash: "none" };
    const hash = crypto.createHash("sha256").update(stableStringify(subset)).digest("hex").slice(0, 12);
    return { subset, hash };
  }

  /** Profile fields only the monthly review uses (goal pace, focus, suggestions). Passed separately from
   *  analysisProfile() so editing them neither changes the analysis nor triggers a re-analysis. */
  async reviewProfile(): Promise<JsonObject | null> {
    const { profile, markdown } = await this.readProfileParsed();
    const subset: JsonObject = {};
    for (const key of ["body", "training", "diet"] as const) {
      if (profile[key]) subset[key] = profile[key];
    }
    const pace = readPaceOverride(markdown);
    if (pace) subset.body = { ...((subset.body as JsonObject | undefined) ?? {}), pace_pct_per_week: pace };
    return Object.keys(subset).length ? subset : null;
  }

  /**
   * Runs scripts/analyze_csv.py. JSON arguments go through temp files in the data dir. A non-zero exit
   * that still printed JSON (validation errors) resolves with that code; anything else rejects.
   */
  async runScript(args: string[], jsonArgs: TempJsonArg[] = []): Promise<{ code: number; json: JsonObject }> {
    const scriptPath = path.join(this.pluginRoot, "scripts", "analyze_csv.py");
    const full = [scriptPath, ...args];
    const temps: string[] = [];
    try {
      for (const [flag, value, at] of jsonArgs) {
        if (value == null) continue;
        await fs.mkdir(this.dataDir, { recursive: true });
        const tmp = path.join(this.dataDir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
        await fs.writeFile(tmp, JSON.stringify(value), "utf-8");
        temps.push(tmp);
        full.push(flag, at ? `@${tmp}` : tmp);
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
    if (code !== 0) throw new Error(`분석기가 실패했습니다 (exit ${code}).`);
    json.profile_hash = hash;
    return json;
  }

  async patchDatasetMeta(datasetId: string, patch: Partial<DatasetMeta>): Promise<void> {
    const state = await this.readState();
    const meta = state.datasets.find((d) => d.id === datasetId);
    if (!meta) return;
    Object.assign(meta, patch);
    await this.writeState(state);
  }

  /** The `monthly_review` of a dataset's month, from history files (no CSV re-analysis, nothing written). */
  async readReview(meta: DatasetMeta | null): Promise<JsonObject | null> {
    if (!meta?.month) return null;
    try {
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--review-month", meta.month],
        [["--review-profile-json", await this.reviewProfile()]],
      );
      return (json.monthly_review as JsonObject | undefined) ?? null;
    } catch (err) {
      console.error("[fitnmeal] 월간 회고 계산 실패:", err);
      return null;
    }
  }

  /** Re-runs a dataset's CSV with history writing (optionally forced) and records the outcome on its meta. */
  async writeDatasetHistory(datasetId: string, force: boolean): Promise<JsonObject | null> {
    const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
    if (!existsSync(csvPath)) throw new Error("워크벤치에 저장된 CSV 사본이 없습니다. CSV를 다시 불러와 주세요.");
    const review = takeReview(await this.runAnalyzer(csvPath, { force }));
    await this.patchDatasetMeta(datasetId, reviewMeta(review));
    return review;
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
        console.error(`[fitnmeal] ${meta.filename} 월간 기록 저장 실패:`, err);
        await this.patchDatasetMeta(meta.id, { month: null, historyWrite: "failed" });
      }
    }
    return pending.length;
  }

  /** Saves commitments from an insight as `proposed`; the user accepts them in the workbench. */
  async proposeCommitments(items: JsonObject[], sourceMonth: string): Promise<{ added: JsonObject[]; errors: JsonObject[] }> {
    const { json } = await this.runScript(
      ["--history-dir", this.historyDir, "--commit-status", "proposed", "--commit-month", sourceMonth],
      [["--commit", items, true]],
    );
    return {
      added: Array.isArray(json.added) ? (json.added as JsonObject[]) : [],
      errors: Array.isArray(json.errors) ? (json.errors as JsonObject[]) : [],
    };
  }

  /** "약속으로 담기" on a coach pick: Python picks the default target and title (monthly_review.default_target). */
  async adoptSuggestion(metric: string, sourceMonth: string, reason?: string): Promise<{ added: JsonObject[]; errors: JsonObject[] }> {
    const args = ["--history-dir", this.historyDir, "--adopt", metric, "--commit-month", sourceMonth];
    if (reason) args.push("--adopt-reason", reason);
    const { json } = await this.runScript(args, [["--review-profile-json", await this.reviewProfile()]]);
    return {
      added: Array.isArray(json.added) ? (json.added as JsonObject[]) : [],
      errors: Array.isArray(json.errors) ? (json.errors as JsonObject[]) : [],
    };
  }

  async updateCommitment(update: { id: string; action: string; target?: unknown }): Promise<JsonObject> {
    const { code, json } = await this.runScript(["--history-dir", this.historyDir], [["--update-commitment", update, true]]);
    if (code !== 0) throw new Error(typeof json.error === "string" ? json.error : "약속을 바꾸지 못했습니다.");
    return json.updated as JsonObject;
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
        console.error("[fitnmeal] 지표 목록을 읽지 못했습니다:", err);
        return null;
      }
    }
    return this.metricCatalogCache;
  }

  /** "기록 초기화": moves history/ aside (never deletes it) so the loop starts fresh. */
  async resetHistory(): Promise<string | null> {
    if (!existsSync(this.historyDir)) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = `${this.historyDir}.reset-${stamp}`;
    await fs.rename(this.historyDir, backup);
    return backup;
  }

  async loadCsvText(
    filename: string,
    csvText: string,
  ): Promise<{ meta: DatasetMeta; analysis: Record<string, unknown>; review: JsonObject | null }> {
    await this.ensureInitialized();
    const normalized = csvText.replace(/^\uFEFF/, "");
    if (!SECTION_MARKER_RE.test(normalized)) {
      throw new Error(
        "유효한 Fit&Meal CSV 형식이 아닙니다. [운동], [식단], [체중], [일일피드백] 섹션 헤더 중 하나 이상이 포함되어야 합니다.",
      );
    }

    const safeBase = path.basename(filename || "dataset.csv").replace(/[^\w.\-가-힣]/g, "_");
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const csvPath = path.join(this.datasetsDir, `${id}.csv`);
    const summaryPath = path.join(this.datasetsDir, `${id}.summary.json`);

    await fs.writeFile(csvPath, normalized, "utf-8");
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
    await fs.writeFile(summaryPath, JSON.stringify(analysis, null, 2), "utf-8");

    const metadata = (analysis.metadata as Record<string, string> | undefined) ?? {};
    const workout = (analysis.workout as Record<string, unknown> | undefined) ?? {};
    const mealOverall = ((analysis.meal as Record<string, unknown> | undefined)?.overall as Record<string, unknown> | undefined) ?? {};
    const weight = (analysis.weight as Record<string, unknown> | undefined) ?? {};

    const meta: DatasetMeta = {
      id,
      filename: safeBase,
      period: metadata.period || "기간 미기재",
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
  }

  /** Removes a dataset from the list and deletes its stored CSV copy, summary and briefing.
   *  When it was the active one, the most recent remaining dataset becomes active. */
  async deleteDataset(datasetId: string): Promise<boolean> {
    const state = await this.readState();
    if (!state.datasets.some((d) => d.id === datasetId)) return false;
    state.datasets = state.datasets.filter((d) => d.id !== datasetId);
    if (state.activeDatasetId === datasetId) {
      state.activeDatasetId = state.datasets[0]?.id ?? null;
    }
    await this.writeState(state);
    await this.removeDatasetFiles(datasetId);
    return true;
  }

  private async removeDatasetFiles(datasetId: string): Promise<void> {
    await Promise.all(
      ["csv", "summary.json", "briefing.json"].map((ext) =>
        fs.rm(path.join(this.datasetsDir, `${datasetId}.${ext}`), { force: true }),
      ),
    );
  }

  /** Deletes stored files of datasets no longer in the list (left behind by versions that dropped
   *  datasets past the cap without cleaning up). Run once at startup, before any CSV load is in flight. */
  async pruneOrphanDatasetFiles(): Promise<number> {
    const state = await this.readState();
    const known = new Set(state.datasets.map((d) => d.id));
    const entries = await fs.readdir(this.datasetsDir);
    const orphans = entries.filter((name) => {
      const m = DATASET_FILE_RE.exec(name);
      return m !== null && !known.has(m[1]);
    });
    await Promise.all(orphans.map((name) => fs.rm(path.join(this.datasetsDir, name), { force: true })));
    return orphans.length;
  }

  async readAnalysis(datasetId: string | null): Promise<Record<string, unknown> | null> {
    if (!datasetId) return null;
    const summaryPath = path.join(this.datasetsDir, `${datasetId}.summary.json`);
    if (!existsSync(summaryPath)) return null;
    const raw = await fs.readFile(summaryPath, "utf-8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const { hash } = await this.analysisProfile();
    // Re-analyze old schemas and summaries computed with a different profile (edited since).
    if (Number(parsed.schema_version ?? 1) < 4 || (parsed.profile_hash ?? "none") !== hash) {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (existsSync(csvPath)) {
        try {
          const upgraded = await this.runAnalyzer(csvPath);
          if (typeof parsed.source_file === "string" && parsed.source_file) {
            upgraded.source_file = parsed.source_file;
          }
          await fs.writeFile(summaryPath, JSON.stringify(upgraded, null, 2), "utf-8");
          return upgraded;
        } catch {
          return parsed;
        }
      }
    }
    return parsed;
  }

  async readBriefing(datasetId: string | null): Promise<DatasetBriefing | null> {
    if (!datasetId) return null;
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    if (!existsSync(briefingPath)) return null;
    try {
      const raw = await fs.readFile(briefingPath, "utf-8");
      return JSON.parse(raw) as DatasetBriefing;
    } catch {
      return null;
    }
  }

  async writeBriefing(datasetId: string, views: DatasetBriefing["views"], glance?: GlanceBriefing): Promise<DatasetBriefing> {
    await this.ensureInitialized();
    const briefing: DatasetBriefing = {
      datasetId,
      generatedAt: new Date().toISOString(),
      ...(glance ? { glance } : {}),
      views,
    };
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    await fs.writeFile(briefingPath, JSON.stringify(briefing, null, 2), "utf-8");
    return briefing;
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
    const state = await this.readState();
    const profileInfo = await this.readProfileParsed();
    const profileMarkdown = profileInfo.markdown;
    const presets = await this.findPresets();

    let activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
    if (!activeMeta && state.datasets.length > 0) {
      activeMeta = state.datasets[0];
      state.activeDatasetId = activeMeta.id;
      await this.writeState(state);
    }

    const analysis = activeMeta ? await this.readAnalysis(activeMeta.id) : null;
    const compactAnalysis = analysis ? compactAnalysisForUi(analysis) : null;
    const briefing = activeMeta ? await this.readBriefing(activeMeta.id) : null;
    const review = await this.readReview(activeMeta);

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
  return m ? `${Number(m[2])}월` : String(month ?? "");
}

/** One line about the active month's commitments, for text summaries. Empty when there's nothing to say. */
function reviewLine(review: JsonObject | null | undefined): string {
  if (!review || review.error) return "";
  const c = (review.commitments ?? {}) as { graded?: unknown[]; summary?: Record<string, number>; upcoming?: unknown[] };
  const parts: string[] = [];
  if (c.graded?.length) {
    const s = c.summary ?? {};
    const scope = review.complete ? "채점" : `중간 점검(${String(review.through ?? "")}까지)`;
    parts.push(
      `${monthLabel(review.month)} 약속 ${scope}: 달성 ${s.achieved ?? 0} · 부분 ${s.partial ?? 0} · 미달 ${s.missed ?? 0} · 데이터 부족 ${s.insufficient_data ?? 0}`,
    );
  } else if (review.is_first_month) {
    parts.push(`${monthLabel(review.month)}이 첫 기록이라 기준선으로 저장됐습니다.`);
  }
  if (c.upcoming?.length) parts.push(`다음 달 진행 중 약속 ${c.upcoming.length}개`);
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

async function readAppHtml(pluginRoot: string): Promise<string> {
  const overridePath = process.env.FITNMEAL_APP_HTML;
  const target = overridePath ? path.resolve(overridePath) : path.join(pluginRoot, "mcp-app", "dist", "index.html");
  return fs.readFile(target, "utf-8");
}

function makeTextSummary(payload: Record<string, unknown>): string {
  const active = payload.activeDataset as DatasetMeta | null;
  const insights = (payload.insights as SavedInsight[]) ?? [];
  if (!active) {
    return "Fit&Meal Workbench가 열렸습니다. 현재 불러온 CSV가 없으므로 사이드 패널에서 로컬 CSV를 드래그앤드롭하거나 샘플 데이터를 선택하세요.";
  }
  return [
    `Fit&Meal Workbench 활성 데이터: ${active.filename} (${active.period})`,
    `운동 ${active.workoutSessions}회 · 식단 ${active.mealCount}끼 · 체중 ${active.weightCount}일 · 저장된 인사이트 ${insights.length}건`,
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
    if (pruned > 0) console.error(`[fitnmeal] 목록에서 빠진 데이터셋 파일 ${pruned}개를 정리했습니다.`);
  } catch (err) {
    console.error("[fitnmeal] 데이터셋 파일 정리 실패:", err);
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
        "Fit&Meal 인터랙티브 코칭 워크벤치를 엽니다. 사이드 패널(+) 또는 사이드바에서 실행하며, 저장된 인사이트를 UI에 즉시 반영할 때도 호출합니다.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("전환할 데이터셋 ID (생략 시 현재 활성 데이터셋 유지)"),
        tab: z
          .enum(["overview", "review", "analyze", "insights", "profile"])
          .optional()
          .describe("초기 표시할 탭 (overview | review(이달의 약속) | analyze | insights | profile)"),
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
        const state = await store.readState();
        if (state.datasets.some((d) => d.id === args.datasetId)) {
          state.activeDatasetId = args.datasetId;
          await store.writeState(state);
        }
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
      description: "UI에서 드래그앤드롭 또는 선택한 CSV 텍스트를 저장하고 Python 분석기로 정량 집계합니다.",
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
              content: [{ type: "text", text: "워크스페이스에서 fitnmeal_*.csv 파일을 찾지 못했습니다." }],
            };
          }
          filename = presets.localCsvName;
          csvText = await fs.readFile(path.join(pluginRoot, filename), "utf-8");
        }

        if (!csvText.trim()) {
          return {
            isError: true,
            content: [{ type: "text", text: "비어 있는 CSV입니다. Fit&Meal에서 내보낸 CSV를 선택해 주세요." }],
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
      description: "저장된 데이터셋 중 하나를 활성 데이터셋으로 전환합니다.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const state = await store.readState();
      if (!state.datasets.some((d) => d.id === datasetId)) {
        return { isError: true, content: [{ type: "text", text: "해당 데이터셋을 찾지 못했습니다." }] };
      }
      state.activeDatasetId = datasetId;
      await store.writeState(state);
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
        "개인 코칭 프로필(user-profile.md)을 저장합니다. 폼 모드는 profile(구조화 필드)+memos(섹션별 메모), 마크다운 모드는 profileMarkdown 원문을 보냅니다. YAML 문법 오류나 잘못된 필드 값이면 기존 파일을 유지하고 오류를 반환합니다.",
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
        return fail("profile/memos(폼 모드) 또는 profileMarkdown(마크다운 모드) 중 하나만 보내야 합니다.");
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
            text: warnings.length ? `프로필이 저장되었습니다. 확인할 점: ${warnings.join(" / ")}` : "프로필이 저장되었습니다.",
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
      description: "테마 설정(system | light | dark), AI 차트 브리핑 모델·분석 깊이(effort), 넓은 화면 사이드바 상태(expanded | rail), 개요 보기 모드(glance | detail)와 자세히 탭을 영속 저장합니다.",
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
      const state = await store.readState();
      if (args.theme) state.theme = args.theme;
      if (args.briefingModel) {
        state.briefingModel = args.briefingModel;
        state.autoAiBriefing = args.briefingModel !== "off";
      } else if (typeof args.autoAiBriefing === "boolean") {
        state.autoAiBriefing = args.autoAiBriefing;
        state.briefingModel = args.autoAiBriefing
          ? state.briefingModel === "off"
            ? "flash"
            : state.briefingModel
          : "off";
      }
      if (args.briefingEffort) {
        state.briefingEffort = args.briefingEffort;
      }
      if (args.sidebar) {
        state.sidebar = args.sidebar;
      }
      if (args.overviewMode) state.overviewMode = args.overviewMode;
      if (args.detailTab) state.detailTab = args.detailTab;
      await store.writeState(state);
      return {
        content: [{ type: "text", text: "환경설정이 저장되었습니다." }],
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
    "fitnmeal_get_briefing",
    {
      title: "Get Dataset AI Briefing",
      description: "특정 데이터셋에 저장된 AI 차트 멘트·결론 브리핑 JSON을 조회합니다.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const briefing = await store.readBriefing(datasetId);
      return {
        content: [{ type: "text", text: briefing ? "브리핑 준비 완료" : "브리핑 생성 대기 중" }],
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
        "불러온 데이터셋을 목록에서 지우고 워크벤치에 저장된 CSV 사본·분석 요약·AI 브리핑을 삭제합니다. 원본 CSV 파일과 저장된 인사이트는 그대로 둡니다.",
      inputSchema: z.object({ datasetId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ datasetId }: { datasetId: string }) => {
      const removed = await store.deleteDataset(datasetId);
      if (!removed) {
        return { isError: true, content: [{ type: "text", text: "해당 데이터셋을 찾지 못했습니다." }] };
      }
      const payload = await store.buildUiPayload();
      return {
        content: [{ type: "text", text: "데이터셋이 삭제되었습니다." }],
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
        "월간 약속을 담거나(accept: 제안됨 → 진행 중, 한 달 최대 3개), 그만두거나(drop), 목표를 바꿉니다(edit_target).",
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
        const verb = { accept: "약속으로 담았습니다", drop: "그만뒀습니다", edit_target: "목표를 바꿨습니다" }[args.action];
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
        "한눈에 보기의 코치 추천을 버튼 하나로 다음 달 약속(진행 중)으로 담습니다. 목표는 지표별 기본 규칙으로 정하고, 한 달 최대 3개 규칙을 지킵니다. 가장 최근 달 데이터에서만 담을 수 있습니다.",
      inputSchema: z.object({
        metric: z.string().describe("review.suggested_metrics의 metric"),
        reason: z.string().optional().describe("review.suggested_metrics의 reason (근거 문구용)"),
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { metric: string; reason?: string }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const review = await store.readReview(activeMeta);
      const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
      if (!activeMeta?.month || !review || review.error) return fail("이 데이터의 월간 기록이 없어 약속을 담을 수 없습니다.");
      if (review.is_latest_month === false) {
        const latest = (review.history_months as string[] | undefined)?.at(-1);
        return fail(`약속은 가장 최근 달(${monthLabel(latest)}) 데이터에서 담을 수 있습니다.`);
      }
      try {
        const { added, errors } = await store.adoptSuggestion(args.metric, activeMeta.month, args.reason);
        if (!added.length) return fail(String(errors[0]?.error ?? "약속을 담지 못했습니다."));
        const payload = await store.buildUiPayload();
        const c = added[0];
        return {
          content: [
            {
              type: "text",
              text: `${monthLabel(c.targetMonth)} 약속으로 담았어요: ${String(c.title)}. 목표 숫자는 이달의 약속에서 바꿀 수 있어요.`,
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
        "데이터셋의 CSV로 그 달의 월간 기록을 다시 저장합니다. 저장된 기록이 더 긴 기간을 담고 있어도 덮어쓰므로, 사용자가 확인한 뒤에만 호출합니다.",
      inputSchema: z.object({ datasetId: z.string().optional().describe("생략 시 활성 데이터셋") }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async (args: { datasetId?: string }) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId || !state.datasets.some((d) => d.id === targetId)) {
        return { isError: true, content: [{ type: "text", text: "해당 데이터셋을 찾지 못했습니다." }] };
      }
      try {
        const review = await store.writeDatasetHistory(targetId, true);
        const payload = await store.buildUiPayload();
        return {
          content: [{ type: "text", text: `${monthLabel(review?.month)} 월간 기록을 이 CSV 기준으로 다시 저장했습니다.` }],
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
        "월간 스냅샷과 약속 기록을 초기화합니다. 기존 기록은 지우지 않고 데이터 폴더에 history.reset-<시각>으로 옮겨 둡니다.",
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
              ? `월별 기록과 약속을 초기화했습니다. 이전 기록은 ${path.basename(backup)}에 보관됩니다.`
              : "초기화할 기록이 없습니다.",
          },
        ],
        structuredContent: payload,
      };
    },
  );

  registerAppTool(
    server,
    "fitnmeal_delete_insight",
    {
      title: "Delete Saved Insight",
      description: "저장된 인사이트 카드를 삭제합니다.",
      inputSchema: z.object({ insightId: z.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } },
    },
    async ({ insightId }: { insightId: string }) => {
      const state = await store.readState();
      state.insights = state.insights.filter((item) => item.id !== insightId);
      await store.writeState(state);
      const payload = await store.buildUiPayload("insights");
      return {
        content: [{ type: "text", text: "인사이트가 삭제되었습니다." }],
        structuredContent: payload,
      };
    },
  );

  server.registerTool(
    "fitnmeal_get_active_context",
    {
      title: "Get Active Fit&Meal Context",
      description:
        "현재 Fit&Meal 워크벤치에 로드된 활성 CSV 정량 분석 JSON, 사용자 프로필(user-profile), 기존 인사이트 목록, 월간 회고(monthlyReview: 지난달 약속 채점 · 월별 추세 · 목표 페이스 · 약속 후보)와 약속에 쓸 수 있는 지표 목록(metricCatalog)을 반환합니다. 워크벤치에서 보낸 분석 요청을 처리할 때 가장 먼저 호출하세요.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]).optional(),
        focusAreas: z.array(z.string()).optional(),
      }),
    },
    async (args: { persona?: PersonaId; focusAreas?: string[] }) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const analysis = activeMeta ? await store.readAnalysis(activeMeta.id) : null;
      const { markdown: profileMarkdown, profile, issues: profileIssues } = await store.readProfileParsed();

      if (!activeMeta || !analysis) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  hasActiveDataset: false,
                  message:
                    "워크벤치에 로드된 CSV가 없습니다. 사이드 패널에서 CSV를 업로드하거나 로컬 파일 경로로 scripts/analyze_csv.py를 실행하세요.",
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

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                hasActiveDataset: true,
                hasBriefing: Boolean(await store.readBriefing(activeMeta.id)),
                requestedPersona: args.persona ?? null,
                requestedFocusAreas: args.focusAreas ?? [],
                activeDataset: activeMeta,
                profileMarkdown,
                profile,
                profileIssues,
                analysis,
                monthlyReview: await store.readReview(activeMeta),
                metricCatalog: await store.metricCatalog(),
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
        "에이전트가 도출한 코칭 인사이트와 추천 지식 질문을 워크벤치에 저장합니다. 저장 후 open_fitnmeal_workbench(tab='insights')를 이어서 호출하면 열린 사이드 패널에 결과 카드가 즉시 표시됩니다.",
      inputSchema: z.object({
        persona: z.enum(["trainer", "nutrition", "overview"]),
        title: z.string().describe("한눈에 들어오는 분석 제목"),
        summary: z.string().describe("2~3문장 핵심 요약"),
        highlights: z.array(z.string()).min(1).max(6).describe("핵심 포인트 불릿 3~5개"),
        markdown: z.string().describe("구체적 수치와 처방이 담긴 전체 코칭 본문"),
        followUpQuestions: z
          .array(z.string())
          .min(1)
          .max(5)
          .describe("유저가 이 결과로 별도 도메인 지식을 물어볼 수 있는 추천 질문 2~4개"),
        contextSnippet: z
          .string()
          .optional()
          .describe("후속 질문 시 채팅 컨텍스트 필로 첨부할 핵심 수치·가설 요약"),
        commitments: z
          .array(CommitmentInputSchema)
          .max(3)
          .optional()
          .describe(
            "다음 달 측정 가능한 약속 제안 1~3개. metricCatalog의 지표로만 만들고, 사용자가 워크벤치에서 골라 담습니다(제안됨 상태로 저장). 최신 달 데이터일 때만 저장됩니다.",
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
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const snippet =
        args.contextSnippet?.trim() ||
        `[${args.persona}] ${args.title}\n요약: ${args.summary}\n핵심:\n${args.highlights.map((h) => `- ${h}`).join("\n")}`;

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

      state.insights = [item, ...state.insights].slice(0, 20);
      await store.writeState(state);

      const notes: string[] = [];
      if (args.commitments?.length) {
        const review = await store.readReview(activeMeta);
        if (!activeMeta?.month || !review || review.error) {
          notes.push("활성 데이터셋의 월간 기록이 없어 약속 제안은 저장하지 않았습니다.");
        } else if (review.is_latest_month === false) {
          const latest = (review.history_months as string[] | undefined)?.at(-1);
          notes.push(`약속 제안은 가장 최근 달(${monthLabel(latest)}) 데이터에서만 저장합니다. 이번 제안은 저장하지 않았습니다.`);
        } else {
          const items = args.commitments.map((c) => ({ ...c, persona: args.persona, insightId: item.id }));
          const { added, errors } = await store.proposeCommitments(items, activeMeta.month);
          if (added.length) {
            notes.push(`약속 제안 ${added.length}개를 저장했습니다. 사용자가 워크벤치에서 골라 담습니다.`);
          }
          for (const e of errors) {
            const idx = typeof e.index === "number" ? `${e.index + 1}번 ` : "";
            notes.push(`${idx}약속 제안 거절: ${String(e.error)}`);
          }
        }
      }

      return {
        content: [
          {
            type: "text",
            text: [
              `인사이트 '${item.title}'가 워크벤치에 저장되었습니다 (id: ${item.id}). open_fitnmeal_workbench(tab="insights")를 호출하면 사이드 패널 뷰가 즉시 업데이트됩니다.`,
              ...notes,
            ].join("\n"),
          },
        ],
      };
    },
  );

  server.registerTool(
    "fitnmeal_get_history",
    {
      title: "Get Fit&Meal Monthly History",
      description:
        "저장된 월간 기록으로 여러 달의 지표 추이와 지난 약속 이력을 반환합니다. '지난 3달 어깨 1RM 어땠어?', '약속 몇 개나 지켰지?' 같은 질문에 사용하세요. 지표 ID는 metricCatalog를 따릅니다.",
      inputSchema: z.object({
        months: z.number().int().min(1).max(24).optional().describe("최근 몇 달 (기본 6)"),
        metrics: z
          .array(z.string())
          .max(12)
          .optional()
          .describe("지표 ID 목록 (생략 시 체중 · 운동 횟수 · 식단 점수 · 야식 · 기록률)"),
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
        "한눈에 보기의 한 줄 결론 · 카드 한 줄(glance)과 자세히 보기 3개 탭(운동 · 식단 · 체중)의 섹션별 해설(explain: what · why · next)과 코치 결론(conclusions 1~3개)을 해당 CSV 데이터셋에 저장합니다. 비어 있는 칸은 워크벤치가 규칙 기반 문장으로 채웁니다.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("대상 데이터셋 ID (생략 시 현재 활성 데이터셋)"),
        glance: GlanceSchema.optional().describe("한눈에 보기의 한 줄 결론과 체중 · 운동 · 식단 카드 한 줄"),
        comprehensive: viewStorySchema(EXPLAIN_KEYS.comprehensive).describe(
          `체중 탭: conclusions + explain(${EXPLAIN_KEYS.comprehensive.join(", ")})`,
        ),
        workout: viewStorySchema(EXPLAIN_KEYS.workout).describe(`운동 탭: conclusions + explain(${EXPLAIN_KEYS.workout.join(", ")})`),
        diet: viewStorySchema(EXPLAIN_KEYS.diet).describe(`식단 탭: conclusions + explain(${EXPLAIN_KEYS.diet.join(", ")})`),
      }),
    },
    async (args: {
      datasetId?: string;
      glance?: GlanceBriefing;
      comprehensive: ViewStoryBundle;
      workout: ViewStoryBundle;
      diet: ViewStoryBundle;
    }) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId) {
        return {
          isError: true,
          content: [{ type: "text", text: "활성 데이터셋이 없어 브리핑을 저장할 수 없습니다." }],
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
            type: "text",
            text: [
              `데이터셋(${saved.datasetId})의 AI 브리핑이 저장되었습니다. 워크벤치 UI가 자동으로 갱신됩니다.`,
              ignored.length ? `알 수 없는 해설 키는 무시했습니다: ${ignored.join(", ")}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // After connecting, so a slow backfill never delays the first tool call.
  store
    .backfillHistory()
    .then((n) => {
      if (n > 0) console.error(`[fitnmeal] 기존 데이터셋 ${n}개의 월간 기록을 저장했습니다.`);
    })
    .catch((err) => console.error("[fitnmeal] 월간 기록 백필 실패:", err));
}

main().catch((err) => {
  console.error("[fitnmeal-mcp] fatal:", err);
  process.exit(1);
});
