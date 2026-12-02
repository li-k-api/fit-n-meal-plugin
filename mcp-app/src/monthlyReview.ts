/**
 * 이달의 약속 screen (docs/monthly-review.html#screens): a status line, last month's results, next month's
 * commitments with coach picks, and the trends card (weight pace + monthly sparklines). Also the commitment
 * proposals under insight cards. Graded results also show on the 약속 card of 한눈에 보기.
 * The data is `payload.review`, computed by scripts/monthly_review.py on every payload (never cached).
 */
import { icons } from "./icons";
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

const GOAL_LABELS: Record<string, string> = { cut: "감량", maintain: "유지", lean_gain: "린매스업", bulk: "벌크업" };

const GRADE_META: Record<Grade, { label: string; cls: string }> = {
  achieved: { label: "달성", cls: "is-good" },
  partial: { label: "부분 달성", cls: "is-accent" },
  missed: { label: "미달", cls: "is-warn" },
  insufficient_data: { label: "데이터 부족", cls: "" },
};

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
  return m ? `${Number(m[2])}월` : esc(month ?? "");
}

function dayLabel(iso: string | null | undefined): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso ?? "");
  return m ? `${Number(m[1])}월 ${Number(m[2])}일` : esc(iso ?? "");
}

function num(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const fixed = Number(v.toFixed(digits));
  return Math.abs(fixed) >= 1000 ? Math.round(fixed).toLocaleString("ko-KR") : String(fixed);
}

/** Value with its unit, as people read it: "2.3회/주", "52.5kg", "+0.12%/주". */
export function fmtValue(v: number | null | undefined, unit: string): string {
  if (v == null) return "-";
  if (unit === "%/주") return `${v > 0 ? "+" : ""}${num(v, 2)}%/주`;
  if (unit === "보") return `${num(v, 0)}보`;
  return `${num(v)}${unit === "점" ? "점" : unit}`;
}

export function fmtTarget(t: CommitmentTarget, unit: string): string {
  if (t.op === "between" && Array.isArray(t.value)) return `${fmtValue(t.value[0], unit)} ~ ${fmtValue(t.value[1], unit)}`;
  const op = { "<=": "≤", ">=": "≥", "<": "<", ">": ">", between: "" }[t.op];
  return `${op} ${fmtValue(t.value as number, unit)}`;
}

function gradeBadge(c: ReviewCommitment): string {
  const grade = c.result?.grade ?? "insufficient_data";
  const meta = GRADE_META[grade];
  const provisional = c.result && !c.result.complete ? " · 중간" : "";
  return `<span class="mini-pill rv-grade ${meta.cls}">${meta.label}${provisional}</span>`;
}

function meterHtml(c: ReviewCommitment): string {
  const p = c.result?.progress_pct;
  if (p == null || c.result?.grade === "insufficient_data") return "";
  const fill = Math.max(0, Math.min(100, p));
  const cls = c.result?.grade === "achieved" ? "is-good" : c.result?.grade === "partial" ? "is-accent" : "is-warn";
  return `
    <div class="rv-meter" role="img" aria-label="목표까지 진행률 ${p}%">
      <span class="rv-meter-fill ${cls}" style="width:${fill}%"></span>
    </div>`;
}

