// Unit tests for pure frontend (mcp-app) modules bundled on the fly via esbuild.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fitnmeal-app-unit-"));
const entryPath = path.join(tmpDir, "entry.ts");
const outPath = path.join(tmpDir, "bundle.mjs");

const cwd = process.cwd();
const abs = (rel) => JSON.stringify(path.join(cwd, rel));

const entrySource = `
export { setLocale, resolveLocale, intlLocale, josa, codeLabel, unitCode, unitText } from ${abs("mcp-app/src/i18n.ts")};
export {
  NUTRIENT_SPECS,
  getNutrientSpec,
  evaluateNutrient,
  evaluateAllNutrients,
  rankNutrientBottlenecks,
  rankNutrientsByWeakness,
} from ${abs("mcp-app/src/nutrients.ts")};
export { renderGlanceView } from ${abs("mcp-app/src/glanceView.ts")};
export { explainNutrients, explainFatigue, explainBodyBalance, explainWorkoutFrequency, explainTimeline, renderWeeklySessionsChart } from ${abs("mcp-app/src/detailView.ts")};
export { renderDomainCoverage } from ${abs("mcp-app/src/overviewView.ts")};
export { renderDayInspector } from ${abs("mcp-app/src/dayInspector.ts")};
export { renderFatigueRestChart } from ${abs("mcp-app/src/charts/workoutAnalytics.ts")};
export { renderMasterTimeline } from ${abs("mcp-app/src/charts/masterTimeline.ts")};
export { renderExerciseExplorer } from ${abs("mcp-app/src/charts/exerciseProgression.ts")};
export { renderDietBalanceOverview } from ${abs("mcp-app/src/charts/dietOverview.ts")};
export { renderNutrientHeatmap } from ${abs("mcp-app/src/charts/nutrientHeatmap.ts")};
export { fmtNum, fmtInt, fmtSigned, fmtHour, FLAG_LABELS, tooltipAttr } from ${abs("mcp-app/src/charts/shared.ts")};
export { buildDietStory } from ${abs("mcp-app/src/insightsEngine.ts")};
export { monthLabel, fmtValue, fmtTarget } from ${abs("mcp-app/src/monthlyReview.ts")};
export {
  createDraft,
  importFromMemos,
  validateDraft,
  errorsFromIssues,
  sectionSummary,
  dailyLogFormat,
  sectionOfPath,
  firstErrorSelector,
} from ${abs("mcp-app/src/profileForm.ts")};
export { focusBodyParts, goalNutrients, goalPrompt, goalTag, dailyMetricTrendHtml, effectiveTargetWeight, effectiveWeeklySessions, fmtWeightRange, isWeightTargetMet } from ${abs("mcp-app/src/profileGoals.ts")};
export { esc, periodRange, nextMonth, addDaysIso, shortPeriod, TRIGGER_LABELS } from ${abs("mcp-app/src/utils.ts")};
export { renderMarkdown } from ${abs("mcp-app/src/markdown.ts")};
export { buildBriefingPrompt, buildAnalysisPrompt, buildFollowUpPrompt } from ${abs("mcp-app/src/prompts.ts")};
export { uiState, defaultFocusForPersona } from ${abs("mcp-app/src/state.ts")};
export { PROFILE_BOUNDS } from ${abs("shared/profileSchema.ts")};
`;

