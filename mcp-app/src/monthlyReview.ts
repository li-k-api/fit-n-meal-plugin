/**
 * 이달의 약속 screen (docs/monthly-review.html#screens): a status line, last month's results, next month's
 * commitments with coach picks, and the trends card (weight pace + monthly sparklines). Also the commitment
 * proposals under insight cards. Graded results also show on the 약속 card of 한눈에 보기.
 * The data is `payload.review`, computed by scripts/monthly_review.py on every payload (never cached).
 */
import { icons } from "./icons";
import { getLocale, intlLocale, tr, unitCode, unitText } from "./i18n";
import { goalPrompt } from "./profileGoals";

export type Grade = "achieved" | "partial" | "missed" | "insufficient_data";
export type CommitmentStatus = "proposed" | "active" | "dropped" | Grade;

export interface CommitmentTarget {
  op: "<=" | ">=" | "<" | ">" | "between";
  value: number | [number, number];
}

export interface ReviewCommitment {
  id: string;
  status: CommitmentStatus;
  kind: "habit" | "experiment";
  persona: string | null;
  title: string;
  why: string | null;
  metric: string;
  metric_label: string;
  unit: string;
  baseline: number | null;
  target: CommitmentTarget;
  sourceMonth: string | null;
  targetMonth: string;
  carriedFrom: string | null;
  insightId: string | null;
  result: {
    value: number | null;
    n: number;
    min_n: number | null;
    progress_pct: number | null;
    complete: boolean;
    grade: Grade;
  } | null;
}

interface TrendPoint {
  month: string;
  value: number;
  n: number | null;
  complete: boolean;
}

interface Trend {
  label: string;
  unit: string;
  direction: "up" | "down" | null;
  series: TrendPoint[];
  delta: number | null;
  change: "improved" | "worsened" | "flat" | "up" | "down" | null;
}

interface Pace {
  goal: string | null;
  recommended: [number, number] | null;
  target_range_kg: [number, number] | null;
  weekly_rate_pct: number | null;
  current_kg: number | null;
  assessment: "in_range" | "too_fast" | "too_slow" | "gaining" | "losing" | "no_goal" | "insufficient_data";
  in_target: boolean | null;
  eta_weeks: number | null;
  warnings: string[];
  goal_history: Array<{ month: string; goal: string | null }>;
  window: { start: string; end: string; points: number } | null;
}

export interface MonthlyReview {
  error?: string;
  month: string;
  complete: boolean;
  through: string | null;
  previous_month: string | null;
  history_months: string[];
  is_first_month: boolean;
  is_latest_month?: boolean;
  commitments: {
    graded: ReviewCommitment[];
    summary: Record<Grade, number>;
    upcoming: ReviewCommitment[];
    proposed: ReviewCommitment[];
    available: boolean;
  };
  trends: Record<string, Trend>;
  pace: Pace;
  /** Commitment candidates (monthly_review.suggest_metrics); those with a target can be adopted in one click. */
  suggested_metrics?: SuggestedMetric[];
  warnings?: string[];
}
export interface SuggestedMetric {
  metric: string;
  label: string;
  unit: string;
  value: number | null;
  reason: string;
  reason_text: string;
  target: CommitmentTarget | null;
  title: string | null;
}

export interface ReviewContext {
  canMessage: boolean;
  /** Commitment whose target is being edited inline. */
  editingId: string | null;
  /** Commitment with a server call in flight (its buttons are disabled). */
  busyId: string | null;
  /** The active dataset's history outcome (`skipped_shorter` shows the replace prompt). */
  historyWrite?: string;
  confirmReplace: boolean;
  /** Metric whose coach pick is being adopted (all 담기 buttons wait). */
  adoptBusy?: string | null;
}

export const MAX_ACTIVE_PER_MONTH = 3;

const GOAL_PAIRS: Record<string, [string, string]> = {
  cut: ["감량", "Cut"],
  maintain: ["유지", "Maintain"],
  lean_gain: ["린매스업", "Lean gain"],
  bulk: ["벌크업", "Bulk"],
};
function goalLabel(goal: string | null | undefined): string {
  const pair = GOAL_PAIRS[goal ?? ""];
  return pair ? tr(...pair) : goal ?? "";
}

