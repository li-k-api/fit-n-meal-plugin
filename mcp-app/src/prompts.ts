import { getLocale, tr } from "./i18n";
import {
  focusOptionsFor,
  PERSONA_LABELS,
  REVIEW_FOCUS_IDS,
  uiState,
  type DatasetMeta,
  type SavedInsight,
} from "./state";

export function buildBriefingPrompt(dataset: DatasetMeta): string {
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
    `   - 저장하는 모든 문장은 한국어로 작성하세요.`,
    `   - 분석 깊이 ${uiState.briefingEffort}에 맞춰 문장 밀도를 조율하되, 위 글자 수와 문장 수는 넘기지 마세요.`,
    `   - 비교한 날이 한쪽이라도 5일 미만이거나, 한 달에 3일 미만 나온 음식(예: 음주 2회)은 원인처럼 쓰지 마세요.`,
    `   - 이 플러그인은 운동 · 식단 코칭에 집중합니다. 수면은 평균 시간 정도만 언급하고 수면 개선을 조언하거나 기록을 권하지 마세요.`,
    `   - 피부 · 컨디션 내용은 의학적 진단이 아니라 기록에서 보이는 단서로 쓰세요.`,
    `   - 전문 용어(\`MA7\`, \`1RM\`, \`n=\`) 대신 쉬운 말(7일 평균, 추정 최대 무게, 15일 중)을 쓰세요.`,
    `   - 카드의 큰 숫자와 차트는 워크벤치가 직접 계산하므로, 문장 속 숫자는 컨텍스트 JSON 값과 같아야 합니다.`,
    `   - \`analysis.goals.count > 0\`이면 CSV \`[목표]\` 진행률(체중·주간 운동 횟수/시간/볼륨·일일 본식 끼니·연속 기록)을 근거로 쓰되, \`user-profile.md\` 목표가 있으면 프로필을 우선하세요.`,
    `   - \`workout.time_of_day\`, \`workout.method_breakdown\`, \`correlations.workout_timing_context\`가 있으면 운동 시간대·방식·식사/수면 전후 맥락도 반영하세요.`,
    `   - JSON의 카테고리 값(\`late_night\`, \`tired\`, \`shoulder\`, \`machine\`, \`in_progress\` 등 영문 코드)은 그대로 쓰지 말고 자연스러운 한국어(야식, 지침, 어깨, 머신, 진행중 등)로 풀어 쓰세요.`,
    `4. 저장 후 백그라운드 대화에는 2~3줄 완료 보고만 남기세요.`,
  ].join("\n");
}

/** The same request for an English workbench; every saved line must be in English. */
export function buildBriefingPromptEn(dataset: DatasetMeta): string {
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
    `   - When \`analysis.goals.count > 0\`, reference CSV goal progress (weight, weekly sessions/duration/volume, daily main meals, streaks), giving priority to profile goals when set.`,
    `   - When present, weave in \`workout.time_of_day\`, \`workout.method_breakdown\`, and \`correlations.workout_timing_context\`.`,
    `   - The JSON reports categories as codes (late_night, tired, shoulder, machine, in_progress, ...); write them as plain words.`,
    `4. After saving, leave only a 2–3 line completion note in the background chat.`,
  ].join("\n");
}

export function buildAnalysisPrompt(): string {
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

export function buildFollowUpPrompt(insight: SavedInsight | undefined, question: string): string {
  if (!insight) return question;
  return tr(
    `[이전 분석 컨텍스트: ${insight.title}]\n${insight.contextSnippet}\n\n후속 지식 질문: ${question}`,
    `[Earlier analysis: ${insight.title}]\n${insight.contextSnippet}\n\nFollow-up question (answer in English): ${question}`,
  );
}
