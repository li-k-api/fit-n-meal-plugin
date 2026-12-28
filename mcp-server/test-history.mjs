// Monthly review loop through the MCP server (docs/monthly-review.html):
// snapshot on load, proposals from save_insight, accept / edit / drop, shorter re-upload + replace,
// grading on the next month, history report, reset, and backfill of datasets loaded before the loop.
// Every CSV is synthesized by monthCsv(); no personal data is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PROFILE = `---
schema: 1
body:
  goal: lean_gain
  target_weight_kg: [ 68, 72 ]
  focus: [ shoulder ]
diet:
  improve: [ late_snack ]
---

# 테스트 프로필
`;

function monthCsv(start, end, { lateNightEvery = 0, shoulderKg = 40, weightPerDay = 0.01 } = {}) {
  const days = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    days.push(d.toISOString().slice(0, 10));
  }
  const lines = ["# Fit&Meal 월 데이터", `# 기간: ${start} ~ ${end}`, "", "[운동]",
    "날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초)"];
  days.forEach((d, i) => {
    if (i % 2 === 0) for (let s = 0; s < 3; s += 1) lines.push(`${d},60,개운함,머신 숄더 프레스,${s},${shoulderKg},10,,N,,,90,95`);
  });
  lines.push("", "[식단]",
    "날짜,식사시간,식사종류,식사방식,음식,포만감,식후상태,식단점수,단백질(1-5),식이섬유(1-5),정제탄수(1-5),유분·지방(1-5),나트륨(1-5)");
  days.forEach((d, i) => {
    lines.push(`${d},08:00,아침,집밥,닭가슴살 (100g),적당함,편안함,3.5,4,2,2,2,2`);
    if (lateNightEvery && i % lateNightEvery === 0) lines.push(`${d},22:30,야식,배달·포장,"치즈 피자 (2조각)",배부름,편안함,2.0,2,1,4.5,4,4`);
  });
  lines.push("", "[체중]", "날짜,체중(kg)");
  days.forEach((d, i) => lines.push(`${d},${(69 + weightPerDay * i).toFixed(2)}`));
  lines.push("", "[일일피드백]", "날짜,피드백");
  days.forEach((d, i) => {
    if (i % 2 === 0) lines.push(`${d},"컨디션 보통"`);
  });
  return `${lines.join("\n")}\n`;
}

