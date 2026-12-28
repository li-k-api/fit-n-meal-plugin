import logoMarkUrl from "./assets/logo-mark.png";
import { tr } from "./i18n";
import { icons } from "./icons";
import {
  BRIEFING_EFFORT_OPTIONS,
  BRIEFING_MODEL_OPTIONS,
  hostState,
  LANGUAGE_OPTIONS,
  navKey,
  overviewTitle,
  sidebarMode,
  uiState,
  type PopoverId,
} from "./state";
import { esc, shortPeriod } from "./utils";

/* ─── Status banner & live region ──────────────────────────── */

const liveRegion = document.createElement("div");
liveRegion.className = "visually-hidden";
liveRegion.setAttribute("role", "status");
liveRegion.setAttribute("aria-live", "polite");
document.body.appendChild(liveRegion);

const announcedBanners = new WeakSet<object>();
let lastAnnouncedBusy: string | null = null;
let lastStatusHtml = "";
const TRANSIENT_BANNER_MS = 4500;
/** Banners with a button stay longer so there is time to reach it. */
const ACTION_BANNER_MS = 10000;

export function announce(text: string): void {
  liveRegion.textContent = text;
}

export function renderStatusBanner(): string {
  const banner = uiState.statusBanner;
  if (uiState.busyMessage) {
    return `<div class="status-banner is-info"><span>${esc(uiState.busyMessage)}</span></div>`;
  }
  if (!banner) return "";
  const bannerClass =
    banner.kind === "error" ? "is-error" : banner.kind === "success" ? "is-success" : "is-info";
  return `<div class="status-banner ${bannerClass}" ${banner.kind === "error" ? "" : "data-transient"}>
    <span>${esc(banner.text)}</span>
    <div class="banner-actions">
      ${
        banner.action
          ? `<button type="button" class="btn btn-sm" data-banner-action="${banner.action.tab}">${esc(banner.action.label)}</button>`
          : ""
      }
      <button type="button" id="dismiss-status-btn" class="btn btn-sm btn-ghost" aria-label="${tr("알림 닫기", "Dismiss")}">${icons.close()}</button>
    </div>
  </div>`;
}

export function syncStatusBannerDom(force = false): void {
  const html = renderStatusBanner();
  const slot = document.getElementById("wb-status");
  if (!slot) {
    lastStatusHtml = html;
    return;
  }
  if (force || html !== lastStatusHtml) {
    slot.innerHTML = html;
    lastStatusHtml = html;
  }
}

export function setLastStatusHtml(html: string): void {
  lastStatusHtml = html;
}

export function clearStatusBannerDom(): void {
  uiState.statusBanner = null;
  const slot = document.getElementById("wb-status");
  if (slot) slot.innerHTML = "";
  lastStatusHtml = "";
}

export function announceStatus(): void {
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
      lastStatusHtml = "";
    },
    banner.action ? ACTION_BANNER_MS : TRANSIENT_BANNER_MS,
  );
}

/* ─── Focus capture & restore ──────────────────────────────── */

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

const MAIN_FOCUS_ATTRS = [
  "data-ov-mode",
  "data-ov-tab",
  "data-fb-filter",
  "data-rhythm-mode",
  "data-heatmap-axis",
  "data-split-metric",
  "data-ex-filter",
  "data-ex-select",
  "data-persona",
  "data-focus",
  "data-attach-ctx",
  "data-inspector-step",
];

export interface FocusInfo {
  selector: string;
  selection: [number, number] | null;
}

/** Remembers the focused control (data-focus-key, popover controls, or main-view controls) and its caret. */
export function captureFocus(el: Element | null): FocusInfo | null {
  if (!el) return null;
  const key = el.getAttribute("data-focus-key");
  const selector = key
    ? `[data-focus-key="${CSS.escape(key)}"]`
    : popoverFocusSelector(el) ?? mainFocusSelector(el);
  if (!selector) return null;
  let selection: [number, number] | null = null;
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|search)$/.test(el.type))) {
    selection = [el.selectionStart ?? 0, el.selectionEnd ?? 0];
  }
  return { selector, selection };
}

export function focusAfterRender(...selectors: string[]): void {
  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.getClientRects().length > 0) {
      el.focus({ preventScroll: true });
      return;
    }
  }
}

export function restoreFocus(info: FocusInfo | null): void {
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

function popoverFocusSelector(el: Element | null): string | null {
  if (!el || !el.closest(".wb-popover")) return null;
  for (const attr of POPOVER_FOCUS_ATTRS) {
    const value = el.getAttribute(attr);
    if (value !== null) return `.wb-popover [${attr}="${CSS.escape(value)}"]`;
  }
  return null;
}

function mainFocusSelector(el: Element | null): string | null {
  if (!el || !el.closest("#wb-main")) return null;
  if (el.id) return `#wb-main #${CSS.escape(el.id)}`;
  for (const attr of MAIN_FOCUS_ATTRS) {
    const value = el.getAttribute(attr);
    if (value !== null) return `#wb-main [${attr}="${CSS.escape(value)}"]`;
  }
  return null;
}

/* ─── Theme helper for popover label ───────────────────────── */

export function getSystemResolvedTheme(): "light" | "dark" {
  if (hostState.hostContext?.theme === "dark" || hostState.hostContext?.theme === "light") {
    return hostState.hostContext.theme;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/* ─── Popovers ─────────────────────────────────────────────── */

function popoverOpenAttr(id: PopoverId, anchor: string | null = null): string {
  return uiState.openPopover === id && (uiState.popoverAnchor ?? null) === anchor ? "data-open" : "";
}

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

/** `toggle` events on native popovers do not bubble, so bind only the 2 popover nodes after shell render(). */
export function bindPopovers(onResetHistoryCancel: () => void): void {
  for (const id of ["file", "settings"] as const) {
    const el = document.getElementById(`pop-${id}`);
    if (!el) continue;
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
          onResetHistoryCancel();
        }
      }
    });
  }
}

