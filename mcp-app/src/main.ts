import "./styles.css";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { icons } from "./icons";
import { codeLabel, getLocale, resolveLocale, setLocale, tr, type LanguagePref, type Locale } from "./i18n";
import {
  addDaysIso,
  ALL_BODY_PARTS,
  FLAG_LABELS,
  fmtInt,
  fmtNum,
  fmtSigned,
  renderCorrelationsBoard,
  renderDietBalanceOverview,
  renderDietPatternSummary,
  renderExerciseExplorer,
  renderFatigueRestChart,
  renderMasterTimeline,
  renderMealRhythmChart,
  renderNutrientHeatmap,
  renderWeightSparkChart,
  renderWeeklySplitChart,
  TRIGGER_LABELS,
  type MealEvent,
  type SessionDetail,
  type TimelineEntry,
  type WeightPoint,
} from "./charts";
import {
  buildComprehensiveStory,
  buildDietStory,
  buildWorkoutStory,
  type ViewStoryBundle,
} from "./insightsEngine";
import logoMarkUrl from "./assets/logo-mark.png";
import {
  explainBodyBalance,
  explainCondition,
  explainExerciseGrowth,
  explainFatigue,
  explainNutrients,
  explainPatterns,
  explainProblemMeals,
  explainRhythm,
  explainTimeline,
  explainWeightImpact,
  explainWorkoutFrequency,
  periodRange as detailPeriodRange,
  renderCoachConclusions,
  renderDetailSection,
  renderWeeklySessionsChart,
  weeklySessionCounts,
  type Explain,
} from "./detailView";
import { renderGlanceView } from "./glanceView";
import {
  monthLabel,
  renderInsightCommitments,
  renderReviewView,
  type MonthlyReview,
  type ReviewContext,
} from "./monthlyReview";
import {
  dailyMetricTrendHtml,
  focusBodyParts,
  goalNutrients,
  goalPrompt,
} from "./profileGoals";
import {
  bindProfileScreen,
  createDraft,
  errorsFromIssues,
  firstErrorSelector,
  renderProfileScreen,
  sectionOfPath,
  validateDraft,
  type Memos,
  type ProfileData,
  type ProfileDraft,
} from "./profileForm";

type ThemeMode = "system" | "light" | "dark";
type TabId = "overview" | "review" | "analyze" | "insights" | "profile";
/** 개요 toggle (docs/workbench.html#glance): 한눈에 (glance) or 자세히 (detail). */
type OverviewMode = "glance" | "detail";
type PersonaId = "trainer" | "nutrition" | "overview";
/** The 자세히 tab. "comprehensive" is shown as 체중. */
type OverviewView = "comprehensive" | "workout" | "diet";
type FeedbackFilter = "all" | "sleep_fatigue" | "immune_illness" | "stress" | "skin_atopic";
type BriefingModel = "off" | "flash" | "pro";
type BriefingEffort = "low" | "medium" | "high";
type SidebarPref = "expanded" | "rail";
interface StatusBanner {
  kind: "info" | "success" | "error";
  text: string;
  /** Optional button that navigates (the banner never navigates on its own). */
  action?: { label: string; tab: TabId };
}
type SidebarMode = "panel" | "rail" | "peek" | "expanded";

interface DatasetMeta {
  id: string;
  filename: string;
  period: string;
  loadedAt: string;
  workoutSessions: number;
  mealCount: number;
  weightCount: number;
  /** YYYY-MM key in the monthly history; null when the CSV has no dated records. */
  month?: string | null;
  /** "skipped_shorter": a longer CSV of the same month is the stored reference. */
  historyWrite?: string;
}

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

/** An AI view briefing: since the overview redesign only `conclusions` and `explain` are shown. */
type AiViewBriefing = Partial<ViewStoryBundle> & { explain?: Record<string, Partial<Explain>> };

interface DatasetBriefing {
  datasetId: string;
  generatedAt: string;
  glance?: { headline?: string; weight?: string; workout?: string; diet?: string };
  views: {
    comprehensive?: AiViewBriefing;
    workout?: AiViewBriefing;
    diet?: AiViewBriefing;
  };
}

interface WorkbenchPayload {
  activeDataset: DatasetMeta | null;
  datasets: DatasetMeta[];
  analysis: Record<string, any> | null;
  briefing?: DatasetBriefing | null;
  /** Monthly review of the active dataset's month (recomputed by the server on every payload). */
  review?: MonthlyReview | null;
  autoAiBriefing?: boolean;
  briefingModel?: BriefingModel;
  briefingEffort?: BriefingEffort;
  profileMarkdown: string;
  insights: SavedInsight[];
  theme: ThemeMode;
  /** Language setting, and the language the server's analysis text is in. */
  language?: LanguagePref;
  lang?: Locale;
  presets?: { localCsvName: string | null };
  preferredTab?: TabId | null;
  sidebar?: SidebarPref;
  overviewMode?: OverviewMode;
  detailTab?: OverviewView;
  profile?: ProfileData;
  profileMemos?: Memos;
  profileHasFrontmatter?: boolean;
  profileIssues?: string[];
}

interface FocusOption {
  id: string;
  label: string;
  personas: PersonaId[];
}

/** A focus chip whose label follows the current language (read through the getter). */
function focusOption(id: string, ko: string, en: string, personas: PersonaId[]): FocusOption {
  return {
    id,
    get label() {
      return tr(ko, en);
    },
    personas,
  };
}

const FOCUS_OPTIONS: FocusOption[] = [
  focusOption("body_balance", "부위 밸런스 & 4분할 루틴", "Body-part balance & 4-day split", ["trainer", "overview"]),
  focusOption("rest_fatigue", "실제휴식 · 운동후컨디션 피로도", "Actual rest · post-workout fatigue", ["trainer"]),
  focusOption("progressive_overload", "다음 주 목표 무게 · 횟수 처방", "Next week's target weight · reps", ["trainer"]),
  focusOption("diet_bottleneck", "5대 지표 병목 & 최소 식단 교체", "Nutrient bottleneck & smallest meal swap", ["nutrition", "overview"]),
  focusOption("atopic_delayed", "D-1/D-2 원재료 × 피부·면역 가설", "D-1/D-2 ingredients × skin & immune hypotheses", ["nutrition"]),
  focusOption("feedback_guide", "손 습진 추적용 1줄 피드백 가이드", "One-line daily note for tracking hand eczema", ["nutrition"]),
  focusOption("weight_recovery", "체중 추이 & 회복 우선순위 조율", "Weight trend & recovery priorities", ["overview"]),
  focusOption("action_review", "지난달 약속 채점 & 이어가기", "Grade last month's commitments & carry over", ["overview"]),
  focusOption("goal_pace", "목표 체중까지 페이스 점검", "Pace check toward goal weight", ["overview", "trainer"]),
  focusOption("monthly_top3", "다음 달 약속 정하기 (측정 가능한 1~3개)", "Set next month's commitments (1–3, measurable)", ["overview"]),
];

/** Focus chips that ask the agent to use `monthlyReview` and propose commitments. */
const REVIEW_FOCUS_IDS = new Set(["action_review", "goal_pace", "monthly_top3"]);

const PERSONA_LABELS: Record<PersonaId, string> = {
  get trainer() {
    return tr("트레이닝 코치", "Training coach");
  },
  get nutrition() {
    return tr("영양 · 피부 코치", "Nutrition & skin coach");
  },
  get overview() {
    return tr("종합 매니저", "Overall coach");
  },
};

const app = new App({ name: "Fit&Meal Coach", version: "0.2.0" }, {});

let hostContext: McpUiHostContext | undefined;
let canMessage = false;
let canUpdateContext = false;
let briefingPollTimer: number | null = null;

const uiState = {
  payload: null as WorkbenchPayload | null,
  activeTab: "overview" as TabId,
  themeMode: "system" as ThemeMode,
  language: "auto" as LanguagePref,
  /** A fitnmeal_set_language call is in flight (don't start another from applyPayload). */
  languageSyncing: false,
  briefingModel: "flash" as BriefingModel,
  briefingEffort: "medium" as BriefingEffort,
  briefingGeneratingFor: null as string | null,
  selectedPersona: "overview" as PersonaId,
  selectedFocus: defaultFocusForPersona("overview"),
  customNote: "",
  busyMessage: null as string | null,
  statusBanner: null as StatusBanner | null,
  attachedContextId: null as string | null,
  hygieneExpanded: false,
  questionDrafts: new Map<string, string>(),
  /** Insight cards whose 자세히 (highlights + full report) / 질문하기 area is open. */
  expandedInsights: new Set<string>(),
  askOpenInsights: new Set<string>(),
  overviewMode: "glance" as OverviewMode,
  overviewView: "workout" as OverviewView,
  feedbackFilter: "all" as FeedbackFilter,
  selectedDate: null as string | null,
  mealRhythmMode: "date" as "date" | "weekday",
  heatmapAxis: "type" as "type" | "style",
  splitMetric: "sets" as "sets" | "volume",
  exerciseBodyFilter: ALL_BODY_PARTS as string,
  selectedExercise: null as string | null,
  /** Narrow layout only: whether the push-down nav panel is open. */
  navOpen: false,
  /** Saved wide-layout preference (server prefs). */
  sidebarPref: "expanded" as SidebarPref,
  /** Mid layout only: rail temporarily expanded over the content. Not saved. */
  railPeek: false,
  /** Insight ids seen in the last payload; null until the first payload arrives. */
  knownInsightIds: null as Set<string> | null,
  /** Arrived but not yet viewed in the insights screen ("새 결과" tag, sidebar badge state). */
  unseenInsightIds: new Set<string>(),
  /** True once the insights screen has rendered the unseen cards; leaving it clears them. */
  unseenShown: false,
  /** One-shot: the card highlight animation plays on the first insights render only. */
  flashInsightId: null as string | null,
  /** One-shot: the sidebar badge pops once on the next render. */
  pulseInsightBadge: false,
  /** Set while waiting for an agent answer after "분석 시작" (see startInsightWait). */
  awaitingInsightSince: null as number | null,
  /** Profile screen draft; exists only while the profile screen is shown (see render()). */
  profileDraft: null as ProfileDraft | null,
  /** A navigation or mode switch held back by unsaved profile changes. */
  pendingNav: null as { tab: TabId; view?: OverviewView } | null,
  pendingMode: null as "form" | "markdown" | null,
  /** Which popover is open. render() rebuilds the DOM, so it is re-shown after every render. */
  openPopover: null as PopoverId | null,
  /** `data-popover-anchor` of the trigger that opened it, when one popover has several triggers. */
  popoverAnchor: null as string | null,
  /** Dataset whose row in the file popover shows the inline "delete?" confirmation. */
  confirmDeleteDatasetId: null as string | null,
  /** Commitment whose target is edited inline / with a server call in flight. */
  editingCommitmentId: null as string | null,
  commitBusyId: null as string | null,
  /** Coach pick whose "약속으로 담기" call is in flight. */
  adoptBusyMetric: null as string | null,
  /** Inline confirmations: replace the stored month with a shorter CSV / reset the review history. */
  confirmReplaceHistory: false,
  confirmResetHistory: false,
};

type PopoverId = "file" | "settings";

/** 자세히 tabs, in the order of the 한눈에 cards they explain. */
const OVERVIEW_VIEWS: Array<{ id: OverviewView; title: string }> = [
  {
    id: "workout",
    get title() {
      return tr("운동", "Workout");
    },
  },
  {
    id: "diet",
    get title() {
      return tr("식단", "Diet");
    },
  },
  {
    id: "comprehensive",
    get title() {
      return tr("체중", "Weight");
    },
  },
];

/** `data-nav` value of a sidebar item. "overview:<tab>" (from in-page links) also opens 자세히 on that tab. */
function navKey(tab: TabId): string {
  return tab;
}