const GRADE_META: Record<Grade, { label: [string, string]; cls: string }> = {
  achieved: { label: ["달성", "Achieved"], cls: "is-good" },
  partial: { label: ["부분 달성", "Partly achieved"], cls: "is-accent" },
  missed: { label: ["미달", "Missed"], cls: "is-warn" },
  insufficient_data: { label: ["데이터 부족", "Not enough data"], cls: "" },
};

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function monthLabel(month: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month ?? "");
  if (!m) return esc(month ?? "");
  return getLocale() === "en" ? MONTHS_EN[Number(m[2]) - 1] : `${Number(m[2])}월`;
}

function dayLabel(iso: string | null | undefined): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return esc(iso ?? "");
  return getLocale() === "en" ? `${MONTHS_EN[Number(m[1]) - 1]} ${Number(m[2])}` : `${Number(m[1])}월 ${Number(m[2])}일`;
}

function num(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const fixed = Number(v.toFixed(digits));
  return Math.abs(fixed) >= 1000
    ? fixed.toLocaleString(intlLocale(), { maximumFractionDigits: digits })
    : String(fixed);
}

/** Value with its unit (a review unit code, or the Korean text older commitments saved), as people
 * read it: "2.3회/주", "52.5kg", "+0.12%/주". */
export function fmtValue(v: number | null | undefined, unit: string): string {
  if (v == null) return "-";
  const code = unitCode(unit);
  if (code === "pct_per_week") return `${v > 0 ? "+" : ""}${num(v, 2)}${unitText(code)}`;
  if (code === "steps") return `${num(v, 0)}${unitText(code)}`;
  return `${num(v)}${unitText(code)}`;
}

export function fmtTarget(t: CommitmentTarget, unit: string): string {
  if (t.op === "between" && Array.isArray(t.value)) return `${fmtValue(t.value[0], unit)} ~ ${fmtValue(t.value[1], unit)}`;
  const op = { "<=": "≤", ">=": "≥", "<": "<", ">": ">", between: "" }[t.op];
  return `${op} ${fmtValue(t.value as number, unit)}`;
}

function gradeBadge(c: ReviewCommitment): string {
  const grade = c.result?.grade ?? "insufficient_data";
  const meta = GRADE_META[grade];
  const provisional = c.result && !c.result.complete ? tr(" · 중간", " · so far") : "";
  return `<span class="mini-pill rv-grade ${meta.cls}">${tr(...meta.label)}${provisional}</span>`;
}

function meterHtml(c: ReviewCommitment): string {
  const p = c.result?.progress_pct;
  if (p == null || c.result?.grade === "insufficient_data") return "";
  const fill = Math.max(0, Math.min(100, p));
  const cls = c.result?.grade === "achieved" ? "is-good" : c.result?.grade === "partial" ? "is-accent" : "is-warn";
  return `
    <div class="rv-meter" role="img" aria-label="${tr(`목표까지 진행률 ${p}%`, `${p}% of the way to the target`)}">
      <span class="rv-meter-fill ${cls}" style="width:${fill}%"></span>
    </div>`;
}

function gradedRow(c: ReviewCommitment): string {
  const r = c.result;
  let line: string;
  if (!r || r.grade === "insufficient_data") {
    line = r?.min_n
      ? tr(
          `기록 <span class="num">${r.n}</span> · 판단하려면 최소 <span class="num">${r.min_n}</span> 필요`,
          `<span class="num">${r.n}</span> recorded · needs at least <span class="num">${r.min_n}</span> to grade`,
        )
      : tr("이 달 데이터에 이 지표가 없어요", "This month's data doesn't have this metric");
  } else {
    const progress =
      r.progress_pct != null && r.grade !== "achieved" ? ` · ${tr("진행률", "progress")} <span class="num">${r.progress_pct}%</span>` : "";
    line = `${esc(c.metric_label)} <span class="num">${esc(fmtValue(c.baseline, c.unit))}</span> → <strong class="num">${esc(fmtValue(r.value, c.unit))}</strong> (${tr("목표", "target")} <span class="num">${esc(fmtTarget(c.target, c.unit))}</span>)${progress}`;
  }
  const recordTip =
    r?.grade === "insufficient_data" && (c.metric.startsWith("daily:") || c.metric === "feedback.coverage_pct")
      ? `<div class="rv-row-extra">${goalPrompt("daily_log", tr("1줄 기록 형식 보기", "See the one-line log format"))}</div>`
      : "";
  return `
    <li class="rv-row">
      <div class="rv-row-head">
        <span class="rv-row-title">${esc(c.title)}</span>
        ${gradeBadge(c)}
      </div>
      ${meterHtml(c)}
      <div class="rv-row-meta">${line}</div>
      ${recordTip}
    </li>`;
}

