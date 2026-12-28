import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { resolveLocale, setLocale, tr, type LanguagePref, type Locale } from "./i18n";
import { errorsFromIssues, firstErrorSelector, sectionOfPath, validateDraft } from "./profileForm";
import { buildBriefingPrompt } from "./prompts";
import { announce, closePopovers, focusAfterRender, getSystemResolvedTheme } from "./shell";
import {
  FRESH_INSIGHT_WINDOW_MS,
  freshDraft,
  hostState,
  INSIGHT_POLL_MS,
  INSIGHT_WAIT_MAX_MS,
  layoutBand,
  navKey,
  syncProfileDraft,
  uiState,
  type BriefingEffort,
  type BriefingModel,
  type DatasetBriefing,
  type DatasetMeta,
  type OverviewMode,
  type OverviewView,
  type SavedInsight,
  type TabId,
  type ThemeMode,
  type WorkbenchPayload,
} from "./state";

export const app = new App({ name: "Fit&Meal Coach", version: "0.2.0" }, {});

export interface RendererHooks {
  render: () => void;
  renderWithScrollPreserve: () => void;
  renderMain: () => void;
  renderMainWithScrollPreserve: () => void;
}

let hooks: RendererHooks = {
  render: () => {},
  renderWithScrollPreserve: () => {},
  renderMain: () => {},
  renderMainWithScrollPreserve: () => {},
};

export function registerRenderer(next: RendererHooks): void {
  hooks = next;
}

let briefingPollTimer: number | null = null;
let insightPollTimer: number | null = null;
let insightPollInFlight = false;

export function applyThemeMode(mode: ThemeMode): void {
  uiState.themeMode = mode;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (mode === "system") {
    const resolved = getSystemResolvedTheme();
    if (meta) meta.setAttribute("content", resolved);
    applyDocumentTheme(resolved);
    if (hostState.hostContext?.styles?.variables) {
      applyHostStyleVariables(hostState.hostContext.styles.variables);
    }
  } else {
    if (meta) meta.setAttribute("content", mode);
    applyDocumentTheme(mode);
    // Clear explicit style colorScheme so the CSS :has(> head > meta[name="color-scheme"]) rule stays aligned
    document.documentElement.style.removeProperty("color-scheme");
  }
}

/** The host's locale (BCP 47), when it reports one; else the browser's. */
export function hostLocale(): string | undefined {
  return hostState.hostContext?.locale || undefined;
}

/**
 * Applies the language setting. When the server's analysis text is in another language (first open,
 * a new host locale, a setting changed elsewhere), reports the locale so the server re-analyzes, and
 * applies the payload it returns.
 */
export function applyLanguage(pref: LanguagePref, serverLang: Locale | undefined): void {
  uiState.language = pref;
  const loc = resolveLocale(pref, hostLocale());
  setLocale(loc);
  if (serverLang && serverLang !== loc && !uiState.languageSyncing) {
    void saveLanguage(pref);
  }
}

export async function saveLanguage(pref: LanguagePref): Promise<void> {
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

export function applyPayload(data: unknown): void {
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
  hooks.render();
}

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
    fresh.length > 1
      ? tr(`${fresh[0].title} 외 ${fresh.length - 1}건`, `${fresh[0].title} and ${fresh.length - 1} more`)
      : fresh[0].title;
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

export function startInsightWait(): void {
  if (!hostState.canMessage) return;
  stopInsightWait();
  uiState.awaitingInsightSince = Date.now();
  insightPollTimer = window.setInterval(() => void pollInsights(), INSIGHT_POLL_MS);
}

export function stopInsightWait(): void {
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
    hooks.renderWithScrollPreserve();
    return;
  }
  insightPollInFlight = true;
  try {
    const checkRes = await app.callServerTool({ name: "fitnmeal_get_insight_ids", arguments: {} });
    const check = checkRes.structuredContent as { insightIds?: string[] } | undefined;
    if (checkRes.isError || !check || !Array.isArray(check.insightIds) || uiState.awaitingInsightSince === null) return;
    const known = uiState.knownInsightIds ?? new Set<string>();
    if (!check.insightIds.some((id) => !known.has(id))) return;

    const res = await app.callServerTool({ name: "open_fitnmeal_workbench", arguments: {} });
    const payload = res.structuredContent as WorkbenchPayload | undefined;
    if (res.isError || !payload || uiState.awaitingInsightSince === null) return;
    const y = window.scrollY;
    applyPayload(payload);
    window.scrollTo(0, y);
  } catch {
    // Transient host/tool error: try again on the next tick.
  } finally {
    insightPollInFlight = false;
  }
}

