import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { compactAnalysisForUi } from "./compact.js";
import { effectiveLang, envLocale, langOf, monthLabel, setServerLang, t } from "./locale.js";
import {
  parseProfileMarkdown,
  ProfileSyntaxError,
  readPaceOverride,
  serializeProfile,
  validateProfileStrict,
  type CoachingProfile,
  type ProfileMemos,
} from "./profile.js";
import {
  ANALYSIS_SCHEMA,
  DATASET_FILE_RE,
  INLINE_JSON_ARG_MAX_BYTES,
  MAX_DATASETS,
  MAX_REVIEW_CACHE,
  SECTION_MARKER_RE,
  type BriefingEffort,
  type BriefingModel,
  type DatasetBriefing,
  type DatasetMeta,
  type GlanceBriefing,
  type HistoryWrite,
  type JsonObject,
  type Lang,
  type PersistedState,
  type SavedInsight,
  type TabId,
  type TempJsonArg,
} from "./schemas.js";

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

export class ProfileValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`${t("프로필 값이 올바르지 않습니다", "Invalid profile values")}: ${issues.join(" / ")}`);
    this.name = "ProfileValidationError";
  }
}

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

let appHtmlCache: { target: string; mtimeNs: bigint; size: bigint; text: string } | null = null;

export async function readAppHtml(pluginRoot: string): Promise<string> {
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

export function makeTextSummary(payload: Record<string, unknown>): string {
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

export class WorkbenchStore {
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
  private metricCatalogCache: JsonObject | null = null;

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
    setServerLang(lang);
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