function editRow(c: ReviewCommitment, ctx: ReviewContext): string {
  const busy = ctx.busyId === c.id ? "disabled" : "";
  const values = Array.isArray(c.target.value) ? c.target.value : [c.target.value];
  const inputs = values
    .map(
      (v, i) => `
      <input type="number" step="any" inputmode="decimal" class="text-input rv-edit-input num"
        data-commit-edit-value="${esc(c.id)}" data-index="${i}" value="${esc(v)}"
        aria-label="${Array.isArray(c.target.value) ? (i === 0 ? tr("목표 하한", "Target low") : tr("목표 상한", "Target high")) : tr("목표 값", "Target value")}" />`,
    )
    .join(`<span class="muted">~</span>`);
  const op = c.target.op === "between" ? "" : `<span class="rv-edit-op">${esc({ "<=": "≤", ">=": "≥", "<": "<", ">": ">" }[c.target.op])}</span>`;
  return `
    <div class="rv-edit" role="group" aria-label="${tr(`${esc(c.title)} 목표 수정`, `Edit target: ${esc(c.title)}`)}">
      ${op}${inputs}<span class="muted">${esc(unitText(c.unit))}</span>
      <button type="button" class="btn btn-sm btn-primary" data-commit-edit-save="${esc(c.id)}" ${busy}>${tr("저장", "Save")}</button>
      <button type="button" class="btn btn-sm btn-ghost" data-commit-edit-cancel="${esc(c.id)}" ${busy}>${tr("취소", "Cancel")}</button>
    </div>`;
}

/** A commitment that can still change: proposed (accept / drop) or active (drop), both with target edit. */
/** `fullHintId`: id of the "3개를 모두 담았어요" note the disabled accept button points to. */
function openRow(c: ReviewCommitment, ctx: ReviewContext, activeCount: number, fullHintId: string): string {
  const busy = ctx.busyId === c.id ? "disabled" : "";
  const full = activeCount >= MAX_ACTIVE_PER_MONTH;
  const editing = ctx.editingId === c.id;
  const statusBits =
    c.status === "active"
      ? `<span class="mini-pill is-good">${icons.check()}<span>${tr("담음", "Added")}</span></span>`
      : c.status === "proposed"
        ? `<span class="mini-pill">${tr("제안됨", "Suggested")}</span>`
        : gradeBadge(c);
  const carried = c.carriedFrom ? `<span class="mini-pill">${tr("이어가기", "Carried over")}</span>` : "";
  const actions =
    c.status === "proposed"
      ? `<button type="button" class="btn btn-sm btn-primary" data-commit-action="accept" data-commit-id="${esc(c.id)}"
            ${full || busy ? "disabled" : ""} ${full ? `aria-describedby="${esc(fullHintId)}"` : ""}>${tr("약속으로 담기", "Make it a commitment")}</button>
         <button type="button" class="btn btn-sm btn-ghost" data-commit-action="drop" data-commit-id="${esc(c.id)}" ${busy}>${tr("빼기", "Remove")}</button>`
      : c.status === "active"
        ? `<button type="button" class="btn btn-sm btn-ghost" data-commit-action="drop" data-commit-id="${esc(c.id)}" ${busy}>${tr("그만두기", "Drop")}</button>`
        : "";
  const canEdit = c.status === "proposed" || c.status === "active";
  const targetHtml = canEdit && !editing
    ? `<button type="button" class="link-btn num" data-commit-edit="${esc(c.id)}" aria-label="${tr(`목표 ${esc(fmtTarget(c.target, c.unit))}, 눌러서 수정`, `Target ${esc(fmtTarget(c.target, c.unit))}, click to edit`)}">${esc(fmtTarget(c.target, c.unit))}</button>`
    : `<span class="num">${esc(fmtTarget(c.target, c.unit))}</span>`;
  return `
    <li class="rv-row">
      <div class="rv-row-head">
        <span class="rv-row-title">${esc(c.title)} ${carried}</span>
        ${statusBits}
      </div>
      <div class="rv-row-meta">
        ${tr("지금", "Now")} <span class="num">${esc(fmtValue(c.baseline, c.unit))}</span> → ${tr("목표", "target")} ${targetHtml}
        ${c.why ? ` · ${esc(c.why)}` : ""}
      </div>
      ${editing ? editRow(c, ctx) : actions ? `<div class="rv-row-actions">${actions}</div>` : ""}
    </li>`;
}

