import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { ALL_BODY_PARTS } from "./charts/index";
import type { Explain } from "./detailView";
import { tr, type LanguagePref, type Locale } from "./i18n";
import type { ViewStoryBundle } from "./insightsEngine";
import { monthLabel, type MonthlyReview, type ReviewContext } from "./monthlyReview";
import { createDraft, type Memos, type ProfileData, type ProfileDraft } from "./profileForm";

export type ThemeMode = "system" | "light" | "dark";
export type TabId = "overview" | "review" | "analyze" | "insights" | "profile";
/** 개요 toggle (docs/workbench.html#glance): 한눈에 (glance) or 자세히 (detail). */
export type OverviewMode = "glance" | "detail";
export type PersonaId = "trainer" | "nutrition" | "overview";
/** The 자세히 tab. "comprehensive" is shown as 체중. */
export type OverviewView = "comprehensive" | "workout" | "diet";
export type FeedbackFilter = "all" | "sleep_fatigue" | "immune_illness" | "stress" | "skin_atopic";
export type BriefingModel = "off" | "flash" | "pro";
export type BriefingEffort = "low" | "medium" | "high";
export type SidebarPref = "expanded" | "rail";
export type SidebarMode = "panel" | "rail" | "peek" | "expanded";
export type PopoverId = "file" | "settings";

export interface StatusBanner {
  kind: "info" | "success" | "error";
  text: string;
  /** Optional button that navigates (the banner never navigates on its own). */
  action?: { label: string; tab: TabId };
}

export interface DatasetMeta {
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

/** An AI view briefing: since the overview redesign only `conclusions` and `explain` are shown. */
export type AiViewBriefing = Partial<ViewStoryBundle> & { explain?: Record<string, Partial<Explain>> };

export interface DatasetBriefing {
  datasetId: string;
  generatedAt: string;
  glance?: { headline?: string; weight?: string; workout?: string; diet?: string };
  views: {
    comprehensive?: AiViewBriefing;
    workout?: AiViewBriefing;
    diet?: AiViewBriefing;
  };
}

export interface WorkbenchPayload {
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

export interface FocusOption {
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

export const FOCUS_OPTIONS: FocusOption[] = [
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
export const REVIEW_FOCUS_IDS = new Set(["action_review", "goal_pace", "monthly_top3"]);

export const PERSONA_LABELS: Record<PersonaId, string> = {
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

/** 자세히 tabs, in the order of the 한눈에 cards they explain. */
export const OVERVIEW_VIEWS: Array<{ id: OverviewView; title: string }> = [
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

export const BRIEFING_MODEL_OPTIONS: Array<{ id: BriefingModel; label: () => string }> = [
  { id: "off", label: () => tr("사용 안 함", "Off") },
  { id: "flash", label: () => "Gemini Flash" },
  { id: "pro", label: () => "Gemini Pro" },
];

export const BRIEFING_EFFORT_OPTIONS: Array<{ id: BriefingEffort; label: () => string }> = [
  { id: "low", label: () => tr("낮음", "Low") },
  { id: "medium", label: () => tr("보통", "Medium") },
  { id: "high", label: () => tr("높음", "High") },
];

/** Each language is named in itself, so either reader can find theirs. */
export const LANGUAGE_OPTIONS: Array<{ id: LanguagePref; label: () => string }> = [
  { id: "auto", label: () => tr("자동", "Auto") },
  { id: "ko", label: () => "한국어" },
  { id: "en", label: () => "English" },
];

export const LAYOUT_MID_MIN = 680;
export const LAYOUT_WIDE_MIN = 1080;
export const FRESH_INSIGHT_WINDOW_MS = 10 * 60 * 1000;
export const INSIGHT_POLL_MS = 5000;
export const INSIGHT_WAIT_MAX_MS = 10 * 60 * 1000;

export const hostState = {
  hostContext: undefined as McpUiHostContext | undefined,
  canMessage: false,
  canUpdateContext: false,
  lastSidebarMode: null as SidebarMode | null,
};

/** The 분석할 항목 chips a coach offers; only these are shown while that coach is selected. */
export function focusOptionsFor(persona: PersonaId): FocusOption[] {
  return FOCUS_OPTIONS.filter((f) => f.personas.includes(persona));
}

export function defaultFocusForPersona(persona: PersonaId): Set<string> {
  return new Set(focusOptionsFor(persona).map((f) => f.id));
}

export const uiState = {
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

/** `data-nav` value of a sidebar item. "overview:<tab>" (from in-page links) also opens 자세히 on that tab. */
export function navKey(tab: TabId): string {
  return tab;
}

export function navTitle(tab: TabId, view?: OverviewView): string {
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

export function overviewTitle(): string {
  const mode =
    uiState.overviewMode === "glance"
      ? tr("한눈에 보기", "At a glance")
      : `${tr("자세히 보기", "In detail")} · ${OVERVIEW_VIEWS.find((v) => v.id === uiState.overviewView)?.title ?? ""}`;
  const month = uiState.payload?.activeDataset?.month;
  return month ? `${monthLabel(month)} ${mode}` : mode;
}

/** The briefing of the active dataset, or null. */
export function activeBriefing(): DatasetBriefing | null {
  const briefing = uiState.payload?.briefing;
  return briefing && briefing.datasetId === uiState.payload?.activeDataset?.id ? briefing : null;
}

export function reviewContext(): ReviewContext {
  return {
    canMessage: hostState.canMessage,
    editingId: uiState.editingCommitmentId,
    busyId: uiState.commitBusyId,
    historyWrite: uiState.payload?.activeDataset?.historyWrite,
    confirmReplace: uiState.confirmReplaceHistory,
    adoptBusy: uiState.adoptBusyMetric,
  };
}

export function layoutBand(): "narrow" | "mid" | "wide" {
  const root = document.getElementById("app");
  if (!root) return "wide";
  const cs = getComputedStyle(root);
  const width = root.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return width >= LAYOUT_WIDE_MIN ? "wide" : width >= LAYOUT_MID_MIN ? "mid" : "narrow";
}

export function sidebarMode(): SidebarMode {
  const band = layoutBand();
  if (band === "narrow") return "panel";
  if (band === "mid") return uiState.railPeek ? "peek" : "rail";
  return uiState.sidebarPref === "rail" ? "rail" : "expanded";
}

/** New draft from a payload, keeping the screen's view state (mode, expanded sections). */
export function freshDraft(payload: WorkbenchPayload | null, previous?: ProfileDraft | null): ProfileDraft {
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

/** A clean draft follows the file; a dirty one is kept and flags that the file changed outside. */
export function syncProfileDraft(payload: WorkbenchPayload): void {
  const draft = uiState.profileDraft;
  if (!draft || payload.profileMarkdown === draft.baseMarkdown) return;
  if (draft.dirty) {
    draft.externalChange = true;
    return;
  }
  uiState.profileDraft = freshDraft(payload, draft);
}
