/**
 * Profile editing screen (6-2). Mirrors the server schema in mcp-server/src/profile.ts.
 *
 * Editing happens on a draft copy of the payload. Typing updates the draft without re-rendering
 * (so the caret never jumps); structural changes (chips, segments, metrics) re-render and the
 * caller restores focus via `data-focus-key`. Saving and navigation guards live in main.ts.
 */
import { icons } from "./icons";

/* ─── Types (mirror of the server schema) ───────────────────── */

export type MetricScale = "1-5" | "h" | "yn";
export interface Metric {
  key: string;
  label?: string;
  scale: MetricScale;
}
export interface ProfileData {
  body?: { height_cm?: number; goal?: string; target_weight_kg?: [number, number]; focus?: string[] };
  training?: {
    days_per_week?: number;
    session_min?: [number, number];
    equipment?: string[];
    split?: number;
    limits?: string[];
  };
  skin?: { areas?: string[]; type?: string; status?: string };
  condition?: { triggers?: string[] };
  diet?: { restrictions?: string[]; fixed_meals?: string[]; improve?: string[] };
  daily_log?: { metrics?: Metric[] };
}
export type MemoKey = "body" | "training" | "skin" | "diet" | "daily_log";
export type Memos = Partial<Record<MemoKey | "extra", string>>;
export type SectionId = MemoKey;

export interface ProfileDraft {
  profile: ProfileData;
  memos: Memos;
  /** File text the draft was created from; a different payload text means an outside edit. */
  baseMarkdown: string;
  hasFrontmatter: boolean;
  mode: "form" | "markdown";
  markdownText: string;
  dirty: boolean;
  /** Raw text of number/range inputs, so half-typed or invalid values survive a re-render. */
  raw: Record<string, string>;
  /** Field errors keyed by path ("training.days_per_week"); `_general` for the rest. */
  errors: Record<string, string>;
  externalChange: boolean;
  /** Narrow layout: which section cards are expanded. */
  openSections: Set<SectionId>;
  /** Labels of fields filled by "메모에서 값 가져오기", shown until the next save. */
  imported: string[] | null;
  /** Set when a copy to the clipboard failed and the text was selected instead. */
  copyFallback: boolean;
  saving: boolean;
  /** Values in the file the server could not use (hand-edited, out of range): shown, not blocking. */
  fileIssues: string[];
}

export interface ProfileSource {
  profile?: ProfileData;
  profileMemos?: Memos;
  profileMarkdown?: string;
  profileHasFrontmatter?: boolean;
  profileIssues?: string[];
}

export function createDraft(src: ProfileSource): ProfileDraft {
  return {
    profile: structuredClone(src.profile ?? {}),
    memos: { ...(src.profileMemos ?? {}) },
    baseMarkdown: src.profileMarkdown ?? "",
    hasFrontmatter: Boolean(src.profileHasFrontmatter),
    mode: "form",
    markdownText: src.profileMarkdown ?? "",
    dirty: false,
    raw: {},
    errors: {},
    externalChange: false,
    openSections: new Set<SectionId>(["body"]),
    imported: null,
    copyFallback: false,
    saving: false,
    fileIssues: src.profileIssues ?? [],
  };
}

/* ─── Vocabulary: presets are stored as stable keys, shown in Korean. Custom chips store text as-is. */

type Option = readonly [value: string, label: string];

const GOALS: Option[] = [
  ["cut", "감량"],
  ["maintain", "유지"],
  ["lean_gain", "린매스업"],
  ["bulk", "벌크업"],
];
const FOCUS: Option[] = [
  ["shoulder", "어깨"],
  ["chest", "가슴"],
  ["back", "등"],
  ["legs", "하체"],
  ["arms", "팔"],
  ["core", "코어"],
];
const EQUIPMENT: Option[] = [
  ["machine", "머신"],
  ["cable", "케이블"],
  ["smith", "스미스"],
  ["free_weight", "프리웨이트"],
  ["bodyweight", "맨몸"],
];
const SPLITS: Option[] = [
  ["1", "무분할"],
  ["2", "2분할"],
  ["3", "3분할"],
  ["4", "4분할"],
  ["5", "5분할"],
];
const DAYS: Option[] = ["1", "2", "3", "4", "5", "6", "7"].map((d) => [d, `${d}회`] as const);
const LIMITS: Option[] = [
  ["무릎", "무릎"],
  ["허리", "허리"],
  ["어깨 관절", "어깨 관절"],
  ["손목", "손목"],
];
const SKIN_AREAS: Option[] = [
  ["hand", "손"],
  ["face", "얼굴"],
  ["neck", "목"],
  ["inner_elbow", "팔 안쪽"],
  ["legs", "다리"],
];
const SKIN_STATUS: Option[] = [
  ["stable", "안정"],
  ["watch", "주의"],
  ["flare", "악화"],
];
const TRIGGERS: Option[] = [
  ["sleep_debt", "수면 부족"],
  ["stress", "스트레스"],
  ["late_wakeup", "주말 늦잠"],
  ["alcohol", "음주"],
  ["late_snack", "야식"],
  ["dairy", "유제품"],
  ["flour", "밀가루"],
];
const RESTRICTIONS: Option[] = [
  ["유제품", "유제품"],
  ["견과류", "견과류"],
  ["갑각류", "갑각류"],
  ["글루텐", "글루텐"],
];
const IMPROVE: Option[] = [
  ["fiber", "식이섬유"],
  ["late_snack", "야식 줄이기"],
  ["snack_rhythm", "간식 리듬"],
  ["protein", "단백질"],
  ["sodium", "나트륨"],
  ["refined_carb", "정제 탄수"],
];
const SKIN_TYPES = ["습진", "아토피", "건선", "두드러기", "여드름"];

