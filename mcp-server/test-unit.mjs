// Unit tests for TS UI/server modules bundled on the fly via esbuild.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fitnmeal-unit-"));
const entryPath = path.join(tmpDir, "entry.ts");
const outPath = path.join(tmpDir, "bundle.mjs");

const cwd = process.cwd();
const abs = (rel) => JSON.stringify(path.join(cwd, rel));

const entrySource = `
export { setLocale, intlLocale, josa } from ${abs("mcp-app/src/i18n.ts")};
export { evaluateNutrient, evaluateAllNutrients, rankNutrientBottlenecks, rankNutrientsByWeakness, NUTRIENT_SPECS } from ${abs("mcp-app/src/nutrients.ts")};
export { renderGlanceView } from ${abs("mcp-app/src/glanceView.ts")};
export { explainNutrients, explainFatigue } from ${abs("mcp-app/src/detailView.ts")};
export { renderDietBalanceOverview } from ${abs("mcp-app/src/charts/dietOverview.ts")};
export { renderNutrientHeatmap } from ${abs("mcp-app/src/charts/nutrientHeatmap.ts")};
export { fmtInt } from ${abs("mcp-app/src/charts/shared.ts")};
export { buildDietStory } from ${abs("mcp-app/src/insightsEngine.ts")};
export { fmtValue } from ${abs("mcp-app/src/monthlyReview.ts")};
export { createDraft, importFromMemos, validateDraft } from ${abs("mcp-app/src/profileForm.ts")};
export { goalPrompt } from ${abs("mcp-app/src/profileGoals.ts")};
export { esc, periodRange, nextMonth, TRIGGER_LABELS } from ${abs("mcp-app/src/utils.ts")};
export { validateProfileStrict } from ${abs("mcp-server/src/profile.ts")};
export { PROFILE_BOUNDS } from ${abs("shared/profileSchema.ts")};
export { renderMarkdown } from ${abs("mcp-app/src/markdown.ts")};
export { compactAnalysisForUi } from ${abs("mcp-server/src/compact.ts")};
`;