export function stopBriefingPolling(): void {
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
      hooks.renderMainWithScrollPreserve();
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
        hooks.renderMainWithScrollPreserve();
      }
    } catch {
      // Continue polling until timeout
    }
  }, 3000);
}

export async function triggerAiBriefing(dataset: DatasetMeta, force = false): Promise<void> {
  if (!hostState.canMessage) return;
  if (!force && uiState.payload?.briefing?.datasetId === dataset.id) return;
  if (uiState.briefingGeneratingFor === dataset.id) return;

  try {
    startBriefingPolling(dataset.id);
    hooks.renderMainWithScrollPreserve();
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
      hooks.renderMainWithScrollPreserve();
    }
  } catch (err) {
    stopBriefingPolling();
    uiState.statusBanner = {
      kind: "error",
      text: `${tr("AI 브리핑 요청 실패", "AI request failed")}: ${err instanceof Error ? err.message : String(err)}`,
    };
    hooks.renderMainWithScrollPreserve();
  }
}

export async function handleCsvUpload(filename: string, csvText: string, note?: string): Promise<void> {
  stopBriefingPolling();
  uiState.busyMessage = tr(`${filename} 분석 중...`, `Analyzing ${filename}…`);
  uiState.statusBanner = null;
  hooks.render();
  try {
    const res = await app.callServerTool({
      name: "fitnmeal_load_csv",
      arguments: { filename, csvText },
    });
    uiState.busyMessage = null;
    if (res.isError) {
      const msg =
        (res.content?.[0] as { text?: string } | undefined)?.text ??
        tr("CSV 처리 중 오류가 발생했습니다.", "Something went wrong while processing the CSV.");
      uiState.statusBanner = { kind: "error", text: msg };
      hooks.render();
      return;
    }
    uiState.selectedDate = null;
    uiState.selectedExercise = null;
    uiState.statusBanner = { kind: "success", text: `${tr(`${filename} 데이터를 불러왔습니다.`, `Loaded ${filename}.`)}${note ? ` ${note}` : ""}` };
    applyPayload(res.structuredContent);
    const loaded = (res.structuredContent as WorkbenchPayload | undefined)?.activeDataset;
    const hasBriefing = Boolean((res.structuredContent as WorkbenchPayload | undefined)?.briefing);
    if (hostState.canMessage && uiState.briefingModel !== "off" && loaded && !hasBriefing) {
      void triggerAiBriefing(loaded);
    }
  } catch (err) {
    uiState.busyMessage = null;
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.render();
  }
}

export async function handlePresetLoad(preset: "local_latest"): Promise<void> {
  stopBriefingPolling();
  uiState.busyMessage = tr("CSV 불러오는 중...", "Loading CSV…");
  uiState.statusBanner = null;
  hooks.render();
  try {
    const res = await app.callServerTool({
      name: "fitnmeal_load_csv",
      arguments: { preset },
    });
    uiState.busyMessage = null;
    if (res.isError) {
      const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("불러오기 실패", "Couldn't load");
      uiState.statusBanner = { kind: "error", text: msg };
      hooks.render();
      return;
    }
    uiState.selectedDate = null;
    uiState.selectedExercise = null;
    applyPayload(res.structuredContent);
    const loaded = (res.structuredContent as WorkbenchPayload | undefined)?.activeDataset;
    const hasBriefing = Boolean((res.structuredContent as WorkbenchPayload | undefined)?.briefing);
    if (hostState.canMessage && uiState.briefingModel !== "off" && loaded && !hasBriefing) {
      void triggerAiBriefing(loaded);
    }
  } catch (err) {
    uiState.busyMessage = null;
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.render();
  }
}

