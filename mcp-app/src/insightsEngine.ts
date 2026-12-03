import { FLAG_LABELS, TRIGGER_LABELS, fmtHour, fmtInt, fmtNum, fmtSigned } from "./charts/shared";
import { codeLabel, tr } from "./i18n";

export interface StoryTakeaway {
  tone: "positive" | "attention" | "neutral";
  badge: string;
  headline: string;
  detail?: string;
}

export interface ActionConclusion {
  priority: number;
  tag: string;
  title: string;
  reason: string;
  action: string;
}

export interface ViewStoryBundle {
  verdictTone: "positive" | "attention" | "neutral";
  verdictHeadline: string;
  verdictSubline: string;
  pillars: {
    strength: string;
    bottleneck: string;
    nextFocus: string;
  };
  takeaways: Record<string, StoryTakeaway>;
  conclusions: ActionConclusion[];
}

type Pair = [ko: string, en: string];

function impactName(label: Pair, withAction: Pair): { readonly label: string; readonly withAction: string } {
  return {
    get label() {
      return tr(...label);
    },
    get withAction() {
      return tr(...withAction);
    },
  };
}

const IMPACT_NAMES: Record<string, { readonly label: string; readonly withAction: string }> = {
  late_night: impactName(["야식(21시 이후)", "Late-night snacks (after 9 pm)"], ["야식을 먹은 날", "a day with a late-night snack"]),
  high_sodium: impactName(["고나트륨 식사(3.3점↑)", "Salty meals (3.3+)"], ["짠 음식을 먹은 날", "a day with salty food"]),
  high_refined_carb: impactName(["고정제탄수 식사(3.8점↑)", "Carb-heavy meals (3.8+)"], ["밀가루·당류를 많이 먹은 날", "a day heavy on flour and sugar"]),
  workout_day: impactName(["운동 수행 여부", "Workout or not"], ["운동을 한 날", "a workout day"]),
};

function nutrientName(name: Pair, goodHigh: boolean): { readonly name: string; goodHigh: boolean } {
  return {
    get name() {
      return tr(...name);
    },
    goodHigh,
  };
}

const NUTRIENT_LABELS: Record<string, { readonly name: string; goodHigh: boolean }> = {
  protein: nutrientName(["단백질", "Protein"], true),
  fiber: nutrientName(["식이섬유", "Fiber"], true),
  refined_carb: nutrientName(["정제탄수", "Refined carbs"], false),
  fat: nutrientName(["유분·지방", "Fat"], false),
  sodium: nutrientName(["나트륨", "Sodium"], false),
};

function safeNum(v: unknown): number | null {
  if (v == null || Number.isNaN(Number(v))) return null;
  return Number(v);
}

