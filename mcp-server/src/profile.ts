/**
 * Structured coaching profile (`user-profile.md`).
 *
 * File format: optional YAML frontmatter (structured fields, read by the workbench and analysis)
 * followed by a markdown body (free-form memos per section, read by humans and agents).
 *
 *   ---
 *   schema: 1
 *   body: { height_cm: 180, goal: lean_gain, ... }
 *   ...
 *   ---
 *   # Fit&Meal 개인 코칭 프로필
 *   ## 1. 신체 · 목표
 *   (memo)
 *
 * Design rules:
 * - Every field is optional. A file without frontmatter (the pre-schema format) is valid: its body is
 *   kept as memos, nothing is lost.
 * - Parsing is lenient: a field with an invalid value is dropped from `profile` and reported in
 *   `issues`, but the file is left as the user wrote it. Only YAML *syntax* errors are fatal.
 * - Unknown keys are preserved across structured saves, so hand-added data is never discarded.
 */
import { isScalar, parseDocument, stringify, visit, YAMLParseError, type Document } from "yaml";
import { z } from "zod";
import {
  PROFILE_BOUNDS,
  PROFILE_GOALS,
  PROFILE_METRIC_SCALES,
  PROFILE_SCHEMA_VERSION,
  PROFILE_SECTION_KEYS,
  PROFILE_SKIN_STATUSES,
  type CoachingProfile,
  type MemoKey,
  type NumericBounds,
  type ProfileMemos,
  type ProfileSectionKey,
} from "../../shared/profileSchema.js";

export {
  PROFILE_SCHEMA_VERSION,
  PROFILE_SECTION_KEYS,
  type CoachingProfile,
  type MemoKey,
  type ProfileMemos,
  type ProfileSectionKey,
};

/** Language of the messages and of the headings written into the file; the server sets it. */
let lang: "ko" | "en" = "ko";
export function setProfileLanguage(next: "ko" | "en"): void {
  lang = next;
}
const t = (ko: string, en: string): string => (lang === "ko" ? ko : en);

/** zod can't build a message per call, so the range refinement reports this code, translated in extractProfile. */
const RANGE_ORDER = "range_order";

const nonEmptyStrings = z.array(z.string().trim().min(1)).max(PROFILE_BOUNDS.max_list_items);
const intInBounds = (b: NumericBounds) => z.number().int().min(b.min).max(b.max);
const range = (b: NumericBounds) =>
  z
    .tuple([z.number().min(b.min).max(b.max), z.number().min(b.min).max(b.max)])
    .refine(([a, c]) => a <= c, { message: RANGE_ORDER });

/** Field schemas per section. Kept flat so each field validates (and fails) independently. */
const SECTION_FIELDS = {
  body: {
    height_cm: z.number().min(PROFILE_BOUNDS.height_cm.min).max(PROFILE_BOUNDS.height_cm.max),
    goal: z.enum(PROFILE_GOALS),
    target_weight_kg: range(PROFILE_BOUNDS.target_weight_kg),
    focus: nonEmptyStrings,
  },
  training: {
    days_per_week: intInBounds(PROFILE_BOUNDS.days_per_week),
    session_min: range(PROFILE_BOUNDS.session_min),
    equipment: nonEmptyStrings,
    split: intInBounds(PROFILE_BOUNDS.split),
    limits: nonEmptyStrings,
  },
  skin: {
    areas: nonEmptyStrings,
    type: z.string().trim().min(1).max(PROFILE_BOUNDS.skin_type_max_len),
    status: z.enum(PROFILE_SKIN_STATUSES),
  },
  condition: {
    triggers: nonEmptyStrings,
  },
  diet: {
    restrictions: nonEmptyStrings,
    fixed_meals: nonEmptyStrings,
    improve: nonEmptyStrings,
  },
  daily_log: {
    metrics: z
      .array(
        z.object({
          key: z.string().trim().min(1).max(PROFILE_BOUNDS.metric_key_max_len),
          label: z.string().trim().min(1).max(PROFILE_BOUNDS.metric_label_max_len).optional(),
          scale: z.enum(PROFILE_METRIC_SCALES),
        }),
      )
      .max(PROFILE_BOUNDS.max_metrics),
  },
} as const;

type SectionFields = typeof SECTION_FIELDS;
type InferredProfile = {
  [S in keyof SectionFields]?: { [F in keyof SectionFields[S]]?: z.infer<SectionFields[S][F]> };
};
// Compile-time check: SECTION_FIELDS and shared/profileSchema.ts stay strictly identical.
type _AssertProfileMatch = InferredProfile extends CoachingProfile
  ? CoachingProfile extends InferredProfile
    ? true
    : never
  : never;
const _profileMatchCheck: _AssertProfileMatch = true;
void _profileMatchCheck;