function sparkline(series: TrendPoint[]): string {
  if (!series.length) return "";
  const vals = series.map((p) => p.value);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  // A floor of 10% of the level keeps a 3.6 → 3.5 change looking flat instead of a full-height drop.
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const span = Math.max(max - min, Math.abs(mean) * 0.1, 1e-9);
  const mid = (max + min) / 2;
  const x = (i: number) => (series.length === 1 ? 50 : 4 + (i / (series.length - 1)) * 92);
  const y = (v: number) => 13 - ((v - mid) / span) * 18;
  const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const lx = x(series.length - 1).toFixed(1);
  const ly = y(series[series.length - 1].value).toFixed(1);
  // The end dot is a zero-length round-capped line: with a non-scaling stroke it stays round when the
  // SVG is stretched (a <circle> would turn into an ellipse).
  return `
    <svg class="rv-spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
      ${series.length > 1 ? `<polyline points="${pts}" fill="none" vector-effect="non-scaling-stroke" />` : ""}
      <line class="rv-spark-dot" x1="${lx}" y1="${ly}" x2="${lx}" y2="${ly}" vector-effect="non-scaling-stroke" />
    </svg>`;
}

const CHANGE_META: Record<string, { label: [string, string]; cls: string }> = {
  improved: { label: ["개선", "Better"], cls: "is-good" },
  worsened: { label: ["주의", "Worse"], cls: "is-warn" },
  flat: { label: ["보합", "Flat"], cls: "" },
  up: { label: ["↑ 증가", "↑ Up"], cls: "" },
  down: { label: ["↓ 감소", "↓ Down"], cls: "" },
};

function trendRows(review: MonthlyReview): string {
  return Object.entries(review.trends ?? {})
    .map(([id, t]) => {
      const last = t.series[t.series.length - 1];
      const change = t.change ? CHANGE_META[t.change] : null;
      const values = t.series.map((p) => `${monthLabel(p.month)} ${fmtValue(p.value, t.unit)}${p.complete ? "" : tr("(중간)", " (so far)")}`).join(", ");
      return `
        <li class="rv-trend" data-trend="${esc(id)}">
          <span class="rv-trend-label">${esc(t.label)}</span>
          ${sparkline(t.series)}
          <span class="rv-trend-value num">${esc(fmtValue(last?.value, t.unit))}</span>
          <span class="rv-trend-change">${change ? `<span class="mini-pill ${change.cls}">${tr(...change.label)}</span>` : ""}</span>
          <span class="visually-hidden">${esc(values)}</span>
        </li>`;
    })
    .join("");
}

const PACE_TEXT: Record<Pace["assessment"], [string, string]> = {
  in_range: ["권장 범위 안", "In the recommended range"],
  too_fast: ["권장보다 빨라요", "Faster than recommended"],
  too_slow: ["권장보다 느려요", "Slower than recommended"],
  gaining: ["늘고 있어요", "Going up"],
  losing: ["줄고 있어요", "Going down"],
  no_goal: ["목표 미설정", "No goal set"],
  insufficient_data: ["체중 기록 부족", "Not enough weigh-ins"],
};

