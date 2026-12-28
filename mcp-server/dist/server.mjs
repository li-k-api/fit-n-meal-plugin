// mcp-server/src/server.ts
import { existsSync as existsSync2, realpathSync } from "node:fs";
import path3 from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// mcp-server/src/store.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

// mcp-server/src/compact.ts
var DEFAULT_MAX_BYTES = 65e4;
var MAX_TIMELINE_DAYS = 45;
function byteLen(obj) {
  return Buffer.byteLength(JSON.stringify(obj), "utf-8");
}
function sliceByDates(container, key, keepDates, maxFallback) {
  const arr = container[key];
  if (!Array.isArray(arr)) return;
  if (keepDates.size > 0) {
    container[key] = arr.filter(
      (item) => typeof item?.date === "string" && keepDates.has(item.date)
    );
  } else if (arr.length > maxFallback) {
    container[key] = arr.slice(-maxFallback);
  }
}
function compactAnalysisForUi(analysis, maxBytes = DEFAULT_MAX_BYTES) {
  if (byteLen(analysis) < maxBytes) {
    return analysis;
  }
  const cloned = { ...analysis };
  delete cloned.steps;
  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...cloned.workout };
    delete wo.all_exercises;
    delete wo.top_exercises;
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
  if (byteLen(cloned) < maxBytes) {
    return cloned;
  }
  let keepDates = /* @__PURE__ */ new Set();
  if (Array.isArray(cloned.timeline) && cloned.timeline.length > MAX_TIMELINE_DAYS) {
    const sliced = cloned.timeline.slice(-MAX_TIMELINE_DAYS);
    cloned.timeline = sliced;
    keepDates = new Set(
      sliced.map((t3) => t3.date).filter((d) => typeof d === "string")
    );
  }
  if (cloned.meal && typeof cloned.meal === "object") {
    const ml = { ...cloned.meal };
    sliceByDates(ml, "meal_events", keepDates, MAX_TIMELINE_DAYS);
    cloned.meal = ml;
  }
  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...cloned.workout };
    sliceByDates(wo, "sessions_detail", keepDates, MAX_TIMELINE_DAYS);
    cloned.workout = wo;
  }
  if (cloned.weight && typeof cloned.weight === "object") {
    const wt = { ...cloned.weight };
    sliceByDates(wt, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.weight = wt;
  }
  if (cloned.activity && typeof cloned.activity === "object") {
    const act = { ...cloned.activity };
    sliceByDates(act, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.activity = act;
  }
  if (cloned.sleep && typeof cloned.sleep === "object") {
    const slp = { ...cloned.sleep };
    sliceByDates(slp, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.sleep = slp;
  }
  return cloned;
}

// mcp-server/src/profile.ts
import { isScalar, parseDocument, stringify, visit, YAMLParseError } from "yaml";
import { z } from "zod";

// shared/profileSchema.ts
var PROFILE_SCHEMA_VERSION = 1;
var PROFILE_GOALS = ["cut", "maintain", "lean_gain", "bulk"];
var PROFILE_SKIN_STATUSES = ["stable", "watch", "flare"];
var PROFILE_METRIC_SCALES = ["1-5", "h", "yn"];
var PROFILE_SECTION_KEYS = ["body", "training", "skin", "condition", "diet", "daily_log"];
var PROFILE_BOUNDS = {
  height_cm: { min: 100, max: 250 },
  target_weight_kg: { min: 30, max: 250 },
  days_per_week: { min: 1, max: 7, integer: true },
  session_min: { min: 5, max: 300 },
  split: { min: 1, max: 7, integer: true },
  skin_type_max_len: 40,
  metric_key_max_len: 30,
  metric_label_max_len: 30,
  max_list_items: 30,
  max_metrics: 12,
  pace_pct_per_week: { min: -3, max: 3 }
};

// mcp-server/src/profile.ts
var lang = "ko";
function setProfileLanguage(next) {
  lang = next;
}
var t = (ko, en) => lang === "ko" ? ko : en;
var RANGE_ORDER = "range_order";
var nonEmptyStrings = z.array(z.string().trim().min(1)).max(PROFILE_BOUNDS.max_list_items);
var intInBounds = (b) => z.number().int().min(b.min).max(b.max);
var range = (b) => z.tuple([z.number().min(b.min).max(b.max), z.number().min(b.min).max(b.max)]).refine(([a, c]) => a <= c, { message: RANGE_ORDER });
var SECTION_FIELDS = {
  body: {
    height_cm: z.number().min(PROFILE_BOUNDS.height_cm.min).max(PROFILE_BOUNDS.height_cm.max),
    goal: z.enum(PROFILE_GOALS),
    target_weight_kg: range(PROFILE_BOUNDS.target_weight_kg),
    focus: nonEmptyStrings
  },
  training: {
    days_per_week: intInBounds(PROFILE_BOUNDS.days_per_week),
    session_min: range(PROFILE_BOUNDS.session_min),
    equipment: nonEmptyStrings,
    split: intInBounds(PROFILE_BOUNDS.split),
    limits: nonEmptyStrings
  },
  skin: {
    areas: nonEmptyStrings,
    type: z.string().trim().min(1).max(PROFILE_BOUNDS.skin_type_max_len),
    status: z.enum(PROFILE_SKIN_STATUSES)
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
        key: z.string().trim().min(1).max(PROFILE_BOUNDS.metric_key_max_len),
        label: z.string().trim().min(1).max(PROFILE_BOUNDS.metric_label_max_len).optional(),
        scale: z.enum(PROFILE_METRIC_SCALES)
      })
    ).max(PROFILE_BOUNDS.max_metrics)
  }
};
var MEMO_SECTIONS = [
  { key: "body", heading: ["1. \uC2E0\uCCB4 \xB7 \uBAA9\uD45C", "1. Body \xB7 goal"] },
  { key: "training", heading: ["2. \uC6B4\uB3D9 \uD658\uACBD", "2. Training"] },
  { key: "skin", heading: ["3. \uD53C\uBD80 \xB7 \uCEE8\uB514\uC158", "3. Skin \xB7 condition"] },
  { key: "diet", heading: ["4. \uC2DD\uB2E8", "4. Diet"] },
  { key: "daily_log", heading: ["5. \uC77C\uC77C \uAE30\uB85D \uD615\uC2DD", "5. Daily log format"] }
];
var EXTRA_HEADINGS = ["\uAE30\uD0C0 \uBA54\uBAA8", "Other notes"];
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
      t(
        `\uD504\uB85C\uD544 frontmatter(YAML) \uBB38\uBC95 \uC624\uB958${line ? ` (${line}\uBC88\uC9F8 \uC904)` : ""}: ${err.message.split("\n")[0]}`,
        `Profile frontmatter (YAML) syntax error${line ? ` (line ${line})` : ""}: ${err.message.split("\n")[0]}`
      ),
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
    if (/^##\s+/.test(line) && EXTRA_HEADINGS.includes(line.replace(/^##\s+/, "").trim())) {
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
    issues.push(t("frontmatter\uB294 `\uD0A4: \uAC12` \uD615\uD0DC\uC5EC\uC57C \uD569\uB2C8\uB2E4.", "The frontmatter must be `key: value` pairs."));
    return profile;
  }
  const root = raw;
  if (root.schema !== void 0 && root.schema !== PROFILE_SCHEMA_VERSION) {
    issues.push(
      t(
        `\uC54C \uC218 \uC5C6\uB294 \uD504\uB85C\uD544 schema \uBC84\uC804(${String(root.schema)})\uC785\uB2C8\uB2E4. \uC77D\uC744 \uC218 \uC788\uB294 \uD544\uB4DC\uB9CC \uC0AC\uC6A9\uD569\uB2C8\uB2E4.`,
        `Unknown profile schema version (${String(root.schema)}); only the fields that can be read are used.`
      )
    );
  }
  for (const section of PROFILE_SECTION_KEYS) {
    const value = root[section];
    if (value === void 0 || value === null) continue;
    if (typeof value !== "object" || Array.isArray(value)) {
      issues.push(`${section}: ${t("\uD558\uC704 \uD56D\uBAA9\uC744 \uAC00\uC9C4 \uAC1D\uCCB4\uC5EC\uC57C \uD569\uB2C8\uB2E4.", "must be an object with fields.")}`);
      continue;
    }
    const fields = SECTION_FIELDS[section];
    const out = {};
    for (const [field, schema] of Object.entries(fields)) {
      const fv = value[field];
      if (fv === void 0 || fv === null) continue;
      const res = schema.safeParse(fv);
      if (res.success) out[field] = res.data;
      else {
        const raw2 = res.error.issues[0]?.message;
        const msg = raw2 === RANGE_ORDER ? t("\uBC94\uC704\uC758 \uC55E \uAC12\uC774 \uB4A4 \uAC12\uBCF4\uB2E4 \uD074 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4", "the first value can't be larger than the second") : raw2 ?? t("\uC62C\uBC14\uB974\uC9C0 \uC54A\uC740 \uAC12", "invalid value");
        issues.push(`${section}.${field}: ${msg} ${t("(\uBB34\uC2DC\uB428)", "(ignored)")}`);
      }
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
    const res = range(PROFILE_BOUNDS.pace_pct_per_week).safeParse(js?.body?.pace_pct_per_week);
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
        issues.push(`${t("\uC54C \uC218 \uC5C6\uB294 \uC139\uC158", "Unknown section")}: ${key}`);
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
  const bodyParts = [t("# Fit&Meal \uAC1C\uC778 \uCF54\uCE6D \uD504\uB85C\uD544", "# Fit&Meal coaching profile")];
  for (const { key, heading } of MEMO_SECTIONS) {
    bodyParts.push(`## ${t(...heading)}
${memos[key]?.trim() ?? ""}`.trimEnd());
  }
  if (memos.extra?.trim()) bodyParts.push(`## ${t(...EXTRA_HEADINGS)}
${memos.extra.trim()}`);
  return `---
${yamlText}
---

${bodyParts.join("\n\n")}
`;
}

// mcp-server/src/locale.ts
var serverLang = "ko";
function setServerLang(lang2) {
  serverLang = lang2;
  setProfileLanguage(lang2);
}
var t2 = (ko, en) => serverLang === "ko" ? ko : en;
function langOf(locale) {
  return (locale ?? "").toLowerCase().startsWith("ko") ? "ko" : "en";
}
function envLocale() {
  for (const v of ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"]) {
    if (process.env[v]) return process.env[v];
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}
function effectiveLang(state) {
  if (state.language !== "auto") return state.language;
  return langOf(state.uiLocale ?? envLocale());
}
var MONTH_LABEL_RE = /^(\d{4})-(\d{2})$/;
function monthLabel(month) {
  const m = typeof month === "string" ? MONTH_LABEL_RE.exec(month) : null;
  if (!m) return String(month ?? "");
  const en = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return t2(`${Number(m[2])}\uC6D4`, en);
}

// mcp-server/src/schemas.ts
import { z as z2 } from "zod";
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
  value: z2.union([z2.number(), z2.tuple([z2.number(), z2.number()])]).describe("A number; for between, [low, high]")
});
var CommitmentInputSchema = z2.object({
  title: z2.string().min(1).describe("The commitment as people read it (e.g. At most 1 late-night snack a week on weekends). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  why: z2.string().optional().describe("One line of evidence with numbers (e.g. Nov: +0.4 kg on average the day after a late-night snack). Write it in workbenchLanguage (from fitnmeal_get_active_context)."),
  metric: z2.string().describe("A metric ID from metricCatalog in fitnmeal_get_active_context (e.g. meal.late_night_per_week, workout.body_part_sets:shoulder, workout.exercise_1rm:<exercise name as recorded>)"),
  target: CommitmentTargetSchema,
  kind: z2.enum(["habit", "experiment"]).optional(),
  carriedFrom: z2.string().optional().describe("id of the earlier commitment this one carries over")
});
var SectionExplainSchema = z2.object({
  what: z2.string().min(1).describe("What was looked at: the numbers and sample size (days); at most 2 sentences"),
  why: z2.string().min(1).describe("Why it matters: what it means against the profile's goal or a reference; at most 2 sentences"),
  next: z2.string().min(1).describe("What to do next: one action for next month; at most 2 sentences")
});
var EXPLAIN_KEYS = {
  workout: ["frequency", "balance", "growth", "fatigue"],
  diet: ["nutrients", "meals", "rhythm", "patterns"],
  comprehensive: ["timeline", "weightImpact", "condition"]
};
var viewStorySchema = (keys) => z2.object({
  conclusions: z2.array(ActionConclusionSchema).min(1).max(3),
  explain: z2.record(z2.string(), SectionExplainSchema).optional().describe(`Notes per section. Keys: ${keys.join(", ")}`),
  // Pre-redesign fields: accepted so older agents keep working, no longer shown.
  verdictTone: z2.enum(["positive", "attention", "neutral"]).optional(),
  verdictHeadline: z2.string().optional(),
  verdictSubline: z2.string().optional(),
  pillars: z2.object({ strength: z2.string(), bottleneck: z2.string(), nextFocus: z2.string() }).optional(),
  takeaways: z2.record(z2.string(), StoryTakeawaySchema).optional()
});
var GlanceSchema = z2.object({
  headline: z2.string().min(1).max(80).describe("This month's one-line conclusion, about 40 Korean or 60 English characters"),
  weight: z2.string().max(80).optional().describe("One line for the weight card, same length"),
  workout: z2.string().max(80).optional().describe("One line for the workout card, same length"),
  diet: z2.string().max(80).optional().describe("One line for the diet card, same length")
});
var MAX_DATASETS = 15;
var DATASET_FILE_RE = /^([0-9a-z]+-[0-9a-f]{6})\.(csv|summary\.json|briefing\.json)$/;
var ANALYSIS_SCHEMA = 5;
var INLINE_JSON_ARG_MAX_BYTES = 4096;
var MAX_REVIEW_CACHE = 24;

// mcp-server/src/store.ts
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
    throw new Error(
      t2(
        `Python 3\uB97C \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4 (\uC2DC\uB3C4\uD55C \uBA85\uB839: ${tried}). Python 3\uB97C \uC124\uCE58\uD558\uAC70\uB098 FITNMEAL_PYTHON\uC5D0 \uACBD\uB85C\uB97C \uC9C0\uC815\uD574 \uC8FC\uC138\uC694.`,
        `Couldn't find Python 3 (tried: ${tried}). Install Python 3 or set FITNMEAL_PYTHON to its path.`
      )
    );
  })();
  return pythonCommand;
}
var ProfileValidationError = class extends Error {
  constructor(issues) {
    super(`${t2("\uD504\uB85C\uD544 \uAC12\uC774 \uC62C\uBC14\uB974\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4", "Invalid profile values")}: ${issues.join(" / ")}`);
    this.issues = issues;
    this.name = "ProfileValidationError";
  }
  issues;
};
function setBoundedCache(map, key, value, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === void 0) break;
    map.delete(oldest);
  }
}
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
function reviewLine(review) {
  if (!review || review.error) return "";
  const c = review.commitments ?? {};
  const parts = [];
  if (c.graded?.length) {
    const s = c.summary ?? {};
    const scope = review.complete ? t2("\uCC44\uC810", "graded") : t2(`\uC911\uAC04 \uC810\uAC80(${String(review.through ?? "")}\uAE4C\uC9C0)`, `mid-month check (through ${String(review.through ?? "")})`);
    parts.push(
      t2(
        `${monthLabel(review.month)} \uC57D\uC18D ${scope}: \uB2EC\uC131 ${s.achieved ?? 0} \xB7 \uBD80\uBD84 ${s.partial ?? 0} \xB7 \uBBF8\uB2EC ${s.missed ?? 0} \xB7 \uB370\uC774\uD130 \uBD80\uC871 ${s.insufficient_data ?? 0}`,
        `${monthLabel(review.month)} commitments ${scope}: achieved ${s.achieved ?? 0} \xB7 partly ${s.partial ?? 0} \xB7 missed ${s.missed ?? 0} \xB7 not enough data ${s.insufficient_data ?? 0}`
      )
    );
  } else if (review.is_first_month) {
    parts.push(t2(`${monthLabel(review.month)}\uC774 \uCCAB \uAE30\uB85D\uC774\uB77C \uAE30\uC900\uC120\uC73C\uB85C \uC800\uC7A5\uB410\uC2B5\uB2C8\uB2E4.`, `${monthLabel(review.month)} is the first record, saved as the baseline.`));
  }
  if (c.upcoming?.length) parts.push(t2(`\uB2E4\uC74C \uB2EC \uC9C4\uD589 \uC911 \uC57D\uC18D ${c.upcoming.length}\uAC1C`, `${c.upcoming.length} commitment(s) in progress for next month`));
  return parts.join(" / ");
}
var appHtmlCache = null;
async function readAppHtml(pluginRoot) {
  const overridePath = process.env.FITNMEAL_APP_HTML;
  const target = overridePath ? path.resolve(overridePath) : path.join(pluginRoot, "mcp-app", "dist", "index.html");
  const st = await fs.stat(target, { bigint: true });
  if (appHtmlCache && appHtmlCache.target === target && appHtmlCache.mtimeNs === st.mtimeNs && appHtmlCache.size === st.size) {
    return appHtmlCache.text;
  }
  const text = await fs.readFile(target, "utf-8");
  appHtmlCache = { target, mtimeNs: st.mtimeNs, size: st.size, text };
  return text;
}
function makeTextSummary(payload) {
  const active = payload.activeDataset;
  const insights = payload.insights ?? [];
  if (!active) {
    return t2(
      "Fit&Meal Workbench\uAC00 \uC5F4\uB838\uC2B5\uB2C8\uB2E4. \uD604\uC7AC \uBD88\uB7EC\uC628 CSV\uAC00 \uC5C6\uC73C\uBBC0\uB85C \uC0AC\uC774\uB4DC \uD328\uB110\uC5D0\uC11C \uB85C\uCEEC CSV\uB97C \uB4DC\uB798\uADF8\uC564\uB4DC\uB86D\uD558\uAC70\uB098 \uC0D8\uD50C \uB370\uC774\uD130\uB97C \uC120\uD0DD\uD558\uC138\uC694.",
      "Fit&Meal Workbench is open. No CSV is loaded yet: drag a local CSV onto the side panel or pick one there."
    );
  }
  return [
    `${t2("Fit&Meal Workbench \uD65C\uC131 \uB370\uC774\uD130", "Fit&Meal Workbench active data")}: ${active.filename} (${active.period})`,
    t2(
      `\uC6B4\uB3D9 ${active.workoutSessions}\uD68C \xB7 \uC2DD\uB2E8 ${active.mealCount}\uB07C \xB7 \uCCB4\uC911 ${active.weightCount}\uC77C \xB7 \uC800\uC7A5\uB41C \uC778\uC0AC\uC774\uD2B8 ${insights.length}\uAC74`,
      `${active.workoutSessions} workouts \xB7 ${active.mealCount} meals \xB7 ${active.weightCount} weigh-ins \xB7 ${insights.length} saved insights`
    ),
    reviewLine(payload.review)
  ].filter(Boolean).join("\n");
}
var WorkbenchStore = class {
  /** Language of the text the analyzer writes (warnings, review labels). Cached summaries in another language are re-analyzed. */
  lang = "ko";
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
  initPromise = null;
  inMutation = new AsyncLocalStorage();
  mutationTail = Promise.resolve();
  stateCache = null;
  profileCache = null;
  profileInFlight = null;
  profileEpoch = 0;
  analysisCache = /* @__PURE__ */ new Map();
  briefingCache = /* @__PURE__ */ new Map();
  reviewCache = /* @__PURE__ */ new Map();
  metricCatalogCache = null;
  constructor(pluginRoot, dataDir, profilePath = null) {
    this.pluginRoot = pluginRoot;
    this.dataDir = dataDir;
    this.datasetsDir = path.join(dataDir, "datasets");
    this.historyDir = path.join(dataDir, "history");
    this.statePath = path.join(dataDir, "state.json");
    this.profilePath = profilePath ?? path.join(pluginRoot, "user-profile.md");
    this.legacyProfilePath = path.join(dataDir, "profile.md");
  }
  runExclusive(fn) {
    if (this.inMutation.getStore()) return fn();
    const run = this.mutationTail.then(() => this.inMutation.run(true, fn));
    this.mutationTail = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  }
  async updateState(mutator) {
    return this.runExclusive(async () => {
      const state = await this.readState();
      const result = await mutator(state);
      await this.writeState(state);
      return { state, result };
    });
  }
  async statFile(filePath) {
    try {
      const st = await fs.stat(filePath, { bigint: true });
      return { mtimeNs: st.mtimeNs, size: st.size };
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
  }
  ensureInitialized() {
    if (!this.initPromise) {
      this.initPromise = this.doEnsureInitialized().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }
  async doEnsureInitialized() {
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
        detailTab: "workout",
        language: "auto",
        uiLocale: null
      };
      await this.writeFileAtomic(this.statePath, JSON.stringify(initial, null, 2));
    }
    await this.migrateLegacyProfile();
    if (!existsSync(this.profilePath)) {
      const exampleName = langOf(envLocale()) === "ko" ? "user-profile.example.md" : "user-profile.example.en.md";
      const exampleProfile = path.join(this.pluginRoot, "templates", exampleName);
      let seedText = "# Fit&Meal coaching profile\n\n- Height/weight:\n- Goal:\n- Workouts per week:\n- Health/skin notes:\n";
      if (existsSync(exampleProfile)) {
        seedText = await fs.readFile(exampleProfile, "utf-8");
      }
      await this.writeFileAtomic(this.profilePath, seedText);
    }
  }
  async readState() {
    await this.ensureInitialized();
    const st = await this.statFile(this.statePath);
    if (st && this.stateCache && this.stateCache.mtimeNs === st.mtimeNs && this.stateCache.size === st.size) {
      const cachedState = structuredClone(this.stateCache.state);
      this.setLang(effectiveLang(cachedState));
      return cachedState;
    }
    const raw = await fs.readFile(this.statePath, "utf-8");
    const parsed = JSON.parse(raw);
    const legacyAuto = typeof parsed.autoAiBriefing === "boolean" ? parsed.autoAiBriefing : true;
    const briefingModel = parsed.briefingModel === "off" || parsed.briefingModel === "flash" || parsed.briefingModel === "pro" ? parsed.briefingModel : legacyAuto ? "flash" : "off";
    const briefingEffort = parsed.briefingEffort === "low" || parsed.briefingEffort === "medium" || parsed.briefingEffort === "high" ? parsed.briefingEffort : "medium";
    const state = {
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
      detailTab: parsed.detailTab === "diet" || parsed.detailTab === "comprehensive" ? parsed.detailTab : "workout",
      language: parsed.language === "ko" || parsed.language === "en" ? parsed.language : "auto",
      uiLocale: typeof parsed.uiLocale === "string" && parsed.uiLocale ? parsed.uiLocale : null
    };
    if (st) {
      this.stateCache = { mtimeNs: st.mtimeNs, size: st.size, state: structuredClone(state) };
    }
    this.setLang(effectiveLang(state));
    return state;
  }
  /** Switches the analyzer language; the metric catalog is cached per language. */
  setLang(lang2) {
    if (lang2 !== this.lang) this.metricCatalogCache = null;
    this.lang = lang2;
    setServerLang(lang2);
  }
  async writeState(state) {
    this.setLang(effectiveLang(state));
    await this.writeFileAtomic(this.statePath, JSON.stringify(state, null, 2));
    const st = await this.statFile(this.statePath);
    this.stateCache = st ? { mtimeNs: st.mtimeNs, size: st.size, state: structuredClone(state) } : null;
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
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmp, text, "utf-8");
      await fs.rename(tmp, filePath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {
      });
      throw err;
    }
  }
  async readProfile() {
    await this.ensureInitialized();
    return fs.readFile(this.profilePath, "utf-8");
  }
  async getCachedProfile() {
    await this.ensureInitialized();
    const st = await this.statFile(this.profilePath);
    if (st && this.profileCache && this.profileCache.mtimeNs === st.mtimeNs && this.profileCache.size === st.size && this.profileCache.lang === this.lang) {
      return this.profileCache;
    }
    if (this.profileInFlight) return this.profileInFlight;
    const epoch = this.profileEpoch;
    const targetLang = this.lang;
    const promise = (async () => {
      const markdown = await fs.readFile(this.profilePath, "utf-8");
      const afterSt = await this.statFile(this.profilePath) ?? st;
      let parsed;
      try {
        parsed = parseProfileMarkdown(markdown);
      } catch (err) {
        const msg = err instanceof ProfileSyntaxError ? err.message : String(err);
        parsed = { profile: {}, memos: {}, hasFrontmatter: true, issues: [msg] };
      }
      const analysisSubsetObj = {};
      for (const key of ["skin", "condition", "daily_log"]) {
        if (parsed.profile[key]) analysisSubsetObj[key] = parsed.profile[key];
      }
      const hasAnalysisSubset = Object.keys(analysisSubsetObj).length > 0;
      const analysisSubset = hasAnalysisSubset ? analysisSubsetObj : null;
      const analysisHash = hasAnalysisSubset ? crypto.createHash("sha256").update(stableStringify(analysisSubsetObj)).digest("hex").slice(0, 12) : "none";
      const reviewSubsetObj = {};
      for (const key of ["body", "training", "diet"]) {
        if (parsed.profile[key]) reviewSubsetObj[key] = parsed.profile[key];
      }
      const pace = readPaceOverride(markdown);
      if (pace) reviewSubsetObj.body = { ...reviewSubsetObj.body ?? {}, pace_pct_per_week: pace };
      const hasReviewSubset = Object.keys(reviewSubsetObj).length > 0;
      const reviewSubset = hasReviewSubset ? reviewSubsetObj : null;
      const reviewHash = hasReviewSubset ? crypto.createHash("sha256").update(stableStringify(reviewSubsetObj)).digest("hex").slice(0, 12) : "none";
      const entry = {
        mtimeNs: afterSt?.mtimeNs ?? -1n,
        size: afterSt?.size ?? -1n,
        lang: targetLang,
        markdown,
        profile: parsed.profile,
        memos: parsed.memos,
        hasFrontmatter: parsed.hasFrontmatter,
        issues: parsed.issues,
        analysisSubset,
        analysisHash,
        reviewSubset,
        reviewHash
      };
      if (this.profileEpoch === epoch && this.lang === targetLang && afterSt) {
        this.profileCache = entry;
      }
      return entry;
    })().finally(() => {
      if (this.profileInFlight === promise) this.profileInFlight = null;
    });
    this.profileInFlight = promise;
    return promise;
  }
  invalidateProfileCache() {
    this.profileEpoch += 1;
    this.profileCache = null;
    this.profileInFlight = null;
  }
  /** Structured view for the UI and analysis. A broken file yields an empty profile plus an issue. */
  async readProfileParsed() {
    const c = await this.getCachedProfile();
    return {
      markdown: c.markdown,
      profile: structuredClone(c.profile),
      memos: { ...c.memos },
      hasFrontmatter: c.hasFrontmatter,
      issues: [...c.issues]
    };
  }
  /** Raw markdown save (markdown mode). Broken YAML is rejected and the existing file is kept. */
  async writeProfile(markdown) {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const parsed = parseProfileMarkdown(markdown);
      await this.writeFileAtomic(this.profilePath, markdown);
      this.invalidateProfileCache();
      return parsed.issues;
    });
  }
  /** Structured save (form mode). Invalid fields reject the save; unknown keys in the file survive. */
  async writeProfileStructured(profile, memos) {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const { profile: valid, issues } = validateProfileStrict(profile);
      if (issues.length) throw new ProfileValidationError(issues);
      const previous = await fs.readFile(this.profilePath, "utf-8").catch(() => "");
      await this.writeFileAtomic(this.profilePath, serializeProfile(valid, memos, previous));
      this.invalidateProfileCache();
    });
  }
  /**
   * The profile fields the Python analyzer uses (keywords, daily-log metrics), plus a hash of them.
   * Cached summaries carry the hash; a mismatch (profile edited since) triggers a re-analysis.
   */
  async analysisProfile() {
    const c = await this.getCachedProfile();
    return { subset: c.analysisSubset, hash: c.analysisHash };
  }
  /** Profile fields only the monthly review uses (goal pace, focus, suggestions). Passed separately from
   *  analysisProfile() so editing them neither changes the analysis nor triggers a re-analysis. */
  async reviewProfile() {
    const c = await this.getCachedProfile();
    return c.reviewSubset;
  }
  async reviewProfileInfo() {
    const c = await this.getCachedProfile();
    return { subset: c.reviewSubset, hash: c.reviewHash };
  }
  /**
   * Runs scripts/analyze_csv.py. Small JSON arguments are passed inline; large ones go through temp
   * files in the data dir. A non-zero exit that still printed JSON (validation errors) resolves with
   * that code; anything else rejects.
   */
  async runScript(args, jsonArgs = []) {
    const scriptPath = path.join(this.pluginRoot, "scripts", "analyze_csv.py");
    await this.readState();
    const full = [scriptPath, ...args, "--lang", this.lang];
    const temps = [];
    try {
      for (const [flag, value, at] of jsonArgs) {
        if (value == null) continue;
        const serialized = JSON.stringify(value);
        if (Buffer.byteLength(serialized, "utf-8") <= INLINE_JSON_ARG_MAX_BYTES) {
          full.push(flag, serialized);
        } else {
          await fs.mkdir(this.dataDir, { recursive: true });
          const tmp = path.join(this.dataDir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
          await fs.writeFile(tmp, serialized, "utf-8");
          temps.push(tmp);
          full.push(flag, at ? `@${tmp}` : tmp);
        }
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
      await Promise.all(temps.map((t3) => fs.rm(t3, { force: true })));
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
    if (code !== 0) throw new Error(t2(`\uBD84\uC11D\uAE30\uAC00 \uC2E4\uD328\uD588\uC2B5\uB2C8\uB2E4 (exit ${code}).`, `The analyzer failed (exit ${code}).`));
    json.profile_hash = hash;
    return json;
  }
  async patchDatasetMeta(datasetId, patch) {
    await this.updateState((state) => {
      const meta = state.datasets.find((d) => d.id === datasetId);
      if (!meta) return;
      Object.assign(meta, patch);
    });
  }
  async historyDirSignature() {
    let entries;
    try {
      entries = await fs.readdir(this.historyDir);
    } catch (err) {
      if (err?.code === "ENOENT") return "empty";
      throw err;
    }
    const jsonFiles = entries.filter((name) => name.endsWith(".json")).sort();
    if (jsonFiles.length === 0) return "empty";
    const stats = await Promise.all(
      jsonFiles.map(async (name) => {
        const st = await this.statFile(path.join(this.historyDir, name));
        return `${name}:${st?.mtimeNs ?? -1n}:${st?.size ?? -1n}`;
      })
    );
    return stats.join("|");
  }
  /** The `monthly_review` of a dataset's month, from history files (no CSV re-analysis, nothing written). */
  async readReview(meta) {
    if (!meta?.month) return null;
    try {
      const [sig, revProf] = await Promise.all([this.historyDirSignature(), this.reviewProfileInfo()]);
      const cacheKey = `${meta.month}::${this.lang}::${revProf.hash}::${sig}`;
      if (this.reviewCache.has(cacheKey)) {
        const cached = this.reviewCache.get(cacheKey) ?? null;
        return cached ? structuredClone(cached) : null;
      }
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--review-month", meta.month],
        [["--review-profile-json", revProf.subset]]
      );
      const review = json.monthly_review ?? null;
      setBoundedCache(this.reviewCache, cacheKey, review ? structuredClone(review) : null, MAX_REVIEW_CACHE);
      return review;
    } catch (err) {
      console.error("[fitnmeal] monthly review failed:", err);
      return null;
    }
  }
  /** Re-runs a dataset's CSV with history writing (optionally forced) and records the outcome on its meta. */
  async writeDatasetHistory(datasetId, force) {
    return this.runExclusive(async () => {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (!existsSync(csvPath)) throw new Error(t2("\uC6CC\uD06C\uBCA4\uCE58\uC5D0 \uC800\uC7A5\uB41C CSV \uC0AC\uBCF8\uC774 \uC5C6\uC2B5\uB2C8\uB2E4. CSV\uB97C \uB2E4\uC2DC \uBD88\uB7EC\uC640 \uC8FC\uC138\uC694.", "The workbench has no saved copy of this CSV. Load the CSV again."));
      const review = takeReview(await this.runAnalyzer(csvPath, { force }));
      await this.patchDatasetMeta(datasetId, reviewMeta(review));
      return review;
    });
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
        console.error(`[fitnmeal] saving the monthly record of ${meta.filename} failed:`, err);
        await this.patchDatasetMeta(meta.id, { month: null, historyWrite: "failed" });
      }
    }
    return pending.length;
  }
  /** Saves commitments from an insight as `proposed`; the user accepts them in the workbench. */
  async proposeCommitments(items, sourceMonth) {
    return this.runExclusive(async () => {
      const { json } = await this.runScript(
        ["--history-dir", this.historyDir, "--commit-status", "proposed", "--commit-month", sourceMonth],
        [["--commit", items, true]]
      );
      return {
        added: Array.isArray(json.added) ? json.added : [],
        errors: Array.isArray(json.errors) ? json.errors : []
      };
    });
  }
  /** "약속으로 담기" on a coach pick: Python picks the default target and title (monthly_review.default_target). */
  async adoptSuggestion(metric, sourceMonth, reason) {
    return this.runExclusive(async () => {
      const args = ["--history-dir", this.historyDir, "--adopt", metric, "--commit-month", sourceMonth];
      if (reason) args.push("--adopt-reason", reason);
      const { json } = await this.runScript(args, [["--review-profile-json", await this.reviewProfile()]]);
      return {
        added: Array.isArray(json.added) ? json.added : [],
        errors: Array.isArray(json.errors) ? json.errors : []
      };
    });
  }
  async updateCommitment(update) {
    return this.runExclusive(async () => {
      const { code, json } = await this.runScript(["--history-dir", this.historyDir], [["--update-commitment", update, true]]);
      if (code !== 0) throw new Error(typeof json.error === "string" ? json.error : t2("\uC57D\uC18D\uC744 \uBC14\uAFB8\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "Couldn't change the commitment."));
      return json.updated;
    });
  }
  async historyReport(months, metrics) {
    const args = ["--history-dir", this.historyDir, "--history-report"];
    if (months) args.push("--months", String(months));
    if (metrics?.length) args.push("--metrics", metrics.join(","));
    return (await this.runScript(args)).json;
  }
  async metricCatalog() {
    if (!this.metricCatalogCache) {
      try {
        this.metricCatalogCache = (await this.runScript(["--list-metrics"])).json;
      } catch (err) {
        console.error("[fitnmeal] couldn't read the metric catalog:", err);
        return null;
      }
    }
    return this.metricCatalogCache;
  }
  /** "기록 초기화": moves history/ aside (never deletes it) so the loop starts fresh. */
  async resetHistory() {
    return this.runExclusive(async () => {
      if (!existsSync(this.historyDir)) return null;
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      const backup = `${this.historyDir}.reset-${stamp}`;
      await fs.rename(this.historyDir, backup);
      this.reviewCache.clear();
      return backup;
    });
  }
  async loadCsvText(filename, csvText) {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const normalized = csvText.replace(/^\uFEFF/, "");
      if (!SECTION_MARKER_RE.test(normalized)) {
        throw new Error(
          t2(
            "\uC720\uD6A8\uD55C Fit&Meal CSV \uD615\uC2DD\uC774 \uC544\uB2D9\uB2C8\uB2E4. [\uC6B4\uB3D9], [\uC2DD\uB2E8], [\uCCB4\uC911], [\uC77C\uC77C\uD53C\uB4DC\uBC31] \uC139\uC158 \uD5E4\uB354 \uC911 \uD558\uB098 \uC774\uC0C1\uC774 \uD3EC\uD568\uB418\uC5B4\uC57C \uD569\uB2C8\uB2E4.",
            "Not a valid Fit&Meal CSV. It needs at least one of the section headers [\uC6B4\uB3D9], [\uC2DD\uB2E8], [\uCCB4\uC911] or [\uC77C\uC77C\uD53C\uB4DC\uBC31]."
          )
        );
      }
      const safeBase = path.basename(filename || "dataset.csv").replace(/[^\w.\-가-힣]/g, "_");
      const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
      const csvPath = path.join(this.datasetsDir, `${id}.csv`);
      const summaryPath = path.join(this.datasetsDir, `${id}.summary.json`);
      await this.writeFileAtomic(csvPath, normalized);
      let analysis;
      try {
        analysis = await this.runAnalyzer(csvPath, {});
      } catch (err) {
        await fs.rm(csvPath, { force: true });
        throw err;
      }
      const review = takeReview(analysis);
      analysis.source_file = safeBase;
      await this.writeFileAtomic(summaryPath, JSON.stringify(analysis, null, 2));
      const summaryStat = await this.statFile(summaryPath);
      if (summaryStat) {
        setBoundedCache(
          this.analysisCache,
          id,
          {
            mtimeNs: summaryStat.mtimeNs,
            size: summaryStat.size,
            full: analysis,
            compact: compactAnalysisForUi(analysis)
          },
          MAX_DATASETS
        );
      }
      const metadata = analysis.metadata ?? {};
      const workout = analysis.workout ?? {};
      const mealOverall = analysis.meal?.overall ?? {};
      const weight = analysis.weight ?? {};
      const meta = {
        id,
        filename: safeBase,
        period: metadata.period || t2("\uAE30\uAC04 \uBBF8\uAE30\uC7AC", "period not stated"),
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
    });
  }
  /** Removes a dataset from the list and deletes its stored CSV copy, summary and briefing.
   *  When it was the active one, the most recent remaining dataset becomes active. */
  async deleteDataset(datasetId) {
    return this.runExclusive(async () => {
      const state = await this.readState();
      if (!state.datasets.some((d) => d.id === datasetId)) return false;
      state.datasets = state.datasets.filter((d) => d.id !== datasetId);
      if (state.activeDatasetId === datasetId) {
        state.activeDatasetId = state.datasets[0]?.id ?? null;
      }
      await this.writeState(state);
      await this.removeDatasetFiles(datasetId);
      return true;
    });
  }
  async removeDatasetFiles(datasetId) {
    this.analysisCache.delete(datasetId);
    this.briefingCache.delete(datasetId);
    await Promise.all(
      ["csv", "summary.json", "briefing.json"].map(
        (ext) => fs.rm(path.join(this.datasetsDir, `${datasetId}.${ext}`), { force: true })
      )
    );
  }
  /** Deletes stored files of datasets no longer in the list (left behind by versions that dropped
   *  datasets past the cap without cleaning up). Run once at startup, before any CSV load is in flight. */
  async pruneOrphanDatasetFiles() {
    return this.runExclusive(async () => {
      const state = await this.readState();
      const known = new Set(state.datasets.map((d) => d.id));
      const entries = await fs.readdir(this.datasetsDir);
      const orphans = entries.filter((name) => {
        const m = DATASET_FILE_RE.exec(name);
        return m !== null && !known.has(m[1]);
      });
      await Promise.all(orphans.map((name) => fs.rm(path.join(this.datasetsDir, name), { force: true })));
      return orphans.length;
    });
  }
  async loadAnalysisEntry(datasetId) {
    if (!datasetId) return null;
    const summaryPath = path.join(this.datasetsDir, `${datasetId}.summary.json`);
    const [st, { hash }] = await Promise.all([this.statFile(summaryPath), this.analysisProfile()]);
    if (!st) {
      this.analysisCache.delete(datasetId);
      return null;
    }
    const isFresh = (data, targetHash, targetLang) => Number(data.schema_version ?? 1) >= ANALYSIS_SCHEMA && (data.lang ?? "ko") === targetLang && (data.profile_hash ?? "none") === targetHash;
    const cached = this.analysisCache.get(datasetId);
    if (cached && cached.mtimeNs === st.mtimeNs && cached.size === st.size && isFresh(cached.full, hash, this.lang)) {
      return cached;
    }
    const raw = await fs.readFile(summaryPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!isFresh(parsed, hash, this.lang)) {
      const csvPath = path.join(this.datasetsDir, `${datasetId}.csv`);
      if (existsSync(csvPath)) {
        return this.runExclusive(async () => {
          const [curSt, { hash: curHash }] = await Promise.all([this.statFile(summaryPath), this.analysisProfile()]);
          if (!curSt) {
            this.analysisCache.delete(datasetId);
            return null;
          }
          const curCached = this.analysisCache.get(datasetId);
          if (curCached && curCached.mtimeNs === curSt.mtimeNs && curCached.size === curSt.size && isFresh(curCached.full, curHash, this.lang)) {
            return curCached;
          }
          try {
            const upgraded = await this.runAnalyzer(csvPath);
            if (typeof parsed.source_file === "string" && parsed.source_file) {
              upgraded.source_file = parsed.source_file;
            }
            await this.writeFileAtomic(summaryPath, JSON.stringify(upgraded, null, 2));
            const upgradedSt = await this.statFile(summaryPath);
            const entry2 = {
              mtimeNs: upgradedSt?.mtimeNs ?? curSt.mtimeNs,
              size: upgradedSt?.size ?? curSt.size,
              full: upgraded,
              compact: compactAnalysisForUi(upgraded)
            };
            if (upgradedSt) setBoundedCache(this.analysisCache, datasetId, entry2, MAX_DATASETS);
            return entry2;
          } catch {
            return {
              mtimeNs: curSt.mtimeNs,
              size: curSt.size,
              full: parsed,
              compact: compactAnalysisForUi(parsed)
            };
          }
        });
      }
      return {
        mtimeNs: st.mtimeNs,
        size: st.size,
        full: parsed,
        compact: compactAnalysisForUi(parsed)
      };
    }
    const entry = {
      mtimeNs: st.mtimeNs,
      size: st.size,
      full: parsed,
      compact: compactAnalysisForUi(parsed)
    };
    setBoundedCache(this.analysisCache, datasetId, entry, MAX_DATASETS);
    return entry;
  }
  async readAnalysis(datasetId) {
    const entry = await this.loadAnalysisEntry(datasetId);
    return entry ? entry.full : null;
  }
  async readCompactAnalysis(datasetId) {
    const entry = await this.loadAnalysisEntry(datasetId);
    return entry ? entry.compact : null;
  }
  async readBriefing(datasetId) {
    if (!datasetId) return null;
    const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
    const st = await this.statFile(briefingPath);
    if (!st) {
      this.briefingCache.delete(datasetId);
      return null;
    }
    const cached = this.briefingCache.get(datasetId);
    if (cached && cached.mtimeNs === st.mtimeNs && cached.size === st.size) {
      return cached.briefing;
    }
    try {
      const raw = await fs.readFile(briefingPath, "utf-8");
      const briefing = JSON.parse(raw);
      setBoundedCache(this.briefingCache, datasetId, { mtimeNs: st.mtimeNs, size: st.size, briefing }, MAX_DATASETS);
      return briefing;
    } catch {
      return null;
    }
  }
  async writeBriefing(datasetId, views, glance) {
    return this.runExclusive(async () => {
      await this.ensureInitialized();
      const briefing = {
        datasetId,
        generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        ...glance ? { glance } : {},
        views
      };
      const briefingPath = path.join(this.datasetsDir, `${datasetId}.briefing.json`);
      await this.writeFileAtomic(briefingPath, JSON.stringify(briefing, null, 2));
      const st = await this.statFile(briefingPath);
      if (st) {
        setBoundedCache(this.briefingCache, datasetId, { mtimeNs: st.mtimeNs, size: st.size, briefing }, MAX_DATASETS);
      }
      return briefing;
    });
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
    let state = await this.readState();
    let activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
    if (!activeMeta && state.datasets.length > 0) {
      const updated = await this.updateState((s) => {
        const existing = s.datasets.find((d) => d.id === s.activeDatasetId) ?? null;
        if (!existing && s.datasets.length > 0) {
          s.activeDatasetId = s.datasets[0].id;
        }
        return s.datasets.find((d) => d.id === s.activeDatasetId) ?? null;
      });
      state = updated.state;
      activeMeta = updated.result;
    }
    const [profileInfo, presets, compactAnalysis, briefing, review] = await Promise.all([
      this.readProfileParsed(),
      this.findPresets(),
      activeMeta ? this.readCompactAnalysis(activeMeta.id) : Promise.resolve(null),
      activeMeta ? this.readBriefing(activeMeta.id) : Promise.resolve(null),
      this.readReview(activeMeta)
    ]);
    const profileMarkdown = profileInfo.markdown;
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
      language: state.language,
      lang: this.lang,
      presets,
      preferredTab: preferredTab ?? null
    };
  }
};