export function restoreOpenPopover(): void {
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

export function closePopovers(): void {
  uiState.openPopover = null;
  uiState.confirmDeleteDatasetId = null;
  document.querySelectorAll<HTMLElement>(".wb-popover").forEach((el) => {
    if (el.matches(":popover-open")) el.hidePopover();
  });
}

export function setupPopoverResizeListener(): void {
  window.addEventListener("resize", () => {
    const id = uiState.openPopover;
    const el = id ? document.getElementById(`pop-${id}`) : null;
    const trigger = id ? visibleTrigger(id) : null;
    if (el && trigger) placePopover(el, trigger);
    else if (el) closePopovers();
  });
}

/* ─── Shell rendering ──────────────────────────────────────── */

export function renderFileChip(): string {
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
    warnCount > 0
      ? tr(`데이터 품질 안내 ${warnCount}건`, `${warnCount} data-quality note${warnCount === 1 ? "" : "s"}`)
      : tr("데이터 정상", "Data OK");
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
export function renderCsvPickButton(label: string): string {
  return `
    <span class="csv-pick">
      <button type="button" class="btn btn-primary btn-sm" data-csv-pick>${icons.upload()}<span>${label}</span></button>
      <input type="file" accept=".csv,text/csv" data-csv-input hidden />
    </span>
  `;
}

export function renderFilePopover(): string {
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

export function renderSettingsPopover(): string {
  const sysResolved = getSystemResolvedTheme() === "dark" ? tr("다크", "Dark") : tr("라이트", "Light");

  const aiSection = hostState.canMessage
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

export function renderTopbar(): string {
  const payload = uiState.payload;
  const insightsCount = payload?.insights?.length ?? 0;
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
          <span class="wb-sub">${sub}</span>
        </div>
      </div>
      ${renderFileChip()}
    </header>
  `;
}

export function renderSidebar(): string {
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
        <span class="brand-title">Fit&amp;Meal Coach</span>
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

export function renderEmptyHero(): string {
  const payload = uiState.payload;
  const localCsvName = payload?.presets?.localCsvName;
  const model = BRIEFING_MODEL_OPTIONS.find((o) => o.id === uiState.briefingModel)?.label() ?? "";
  const effort = BRIEFING_EFFORT_OPTIONS.find((o) => o.id === uiState.briefingEffort)?.label() ?? "";
  const aiSummary =
    uiState.briefingModel === "off"
      ? tr("사용 안 함 (로컬 규칙 요약)", "Off (local rule-based summary)")
      : `${model} · ${effort}`;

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
        hostState.canMessage
          ? `<p class="dropzone-ai">${tr("AI 차트 멘트", "AI chart notes")}: <strong>${esc(aiSummary)}</strong>
              <button type="button" class="link-btn" popovertarget="pop-settings" data-popover-trigger="settings"
                data-popover-anchor="hero" ${popoverOpenAttr("settings", "hero")} aria-label="${tr("AI 차트 멘트 설정 변경", "Change AI chart note settings")}">${tr("변경", "Change")}</button></p>`
          : ""
      }
    </section>
  `;
}

/* ─── Window-wide CSV drop overlay ─────────────────────────── */

export function setupDropOverlay(onFiles: (files: FileList | undefined) => void): void {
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

  const dragHasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");

  const positionDropLabel = (clientY: number): void => {
    const label = dropOverlay.querySelector<HTMLElement>(".drop-overlay-label");
    if (!label) return;
    const box = dropOverlay.getBoundingClientRect();
    const half = label.offsetHeight / 2;
    const y = Math.max(half + 12, Math.min(clientY - box.top, box.height - half - 12));
    label.style.top = `${Math.round(y - half)}px`;
  };

  const showDropOverlay = (clientY: number): void => {
    if (dropOverlay.hidden) {
      const active = uiState.payload?.activeDataset;
      const title = dropOverlay.querySelector(".drop-overlay-title");
      const sub = dropOverlay.querySelector(".drop-overlay-sub");
      if (title) {
        title.textContent = active
          ? tr("놓으면 활성 데이터를 교체합니다", "Drop to replace the active data")
          : tr("놓으면 CSV를 불러옵니다", "Drop to load the CSV");
      }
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
  };

  const hideDropOverlay = (): void => {
    dragDepth = 0;
    dropOverlay.hidden = true;
  };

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
    onFiles(e.dataTransfer?.files);
  });
}