try {
  await fs.writeFile(entryPath, entrySource, "utf-8");
  await build({
    entryPoints: [entryPath],
    bundle: true,
    platform: "node",
    format: "esm",
    loader: { ".png": "dataurl" },
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
    outfile: outPath,
    logLevel: "silent",
  });
  if (typeof globalThis.document === "undefined") {
    const noopEl = { className: "", textContent: "", setAttribute() {}, appendChild() {}, innerHTML: "" };
    globalThis.document = {
      documentElement: { lang: "ko" },
      body: { appendChild() {} },
      createElement: () => ({ ...noopEl }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }
  const m = await import(pathToFileURL(outPath).href);

  // 1. Unified 5-nutrient evaluation rules across boundaries & views
  m.setLocale("ko");
  assert.deepEqual(
    m.NUTRIENT_SPECS.map((s) => s.key),
    ["protein", "fiber", "refined_carb", "fat", "sodium"],
  );
  assert.equal(m.getNutrientSpec("fat").label, "유분·지방");
  assert.equal(m.getNutrientSpec("fat").shortLabel, "지방");
  assert.equal(m.getNutrientSpec("protein").targetHint, "목표 3.0+");
  assert.equal(m.evaluateNutrient("protein", 2.29).status, "low");
  assert.equal(m.evaluateNutrient("protein", 2.3).status, "fair");
  assert.equal(m.evaluateNutrient("protein", 3.29).status, "fair");
  assert.equal(m.evaluateNutrient("protein", 3.3).status, "good");
  assert.equal(m.evaluateNutrient("fiber", 1.99).status, "low");
  assert.equal(m.evaluateNutrient("fiber", 2.0).status, "fair");
  assert.equal(m.evaluateNutrient("fiber", 3.3).status, "good");
  for (const key of ["refined_carb", "fat", "sodium"]) {
    assert.equal(m.evaluateNutrient(key, 2.2).status, "good");
    assert.equal(m.evaluateNutrient(key, 2.21).status, "fair");
    assert.equal(m.evaluateNutrient(key, 3.29).status, "fair");
    assert.equal(m.evaluateNutrient(key, 3.3).status, "caution");
    assert.equal(m.evaluateNutrient(key, 3.79).status, "caution");
    assert.equal(m.evaluateNutrient(key, 3.8).status, "high");
  }
  assert.equal(m.evaluateNutrient("protein", null).status, "missing");
  assert.equal(m.evaluateNutrient("fiber", undefined).status, "missing");
  assert.equal(m.evaluateNutrient("sodium", Number.NaN).status, "missing");

  // Ranking & tie-breaking
  assert.deepEqual(
    m.evaluateAllNutrients({ protein: 3.0 }).map((e) => e.key),
    ["protein", "fiber", "refined_carb", "fat", "sodium"],
  );
  // Margin: fat=3.9 -> 0.6, sodium=3.9 -> 0.6 (canonical tie: fat before sodium), protein=1.8 -> 0.5
  assert.deepEqual(
    m.rankNutrientBottlenecks({ protein: 1.8, fiber: 3.5, refined_carb: 2.0, fat: 3.9, sodium: 3.9 }).map((e) => e.key),
    ["fat", "sodium", "protein"],
  );

  // Same fair-range diet must show zero bottlenecks everywhere (glance, detail, balance, heatmap, insights)
  const fairNutrients = { protein: 2.5, fiber: 2.1, refined_carb: 3.1, fat: 3.0, sodium: 3.2 };
  const fairMeal = {
    overall: { meal_count: 10, days: 5, avg_score: 3.2, nutrients: fairNutrients },
    weekday_vs_weekend: {
      weekday: { meal_count: 8, avg_score: 3.2, nutrients: fairNutrients },
      weekend: { meal_count: 2, avg_score: 3.2, nutrients: fairNutrients },
    },
    by_meal_type: { breakfast: { meal_count: 10, days: 5, avg_score: 3.2, nutrients: fairNutrients } },
  };
  assert.equal(m.rankNutrientBottlenecks(fairNutrients).length, 0);
  assert.ok(m.rankNutrientsByWeakness(fairNutrients).length === 5, "weakness ranking still orders non-missing values");
  assert.equal(m.rankNutrientsByWeakness(fairNutrients)[0].key, "sodium", "closest to attention margin leads weakness");
  const fairGlance = m.renderGlanceView({
    analysis: { available_domains: { meal: true }, meal: fairMeal },
    review: null,
    profile: {},
    period: "2026-11-01 ~ 2026-11-05",
  });
  assert.ok(fairGlance.includes("보통") && !fairGlance.includes("부족") && !fairGlance.includes("높음"), "glance matches unified fair status");
  const fairExplain = m.explainNutrients(fairMeal);
  assert.match(fairExplain.why, /양호·보통 범위/);
  const fairOverview = m.renderDietBalanceOverview(fairMeal);
  assert.ok(!fairOverview.includes("is-warn"), "diet overview has no warn badges for fair values");
  const fairHeatmap = m.renderNutrientHeatmap(fairMeal, "type");
  assert.ok(!fairHeatmap.includes("is-flagged"), "heatmap has no flagged cells for fair values");
  const fairStory = m.buildDietStory({ meal: fairMeal });
  assert.equal(fairStory.conclusions[0].tag, "영양 균형 유지");

  // High fat in English mode must render localized label (not hardcoded Korean "유분·지방")
  m.setLocale("en");
  assert.equal(m.getNutrientSpec("fat").label, "Fat");
  assert.equal(m.getNutrientSpec("protein").targetHint, "target 3.0+");
  const fatMeal = {
    overall: { meal_count: 10, days: 5, avg_score: 2.5, nutrients: { protein: 3.4, fiber: 2.6, refined_carb: 2.0, fat: 3.9, sodium: 2.0 } },
    by_meal_type: { dinner: { meal_count: 5, days: 5, avg_score: 2.5, nutrients: { fat: 3.9, protein: 3.4 } } },
  };
  const fatStory = m.buildDietStory({ meal: fatMeal });
  assert.match(fatStory.conclusions[0].title, /fat/i);
  assert.ok(!fatStory.conclusions[0].title.includes("유분"));
  const fatExplain = m.explainNutrients(fatMeal);
  assert.match(fatExplain.why, /3\.8/);
  const fatGlance = m.renderGlanceView({
    analysis: { available_domains: { meal: true }, meal: fatMeal },
    review: null,
    profile: {},
    period: "2026-11-01 ~ 2026-11-05",
  });
  assert.match(fatGlance, /High/);

  // 2. i18n helpers: resolveLocale, intlLocale, josa, codeLabel, unitCode/unitText
  assert.equal(m.resolveLocale("auto", "ko-KR"), "ko");
  assert.equal(m.resolveLocale("auto", "en-US"), "en");
  assert.equal(m.resolveLocale("auto", undefined), "en");
  assert.equal(m.resolveLocale("ko", "en-US"), "ko");
  assert.equal(m.resolveLocale("en", "ko-KR"), "en");

  m.setLocale("ko");
  assert.equal(m.intlLocale(), "ko-KR");
  assert.equal(m.codeLabel("body_part", "shoulder"), "어깨");
  assert.equal(m.codeLabel("condition", "tired"), "지침");
  assert.equal(m.codeLabel("meal_type", "late_night"), "야식");
  assert.equal(m.codeLabel("meal_style", "home_cooked"), "집밥");
  assert.equal(m.codeLabel("body_part", "custom_part"), "custom_part");
  assert.equal(m.codeLabel("body_part", null), "");
  assert.equal(m.codeLabel("body_part", undefined), "");
  assert.equal(m.unitCode("회/주"), "per_week");
  assert.equal(m.unitCode("세트/주"), "sets_per_week");
  assert.equal(m.unitCode("점"), "points");
  assert.equal(m.unitCode("%/주"), "pct_per_week");
  assert.equal(m.unitCode("보"), "steps");
  assert.equal(m.unitCode("kg"), "kg");
  assert.equal(m.unitText("회/주"), "회/주");
  assert.equal(m.unitText("per_week", true), "회");
  assert.equal(m.unitText("sets_per_week", true), "세트");
  assert.equal(m.fmtInt(12345), (12345).toLocaleString("ko-KR"));
  assert.equal(m.fmtValue(10500, "steps"), `${(10500).toLocaleString("ko-KR")}보`);
  const koFatigue = m.explainFatigue({
    condition_breakdown: { refreshed: { sessions: 2, avg_volume_kg: 8000 }, tired: { sessions: 2, avg_volume_kg: 12000 } },
  });
  assert.ok(koFatigue.why.includes((12000).toLocaleString("ko-KR")));

  m.setLocale("en");
  assert.equal(m.intlLocale(), "en-US");
  assert.equal(m.codeLabel("body_part", "shoulder"), "Shoulders");
  assert.equal(m.codeLabel("condition", "tired"), "Tired");
  assert.equal(m.codeLabel("meal_type", "late_night"), "Late-night");
  assert.equal(m.codeLabel("meal_style", "home_cooked"), "Home-cooked");
  assert.equal(m.unitText("회/주"), "/wk");
  assert.equal(m.unitText("sets_per_week", true), " sets/wk");
  assert.equal(m.fmtInt(12345), (12345).toLocaleString("en-US"));
  assert.equal(m.fmtValue(10500, "steps"), `${(10500).toLocaleString("en-US")} steps`);
  const enFatigue = m.explainFatigue({
    condition_breakdown: { refreshed: { sessions: 2, avg_volume_kg: 8000 }, tired: { sessions: 2, avg_volume_kg: 12000 } },
  });
  assert.ok(enFatigue.why.includes((12000).toLocaleString("en-US")));

  // josa() edge cases across all 3 particle pairs, Hangul/digits/parentheses/punctuation/English
  assert.equal(m.josa("단백질", "이가"), "단백질이");
  assert.equal(m.josa("식이섬유", "이가"), "식이섬유가");
  assert.equal(m.josa("단백질", "은는"), "단백질은");
  assert.equal(m.josa("식이섬유", "은는"), "식이섬유는");
  assert.equal(m.josa("단백질", "을를"), "단백질을");
  assert.equal(m.josa("식이섬유", "을를"), "식이섬유를");
  assert.equal(m.josa("야식(21시 이후)", "이가"), "야식(21시 이후)이");
  assert.equal(m.josa("벤치 프레스 (머신)", "이가"), "벤치 프레스 (머신)가");
  assert.equal(m.josa("랫 풀 다운 [와이드]", "은는"), "랫 풀 다운 [와이드]은");
  assert.equal(m.josa("(스쿼트)", "이가"), "(스쿼트)가");
  assert.equal(m.josa("'어깨'", "은는"), "'어깨'는");
  assert.equal(m.josa("'등'", "은는"), "'등'은");
  assert.equal(m.josa("야식!", "을를"), "야식!을");
  // Digits: 0,1,3,6,7,8 have batchim sound; 2,4,5,9 do not
  for (const d of ["0", "1", "3", "6", "7", "8"]) assert.equal(m.josa(`Top ${d}`, "이가"), `Top ${d}이`);
  for (const d of ["2", "4", "5", "9"]) assert.equal(m.josa(`Level ${d}`, "은는"), `Level ${d}는`);
  assert.equal(m.josa("Bench Press", "이가"), "Bench Press이(가)");
  assert.equal(m.josa("Lat Pulldown", "은는"), "Lat Pulldown은(는)");
  assert.equal(m.josa("RDL", "을를"), "RDL을(를)");
  assert.equal(m.josa("...", "이가"), "...이(가)");
  assert.equal(m.josa("", "이가"), "");

  // 3. Shared utils, chart formatters, monthlyReview formatters, and profileGoals helpers
  m.setLocale("ko");
  assert.equal(m.esc(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  const range = m.periodRange("2026-11-01 ~ 2026-11-30", []);
  assert.equal(range.days, 30);
  assert.equal(range.start.toISOString().slice(0, 10), "2026-11-01");
  assert.equal(m.periodRange(undefined, [{ date: "2026-11-02" }, { date: "2026-11-05" }]).days, 4);
  assert.equal(m.periodRange("2026-11-10 ~ 2026-11-01", []), null);
  assert.equal(m.periodRange(undefined, []), null);
  assert.equal(m.nextMonth("2026-11"), "2026-12");
  assert.equal(m.nextMonth("2026-12"), "2027-01");
  assert.equal(m.addDaysIso("2026-12-31", 1), "2027-01-01");
  assert.equal(m.addDaysIso("2026-03-01", -1), "2026-02-28");
  assert.equal(m.addDaysIso("bad-date", 1), "bad-date");
  assert.equal(m.shortPeriod("2026-11-01 ~ 2026-11-30"), "2026-11");
  assert.equal(m.shortPeriod("2026-10-15 ~ 2026-11-15"), "2026-10~11");
  assert.equal(m.shortPeriod("2026-12-15 ~ 2027-01-15"), "2026-12~2027-01");
  assert.equal(m.TRIGGER_LABELS.late_night, "야식(21시 이후)");
  assert.equal(m.FLAG_LABELS.skin_atopic, "피부·습진");
  m.setLocale("en");
  assert.equal(m.TRIGGER_LABELS.late_night, "Late-night (after 9 pm)");
  assert.equal(m.FLAG_LABELS.skin_atopic, "Skin & eczema");

  assert.equal(m.fmtNum(3.14159, 2), "3.14");
  assert.equal(m.fmtNum(null), "-");
  assert.equal(m.fmtSigned(0.25, 2, "kg"), "+0.25kg");
  assert.equal(m.fmtSigned(-0.5, 1, "kg"), "-0.5kg");
  assert.equal(m.fmtSigned(Number.NaN), "-");
  assert.equal(m.fmtHour(8.5), "08:30");
  assert.equal(m.fmtHour(24.25), "00:15");
  assert.equal(m.fmtHour(null), "-");
  assert.equal(m.tooltipAttr('T "1"', ["line 1", "", "line 2"]), 'data-tip-title="T &quot;1&quot;" data-tip-body="line 1\nline 2"');

  m.setLocale("ko");
  assert.equal(m.monthLabel("2026-11"), "11월");
  assert.equal(m.monthLabel("invalid"), "invalid");
  assert.equal(m.fmtValue(0.25, "pct_per_week"), "+0.25%/주");
  assert.equal(m.fmtValue(-0.3, "%/주"), "-0.3%/주");
  assert.equal(m.fmtValue(2.5, "회/주"), "2.5회/주");
  assert.equal(m.fmtValue(null, "kg"), "-");
  assert.equal(m.fmtTarget({ op: "<=", value: 1 }, "per_week"), "≤ 1회/주");
  assert.equal(m.fmtTarget({ op: ">=", value: 3 }, "points"), "≥ 3점");
  assert.equal(m.fmtTarget({ op: "<", value: 2 }, "per_week"), "< 2회/주");
  assert.equal(m.fmtTarget({ op: ">", value: 50 }, "kg"), "> 50kg");
  assert.equal(m.fmtTarget({ op: "between", value: [3, 4] }, "per_week"), "3회/주 ~ 4회/주");
  m.setLocale("en");
  assert.equal(m.monthLabel("2026-11"), "Nov");
  assert.equal(m.fmtTarget({ op: "between", value: [0.1, 0.3] }, "pct_per_week"), "+0.1%/wk ~ +0.3%/wk");

  m.setLocale("ko");
  assert.deepEqual([...m.focusBodyParts({ body: { focus: ["shoulder", "back"] } })], ["shoulder", "back"]);
  assert.deepEqual([...m.goalNutrients({ diet: { improve: ["fiber", "late_snack", "protein"] } })], ["fiber", "protein"]);
  assert.ok(m.goalPrompt("body", "k's goal").includes("k&#39;s goal"));
  assert.equal(m.goalTag("중점"), '<span class="goal-tag">중점</span>');
  m.setLocale("en");
  assert.equal(m.goalTag("목표"), '<span class="goal-tag">Goal</span>');
  assert.equal(m.dailyMetricTrendHtml(null), "");
  assert.equal(m.dailyMetricTrendHtml({ metrics: [], series: [], summary: {}, days_with_any: 0, feedback_days: 5 }), "");
  const dmHtml = m.dailyMetricTrendHtml({
    metrics: [
      { key: "alcohol", label: "Alcohol", scale: "yn" },
      { key: "sleep", label: "Sleep", scale: "h" },
      { key: "skin", label: "Skin", scale: "1-5" },
    ],
    series: [
      { date: "2026-11-01", values: { alcohol: true, sleep: 6.5, skin: 2 } },
      { date: "2026-11-02", values: { alcohol: false, sleep: 7.5 } },
    ],
    summary: {
      alcohol: { label: "Alcohol", scale: "yn", count: 2, yes_count: 1, yes_pct: 50 },
      sleep: { label: "Sleep", scale: "h", count: 2, avg: 7, min: 6.5, max: 7.5, latest: 7.5 },
      skin: { label: "Skin", scale: "1-5", count: 1, avg: 2, min: 2, max: 2, latest: 2 },
    },
    days_with_any: 2,
    feedback_days: 5,
  });
  assert.match(dmHtml, /Yes 1 \/ 2 days \(50%\)/);
  assert.match(dmHtml, /<polyline /, "multi-point metric renders polyline");
  assert.match(dmHtml, /<line /, "single-point metric renders line marker");

  // 4. profileForm: validateDraft, errorsFromIssues, sectionSummary, dailyLogFormat, importFromMemos
  m.setLocale("ko");
  const validDraft = m.createDraft({
    profile: {
      body: { height_cm: 180, goal: "lean_gain", focus: ["shoulder"] },
      training: { days_per_week: 4, session_min: [50, 70], equipment: ["machine"] },
      skin: { areas: ["hand"], type: "습진", status: "stable" },
      condition: { triggers: ["stress"] },
      diet: { restrictions: ["유제품"], improve: ["fiber"] },
      daily_log: { metrics: [{ key: "skin", label: "손피부", scale: "1-5" }] },
    },
    profileMemos: {},
    profileHasFrontmatter: true,
  });
  validDraft.raw = {
    "body.height_cm": "180",
    "body.target_weight_kg#0": "",
    "body.target_weight_kg#1": "",
    "training.session_min#0": "50",
    "training.session_min#1": "70",
  };
  assert.deepEqual(m.validateDraft(validDraft), {});
  assert.equal(m.sectionSummary(validDraft.profile, "body"), "180cm · 린매스업 · 어깨");
  assert.equal(m.sectionSummary(validDraft.profile, "training"), "주 4회 · 50–70분 · 머신");
  assert.equal(m.sectionSummary({}, "body"), "비어 있음");
  assert.equal(m.sectionOfPath("condition.triggers"), "skin");
  assert.equal(m.sectionOfPath("training.days_per_week"), "training");
  assert.equal(m.sectionOfPath("unknown.field"), null);

  const badDraft = m.createDraft({
    profile: {
      skin: { type: "x".repeat(m.PROFILE_BOUNDS.skin_type_max_len + 1) },
      diet: { improve: Array.from({ length: m.PROFILE_BOUNDS.max_list_items + 1 }, (_, i) => `item${i}`) },
      daily_log: {
        metrics: Array.from({ length: m.PROFILE_BOUNDS.max_metrics + 1 }, (_, i) => ({
          key: `m${i}`,
          scale: "1-5",
        })),
      },
    },
    profileMemos: {},
    profileHasFrontmatter: true,
  });
  badDraft.raw = {
    "body.height_cm": String(m.PROFILE_BOUNDS.height_cm.min - 1),
    "body.target_weight_kg#0": "70",
    "body.target_weight_kg#1": "",
    "training.session_min#0": "90",
    "training.session_min#1": "60",
  };
  const badErrors = m.validateDraft(badDraft);
  badDraft.errors = badErrors;
  assert.ok(badErrors["body.height_cm"], "height out of bounds");
  assert.ok(badErrors["body.target_weight_kg"], "half-filled range rejected");
  assert.ok(badErrors["training.session_min"], "reversed range rejected");
  assert.ok(badErrors["skin.type"], "skin type max length enforced");
  assert.ok(badErrors["diet.improve"], "chip max list items enforced");
  assert.ok(badErrors["daily_log.metrics"], "max metrics enforced");
  assert.equal(m.firstErrorSelector(badDraft), '[aria-describedby="pf-body-height-cm-err"]');

  const mappedErrors = m.errorsFromIssues([
    "training.days_per_week: 너무 큽니다 (무시됨)",
    "unknown.key: bad",
  ]);
  assert.equal(mappedErrors["training.days_per_week"], "너무 큽니다");
  assert.equal(mappedErrors._general, "unknown.key: bad");

  m.setLocale("ko");
  assert.deepEqual(
    m.dailyLogFormat([
      { key: "skin", label: "손피부", scale: "1-5" },
      { key: "sleep", label: "수면", scale: "h" },
      { key: "alcohol", label: "음주", scale: "yn" },
    ]),
    { format: "손피부 <1-5>/5, 수면 <시간>h, 음주 <O/X>", example: "손피부 1/5, 수면 6.5h, 음주 X" },
  );
  m.setLocale("en");
  assert.deepEqual(
    m.dailyLogFormat([
      { key: "skin", label: "skin", scale: "1-5" },
      { key: "sleep", label: "sleep", scale: "h" },
      { key: "alcohol", label: "alcohol", scale: "yn" },
    ]),
    { format: "skin <1-5>/5, sleep <hours>h, alcohol <Y/N>", example: "skin 1/5, sleep 6.5h, alcohol N" },
  );

  // importFromMemos(): English & Korean full patterns + edge cases
  const enDraft = m.createDraft({
    profile: {},
    profileMemos: {
      body: "175 cm. Rather than cutting hard, I want a balanced lean gain with solid shoulders and back.",
      training: "I work out 4 days a week, 50-70 min per session, using a 4-day split with machines and cables.",
      skin: "Eczema and itching show up on my hands or inner elbows. It's been fine lately, and I want to track it if it flares. Lack of sleep and stress are triggers.",
      diet: "I want to keep my home-cooked lunch and quick protein breakfast, and cut afternoon snacks and late-night delivery.",
      daily_log: "Format: skin <1-5>/5, sleep <hours>h, stress <1-5>/5, alcohol <Y/N>",
    },
    profileHasFrontmatter: false,
  });
  const enFilled = m.importFromMemos(enDraft);
  assert.ok(enFilled.length >= 10, `expected many filled fields, got: ${enFilled.join(", ")}`);
  assert.equal(enDraft.profile.body.height_cm, 175);
  assert.equal(enDraft.profile.body.goal, "lean_gain");
  assert.deepEqual(enDraft.profile.body.focus, ["shoulder", "back"]);
  assert.equal(enDraft.profile.training.days_per_week, 4);
  assert.deepEqual(enDraft.profile.training.session_min, [50, 70]);
  assert.equal(enDraft.profile.training.split, 4);
  assert.deepEqual(enDraft.profile.training.equipment, ["machine", "cable"]);
  assert.deepEqual(enDraft.profile.skin.areas, ["hand", "inner_elbow"]);
  assert.equal(enDraft.profile.skin.type, "eczema");
  assert.equal(enDraft.profile.skin.status, "stable");
  assert.deepEqual(enDraft.profile.condition.triggers, ["sleep_debt", "stress"]);
  assert.deepEqual(enDraft.profile.diet.improve, ["late_snack", "snack_rhythm"]);
  assert.deepEqual(enDraft.profile.daily_log.metrics.map((x) => x.key), ["skin", "sleep", "stress", "alcohol"]);

  // Section isolation: diet "야식" must not bleed into skin/condition triggers, and existing fields aren't overwritten
  m.setLocale("ko");
  const koDraft = m.createDraft({
    profile: { body: { height_cm: 182 } },
    profileMemos: {
      body: "175cm, 어깨·등 프레임 린매스업",
      training: "주 4회, 90~60분, 무분할, 머신 위주",
      skin: "손 습진, 최근 안정",
      diet: "야식 줄이고 식이섬유 늘리기",
    },
    profileHasFrontmatter: false,
  });
  m.importFromMemos(koDraft);
  assert.equal(koDraft.profile.body.height_cm, 182, "existing field must not be overwritten");
  assert.equal(koDraft.profile.body.goal, "lean_gain");
  assert.equal(koDraft.profile.training.days_per_week, 4);
  assert.equal(koDraft.profile.training.split, 1, "무분할 maps to split=1");
  assert.equal(koDraft.profile.training.session_min, undefined, "reversed session range skipped");
  assert.equal(koDraft.profile.condition?.triggers, undefined, "diet 야식 must not leak into skin triggers");
  assert.deepEqual(koDraft.profile.diet.improve, ["fiber", "late_snack"]);

  // 5. Safe lightweight Markdown renderer
  const md = [
    "# Title",
    "### Sub",
    "Use **bold**, *italic*, and `late_night_per_week` with **snake_case** untouched.",
    "",
    "- item 1",
    "  - nested item",
    "1. first",
    "2. second",
    "",
    "| Metric | Score | Note |",
    "| :--- | ---: | :---: |",
    "| Fiber | 1.4 | a \\| b |",
    "",
    "> Quote line",
    "```ts",
    "const x = '<script>alert(1)</script>';",
    "```",
    "Link: [ok](https://example.com) and [bad](javascript:alert(1))",
    "<script>alert('xss')</script><img src=x onerror=alert(1)><svg onload=alert(1)>",
  ].join("\n");
  const html = m.renderMarkdown(md);
  assert.match(html, /<h4>Title<\/h4>/);
  assert.match(html, /<h5>Sub<\/h5>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>late_night_per_week<\/code>/);
  assert.match(html, /<ul><li>item 1<ul><li>nested item<\/li><\/ul><\/li><\/ul>/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /class="table-scroll-wrap md-table-wrap"/);
  assert.match(html, /<th scope="col" class="md-align-right">Score<\/th>/);
  assert.match(html, /<td class="md-align-center">a \| b<\/td>/);
  assert.match(html, /<blockquote><p>Quote line<\/p><\/blockquote>/);
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.ok(!html.includes('href="javascript:'), "javascript: links must be blocked");
  assert.ok(!html.includes("<script"), "script tags must be escaped");
  assert.ok(!html.includes("<img "), "img tags must be escaped");
  assert.ok(!html.includes("<svg "), "svg tags must be escaped");

  // 6. Prompt builders (ko / en)
  const dsMeta = {
    id: "ds-1",
    filename: "2026-11.csv",
    period: "2026-11-01 ~ 2026-11-30",
    loadedAt: "2026-12-01T00:00:00Z",
    workoutSessions: 12,
    mealCount: 60,
    weightCount: 25,
  };
  m.uiState.payload = { activeDataset: dsMeta };
  m.uiState.briefingModel = "pro";
  m.uiState.briefingEffort = "high";
  m.uiState.selectedPersona = "overview";
  m.uiState.selectedFocus = m.defaultFocusForPersona("overview");
  m.uiState.customNote = "어깨 중점";

  m.setLocale("ko");
  const koBrief = m.buildBriefingPrompt(dsMeta);
  assert.ok(koBrief.includes('datasetId="ds-1"') && koBrief.includes("영문 코드") && koBrief.includes("Gemini Pro"));
  const koAnalysis = m.buildAnalysisPrompt();
  assert.ok(koAnalysis.includes("fitnmeal-overview") && koAnalysis.includes("monthlyReview") && koAnalysis.includes("어깨 중점"));
  assert.equal(m.buildFollowUpPrompt(undefined, "질문"), "질문");
  assert.match(m.buildFollowUpPrompt({ title: "11월 진단", contextSnippet: "요약" }, "왜요?"), /이전 분석 컨텍스트: 11월 진단/);

  m.setLocale("en");
  const enBrief = m.buildBriefingPrompt(dsMeta);
  assert.ok(enBrief.includes('datasetId="ds-1"') && enBrief.includes("Write everything you save in English."));
  m.uiState.selectedPersona = "trainer";
  m.uiState.selectedFocus = new Set(["body_balance"]);
  m.uiState.customNote = "";
  const enAnalysis = m.buildAnalysisPrompt();
  assert.ok(enAnalysis.includes("fitnmeal-trainer") && !enAnalysis.includes("Monthly review:"));
  assert.match(m.buildFollowUpPrompt({ title: "Nov review", contextSnippet: "sum" }, "Why?"), /Earlier analysis: Nov review/);

  // 7. Issue #7: v2 CSV [목표], workout extended columns, goal fallback, custom body_part sort, prompts
  m.setLocale("ko");
  assert.equal(m.codeLabel("workout_method", "machine"), "머신");
  assert.equal(m.codeLabel("workout_method", "ez_bar"), "이지바");
  assert.equal(m.codeLabel("goal_status", "in_progress"), "진행중");
  assert.equal(m.codeLabel("goal_status", "all_time_best"), "역대최고");
  assert.equal(m.unitText("min_per_week"), "분/주");
  assert.equal(m.unitText("kg_per_week"), "kg/주");
  assert.equal(m.unitText("meals_per_day"), "끼/일");
  assert.equal(m.unitText("days"), "일");
  assert.equal(m.unitText("weeks"), "주");
  assert.ok(koBrief.includes("analysis.goals") && koBrief.includes("workout.time_of_day") && koBrief.includes("method_breakdown") && koBrief.includes("workout_timing_context"));

  m.setLocale("en");
  assert.equal(m.codeLabel("workout_method", "ez_bar"), "EZ bar");
  assert.equal(m.codeLabel("goal_status", "in_progress"), "In progress");
  assert.equal(m.codeLabel("goal_status", "all_time_best"), "All-time best");
  assert.equal(m.unitText("min_per_week"), " min/wk");
  assert.equal(m.unitText("kg_per_week"), " kg/wk");
  assert.equal(m.unitText("meals_per_day"), " meals/day");
  assert.equal(m.unitText("days"), " days");
  assert.equal(m.unitText("weeks"), " weeks");
  assert.ok(enBrief.includes("analysis.goals") && enBrief.includes("workout.time_of_day") && enBrief.includes("method_breakdown") && enBrief.includes("workout_timing_context"));

  // Goal priority: profile overrides CSV; CSV weight only falls back when status === "in_progress"
  m.setLocale("ko");
  const v2Goals = {
    count: 8,
    weight: {
      start_kg: 69.4,
      current_kg: 70.45,
      target_kg: 71.5,
      direction: "gain",
      remaining_kg: 1.05,
      progress_pct: 50.0,
      target_date: "2027-04-30",
      days_remaining: 120,
      required_kg_per_week: 0.06,
      status: "in_progress",
    },
    workout: {
      weekly_sessions: { target: 4, actual_per_week: 4.0, progress_pct: 100.0, met: true, unit: "per_week" },
      weekly_duration_min: { target: 200, actual_per_week: 214.0, progress_pct: 107.0, met: true, unit: "min_per_week" },
      weekly_volume_kg: { target: 10000, actual_per_week: 8500, progress_pct: 85.0, met: false, unit: "kg_per_week" },
    },
    meal: {
      daily_meals: {
        target: 3,
        basis: "main_meals",
        actual_main_meals_per_day: 2.5,
        actual_avg_per_day: 3.0,
        meal_days: 2,
        days_meeting_target: 1,
        target_hit_rate_pct: 50.0,
        progress_pct: 83.3,
        met: false,
        unit: "meals_per_day",
      },
    },
    streaks: { best_meal_days: 35, best_workout_weeks: 10 },
  };
  assert.deepEqual(m.effectiveTargetWeight({}, { goals: v2Goals }), { range: [71.5, 71.5], source: "csv" });
  assert.deepEqual(
    m.effectiveTargetWeight({ body: { target_weight_kg: [68, 70] } }, { goals: v2Goals }),
    { range: [68, 70], source: "profile" },
  );
  assert.equal(
    m.effectiveTargetWeight({}, { goals: { ...v2Goals, weight: { ...v2Goals.weight, status: "ended" } } }),
    null,
  );
  assert.equal(
    m.effectiveTargetWeight({}, { goals: { ...v2Goals, weight: { ...v2Goals.weight, status: "achieved" } } }),
    null,
  );
  assert.deepEqual(m.effectiveWeeklySessions({}, { goals: v2Goals }), { value: 4, source: "csv" });
  assert.deepEqual(m.effectiveWeeklySessions({ training: { days_per_week: 5 } }, { goals: v2Goals }), { value: 5, source: "profile" });
  assert.equal(m.fmtWeightRange([71.5, 71.5]), "71.5kg");
  assert.equal(m.fmtWeightRange([68, 71]), "68~71kg");
  assert.equal(m.isWeightTargetMet(71.5, 71.5, "gain"), true);
  assert.equal(m.isWeightTargetMet(70.5, 71.5, "gain"), false);
  assert.equal(m.isWeightTargetMet(69.0, 70.0, "loss"), true);

  // Glance view: v2 CSV goals card + fallbacks + legacy CSV without goals card
  const v2Analysis = {
    available_domains: { workout: true, meal: true, weight: true, goals: true },
    goals: v2Goals,
    weight: {
      count: 3,
      latest_kg: 70.45,
      latest_ma7_kg: 70.1,
      net_change_kg: 1.05,
      min_kg: 69.4,
      max_kg: 70.45,
      series: [
        { date: "2026-11-30", weight_kg: 69.4, ma7_kg: 69.4 },
        { date: "2026-12-05", weight_kg: 70.45, ma7_kg: 70.1 },
      ],
    },
    workout: {
      total_clean_sessions: 4,
      avg_sessions_per_week: 4.0,
      avg_sets_per_session: 12,
      avg_valid_duration_min: 53,
      body_parts: { chest: { set_share_pct: 50, days: 2 }, "재활": { set_share_pct: 10, days: 1 }, back: { set_share_pct: 40, days: 2 } },
      sessions_detail: [
        {
          date: "2026-11-30",
          duration_min: 44,
          condition: "refreshed",
          total_sets: 12,
          total_volume_kg: 5200,
          avg_rest_sec: 75,
          body_parts: ["arms"],
          body_part_sets: { arms: 12 },
          primary_body_part: "arms",
          start_time: "07:07",
          end_time: "07:52",
          session_title: "아침 팔",
          from_watch: true,
        },
      ],
      exercise_series: {
        "머신 시티드 딥스": {
          body_part: "arms",
          method: "machine",
          total_sets: 4,
          sessions: 2,
          max_weight_kg: 40,
          best_est_1rm_kg: 53.3,
          trend_pct: 5.0,
          points: [
            { date: "2026-11-30", max_weight_kg: 40, best_est_1rm_kg: 50, total_volume_kg: 1600, sets: 4, avg_rest_sec: 60 },
          ],
          latest_sets: [{ weight_kg: 40, reps: 10, rest_sec: 60 }],
        },
      },
    },
    meal: fairMeal,
    timeline: [
      {
        date: "2026-11-30",
        weight: { date: "2026-11-30", weight_kg: 69.4, ma7_kg: 69.4, delta_kg: null },
        workout: {
          sessions: 1,
          body_parts: ["arms"],
          total_sets: 12,
          total_volume_kg: 5200,
          conditions: ["refreshed"],
          start_time: "07:07",
          end_time: "07:52",
          session_titles: ["아침 팔"],
          from_watch: true,
        },
        meal: { meal_count: 3, avg_score: 3.3, had_late_night: false, trigger_tags: [] },
      },
    ],
  };
  const v2Glance = m.renderGlanceView({ analysis: v2Analysis, review: null, profile: {}, period: "2026-11-30 ~ 2026-12-06" });
  assert.ok(v2Glance.includes('data-card="csv-goals"'), "v2 renders csv goals card");
  assert.ok(v2Glance.includes("71.5kg") && !v2Glance.includes("71.5–71.5"), "single target weight displays cleanly");
  assert.ok(v2Glance.includes("본식 2.5 / 목표 3끼") && v2Glance.includes("전체 평균 3끼/일"), "main meals primary, total avg secondary");
  assert.ok(v2Glance.includes("최고 식단 연속 35일") && v2Glance.includes("최고 운동 주간 연속 10주") && v2Glance.includes("역대최고"));
  assert.ok(v2Glance.includes("목표 8개"), "data line shows goal count");
  assert.ok(!v2Glance.includes('data-goto-profile="body"') && !v2Glance.includes('data-goto-profile="training"'), "CSV fallback suppresses empty profile prompts");
  assert.ok(v2Glance.includes('value="100.0"'), "progress bar clamps >100% value to 100");
  assert.ok(v2Glance.includes("(107%)"), "actual >100% percentage still printed");

  const legacyGlance = m.renderGlanceView({
    analysis: { available_domains: { meal: true, goals: false }, goals: { count: 0 }, meal: fairMeal },
    review: null,
    profile: {},
    period: "2026-11-01 ~ 2026-11-05",
  });
  assert.ok(!legacyGlance.includes('data-card="csv-goals"'), "legacy CSV omits csv goals card");

  // detailView: custom body_part sorted last; CSV goal fallback in frequency chart, explain, and timeline
  const balExplain = m.explainBodyBalance(v2Analysis.workout, {});
  assert.ok(balExplain.what.indexOf("등") < balExplain.what.indexOf("가슴"));
  assert.ok(balExplain.what.indexOf("가슴") < balExplain.what.indexOf("재활"), "custom body part sorted after standard parts");
  const freqExplain = m.explainWorkoutFrequency(v2Analysis.workout, {}, [], v2Goals);
  assert.ok(freqExplain.why.includes("CSV 목표 주 4회"));
  const wkChartCsv = m.renderWeeklySessionsChart([{ label: "1주차", count: 4, days: 7 }], 4, "csv");
  assert.ok(wkChartCsv.includes("세로선: CSV 목표 주 4회"));
  const tlExplain = m.explainTimeline(v2Analysis, {});
  assert.ok(tlExplain.why.includes("CSV 목표 71.5kg"));

  // overviewView: domain coverage pill for goals only when available_domains.goals === true
  assert.ok(m.renderDomainCoverage(v2Analysis).includes(">목표<"));
  assert.ok(!m.renderDomainCoverage({ available_domains: { weight: true, goals: false }, goals: { count: 0 } }).includes(">목표<"));

  // dayInspector, workoutAnalytics, masterTimeline, exerciseProgression: v2 metadata & legacy compat
  const inspHtml = m.renderDayInspector(v2Analysis, "2026-11-30");
  assert.ok(inspHtml.includes("아침 팔") && inspHtml.includes("07:07~07:52") && inspHtml.includes(">워치<"));
  const fatigueHtml = m.renderFatigueRestChart(v2Analysis.workout);
  assert.ok(fatigueHtml.includes("아침 팔") && fatigueHtml.includes("07:07~07:52") && fatigueHtml.includes("워치 측정"));
  const tlHtml = m.renderMasterTimeline(v2Analysis.timeline, null);
  assert.ok(tlHtml.includes("07:07~07:52") && tlHtml.includes("아침 팔") && tlHtml.includes("워치"));
  const exHtml = m.renderExerciseExplorer(v2Analysis.workout, "all", null, false, null);
  assert.ok(exHtml.includes("머신"), "exercise list shows workout_method label");

  const legacyAnalysis = {
    workout: {
      sessions_detail: [
        {
          date: "2026-11-02",
          duration_min: 60,
          condition: "refreshed",
          total_sets: 10,
          total_volume_kg: 4000,
          avg_rest_sec: 80,
          body_parts: ["chest"],
          body_part_sets: { chest: 10 },
          primary_body_part: "chest",
        },
      ],
    },
    meal: { meal_events: [] },
    timeline: [
      {
        date: "2026-11-02",
        workout: { sessions: 1, body_parts: ["chest"], total_sets: 10, total_volume_kg: 4000, conditions: ["refreshed"] },
      },
    ],
  };
  const legacyInsp = m.renderDayInspector(legacyAnalysis, "2026-11-02");
  assert.ok(legacyInsp.includes("가슴") && !legacyInsp.includes(">워치<"));
  const legacyFatigue = m.renderFatigueRestChart(legacyAnalysis.workout);
  assert.ok(legacyFatigue.includes("2026-11-02 · 가슴") && !legacyFatigue.includes("워치 측정"));

  console.log("Frontend unit test PASSED (all assertions green)");
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}
