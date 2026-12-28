import { ALL_BODY_PARTS } from "./charts/index";
import {
  callReviewTool,
  closeRailPeek,
  deleteDataset,
  deleteInsight,
  handleCsvUpload,
  handlePresetLoad,
  hostLocale,
  navigateTo,
  resolveProfileGuard,
  saveBriefingEffortPref,
  saveBriefingModelPref,
  saveLanguage,
  saveProfileDraft,
  saveThemePref,
  selectDataset,
  sendPromptToChat,
  setNavOpen,
  setOverviewMode,
  startInsightWait,
  stopInsightWait,
  switchProfileMode,
  toggleModelContext,
  toggleSidebar,
  triggerAiBriefing,
  updateCommitment,
} from "./hostBridge";
import { resolveLocale, setLocale, tr, type LanguagePref } from "./i18n";
import {
  handleProfileChange,
  handleProfileClick,
  handleProfileInput,
  handleProfileKeydown,
  type ProfileHandlers,
} from "./profileForm";
import { buildAnalysisPrompt, buildFollowUpPrompt } from "./prompts";
import { clearStatusBannerDom, closePopovers, focusAfterRender } from "./shell";
import {
  defaultFocusForPersona,
  freshDraft,
  hostState,
  layoutBand,
  sidebarMode,
  uiState,
  type BriefingEffort,
  type BriefingModel,
  type FeedbackFilter,
  type OverviewMode,
  type OverviewView,
  type PersonaId,
  type TabId,
  type ThemeMode,
} from "./state";
import { esc } from "./utils";

export interface EventRenderers {
  render: () => void;
  renderWithScrollPreserve: () => void;
  renderMain: () => void;
  renderMainWithScrollPreserve: () => void;
}

function toggleSelectedDate(dt: string, renderMainWithScrollPreserve: () => void): void {
  uiState.selectedDate = uiState.selectedDate === dt ? null : dt;
  renderMainWithScrollPreserve();
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || el.closest("input, textarea, select, [contenteditable='true']")));
}

function saveCommitEdit(id: string, renderMainWithScrollPreserve: () => void): void {
  const inputs = [...document.querySelectorAll<HTMLInputElement>(`[data-commit-edit-value="${CSS.escape(id)}"]`)];
  const values = inputs.map((i) => Number(i.value));
  if (!values.length || values.some((v) => !Number.isFinite(v) || inputs.some((i) => i.value.trim() === ""))) {
    uiState.statusBanner = { kind: "error", text: tr("목표는 숫자로 입력해 주세요.", "Enter the target as a number.") };
    renderMainWithScrollPreserve();
    return;
  }
  void updateCommitment(id, "edit_target", values.length === 2 ? [values[0], values[1]] : values[0]);
}

function createProfileHandlers(r: EventRenderers): ProfileHandlers {
  return {
    rerender: r.renderMainWithScrollPreserve,
    save: () => void saveProfileDraft(),
    switchMode: switchProfileMode,
    guard: (action) => void resolveProfileGuard(action),
    reload: () => {
      uiState.profileDraft = freshDraft(uiState.payload, uiState.profileDraft);
      r.renderMainWithScrollPreserve();
    },
  };
}

function createChartTooltip(): {
  hideTooltip: () => void;
  positionTooltip: (x: number, y: number) => void;
  showTooltipFor: (target: HTMLElement, x: number, y: number) => void;
  updateCrosshair: (target: HTMLElement | null) => void;
  isOpen: () => boolean;
} {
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

  return {
    hideTooltip,
    positionTooltip,
    showTooltipFor,
    updateCrosshair,
    isOpen: () => Boolean(tooltip && !tooltip.hidden),
  };
}

let hideChartTooltip: (() => void) | null = null;