const SCALE_LABEL: Record<MetricScale, string> = { "1-5": "1–5점", h: "시간(h)", yn: "O / X" };

function labelOf(options: readonly Option[], value: string): string {
  return options.find(([v]) => v === value)?.[1] ?? value;
}

/** Daily-log presets. The skin metric's label follows the first skin area ("손" → "손피부"). */
function presetMetrics(profile: ProfileData): Array<Metric & { label: string }> {
  const area = profile.skin?.areas?.[0];
  const skinLabel = area ? `${labelOf(SKIN_AREAS, area)}피부` : "피부";
  return [
    { key: "skin", label: skinLabel, scale: "1-5" },
    { key: "sleep", label: "수면", scale: "h" },
    { key: "stress", label: "스트레스", scale: "1-5" },
    { key: "fatigue", label: "피로", scale: "1-5" },
    { key: "alcohol", label: "음주", scale: "yn" },
  ];
}

/* ─── Path helpers ──────────────────────────────────────────── */

function getPath(profile: ProfileData, path: string): unknown {
  const [section, field] = path.split(".");
  return (profile as Record<string, Record<string, unknown> | undefined>)[section]?.[field];
}

/** Sets a value; `undefined`, empty strings and empty arrays remove the key (and an empty section). */
function setPath(profile: ProfileData, path: string, value: unknown): void {
  const [section, field] = path.split(".");
  const root = profile as Record<string, Record<string, unknown> | undefined>;
  const empty = value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
  if (empty) {
    if (root[section]) {
      delete root[section]![field];
      if (Object.keys(root[section]!).length === 0) delete root[section];
    }
    return;
  }
  root[section] = { ...(root[section] ?? {}), [field]: value };
}

/* ─── Field definitions ─────────────────────────────────────── */

type Field =
  | { kind: "number"; path: string; label: string; unit: string; min: number; max: number; step?: number }
  | { kind: "range"; path: string; label: string; unit: string; min: number; max: number; step?: number }
  | { kind: "segment"; path: string; label: string; options: Option[]; numeric?: boolean }
  | { kind: "chips"; path: string; label: string; options: Option[]; custom?: string }
  | { kind: "text"; path: string; label: string; suggestions?: string[]; placeholder?: string }
  | { kind: "weight" }
  | { kind: "metrics" };

const SECTIONS: Array<{ id: SectionId; title: string; fields: Field[] }> = [
  {
    id: "body",
    title: "신체 · 목표",
    fields: [
      { kind: "number", path: "body.height_cm", label: "키", unit: "cm", min: 100, max: 250 },
      { kind: "weight" },
      { kind: "segment", path: "body.goal", label: "목표 방향", options: GOALS },
      { kind: "range", path: "body.target_weight_kg", label: "목표 체중 범위", unit: "kg", min: 30, max: 250, step: 0.5 },
      { kind: "chips", path: "body.focus", label: "중점 부위", options: FOCUS, custom: "부위 직접 입력" },
    ],
  },
  {
    id: "training",
    title: "운동 환경",
    fields: [
      { kind: "segment", path: "training.days_per_week", label: "주당 운동 횟수", options: DAYS, numeric: true },
      { kind: "range", path: "training.session_min", label: "1회 운동 시간", unit: "분", min: 5, max: 300, step: 5 },
      { kind: "segment", path: "training.split", label: "분할 방식", options: SPLITS, numeric: true },
      { kind: "chips", path: "training.equipment", label: "주로 쓰는 장비", options: EQUIPMENT, custom: "장비 직접 입력" },
      { kind: "chips", path: "training.limits", label: "부상 · 주의 부위", options: LIMITS, custom: "부위 직접 입력" },
    ],
  },
  {
    id: "skin",
    title: "피부 · 컨디션",
    fields: [
      { kind: "chips", path: "skin.areas", label: "피부 이슈 부위", options: SKIN_AREAS, custom: "부위 직접 입력" },
      { kind: "text", path: "skin.type", label: "유형", suggestions: SKIN_TYPES, placeholder: "예: 습진" },
      { kind: "segment", path: "skin.status", label: "현재 상태", options: SKIN_STATUS },
      { kind: "chips", path: "condition.triggers", label: "알려진 트리거", options: TRIGGERS, custom: "트리거 직접 입력" },
    ],
  },
  {
    id: "diet",
    title: "식단",
    fields: [
      { kind: "chips", path: "diet.restrictions", label: "제약 (알레르기 · 비선호)", options: RESTRICTIONS, custom: "직접 입력" },
      { kind: "chips", path: "diet.fixed_meals", label: "유지할 고정 루틴", options: [], custom: "예: 평일 아침 닭가슴살" },
      { kind: "chips", path: "diet.improve", label: "개선 목표", options: IMPROVE, custom: "직접 입력" },
    ],
  },
  { id: "daily_log", title: "일일 기록 형식", fields: [{ kind: "metrics" }] },
];

/** Every field label by path, for error messages and the import summary. */
const FIELD_LABELS: Record<string, string> = Object.fromEntries(
  SECTIONS.flatMap((s) =>
    s.fields.flatMap((f) => ("path" in f ? [[f.path, f.label] as const] : [])).concat(
      s.id === "daily_log" ? [["daily_log.metrics", "기록할 항목"] as const] : [],
    ),
  ),
);

function sectionFilled(profile: ProfileData, id: SectionId): boolean {
  if (id === "skin") return Boolean(profile.skin || profile.condition);
  return Boolean(profile[id]);
}