/** Body sections, numbered like the pre-schema profile so its "## N." headings map onto them. */
export const MEMO_SECTIONS: Array<{ key: MemoKey; heading: [ko: string, en: string] }> = [
  { key: "body", heading: ["1. 신체 · 목표", "1. Body · goal"] },
  { key: "training", heading: ["2. 운동 환경", "2. Training"] },
  { key: "skin", heading: ["3. 피부 · 컨디션", "3. Skin · condition"] },
  { key: "diet", heading: ["4. 식단", "4. Diet"] },
  { key: "daily_log", heading: ["5. 일일 기록 형식", "5. Daily log format"] },
];
/** The "extra" heading, in either language (the file may have been written in the other one). */
const EXTRA_HEADINGS: [ko: string, en: string] = ["기타 메모", "Other notes"];

export interface ParsedProfile {
  profile: CoachingProfile;
  memos: ProfileMemos;
  hasFrontmatter: boolean;
  /** Non-fatal problems: invalid field values (dropped from `profile`), unexpected shapes. */
  issues: string[];
}

export class ProfileSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number | null,
  ) {
    super(message);
    this.name = "ProfileSyntaxError";
  }
}

const FRONTMATTER_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function splitFrontmatter(markdown: string): { yamlText: string | null; body: string; yamlStartLine: number } {
  const m = FRONTMATTER_RE.exec(markdown);
  if (!m) return { yamlText: null, body: markdown, yamlStartLine: 0 };
  return { yamlText: m[1], body: markdown.slice(m[0].length), yamlStartLine: 2 };
}

function parseYamlDoc(yamlText: string, lineOffset: number): Document {
  const doc = parseDocument(yamlText, { prettyErrors: true });
  const err = doc.errors[0];
  if (err) {
    const line = err instanceof YAMLParseError && err.linePos ? err.linePos[0].line + lineOffset - 1 : null;
    throw new ProfileSyntaxError(
      t(
        `프로필 frontmatter(YAML) 문법 오류${line ? ` (${line}번째 줄)` : ""}: ${err.message.split("\n")[0]}`,
        `Profile frontmatter (YAML) syntax error${line ? ` (line ${line})` : ""}: ${err.message.split("\n")[0]}`,
      ),
      line,
    );
  }
  return doc;
}