function overviewTitle(): string {
  const mode =
    uiState.overviewMode === "glance"
      ? tr("한눈에 보기", "At a glance")
      : `${tr("자세히 보기", "In detail")} · ${OVERVIEW_VIEWS.find((v) => v.id === uiState.overviewView)?.title ?? ""}`;
  const month = uiState.payload?.activeDataset?.month;
  return month ? `${monthLabel(month)} ${mode}` : mode;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getSystemResolvedTheme(): "light" | "dark" {
  if (hostContext?.theme === "dark" || hostContext?.theme === "light") {
    return hostContext.theme;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyThemeMode(mode: ThemeMode): void {
  uiState.themeMode = mode;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (mode === "system") {
    const resolved = getSystemResolvedTheme();
    if (meta) meta.setAttribute("content", resolved);
    applyDocumentTheme(resolved);
    if (hostContext?.styles?.variables) {
      applyHostStyleVariables(hostContext.styles.variables);
    }
  } else {
    if (meta) meta.setAttribute("content", mode);
    applyDocumentTheme(mode);
    // Clear explicit style colorScheme so the CSS :has(> head > meta[name="color-scheme"]) rule stays aligned
    document.documentElement.style.removeProperty("color-scheme");
  }
}

/** The host's locale (BCP 47), when it reports one; else the browser's. */
function hostLocale(): string | undefined {
  return hostContext?.locale || undefined;
}

/**
 * Applies the language setting. When the server's analysis text is in another language (first open,
 * a new host locale, a setting changed elsewhere), reports the locale so the server re-analyzes, and
 * applies the payload it returns.
 */
function applyLanguage(pref: LanguagePref, serverLang: Locale | undefined): void {
  uiState.language = pref;
  const loc = resolveLocale(pref, hostLocale());
  setLocale(loc);
  if (serverLang && serverLang !== loc && !uiState.languageSyncing) {
    void saveLanguage(pref);
  }
}

async function saveLanguage(pref: LanguagePref): Promise<void> {
  uiState.languageSyncing = true;
  try {
    const res = await app.callServerTool({
      name: "fitnmeal_set_language",
      arguments: { language: pref, uiLocale: hostLocale() || navigator.language },
    });
    if (!res.isError && res.structuredContent) applyPayload(res.structuredContent);
  } catch {
    // The UI already shows the chosen language; analysis text catches up on the next payload.
  } finally {
    uiState.languageSyncing = false;
  }
}

/** The 분석할 항목 chips a coach offers; only these are shown while that coach is selected. */
function focusOptionsFor(persona: PersonaId): FocusOption[] {
  return FOCUS_OPTIONS.filter((f) => f.personas.includes(persona));
}

function defaultFocusForPersona(persona: PersonaId): Set<string> {
  return new Set(focusOptionsFor(persona).map((f) => f.id));
}

function applyPayload(data: unknown): void {
  if (!data || typeof data !== "object") return;
  const payload = data as WorkbenchPayload;
  uiState.payload = payload;
  if (payload.briefingModel === "off" || payload.briefingModel === "flash" || payload.briefingModel === "pro") {
    uiState.briefingModel = payload.briefingModel;
  } else if (typeof payload.autoAiBriefing === "boolean") {
    uiState.briefingModel = payload.autoAiBriefing ? "flash" : "off";
  }
  if (payload.briefingEffort === "low" || payload.briefingEffort === "medium" || payload.briefingEffort === "high") {
    uiState.briefingEffort = payload.briefingEffort;
  }
  if (payload.briefing && payload.briefing.datasetId === payload.activeDataset?.id) {
    if (uiState.briefingGeneratingFor === payload.activeDataset?.id) {
      stopBriefingPolling();
    }
  }
  if (payload.theme) {
    applyThemeMode(payload.theme);
  }
  applyLanguage(payload.language ?? uiState.language, payload.lang);
  if (payload.sidebar === "expanded" || payload.sidebar === "rail") {
    uiState.sidebarPref = payload.sidebar;
  }
  if (payload.overviewMode === "glance" || payload.overviewMode === "detail") uiState.overviewMode = payload.overviewMode;
  if (payload.detailTab === "workout" || payload.detailTab === "diet" || payload.detailTab === "comprehensive") {
    uiState.overviewView = payload.detailTab;
  }
  if (payload.preferredTab) {
    // Unsaved profile edits hold back an agent deep link the same way they hold back a menu click.
    if (uiState.activeTab === "profile" && payload.preferredTab !== "profile" && uiState.profileDraft?.dirty) {
      uiState.pendingNav = { tab: payload.preferredTab };
    } else {
      uiState.activeTab = payload.preferredTab;
    }
  } else if (!payload.activeDataset && uiState.activeTab === "overview") {
    uiState.activeTab = "overview";
  }
  syncProfileDraft(payload);
  noteArrivedInsights(payload);
  const commitments = payload.review?.commitments;
  const known = new Set([...(commitments?.proposed ?? []), ...(commitments?.upcoming ?? [])].map((c) => c.id));
  if (uiState.editingCommitmentId && !known.has(uiState.editingCommitmentId)) uiState.editingCommitmentId = null;
  if (payload.activeDataset?.historyWrite !== "skipped_shorter") uiState.confirmReplaceHistory = false;
  render();
}

function reviewContext(): ReviewContext {
  return {
    canMessage,
    editingId: uiState.editingCommitmentId,
    busyId: uiState.commitBusyId,
    historyWrite: uiState.payload?.activeDataset?.historyWrite,
    confirmReplace: uiState.confirmReplaceHistory,
    adoptBusy: uiState.adoptBusyMetric,
  };
}

/** A clean draft follows the file; a dirty one is kept and flags that the file changed outside. */
function syncProfileDraft(payload: WorkbenchPayload): void {
  const draft = uiState.profileDraft;
  if (!draft || payload.profileMarkdown === draft.baseMarkdown) return;
  if (draft.dirty) {
    draft.externalChange = true;
    return;
  }
  uiState.profileDraft = freshDraft(payload, draft);
}

/** New draft from a payload, keeping the screen's view state (mode, expanded sections). */
function freshDraft(payload: WorkbenchPayload | null, previous?: ProfileDraft | null): ProfileDraft {
  const next = createDraft(payload ?? {});
  if (previous) {
    next.mode = previous.mode;
    next.openSections = previous.openSections;
  } else if (layoutBand() !== "narrow") {
    // Wide enough to show everything; narrow panes start with only the first section open.
    next.openSections = new Set(["body", "training", "skin", "diet", "daily_log"]);
  }
  return next;
}

const FRESH_INSIGHT_WINDOW_MS = 10 * 60 * 1000;

/** Detects insights that arrived since the last payload and decides how to surface them.
    Never navigates: an agent deep link (preferredTab) already chose the screen; otherwise a
    banner with a "보기" button leaves the choice to the user. */
function noteArrivedInsights(payload: WorkbenchPayload): void {
  const incoming = payload.insights ?? [];
  let fresh: SavedInsight[];
  if (uiState.knownInsightIds) {
    const known = uiState.knownInsightIds;
    fresh = incoming.filter((i) => !known.has(i.id));
  } else {
    // A panel opened by the agent's open_fitnmeal_workbench(tab="insights") has nothing to compare with:
    // treat the newest insight as new if it was just saved.
    const newest = incoming[0];
    const recent = newest && Date.now() - Date.parse(newest.createdAt) < FRESH_INSIGHT_WINDOW_MS;
    fresh = payload.preferredTab === "insights" && recent ? [newest] : [];
  }
  uiState.knownInsightIds = new Set(incoming.map((i) => i.id));
  if (fresh.length === 0) return;

  for (const ins of fresh) uiState.unseenInsightIds.add(ins.id);
  uiState.flashInsightId = fresh[0].id;
  uiState.pulseInsightBadge = true;
  stopInsightWait();

  const label =
    fresh.length > 1 ? tr(`${fresh[0].title} 외 ${fresh.length - 1}건`, `${fresh[0].title} and ${fresh.length - 1} more`) : fresh[0].title;
  if (uiState.activeTab === "insights") {
    announce(tr(`새 인사이트 도착: ${label}`, `New insight: ${label}`));
  } else {
    uiState.statusBanner = {
      kind: "success",
      text: tr(`새 인사이트가 도착했습니다: ${label}`, `A new insight arrived: ${label}`),
      action: { label: tr("보기", "View"), tab: "insights" },
    };
  }
}

/* ─── Waiting for an agent answer ─────────────────────────────
   The agent's open_fitnmeal_workbench(tab="insights") may open a new view instead of updating this
   panel (host-dependent). While waiting, poll the same tool (no tab → no state change) and re-render
   only when the insight ids change, so typing and open popovers are not disturbed. */

const INSIGHT_POLL_MS = 5000;
const INSIGHT_WAIT_MAX_MS = 10 * 60 * 1000;
let insightPollTimer: number | null = null;
let insightPollInFlight = false;

function startInsightWait(): void {
  if (!canMessage) return;
  stopInsightWait();
  uiState.awaitingInsightSince = Date.now();
  insightPollTimer = window.setInterval(() => void pollInsights(), INSIGHT_POLL_MS);
}

function stopInsightWait(): void {
  if (insightPollTimer !== null) window.clearInterval(insightPollTimer);
  insightPollTimer = null;
  uiState.awaitingInsightSince = null;
}

async function pollInsights(): Promise<void> {
  const since = uiState.awaitingInsightSince;
  if (since === null || insightPollInFlight) return;
  if (Date.now() - since > INSIGHT_WAIT_MAX_MS) {
    stopInsightWait();
    uiState.statusBanner = {
      kind: "info",
      text: tr(
        "10분 동안 새 인사이트가 없어 확인을 멈췄습니다. 에이전트 답변이 끝나면 인사이트 & 질문에서 확인하세요.",
        "No new insight for 10 minutes, so checking stopped. Once the agent has answered, look in Insights & questions.",
      ),
    };
    renderWithScrollPreserve();
    return;
  }
  insightPollInFlight = true;
  try {
    const res = await app.callServerTool({ name: "open_fitnmeal_workbench", arguments: {} });
    const payload = res.structuredContent as WorkbenchPayload | undefined;
    if (res.isError || !payload || uiState.awaitingInsightSince === null) return;
    const known = uiState.knownInsightIds ?? new Set<string>();
    if (!(payload.insights ?? []).some((i) => !known.has(i.id))) return;
    const y = window.scrollY;
    applyPayload(payload);
    window.scrollTo(0, y);
  } catch {
    // Transient host/tool error: try again on the next tick.
  } finally {
    insightPollInFlight = false;
  }
}

/** "2026-11-01 ~ 2026-11-30" → "2026-11", spanning months → "2026-10~11". */
function shortPeriod(period: string): string {
  const [start = "", end = ""] = period.split("~").map((s) => s.trim());
  const s = start.slice(0, 7);
  const e = end.slice(0, 7);
  if (!s) return period;
  if (!e || e === s) return s;
  return e.slice(0, 4) === s.slice(0, 4) ? `${s}~${e.slice(5)}` : `${s}~${e}`;
}

function popoverOpenAttr(id: PopoverId, anchor: string | null = null): string {
  return uiState.openPopover === id && (uiState.popoverAnchor ?? null) === anchor ? "data-open" : "";
}

function renderFileChip(): string {
  const payload = uiState.payload;
  const active = payload?.activeDataset;
  const warnCount = Number(payload?.analysis?.data_hygiene?.warning_count ?? 0);

  if (uiState.busyMessage) {
    return `
      <button type="button" class="file-chip" disabled aria-busy="true">
        <span class="fc-dot is-busy" aria-hidden="true"></span>
        <span class="fc-name">${tr("불러오는 중…", "Loading…")}</span>
      </button>
    `;
  }

  if (!active) {
    return `
      <button type="button" class="file-chip" popovertarget="pop-file" data-popover-trigger="file" ${popoverOpenAttr("file")}>
        <span class="fc-dot is-empty" aria-hidden="true"></span>
        <span class="fc-name">${tr("CSV 불러오기", "Load CSV")}</span>
        ${icons.chevronDown()}
      </button>
    `;
  }

  const dotClass = warnCount > 0 ? "is-warn" : "is-ok";
  const dotTitle =
    warnCount > 0 ? tr(`데이터 품질 안내 ${warnCount}건`, `${warnCount} data-quality note${warnCount === 1 ? "" : "s"}`) : tr("데이터 정상", "Data OK");
  return `
    <button type="button" class="file-chip" popovertarget="pop-file" data-popover-trigger="file" ${popoverOpenAttr("file")}
      aria-label="${tr("데이터 파일", "Data file")} ${esc(active.filename)}, ${esc(active.period)}, ${dotTitle}. ${tr("데이터 전환 및 업로드", "Switch or upload data")}">
      <span class="fc-dot ${dotClass}" title="${dotTitle}" aria-hidden="true"></span>
      <span class="fc-name">${esc(active.filename)}</span>
      <span class="fc-period num">${esc(active.period)}</span>
      <span class="fc-period-short num">${esc(shortPeriod(active.period))}</span>
      ${icons.chevronDown()}
    </button>
  `;
}

/** A focusable button that opens a hidden file input (a <label> around a hidden input is not keyboard reachable). */
function renderCsvPickButton(label: string): string {
  return `
    <span class="csv-pick">
      <button type="button" class="btn btn-primary btn-sm" data-csv-pick>${icons.upload()}<span>${label}</span></button>
      <input type="file" accept=".csv,text/csv" data-csv-input hidden />
    </span>
  `;
}

function renderFilePopover(): string {
  const payload = uiState.payload;
  const datasets = payload?.datasets ?? [];
  const activeId = payload?.activeDataset?.id ?? "";
  const localCsvName = payload?.presets?.localCsvName;

  const list =
    datasets.length > 0
      ? `<ul class="ds-list">
          ${datasets
            .map((d) => {
              const on = d.id === activeId;
              if (uiState.confirmDeleteDatasetId === d.id) {
                return `
                  <li class="ds-item ds-confirm" role="group" aria-label="${tr(`${esc(d.filename)} 삭제 확인`, `Confirm deleting ${esc(d.filename)}`)}">
                    <span class="ds-confirm-text">
                      <span class="ds-name">${esc(d.filename)}</span>
                      <span class="ds-confirm-q">${tr("삭제할까요?", "Delete?")}</span>
                    </span>
                    <button type="button" class="btn btn-sm btn-danger" data-dataset-delete-confirm="${esc(d.id)}">${tr("삭제", "Delete")}</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-dataset-delete-cancel="${esc(d.id)}">${tr("취소", "Cancel")}</button>
                  </li>
                `;
              }
              return `
                <li class="ds-item">
                  <button type="button" class="ds-row" data-dataset-id="${esc(d.id)}" ${on ? 'aria-current="true"' : ""}>
                    <span class="ds-check" aria-hidden="true">${on ? icons.check() : ""}</span>
                    <span class="ds-name">${esc(d.filename)}</span>
                    <span class="ds-period num">${esc(d.period)}</span>
                  </button>
                  <button type="button" class="ds-delete" data-dataset-delete="${esc(d.id)}"
                    aria-label="${tr(`${esc(d.filename)} 삭제`, `Delete ${esc(d.filename)}`)}" title="${tr("데이터 삭제", "Delete data")}">${icons.trash()}</button>
                </li>
              `;
            })
            .join("")}
        </ul>`
      : `<p class="pop-empty">${tr("아직 불러온 CSV가 없습니다.", "No CSV loaded yet.")}</p>`;

  return `
    <div id="pop-file" class="wb-popover pop-file" popover="auto" data-popover="file" role="dialog" aria-labelledby="pop-file-title">
      <p id="pop-file-title" class="pop-title">${tr("불러온 데이터", "Loaded data")}</p>
      ${list}
      <div class="pop-actions">
        ${renderCsvPickButton(tr("새 CSV 선택", "Choose a new CSV"))}
        ${
          localCsvName
            ? `<button type="button" class="btn btn-sm" data-preset="local_latest">${tr(`${esc(localCsvName)} 불러오기`, `Load ${esc(localCsvName)}`)}</button>`
            : ""
        }
      </div>
    </div>
  `;
}

const BRIEFING_MODEL_OPTIONS: Array<{ id: BriefingModel; label: () => string }> = [
  { id: "off", label: () => tr("사용 안 함", "Off") },
  { id: "flash", label: () => "Gemini Flash" },
  { id: "pro", label: () => "Gemini Pro" },
];

const BRIEFING_EFFORT_OPTIONS: Array<{ id: BriefingEffort; label: () => string }> = [
  { id: "low", label: () => tr("낮음", "Low") },
  { id: "medium", label: () => tr("보통", "Medium") },
  { id: "high", label: () => tr("높음", "High") },
];

/** Each language is named in itself, so either reader can find theirs. */
const LANGUAGE_OPTIONS: Array<{ id: LanguagePref; label: () => string }> = [
  { id: "auto", label: () => tr("자동", "Auto") },
  { id: "ko", label: () => "한국어" },
  { id: "en", label: () => "English" },
];

function renderSettingsPopover(): string {
  const sysResolved = getSystemResolvedTheme() === "dark" ? tr("다크", "Dark") : tr("라이트", "Light");

  const aiSection = canMessage
    ? `
      <div class="pop-section">
        <span class="pop-label" id="pop-ai-model-label">${tr("AI 차트 멘트", "AI chart notes")}</span>
        <div class="sub-segment" role="group" aria-labelledby="pop-ai-model-label">
          ${BRIEFING_MODEL_OPTIONS.map(
            (opt) =>
              `<button type="button" class="sub-seg-btn" data-briefing-model="${opt.id}" aria-pressed="${uiState.briefingModel === opt.id}">${esc(opt.label())}</button>`,
          ).join("")}
        </div>
        ${
          uiState.briefingModel !== "off"
            ? `
          <span class="pop-label pop-label-gap" id="pop-ai-effort-label">${tr("분석 깊이 (Effort)", "Analysis depth (effort)")}</span>
          <div class="sub-segment" role="group" aria-labelledby="pop-ai-effort-label">
            ${BRIEFING_EFFORT_OPTIONS.map(
              (opt) =>
                `<button type="button" class="sub-seg-btn" data-briefing-effort="${opt.id}" aria-pressed="${uiState.briefingEffort === opt.id}">${esc(opt.label())}</button>`,
            ).join("")}
          </div>
          <p class="pop-hint">${tr("다음 CSV 업로드부터 적용됩니다.", "Applies from the next CSV upload.")}</p>
        `
            : `<p class="pop-hint">${tr("로컬 규칙 요약만 사용합니다 (쿼터 0).", "Uses local rule-based summaries only (no quota).")}</p>`
        }
      </div>
    `
    : "";

  return `
    <div id="pop-settings" class="wb-popover pop-settings" popover="auto" data-popover="settings" role="dialog" aria-labelledby="pop-settings-title">
      <p id="pop-settings-title" class="pop-title">${tr("설정", "Settings")}</p>
      <div class="pop-section">
        <span class="pop-label" id="pop-language-label">${tr("언어", "Language")}</span>
        <div class="sub-segment" role="group" aria-labelledby="pop-language-label">
          ${LANGUAGE_OPTIONS.map(
            (opt) =>
              `<button type="button" class="sub-seg-btn" data-language="${opt.id}" aria-pressed="${uiState.language === opt.id}"${opt.id === "en" ? ' lang="en"' : opt.id === "ko" ? ' lang="ko"' : ""}>${esc(opt.label())}</button>`,
          ).join("")}
        </div>
      </div>
      <div class="pop-section">
        <span class="pop-label" id="pop-theme-label">${tr("테마", "Theme")}</span>
        <div class="theme-segment" role="group" aria-labelledby="pop-theme-label">
          <button type="button" class="theme-btn" data-theme="system" aria-pressed="${uiState.themeMode === "system"}" title="${tr("시스템", "System")} (${sysResolved})">
            ${icons.monitor()}<span>${tr("시스템", "System")} (${sysResolved})</span>
          </button>
          <button type="button" class="theme-btn" data-theme="light" aria-pressed="${uiState.themeMode === "light"}">
            ${icons.sun()}<span>${tr("라이트", "Light")}</span>
          </button>
          <button type="button" class="theme-btn" data-theme="dark" aria-pressed="${uiState.themeMode === "dark"}">
            ${icons.moon()}<span>${tr("다크", "Dark")}</span>
          </button>
        </div>
      </div>
      ${aiSection}
      <div class="pop-section">
        <span class="pop-label">${tr("월별 기록 · 약속", "Monthly records · commitments")}</span>
        ${
          uiState.confirmResetHistory
            ? `<p class="pop-hint">${tr(
                "월별 기록과 약속을 모두 비워요. 기존 기록은 지우지 않고 데이터 폴더에 <code>history.reset-…</code>으로 보관해요.",
                "Clears all monthly records and commitments. Nothing is deleted: the old records are kept in the data folder as <code>history.reset-…</code>.",
              )}</p>
               <div class="pop-actions">
                 <button type="button" class="btn btn-sm btn-danger" data-history-reset-confirm>${tr("초기화", "Reset")}</button>
                 <button type="button" class="btn btn-sm btn-ghost" data-history-reset-cancel>${tr("취소", "Cancel")}</button>
               </div>`
            : `<button type="button" class="btn btn-sm" data-history-reset>${tr("기록 초기화…", "Reset records…")}</button>`
        }
      </div>
    </div>
  `;
}

function renderTopbar(): string {
  const payload = uiState.payload;
  const insightsCount = payload?.insights?.length ?? 0;
  let crumb = "";
  let title: string;
  let sub: string;
  if (!payload?.activeDataset && uiState.activeTab !== "insights" && uiState.activeTab !== "profile") {
    title = tr("시작하기", "Get started");
    sub = tr("Fit&amp;Meal 앱에서 내보낸 월간 CSV를 불러오세요", "Load the monthly CSV exported from the Fit&amp;Meal app");
  } else if (uiState.activeTab === "overview") {
    title = esc(overviewTitle());
    sub = esc(uiState.payload?.activeDataset?.period ?? "");
  } else if (uiState.activeTab === "review") {
    title = tr("이달의 약속", "Monthly commitments");
    sub = tr("지난달 결과 · 다음 달 약속 · 흐름", "Last month's results · next month's commitments · trends");
  } else if (uiState.activeTab === "profile") {
    title = tr("프로필", "Profile");
    sub = tr("코칭과 분석에 쓰이는 개인 정보 · <code>user-profile.md</code>", "Personal details used for coaching and analysis · <code>user-profile.md</code>");
  } else if (uiState.activeTab === "analyze") {
    title = tr("에이전트 분석", "Agent analysis");
    sub = tr("코치와 분석 항목을 골라 채팅으로 실행", "Pick a coach and topics, then run it in chat");
  } else {
    title = tr("인사이트 &amp; 질문", "Insights &amp; questions");
    sub = tr(`저장된 결과 <span class="num">${insightsCount}</span>건`, `<span class="num">${insightsCount}</span> saved result${insightsCount === 1 ? "" : "s"}`);
  }

  return `
    <header class="wb-topbar">
      <div class="wb-topbar-lead">
        <button type="button" id="wb-menu-btn" class="btn btn-sm btn-ghost wb-menu-btn"
          aria-expanded="${uiState.navOpen}" aria-controls="wb-sidebar"
          aria-label="${uiState.navOpen ? tr("메뉴 닫기", "Close menu") : tr("메뉴 열기", "Open menu")}">
          ${uiState.navOpen ? icons.close() : icons.menu()}
        </button>
        <img src="${logoMarkUrl}" alt="" width="20" height="20" class="brand-logo wb-topbar-logo" aria-hidden="true" />
        <div class="wb-heading">
          <h1 class="wb-title" tabindex="-1">${title}</h1>
          <span class="wb-sub">${crumb ? `${crumb} · ` : ""}${sub}</span>
        </div>
      </div>
      ${renderFileChip()}
    </header>
  `;
}

function renderSidebar(): string {
  const insightsCount = uiState.payload?.insights?.length ?? 0;
  const unseenCount = uiState.unseenInsightIds.size;
  const waiting = uiState.awaitingInsightSince !== null;
  const current = navKey(uiState.activeTab);
  // Without a dataset the overview views and agent analysis have nothing to show.
  const noData = !uiState.payload?.activeDataset;
  const needsData = (key: string) => noData && key !== "insights" && key !== "profile";
  const currentAttr = (key: string) =>
    needsData(key) ? 'aria-disabled="true"' : key === current ? 'aria-current="page"' : "";

  const tip = (label: string, key?: string) => `data-tip="${label}${key && needsData(key) ? tr(" (CSV 필요)", " (needs a CSV)") : ""}"`;

  const mode = sidebarMode();
  const toggleLabel =
    mode === "expanded"
      ? tr("사이드바 접기", "Collapse sidebar")
      : mode === "peek"
        ? tr("사이드바 닫기", "Close sidebar")
        : mode === "rail"
          ? tr("사이드바 펼치기", "Expand sidebar")
          : "";
  const toggleBtn =
    mode === "panel"
      ? ""
      : `<button type="button" class="wb-side-toggle" data-sidebar-toggle aria-controls="wb-sidebar"
          aria-expanded="${mode !== "rail"}" aria-label="${toggleLabel}" aria-keyshortcuts="[" data-tip="${toggleLabel} ([)">
          ${mode === "rail" ? icons.sidebarExpand() : icons.sidebarCollapse()}
        </button>`;


  return `
    <aside id="wb-sidebar" class="wb-sidebar">
      <div class="wb-brand">
        <img src="${logoMarkUrl}" alt="" width="22" height="22" class="brand-logo" aria-hidden="true" />
        <span class="brand-title">Fit&amp;Meal Workbench</span>
        ${toggleBtn}
      </div>
      <nav class="wb-nav" aria-label="${tr("워크벤치 메뉴", "Workbench menu")}">
        <ul class="nav-list">
          <li>
            <button type="button" class="nav-item" data-nav="overview" ${currentAttr("overview")} ${tip(tr("개요", "Overview"), "overview")}>
              ${icons.layoutGrid()}<span class="nav-label">${tr("개요", "Overview")}</span>
            </button>
          </li>
          <li>
            <button type="button" class="nav-item" data-nav="review" ${currentAttr("review")} ${tip(tr("이달의 약속", "Commitments"), "review")}>
              ${icons.calendarCheck()}<span class="nav-label">${tr("이달의 약속", "Commitments")}</span>
            </button>
          </li>
          <li>
            <button type="button" class="nav-item" data-nav="analyze" ${currentAttr("analyze")} ${tip(tr("에이전트 분석", "Agent analysis"), "analyze")}>
              ${icons.chat()}<span class="nav-label">${tr("에이전트 분석", "Agent analysis")}</span>
            </button>
          </li>
          <li>
            <button type="button" class="nav-item" data-nav="insights" ${currentAttr("insights")}
              ${tip(
                tr(
                  `인사이트 &amp; 질문${insightsCount > 0 ? ` · ${insightsCount}건` : ""}${unseenCount > 0 ? ` · 새 ${unseenCount}건` : ""}${waiting ? " · 답변 대기 중" : ""}`,
                  `Insights &amp; questions${insightsCount > 0 ? ` · ${insightsCount}` : ""}${unseenCount > 0 ? ` · ${unseenCount} new` : ""}${waiting ? " · waiting for an answer" : ""}`,
                ),
              )}
              ${unseenCount > 0 ? "data-new" : ""} ${uiState.pulseInsightBadge ? "data-pulse" : ""}
              aria-label="${tr(
                `인사이트 &amp; 질문${insightsCount > 0 ? `, 저장된 결과 ${insightsCount}건` : ""}${unseenCount > 0 ? `, 새 결과 ${unseenCount}건` : ""}${waiting ? ", 에이전트 답변 대기 중" : ""}`,
                `Insights &amp; questions${insightsCount > 0 ? `, ${insightsCount} saved` : ""}${unseenCount > 0 ? `, ${unseenCount} new` : ""}${waiting ? ", waiting for the agent" : ""}`,
              )}">
              ${icons.lightbulb()}<span class="nav-label">${tr("인사이트 &amp; 질문", "Insights &amp; questions")}</span>
              ${waiting ? `<span class="nav-wait" aria-hidden="true"></span>` : ""}
              ${insightsCount > 0 ? `<span class="nav-badge num" aria-hidden="true">${insightsCount}</span>` : ""}
            </button>
          </li>
        </ul>
      </nav>
      <div class="wb-side-foot">
        <button type="button" class="nav-item" data-nav="profile" ${currentAttr("profile")} ${tip(tr("프로필", "Profile"))}>
          ${icons.user()}<span class="nav-label">${tr("프로필", "Profile")}</span>
        </button>
        <button type="button" class="nav-item" popovertarget="pop-settings" data-popover-trigger="settings" ${popoverOpenAttr("settings")} ${tip(tr("설정", "Settings"))}>
          ${icons.settings()}<span class="nav-label">${tr("설정", "Settings")}</span>
        </button>
      </div>
    </aside>
  `;
}

function renderEmptyHero(): string {
  const payload = uiState.payload;
  const localCsvName = payload?.presets?.localCsvName;
  const model = BRIEFING_MODEL_OPTIONS.find((o) => o.id === uiState.briefingModel)?.label() ?? "";
  const effort = BRIEFING_EFFORT_OPTIONS.find((o) => o.id === uiState.briefingEffort)?.label() ?? "";
  const aiSummary = uiState.briefingModel === "off" ? tr("사용 안 함 (로컬 규칙 요약)", "Off (local rule-based summary)") : `${model} · ${effort}`;

  return `
    <section class="dropzone dropzone-hero" aria-labelledby="dz-title">
      <img src="${logoMarkUrl}" alt="" width="44" height="44" class="empty-logo" aria-hidden="true" />
      <h2 id="dz-title" class="dropzone-title">${tr("Fit&amp;Meal 월간 CSV를 끌어다 놓으세요", "Drop your Fit&amp;Meal monthly CSV here")}</h2>
      <p class="dropzone-sub">${tr(
        "앱에서 내보낸 CSV를 이 화면 아무 곳에나 놓거나 파일을 선택하세요. 로컬에서 바로 파싱되어 종합 · 운동 · 식단 분석이 즉시 표시됩니다.",
        "Drop the CSV exported from the app anywhere on this screen, or choose the file. It's parsed locally, and the overview, workout and diet analysis show up right away.",
      )}</p>
      <div class="drop-actions">
        ${renderCsvPickButton(tr("파일 선택 (.csv)", "Choose file (.csv)"))}
        ${
          localCsvName
            ? `<button type="button" class="btn btn-sm" data-preset="local_latest">${tr(`${esc(localCsvName)} 불러오기`, `Load ${esc(localCsvName)}`)}</button>`
            : ""
        }
      </div>
      ${
        canMessage
          ? `<p class="dropzone-ai">${tr("AI 차트 멘트", "AI chart notes")}: <strong>${esc(aiSummary)}</strong>
              <button type="button" class="link-btn" popovertarget="pop-settings" data-popover-trigger="settings"
                data-popover-anchor="hero" ${popoverOpenAttr("settings", "hero")} aria-label="${tr("AI 차트 멘트 설정 변경", "Change AI chart note settings")}">${tr("변경", "Change")}</button></p>`
          : ""
      }
    </section>
  `;
}

function renderDayInspector(analysis: Record<string, any>, selectedDate: string | null): string {
  const timeline = (analysis.timeline ?? []) as TimelineEntry[];
  if (timeline.length === 0) return "";

  if (!selectedDate) {
    const notable: Array<{ date: string; label: string }> = [];
    const seen = new Set<string>();
    const addNotable = (date: string | undefined, label: string) => {
      if (date && !seen.has(date)) {
        seen.add(date);
        notable.push({ date, label });
      }
    };

    const tiredSession = ((analysis.workout?.sessions_detail ?? []) as SessionDetail[]).find(
      (s) => s.condition === "tired",
    );
    addNotable(tiredSession?.date, tr(`지침 세션 (${tiredSession?.date.slice(5)})`, `Tired session (${tiredSession?.date.slice(5)})`));

    const symptomEntry = timeline.find((t) => (t.feedback_flags ?? []).length > 0);
    addNotable(symptomEntry?.date, tr(`증상 피드백 (${symptomEntry?.date.slice(5)})`, `Symptom note (${symptomEntry?.date.slice(5)})`));

    if (analysis.weight?.max_date) {
      addNotable(analysis.weight.max_date, tr(`최고 체중 (${analysis.weight.max_date.slice(5)})`, `Highest weight (${analysis.weight.max_date.slice(5)})`));
    }
    if (analysis.weight?.min_date) {
      addNotable(analysis.weight.min_date, tr(`최저 체중 (${analysis.weight.min_date.slice(5)})`, `Lowest weight (${analysis.weight.min_date.slice(5)})`));
    }

    const chips = notable
      .slice(0, 4)
      .map(
        (n) =>
          `<button type="button" class="chip-toggle" data-select-date="${esc(n.date)}">${esc(n.label)}</button>`,
      )
      .join("");

    return `
      <div class="inspector-hint-bar">
        <span class="muted">${tr(
          "타임라인 날짜나 운동 버블을 클릭하면 해당일의 운동·식단·D-1/D-2 맥락을 비교할 수 있습니다.",
          "Click a date on the timeline or a workout bubble to compare that day's workout, meals and D-1/D-2 context.",
        )}</span>
        ${chips ? `<div class="inspector-quick-chips">${chips}</div>` : ""}
      </div>
    `;
  }

  const idx = timeline.findIndex((t) => t.date === selectedDate);
  const entry = idx >= 0 ? timeline[idx] : null;
  if (!entry) return "";

  const prevDate = idx > 0 ? timeline[idx - 1].date : null;
  const nextDate = idx >= 0 && idx < timeline.length - 1 ? timeline[idx + 1].date : null;

  const d1Entry = timeline.find((t) => t.date === addDaysIso(selectedDate, -1));
  const d2Entry = timeline.find((t) => t.date === addDaysIso(selectedDate, -2));

  const mealEvents = ((analysis.meal?.meal_events ?? []) as MealEvent[]).filter((m) => m.date === selectedDate);
  const sessions = ((analysis.workout?.sessions_detail ?? []) as SessionDetail[]).filter((s) => s.date === selectedDate);

  const wText = entry.weight
    ? tr(
        `${entry.weight.weight_kg}kg (7일평균 ${entry.weight.ma7_kg}kg${entry.weight.delta_kg != null ? `, 전일대비 ${fmtSigned(entry.weight.delta_kg, 1, "kg")}` : ""})`,
        `${entry.weight.weight_kg} kg (7-day avg ${entry.weight.ma7_kg} kg${entry.weight.delta_kg != null ? `, ${fmtSigned(entry.weight.delta_kg, 1, " kg")} vs. the day before` : ""})`,
      )
    : tr("체중 미측정", "Not weighed");

  const woHtml =
    sessions.length > 0
      ? sessions
          .map(
            (s) => `
          <div class="inspector-subcard">
            <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <strong>${esc(s.body_parts.map((bp) => codeLabel("body_part", bp)).join(" · "))}</strong>
              <span class="mini-pill ${s.condition === "tired" ? "is-warn" : s.condition === "refreshed" ? "is-good" : ""}">${esc(codeLabel("condition", s.condition))}</span>
            </div>
            <div class="muted num" style="margin-top:4px;">
              ${tr(
                `${s.total_sets}세트 · ${fmtInt(s.total_volume_kg)}kg${s.duration_min ? ` · ${s.duration_min}분` : ""}${s.avg_rest_sec != null ? ` · 휴식 ${s.avg_rest_sec}초` : ""}`,
                `${s.total_sets} sets · ${fmtInt(s.total_volume_kg)} kg${s.duration_min ? ` · ${s.duration_min} min` : ""}${s.avg_rest_sec != null ? ` · rest ${s.avg_rest_sec} s` : ""}`,
              )}
            </div>
          </div>
        `,
          )
          .join("")
      : `<p class="empty-inline">${tr("운동 휴식일", "Rest day")}</p>`;

  const mealsHtml =
    mealEvents.length > 0
      ? `<ul class="inspector-meal-list">${mealEvents
          .map((m) => {
            const tags = m.trigger_tags.map((t) => TRIGGER_LABELS[t] ?? t).join(", ");
            return `
              <li>
                <div class="inspector-meal-head">
                  <span class="num"><strong>${esc(m.time || "-")}</strong> · ${esc(codeLabel("meal_type", m.meal_type))}</span>
                  <span class="num ${m.score != null && m.score < 2.6 ? "text-warn" : ""}">${fmtNum(m.score, 2)}${tr("점", " pts")}</span>
                </div>
                <div class="muted">${esc(m.food)}</div>
                ${tags ? `<div class="inspector-tags">${esc(tags)}</div>` : ""}
              </li>
            `;
          })
          .join("")}</ul>`
      : `<p class="empty-inline">${tr("기록된 식단이 없습니다.", "No meals recorded.")}</p>`;

  const renderLagPill = (label: string, item: TimelineEntry | undefined) => {
    if (!item?.meal || item.meal.meal_count === 0) {
      return `<div class="lag-ctx-card"><strong class="num">${label}</strong><span class="muted">${tr("식단 미기록", "No meals recorded")}</span></div>`;
    }
    const tags = item.meal.trigger_tags.map((t) => TRIGGER_LABELS[t] ?? t);
    if (item.meal.had_late_night) tags.unshift(codeLabel("meal_type", "late_night"));
    return `
      <div class="lag-ctx-card">
        <div style="display:flex;justify-content:space-between;gap:6px;">
          <strong class="num">${label} (${esc(item.date.slice(5))})</strong>
          <span class="num muted">${fmtNum(item.meal.avg_score, 2)}${tr("점", " pts")}</span>
        </div>
        <div class="muted" style="font-size:0.77rem;">${tags.length ? esc(tags.join(", ")) : tr("특이 트리거 없음", "No notable triggers")}</div>
      </div>
    `;
  };

  const actSteps = entry.activity?.steps ?? entry.steps?.count;
  const actKcal = entry.activity?.active_kcal;
  const slp = entry.sleep;
  const lifeLines: string[] = [];
  if (actSteps != null) {
    lifeLines.push(
      tr(
        `일일활동 ${fmtInt(actSteps)}보${actKcal != null ? ` · ${fmtInt(actKcal)}kcal` : ""}`,
        `Activity ${fmtInt(actSteps)} steps${actKcal != null ? ` · ${fmtInt(actKcal)} kcal` : ""}`,
      ),
    );
  }
  if (slp?.hours != null) {
    lifeLines.push(
      tr(
        `수면 ${fmtNum(slp.hours, 1)}시간${slp.deep_min != null && slp.rem_min != null ? ` (깊은 ${slp.deep_min}분 · 렘 ${slp.rem_min}분)` : ""}`,
        `Sleep ${fmtNum(slp.hours, 1)} h${slp.deep_min != null && slp.rem_min != null ? ` (deep ${slp.deep_min} min · REM ${slp.rem_min} min)` : ""}`,
      ),
    );
  }

  const ctxId = `day-${selectedDate}`;
  const attached = uiState.attachedContextId === ctxId;
  const daySnippet = [
    tr(`[${selectedDate} 일간 교차 브리핑]`, `[${selectedDate} daily cross-check]`),
    `- ${tr("체중", "Weight")}: ${wText}`,
    lifeLines.length ? `- ${tr("활동·수면", "Activity & sleep")}: ${lifeLines.join(" | ")}` : "",
    `- ${tr("운동", "Workout")}: ${
      sessions.length
        ? sessions
            .map(
              (s) =>
                `${s.body_parts.map((bp) => codeLabel("body_part", bp)).join("+")} ${s.total_sets}${tr("세트", " sets")} ${fmtInt(s.total_volume_kg)}kg (${codeLabel("condition", s.condition)})`,
            )
            .join(" / ")
        : tr("휴식", "Rest")
    }`,
    `- ${tr(`당일 식단(${mealEvents.length}끼)`, `Meals that day (${mealEvents.length})`)}: ${
      mealEvents.map((m) => `${m.time} ${codeLabel("meal_type", m.meal_type)}(${fmtNum(m.score, 1)}): ${m.food}`).join(" | ") || tr("없음", "none")
    }`,
    ...([["D-1", d1Entry], ["D-2", d2Entry]] as const).map(
      ([lag, e]) =>
        `- ${lag} ${tr("식단", "meals")}: ${
          e?.meal?.meal_count
            ? `${fmtNum(e.meal.avg_score, 2)}${tr("점", " pts")}, ${tr("태그", "tags")}[${e.meal.trigger_tags.join(", ") || tr("없음", "none")}]${e.meal.had_late_night ? ` + ${codeLabel("meal_type", "late_night")}` : ""}`
            : tr("미기록", "not recorded")
        }`,
    ),
    entry.feedback ? `- ${tr("피드백", "Note")}: ${entry.feedback}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return `
    <div class="day-inspector" role="region" aria-label="${esc(selectedDate)} ${tr("상세 브리핑", "day detail")}">
      <div class="day-inspector-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" data-inspector-step="${esc(prevDate ?? "")}" ${!prevDate ? "disabled" : ""} aria-label="${tr("이전 날짜", "Previous day")}">◀</button>
          <strong class="num" style="font-size:0.98rem;">${esc(selectedDate)} ${tr("상세 브리핑", "day detail")}</strong>
          <button type="button" class="btn btn-sm" data-inspector-step="${esc(nextDate ?? "")}" ${!nextDate ? "disabled" : ""} aria-label="${tr("다음 날짜", "Next day")}">▶</button>
          ${(entry.feedback_flags ?? []).map((f) => `<span class="mini-pill is-warn">${esc(FLAG_LABELS[f] ?? f)}</span>`).join("")}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          ${
            canUpdateContext
              ? `<button type="button" class="btn btn-sm ${attached ? "btn-attached" : ""}" data-attach-ctx="${esc(ctxId)}" data-snippet="${esc(daySnippet)}">
                  ${icons.paperclip()}<span>${attached ? tr("채팅에 첨부됨", "Attached to chat") : tr("D-2~D-Day 채팅 첨부", "Attach D-2 to D-day to chat")}</span>
                </button>`
              : ""
          }
          <button type="button" id="close-inspector-btn" class="btn btn-sm btn-ghost" aria-label="${tr("상세 패널 닫기", "Close day detail")}">${icons.close()}</button>
        </div>
      </div>

      <div class="day-inspector-grid">
        <div class="inspector-col">
          <div class="inspector-col-title">${tr("체중 · 활동 &amp; 운동 세션", "Weight · activity &amp; workout sessions")}</div>
          <div class="inspector-weight-line num">${esc(wText)}</div>
          ${lifeLines.length ? `<div class="inspector-life-line num muted">${esc(lifeLines.join(" · "))}</div>` : ""}
          ${woHtml}
          ${
            entry.feedback
              ? `<div class="inspector-feedback"><div class="inspector-col-title" style="margin-top:10px;">${tr("일일 피드백", "Daily note")}</div><p class="timeline-text">${esc(entry.feedback)}</p></div>`
              : ""
          }
        </div>
        <div class="inspector-col">
          <div class="inspector-col-title">${tr(`당일 식단 (${mealEvents.length}끼)`, `Meals that day (${mealEvents.length})`)}</div>
          ${mealsHtml}
        </div>
        <div class="inspector-col">
          <div class="inspector-col-title">${tr("지연 반응 맥락 (D-1 / D-2)", "Delayed-reaction context (D-1 / D-2)")}</div>
          <div class="lag-ctx-stack">
            ${renderLagPill("D-1", d1Entry)}
            ${renderLagPill("D-2", d2Entry)}
          </div>
        </div>
      </div>
    </div>
  `;
}


function renderHygieneBanner(
  warnings: Array<Record<string, any>>,
  label = tr("데이터 품질 진단", "Data quality check"),
): string {
  if (!warnings || warnings.length === 0) return "";
  return `
    <div class="section-box col-12 hygiene-banner">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span class="hygiene-title">
          ${icons.alert()} ${esc(label)} ${tr(`${warnings.length}건 (자동 정제 반영됨)`, `${warnings.length} (already cleaned up)`)}
        </span>
        <button type="button" id="toggle-hygiene-btn" class="btn btn-sm btn-ghost">${uiState.hygieneExpanded ? tr("접기", "Hide") : tr("자세히", "Details")}</button>
      </div>
      ${
        uiState.hygieneExpanded
          ? `<ul class="highlight-list" style="margin-top:8px;">${warnings
              .map((w) => `<li><strong>${esc(w.date || tr("전체", "All"))}</strong>: ${esc(w.detail)}</li>`)
              .join("")}</ul>`
          : ""
      }
    </div>
  `;
}

function renderDomainCoverage(analysis: Record<string, any>): string {
  const domains = analysis.available_domains ?? {
    workout: (analysis.workout?.total_clean_sessions ?? 0) > 0,
    meal: (analysis.meal?.overall?.meal_count ?? 0) > 0,
    weight: (analysis.weight?.count ?? 0) > 0,
    feedback: ((analysis.timeline ?? []) as TimelineEntry[]).some((t) => Boolean(t.feedback)),
    activity: ((analysis.activity?.count ?? analysis.steps?.count ?? 0) as number) > 0,
    sleep: (analysis.sleep?.count ?? 0) > 0,
  };

  const items: Array<{ key: string; label: string; active: boolean; futureHint?: string }> = [
    { key: "weight", label: tr("체중", "Weight"), active: Boolean(domains.weight) },
    { key: "workout", label: tr("운동", "Workout"), active: Boolean(domains.workout) },
    { key: "meal", label: tr("식단", "Diet"), active: Boolean(domains.meal) },
    { key: "feedback", label: tr("일일피드백", "Daily notes"), active: Boolean(domains.feedback) },
    {
      key: "activity",
      label: tr("일일활동", "Activity"),
      active: Boolean(domains.activity ?? domains.steps),
      futureHint: tr("CSV 포함 시 자동 연동", "added automatically when the CSV has it"),
    },
    // Sleep is shown only as a brief number when the CSV has it; no "기록하세요" nudge (exercise + diet focus).
    ...(domains.sleep ? [{ key: "sleep", label: tr("수면", "Sleep"), active: true }] : []),
  ];

  const pillsHtml = items
    .map((item) => {
      if (item.active) {
        return `<span class="domain-pill is-active">${icons.check()}<span>${esc(item.label)}</span></span>`;
      }
      if (item.futureHint) {
        return `<span class="domain-pill is-future" title="${esc(item.futureHint)}"><span>○ ${esc(item.label)} (${esc(item.futureHint)})</span></span>`;
      }
      return `<span class="domain-pill is-future"><span>○ ${tr(`${esc(item.label)} 없음`, `No ${esc(item.label).toLowerCase()}`)}</span></span>`;
    })
    .join("");

  return `
    <div class="domain-coverage-bar" aria-label="${tr("분석에 포함된 데이터 항목", "Data included in the analysis")}">
      <span class="domain-coverage-label">${tr("반영 데이터", "Data used")}</span>
      <div class="domain-pill-group">${pillsHtml}</div>
    </div>
  `;
}

/** The briefing of the active dataset, or null. */
function activeBriefing(): DatasetBriefing | null {
  const briefing = uiState.payload?.briefing;
  return briefing && briefing.datasetId === uiState.payload?.activeDataset?.id ? briefing : null;
}

function explainFields(r: { explain: Explain | null; isAi: boolean }): { explain: Explain | null; explainIsAi: boolean } {
  return { explain: r.explain, explainIsAi: r.isAi };
}

/** AI explanation for a 자세히 section when the briefing has all three parts; otherwise the rule one. */
function resolveExplain(
  view: OverviewView,
  key: string,
  rule: Explain | null,
): { explain: Explain | null; isAi: boolean } {
  const ai = activeBriefing()?.views?.[view]?.explain?.[key];
  if (ai && [ai.what, ai.why, ai.next].every((t) => typeof t === "string" && t.trim())) {
    return { explain: { what: ai.what!.trim(), why: ai.why!.trim(), next: ai.next!.trim() }, isAi: true };
  }
  return { explain: rule, isAi: false };
}

function resolveViewStory(
  view: Exclude<OverviewView, "review">,
  fallback: ViewStoryBundle,
): { story: ViewStoryBundle; isAi: boolean } {
  const activeId = uiState.payload?.activeDataset?.id;
  const briefing = uiState.payload?.briefing;
  const aiView = briefing && briefing.datasetId === activeId ? briefing.views?.[view] : undefined;
  if (!aiView) {
    return { story: fallback, isAi: false };
  }
  return {
    isAi: true,
    story: {
      verdictTone: aiView.verdictTone ?? fallback.verdictTone,
      verdictHeadline: aiView.verdictHeadline || fallback.verdictHeadline,
      verdictSubline: aiView.verdictSubline || fallback.verdictSubline,
      pillars: {
        strength: aiView.pillars?.strength || fallback.pillars.strength,
        bottleneck: aiView.pillars?.bottleneck || fallback.pillars.bottleneck,
        nextFocus: aiView.pillars?.nextFocus || fallback.pillars.nextFocus,
      },
      takeaways: {
        ...fallback.takeaways,
        ...(aiView.takeaways ?? {}),
      },
      conclusions:
        Array.isArray(aiView.conclusions) && aiView.conclusions.length > 0
          ? aiView.conclusions
          : fallback.conclusions,
    },
  };
}

/* ─── 자세히 보기 (docs/workbench.html#detail) ─────────
   Sections stay open, in the order of the 한눈에 cards; each ends with a 3-part explanation
   (detailView.ts). The view's coach conclusions are one section at the end. */

function renderComprehensiveView(analysis: Record<string, any>): string {
  const hygiene = analysis.data_hygiene ?? { warning_count: 0, warnings: [] };
  const timeline = (analysis.timeline ?? []) as TimelineEntry[];
  const allFeedbacks = timeline.filter((t) => Boolean(t.feedback));
  const profile = uiState.payload?.profile as Record<string, any> | undefined;
  const { story, isAi } = resolveViewStory("comprehensive", buildComprehensiveStory(analysis));

  const hasStepsTrack = timeline.some((t) => (t.activity?.steps ?? t.steps?.count) != null);
  const tlLegend = `
    <span class="chart-legend" aria-hidden="true">
      <span class="legend-item"><span class="legend-swatch is-ma"></span>${tr("7일 평균", "7-day avg")}</span>
      <span class="legend-item"><span class="legend-swatch is-raw"></span>${tr("일일 체중", "Daily weight")}</span>
      <span class="legend-item"><span class="legend-dot is-ok"></span>${codeLabel("condition", "refreshed")}</span>
      <span class="legend-item"><span class="legend-tri is-tired"></span>${codeLabel("condition", "tired")}</span>
      <span class="legend-item"><span class="legend-dia is-ln"></span>${codeLabel("meal_type", "late_night")}</span>
      ${hasStepsTrack ? `<span class="legend-item"><span class="legend-swatch is-steps"></span>${tr("일일활동(보)", "Activity (steps)")}</span>` : ""}
    </span>
  `;

  const timelineHtml = renderDetailSection({
    id: "comp-step-1",
    kicker: tr("체중 · 1", "Weight · 1"),
    question: tr("한 달 동안 체중 · 운동 · 식단은 어떻게 함께 움직였나?", "How did weight, workouts and meals move together this month?"),
    controlsHtml: tlLegend,
    bodyHtml: `${renderMasterTimeline(timeline, uiState.selectedDate)}${renderDayInspector(analysis, uiState.selectedDate)}`,
    ...explainFields(resolveExplain("comprehensive", "timeline", explainTimeline(analysis, profile))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>굵은 선(7일 평균)</strong>은 하루 수분 변동을 걸러낸 체중 흐름이고, 점선은 매일의 측정값입니다.</li>
        <li><strong>운동량 막대 위 기호</strong>: 초록 원은 '개운함', 주황 삼각형은 '지침'으로 끝난 날입니다.</li>
        <li><strong>날짜를 누르면</strong> 그날과 전날 · 이틀 전 식단, 야식 여부가 아래에 펼쳐집니다.</li>`,
          `<li>The <strong>thick line (7-day average)</strong> is your weight trend with day-to-day water swings smoothed out; the dotted line is each day's reading.</li>
        <li><strong>Marks above the volume bars</strong>: a green circle is a day that ended 'refreshed', an orange triangle one that ended 'tired'.</li>
        <li><strong>Click a date</strong> to open that day's meals, the two days before, and whether there was a late-night snack.</li>`,
        )}
      </ul>
    `,
  });

  const impactHtml = renderDetailSection({
    id: "comp-step-2",
    kicker: tr("체중 · 2", "Weight · 2"),
    question: tr("어떤 습관이 다음 날 체중을 흔들었나?", "Which habits moved the next day's weight?"),
    bodyHtml: renderCorrelationsBoard(analysis.correlations, "impact"),
    ...explainFields(resolveExplain("comprehensive", "weightImpact", explainWeightImpact(analysis.correlations))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>0.00kg 기준선</strong>에서 오른쪽(주황)은 다음 날 체중이 늘었고, 왼쪽은 줄었다는 뜻입니다.</li>
        <li>야식 · 짠 음식 다음 날의 증가는 대개 체지방보다 <strong>수분 · 글리코겐</strong> 영향이라, 며칠 뒤 돌아오는지 함께 보세요.</li>`,
          `<li>From the <strong>0.00 kg line</strong>, bars to the right (orange) mean the next day's weight went up, to the left that it went down.</li>
        <li>A rise after late-night snacks or salty food is usually <strong>water and glycogen</strong>, not fat, so check whether it comes back down a few days later.</li>`,
        )}
      </ul>
    `,
  });

  // Skin / condition: only when there are daily notes or one-line metrics.
  let conditionHtml = "";
  const hasDailyMetrics = Boolean(analysis.daily_metrics?.days_with_any);
  if (allFeedbacks.length || hasDailyMetrics) {
    const fbFilters: Array<{ id: FeedbackFilter; label: string }> = [
      { id: "all", label: `${tr("전체", "All")} (${allFeedbacks.length})` },
      { id: "sleep_fatigue", label: tr("피로", "Fatigue") },
      { id: "immune_illness", label: tr("면역·감기", "Immune & colds") },
      { id: "stress", label: tr("스트레스", "Stress") },
      { id: "skin_atopic", label: tr("피부·습진", "Skin & eczema") },
    ];
    const filtered =
      uiState.feedbackFilter === "all"
        ? allFeedbacks
        : allFeedbacks.filter((f) => (f.feedback_flags ?? []).includes(uiState.feedbackFilter));
    const fbControls = `
      <div class="sub-segment" role="group" aria-label="${tr("피드백 유형 필터", "Filter notes by type")}">
        ${fbFilters
          .map(
            (f) =>
              `<button type="button" class="sub-seg-btn" data-fb-filter="${f.id}" aria-pressed="${uiState.feedbackFilter === f.id}">${esc(f.label)}</button>`,
          )
          .join("")}
      </div>
    `;
    const listHtml =
      filtered.length > 0
        ? filtered
            .map((item) => {
              const tags = (item.meal?.trigger_tags ?? []).map((t) => TRIGGER_LABELS[t] ?? t).join(", ");
              const snippet = tr(
                `[${item.date} 일일피드백]\n체중: ${item.weight?.weight_kg ?? "-"}kg | 식단태그: ${tags || "없음"}\n내용: ${item.feedback}`,
                `[${item.date} daily note]\nWeight: ${item.weight?.weight_kg ?? "-"} kg | meal tags: ${tags || "none"}\nNote: ${item.feedback}`,
              );
              const ctxId = `fb-${item.date}`;
              const attached = uiState.attachedContextId === ctxId;
              const flags = (item.feedback_flags ?? [])
                .map((f) => `<span class="mini-pill is-warn">${esc(FLAG_LABELS[f] ?? f)}</span>`)
                .join("");
              return `
                <div class="timeline-item ${uiState.selectedDate === item.date ? "is-active-day" : ""}">
                  <div class="timeline-head">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <strong class="num">${esc(item.date)}</strong>
                      ${flags}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="muted num">${item.weight ? `${item.weight.weight_kg}kg` : "-"}</span>
                      <button type="button" class="btn btn-sm btn-ghost" data-select-date="${esc(item.date)}">${tr("전후 식단 비교", "Compare meals around it")}</button>
                      ${
                        canUpdateContext
                          ? `<button type="button" class="btn btn-sm ${attached ? "btn-attached" : "btn-ghost"}" data-attach-ctx="${esc(ctxId)}" data-snippet="${esc(snippet)}">
                              ${icons.paperclip()}<span>${attached ? tr("첨부됨", "Attached") : tr("첨부", "Attach")}</span>
                            </button>`
                          : ""
                      }
                    </div>
                  </div>
                  <p class="timeline-text">${esc(item.feedback)}</p>
                </div>
              `;
            })
            .join("")
        : `<p class="empty-inline">${tr("선택한 조건에 해당하는 일일 피드백이 없습니다.", "No daily notes match this filter.")}</p>`;
    conditionHtml = renderDetailSection({
      id: "comp-step-3",
      kicker: tr("체중 · 3", "Weight · 3"),
      question: tr("컨디션 메모와, 증상 1~2일 전에 자주 겹친 음식은?", "Condition notes, and which foods often came 1–2 days before symptoms?"),
      controlsHtml: fbControls,
      bodyHtml: `
        ${renderCorrelationsBoard(analysis.correlations, "triggers")}
        ${dailyMetricTrendHtml(analysis.daily_metrics)}
        <div class="timeline-list">${listHtml}</div>`,
      ...explainFields(resolveExplain("comprehensive", "condition", explainCondition(analysis))),
      guideHtml: `
        <ul>
          ${tr(
            `<li><strong>주황 막대</strong>는 증상이 있던 날 1~2일 전에 그 음식을 먹은 비율, <strong>회색 막대</strong>는 평소 비율입니다.</li>
          <li>의학적 진단이 아니라 내 기록에서 보이는 단서입니다. 증상이 심하거나 오래가면 전문의와 상담하세요.</li>`,
            `<li><strong>Orange bars</strong> show how often you ate that food 1–2 days before a symptom day; <strong>gray bars</strong> show how often you eat it otherwise.</li>
          <li>These are clues from your own records, not a medical diagnosis. If symptoms are severe or last, see a doctor.</li>`,
          )}
        </ul>
      `,
    });
  }

  const dataHtml = `
    <section id="comp-data" class="section-box col-12 dt-section" aria-labelledby="comp-data-q">
      <div class="section-head">
        <div class="step-head-main">
          <div class="step-kicker">${tr("체중", "Weight")} · ${conditionHtml ? 4 : 3}</div>
          <h2 class="step-question" id="comp-data-q" tabindex="-1">${tr("어떤 데이터로 분석했고, 확인할 점은?", "What data went into this, and is there anything to check?")}</h2>
        </div>
      </div>
      ${renderDomainCoverage(analysis)}
      ${(hygiene.warnings ?? []).length ? renderHygieneBanner(hygiene.warnings ?? []) : `<p class="muted" style="margin:8px 0 0">${tr("확인이 필요한 데이터는 없어요.", "Nothing in the data needs checking.")}</p>`}
    </section>`;

  return `
    <div class="cockpit-grid">
      ${timelineHtml}
      ${impactHtml}
      ${conditionHtml}
      ${dataHtml}
      ${renderCoachConclusions({
        id: "comp-step-4",
        kicker: tr("체중 · 정리", "Weight · summary"),
        conclusions: story.conclusions,
        persona: "overview",
        ctaLabel: tr("종합 매니저에게 맞춤 조율 받기", "Get a tailored plan from the overall coach"),
        isAi,
      })}
    </div>
  `;
}

function renderWorkoutView(analysis: Record<string, any>): string {
  const wo = analysis.workout ?? {};
  const profile = uiState.payload?.profile as Record<string, any> | undefined;
  const { story, isAi } = resolveViewStory("workout", buildWorkoutStory(analysis));
  const range = detailPeriodRange(uiState.payload?.activeDataset?.period, (analysis.timeline ?? []) as Record<string, any>[]);
  const weeks = range
    ? weeklySessionCounts(
        ((wo.sessions_detail ?? []) as Array<Record<string, any>>).map((s) => String(s.date ?? "")).filter(Boolean),
        range,
      )
    : [];
  const target = typeof profile?.training?.days_per_week === "number" ? (profile.training.days_per_week as number) : null;

  const frequencyHtml = renderDetailSection({
    id: "wo-step-1",
    kicker: tr("운동 · 1", "Workout · 1"),
    question: tr("일주일에 몇 번 했고, 목표를 채웠나?", "How many times a week, and did you hit your target?"),
    controlsHtml: target ? "" : `<span class="stat-goal">${goalPrompt("training", tr("주당 목표 횟수 입력", "Set a weekly target"))}</span>`,
    bodyHtml: renderWeeklySessionsChart(weeks, target),
    ...explainFields(resolveExplain("workout", "frequency", explainWorkoutFrequency(wo, profile, weeks))),
  });

  const splitControls = `
    <div class="sub-segment" role="group" aria-label="${tr("분할 매트릭스 지표", "Split matrix measure")}">
      <button type="button" class="sub-seg-btn" data-split-metric="sets" aria-pressed="${uiState.splitMetric === "sets"}">${tr("세트 수", "Sets")}</button>
      <button type="button" class="sub-seg-btn" data-split-metric="volume" aria-pressed="${uiState.splitMetric === "volume"}">${tr("볼륨(kg)", "Volume (kg)")}</button>
    </div>
  `;
  const balanceHtml = renderDetailSection({
    id: "wo-step-2",
    kicker: tr("운동 · 2", "Workout · 2"),
    question: tr("어느 부위를 얼마나 했고, 빠진 부위는 없나?", "How much did each body part get, and was any skipped?"),
    controlsHtml: splitControls,
    bodyHtml: renderWeeklySplitChart(wo, uiState.splitMetric, focusBodyParts(uiState.payload?.profile)),
    ...explainFields(resolveExplain("workout", "balance", explainBodyBalance(wo, profile))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>'—' 칸</strong>은 그 주에 해당 부위를 한 세트도 하지 않은 공백 주입니다.</li>
        <li><strong>세트 % vs 볼륨 %</strong>: 하체처럼 무거운 부위는 볼륨 비중이 높게, 팔 · 어깨 같은 고립 부위는 낮게 나옵니다.</li>`,
          `<li>A <strong>'—' cell</strong> is a week with not a single set for that body part.</li>
        <li><strong>Set % vs volume %</strong>: heavy parts like legs show a high volume share; isolation work like arms and shoulders shows a low one.</li>`,
        )}
      </ul>
    `,
  });

  const growthHtml = renderDetailSection({
    id: "wo-step-3",
    kicker: tr("운동 · 3", "Workout · 3"),
    question: tr("주요 종목의 무게가 실제로 늘고 있나?", "Are your main lifts actually getting heavier?"),
    controlsHtml: `<span class="muted num">${tr(`상위 ${Object.keys(wo.exercise_series ?? {}).length}종목`, `Top ${Object.keys(wo.exercise_series ?? {}).length} exercises`)}</span>`,
    bodyHtml: renderExerciseExplorer(wo, uiState.exerciseBodyFilter, uiState.selectedExercise, canUpdateContext, uiState.attachedContextId),
    ...explainFields(resolveExplain("workout", "growth", explainExerciseGrowth(wo))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>추정 최대 무게(1RM)</strong>는 직접 재지 않아도 기록된 무게와 횟수로 근력 수준을 환산한 값입니다.</li>
        <li>선이 오른쪽 위로 올라가면 무게나 횟수가 점점 늘고 있다는 뜻입니다.</li>`,
          `<li><strong>Estimated one-rep max (1RM)</strong> converts the weights and reps you logged into a strength level, without testing a max.</li>
        <li>A line rising to the right means the weight or reps are going up over time.</li>`,
        )}
      </ul>
    `,
  });

  const fatigueHtml = renderDetailSection({
    id: "wo-step-4",
    kicker: tr("운동 · 4", "Workout · 4"),
    question: tr("어느 정도 운동량과 휴식에서 '지침'이 왔나?", "At what volume and rest did 'tired' sessions happen?"),
    controlsHtml: `<span class="muted num">${tr(`평균 운동시간 ${wo.avg_valid_duration_min ?? "-"}분`, `Avg session ${wo.avg_valid_duration_min ?? "-"} min`)}</span>`,
    bodyHtml: renderFatigueRestChart(wo),
    ...explainFields(resolveExplain("workout", "fatigue", explainFatigue(wo))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>오른쪽 위 주황 구역</strong>은 볼륨 10,000kg 이상이면서 세트 사이 휴식이 2분을 넘긴 고피로 구간입니다.</li>
        <li>점이나 삼각형을 누르면 그날 한 부위와 종목을 볼 수 있습니다.</li>`,
          `<li>The <strong>orange zone at the top right</strong> is high fatigue: volume of 10,000 kg or more with over 2 minutes of rest between sets.</li>
        <li>Click a dot or triangle to see that day's body parts and exercises.</li>`,
        )}
      </ul>
    `,
  });

  return `
    <div class="cockpit-grid">
      ${frequencyHtml}
      ${balanceHtml}
      ${growthHtml}
      ${fatigueHtml}
      ${renderCoachConclusions({
        id: "wo-step-5",
        kicker: tr("운동 · 정리", "Workout · summary"),
        conclusions: story.conclusions,
        persona: "trainer",
        ctaLabel: tr("트레이닝 코치에게 분할 루틴 처방받기", "Get a split routine from the training coach"),
        isAi,
      })}
    </div>
  `;
}

function renderDietView(analysis: Record<string, any>): string {
  const meal = analysis.meal ?? {};
  const { story, isAi } = resolveViewStory("diet", buildDietStory(analysis));

  const balanceHtml = renderDetailSection({
    id: "diet-step-1",
    kicker: tr("식단 · 1", "Diet · 1"),
    question: tr("무엇을 더 채우고 무엇을 줄여야 하나? 평일과 주말은?", "What to eat more of, what to cut? Weekdays vs weekends?"),
    bodyHtml: renderDietBalanceOverview(meal, goalNutrients(uiState.payload?.profile)),
    ...explainFields(resolveExplain("diet", "nutrients", explainNutrients(meal))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>채울 지표(↑)</strong>는 높을수록 좋고(눈금선은 권장 목표), <strong>줄일 지표(↓)</strong>는 낮을수록 좋습니다(눈금선은 주의 경계 3.3).</li>
        <li>주말 차이에 주황 배지가 붙으면 주말에 점수 · 야식 · 정제탄수 관리가 흐트러진다는 뜻입니다.</li>`,
          `<li><strong>Indicators to raise (↑)</strong> are better higher (the tick is the recommended target); <strong>indicators to lower (↓)</strong> are better lower (the tick is the 3.3 caution line).</li>
        <li>An orange badge on the weekend gap means score, late-night snacks or refined carbs slip on weekends.</li>`,
        )}
      </ul>
    `,
  });

  const heatmapControls = `
    <div class="sub-segment" role="group" aria-label="${tr("히트맵 분류 축", "Heatmap grouping")}">
      <button type="button" class="sub-seg-btn" data-heatmap-axis="type" aria-pressed="${uiState.heatmapAxis === "type"}">${tr("식사종류별", "By meal")}</button>
      <button type="button" class="sub-seg-btn" data-heatmap-axis="style" aria-pressed="${uiState.heatmapAxis === "style"}">${tr("식사방식별", "By meal source")}</button>
    </div>
  `;
  const mealsHtml = renderDetailSection({
    id: "diet-step-2",
    kicker: tr("식단 · 2", "Diet · 2"),
    question: tr("점수를 깎는 끼니 · 식사 방식은 어디인가?", "Which meals and meal sources pull your score down?"),
    controlsHtml: heatmapControls,
    bodyHtml: renderNutrientHeatmap(meal, uiState.heatmapAxis),
    ...explainFields(resolveExplain("diet", "meals", explainProblemMeals(meal))),
    guideHtml: `
      <ul>
        ${tr(
          `<li><strong>점선 테두리와 '부족 · 주의 · 높음' 배지</strong>가 붙은 칸이 먼저 손댈 곳입니다.</li>
        <li><strong>식사방식별</strong>을 누르면 집밥 · 가공식 · 배달 · 외식 중 어디서 점수가 떨어지는지 비교됩니다.</li>`,
          `<li>Cells with a <strong>dashed border and a 'low · caution · high' badge</strong> are the first to work on.</li>
        <li><strong>By meal source</strong> compares home-cooked, processed, delivery and eating out to show where the score drops.</li>`,
        )}
      </ul>
    `,
  });

  const rhythmControls = `
    <div class="sub-segment" role="group" aria-label="${tr("식사 리듬 기준", "Meal rhythm view")}">
      <button type="button" class="sub-seg-btn" data-rhythm-mode="date" aria-pressed="${uiState.mealRhythmMode === "date"}">${tr("날짜별", "By date")}</button>
      <button type="button" class="sub-seg-btn" data-rhythm-mode="weekday" aria-pressed="${uiState.mealRhythmMode === "weekday"}">${tr("요일별", "By weekday")}</button>
    </div>
  `;
  const rhythmHtml = renderDetailSection({
    id: "diet-step-3",
    kicker: tr("식단 · 3", "Diet · 3"),
    question: tr("몇 시에 먹고, 간식 · 야식은 언제 몰리나?", "When do you eat, and when do snacks and late-night eating cluster?"),
    controlsHtml: rhythmControls,
    bodyHtml: renderMealRhythmChart((meal.meal_events ?? []) as MealEvent[], uiState.mealRhythmMode),
    ...explainFields(resolveExplain("diet", "rhythm", explainRhythm(meal))),
    guideHtml: `
      <ul>
        ${tr(
          `<li>위(00~02시)와 아래(21~24시)의 주황 구간은 다음 날 체중에 부담을 주기 쉬운 야식 시간대입니다.</li>
        <li><strong>요일별</strong>로 바꾸면 평일 간식 습관과 주말 늦은 식사가 더 잘 보입니다.</li>`,
          `<li>The orange bands at the top (00–02) and bottom (21–24) are late-night hours that tend to weigh on the next day's weight.</li>
        <li>Switch to <strong>By weekday</strong> to see weekday snacking and late weekend meals more clearly.</li>`,
        )}
      </ul>
    `,
  });

  const patternHtml = renderDetailSection({
    id: "diet-step-4",
    kicker: tr("식단 · 4", "Diet · 4"),
    question: tr("자주 반복되는 음식 · 재료는 무엇인가?", "Which foods and ingredients keep coming back?"),
    bodyHtml: renderDietPatternSummary(meal),
    ...explainFields(resolveExplain("diet", "patterns", explainPatterns(meal))),
  });

  return `
    <div class="cockpit-grid">
      ${balanceHtml}
      ${mealsHtml}
      ${rhythmHtml}
      ${patternHtml}
      ${renderCoachConclusions({
        id: "diet-step-5",
        kicker: tr("식단 · 정리", "Diet · summary"),
        conclusions: story.conclusions,
        persona: "nutrition",
        ctaLabel: tr("영양 코치에게 현실 식단 교체안 받기", "Get realistic meal swaps from the nutrition coach"),
        isAi,
      })}
    </div>
  `;
}

function renderOverviewSwitch(): string {
  const detail = uiState.overviewMode === "detail";
  const tabs = detail
    ? `<div class="ov-tabs" role="tablist" aria-label="${tr("자세히 보기 영역", "Detail sections")}">
        ${OVERVIEW_VIEWS.map(
          (v) =>
            `<button type="button" class="ov-tab" role="tab" id="ov-tab-${v.id}" data-ov-tab="${v.id}"
              aria-selected="${uiState.overviewView === v.id}" aria-controls="ov-panel" tabindex="${uiState.overviewView === v.id ? "0" : "-1"}">${esc(v.title)}</button>`,
        ).join("")}
      </div>`
    : "";
  // AI briefing: state + (re)generate. Without a chat connection the rule-based text is all there is.
  const activeId = uiState.payload?.activeDataset?.id;
  const generating = Boolean(activeId && uiState.briefingGeneratingFor === activeId);
  const hasAi = Boolean(activeBriefing());
  const aiControl = generating
    ? `<span class="ov-ai is-loading" role="status">${tr("AI 해석 작성 중…", "Writing AI notes…")}</span>`
    : canMessage
      ? `<button type="button" id="generate-briefing-btn" class="btn btn-sm btn-ghost ov-ai">${hasAi ? tr("AI 해석 다시 쓰기", "Rewrite AI notes") : tr("AI로 해석 쓰기", "Write notes with AI")}</button>`
      : "";
  return `
    <div class="ov-switch">
      <div class="sub-segment ov-mode" role="group" aria-label="${tr("개요 보기 방식", "Overview mode")}">
        <button type="button" class="sub-seg-btn" data-ov-mode="glance" aria-pressed="${!detail}">${tr("한눈에", "Glance")}</button>
        <button type="button" class="sub-seg-btn" data-ov-mode="detail" aria-pressed="${detail}">${tr("자세히", "Detail")}</button>
      </div>
      ${tabs}
      ${aiControl}
    </div>`;
}

function renderOverviewTab(): string {
  const analysis = uiState.payload?.analysis;
  if (!analysis) return renderEmptyHero();
  if (uiState.overviewMode === "glance") {
    return `${renderOverviewSwitch()}${renderGlanceView({
      analysis,
      review: uiState.payload?.review,
      profile: uiState.payload?.profile as Record<string, any> | undefined,
      period: uiState.payload?.activeDataset?.period,
      adoptBusy: uiState.adoptBusyMetric,
      ai: activeBriefing()?.glance ?? null,
    })}`;
  }
  return `${renderOverviewSwitch()}<div id="ov-panel" role="tabpanel" aria-labelledby="ov-tab-${uiState.overviewView}">${renderOverviewDetail(analysis)}</div>`;
}

function renderOverviewDetail(analysis: Record<string, any>): string {

  const meal = analysis.meal ?? {};
  const weight = analysis.weight ?? {};
  const hygiene = analysis.data_hygiene ?? { warning_count: 0, warnings: [] };

  // Graceful fallback if an old cached summary lacks v2 fields
  const hasV2 = Number(analysis.schema_version ?? 1) >= 2 && Array.isArray(meal.meal_events);
  if (!hasV2) {
    return `
      <div class="cockpit-grid">
        ${renderHygieneBanner(hygiene.warnings ?? [])}
        <section class="section-box col-12">
          <div class="section-head">
            <h2 class="section-title">${tr("체중 추이 (일일 기록 · 7일 평균 추세선)", "Weight trend (daily · 7-day average)")}</h2>
            <span class="muted num">${weight.min_kg ?? "-"} ~ ${weight.max_kg ?? "-"}kg</span>
          </div>
          ${renderWeightSparkChart((weight.series ?? []) as WeightPoint[])}
          <p class="muted" style="margin:8px 0 0;">${tr("※ 새로운 3분류 스토리 분석을 보려면 CSV를 다시 불러오세요.", "※ Load the CSV again to see the full three-view analysis.")}</p>
        </section>
      </div>
    `;
  }

  const bodyHtml =
    uiState.overviewView === "workout"
      ? renderWorkoutView(analysis)
      : uiState.overviewView === "diet"
        ? renderDietView(analysis)
        : renderComprehensiveView(analysis);

  return bodyHtml;
}

function renderAnalyzeTab(): string {
  const active = uiState.payload?.activeDataset;
  if (!active) return renderEmptyHero();

  const chatDisabled = !canMessage;
  const globalNotice = chatDisabled
    ? `<div class="status-banner is-info"><span>${tr(
        "전체 화면(Global) 뷰에는 연결된 채팅창이 없습니다. 우측 상단/사이드 패널의 <strong>+ 메뉴 → Fit&amp;Meal Coach</strong>에서 열면 클릭 한 번으로 채팅창 분석을 실행할 수 있습니다.",
        "The full-screen (Global) view has no chat attached. Open it from the side panel's <strong>+ menu → Fit&amp;Meal Coach</strong> to run an analysis in chat with one click.",
      )}</span></div>`
    : "";

  const personaCards: Array<{ id: PersonaId; name: string; desc: string; icon: string }> = [
    {
      id: "overview",
      name: PERSONA_LABELS.overview,
      desc: tr("체중 추이 · 약속 채점 · 다음 달 약속", "Weight trend · grading commitments · next month's commitments"),
      icon: icons.overview(),
    },
    {
      id: "trainer",
      name: PERSONA_LABELS.trainer,
      desc: tr("부위 밸런스 · 휴식 · 4분할 과부하", "Body-part balance · rest · 4-day split overload"),
      icon: icons.dumbbell(),
    },
    {
      id: "nutrition",
      name: PERSONA_LABELS.nutrition,
      desc: tr("5대 지표 · 야식 · D-1/D-2 컨디션 가설", "Five indicators · late-night eating · D-1/D-2 condition hypotheses"),
      icon: icons.nutrition(),
    },
  ];

  const chipsHtml = focusOptionsFor(uiState.selectedPersona).map((opt) => {
    const activeChip = uiState.selectedFocus.has(opt.id);
    return `
      <button type="button" class="chip-toggle" data-focus="${esc(opt.id)}" aria-pressed="${activeChip}">
        ${activeChip ? icons.check() : ""}<span>${esc(opt.label)}</span>
      </button>
    `;
  }).join("");

  return `
    ${globalNotice}
    <div class="section-box" style="margin-top:${globalNotice ? "12px" : "0"};">
      <div class="section-head">
        <h2 class="section-title">${tr("1. 코치 페르소나 선택", "1. Choose a coach")}</h2>
        <span class="muted">${esc(active.filename)}</span>
      </div>
      <div class="persona-grid" role="radiogroup" aria-label="${tr("코치 페르소나", "Coach")}">
        ${personaCards
          .map(
            (p) => `
            <button type="button" class="persona-option" role="radio" data-persona="${p.id}" aria-checked="${uiState.selectedPersona === p.id}">
              <span class="persona-name">${p.icon}<span>${esc(p.name)}</span></span>
              <span class="muted">${esc(p.desc)}</span>
            </button>
          `,
          )
          .join("")}
      </div>

      <div style="margin-top:16px;">
        <h2 class="section-title">${tr("2. 분석할 항목 선택 (중복 가능)", "2. Choose topics (any number)")}</h2>
        <div class="chip-group">${chipsHtml}</div>
      </div>

      <div style="margin-top:16px;">
        <label for="custom-note-input" class="section-title" style="display:block;margin-bottom:6px;">${tr("3. 추가 요청 메모 (선택)", "3. Anything else to ask (optional)")}</label>
        <input id="custom-note-input" class="text-input" type="text" placeholder="${tr(
          "예: 이번 주는 어깨 볼륨 위주로, 야식 줄이는 현실적 방법 포함해줘",
          "e.g. Focus on shoulder volume this week, and include realistic ways to cut late-night snacks",
        )}" value="${esc(uiState.customNote)}" />
      </div>

      <div class="action-row">
        <button type="button" id="run-analysis-btn" class="btn btn-primary" ${chatDisabled ? "disabled" : ""}>
          ${icons.send()}<span>${tr("Antigravity 에이전트로 분석 시작", "Analyze with the agent")}</span>
        </button>
        <button type="button" id="run-analysis-new-btn" class="btn" ${chatDisabled ? "disabled" : ""}>
          ${icons.newChat()}<span>${tr("새 대화에서 분석", "Analyze in a new chat")}</span>
        </button>
      </div>
      ${
        uiState.awaitingInsightSince !== null
          ? `<div class="await-row">
              <span class="await-dot" aria-hidden="true"></span>
              <span>${tr("에이전트 답변을 기다리는 중입니다. 결과가 저장되면 알려드릴게요.", "Waiting for the agent. You'll be told when the result is saved.")}</span>
              <button type="button" class="btn btn-sm btn-ghost" data-stop-wait>${tr("대기 중지", "Stop waiting")}</button>
            </div>`
          : `<p class="muted" style="margin:8px 0 0;">${tr(
              "분석을 보내면 에이전트가 결과를 저장할 때까지 이 패널이 기다렸다가 <strong>인사이트 &amp; 질문</strong>에 도착했다고 알려드립니다.",
              "After you send it, this panel waits until the agent saves the result, then tells you it arrived in <strong>Insights &amp; questions</strong>.",
            )}</p>`
      }
    </div>
  `;
}

/** "어깨 볼륨 결손: 전체 307세트 중 …" → "어깨 볼륨 결손". Null when the highlight has no short label. */
function highlightLabel(h: string): string | null {
  const m = /^([^:：]{2,20})[:：]\s*\S/.exec(h.trim());
  return m ? m[1].trim() : null;
}

/** A highlight with its label (if any) in bold. */
function highlightHtml(h: string): string {
  const label = highlightLabel(h);
  if (!label) return esc(h);
  const rest = h.trim().slice(h.trim().search(/[:：]/) + 1).trim();
  return `<strong>${esc(label)}</strong> ${esc(rest)}`;
}

function renderInsightsTab(): string {
  const insights = uiState.payload?.insights ?? [];
  if (insights.length === 0) {
    return `
      <div class="empty-state">
        <p style="margin:0 0 6px;font-weight:600;">${tr("저장된 에이전트 분석 결과가 아직 없습니다", "No saved agent analyses yet")}</p>
        <p class="muted" style="margin:0 0 12px;">${tr(
          "<strong>에이전트 분석</strong> 탭에서 항목을 클릭해 실행하면, 답변과 추천 지식 질문이 이곳에 정리됩니다.",
          "Run an analysis from the <strong>Agent analysis</strong> tab, and its answer and suggested follow-up questions are collected here.",
        )}</p>
        <button type="button" id="go-analyze-btn" class="btn btn-primary btn-sm">${tr("분석 실행하러 가기", "Go to agent analysis")}</button>
      </div>
    `;
  }

  const cardsHtml = insights
    .map((ins) => {
      const attached = uiState.attachedContextId === ins.id;
      const isNew = uiState.unseenInsightIds.has(ins.id);
      const expanded = uiState.expandedInsights.has(ins.id);
      const askOpen = canMessage && uiState.askOpenInsights.has(ins.id);
      const draft = uiState.questionDrafts.get(ins.id) ?? "";
      const when = ins.createdAt.slice(5, 16).replace("T", " ").replace("-", "/");
      const month = /(\d{4}-\d{2})/.exec(ins.datasetFilename ?? "")?.[1];
      const source = month ? tr(`${month} 데이터`, `${month} data`) : ins.datasetFilename ?? "";
      const highlights = ins.highlights ?? [];
      const keywords = highlights.map(highlightLabel).filter((k): k is string => Boolean(k));
      const followUps = (ins.followUpQuestions ?? [])
        .map(
          (q) =>
            `<li><button type="button" class="ins-question" data-ask-chip="${esc(ins.id)}" data-question="${esc(q)}">${esc(q)}</button></li>`,
        )
        .join("");

      return `
        <article class="insight-card ${isNew ? "is-new" : ""} ${uiState.flashInsightId === ins.id ? "is-flash" : ""}" aria-labelledby="ins-title-${esc(ins.id)}">
          <div class="insight-meta">
            <div class="ins-meta-main">
              ${isNew ? `<span class="tag tag-new">${tr("새 결과", "New")}</span>` : ""}
              <span class="tag is-${esc(ins.persona)}">${esc(PERSONA_LABELS[ins.persona] ?? ins.persona)}</span>
              <span class="muted num">${esc([source, when].filter(Boolean).join(" · "))}</span>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-delete-insight="${esc(ins.id)}" aria-label="${tr("인사이트 삭제", "Delete insight")}: ${esc(ins.title)}">${icons.trash()}</button>
          </div>

          <h3 class="insight-title" id="ins-title-${esc(ins.id)}">${esc(ins.title)}</h3>
          <p class="ins-summary ${expanded ? "" : "is-clamped"}">${esc(ins.summary)}</p>
          ${
            keywords.length && !expanded
              ? `<ul class="ins-keywords" aria-label="${tr("핵심", "Key points")}">${keywords.map((k) => `<li>${esc(k)}</li>`).join("")}</ul>`
              : ""
          }

          ${
            expanded
              ? `<div class="ins-more" id="ins-more-${esc(ins.id)}">
                  ${highlights.length ? `<ul class="highlight-list">${highlights.map((h) => `<li>${highlightHtml(h)}</li>`).join("")}</ul>` : ""}
                  ${ins.markdown ? `<div class="insight-markdown">${esc(ins.markdown)}</div>` : ""}
                </div>`
              : ""
          }

          ${renderInsightCommitments(ins.id, uiState.payload?.review, reviewContext())}

          <div class="ins-actions">
            <button type="button" class="btn btn-sm btn-ghost" data-insight-toggle="${esc(ins.id)}" data-focus-key="ins-more-${esc(ins.id)}" aria-expanded="${expanded}" aria-controls="ins-more-${esc(ins.id)}">
              ${expanded ? tr("접기", "Hide") : tr("자세히", "Details")}
            </button>
            ${
              canMessage
                ? `<button type="button" class="btn btn-sm ${askOpen ? "btn-attached" : "btn-ghost"}" data-insight-ask="${esc(ins.id)}" data-focus-key="ins-ask-${esc(ins.id)}" aria-expanded="${askOpen}" aria-controls="ins-ask-${esc(ins.id)}">
                    ${icons.send()}<span>${tr("질문하기", "Ask")}</span>
                  </button>`
                : ""
            }
            ${
              canUpdateContext
                ? `<button type="button" class="btn btn-sm ${attached ? "btn-attached" : "btn-ghost"}" data-attach-ctx="${esc(ins.id)}" data-snippet="${esc(ins.contextSnippet)}" aria-pressed="${attached}">
                    ${icons.paperclip()}<span>${attached ? tr("첨부됨", "Attached") : tr("채팅에 첨부", "Attach to chat")}</span>
                  </button>`
                : ""
            }
          </div>

          ${
            askOpen
              ? `<div class="qa-box" id="ins-ask-${esc(ins.id)}">
                  ${followUps ? `<ul class="ins-questions" aria-label="${tr("추천 질문", "Suggested questions")}">${followUps}</ul>` : ""}
                  <div class="qa-input-row">
                    <input type="text" class="text-input" data-qa-input="${esc(ins.id)}" data-focus-key="ins-input-${esc(ins.id)}" aria-label="${tr("이 결과로 질문하기", "Ask about this result")}" placeholder="${tr("이 결과로 궁금한 점을 물어보세요", "Ask anything about this result")}" value="${esc(draft)}" />
                    <button type="button" class="btn btn-sm btn-primary" data-qa-send="${esc(ins.id)}" data-target="current">${tr("보내기", "Send")}</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-qa-send="${esc(ins.id)}" data-target="new">${tr("새 대화로", "New chat")}</button>
                  </div>
                </div>`
              : ""
          }
        </article>
      `;
    })
    .join("");

  return `<div class="insight-list">${cardsHtml}</div>`;
}

function renderProfileTab(): string {
  if (!uiState.profileDraft) uiState.profileDraft = freshDraft(uiState.payload);
  const weight = uiState.payload?.analysis?.weight;
  const latestWeight =
    weight?.latest_kg != null ? { kg: weight.latest_kg as number, date: String(weight.latest_date ?? "").slice(5) || tr("최근", "latest") } : null;
  const pending = uiState.pendingNav
    ? { kind: "nav" as const, label: navTitle(uiState.pendingNav.tab, uiState.pendingNav.view) }
    : uiState.pendingMode
      ? { kind: "mode" as const, label: uiState.pendingMode === "form" ? tr("폼", "Form") : tr("마크다운", "Markdown") }
      : null;
  return renderProfileScreen(uiState.profileDraft, { latestWeight, pending });
}

/** Saves the draft (form or markdown mode). Returns true on success. Errors stay on the screen. */
async function saveProfileDraft(): Promise<boolean> {
  const draft = uiState.profileDraft;
  if (!draft || draft.saving) return false;
  const openErrorSections = () => {
    for (const path of Object.keys(draft.errors)) {
      const sec = sectionOfPath(path);
      if (sec) draft.openSections.add(sec);
    }
  };
  const showErrors = () => {
    openErrorSections();
    renderWithScrollPreserve();
    focusAfterRender(firstErrorSelector(draft) ?? "[data-pf-save]");
  };

  if (draft.mode === "form") {
    const errors = validateDraft(draft);
    if (Object.keys(errors).length) {
      draft.errors = errors;
      showErrors();
      return false;
    }
  }

  draft.saving = true;
  draft.errors = {};
  renderWithScrollPreserve();
  try {
    const args =
      draft.mode === "form" ? { profile: draft.profile, memos: draft.memos } : { profileMarkdown: draft.markdownText };
    const res = await app.callServerTool({ name: "fitnmeal_save_profile", arguments: args });
    const message = (res.content?.[0] as { text?: string } | undefined)?.text ?? "";
    draft.saving = false;
    if (res.isError) {
      const issues = (res.structuredContent as { issues?: string[] } | undefined)?.issues ?? [];
      draft.errors =
        draft.mode === "form" ? errorsFromIssues(issues.length ? issues : [message]) : { _general: message || tr("저장하지 못했습니다.", "Couldn't save.") };
      showErrors();
      return false;
    }
    const payload = res.structuredContent as WorkbenchPayload;
    uiState.profileDraft = freshDraft(payload, draft);
    uiState.statusBanner = { kind: "success", text: message || tr("프로필을 저장했습니다.", "Profile saved.") };
    applyPayload(payload);
    // The save button is disabled once clean; keep keyboard focus on the screen (title).
    focusAfterRender(".wb-title");
    return true;
  } catch (err) {
    draft.saving = false;
    draft.errors = { _general: err instanceof Error ? err.message : String(err) };
    showErrors();
    return false;
  }
}

function switchProfileMode(mode: "form" | "markdown"): void {
  const draft = uiState.profileDraft;
  if (!draft) return;
  if (draft.dirty) {
    // No YAML library in the app: the other mode is rebuilt from the saved file, so save or discard first.
    uiState.pendingMode = mode;
    renderWithScrollPreserve();
    focusAfterRender('[data-pf-guard="save"]');
    return;
  }
  const next = freshDraft(uiState.payload, draft);
  next.mode = mode;
  uiState.profileDraft = next;
  renderWithScrollPreserve();
  focusAfterRender(`[data-pf-mode="${mode}"]`);
}

async function resolveProfileGuard(action: "save" | "discard" | "stay"): Promise<void> {
  const nav = uiState.pendingNav;
  const mode = uiState.pendingMode;
  if (action === "stay") {
    uiState.pendingNav = null;
    uiState.pendingMode = null;
    renderWithScrollPreserve();
    focusAfterRender("[data-pf-save]");
    return;
  }
  if (action === "save" && !(await saveProfileDraft())) return; // errors shown; stay on the screen
  uiState.pendingNav = null;
  uiState.pendingMode = null;
  if (action === "discard") uiState.profileDraft = freshDraft(uiState.payload, uiState.profileDraft);
  if (nav) {
    navigateTo(nav.tab, nav.view);
  } else if (mode && uiState.profileDraft) {
    switchProfileMode(mode);
  } else {
    renderWithScrollPreserve();
  }
}

function renderWithScrollPreserve(): void {
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const bannerClass =
    uiState.statusBanner?.kind === "error"
      ? "is-error"
      : uiState.statusBanner?.kind === "success"
        ? "is-success"
        : "is-info";
  // "새 결과" lasts until the user leaves the insights screen after it has been shown there.
  if (uiState.activeTab === "insights") {
    if (uiState.unseenInsightIds.size > 0) uiState.unseenShown = true;
  } else if (uiState.unseenShown) {
    uiState.unseenInsightIds.clear();
    uiState.unseenShown = false;
  }

  const banner = uiState.statusBanner;
  const statusHtml = uiState.busyMessage
    ? `<div class="status-banner is-info"><span>${esc(uiState.busyMessage)}</span></div>`
    : banner
      ? `<div class="status-banner ${bannerClass}" ${banner.kind === "error" ? "" : "data-transient"}>
          <span>${esc(banner.text)}</span>
          <div class="banner-actions">
            ${
              banner.action
                ? `<button type="button" class="btn btn-sm" data-banner-action="${banner.action.tab}">${esc(banner.action.label)}</button>`
                : ""
            }
            <button type="button" id="dismiss-status-btn" class="btn btn-sm btn-ghost" aria-label="${tr("알림 닫기", "Dismiss")}">${icons.close()}</button>
          </div>
        </div>`
      : "";

  // The profile draft lives only while its screen is shown (a held-back navigation keeps it).
  if (uiState.activeTab !== "profile" && !uiState.pendingNav) {
    uiState.profileDraft = null;
    uiState.pendingMode = null;
  }

  const tabBody =
    uiState.activeTab === "overview"
      ? renderOverviewTab()
      : uiState.activeTab === "review"
        ? uiState.payload?.activeDataset
          ? renderReviewView(uiState.payload?.review, reviewContext())
          : renderEmptyHero()
        : uiState.activeTab === "analyze"
        ? renderAnalyzeTab()
        : uiState.activeTab === "profile"
          ? renderProfileTab()
          : renderInsightsTab();

  const focusInfo = captureFocus(document.activeElement);

  root.innerHTML = `
    <div class="wb-shell" data-mode="${lastSidebarMode = sidebarMode()}" data-nav-open="${uiState.navOpen}">
      ${renderSidebar()}
      ${renderTopbar()}
      <div class="wb-content">
        ${statusHtml}
        <main id="wb-main">${tabBody}</main>
      </div>
    </div>
    ${renderFilePopover()}
    ${renderSettingsPopover()}
  `;

  // One-shot effects were emitted by this render's templates; don't replay them on later renders.
  if (uiState.activeTab === "insights") uiState.flashInsightId = null;
  uiState.pulseInsightBadge = false;

  bindEvents();
  restoreOpenPopover();
  restoreFocus(focusInfo);
  announceStatus();
}

/* ─── Status announcements ────────────────────────────────────
   The banner is rebuilt on every render, so a role="status" on it would be re-announced each time.
   A single live region outside the render tree announces each new message once.
   Success/info banners are transient: a corner toast would sit at the bottom of the auto-resized
   iframe (off screen), so they stay in the top slot and remove themselves without a re-render. */

const liveRegion = document.createElement("div");
liveRegion.className = "visually-hidden";
liveRegion.setAttribute("role", "status");
liveRegion.setAttribute("aria-live", "polite");
document.body.appendChild(liveRegion);

const announcedBanners = new WeakSet<object>();
let lastAnnouncedBusy: string | null = null;
const TRANSIENT_BANNER_MS = 4500;
/** Banners with a button stay longer so there is time to reach it. */
const ACTION_BANNER_MS = 10000;

function announce(text: string): void {
  liveRegion.textContent = text;
}

function announceStatus(): void {
  if (uiState.busyMessage && uiState.busyMessage !== lastAnnouncedBusy) {
    liveRegion.textContent = uiState.busyMessage;
  }
  lastAnnouncedBusy = uiState.busyMessage;

  const banner = uiState.statusBanner;
  if (!banner || announcedBanners.has(banner)) return;
  announcedBanners.add(banner);
  liveRegion.textContent = banner.text;
  if (banner.kind === "error") return;
  window.setTimeout(
    () => {
      if (uiState.statusBanner !== banner) return;
      uiState.statusBanner = null;
      document.querySelector(".status-banner[data-transient]")?.remove();
    },
    banner.action ? ACTION_BANNER_MS : TRANSIENT_BANNER_MS,
  );
}

/* ─── Popovers ───────────────────────────────────────────────
   Native `popover="auto"` gives light dismiss, Esc and focus return for free.
   Two things need help:
   1. Position — the default is `position: fixed` against the viewport, but this iframe auto-resizes
      to its content height, so the viewport is the whole document. We anchor to the trigger in
      document coordinates instead (`position: absolute` inside the top layer).
   2. Re-render — render() replaces the DOM and drops an open popover, so the open one is tracked in
      uiState and shown again after each render. */

const POPOVER_FOCUS_ATTRS = [
  "data-theme",
  "data-language",
  "data-briefing-model",
  "data-briefing-effort",
  "data-dataset-id",
  "data-dataset-delete",
  "data-dataset-delete-confirm",
  "data-dataset-delete-cancel",
];

interface FocusInfo {
  selector: string;
  selection: [number, number] | null;
}

/** Remembers the focused control (popover controls, or anything with data-focus-key) and its caret. */
function captureFocus(el: Element | null): FocusInfo | null {
  if (!el) return null;
  const key = el.getAttribute("data-focus-key");
  const selector = key ? `[data-focus-key="${CSS.escape(key)}"]` : popoverFocusSelector(el);
  if (!selector) return null;
  let selection: [number, number] | null = null;
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|search)$/.test(el.type))) {
    selection = [el.selectionStart ?? 0, el.selectionEnd ?? 0];
  }
  return { selector, selection };
}

function restoreFocus(info: FocusInfo | null): void {
  if (!info) return;
  focusAfterRender(info.selector);
  const el = document.activeElement;
  if (info.selection && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    try {
      el.setSelectionRange(info.selection[0], info.selection[1]);
    } catch {
      // Not a text control after all.
    }
  }
}

/** A selector that finds the same control after render(), for focus inside a popover only. */
function popoverFocusSelector(el: Element | null): string | null {
  if (!el || !el.closest(".wb-popover")) return null;
  for (const attr of POPOVER_FOCUS_ATTRS) {
    const value = el.getAttribute(attr);
    if (value !== null) return `.wb-popover [${attr}="${CSS.escape(value)}"]`;
  }
  return null;
}

/** The trigger to anchor to: the one that opened the popover if it is still visible, else the first visible one. */
function visibleTrigger(id: PopoverId): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>(`[data-popover-trigger="${id}"]`)).filter(
    (el) => el.getClientRects().length > 0,
  );
  const anchor = uiState.popoverAnchor;
  return (anchor && all.find((el) => el.dataset.popoverAnchor === anchor)) || all[0] || null;
}

function placePopover(el: HTMLElement, trigger: HTMLElement): void {
  const gap = 6;
  const edge = 8;
  const r = trigger.getBoundingClientRect();
  const pw = el.offsetWidth;
  const ph = el.offsetHeight;
  const viewW = document.documentElement.clientWidth;
  const docH = Math.max(document.documentElement.scrollHeight, window.innerHeight);

  // Prefer aligning with the trigger's left edge; fall back to its right edge, then clamp.
  let left = r.left;
  if (left + pw > viewW - edge) left = r.right - pw;
  left = Math.max(edge, Math.min(left, viewW - pw - edge));

  // Prefer below; flip above only when it would run past the document end and fits above.
  let top = r.bottom + gap + window.scrollY;
  const above = r.top - gap - ph + window.scrollY;
  if (top + ph > docH - edge && above >= edge) top = above;

  el.style.left = `${Math.round(left + window.scrollX)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.setAttribute("data-placed", "");
}