// mcp-server/src/tools.ts
import crypto2 from "node:crypto";
import fs2 from "node:fs/promises";
import path2 from "node:path";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool
} from "@modelcontextprotocol/ext-apps/server";
import { z as z3 } from "zod";
function registerWorkbenchResourcesAndTools(server, store) {
  const { pluginRoot } = store;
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
      description: "Opens the interactive Fit&Meal coaching workbench (from the side panel + menu or the sidebar). Also call it to show newly saved insights in the UI right away.",
      inputSchema: z3.object({
        datasetId: z3.string().optional().describe("Dataset ID to switch to (omit to keep the active one)"),
        tab: z3.enum(["overview", "review", "analyze", "insights", "profile"]).optional().describe("Tab to show first (overview | review (monthly commitments) | analyze | insights | profile)")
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
        const targetId = args.datasetId;
        await store.updateState((state) => {
          if (state.datasets.some((d) => d.id === targetId)) {
            state.activeDatasetId = targetId;
          }
        });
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
      description: "Saves CSV text dropped or chosen in the UI and aggregates it with the Python analyzer.",
      inputSchema: z3.object({
        filename: z3.string().optional(),
        csvText: z3.string().optional(),
        preset: z3.enum(["local_latest"]).optional()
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
              content: [{ type: "text", text: t2("\uC6CC\uD06C\uC2A4\uD398\uC774\uC2A4\uC5D0\uC11C fitnmeal_*.csv \uD30C\uC77C\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "No fitnmeal_*.csv file in the workspace.") }]
            };
          }
          filename = presets.localCsvName;
          csvText = await fs2.readFile(path2.join(pluginRoot, filename), "utf-8");
        }
        if (!csvText.trim()) {
          return {
            isError: true,
            content: [{ type: "text", text: t2("\uBE44\uC5B4 \uC788\uB294 CSV\uC785\uB2C8\uB2E4. Fit&Meal\uC5D0\uC11C \uB0B4\uBCF4\uB0B8 CSV\uB97C \uC120\uD0DD\uD574 \uC8FC\uC138\uC694.", "The CSV is empty. Choose a CSV exported from Fit&Meal.") }]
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
      description: "Makes one of the saved datasets the active one.",
      inputSchema: z3.object({ datasetId: z3.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const { result: found } = await store.updateState((state) => {
        if (!state.datasets.some((d) => d.id === datasetId)) return false;
        state.activeDatasetId = datasetId;
        return true;
      });
      if (!found) {
        return { isError: true, content: [{ type: "text", text: t2("\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "Dataset not found.") }] };
      }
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
      description: "Saves the coaching profile (user-profile.md). Form mode sends profile (structured fields) + memos (per-section notes); markdown mode sends the raw profileMarkdown. On a YAML syntax error or invalid field values the existing file is kept and an error is returned.",
      inputSchema: z3.object({
        profileMarkdown: z3.string().optional(),
        profile: z3.record(z3.string(), z3.unknown()).optional(),
        memos: z3.record(z3.string(), z3.string()).optional()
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
        return fail(t2("profile/memos(\uD3FC \uBAA8\uB4DC) \uB610\uB294 profileMarkdown(\uB9C8\uD06C\uB2E4\uC6B4 \uBAA8\uB4DC) \uC911 \uD558\uB098\uB9CC \uBCF4\uB0B4\uC57C \uD569\uB2C8\uB2E4.", "Send either profile/memos (form mode) or profileMarkdown (markdown mode), not both."));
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
            text: warnings.length ? t2(`\uD504\uB85C\uD544\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4. \uD655\uC778\uD560 \uC810: ${warnings.join(" / ")}`, `Profile saved. Please check: ${warnings.join(" / ")}`) : t2("\uD504\uB85C\uD544\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4.", "Profile saved.")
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
      description: "Persists UI preferences: theme (system | light | dark), AI briefing model and effort, wide-screen sidebar (expanded | rail), overview mode (glance | detail) and detail tab.",
      inputSchema: z3.object({
        theme: z3.enum(["system", "light", "dark"]).optional(),
        autoAiBriefing: z3.boolean().optional(),
        briefingModel: z3.enum(["off", "flash", "pro"]).optional(),
        briefingEffort: z3.enum(["low", "medium", "high"]).optional(),
        sidebar: z3.enum(["expanded", "rail"]).optional(),
        overviewMode: z3.enum(["glance", "detail"]).optional(),
        detailTab: z3.enum(["workout", "diet", "comprehensive"]).optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const { state } = await store.updateState((s) => {
        if (args.theme) s.theme = args.theme;
        if (args.briefingModel) {
          s.briefingModel = args.briefingModel;
          s.autoAiBriefing = args.briefingModel !== "off";
        } else if (typeof args.autoAiBriefing === "boolean") {
          s.autoAiBriefing = args.autoAiBriefing;
          s.briefingModel = args.autoAiBriefing ? s.briefingModel === "off" ? "flash" : s.briefingModel : "off";
        }
        if (args.briefingEffort) {
          s.briefingEffort = args.briefingEffort;
        }
        if (args.sidebar) {
          s.sidebar = args.sidebar;
        }
        if (args.overviewMode) s.overviewMode = args.overviewMode;
        if (args.detailTab) s.detailTab = args.detailTab;
      });
      return {
        content: [{ type: "text", text: t2("\uD658\uACBD\uC124\uC815\uC774 \uC800\uC7A5\uB418\uC5C8\uC2B5\uB2C8\uB2E4.", "Preferences saved.") }],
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
    "fitnmeal_set_language",
    {
      title: "Set Workbench Language",
      description: "Sets the workbench language (auto | ko | en) and reports the UI's locale, which resolves auto. Returns the full workbench payload, re-analyzed in the new language when it changed.",
      inputSchema: z3.object({
        language: z3.enum(["auto", "ko", "en"]).optional(),
        uiLocale: z3.string().max(35).optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const payload = await store.runExclusive(async () => {
        const state = await store.readState();
        if (args.language) state.language = args.language;
        if (args.uiLocale) state.uiLocale = args.uiLocale;
        await store.writeState(state);
        return store.buildUiPayload();
      });
      return {
        content: [{ type: "text", text: makeTextSummary(payload) }],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_get_briefing",
    {
      title: "Get Dataset AI Briefing",
      description: "Returns the AI chart-notes and conclusions briefing JSON saved for a dataset.",
      inputSchema: z3.object({ datasetId: z3.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const briefing = await store.readBriefing(datasetId);
      return {
        content: [{ type: "text", text: briefing ? t2("\uBE0C\uB9AC\uD551 \uC900\uBE44 \uC644\uB8CC", "Briefing ready") : t2("\uBE0C\uB9AC\uD551 \uC0DD\uC131 \uB300\uAE30 \uC911", "Waiting for the briefing") }],
        structuredContent: { datasetId, ready: Boolean(briefing), briefing }
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_delete_dataset",
    {
      title: "Delete Dataset",
      description: "Removes a loaded dataset from the list and deletes the workbench's copy of the CSV, its analysis summary and AI briefing. The original CSV file and saved insights stay.",
      inputSchema: z3.object({ datasetId: z3.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ datasetId }) => {
      const removed = await store.deleteDataset(datasetId);
      if (!removed) {
        return { isError: true, content: [{ type: "text", text: t2("\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "Dataset not found.") }] };
      }
      const payload = await store.buildUiPayload();
      return {
        content: [{ type: "text", text: t2("\uB370\uC774\uD130\uC14B\uC774 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4.", "Dataset deleted.") }],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_update_commitment",
    {
      title: "Update Commitment",
      description: "Accepts a monthly commitment (accept: proposed \u2192 active, at most 3 a month), drops it (drop), or changes its target (edit_target).",
      inputSchema: z3.object({
        id: z3.string(),
        action: z3.enum(["accept", "drop", "edit_target"]),
        target: CommitmentTargetSchema.optional()
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      try {
        const updated = await store.updateCommitment(args);
        const payload = await store.buildUiPayload();
        const verb = {
          accept: t2("\uC57D\uC18D\uC73C\uB85C \uB2F4\uC558\uC2B5\uB2C8\uB2E4", "Added as a commitment"),
          drop: t2("\uADF8\uB9CC\uB480\uC2B5\uB2C8\uB2E4", "Dropped"),
          edit_target: t2("\uBAA9\uD45C\uB97C \uBC14\uAFE8\uC2B5\uB2C8\uB2E4", "Target changed")
        }[args.action];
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
      description: "Adds a coach pick from the glance view as an active commitment for next month in one click. The target comes from the metric's default rule; the 3-a-month limit applies. Only possible from the latest month's data.",
      inputSchema: z3.object({
        metric: z3.string().describe("metric from review.suggested_metrics"),
        reason: z3.string().optional().describe("reason from review.suggested_metrics (for the why text)")
      }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const review = await store.readReview(activeMeta);
      const fail = (text) => ({ isError: true, content: [{ type: "text", text }] });
      if (!activeMeta?.month || !review || review.error)
        return fail(t2("\uC774 \uB370\uC774\uD130\uC758 \uC6D4\uAC04 \uAE30\uB85D\uC774 \uC5C6\uC5B4 \uC57D\uC18D\uC744 \uB2F4\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4.", "This data has no monthly record, so no commitment can be added."));
      if (review.is_latest_month === false) {
        const latest = review.history_months?.at(-1);
        return fail(t2(`\uC57D\uC18D\uC740 \uAC00\uC7A5 \uCD5C\uADFC \uB2EC(${monthLabel(latest)}) \uB370\uC774\uD130\uC5D0\uC11C \uB2F4\uC744 \uC218 \uC788\uC2B5\uB2C8\uB2E4.`, `Commitments can only be added from the latest month's data (${monthLabel(latest)}).`));
      }
      try {
        const { added, errors } = await store.adoptSuggestion(args.metric, activeMeta.month, args.reason);
        if (!added.length) return fail(String(errors[0]?.error ?? t2("\uC57D\uC18D\uC744 \uB2F4\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "Couldn't add the commitment.")));
        const payload = await store.buildUiPayload();
        const c = added[0];
        return {
          content: [
            {
              type: "text",
              text: t2(
                `${monthLabel(c.targetMonth)} \uC57D\uC18D\uC73C\uB85C \uB2F4\uC558\uC5B4\uC694: ${String(c.title)}. \uBAA9\uD45C \uC22B\uC790\uB294 \uC774\uB2EC\uC758 \uC57D\uC18D\uC5D0\uC11C \uBC14\uAFC0 \uC218 \uC788\uC5B4\uC694.`,
                `Added as a ${monthLabel(c.targetMonth)} commitment: ${String(c.title)}. You can change the target in Monthly commitments.`
              )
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
      description: "Saves the month's record again from the dataset's CSV. It overwrites even a saved record covering a longer period, so call it only after the user confirms.",
      inputSchema: z3.object({ datasetId: z3.string().optional().describe("Omit for the active dataset") }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async (args) => {
      const state = await store.readState();
      const targetId = args.datasetId || state.activeDatasetId;
      if (!targetId || !state.datasets.some((d) => d.id === targetId)) {
        return { isError: true, content: [{ type: "text", text: t2("\uD574\uB2F9 \uB370\uC774\uD130\uC14B\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC2B5\uB2C8\uB2E4.", "Dataset not found.") }] };
      }
      try {
        const review = await store.writeDatasetHistory(targetId, true);
        const payload = await store.buildUiPayload();
        return {
          content: [{ type: "text", text: t2(`${monthLabel(review?.month)} \uC6D4\uAC04 \uAE30\uB85D\uC744 \uC774 CSV \uAE30\uC900\uC73C\uB85C \uB2E4\uC2DC \uC800\uC7A5\uD588\uC2B5\uB2C8\uB2E4.`, `Saved the ${monthLabel(review?.month)} monthly record again from this CSV.`) }],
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
      description: "Resets monthly snapshots and commitments. Nothing is deleted: the old records move to history.reset-<time> in the data folder.",
      inputSchema: z3.object({ confirm: z3.literal(true) }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async () => {
      const backup = await store.resetHistory();
      const payload = await store.buildUiPayload();
      return {
        content: [
          {
            type: "text",
            text: backup ? t2(`\uC6D4\uBCC4 \uAE30\uB85D\uACFC \uC57D\uC18D\uC744 \uCD08\uAE30\uD654\uD588\uC2B5\uB2C8\uB2E4. \uC774\uC804 \uAE30\uB85D\uC740 ${path2.basename(backup)}\uC5D0 \uBCF4\uAD00\uB429\uB2C8\uB2E4.`, `Monthly records and commitments were reset. The old records are kept in ${path2.basename(backup)}.`) : t2("\uCD08\uAE30\uD654\uD560 \uAE30\uB85D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.", "There are no records to reset.")
          }
        ],
        structuredContent: payload
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_get_insight_ids",
    {
      title: "Get Saved Insight IDs",
      description: "Returns the IDs of saved insights so the UI can check whether a new insight arrived without rebuilding the full workbench payload.",
      inputSchema: z3.object({}),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async () => {
      const state = await store.readState();
      const insightIds = state.insights.map((i) => i.id);
      return {
        content: [{ type: "text", text: `${insightIds.length}` }],
        structuredContent: {
          insightIds,
          latestId: insightIds[0] ?? null
        }
      };
    }
  );
  registerAppTool(
    server,
    "fitnmeal_delete_insight",
    {
      title: "Delete Saved Insight",
      description: "Deletes a saved insight card.",
      inputSchema: z3.object({ insightId: z3.string() }),
      _meta: { ui: { resourceUri: APP_URI, visibility: ["app"] } }
    },
    async ({ insightId }) => {
      await store.updateState((state) => {
        state.insights = state.insights.filter((item) => item.id !== insightId);
      });
      const payload = await store.buildUiPayload("insights");
      return {
        content: [{ type: "text", text: t2("\uC778\uC0AC\uC774\uD2B8\uAC00 \uC0AD\uC81C\uB418\uC5C8\uC2B5\uB2C8\uB2E4.", "Insight deleted.") }],
        structuredContent: payload
      };
    }
  );
  server.registerTool(
    "fitnmeal_get_active_context",
    {
      title: "Get Active Fit&Meal Context",
      description: "Returns the analysis JSON of the CSV active in the Fit&Meal workbench, the user profile, recent insights, the monthly review (monthlyReview: last month's grades, monthly trends, goal pace, candidate commitments), the metrics usable for commitments (metricCatalog), and workbenchLanguage (ko | en): write everything you save back in that language. Call it first when handling an analysis request from the workbench. Categories in the JSON are codes (late_night, tired, shoulder, ...); write them as plain words.",
      inputSchema: z3.object({
        persona: z3.enum(["trainer", "nutrition", "overview"]).optional(),
        focusAreas: z3.array(z3.string()).optional()
      })
    },
    async (args) => {
      const state = await store.readState();
      const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
      const [analysis, profileInfo] = await Promise.all([
        activeMeta ? store.readAnalysis(activeMeta.id) : Promise.resolve(null),
        store.readProfileParsed()
      ]);
      const { markdown: profileMarkdown, profile, issues: profileIssues } = profileInfo;
      if (!activeMeta || !analysis) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  hasActiveDataset: false,
                  workbenchLanguage: store.lang,
                  message: "No CSV is loaded in the workbench. Upload one in the side panel, or run scripts/analyze_csv.py on a local file path.",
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
      const [briefing, monthlyReview, metricCatalog] = await Promise.all([
        store.readBriefing(activeMeta.id),
        store.readReview(activeMeta),
        store.metricCatalog()
      ]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                hasActiveDataset: true,
                workbenchLanguage: store.lang,
                hasBriefing: Boolean(briefing),
                requestedPersona: args.persona ?? null,
                requestedFocusAreas: args.focusAreas ?? [],
                activeDataset: activeMeta,
                profileMarkdown,
                profile,
                profileIssues,
                analysis,
                monthlyReview,
                metricCatalog,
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
      description: "Saves the agent's coaching insight and suggested follow-up questions to the workbench, in workbenchLanguage. Then call open_fitnmeal_workbench(tab='insights') to show the card in the open side panel right away.",
      inputSchema: z3.object({
        persona: z3.enum(["trainer", "nutrition", "overview"]),
        title: z3.string().describe("A title that reads at a glance"),
        summary: z3.string().describe("2\u20133 sentence summary"),
        highlights: z3.array(z3.string()).min(1).max(6).describe("3\u20135 key-point bullets"),
        markdown: z3.string().describe("The full coaching text with specific numbers and prescriptions"),
        followUpQuestions: z3.array(z3.string()).min(1).max(5).describe("2\u20134 suggested questions the user could ask next about this result"),
        contextSnippet: z3.string().optional().describe("Summary of key numbers and hypotheses attached as chat context for follow-up questions"),
        commitments: z3.array(CommitmentInputSchema).max(3).optional().describe(
          "1\u20133 measurable commitment proposals for next month, only with metricCatalog metrics. Saved as proposed; the user picks which to keep in the workbench. Saved only for the latest month's data."
        )
      })
    },
    async (args) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const activeMeta = state.datasets.find((d) => d.id === state.activeDatasetId) ?? null;
        const snippet = args.contextSnippet?.trim() || `[${args.persona}] ${args.title}
${t2("\uC694\uC57D", "Summary")}: ${args.summary}
${t2("\uD575\uC2EC", "Key points")}:
${args.highlights.map((h) => `- ${h}`).join("\n")}`;
        const item = {
          id: `ins-${Date.now().toString(36)}-${crypto2.randomBytes(2).toString("hex")}`,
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
        const notes = [];
        if (args.commitments?.length) {
          const review = await store.readReview(activeMeta);
          if (!activeMeta?.month || !review || review.error) {
            notes.push("The active dataset has no monthly record, so the commitment proposals weren't saved.");
          } else if (review.is_latest_month === false) {
            const latest = review.history_months?.at(-1);
            notes.push(`Commitment proposals are only saved from the latest month's data (${latest}); these weren't saved.`);
          } else {
            const items = args.commitments.map((c) => ({ ...c, persona: args.persona, insightId: item.id }));
            const { added, errors } = await store.proposeCommitments(items, activeMeta.month);
            if (added.length) {
              notes.push(`Saved ${added.length} commitment proposal(s); the user picks which to keep in the workbench.`);
            }
            for (const e of errors) {
              const idx = typeof e.index === "number" ? ` #${e.index + 1}` : "";
              notes.push(`Commitment proposal${idx} rejected: ${String(e.error)}`);
            }
          }
        }
        const latestState = await store.readState();
        latestState.insights = [item, ...latestState.insights].slice(0, 20);
        await store.writeState(latestState);
        return {
          content: [
            {
              type: "text",
              text: [
                `Insight '${item.title}' saved to the workbench (id: ${item.id}). Call open_fitnmeal_workbench(tab="insights") to update the side panel right away.`,
                ...notes
              ].join("\n")
            }
          ]
        };
      });
    }
  );
  server.registerTool(
    "fitnmeal_get_history",
    {
      title: "Get Fit&Meal Monthly History",
      description: "Returns multi-month metric trends and past commitments from the saved monthly records. Use it for questions like 'How did my shoulder 1RM go over the last 3 months?' or 'How many commitments did I keep?'. Metric IDs follow metricCatalog.",
      inputSchema: z3.object({
        months: z3.number().int().min(1).max(24).optional().describe("\uCD5C\uADFC \uBA87 \uB2EC (\uAE30\uBCF8 6)"),
        metrics: z3.array(z3.string()).max(12).optional().describe("Metric IDs (omit for weight, workouts, meal score, late-night snacks, note coverage)")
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
      description: "Saves to a CSV dataset the glance view's one-line conclusion and card lines (glance), and for the three detail tabs (workout, diet, weight) the per-section notes (explain: what \xB7 why \xB7 next) and coach conclusions (1\u20133). Write them in workbenchLanguage. Empty slots are filled with the workbench's rule-based text.",
      inputSchema: z3.object({
        datasetId: z3.string().optional().describe("Target dataset ID (omit for the active dataset)"),
        glance: GlanceSchema.optional().describe("The glance view's one-line conclusion and the weight, workout and diet card lines"),
        comprehensive: viewStorySchema(EXPLAIN_KEYS.comprehensive).describe(
          `Weight tab: conclusions + explain(${EXPLAIN_KEYS.comprehensive.join(", ")})`
        ),
        workout: viewStorySchema(EXPLAIN_KEYS.workout).describe(`Workout tab: conclusions + explain(${EXPLAIN_KEYS.workout.join(", ")})`),
        diet: viewStorySchema(EXPLAIN_KEYS.diet).describe(`Diet tab: conclusions + explain(${EXPLAIN_KEYS.diet.join(", ")})`)
      })
    },
    async (args) => {
      return store.runExclusive(async () => {
        const state = await store.readState();
        const targetId = args.datasetId || state.activeDatasetId;
        if (!targetId) {
          return {
            isError: true,
            content: [{ type: "text", text: "There's no active dataset, so the briefing can't be saved." }]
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
                `AI briefing saved for dataset ${saved.datasetId}. The workbench UI updates automatically.`,
                ignored.length ? `Unknown explain keys were ignored: ${ignored.join(", ")}` : ""
              ].filter(Boolean).join("\n")
            }
          ]
        };
      });
    }
  );
}

// mcp-server/src/server.ts
function parseCliArgs(argv) {
  const selfDir = path3.dirname(fileURLToPath(import.meta.url));
  const inferredRoot = path3.resolve(selfDir, "../..");
  let pluginRoot = process.env.PLUGIN_ROOT || inferredRoot;
  let dataDir = process.env.PLUGIN_DATA || path3.join(pluginRoot, ".fitnmeal-data");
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
  const resolvedRoot = existsSync2(pluginRoot) ? realpathSync(pluginRoot) : path3.resolve(pluginRoot);
  return {
    pluginRoot: resolvedRoot,
    dataDir: path3.resolve(dataDir),
    profilePath: profilePath ? path3.resolve(profilePath) : null
  };
}
async function main() {
  const { pluginRoot, dataDir, profilePath } = parseCliArgs(process.argv.slice(2));
  const store = new WorkbenchStore(pluginRoot, dataDir, profilePath);
  await store.ensureInitialized();
  try {
    const pruned = await store.pruneOrphanDatasetFiles();
    if (pruned > 0) console.error(`[fitnmeal] removed ${pruned} dataset file(s) no longer listed.`);
  } catch (err) {
    console.error("[fitnmeal] dataset file cleanup failed:", err);
  }
  const server = new McpServer({
    name: "fit-n-meal-coach",
    version: "0.2.0"
  });
  registerWorkbenchResourcesAndTools(server, store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  store.backfillHistory().then((n) => {
    if (n > 0) console.error(`[fitnmeal] saved monthly records for ${n} existing dataset(s).`);
  }).catch((err) => console.error("[fitnmeal] monthly record backfill failed:", err));
}
main().catch((err) => {
  console.error("[fitnmeal-mcp] fatal:", err);
  process.exit(1);
});
