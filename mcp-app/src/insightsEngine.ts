import { TRIGGER_LABELS, fmtInt, fmtNum, fmtSigned } from "./charts/shared";
import { codeLabel, tr } from "./i18n";

export interface ActionConclusion {
  priority: number;
  tag: string;
  title: string;
  reason: string;
  action: string;
}

export interface ViewStoryBundle {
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
  const correlations = analysis.correlations ?? {};

  const ma7 = safeNum(weight.latest_ma7_kg);
  const tiredSessions = ((wo.sessions_detail ?? []) as Array<Record<string, any>>).filter(
    (s) => s.condition === "tired",
  );

  // Next-day weight impact candidate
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

  // D-1/D-2 trigger lag candidate (filter out tiny-sample noise <3 occurrences or <2 symptom hits)
  const lag = correlations.trigger_lag_rates ?? {};
  const baselineRates = (lag.baseline_rates ?? {}) as Record<string, number>;
  const anySym = lag.symptom_groups?.any_symptom;
  const symDays = Number(anySym?.days ?? 0);
  const symRates = (anySym?.rates ?? {}) as Record<string, number>;
  const tagCounts = (meal.trigger_tag_counts ?? {}) as Record<string, number>;
  const lateDayCount = Number(meal.late_night_day_count ?? mealOverall.late_night_count ?? 0);

  const topTrig = Object.keys(TRIGGER_LABELS)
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
    .sort((a, b) => b.lift - a.lift || b.sRate - a.sRate)[0];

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

  return { conclusions };
}

export function buildWorkoutStory(analysis: Record<string, any>): ViewStoryBundle {
  const wo = analysis.workout ?? {};
  const sessionsCount = Number(wo.total_clean_sessions ?? 0);
  if (sessionsCount === 0) {
    return {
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

  const condBreak = (wo.condition_breakdown ?? {}) as Record<
    string,
    { sessions: number; avg_sets: number; avg_volume_kg: number; avg_rest_sec: number | null; dates: string[] }
  >;
  const tired = condBreak.tired;
  const rest = wo.rest_analytics ?? {};
  const medRest = safeNum(rest.median_sec);
  const over180 = Number(rest.buckets?.over_180s ?? 0);
  const measuredSets = Number(rest.measured_sets ?? 0);
  const over180Pct = measuredSets > 0 ? (over180 / measuredSets) * 100 : 0;

  const exSeries = Object.entries((wo.exercise_series ?? {}) as Record<string, Record<string, any>>);
  const multiEx = exSeries.filter(([, v]) => (v.points?.length ?? 0) >= 2 && v.trend_pct != null);
  const rising = multiEx.filter(([, v]) => Number(v.trend_pct) > 2).sort((a, b) => Number(b[1].trend_pct) - Number(a[1].trend_pct));
  const falling = multiEx.filter(([, v]) => Number(v.trend_pct) < -2).sort((a, b) => Number(a[1].trend_pct) - Number(b[1].trend_pct));
  const topGainer = rising[0];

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

  return { conclusions };
}

export function buildDietStory(analysis: Record<string, any>): ViewStoryBundle {
  const meal = analysis.meal ?? {};
  const overall = meal.overall ?? {};
  const mealCount = Number(overall.meal_count ?? 0);

  if (mealCount === 0) {
    return {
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
  const wk = meal.weekday_vs_weekend?.weekday ?? {};
  const we = meal.weekday_vs_weekend?.weekend ?? {};
  const wkScore = safeNum(wk.avg_score);
  const weScore = safeNum(we.avg_score);
  const scoreGap = wkScore != null && weScore != null ? weScore - wkScore : null;

  // [label, aggregate, code]: labels for the text, codes for the rules.
  const typeEntries = Object.entries((meal.by_meal_type ?? {}) as Record<string, Record<string, any>>)
    .filter(([, v]) => (v.meal_count ?? 0) >= 2 && v.avg_score != null)
    .map(([k, v]) => [codeLabel("meal_type", k), v, k] as [string, Record<string, any>, string]);
  const worstType = [...typeEntries].sort((a, b) => Number(a[1].avg_score) - Number(b[1].avg_score))[0];
  const bestType = [...typeEntries].sort((a, b) => Number(b[1].avg_score) - Number(a[1].avg_score))[0];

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

  const peakHour = Object.entries((meal.snack_latenight_hours ?? {}) as Record<string, number>).sort(
    (a, b) => b[1] - a[1],
  )[0];
  const lateCount = Number(overall.late_night_count ?? 0);
  const topTags = Object.entries((meal.trigger_tag_counts ?? {}) as Record<string, number>).slice(0, 2);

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

  return { conclusions };
}