export function buildComprehensiveStory(analysis: Record<string, any>): ViewStoryBundle {
  const wo = analysis.workout ?? {};
  const meal = analysis.meal ?? {};
  const mealOverall = meal.overall ?? {};
  const weight = analysis.weight ?? {};
  const activity = analysis.activity ?? analysis.steps ?? {};
  const sleep = analysis.sleep ?? {};
  const timeline = (analysis.timeline ?? []) as Array<Record<string, any>>;
  const correlations = analysis.correlations ?? {};

  // 1. Timeline takeaway
  const weightSeries = (weight.series ?? []) as Array<Record<string, any>>;
  const netDelta = safeNum(weight.net_change_kg);
  const ma7 = safeNum(weight.latest_ma7_kg);
  const minKg = safeNum(weight.min_kg);
  const maxKg = safeNum(weight.max_kg);
  const jumpEntry = weightSeries
    .filter((p) => p.delta_kg != null)
    .sort((a, b) => Math.abs(b.delta_kg) - Math.abs(a.delta_kg))[0];

  const fbEntries = timeline.filter((t) => Boolean(t.feedback));
  const symptomEntries = timeline.filter((t) => (t.feedback_flags ?? []).length > 0);
  const tiredSessions = ((wo.sessions_detail ?? []) as Array<Record<string, any>>).filter(
    (s) => s.condition === "tired",
  );

  let timelineTakeaway: StoryTakeaway;
  if (weightSeries.length >= 2 && ma7 != null) {
    const trendWord =
      netDelta == null
        ? "유지 중"
        : netDelta <= -0.5
          ? "완만히 감소 중"
          : netDelta >= 0.5
            ? "소폭 증가 중"
            : "안정적으로 유지 중";
    const jumpHint =
      jumpEntry && Math.abs(jumpEntry.delta_kg) >= 0.6
        ? ` (${jumpEntry.date.slice(5)}에 하루 ${fmtSigned(jumpEntry.delta_kg, 1, "kg")} 급변)`
        : "";
    timelineTakeaway = {
      tone: tiredSessions.length >= 2 || symptomEntries.length >= 3 ? "attention" : "positive",
      badge: "흐름 요약",
      headline: `체중 7일 평균 추세선은 ${fmtNum(ma7, 1)}kg으로 전체 기간 ${trendWord}입니다${jumpHint}.`,
      detail: `기록 범위 ${fmtNum(minKg, 1)}~${fmtNum(maxKg, 1)}kg · 운동 ${wo.total_clean_sessions ?? 0}회 · 증상/피로 메모 ${symptomEntries.length}일`,
    };
  } else {
    timelineTakeaway = {
      tone: "neutral",
      badge: "기록 현황",
      headline: `운동 ${wo.total_clean_sessions ?? 0}회, 식단 ${mealOverall.meal_count ?? 0}끼, 피드백 ${fbEntries.length}건이 날짜축 위에 정리되었습니다.`,
      detail: "체중 기록이 2일 이상 쌓이면 7일 평균 추세선이 함께 표시됩니다.",
    };
  }

  // 2. Next-day weight impact takeaway
  const impact = correlations.next_day_weight_impact ?? {};
  const impactCandidates = Object.entries(IMPACT_NAMES)
    .map(([key, meta]) => {
      const stat = impact[key] as Record<string, any> | undefined;
      const withD = safeNum(stat?.with_avg_delta_kg);
      const withoutD = safeNum(stat?.without_avg_delta_kg);
      const withN = Number(stat?.with_n ?? 0);
      const withoutN = Number(stat?.without_n ?? 0);
      if (withD == null || withN < 1) return null;
      const diff = withoutD != null && withoutN >= 1 ? withD - withoutD : withD;
      return { key, meta, withD, withoutD, withN, withoutN, diff };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

  const topImpact = impactCandidates.find((c) => c.key !== "workout_day" && c.withD > 0) ?? impactCandidates[0];
  let weightImpactTakeaway: StoryTakeaway;
  if (topImpact) {
    const withoutStr =
      topImpact.withoutD != null
        ? `, 반대의 날은 평균 ${fmtSigned(topImpact.withoutD, 2, "kg")}`
        : "";
    weightImpactTakeaway = {
      tone: topImpact.withD >= 0.15 && topImpact.key !== "workout_day" ? "attention" : "neutral",
      badge: "체중 변동 주원인",
      headline: `${topImpact.meta.withAction} 다음 날 체중은 평균 ${fmtSigned(topImpact.withD, 2, "kg")} 변했고${withoutStr} 나타났습니다.`,
      detail: `${topImpact.meta.label} 관측 ${topImpact.withN}일 기준 · 하루 단위 급등은 수분·염분 영향이 큽니다.`,
    };
  } else {
    weightImpactTakeaway = {
      tone: "neutral",
      badge: "체중 비교",
      headline: "연속된 날짜의 체중 기록이 부족해 익일 체중 변화를 비교하기 어렵습니다.",
      detail: "이틀 연속 체중이 기록되면 식단·야식·운동 여부에 따른 다음 날 체중 차이를 자동 비교합니다.",
    };
  }

  // 3. D-1/D-2 trigger lag takeaway (filter out tiny-sample noise <3 occurrences or <2 symptom hits)
  const lag = correlations.trigger_lag_rates ?? {};
  const baselineRates = (lag.baseline_rates ?? {}) as Record<string, number>;
  const anySym = lag.symptom_groups?.any_symptom;
  const symDays = Number(anySym?.days ?? 0);
  const symRates = (anySym?.rates ?? {}) as Record<string, number>;
  const tagCounts = (meal.trigger_tag_counts ?? {}) as Record<string, number>;
  const lateDayCount = Number(meal.late_night_day_count ?? mealOverall.late_night_count ?? 0);

  const rankedTriggers = Object.keys(TRIGGER_LABELS)
    .map((trig) => {
      const sRate = symRates[trig] ?? 0;
      const bRate = baselineRates[trig] ?? 0;
      const occurrences = trig === "late_night" ? lateDayCount : Number(tagCounts[trig] ?? 0);
      const symHits = Math.round((sRate * symDays) / 100);
      return {
        trig,
        label: TRIGGER_LABELS[trig] ?? trig,
        sRate,
        bRate,
        lift: sRate - bRate,
        occurrences,
        symHits,
      };
    })
    .filter((t) => t.occurrences >= 3 && t.symHits >= 2)
    .sort((a, b) => b.lift - a.lift || b.sRate - a.sRate);
  const topTrig = rankedTriggers[0];

  let triggerLagTakeaway: StoryTakeaway;
  if (symDays > 0 && topTrig && topTrig.sRate > 0) {
    const liftWord =
      topTrig.lift >= 5
        ? `평소(${topTrig.bRate.toFixed(0)}%)보다 +${topTrig.lift.toFixed(0)}%p 더 자주`
        : `${topTrig.sRate.toFixed(0)}% 비율로`;
    triggerLagTakeaway = {
      tone: topTrig.lift >= 10 ? "attention" : "neutral",
      badge: "지연 반응 단서",
      headline: `피로·면역 등 증상 기록 직전 1~2일 안에 '${topTrig.label}'이(가) ${liftWord} 나타났습니다.`,
      detail: `증상 기록 ${symDays}일 중 ${topTrig.symHits}회 동반 (전체 ${topTrig.occurrences}회 관측, 소표본은 참고용 가설)`,
    };
  } else {
    triggerLagTakeaway = {
      tone: symDays >= 3 ? "neutral" : "positive",
      badge: symDays >= 3 ? "식단 원인 불명확" : "컨디션 안정",
      headline:
        symDays >= 3
          ? "증상 직전 1~2일에 반복적으로 몰린 특정 음식 트리거는 뚜렷하지 않아, 스트레스·피로 등 생활 요인 영향이 큽니다."
          : "증상(피로·면역·피부)이 겹친 날짜가 적어 특이 음식 트리거가 두드러지지 않았습니다.",
      detail: "일일 피드백에 피부·피로 메모를 함께 남기면 음식 vs 생활 피로를 더 정밀하게 분리할 수 있습니다.",
    };
  }

  // 4. Feedback takeaway
  const flagCounts: Record<string, number> = {};
  for (const item of fbEntries) {
    for (const fl of (item.feedback_flags ?? []) as string[]) {
      flagCounts[fl] = (flagCounts[fl] ?? 0) + 1;
    }
  }
  const topFlagEntry = Object.entries(flagCounts).sort((a, b) => b[1] - a[1])[0];
  const feedbackTakeaway: StoryTakeaway =
    fbEntries.length > 0
      ? {
          tone: symptomEntries.length >= 3 ? "attention" : "neutral",
          badge: "컨디션 신호",
          headline: topFlagEntry
            ? `일일 메모 ${fbEntries.length}건 중 '${FLAG_LABELS[topFlagEntry[0]] ?? topFlagEntry[0]}' 신호가 ${topFlagEntry[1]}회로 가장 많았습니다.`
            : `총 ${fbEntries.length}건의 일일 피드백이 기록되어 있습니다.`,
          detail: "피로·면역 칩으로 해당 날짜만 모아 전후 식단/운동 맥락을 대조해 볼 수 있습니다.",
        }
      : {
          tone: "neutral",
          badge: "메모 비어있음",
          headline: "아직 기록된 일일 피드백이 없습니다.",
          detail: "피곤함·피부 상태를 한 줄로 남기면 생활 요인과 음식 요인을 분리할 수 있습니다.",
        };

  // Extra coverage for activity/sleep
  const extraParts: string[] = [];
  if (activity.count > 0 && activity.avg_steps != null) {
    extraParts.push(`일평균 ${fmtInt(activity.avg_steps)}보`);
  }
  if (sleep.count > 0 && sleep.avg_hours != null) {
    extraParts.push(`평균 수면 ${fmtNum(sleep.avg_hours, 1)}시간`);
  }

  if (timelineTakeaway.detail && extraParts.length > 0) {
    timelineTakeaway.detail = `${timelineTakeaway.detail} · ${extraParts.join(" · ")}`;
  }

  // Overall Verdict & Pillars
  const mealScore = safeNum(mealOverall.avg_score);
  const avgPerWeek = safeNum(wo.avg_sessions_per_week);
  const strengthParts: string[] = [];
  if (ma7 != null) strengthParts.push(`체중 추세(${fmtNum(ma7, 1)}kg) 안정`);
  if ((wo.total_clean_sessions ?? 0) > 0) {
    strengthParts.push(
      avgPerWeek != null ? `주 ${fmtNum(avgPerWeek, 1)}회 꾸준한 운동` : `운동 ${wo.total_clean_sessions}회 수행`,
    );
  }
  if (activity.count > 0 && activity.avg_steps != null) {
    strengthParts.push(`활동량 평균 ${fmtInt(activity.avg_steps)}보`);
  }

  const bottleneckParts: string[] = [];
  if (topImpact && topImpact.withD >= 0.15 && topImpact.key !== "workout_day") {
    bottleneckParts.push(`${topImpact.meta.label} 후 익일 ${fmtSigned(topImpact.withD, 2, "kg")}`);
  }
  if (topTrig && topTrig.lift >= 10) {
    bottleneckParts.push(`증상 전 ${topTrig.label} +${topTrig.lift.toFixed(0)}%p`);
  }
  if (tiredSessions.length > 0) {
    bottleneckParts.push(`운동 '지침' ${tiredSessions.length}회`);
  }
  if (bottleneckParts.length === 0 && mealScore != null && mealScore < 3.0) {
    bottleneckParts.push(`식단 평균 ${fmtNum(mealScore, 2)}점 개선 여지`);
  }

  const verdictTone: ViewStoryBundle["verdictTone"] =
    symptomEntries.length >= 3 || (topTrig && topTrig.lift >= 15) ? "attention" : "positive";

  const verdictHeadline =
    verdictTone === "attention"
      ? `체중과 운동 리듬은 안정적이지만, ${topTrig && topTrig.lift >= 10 ? `'${topTrig.label}'과 피로 누적` : "피로 누적과 야식 패턴"}이 컨디션을 흔들고 있습니다.`
      : `기록된 ${timeline.length}일 동안 체중·운동·생활 리듬이 전반적으로 큰 이탈 없이 유지되고 있습니다.`;

  const verdictSubline = [
    ma7 != null ? `7일 평균 체중 ${fmtNum(ma7, 1)}kg` : null,
    (wo.total_clean_sessions ?? 0) > 0 ? `운동 ${wo.total_clean_sessions}세션` : null,
    mealScore != null ? `식단 평균 ${fmtNum(mealScore, 2)}점` : null,
    activity.count > 0 && activity.avg_steps != null
      ? `활동 ${fmtInt(activity.avg_steps)}보 (${activity.count}일)`
      : null,
    sleep.count > 0 && sleep.avg_hours != null ? `수면 ${fmtNum(sleep.avg_hours, 1)}h (${sleep.count}일)` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // 3 Prioritized Comprehensive Conclusions
  const conclusions: ActionConclusion[] = [
    topImpact && topImpact.withD >= 0.1 && topImpact.key !== "workout_day"
      ? {
          priority: 1,
          tag: tr("체중·수분 변동 관리", "Weight & water swings"),
          title: tr(`${topImpact.meta.label} 빈도부터 주 1~2회 줄이기`, `Cut ${topImpact.meta.label.toLowerCase()} by 1–2 a week first`),
          reason: tr(
            `${topImpact.meta.withAction} 다음 날 평균 ${fmtSigned(topImpact.withD, 2, "kg")} 상승이 관측되었습니다(${topImpact.withN}일 기준).`,
            `After ${topImpact.meta.withAction}, weight rose ${fmtSigned(topImpact.withD, 2, " kg")} on average the next day (${topImpact.withN} days).`,
          ),
          action: tr(
            "단기 체중 급등을 막기 위해 야식·고염 섭취일 다음 날은 수분 섭취와 7일 평균 추세선을 함께 보세요.",
            "To avoid short-term spikes, drink water the day after late-night or salty eating, and judge by the 7-day average.",
          ),
        }
      : {
          priority: 1,
          tag: tr("일일 체중 추세 유지", "Steady weight trend"),
          title: tr("하루 변동 대신 7일 평균 추세선 기준으로 점검하기", "Judge by the 7-day average, not daily swings"),
          reason:
            ma7 != null
              ? tr(`현재 7일 평균은 ${fmtNum(ma7, 1)}kg으로 큰 이탈 없이 유지 중입니다.`, `The 7-day average is holding steady at ${fmtNum(ma7, 1)} kg.`)
              : tr("체중 기록이 꾸준히 누적되고 있습니다.", "Your weigh-ins are building up steadily."),
          action: tr(
            "주 3~4회 이상 같은 시간대 공복 체중을 유지해 추세의 정확도를 높이세요.",
            "Weigh yourself fasted at the same time 3–4+ times a week for a sharper trend.",
          ),
        },
    topTrig && symDays > 0 && topTrig.lift >= 10
      ? {
          priority: 2,
          tag: tr("컨디션·면역 방어", "Condition & immunity"),
          title: tr(`피곤하거나 스트레스 높은 날 '${topTrig.label}' 겹치지 않기`, `Avoid '${topTrig.label}' on tired or stressful days`),
          reason: tr(
            `증상 기록 직전 1~2일에 ${topTrig.label} 비율이 ${topTrig.sRate.toFixed(0)}%로 평소(${topTrig.bRate.toFixed(0)}%)보다 높았습니다.`,
            `${topTrig.label} appeared ${topTrig.sRate.toFixed(0)}% of the time 1–2 days before symptoms, more than usual (${topTrig.bRate.toFixed(0)}%).`,
          ),
          action: tr(
            "업무 피로가 쌓인 날만큼은 야식·정제탄수·카페인 늦은 섭취를 먼저 피하세요.",
            "On days when work fatigue builds, skip late-night snacks, refined carbs and late caffeine first.",
          ),
        }
      : {
          priority: 2,
          tag: tr("회복·피로 균형", "Recovery & fatigue"),
          title:
            tiredSessions.length > 0
              ? tr(
                  `고볼륨 '지침' 세션(${tiredSessions.map((s) => s.date.slice(5)).join(", ")}) 다음 날 회복 우선`,
                  `Prioritize recovery after heavy 'tired' sessions (${tiredSessions.map((s) => s.date.slice(5)).join(", ")})`,
                )
              : tr("운동 강도와 컨디션 메모를 함께 연결해 추적하기", "Track workout intensity together with condition notes"),
          reason:
            tiredSessions.length > 0
              ? tr("운동 후 지침 상태가 기록된 날은 회복 버퍼가 부족했을 가능성이 큽니다.", "Days logged as 'tired' after a workout likely lacked recovery room.")
              : tr(
                  "일일 피드백에 운동 후 피로와 피부 상태를 남기면 원인 분리가 정교해집니다.",
                  "Noting post-workout fatigue and skin in your daily notes helps tell causes apart.",
                ),
          action: tr("다음 달 일일 피드백에 '피로/피부 1~5' 1줄 기록을 유지해 보세요.", "Next month, add a one-line 'fatigue/skin 1–5' to your daily notes."),
        },
    {
      priority: 3,
      tag: activity.count > 0 ? tr("활동량 연계", "Activity") : tr("세부 병목 점검", "Find the details"),
      title:
        activity.count > 0
          ? tr("활동량과 운동/식단 리듬을 함께 점검하기", "Check activity alongside workout and meal rhythm")
          : tr("자세히 보기의 운동 · 식단 탭에서 세부 병목 확인하기", "Find specific bottlenecks in the Workout and Diet detail tabs"),
      reason:
        activity.count > 0
          ? tr(
              `최근 ${activity.count}일간 평균 ${fmtInt(activity.avg_steps)}보(활동 ${activity.avg_active_kcal ?? "-"}kcal) 데이터가 종합 타임라인과 자동 연결되었습니다.`,
              `${activity.count} days of activity, averaging ${fmtInt(activity.avg_steps)} steps (${activity.avg_active_kcal ?? "-"} active kcal), are linked to the timeline.`,
            )
          : tr(
              "큰 원인을 찾았다면 운동 · 식단 세부 지표에서 구체적인 교체 대상을 좁혀야 합니다.",
              "Once you know the big cause, narrow down what to change in the workout and diet details.",
            ),
      action: tr(
        "자세히 보기에서 운동 · 식단 탭으로 전환해 부위 공백과 취약 끼니를 확인하세요.",
        "Switch to the Workout and Diet tabs in detail view to see body-part gaps and weak meals.",
      ),
    },
  ];

  return {
    verdictTone,
    verdictHeadline,
    verdictSubline,
    pillars: {
      strength: strengthParts.join(" · ") || "데이터 기록 시작 단계",
      bottleneck: bottleneckParts.join(" · ") || "뚜렷한 급락 신호 없음",
      nextFocus:
        topTrig && topTrig.lift >= 10
          ? `피로 누적일의 ${topTrig.label} 줄이기`
          : "운동 · 식단 탭의 1순위 병목 교정",
    },
    takeaways: {
      timeline: timelineTakeaway,
      weightImpact: weightImpactTakeaway,
      triggerLag: triggerLagTakeaway,
      feedback: feedbackTakeaway,
    },
    conclusions,
  };
}

export function buildWorkoutStory(analysis: Record<string, any>): ViewStoryBundle {
  const wo = analysis.workout ?? {};
  const sessionsCount = Number(wo.total_clean_sessions ?? 0);
  if (sessionsCount === 0) {
    return {
      verdictTone: "neutral",
      verdictHeadline: "아직 분석할 핏앤밀 운동 기록이 없습니다.",
      verdictSubline: "CSV에 [운동] 섹션이 포함되면 루틴 균형, 피로도, 종목별 성장을 자동 분석합니다.",
      pillars: {
        strength: "운동 데이터 대기 중",
        bottleneck: "-",
        nextFocus: "핏앤밀에서 운동 1세션 이상 기록 후 내보내기",
      },
      takeaways: {
        weeklySplit: { tone: "neutral", badge: "기록 없음", headline: "주차별 부위 분할 데이터가 없습니다." },
        fatigueRest: { tone: "neutral", badge: "기록 없음", headline: "휴식시간 및 컨디션 데이터가 없습니다." },
        exerciseProgression: { tone: "neutral", badge: "기록 없음", headline: "종목별 추정 1회 최대중량 데이터가 없습니다." },
      },
      conclusions: [
        {
          priority: 1,
          tag: tr("데이터 연결", "Connect data"),
          title: tr("핏앤밀 앱에서 운동 세션을 기록하고 CSV 내보내기", "Log workouts in the Fit&Meal app and export a CSV"),
          reason: tr("현재 불러온 CSV에 유효한 운동 세션이 없습니다.", "The loaded CSV has no valid workout sessions."),
          action: tr("운동명·무게·횟수·운동후컨디션을 포함해 다시 불러오세요.", "Load it again with exercise, weight, reps and post-workout condition."),
        },
      ],
    };
  }

  const bpMap = (wo.body_parts ?? {}) as Record<
    string,
    { sets: number; set_share_pct: number; volume_kg: number; volume_share_pct: number; days: number }
  >;
  const matrix = wo.weekly_body_part_matrix ?? { body_parts: [], weeks: [] };
  const weeks = (matrix.weeks ?? []) as Array<{ label: string; cells: Record<string, { sets: number; volume_kg: number }> }>;
  const coreParts = ["chest", "back", "legs", "shoulder", "arms", "core"];

  // Keys below are body-part codes; the entries built for display carry the label instead.
  const sortedBySets = Object.entries(bpMap)
    .sort((a, b) => b[1].sets - a[1].sets)
    .map(([bp, info]) => [codeLabel("body_part", bp), info] as [string, (typeof bpMap)[string]]);
  const topParts = sortedBySets.slice(0, 2);
  const gapCandidate = coreParts
    .map((bp) => {
      const info = bpMap[bp];
      const activeWeeks = weeks.filter((wk) => (wk.cells?.[bp]?.sets ?? 0) > 0).length;
      return {
        bp: codeLabel("body_part", bp),
        sets: info?.sets ?? 0,
        share: info?.set_share_pct ?? 0,
        activeWeeks,
        totalWeeks: weeks.length,
      };
    })
    .sort((a, b) => a.activeWeeks - b.activeWeeks || a.sets - b.sets)[0];

  const maxDiscrepancy = Object.entries(bpMap)
    .map(([bp, info]) => ({
      bp: codeLabel("body_part", bp),
      diff: info.volume_share_pct - info.set_share_pct,
      setShare: info.set_share_pct,
      volShare: info.volume_share_pct,
    }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];

  const isSevereGap = gapCandidate && (gapCandidate.sets === 0 || (weeks.length >= 2 && gapCandidate.activeWeeks <= Math.floor(weeks.length / 2)));

  const weeklySplitTakeaway: StoryTakeaway = {
    tone: isSevereGap ? "attention" : "positive",
    badge: isSevereGap ? "부위 공백 감지" : "분할 균형 양호",
    headline:
      topParts.length >= 2 && gapCandidate
        ? `${topParts[0][0]}(${topParts[0][1].set_share_pct}%)·${topParts[1][0]}(${topParts[1][1].set_share_pct}%) 비중이 가장 높고, '${gapCandidate.bp}'은 ${weeks.length}주 중 ${gapCandidate.activeWeeks}주만 수행(${gapCandidate.share}%)해 가장 비어 있습니다.`
        : `총 ${sessionsCount}세션, ${wo.total_sets ?? 0}세트가 기록되었습니다.`,
    detail:
      maxDiscrepancy && Math.abs(maxDiscrepancy.diff) >= 4
        ? `${maxDiscrepancy.bp}는 세트 비중(${maxDiscrepancy.setShare}%) 대비 볼륨 비중(${maxDiscrepancy.volShare}%) 차이가 가장 큽니다.`
        : undefined,
  };

  // Fatigue & Rest
  const condBreak = (wo.condition_breakdown ?? {}) as Record<
    string,
    { sessions: number; avg_sets: number; avg_volume_kg: number; avg_rest_sec: number | null; dates: string[] }
  >;
  const fresh = condBreak.refreshed;
  const tired = condBreak.tired;
  const rest = wo.rest_analytics ?? {};
  const medRest = safeNum(rest.median_sec);
  const over180 = Number(rest.buckets?.over_180s ?? 0);
  const measuredSets = Number(rest.measured_sets ?? 0);
  const over180Pct = measuredSets > 0 ? (over180 / measuredSets) * 100 : 0;

  let fatigueTakeaway: StoryTakeaway;
  if (tired && tired.sessions > 0) {
    const freshVolText = fresh ? `개운함 세션(평균 ${fmtInt(fresh.avg_volume_kg)}kg` : "평소";
    const freshRestText = fresh?.avg_rest_sec != null ? `, 휴식 ${fmtNum(fresh.avg_rest_sec, 0)}초)` : fresh ? ")" : "";
    fatigueTakeaway = {
      tone: "attention",
      badge: "피로 임계 신호",
      headline: `'지침' 세션(${tired.sessions}회)은 평균 ${fmtInt(tired.avg_volume_kg)}kg · 휴식 ${fmtNum(tired.avg_rest_sec, 0)}초로 ${freshVolText}${freshRestText}보다 부하와 휴식이 모두 컸습니다.`,
      detail: `전체 세트 휴식 중앙값 ${medRest ?? "-"}초 · 3분(180초) 초과 세트 ${over180}회(${over180Pct.toFixed(0)}%)`,
    };
  } else {
    fatigueTakeaway = {
      tone: over180Pct >= 25 ? "attention" : "positive",
      badge: "휴식 밀도 양호",
      headline: `세트 간 실제 휴식 중앙값은 ${medRest ?? "-"}초이며, '지침'으로 끝난 세션 없이 안정적으로 수행했습니다.`,
      detail: `측정 ${measuredSets}세트 중 3분 초과 휴식은 ${over180}회(${over180Pct.toFixed(0)}%)입니다.${rest.target_compliance ? ` · 목표 준수율 ${rest.target_compliance.compliance_pct}%` : ""}`,
    };
  }

  // Exercise Progression
  const exSeries = Object.entries((wo.exercise_series ?? {}) as Record<string, Record<string, any>>);
  const multiEx = exSeries.filter(([, v]) => (v.points?.length ?? 0) >= 2 && v.trend_pct != null);
  const rising = multiEx.filter(([, v]) => Number(v.trend_pct) > 2).sort((a, b) => Number(b[1].trend_pct) - Number(a[1].trend_pct));
  const falling = multiEx.filter(([, v]) => Number(v.trend_pct) < -2).sort((a, b) => Number(a[1].trend_pct) - Number(b[1].trend_pct));
  const topGainer = rising[0];

  const progressionTakeaway: StoryTakeaway =
    multiEx.length > 0
      ? {
          tone: rising.length >= falling.length ? "positive" : "attention",
          badge: "점진적 과부하",
          headline: topGainer
            ? `2회 이상 기록된 ${multiEx.length}종목 중 ${rising.length}종목의 추정 1회 최대중량(1RM)이 상승했고, '${topGainer[0]}'이(${fmtSigned(topGainer[1].trend_pct, 1, "%")}) 가장 크게 늘었습니다.`
            : `2회 이상 반복한 ${multiEx.length}종목 중 하락 추세 종목이 ${falling.length}개 있어 중량·컨디션 점검이 필요합니다.`,
          detail: "좌측 목록에서 부위를 눌러 종목별 최고 무게와 최근 세트 구성을 확인하세요.",
        }
      : {
          tone: "neutral",
          badge: "단일 기록",
          headline: "종목별 성장 추이를 비교하려면 같은 종목을 2세션 이상 수행한 기록이 필요합니다.",
          detail: "좌측에서 종목을 선택하면 현재 기록된 최고 무게와 세트 구성을 볼 수 있습니다.",
        };

  const verdictTone: ViewStoryBundle["verdictTone"] = isSevereGap || (tired && tired.sessions >= 2) ? "attention" : "positive";
  const avgWeekStr = wo.avg_sessions_per_week != null ? `주 평균 ${fmtNum(wo.avg_sessions_per_week, 1)}회` : `총 ${sessionsCount}회`;

  const verdictHeadline =
    isSevereGap && gapCandidate
      ? `${avgWeekStr}로 성실히 운동하고 있지만, '${gapCandidate.bp}' 빈도 보강이 가장 시급한 과제입니다.`
      : `${avgWeekStr} 운동하며 전반적인 부위 밸런스와 점진적 과부하가 순조롭게 진행 중입니다.`;

  const verdictSubline = [
    `${sessionsCount}세션 · ${wo.total_sets ?? 0}세트`,
    `총 볼륨 ${fmtInt(wo.total_volume_kg)}kg`,
    wo.avg_valid_duration_min != null ? `평균 ${wo.avg_valid_duration_min}분` : null,
    medRest != null ? `휴식 중앙값 ${medRest}초` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const conclusions: ActionConclusion[] = [
    gapCandidate
      ? {
          priority: 1,
          tag: tr("루틴 공백 보강", "Fill the routine gap"),
          title: tr(`다음 주 루틴에 '${gapCandidate.bp}' 최소 1~2회 고정 배치하기`, `Schedule '${gapCandidate.bp}' at least 1–2 times next week`),
          reason: tr(
            `${weeks.length}주 동안 '${gapCandidate.bp}'은 ${gapCandidate.activeWeeks}주(${gapCandidate.sets}세트, ${gapCandidate.share}%)만 수행되어 상·하체 대비 비중이 크게 낮습니다.`,
            `Over ${weeks.length} weeks, '${gapCandidate.bp}' was trained in only ${gapCandidate.activeWeeks} (${gapCandidate.sets} sets, ${gapCandidate.share}%), far below other body parts.`,
          ),
          action: tr(
            "기존 상체(가슴·등·팔) 주간에서 2~3세트를 덜어 어깨·부족 부위 메인 1~2종목으로 재배치하세요.",
            "Move 2–3 sets from your upper-body (chest, back, arms) days into 1–2 main lifts for the lagging part.",
          ),
        }
      : {
          priority: 1,
          tag: tr("분할 일관성", "Consistent split"),
          title: tr("주 3~4회 부위 분할 리듬 유지하기", "Keep a 3–4 day split rhythm"),
          reason: tr("모든 주요 부위가 고르게 주간 계획에 포함되고 있습니다.", "Every major body part is getting regular work each week."),
          action: tr(
            "현재 빈도를 유지하면서 주간 총 세트 수만 5~10% 범위에서 점진적으로 조절하세요.",
            "Keep this frequency and adjust weekly sets gradually, within 5–10%.",
          ),
        },
    tired && tired.sessions > 0
      ? {
          priority: 2,
          tag: tr("피로 임계 관리", "Fatigue threshold"),
          title: tr(
            `세션 볼륨 ${fmtInt(Math.max(tired.avg_volume_kg * 0.85, 10000))}kg 근처에서 세트 수 조절하기`,
            `Adjust sets to keep session volume near ${fmtInt(Math.max(tired.avg_volume_kg * 0.85, 10000))} kg`,
          ),
          reason: tr(
            `'지침' 세션 평균은 ${fmtInt(tired.avg_volume_kg)}kg · 휴식 ${fmtNum(tired.avg_rest_sec, 0)}초로, 개운한 날보다 볼륨과 휴식이 모두 길어졌습니다.`,
            `'Tired' sessions averaged ${fmtInt(tired.avg_volume_kg)} kg and ${fmtNum(tired.avg_rest_sec, 0)} s of rest: more volume and longer rests than refreshed days.`,
          ),
          action: tr(
            "휴식이 2분 이상 길어지기 시작하면 마지막 보조 종목 1~2세트를 과감히 줄여 회복 여력을 남기세요.",
            "When rests start stretching past 2 minutes, cut 1–2 sets of the last accessory to leave room to recover.",
          ),
        }
      : {
          priority: 2,
          tag: tr("휴식 밀도 최적화", "Rest density"),
          title:
            over180Pct >= 20
              ? tr("3분 초과 휴식 세트 줄여 집중도 높이기", "Cut rests over 3 minutes to stay focused")
              : tr("현재 세트 간 휴식 리듬(중앙값 90~120초대) 유지하기", "Keep your current rest rhythm (median 90–120 s)"),
          reason: tr(
            `측정 세트의 휴식 중앙값은 ${medRest ?? "-"}초이며, 3분 초과 비율은 ${over180Pct.toFixed(0)}%입니다.`,
            `Median rest is ${medRest ?? "-"} s, and ${over180Pct.toFixed(0)}% of sets rested over 3 minutes.`,
          ),
          action: tr(
            "복합 다관절은 120~150초, 고립 종목은 60~90초로 목표 휴식 타이머를 활용하세요.",
            "Use a rest timer: 120–150 s for compound lifts, 60–90 s for isolation work.",
          ),
        },
    topGainer
      ? {
          priority: 3,
          tag: tr("점진적 과부하", "Progressive overload"),
          title: tr(`'${topGainer[0]}'은 다음 주 2.5~5kg 증량 또는 목표 횟수 +1~2회 도전`, `Next week, add 2.5–5 kg to '${topGainer[0]}' or go for 1–2 more reps`),
          reason: tr(
            `추정 1회 최대중량이 ${fmtSigned(topGainer[1].trend_pct, 1, "%")} 상승해 근신경 적응이 확인되었습니다.`,
            `Estimated one-rep max is up ${fmtSigned(topGainer[1].trend_pct, 1, "%")}, a sign your body is adapting.`,
          ),
          action:
            falling.length > 0
              ? tr(
                  `반면 하락 추세인 '${falling[0][0]}'(${fmtSigned(falling[0][1].trend_pct, 1, "%")})은 중량 고정 후 폼과 휴식부터 재정비하세요.`,
                  `Meanwhile '${falling[0][0]}' is trending down (${fmtSigned(falling[0][1].trend_pct, 1, "%")}): hold the weight and fix form and rest first.`,
                )
              : tr(
                  "최근 세션의 첫 2세트를 기준 무게로 삼아 반동 없이 10회 달성 시 다음 단계로 올리세요.",
                  "Use your first 2 sets from the latest session as the base, and move up once you get 10 clean reps.",
                ),
        }
      : {
          priority: 3,
          tag: tr("기록 연속성", "Consistent logging"),
          title: tr("핵심 메인 종목 4~6개를 정해 매주 동일 운동명으로 누적 기록하기", "Pick 4–6 main lifts and log them under the same names every week"),
          reason: tr(
            "동일 종목이 2세션 이상 쌓여야 추정 1RM 성장 곡선을 정확히 계산할 수 있습니다.",
            "An exercise needs 2+ sessions before its estimated 1RM progress can be charted.",
          ),
          action: tr("종목명을 일관되게 유지해 다음 주부터 성장 폭을 비교해 보세요.", "Keep the names consistent and compare progress from next week."),
        },
  ];

  return {
    verdictTone,
    verdictHeadline,
    verdictSubline,
    pillars: {
      strength: topParts.length ? `${topParts.map(([bp, i]) => `${bp}(${i.sets}세트)`).join("·")} 중심 꾸준한 수행` : `${sessionsCount}세션 수행`,
      bottleneck:
        isSevereGap && gapCandidate
          ? `${gapCandidate.bp} 빈도 공백 (${weeks.length}주 중 ${gapCandidate.activeWeeks}주)`
          : tired?.sessions
            ? `고볼륨 지침 세션 ${tired.sessions}회`
            : "두드러진 부위 공백 없음",
      nextFocus: gapCandidate ? `${gapCandidate.bp} 주 1~2회 고정 배치 + 증량 종목 도전` : "점진적 과부하 유지",
    },
    takeaways: {
      weeklySplit: weeklySplitTakeaway,
      fatigueRest: fatigueTakeaway,
      exerciseProgression: progressionTakeaway,
    },
    conclusions,
  };
}

export function buildDietStory(analysis: Record<string, any>): ViewStoryBundle {
  const meal = analysis.meal ?? {};
  const overall = meal.overall ?? {};
  const mealCount = Number(overall.meal_count ?? 0);

  if (mealCount === 0) {
    return {
      verdictTone: "neutral",
      verdictHeadline: "아직 분석할 핏앤밀 식단 기록이 없습니다.",
      verdictSubline: "CSV에 [식단] 섹션이 포함되면 5대 영양소 병목, 취약 끼니, 24시간 식사 리듬을 자동 분석합니다.",
      pillars: {
        strength: "식단 데이터 대기 중",
        bottleneck: "-",
        nextFocus: "핏앤밀에서 식단 기록 후 내보내기",
      },
      takeaways: {
        balanceOverview: { tone: "neutral", badge: "기록 없음", headline: "5대 영양소 평균 데이터가 없습니다." },
        nutrientHeatmap: { tone: "neutral", badge: "기록 없음", headline: "끼니/방식별 병목 데이터가 없습니다." },
        mealRhythm: { tone: "neutral", badge: "기록 없음", headline: "식사 시간 리듬 데이터가 없습니다." },
        dietPatterns: { tone: "neutral", badge: "기록 없음", headline: "반복 식습관 태그 데이터가 없습니다." },
      },
      conclusions: [
        {
          priority: 1,
          tag: tr("데이터 연결", "Connect data"),
          title: tr("핏앤밀 앱에서 식단을 기록하고 CSV 내보내기", "Log meals in the Fit&Meal app and export a CSV"),
          reason: tr("현재 불러온 CSV에 식단 기록이 없습니다.", "The loaded CSV has no meals."),
          action: tr("식사시간·종류·음식·5대 점수를 포함해 다시 불러오세요.", "Load it again with meal time, type, food and the five scores."),
        },
      ],
    };
  }

  const nuts = (overall.nutrients ?? {}) as Record<string, number | null>;
  const bottlenecks: Array<{ key: string; name: string; val: number; kind: "low" | "high"; severity: number }> = [];
  if (nuts.fiber != null && nuts.fiber < 2.2) {
    bottlenecks.push({ key: "fiber", name: NUTRIENT_LABELS.fiber.name, val: nuts.fiber, kind: "low", severity: (2.5 - nuts.fiber) * 1.4 });
  }
  if (nuts.protein != null && nuts.protein < 2.5) {
    bottlenecks.push({ key: "protein", name: NUTRIENT_LABELS.protein.name, val: nuts.protein, kind: "low", severity: 2.6 - nuts.protein });
  }
  if (nuts.refined_carb != null && nuts.refined_carb >= 3.2) {
    bottlenecks.push({ key: "refined_carb", name: NUTRIENT_LABELS.refined_carb.name, val: nuts.refined_carb, kind: "high", severity: nuts.refined_carb - 2.6 });
  }
  if (nuts.sodium != null && nuts.sodium >= 3.2) {
    bottlenecks.push({ key: "sodium", name: NUTRIENT_LABELS.sodium.name, val: nuts.sodium, kind: "high", severity: nuts.sodium - 2.6 });
  }
  if (nuts.fat != null && nuts.fat >= 3.2) {
    bottlenecks.push({ key: "fat", name: "유분·지방", val: nuts.fat, kind: "high", severity: nuts.fat - 2.6 });
  }
  bottlenecks.sort((a, b) => b.severity - a.severity);

  const primaryBn = bottlenecks[0];
  const secondaryBn = bottlenecks[1];
  const wk = meal.weekday_vs_weekend?.weekday ?? {};
  const we = meal.weekday_vs_weekend?.weekend ?? {};
  const wkScore = safeNum(wk.avg_score);
  const weScore = safeNum(we.avg_score);
  const scoreGap = wkScore != null && weScore != null ? weScore - wkScore : null;

  const balanceTakeaway: StoryTakeaway = {
    tone: bottlenecks.length > 0 ? "attention" : "positive",
    badge: primaryBn ? `1순위 병목: ${primaryBn.name}` : "영양 균형 양호",
    headline: primaryBn
      ? `${primaryBn.name}(${fmtNum(primaryBn.val, 2)}점 · ${primaryBn.kind === "low" ? "부족" : "과다"})${secondaryBn ? `과 ${secondaryBn.name}(${fmtNum(secondaryBn.val, 2)}점)` : ""}이 전체 식단 점수를 끌어내리는 핵심 원인입니다.`
      : `5대 영양 지표가 극단적인 치우침 없이 균형 범위(평균 식단점수 ${fmtNum(overall.avg_score, 2)}점)에 있습니다.`,
    detail:
      scoreGap != null
        ? `평일 ${fmtNum(wkScore, 2)}점 vs 주말 ${fmtNum(weScore, 2)}점 (${scoreGap < -0.1 ? `주말에 ${fmtNum(Math.abs(scoreGap), 2)}점 하락` : scoreGap > 0.1 ? `주말이 ${fmtNum(scoreGap, 2)}점 높음` : "평일·주말 차이 적음"})`
        : undefined,
  };

  // Heatmap takeaway: find lowest meal_type and lowest meal_style (count >= 2)
  // [label, aggregate, code]: labels for the text, codes for the rules.
  const typeEntries = Object.entries((meal.by_meal_type ?? {}) as Record<string, Record<string, any>>)
    .filter(([, v]) => (v.meal_count ?? 0) >= 2 && v.avg_score != null)
    .map(([k, v]) => [codeLabel("meal_type", k), v, k] as [string, Record<string, any>, string]);
  const worstType = [...typeEntries].sort((a, b) => Number(a[1].avg_score) - Number(b[1].avg_score))[0];
  const bestType = [...typeEntries].sort((a, b) => Number(b[1].avg_score) - Number(a[1].avg_score))[0];

  const styleEntries = Object.entries((meal.by_meal_style ?? {}) as Record<string, Record<string, any>>)
    .filter(([k, v]) => k !== "unknown" && (v.meal_count ?? 0) >= 2 && v.avg_score != null)
    .map(([k, v]) => [codeLabel("meal_style", k), v] as [string, Record<string, any>]);
  const worstStyle = [...styleEntries].sort((a, b) => Number(a[1].avg_score) - Number(b[1].avg_score))[0];

  const worstTypeWeakNut = worstType
    ? Object.entries(NUTRIENT_LABELS)
        .map(([k, meta]) => {
          const val = safeNum(worstType[1].nutrients?.[k]);
          if (val == null) return null;
          const badness = meta.goodHigh ? 3.0 - val : val - 2.5;
          return { name: meta.name, val, kind: meta.goodHigh ? "부족" : "높음", badness };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => b.badness - a.badness)[0]
    : null;

  const heatmapTakeaway: StoryTakeaway =
    worstType != null
      ? {
          tone: Number(worstType[1].avg_score) < 2.7 ? "attention" : "neutral",
          badge: "취약 끼니 특정",
          headline: `끼니 중 '${worstType[0]}'(평균 ${fmtNum(worstType[1].avg_score, 2)}점 · ${worstType[1].meal_count}회)이 가장 낮고${worstTypeWeakNut ? `, 특히 ${worstTypeWeakNut.name}(${fmtNum(worstTypeWeakNut.val, 2)})이 ${worstTypeWeakNut.kind}입니다.` : "."}`,
          detail: [
            bestType ? `가장 양호한 끼니: ${bestType[0]}(${fmtNum(bestType[1].avg_score, 2)}점)` : null,
            worstStyle ? `취약 식사방식: ${worstStyle[0]}(${fmtNum(worstStyle[1].avg_score, 2)}점 · ${worstStyle[1].meal_count}끼)` : null,
          ]
            .filter(Boolean)
            .join(" · "),
        }
      : {
          tone: "neutral",
          badge: "분류 요약",
          headline: "식사종류와 식사방식별 점수 차이를 한눈에 비교할 수 있습니다.",
        };

  // Meal Rhythm takeaway
  const ew = meal.eating_window ?? {};
  const peakHour = Object.entries((meal.snack_latenight_hours ?? {}) as Record<string, number>).sort(
    (a, b) => b[1] - a[1],
  )[0];
  const lateCount = Number(overall.late_night_count ?? 0);
  const snackCount = Number(overall.snack_count ?? 0);

  const rhythmTakeaway: StoryTakeaway = {
    tone: lateCount >= 5 || (ew.avg_span_hours != null && ew.avg_span_hours >= 13) ? "attention" : "neutral",
    badge: "시간대 리듬",
    headline:
      ew.avg_first_hour != null && ew.avg_last_hour != null
        ? `평균 식사 시간은 ${fmtHour(ew.avg_first_hour)}~${fmtHour(ew.avg_last_hour)}(약 ${fmtNum(ew.avg_span_hours, 1)}시간)이며, 간식 ${snackCount}회·야식 ${lateCount}회가 주황색 주의 구간을 채우고 있습니다.`
        : `간식 ${snackCount}회, 야식 ${lateCount}회가 기록되었습니다.`,
    detail: peakHour
      ? `간식·야식이 가장 몰리는 시간대: ${peakHour[0]} 전후 (${peakHour[1]}회)${ew.after_midnight_count ? ` · 자정 이후 섭취 ${ew.after_midnight_count}회` : ""}`
      : undefined,
  };

  // Diet Patterns takeaway
  const topTags = Object.entries((meal.trigger_tag_counts ?? {}) as Record<string, number>).slice(0, 2);
  const satiety = (meal.satiety_counts ?? {}) as Record<string, number>;
  const topSatiety = Object.entries(satiety)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => [codeLabel("satiety", k), v] as [string, number])[0];

  const patternTakeaway: StoryTakeaway =
    topTags.length > 0
      ? {
          tone: topTags[0][1] / mealCount >= 0.35 ? "attention" : "neutral",
          badge: "반복 식습관",
          headline: `'${TRIGGER_LABELS[topTags[0][0]] ?? topTags[0][0]}' 포함 식사가 ${topTags[0][1]}회(전체의 ${Math.round((topTags[0][1] / mealCount) * 100)}%)로 가장 자주 반복되었습니다.`,
          detail: [
            topTags[1] ? `2위: ${TRIGGER_LABELS[topTags[1][0]] ?? topTags[1][0]} (${topTags[1][1]}회)` : null,
            topSatiety ? `가장 많은 포만감: '${topSatiety[0]}' (${topSatiety[1]}회)` : null,
          ]
            .filter(Boolean)
            .join(" · "),
        }
      : {
          tone: "positive",
          badge: "패턴 요약",
          headline: "특정 고부하 원재료(밀가루·튀김·주류 등)의 반복 편중이 크지 않습니다.",
        };

  const verdictTone: ViewStoryBundle["verdictTone"] =
    bottlenecks.length >= 2 || lateCount >= 6 || Number(overall.avg_score ?? 3) < 2.9 ? "attention" : "positive";

  const verdictHeadline =
    primaryBn && worstType
      ? `전체 평균 ${fmtNum(overall.avg_score, 2)}점 — '${worstType[0]}'의 ${primaryBn.name} ${primaryBn.kind === "low" ? "부족" : "과다"}${secondaryBn ? ` 및 ${secondaryBn.name} ${secondaryBn.kind === "low" ? "부족" : "과다"}` : ""}만 잡아도 점수가 빠르게 오릅니다.`
      : `총 ${mealCount}끼 평균 ${fmtNum(overall.avg_score, 2)}점으로 식단 기본기가 잘 잡혀 있습니다.`;

  const verdictSubline = [
    `${overall.days ?? 0}일 · ${mealCount}끼 (하루 평균 ${fmtNum(meal.avg_meals_per_day, 1)}끼)`,
    `간식 ${snackCount} · 야식 ${lateCount}회`,
    ew.avg_span_hours != null ? `평균 식사창 ${fmtNum(ew.avg_span_hours, 1)}h` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const conclusions: ActionConclusion[] = [
    primaryBn
      ? {
          priority: 1,
          tag: tr("1순위 영양 교체", "Top nutrition swap"),
          title:
            primaryBn.key === "fiber"
              ? tr("하루 1끼만 채소·해조류·방울토마토 반찬 추가하기", "Add a vegetable, seaweed or cherry-tomato side to one meal a day")
              : primaryBn.key === "refined_carb"
                ? tr("과자·빵류 간식을 견과류·그릭요거트·삶은계란으로 주 3회 교체", "Swap chips and pastry snacks for nuts, Greek yogurt or boiled eggs 3 times a week")
                : tr(`${primaryBn.name}(${fmtNum(primaryBn.val, 2)}점) 개선부터 우선 착수`, `Start with ${primaryBn.name.toLowerCase()} (${fmtNum(primaryBn.val, 2)})`),
          reason: tr(
            `5대 지표 중 ${primaryBn.name}(${fmtNum(primaryBn.val, 2)}점)이 권장 기준에서 가장 크게 벗어나 있습니다.`,
            `Of the five indicators, ${primaryBn.name.toLowerCase()} (${fmtNum(primaryBn.val, 2)}) is furthest from the recommended level.`,
          ),
          action:
            primaryBn.kind === "low"
              ? tr(
                  "거창한 샐러드 식단 대신 기존 집밥·편의식에 채소/단백질 1가지만 얹는 최소 노력 전략이 효과적입니다.",
                  "Rather than an ambitious salad plan, add just one vegetable or protein to the meals you already eat.",
                )
              : tr(
                  "완전 금지보다 정제탄수·고염 메뉴가 나오는 끼니 1곳의 사이드만 덜어내는 것부터 시작하세요.",
                  "Instead of banning foods, start by trimming the side dish at the one meal where refined carbs or salty food show up.",
                ),
        }
      : {
          priority: 1,
          tag: tr("영양 균형 유지", "Keep the balance"),
          title: tr("현재 5대 영양 균형을 유지하며 단백질·식이섬유 3.0+ 안정화", "Keep the five-indicator balance and hold protein and fiber at 3.0+"),
          reason: tr("현재 뚜렷한 영양 과부족 병목이 발견되지 않았습니다.", "No clear nutrient shortfall or excess stands out."),
          action: tr("끼니별 편차가 커지는 날만 체크해 주세요.", "Just keep an eye on days when meals vary a lot."),
        },
    worstType
      ? {
          priority: 2,
          tag: tr("취약 끼니 공략", "Weakest meal"),
          title: tr(
            `점수 최하위 '${worstType[0]}'(${fmtNum(worstType[1].avg_score, 2)}점)${peakHour ? ` · ${peakHour[0]} 시간대` : ""} 집중 관리`,
            `Focus on '${worstType[0]}', the lowest-scoring meal (${fmtNum(worstType[1].avg_score, 2)})${peakHour ? ` · around ${peakHour[0]}` : ""}`,
          ),
          reason: tr(
            `본식(${bestType ? `${bestType[0]} ${fmtNum(bestType[1].avg_score, 2)}점` : "양호"})은 준수하지만 '${worstType[0]}'이 전체 평균을 끌어내리고 있습니다.`,
            `Main meals hold up (${bestType ? `${bestType[0]} ${fmtNum(bestType[1].avg_score, 2)}` : "good"}), but '${worstType[0]}' pulls the overall average down.`,
          ),
          action:
            worstType[2] === "snack" || worstType[2] === "late_night"
              ? tr(
                  "오후/야식 피크 시간대에 바로 집어먹을 수 있는 고단백·저당 대체 간식을 미리 구비해 두세요.",
                  "Stock a high-protein, low-sugar snack you can grab at your afternoon or late-night peak.",
                )
              : tr(
                  `${worstType[0]} 메뉴 선택 시 ${worstTypeWeakNut?.name ?? "영양 균형"}만 한 단계 보완해 보세요.`,
                  `When choosing ${worstType[0].toLowerCase()}, improve just ${worstTypeWeakNut?.name.toLowerCase() ?? "the balance"} by one step.`,
                ),
        }
      : {
          priority: 2,
          tag: tr("식사 리듬", "Meal rhythm"),
          title: tr("야식(21시 이후) 빈도와 공복 창 관리하기", "Manage late-night eating (after 9 pm) and your fasting window"),
          reason: tr(
            `야식 ${lateCount}회가 기록되어 늦은 시간 소화 부담과 다음 날 체중 변동에 영향을 줄 수 있습니다.`,
            `${lateCount} late-night snacks were logged; late digestion can sway the next day's weight.`,
          ),
          action: tr("저녁 식사 후 21시 이전 식사 마감을 주 4일 이상 목표로 삼아보세요.", "Aim to finish eating by 9 pm on at least 4 days a week."),
        },
    scoreGap != null && scoreGap < -0.1
      ? {
          priority: 3,
          tag: tr("주말 갭 방어", "Weekend gap"),
          title: tr("평일 대비 하락하는 주말 식단 점수 · 야식 방어선 세우기", "Hold the line on weekend meal scores and late-night eating"),
          reason: tr(
            `주말 평균은 ${fmtNum(weScore, 2)}점으로 평일(${fmtNum(wkScore, 2)}점)보다 낮고, 야식 비율도 주말(${we.meal_count ? Math.round(((we.late_night_count ?? 0) / we.meal_count) * 100) : 0}%)이 더 높습니다.`,
            `Weekends average ${fmtNum(weScore, 2)} vs ${fmtNum(wkScore, 2)} on weekdays, with more late-night eating (${we.meal_count ? Math.round(((we.late_night_count ?? 0) / we.meal_count) * 100) : 0}%).`,
          ),
          action: tr(
            "주말 첫 끼니를 단백질+식이섬유가 들어간 식사로 시작해 오후 폭식·야식 연쇄를 줄여보세요.",
            "Start weekend days with protein and fiber to break the afternoon-binge, late-night-snack chain.",
          ),
        }
      : {
          priority: 3,
          tag: tr("습관 태그 관리", "Habit tags"),
          title: topTags[0]
            ? tr(
                `'${TRIGGER_LABELS[topTags[0][0]] ?? topTags[0][0]}' 반복 횟수(${topTags[0][1]}회) 주 1~2회 줄이기`,
                `Cut '${TRIGGER_LABELS[topTags[0][0]] ?? topTags[0][0]}' (${topTags[0][1]} times) by 1–2 a week`,
              )
            : tr("현재 평일·주말 식사 리듬 유지하기", "Keep your weekday and weekend meal rhythm"),
          reason: topTags[0]
            ? tr(
                `전체 식사의 ${Math.round((topTags[0][1] / mealCount) * 100)}%에 해당 태그가 포함되었습니다.`,
                `It shows up in ${Math.round((topTags[0][1] / mealCount) * 100)}% of all meals.`,
              )
            : tr("평일과 주말 간 점수 편차가 크지 않습니다.", "Weekday and weekend scores are close."),
          action: tr(
            "가공·간편식/배달 비중이 높은 날일수록 식후 포만감과 컨디션을 함께 기록해 보세요.",
            "On days heavy on processed food or delivery, also log how full and how well you feel after eating.",
          ),
        },
  ];

  return {
    verdictTone,
    verdictHeadline,
    verdictSubline,
    pillars: {
      strength: bestType ? `${bestType[0]}(${fmtNum(bestType[1].avg_score, 2)}점) 중심 본식 구성 양호` : `총 ${mealCount}끼 기록`,
      bottleneck: primaryBn ? `${primaryBn.name}(${fmtNum(primaryBn.val, 2)}점) · ${worstType?.[0] ?? "간식/야식"}` : "특이 병목 없음",
      nextFocus: primaryBn ? `${worstType?.[0] ?? "취약 끼니"}에서 ${primaryBn.name} 개선` : "21시 이후 야식 줄이기",
    },
    takeaways: {
      balanceOverview: balanceTakeaway,
      nutrientHeatmap: heatmapTakeaway,
      mealRhythm: rhythmTakeaway,
      dietPatterns: patternTakeaway,
    },
    conclusions,
  };
}