function gradedRow(c: ReviewCommitment): string {
  const r = c.result;
  let line: string;
  if (!r || r.grade === "insufficient_data") {
    line = r?.min_n
      ? `기록 <span class="num">${r.n}</span> · 판단하려면 최소 <span class="num">${r.min_n}</span> 필요`
      : "이 달 데이터에 이 지표가 없어요";
  } else {
    const progress = r.progress_pct != null && r.grade !== "achieved" ? ` · 진행률 <span class="num">${r.progress_pct}%</span>` : "";
    line = `${esc(c.metric_label)} <span class="num">${esc(fmtValue(c.baseline, c.unit))}</span> → <strong class="num">${esc(fmtValue(r.value, c.unit))}</strong> (목표 <span class="num">${esc(fmtTarget(c.target, c.unit))}</span>)${progress}`;
  }
  const recordTip =
    r?.grade === "insufficient_data" && (c.metric.startsWith("daily:") || c.metric === "feedback.coverage_pct")
      ? `<div class="rv-row-extra">${goalPrompt("daily_log", "1줄 기록 형식 보기")}</div>`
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
        aria-label="${Array.isArray(c.target.value) ? (i === 0 ? "목표 하한" : "목표 상한") : "목표 값"}" />`,
    )
    .join(`<span class="muted">~</span>`);
  const op = c.target.op === "between" ? "" : `<span class="rv-edit-op">${esc({ "<=": "≤", ">=": "≥", "<": "<", ">": ">" }[c.target.op])}</span>`;
  return `
    <div class="rv-edit" role="group" aria-label="${esc(c.title)} 목표 수정">
      ${op}${inputs}<span class="muted">${esc(c.unit)}</span>
      <button type="button" class="btn btn-sm btn-primary" data-commit-edit-save="${esc(c.id)}" ${busy}>저장</button>
      <button type="button" class="btn btn-sm btn-ghost" data-commit-edit-cancel="${esc(c.id)}" ${busy}>취소</button>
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
      ? `<span class="mini-pill is-good">${icons.check()}<span>담음</span></span>`
      : c.status === "proposed"
        ? `<span class="mini-pill">제안됨</span>`
        : gradeBadge(c);
  const carried = c.carriedFrom ? `<span class="mini-pill">이어가기</span>` : "";
  const actions =
    c.status === "proposed"
      ? `<button type="button" class="btn btn-sm btn-primary" data-commit-action="accept" data-commit-id="${esc(c.id)}"
            ${full || busy ? "disabled" : ""} ${full ? `aria-describedby="${esc(fullHintId)}"` : ""}>약속으로 담기</button>
         <button type="button" class="btn btn-sm btn-ghost" data-commit-action="drop" data-commit-id="${esc(c.id)}" ${busy}>빼기</button>`
      : c.status === "active"
        ? `<button type="button" class="btn btn-sm btn-ghost" data-commit-action="drop" data-commit-id="${esc(c.id)}" ${busy}>그만두기</button>`
        : "";
  const canEdit = c.status === "proposed" || c.status === "active";
  const targetHtml = canEdit && !editing
    ? `<button type="button" class="link-btn num" data-commit-edit="${esc(c.id)}" aria-label="목표 ${esc(fmtTarget(c.target, c.unit))}, 눌러서 수정">${esc(fmtTarget(c.target, c.unit))}</button>`
    : `<span class="num">${esc(fmtTarget(c.target, c.unit))}</span>`;
  return `
    <li class="rv-row">
      <div class="rv-row-head">
        <span class="rv-row-title">${esc(c.title)} ${carried}</span>
        ${statusBits}
      </div>
      <div class="rv-row-meta">
        지금 <span class="num">${esc(fmtValue(c.baseline, c.unit))}</span> → 목표 ${targetHtml}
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

const CHANGE_META: Record<string, { label: string; cls: string }> = {
  improved: { label: "개선", cls: "is-good" },
  worsened: { label: "주의", cls: "is-warn" },
  flat: { label: "보합", cls: "" },
  up: { label: "↑ 증가", cls: "" },
  down: { label: "↓ 감소", cls: "" },
};

function trendRows(review: MonthlyReview): string {
  return Object.entries(review.trends ?? {})
    .map(([id, t]) => {
      const last = t.series[t.series.length - 1];
      const change = t.change ? CHANGE_META[t.change] : null;
      const values = t.series.map((p) => `${monthLabel(p.month)} ${fmtValue(p.value, t.unit)}${p.complete ? "" : "(중간)"}`).join(", ");
      return `
        <li class="rv-trend" data-trend="${esc(id)}">
          <span class="rv-trend-label">${esc(t.label)}</span>
          ${sparkline(t.series)}
          <span class="rv-trend-value num">${esc(fmtValue(last?.value, t.unit))}</span>
          <span class="rv-trend-change">${change ? `<span class="mini-pill ${change.cls}">${change.label}</span>` : ""}</span>
          <span class="visually-hidden">${esc(values)}</span>
        </li>`;
    })
    .join("");
}

const PACE_TEXT: Record<Pace["assessment"], string> = {
  in_range: "권장 범위 안",
  too_fast: "권장보다 빨라요",
  too_slow: "권장보다 느려요",
  gaining: "늘고 있어요",
  losing: "줄고 있어요",
  no_goal: "목표 미설정",
  insufficient_data: "체중 기록 부족",
};

/** One line of weight pace at the top of the 흐름 card: rate, verdict badge, and where it leads. */
function paceBlock(review: MonthlyReview): string {
  const p = review.pace;
  if (!p) return "";
  const goal = p.goal ? GOAL_LABELS[p.goal] ?? p.goal : null;
  const badgeCls = p.assessment === "in_range" ? "is-good" : p.assessment === "too_fast" || p.assessment === "too_slow" ? "is-warn" : "";
  const bits: string[] = [];
  if (p.weekly_rate_pct == null) {
    bits.push("체중을 14일 넘게 8회 이상 기록하면 계산해요");
  } else {
    if (goal && p.recommended) bits.push(`${esc(goal)} 권장 <span class="num">${p.recommended[0]}~${p.recommended[1]}%/주</span>`);
    if (p.target_range_kg && p.current_kg != null) {
      const range = `${p.target_range_kg[0]}~${p.target_range_kg[1]}kg`;
      if (p.in_target) bits.push(`목표 <span class="num">${range}</span> 안`);
      else if (p.eta_weeks != null) bits.push(`목표 <span class="num">${range}</span>까지 약 <span class="num">${p.eta_weeks}주</span>`);
      else bits.push(`지금 속도로는 목표 <span class="num">${range}</span>에 닿지 않아요`);
    }
  }
  const prompt = !p.goal || !p.target_range_kg ? `<div class="rv-row-extra">${goalPrompt("body", "프로필에 목표와 목표 체중 입력")}</div>` : "";
  const fastLoss = p.warnings?.includes("fast_loss")
    ? `<p class="rv-warn">${icons.alert()}<span>주당 1%보다 빠른 감량은 근손실과 컨디션 저하 위험이 있어요. 속도를 조금 늦추는 걸 권해요.</span></p>`
    : "";
  const goalChange = p.goal_history?.length
    ? `<p class="muted rv-foot">${p.goal_history.map((g) => `${monthLabel(g.month)}은 ${esc(GOAL_LABELS[g.goal ?? ""] ?? g.goal ?? "")}`).join(", ")} 목표였어요. 판정은 지금 목표 기준이에요.</p>`
    : "";
  return `
    <div class="rv-pace-block">
      <div class="rv-pace-row">
        <span class="rv-trend-label">체중 속도 <span class="muted">(최근 8주)</span></span>
        <strong class="rv-pace-rate num">${esc(fmtValue(p.weekly_rate_pct, "%/주"))}</strong>
        <span class="mini-pill ${badgeCls}">${PACE_TEXT[p.assessment]}</span>
      </div>
      ${bits.length ? `<p class="rv-pace-line">${bits.join(" · ")}</p>` : ""}
      ${fastLoss}${prompt}${goalChange}
    </div>`;
}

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
    headline = `${month} 약속 <span class="num">${graded.length}</span>개 중 <span class="num">${s.achieved}</span>개를 지켰어요`;
    sub = review.complete ? "" : `<span class="num">${dayLabel(review.through)}</span>까지 담긴 중간 점검이에요.`;
  } else if (review.is_first_month) {
    headline = `첫 달이에요. ${month} 기록을 기준선으로 저장했어요`;
    sub = `${monthLabel(nextMonth(review.month))} CSV를 넣으면 약속 채점과 달별 비교가 시작돼요. 이전 달 CSV가 있다면 함께 넣어 보세요.`;
  } else {
    headline = `${month}에 채점할 약속이 없었어요`;
    sub = latest ? "다음 달 약속을 정해 두면 다음 CSV에서 바로 채점돼요." : "";
  }
  const coachBtn = latest
    ? `<button type="button" class="btn btn-primary btn-sm" data-review-coach ${ctx.canMessage ? "" : 'aria-describedby="rv-coach-hint"'}>
        ${icons.send()}<span>${review.is_first_month && !graded.length ? "첫 약속 정하기" : "코칭 받기"}</span>
      </button>`
    : "";
  return `
    <section class="section-box col-12 rv-head">
      <div class="rv-head-main">
        <h2 class="rv-headline">${headline}</h2>
        ${sub ? `<p class="muted rv-head-sub">${sub}</p>` : ""}
      </div>
      ${coachBtn}
      ${latest && !ctx.canMessage ? `<p id="rv-coach-hint" class="muted rv-foot rv-head-hint">채팅이 연결된 사이드 패널에서 열면 코칭을 바로 받을 수 있어요.</p>` : ""}
    </section>`;
}

function resultsSection(review: MonthlyReview): string {
  const graded = review.commitments?.graded ?? [];
  if (!graded.length) return "";
  return `
    <section class="section-box col-12 rv-section" aria-labelledby="rv-results-title">
      <div class="section-head">
        <h3 class="rv-card-title" id="rv-results-title">${monthLabel(review.month)} 약속 결과</h3>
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
        <div class="rv-row-meta">지금 <span class="num">${esc(fmtValue(p.value, p.unit))}</span> · ${esc(p.reason_text)}</div>
      </div>
      <button type="button" class="btn btn-sm btn-primary" data-adopt-metric="${esc(p.metric)}" data-adopt-reason="${esc(p.reason)}"
        aria-label="${esc(p.title)} 약속으로 담기" ${full || busy ? "disabled" : ""} ${full ? `aria-describedby="${esc(fullHintId)}"` : ""}>담기</button>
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
      const empty = !rows && !pickRows ? `<p class="muted rv-empty">아직 담은 약속이 없어요. 코칭을 받으면 약속을 제안해 드려요.</p>` : "";
      return `
        <div class="rv-month-block">
          <div class="rv-month-head">
            <h3 class="rv-card-title">${monthLabel(m)} 약속</h3>
            <span class="muted num">담은 약속 ${act.length}/${MAX_ACTIVE_PER_MONTH}</span>
          </div>
          ${full && prop.length ? `<p id="${esc(hintId)}" class="muted rv-foot">3개를 모두 담았어요. 하나를 그만둬야 더 담을 수 있어요.</p>` : ""}
          ${rows ? `<ul class="rv-list">${rows}</ul>` : ""}
          ${pickRows ? `<p class="rv-sub-label">코치 추천</p><ul class="rv-list">${pickRows}</ul>` : ""}
          ${empty}
        </div>`;
    })
    .join("");
  return `
    <section class="section-box col-12 rv-section">
      ${blocks}
      ${hasOpenRows ? `<p class="muted rv-foot">목표 숫자를 누르면 바꿀 수 있어요. 다음 달 CSV를 넣으면 자동으로 채점돼요.</p>` : ""}
    </section>`;
}

