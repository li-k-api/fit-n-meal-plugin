import "./styles.css";
import { renderAnalyzeTab } from "./analyzeView";
import { setupAppEvents, setupGlobalListeners } from "./events";
import {
  app,
  applyLanguage,
  applyPayload,
  applyThemeMode,
  handleDroppedFiles,
  hostLocale,
  registerRenderer,
} from "./hostBridge";
import { getLocale, resolveLocale, setLocale, tr } from "./i18n";
import { renderInsightsTab } from "./insightsView";
import { renderReviewView } from "./monthlyReview";
import { renderOverviewTab } from "./overviewView";
import { renderProfileScreen } from "./profileForm";
import {
  announceStatus,
  bindPopovers,
  captureFocus,
  renderEmptyHero,
  renderFilePopover,
  renderSettingsPopover,
  renderSidebar,
  renderStatusBanner,
  renderTopbar,
  restoreFocus,
  restoreOpenPopover,
  setLastStatusHtml,
  setupDropOverlay,
  setupPopoverResizeListener,
  syncStatusBannerDom,
} from "./shell";
import {
  freshDraft,
  hostState,
  navTitle,
  overviewTitle,
  reviewContext,
  sidebarMode,
  uiState,
} from "./state";

function renderProfileTab(): string {
  if (!uiState.profileDraft) uiState.profileDraft = freshDraft(uiState.payload);
  const weight = uiState.payload?.analysis?.weight;
  const latestWeight =
    weight?.latest_kg != null
      ? { kg: weight.latest_kg as number, date: String(weight.latest_date ?? "").slice(5) || tr("최근", "latest") }
      : null;
  const pending = uiState.pendingNav
    ? { kind: "nav" as const, label: navTitle(uiState.pendingNav.tab, uiState.pendingNav.view) }
    : uiState.pendingMode
      ? { kind: "mode" as const, label: uiState.pendingMode === "form" ? tr("폼", "Form") : tr("마크다운", "Markdown") }
      : null;
  return renderProfileScreen(uiState.profileDraft, { latestWeight, pending });
}

function renderActiveTabBody(): string {
  // The profile draft lives only while its screen is shown (a held-back navigation keeps it).
  if (uiState.activeTab !== "profile" && !uiState.pendingNav) {
    uiState.profileDraft = null;
    uiState.pendingMode = null;
  }
  if (uiState.activeTab === "overview") return renderOverviewTab();
  if (uiState.activeTab === "review") {
    return uiState.payload?.activeDataset ? renderReviewView(uiState.payload?.review, reviewContext()) : renderEmptyHero();
  }
  if (uiState.activeTab === "analyze") return renderAnalyzeTab();
  if (uiState.activeTab === "profile") return renderProfileTab();
  return renderInsightsTab();
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  // "새 결과" lasts until the user leaves the insights screen after it has been shown there.
  if (uiState.activeTab === "insights") {
    if (uiState.unseenInsightIds.size > 0) uiState.unseenShown = true;
  } else if (uiState.unseenShown) {
    uiState.unseenInsightIds.clear();
    uiState.unseenShown = false;
  }

  const statusHtml = renderStatusBanner();
  const tabBody = renderActiveTabBody();
  const focusInfo = captureFocus(document.activeElement);

  root.innerHTML = `
    <div class="wb-shell" data-mode="${(hostState.lastSidebarMode = sidebarMode())}" data-nav-open="${uiState.navOpen}">
      ${renderSidebar()}
      ${renderTopbar()}
      <div class="wb-content">
        <div id="wb-status">${statusHtml}</div>
        <main id="wb-main">${tabBody}</main>
      </div>
    </div>
    ${renderFilePopover()}
    ${renderSettingsPopover()}
  `;
  setLastStatusHtml(statusHtml);

  // One-shot effects were emitted by this render's templates; don't replay them on later renders.
  if (uiState.activeTab === "insights") uiState.flashInsightId = null;
  uiState.pulseInsightBadge = false;

  bindPopovers(() => renderWithScrollPreserve());
  restoreOpenPopover();
  restoreFocus(focusInfo);
  announceStatus();
}

/** Updates only `#wb-main` (and `#wb-status` / overview topbar title if changed), keeping shell/sidebar/popovers intact. */
function renderMain(): void {
  const main = document.getElementById("wb-main");
  if (!main) {
    render();
    return;
  }
  const active = document.activeElement;
  const focusInMain = Boolean(active && main.contains(active));
  const focusInfo = focusInMain ? captureFocus(active) : null;

  main.innerHTML = renderActiveTabBody();
  syncStatusBannerDom();

  if (uiState.activeTab === "overview" && uiState.payload?.activeDataset) {
    const titleEl = document.querySelector<HTMLElement>(".wb-topbar .wb-title");
    const nextTitle = overviewTitle();
    if (titleEl && titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
  }

  if (uiState.activeTab === "insights") uiState.flashInsightId = null;
  restoreFocus(focusInfo);
  announceStatus();
}

function renderWithScrollPreserve(): void {
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

function renderMainWithScrollPreserve(): void {
  const y = window.scrollY;
  renderMain();
  window.scrollTo(0, y);
}

async function boot(): Promise<void> {
  const renderers = { render, renderWithScrollPreserve, renderMain, renderMainWithScrollPreserve };
  registerRenderer(renderers);

  const root = document.getElementById("app");
  if (root) setupAppEvents(root, renderers);
  setupGlobalListeners(renderWithScrollPreserve);
  setupPopoverResizeListener();
  setupDropOverlay((files) => void handleDroppedFiles(files));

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
    hostState.hostContext = { ...hostState.hostContext, ...ctx };
    applyThemeMode(uiState.themeMode);
    if (uiState.language === "auto" && resolveLocale("auto", hostLocale()) !== prevLocale) {
      applyLanguage("auto", uiState.payload?.lang ?? prevLocale);
    }
    render();
  };

  try {
    await app.connect();
    const caps = app.getHostCapabilities();
    hostState.canMessage = Boolean(caps?.message);
    hostState.canUpdateContext = Boolean(caps?.updateModelContext);
    hostState.hostContext = app.getHostContext();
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