/** One line of weight pace at the top of the 흐름 card: rate, verdict badge, and where it leads. */
function paceBlock(review: MonthlyReview): string {
  const p = review.pace;
  if (!p) return "";
  const goal = p.goal ? goalLabel(p.goal) : null;
  const badgeCls = p.assessment === "in_range" ? "is-good" : p.assessment === "too_fast" || p.assessment === "too_slow" ? "is-warn" : "";
  const bits: string[] = [];
  if (p.weekly_rate_pct == null) {
    bits.push(tr("체중을 14일 넘게 8회 이상 기록하면 계산해요", "Calculated once you have 8+ weigh-ins over more than 14 days"));
  } else {
    if (goal && p.recommended)
      bits.push(
        tr(
          `${esc(goal)} 권장 <span class="num">${p.recommended[0]}~${p.recommended[1]}%/주</span>`,
          `${esc(goal)} recommends <span class="num">${p.recommended[0]}–${p.recommended[1]}%/wk</span>`,
        ),
      );
    if (p.target_range_kg && p.current_kg != null) {
      const range = tr(`${p.target_range_kg[0]}~${p.target_range_kg[1]}kg`, `${p.target_range_kg[0]}–${p.target_range_kg[1]} kg`);
      if (p.in_target) bits.push(tr(`목표 <span class="num">${range}</span> 안`, `within the <span class="num">${range}</span> goal`));
      else if (p.eta_weeks != null)
        bits.push(
          tr(
            `목표 <span class="num">${range}</span>까지 약 <span class="num">${p.eta_weeks}주</span>`,
            `about <span class="num">${p.eta_weeks} weeks</span> to the <span class="num">${range}</span> goal`,
          ),
        );
      else bits.push(tr(`지금 속도로는 목표 <span class="num">${range}</span>에 닿지 않아요`, `at this pace you won't reach the <span class="num">${range}</span> goal`));
    }
  }
  const prompt =
    !p.goal || !p.target_range_kg
      ? `<div class="rv-row-extra">${goalPrompt("body", tr("프로필에 목표와 목표 체중 입력", "Add a goal and goal weight to your profile"))}</div>`
      : "";
  const fastLoss = p.warnings?.includes("fast_loss")
    ? `<p class="rv-warn">${icons.alert()}<span>${tr(
        "주당 1%보다 빠른 감량은 근손실과 컨디션 저하 위험이 있어요. 속도를 조금 늦추는 걸 권해요.",
        "Losing more than 1% a week risks muscle loss and feeling run down. Consider slowing down a little.",
      )}</span></p>`
    : "";
  const goalChange = p.goal_history?.length
    ? `<p class="muted rv-foot">${tr(
        `${p.goal_history.map((g) => `${monthLabel(g.month)}은 ${esc(goalLabel(g.goal))}`).join(", ")} 목표였어요. 판정은 지금 목표 기준이에요.`,
        `Earlier goals: ${p.goal_history.map((g) => `${monthLabel(g.month)} ${esc(goalLabel(g.goal))}`).join(", ")}. Judged against your current goal.`,
      )}</p>`
    : "";
  return `
    <div class="rv-pace-block">
      <div class="rv-pace-row">
        <span class="rv-trend-label">${tr("체중 속도", "Weight pace")} <span class="muted">${tr("(최근 8주)", "(last 8 weeks)")}</span></span>
        <strong class="rv-pace-rate num">${esc(fmtValue(p.weekly_rate_pct, "pct_per_week"))}</strong>
        <span class="mini-pill ${badgeCls}">${tr(...PACE_TEXT[p.assessment])}</span>
      </div>
      ${bits.length ? `<p class="rv-pace-line">${bits.join(" · ")}</p>` : ""}
      ${fastLoss}${prompt}${goalChange}
    </div>`;
}