function bindPopover(el: HTMLElement): void {
  const id = el.dataset.popover as PopoverId;
  el.addEventListener("toggle", (e) => {
    // A popover removed by render() also fires "closed" later; ignore it so the state survives.
    if (!el.isConnected) return;
    document.querySelectorAll(`[data-popover-trigger="${id}"]`).forEach((t) => t.removeAttribute("data-open"));
    if ((e as ToggleEvent).newState === "open") {
      uiState.openPopover = id;
      const visible = visibleTrigger(id);
      visible?.setAttribute("data-open", "");
      if (visible) placePopover(el, visible);
    } else {
      el.removeAttribute("data-placed");
      if (uiState.openPopover === id) uiState.openPopover = null;
      if (id === "file") uiState.confirmDeleteDatasetId = null;
      if (id === "settings" && uiState.confirmResetHistory) {
        // Closing the popover cancels the reset question; redraw so it doesn't reopen still asking.
        uiState.confirmResetHistory = false;
        renderWithScrollPreserve();
      }
    }
  });
}

function restoreOpenPopover(): void {
  const id = uiState.openPopover;
  if (!id) return;
  const el = document.getElementById(`pop-${id}`);
  const trigger = visibleTrigger(id);
  if (!el || !trigger) {
    uiState.openPopover = null;
    return;
  }
  el.showPopover();
  placePopover(el, trigger);
}

