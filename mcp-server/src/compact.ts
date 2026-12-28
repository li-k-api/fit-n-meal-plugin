/**
 * Compacts an analysis payload so structuredContent stays safely below the 1 MiB MCP App limit
 * without ever mutating the cached full analysis object.
 */
const DEFAULT_MAX_BYTES = 650_000;
const MAX_TIMELINE_DAYS = 45;

function byteLen(obj: unknown): number {
  return Buffer.byteLength(JSON.stringify(obj), "utf-8");
}

function sliceByDates(
  container: Record<string, unknown>,
  key: string,
  keepDates: Set<string>,
  maxFallback: number,
): void {
  const arr = container[key];
  if (!Array.isArray(arr)) return;
  if (keepDates.size > 0) {
    container[key] = arr.filter(
      (item: Record<string, unknown>) => typeof item?.date === "string" && keepDates.has(item.date),
    );
  } else if (arr.length > maxFallback) {
    container[key] = arr.slice(-maxFallback);
  }
}

export function compactAnalysisForUi(
  analysis: Record<string, unknown>,
  maxBytes = DEFAULT_MAX_BYTES,
): Record<string, unknown> {
  if (byteLen(analysis) < maxBytes) {
    return analysis;
  }

  const cloned: Record<string, unknown> = { ...analysis };

  // Pass 1: drop legacy duplicate/heavy keys and shorten long food strings.
  delete cloned.steps;

  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...(cloned.workout as Record<string, unknown>) };
    delete wo.all_exercises;
    delete wo.top_exercises;
    cloned.workout = wo;
  }

  if (cloned.meal && typeof cloned.meal === "object") {
    const ml = { ...(cloned.meal as Record<string, unknown>) };
    if (Array.isArray(ml.meal_events)) {
      ml.meal_events = ml.meal_events.map((ev: Record<string, unknown>) => ({
        ...ev,
        food: typeof ev.food === "string" && ev.food.length > 60 ? `${ev.food.slice(0, 57)}...` : ev.food,
      }));
    }
    cloned.meal = ml;
  }

  if (byteLen(cloned) < maxBytes) {
    return cloned;
  }

  // Pass 2: trim long date-based series to the most recent MAX_TIMELINE_DAYS.
  let keepDates = new Set<string>();
  if (Array.isArray(cloned.timeline) && cloned.timeline.length > MAX_TIMELINE_DAYS) {
    const sliced = cloned.timeline.slice(-MAX_TIMELINE_DAYS);
    cloned.timeline = sliced;
    keepDates = new Set(
      (sliced as Array<Record<string, unknown>>)
        .map((t) => t.date)
        .filter((d): d is string => typeof d === "string"),
    );
  }

  if (cloned.meal && typeof cloned.meal === "object") {
    const ml = { ...(cloned.meal as Record<string, unknown>) };
    sliceByDates(ml, "meal_events", keepDates, MAX_TIMELINE_DAYS);
    cloned.meal = ml;
  }
  if (cloned.workout && typeof cloned.workout === "object") {
    const wo = { ...(cloned.workout as Record<string, unknown>) };
    sliceByDates(wo, "sessions_detail", keepDates, MAX_TIMELINE_DAYS);
    cloned.workout = wo;
  }
  if (cloned.weight && typeof cloned.weight === "object") {
    const wt = { ...(cloned.weight as Record<string, unknown>) };
    sliceByDates(wt, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.weight = wt;
  }
  if (cloned.activity && typeof cloned.activity === "object") {
    const act = { ...(cloned.activity as Record<string, unknown>) };
    sliceByDates(act, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.activity = act;
  }
  if (cloned.sleep && typeof cloned.sleep === "object") {
    const slp = { ...(cloned.sleep as Record<string, unknown>) };
    sliceByDates(slp, "series", keepDates, MAX_TIMELINE_DAYS);
    cloned.sleep = slp;
  }

  return cloned;
}
