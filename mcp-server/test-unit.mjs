// Unit tests for MCP server pure logic, client-server schema parity, manifest sync, and zero-install bundle.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { startMcpServer } from "./test-harness.mjs";

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fitnmeal-server-unit-"));
const entryPath = path.join(tmpDir, "entry.ts");
const outPath = path.join(tmpDir, "bundle.mjs");

const cwd = process.cwd();
const abs = (rel) => JSON.stringify(path.join(cwd, rel));

const entrySource = `
export { compactAnalysisForUi } from ${abs("mcp-server/src/compact.ts")};
export {
  validateProfileStrict,
  parseProfileMarkdown,
  serializeProfile,
  readPaceOverride,
  ProfileSyntaxError,
  setProfileLanguage,
} from ${abs("mcp-server/src/profile.ts")};
export { langOf, effectiveLang, monthLabel, setServerLang } from ${abs("mcp-server/src/locale.ts")};
export { createDraft, validateDraft } from ${abs("mcp-app/src/profileForm.ts")};
export { PROFILE_BOUNDS } from ${abs("shared/profileSchema.ts")};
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

  // 1. compactAnalysisForUi() passthrough, pass-1 stripping, pass-2 45-day slicing, non-mutation
  const small = {
    timeline: [{ date: "2026-11-01" }],
    steps: { count: 1 },
    workout: { all_exercises: { a: 1 }, top_exercises: { a: 1 } },
  };
  assert.equal(m.compactAnalysisForUi(small, 650_000), small, "under-limit returns original reference");

  const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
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

  // 2. Shared profile schema parity: client validateDraft() and server validateProfileStrict() agree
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
  assert.equal(m.validateProfileStrict({ training: { days_per_week: 3.5 } }).issues.length, 1, "non-integer days_per_week rejected");
  assert.equal(m.validateProfileStrict({ training: { split: 8 } }).issues.length, 1, "out-of-range split rejected");

  // 3. Server profile markdown helpers & locale helpers
  m.setServerLang("ko");
  const serialized = m.serializeProfile(
    { body: { height_cm: 180, goal: "lean_gain", target_weight_kg: [68, 71] } },
    { body: "균형 잡힌 체형", extra: "보존 메모" },
  );
  const parsed = m.parseProfileMarkdown(serialized);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.issues.length, 0);
  assert.equal(parsed.profile.body.height_cm, 180);
  assert.deepEqual(parsed.profile.body.target_weight_kg, [68, 71]);
  assert.equal(parsed.memos.extra, "보존 메모");
  assert.equal(m.readPaceOverride(serialized), null);
  const withPace = serialized.replace("height_cm: 180", "height_cm: 180\n  pace_pct_per_week: [ 0.1, 0.25 ]");
  assert.deepEqual(m.readPaceOverride(withPace), [0.1, 0.25]);
  assert.throws(() => m.parseProfileMarkdown("---\nbody: [unclosed\n---\n"), m.ProfileSyntaxError);

  assert.equal(m.langOf("ko_KR.UTF-8"), "ko");
  assert.equal(m.langOf("en-US"), "en");
  assert.equal(m.effectiveLang({ language: "auto", uiLocale: "en-US" }), "en");
  assert.equal(m.effectiveLang({ language: "ko", uiLocale: "en-US" }), "ko");
  m.setServerLang("ko");
  assert.equal(m.monthLabel("2026-11"), "11월");
  m.setServerLang("en");
  assert.equal(m.monthLabel("2026-11"), "Nov");

  // 4. 3-platform manifest & version consistency
  const readJson = async (rel) => JSON.parse(await fs.readFile(path.join(cwd, rel), "utf-8"));
  const pkg = await readJson("package.json");
  const agyManifest = await readJson("plugin.json");
  const claudeManifest = await readJson(".claude-plugin/plugin.json");
  const codexManifest = await readJson(".codex-plugin/plugin.json");
  const serverSrc = await fs.readFile(path.join(cwd, "mcp-server/src/server.ts"), "utf-8");
  const hostBridgeSrc = await fs.readFile(path.join(cwd, "mcp-app/src/hostBridge.ts"), "utf-8");

  assert.equal(agyManifest.version, pkg.version, "plugin.json version matches package.json");
  assert.equal(claudeManifest.version, pkg.version, ".claude-plugin/plugin.json version matches package.json");
  assert.equal(codexManifest.version, pkg.version, ".codex-plugin/plugin.json version matches package.json");
  assert.match(serverSrc, new RegExp(`version:\\s*"${pkg.version.replaceAll(".", "\\.")}"`), "server.ts version matches package.json");
  assert.match(hostBridgeSrc, new RegExp(`version:\\s*"${pkg.version.replaceAll(".", "\\.")}"`), "hostBridge.ts version matches package.json");

  assert.match(agyManifest.description, /월간 회고/, "plugin.json mentions 월간 회고");
  assert.match(agyManifest.description, /약속/, "plugin.json mentions 약속");
  assert.match(claudeManifest.description, /monthly review/i, ".claude-plugin/plugin.json mentions monthly review");
  assert.match(claudeManifest.description, /commitment/i, ".claude-plugin/plugin.json mentions commitments");
  assert.match(codexManifest.description, /monthly review/i, ".codex-plugin/plugin.json mentions monthly review");
  assert.match(codexManifest.description, /commitment/i, ".codex-plugin/plugin.json mentions commitments");

  // 5. Standalone zero-install bundle verification
  const bundleSrc = await fs.readFile(path.join(cwd, "mcp-server/dist/server.mjs"), "utf-8");
  const importSpecifiers = [];
  for (const match of bundleSrc.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(?:[^"';{}]*?|\{[^}]*\})\s+from\s*["']([^"']+)["']/g)) {
    importSpecifiers.push(match[1]);
  }
  for (const match of bundleSrc.matchAll(/(?:^|[;\n])\s*import\s*["']([^"']+)["']/g)) {
    importSpecifiers.push(match[1]);
  }
  assert.ok(importSpecifiers.length > 0, "expected node: imports in bundled server.mjs");
  const nonNodeImports = importSpecifiers.filter((spec) => !spec.startsWith("node:"));
  assert.deepEqual(nonNodeImports, [], `server.mjs must have zero non-node imports (found: ${nonNodeImports.join(", ")})`);

  // Execute a copy of server.mjs from an isolated temp directory with no node_modules anywhere above it.
  const isolatedDir = path.join(tmpDir, "isolated");
  const isolatedData = path.join(tmpDir, "data");
  const isolatedProfile = path.join(isolatedData, "profile.md");
  await fs.mkdir(isolatedDir, { recursive: true });
  await fs.mkdir(isolatedData, { recursive: true });
  const copiedServerPath = path.join(isolatedDir, "server.mjs");
  await fs.copyFile(path.join(cwd, "mcp-server/dist/server.mjs"), copiedServerPath);
  const isolatedServer = await startMcpServer({
    serverEntry: copiedServerPath,
    pluginRoot: cwd,
    dataDir: isolatedData,
    profilePath: isolatedProfile,
    clientName: "bundle-check",
    timeoutMs: 8000,
  });
  try {
    assert.equal(isolatedServer.initRes.serverInfo.name, "fit-n-meal-coach");
    assert.equal(isolatedServer.initRes.serverInfo.version, pkg.version);
  } finally {
    isolatedServer.stop();
  }

  console.log("MCP unit test PASSED (all assertions green)");
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}
