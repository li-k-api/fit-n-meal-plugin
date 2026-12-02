// mcp-server/src/server.ts
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool
} from "@modelcontextprotocol/ext-apps/server";
import { z as z2 } from "zod";

// mcp-server/src/profile.ts
import { isScalar, parseDocument, stringify, visit, YAMLParseError } from "yaml";
import { z } from "zod";
var PROFILE_SCHEMA_VERSION = 1;
var nonEmptyStrings = z.array(z.string().trim().min(1)).max(30);
var range = (min, max) => z.tuple([z.number().min(min).max(max), z.number().min(min).max(max)]).refine(([a, b]) => a <= b, { message: "\uBC94\uC704\uC758 \uC55E \uAC12\uC774 \uB4A4 \uAC12\uBCF4\uB2E4 \uD074 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" });
var SECTION_FIELDS = {
  body: {
    height_cm: z.number().min(100).max(250),
    goal: z.enum(["cut", "maintain", "lean_gain", "bulk"]),
    target_weight_kg: range(30, 250),
    focus: nonEmptyStrings
  },
  training: {
    days_per_week: z.number().int().min(1).max(7),
    session_min: range(5, 300),
    equipment: nonEmptyStrings,
    split: z.number().int().min(1).max(7),
    limits: nonEmptyStrings
  },
  skin: {
    areas: nonEmptyStrings,
    type: z.string().trim().min(1).max(40),
    status: z.enum(["stable", "watch", "flare"])
  },
  condition: {
    triggers: nonEmptyStrings
  },
  diet: {
    restrictions: nonEmptyStrings,
    fixed_meals: nonEmptyStrings,
    improve: nonEmptyStrings
  },
  daily_log: {
    metrics: z.array(
      z.object({
        key: z.string().trim().min(1).max(30),
        label: z.string().trim().min(1).max(30).optional(),
        scale: z.enum(["1-5", "h", "yn"])
      })
    ).max(12)
  }
};
var PROFILE_SECTION_KEYS = Object.keys(SECTION_FIELDS);
var MEMO_SECTIONS = [
  { key: "body", heading: "1. \uC2E0\uCCB4 \xB7 \uBAA9\uD45C" },
  { key: "training", heading: "2. \uC6B4\uB3D9 \uD658\uACBD" },
  { key: "skin", heading: "3. \uD53C\uBD80 \xB7 \uCEE8\uB514\uC158" },
  { key: "diet", heading: "4. \uC2DD\uB2E8" },
  { key: "daily_log", heading: "5. \uC77C\uC77C \uAE30\uB85D \uD615\uC2DD" }
];
var ProfileSyntaxError = class extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
    this.name = "ProfileSyntaxError";
  }
  line;
};
var FRONTMATTER_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
function splitFrontmatter(markdown) {
  const m = FRONTMATTER_RE.exec(markdown);
  if (!m) return { yamlText: null, body: markdown, yamlStartLine: 0 };
  return { yamlText: m[1], body: markdown.slice(m[0].length), yamlStartLine: 2 };
}
function parseYamlDoc(yamlText, lineOffset) {
  const doc = parseDocument(yamlText, { prettyErrors: true });
  const err = doc.errors[0];
  if (err) {
    const line = err instanceof YAMLParseError && err.linePos ? err.linePos[0].line + lineOffset - 1 : null;
    throw new ProfileSyntaxError(
      `\uD504\uB85C\uD544 frontmatter(YAML) \uBB38\uBC95 \uC624\uB958${line ? ` (${line}\uBC88\uC9F8 \uC904)` : ""}: ${err.message.split("\n")[0]}`,
      line
    );
  }
  return doc;
}
function parseMemos(body) {
  const memos = {};
  const extra = [];
  let current = null;
  let buffer = [];
  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) {
      if (current) memos[current] = memos[current] ? `${memos[current]}

${text}` : text;
      else extra.push(text);
    }
    buffer = [];
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^#\s/.test(line)) continue;
    const heading = /^##\s+(\d+)\s*[.)]?/.exec(line);
    if (heading) {
      flush();
      current = MEMO_SECTIONS[Number(heading[1]) - 1]?.key ?? null;
      if (!current) buffer.push(line);
      continue;
    }
    if (/^##\s+기타 메모\s*$/.test(line)) {
      flush();
      current = null;
      continue;
    }
    if (/^##\s/.test(line)) {
      flush();
      current = null;
      buffer.push(line);
      continue;
    }
    buffer.push(line);
  }
  flush();
  if (extra.length) memos.extra = extra.join("\n\n");
  return memos;
}
function extractProfile(raw, issues) {
  const profile = {};
  if (raw === null || raw === void 0) return profile;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    issues.push("frontmatter\uB294 `\uD0A4: \uAC12` \uD615\uD0DC\uC5EC\uC57C \uD569\uB2C8\uB2E4.");
    return profile;
  }
  const root = raw;
  if (root.schema !== void 0 && root.schema !== PROFILE_SCHEMA_VERSION) {
    issues.push(`\uC54C \uC218 \uC5C6\uB294 \uD504\uB85C\uD544 schema \uBC84\uC804(${String(root.schema)})\uC785\uB2C8\uB2E4. \uC77D\uC744 \uC218 \uC788\uB294 \uD544\uB4DC\uB9CC \uC0AC\uC6A9\uD569\uB2C8\uB2E4.`);
  }
  for (const section of PROFILE_SECTION_KEYS) {
    const value = root[section];
    if (value === void 0 || value === null) continue;
    if (typeof value !== "object" || Array.isArray(value)) {
      issues.push(`${section}: \uD558\uC704 \uD56D\uBAA9\uC744 \uAC00\uC9C4 \uAC1D\uCCB4\uC5EC\uC57C \uD569\uB2C8\uB2E4.`);
      continue;
    }
    const fields = SECTION_FIELDS[section];
    const out = {};
    for (const [field, schema] of Object.entries(fields)) {
      const fv = value[field];
      if (fv === void 0 || fv === null) continue;
      const res = schema.safeParse(fv);
      if (res.success) out[field] = res.data;
      else issues.push(`${section}.${field}: ${res.error.issues[0]?.message ?? "\uC62C\uBC14\uB974\uC9C0 \uC54A\uC740 \uAC12"} (\uBB34\uC2DC\uB428)`);
    }
    if (Object.keys(out).length) profile[section] = out;
  }
  return profile;
}
function parseProfileMarkdown(markdown) {
  const { yamlText, body, yamlStartLine } = splitFrontmatter(markdown);
  const issues = [];
  let profile = {};
  if (yamlText !== null) {
    const doc = parseYamlDoc(yamlText, yamlStartLine);
    profile = extractProfile(doc.toJS(), issues);
  }
  return { profile, memos: parseMemos(body), hasFrontmatter: yamlText !== null, issues };
}
function readPaceOverride(markdown) {
  try {
    const { yamlText, yamlStartLine } = splitFrontmatter(markdown);
    if (yamlText === null) return null;
    const js = parseYamlDoc(yamlText, yamlStartLine).toJS();
    const res = range(-3, 3).safeParse(js?.body?.pace_pct_per_week);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}
function validateProfileStrict(input) {
  const issues = [];
  const profile = extractProfile(input, issues);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const key of Object.keys(input)) {
      if (key !== "schema" && !PROFILE_SECTION_KEYS.includes(key)) {
        issues.push(`\uC54C \uC218 \uC5C6\uB294 \uC139\uC158: ${key}`);
      }
    }
  }
  return { profile, issues };
}
function compactFlowLists(doc) {
  visit(doc, {
    Seq(_, node) {
      if (node.items.length <= 8 && node.items.every((item) => isScalar(item))) node.flow = true;
    }
  });
}
function serializeProfile(profile, memos, previousMarkdown) {
  let preserved = {};
  if (previousMarkdown) {
    try {
      const { yamlText: yamlText2, yamlStartLine } = splitFrontmatter(previousMarkdown);
      if (yamlText2 !== null) {
        const js = parseYamlDoc(yamlText2, yamlStartLine).toJS();
        if (js && typeof js === "object" && !Array.isArray(js)) preserved = js;
      }
    } catch {
    }
  }
  const out = { schema: PROFILE_SCHEMA_VERSION };
  for (const section of PROFILE_SECTION_KEYS) {
    const known = Object.keys(SECTION_FIELDS[section]);
    const prev = preserved[section];
    const unknownFields = prev && typeof prev === "object" && !Array.isArray(prev) ? Object.fromEntries(Object.entries(prev).filter(([k]) => !known.includes(k))) : {};
    const merged = { ...unknownFields, ...profile[section] ?? {} };
    if (Object.keys(merged).length) out[section] = merged;
  }
  for (const [key, value] of Object.entries(preserved)) {
    if (key !== "schema" && !PROFILE_SECTION_KEYS.includes(key)) out[key] = value;
  }
  const doc = parseDocument(stringify(out));
  compactFlowLists(doc);
  const yamlText = doc.toString({ lineWidth: 0 }).trimEnd();
  const bodyParts = ["# Fit&Meal \uAC1C\uC778 \uCF54\uCE6D \uD504\uB85C\uD544"];
  for (const { key, heading } of MEMO_SECTIONS) {
    bodyParts.push(`## ${heading}
${memos[key]?.trim() ?? ""}`.trimEnd());
  }
  if (memos.extra?.trim()) bodyParts.push(`## \uAE30\uD0C0 \uBA54\uBAA8
${memos.extra.trim()}`);
  return `---
${yamlText}
---

${bodyParts.join("\n\n")}
`;
}

