import { tr } from "./i18n";
import { icons } from "./icons";
import { renderEmptyHero } from "./shell";
import { focusOptionsFor, hostState, PERSONA_LABELS, uiState, type PersonaId } from "./state";
import { esc } from "./utils";

export function renderAnalyzeTab(): string {
  const active = uiState.payload?.activeDataset;
  if (!active) return renderEmptyHero();

  const chatDisabled = !hostState.canMessage;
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