try {
  await fs.writeFile(entryPath, entrySource, "utf-8");
  await build({
    entryPoints: [entryPath],
    bundle: true,
    platform: "node",
    format: "esm",
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
    outfile: outPath,
    logLevel: "silent",
  });
  const m = await import(pathToFileURL(outPath).href);

  // 1. Unified 5-nutrient evaluation rules across boundaries & views
  m.setLocale("ko");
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
  assert.equal(m.evaluateNutrient("sodium", Number.NaN).status, "missing");

  // Same fair-range diet must show zero bottlenecks everywhere (glance, detail, balance, heatmap, insights)
  const fairNutrients = { protein: 2.5, fiber: 2.1, refined_carb: 3.1, fat: 3.0, sodium: 3.2 };
  const fairMeal = {
    overall: { meal_count: 10, days: 5, avg_score: 3.2, nutrients: fairNutrients },
    weekday_vs_weekend: { weekday: { meal_count: 8, avg_score: 3.2, nutrients: fairNutrients }, weekend: { meal_count: 2, avg_score: 3.2, nutrients: fairNutrients } },
    by_meal_type: { breakfast: { meal_count: 10, days: 5, avg_score: 3.2, nutrients: fairNutrients } },
  };
  assert.equal(m.rankNutrientBottlenecks(fairNutrients).length, 0);
  const fairGlance = m.renderGlanceView({ analysis: { available_domains: { meal: true }, meal: fairMeal }, review: null, profile: {}, period: "2026-11-01 ~ 2026-11-05" });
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
  const fatMeal = {
    overall: { meal_count: 10, days: 5, avg_score: 2.5, nutrients: { protein: 3.4, fiber: 2.6, refined_carb: 2.0, fat: 3.9, sodium: 2.0 } },
    by_meal_type: { dinner: { meal_count: 5, days: 5, avg_score: 2.5, nutrients: { fat: 3.9, protein: 3.4 } } },
  };
  const fatStory = m.buildDietStory({ meal: fatMeal });
  assert.match(fatStory.conclusions[0].title, /fat/i);
  assert.ok(!fatStory.conclusions[0].title.includes("유분"));
  const fatExplain = m.explainNutrients(fatMeal);
  assert.match(fatExplain.why, /3\.8/);
  const fatGlance = m.renderGlanceView({ analysis: { available_domains: { meal: true }, meal: fatMeal }, review: null, profile: {}, period: "2026-11-01 ~ 2026-11-05" });
  assert.match(fatGlance, /High/);

  // 2. intlLocale() formatting across ko and en
  m.setLocale("ko");
  assert.equal(m.intlLocale(), "ko-KR");
  assert.equal(m.fmtInt(12345), (12345).toLocaleString("ko-KR"));
  assert.equal(m.fmtValue(10500, "steps"), `${(10500).toLocaleString("ko-KR")}보`);
  const koFatigue = m.explainFatigue({ condition_breakdown: { refreshed: { sessions: 2, avg_volume_kg: 8000 }, tired: { sessions: 2, avg_volume_kg: 12000 } } });
  assert.ok(koFatigue.why.includes((12000).toLocaleString("ko-KR")));
  m.setLocale("en");
  assert.equal(m.intlLocale(), "en-US");
  assert.equal(m.fmtInt(12345), (12345).toLocaleString("en-US"));
  assert.equal(m.fmtValue(10500, "steps"), `${(10500).toLocaleString("en-US")} steps`);
  const enFatigue = m.explainFatigue({ condition_breakdown: { refreshed: { sessions: 2, avg_volume_kg: 8000 }, tired: { sessions: 2, avg_volume_kg: 12000 } } });
  assert.ok(enFatigue.why.includes((12000).toLocaleString("en-US")));

  // 3. Shared josa() helper edge cases
  assert.equal(m.josa("단백질", "이가"), "단백질이");
  assert.equal(m.josa("식이섬유", "이가"), "식이섬유가");
  assert.equal(m.josa("야식(21시 이후)", "이가"), "야식(21시 이후)이");
  assert.equal(m.josa("벤치 프레스 (머신)", "이가"), "벤치 프레스 (머신)가");
  assert.equal(m.josa("랫 풀 다운 (와이드)", "은는"), "랫 풀 다운 (와이드)은");
  assert.equal(m.josa("(스쿼트)", "이가"), "(스쿼트)가");
  assert.equal(m.josa("'어깨'", "은는"), "'어깨'는");
  assert.equal(m.josa("'등'", "은는"), "'등'은");
  assert.equal(m.josa("Top 3", "이가"), "Top 3이");
  assert.equal(m.josa("Level 2", "은는"), "Level 2는");
  assert.equal(m.josa("Bench Press", "이가"), "Bench Press이(가)");
  assert.equal(m.josa("Lat Pulldown", "은는"), "Lat Pulldown은(는)");
  assert.equal(m.josa("RDL", "을를"), "RDL을(를)");
  assert.equal(m.josa("", "이가"), "");

  // 4. importFromMemos() English & Korean patterns
  m.setLocale("en");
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

  // Does not overwrite already-filled fields
  m.setLocale("ko");
  const koDraft = m.createDraft({
    profile: { body: { height_cm: 182 } },
    profileMemos: {
      body: "175cm, 어깨·등 프레임 린매스업",
      training: "주 4회, 50~70분, 4분할, 머신 위주",
    },
    profileHasFrontmatter: false,
  });
  m.importFromMemos(koDraft);
  assert.equal(koDraft.profile.body.height_cm, 182, "existing field must not be overwritten");
  assert.equal(koDraft.profile.body.goal, "lean_gain");
  assert.equal(koDraft.profile.training.days_per_week, 4);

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

  // 6. compactAnalysisForUi() passthrough, pass-1 stripping, pass-2 45-day slicing, non-mutation
  const small = { timeline: [{ date: "2026-11-01" }], steps: { count: 1 }, workout: { all_exercises: { a: 1 }, top_exercises: { a: 1 } } };
  assert.equal(m.compactAnalysisForUi(small, 650_000), small, "under-limit returns original reference");

  const days = Array.from({ length: 60 }, (_, i) => {
    const dt = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
    return dt;
  });
  const large = {
    steps: { count: 60 },
    timeline: days.map((date) => ({ date, note: "x".repeat(40) })),
    workout: {
      all_exercises: { Squat: { sets: 100 } },
      top_exercises: { Squat: { sets: 100 } },
      sessions_detail: days.map((date) => ({ date, total_sets: 5 })),
    },
    weight: { series: days.map((date) => ({ date, weight_kg: 70 })) },
    activity: { series: days.map((date) => ({ date, steps: 8000 })) },
    sleep: { series: days.map((date) => ({ date, hours: 7 })) },
    meal: { meal_events: days.map((date) => ({ date, food: "f".repeat(120) })) },
  };
  const compact = m.compactAnalysisForUi(large, 1000);
  assert.equal("steps" in compact, false);
  assert.equal("all_exercises" in compact.workout, false);
  assert.equal("top_exercises" in compact.workout, false);
  assert.equal(compact.timeline.length, 45);
  assert.equal(compact.meal.meal_events.length, 45);
  assert.equal(compact.workout.sessions_detail.length, 45);
  assert.equal(compact.weight.series.length, 45);
  assert.equal(compact.activity.series.length, 45);
  assert.equal(compact.sleep.series.length, 45);
  assert.ok(compact.meal.meal_events[0].food.length <= 60);
  // Original object must stay untouched
  assert.equal(large.timeline.length, 60);
  assert.equal(large.workout.sessions_detail.length, 60);
  assert.equal(large.weight.series.length, 60);
  assert.equal(large.activity.series.length, 60);
  assert.equal(large.sleep.series.length, 60);
  assert.ok("all_exercises" in large.workout);
  assert.ok("steps" in large);

  // 7. Shared utils (esc incl. single quote via profileGoals, periodRange, nextMonth, TRIGGER_LABELS)
  m.setLocale("ko");
  assert.equal(m.esc(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  assert.ok(m.goalPrompt("body", "k's goal").includes("k&#39;s goal"), "profileGoals escapes single quotes");
  const range = m.periodRange("2026-11-01 ~ 2026-11-30", []);
  assert.equal(range.days, 30);
  assert.equal(range.start.toISOString().slice(0, 10), "2026-11-01");
  assert.equal(m.periodRange(undefined, [{ date: "2026-11-02" }, { date: "2026-11-05" }]).days, 4);
  assert.equal(m.periodRange(undefined, []), null);
  assert.equal(m.nextMonth("2026-11"), "2026-12");
  assert.equal(m.nextMonth("2026-12"), "2027-01");
  assert.equal(m.TRIGGER_LABELS.late_night, "야식(21시 이후)");
  m.setLocale("en");
  assert.equal(m.TRIGGER_LABELS.late_night, "Late-night (after 9 pm)");

  // 8. Shared profile schema parity: client validateDraft() and server validateProfileStrict() agree
  const checkParity = (raw, profileObj, fieldPath, shouldPass) => {
    const draft = m.createDraft({ profile: {}, profileMemos: {}, profileHasFrontmatter: true });
    draft.raw = raw;
    const clientErr = Boolean(m.validateDraft(draft)[fieldPath]);
    const serverErr = m.validateProfileStrict(profileObj).issues.some((s) => s.startsWith(`${fieldPath}:`));
    assert.equal(clientErr, !shouldPass, `client ${fieldPath} expected pass=${shouldPass} for ${JSON.stringify(raw)}`);
    assert.equal(serverErr, !shouldPass, `server ${fieldPath} expected pass=${shouldPass} for ${JSON.stringify(profileObj)}`);
  };
  checkParity({ "body.height_cm": String(m.PROFILE_BOUNDS.height_cm.min) }, { body: { height_cm: m.PROFILE_BOUNDS.height_cm.min } }, "body.height_cm", true);
  checkParity({ "body.height_cm": String(m.PROFILE_BOUNDS.height_cm.max) }, { body: { height_cm: m.PROFILE_BOUNDS.height_cm.max } }, "body.height_cm", true);
  checkParity({ "body.height_cm": String(m.PROFILE_BOUNDS.height_cm.min - 1) }, { body: { height_cm: m.PROFILE_BOUNDS.height_cm.min - 1 } }, "body.height_cm", false);
  checkParity({ "body.height_cm": String(m.PROFILE_BOUNDS.height_cm.max + 1) }, { body: { height_cm: m.PROFILE_BOUNDS.height_cm.max + 1 } }, "body.height_cm", false);
  checkParity({ "body.target_weight_kg#0": "68", "body.target_weight_kg#1": "71" }, { body: { target_weight_kg: [68, 71] } }, "body.target_weight_kg", true);
  checkParity({ "body.target_weight_kg#0": "72", "body.target_weight_kg#1": "68" }, { body: { target_weight_kg: [72, 68] } }, "body.target_weight_kg", false);
  checkParity({ "body.target_weight_kg#0": "29", "body.target_weight_kg#1": "68" }, { body: { target_weight_kg: [29, 68] } }, "body.target_weight_kg", false);
  checkParity({ "training.session_min#0": "5", "training.session_min#1": "300" }, { training: { session_min: [5, 300] } }, "training.session_min", true);
  checkParity({ "training.session_min#0": "4", "training.session_min#1": "60" }, { training: { session_min: [4, 60] } }, "training.session_min", false);
  checkParity({ "training.session_min#0": "90", "training.session_min#1": "60" }, { training: { session_min: [90, 60] } }, "training.session_min", false);

  console.log("MCP unit test PASSED (all assertions green)");
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}