export function sectionSummary(profile: ProfileData, id: SectionId): string {
  const parts: string[] = [];
  if (id === "body") {
    const b = profile.body ?? {};
    if (b.height_cm) parts.push(`${b.height_cm}cm`);
    if (b.goal) parts.push(labelOf(GOALS, b.goal));
    if (b.focus?.length) parts.push(b.focus.map((v) => labelOf(FOCUS, v)).join("/"));
  } else if (id === "training") {
    const t = profile.training ?? {};
    if (t.days_per_week) parts.push(`주 ${t.days_per_week}회`);
    if (t.session_min) parts.push(`${t.session_min[0]}–${t.session_min[1]}분`);
    if (t.equipment?.length) parts.push(t.equipment.map((v) => labelOf(EQUIPMENT, v)).join("/"));
  } else if (id === "skin") {
    const s = profile.skin ?? {};
    if (s.areas?.length) parts.push(s.areas.map((v) => labelOf(SKIN_AREAS, v)).join("/"));
    if (s.type) parts.push(s.type);
    if (s.status) parts.push(labelOf(SKIN_STATUS, s.status));
    const n = profile.condition?.triggers?.length ?? 0;
    if (n) parts.push(`트리거 ${n}개`);
  } else if (id === "diet") {
    const d = profile.diet ?? {};
    if (d.restrictions?.length) parts.push(`제약 ${d.restrictions.length}개`);
    if (d.improve?.length) parts.push(d.improve.map((v) => labelOf(IMPROVE, v)).join("/"));
  } else {
    const m = profile.daily_log?.metrics ?? [];
    if (m.length) parts.push(m.map((x) => x.label ?? x.key).join(" · "));
  }
  return parts.join(" · ") || "비어 있음";
}

/* ─── Daily-log format ──────────────────────────────────────── */

export function dailyLogFormat(metrics: Metric[]): { format: string; example: string } {
  const fmt: string[] = [];
  const ex: string[] = [];
  const examples: Record<MetricScale, string[]> = { "1-5": ["1/5", "3/5", "2/5", "2/5"], h: ["6.5h", "7h"], yn: ["X", "O"] };
  const used: Record<MetricScale, number> = { "1-5": 0, h: 0, yn: 0 };
  for (const m of metrics) {
    const label = m.label ?? m.key;
    const sample = examples[m.scale][used[m.scale]++ % examples[m.scale].length];
    if (m.scale === "1-5") {
      fmt.push(`${label} <1-5>/5`);
      ex.push(`${label} ${sample}`);
    } else if (m.scale === "h") {
      fmt.push(`${label} <시간>h`);
      ex.push(`${label} ${sample}`);
    } else {
      fmt.push(`${label} <O/X>`);
      ex.push(`${label} ${sample}`);
    }
  }
  return { format: fmt.join(", "), example: ex.join(", ") };
}

/* ─── Validation (client side, mirrors the server ranges) ───── */

export function validateDraft(draft: ProfileDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const section of SECTIONS) {
    for (const f of section.fields) {
      if (f.kind === "number") {
        const raw = draft.raw[f.path];
        if (raw === undefined || raw.trim() === "") continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < f.min || n > f.max) errors[f.path] = `${f.min}–${f.max} 사이 숫자를 입력하세요.`;
      } else if (f.kind === "range") {
        const a = draft.raw[`${f.path}#0`];
        const b = draft.raw[`${f.path}#1`];
        if (a === undefined && b === undefined) continue;
        const ta = (a ?? "").trim();
        const tb = (b ?? "").trim();
        if (!ta && !tb) continue;
        const na = Number(ta);
        const nb = Number(tb);
        if (!ta || !tb) errors[f.path] = "두 값을 모두 입력하거나 둘 다 비우세요.";
        else if (![na, nb].every((n) => Number.isFinite(n) && n >= f.min && n <= f.max))
          errors[f.path] = `${f.min}–${f.max} 사이 숫자를 입력하세요.`;
        else if (na > nb) errors[f.path] = "앞 값이 뒤 값보다 클 수 없습니다.";
      }
    }
  }
  return errors;
}