/** Splits the body into memos. `## N.` headings (old and new titles alike) map to section N. */
function parseMemos(body: string): ProfileMemos {
  const memos: ProfileMemos = {};
  const extra: string[] = [];
  let current: MemoKey | null = null;
  let buffer: string[] = [];
  const flush = () => {
    const text = buffer.join("\n").trim();
    if (text) {
      if (current) memos[current] = memos[current] ? `${memos[current]}\n\n${text}` : text;
      else extra.push(text);
    }
    buffer = [];
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^#\s/.test(line)) continue; // document title, regenerated on save
    const heading = /^##\s+(\d+)\s*[.)]?/.exec(line);
    if (heading) {
      flush();
      current = MEMO_SECTIONS[Number(heading[1]) - 1]?.key ?? null;
      if (!current) buffer.push(line); // unknown numbered heading: keep it verbatim in extra
      continue;
    }
    if (/^##\s+/.test(line) && EXTRA_HEADINGS.includes(line.replace(/^##\s+/, "").trim())) {
      flush(); // our own "extra" heading: its content goes to memos.extra, the heading is regenerated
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

/** Validates each known field on its own; invalid ones are dropped and reported. */
function extractProfile(raw: unknown, issues: string[]): CoachingProfile {
  const profile: CoachingProfile = {};
  if (raw === null || raw === undefined) return profile;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    issues.push(t("frontmatter는 `키: 값` 형태여야 합니다.", "The frontmatter must be `key: value` pairs."));
    return profile;
  }
  const root = raw as Record<string, unknown>;
  if (root.schema !== undefined && root.schema !== PROFILE_SCHEMA_VERSION) {
    issues.push(
      t(
        `알 수 없는 프로필 schema 버전(${String(root.schema)})입니다. 읽을 수 있는 필드만 사용합니다.`,
        `Unknown profile schema version (${String(root.schema)}); only the fields that can be read are used.`,
      ),
    );
  }
  for (const section of PROFILE_SECTION_KEYS) {
    const value = root[section];
    if (value === undefined || value === null) continue;
    if (typeof value !== "object" || Array.isArray(value)) {
      issues.push(`${section}: ${t("하위 항목을 가진 객체여야 합니다.", "must be an object with fields.")}`);
      continue;
    }
    const fields = SECTION_FIELDS[section] as Record<string, z.ZodType>;
    const out: Record<string, unknown> = {};
    for (const [field, schema] of Object.entries(fields)) {
      const fv = (value as Record<string, unknown>)[field];
      if (fv === undefined || fv === null) continue;
      const res = schema.safeParse(fv);
      if (res.success) out[field] = res.data;
      else {
        const raw = res.error.issues[0]?.message;
        const msg =
          raw === RANGE_ORDER
            ? t("범위의 앞 값이 뒤 값보다 클 수 없습니다", "the first value can't be larger than the second")
            : raw ?? t("올바르지 않은 값", "invalid value");
        issues.push(`${section}.${field}: ${msg} ${t("(무시됨)", "(ignored)")}`);
      }
    }
    if (Object.keys(out).length) (profile as Record<string, unknown>)[section] = out;
  }
  return profile;
}

/** Throws ProfileSyntaxError on broken YAML; everything else is reported in `issues`. */
export function parseProfileMarkdown(markdown: string): ParsedProfile {
  const { yamlText, body, yamlStartLine } = splitFrontmatter(markdown);
  const issues: string[] = [];
  let profile: CoachingProfile = {};
  if (yamlText !== null) {
    const doc = parseYamlDoc(yamlText, yamlStartLine);
    profile = extractProfile(doc.toJS(), issues);
  }
  return { profile, memos: parseMemos(body), hasFrontmatter: yamlText !== null, issues };
}

/** Strict validation for structured saves from the form: any invalid field rejects the save. */
/**
 * Optional `body.pace_pct_per_week: [min, max]` (monthly review goal pace override). Read straight from
 * the frontmatter because it is deliberately not in SECTION_FIELDS: unknown keys survive form saves
 * (serializeProfile carries them over), while a known field the form doesn't edit would be dropped.
 */
export function readPaceOverride(markdown: string): [number, number] | null {
  try {
    const { yamlText, yamlStartLine } = splitFrontmatter(markdown);
    if (yamlText === null) return null;
    const js = parseYamlDoc(yamlText, yamlStartLine).toJS() as { body?: { pace_pct_per_week?: unknown } } | null;
    const res = range(PROFILE_BOUNDS.pace_pct_per_week).safeParse(js?.body?.pace_pct_per_week);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export function validateProfileStrict(input: unknown): { profile: CoachingProfile; issues: string[] } {
  const issues: string[] = [];
  const profile = extractProfile(input, issues);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const key of Object.keys(input as object)) {
      if (key !== "schema" && !PROFILE_SECTION_KEYS.includes(key as ProfileSectionKey)) {
        issues.push(`${t("알 수 없는 섹션", "Unknown section")}: ${key}`);
      }
    }
  }
  return { profile, issues };
}

/** Short arrays of scalars (ranges, chip lists) read better inline: `[68, 71]`. */
function compactFlowLists(doc: Document): void {
  visit(doc, {
    Seq(_, node) {
      if (node.items.length <= 8 && node.items.every((item) => isScalar(item))) node.flow = true;
    },
  });
}

/**
 * Builds the file from structured fields + memos. When `previousMarkdown` is given, keys this
 * schema doesn't know (top-level and inside known sections) are carried over unchanged.
 */
export function serializeProfile(
  profile: CoachingProfile,
  memos: ProfileMemos,
  previousMarkdown?: string,
): string {
  let preserved: Record<string, unknown> = {};
  if (previousMarkdown) {
    try {
      const { yamlText, yamlStartLine } = splitFrontmatter(previousMarkdown);
      if (yamlText !== null) {
        const js = parseYamlDoc(yamlText, yamlStartLine).toJS();
        if (js && typeof js === "object" && !Array.isArray(js)) preserved = js as Record<string, unknown>;
      }
    } catch {
      // A broken previous file has nothing reliable to preserve.
    }
  }

  const out: Record<string, unknown> = { schema: PROFILE_SCHEMA_VERSION };
  for (const section of PROFILE_SECTION_KEYS) {
    const known = Object.keys(SECTION_FIELDS[section]);
    const prev = preserved[section];
    const unknownFields =
      prev && typeof prev === "object" && !Array.isArray(prev)
        ? Object.fromEntries(Object.entries(prev as Record<string, unknown>).filter(([k]) => !known.includes(k)))
        : {};
    const merged = { ...unknownFields, ...((profile[section] as Record<string, unknown> | undefined) ?? {}) };
    if (Object.keys(merged).length) out[section] = merged;
  }
  for (const [key, value] of Object.entries(preserved)) {
    if (key !== "schema" && !PROFILE_SECTION_KEYS.includes(key as ProfileSectionKey)) out[key] = value;
  }

  const doc = parseDocument(stringify(out));
  compactFlowLists(doc);
  const yamlText = doc.toString({ lineWidth: 0 }).trimEnd();

  const bodyParts = [t("# Fit&Meal 개인 코칭 프로필", "# Fit&Meal coaching profile")];
  for (const { key, heading } of MEMO_SECTIONS) {
    bodyParts.push(`## ${t(...heading)}\n${memos[key]?.trim() ?? ""}`.trimEnd());
  }
  if (memos.extra?.trim()) bodyParts.push(`## ${t(...EXTRA_HEADINGS)}\n${memos.extra.trim()}`);
  return `---\n${yamlText}\n---\n\n${bodyParts.join("\n\n")}\n`;
}
