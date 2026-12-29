import {
  FLAG_LABELS,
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
  type MealEvent,
  type TimelineEntry,
  type WeightPoint,
} from "./charts/index";
import { renderDayInspector } from "./dayInspector";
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
import { codeLabel, tr } from "./i18n";
import { icons } from "./icons";
import {
  buildComprehensiveStory,
  buildDietStory,
  buildWorkoutStory,
  type ViewStoryBundle,
} from "./insightsEngine";
import { dailyMetricTrendHtml, effectiveWeeklySessions, focusBodyParts, goalNutrients, goalPrompt } from "./profileGoals";
import { renderEmptyHero } from "./shell";
import {
  activeBriefing,
  hostState,
  OVERVIEW_VIEWS,
  uiState,
  type FeedbackFilter,
  type OverviewView,
} from "./state";
import { esc, TRIGGER_LABELS } from "./utils";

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

export function renderDomainCoverage(analysis: Record<string, any>): string {
  const domains = analysis.available_domains ?? {
    workout: (analysis.workout?.total_clean_sessions ?? 0) > 0,
    meal: (analysis.meal?.overall?.meal_count ?? 0) > 0,
    weight: (analysis.weight?.count ?? 0) > 0,
    feedback: ((analysis.timeline ?? []) as TimelineEntry[]).some((t) => Boolean(t.feedback)),
    activity: ((analysis.activity?.count ?? analysis.steps?.count ?? 0) as number) > 0,
    sleep: (analysis.sleep?.count ?? 0) > 0,
    goals: (analysis.goals?.count ?? 0) > 0,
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
    ...(domains.goals ? [{ key: "goals", label: tr("목표", "Goals"), active: true }] : []),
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
  view: OverviewView,
  buildFallback: () => ViewStoryBundle,
): { story: ViewStoryBundle; isAi: boolean } {
  const activeId = uiState.payload?.activeDataset?.id;
  const briefing = uiState.payload?.briefing;
  const aiView = briefing && briefing.datasetId === activeId ? briefing.views?.[view] : undefined;
  if (!aiView) {
    return { story: buildFallback(), isAi: false };
  }
  if (Array.isArray(aiView.conclusions) && aiView.conclusions.length > 0) {
    return { isAi: true, story: { conclusions: aiView.conclusions } };
  }
  return { isAi: true, story: buildFallback() };
}

function renderComprehensiveView(analysis: Record<string, any>): string {
  const hygiene = analysis.data_hygiene ?? { warning_count: 0, warnings: [] };
  const timeline = (analysis.timeline ?? []) as TimelineEntry[];
  const allFeedbacks = timeline.filter((t) => Boolean(t.feedback));
  const profile = uiState.payload?.profile as Record<string, any> | undefined;
  const { story, isAi } = resolveViewStory("comprehensive", () => buildComprehensiveStory(analysis));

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
                        hostState.canUpdateContext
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
  const { story, isAi } = resolveViewStory("workout", () => buildWorkoutStory(analysis));
  const range = detailPeriodRange(uiState.payload?.activeDataset?.period, (analysis.timeline ?? []) as Record<string, any>[]);
  const weeks = range
    ? weeklySessionCounts(
        ((wo.sessions_detail ?? []) as Array<Record<string, any>>).map((s) => String(s.date ?? "")).filter(Boolean),
        range,
      )
    : [];
  const wkGoal = effectiveWeeklySessions(profile, analysis);
  const target = wkGoal?.value ?? null;

  const frequencyHtml = renderDetailSection({
    id: "wo-step-1",
    kicker: tr("운동 · 1", "Workout · 1"),
    question: tr("일주일에 몇 번 했고, 목표를 채웠나?", "How many times a week, and did you hit your target?"),
    controlsHtml: wkGoal ? "" : `<span class="stat-goal">${goalPrompt("training", tr("주당 목표 횟수 입력", "Set a weekly target"))}</span>`,
    bodyHtml: renderWeeklySessionsChart(weeks, target, wkGoal?.source ?? "profile"),
    ...explainFields(resolveExplain("workout", "frequency", explainWorkoutFrequency(wo, profile, weeks, analysis.goals))),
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
    bodyHtml: renderExerciseExplorer(wo, uiState.exerciseBodyFilter, uiState.selectedExercise, hostState.canUpdateContext, uiState.attachedContextId),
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
  const { story, isAi } = resolveViewStory("diet", () => buildDietStory(analysis));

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
    : hostState.canMessage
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

  return uiState.overviewView === "workout"
    ? renderWorkoutView(analysis)
    : uiState.overviewView === "diet"
      ? renderDietView(analysis)
      : renderComprehensiveView(analysis);
}

export function renderOverviewTab(): string {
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