function closePopovers(): void {
  uiState.openPopover = null;
  uiState.confirmDeleteDatasetId = null;
  document.querySelectorAll<HTMLElement>(".wb-popover").forEach((el) => {
    if (el.matches(":popover-open")) el.hidePopover();
  });
}

window.addEventListener("resize", () => {
  const id = uiState.openPopover;
  const el = id ? document.getElementById(`pop-${id}`) : null;
  const trigger = id ? visibleTrigger(id) : null;
  if (el && trigger) placePopover(el, trigger);
  else if (el) closePopovers();
});

function stopBriefingPolling(): void {
  if (briefingPollTimer !== null) {
    window.clearInterval(briefingPollTimer);
    briefingPollTimer = null;
  }
  uiState.briefingGeneratingFor = null;
}

function startBriefingPolling(datasetId: string): void {
  stopBriefingPolling();
  uiState.briefingGeneratingFor = datasetId;
  let attempts = 0;
  briefingPollTimer = window.setInterval(async () => {
    attempts += 1;
    if (uiState.payload?.activeDataset?.id !== datasetId || attempts > 20) {
      stopBriefingPolling();
      renderWithScrollPreserve();
      return;
    }
    try {
      const res = await app.callServerTool({
        name: "fitnmeal_get_briefing",
        arguments: { datasetId },
      });
      const sc = res.structuredContent as { ready?: boolean; briefing?: DatasetBriefing | null } | undefined;
      if (sc?.ready && sc.briefing) {
        if (uiState.payload) {
          uiState.payload.briefing = sc.briefing;
        }
        stopBriefingPolling();
        uiState.statusBanner = {
          kind: "success",
          text: tr("AI가 3분류 차트 해석과 결론을 맞춤 작성해 반영했습니다.", "AI notes and conclusions for all three views are in."),
        };
        renderWithScrollPreserve();
      }
    } catch {
      // Continue polling until timeout
    }
  }, 3000);
}