export async function handleDroppedFiles(files: FileList | undefined): Promise<void> {
  const list = Array.from(files ?? []);
  const file = list[0];
  if (!file) return;
  if (uiState.busyMessage) {
    uiState.statusBanner = {
      kind: "error",
      text: tr("이미 다른 CSV를 불러오는 중입니다. 끝난 뒤 다시 놓아 주세요.", "Another CSV is already loading. Drop it again once that's done."),
    };
    hooks.renderMainWithScrollPreserve();
    return;
  }
  if (!/\.csv$/i.test(file.name)) {
    uiState.statusBanner = {
      kind: "error",
      text: tr(`CSV 파일만 불러올 수 있습니다 (${file.name}).`, `Only CSV files can be loaded (${file.name}).`),
    };
    hooks.renderMainWithScrollPreserve();
    return;
  }
  const note = list.length > 1 ? tr("여러 파일 중 첫 번째 파일만 불러왔습니다.", "Only the first of the files was loaded.") : undefined;
  const text = await file.text();
  await handleCsvUpload(file.name, text, note);
}

export async function sendPromptToChat(text: string, target: "current" | "new"): Promise<boolean> {
  if (!hostState.canMessage) return false;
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
    hooks.renderMainWithScrollPreserve();
    return ok;
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.renderMainWithScrollPreserve();
    return false;
  }
}

export async function toggleModelContext(ctxId: string, snippet: string): Promise<void> {
  if (!hostState.canUpdateContext) return;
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
    hooks.renderMainWithScrollPreserve();
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.renderMainWithScrollPreserve();
  }
}

export async function callReviewTool(name: string, args: Record<string, unknown>, fallbackError: string): Promise<boolean> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    const text = (res.content?.[0] as { text?: string } | undefined)?.text;
    if (res.isError) {
      uiState.statusBanner = { kind: "error", text: text ?? fallbackError };
      hooks.renderMainWithScrollPreserve();
      return false;
    }
    uiState.statusBanner = { kind: "success", text: text ?? tr("반영했습니다.", "Done.") };
    applyPayload(res.structuredContent);
    return true;
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.renderMainWithScrollPreserve();
    return false;
  }
}

