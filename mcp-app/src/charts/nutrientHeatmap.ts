import { codeLabel, tr } from "../i18n";
import { esc, fmtNum, tooltipAttr } from "./shared";

export interface MealSubsetAgg {
  meal_count: number;
  days: number;
  avg_score: number | null;
  nutrients?: Record<string, number | null>;
  late_night_count?: number;
  snack_count?: number;
}

const TYPE_ORDER = ["breakfast", "lunch", "dinner", "snack", "late_night", "unknown"];

interface NutrientCol {
  key: "protein" | "fiber" | "refined_carb" | "fat" | "sodium";
  label: string;
  goodHigh: boolean;
}

const NUTRIENT_COLS: NutrientCol[] = [
  {
    key: "protein",
    get label() {
      return tr("단백질", "Protein");
    },
    goodHigh: true,
  },
  {
    key: "fiber",
    get label() {
      return tr("식이섬유", "Fiber");
    },
    goodHigh: true,
  },
  {
    key: "refined_carb",
    get label() {
      return tr("정제탄수", "Refined carbs");
    },
    goodHigh: false,
  },
  {
    key: "fat",
    get label() {
      return tr("지방", "Fat");
    },
    goodHigh: false,
  },
  {
    key: "sodium",
    get label() {
      return tr("나트륨", "Sodium");
    },
    goodHigh: false,
  },
];

function classifyHeatCell(col: NutrientCol, val: number | null | undefined): { cls: string; badge: string } {
  if (val == null) return { cls: "heat-neutral", badge: "" };
  if (col.goodHigh) {
    if (val >= 3.3) return { cls: "heat-good-2", badge: "" };
    if (val >= 2.4) return { cls: "heat-good-1", badge: "" };
    if (col.key === "fiber" && val < 2.0) return { cls: "heat-warn-2 is-flagged", badge: tr("부족", "Short") };
    if (val < 1.8) return { cls: "heat-warn-1 is-flagged", badge: tr("낮음", "Low") };
    return { cls: "heat-neutral", badge: "" };
  }
  // Lower is better (refined_carb, fat, sodium)
  if (val >= 3.8) return { cls: "heat-warn-3 is-flagged", badge: tr("높음", "High") };
  if (val >= 3.3) return { cls: "heat-warn-2 is-flagged", badge: tr("주의", "Caution") };
  if (val >= 2.8) return { cls: "heat-warn-1", badge: "" };
  if (val <= 1.8) return { cls: "heat-good-1", badge: "" };
  return { cls: "heat-neutral", badge: "" };
}

export function renderNutrientHeatmap(
  mealSummary: {
    by_meal_type?: Record<string, MealSubsetAgg>;
    by_meal_style?: Record<string, MealSubsetAgg>;
  },
  axis: "type" | "style",
): string {
  const source = axis === "type" ? mealSummary?.by_meal_type ?? {} : mealSummary?.by_meal_style ?? {};
  const entries = Object.entries(source);
  if (entries.length === 0) {
    return `<p class="empty-inline">${tr("식단 분류 데이터가 없습니다.", "No meal categories to show.")}</p>`;
  }

  entries.sort(([aKey, aVal], [bKey, bVal]) => {
    if (axis === "type") {
      const ia = TYPE_ORDER.indexOf(aKey);
      const ib = TYPE_ORDER.indexOf(bKey);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    }
    return (bVal.meal_count ?? 0) - (aVal.meal_count ?? 0);
  });

  const rowsHtml = entries
    .map(([rowKey, agg]) => {
      const rowLabel = codeLabel(axis === "type" ? "meal_type" : "meal_style", rowKey);
      const nuts = agg.nutrients ?? {};
      const score = agg.avg_score;
      const scoreCls = score != null && score >= 3.3 ? "heat-good-1" : score != null && score < 2.6 ? "heat-warn-2" : "heat-neutral";

      const nutCells = NUTRIENT_COLS.map((col) => {
        const val = nuts[col.key];
        const { cls, badge } = classifyHeatCell(col, val);
        const tipTitle = `${rowLabel} · ${col.label}`;
        const tipLines = [
          tr(`평균 ${fmtNum(val, 2)} / 5.0 (${agg.meal_count}끼 기준)`, `Average ${fmtNum(val, 2)} / 5.0 (${agg.meal_count} meals)`),
          col.goodHigh
            ? tr("높을수록 양호 (식이섬유 < 2.0 부족)", "Higher is better (fiber < 2.0 is short)")
            : tr("낮을수록 양호 (>= 3.3 주의/높음)", "Lower is better (3.3+ is caution/high)"),
        ];
        return `
          <td class="heat-cell ${cls}" ${tooltipAttr(tipTitle, tipLines)}>
            <span class="heat-val num">${fmtNum(val, 2)}</span>
            ${badge ? `<span class="heat-flag">${badge}</span>` : ""}
          </td>
        `;
      }).join("");

      return `
        <tr>
          <th scope="row" class="heat-row-head">
            <span>${esc(rowLabel)}</span>
            <span class="muted num heat-count">${agg.meal_count}${tr("끼", "")}</span>
          </th>
          <td class="heat-cell ${scoreCls}">
            <span class="heat-val num">${fmtNum(score, 2)}</span>
          </td>
          ${nutCells}
        </tr>
      `;
    })
    .join("");

  return `
    <div class="heatmap-legend-bar muted">
      <span><strong>↑</strong> ${tr("높을수록 좋음 (단백질·식이섬유)", "higher is better (protein, fiber)")}</span>
      <span><strong>↓</strong> ${tr("낮을수록 좋음 (정제탄수·지방·나트륨)", "lower is better (refined carbs, fat, sodium)")}</span>
      <span>${tr("점선 테두리 = 우선 개선 병목", "dashed border = fix first")}</span>
    </div>
    <div class="table-scroll-wrap" tabindex="0" role="region" aria-label="${axis === "type" ? tr("식사종류별 5대 영양소 병목 히트맵", "Nutrient heatmap by meal") : tr("식사방식별 5대 영양소 병목 히트맵", "Nutrient heatmap by meal source")}">
      <table class="heatmap-table">
        <caption class="visually-hidden">${axis === "type" ? tr("식사종류별 식단 점수 및 5대 지표 평균", "Meal score and five indicators by meal") : tr("식사방식별 식단 점수 및 5대 지표 평균", "Meal score and five indicators by meal source")}</caption>
        <thead>
          <tr>
            <th scope="col">${axis === "type" ? tr("식사종류", "Meal") : tr("식사방식", "Source")}</th>
            <th scope="col" class="num">${tr("점수 ↑", "Score ↑")}</th>
            ${NUTRIENT_COLS.map((c) => `<th scope="col" class="num">${esc(c.label)} ${c.goodHigh ? "↑" : "↓"}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  `;
}