function flowSection(review: MonthlyReview): string {
  const rows = review.is_first_month ? "" : trendRows(review);
  const months = review.history_months ?? [];
  const range = !review.is_first_month && months.length > 1 ? `${monthLabel(months[Math.max(0, months.length - 6)])} → ${monthLabel(review.month)}` : "";
  return `
    <section class="section-box col-12 rv-section" aria-labelledby="rv-flow-title">
      <div class="section-head">
        <h3 class="rv-card-title" id="rv-flow-title">흐름</h3>
        ${range ? `<span class="muted num">${range}</span>` : ""}
      </div>
      ${paceBlock(review)}
      ${
        rows
          ? `<ul class="rv-trend-list">${rows}</ul>
             <p class="muted rv-foot">전월보다 3% 넘게 좋아지면 개선, 나빠지면 주의예요.</p>`
          : `<p class="muted rv-foot">다음 달 CSV를 넣으면 달별 흐름이 여기에 쌓여요.</p>`
      }
    </section>`;
}

function noticeHtml(review: MonthlyReview, ctx: ReviewContext): string {
  const notes: string[] = [];
  if (ctx.historyWrite === "skipped_shorter") {
    notes.push(
      ctx.confirmReplace
        ? `<div class="status-banner is-info rv-notice">
            <span>지금 CSV는 저장된 ${monthLabel(review.month)} 기록보다 기간이 짧아요. 바꾸면 그 달 약속도 이 CSV 기준으로 다시 채점해요.</span>
            <div class="banner-actions">
              <button type="button" class="btn btn-sm btn-primary" data-history-replace-confirm>이 CSV로 바꾸기</button>
              <button type="button" class="btn btn-sm btn-ghost" data-history-replace-cancel>그대로 두기</button>
            </div>
          </div>`
        : `<div class="status-banner is-info rv-notice">
            <span>저장된 ${monthLabel(review.month)} 기록이 더 긴 기간을 담고 있어 그대로 두었어요. 이 화면은 저장된 기록 기준이에요.</span>
            <div class="banner-actions"><button type="button" class="btn btn-sm" data-history-replace>이 CSV로 바꾸기</button></div>
          </div>`,
    );
  }
  if (review.is_latest_month === false) {
    const latest = review.history_months?.[review.history_months.length - 1];
    notes.push(`<div class="status-banner is-info rv-notice"><span>지난 달 기록을 보고 있어요. 새 약속은 가장 최근 달(${monthLabel(latest)}) 데이터에서 정해요.</span></div>`);
  }
  if (review.commitments && !review.commitments.available) {
    notes.push(`<div class="status-banner is-error rv-notice"><span>약속 파일(<code>history/commitments.json</code>)을 읽지 못해 채점을 건너뛰었어요. 파일을 고치거나 설정에서 기록을 초기화하세요.</span></div>`);
  }
  return notes.join("");
}