function buildBriefingPrompt(dataset: DatasetMeta): string {
  if (getLocale() === "en") return buildBriefingPromptEn(dataset);
  const modelPref = uiState.briefingModel === "pro" ? "Gemini Pro (정밀 분석)" : "Gemini Flash (신속 요약)";
  const effortPref =
    uiState.briefingEffort === "high"
      ? "높음 (High — 교차 맥락과 프로필 목표까지 깊이 연결)"
      : uiState.briefingEffort === "low"
        ? "낮음 (Low — 핵심 수치 1문장 위주 초간결 요약)"
        : "보통 (Medium — 균형 잡힌 1~2문장 요약 및 현실적 실행안)";

  return [
    `[Fit&Meal Workbench AI 해석 자동 생성 요청]`,
    `- 대상 데이터셋 ID: ${dataset.id} (${dataset.filename}, ${dataset.period})`,
    `- 사용자 선택 설정: 모델 티어=${modelPref} | 분석 깊이(Effort)=${effortPref}`,
    "",
    `지침:`,
    `1. 먼저 \`fitnmeal_get_active_context\`를 호출해 방금 업로드된 CSV 정량 집계 JSON과 사용자 프로필(\`profile\`, \`profileMarkdown\`)을 읽으세요.`,
    `2. 데이터에 실제 있는 항목만 근거로 아래를 작성해 \`fitnmeal_save_briefing(datasetId="${dataset.id}", glance=..., comprehensive=..., workout=..., diet=...)\`를 한 번 호출하세요.`,
    `   - glance (한눈에 보기): headline = 이번 달 한 줄 결론(운동 · 식단이 체중에 어떻게 이어졌는지), weight · workout · diet = 각 카드 한 줄. 모두 40자 안팎, 숫자를 먼저 쓰세요.`,
    `   - 각 탭의 explain (자세히 보기 섹션 해설): 섹션 키마다 { what: 무엇을 봤나(근거 숫자와 표본 일수), why: 왜 중요한가(프로필 목표나 기준과 비교한 의미), next: 다음에 할 것(다음 달 행동 하나) }. 칸마다 2문장 이내.`,
    `     · workout.explain: frequency(주당 횟수와 목표), balance(부위 밸런스), growth(종목별 무게 변화), fatigue(운동량 · 휴식과 '지침')`,
    `     · diet.explain: nutrients(5대 지표 · 평일 vs 주말), meals(점수를 깎는 끼니 · 식사 방식), rhythm(먹는 시간 · 야식 시간대), patterns(반복 재료)`,
    `     · comprehensive.explain: timeline(한 달 체중 흐름), weightImpact(다음 날 체중을 흔든 습관), condition(컨디션 메모 · 증상 전 음식, 피드백이 없으면 생략)`,
    `   - 각 탭의 conclusions: 우선순위 1~3개 { priority, tag, title, reason, action }.`,
    `3. 작성 규칙:`,
    `   - 분석 깊이 ${uiState.briefingEffort}에 맞춰 문장 밀도를 조율하되, 위 글자 수와 문장 수는 넘기지 마세요.`,
    `   - 비교한 날이 한쪽이라도 5일 미만이거나, 한 달에 3일 미만 나온 음식(예: 음주 2회)은 원인처럼 쓰지 마세요.`,
    `   - 이 플러그인은 운동 · 식단 코칭에 집중합니다. 수면은 평균 시간 정도만 언급하고 수면 개선을 조언하거나 기록을 권하지 마세요.`,
    `   - 피부 · 컨디션 내용은 의학적 진단이 아니라 기록에서 보이는 단서로 쓰세요.`,
    `   - 전문 용어(\`MA7\`, \`1RM\`, \`n=\`) 대신 쉬운 말(7일 평균, 추정 최대 무게, 15일 중)을 쓰세요.`,
    `   - 카드의 큰 숫자와 차트는 워크벤치가 직접 계산하므로, 문장 속 숫자는 컨텍스트 JSON 값과 같아야 합니다.`,
    `4. 저장 후 백그라운드 대화에는 2~3줄 완료 보고만 남기세요.`,
  ].join("\n");
}