async function startServer(dataDir, profilePath) {
  const proc = spawn(
    "node",
    ["mcp-server/dist/server.mjs", "--plugin-root", process.cwd(), "--data-dir", dataDir, "--profile-path", profilePath],
    // Korean, as most assertions read Korean text; language switching has its own checks in test-smoke.
    { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, LC_ALL: "ko_KR.UTF-8" } },
  );
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  proc.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf-8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        const { resolve, reject, timer } = pending.get(msg.id);
        clearTimeout(timer);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });
  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf-8");
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (stderr: ${stderr})`));
      }, 10000);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "history-test", version: "1.0.0" } });
  proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
  return {
    call: (name, args = {}) => rpc("tools/call", { name, arguments: args }),
    tools: () => rpc("tools/list"),
    stop: () => proc.kill(),
  };
}

const text = (res) => res.content?.[0]?.text ?? "";
const exists = (p) => fs.access(p).then(() => true, () => false);

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fitnmeal-history-"));
const profilePath = path.join(tmpDir, "profile.md");
await fs.writeFile(profilePath, PROFILE, "utf-8");
const dataDir = path.join(tmpDir, "data");
const historyDir = path.join(dataDir, "history");
let server = null;

try {
  server = await startServer(dataDir, profilePath);
  const { tools } = await server.tools();
  for (const name of ["fitnmeal_get_history", "fitnmeal_update_commitment", "fitnmeal_replace_history_month", "fitnmeal_reset_history"]) {
    assert.ok(tools.some((t) => t.name === name), `${name} registered`);
  }
  const saveInsight = tools.find((t) => t.name === "fitnmeal_save_insight");
  assert.ok(saveInsight.inputSchema.properties.commitments, "save_insight accepts commitments");

  const load = async (filename, csvText) => {
    const res = await server.call("fitnmeal_load_csv", { filename, csvText });
    assert.ok(!res.isError, text(res));
    return res.structuredContent;
  };

  // ── First month: baseline saved, review profile reaches the review but not the analysis
  const oct = await load("oct.csv", monthCsv("2026-10-01", "2026-10-31", { lateNightEvery: 3 }));
  assert.equal(oct.activeDataset.month, "2026-10");
  assert.equal(oct.activeDataset.historyWrite, "written");
  assert.equal(oct.review.is_first_month, true);
  assert.equal(oct.review.pace.goal, "lean_gain", "body.goal reaches the review");
  assert.equal(oct.analysis.profile_applied.used, false, "review-only profile fields don't touch the analysis");
  assert.ok(await exists(path.join(historyDir, "2026-10.json")));
  const octSummary = JSON.parse(await fs.readFile(path.join(dataDir, "datasets", `${oct.activeDataset.id}.summary.json`), "utf-8"));
  assert.equal(octSummary.monthly_review, undefined, "review is never cached in summary.json");

  // ── 개요 toggle is saved like the sidebar; loading a CSV always opens 한눈에 (glance)
  assert.equal(oct.overviewMode, "glance");
  const prefs = await server.call("fitnmeal_save_prefs", { overviewMode: "detail", detailTab: "diet" });
  assert.equal(prefs.structuredContent.overviewMode, "detail");
  const reopenedPrefs = (await server.call("open_fitnmeal_workbench", {})).structuredContent;
  assert.equal(reopenedPrefs.overviewMode, "detail");
  assert.equal(reopenedPrefs.detailTab, "diet");
  assert.equal(oct.analysis.workout.sessions_per_week_basis, "period", "sessions per week over the CSV period");

  // ── Second month, then proposals from an insight
  const nov = await load("nov.csv", monthCsv("2026-11-01", "2026-11-30", { lateNightEvery: 3, shoulderKg: 42 }));
  assert.equal(nov.overviewMode, "glance", "a new CSV opens 한눈에 again");
  assert.equal(nov.detailTab, "diet", "the 자세히 tab is remembered");
  assert.equal(nov.review.previous_month, "2026-10");
  assert.deepEqual(nov.review.history_months, ["2026-10", "2026-11"]);

  const ctx = JSON.parse(text(await server.call("fitnmeal_get_active_context", { persona: "overview" })));
  assert.equal(ctx.monthlyReview.month, "2026-11");
  assert.ok(ctx.metricCatalog.fixed.some((m) => m.id === "meal.late_night_per_week"), "metric catalog exposed to agents");

  const insightArgs = {
    persona: "overview",
    title: "11월 회고",
    summary: "야식이 잦았습니다.",
    highlights: ["야식 주 2.3회"],
    markdown: "## 본문",
    followUpQuestions: ["야식과 수면의 관계는?"],
    commitments: [
      { title: "야식 주 1회 이하", why: "주 2.3회", metric: "meal.late_night_per_week", target: { op: "<=", value: 1 } },
      { title: "설탕 줄이기", metric: "meal.sugar_per_week", target: { op: "<=", value: 1 } },
    ],
  };
  const saved = await server.call("fitnmeal_save_insight", insightArgs);
  assert.ok(!saved.isError);
  assert.match(text(saved), /Saved 1 commitment proposal/); // agent-facing notes are English
  assert.match(text(saved), /proposal #2 rejected: .*카탈로그에 없는 지표/);

  let ui = (await server.call("open_fitnmeal_workbench", {})).structuredContent;
  const proposed = ui.review.commitments.proposed;
  assert.equal(proposed.length, 1);
  assert.equal(proposed[0].insightId, ui.insights[0].id, "proposal linked to its insight");
  assert.equal(proposed[0].persona, "overview");
  assert.equal(proposed[0].targetMonth, "2026-12");
  assert.ok(proposed[0].baseline > 2, "baseline filled from the November snapshot");

  // ── Accept, edit, failures
  const accepted = await server.call("fitnmeal_update_commitment", { id: proposed[0].id, action: "accept" });
  assert.ok(!accepted.isError, text(accepted));
  assert.equal(accepted.structuredContent.review.commitments.upcoming.length, 1);
  assert.equal(accepted.structuredContent.review.commitments.proposed.length, 0);
  const edited = await server.call("fitnmeal_update_commitment", {
    id: proposed[0].id, action: "edit_target", target: { op: "<=", value: 1.2 },
  });
  assert.ok(!edited.isError, text(edited));
  assert.deepEqual(edited.structuredContent.review.commitments.upcoming[0].target, { op: "<=", value: 1.2 });
  const again = await server.call("fitnmeal_update_commitment", { id: proposed[0].id, action: "accept" });
  assert.equal(again.isError, true);
  assert.match(text(again), /제안됨 상태/);
  const missing = await server.call("fitnmeal_update_commitment", { id: "cm-nope", action: "drop" });
  assert.equal(missing.isError, true);

  // ── One-click coach pick: default target, saved as active for next month
  const picks = (await server.call("open_fitnmeal_workbench", {})).structuredContent.review.suggested_metrics;
  const pick = picks.find((p) => p.target && p.metric !== "meal.late_night_per_week");
  assert.ok(pick, "a coach pick with a default target");
  const adopted = await server.call("fitnmeal_adopt_suggestion", { metric: pick.metric, reason: pick.reason });
  assert.ok(!adopted.isError, text(adopted));
  assert.match(text(adopted), /12월 약속으로 담았어요/);
  const adoptedItem = adopted.structuredContent.review.commitments.upcoming.find((c) => c.metric === pick.metric);
  assert.deepEqual(adoptedItem.target, pick.target);
  assert.equal(adoptedItem.title, pick.title);
  assert.ok(!adopted.structuredContent.review.suggested_metrics.some((p) => p.metric === pick.metric), "adopted pick leaves the list");

  // ── Proposals from an older month are refused (October is no longer the latest)
  await server.call("fitnmeal_select_dataset", { datasetId: oct.activeDataset.id });
  const stale = await server.call("fitnmeal_save_insight", { ...insightArgs, commitments: [insightArgs.commitments[0]] });
  assert.match(text(stale), /latest month's data \(2026-11\)/);
  const staleAdopt = await server.call("fitnmeal_adopt_suggestion", { metric: "meal.avg_score" });
  assert.equal(staleAdopt.isError, true);
  assert.match(text(staleAdopt), /가장 최근 달\(11월\)/);
  await server.call("fitnmeal_select_dataset", { datasetId: nov.activeDataset.id });

  // ── A shorter December CSV first, then the full month: grading is provisional, then settled
  const decMid = await load("dec-mid.csv", monthCsv("2026-12-01", "2026-12-15", { lateNightEvery: 10, shoulderKg: 45 }));
  assert.equal(decMid.review.complete, false);
  assert.ok(decMid.review.commitments.graded.every((c) => c.status === "active"), "partial month grades provisionally");
  assert.match(text(await server.call("open_fitnmeal_workbench", {})), /12월 약속 중간 점검\(2026-12-15까지\)/);

  const dec = await load("dec.csv", monthCsv("2026-12-01", "2026-12-31", { lateNightEvery: 10, shoulderKg: 45 }));
  const lateGraded = dec.review.commitments.graded.find((c) => c.metric === "meal.late_night_per_week");
  assert.equal(lateGraded.status, "achieved");
  assert.equal(dec.review.commitments.graded.length, 2, "the accepted proposal and the adopted pick");
  assert.equal(dec.review.trends["meal.late_night_per_week"].change, "improved");

  // A shorter re-upload keeps the full month; replacing needs the explicit tool.
  const decAgain = await load("dec-mid-again.csv", monthCsv("2026-12-01", "2026-12-15", { lateNightEvery: 10 }));
  assert.equal(decAgain.activeDataset.historyWrite, "skipped_shorter");
  assert.equal(decAgain.review.complete, true, "review still uses the stored full month");
  const replaced = await server.call("fitnmeal_replace_history_month", {});
  assert.ok(!replaced.isError, text(replaced));
  assert.equal(replaced.structuredContent.activeDataset.historyWrite, "written");
  assert.equal(replaced.structuredContent.review.complete, false);
  await server.call("fitnmeal_select_dataset", { datasetId: dec.activeDataset.id });
  assert.ok(!(await server.call("fitnmeal_replace_history_month", { datasetId: dec.activeDataset.id })).isError);

  // ── History report for agents
  const report = JSON.parse(text(await server.call("fitnmeal_get_history", {
    months: 6, metrics: ["meal.late_night_per_week", "workout.exercise_1rm:머신 숄더 프레스"],
  })));
  assert.deepEqual(report.months, ["2026-10", "2026-11", "2026-12"]);
  assert.equal(report.metrics["workout.exercise_1rm:머신 숄더 프레스"].change, "improved");
  assert.equal(report.commitments.length, 2);

  // ── Deleting a dataset keeps the history
  await server.call("fitnmeal_delete_dataset", { datasetId: oct.activeDataset.id });
  assert.ok(await exists(path.join(historyDir, "2026-10.json")), "history survives dataset deletion");

  // ── Optional pace override lives outside the profile schema: read from the file, kept by form saves
  await fs.writeFile(profilePath, PROFILE.replace("  focus: [ shoulder ]", "  focus: [ shoulder ]\n  pace_pct_per_week: [ 0.05, 0.2 ]"), "utf-8");
  const paced = (await server.call("open_fitnmeal_workbench", {})).structuredContent;
  assert.deepEqual(paced.review.pace.recommended, [0.05, 0.2], "pace override reaches the review");
  const formSave = await server.call("fitnmeal_save_profile", {
    profile: { ...paced.profile, body: { ...paced.profile.body, height_cm: 175 } },
    memos: paced.profileMemos ?? {},
  });
  assert.ok(!formSave.isError, text(formSave));
  assert.match(await fs.readFile(profilePath, "utf-8"), /pace_pct_per_week: \[ 0\.05, 0\.2 \]/, "form save keeps the override");
  await fs.writeFile(profilePath, PROFILE, "utf-8");

  // ── Reset moves history aside
  const reset = await server.call("fitnmeal_reset_history", { confirm: true });
  assert.ok(!reset.isError);
  assert.match(text(reset), /history\.reset-/);
  assert.equal(await exists(historyDir), false);
  assert.ok((await fs.readdir(dataDir)).some((f) => f.startsWith("history.reset-")), "old history kept as a backup");
  assert.equal(reset.structuredContent.review.error, "no_snapshot");
  const refused = await server.call("fitnmeal_reset_history", {});
  assert.equal(refused.isError, true, "reset needs confirm: true");
  server.stop();
  server = null;

  // ── Backfill: a dataset loaded before the review loop (no `month`) gets its snapshot on startup
  const legacyDir = path.join(tmpDir, "legacy");
  const legacyId = "legacy01-abcdef";
  await fs.mkdir(path.join(legacyDir, "datasets"), { recursive: true });
  await fs.writeFile(path.join(legacyDir, "datasets", `${legacyId}.csv`), monthCsv("2026-09-01", "2026-09-30"), "utf-8");
  await fs.writeFile(path.join(legacyDir, "state.json"), JSON.stringify({
    activeDatasetId: legacyId,
    datasets: [{ id: legacyId, filename: "sep.csv", period: "2026-09-01 ~ 2026-09-30", loadedAt: "2026-10-01T00:00:00Z",
      workoutSessions: 15, mealCount: 30, weightCount: 30 }],
    insights: [],
  }), "utf-8");
  server = await startServer(legacyDir, profilePath);
  const prefDuringBackfill = await server.call("fitnmeal_save_prefs", { theme: "dark", sidebar: "rail" });
  assert.ok(!prefDuringBackfill.isError, text(prefDuringBackfill));
  let legacyPayload = null;
  for (let i = 0; i < 50 && !legacyPayload?.datasets?.[0]?.month; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    legacyPayload = (await server.call("open_fitnmeal_workbench", {})).structuredContent;
  }
  assert.equal(legacyPayload.datasets[0].month, "2026-09", "legacy dataset backfilled");
  assert.equal(legacyPayload.theme, "dark", "theme saved during backfill is preserved");
  assert.equal(legacyPayload.sidebar, "rail", "sidebar saved during backfill is preserved");
  assert.ok(await exists(path.join(legacyDir, "history", "2026-09.json")));

  console.log("MCP history test PASSED (all assertions green)");
} finally {
  server?.stop();
  await fs.rm(tmpDir, { recursive: true, force: true });
}