/** Attaches all workbench UI & chart interactions once via event delegation on `#app`. */
export function setupAppEvents(root: HTMLElement, r: EventRenderers): void {
  const tip = createChartTooltip();
  hideChartTooltip = tip.hideTooltip;
  const profileHandlers = createProfileHandlers(r);

  root.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    // Popover triggers must record their anchor BEFORE the native popovertarget toggle fires.
    const popTrigger = target.closest<HTMLElement>("[data-popover-trigger]");
    if (popTrigger) {
      uiState.popoverAnchor = popTrigger.dataset.popoverAnchor ?? null;
      return;
    }

    // Ignore clicks on disabled HTML buttons.
    const clickedBtn = target.closest<HTMLButtonElement>("button");
    if (clickedBtn?.disabled) return;

    if (target.closest("#dismiss-status-btn")) {
      clearStatusBannerDom();
      return;
    }

    const bannerAction = target.closest<HTMLButtonElement>("[data-banner-action]");
    if (bannerAction) {
      const tab = bannerAction.dataset.bannerAction as TabId;
      uiState.statusBanner = null;
      navigateTo(tab);
      return;
    }

    // ─── File popover actions ───
    const dsBtn = target.closest<HTMLButtonElement>("[data-dataset-id]");
    if (dsBtn) {
      void selectDataset(dsBtn.dataset.datasetId ?? "");
      return;
    }
    const dsDel = target.closest<HTMLButtonElement>("[data-dataset-delete]");
    if (dsDel) {
      const datasetId = dsDel.dataset.datasetDelete ?? "";
      uiState.confirmDeleteDatasetId = datasetId;
      r.renderWithScrollPreserve();
      focusAfterRender(`[data-dataset-delete-cancel="${CSS.escape(datasetId)}"]`);
      return;
    }
    const dsDelCancel = target.closest<HTMLButtonElement>("[data-dataset-delete-cancel]");
    if (dsDelCancel) {
      const datasetId = dsDelCancel.dataset.datasetDeleteCancel ?? "";
      uiState.confirmDeleteDatasetId = null;
      r.renderWithScrollPreserve();
      focusAfterRender(`[data-dataset-delete="${CSS.escape(datasetId)}"]`);
      return;
    }
    const dsDelConfirm = target.closest<HTMLButtonElement>("[data-dataset-delete-confirm]");
    if (dsDelConfirm) {
      void deleteDataset(dsDelConfirm.dataset.datasetDeleteConfirm ?? "", dsDelConfirm);
      return;
    }

    // ─── Settings popover actions ───
    const modelBtn = target.closest<HTMLButtonElement>("[data-briefing-model]");
    if (modelBtn) {
      void saveBriefingModelPref(modelBtn.dataset.briefingModel as BriefingModel);
      return;
    }
    const effortBtn = target.closest<HTMLButtonElement>("[data-briefing-effort]");
    if (effortBtn) {
      void saveBriefingEffortPref(effortBtn.dataset.briefingEffort as BriefingEffort);
      return;
    }
    const langBtn = target.closest<HTMLButtonElement>("[data-language]");
    if (langBtn) {
      const pref = langBtn.dataset.language as LanguagePref;
      if (pref === uiState.language) return;
      uiState.language = pref;
      setLocale(resolveLocale(pref, hostLocale()));
      r.render();
      void saveLanguage(pref);
      return;
    }
    const themeBtn = target.closest<HTMLButtonElement>(".theme-btn");
    if (themeBtn) {
      void saveThemePref(themeBtn.dataset.theme as ThemeMode);
      return;
    }

    if (target.closest("[data-history-reset]")) {
      uiState.confirmResetHistory = true;
      r.renderWithScrollPreserve();
      focusAfterRender("[data-history-reset-cancel]");
      return;
    }
    if (target.closest("[data-history-reset-cancel]")) {
      uiState.confirmResetHistory = false;
      r.renderWithScrollPreserve();
      focusAfterRender("[data-history-reset]");
      return;
    }
    const resetConfirm = target.closest<HTMLButtonElement>("[data-history-reset-confirm]");
    if (resetConfirm) {
      resetConfirm.disabled = true;
      uiState.confirmResetHistory = false;
      closePopovers();
      void callReviewTool("fitnmeal_reset_history", { confirm: true }, tr("기록을 초기화하지 못했습니다.", "Couldn't reset the records."));
      return;
    }

    // ─── Navigation & shell controls ───
    const navBtn = target.closest<HTMLButtonElement>("[data-nav]");
    if (navBtn) {
      if (navBtn.getAttribute("aria-disabled") === "true") {
        uiState.statusBanner = {
          kind: "info",
          text: tr("먼저 CSV를 불러와 주세요. 불러오면 이 메뉴가 열립니다.", "Load a CSV first; this menu opens once you do."),
        };
        r.renderWithScrollPreserve();
        focusAfterRender("[data-csv-pick]");
        return;
      }
      const key = navBtn.dataset.nav ?? "";
      const [tab, view] = key.split(":") as [TabId, OverviewView | undefined];
      navigateTo(tab, view);
      return;
    }
    if (target.closest("[data-sidebar-toggle]")) {
      toggleSidebar();
      return;
    }
    if (target.closest("#wb-menu-btn")) {
      setNavOpen(!uiState.navOpen);
      return;
    }
    if (target.closest("#go-analyze-btn")) {
      navigateTo("analyze");
      return;
    }

    // ─── CSV picking & presets ───
    const csvPick = target.closest<HTMLButtonElement>("[data-csv-pick]");
    if (csvPick) {
      csvPick.parentElement?.querySelector<HTMLInputElement>("[data-csv-input]")?.click();
      return;
    }
    const presetBtn = target.closest<HTMLButtonElement>("[data-preset]");
    if (presetBtn) {
      const preset = presetBtn.dataset.preset as "local_latest";
      closePopovers();
      void handlePresetLoad(preset);
      return;
    }

    // ─── Overview mode, tabs, AI briefing, filters (body-only renderMain) ───
    if (target.closest("#generate-briefing-btn")) {
      const active = uiState.payload?.activeDataset;
      if (active) void triggerAiBriefing(active, true);
      return;
    }
    const ovModeBtn = target.closest<HTMLButtonElement>("[data-ov-mode]");
    if (ovModeBtn) {
      const mode = ovModeBtn.dataset.ovMode as OverviewMode;
      if (mode === uiState.overviewMode) return;
      setOverviewMode(mode);
      r.renderMain();
      window.scrollTo({ top: 0 });
      focusAfterRender(`[data-ov-mode="${mode}"]`);
      return;
    }
    const ovTabBtn = target.closest<HTMLButtonElement>("[data-ov-tab]");
    if (ovTabBtn) {
      const view = ovTabBtn.dataset.ovTab as OverviewView;
      if (view === uiState.overviewView) return;
      setOverviewMode("detail", view);
      r.renderMain();
      window.scrollTo({ top: 0 });
      focusAfterRender(`[data-ov-tab="${view}"]`);
      return;
    }
    const detailJump = target.closest<HTMLButtonElement>("[data-detail-jump]");
    if (detailJump) {
      const [view, anchor] = (detailJump.dataset.detailJump ?? "").split("#") as [OverviewView, string | undefined];
      setOverviewMode("detail", view);
      r.renderMain();
      const el = anchor ? document.getElementById(anchor) : null;
      if (el) {
        el.scrollIntoView({ block: "start" });
        focusAfterRender(`#${CSS.escape(anchor ?? "")} .step-question`, `[data-ov-tab="${view}"]`);
      } else {
        window.scrollTo({ top: 0 });
        focusAfterRender(`[data-ov-tab="${view}"]`);
      }
      return;
    }
    if (target.closest("#toggle-hygiene-btn")) {
      uiState.hygieneExpanded = !uiState.hygieneExpanded;
      r.renderMainWithScrollPreserve();
      return;
    }
    const fbFilterBtn = target.closest<HTMLButtonElement>("[data-fb-filter]");
    if (fbFilterBtn) {
      uiState.feedbackFilter = fbFilterBtn.dataset.fbFilter as FeedbackFilter;
      r.renderMainWithScrollPreserve();
      return;
    }
    const rhythmBtn = target.closest<HTMLButtonElement>("[data-rhythm-mode]");
    if (rhythmBtn) {
      uiState.mealRhythmMode = rhythmBtn.dataset.rhythmMode as "date" | "weekday";
      r.renderMainWithScrollPreserve();
      return;
    }
    const heatmapBtn = target.closest<HTMLButtonElement>("[data-heatmap-axis]");
    if (heatmapBtn) {
      uiState.heatmapAxis = heatmapBtn.dataset.heatmapAxis as "type" | "style";
      r.renderMainWithScrollPreserve();
      return;
    }
    const splitBtn = target.closest<HTMLButtonElement>("[data-split-metric]");
    if (splitBtn) {
      uiState.splitMetric = splitBtn.dataset.splitMetric as "sets" | "volume";
      r.renderMainWithScrollPreserve();
      return;
    }
    const exFilterBtn = target.closest<HTMLButtonElement>("[data-ex-filter]");
    if (exFilterBtn) {
      uiState.exerciseBodyFilter = exFilterBtn.dataset.exFilter || ALL_BODY_PARTS;
      r.renderMainWithScrollPreserve();
      return;
    }
    const exSelectBtn = target.closest<HTMLButtonElement>("[data-ex-select]");
    if (exSelectBtn) {
      uiState.selectedExercise = exSelectBtn.dataset.exSelect || null;
      r.renderMainWithScrollPreserve();
      return;
    }
    const selectDateEl = target.closest("[data-select-date]");
    if (selectDateEl) {
      const dt = selectDateEl.getAttribute("data-select-date");
      if (dt) toggleSelectedDate(dt, r.renderMainWithScrollPreserve);
      return;
    }
    const stepBtn = target.closest<HTMLButtonElement>("[data-inspector-step]");
    if (stepBtn) {
      const dt = stepBtn.dataset.inspectorStep;
      if (dt) {
        uiState.selectedDate = dt;
        r.renderMainWithScrollPreserve();
      }
      return;
    }
    if (target.closest("#close-inspector-btn")) {
      uiState.selectedDate = null;
      r.renderMainWithScrollPreserve();
      return;
    }

    // ─── Coach launch & analyze tab ───
    const launchCoach = target.closest<HTMLButtonElement>("[data-launch-coach]");
    if (launchCoach) {
      const persona = (launchCoach.dataset.launchCoach as PersonaId) || "overview";
      uiState.selectedPersona = persona;
      uiState.selectedFocus = defaultFocusForPersona(persona);
      navigateTo("analyze");
      return;
    }
    if (target.closest("[data-review-coach]")) {
      uiState.selectedPersona = "overview";
      uiState.selectedFocus = new Set(["action_review", "goal_pace", "monthly_top3"]);
      navigateTo("analyze");
      focusAfterRender("#run-analysis-btn", ".wb-title");
      return;
    }
    const personaBtn = target.closest<HTMLButtonElement>("[data-persona]");
    if (personaBtn) {
      const p = personaBtn.dataset.persona as PersonaId;
      uiState.selectedPersona = p;
      uiState.selectedFocus = defaultFocusForPersona(p);
      r.renderMainWithScrollPreserve();
      return;
    }
    const focusBtn = target.closest<HTMLButtonElement>("[data-focus]");
    if (focusBtn) {
      const id = focusBtn.dataset.focus!;
      if (uiState.selectedFocus.has(id)) uiState.selectedFocus.delete(id);
      else uiState.selectedFocus.add(id);
      r.renderMainWithScrollPreserve();
      return;
    }
    if (target.closest("#run-analysis-btn")) {
      void (async () => {
        if (await sendPromptToChat(buildAnalysisPrompt(), "current")) {
          startInsightWait();
          r.render();
        }
      })();
      return;
    }
    if (target.closest("#run-analysis-new-btn")) {
      void (async () => {
        if (await sendPromptToChat(buildAnalysisPrompt(), "new")) {
          startInsightWait();
          r.render();
        }
      })();
      return;
    }
    if (target.closest("[data-stop-wait]")) {
      stopInsightWait();
      r.render();
      focusAfterRender("#run-analysis-btn");
      return;
    }

    // ─── Insights & context attachment ───
    const attachBtn = target.closest<HTMLButtonElement>("[data-attach-ctx]");
    if (attachBtn) {
      void toggleModelContext(attachBtn.dataset.attachCtx!, attachBtn.dataset.snippet!);
      return;
    }
    const insToggle = target.closest<HTMLButtonElement>("[data-insight-toggle]");
    if (insToggle) {
      const id = insToggle.dataset.insightToggle!;
      if (!uiState.expandedInsights.delete(id)) uiState.expandedInsights.add(id);
      r.renderMainWithScrollPreserve();
      return;
    }
    const insAsk = target.closest<HTMLButtonElement>("[data-insight-ask]");
    if (insAsk) {
      const id = insAsk.dataset.insightAsk!;
      const opening = !uiState.askOpenInsights.has(id);
      if (opening) uiState.askOpenInsights.add(id);
      else uiState.askOpenInsights.delete(id);
      r.renderMainWithScrollPreserve();
      if (opening) focusAfterRender(`[data-qa-input="${CSS.escape(id)}"]`);
      return;
    }
    const insDelete = target.closest<HTMLButtonElement>("[data-delete-insight]");
    if (insDelete) {
      void deleteInsight(insDelete.dataset.deleteInsight!);
      return;
    }
    const askChip = target.closest<HTMLButtonElement>("[data-ask-chip]");
    if (askChip) {
      const insId = askChip.dataset.askChip!;
      const question = askChip.dataset.question!;
      const insight = uiState.payload?.insights.find((i) => i.id === insId);
      void sendPromptToChat(buildFollowUpPrompt(insight, question), "current");
      return;
    }
    const qaSend = target.closest<HTMLButtonElement>("[data-qa-send]");
    if (qaSend) {
      const insId = qaSend.dataset.qaSend!;
      const targetChat = (qaSend.dataset.target as "current" | "new") || "current";
      const q = (uiState.questionDrafts.get(insId) ?? "").trim();
      if (!q) {
        uiState.statusBanner = { kind: "error", text: tr("질문 내용을 입력해 주세요.", "Type a question first.") };
        r.renderMainWithScrollPreserve();
        return;
      }
      const insight = uiState.payload?.insights.find((i) => i.id === insId);
      uiState.questionDrafts.set(insId, "");
      void sendPromptToChat(buildFollowUpPrompt(insight, q), targetChat);
      return;
    }

    // ─── Monthly review & commitments ───
    const adoptBtn = target.closest<HTMLButtonElement>("[data-adopt-metric]");
    if (adoptBtn) {
      const metric = adoptBtn.dataset.adoptMetric ?? "";
      if (!metric || uiState.adoptBusyMetric) return;
      uiState.adoptBusyMetric = metric;
      r.renderMainWithScrollPreserve();
      void (async () => {
        await callReviewTool(
          "fitnmeal_adopt_suggestion",
          { metric, reason: adoptBtn.dataset.adoptReason || undefined },
          tr("약속을 담지 못했습니다.", "Couldn't add the commitment."),
        );
        uiState.adoptBusyMetric = null;
        r.renderMainWithScrollPreserve();
        focusAfterRender("[data-adopt-metric]", '[data-card="commitments"] [data-nav="review"]', ".wb-title");
      })();
      return;
    }
    const commitAction = target.closest<HTMLButtonElement>("[data-commit-action]");
    if (commitAction) {
      const action = commitAction.dataset.commitAction as "accept" | "drop";
      void updateCommitment(commitAction.dataset.commitId ?? "", action);
      return;
    }
    const commitEdit = target.closest<HTMLButtonElement>("[data-commit-edit]");
    if (commitEdit) {
      uiState.editingCommitmentId = commitEdit.dataset.commitEdit ?? null;
      r.renderMainWithScrollPreserve();
      focusAfterRender(`[data-commit-edit-value="${CSS.escape(uiState.editingCommitmentId ?? "")}"]`);
      return;
    }
    const commitEditCancel = target.closest<HTMLButtonElement>("[data-commit-edit-cancel]");
    if (commitEditCancel) {
      const id = commitEditCancel.dataset.commitEditCancel ?? "";
      uiState.editingCommitmentId = null;
      r.renderMainWithScrollPreserve();
      focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`);
      return;
    }
    const commitEditSave = target.closest<HTMLButtonElement>("[data-commit-edit-save]");
    if (commitEditSave) {
      saveCommitEdit(commitEditSave.dataset.commitEditSave ?? "", r.renderMainWithScrollPreserve);
      return;
    }
    if (target.closest("[data-history-replace]")) {
      uiState.confirmReplaceHistory = true;
      r.renderMainWithScrollPreserve();
      focusAfterRender("[data-history-replace-confirm]");
      return;
    }
    if (target.closest("[data-history-replace-cancel]")) {
      uiState.confirmReplaceHistory = false;
      r.renderMainWithScrollPreserve();
      focusAfterRender("[data-history-replace]");
      return;
    }
    const replaceConfirm = target.closest<HTMLButtonElement>("[data-history-replace-confirm]");
    if (replaceConfirm) {
      replaceConfirm.disabled = true;
      void callReviewTool("fitnmeal_replace_history_month", {}, tr("월간 기록을 저장하지 못했습니다.", "Couldn't save the monthly record."));
      return;
    }

    // ─── Deep link to profile section ───
    const gotoProfile = target.closest<HTMLButtonElement>("[data-goto-profile]");
    if (gotoProfile) {
      const section = gotoProfile.dataset.gotoProfile as "body" | "training" | "diet" | "daily_log";
      navigateTo("profile");
      if (uiState.activeTab !== "profile" || !uiState.profileDraft) return;
      uiState.profileDraft.openSections.add(section);
      r.renderMainWithScrollPreserve();
      const sec = document.getElementById(`pf-sec-${section}`);
      sec?.scrollIntoView({ block: "start" });
      sec?.querySelector<HTMLElement>("input, button.sub-seg-btn")?.focus({ preventScroll: true });
      return;
    }

    // ─── Profile screen delegated clicks ───
    if (uiState.profileDraft && uiState.activeTab === "profile") {
      handleProfileClick(target, uiState.profileDraft, profileHandlers, e);
    }
  });

  root.addEventListener("input", (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.id === "custom-note-input") {
      uiState.customNote = target.value;
      return;
    }
    if (target instanceof HTMLInputElement && target.hasAttribute("data-qa-input")) {
      uiState.questionDrafts.set(target.dataset.qaInput!, target.value);
      return;
    }
    if (uiState.profileDraft && uiState.activeTab === "profile") {
      handleProfileInput(target, uiState.profileDraft);
    }
  });

  root.addEventListener("change", (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.hasAttribute("data-csv-input")) {
      const file = target.files?.[0];
      target.value = "";
      if (!file) return;
      closePopovers();
      void file.text().then((text) => handleCsvUpload(file.name, text));
      return;
    }
    if (uiState.profileDraft && uiState.activeTab === "profile") {
      handleProfileChange(target, uiState.profileDraft, profileHandlers);
    }
  });

  root.addEventListener("keydown", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    const ovTab = target.closest<HTMLButtonElement>("[data-ov-tab]");
    if (ovTab) {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step && e.key !== "Home" && e.key !== "End") return;
      const tabButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-ov-tab]")];
      const idx = tabButtons.indexOf(ovTab);
      if (idx < 0) return;
      e.preventDefault();
      const next =
        e.key === "Home" ? 0 : e.key === "End" ? tabButtons.length - 1 : (idx + step + tabButtons.length) % tabButtons.length;
      tabButtons[next].click();
      return;
    }

    if (target instanceof HTMLInputElement && target.hasAttribute("data-commit-edit-value")) {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        saveCommitEdit(target.dataset.commitEditValue ?? "", r.renderMainWithScrollPreserve);
      } else if (e.key === "Escape") {
        e.preventDefault();
        const id = target.dataset.commitEditValue ?? "";
        uiState.editingCommitmentId = null;
        r.renderMainWithScrollPreserve();
        focusAfterRender(`[data-commit-edit="${CSS.escape(id)}"]`);
      }
      return;
    }

    if (uiState.profileDraft && uiState.activeTab === "profile") {
      if (handleProfileKeydown(e, uiState.profileDraft, profileHandlers)) return;
    }

    // Keyboard activation for interactive SVG elements (role="button", not native <button>)
    const dateTarget = target.closest("[data-select-date]");
    if (dateTarget && dateTarget.tagName !== "BUTTON") {
      if (e.key === "Enter") {
        e.preventDefault();
        const dt = dateTarget.getAttribute("data-select-date");
        if (dt) toggleSelectedDate(dt, r.renderMainWithScrollPreserve);
      } else if (e.key === " ") {
        e.preventDefault();
      }
    }
  });

  root.addEventListener("keyup", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const dateTarget = target?.closest("[data-select-date]");
    if (!dateTarget || dateTarget.tagName === "BUTTON") return;
    if (e.key === " ") {
      const dt = dateTarget.getAttribute("data-select-date");
      if (dt) toggleSelectedDate(dt, r.renderMainWithScrollPreserve);
    }
  });

  // Chart tooltips & timeline crosshair
  root.addEventListener("pointerover", (e) => {
    const rawTarget = e.target as Element | null;
    const tipTarget = rawTarget?.closest?.("[data-tip-title]") as HTMLElement | null;
    if (tipTarget) tip.showTooltipFor(tipTarget, e.clientX, e.clientY);
    const colTarget = rawTarget?.closest?.("[data-tl-x]") as HTMLElement | null;
    if (colTarget) tip.updateCrosshair(colTarget);
  });

  root.addEventListener("pointermove", (e) => {
    if (tip.isOpen()) tip.positionTooltip(e.clientX, e.clientY);
  });

  root.addEventListener("pointerout", (e) => {
    const rawTarget = e.target as Element | null;
    const related = e.relatedTarget as Element | null;
    const leavingTip = rawTarget?.closest?.("[data-tip-title]");
    if (leavingTip && !related?.closest?.("[data-tip-title]")) tip.hideTooltip();
    const leavingCol = rawTarget?.closest?.(".master-tl-svg");
    if (leavingCol && !related?.closest?.(".master-tl-svg")) tip.updateCrosshair(null);
  });

  root.addEventListener("focusin", (e) => {
    const tipTarget = (e.target as Element | null)?.closest?.("[data-tip-title]") as HTMLElement | null;
    if (tipTarget) {
      const rect = tipTarget.getBoundingClientRect();
      tip.showTooltipFor(tipTarget, rect.left + rect.width / 2, rect.top);
    }
    const colTarget = (e.target as Element | null)?.closest?.("[data-tl-x]") as HTMLElement | null;
    if (colTarget) tip.updateCrosshair(colTarget);
  });

  root.addEventListener("focusout", () => {
    tip.hideTooltip();
    tip.updateCrosshair(null);
  });
}

export function setupGlobalListeners(renderWithScrollPreserve: () => void): void {
  // Re-render only when the width band flips the mode (rail ↔ panel ↔ expanded), not on every resize.
  new ResizeObserver(() => {
    if (hostState.lastSidebarMode === null) return;
    const band = layoutBand();
    if (band !== "mid") uiState.railPeek = false;
    if (band !== "narrow") uiState.navOpen = false;
    if (sidebarMode() !== hostState.lastSidebarMode) renderWithScrollPreserve();
  }).observe(document.getElementById("app") ?? document.documentElement);

  // Peek closes on any pointer press outside the sidebar (popovers count as inside: they belong to it).
  document.addEventListener("pointerdown", (e) => {
    if (!uiState.railPeek) return;
    const target = e.target as Element | null;
    if (target?.closest("#wb-sidebar, .wb-popover")) return;
    closeRailPeek(false);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideChartTooltip?.();
    }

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
}