/** The same request for an English workbench; every saved line must be in English. */
function buildBriefingPromptEn(dataset: DatasetMeta): string {
  const modelPref = uiState.briefingModel === "pro" ? "Gemini Pro (thorough)" : "Gemini Flash (quick summary)";
  const effortPref =
    uiState.briefingEffort === "high"
      ? "High — connect across days and to the profile's goals"
      : uiState.briefingEffort === "low"
        ? "Low — one short sentence on the key number"
        : "Medium — balanced 1–2 sentence summaries with a realistic next step";

  return [
    `[Fit&Meal Workbench: generate AI notes]`,
    `- Dataset ID: ${dataset.id} (${dataset.filename}, ${dataset.period})`,
    `- User settings: model tier=${modelPref} | analysis depth (effort)=${effortPref}`,
    "",
    `Instructions:`,
    `1. First call \`fitnmeal_get_active_context\` to read the aggregated JSON of the CSV just uploaded and the user's profile (\`profile\`, \`profileMarkdown\`).`,
    `2. Using only what the data actually contains, write the following and call \`fitnmeal_save_briefing(datasetId="${dataset.id}", glance=..., comprehensive=..., workout=..., diet=...)\` once.`,
    `   - glance (at-a-glance view): headline = this month's one-line conclusion (how workouts and diet carried through to weight); weight · workout · diet = one line per card. Each about 60 characters, number first.`,
    `   - explain for each view (detail-section notes): for every section key, { what: what was looked at (the numbers and how many days), why: why it matters (against the profile's goal or a reference), next: what to do next (one action for next month) }. At most 2 sentences each.`,
    `     · workout.explain: frequency (sessions per week vs target), balance (body-part balance), growth (weight progress per exercise), fatigue (volume · rest and 'tired' sessions)`,
    `     · diet.explain: nutrients (five indicators · weekday vs weekend), meals (meals and meal sources that lower the score), rhythm (eating times · late-night hours), patterns (recurring ingredients)`,
    `     · comprehensive.explain: timeline (the month's weight trend), weightImpact (habits that moved next-day weight), condition (condition notes · foods before symptoms; omit without daily notes)`,
    `   - conclusions for each view: 1–3 by priority { priority, tag, title, reason, action }.`,
    `3. Writing rules:`,
    `   - Write everything you save in English.`,
    `   - Match the density to analysis depth ${uiState.briefingEffort}, but stay within the lengths above.`,
    `   - Don't present something as a cause when either side of the comparison has fewer than 5 days, or a food appeared on fewer than 3 days in the month (e.g. alcohol twice).`,
    `   - This plugin focuses on workout and diet coaching. Mention sleep only as an average; don't advise on sleep or suggest logging it.`,
    `   - Write skin and condition notes as clues from the records, not a medical diagnosis.`,
    `   - Use plain words (7-day average, estimated max weight, 15 of 30 days) instead of jargon (\`MA7\`, \`1RM\`, \`n=\`).`,
    `   - The workbench computes the big numbers and charts itself, so numbers in your sentences must match the context JSON.`,
    `   - The JSON reports categories as codes (late_night, tired, shoulder, ...); write them as plain words.`,
    `4. After saving, leave only a 2–3 line completion note in the background chat.`,
  ].join("\n");
}

async function triggerAiBriefing(dataset: DatasetMeta, force = false): Promise<void> {
  if (!canMessage) return;
  if (!force && uiState.payload?.briefing?.datasetId === dataset.id) return;
  if (uiState.briefingGeneratingFor === dataset.id) return;

  try {
    startBriefingPolling(dataset.id);
    renderWithScrollPreserve();
    const res = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: buildBriefingPrompt(dataset) }],
      _meta: { "com.google.antigravity/message": { target: "new" } },
    } as any);
    if (res?.isError) {
      stopBriefingPolling();
      uiState.statusBanner = {
        kind: "error",
        text: tr("백그라운드 AI 브리핑 요청을 시작하지 못해 로컬 요약으로 표시합니다.", "Couldn't start the background AI request, so the local summary is shown."),
      };
      renderWithScrollPreserve();
    }
  } catch (err) {
    stopBriefingPolling();
    uiState.statusBanner = {
      kind: "error",
      text: `${tr("AI 브리핑 요청 실패", "AI request failed")}: ${err instanceof Error ? err.message : String(err)}`,
    };
    renderWithScrollPreserve();
  }
}

async function handleCsvUpload(filename: string, csvText: string, note?: string): Promise<void> {
  stopBriefingPolling();
  uiState.busyMessage = tr(`${filename} 분석 중...`, `Analyzing ${filename}…`);
  uiState.statusBanner = null;
  render();
  try {
    const res = await app.callServerTool({
      name: "fitnmeal_load_csv",
      arguments: { filename, csvText },
    });
    uiState.busyMessage = null;
    if (res.isError) {
      const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("CSV 처리 중 오류가 발생했습니다.", "Something went wrong while processing the CSV.");
      uiState.statusBanner = { kind: "error", text: msg };
      render();
      return;
    }
    uiState.selectedDate = null;
    uiState.selectedExercise = null;
    uiState.statusBanner = { kind: "success", text: `${tr(`${filename} 데이터를 불러왔습니다.`, `Loaded ${filename}.`)}${note ? ` ${note}` : ""}` };
    applyPayload(res.structuredContent);
    const loaded = (res.structuredContent as WorkbenchPayload | undefined)?.activeDataset;
    const hasBriefing = Boolean((res.structuredContent as WorkbenchPayload | undefined)?.briefing);
    if (canMessage && uiState.briefingModel !== "off" && loaded && !hasBriefing) {
      void triggerAiBriefing(loaded);
    }
  } catch (err) {
    uiState.busyMessage = null;
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    render();
  }
}

