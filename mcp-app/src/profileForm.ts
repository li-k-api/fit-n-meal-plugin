/**
 * Profile editing screen (6-2). Uses the shared schema bounds in `shared/profileSchema.ts`
 * (same source of truth as `mcp-server/src/profile.ts`).
 *
 * Editing happens on a draft copy of the payload. Typing updates the draft without re-rendering
 * (so the caret never jumps); structural changes (chips, segments, metrics) re-render and the
 * caller restores focus via `data-focus-key`. Saving and navigation guards live in hostBridge.ts.
 */
import {
  PROFILE_BOUNDS,
  validateNumberInBounds,
  validateRangeInBounds,
  type CoachingProfile as ProfileData,
  type DailyLogMetric as Metric,
  type MemoKey,
  type MetricScale,
  type NumericBounds,
  type ProfileMemos as Memos,
} from "../../shared/profileSchema";
import { icons } from "./icons";
import { tr } from "./i18n";
import { esc } from "./utils";

/* ─── Types (re-exported from shared/profileSchema.ts) ─────── */

export type { Memos, Metric, MetricScale, MemoKey, ProfileData };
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

/* ─── Vocabulary: presets are stored as stable keys, shown in the current language. Custom chips store
   text as-is. Lists whose value is the text itself (limits, restrictions, skin types) offer words in the
   current language; what a user saved stays as they saved it. */

type Option = readonly [value: string, label: string];

/** An option whose label is in the current language. */
const o = (value: string, ko: string, en: string): Option => [value, tr(ko, en)];
/** An option whose stored value is its own text, in the current language. */
const t = (ko: string, en: string): Option => {
  const text = tr(ko, en);
  return [text, text];
};

const goals = (): Option[] => [o("cut", "감량", "Cut"), o("maintain", "유지", "Maintain"), o("lean_gain", "린매스업", "Lean gain"), o("bulk", "벌크업", "Bulk")];
const focusOptions = (): Option[] => [
  o("shoulder", "어깨", "Shoulders"),
  o("chest", "가슴", "Chest"),
  o("back", "등", "Back"),
  o("legs", "하체", "Legs"),
  o("arms", "팔", "Arms"),
  o("core", "코어", "Core"),
];
const equipment = (): Option[] => [
  o("machine", "머신", "Machines"),
  o("cable", "케이블", "Cables"),
  o("smith", "스미스", "Smith machine"),
  o("free_weight", "프리웨이트", "Free weights"),
  o("bodyweight", "맨몸", "Bodyweight"),
];
const splits = (): Option[] => [
  o("1", "무분할", "Full body"),
  o("2", "2분할", "2-day split"),
  o("3", "3분할", "3-day split"),
  o("4", "4분할", "4-day split"),
  o("5", "5분할", "5-day split"),
];
const days = (): Option[] => ["1", "2", "3", "4", "5", "6", "7"].map((d) => o(d, `${d}회`, d));
const limits = (): Option[] => [t("무릎", "Knee"), t("허리", "Lower back"), t("어깨 관절", "Shoulder joint"), t("손목", "Wrist")];
const skinAreas = (): Option[] => [
  o("hand", "손", "Hands"),
  o("face", "얼굴", "Face"),
  o("neck", "목", "Neck"),
  o("inner_elbow", "팔 안쪽", "Inner elbows"),
  o("legs", "다리", "Legs"),
];
const skinStatus = (): Option[] => [o("stable", "안정", "Stable"), o("watch", "주의", "Watch"), o("flare", "악화", "Flaring")];
const triggers = (): Option[] => [
  o("sleep_debt", "수면 부족", "Lack of sleep"),
  o("stress", "스트레스", "Stress"),
  o("late_wakeup", "주말 늦잠", "Sleeping in on weekends"),
  o("alcohol", "음주", "Alcohol"),
  o("late_snack", "야식", "Late-night snacks"),
  o("dairy", "유제품", "Dairy"),
  o("flour", "밀가루", "Flour"),
];
const restrictions = (): Option[] => [t("유제품", "Dairy"), t("견과류", "Nuts"), t("갑각류", "Shellfish"), t("글루텐", "Gluten")];
const improve = (): Option[] => [
  o("fiber", "식이섬유", "Fiber"),
  o("late_snack", "야식 줄이기", "Fewer late-night snacks"),
  o("snack_rhythm", "간식 리듬", "Snack rhythm"),
  o("protein", "단백질", "Protein"),
  o("sodium", "나트륨", "Sodium"),
  o("refined_carb", "정제 탄수", "Refined carbs"),
];
const skinTypes = (): string[] =>
  tr("습진|아토피|건선|두드러기|여드름", "eczema|atopic dermatitis|psoriasis|hives|acne").split("|");

const scaleLabel = (scale: MetricScale): string =>
  ({ "1-5": tr("1–5점", "1–5"), h: tr("시간(h)", "hours (h)"), yn: tr("O / X", "Yes / No") })[scale];

function labelOf(options: readonly Option[], value: string): string {
  return options.find(([v]) => v === value)?.[1] ?? value;
}