const FULL_NOTE = () => tr("3개를 모두 담았어요. 하나를 그만둬야 더 담을 수 있어요.", "All 3 are taken. Drop one to add another.");

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + m;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** The status line at the top: what happened this month, in one sentence, and the coaching button. */
function headSection(review: MonthlyReview, ctx: ReviewContext): string {
  const c = review.commitments;
  const graded = c?.graded ?? [];
  const latest = review.is_latest_month !== false;
  const month = monthLabel(review.month);
  let headline: string;
  let sub: string;
  if (graded.length) {
    const s = c.summary;
    headline = tr(
      `${month} 약속 <span class="num">${graded.length}</span>개 중 <span class="num">${s.achieved}</span>개를 지켰어요`,
      `You kept <span class="num">${s.achieved}</span> of <span class="num">${graded.length}</span> commitments in ${month}`,
    );
    sub = review.complete
      ? ""
      : tr(
          `<span class="num">${dayLabel(review.through)}</span>까지 담긴 중간 점검이에요.`,
          `A mid-month check, with data through <span class="num">${dayLabel(review.through)}</span>.`,
        );
  } else if (review.is_first_month) {
    headline = tr(`첫 달이에요. ${month} 기록을 기준선으로 저장했어요`, `Your first month: ${month} is saved as the baseline`);
    sub = tr(
      `${monthLabel(nextMonth(review.month))} CSV를 넣으면 약속 채점과 달별 비교가 시작돼요. 이전 달 CSV가 있다면 함께 넣어 보세요.`,
      `Add the ${monthLabel(nextMonth(review.month))} CSV to start grading commitments and comparing months. If you have earlier months' CSVs, add those too.`,
    );
  } else {
    headline = tr(`${month}에 채점할 약속이 없었어요`, `No commitments to grade in ${month}`);
    sub = latest ? tr("다음 달 약속을 정해 두면 다음 CSV에서 바로 채점돼요.", "Set next month's commitments and the next CSV grades them right away.") : "";
  }
  const coachBtn = latest
    ? `<button type="button" class="btn btn-primary btn-sm" data-review-coach ${ctx.canMessage ? "" : 'aria-describedby="rv-coach-hint"'}>
        ${icons.send()}<span>${review.is_first_month && !graded.length ? tr("첫 약속 정하기", "Set your first commitments") : tr("코칭 받기", "Get coaching")}</span>
      </button>`
    : "";
  return `
    <section class="section-box col-12 rv-head">
      <div class="rv-head-main">
        <h2 class="rv-headline">${headline}</h2>
        ${sub ? `<p class="muted rv-head-sub">${sub}</p>` : ""}
      </div>
      ${coachBtn}
      ${latest && !ctx.canMessage ? `<p id="rv-coach-hint" class="muted rv-foot rv-head-hint">${tr("채팅이 연결된 사이드 패널에서 열면 코칭을 바로 받을 수 있어요.", "Open it from the side panel with chat attached to get coaching right away.")}</p>` : ""}
    </section>`;
}

function resultsSection(review: MonthlyReview): string {
  const graded = review.commitments?.graded ?? [];
  if (!graded.length) return "";
  return `
    <section class="section-box col-12 rv-section" aria-labelledby="rv-results-title">
      <div class="section-head">
        <h3 class="rv-card-title" id="rv-results-title">${tr(`${monthLabel(review.month)} 약속 결과`, `${monthLabel(review.month)} results`)}</h3>
      </div>
      <ul class="rv-list">${graded.map(gradedRow).join("")}</ul>
    </section>`;
}

/** A coach pick on the 다음 달 약속 card: the suggested title, today's value, and one-click 담기. */
function pickRow(p: SuggestedMetric, full: boolean, busy: boolean, fullHintId: string): string {
  return `
    <li class="rv-row rv-pick">
      <div class="rv-pick-text">
        <span class="rv-row-title">${esc(p.title)}</span>
        <div class="rv-row-meta">${tr("지금", "Now")} <span class="num">${esc(fmtValue(p.value, p.unit))}</span> · ${esc(p.reason_text)}</div>
      </div>
      <button type="button" class="btn btn-sm btn-primary" data-adopt-metric="${esc(p.metric)}" data-adopt-reason="${esc(p.reason)}"
        aria-label="${tr(`${esc(p.title)} 약속으로 담기`, `Make it a commitment: ${esc(p.title)}`)}" ${full || busy ? "disabled" : ""} ${full ? `aria-describedby="${esc(fullHintId)}"` : ""}>${tr("담기", "Add")}</button>
    </li>`;
}