async function handlePresetLoad(preset: "local_latest"): Promise<void> {
  stopBriefingPolling();
  uiState.busyMessage = tr("CSV 불러오는 중...", "Loading CSV…");
  uiState.statusBanner = null;
  render();
  try {
    const res = await app.callServerTool({
      name: "fitnmeal_load_csv",
      arguments: { preset },
    });
    uiState.busyMessage = null;
    if (res.isError) {
      const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("불러오기 실패", "Couldn't load");
      uiState.statusBanner = { kind: "error", text: msg };
      render();
      return;
    }
    uiState.selectedDate = null;
    uiState.selectedExercise = null;
    applyPayload(res.structuredContent);
    const loaded = (res.structuredContent as WorkbenchPayload | undefined)?.activeDataset;
    const hasBriefing = Boolean((res.structuredContent as WorkbenchPayload | undefined)?.briefing);
    if (canMessage && uiState.briefingModel !== "off" && loaded && !hasBriefing) {
      void triggerAiBriefing(loaded);
    }
  } catch (err) {
    uiState.busyMessage = null;
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    render();
  }
}

async function sendPromptToChat(text: string, target: "current" | "new"): Promise<boolean> {
  if (!canMessage) return false;
  try {
    const params: Record<string, any> = {
      role: "user",
      content: [{ type: "text", text }],
    };
    if (target === "new") {
      params._meta = { "com.google.antigravity/message": { target: "new" } };
    }
    const res = await app.sendMessage(params as any);
    const ok = !res?.isError;
    if (!ok) {
      uiState.statusBanner = { kind: "error", text: tr("채팅창으로 메시지를 전송하지 못했습니다.", "Couldn't send the message to chat.") };
    } else {
      uiState.statusBanner = {
        kind: "info",
        text: target === "new" ? tr("새 대화로 분석/질문 요청을 보냈습니다.", "Sent to a new chat.") : tr("현재 채팅창으로 요청을 전송했습니다.", "Sent to the current chat."),
      };
    }
    render();
    return ok;
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    render();
    return false;
  }
}

async function toggleModelContext(ctxId: string, snippet: string): Promise<void> {
  if (!canUpdateContext) return;
  try {
    if (uiState.attachedContextId === ctxId) {
      await app.updateModelContext({ content: [] });
      uiState.attachedContextId = null;
      uiState.statusBanner = { kind: "info", text: tr("채팅 입력창 컨텍스트 첨부를 해제했습니다.", "Detached from the chat input.") };
    } else {
      await app.updateModelContext({
        content: [{ type: "text", text: snippet }],
      });
      uiState.attachedContextId = ctxId;
      uiState.statusBanner = {
        kind: "info",
        text: tr("채팅 입력창에 결과 컨텍스트를 첨부했습니다. 이제 채팅창에 궁금한 지식을 바로 물어보세요.", "Attached to the chat input. Ask your question in chat."),
      };
    }
    render();
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    render();
  }
}

/** Calls a review tool that returns a UI payload; the tool's text becomes the banner. */
async function callReviewTool(name: string, args: Record<string, unknown>, fallbackError: string): Promise<boolean> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    const text = (res.content?.[0] as { text?: string } | undefined)?.text;
    if (res.isError) {
      uiState.statusBanner = { kind: "error", text: text ?? fallbackError };
      renderWithScrollPreserve();
      return false;
    }
    uiState.statusBanner = { kind: "success", text: text ?? tr("반영했습니다.", "Done.") };
    applyPayload(res.structuredContent);
    return true;
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    renderWithScrollPreserve();
    return false;
  }
}

async function updateCommitment(
  id: string,
  action: "accept" | "drop" | "edit_target",
  value?: number | [number, number],
): Promise<void> {
  if (!id || uiState.commitBusyId) return;
  const all = [...(uiState.payload?.review?.commitments?.proposed ?? []), ...(uiState.payload?.review?.commitments?.upcoming ?? [])];
  const current = all.find((c) => c.id === id);
  const args: Record<string, unknown> = { id, action };
  if (action === "edit_target" && current && value !== undefined) args.target = { op: current.target.op, value };
  uiState.commitBusyId = id;
  renderWithScrollPreserve();
  const ok = await callReviewTool("fitnmeal_update_commitment", args, tr("약속을 바꾸지 못했습니다.", "Couldn't change the commitment."));
  uiState.commitBusyId = null;
  if (ok && action === "edit_target") uiState.editingCommitmentId = null;
  renderWithScrollPreserve();
  // Keep keyboard users near what they acted on: the row may have moved (accept) or gone (drop).
  focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`, `[data-commit-id="${CSS.escape(id)}"]`, ".wb-title");
}

function buildAnalysisPrompt(): string {
  const active = uiState.payload?.activeDataset;
  const personaName = PERSONA_LABELS[uiState.selectedPersona];
  const skillName =
    uiState.selectedPersona === "trainer"
      ? "fitnmeal-trainer"
      : uiState.selectedPersona === "nutrition"
        ? "fitnmeal-nutrition"
        : "fitnmeal-overview";

  const offered = focusOptionsFor(uiState.selectedPersona);
  const focusLabels = offered.filter((f) => uiState.selectedFocus.has(f.id)).map((f) => f.label);
  const note = uiState.customNote.trim();

  const review = offered.some((f) => uiState.selectedFocus.has(f.id) && REVIEW_FOCUS_IDS.has(f.id));
  if (getLocale() === "en") {
    return [
      `[Fit&Meal Workbench analysis request]`,
      `- Coach: ${personaName} (apply the ${skillName} skill)`,
      `- Dataset: ${active?.filename ?? "active dataset"} (${active?.period ?? ""})`,
      `- Focus: ${focusLabels.length ? focusLabels.join(", ") : "overall review and action plan"}`,
      note ? `- User's note: ${note}` : "",
      "",
      `Instructions: read the active CSV aggregates and the profile with the \`fitnmeal_get_active_context\` tool, analyze them and answer in English. When done, call \`fitnmeal_save_insight\` (with 2–4 follow-up domain-knowledge questions, in English) and \`open_fitnmeal_workbench(tab="insights")\` so the side-panel card updates too.`,
      review
        ? `Monthly review: start from the grades, based on \`monthlyReview\` in the response (last month's commitment grades · monthly trends · goal pace · suggested_metrics). For next month, pick only 1–3 metrics from \`metricCatalog\` and put them in \`commitments\` of \`fitnmeal_save_insight\`; the user picks which to keep in the workbench.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `[Fit&Meal Workbench 분석 요청]`,
    `- 페르소나: ${personaName} (${skillName} 스킬 기준 적용)`,
    `- 대상 데이터셋: ${active?.filename ?? "활성 데이터셋"} (${active?.period ?? ""})`,
    `- 중점 분석 항목: ${focusLabels.length ? focusLabels.join(", ") : "전반적 진단 및 실행 플랜"}`,
    note ? `- 사용자 추가 메모: ${note}` : "",
    "",
    `지침: \`fitnmeal_get_active_context\` 도구로 활성 CSV 집계와 프로필을 읽고 분석해 답변해 주세요. 답변을 마친 뒤 \`fitnmeal_save_insight\`(후속 도메인 지식 질문 2~4개 포함)와 \`open_fitnmeal_workbench(tab="insights")\`를 호출해 사이드 패널 카드도 업데이트해 주세요.`,
    review
      ? `월간 회고: 응답의 \`monthlyReview\`(지난달 약속 채점 · 월별 추세 · 목표 페이스 · suggested_metrics)를 근거로 채점 결과부터 이야기해 주세요. 다음 달 약속은 \`metricCatalog\`의 지표로 1~3개만 골라 \`fitnmeal_save_insight\`의 \`commitments\`에 넣어 주세요. 사용자가 워크벤치에서 골라 담습니다.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** render() replaces the whole tree, so restore focus to the first matching element that is visible. */
function focusAfterRender(...selectors: string[]): void {
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.getClientRects().length > 0) {
      el.focus({ preventScroll: true });
      return;
    }
  }
}

/** Switches the 개요 toggle (and the 자세히 tab) and saves it like the sidebar preference. */
function setOverviewMode(mode: OverviewMode, view?: OverviewView): void {
  const changed = mode !== uiState.overviewMode || (view !== undefined && view !== uiState.overviewView);
  uiState.overviewMode = mode;
  if (view) uiState.overviewView = view;
  if (!changed) return;
  void app
    .callServerTool({ name: "fitnmeal_save_prefs", arguments: { overviewMode: mode, detailTab: uiState.overviewView } })
    .catch(() => {
      // The choice still applies for this session.
    });
}

function navTitle(tab: TabId, view?: OverviewView): string {
  if (tab === "overview") {
    if (!view) return tr("개요", "Overview");
    return `${tr("자세히 보기", "In detail")} · ${OVERVIEW_VIEWS.find((v) => v.id === view)?.title ?? ""}`;
  }
  return {
    review: tr("이달의 약속", "Monthly commitments"),
    analyze: tr("에이전트 분석", "Agent analysis"),
    insights: tr("인사이트 & 질문", "Insights & questions"),
    profile: tr("프로필", "Profile"),
  }[tab];
}

function navigateTo(tab: TabId, view?: OverviewView): void {
  if (uiState.activeTab === "profile" && tab !== "profile" && uiState.profileDraft?.dirty) {
    uiState.pendingNav = { tab, view };
    uiState.navOpen = false;
    uiState.railPeek = false;
    renderWithScrollPreserve();
    focusAfterRender('[data-pf-guard="save"]');
    return;
  }
  const prevKey = navKey(uiState.activeTab);
  const wasPanelOpen = uiState.navOpen;
  uiState.activeTab = tab;
  if (tab === "overview" && view) setOverviewMode("detail", view);
  uiState.navOpen = false;
  uiState.railPeek = false;
  const nextKey = navKey(tab);

  if (nextKey === prevKey) {
    renderWithScrollPreserve();
  } else {
    render();
    window.scrollTo({ top: 0 });
  }
  const navSel = `[data-nav="${nextKey}"]`;
  if (wasPanelOpen) focusAfterRender("#wb-menu-btn", navSel);
  else focusAfterRender(navSel, "#wb-menu-btn");
}

function setNavOpen(open: boolean): void {
  uiState.navOpen = open;
  renderWithScrollPreserve();
  if (open) focusAfterRender('.wb-nav [aria-current="page"]', ".wb-nav .nav-item");
  else focusAfterRender("#wb-menu-btn");
}

/* ─── Sidebar mode ─────────────────────────────────────────────
   The mode depends on the workbench width band, the saved preference and the temporary peek,
   so it is computed here and written to .wb-shell[data-mode] (see styles.css). */

const LAYOUT_MID_MIN = 680;
const LAYOUT_WIDE_MIN = 1080;
let lastSidebarMode: SidebarMode | null = null;

function layoutBand(): "narrow" | "mid" | "wide" {
  const root = document.getElementById("app");
  if (!root) return "wide";
  const cs = getComputedStyle(root);
  const width = root.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return width >= LAYOUT_WIDE_MIN ? "wide" : width >= LAYOUT_MID_MIN ? "mid" : "narrow";
}

function sidebarMode(): SidebarMode {
  const band = layoutBand();
  if (band === "narrow") return "panel";
  if (band === "mid") return uiState.railPeek ? "peek" : "rail";
  return uiState.sidebarPref === "rail" ? "rail" : "expanded";
}

function toggleSidebar(): void {
  const band = layoutBand();
  if (band === "narrow") {
    setNavOpen(!uiState.navOpen);
    return;
  }
  if (band === "mid") {
    uiState.railPeek = !uiState.railPeek;
  } else {
    uiState.sidebarPref = uiState.sidebarPref === "rail" ? "expanded" : "rail";
    void app
      .callServerTool({ name: "fitnmeal_save_prefs", arguments: { sidebar: uiState.sidebarPref } })
      .catch(() => {
        // Layout already applied; it just won't persist this time.
      });
  }
  renderWithScrollPreserve();
  focusAfterRender("[data-sidebar-toggle]");
}

function closeRailPeek(focusToggle: boolean): void {
  if (!uiState.railPeek) return;
  uiState.railPeek = false;
  renderWithScrollPreserve();
  if (focusToggle) focusAfterRender("[data-sidebar-toggle]");
}

// Re-render only when the width band flips the mode (rail ↔ panel ↔ expanded), not on every resize.
new ResizeObserver(() => {
  if (lastSidebarMode === null) return;
  const band = layoutBand();
  if (band !== "mid") uiState.railPeek = false;
  if (band !== "narrow") uiState.navOpen = false;
  if (sidebarMode() !== lastSidebarMode) renderWithScrollPreserve();
}).observe(document.getElementById("app") ?? document.documentElement);

// Peek closes on any pointer press outside the sidebar (popovers count as inside: they belong to it).
document.addEventListener("pointerdown", (e) => {
  if (!uiState.railPeek) return;
  const target = e.target as Element | null;
  if (target?.closest("#wb-sidebar, .wb-popover")) return;
  closeRailPeek(false);
});

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || el.closest("input, textarea, select, [contenteditable='true']")));
}

document.addEventListener("keydown", (e) => {
  // Esc closes the innermost layer first: an open popover or dialog handles it natively.
  const layerOpen = Boolean(uiState.openPopover || document.querySelector("dialog[open]"));

  if (e.key === "Escape") {
    if (layerOpen) return;
    if (uiState.navOpen) setNavOpen(false);
    else if (uiState.railPeek) closeRailPeek(true);
    return;
  }

  // "[" toggles the sidebar (code-based, so it works on Korean layouts too).
  if (e.code !== "BracketLeft" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
  if (layerOpen || isTypingTarget(e.target)) return;
  e.preventDefault();
  toggleSidebar();
});

/* ─── Window-wide CSV drop ────────────────────────────────────
   Registered once at module load: bindEvents() runs on every render and would stack listeners.
   Preventing the default everywhere also stops a file dropped outside a drop target from
   navigating the iframe away from the app. The overlay lives outside the render tree. */

const dropOverlay = document.createElement("div");
dropOverlay.className = "drop-overlay";
dropOverlay.hidden = true;
dropOverlay.innerHTML = `
  <div class="drop-overlay-label">
    ${icons.upload()}
    <strong class="drop-overlay-title"></strong>
    <span class="drop-overlay-sub"></span>
  </div>
`;
document.body.appendChild(dropOverlay);

let dragDepth = 0;

function dragHasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

/** Keep the label next to the pointer: in an auto-resized iframe the viewport centre may be off screen. */
function positionDropLabel(clientY: number): void {
  const label = dropOverlay.querySelector<HTMLElement>(".drop-overlay-label");
  if (!label) return;
  const box = dropOverlay.getBoundingClientRect();
  const half = label.offsetHeight / 2;
  const y = Math.max(half + 12, Math.min(clientY - box.top, box.height - half - 12));
  label.style.top = `${Math.round(y - half)}px`;
}

function showDropOverlay(clientY: number): void {
  if (dropOverlay.hidden) {
    const active = uiState.payload?.activeDataset;
    const title = dropOverlay.querySelector(".drop-overlay-title");
    const sub = dropOverlay.querySelector(".drop-overlay-sub");
    if (title) title.textContent = active ? tr("놓으면 활성 데이터를 교체합니다", "Drop to replace the active data") : tr("놓으면 CSV를 불러옵니다", "Drop to load the CSV");
    if (sub) {
      const view = uiState.activeTab === "overview" ? overviewTitle() : null;
      sub.textContent = active
        ? tr(`보던 화면${view ? `(${view})` : ""}은 그대로 유지됩니다`, `You'll stay on this screen${view ? ` (${view})` : ""}`)
        : tr("Fit&Meal 월간 CSV (.csv)", "Fit&Meal monthly CSV (.csv)");
    }
    closePopovers();
    dropOverlay.hidden = false;
  }
  positionDropLabel(clientY);
}

function hideDropOverlay(): void {
  dragDepth = 0;
  dropOverlay.hidden = true;
}

async function handleDroppedFiles(files: FileList | undefined): Promise<void> {
  const list = Array.from(files ?? []);
  const file = list[0];
  if (!file) return;
  if (uiState.busyMessage) {
    uiState.statusBanner = { kind: "error", text: tr("이미 다른 CSV를 불러오는 중입니다. 끝난 뒤 다시 놓아 주세요.", "Another CSV is already loading. Drop it again once that's done.") };
    renderWithScrollPreserve();
    return;
  }
  if (!/\.csv$/i.test(file.name)) {
    uiState.statusBanner = { kind: "error", text: tr(`CSV 파일만 불러올 수 있습니다 (${file.name}).`, `Only CSV files can be loaded (${file.name}).`) };
    renderWithScrollPreserve();
    return;
  }
  const note = list.length > 1 ? tr("여러 파일 중 첫 번째 파일만 불러왔습니다.", "Only the first of the files was loaded.") : undefined;
  const text = await file.text();
  await handleCsvUpload(file.name, text, note);
}

document.addEventListener("dragenter", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  showDropOverlay(e.clientY);
});

document.addEventListener("dragover", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  showDropOverlay(e.clientY);
});

document.addEventListener("dragleave", (e) => {
  if (!dragHasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) hideDropOverlay();
});

document.addEventListener("drop", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  hideDropOverlay();
  void handleDroppedFiles(e.dataTransfer?.files);
});