/** The 이달의 약속 view (sidebar top level). */
export function renderReviewView(review: MonthlyReview | null | undefined, ctx: ReviewContext): string {
  if (!review || review.error) {
    const reason =
      review?.error === "no_snapshot"
        ? "이 CSV의 월간 기록이 없어요. 기록을 초기화했거나 저장에 실패했을 수 있어요."
        : ctx.historyWrite === "failed"
          ? "이 CSV의 월간 기록을 저장하지 못했어요."
          : "이 CSV의 기간을 알 수 없어 월간 기록을 만들지 못했어요. 앱에서 월 단위로 다시 내보내 보세요.";
    const canRetry = review?.error === "no_snapshot" || ctx.historyWrite === "failed";
    return `
      <div class="empty-state">
        <p style="margin:0 0 6px;font-weight:600;">이달의 약속을 보여줄 수 없어요</p>
        <p class="muted" style="margin:0 0 12px;">${reason}</p>
        ${canRetry ? `<button type="button" class="btn btn-primary btn-sm" data-history-replace-confirm>이 CSV로 월간 기록 저장</button>` : ""}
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
        <strong>${monthLabel(targetMonth)} 약속 제안</strong>
        <span class="muted num">담은 약속 ${activeCount}/${MAX_ACTIVE_PER_MONTH}</span>
      </div>
      ${activeCount >= MAX_ACTIVE_PER_MONTH && mine.some((x) => x.status === "proposed") ? `<p id="rv-full-${esc(insightId)}" class="muted rv-foot">3개를 모두 담았어요. 하나를 그만둬야 더 담을 수 있어요.</p>` : ""}
      <ul class="rv-list">${mine.map((x) => openRow(x, ctx, activeCount, `rv-full-${insightId}`)).join("")}</ul>
    </div>`;
}