/** Daily-log presets. The skin metric's label follows the first skin area ("손" → "손피부", "hands" → "hand skin"). */
function presetMetrics(profile: ProfileData): Array<Metric & { label: string }> {
  const area = profile.skin?.areas?.[0];
  const areaWord = area ? tr(labelOf(skinAreas(), area), labelOf(skinAreas(), area).toLowerCase().replace(/s$/, "")) : "";
  const skinLabel = area ? tr(`${areaWord}피부`, `${areaWord} skin`) : tr("피부", "skin");
  return [
    { key: "skin", label: skinLabel, scale: "1-5" },
    { key: "sleep", label: tr("수면", "sleep"), scale: "h" },
    { key: "stress", label: tr("스트레스", "stress"), scale: "1-5" },
    { key: "fatigue", label: tr("피로", "fatigue"), scale: "1-5" },
    { key: "alcohol", label: tr("음주", "alcohol"), scale: "yn" },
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
  | { kind: "number"; path: string; label: string; unit: string; bounds: NumericBounds; step?: number }
  | { kind: "range"; path: string; label: string; unit: string; bounds: NumericBounds; step?: number }
  | { kind: "segment"; path: string; label: string; options: Option[]; numeric?: boolean }
  | { kind: "chips"; path: string; label: string; options: Option[]; custom?: string }
  | { kind: "text"; path: string; label: string; maxLen: number; suggestions?: string[]; placeholder?: string }
  | { kind: "weight" }
  | { kind: "metrics" };

/** The profile sections and their fields, in the current language. */
function sectionDefs(): Array<{ id: SectionId; title: string; fields: Field[] }> {
  return [
    {
      id: "body",
      title: tr("신체 · 목표", "Body · goal"),
      fields: [
        { kind: "number", path: "body.height_cm", label: tr("키", "Height"), unit: "cm", bounds: PROFILE_BOUNDS.height_cm },
        { kind: "weight" },
        { kind: "segment", path: "body.goal", label: tr("목표 방향", "Goal"), options: goals() },
        { kind: "range", path: "body.target_weight_kg", label: tr("목표 체중 범위", "Goal weight range"), unit: "kg", bounds: PROFILE_BOUNDS.target_weight_kg, step: 0.5 },
        { kind: "chips", path: "body.focus", label: tr("중점 부위", "Focus areas"), options: focusOptions(), custom: tr("부위 직접 입력", "Add a body part") },
      ],
    },
    {
      id: "training",
      title: tr("운동 환경", "Training"),
      fields: [
        { kind: "segment", path: "training.days_per_week", label: tr("주당 운동 횟수", "Workouts per week"), options: days(), numeric: true },
        { kind: "range", path: "training.session_min", label: tr("1회 운동 시간", "Session length"), unit: tr("분", "min"), bounds: PROFILE_BOUNDS.session_min, step: 5 },
        { kind: "segment", path: "training.split", label: tr("분할 방식", "Split"), options: splits(), numeric: true },
        { kind: "chips", path: "training.equipment", label: tr("주로 쓰는 장비", "Main equipment"), options: equipment(), custom: tr("장비 직접 입력", "Add equipment") },
        { kind: "chips", path: "training.limits", label: tr("부상 · 주의 부위", "Injuries · areas to protect"), options: limits(), custom: tr("부위 직접 입력", "Add an area") },
      ],
    },
    {
      id: "skin",
      title: tr("피부 · 컨디션", "Skin · condition"),
      fields: [
        { kind: "chips", path: "skin.areas", label: tr("피부 이슈 부위", "Skin problem areas"), options: skinAreas(), custom: tr("부위 직접 입력", "Add an area") },
        { kind: "text", path: "skin.type", label: tr("유형", "Type"), maxLen: PROFILE_BOUNDS.skin_type_max_len, suggestions: skinTypes(), placeholder: tr("예: 습진", "e.g. eczema") },
        { kind: "segment", path: "skin.status", label: tr("현재 상태", "Current state"), options: skinStatus() },
        { kind: "chips", path: "condition.triggers", label: tr("알려진 트리거", "Known triggers"), options: triggers(), custom: tr("트리거 직접 입력", "Add a trigger") },
      ],
    },
    {
      id: "diet",
      title: tr("식단", "Diet"),
      fields: [
        { kind: "chips", path: "diet.restrictions", label: tr("제약 (알레르기 · 비선호)", "Restrictions (allergies · dislikes)"), options: restrictions(), custom: tr("직접 입력", "Add your own") },
        { kind: "chips", path: "diet.fixed_meals", label: tr("유지할 고정 루틴", "Fixed routines to keep"), options: [], custom: tr("예: 평일 아침 닭가슴살", "e.g. chicken breast on weekday mornings") },
        { kind: "chips", path: "diet.improve", label: tr("개선 목표", "Improvement goals"), options: improve(), custom: tr("직접 입력", "Add your own") },
      ],
    },
    { id: "daily_log", title: tr("일일 기록 형식", "Daily log format"), fields: [{ kind: "metrics" }] },
  ];
}

/** Every field label by path, for error messages and the import summary. */
function fieldLabels(): Record<string, string> {
  return Object.fromEntries(
    sectionDefs().flatMap((s) =>
      s.fields
        .flatMap((f) => ("path" in f ? [[f.path, f.label] as const] : []))
        .concat(s.id === "daily_log" ? [["daily_log.metrics", tr("기록할 항목", "Items to log")] as const] : []),
    ),
  );
}

function sectionFilled(profile: ProfileData, id: SectionId): boolean {
  if (id === "skin") return Boolean(profile.skin || profile.condition);
  return Boolean(profile[id]);
}

export function sectionSummary(profile: ProfileData, id: SectionId): string {
  const parts: string[] = [];
  if (id === "body") {
    const b = profile.body ?? {};
    if (b.height_cm) parts.push(`${b.height_cm}cm`);
    if (b.goal) parts.push(labelOf(goals(), b.goal));
    if (b.focus?.length) parts.push(b.focus.map((v) => labelOf(focusOptions(), v)).join("/"));
  } else if (id === "training") {
    const t = profile.training ?? {};
    if (t.days_per_week) parts.push(tr(`주 ${t.days_per_week}회`, `${t.days_per_week}/wk`));
    if (t.session_min) parts.push(tr(`${t.session_min[0]}–${t.session_min[1]}분`, `${t.session_min[0]}–${t.session_min[1]} min`));
    if (t.equipment?.length) parts.push(t.equipment.map((v) => labelOf(equipment(), v)).join("/"));
  } else if (id === "skin") {
    const s = profile.skin ?? {};
    if (s.areas?.length) parts.push(s.areas.map((v) => labelOf(skinAreas(), v)).join("/"));
    if (s.type) parts.push(s.type);
    if (s.status) parts.push(labelOf(skinStatus(), s.status));
    const n = profile.condition?.triggers?.length ?? 0;
    if (n) parts.push(tr(`트리거 ${n}개`, `${n} trigger${n === 1 ? "" : "s"}`));
  } else if (id === "diet") {
    const d = profile.diet ?? {};
    if (d.restrictions?.length) parts.push(tr(`제약 ${d.restrictions.length}개`, `${d.restrictions.length} restriction${d.restrictions.length === 1 ? "" : "s"}`));
    if (d.improve?.length) parts.push(d.improve.map((v) => labelOf(improve(), v)).join("/"));
  } else {
    const m = profile.daily_log?.metrics ?? [];
    if (m.length) parts.push(m.map((x) => x.label ?? x.key).join(" · "));
  }
  return parts.join(" · ") || tr("비어 있음", "Empty");
}

/* ─── Daily-log format ──────────────────────────────────────── */

export function dailyLogFormat(metrics: Metric[]): { format: string; example: string } {
  const fmt: string[] = [];
  const ex: string[] = [];
  const examples: Record<MetricScale, string[]> = { "1-5": ["1/5", "3/5", "2/5", "2/5"], h: ["6.5h", "7h"], yn: tr("X|O", "N|Y").split("|") };
  const used: Record<MetricScale, number> = { "1-5": 0, h: 0, yn: 0 };
  for (const m of metrics) {
    const label = m.label ?? m.key;
    const sample = examples[m.scale][used[m.scale]++ % examples[m.scale].length];
    if (m.scale === "1-5") {
      fmt.push(`${label} <1-5>/5`);
      ex.push(`${label} ${sample}`);
    } else if (m.scale === "h") {
      fmt.push(`${label} <${tr("시간", "hours")}>h`);
      ex.push(`${label} ${sample}`);
    } else {
      fmt.push(`${label} <${tr("O/X", "Y/N")}>`);
      ex.push(`${label} ${sample}`);
    }
  }
  return { format: fmt.join(", "), example: ex.join(", ") };
}

/* ─── Validation (client side, uses shared/profileSchema.ts) ───── */

function formatBoundsError(code: ReturnType<typeof validateNumberInBounds>, bounds: NumericBounds): string {
  if (code === "order") return tr("앞 값이 뒤 값보다 클 수 없습니다.", "The first value can't be larger than the second.");
  if (code === "integer") return tr(`${bounds.min}–${bounds.max} 사이 정수를 입력하세요.`, `Enter a whole number from ${bounds.min} to ${bounds.max}.`);
  return tr(`${bounds.min}–${bounds.max} 사이 숫자를 입력하세요.`, `Enter a number from ${bounds.min} to ${bounds.max}.`);
}

export function validateDraft(draft: ProfileDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const section of sectionDefs()) {
    for (const f of section.fields) {
      if (f.kind === "number") {
        const raw = draft.raw[f.path];
        if (raw === undefined || raw.trim() === "") continue;
        const check = validateNumberInBounds(Number(raw), f.bounds);
        if (check !== "ok") errors[f.path] = formatBoundsError(check, f.bounds);
      } else if (f.kind === "range") {
        const a = draft.raw[`${f.path}#0`];
        const b = draft.raw[`${f.path}#1`];
        if (a === undefined && b === undefined) continue;
        const ta = (a ?? "").trim();
        const tb = (b ?? "").trim();
        if (!ta && !tb) continue;
        if (!ta || !tb) {
          errors[f.path] = tr("두 값을 모두 입력하거나 둘 다 비우세요.", "Fill in both values or leave both empty.");
        } else {
          const check = validateRangeInBounds(Number(ta), Number(tb), f.bounds);
          if (check !== "ok") errors[f.path] = formatBoundsError(check, f.bounds);
        }
      } else if (f.kind === "chips") {
        const cur = (getPath(draft.profile, f.path) as string[] | undefined) ?? [];
        if (cur.length > PROFILE_BOUNDS.max_list_items) {
          errors[f.path] = tr(
            `최대 ${PROFILE_BOUNDS.max_list_items}개까지 입력할 수 있습니다.`,
            `You can add up to ${PROFILE_BOUNDS.max_list_items} items.`,
          );
        }
      } else if (f.kind === "text") {
        const value = (getPath(draft.profile, f.path) as string | undefined) ?? "";
        if (value.length > f.maxLen) {
          errors[f.path] = tr(
            `최대 ${f.maxLen}자까지 입력할 수 있습니다.`,
            `Enter at most ${f.maxLen} characters.`,
          );
        }
      }
    }
  }
  const metrics = draft.profile.daily_log?.metrics ?? [];
  if (metrics.length > PROFILE_BOUNDS.max_metrics) {
    errors["daily_log.metrics"] = tr(
      `최대 ${PROFILE_BOUNDS.max_metrics}개까지 기록 항목을 추가할 수 있습니다.`,
      `You can add up to ${PROFILE_BOUNDS.max_metrics} daily log items.`,
    );
  }
  return errors;
}

/** Maps server issues ("training.days_per_week: …") onto fields; the rest become a general error. */
export function errorsFromIssues(issues: string[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const general: string[] = [];
  for (const issue of issues) {
    const m = /^([a-z_]+\.[a-z_]+):\s*(.+)$/.exec(issue);
    if (m && fieldLabels()[m[1]]) errors[m[1]] = m[2].replace(/\s*\((무시됨|ignored)\)$/, "");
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
    filled.push(fieldLabels()[path] ?? path);
  };
  const pick = (pairs: Array<[RegExp, string]>) => pairs.filter(([re]) => re.test(text)).map(([, v]) => v);

  text = sec("body");
  const height = /(1\d{2}|2[0-4]\d)\s*cm\b/i.exec(text);
  if (height) fill("body.height_cm", Number(height[1]));
  // Check lean_gain before bulk/cut so phrases like "rather than cutting hard, I want a lean gain" win.
  const goal = /린\s*매스업|린매스|\blean[\s-]?(?:gain|bulk|mass)\b/i.test(text)
    ? "lean_gain"
    : /벌크업|\bbulk(?:ing)?\b/i.test(text)
      ? "bulk"
      : /감량|다이어트|컷팅|\b(?:cut(?:ting)?|fat\s*loss|lose\s*weight|weight\s*loss)\b/i.test(text)
        ? "cut"
        : /유지\s*목표|체중\s*유지|\b(?:weight\s+maintenance|maintain(?:ing)?\s+(?:current\s+|my\s+)?weight)\b/i.test(text)
          ? "maintain"
          : undefined;
  fill("body.goal", goal);
  fill(
    "body.focus",
    pick([
      [/어깨(?!\s*관절)|\bshoulders?\b(?!\s*joint)/i, "shoulder"],
      [/가슴|\b(?:chest|pecs?)\b/i, "chest"],
      [/등\s*(라인|프레임)|[·,/]\s*등|등\s*[·,/]|\b(?:upper\s+|solid\s+|strong\s+|wide\s+|broad\s+)?back\b(?!\s*(?:pain|injury|load|issue|to|up|down|off|out|into|from))|\blats?\b/i, "back"],
      [/하체|\b(?:legs?|lower\s*body|quads?|glutes?)\b/i, "legs"],
      [/팔\s*(?:라인|근육)|이두|삼두|\b(?:arms?|biceps?|triceps?)\b/i, "arms"],
      [/코어|\b(?:core|abs)\b/i, "core"],
    ]),
  );

  text = sec("training");
  const days =
    /주\s*([1-7])\s*회/.exec(text) ??
    /\b([1-7])\s*(?:days?|times?|sessions?)\s*(?:\/|per|a)\s*(?:week|wk)\b/i.exec(text) ??
    /\b([1-7])\s*x\s*(?:\/|per|a)?\s*(?:week|wk)\b/i.exec(text) ??
    /\b([1-7])\s*\/\s*(?:week|wk)\b/i.exec(text);
  if (days) fill("training.days_per_week", Number(days[1]));
  const session =
    /(\d{1,3})\s*[~∼\-–]\s*(\d{1,3})\s*분/.exec(text) ??
    /(\d{1,3})\s*(?:[~∼\-–]|to)\s*(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/i.exec(text);
  if (session) {
    const lo = Number(session[1]);
    const hi = Number(session[2]);
    if (validateRangeInBounds(lo, hi, PROFILE_BOUNDS.session_min) === "ok") fill("training.session_min", [lo, hi]);
  }
  const split =
    /([2-5])\s*분할/.exec(text) ??
    /\b([2-5])[\s-]?(?:day|way)\s*split\b/i.exec(text);
  if (split) fill("training.split", Number(split[1]));
  else if (/무분할|\bfull[\s-]?body\b/i.test(text)) fill("training.split", 1);
  fill(
    "training.equipment",
    pick([
      [/머신|\bmachines?\b/i, "machine"],
      [/케이블|\bcables?\b/i, "cable"],
      [/스미스|\bsmith(?:\s+machine)?\b/i, "smith"],
      [/프리\s*웨이트|덤벨|바벨|\b(?:free[\s-]?weights?|dumbbells?|barbells?)\b/i, "free_weight"],
      [/맨몸|\bbody[\s-]?weight\b/i, "bodyweight"],
    ]),
  );

  text = sec("skin");
  fill(
    "skin.areas",
    pick([
      [/손(\s|피부|등|바닥|에|가락|\s*습진)|\bhands?\b/i, "hand"],
      [/얼굴|\bface\b/i, "face"],
      [/목\s*(부위|에|뒤)|\bneck\b/i, "neck"],
      [/팔\s*접힘|팔\s*안쪽|\b(?:inner\s+elbows?|elbow\s+creases?)\b/i, "inner_elbow"],
      [/다리\s*(부위|피부|에)|\blegs?\b/i, "legs"],
    ]),
  );
  const type = /아토피/.test(text)
    ? /습진/.test(text) ? "습진" : "아토피"
    : /습진/.test(text)
      ? "습진"
      : /\beczema\b/i.test(text)
        ? "eczema"
        : /\batopic\s+dermatitis\b/i.test(text)
          ? "atopic dermatitis"
          : /\bpsoriasis\b/i.test(text)
            ? "psoriasis"
            : /\bhives\b/i.test(text)
              ? "hives"
              : /\bacne\b/i.test(text)
                ? "acne"
                : undefined;
  fill("skin.type", type);
  const status = /악화|(?<!if\s+it\s)(?<!when\s+it\s)\bflar(?:ing|ed|e[\s-]?up)\b|\bworsen(?:ing|ed)\b/i.test(text)
    ? "flare"
    : /안정|양호|올라오지\s*않|\b(?:stable|fine\s+lately|calm|clear|under\s+control|good\s+lately)\b/i.test(text)
      ? "stable"
      : undefined;
  fill("skin.status", status);
  fill(
    "condition.triggers",
    pick([
      [/수면\s*부족|\b(?:sleep\s+debt|lack\s+of\s+sleep|poor\s+sleep|short\s+on\s+sleep)\b/i, "sleep_debt"],
      [/스트레스|\bstress(?:ed|ful)?\b/i, "stress"],
      [/늦잠|\b(?:sleep(?:ing)?\s+in|oversleep(?:ing)?|late\s+wake[\s-]?up)\b/i, "late_wakeup"],
      [/음주|술자리|\b(?:alcohol|drink(?:ing)?|beer|wine|soju)\b/i, "alcohol"],
      [/야식|\blate[\s-]?night\s*(?:snack|eating|food|delivery|meal)?s?\b/i, "late_snack"],
      [/유제품|\b(?:dairy|milk|cheese)\b/i, "dairy"],
      [/밀가루|\b(?:flour|wheat|gluten)\b/i, "flour"],
    ]),
  );

  text = sec("diet");
  fill(
    "diet.improve",
    pick([
      [/식이\s*섬유|\bfiber\b/i, "fiber"],
      [/야식|\blate[\s-]?night\s*(?:snack|eating|food|delivery|meal)?s?\b/i, "late_snack"],
      [/간식|\bsnacks?\b/i, "snack_rhythm"],
      [/단백질\s*(?:부족|늘|보충|채)|\b(?:more|increase|add|boost|low)\s+protein\b/i, "protein"],
      [/나트륨|\b(?:sodium|salt(?:y)?)\b/i, "sodium"],
      [/정제\s*탄수|\brefined\s+carbs?\b/i, "refined_carb"],
    ]),
  );

  text = sec("daily_log");
  const metrics: Metric[] = [];
  const presets = presetMetrics(p);
  if (/피부\s*<?\s*1\s*-\s*5|피부\s*\d\s*\/\s*5|\bskin\s*<?\s*1\s*-\s*5|\bskin\s*\d\s*\/\s*5/i.test(text)) metrics.push(presets[0]);
  if (/수면\s*<?(시간|\d)|\bsleep\s*<?\s*(?:hours?|\d+(?:\.\d+)?\s*h)/i.test(text)) metrics.push(presets[1]);
  if (/스트레스\s*<?\s*(1\s*-\s*5|\d\s*\/\s*5)|\bstress\s*<?\s*(?:1\s*-\s*5|\d\s*\/\s*5)/i.test(text)) metrics.push(presets[2]);
  if (/피로\s*<?\s*(1\s*-\s*5|\d\s*\/\s*5)|\bfatigue\s*<?\s*(?:1\s*-\s*5|\d\s*\/\s*5)/i.test(text)) metrics.push(presets[3]);
  if (/음주\s*<?\s*(?:O\/X|[OX○×])|\balcohol\s*<?\s*(?:Y\/N|[YN])/i.test(text)) metrics.push(presets[4]);
  fill("daily_log.metrics", metrics);

  if (filled.length) draft.dirty = true;
  return filled;
}

/* ─── Rendering ─────────────────────────────────────────────── */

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
            <input id="${fid(f.path)}" class="text-input pf-num" type="number" inputmode="decimal" min="${f.bounds.min}" max="${f.bounds.max}" step="${f.step ?? 1}"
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
        <input class="text-input pf-num" type="number" inputmode="decimal" min="${f.bounds.min}" max="${f.bounds.max}" step="${f.step ?? 1}"
          value="${esc(value)}" aria-label="${esc(f.label)} ${aria}" data-pf-range="${f.path}" data-idx="${idx}"
          data-focus-key="range:${f.path}:${idx}" ${errorAttrs(draft, f.path)} />`;
      return `
        <fieldset class="pf-field">
          <legend class="pf-label">${esc(f.label)} <span class="pf-optional">${tr("(선택 입력)", "(optional)")}</span></legend>
          <span class="pf-input-unit">${input(0, a, tr("최소", "min"))}<span class="pf-tilde">~</span>${input(1, b, tr("최대", "max"))}<span class="pf-unit">${esc(f.unit)}</span></span>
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
                  data-value="${esc(v)}" aria-label="${tr(`${esc(v)} 삭제`, `Remove ${esc(v)}`)}" data-focus-key="chipx:${f.path}:${esc(v)}">${icons.close()}</button></span>`,
              )
              .join("")}
            ${
              f.custom
                ? `<input class="text-input pf-chip-add" type="text" maxlength="30" placeholder="${esc(f.custom)} + Enter"
                    aria-label="${tr(`${esc(f.label)} 직접 입력`, `Add to ${esc(f.label)}`)}" data-pf-chip-add="${f.path}" data-focus-key="chipadd:${f.path}" />`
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
          <input id="${fid(f.path)}" class="text-input pf-text" type="text" maxlength="${f.maxLen}" value="${esc(value)}"
            placeholder="${esc(f.placeholder ?? "")}" ${list ? `list="${list}"` : ""} data-pf-text="${f.path}"
            data-focus-key="text:${f.path}" ${errorAttrs(draft, f.path)} />
          ${list ? `<datalist id="${list}">${f.suggestions!.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist>` : ""}
          ${errorHtml(draft, f.path)}
        </div>`;
    }
    case "weight": {
      return `
        <div class="pf-field">
          <span class="pf-label">${tr("현재 체중", "Current weight")} <span class="pf-auto">${tr("CSV 자동", "from CSV")}</span></span>
          <span class="pf-readonly num">${
            ctx.latestWeight
              ? `${esc(ctx.latestWeight.kg)} kg <span class="pf-unit">· ${tr(`${esc(ctx.latestWeight.date)} 기록`, `recorded ${esc(ctx.latestWeight.date)}`)}</span>`
              : tr("CSV를 불러오면 최신 체중이 표시됩니다", "Load a CSV to see your latest weight")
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
      <legend class="pf-label">${tr("기록할 항목", "Items to log")}</legend>
      <ul class="pf-metrics">
        ${presets
          .map((m) => {
            const on = cur.some((c) => c.key === m.key);
            return `<li><label class="pf-check"><input type="checkbox" ${on ? "checked" : ""} data-pf-metric="${m.key}"
              data-focus-key="metric:${m.key}" /><span>${esc(m.label)}</span><span class="pf-scale">${scaleLabel(m.scale)}</span></label></li>`;
          })
          .join("")}
        ${customs
          .map(
            (m) => `<li><span class="pf-check is-custom"><span>${esc(m.label ?? m.key)}</span><span class="pf-scale">${scaleLabel(m.scale)}</span>
              <button type="button" class="pf-chip-x" data-pf-metric-remove="${esc(m.key)}" aria-label="${tr(`${esc(m.label ?? m.key)} 삭제`, `Remove ${esc(m.label ?? m.key)}`)}"
              data-focus-key="metricx:${esc(m.key)}">${icons.close()}</button></span></li>`,
          )
          .join("")}
      </ul>
      <div class="pf-metric-add">
        <input class="text-input" type="text" maxlength="${PROFILE_BOUNDS.metric_label_max_len}" placeholder="${tr("항목 이름 (예: 두통)", "Item name (e.g. headache)")}" aria-label="${tr("추가할 항목 이름", "Name of the item to add")}"
          data-pf-metric-name data-focus-key="metricadd:name" />
        <select class="text-input pf-select" aria-label="${tr("추가할 항목 값 형식", "Value format of the item to add")}" data-pf-metric-scale data-focus-key="metricadd:scale">
          <option value="1-5">${scaleLabel("1-5")}</option><option value="h">${scaleLabel("h")}</option><option value="yn">${scaleLabel("yn")}</option>
        </select>
        <button type="button" class="btn btn-sm" data-pf-metric-add data-focus-key="metricadd:btn">${tr("추가", "Add")}</button>
      </div>
    </fieldset>
    <div class="pf-field">
      <span class="pf-label">${tr("Fit&amp;Meal 일일피드백에 붙여 넣을 형식", "Format to paste into your Fit&amp;Meal daily notes")}</span>
      ${
        cur.length
          ? `<input class="text-input pf-preview num" type="text" readonly value="${esc(example)}" aria-label="${tr("일일 기록 예시", "Daily log example")}" data-pf-preview />
             <p class="pf-hint">${tr("형식", "Format")}: <code>${esc(format)}</code></p>
             <div class="pf-copy-row">
               <button type="button" class="btn btn-sm" data-pf-copy data-focus-key="copy">${icons.paperclip()}<span>${tr("예시 복사", "Copy example")}</span></button>
               ${
                 draft.copyFallback
                   ? `<span class="pf-hint" role="status">${tr(
                       "복사가 막혀 있어 텍스트를 선택해 두었습니다. ⌘/Ctrl+C로 복사하세요.",
                       "Copying is blocked, so the text is selected. Press ⌘/Ctrl+C to copy.",
                     )}</span>`
                   : ""
               }
             </div>`
          : `<p class="pf-hint">${tr("항목을 고르면 형식이 만들어집니다.", "Pick items and the format is built for you.")}</p>`
      }
    </div>`;
}

export interface RenderContext {
  latestWeight: { kg: number | string; date: string } | null;
  /** Shown above the form when a navigation or mode switch is waiting on unsaved changes. */
  pending: { kind: "nav" | "mode"; label: string } | null;
}

export function renderProfileScreen(draft: ProfileDraft, ctx: RenderContext): string {
  const filledCount = sectionDefs().filter((s) => sectionFilled(draft.profile, s.id)).length;
  const general = draft.errors._general;

  const notices: string[] = [];
  if (ctx.pending) {
    const nav = ctx.pending.kind === "nav";
    const verb = nav ? tr("이동", "go") : tr("전환", "switch");
    const question = nav
      ? tr(`<strong>${esc(ctx.pending.label)}</strong>(으)로 이동할까요?`, `Go to <strong>${esc(ctx.pending.label)}</strong>?`)
      : tr(
          `<strong>${esc(ctx.pending.label)}</strong> 모드로 전환할까요? 두 모드는 저장된 파일을 기준으로 바뀝니다.`,
          `Switch to <strong>${esc(ctx.pending.label)}</strong> mode? Both modes switch based on the saved file.`,
        );
    notices.push(`
      <div class="pf-notice is-attention" role="alert">
        <span>${tr("저장하지 않은 변경이 있습니다.", "You have unsaved changes.")} ${question}</span>
        <div class="pf-notice-actions">
          <button type="button" class="btn btn-sm btn-primary" data-pf-guard="save">${tr(`저장하고 ${verb}`, `Save and ${verb}`)}</button>
          <button type="button" class="btn btn-sm" data-pf-guard="discard">${tr(`버리고 ${verb}`, `Discard and ${verb}`)}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-pf-guard="stay">${tr("계속 편집", "Keep editing")}</button>
        </div>
      </div>`);
  }
  if (draft.fileIssues.length && !draft.dirty) {
    notices.push(`
      <div class="pf-notice is-attention" role="status">
        <span>${tr(
          `파일의 일부 값을 읽지 못해 무시했습니다: ${esc(draft.fileIssues.join(" / "))}. 폼으로 다시 저장하면 해당 값이 정리됩니다.`,
          `Some values in the file couldn't be read and were ignored: ${esc(draft.fileIssues.join(" / "))}. Saving from the form cleans them up.`,
        )}</span>
      </div>`);
  }
  if (draft.externalChange) {
    notices.push(`
      <div class="pf-notice is-attention" role="status">
        <span>${tr(
          "<code>user-profile.md</code>가 바깥(에이전트나 편집기)에서 바뀌었습니다. 지금 편집 중인 내용은 그대로 두었습니다.",
          "<code>user-profile.md</code> changed outside the workbench (an agent or editor). Your current edits were kept.",
        )}</span>
        <div class="pf-notice-actions"><button type="button" class="btn btn-sm" data-pf-reload>${tr("파일 다시 불러오기 (편집 버림)", "Reload the file (discard edits)")}</button></div>
      </div>`);
  }
  if (!draft.hasFrontmatter && draft.mode === "form" && !draft.imported && Object.values(draft.memos).some(Boolean)) {
    notices.push(`
      <div class="pf-notice" role="status">
        <span>${tr(
          "예전 형식(메모만 있는) 프로필입니다. 메모에서 키·주당 횟수 같은 값을 찾아 빈 칸을 채울 수 있습니다. 채운 뒤 확인하고 저장하세요.",
          "This profile uses the old, memo-only format. Values like height or workouts per week can be pulled from the memos into empty fields; review them, then save.",
        )}</span>
        <div class="pf-notice-actions"><button type="button" class="btn btn-sm btn-primary" data-pf-import>${tr("메모에서 값 가져오기", "Pull values from memos")}</button></div>
      </div>`);
  }
  if (draft.imported) {
    notices.push(`
      <div class="pf-notice" role="status" tabindex="-1" data-pf-import-result>
        <span>${
          draft.imported.length
            ? tr(
                `메모에서 <strong>${draft.imported.length}개</strong> 값을 채웠습니다: ${esc(draft.imported.join(", "))}. 확인 후 저장하세요.`,
                `Filled <strong>${draft.imported.length}</strong> value${draft.imported.length === 1 ? "" : "s"} from the memos: ${esc(draft.imported.join(", "))}. Review, then save.`,
              )
            : tr("메모에서 채울 수 있는 값을 찾지 못했습니다. 직접 입력해 주세요.", "No values could be found in the memos. Please fill them in.")
        }</span>
      </div>`);
  }
  if (general) notices.push(`<div class="pf-notice is-error" role="alert"><span>${esc(general)}</span></div>`);

  const header = `
    <div class="pf-header">
      <div class="pf-header-meta">
        <span class="pf-progress num">${tr(`${filledCount} / ${sectionDefs().length} 섹션 입력됨`, `${filledCount} / ${sectionDefs().length} sections filled`)}</span>
        <span class="pf-dirty" ${draft.dirty ? "" : "hidden"} data-pf-dirty-label>${tr("저장하지 않은 변경", "Unsaved changes")}</span>
      </div>
      <div class="pf-header-actions">
        <div class="sub-segment" role="group" aria-label="${tr("편집 방식", "Editing mode")}">
          <button type="button" class="sub-seg-btn" aria-pressed="${draft.mode === "form"}" data-pf-mode="form" data-focus-key="mode:form">${tr("폼", "Form")}</button>
          <button type="button" class="sub-seg-btn" aria-pressed="${draft.mode === "markdown"}" data-pf-mode="markdown" data-focus-key="mode:markdown">${tr("마크다운", "Markdown")}</button>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-pf-save data-focus-key="save" ${draft.dirty && !draft.saving ? "" : "disabled"}>
          ${draft.saving ? tr("저장 중…", "Saving…") : tr("저장", "Save")}
        </button>
      </div>
    </div>`;

  if (draft.mode === "markdown") {
    return `
      <div class="pf-screen" data-dirty="${draft.dirty}">
        ${header}
        ${notices.join("")}
        <section class="section-box pf-markdown">
          <label class="pf-label" for="pf-markdown-text">${tr("user-profile.md 원문", "user-profile.md source")}</label>
          <p class="pf-hint">${tr(
            "frontmatter(<code>---</code> 사이)는 YAML입니다. 저장할 때 문법을 검사하고, 오류가 있으면 파일을 바꾸지 않습니다.",
            "The frontmatter (between <code>---</code>) is YAML. Its syntax is checked on save; if there's an error, the file isn't changed.",
          )}</p>
          <textarea id="pf-markdown-text" class="text-area pf-markdown-text" spellcheck="false" data-pf-markdown data-focus-key="markdown">${esc(draft.markdownText)}</textarea>
        </section>
      </div>`;
  }

  const index = sectionDefs().map(
    (s) => `
      <li><a class="pf-index-link" href="#pf-sec-${s.id}" data-pf-jump="${s.id}">
        <span class="pf-dot ${sectionFilled(draft.profile, s.id) ? "is-filled" : ""}" aria-hidden="true"></span>${esc(s.title)}
        <span class="visually-hidden">${sectionFilled(draft.profile, s.id) ? tr("(입력됨)", "(filled)") : tr("(비어 있음)", "(empty)")}</span>
      </a></li>`,
  ).join("");

  const sections = sectionDefs().map((s) => {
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
            <label class="pf-label" for="pf-memo-${s.id}">${tr("메모", "Memo")} <span class="pf-optional">${tr("필드로 담기 어려운 맥락", "context the fields can't hold")}</span></label>
            <textarea id="pf-memo-${s.id}" class="text-area pf-memo" data-pf-memo="${s.id}" data-focus-key="memo:${s.id}">${esc(draft.memos[s.id] ?? "")}</textarea>
          </div>
        </div>
      </section>`;
  }).join("");

  const extra = draft.memos.extra
    ? `<section class="section-box pf-section pf-extra" data-open="true">
        <label class="pf-label" for="pf-memo-extra">${tr("기타 메모", "Other memo")} <span class="pf-optional">${tr("섹션에 속하지 않는 내용 (그대로 보존)", "content outside the sections (kept as is)")}</span></label>
        <textarea id="pf-memo-extra" class="text-area pf-memo" data-pf-memo="extra" data-focus-key="memo:extra">${esc(draft.memos.extra)}</textarea>
      </section>`
    : "";

  return `
    <div class="pf-screen" data-dirty="${draft.dirty}">
      ${header}
      ${notices.join("")}
      <div class="pf-layout">
        <nav class="pf-index" aria-label="${tr("프로필 섹션", "Profile sections")}"><ul>${index}</ul></nav>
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

function setMetrics(draft: ProfileDraft, next: Metric[], h: ProfileHandlers): void {
  setPath(draft.profile, "daily_log.metrics", next);
  draft.dirty = true;
  draft.copyFallback = false;
  h.rerender();
}

function addMetricFromDom(draft: ProfileDraft, h: ProfileHandlers): void {
  const root = document.querySelector<HTMLElement>(".pf-screen");
  if (!root) return;
  const name = root.querySelector<HTMLInputElement>("[data-pf-metric-name]");
  const scale = root.querySelector<HTMLSelectElement>("[data-pf-metric-scale]");
  const label = name?.value.trim();
  if (!label) return;
  const cur = draft.profile.daily_log?.metrics ?? [];
  if (cur.some((m) => m.key === label || m.label === label)) return;
  if (cur.length >= PROFILE_BOUNDS.max_metrics) {
    draft.errors["daily_log.metrics"] = tr(
      `최대 ${PROFILE_BOUNDS.max_metrics}개까지 기록 항목을 추가할 수 있습니다.`,
      `You can add up to ${PROFILE_BOUNDS.max_metrics} daily log items.`,
    );
    h.rerender();
    return;
  }
  setMetrics(draft, [...cur, { key: label, label, scale: (scale?.value as MetricScale) ?? "1-5" }], h);
}

/** Delegated input handler for `.pf-screen`; returns true when handled. */
export function handleProfileInput(target: EventTarget | null, draft: ProfileDraft): boolean {
  const el = target instanceof Element ? target : null;
  if (!el || !el.closest(".pf-screen")) return false;

  if (el instanceof HTMLInputElement && el.hasAttribute("data-pf-num")) {
    const path = el.dataset.pfNum!;
    draft.raw[path] = el.value;
    const n = Number(el.value);
    setPath(draft.profile, path, el.value.trim() !== "" && Number.isFinite(n) ? n : undefined);
    clearError(draft, path);
    markDirty(draft);
    return true;
  }
  if (el instanceof HTMLInputElement && el.hasAttribute("data-pf-range")) {
    const path = el.dataset.pfRange!;
    draft.raw[`${path}#${el.dataset.idx}`] = el.value;
    const pair = [0, 1].map((i) => {
      const v = (draft.raw[`${path}#${i}`] ?? String((getPath(draft.profile, path) as number[] | undefined)?.[i] ?? "")).trim();
      return v === "" ? NaN : Number(v);
    });
    for (const i of [0, 1]) {
      if (draft.raw[`${path}#${i}`] === undefined) draft.raw[`${path}#${i}`] = Number.isNaN(pair[i]) ? "" : String(pair[i]);
    }
    setPath(draft.profile, path, pair.every((n) => Number.isFinite(n)) && pair[0] <= pair[1] ? pair : undefined);
    clearError(draft, path);
    markDirty(draft);
    return true;
  }
  if (el instanceof HTMLInputElement && el.hasAttribute("data-pf-text")) {
    setPath(draft.profile, el.dataset.pfText!, el.value.trim() || undefined);
    clearError(draft, el.dataset.pfText!);
    markDirty(draft);
    return true;
  }
  if (el instanceof HTMLTextAreaElement && el.hasAttribute("data-pf-memo")) {
    const key = el.dataset.pfMemo as MemoKey | "extra";
    if (el.value.trim()) draft.memos[key] = el.value;
    else delete draft.memos[key];
    markDirty(draft);
    return true;
  }
  if (el instanceof HTMLTextAreaElement && el.hasAttribute("data-pf-markdown")) {
    draft.markdownText = el.value;
    delete draft.errors._general;
    markDirty(draft);
    return true;
  }
  return false;
}

