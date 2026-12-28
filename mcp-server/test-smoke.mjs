import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "fitnmeal-mcp-"));
// Never touch the developer's real <repo>/user-profile.md: point the server at a temp profile.
const tmpProfilePath = path.join(tmpDataDir, "test-user-profile.md");
// A pre-6-1 data dir kept the profile here; the server must migrate it into the profile path once.
const LEGACY_PROFILE = "# 예전 프로필\n\n## 1. 신체 스펙 & 목표 체형\n- 키 180cm\n\n## 3. 피부(아토피)\n손 습진\n";
await fs.writeFile(path.join(tmpDataDir, "profile.md"), LEGACY_PROFILE, "utf-8");
// Files of a dataset that an older version dropped from the list without deleting; pruned at startup.
const ORPHAN_ID = "lzzzzzzz-abc123";
await fs.mkdir(path.join(tmpDataDir, "datasets"), { recursive: true });
for (const ext of ["csv", "summary.json", "briefing.json"]) {
  await fs.writeFile(path.join(tmpDataDir, "datasets", `${ORPHAN_ID}.${ext}`), "orphan", "utf-8");
}
await fs.writeFile(path.join(tmpDataDir, "datasets", "keep-me.txt"), "not a dataset file", "utf-8");
const serverProc = spawn(
  "node",
  [
    "mcp-server/dist/server.mjs",
    "--plugin-root",
    process.cwd(),
    "--data-dir",
    tmpDataDir,
    "--profile-path",
    tmpProfilePath,
  ],
  // Korean by default (most assertions read Korean text); the language switch is checked below.
  { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, LC_ALL: "ko_KR.UTF-8" } },
);

let buffer = "";
const pending = new Map();
let nextId = 1;

serverProc.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf-8");
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const msg = JSON.parse(trimmed);
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