function nextSection(review: MonthlyReview, ctx: ReviewContext): string {
  const upcoming = review.commitments?.upcoming ?? [];
  const proposed = review.commitments?.proposed ?? [];
  const latest = review.is_latest_month !== false;
  const target = nextMonth(review.month);
  const months = [...new Set([...(latest ? [target] : []), ...upcoming.map((c) => c.targetMonth), ...proposed.map((c) => c.targetMonth)])].sort();
  if (!months.length) return "";
  const picks = latest ? (review.suggested_metrics ?? []).filter((p) => p.target && p.title) : [];
  let hasOpenRows = false;
  const blocks = months
    .map((m) => {
      const act = upcoming.filter((c) => c.targetMonth === m);
      const prop = proposed.filter((c) => c.targetMonth === m);
      const full = act.length >= MAX_ACTIVE_PER_MONTH;
      const hintId = `rv-full-${m}`;
      const taken = new Set([...act, ...prop].map((c) => c.metric));
      const monthPicks = m === target && !full ? picks.filter((p) => !taken.has(p.metric)).slice(0, MAX_ACTIVE_PER_MONTH - act.length) : [];
      hasOpenRows ||= act.length + prop.length > 0;
      const rows = [...act, ...prop].map((c) => openRow(c, ctx, act.length, hintId)).join("");
      const pickRows = monthPicks.map((p) => pickRow(p, full, Boolean(ctx.adoptBusy), hintId)).join("");
      const empty =
        !rows && !pickRows
          ? `<p class="muted rv-empty">${tr("아직 담은 약속이 없어요. 코칭을 받으면 약속을 제안해 드려요.", "No commitments yet. Get coaching and you'll get suggestions.")}</p>`
          : "";
      return `
        <div class="rv-month-block">
          <div class="rv-month-head">
            <h3 class="rv-card-title">${tr(`${monthLabel(m)} 약속`, `${monthLabel(m)} commitments`)}</h3>
            <span class="muted num">${tr("담은 약속", "Added")} ${act.length}/${MAX_ACTIVE_PER_MONTH}</span>
          </div>
          ${full && prop.length ? `<p id="${esc(hintId)}" class="muted rv-foot">${FULL_NOTE()}</p>` : ""}
          ${rows ? `<ul class="rv-list">${rows}</ul>` : ""}
          ${pickRows ? `<p class="rv-sub-label">${tr("코치 추천", "Coach picks")}</p><ul class="rv-list">${pickRows}</ul>` : ""}
          ${empty}
        </div>`;
    })
    .join("");
  return `
    <section class="section-box col-12 rv-section">
      ${blocks}
      ${hasOpenRows ? `<p class="muted rv-foot">${tr("목표 숫자를 누르면 바꿀 수 있어요. 다음 달 CSV를 넣으면 자동으로 채점돼요.", "Click a target number to change it. Next month's CSV grades them automatically.")}</p>` : ""}
    </section>`;
}

function flowSection(review: MonthlyReview): string {
  const rows = review.is_first_month ? "" : trendRows(review);
  const months = review.history_months ?? [];
  const range = !review.is_first_month && months.length > 1 ? `${monthLabel(months[Math.max(0, months.length - 6)])} → ${monthLabel(review.month)}` : "";
  return `
    <section class="section-box col-12 rv-section" aria-labelledby="rv-flow-title">
      <div class="section-head">
        <h3 class="rv-card-title" id="rv-flow-title">${tr("흐름", "Trends")}</h3>
        ${range ? `<span class="muted num">${range}</span>` : ""}
      </div>
      ${paceBlock(review)}
      ${
        rows
          ? `<ul class="rv-trend-list">${rows}</ul>
             <p class="muted rv-foot">${tr("전월보다 3% 넘게 좋아지면 개선, 나빠지면 주의예요.", "More than 3% better than the previous month is “better”; more than 3% worse is “worse”.")}</p>`
          : `<p class="muted rv-foot">${tr("다음 달 CSV를 넣으면 달별 흐름이 여기에 쌓여요.", "Add next month's CSV and month-to-month trends build up here.")}</p>`
      }
    </section>`;
}