/** Delegated change handler for `.pf-screen`; returns true when handled. */
export function handleProfileChange(target: EventTarget | null, draft: ProfileDraft, h: ProfileHandlers): boolean {
  if (!(target instanceof HTMLInputElement) || !target.hasAttribute("data-pf-metric") || !target.closest(".pf-screen")) {
    return false;
  }
  const key = target.dataset.pfMetric!;
  const cur = draft.profile.daily_log?.metrics ?? [];
  const preset = presetMetrics(draft.profile).find((m) => m.key === key)!;
  setMetrics(draft, target.checked ? [...cur.filter((m) => m.key !== key), preset] : cur.filter((m) => m.key !== key), h);
  return true;
}

/** Delegated keydown handler for `.pf-screen`; returns true when handled. */
export function handleProfileKeydown(e: KeyboardEvent, draft: ProfileDraft, h: ProfileHandlers): boolean {
  const target = e.target;
  if (!(target instanceof HTMLInputElement) || !target.closest(".pf-screen")) return false;
  if (e.key !== "Enter" || e.isComposing) return false;

  if (target.hasAttribute("data-pf-chip-add")) {
    e.preventDefault();
    const v = target.value.trim();
    if (!v) return true;
    const path = target.dataset.pfChipAdd!;
    const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
    if (!cur.includes(v)) setPath(draft.profile, path, [...cur, v]);
    draft.dirty = true;
    h.rerender();
    return true;
  }
  if (target.hasAttribute("data-pf-metric-name")) {
    e.preventDefault();
    addMetricFromDom(draft, h);
    return true;
  }
  return false;
}