let stderrLog = "";
serverProc.stderr.on("data", (chunk) => {
  stderrLog += chunk.toString("utf-8");
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method} (stderr: ${stderrLog})`));
    }, 8000);
    pending.set(id, {
      resolve: (res) => {
        clearTimeout(timer);
        resolve(res);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    serverProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function notify(method, params = {}) {
  serverProc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

try {
  const initRes = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "1.0.0" },
  });
  assert.equal(initRes.serverInfo.name, "fit-n-meal-coach");
  notify("notifications/initialized");

  const toolsRes = await rpc("tools/list");
  const openTool = toolsRes.tools.find((t) => t.name === "open_fitnmeal_workbench");
  assert.ok(openTool, "open_fitnmeal_workbench must be registered");
  assert.equal(openTool._meta?.ui?.resourceUri, "ui://fitnmeal/workbench.html");
  const eps = openTool._meta?.["com.google.antigravity/ui"]?.entrypoints ?? [];
  assert.ok(eps.some((e) => e.type === "aux_pane"), "aux_pane entrypoint required");
  assert.ok(eps.some((e) => e.type === "global"), "global entrypoint required");
  const insightIdsTool = toolsRes.tools.find((t) => t.name === "fitnmeal_get_insight_ids");
  assert.ok(insightIdsTool, "fitnmeal_get_insight_ids must be registered");
  assert.deepEqual(insightIdsTool._meta?.ui?.visibility, ["app"], "fitnmeal_get_insight_ids must be app-only");

  const resRead = await rpc("resources/read", { uri: "ui://fitnmeal/workbench.html" });
  const content = resRead.contents[0];
  assert.equal(content.mimeType, "text/html;profile=mcp-app");
  assert.ok(content.text.includes('<meta name="color-scheme" content="light dark"'), "meta color-scheme present");
  assert.ok(content.text.includes("한눈에 보기"), "glance view bundled");
  assert.ok(content.text.includes("자세히 보기") && content.text.includes("In detail"), "detail tabs bundled in both languages");
  assert.ok(content.text.includes("fitnmeal_set_language"), "language setting bundled");
  assert.ok(content.text.includes("fitnmeal_get_insight_ids"), "lightweight insight polling bundled");
  assert.ok(!content.text.includes("cfworker"), "unused cfworker validator tree-shaken");
  assert.ok(!content.text.includes("urn:ietf:params:oauth"), "unused OAuth schema tree-shaken");
  assert.ok(content.text.includes("data-ov-mode"), "overview toggle bundled");
  assert.ok(content.text.includes("이달의 약속"), "monthly review view bundled");
  assert.ok(content.text.includes("fitnmeal_update_commitment"), "commitment actions bundled");
  assert.ok(content.text.includes("Gemini Flash"), "Gemini Flash segmented option bundled");
  assert.ok(content.text.includes("Gemini Pro"), "Gemini Pro segmented option bundled");
  assert.ok(content.text.includes("영문 코드"), "Korean briefing prompt includes category-code rule");
  assert.ok(!content.text.includes("드래그 영역 열기"), "collapsed dropzone toggle removed");
  const htmlBytes = Buffer.byteLength(content.text, "utf-8");
  assert.ok(htmlBytes < 565 * 1024, `HTML should be under 565 KiB (got ${htmlBytes} bytes)`);

  // Entrypoint call with empty {}
  const initialOpen = await rpc("tools/call", { name: "open_fitnmeal_workbench", arguments: {} });
  assert.ok(!initialOpen.isError);
  assert.equal(initialOpen.structuredContent.activeDataset, null);
  assert.equal(initialOpen.structuredContent.sidebar, "expanded", "sidebar defaults to expanded");

  // Load inline Fit&Meal CSV
  const sampleCsv = `# Fit&Meal 월 데이터
# 기간: 2026-11-01 ~ 2026-11-10
# 생성일: 2026-11-10

[운동]
날짜,운동시간(분),운동후컨디션,운동명,세트순서,무게(kg),횟수,그립,단일운동,메모,슈퍼세트묶음,휴식목표(초),실제휴식(초)
2026-11-02,58,개운함,스미스머신 벤치 프레스,0,40,10,,N,,,120,105
2026-11-04,62,개운함,머신 랫 풀 다운,0,50,10,,N,,,120,110
2026-11-06,64,지침,머신 레그 프레스,0,120,12,,N,,,150,165
2026-11-09,54,개운함,머신 숄더 프레스,0,25,10,,N,,,120,108

[식단]
날짜,식사시간,식사종류,식사방식,음식,포만감,식후상태,식단점수,단백질(1-5),식이섬유(1-5),정제탄수(1-5),유분·지방(1-5),나트륨(1-5)
2026-11-02,08:15,아침,가공·간편식,"닭가슴살 (100g)",가벼움,편안함,3.7,4.0,1.2,1.2,1.5,2.5

[체중]
날짜,체중(kg)
2026-11-02,68.8

[일일피드백]
날짜,피드백
2026-11-03,"컨디션 양호."
2026-11-04,"손피부 2/5, 팔 접힘 오돌토돌"

[일일활동]
날짜,걸음수,활동칼로리(kcal)
2026-11-02,11500,410

[수면]
기상날짜,취침시각,기상시각,총수면(분),깊은수면(분),렘수면(분),얕은수면(분),깨어남(분),데이터출처
`;
  const loadRes = await rpc("tools/call", {
    name: "fitnmeal_load_csv",
    arguments: { filename: "smoke_test.csv", csvText: sampleCsv },
  });
  assert.ok(!loadRes.isError, "fitnmeal_load_csv should succeed");
  assert.equal(loadRes.structuredContent.activeDataset.filename, "smoke_test.csv");
  assert.equal(loadRes.structuredContent.analysis.schema_version, 5);
  assert.equal(loadRes.structuredContent.analysis.lang, "ko");
  assert.equal(loadRes.structuredContent.analysis.workout.condition_breakdown.tired.sessions, 1);
  assert.ok(loadRes.structuredContent.analysis.available_domains, "available_domains must be present");
  assert.equal(loadRes.structuredContent.analysis.available_domains.activity, true);
  assert.equal(loadRes.structuredContent.analysis.available_domains.sleep, false);
  assert.equal(loadRes.structuredContent.analysis.activity.avg_steps, 11500);
  assert.equal(loadRes.structuredContent.analysis.workout.total_clean_sessions, 4);
  assert.equal(loadRes.structuredContent.analysis.workout.sessions_detail.length, 4);
  assert.equal(loadRes.structuredContent.analysis.meal.meal_events.length, 1);
  assert.ok(loadRes.structuredContent.analysis.correlations, "correlations must be present");

  const dsId = loadRes.structuredContent.activeDataset.id;

  // Test prefs persistence (briefingModel / briefingEffort + autoAiBriefing)
  const prefRes = await rpc("tools/call", {
    name: "fitnmeal_save_prefs",
    arguments: { briefingModel: "pro", briefingEffort: "high" },
  });
  assert.ok(!prefRes.isError);
  assert.equal(prefRes.structuredContent.briefingModel, "pro");
  assert.equal(prefRes.structuredContent.briefingEffort, "high");
  assert.equal(prefRes.structuredContent.autoAiBriefing, true);

  const sidebarRes = await rpc("tools/call", { name: "fitnmeal_save_prefs", arguments: { sidebar: "rail" } });
  assert.ok(!sidebarRes.isError);
  assert.equal(sidebarRes.structuredContent.sidebar, "rail");
  assert.equal(sidebarRes.structuredContent.briefingModel, "pro", "saving sidebar keeps other prefs");

  // Concurrent state mutations must serialize without losing any update.
  const [cTheme, cMode, cLang] = await Promise.all([
    rpc("tools/call", { name: "fitnmeal_save_prefs", arguments: { theme: "dark" } }),
    rpc("tools/call", { name: "fitnmeal_save_prefs", arguments: { overviewMode: "detail" } }),
    rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "ko" } }),
  ]);
  assert.ok(!cTheme.isError && !cMode.isError && !cLang.isError);
  const afterConcurrent = (await rpc("tools/call", { name: "open_fitnmeal_workbench", arguments: {} })).structuredContent;
  assert.equal(afterConcurrent.theme, "dark", "concurrent theme update persisted");
  assert.equal(afterConcurrent.overviewMode, "detail", "concurrent overviewMode update persisted");
  assert.equal(afterConcurrent.language, "ko", "concurrent language update persisted");
  await rpc("tools/call", { name: "fitnmeal_save_prefs", arguments: { theme: "system", overviewMode: "glance" } });

  // Language: the UI's locale resolves "auto"; an explicit setting wins; the payload is re-analyzed.
  const enRes = await rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "auto", uiLocale: "en-US" } });
  assert.ok(!enRes.isError);
  assert.equal(enRes.structuredContent.language, "auto");
  assert.equal(enRes.structuredContent.lang, "en");
  assert.equal(enRes.structuredContent.analysis.lang, "en", "cached summary is re-analyzed in the new language");
  const koRes = await rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "ko" } });
  assert.equal(koRes.structuredContent.lang, "ko", "explicit setting beats the UI locale");
  assert.equal(koRes.structuredContent.analysis.lang, "ko");
  await rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "auto", uiLocale: "ko-KR" } });

  // Test AI briefing save -> get -> open_fitnmeal_workbench cache hit
  const mockStory = (headline) => ({
    verdictTone: "positive",
    verdictHeadline: headline,
    verdictSubline: "테스트 요약",
    pillars: { strength: "강점", bottleneck: "병목", nextFocus: "초점" },
    takeaways: {
      timeline: { tone: "positive", badge: "AI 요약", headline: "타임라인 AI 멘트" },
    },
    conclusions: [{ priority: 1, tag: "테스트", title: "제목", reason: "근거", action: "실행" }],
  });
  const saveBriefRes = await rpc("tools/call", {
    name: "fitnmeal_save_briefing",
    arguments: {
      datasetId: dsId,
      comprehensive: mockStory("AI 종합 결론"),
      workout: mockStory("AI 운동 결론"),
      diet: mockStory("AI 식단 결론"),
    },
  });
  assert.ok(!saveBriefRes.isError, "fitnmeal_save_briefing should succeed");

  const getBriefRes = await rpc("tools/call", {
    name: "fitnmeal_get_briefing",
    arguments: { datasetId: dsId },
  });
  assert.ok(!getBriefRes.isError);
  assert.equal(getBriefRes.structuredContent.ready, true);
  assert.equal(getBriefRes.structuredContent.briefing.views.comprehensive.verdictHeadline, "AI 종합 결론");

  // AI briefing (docs/workbench.html#ai-briefing): glance lines + per-section explain; unknown keys dropped, partial explain rejected.
  const conclusion = { priority: 1, tag: "운동", title: "어깨 주 1회", reason: "5%", action: "레터럴 레이즈 3세트" };
  const explain = (what) => ({ what, why: "중점 부위예요.", next: "주 1회 고정해 보세요." });
  const newBrief = await rpc("tools/call", {
    name: "fitnmeal_save_briefing",
    arguments: {
      datasetId: dsId,
      glance: { headline: "운동은 목표대로, 야식이 체중을 흔들었어요", workout: "어깨가 5%로 가장 적어요" },
      comprehensive: { conclusions: [conclusion], explain: { timeline: explain("체중 +0.7kg") } },
      workout: { conclusions: [conclusion], explain: { balance: explain("어깨 5%"), weeklySplit: explain("옛 키") } },
      diet: { conclusions: [conclusion] },
    },
  });
  assert.ok(!newBrief.isError, newBrief.content?.[0]?.text);
  assert.match(newBrief.content[0].text, /ignored: workout\.weeklySplit/);
  const storedBrief = (await rpc("tools/call", { name: "fitnmeal_get_briefing", arguments: { datasetId: dsId } })).structuredContent.briefing;
  assert.equal(storedBrief.glance.headline, "운동은 목표대로, 야식이 체중을 흔들었어요");
  assert.equal(storedBrief.views.workout.explain.balance.what, "어깨 5%");
  assert.equal(storedBrief.views.workout.explain.weeklySplit, undefined);
  const partial = await rpc("tools/call", {
    name: "fitnmeal_save_briefing",
    arguments: {
      datasetId: dsId,
      comprehensive: { conclusions: [conclusion] },
      workout: { conclusions: [conclusion], explain: { balance: { what: "어깨 5%", why: "중점 부위" } } },
      diet: { conclusions: [conclusion] },
    },
  });
  assert.equal(partial.isError, true, "an explain without `next` is rejected");
  // Restore the legacy briefing the rest of this test expects.
  await rpc("tools/call", {
    name: "fitnmeal_save_briefing",
    arguments: { datasetId: dsId, comprehensive: mockStory("AI 종합 결론"), workout: mockStory("AI 운동 결론"), diet: mockStory("AI 식단 결론") },
  });

  // Lightweight insight-ID polling check before and after save
  const idsBefore = await rpc("tools/call", { name: "fitnmeal_get_insight_ids", arguments: {} });
  assert.ok(!idsBefore.isError);
  assert.deepEqual(idsBefore.structuredContent.insightIds, []);
  assert.equal(idsBefore.structuredContent.latestId, null);

  // Save insight & verify persistence
  const saveRes = await rpc("tools/call", {
    name: "fitnmeal_save_insight",
    arguments: {
      persona: "trainer",
      title: "샘플 트레이닝 진단",
      summary: "상·하체 균형이 안정적입니다.",
      highlights: ["4회 분할 수행", "휴식 준수율 양호"],
      markdown: "## 상세 분석\n테스트 마크다운",
      followUpQuestions: ["측면 어깨 고립 원리가 궁금해요", "하체 피로 회복 주기는?"],
    },
  });
  assert.ok(!saveRes.isError);

  const idsAfter = await rpc("tools/call", { name: "fitnmeal_get_insight_ids", arguments: {} });
  assert.ok(!idsAfter.isError);
  assert.equal(idsAfter.structuredContent.insightIds.length, 1);

  const reopened = await rpc("tools/call", {
    name: "open_fitnmeal_workbench",
    arguments: { tab: "insights" },
  });
  assert.equal(reopened.structuredContent.insights.length, 1);
  assert.equal(idsAfter.structuredContent.latestId, reopened.structuredContent.insights[0].id);
  assert.deepEqual(idsAfter.structuredContent.insightIds, [reopened.structuredContent.insights[0].id]);
  assert.equal(reopened.structuredContent.insights[0].title, "샘플 트레이닝 진단");
  assert.equal(reopened.structuredContent.briefingModel, "pro");
  assert.equal(reopened.structuredContent.briefingEffort, "high");
  assert.equal(reopened.structuredContent.autoAiBriefing, true);
  assert.equal(reopened.structuredContent.sidebar, "rail", "sidebar pref persists across reopen");
  assert.equal(reopened.structuredContent.briefing.views.workout.verdictHeadline, "AI 운동 결론");

  const ctxRes = await rpc("tools/call", {
    name: "fitnmeal_get_active_context",
    arguments: { persona: "trainer" },
  });
  const ctxJson = JSON.parse(ctxRes.content[0].text);
  assert.equal(ctxJson.hasActiveDataset, true);
  assert.equal(ctxJson.hasBriefing, true);
  assert.equal(ctxJson.recentInsights.length, 1);
  assert.deepEqual(ctxJson.profile, {}, "active context exposes the structured profile");

  // ── Profile (6-1): migration, structured save, markdown save, rejection, unknown-key preservation
  const readProfileFile = () => fs.readFile(tmpProfilePath, "utf-8");
  assert.equal(await readProfileFile(), LEGACY_PROFILE, "legacy data-dir profile migrated to the profile path");
  await fs.access(path.join(tmpDataDir, "profile.md.migrated"));
  assert.equal(initialOpen.structuredContent.profileHasFrontmatter, false);
  assert.match(initialOpen.structuredContent.profileMemos.body, /키 180cm/, "old '## 1.' heading maps to body memo");
  assert.match(initialOpen.structuredContent.profileMemos.skin, /손 습진/);

  const saveProfile = (args) => rpc("tools/call", { name: "fitnmeal_save_profile", arguments: args });

  // An English workbench writes English headings and messages; the parser reads either language.
  await rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "en" } });
  const enSave = await saveProfile({ profile: { body: { height_cm: 175 } }, memos: { body: "Lean gain", extra: "Misc" } });
  assert.ok(!enSave.isError, enSave.content?.[0]?.text);
  assert.equal(enSave.content[0].text, "Profile saved.");
  const enFile = await readProfileFile();
  assert.ok(enFile.includes("# Fit&Meal coaching profile") && enFile.includes("## 1. Body · goal") && enFile.includes("## Other notes"));
  assert.equal(enSave.structuredContent.profileMemos.extra, "Misc", "English extra heading reads back as extra");
  const enBad = await saveProfile({ profile: { body: { target_weight_kg: [72, 68] } }, memos: {} });
  assert.ok(enBad.isError && /Invalid profile values/.test(enBad.content[0].text), enBad.content?.[0]?.text);
  await rpc("tools/call", { name: "fitnmeal_set_language", arguments: { language: "auto", uiLocale: "ko-KR" } });

  const structuredRes = await saveProfile({
    profile: {
      body: { height_cm: 180, goal: "lean_gain", target_weight_kg: [68, 71], focus: ["shoulder", "chest"] },
      training: { days_per_week: 4, session_min: [50, 70] },
      condition: { triggers: ["sleep_debt", "stress"] },
      daily_log: { metrics: [{ key: "skin", label: "손피부", scale: "1-5" }, { key: "sleep", scale: "h" }] },
    },
    memos: { body: "균형 잡힌 체형", skin: "손 습진", extra: "기타 내용" },
  });
  assert.ok(!structuredRes.isError, structuredRes.content?.[0]?.text);
  // Saving the profile re-analyzes the active dataset with it (profile hash changed).
  const personalized = structuredRes.structuredContent.analysis;
  assert.notEqual(personalized.profile_hash, "none");
  assert.equal(personalized.profile_applied.used, true);
  assert.equal(personalized.daily_metrics.summary.skin.avg, 2, "daily-log metric parsed after profile save");
  assert.equal(structuredRes.structuredContent.profile.body.height_cm, 180);
  assert.deepEqual(structuredRes.structuredContent.profile.body.target_weight_kg, [68, 71]);
  assert.equal(structuredRes.structuredContent.profileHasFrontmatter, true);
  assert.equal(structuredRes.structuredContent.profileMemos.extra, "기타 내용");
  let file = await readProfileFile();
  assert.match(file, /^---\nschema: 1\n/);
  assert.match(file, /target_weight_kg: \[ 68, 71 \]/, "short lists are written inline");
  assert.match(file, /## 1\. 신체 · 목표\n균형 잡힌 체형/);

  // Round trip is stable (no duplicated "기타 메모" headings, same structured values).
  const again = await saveProfile({ profile: structuredRes.structuredContent.profile, memos: structuredRes.structuredContent.profileMemos });
  assert.ok(!again.isError);
  assert.equal(await readProfileFile(), file, "structured save is idempotent");

  // Markdown mode keeps hand-added keys; invalid values are saved as written but dropped + reported.
  const handEdited = file
    .replace("schema: 1\n", "schema: 1\nnickname: kapi-test\n")
    .replace("height_cm: 180", "height_cm: 180\n  shoe_size: 270")
    .replace("days_per_week: 4", "days_per_week: 9");
  const mdRes = await saveProfile({ profileMarkdown: handEdited });
  assert.ok(!mdRes.isError);
  assert.equal(await readProfileFile(), handEdited, "markdown mode writes exactly what was sent");
  assert.equal(mdRes.structuredContent.profile.training.days_per_week, undefined, "invalid value dropped");
  assert.ok(mdRes.structuredContent.profileIssues.some((m) => m.includes("training.days_per_week")));

  // A structured save afterwards keeps the unknown keys from the hand edit.
  const keepRes = await saveProfile({
    profile: { ...mdRes.structuredContent.profile, training: { days_per_week: 3 } },
    memos: mdRes.structuredContent.profileMemos,
  });
  assert.ok(!keepRes.isError);
  file = await readProfileFile();
  assert.match(file, /nickname: kapi-test/, "unknown top-level key preserved");
  assert.match(file, /shoe_size: 270/, "unknown field inside a known section preserved");
  assert.match(file, /days_per_week: 3/);

  // Broken YAML and invalid structured values are rejected without touching the file.
  const before = await readProfileFile();
  const brokenRes = await saveProfile({ profileMarkdown: "---\nbody: [unclosed\n---\n# x\n" });
  assert.equal(brokenRes.isError, true);
  assert.match(brokenRes.content[0].text, /문법 오류/);
  const invalidRes = await saveProfile({ profile: { training: { days_per_week: 12 } }, memos: {} });
  assert.equal(invalidRes.isError, true);
  assert.ok(invalidRes.structuredContent.issues.some((m) => m.includes("days_per_week")));
  const bothRes = await saveProfile({ profileMarkdown: "# x", memos: {} });
  assert.equal(bothRes.isError, true, "mixing modes is rejected");
  assert.equal(await readProfileFile(), before, "rejected saves leave the file unchanged");

  const profileTab = await rpc("tools/call", { name: "open_fitnmeal_workbench", arguments: { tab: "profile" } });
  assert.equal(profileTab.structuredContent.preferredTab, "profile", "agents can deep-link to the profile screen");

  // Deleting datasets: the active one falls back to the most recent remaining, files are removed,
  // saved insights stay, and deleting the last one leaves no active dataset.
  const firstId = loadRes.structuredContent.activeDataset.id;
  const secondLoad = await rpc("tools/call", {
    name: "fitnmeal_load_csv",
    arguments: { filename: "smoke_second.csv", csvText: sampleCsv },
  });
  assert.ok(!secondLoad.isError);
  const secondId = secondLoad.structuredContent.activeDataset.id;
  assert.equal(secondLoad.structuredContent.datasets.length, 2);
  const datasetFiles = async (id) =>
    (await fs.readdir(path.join(tmpDataDir, "datasets"))).filter((f) => f.startsWith(`${id}.`));
  assert.ok((await datasetFiles(firstId)).length >= 2, "first dataset has stored csv + summary + briefing");

  const delActive = await rpc("tools/call", { name: "fitnmeal_delete_dataset", arguments: { datasetId: secondId } });
  assert.ok(!delActive.isError, delActive.content?.[0]?.text);
  assert.equal(delActive.structuredContent.datasets.length, 1);
  assert.equal(delActive.structuredContent.activeDataset.id, firstId, "active falls back to the remaining dataset");
  assert.deepEqual(await datasetFiles(secondId), [], "deleted dataset files are removed");

  const delLast = await rpc("tools/call", { name: "fitnmeal_delete_dataset", arguments: { datasetId: firstId } });
  assert.ok(!delLast.isError);
  assert.equal(delLast.structuredContent.activeDataset, null);
  assert.equal(delLast.structuredContent.datasets.length, 0);
  assert.equal(delLast.structuredContent.briefing, null);
  assert.deepEqual(await datasetFiles(firstId), [], "briefing and summary are removed too");
  assert.equal(delLast.structuredContent.insights.length, 1, "saved insights are kept");

  const delMissing = await rpc("tools/call", { name: "fitnmeal_delete_dataset", arguments: { datasetId: firstId } });
  assert.equal(delMissing.isError, true, "unknown dataset id is an error");

  // Startup pruned the orphaned files but left unrelated files alone.
  assert.deepEqual(await datasetFiles(ORPHAN_ID), [], "orphaned dataset files are pruned at startup");
  assert.ok((await fs.readdir(path.join(tmpDataDir, "datasets"))).includes("keep-me.txt"), "non-dataset files kept");

  // Past the 15-dataset cap the oldest drops out of the list and its files are deleted.
  const loadedIds = [];
  for (let i = 0; i < 16; i += 1) {
    const res = await rpc("tools/call", {
      name: "fitnmeal_load_csv",
      arguments: { filename: `cap_${i}.csv`, csvText: sampleCsv },
    });
    assert.ok(!res.isError, res.content?.[0]?.text);
    loadedIds.push(res.structuredContent.activeDataset.id);
    if (i === 15) {
      assert.equal(res.structuredContent.datasets.length, 15, "list is capped at 15");
      assert.ok(!res.structuredContent.datasets.some((d) => d.id === loadedIds[0]), "oldest dropped from list");
    }
  }
  assert.deepEqual(await datasetFiles(loadedIds[0]), [], "dropped dataset files are deleted");
  assert.ok((await datasetFiles(loadedIds[1])).length >= 2, "datasets still listed keep their files");

  console.log("MCP smoke test PASSED (all assertions green)");
} finally {
  serverProc.kill();
  await fs.rm(tmpDataDir, { recursive: true, force: true });
}