/** Maps server issues ("training.days_per_week: …") onto fields; the rest become a general error. */
export function errorsFromIssues(issues: string[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const general: string[] = [];
  for (const issue of issues) {
    const m = /^([a-z_]+\.[a-z_]+):\s*(.+)$/.exec(issue);
    if (m && FIELD_LABELS[m[1]]) errors[m[1]] = m[2].replace(/\s*\(무시됨\)$/, "");
    else general.push(issue);
  }
  if (general.length) errors._general = general.join(" / ");
  return errors;
}

/* ─── "메모에서 값 가져오기": deterministic, fills only empty fields ── */

export function importFromMemos(draft: ProfileDraft): string[] {
  const all = Object.values(draft.memos).filter(Boolean).join("\n");
  // Search each field in its own section's memo, so e.g. "야식" in the diet memo doesn't become a
  // skin trigger. Fall back to the whole text when that memo is empty (headings didn't map).
  const sec = (key: MemoKey) => draft.memos[key] || all;
  let text = all;
  const p = draft.profile;
  const filled: string[] = [];
  const fill = (path: string, value: unknown) => {
    const current = getPath(p, path);
    const empty = current === undefined || (Array.isArray(current) && current.length === 0);
    if (!empty || value === undefined || (Array.isArray(value) && value.length === 0)) return;
    setPath(p, path, value);
    filled.push(FIELD_LABELS[path] ?? path);
  };
  const pick = (pairs: Array<[RegExp, string]>) => pairs.filter(([re]) => re.test(text)).map(([, v]) => v);

  text = sec("body");
  const height = /(1\d{2}|2[0-4]\d)\s*cm/.exec(text);
  if (height) fill("body.height_cm", Number(height[1]));
  const goal = /린\s*매스업|린매스/.test(text)
    ? "lean_gain"
    : /벌크업/.test(text)
      ? "bulk"
      : /감량|다이어트|컷팅/.test(text)
        ? "cut"
        : undefined;
  fill("body.goal", goal);
  fill(
    "body.focus",
    pick([
      [/어깨(?!\s*관절)/, "shoulder"],
      [/가슴/, "chest"],
      [/등\s*(라인|프레임)|[·,/]\s*등|등\s*[·,/]/, "back"],
      [/하체/, "legs"],
      [/코어/, "core"],
    ]),
  );

  text = sec("training");
  const days = /주\s*([1-7])\s*회/.exec(text);
  if (days) fill("training.days_per_week", Number(days[1]));
  const session = /(\d{1,3})\s*[~∼\-–]\s*(\d{1,3})\s*분/.exec(text);
  if (session && Number(session[1]) <= Number(session[2])) fill("training.session_min", [Number(session[1]), Number(session[2])]);
  const split = /([2-5])\s*분할/.exec(text);
  if (split) fill("training.split", Number(split[1]));
  fill(
    "training.equipment",
    pick([
      [/머신/, "machine"],
      [/케이블/, "cable"],
      [/스미스/, "smith"],
      [/프리\s*웨이트|덤벨|바벨/, "free_weight"],
    ]),
  );

  text = sec("skin");
  fill(
    "skin.areas",
    pick([
      [/손(\s|피부|등|바닥|에|가락|\s*습진)/, "hand"],
      [/얼굴/, "face"],
      [/목\s*(부위|에|뒤)/, "neck"],
      [/팔\s*접힘|팔\s*안쪽/, "inner_elbow"],
    ]),
  );
  const type = /아토피/.test(text) ? (/습진/.test(text) ? "습진" : "아토피") : /습진/.test(text) ? "습진" : undefined;
  fill("skin.type", type);
  const status = /악화/.test(text) ? "flare" : /안정|양호|올라오지\s*않/.test(text) ? "stable" : undefined;
  fill("skin.status", status);
  fill(
    "condition.triggers",
    pick([
      [/수면\s*부족/, "sleep_debt"],
      [/스트레스/, "stress"],
      [/늦잠/, "late_wakeup"],
      [/음주|술자리/, "alcohol"],
      [/야식/, "late_snack"],
    ]),
  );

  text = sec("diet");
  fill(
    "diet.improve",
    pick([
      [/식이\s*섬유/, "fiber"],
      [/야식/, "late_snack"],
      [/간식/, "snack_rhythm"],
    ]),
  );

  text = sec("daily_log");
  const metrics: Metric[] = [];
  const presets = presetMetrics(p);
  if (/피부\s*<?\s*1\s*-\s*5|피부\s*\d\s*\/\s*5/.test(text)) metrics.push(presets[0]);
  if (/수면\s*<?(시간|\d)/.test(text)) metrics.push(presets[1]);
  if (/스트레스\s*<?\s*(1\s*-\s*5|\d\s*\/\s*5)/.test(text)) metrics.push(presets[2]);
  fill("daily_log.metrics", metrics);

  if (filled.length) draft.dirty = true;
  return filled;
}

/* ─── Rendering ─────────────────────────────────────────────── */

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const fid = (path: string) => `pf-${path.replace(/[^a-z0-9]+/gi, "-")}`;

function errorHtml(draft: ProfileDraft, path: string): string {
  const msg = draft.errors[path];
  return msg ? `<p class="pf-error" id="${fid(path)}-err">${esc(msg)}</p>` : "";
}

function errorAttrs(draft: ProfileDraft, path: string): string {
  return draft.errors[path] ? `aria-invalid="true" aria-describedby="${fid(path)}-err"` : "";
}

function renderField(draft: ProfileDraft, f: Field, ctx: RenderContext): string {
  const p = draft.profile;
  switch (f.kind) {
    case "number": {
      const value = draft.raw[f.path] ?? String(getPath(p, f.path) ?? "");
      return `
        <div class="pf-field">
          <label class="pf-label" for="${fid(f.path)}">${esc(f.label)}</label>
          <span class="pf-input-unit">
            <input id="${fid(f.path)}" class="text-input pf-num" type="number" inputmode="decimal" min="${f.min}" max="${f.max}" step="${f.step ?? 1}"
              value="${esc(value)}" data-pf-num="${f.path}" data-focus-key="num:${f.path}" ${errorAttrs(draft, f.path)} />
            <span class="pf-unit">${esc(f.unit)}</span>
          </span>
          ${errorHtml(draft, f.path)}
        </div>`;
    }
    case "range": {
      const cur = getPath(p, f.path) as [number, number] | undefined;
      const a = draft.raw[`${f.path}#0`] ?? (cur ? String(cur[0]) : "");
      const b = draft.raw[`${f.path}#1`] ?? (cur ? String(cur[1]) : "");
      const input = (idx: 0 | 1, value: string, aria: string) => `
        <input class="text-input pf-num" type="number" inputmode="decimal" min="${f.min}" max="${f.max}" step="${f.step ?? 1}"
          value="${esc(value)}" aria-label="${esc(f.label)} ${aria}" data-pf-range="${f.path}" data-idx="${idx}"
          data-focus-key="range:${f.path}:${idx}" ${errorAttrs(draft, f.path)} />`;
      return `
        <fieldset class="pf-field">
          <legend class="pf-label">${esc(f.label)} <span class="pf-optional">(선택 입력)</span></legend>
          <span class="pf-input-unit">${input(0, a, "최소")}<span class="pf-tilde">~</span>${input(1, b, "최대")}<span class="pf-unit">${esc(f.unit)}</span></span>
          ${errorHtml(draft, f.path)}
        </fieldset>`;
    }
    case "segment": {
      const cur = getPath(p, f.path);
      return `
        <fieldset class="pf-field">
          <legend class="pf-label">${esc(f.label)}</legend>
          <div class="sub-segment pf-segment">
            ${f.options
              .map(([v, label]) => {
                const on = String(cur ?? "") === v;
                return `<button type="button" class="sub-seg-btn" aria-pressed="${on}" data-pf-seg="${f.path}" data-value="${esc(v)}"
                  ${f.numeric ? "data-numeric" : ""} data-focus-key="seg:${f.path}:${esc(v)}">${esc(label)}</button>`;
              })
              .join("")}
          </div>
          ${errorHtml(draft, f.path)}
        </fieldset>`;
    }
    case "chips": {
      const cur = (getPath(p, f.path) as string[] | undefined) ?? [];
      const presetValues = f.options.map(([v]) => v);
      const customs = cur.filter((v) => !presetValues.includes(v));
      return `
        <fieldset class="pf-field">
          <legend class="pf-label">${esc(f.label)}</legend>
          <div class="chip-group pf-chips">
            ${f.options
              .map(([v, label]) => {
                const on = cur.includes(v);
                return `<button type="button" class="chip-toggle" aria-pressed="${on}" data-pf-chip="${f.path}" data-value="${esc(v)}"
                  data-focus-key="chip:${f.path}:${esc(v)}">${on ? icons.check() : ""}<span>${esc(label)}</span></button>`;
              })
              .join("")}
            ${customs
              .map(
                (v) => `<span class="pf-custom-chip">${esc(v)}<button type="button" class="pf-chip-x" data-pf-chip-remove="${f.path}"
                  data-value="${esc(v)}" aria-label="${esc(v)} 삭제" data-focus-key="chipx:${f.path}:${esc(v)}">${icons.close()}</button></span>`,
              )
              .join("")}
            ${
              f.custom
                ? `<input class="text-input pf-chip-add" type="text" maxlength="30" placeholder="${esc(f.custom)} + Enter"
                    aria-label="${esc(f.label)} 직접 입력" data-pf-chip-add="${f.path}" data-focus-key="chipadd:${f.path}" />`
                : ""
            }
          </div>
          ${errorHtml(draft, f.path)}
        </fieldset>`;
    }
    case "text": {
      const value = (getPath(p, f.path) as string | undefined) ?? "";
      const list = f.suggestions ? `${fid(f.path)}-list` : "";
      return `
        <div class="pf-field">
          <label class="pf-label" for="${fid(f.path)}">${esc(f.label)}</label>
          <input id="${fid(f.path)}" class="text-input pf-text" type="text" maxlength="40" value="${esc(value)}"
            placeholder="${esc(f.placeholder ?? "")}" ${list ? `list="${list}"` : ""} data-pf-text="${f.path}"
            data-focus-key="text:${f.path}" ${errorAttrs(draft, f.path)} />
          ${list ? `<datalist id="${list}">${f.suggestions!.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist>` : ""}
          ${errorHtml(draft, f.path)}
        </div>`;
    }
    case "weight": {
      return `
        <div class="pf-field">
          <span class="pf-label">현재 체중 <span class="pf-auto">CSV 자동</span></span>
          <span class="pf-readonly num">${
            ctx.latestWeight ? `${esc(ctx.latestWeight.kg)} kg <span class="pf-unit">· ${esc(ctx.latestWeight.date)} 기록</span>` : "CSV를 불러오면 최신 체중이 표시됩니다"
          }</span>
        </div>`;
    }
    case "metrics":
      return renderMetrics(draft);
  }
}

function renderMetrics(draft: ProfileDraft): string {
  const cur = draft.profile.daily_log?.metrics ?? [];
  const presets = presetMetrics(draft.profile);
  const presetKeys = presets.map((m) => m.key);
  const customs = cur.filter((m) => !presetKeys.includes(m.key));
  const { format, example } = dailyLogFormat(cur);
  return `
    <fieldset class="pf-field">
      <legend class="pf-label">기록할 항목</legend>
      <ul class="pf-metrics">
        ${presets
          .map((m) => {
            const on = cur.some((c) => c.key === m.key);
            return `<li><label class="pf-check"><input type="checkbox" ${on ? "checked" : ""} data-pf-metric="${m.key}"
              data-focus-key="metric:${m.key}" /><span>${esc(m.label)}</span><span class="pf-scale">${SCALE_LABEL[m.scale]}</span></label></li>`;
          })
          .join("")}
        ${customs
          .map(
            (m) => `<li><span class="pf-check is-custom"><span>${esc(m.label ?? m.key)}</span><span class="pf-scale">${SCALE_LABEL[m.scale]}</span>
              <button type="button" class="pf-chip-x" data-pf-metric-remove="${esc(m.key)}" aria-label="${esc(m.label ?? m.key)} 삭제"
              data-focus-key="metricx:${esc(m.key)}">${icons.close()}</button></span></li>`,
          )
          .join("")}
      </ul>
      <div class="pf-metric-add">
        <input class="text-input" type="text" maxlength="20" placeholder="항목 이름 (예: 두통)" aria-label="추가할 항목 이름"
          data-pf-metric-name data-focus-key="metricadd:name" />
        <select class="text-input pf-select" aria-label="추가할 항목 값 형식" data-pf-metric-scale data-focus-key="metricadd:scale">
          <option value="1-5">1–5점</option><option value="h">시간(h)</option><option value="yn">O / X</option>
        </select>
        <button type="button" class="btn btn-sm" data-pf-metric-add data-focus-key="metricadd:btn">추가</button>
      </div>
    </fieldset>
    <div class="pf-field">
      <span class="pf-label">Fit&amp;Meal 일일피드백에 붙여 넣을 형식</span>
      ${
        cur.length
          ? `<input class="text-input pf-preview num" type="text" readonly value="${esc(example)}" aria-label="일일 기록 예시" data-pf-preview />
             <p class="pf-hint">형식: <code>${esc(format)}</code></p>
             <div class="pf-copy-row">
               <button type="button" class="btn btn-sm" data-pf-copy data-focus-key="copy">${icons.paperclip()}<span>예시 복사</span></button>
               ${draft.copyFallback ? `<span class="pf-hint" role="status">복사가 막혀 있어 텍스트를 선택해 두었습니다. ⌘/Ctrl+C로 복사하세요.</span>` : ""}
             </div>`
          : `<p class="pf-hint">항목을 고르면 형식이 만들어집니다.</p>`
      }
    </div>`;
}

export interface RenderContext {
  latestWeight: { kg: number | string; date: string } | null;
  /** Shown above the form when a navigation or mode switch is waiting on unsaved changes. */
  pending: { kind: "nav" | "mode"; label: string } | null;
}

export function renderProfileScreen(draft: ProfileDraft, ctx: RenderContext): string {
  const filledCount = SECTIONS.filter((s) => sectionFilled(draft.profile, s.id)).length;
  const general = draft.errors._general;

  const notices: string[] = [];
  if (ctx.pending) {
    const verb = ctx.pending.kind === "nav" ? "이동" : "전환";
    const question =
      ctx.pending.kind === "nav"
        ? `<strong>${esc(ctx.pending.label)}</strong>(으)로 이동할까요?`
        : `<strong>${esc(ctx.pending.label)}</strong> 모드로 전환할까요? 두 모드는 저장된 파일을 기준으로 바뀝니다.`;
    notices.push(`
      <div class="pf-notice is-attention" role="alert">
        <span>저장하지 않은 변경이 있습니다. ${question}</span>
        <div class="pf-notice-actions">
          <button type="button" class="btn btn-sm btn-primary" data-pf-guard="save">저장하고 ${verb}</button>
          <button type="button" class="btn btn-sm" data-pf-guard="discard">버리고 ${verb}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-pf-guard="stay">계속 편집</button>
        </div>
      </div>`);
  }
  if (draft.fileIssues.length && !draft.dirty) {
    notices.push(`
      <div class="pf-notice is-attention" role="status">
        <span>파일의 일부 값을 읽지 못해 무시했습니다: ${esc(draft.fileIssues.join(" / "))}. 폼으로 다시 저장하면 해당 값이 정리됩니다.</span>
      </div>`);
  }
  if (draft.externalChange) {
    notices.push(`
      <div class="pf-notice is-attention" role="status">
        <span><code>user-profile.md</code>가 바깥(에이전트나 편집기)에서 바뀌었습니다. 지금 편집 중인 내용은 그대로 두었습니다.</span>
        <div class="pf-notice-actions"><button type="button" class="btn btn-sm" data-pf-reload>파일 다시 불러오기 (편집 버림)</button></div>
      </div>`);
  }
  if (!draft.hasFrontmatter && draft.mode === "form" && !draft.imported && Object.values(draft.memos).some(Boolean)) {
    notices.push(`
      <div class="pf-notice" role="status">
        <span>예전 형식(메모만 있는) 프로필입니다. 메모에서 키·주당 횟수 같은 값을 찾아 빈 칸을 채울 수 있습니다. 채운 뒤 확인하고 저장하세요.</span>
        <div class="pf-notice-actions"><button type="button" class="btn btn-sm btn-primary" data-pf-import>메모에서 값 가져오기</button></div>
      </div>`);
  }
  if (draft.imported) {
    notices.push(`
      <div class="pf-notice" role="status" tabindex="-1" data-pf-import-result>
        <span>${
          draft.imported.length
            ? `메모에서 <strong>${draft.imported.length}개</strong> 값을 채웠습니다: ${esc(draft.imported.join(", "))}. 확인 후 저장하세요.`
            : "메모에서 채울 수 있는 값을 찾지 못했습니다. 직접 입력해 주세요."
        }</span>
      </div>`);
  }
  if (general) notices.push(`<div class="pf-notice is-error" role="alert"><span>${esc(general)}</span></div>`);

  const header = `
    <div class="pf-header">
      <div class="pf-header-meta">
        <span class="pf-progress num">${filledCount} / ${SECTIONS.length} 섹션 입력됨</span>
        <span class="pf-dirty" ${draft.dirty ? "" : "hidden"} data-pf-dirty-label>저장하지 않은 변경</span>
      </div>
      <div class="pf-header-actions">
        <div class="sub-segment" role="group" aria-label="편집 방식">
          <button type="button" class="sub-seg-btn" aria-pressed="${draft.mode === "form"}" data-pf-mode="form" data-focus-key="mode:form">폼</button>
          <button type="button" class="sub-seg-btn" aria-pressed="${draft.mode === "markdown"}" data-pf-mode="markdown" data-focus-key="mode:markdown">마크다운</button>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-pf-save data-focus-key="save" ${draft.dirty && !draft.saving ? "" : "disabled"}>
          ${draft.saving ? "저장 중…" : "저장"}
        </button>
      </div>
    </div>`;

  if (draft.mode === "markdown") {
    return `
      <div class="pf-screen" data-dirty="${draft.dirty}">
        ${header}
        ${notices.join("")}
        <section class="section-box pf-markdown">
          <label class="pf-label" for="pf-markdown-text">user-profile.md 원문</label>
          <p class="pf-hint">frontmatter(<code>---</code> 사이)는 YAML입니다. 저장할 때 문법을 검사하고, 오류가 있으면 파일을 바꾸지 않습니다.</p>
          <textarea id="pf-markdown-text" class="text-area pf-markdown-text" spellcheck="false" data-pf-markdown data-focus-key="markdown">${esc(draft.markdownText)}</textarea>
        </section>
      </div>`;
  }

  const index = SECTIONS.map(
    (s) => `
      <li><a class="pf-index-link" href="#pf-sec-${s.id}" data-pf-jump="${s.id}">
        <span class="pf-dot ${sectionFilled(draft.profile, s.id) ? "is-filled" : ""}" aria-hidden="true"></span>${esc(s.title)}
        <span class="visually-hidden">${sectionFilled(draft.profile, s.id) ? "(입력됨)" : "(비어 있음)"}</span>
      </a></li>`,
  ).join("");

  const sections = SECTIONS.map((s) => {
    const open = draft.openSections.has(s.id);
    return `
      <section class="section-box pf-section" id="pf-sec-${s.id}" data-open="${open}">
        <h2 class="pf-section-head">
          <button type="button" class="pf-section-toggle" aria-expanded="${open}" aria-controls="pf-body-${s.id}"
            data-pf-toggle="${s.id}" data-focus-key="toggle:${s.id}">
            <span class="pf-dot ${sectionFilled(draft.profile, s.id) ? "is-filled" : ""}" aria-hidden="true"></span>
            <span class="pf-section-title">${esc(s.title)}</span>
            <span class="pf-section-sum">${esc(sectionSummary(draft.profile, s.id))}</span>
            <span class="pf-chev" aria-hidden="true">${icons.chevronDown()}</span>
          </button>
        </h2>
        <div class="pf-section-body" id="pf-body-${s.id}">
          ${s.fields.map((f) => renderField(draft, f, ctx)).join("")}
          <div class="pf-field">
            <label class="pf-label" for="pf-memo-${s.id}">메모 <span class="pf-optional">필드로 담기 어려운 맥락</span></label>
            <textarea id="pf-memo-${s.id}" class="text-area pf-memo" data-pf-memo="${s.id}" data-focus-key="memo:${s.id}">${esc(draft.memos[s.id] ?? "")}</textarea>
          </div>
        </div>
      </section>`;
  }).join("");

  const extra = draft.memos.extra
    ? `<section class="section-box pf-section pf-extra" data-open="true">
        <label class="pf-label" for="pf-memo-extra">기타 메모 <span class="pf-optional">섹션에 속하지 않는 내용 (그대로 보존)</span></label>
        <textarea id="pf-memo-extra" class="text-area pf-memo" data-pf-memo="extra" data-focus-key="memo:extra">${esc(draft.memos.extra)}</textarea>
      </section>`
    : "";

  return `
    <div class="pf-screen" data-dirty="${draft.dirty}">
      ${header}
      ${notices.join("")}
      <div class="pf-layout">
        <nav class="pf-index" aria-label="프로필 섹션"><ul>${index}</ul></nav>
        <div class="pf-sections">${sections}${extra}</div>
      </div>
    </div>`;
}

/* ─── Events ────────────────────────────────────────────────── */

export interface ProfileHandlers {
  rerender: () => void;
  save: () => void;
  switchMode: (mode: "form" | "markdown") => void;
  guard: (action: "save" | "discard" | "stay") => void;
  reload: () => void;
}

function markDirty(draft: ProfileDraft): void {
  if (draft.dirty) return;
  draft.dirty = true;
  // Update the header in place: typing must not trigger a re-render.
  document.querySelector<HTMLElement>("[data-pf-dirty-label]")?.removeAttribute("hidden");
  const save = document.querySelector<HTMLButtonElement>("[data-pf-save]");
  if (save && !draft.saving) save.disabled = false;
  document.querySelector(".pf-screen")?.setAttribute("data-dirty", "true");
}

function clearError(draft: ProfileDraft, path: string): void {
  if (!draft.errors[path]) return;
  delete draft.errors[path];
  document.getElementById(`${fid(path)}-err`)?.remove();
  document.querySelectorAll(`[aria-describedby="${fid(path)}-err"]`).forEach((el) => {
    el.removeAttribute("aria-invalid");
    el.removeAttribute("aria-describedby");
  });
}

export function bindProfileScreen(draft: ProfileDraft, h: ProfileHandlers): void {
  const root = document.querySelector<HTMLElement>(".pf-screen");
  if (!root) return;
  const all = <T extends Element>(sel: string) => Array.from(root.querySelectorAll<T>(sel));

  all<HTMLInputElement>("[data-pf-num]").forEach((input) => {
    input.addEventListener("input", () => {
      const path = input.dataset.pfNum!;
      draft.raw[path] = input.value;
      const n = Number(input.value);
      setPath(draft.profile, path, input.value.trim() !== "" && Number.isFinite(n) ? n : undefined);
      clearError(draft, path);
      markDirty(draft);
    });
  });

  all<HTMLInputElement>("[data-pf-range]").forEach((input) => {
    input.addEventListener("input", () => {
      const path = input.dataset.pfRange!;
      draft.raw[`${path}#${input.dataset.idx}`] = input.value;
      const pair = [0, 1].map((i) => {
        const v = (draft.raw[`${path}#${i}`] ?? String((getPath(draft.profile, path) as number[] | undefined)?.[i] ?? "")).trim();
        return v === "" ? NaN : Number(v);
      });
      // Keep the raw text of the other half too, so validation sees both.
      for (const i of [0, 1]) if (draft.raw[`${path}#${i}`] === undefined) draft.raw[`${path}#${i}`] = Number.isNaN(pair[i]) ? "" : String(pair[i]);
      setPath(draft.profile, path, pair.every((n) => Number.isFinite(n)) && pair[0] <= pair[1] ? pair : undefined);
      clearError(draft, path);
      markDirty(draft);
    });
  });

  all<HTMLInputElement>("[data-pf-text]").forEach((input) => {
    input.addEventListener("input", () => {
      setPath(draft.profile, input.dataset.pfText!, input.value.trim() || undefined);
      markDirty(draft);
    });
  });

  all<HTMLTextAreaElement>("[data-pf-memo]").forEach((ta) => {
    ta.addEventListener("input", () => {
      const key = ta.dataset.pfMemo as MemoKey | "extra";
      if (ta.value.trim()) draft.memos[key] = ta.value;
      else delete draft.memos[key];
      markDirty(draft);
    });
  });

  root.querySelector<HTMLTextAreaElement>("[data-pf-markdown]")?.addEventListener("input", (e) => {
    draft.markdownText = (e.target as HTMLTextAreaElement).value;
    delete draft.errors._general;
    markDirty(draft);
  });

  all<HTMLButtonElement>("[data-pf-seg]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const path = btn.dataset.pfSeg!;
      const raw = btn.dataset.value!;
      const value = btn.hasAttribute("data-numeric") ? Number(raw) : raw;
      // Clicking the active option clears it: every field is optional.
      setPath(draft.profile, path, getPath(draft.profile, path) === value ? undefined : value);
      draft.dirty = true;
      h.rerender();
    });
  });

  all<HTMLButtonElement>("[data-pf-chip]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const path = btn.dataset.pfChip!;
      const v = btn.dataset.value!;
      const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
      setPath(draft.profile, path, cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]);
      draft.dirty = true;
      h.rerender();
    });
  });

  all<HTMLButtonElement>("[data-pf-chip-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const path = btn.dataset.pfChipRemove!;
      const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
      setPath(draft.profile, path, cur.filter((x) => x !== btn.dataset.value));
      draft.dirty = true;
      h.rerender();
    });
  });

  all<HTMLInputElement>("[data-pf-chip-add]").forEach((input) => {
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      const path = input.dataset.pfChipAdd!;
      const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
      if (!cur.includes(v)) setPath(draft.profile, path, [...cur, v]);
      draft.dirty = true;
      h.rerender();
    });
  });

  const setMetrics = (next: Metric[]) => {
    setPath(draft.profile, "daily_log.metrics", next);
    draft.dirty = true;
    draft.copyFallback = false;
    h.rerender();
  };
  all<HTMLInputElement>("[data-pf-metric]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const key = cb.dataset.pfMetric!;
      const cur = draft.profile.daily_log?.metrics ?? [];
      const preset = presetMetrics(draft.profile).find((m) => m.key === key)!;
      setMetrics(cb.checked ? [...cur.filter((m) => m.key !== key), preset] : cur.filter((m) => m.key !== key));
    });
  });
  all<HTMLButtonElement>("[data-pf-metric-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setMetrics((draft.profile.daily_log?.metrics ?? []).filter((m) => m.key !== btn.dataset.pfMetricRemove));
    });
  });
  const addMetric = () => {
    const name = root.querySelector<HTMLInputElement>("[data-pf-metric-name]");
    const scale = root.querySelector<HTMLSelectElement>("[data-pf-metric-scale]");
    const label = name?.value.trim();
    if (!label) return;
    const cur = draft.profile.daily_log?.metrics ?? [];
    if (cur.some((m) => m.key === label || m.label === label)) return;
    setMetrics([...cur, { key: label, label, scale: (scale?.value as MetricScale) ?? "1-5" }]);
  };
  root.querySelector("[data-pf-metric-add]")?.addEventListener("click", addMetric);
  root.querySelector<HTMLInputElement>("[data-pf-metric-name]")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      addMetric();
    }
  });

  root.querySelector("[data-pf-copy]")?.addEventListener("click", async () => {
    const preview = root.querySelector<HTMLInputElement>("[data-pf-preview]");
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.value);
      const btn = root.querySelector<HTMLButtonElement>("[data-pf-copy] span");
      if (btn) btn.textContent = "복사됨";
    } catch {
      // Clipboard access is often blocked inside a sandboxed iframe: select the text instead.
      draft.copyFallback = true;
      h.rerender();
      const again = document.querySelector<HTMLInputElement>("[data-pf-preview]");
      again?.focus();
      again?.select();
    }
  });

  all<HTMLButtonElement>("[data-pf-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.pfToggle as SectionId;
      if (draft.openSections.has(id)) draft.openSections.delete(id);
      else draft.openSections.add(id);
      h.rerender();
    });
  });

  all<HTMLAnchorElement>("[data-pf-jump]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const id = a.dataset.pfJump as SectionId;
      draft.openSections.add(id);
      h.rerender();
      const sec = document.getElementById(`pf-sec-${id}`);
      sec?.scrollIntoView({ block: "start" });
      sec?.querySelector<HTMLElement>("input, button.sub-seg-btn, textarea")?.focus({ preventScroll: true });
    });
  });

  root.querySelector("[data-pf-import]")?.addEventListener("click", () => {
    draft.imported = importFromMemos(draft);
    for (const s of SECTIONS) if (sectionFilled(draft.profile, s.id)) draft.openSections.add(s.id);
    h.rerender();
    // The button is gone after re-render: move focus to the result so it is read out.
    document.querySelector<HTMLElement>("[data-pf-import-result]")?.focus();
  });

  root.querySelector("[data-pf-save]")?.addEventListener("click", () => h.save());
  all<HTMLButtonElement>("[data-pf-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.pfMode as "form" | "markdown";
      if (mode !== draft.mode) h.switchMode(mode);
    });
  });
  all<HTMLButtonElement>("[data-pf-guard]").forEach((btn) => {
    btn.addEventListener("click", () => h.guard(btn.dataset.pfGuard as "save" | "discard" | "stay"));
  });
  root.querySelector("[data-pf-reload]")?.addEventListener("click", () => h.reload());
}

/** The first field with an error, for focusing after a failed save. */
export function firstErrorSelector(draft: ProfileDraft): string | null {
  const path = Object.keys(draft.errors).find((k) => k !== "_general");
  return path ? `[aria-describedby="${fid(path)}-err"]` : null;
}

export function sectionOfPath(path: string): SectionId | null {
  const section = path.split(".")[0];
  if (section === "condition") return "skin";
  return SECTIONS.some((s) => s.id === section) ? (section as SectionId) : null;
}
