import {
  FLAG_LABELS,
  fmtInt,
  fmtNum,
  fmtSigned,
  type MealEvent,
  type SessionDetail,
  type TimelineEntry,
} from "./charts/index";
import { codeLabel, tr } from "./i18n";
import { icons } from "./icons";
import { hostState, uiState } from "./state";
import { addDaysIso, esc, TRIGGER_LABELS } from "./utils";

export function renderDayInspector(analysis: Record<string, any>, selectedDate: string | null): string {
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

  const fmtSessionTime = (s: SessionDetail) =>
    s.start_time && s.end_time ? tr(`${s.start_time}~${s.end_time}`, `${s.start_time}–${s.end_time}`) : (s.start_time ?? "");

  const woHtml =
    sessions.length > 0
      ? sessions
          .map((s) => {
            const partsText = s.body_parts.map((bp) => codeLabel("body_part", bp)).join(" · ");
            const headLeft = s.session_title
              ? `<span><strong>${esc(s.session_title)}</strong> <span class="muted">${esc(partsText)}</span></span>`
              : `<strong>${esc(partsText)}</strong>`;
            const watchPill = s.from_watch ? `<span class="mini-pill">${tr("워치", "Watch")}</span>` : "";
            const timeStr = fmtSessionTime(s);
            return `<div class="inspector-subcard"><div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">${headLeft}<span style="display:inline-flex;gap:4px;align-items:center;">${watchPill}<span class="mini-pill ${s.condition === "tired" ? "is-warn" : s.condition === "refreshed" ? "is-good" : ""}">${esc(codeLabel("condition", s.condition))}</span></span></div><div class="muted num" style="margin-top:4px;">${timeStr ? `${esc(timeStr)} · ` : ""}${tr(
              `${s.total_sets}세트 · ${fmtInt(s.total_volume_kg)}kg${s.duration_min ? ` · ${s.duration_min}분` : ""}${s.avg_rest_sec != null ? ` · 휴식 ${s.avg_rest_sec}초` : ""}`,
              `${s.total_sets} sets · ${fmtInt(s.total_volume_kg)} kg${s.duration_min ? ` · ${s.duration_min} min` : ""}${s.avg_rest_sec != null ? ` · rest ${s.avg_rest_sec} s` : ""}`,
            )}</div></div>`;
          })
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
            .map((s) => {
              const t = fmtSessionTime(s);
              const meta = [s.session_title ?? "", t, s.from_watch ? tr("워치", "Watch") : ""].filter(Boolean).join(", ");
              return `${meta ? `[${meta}] ` : ""}${s.body_parts.map((bp) => codeLabel("body_part", bp)).join("+")} ${s.total_sets}${tr("세트", " sets")} ${fmtInt(s.total_volume_kg)}kg (${codeLabel("condition", s.condition)})`;
            })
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
            hostState.canUpdateContext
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