function noticeHtml(review: MonthlyReview, ctx: ReviewContext): string {
  const notes: string[] = [];
  if (ctx.historyWrite === "skipped_shorter") {
    notes.push(
      ctx.confirmReplace
        ? `<div class="status-banner is-info rv-notice">
            <span>${tr(
              `지금 CSV는 저장된 ${monthLabel(review.month)} 기록보다 기간이 짧아요. 바꾸면 그 달 약속도 이 CSV 기준으로 다시 채점해요.`,
              `This CSV covers a shorter period than the saved ${monthLabel(review.month)} record. Replacing it regrades that month's commitments against this CSV.`,
            )}</span>
            <div class="banner-actions">
              <button type="button" class="btn btn-sm btn-primary" data-history-replace-confirm>${tr("이 CSV로 바꾸기", "Use this CSV")}</button>
              <button type="button" class="btn btn-sm btn-ghost" data-history-replace-cancel>${tr("그대로 두기", "Keep the saved one")}</button>
            </div>
          </div>`
        : `<div class="status-banner is-info rv-notice">
            <span>${tr(
              `저장된 ${monthLabel(review.month)} 기록이 더 긴 기간을 담고 있어 그대로 두었어요. 이 화면은 저장된 기록 기준이에요.`,
              `The saved ${monthLabel(review.month)} record covers a longer period, so it was kept. This screen uses the saved record.`,
            )}</span>
            <div class="banner-actions"><button type="button" class="btn btn-sm" data-history-replace>${tr("이 CSV로 바꾸기", "Use this CSV")}</button></div>
          </div>`,
    );
  }
  if (review.is_latest_month === false) {
    const latest = review.history_months?.[review.history_months.length - 1];
    notes.push(
      `<div class="status-banner is-info rv-notice"><span>${tr(
        `지난 달 기록을 보고 있어요. 새 약속은 가장 최근 달(${monthLabel(latest)}) 데이터에서 정해요.`,
        `You're looking at an earlier month. New commitments are set from the latest month's data (${monthLabel(latest)}).`,
      )}</span></div>`,
    );
  }
  if (review.commitments && !review.commitments.available) {
    notes.push(
      `<div class="status-banner is-error rv-notice"><span>${tr(
        "약속 파일(<code>history/commitments.json</code>)을 읽지 못해 채점을 건너뛰었어요. 파일을 고치거나 설정에서 기록을 초기화하세요.",
        "Couldn't read the commitments file (<code>history/commitments.json</code>), so grading was skipped. Fix the file or reset records in Settings.",
      )}</span></div>`,
    );
  }
  return notes.join("");
}

/** The 이달의 약속 view (sidebar top level). */
export function renderReviewView(review: MonthlyReview | null | undefined, ctx: ReviewContext): string {
  if (!review || review.error) {
    const reason =
      review?.error === "no_snapshot"
        ? tr("이 CSV의 월간 기록이 없어요. 기록을 초기화했거나 저장에 실패했을 수 있어요.", "There's no monthly record for this CSV. Records may have been reset, or saving failed.")
        : ctx.historyWrite === "failed"
          ? tr("이 CSV의 월간 기록을 저장하지 못했어요.", "Couldn't save the monthly record for this CSV.")
          : tr(
              "이 CSV의 기간을 알 수 없어 월간 기록을 만들지 못했어요. 앱에서 월 단위로 다시 내보내 보세요.",
              "This CSV's period is unknown, so no monthly record could be made. Export it again from the app by month.",
            );
    const canRetry = review?.error === "no_snapshot" || ctx.historyWrite === "failed";
    return `
      <div class="empty-state">
        <p style="margin:0 0 6px;font-weight:600;">${tr("이달의 약속을 보여줄 수 없어요", "Can't show monthly commitments")}</p>
        <p class="muted" style="margin:0 0 12px;">${reason}</p>
        ${canRetry ? `<button type="button" class="btn btn-primary btn-sm" data-history-replace-confirm>${tr("이 CSV로 월간 기록 저장", "Save a monthly record from this CSV")}</button>` : ""}
      </div>`;
  }
  return `
    ${noticeHtml(review, ctx)}
    <div class="cockpit-grid rv-grid">
      ${headSection(review, ctx)}
      ${resultsSection(review)}
      ${nextSection(review, ctx)}
      ${flowSection(review)}
    </div>`;
}

/** Proposals saved with an insight, shown under its card. */
export function renderInsightCommitments(
  insightId: string,
  review: MonthlyReview | null | undefined,
  ctx: ReviewContext,
): string {
  if (!review || review.error) return "";
  const c = review.commitments;
  const mine = [...(c?.proposed ?? []), ...(c?.upcoming ?? []), ...(c?.graded ?? [])].filter((x) => x.insightId === insightId);
  if (!mine.length) return "";
  const targetMonth = mine[0].targetMonth;
  const activeCount = (c?.upcoming ?? []).filter((x) => x.targetMonth === targetMonth).length;
  return `
    <div class="rv-insight">
      <div class="rv-month-head">
        <strong>${tr(`${monthLabel(targetMonth)} 약속 제안`, `Suggested commitments for ${monthLabel(targetMonth)}`)}</strong>
        <span class="muted num">${tr("담은 약속", "Added")} ${activeCount}/${MAX_ACTIVE_PER_MONTH}</span>
      </div>
      ${activeCount >= MAX_ACTIVE_PER_MONTH && mine.some((x) => x.status === "proposed") ? `<p id="rv-full-${esc(insightId)}" class="muted rv-foot">${FULL_NOTE()}</p>` : ""}
      <ul class="rv-list">${mine.map((x) => openRow(x, ctx, activeCount, `rv-full-${insightId}`)).join("")}</ul>
    </div>`;
}