function bindEvents(): void {
  document.getElementById("dismiss-status-btn")?.addEventListener("click", () => {
    uiState.statusBanner = null;
    render();
  });

  document.querySelectorAll<HTMLElement>(".wb-popover").forEach(bindPopover);

  document.querySelectorAll<HTMLButtonElement>("[data-dataset-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const datasetId = btn.dataset.datasetId ?? "";
      closePopovers();
      if (datasetId === uiState.payload?.activeDataset?.id) {
        focusAfterRender('[data-popover-trigger="file"]');
        return;
      }
      stopBriefingPolling();
      try {
        const res = await app.callServerTool({ name: "fitnmeal_select_dataset", arguments: { datasetId } });
        if (res.isError) {
          const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("데이터셋을 전환하지 못했습니다.", "Couldn't switch datasets.");
          uiState.statusBanner = { kind: "error", text: msg };
          render();
          return;
        }
        uiState.selectedDate = null;
        uiState.selectedExercise = null;
        applyPayload(res.structuredContent);
        focusAfterRender('[data-popover-trigger="file"]');
      } catch (err) {
        uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
        render();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-dataset-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const datasetId = btn.dataset.datasetDelete ?? "";
      uiState.confirmDeleteDatasetId = datasetId;
      renderWithScrollPreserve();
      focusAfterRender(`[data-dataset-delete-cancel="${CSS.escape(datasetId)}"]`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-dataset-delete-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const datasetId = btn.dataset.datasetDeleteCancel ?? "";
      uiState.confirmDeleteDatasetId = null;
      renderWithScrollPreserve();
      focusAfterRender(`[data-dataset-delete="${CSS.escape(datasetId)}"]`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-dataset-delete-confirm]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const datasetId = btn.dataset.datasetDeleteConfirm ?? "";
      const deleted = uiState.payload?.datasets.find((d) => d.id === datasetId);
      const wasActive = datasetId === uiState.payload?.activeDataset?.id;
      btn.disabled = true;
      try {
        const res = await app.callServerTool({ name: "fitnmeal_delete_dataset", arguments: { datasetId } });
        uiState.confirmDeleteDatasetId = null;
        if (res.isError) {
          const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("데이터를 삭제하지 못했습니다.", "Couldn't delete the data.");
          uiState.statusBanner = { kind: "error", text: msg };
          renderWithScrollPreserve();
          return;
        }
        if (wasActive) {
          stopBriefingPolling();
          uiState.selectedDate = null;
          uiState.selectedExercise = null;
        }
        const next = res.structuredContent as WorkbenchPayload | undefined;
        // Keep the popover open while other datasets remain so several can be removed in a row.
        if (!next?.datasets?.length) closePopovers();
        uiState.statusBanner = { kind: "success", text: deleted ? tr(`‘${deleted.filename}’ 데이터를 삭제했습니다.`, `Deleted ‘${deleted.filename}’.`) : tr("데이터를 삭제했습니다.", "Data deleted.") };
        applyPayload(res.structuredContent);
        focusAfterRender(".wb-popover [data-dataset-delete]", ".wb-popover [data-csv-pick]", '[data-popover-trigger="file"]');
      } catch (err) {
        uiState.confirmDeleteDatasetId = null;
        uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
        renderWithScrollPreserve();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-briefing-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const model = btn.dataset.briefingModel as BriefingModel;
      uiState.briefingModel = model;
      renderWithScrollPreserve();
      try {
        await app.callServerTool({
          name: "fitnmeal_save_prefs",
          arguments: { briefingModel: model },
        });
      } catch {
        // Keep UI selection
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-briefing-effort]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const effort = btn.dataset.briefingEffort as BriefingEffort;
      uiState.briefingEffort = effort;
      renderWithScrollPreserve();
      try {
        await app.callServerTool({
          name: "fitnmeal_save_prefs",
          arguments: { briefingEffort: effort },
        });
      } catch {
        // Keep UI selection
      }
    });
  });

  document.getElementById("generate-briefing-btn")?.addEventListener("click", () => {
    const active = uiState.payload?.activeDataset;
    if (active) {
      void triggerAiBriefing(active, true);
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-language]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pref = btn.dataset.language as LanguagePref;
      if (pref === uiState.language) return;
      uiState.language = pref;
      setLocale(resolveLocale(pref, hostLocale()));
      render();
      void saveLanguage(pref);
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".theme-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.theme as ThemeMode;
      applyThemeMode(mode);
      render();
      try {
        await app.callServerTool({ name: "fitnmeal_save_prefs", arguments: { theme: mode } });
      } catch {
        // Theme is already applied visually
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.getAttribute("aria-disabled") === "true") {
        uiState.statusBanner = { kind: "info", text: tr("먼저 CSV를 불러와 주세요. 불러오면 이 메뉴가 열립니다.", "Load a CSV first; this menu opens once you do.") };
        renderWithScrollPreserve();
        focusAfterRender("[data-csv-pick]");
        return;
      }
      const key = btn.dataset.nav ?? "";
      const [tab, view] = key.split(":") as [TabId, OverviewView | undefined];
      navigateTo(tab, view);
    });
  });


  document.querySelector<HTMLButtonElement>("[data-sidebar-toggle]")?.addEventListener("click", toggleSidebar);

  document.getElementById("wb-menu-btn")?.addEventListener("click", () => {
    setNavOpen(!uiState.navOpen);
  });

  document.getElementById("go-analyze-btn")?.addEventListener("click", () => {
    uiState.activeTab = "analyze";
    render();
  });

  document.getElementById("toggle-hygiene-btn")?.addEventListener("click", () => {
    uiState.hygieneExpanded = !uiState.hygieneExpanded;
    renderWithScrollPreserve();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-fb-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.feedbackFilter = btn.dataset.fbFilter as FeedbackFilter;
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-launch-coach]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const persona = (btn.dataset.launchCoach as PersonaId) || "overview";
      uiState.activeTab = "analyze";
      uiState.selectedPersona = persona;
      uiState.selectedFocus = defaultFocusForPersona(persona);
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-rhythm-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.mealRhythmMode = btn.dataset.rhythmMode as "date" | "weekday";
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-heatmap-axis]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.heatmapAxis = btn.dataset.heatmapAxis as "type" | "style";
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-split-metric]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.splitMetric = btn.dataset.splitMetric as "sets" | "volume";
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-ex-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.exerciseBodyFilter = btn.dataset.exFilter || ALL_BODY_PARTS;
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-ex-select]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.selectedExercise = btn.dataset.exSelect || null;
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<Element>("[data-select-date]").forEach((el) => {
    el.addEventListener("click", () => {
      const dt = (el as HTMLElement).dataset.selectDate;
      if (!dt) return;
      toggleSelectedDate(dt);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-inspector-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const dt = btn.dataset.inspectorStep;
      if (!dt) return;
      uiState.selectedDate = dt;
      renderWithScrollPreserve();
    });
  });

  document.getElementById("close-inspector-btn")?.addEventListener("click", () => {
    uiState.selectedDate = null;
    renderWithScrollPreserve();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-csv-pick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.parentElement?.querySelector<HTMLInputElement>("[data-csv-input]")?.click();
    });
  });

  document.querySelectorAll<HTMLElement>("[data-popover-trigger]").forEach((trigger) => {
    // Runs before the popovertarget toggle, so placement knows which trigger was used.
    trigger.addEventListener("click", () => {
      uiState.popoverAnchor = trigger.dataset.popoverAnchor ?? null;
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-csv-input]").forEach((input) => {
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      closePopovers();
      const text = await file.text();
      await handleCsvUpload(file.name, text);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const preset = btn.dataset.preset as "local_latest";
      closePopovers();
      await handlePresetLoad(preset);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-persona]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.persona as PersonaId;
      uiState.selectedPersona = p;
      uiState.selectedFocus = defaultFocusForPersona(p);
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-focus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.focus!;
      if (uiState.selectedFocus.has(id)) {
        uiState.selectedFocus.delete(id);
      } else {
        uiState.selectedFocus.add(id);
      }
      render();
    });
  });

  document.getElementById("custom-note-input")?.addEventListener("input", (e) => {
    uiState.customNote = (e.target as HTMLInputElement).value;
  });

  // Only analysis requests produce an insight, so only they start the wait (not follow-up questions).
  document.getElementById("run-analysis-btn")?.addEventListener("click", async () => {
    if (await sendPromptToChat(buildAnalysisPrompt(), "current")) {
      startInsightWait();
      renderWithScrollPreserve();
    }
  });

  document.getElementById("run-analysis-new-btn")?.addEventListener("click", async () => {
    if (await sendPromptToChat(buildAnalysisPrompt(), "new")) {
      startInsightWait();
      renderWithScrollPreserve();
    }
  });

  document.querySelector<HTMLButtonElement>("[data-stop-wait]")?.addEventListener("click", () => {
    stopInsightWait();
    renderWithScrollPreserve();
    focusAfterRender("#run-analysis-btn");
  });

  document.querySelector<HTMLButtonElement>("[data-banner-action]")?.addEventListener("click", (e) => {
    const tab = (e.currentTarget as HTMLElement).dataset.bannerAction as TabId;
    uiState.statusBanner = null;
    navigateTo(tab);
  });

  document.querySelectorAll<HTMLButtonElement>("[data-attach-ctx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.attachCtx!;
      const snippet = btn.dataset.snippet!;
      await toggleModelContext(id, snippet);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-insight-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.insightToggle!;
      if (!uiState.expandedInsights.delete(id)) uiState.expandedInsights.add(id);
      renderWithScrollPreserve();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-insight-ask]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.insightAsk!;
      const opening = !uiState.askOpenInsights.has(id);
      if (opening) uiState.askOpenInsights.add(id);
      else uiState.askOpenInsights.delete(id);
      renderWithScrollPreserve();
      if (opening) focusAfterRender(`[data-qa-input="${CSS.escape(id)}"]`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-delete-insight]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const insightId = btn.dataset.deleteInsight!;
      const res = await app.callServerTool({ name: "fitnmeal_delete_insight", arguments: { insightId } });
      if (!res.isError) applyPayload(res.structuredContent);
    });
  });

  document.querySelectorAll<HTMLInputElement>("[data-qa-input]").forEach((input) => {
    input.addEventListener("input", () => {
      uiState.questionDrafts.set(input.dataset.qaInput!, input.value);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-ask-chip]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const insId = btn.dataset.askChip!;
      const question = btn.dataset.question!;
      const insight = uiState.payload?.insights.find((i) => i.id === insId);
      const prompt = insight
        ? tr(
            `[이전 분석 컨텍스트: ${insight.title}]\n${insight.contextSnippet}\n\n후속 지식 질문: ${question}`,
            `[Earlier analysis: ${insight.title}]\n${insight.contextSnippet}\n\nFollow-up question (answer in English): ${question}`,
          )
        : question;
      await sendPromptToChat(prompt, "current");
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-qa-send]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const insId = btn.dataset.qaSend!;
      const target = (btn.dataset.target as "current" | "new") || "current";
      const q = (uiState.questionDrafts.get(insId) ?? "").trim();
      if (!q) {
        uiState.statusBanner = { kind: "error", text: tr("질문 내용을 입력해 주세요.", "Type a question first.") };
        render();
        return;
      }
      const insight = uiState.payload?.insights.find((i) => i.id === insId);
      const prompt = insight
        ? tr(
            `[이전 분석 컨텍스트: ${insight.title}]\n${insight.contextSnippet}\n\n후속 지식 질문: ${q}`,
            `[Earlier analysis: ${insight.title}]\n${insight.contextSnippet}\n\nFollow-up question (answer in English): ${q}`,
          )
        : q;
      uiState.questionDrafts.set(insId, "");
      await sendPromptToChat(prompt, target);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-ov-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.ovMode as OverviewMode;
      if (mode === uiState.overviewMode) return;
      setOverviewMode(mode);
      render();
      window.scrollTo({ top: 0 });
      focusAfterRender(`[data-ov-mode="${mode}"]`);
    });
  });

  const tabButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-ov-tab]")];
  tabButtons.forEach((btn, i) => {
    btn.addEventListener("click", () => {
      const view = btn.dataset.ovTab as OverviewView;
      if (view === uiState.overviewView) return;
      setOverviewMode("detail", view);
      render();
      window.scrollTo({ top: 0 });
      focusAfterRender(`[data-ov-tab="${view}"]`);
    });
    btn.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      const next = e.key === "Home" ? 0 : e.key === "End" ? tabButtons.length - 1 : (i + step + tabButtons.length) % tabButtons.length;
      tabButtons[next].click();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-detail-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [view, anchor] = (btn.dataset.detailJump ?? "").split("#") as [OverviewView, string | undefined];
      setOverviewMode("detail", view);
      render();
      const target = anchor ? document.getElementById(anchor) : null;
      if (target) {
        target.scrollIntoView({ block: "start" });
        focusAfterRender(`#${CSS.escape(anchor ?? "")} .step-question`, `[data-ov-tab="${view}"]`);
      } else {
        window.scrollTo({ top: 0 });
        focusAfterRender(`[data-ov-tab="${view}"]`);
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-review-coach]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.activeTab = "analyze";
      uiState.selectedPersona = "overview";
      uiState.selectedFocus = new Set(["action_review", "goal_pace", "monthly_top3"]);
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
      focusAfterRender("#run-analysis-btn", ".wb-title");
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-adopt-metric]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const metric = btn.dataset.adoptMetric ?? "";
      if (!metric || uiState.adoptBusyMetric) return;
      uiState.adoptBusyMetric = metric;
      renderWithScrollPreserve();
      await callReviewTool("fitnmeal_adopt_suggestion", { metric, reason: btn.dataset.adoptReason || undefined }, tr("약속을 담지 못했습니다.", "Couldn't add the commitment."));
      uiState.adoptBusyMetric = null;
      renderWithScrollPreserve();
      // The adopted pick leaves the list; keep focus near it.
      focusAfterRender("[data-adopt-metric]", '[data-card="commitments"] [data-nav="review"]', ".wb-title");
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-commit-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.commitAction as "accept" | "drop";
      void updateCommitment(btn.dataset.commitId ?? "", action);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-commit-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.editingCommitmentId = btn.dataset.commitEdit ?? null;
      renderWithScrollPreserve();
      focusAfterRender(`[data-commit-edit-value="${CSS.escape(uiState.editingCommitmentId ?? "")}"]`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-commit-edit-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.commitEditCancel ?? "";
      uiState.editingCommitmentId = null;
      renderWithScrollPreserve();
      focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`);
    });
  });

  const saveCommitEdit = (id: string) => {
    const inputs = [...document.querySelectorAll<HTMLInputElement>(`[data-commit-edit-value="${CSS.escape(id)}"]`)];
    const values = inputs.map((i) => Number(i.value));
    if (!values.length || values.some((v) => !Number.isFinite(v) || inputs.some((i) => i.value.trim() === ""))) {
      uiState.statusBanner = { kind: "error", text: tr("목표는 숫자로 입력해 주세요.", "Enter the target as a number.") };
      renderWithScrollPreserve();
      return;
    }
    void updateCommitment(id, "edit_target", values.length === 2 ? [values[0], values[1]] : values[0]);
  };
  document.querySelectorAll<HTMLButtonElement>("[data-commit-edit-save]").forEach((btn) => {
    btn.addEventListener("click", () => saveCommitEdit(btn.dataset.commitEditSave ?? ""));
  });
  document.querySelectorAll<HTMLInputElement>("[data-commit-edit-value]").forEach((input) => {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveCommitEdit(input.dataset.commitEditValue ?? "");
      } else if (e.key === "Escape") {
        e.preventDefault();
        const id = input.dataset.commitEditValue ?? "";
        uiState.editingCommitmentId = null;
        renderWithScrollPreserve();
        focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`);
      }
    });
  });

  document.querySelector<HTMLButtonElement>("[data-history-replace]")?.addEventListener("click", () => {
    uiState.confirmReplaceHistory = true;
    renderWithScrollPreserve();
    focusAfterRender("[data-history-replace-confirm]");
  });
  document.querySelector<HTMLButtonElement>("[data-history-replace-cancel]")?.addEventListener("click", () => {
    uiState.confirmReplaceHistory = false;
    renderWithScrollPreserve();
    focusAfterRender("[data-history-replace]");
  });
  document.querySelector<HTMLButtonElement>("[data-history-replace-confirm]")?.addEventListener("click", (e) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    void callReviewTool("fitnmeal_replace_history_month", {}, tr("월간 기록을 저장하지 못했습니다.", "Couldn't save the monthly record."));
  });

  document.querySelector<HTMLButtonElement>("[data-history-reset]")?.addEventListener("click", () => {
    uiState.confirmResetHistory = true;
    renderWithScrollPreserve();
    focusAfterRender("[data-history-reset-cancel]");
  });
  document.querySelector<HTMLButtonElement>("[data-history-reset-cancel]")?.addEventListener("click", () => {
    uiState.confirmResetHistory = false;
    renderWithScrollPreserve();
    focusAfterRender("[data-history-reset]");
  });
  document.querySelector<HTMLButtonElement>("[data-history-reset-confirm]")?.addEventListener("click", (e) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    uiState.confirmResetHistory = false;
    closePopovers();
    void callReviewTool("fitnmeal_reset_history", { confirm: true }, tr("기록을 초기화하지 못했습니다.", "Couldn't reset the records."));
  });

  document.querySelectorAll<HTMLButtonElement>("[data-goto-profile]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const section = btn.dataset.gotoProfile as "body" | "training" | "diet" | "daily_log";
      navigateTo("profile");
      if (uiState.activeTab !== "profile" || !uiState.profileDraft) return;
      uiState.profileDraft.openSections.add(section);
      renderWithScrollPreserve();
      const sec = document.getElementById(`pf-sec-${section}`);
      sec?.scrollIntoView({ block: "start" });
      sec?.querySelector<HTMLElement>("input, button.sub-seg-btn")?.focus({ preventScroll: true });
    });
  });

  if (uiState.profileDraft && uiState.activeTab === "profile") {
    bindProfileScreen(uiState.profileDraft, {
      rerender: renderWithScrollPreserve,
      save: () => void saveProfileDraft(),
      switchMode: switchProfileMode,
      guard: (action) => void resolveProfileGuard(action),
      reload: () => {
        uiState.profileDraft = freshDraft(uiState.payload, uiState.profileDraft);
        renderWithScrollPreserve();
      },
    });
  }
}

function toggleSelectedDate(dt: string): void {
  const next = uiState.selectedDate === dt ? null : dt;
  uiState.selectedDate = next;
  renderWithScrollPreserve();
}

function setupInteractiveChartListeners(): void {
  const root = document.getElementById("app");
  if (!root) return;

  let tooltip = document.getElementById("chart-tooltip") as HTMLDivElement | null;
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = "chart-tooltip";
    tooltip.className = "chart-tooltip";
    tooltip.setAttribute("role", "tooltip");
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
  }

  const hideTooltip = () => {
    if (tooltip) tooltip.hidden = true;
  };

  const positionTooltip = (clientX: number, clientY: number) => {
    if (!tooltip || tooltip.hidden) return;
    const pad = 12;
    const rect = tooltip.getBoundingClientRect();
    let left = clientX + 14;
    let top = clientY - rect.height - 12;
    if (left + rect.width + pad > window.innerWidth) {
      left = Math.max(pad, clientX - rect.width - 14);
    }
    if (top < pad) {
      top = Math.min(window.innerHeight - rect.height - pad, clientY + 18);
    }
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const showTooltipFor = (target: HTMLElement, x: number, y: number) => {
    if (!tooltip) return;
    const title = target.dataset.tipTitle;
    const body = target.dataset.tipBody ?? "";
    if (!title) return;
    const linesHtml = body
      .split("\n")
      .filter(Boolean)
      .map((line) => `<div class="tip-line">${esc(line)}</div>`)
      .join("");
    tooltip.innerHTML = `<div class="tip-title">${esc(title)}</div>${linesHtml}`;
    tooltip.hidden = false;
    positionTooltip(x, y);
  };

  const updateCrosshair = (target: HTMLElement | null) => {
    const line = document.getElementById("timeline-crosshair");
    if (!line) return;
    const xVal = target?.dataset.tlX;
    if (xVal) {
      line.setAttribute("x1", xVal);
      line.setAttribute("x2", xVal);
      line.setAttribute("opacity", "1");
    } else {
      line.setAttribute("opacity", "0");
    }
  };

  root.addEventListener("pointerover", (e) => {
    const rawTarget = e.target as Element | null;
    const tipTarget = rawTarget?.closest?.("[data-tip-title]") as HTMLElement | null;
    if (tipTarget) {
      showTooltipFor(tipTarget, e.clientX, e.clientY);
    }
    const colTarget = rawTarget?.closest?.("[data-tl-x]") as HTMLElement | null;
    if (colTarget) {
      updateCrosshair(colTarget);
    }
  });

  root.addEventListener("pointermove", (e) => {
    if (tooltip && !tooltip.hidden) {
      positionTooltip(e.clientX, e.clientY);
    }
  });

  root.addEventListener("pointerout", (e) => {
    const rawTarget = e.target as Element | null;
    const related = e.relatedTarget as Element | null;
    const leavingTip = rawTarget?.closest?.("[data-tip-title]");
    if (leavingTip && !related?.closest?.("[data-tip-title]")) {
      hideTooltip();
    }
    const leavingCol = rawTarget?.closest?.(".master-tl-svg");
    if (leavingCol && !related?.closest?.(".master-tl-svg")) {
      updateCrosshair(null);
    }
  });

  root.addEventListener("focusin", (e) => {
    const tipTarget = (e.target as Element | null)?.closest?.("[data-tip-title]") as HTMLElement | null;
    if (tipTarget) {
      const r = tipTarget.getBoundingClientRect();
      showTooltipFor(tipTarget, r.left + r.width / 2, r.top);
    }
    const colTarget = (e.target as Element | null)?.closest?.("[data-tl-x]") as HTMLElement | null;
    if (colTarget) {
      updateCrosshair(colTarget);
    }
  });

  root.addEventListener("focusout", () => {
    hideTooltip();
    updateCrosshair(null);
  });

  // Keyboard activation for interactive SVG elements (role="button", not native <button>)
  root.addEventListener("keydown", (e) => {
    const target = (e.target as Element | null)?.closest?.("[data-select-date]") as HTMLElement | null;
    if (!target || target.tagName === "BUTTON") return;
    if (e.key === "Enter") {
      e.preventDefault();
      const dt = target.dataset.selectDate;
      if (dt) {
        toggleSelectedDate(dt);
      }
    } else if (e.key === " ") {
      e.preventDefault();
    }
  });

  root.addEventListener("keyup", (e) => {
    const target = (e.target as Element | null)?.closest?.("[data-select-date]") as HTMLElement | null;
    if (!target || target.tagName === "BUTTON") return;
    if (e.key === " ") {
      const dt = target.dataset.selectDate;
      if (dt) {
        toggleSelectedDate(dt);
      }
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideTooltip();
    }
  });
}

async function boot(): Promise<void> {
  setupInteractiveChartListeners();
  // Register handlers BEFORE connect() so initial tool input/result are never missed
  app.ontoolinput = () => {
    if (!uiState.payload) {
      uiState.busyMessage = tr("워크벤치 데이터를 불러오는 중...", "Loading workbench data…");
      render();
    }
  };

  app.ontoolresult = (result) => {
    uiState.busyMessage = null;
    if (result?.structuredContent) {
      applyPayload(result.structuredContent);
    }
  };

  app.ontoolcancelled = () => {
    uiState.busyMessage = null;
    render();
  };

  app.onhostcontextchanged = (ctx) => {
    const prevLocale = getLocale();
    hostContext = { ...hostContext, ...ctx };
    applyThemeMode(uiState.themeMode);
    if (uiState.language === "auto" && resolveLocale("auto", hostLocale()) !== prevLocale) {
      applyLanguage("auto", uiState.payload?.lang ?? prevLocale);
    }
    render();
  };

  try {
    await app.connect();
    const caps = app.getHostCapabilities();
    canMessage = Boolean(caps?.message);
    canUpdateContext = Boolean(caps?.updateModelContext);
    hostContext = app.getHostContext();
    applyThemeMode(uiState.themeMode);
    setLocale(resolveLocale(uiState.language, hostLocale()));
  } catch (err) {
    uiState.statusBanner = {
      kind: "error",
      text: `${tr("호스트 연결 초기화 실패", "Couldn't connect to the host")}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  render();
}

void boot();