// mcp-server/src/server.ts
var execFileAsync = promisify(execFile);
var pythonCommand = null;
function resolvePython() {
  pythonCommand ??= (async () => {
    const override = process.env.FITNMEAL_PYTHON?.trim();
    const candidates = override ? [{ cmd: override, prefix: [] }] : process.platform === "win32" ? [{ cmd: "py", prefix: ["-3"] }, { cmd: "python", prefix: [] }, { cmd: "python3", prefix: [] }] : [{ cmd: "python3", prefix: [] }, { cmd: "python", prefix: [] }];
    for (const c of candidates) {
      try {
        await execFileAsync(c.cmd, [...c.prefix, "-c", "import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)"], {
          timeout: 1e4,
          windowsHide: true
        });
        return c;
      } catch {
      }
    }
    pythonCommand = null;
    const tried = candidates.map((c) => [c.cmd, ...c.prefix].join(" ")).join(", ");
    throw new Error(`Python 3\uB97C \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4 (\uC2DC\uB3C4\uD55C \uBA85\uB839: ${tried}). Python 3\uB97C \uC124\uCE58\uD558\uAC70\uB098 FITNMEAL_PYTHON\uC5D0 \uACBD\uB85C\uB97C \uC9C0\uC815\uD574 \uC8FC\uC138\uC694.`);
  })();
  return pythonCommand;
}
var APP_URI = "ui://fitnmeal/workbench.html";
var SECTION_MARKER_RE = /^\[(운동|식단|체중|일일피드백|일일활동|걸음수|수면|활동)\]\s*$/m;
var StoryTakeawaySchema = z2.object({
  tone: z2.enum(["positive", "attention", "neutral"]),
  badge: z2.string(),
  headline: z2.string(),
  detail: z2.string().optional()
});
var ActionConclusionSchema = z2.object({
  priority: z2.number().int().min(1).max(3),
  tag: z2.string(),
  title: z2.string(),
  reason: z2.string(),
  action: z2.string()
});
var CommitmentTargetSchema = z2.object({
  op: z2.enum(["<=", ">=", "<", ">", "between"]),
  value: z2.union([z2.number(), z2.tuple([z2.number(), z2.number()])]).describe("\uC22B\uC790, between\uC774\uBA74 [\uC791\uC740 \uAC12, \uD070 \uAC12]")
});
var CommitmentInputSchema = z2.object({
  title: z2.string().min(1).describe("\uC0AC\uB78C\uC774 \uC77D\uB294 \uC57D\uC18D (\uC608: \uC8FC\uB9D0 \uC57C\uC2DD \uC8FC 1\uD68C \uC774\uD558\uB85C)"),
  why: z2.string().optional().describe("\uADFC\uAC70 \uD55C \uC904, \uC218\uCE58 \uD3EC\uD568 (\uC608: 11\uC6D4 \uC57C\uC2DD \uB2E4\uC74C \uB0A0 \uCCB4\uC911 \uD3C9\uADE0 +0.4kg)"),
  metric: z2.string().describe("fitnmeal_get_active_context\uC758 metricCatalog \uC9C0\uD45C ID (\uC608: meal.late_night_per_week, workout.exercise_1rm:\uBA38\uC2E0 \uC204\uB354 \uD504\uB808\uC2A4)"),
  target: CommitmentTargetSchema,
  kind: z2.enum(["habit", "experiment"]).optional(),
  carriedFrom: z2.string().optional().describe("\uC774\uC5B4\uAC00\uB294 \uC9C0\uB09C \uC57D\uC18D\uC758 id")
});
var SectionExplainSchema = z2.object({
  what: z2.string().min(1).describe("\uBB34\uC5C7\uC744 \uBD24\uB098: \uADFC\uAC70 \uC22B\uC790\uC640 \uD45C\uBCF8(\uC77C\uC218), 2\uBB38\uC7A5 \uC774\uB0B4"),
  why: z2.string().min(1).describe("\uC65C \uC911\uC694\uD55C\uAC00: \uD504\uB85C\uD544 \uBAA9\uD45C\uB098 \uAE30\uC900\uACFC \uBE44\uAD50\uD55C \uC758\uBBF8, 2\uBB38\uC7A5 \uC774\uB0B4"),
  next: z2.string().min(1).describe("\uB2E4\uC74C\uC5D0 \uD560 \uAC83: \uB2E4\uC74C \uB2EC \uD589\uB3D9 \uD558\uB098, 2\uBB38\uC7A5 \uC774\uB0B4")
});
var EXPLAIN_KEYS = {
  workout: ["frequency", "balance", "growth", "fatigue"],
  diet: ["nutrients", "meals", "rhythm", "patterns"],
  comprehensive: ["timeline", "weightImpact", "condition"]
};
var viewStorySchema = (keys) => z2.object({
  conclusions: z2.array(ActionConclusionSchema).min(1).max(3),
  explain: z2.record(z2.string(), SectionExplainSchema).optional().describe(`\uC139\uC158\uBCC4 \uD574\uC124. \uD0A4: ${keys.join(", ")}`),
  // Pre-redesign fields: accepted so older agents keep working, no longer shown.
  verdictTone: z2.enum(["positive", "attention", "neutral"]).optional(),
  verdictHeadline: z2.string().optional(),
  verdictSubline: z2.string().optional(),
  pillars: z2.object({ strength: z2.string(), bottleneck: z2.string(), nextFocus: z2.string() }).optional(),
  takeaways: z2.record(z2.string(), StoryTakeawaySchema).optional()
});
var GlanceSchema = z2.object({
  headline: z2.string().min(1).max(80).describe("\uC774\uBC88 \uB2EC \uD55C \uC904 \uACB0\uB860, 40\uC790 \uC548\uD30E"),
  weight: z2.string().max(80).optional().describe("\uCCB4\uC911 \uCE74\uB4DC \uD55C \uC904, 40\uC790 \uC548\uD30E"),
  workout: z2.string().max(80).optional().describe("\uC6B4\uB3D9 \uCE74\uB4DC \uD55C \uC904, 40\uC790 \uC548\uD30E"),
  diet: z2.string().max(80).optional().describe("\uC2DD\uB2E8 \uCE74\uB4DC \uD55C \uC904, 40\uC790 \uC548\uD30E")
});
var MAX_DATASETS = 15;
var DATASET_FILE_RE = /^([0-9a-z]+-[0-9a-f]{6})\.(csv|summary\.json|briefing\.json)$/;
function parseCliArgs(argv) {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const inferredRoot = path.resolve(selfDir, "../..");
  let pluginRoot = process.env.PLUGIN_ROOT || inferredRoot;
  let dataDir = process.env.PLUGIN_DATA || path.join(pluginRoot, ".fitnmeal-data");
  let profilePath = process.env.FITNMEAL_PROFILE_PATH || null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plugin-root" && argv[i + 1]) {
      pluginRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--plugin-root=")) {
      pluginRoot = arg.slice("--plugin-root=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--profile-path" && argv[i + 1]) {
      profilePath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--profile-path=")) {
      profilePath = arg.slice("--profile-path=".length);
    }
  }
  const resolvedRoot = existsSync(pluginRoot) ? realpathSync(pluginRoot) : path.resolve(pluginRoot);
  return {
    pluginRoot: resolvedRoot,
    dataDir: path.resolve(dataDir),
    profilePath: profilePath ? path.resolve(profilePath) : null
  };
}
var ProfileValidationError = class extends Error {
  constructor(issues) {
    super(`\uD504\uB85C\uD544 \uAC12\uC774 \uC62C\uBC14\uB974\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4: ${issues.join(" / ")}`);
    this.issues = issues;
    this.name = "ProfileValidationError";
  }
  issues;
};
var WorkbenchStore = class {
  pluginRoot;
  dataDir;
  datasetsDir;
  /** Monthly snapshots + commitments (scripts/monthly_review.py). Survives dataset deletion and the 15 cap. */
  historyDir;
  statePath;
  /** Single source of truth: `<plugin root>/user-profile.md` (gitignored), the file skills and README use. */
  profilePath;
  /** Pre-6-1 location; migrated once by ensureInitialized(). */
  legacyProfilePath;
  constructor(pluginRoot, dataDir, profilePath = null) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.datasetsDir = path.join(dataDir, "datasets");
    this.historyDir = path.join(dataDir, "history");
    this.statePath = path.join(dataDir, "state.json");
    this.profilePath = profilePath ?? path.join(pluginRoot, "user-profile.md");
    this.legacyProfilePath = path.join(dataDir, "profile.md");
  }
  async ensureInitialized() {
    await fs.mkdir(this.datasetsDir, { recursive: true });
    if (!existsSync(this.statePath)) {
      const initial = {
        activeDatasetId: null,
        datasets: [],
        insights: [],
        theme: "system",
        autoAiBriefing: true,
        briefingModel: "flash",
        briefingEffort: "medium",
        sidebar: "expanded",
        overviewMode: "glance",
        detailTab: "workout"
      };
      await fs.writeFile(this.statePath, JSON.stringify(initial, null, 2), "utf-8");
    }
    await this.migrateLegacyProfile();
    if (!existsSync(this.profilePath)) {
      const exampleProfile = path.join(this.pluginRoot, "templates", "user-profile.example.md");
      let seedText = "# Fit&Meal \uAC1C\uC778 \uCF54\uCE6D \uD504\uB85C\uD544\n\n- \uD0A4/\uCCB4\uC911:\n- \uBAA9\uD45C \uCCB4\uD615:\n- \uC8FC\uB2F9 \uC6B4\uB3D9:\n- \uAC74\uAC15/\uD53C\uBD80 \uBA54\uBAA8:\n";
      if (existsSync(exampleProfile)) {
        seedText = await fs.readFile(exampleProfile, "utf-8");
      }
      await this.writeFileAtomic(this.profilePath, seedText);
    }
  }
  async readState() {
    await this.ensureInitialized();
    const raw = await fs.readFile(this.statePath, "utf-8");
    const parsed = JSON.parse(raw);
    const legacyAuto = typeof parsed.autoAiBriefing === "boolean" ? parsed.autoAiBriefing : true;
    const briefingModel = parsed.briefingModel === "off" || parsed.briefingModel === "flash" || parsed.briefingModel === "pro" ? parsed.briefingModel : legacyAuto ? "flash" : "off";
    const briefingEffort = parsed.briefingEffort === "low" || parsed.briefingEffort === "medium" || parsed.briefingEffort === "high" ? parsed.briefingEffort : "medium";
    return {
      activeDatasetId: parsed.activeDatasetId ?? null,
      datasets: Array.isArray(parsed.datasets) ? parsed.datasets : [],
      insights: Array.isArray(parsed.insights) ? parsed.insights : [],
      theme: parsed.theme === "light" || parsed.theme === "dark" ? parsed.theme : "system",
      autoAiBriefing: briefingModel !== "off",
      briefingModel,
      briefingEffort,
      // Older state files have no `sidebar`; anything unexpected falls back to the expanded default.
      sidebar: parsed.sidebar === "rail" ? "rail" : "expanded",
      overviewMode: parsed.overviewMode === "detail" ? "detail" : "glance",
      detailTab: parsed.detailTab === "diet" || parsed.detailTab === "comprehensive" ? parsed.detailTab : "workout"
    };
  }
  async writeState(state) {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(this.statePath, JSON.stringify(state, null, 2), "utf-8");
  }
  /**
   * Before 6-1 the workbench edited `<data dir>/profile.md` (seeded once from user-profile.md) while
   * skills read `user-profile.md`, so edits never reached them. Fold the legacy copy into the root
   * file once: the newer one wins, the loser is backed up in the data dir, and the legacy file is
   * renamed so this never runs again.
   */
  async migrateLegacyProfile() {
    if (!existsSync(this.legacyProfilePath)) return;
    const legacy = await fs.readFile(this.legacyProfilePath, "utf-8");
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    if (!existsSync(this.profilePath)) {
      await this.writeFileAtomic(this.profilePath, legacy);
    } else {
      const current = await fs.readFile(this.profilePath, "utf-8");
      if (current.trim() !== legacy.trim()) {
        const [legacyStat, currentStat] = await Promise.all([fs.stat(this.legacyProfilePath), fs.stat(this.profilePath)]);
        if (legacyStat.mtimeMs > currentStat.mtimeMs) {
          await fs.writeFile(path.join(this.dataDir, `user-profile.backup-${stamp}.md`), current, "utf-8");
          await this.writeFileAtomic(this.profilePath, legacy);
        } else {
          await fs.writeFile(path.join(this.dataDir, `profile.legacy-${stamp}.md`), legacy, "utf-8");
        }
      }
    }
    await fs.rename(this.legacyProfilePath, `${this.legacyProfilePath}.migrated`);
  }
  async writeFileAtomic(filePath, text) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, text, "utf-8");
    await fs.rename(tmp, filePath);
  }
  async readProfile() {
    await this.ensureInitialized();
    return fs.readFile(this.profilePath, "utf-8");
  }
  /** Structured view for the UI and analysis. A broken file yields an empty profile plus an issue. */
  async readProfileParsed() {
    const markdown = await this.readProfile();
    try {
      return { markdown, ...parseProfileMarkdown(markdown) };
    } catch (err) {
      const msg = err instanceof ProfileSyntaxError ? err.message : String(err);
      return { markdown, profile: {}, memos: {}, hasFrontmatter: true, issues: [msg] };
    }
  }
  /** Raw markdown save (markdown mode). Broken YAML is rejected and the existing file is kept. */
  async writeProfile(markdown) {
    await this.ensureInitialized();
    const parsed = parseProfileMarkdown(markdown);
    await this.writeFileAtomic(this.profilePath, markdown);
    return parsed.issues;
  }
  /** Structured save (form mode). Invalid fields reject the save; unknown keys in the file survive. */
  async writeProfileStructured(profile, memos) {
    await this.ensureInitialized();
    const { profile: valid, issues } = validateProfileStrict(profile);
    if (issues.length) throw new ProfileValidationError(issues);
    const previous = await fs.readFile(this.profilePath, "utf-8").catch(() => "");
    await this.writeFileAtomic(this.profilePath, serializeProfile(valid, memos, previous));
  }
  /**
   * The profile fields the Python analyzer uses (keywords, daily-log metrics), plus a hash of them.
   * Cached summaries carry the hash; a mismatch (profile edited since) triggers a re-analysis.
   */
  async analysisProfile() {
    const { profile } = await this.readProfileParsed();
    const subset = {};
    for (const key of ["skin", "condition", "daily_log"]) {
      if (profile[key]) subset[key] = profile[key];
    }
    if (Object.keys(subset).length === 0) return { subset: null, hash: "none" };
    const hash = crypto.createHash("sha256").update(stableStringify(subset)).digest("hex").slice(0, 12);
    return { subset, hash };
  }
  /** Profile fields only the monthly review uses (goal pace, focus, suggestions). Passed separately from
   *  analysisProfile() so editing them neither changes the analysis nor triggers a re-analysis. */
  async reviewProfile() {
    const { profile, markdown } = await this.readProfileParsed();
    const subset = {};
    for (const key of ["body", "training", "diet"]) {
      if (profile[key]) subset[key] = profile[key];
    }
    const pace = readPaceOverride(markdown);
    if (pace) subset.body = { ...subset.body ?? {}, pace_pct_per_week: pace };
    return Object.keys(subset).length ? subset : null;
  }
  /**
   * Runs scripts/analyze_csv.py. JSON arguments go through temp files in the data dir. A non-zero exit
   * that still printed JSON (validation errors) resolves with that code; anything else rejects.
   */
  async runScript(args, jsonArgs = []) {
    const scriptPath = path.join(this.pluginRoot, "scripts", "analyze_csv.py");
    const full = [scriptPath, ...args];
    const temps = [];
    try {
      for (const [flag, value, at] of jsonArgs) {
        if (value == null) continue;
        await fs.mkdir(this.dataDir, { recursive: true });
        const tmp = path.join(this.dataDir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
        await fs.writeFile(tmp, JSON.stringify(value), "utf-8");
        temps.push(tmp);
        full.push(flag, at ? `@${tmp}` : tmp);
      }
      try {
        const py = await resolvePython();
        const { stdout } = await execFileAsync(py.cmd, [...py.prefix, ...full], {
          maxBuffer: 10 * 1024 * 1024,
          windowsHide: true,
          // Windows pipes otherwise default to the ANSI code page (cp949), which garbles Korean JSON
          env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" }
        });
        return { code: 0, json: JSON.parse(stdout) };
      } catch (err) {
        const e = err;
        if (typeof e.code === "number" && typeof e.stdout === "string" && e.stdout.trim()) {
          try {
            return { code: e.code, json: JSON.parse(e.stdout) };
          } catch {
          }
        }
        throw err;
      }
    } finally {
      await Promise.all(temps.map((t) => fs.rm(t, { force: true })));
    }
  }
  /** `history`: also save the month's snapshot to history/ and grade its commitments (result in
   *  `monthly_review`); `force` replaces a stored snapshot that covers more days. */
  async runAnalyzer(csvPath, history) {
    const { subset, hash } = await this.analysisProfile();
    const args = [csvPath, "--format", "json"];
    const jsonArgs = [["--profile-json", subset]];
    if (history) {
      args.push("--history-dir", this.historyDir);
      if (history.force) args.push("--force-history-write");
      jsonArgs.push(["--review-profile-json", await this.reviewProfile()]);
    }
    const { code, json } = await this.runScript(args, jsonArgs);
    if (code !== 0) throw new Error(`\uBD84\uC11D\uAE30\uAC00 \uC2E4\uD328\uD588\uC2B5\uB2C8\uB2E4 (exit ${code}).`);
    json.profile_hash = hash;
    return json;
  }
  async patchDatasetMeta(datasetId, patch) {
    const state = await this.readState();
    const meta = state.datasets.find((d) => d.id === datasetId);
    if (!meta) return;
    Object.assign(meta, patch);
    await this.writeState(state);
  }
  /** The `monthly_review` of a dataset's month, from history files (no CSV re-analysis, nothing written). */
  async readReview(meta) {
    if (!meta?.month) return null;
    try {
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--review-month", meta.month],
        [["--review-profile-json", await this.reviewProfile()]]
      );
      return json.monthly_review ?? null;
    } catch (err) {
      console.error("[fitnmeal] \uC6D4\uAC04 \uD68C\uACE0 \uACC4\uC0B0 \uC2E4\uD328:", err);
      return null;
    }
  }
  /** Re-runs a dataset's CSV with history writing (optionally forced) and records the outcome on its meta. */
  async writeDatasetHistory(datasetId, force) {
    const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
    if (!existsSync(csvPath)) throw new Error("\uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uC800\uC7A5\uB41C CSV \uC0AC\uBCF8\uC774 \uC5C6\uC2B5\uB2C8\uB2E4. CSV\uB97C \uB2E4\uC2DC \uBD88\uB7EC\uC640 \uC8FC\uC138\uC694.");
    const review = takeReview(await this.runAnalyzer(csvPath, { force }));
    await this.patchDatasetMeta(datasetId, reviewMeta(review));
    return review;
  }
  /** Datasets loaded before the review loop have no `month`: save their snapshots once, oldest first,
   *  so past months show up in trends. A shorter CSV never replaces a longer stored month. */
  async backfillHistory() {
    const state = await this.readState();
    const pending = state.datasets.filter((d) => d.month === void 0).reverse();
    for (const meta of pending) {
      try {
        await this.writeDatasetHistory(meta.id, false);
      } catch (err) {
        console.error(`[fitnmeal] ${meta.filename} \uC6D4\uAC04 \uAE30\uB85D \uC800\uC7A5 \uC2E4\uD328:`, err);
        await this.patchDatasetMeta(meta.id, { month: null, historyWrite: "failed" });
      }
    }
    return pending.length;
  }
  /** Saves commitments from an insight as `proposed`; the user accepts them in the workbench. */
  async proposeCommitments(items, sourceMonth) {
    const { json } = await this.runScript(
      ["--history-dir", this.historyDir, "--commit-status", "proposed", "--commit-month", sourceMonth],
      [["--commit", items, true]]
    );
    return {
      added: Array.isArray(json.added) ? json.added : [],
      errors: Array.isArray(json.errors) ? json.errors : []
    };
  }
  /** "약속으로 담기" on a coach pick: Python picks the default target and title (monthly_review.default_target). */
  async adoptSuggestion(metric, sourceMonth, reason) {
    const args = ["--history-dir", this.historyDir, "--adopt", metric, "--commit-month", sourceMonth];
    if (reason) args.push("--adopt-reason", reason);
    const { json } = await this.runScript(args, [["--review-profile-json", await this.reviewProfile()]]);
    return {
      added: Array.isArray(json.added) ? json.added : [],
      errors: Array.isArray(json.errors) ? json.errors : []
    };
  }
  async updateCommitment(update) {
    const { code, json } = await this.runScript(["--history-dir", this.historyDir], [["--update-commitment", update, true]]);
    if (code !== 0) throw new Error(typeof json.error === "string" ? json.error : "\uC57D\uC18D\uC744 \uBC14\uAFB8\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.");
    return json.updated;
  }
  async historyReport(months, metrics) {
    const args = ["--history-dir", this.historyDir, "--history-report"];
    if (months) args.push("--months", String(months));
    if (metrics?.length) args.push("--metrics", metrics.join(","));
    return (await this.runScript(args)).json;
  }
  metricCatalogCache = null;
  async metricCatalog() {
    if (!this.metricCatalogCache) {
      try {
        this.metricCatalogCache = (await this.runScript(["--list-metrics"])).json;
      } catch (err) {
        console.error("[fitnmeal] \uC9C0\uD45C \uBAA9\uB85D\uC744 \uC77D\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4:", err);
        return null;
      }
    }
    return this.metricCatalogCache;
  }
  /** "기록 초기화": moves history/ aside (never deletes it) so the loop starts fresh. */
  async resetHistory() {
    if (!existsSync(this.historyDir)) return null;
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const backup = `${this.historyDir}.reset-${stamp}`;
    await fs.rename(this.historyDir, backup);
    return backup;
  }
  async loadCsvText(filename, csvText) {
    await this.ensureInitialized();
    const normalized = csvText.replace(/^\uFEFF/, "");
    if (!SECTION_MARKER_RE.test(normalized)) {
      throw new Error(
        "\uC720\uD6A8\uD55C Fit&Meal CSV \uD615\uC2DD\uC774 \uC544\uB2D9\uB2C8\uB2E4. [\uC6B4\uB3D9], [\uC2DD\uB2E8], [\uCCB4\uC911], [\uC77C\uC77C\uD53C\uB4DC\uBC31] \uC139\uC158 \uD5E4\uB354 \uC911 \uD558\uB098 \uC774\uC0C1\uC774 \uD3EC\uD568\uB418\uC5B4\uC57C \uD569\uB2C8\uB2E4."
      );
    }
    const safeBase = path.basename(filename || "dataset.csv").replace(/[^\w.\-가-힣]/g, "_");
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const csvPath = path.join(this.datasetsDir, `${id}.csv`);
    const summaryPath = path.join(this.datasetsDir, `${id}.summary.json`);
    await fs.writeFile(csvPath, normalized, "utf-8");
    let analysis;
    try {
      analysis = await this.runAnalyzer(csvPath, {});
    } catch (err) {
      await fs.rm(csvPath, { force: true });
      throw err;
    }
    const review = takeReview(analysis);
    analysis.source_file = safeBase;
    await fs.writeFile(summaryPath, JSON.stringify(analysis, null, 2), "utf-8");
    const metadata = analysis.metadata ?? {};
    const workout = analysis.workout ?? {};
    const mealOverall = analysis.meal?.overall ?? {};
    const weight = analysis.weight ?? {};
    const meta = {
      id,
      filename: safeBase,
      period: metadata.period || "\uAE30\uAC04 \uBBF8\uAE30\uC7AC",
      loadedAt: (/* @__PURE__ */ new Date()).toISOString(),
      workoutSessions: Number(workout.total_clean_sessions ?? 0),
      mealCount: Number(mealOverall.meal_count ?? 0),
      weightCount: Number(weight.count ?? 0),
      ...reviewMeta(review)
    };
    const state = await this.readState();
    const all = [meta, ...state.datasets];
    state.datasets = all.slice(0, MAX_DATASETS);
    state.activeDatasetId = meta.id;
    state.overviewMode = "glance";
    await this.writeState(state);
    await Promise.all(all.slice(MAX_DATASETS).map((d) => this.removeDatasetFiles(d.id)));
    return { meta, analysis, review };
  }
  /** Removes a dataset from the list and deletes its stored CSV copy, summary and briefing.
   *  When it was the active one, the most recent remaining dataset becomes active. */
  async deleteDataset(datasetId) {
    const state = await this.readState();
    if (!state.datasets.some((d) => d.id === datasetId)) return false;
    state.datasets = state.datasets.filter((d) => d.id !== datasetId);
    if (state.activeDatasetId === datasetId) {
      state.activeDatasetId = state.datasets[0]?.id ?? null;
    }
    await this.writeState(state);
    await this.removeDatasetFiles(datasetId);
    return true;
  }
  async removeDatasetFiles(datasetId) {
    await Promise.all(
      ["csv", "summary.json", "briefing.json"].map(
        (ext) => fs.rm(path.join(this.datasetsDir, `${datasetId}.${ext}`), { force: true })
      )
    );
  }
  /** Deletes stored files of datasets no longer in the list (left behind by versions that dropped
   *  datasets past the cap without cleaning up). Run once at startup, before any CSV load is in flight. */
  async pruneOrphanDatasetFiles() {
    const state = await this.readState();
    const known = new Set(state.datasets.map((d) => d.id));
    const entries = await fs.readdir(this.datasetsDir);
    const orphans = entries.filter((name) => {
      const m = DATASET_FILE_RE.exec(name);
      return m !== null && !known.has(m[1]);
    });
    await Promise.all(orphans.map((name) => fs.rm(path.join(this.datasetsDir, name), { force: true })));
    return orphans.length;
  }
  async readAnalysis(datasetId) {
    if (!datasetId) return null;
    const summaryPath = path.join(this.datasetsDir, `${datasetId}.summary.json`);
    if (!existsSync(summaryPath)) return null;
    const raw = await fs.readFile(summaryPath, "utf-8");
    const parsed = JSON.parse(raw);
    const { hash } = await this.analysisProfile();
    if (Number(parsed.schema_version ?? 1) < 4 || (parsed.profile_hash ?? "none") !== hash) {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (existsSync(csvPath)) {
        try {
          const upgraded = await this.runAnalyzer(csvPath);
          if (typeof parsed.source_file === "string" && parsed.source_file) {
            upgraded.source_file = parsed.source_file;
          }
          await fs.writeFile(summaryPath, JSON.stringify(upgraded, null, 2), "utf-8");
          return upgraded;
        } catch {
          return parsed;
        }
      }
    }
    return parsed;
  }
  async readBriefing(datasetId) {
    if (!datasetId) return null;
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    if (!existsSync(briefingPath)) return null;
    try {
      const raw = await fs.readFile(briefingPath, "utf-8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  async writeBriefing(datasetId, views, glance) {
    await this.ensureInitialized();
    const briefing = {
      datasetId,
      generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      ...glance ? { glance } : {},
      views
    };
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    await fs.writeFile(briefingPath, JSON.stringify(briefing, null, 2), "utf-8");
    return briefing;
  }
  async findPresets() {
    let localCsvName = null;
    try {
      const entries = await fs.readdir(this.pluginRoot);
      const csvs = entries.filter((f) => /^fitnmeal_.*\.csv$/i.test(f)).sort().reverse();
      if (csvs.length > 0) localCsvName = csvs[0];
    } catch {
      localCsvName = null;
    }
    return { localCsvName };
  }
  async buildUiPayload(preferredTab) {
    const state = await this.readState();
    const profileInfo = await this.readProfileParsed();
    const profileMarkdown = profileInfo.markdown;
    const presets = await this.findPresets();
    let activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
    if (!activeMeta && state.datasets.length > 0) {
      activeMeta = state.datasets[0];
      state.activeDatasetId = activeMeta.id;
      await this.writeState(state);
    }
    const analysis = activeMeta ? await this.readAnalysis(activeMeta.id) : null;
    const compactAnalysis = analysis ? compactAnalysisForUi(analysis) : null;
    const briefing = activeMeta ? await this.readBriefing(activeMeta.id) : null;
    const review = await this.readReview(activeMeta);
    return {
      activeDataset: activeMeta,
      datasets: state.datasets,
      analysis: compactAnalysis,
      briefing,
      review,
      autoAiBriefing: state.briefingModel !== "off",
      briefingModel: state.briefingModel,
      briefingEffort: state.briefingEffort,
      profileMarkdown,
      profile: profileInfo.profile,
      profileMemos: profileInfo.memos,
      profileHasFrontmatter: profileInfo.hasFrontmatter,
      profileIssues: profileInfo.issues,
      insights: state.insights,
      theme: state.theme,
      sidebar: state.sidebar,
      overviewMode: state.overviewMode,
      detailTab: state.detailTab,
      presets,
      preferredTab: preferredTab ?? null
    };
  }
};
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== void 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function takeReview(analysis) {
  const review = analysis.monthly_review;
  delete analysis.monthly_review;
  return review && typeof review === "object" ? review : null;
}
function reviewMeta(review) {
  const month = review && !review.error && typeof review.month === "string" ? review.month : null;
  const write = review?.history_write;
  const historyWrite = write === "written" || write === "skipped_shorter" || write === "failed" || write === "disabled" ? write : "skipped";
  return { month, historyWrite };
}
var MONTH_LABEL_RE = /^(\d{4})-(\d{2})$/;
function monthLabel(month) {
  const m = typeof month === "string" ? MONTH_LABEL_RE.exec(month) : null;
  return m ? `${Number(m[2])}\uC6D4` : String(month ?? "");
}
function reviewLine(review) {
  if (!review || review.error) return "";
  const c = review.commitments ?? {};
  const parts = [];
  if (c.graded?.length) {
    const s = c.summary ?? {};
    const scope = review.complete ? "\uCC44\uC810" : `\uC911\uAC04 \uC810\uAC80(${String(review.through ?? "")}\uAE4C\uC9C0)`;
    parts.push(
      `${monthLabel(review.month)} \uC57D\uC18D ${scope}: \uB2EC\uC131 ${s.achieved ?? 0} \xB7 \uBD80\uBD84 ${s.partial ?? 0} \xB7 \uBBF8\uB2EC ${s.missed ?? 0} \xB7 \uB370\uC774\uD130 \uBD80\uC871 ${s.insufficient_data ?? 0}`
    );
  } else if (review.is_first_month) {
    parts.push(`${monthLabel(review.month)}\uC774 \uCCAB \uAE30\uB85D\uC774\uB77C \uAE30\uC900\uC120\uC73C\uB85C \uC800\uC7A5\uB410\uC2B5\uB2C8\uB2E4.`);
  }
  if (c.upcoming?.length) parts.push(`\uB2E4\uC74C \uB2EC \uC9C4\uD589 \uC911 \uC57D\uC18D ${c.upcoming.length}\uAC1C`);
  return parts.join(" / ");
}
function compactAnalysisForUi(analysis) {
  const serialized = JSON.stringify(analysis);
  if (Buffer.byteLength(serialized, "utf-8") < 65e4) {
    return analysis;
  }
  const cloned = { ...analysis };
  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...cloned.workout };
    delete wo.all_exercises;
    cloned.workout = wo;
  }
  if (cloned.meal && typeof cloned.meal === "object") {
    const ml = { ...cloned.meal };
    if (Array.isArray(ml.meal_events)) {
      ml.meal_events = ml.meal_events.map((ev) => ({
        ...ev,
        food: typeof ev.food === "string" && ev.food.length > 60 ? `${ev.food.slice(0, 57)}...` : ev.food
      }));
    }
    cloned.meal = ml;
  }
  if (Buffer.byteLength(JSON.stringify(cloned), "utf-8") < 65e4) {
    return cloned;
  }
  if (Array.isArray(cloned.timeline) && cloned.timeline.length > 45) {
    cloned.timeline = cloned.timeline.slice(-45);
    const keepDates = new Set(
      cloned.timeline.map((t) => t.date).filter((d) => typeof d === "string")
    );
    if (cloned.meal && typeof cloned.meal === "object") {
      const ml = cloned.meal;
      if (Array.isArray(ml.meal_events)) {
        ml.meal_events = ml.meal_events.filter(
          (ev) => typeof ev.date === "string" && keepDates.has(ev.date)
        );
      }
    }
  }
  return cloned;
}
async function readAppHtml(pluginRoot) {
  const overridePath = process.env.FITNMEAL_APP_HTML;
  const target = overridePath ? path.resolve(overridePath) : path.join(pluginRoot, "mcp-app", "dist", "index.html");
  return fs.readFile(target, "utf-8");
}
function makeTextSummary(payload) {
  const active = payload.activeDataset;
  const insights = payload.insights ?? [];
  if (!active) {
    return "Fit&Meal Workbench\uAC00 \uC5F4\uB838\uC2B5\uB2C8\uB2E4. \uD604\uC7AC \uBD88\uB7EC\uC628 CSV\uAC00 \uC5C6\uC73C\uBBC0\uB85C \uC0AC\uC774\uB4DC \uD328\uB110\uC5D0\uC11C \uB85C\uCEEC CSV\uB97C \uB4DC\uB798\uADF8\uC564\uB4DC\uB86D\uD558\uAC70\uB098 \uC0D8\uD50C \uB370\uC774\uD130\uB97C \uC120\uD0DD\uD558\uC138\uC694.";
  }
  return [
    `Fit&Meal Workbench \uD65C\uC131 \uB370\uC774\uD130: ${active.filename} (${active.period})`,
    `\uC6B4\uB3D9 ${active.workoutSessions}\uD68C \xB7 \uC2DD\uB2E8 ${active.mealCount}\uB07C \xB7 \uCCB4\uC911 ${active.weightCount}\uC77C \xB7 \uC800\uC7A5\uB41C \uC778\uC0AC\uC774\uD2B8 ${insights.length}\uAC74`,
    reviewLine(payload.review)
  ].filter(Boolean).join("\n");
}
async function main() {
  const { pluginRoot, dataDir, profilePath } = parseCliArgs(process.argv.slice(2));
  const store = new WorkbenchStore(pluginRoot, dataDir, profilePath);
  await store.ensureInitialized();
  try {
    const pruned = await store.pruneOrphanDatasetFiles();
    if (pruned > 0) console.error(`[fitnmeal] \uBAA9\uB85D\uC5D0\uC11C \uBE60\uC9C4 \uB370\uC774\uD130\uC14B \uD30C\uC77C ${pruned}\uAC1C\uB97C \uC815\uB9AC\uD588\uC2B5\uB2C8\uB2E4.`);
  } catch (err) {
    console.error("[fitnmeal] \uB370\uC774\uD130\uC14B \uD30C\uC77C \uC815\uB9AC \uC2E4\uD328:", err);
  }
  const server = new McpServer({
    name: "fit-n-meal-coach",
    version: "0.2.0"
  });
  registerAppResource(
    server,
    "Fit&Meal Coach Workbench",
    APP_URI,
    {},
    async () => {
      const htmlText = await readAppHtml(pluginRoot);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: htmlText,
            _meta: {
              ui: {
                prefersBorder: false
              }
            }
          }
        ]
      };
    }
  );
  registerAppTool(
    server,
    "open_fitnmeal_workbench",
    {
      title: "Fit&Meal Coach",
      description: "Fit&Meal \uC778\uD130\uB799\uD2F0\uBE0C \uCF54\uCE6D \uC6CC\uD06C\uBCA4\uCE58\uB97C \uC5FD\uB2C8\uB2E4. \uC0AC\uC774\uB4DC \uD328\uB110(+) \uB610\uB294 \uC0AC\uC774\uB4DC\uBC14\uC5D0\uC11C \uC2E4\uD589\uD558\uBA70, \uC800\uC7A5\uB41C \uC778\uC0AC\uC774\uD2B8\uB97C UI\uC5D0 \uC989\uC2DC \uBC18\uC601\uD560 \uB54C\uB3C4 \uD638\uCD9C\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({
        datasetId: z2.string().optional().describe("\uC804\uD658\uD560 \uB370\uC774\uD130\uC14B ID (\uC0DD\uB7B5 \uC2DC \uD604\uC7AC \uD65C\uC131 \uB370\uC774\uD130\uC14B \uC720\uC9C0)"),
        tab: z2.enum(["overview", "review", "analyze", "insights", "profile"]).optional().describe("\uCD08\uAE30 \uD45C\uC2DC\uD560 \uD0ED (overview | review(\uC774\uB2EC\uC758 \uC57D\uC18D) | analyze | insights | profile)")
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Fit&Meal Coach" },
            { type: "global", title: "Fit&Meal Coach" }
          ]
        }
      }
    },
    async (args) => {
      if (args.datasetId) {
        const state = await store.readState();
        if (state.datasets.some((d) => d.id === args.datasetId)) {
          state.activeDatasetId = args.datasetId;
          await store.writeState(state);
        }
      }
      const payload = await store.buildUiPayload(args.tab);
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_load_csv",
    {
      title: "Load Fit&Meal CSV",
      description: "UI\uC5D0\uC11C \uB4DC\uB798\uADF8\uC564\uB4DC\uB86D \uB610\uB294 \uC120\uD0DD\uD55C CSV \uD14D\uC2A4\uD2B8\uB97C \uC800\uC7A5\uD558\uACE0 Python \uBD84\uC11D\uAE30\uB85C \uC815\uB7C9 \uC9D1\uACC4\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({
        filename: z2.string().optional(),
        csvText: z2.string().optional(),
        preset: z2.enum(["local_latest"]).optional()
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ["app"]
        }
      }
    },
    async (args) => {
      try {
        let filename = args.filename || "uploaded.csv";
        let csvText = args.csvText || "";
        if (args.preset === "local_latest") {
          const presets = await store.findPresets();
          if (!presets.localCsvName) {
            return {
              isError: true,
              content: [{ type: "text", text: "\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uC5D0\uC11C fitnmeal_*.csv \uD30C\uC77C\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4." }]
            };
          }
          filename = presets.localCsvName;
          csvText = await fs.readFile(path.join(pluginRoot, filename), "utf-8");
        }
        if (!csvText.trim()) {
          return {
            isError: true,
            content: [{ type: "text", text: "\uBE44\uC5B4 \uC788\uB294 CSV\uC785\uB2C8\uB2E4. Fit&Meal\uC5D0\uC11C \uB0B4\uBCF4\uB0B8 CSV\uB97C \uC120\uD0DD\uD574 \uC8FC\uC138\uC694." }]
          };
        }
        await store.loadCsvText(filename, csvText);
        const payload = await store.buildUiPayload("overview");
        return {
          content: [{ type: "text", text: makeTextSummary(payload) }],
          structuredContent: payload
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: msg }]
        };
      }
    }
  );
  registerAppTool(
    server,
    "fitnmeal_select_dataset",
    {
      title: "Select Dataset",
      description: "\uC800\uC7A5\uB41C \uB370\uC774\uD130\uC14B \uC911 \uD558\uB098\uB97C \uD65C\uC131 \uB370\uC774\uD130\uC14B\uC73C\uB85C \uC804\uD658\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({ datasetId: z2.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const state = await store.readState();
      if (!state.datasets.some((d) => d.id === datasetId)) {
        return { isError: true, content: [{ type: "text", text: "\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4." }] };
      }
      state.activeDatasetId = datasetId;
      await store.writeState(state);
      const payload = await store.buildUiPayload("overview");
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_save_profile",
    {
      title: "Save User Profile",
      description: "\uAC1C\uC778 \uCF54\uCE6D \uD504\uB85C\uD544(user-profile.md)\uC744 \uC800\uC7A5\uD569\uB2C8\uB2E4. \uD3FC \uBAA8\uB4DC\uB294 profile(\uAD6C\uC870\uD654 \uD544\uB4DC)+memos(\uC139\uC158\uBCC4 \uBA54\uBAA8), \uB9C8\uD06C\uB2E4\uC6B4 \uBAA8\uB4DC\uB294 profileMarkdown \uC6D0\uBB38\uC744 \uBCF4\uB0C5\uB2C8\uB2E4. YAML \uBB38\uBC95 \uC624\uB958\uB098 \uC798\uBABB\uB41C \uD544\uB4DC \uAC12\uC774\uBA74 \uAE30\uC874 \uD30C\uC77C\uC744 \uC720\uC9C0\uD558\uACE0 \uC624\uB958\uB97C \uBC18\uD658\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({
        profileMarkdown: z2.string().optional(),
        profile: z2.record(z2.string(), z2.unknown()).optional(),
        memos: z2.record(z2.string(), z2.string()).optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const fail = (text, issues = []) => ({
        isError: true,
        content: [{ type: "text", text }],
        structuredContent: { saved: false, issues }
      });
      const structured = args.profile !== void 0 || args.memos !== void 0;
      if (structured === (args.profileMarkdown !== void 0)) {
        return fail("profile/memos(\uD3FC \uBAA8\uB4DC) \uB610\uB294 profileMarkdown(\uB9C8\uD06C\uB2E4\uC6B4 \uBAA8\uB4DC) \uC911 \uD558\uB098\uB9CC \uBCF4\uB0B4\uC57C \uD569\uB2C8\uB2E4.");
      }
      let warnings = [];
      try {
        if (structured) await store.writeProfileStructured(args.profile ?? {}, args.memos ?? {});
        else warnings = await store.writeProfile(args.profileMarkdown ?? "");
      } catch (err) {
        if (err instanceof ProfileSyntaxError) return fail(err.message, [err.message]);
        if (err instanceof ProfileValidationError) return fail(err.message, err.issues);
        throw err;
      }
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: warnings.length ? `\uD504\uB85C\uD544\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4. \uD655\uC778\uD560 \uC810: ${warnings.join(" / ")}` : "\uD504\uB85C\uD544\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4."
          }
        ],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_save_prefs",
    {
      title: "Save UI Preferences",
      description: "\uD14C\uB9C8 \uC124\uC815(system | light | dark), AI \uCC28\uD2B8 \uBE0C\uB9AC\uD551 \uBAA8\uB378\xB7\uBD84\uC11D \uAE4A\uC774(effort), \uB113\uC740 \uD654\uBA74 \uC0AC\uC774\uB4DC\uBC14 \uC0C1\uD0DC(expanded | rail), \uAC1C\uC694 \uBCF4\uAE30 \uBAA8\uB4DC(glance | detail)\uC640 \uC790\uC138\uD788 \uD0ED\uC744 \uC601\uC18D \uC800\uC7A5\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({
        theme: z2.enum(["system", "light", "dark"]).optional(),
        autoAiBriefing: z2.boolean().optional(),
        briefingModel: z2.enum(["off", "flash", "pro"]).optional(),
        briefingEffort: z2.enum(["low", "medium", "high"]).optional(),
        sidebar: z2.enum(["expanded", "rail"]).optional(),
        overviewMode: z2.enum(["glance", "detail"]).optional(),
        detailTab: z2.enum(["workout", "diet", "comprehensive"]).optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = await store.readState();
      if (args.theme) state.theme = args.theme;
      if (args.briefingModel) {
        state.briefingModel = args.briefingModel;
        state.autoAiBriefing = args.briefingModel !== "off";
      } else if (typeof args.autoAiBriefing === "boolean") {
        state.autoAiBriefing = args.autoAiBriefing;
        state.briefingModel = args.autoAiBriefing ? state.briefingModel === "off" ? "flash" : state.briefingModel : "off";
      }
      if (args.briefingEffort) {
        state.briefingEffort = args.briefingEffort;
      }
      if (args.sidebar) {
        state.sidebar = args.sidebar;
      }
      if (args.overviewMode) state.overviewMode = args.overviewMode;
      if (args.detailTab) state.detailTab = args.detailTab;
      await store.writeState(state);
      return {
        content: [{ type: "text", text: "\uD658\uACBD\uC124\uC815\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4." }],
        structuredContent: {
          theme: state.theme,
          autoAiBriefing: state.autoAiBriefing,
          briefingModel: state.briefingModel,
          briefingEffort: state.briefingEffort,
          sidebar: state.sidebar,
          overviewMode: state.overviewMode,
          detailTab: state.detailTab
        }
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_get_briefing",
    {
      title: "Get Dataset AI Briefing",
      description: "\uD2B9\uC815 \uB370\uC774\uD130\uC14B\uC5D0 \uC800\uC7A5\uB41C AI \uCC28\uD2B8 \uBA58\uD2B8\xB7\uACB0\uB860 \uBE0C\uB9AC\uD551 JSON\uC744 \uC870\uD68C\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({ datasetId: z2.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const briefing = await store.readBriefing(datasetId);
      return {
        content: [{ type: "text", text: briefing ? "\uBE0C\uB9AC\uD551 \uC900\uBE44 \uC644\uB8CC" : "\uBE0C\uB9AC\uD551 \uC0DD\uC131 \uB300\uAE30 \uC911" }],
        structuredContent: { datasetId, ready: Boolean(briefing), briefing }
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_delete_dataset",
    {
      title: "Delete Dataset",
      description: "\uBD88\uB7EC\uC628 \uB370\uC774\uD130\uC14B\uC744 \uBAA9\uB85D\uC5D0\uC11C \uC9C0\uC6B0\uACE0 \uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uC800\uC7A5\uB41C CSV \uC0AC\uBCF8\xB7\uBD84\uC11D \uC694\uC57D\xB7AI \uBE0C\uB9AC\uD551\uC744 \uC0AD\uC81C\uD569\uB2C8\uB2E4. \uC6D0\uBCF8 CSV \uD30C\uC77C\uACFC \uC800\uC7A5\uB41C \uC778\uC0AC\uC774\uD2B8\uB294 \uADF8\uB300\uB85C \uB461\uB2C8\uB2E4.",
      inputSchema: z2.object({ datasetId: z2.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const removed = await store.deleteDataset(datasetId);
      if (!removed) {
        return { isError: true, content: [{ type: "text", text: "\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4." }] };
      }
      const payload = await store.buildUiPayload();
      return {
        content: [{ type: "text", text: "\uB370\uC774\uD130\uC14B\uC774 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4." }],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_update_commitment",
    {
      title: "Update Commitment",
      description: "\uC6D4\uAC04 \uC57D\uC18D\uC744 \uB2F4\uAC70\uB098(accept: \uC81C\uC548\uB428 \u2192 \uC9C4\uD589 \uC911, \uD55C \uB2EC \uCD5C\uB300 3\uAC1C), \uADF8\uB9CC\uB450\uAC70\uB098(drop), \uBAA9\uD45C\uB97C \uBC14\uAFC9\uB2C8\uB2E4(edit_target).",
      inputSchema: z2.object({
        id: z2.string(),
        action: z2.enum(["accept", "drop", "edit_target"]),
        target: CommitmentTargetSchema.optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      try {
        const updated = await store.updateCommitment(args);
        const payload = await store.buildUiPayload();
        const verb = { accept: "\uC57D\uC18D\uC73C\uB85C \uB2F4\uC558\uC2B5\uB2C8\uB2E4", drop: "\uADF8\uB9CC\uB480\uC2B5\uB2C8\uB2E4", edit_target: "\uBAA9\uD45C\uB97C \uBC14\uAFE8\uC2B5\uB2C8\uB2E4" }[args.action];
        return {
          content: [{ type: "text", text: `'${String(updated.title ?? args.id)}' ${verb}.` }],
          structuredContent: payload
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );
  registerAppTool(
    server,
    "fitnmeal_adopt_suggestion",
    {
      title: "Adopt Coach Pick",
      description: "\uD55C\uB208\uC5D0 \uBCF4\uAE30\uC758 \uCF54\uCE58 \uCD94\uCC9C\uC744 \uBC84\uD2BC \uD558\uB098\uB85C \uB2E4\uC74C \uB2EC \uC57D\uC18D(\uC9C4\uD589 \uC911)\uC73C\uB85C \uB2F4\uC2B5\uB2C8\uB2E4. \uBAA9\uD45C\uB294 \uC9C0\uD45C\uBCC4 \uAE30\uBCF8 \uADDC\uCE59\uC73C\uB85C \uC815\uD558\uACE0, \uD55C \uB2EC \uCD5C\uB300 3\uAC1C \uADDC\uCE59\uC744 \uC9C0\uD0B5\uB2C8\uB2E4. \uAC00\uC7A5 \uCD5C\uADFC \uB2EC \uB370\uC774\uD130\uC5D0\uC11C\uB9CC \uB2F4\uC744 \uC218 \uC788\uC2B5\uB2C8\uB2E4.",
      inputSchema: z2.object({
        metric: z2.string().describe("review.suggested_metrics\uC758 metric"),
        reason: z2.string().optional().describe("review.suggested_metrics\uC758 reason (\uADFC\uAC70 \uBB38\uAD6C\uC6A9)")
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const review = await store.readReview(activeMeta);
      const fail = (text) => ({ isError: true, content: [{ type: "text", text }] });
      if (!activeMeta?.month || !review || review.error) return fail("\uC774 \uB370\uC774\uD130\uC758 \uC6D4\uAC04 \uAE30\uB85D\uC774 \uC5C6\uC5B4 \uC57D\uC18D\uC744 \uB2F4\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4.");
      if (review.is_latest_month === false) {
        const latest = review.history_months?.at(-1);
        return fail(`\uC57D\uC18D\uC740 \uAC00\uC7A5 \uCD5C\uADFC \uB2EC(${monthLabel(latest)}) \uB370\uC774\uD130\uC5D0\uC11C \uB2F4\uC744 \uC218 \uC788\uC2B5\uB2C8\uB2E4.`);
      }
      try {
        const { added, errors } = await store.adoptSuggestion(args.metric, activeMeta.month, args.reason);
        if (!added.length) return fail(String(errors[0]?.error ?? "\uC57D\uC18D\uC744 \uB2F4\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4."));
        const payload = await store.buildUiPayload();
        const c = added[0];
        return {
          content: [
            {
              type: "text",
              text: `${monthLabel(c.targetMonth)} \uC57D\uC18D\uC73C\uB85C \uB2F4\uC558\uC5B4\uC694: ${String(c.title)}. \uBAA9\uD45C \uC22B\uC790\uB294 \uC774\uB2EC\uC758 \uC57D\uC18D\uC5D0\uC11C \uBC14\uAFC0 \uC218 \uC788\uC5B4\uC694.`
            }
          ],
          structuredContent: payload
        };
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    }
  );
  registerAppTool(
    server,
    "fitnmeal_replace_history_month",
    {
      title: "Replace Monthly Snapshot",
      description: "\uB370\uC774\uD130\uC14B\uC758 CSV\uB85C \uADF8 \uB2EC\uC758 \uC6D4\uAC04 \uAE30\uB85D\uC744 \uB2E4\uC2DC \uC800\uC7A5\uD569\uB2C8\uB2E4. \uC800\uC7A5\uB41C \uAE30\uB85D\uC774 \uB354 \uAE34 \uAE30\uAC04\uC744 \uB2F4\uACE0 \uC788\uC5B4\uB3C4 \uB36E\uC5B4\uC4F0\uBBC0\uB85C, \uC0AC\uC6A9\uC790\uAC00 \uD655\uC778\uD55C \uB4A4\uC5D0\uB9CC \uD638\uCD9C\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({ datasetId: z2.string().optional().describe("\uC0DD\uB7B5 \uC2DC \uD65C\uC131 \uB370\uC774\uD130\uC14B") }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId || !state.datasets.some((d) => d.id === targetId)) {
        return { isError: true, content: [{ type: "text", text: "\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4." }] };
      }
      try {
        const review = await store.writeDatasetHistory(targetId, true);
        const payload = await store.buildUiPayload();
        return {
          content: [{ type: "text", text: `${monthLabel(review?.month)} \uC6D4\uAC04 \uAE30\uB85D\uC744 \uC774 CSV \uAE30\uC900\uC73C\uB85C \uB2E4\uC2DC \uC800\uC7A5\uD588\uC2B5\uB2C8\uB2E4.` }],
          structuredContent: payload
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );
  registerAppTool(
    server,
    "fitnmeal_reset_history",
    {
      title: "Reset Monthly Review History",
      description: "\uC6D4\uAC04 \uC2A4\uB0C5\uC0F7\uACFC \uC57D\uC18D \uAE30\uB85D\uC744 \uCD08\uAE30\uD654\uD569\uB2C8\uB2E4. \uAE30\uC874 \uAE30\uB85D\uC740 \uC9C0\uC6B0\uC9C0 \uC54A\uACE0 \uB370\uC774\uD130 \uD3F4\uB354\uC5D0 history.reset-<\uC2DC\uAC01>\uC73C\uB85C \uC62E\uACA8 \uB461\uB2C8\uB2E4.",
      inputSchema: z2.object({ confirm: z2.literal(true) }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async () => {
      const backup = await store.resetHistory();
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: backup ? `\uC6D4\uBCC4 \uAE30\uB85D\uACFC \uC57D\uC18D\uC744 \uCD08\uAE30\uD654\uD588\uC2B5\uB2C8\uB2E4. \uC774\uC804 \uAE30\uB85D\uC740 ${path.basename(backup)}\uC5D0 \uBCF4\uAD00\uB429\uB2C8\uB2E4.` : "\uCD08\uAE30\uD654\uD560 \uAE30\uB85D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4."
          }
        ],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_delete_insight",
    {
      title: "Delete Saved Insight",
      description: "\uC800\uC7A5\uB41C \uC778\uC0AC\uC774\uD2B8 \uCE74\uB4DC\uB97C \uC0AD\uC81C\uD569\uB2C8\uB2E4.",
      inputSchema: z2.object({ insightId: z2.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ insightId }) => {
      const state = await store.readState();
      state.insights = state.insights.filter((item) => item.id !== insightId);
      await store.writeState(state);
      const payload = await store.buildUiPayload("insights");
      return {
        content: [{ type: "text", text: "\uC778\uC0AC\uC774\uD2B8\uAC00 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4." }],
        structuredContent: payload
      };
    }
  );
  server.registerTool(
    "fitnmeal_get_active_context",
    {
      title: "Get Active Fit&Meal Context",
      description: "\uD604\uC7AC Fit&Meal \uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uB85C\uB4DC\uB41C \uD65C\uC131 CSV \uC815\uB7C9 \uBD84\uC11D JSON, \uC0AC\uC6A9\uC790 \uD504\uB85C\uD544(user-profile), \uAE30\uC874 \uC778\uC0AC\uC774\uD2B8 \uBAA9\uB85D, \uC6D4\uAC04 \uD68C\uACE0(monthlyReview: \uC9C0\uB09C\uB2EC \uC57D\uC18D \uCC44\uC810 \xB7 \uC6D4\uBCC4 \uCD94\uC138 \xB7 \uBAA9\uD45C \uD398\uC774\uC2A4 \xB7 \uC57D\uC18D \uD6C4\uBCF4)\uC640 \uC57D\uC18D\uC5D0 \uC4F8 \uC218 \uC788\uB294 \uC9C0\uD45C \uBAA9\uB85D(metricCatalog)\uC744 \uBC18\uD658\uD569\uB2C8\uB2E4. \uC6CC\uD06C\uBCA4\uCE58\uC5D0\uC11C \uBCF4\uB0B8 \uBD84\uC11D \uC694\uCCAD\uC744 \uCC98\uB9AC\uD560 \uB54C \uAC00\uC7A5 \uBA3C\uC800 \uD638\uCD9C\uD558\uC138\uC694.",
      inputSchema: z2.object({
        persona: z2.enum(["trainer", "nutrition", "overview"]).optional(),
        focusAreas: z2.array(z2.string()).optional()
      })
    },
    async (args) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const analysis = activeMeta ? await store.readAnalysis(activeMeta.id) : null;
      const { markdown: profileMarkdown, profile, issues: profileIssues } = await store.readProfileParsed();
      if (!activeMeta || !analysis) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  hasActiveDataset: false,
                  message: "\uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uB85C\uB4DC\uB41C CSV\uAC00 \uC5C6\uC2B5\uB2C8\uB2E4. \uC0AC\uC774\uB4DC \uD328\uB110\uC5D0\uC11C CSV\uB97C \uC5C5\uB85C\uB4DC\uD558\uAC70\uB098 \uB85C\uCEEC \uD30C\uC77C \uACBD\uB85C\uB85C scripts/analyze_csv.py\uB97C \uC2E4\uD589\uD558\uC138\uC694.",
                  profileMarkdown,
                  profile,
                  profileIssues
                },
                null,
                2
              )
            }
          ]
        };
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                hasActiveDataset: true,
                hasBriefing: Boolean(await store.readBriefing(activeMeta.id)),
                requestedPersona: args.persona ?? null,
                requestedFocusAreas: args.focusAreas ?? [],
                activeDataset: activeMeta,
                profileMarkdown,
                profile,
                profileIssues,
                analysis,
                monthlyReview: await store.readReview(activeMeta),
                metricCatalog: await store.metricCatalog(),
                recentInsights: state.insights.slice(0, 5).map((i) => ({
                  id: i.id,
                  persona: i.persona,
                  title: i.title,
                  summary: i.summary,
                  createdAt: i.createdAt
                }))
              },
              null,
              2
            )
          }
        ]
      };
    }
  );
  server.registerTool(
    "fitnmeal_save_insight",
    {
      title: "Save Coaching Insight to Workbench",
      description: "\uC5D0\uC774\uC804\uD2B8\uAC00 \uB3C4\uCD9C\uD55C \uCF54\uCE6D \uC778\uC0AC\uC774\uD2B8\uC640 \uCD94\uCC9C \uC9C0\uC2DD \uC9C8\uBB38\uC744 \uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uC800\uC7A5\uD569\uB2C8\uB2E4. \uC800\uC7A5 \uD6C4 open_fitnmeal_workbench(tab='insights')\uB97C \uC774\uC5B4\uC11C \uD638\uCD9C\uD558\uBA74 \uC5F4\uB9B0 \uC0AC\uC774\uB4DC \uD328\uB110\uC5D0 \uACB0\uACFC \uCE74\uB4DC\uAC00 \uC989\uC2DC \uD45C\uC2DC\uB429\uB2C8\uB2E4.",
      inputSchema: z2.object({
        persona: z2.enum(["trainer", "nutrition", "overview"]),
        title: z2.string().describe("\uD55C\uB208\uC5D0 \uB4E4\uC5B4\uC624\uB294 \uBD84\uC11D \uC81C\uBAA9"),
        summary: z2.string().describe("2~3\uBB38\uC7A5 \uD575\uC2EC \uC694\uC57D"),
        highlights: z2.array(z2.string()).min(1).max(6).describe("\uD575\uC2EC \uD3EC\uC778\uD2B8 \uBD88\uB9BF 3~5\uAC1C"),
        markdown: z2.string().describe("\uAD6C\uCCB4\uC801 \uC218\uCE58\uC640 \uCC98\uBC29\uC774 \uB2F4\uAE34 \uC804\uCCB4 \uCF54\uCE6D \uBCF8\uBB38"),
        followUpQuestions: z2.array(z2.string()).min(1).max(5).describe("\uC720\uC800\uAC00 \uC774 \uACB0\uACFC\uB85C \uBCC4\uB3C4 \uB3C4\uBA54\uC778 \uC9C0\uC2DD\uC744 \uBB3C\uC5B4\uBCFC \uC218 \uC788\uB294 \uCD94\uCC9C \uC9C8\uBB38 2~4\uAC1C"),
        contextSnippet: z2.string().optional().describe("\uD6C4\uC18D \uC9C8\uBB38 \uC2DC \uCC44\uD305 \uCEE8\uD14D\uC2A4\uD2B8 \uD544\uB85C \uCCA8\uBD80\uD560 \uD575\uC2EC \uC218\uCE58\xB7\uAC00\uC124 \uC694\uC57D"),
        commitments: z2.array(CommitmentInputSchema).max(3).optional().describe(
          "\uB2E4\uC74C \uB2EC \uCE21\uC815 \uAC00\uB2A5\uD55C \uC57D\uC18D \uC81C\uC548 1~3\uAC1C. metricCatalog\uC758 \uC9C0\uD45C\uB85C\uB9CC \uB9CC\uB4E4\uACE0, \uC0AC\uC6A9\uC790\uAC00 \uC6CC\uD06C\uBCA4\uCE58\uC5D0\uC11C \uACE8\uB77C \uB2F4\uC2B5\uB2C8\uB2E4(\uC81C\uC548\uB428 \uC0C1\uD0DC\uB85C \uC800\uC7A5). \uCD5C\uC2E0 \uB2EC \uB370\uC774\uD130\uC77C \uB54C\uB9CC \uC800\uC7A5\uB429\uB2C8\uB2E4."
        )
      })
    },
    async (args) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const snippet = args.contextSnippet?.trim() || `[${args.persona}] ${args.title}
\uC694\uC57D: ${args.summary}
\uD575\uC2EC:
${args.highlights.map((h) => `- ${h}`).join("\n")}`;
      const item = {
        id: `ins-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
        datasetId: activeMeta?.id ?? null,
        datasetFilename: activeMeta?.filename ?? null,
        persona: args.persona,
        title: args.title,
        summary: args.summary,
        highlights: args.highlights,
        markdown: args.markdown,
        followUpQuestions: args.followUpQuestions,
        contextSnippet: snippet,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      state.insights = [item, ...state.insights].slice(0, 20);
      await store.writeState(state);
      const notes = [];
      if (args.commitments?.length) {
        const review = await store.readReview(activeMeta);
        if (!activeMeta?.month || !review || review.error) {
          notes.push("\uD65C\uC131 \uB370\uC774\uD130\uC14B\uC758 \uC6D4\uAC04 \uAE30\uB85D\uC774 \uC5C6\uC5B4 \uC57D\uC18D \uC81C\uC548\uC740 \uC800\uC7A5\uD558\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4.");
        } else if (review.is_latest_month === false) {
          const latest = review.history_months?.at(-1);
          notes.push(`\uC57D\uC18D \uC81C\uC548\uC740 \uAC00\uC7A5 \uCD5C\uADFC \uB2EC(${monthLabel(latest)}) \uB370\uC774\uD130\uC5D0\uC11C\uB9CC \uC800\uC7A5\uD569\uB2C8\uB2E4. \uC774\uBC88 \uC81C\uC548\uC740 \uC800\uC7A5\uD558\uC9C0 \uC54A\uC558\uC2B5\uB2C8\uB2E4.`);
        } else {
          const items = args.commitments.map((c) => ({ ...c, persona: args.persona, insightId: item.id }));
          const { added, errors } = await store.proposeCommitments(items, activeMeta.month);
          if (added.length) {
            notes.push(`\uC57D\uC18D \uC81C\uC548 ${added.length}\uAC1C\uB97C \uC800\uC7A5\uD588\uC2B5\uB2C8\uB2E4. \uC0AC\uC6A9\uC790\uAC00 \uC6CC\uD06C\uBCA4\uCE58\uC5D0\uC11C \uACE8\uB77C \uB2F4\uC2B5\uB2C8\uB2E4.`);
          }
          for (const e of errors) {
            const idx = typeof e.index === "number" ? `${e.index + 1}\uBC88 ` : "";
            notes.push(`${idx}\uC57D\uC18D \uC81C\uC548 \uAC70\uC808: ${String(e.error)}`);
          }
        }
      }
      return {
        content: [
          {
            type: "text",
            text: [
              `\uC778\uC0AC\uC774\uD2B8 '${item.title}'\uAC00 \uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4 (id: ${item.id}). open_fitnmeal_workbench(tab="insights")\uB97C \uD638\uCD9C\uD558\uBA74 \uC0AC\uC774\uB4DC \uD328\uB110 \uBDF0\uAC00 \uC989\uC2DC \uC5C5\uB370\uC774\uD2B8\uB429\uB2C8\uB2E4.`,
              ...notes
            ].join("\n")
          }
        ]
      };
    }
  );
  server.registerTool(
    "fitnmeal_get_history",
    {
      title: "Get Fit&Meal Monthly History",
      description: "\uC800\uC7A5\uB41C \uC6D4\uAC04 \uAE30\uB85D\uC73C\uB85C \uC5EC\uB7EC \uB2EC\uC758 \uC9C0\uD45C \uCD94\uC774\uC640 \uC9C0\uB09C \uC57D\uC18D \uC774\uB825\uC744 \uBC18\uD658\uD569\uB2C8\uB2E4. '\uC9C0\uB09C 3\uB2EC \uC5B4\uAE68 1RM \uC5B4\uB560\uC5B4?', '\uC57D\uC18D \uBA87 \uAC1C\uB098 \uC9C0\uCF30\uC9C0?' \uAC19\uC740 \uC9C8\uBB38\uC5D0 \uC0AC\uC6A9\uD558\uC138\uC694. \uC9C0\uD45C ID\uB294 metricCatalog\uB97C \uB530\uB985\uB2C8\uB2E4.",
      inputSchema: z2.object({
        months: z2.number().int().min(1).max(24).optional().describe("\uCD5C\uADFC \uBA87 \uB2EC (\uAE30\uBCF8 6)"),
        metrics: z2.array(z2.string()).max(12).optional().describe("\uC9C0\uD45C ID \uBAA9\uB85D (\uC0DD\uB7B5 \uC2DC \uCCB4\uC911 \xB7 \uC6B4\uB3D9 \uD69F\uC218 \xB7 \uC2DD\uB2E8 \uC810\uC218 \xB7 \uC57C\uC2DD \xB7 \uAE30\uB85D\uB960)")
      })
    },
    async (args) => {
      try {
        const report = await store.historyReport(args.months, args.metrics);
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );
  server.registerTool(
    "fitnmeal_save_briefing",
    {
      title: "Save AI Chart Briefing for Workbench Overview",
      description: "\uD55C\uB208\uC5D0 \uBCF4\uAE30\uC758 \uD55C \uC904 \uACB0\uB860 \xB7 \uCE74\uB4DC \uD55C \uC904(glance)\uACFC \uC790\uC138\uD788 \uBCF4\uAE30 3\uAC1C \uD0ED(\uC6B4\uB3D9 \xB7 \uC2DD\uB2E8 \xB7 \uCCB4\uC911)\uC758 \uC139\uC158\uBCC4 \uD574\uC124(explain: what \xB7 why \xB7 next)\uACFC \uCF54\uCE58 \uACB0\uB860(conclusions 1~3\uAC1C)\uC744 \uD574\uB2F9 CSV \uB370\uC774\uD130\uC14B\uC5D0 \uC800\uC7A5\uD569\uB2C8\uB2E4. \uBE44\uC5B4 \uC788\uB294 \uCE78\uC740 \uC6CC\uD06C\uBCA4\uCE58\uAC00 \uADDC\uCE59 \uAE30\uBC18 \uBB38\uC7A5\uC73C\uB85C \uCC44\uC6C1\uB2C8\uB2E4.",
      inputSchema: z2.object({
        datasetId: z2.string().optional().describe("\uB300\uC0C1 \uB370\uC774\uD130\uC14B ID (\uC0DD\uB7B5 \uC2DC \uD604\uC7AC \uD65C\uC131 \uB370\uC774\uD130\uC14B)"),
        glance: GlanceSchema.optional().describe("\uD55C\uB208\uC5D0 \uBCF4\uAE30\uC758 \uD55C \uC904 \uACB0\uB860\uACFC \uCCB4\uC911 \xB7 \uC6B4\uB3D9 \xB7 \uC2DD\uB2E8 \uCE74\uB4DC \uD55C \uC904"),
        comprehensive: viewStorySchema(EXPLAIN_KEYS.comprehensive).describe(
          `\uCCB4\uC911 \uD0ED: conclusions + explain(${EXPLAIN_KEYS.comprehensive.join(", ")})`
        ),
        workout: viewStorySchema(EXPLAIN_KEYS.workout).describe(`\uC6B4\uB3D9 \uD0ED: conclusions + explain(${EXPLAIN_KEYS.workout.join(", ")})`),
        diet: viewStorySchema(EXPLAIN_KEYS.diet).describe(`\uC2DD\uB2E8 \uD0ED: conclusions + explain(${EXPLAIN_KEYS.diet.join(", ")})`)
      })
    },
    async (args) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId) {
        return {
          isError: true,
          content: [{ type: "text", text: "\uD65C\uC131 \uB370\uC774\uD130\uC14B\uC774 \uC5C6\uC5B4 \uBE0C\uB9AC\uD551\uC744 \uC800\uC7A5\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4." }]
        };
      }
      const ignored = [];
      const clean = (view, story) => {
        if (!story.explain) return story;
        const allowed = EXPLAIN_KEYS[view];
        const explain = Object.fromEntries(
          Object.entries(story.explain).filter(([k]) => {
            if (allowed.includes(k)) return true;
            ignored.push(`${view}.${k}`);
            return false;
          })
        );
        return { ...story, explain };
      };
      const saved = await store.writeBriefing(
        targetId,
        {
          comprehensive: clean("comprehensive", args.comprehensive),
          workout: clean("workout", args.workout),
          diet: clean("diet", args.diet)
        },
        args.glance
      );
      return {
        content: [
          {
            type: "text",
            text: [
              `\uB370\uC774\uD130\uC14B(${saved.datasetId})\uC758 AI \uBE0C\uB9AC\uD551\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4. \uC6CC\uD06C\uBCA4\uCE58 UI\uAC00 \uC790\uB3D9\uC73C\uB85C \uAC31\uC2E0\uB429\uB2C8\uB2E4.`,
              ignored.length ? `\uC54C \uC218 \uC5C6\uB294 \uD574\uC124 \uD0A4\uB294 \uBB34\uC2DC\uD588\uC2B5\uB2C8\uB2E4: ${ignored.join(", ")}` : ""
            ].filter(Boolean).join("\n")
          }
        ]
      };
    }
  );
  const transport = new StdioServerTransport();
  await server.connect(transport);
  store.backfillHistory().then((n) => {
    if (n > 0) console.error(`[fitnmeal] \uAE30\uC874 \uB370\uC774\uD130\uC14B ${n}\uAC1C\uC758 \uC6D4\uAC04 \uAE30\uB85D\uC744 \uC800\uC7A5\uD588\uC2B5\uB2C8\uB2E4.`);
  }).catch((err) => console.error("[fitnmeal] \uC6D4\uAC04 \uAE30\uB85D \uBC31\uD544 \uC2E4\uD328:", err));
}
main().catch((err) => {
  console.error("[fitnmeal-mcp] fatal:", err);
  process.exit(1);
});