/** Delegated click handler for `.pf-screen`; returns true when handled. */
export function handleProfileClick(target: EventTarget | null, draft: ProfileDraft, h: ProfileHandlers, event?: Event): boolean {
  const el = target instanceof Element ? target : null;
  if (!el || !el.closest(".pf-screen")) return false;

  const seg = el.closest<HTMLButtonElement>("[data-pf-seg]");
  if (seg) {
    const path = seg.dataset.pfSeg!;
    const raw = seg.dataset.value!;
    const value = seg.hasAttribute("data-numeric") ? Number(raw) : raw;
    setPath(draft.profile, path, getPath(draft.profile, path) === value ? undefined : value);
    draft.dirty = true;
    h.rerender();
    return true;
  }

  const chip = el.closest<HTMLButtonElement>("[data-pf-chip]");
  if (chip) {
    const path = chip.dataset.pfChip!;
    const v = chip.dataset.value!;
    const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
    setPath(draft.profile, path, cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]);
    draft.dirty = true;
    h.rerender();
    return true;
  }

  const chipRemove = el.closest<HTMLButtonElement>("[data-pf-chip-remove]");
  if (chipRemove) {
    const path = chipRemove.dataset.pfChipRemove!;
    const cur = (getPath(draft.profile, path) as string[] | undefined) ?? [];
    setPath(draft.profile, path, cur.filter((x) => x !== chipRemove.dataset.value));
    draft.dirty = true;
    h.rerender();
    return true;
  }

  const metricRemove = el.closest<HTMLButtonElement>("[data-pf-metric-remove]");
  if (metricRemove) {
    setMetrics(draft, (draft.profile.daily_log?.metrics ?? []).filter((m) => m.key !== metricRemove.dataset.pfMetricRemove), h);
    return true;
  }

  if (el.closest("[data-pf-metric-add]")) {
    addMetricFromDom(draft, h);
    return true;
  }

  if (el.closest("[data-pf-copy]")) {
    const preview = document.querySelector<HTMLInputElement>(".pf-screen [data-pf-preview]");
    if (!preview) return true;
    void (async () => {
      try {
        await navigator.clipboard.writeText(preview.value);
        const btn = document.querySelector<HTMLButtonElement>(".pf-screen [data-pf-copy] span");
        if (btn) btn.textContent = tr("복사됨", "Copied");
      } catch {
        draft.copyFallback = true;
        h.rerender();
        const again = document.querySelector<HTMLInputElement>("[data-pf-preview]");
        again?.focus();
        again?.select();
      }
    })();
    return true;
  }

  const toggle = el.closest<HTMLButtonElement>("[data-pf-toggle]");
  if (toggle) {
    const id = toggle.dataset.pfToggle as SectionId;
    if (draft.openSections.has(id)) draft.openSections.delete(id);
    else draft.openSections.add(id);
    h.rerender();
    return true;
  }

  const jump = el.closest<HTMLAnchorElement>("[data-pf-jump]");
  if (jump) {
    event?.preventDefault();
    const id = jump.dataset.pfJump as SectionId;
    draft.openSections.add(id);
    h.rerender();
    const sec = document.getElementById(`pf-sec-${id}`);
    sec?.scrollIntoView({ block: "start" });
    sec?.querySelector<HTMLElement>("input, button.sub-seg-btn, textarea")?.focus({ preventScroll: true });
    return true;
  }

  if (el.closest("[data-pf-import]")) {
    draft.imported = importFromMemos(draft);
    for (const s of sectionDefs()) if (sectionFilled(draft.profile, s.id)) draft.openSections.add(s.id);
    h.rerender();
    document.querySelector<HTMLElement>("[data-pf-import-result]")?.focus();
    return true;
  }

  if (el.closest("[data-pf-save]")) {
    h.save();
    return true;
  }

  const modeBtn = el.closest<HTMLButtonElement>("[data-pf-mode]");
  if (modeBtn) {
    const mode = modeBtn.dataset.pfMode as "form" | "markdown";
    if (mode !== draft.mode) h.switchMode(mode);
    return true;
  }

  const guardBtn = el.closest<HTMLButtonElement>("[data-pf-guard]");
  if (guardBtn) {
    h.guard(guardBtn.dataset.pfGuard as "save" | "discard" | "stay");
    return true;
  }

  if (el.closest("[data-pf-reload]")) {
    h.reload();
    return true;
  }

  return false;
}

/** The first field with an error, for focusing after a failed save. */
export function firstErrorSelector(draft: ProfileDraft): string | null {
  const path = Object.keys(draft.errors).find((k) => k !== "_general");
  return path ? `[aria-describedby="${fid(path)}-err"]` : null;
}

export function sectionOfPath(path: string): SectionId | null {
  const section = path.split(".")[0];
  if (section === "condition") return "skin";
  return sectionDefs().some((s) => s.id === section) ? (section as SectionId) : null;
}
