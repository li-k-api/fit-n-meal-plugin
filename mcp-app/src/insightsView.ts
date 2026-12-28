import { tr } from "./i18n";
import { icons } from "./icons";
import { renderMarkdown } from "./markdown";
import { renderInsightCommitments } from "./monthlyReview";
import { hostState, PERSONA_LABELS, reviewContext, uiState } from "./state";
import { esc } from "./utils";

/** "어깨 볼륨 결손: 전체 307세트 중 …" → "어깨 볼륨 결손". Null when the highlight has no short label. */
export function highlightLabel(h: string): string | null {
  const m = /^([^:：]{2,20})[:：]\s*\S/.exec(h.trim());
  return m ? m[1].trim() : null;
}

/** A highlight with its label (if any) in bold. */
export function highlightHtml(h: string): string {
  const label = highlightLabel(h);
  if (!label) return esc(h);
  const rest = h.trim().slice(h.trim().search(/[:：]/) + 1).trim();
  return `<strong>${esc(label)}</strong> ${esc(rest)}`;
}

export function renderInsightsTab(): string {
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
      const askOpen = hostState.canMessage && uiState.askOpenInsights.has(ins.id);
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
                  ${ins.markdown ? `<div class="insight-markdown">${renderMarkdown(ins.markdown)}</div>` : ""}
                </div>`
              : ""
          }

          ${renderInsightCommitments(ins.id, uiState.payload?.review, reviewContext())}

          <div class="ins-actions">
            <button type="button" class="btn btn-sm btn-ghost" data-insight-toggle="${esc(ins.id)}" data-focus-key="ins-more-${esc(ins.id)}" aria-expanded="${expanded}" aria-controls="ins-more-${esc(ins.id)}">
              ${expanded ? tr("접기", "Hide") : tr("자세히", "Details")}
            </button>
            ${
              hostState.canMessage
                ? `<button type="button" class="btn btn-sm ${askOpen ? "btn-attached" : "btn-ghost"}" data-insight-ask="${esc(ins.id)}" data-focus-key="ins-ask-${esc(ins.id)}" aria-expanded="${askOpen}" aria-controls="ins-ask-${esc(ins.id)}">
                    ${icons.send()}<span>${tr("질문하기", "Ask")}</span>
                  </button>`
                : ""
            }
            ${
              hostState.canUpdateContext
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