export async function updateCommitment(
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
  hooks.renderMainWithScrollPreserve();
  const ok = await callReviewTool("fitnmeal_update_commitment", args, tr("약속을 바꾸지 못했습니다.", "Couldn't change the commitment."));
  uiState.commitBusyId = null;
  if (ok && action === "edit_target") uiState.editingCommitmentId = null;
  hooks.renderMainWithScrollPreserve();
  // Keep keyboard users near what they acted on: the row may have moved (accept) or gone (drop).
  focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`, `[data-commit-id="${CSS.escape(id)}"]`, ".wb-title");
}

export async function selectDataset(datasetId: string): Promise<void> {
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
      hooks.render();
      return;
    }
    uiState.selectedDate = null;
    uiState.selectedExercise = null;
    applyPayload(res.structuredContent);
    focusAfterRender('[data-popover-trigger="file"]');
  } catch (err) {
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.render();
  }
}

export async function deleteDataset(datasetId: string, triggerBtn: HTMLButtonElement): Promise<void> {
  const deleted = uiState.payload?.datasets.find((d) => d.id === datasetId);
  const wasActive = datasetId === uiState.payload?.activeDataset?.id;
  triggerBtn.disabled = true;
  try {
    const res = await app.callServerTool({ name: "fitnmeal_delete_dataset", arguments: { datasetId } });
    uiState.confirmDeleteDatasetId = null;
    if (res.isError) {
      const msg = (res.content?.[0] as { text?: string } | undefined)?.text ?? tr("데이터를 삭제하지 못했습니다.", "Couldn't delete the data.");
      uiState.statusBanner = { kind: "error", text: msg };
      hooks.renderWithScrollPreserve();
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
    uiState.statusBanner = {
      kind: "success",
      text: deleted ? tr(`‘${deleted.filename}’ 데이터를 삭제했습니다.`, `Deleted ‘${deleted.filename}’.`) : tr("데이터를 삭제했습니다.", "Data deleted."),
    };
    applyPayload(res.structuredContent);
    focusAfterRender(".wb-popover [data-dataset-delete]", ".wb-popover [data-csv-pick]", '[data-popover-trigger="file"]');
  } catch (err) {
    uiState.confirmDeleteDatasetId = null;
    uiState.statusBanner = { kind: "error", text: err instanceof Error ? err.message : String(err) };
    hooks.renderWithScrollPreserve();
  }
}

export async function deleteInsight(insightId: string): Promise<void> {
  const res = await app.callServerTool({ name: "fitnmeal_delete_insight", arguments: { insightId } });
  if (!res.isError) applyPayload(res.structuredContent);
}

export async function saveBriefingModelPref(model: BriefingModel): Promise<void> {
  uiState.briefingModel = model;
  hooks.renderWithScrollPreserve();
  try {
    await app.callServerTool({ name: "fitnmeal_save_prefs", arguments: { briefingModel: model } });
  } catch {
    // Keep UI selection
  }
}

export async function saveBriefingEffortPref(effort: BriefingEffort): Promise<void> {
  uiState.briefingEffort = effort;
  hooks.renderWithScrollPreserve();
  try {
    await app.callServerTool({ name: "fitnmeal_save_prefs", arguments: { briefingEffort: effort } });
  } catch {
    // Keep UI selection
  }
}

export async function saveThemePref(mode: ThemeMode): Promise<void> {
  applyThemeMode(mode);
  hooks.render();
  try {
    await app.callServerTool({ name: "fitnmeal_save_prefs", arguments: { theme: mode } });
  } catch {
    // Theme is already applied visually
  }
}

/** Switches the 개요 toggle (and the 자세히 tab) and saves it like the sidebar preference. */
export function setOverviewMode(mode: OverviewMode, view?: OverviewView): void {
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

export function navigateTo(tab: TabId, view?: OverviewView): void {
  if (uiState.activeTab === "profile" && tab !== "profile" && uiState.profileDraft?.dirty) {
    uiState.pendingNav = { tab, view };
    uiState.navOpen = false;
    uiState.railPeek = false;
    hooks.renderMainWithScrollPreserve();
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
    hooks.renderWithScrollPreserve();
  } else {
    hooks.render();
    window.scrollTo({ top: 0 });
  }
  const navSel = `[data-nav="${nextKey}"]`;
  if (wasPanelOpen) focusAfterRender("#wb-menu-btn", navSel);
  else focusAfterRender(navSel, "#wb-menu-btn");
}

export function setNavOpen(open: boolean): void {
  uiState.navOpen = open;
  hooks.renderWithScrollPreserve();
  if (open) focusAfterRender('.wb-nav [aria-current="page"]', ".wb-nav .nav-item");
  else focusAfterRender("#wb-menu-btn");
}

export function toggleSidebar(): void {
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
  hooks.renderWithScrollPreserve();
  focusAfterRender("[data-sidebar-toggle]");
}

export function closeRailPeek(focusToggle: boolean): void {
  if (!uiState.railPeek) return;
  uiState.railPeek = false;
  hooks.renderWithScrollPreserve();
  if (focusToggle) focusAfterRender("[data-sidebar-toggle]");
}

/** Saves the draft (form or markdown mode). Returns true on success. Errors stay on the screen. */
export async function saveProfileDraft(): Promise<boolean> {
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
    hooks.renderMainWithScrollPreserve();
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
  hooks.renderMainWithScrollPreserve();
  try {
    const args =
      draft.mode === "form" ? { profile: draft.profile, memos: draft.memos } : { profileMarkdown: draft.markdownText };
    const res = await app.callServerTool({ name: "fitnmeal_save_profile", arguments: args });
    const message = (res.content?.[0] as { text?: string } | undefined)?.text ?? "";
    draft.saving = false;
    if (res.isError) {
      const issues = (res.structuredContent as { issues?: string[] } | undefined)?.issues ?? [];
      draft.errors =
        draft.mode === "form"
          ? errorsFromIssues(issues.length ? issues : [message])
          : { _general: message || tr("저장하지 못했습니다.", "Couldn't save.") };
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

export function switchProfileMode(mode: "form" | "markdown"): void {
  const draft = uiState.profileDraft;
  if (!draft) return;
  if (draft.dirty) {
    // No YAML library in the app: the other mode is rebuilt from the saved file, so save or discard first.
    uiState.pendingMode = mode;
    hooks.renderMainWithScrollPreserve();
    focusAfterRender('[data-pf-guard="save"]');
    return;
  }
  const next = freshDraft(uiState.payload, draft);
  next.mode = mode;
  uiState.profileDraft = next;
  hooks.renderMainWithScrollPreserve();
  focusAfterRender(`[data-pf-mode="${mode}"]`);
}

export async function resolveProfileGuard(action: "save" | "discard" | "stay"): Promise<void> {
  const nav = uiState.pendingNav;
  const mode = uiState.pendingMode;
  if (action === "stay") {
    uiState.pendingNav = null;
    uiState.pendingMode = null;
    hooks.renderMainWithScrollPreserve();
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
    hooks.renderMainWithScrollPreserve();
  }
}
