import { esc, fmtNum, tooltipAttr } from "./shared";

export interface MealSubsetAgg {
  meal_count: number;
  days: number;
  avg_score: number | null;
  nutrients?: Record<string, number | null>;
  late_night_count?: number;
  snack_count?: number;
}

const TYPE_ORDER = ["아침", "점심", "저녁", "간식", "야식", "미분류"];

interface NutrientCol {
  key: "protein" | "fiber" | "refined_carb" | "fat" | "sodium";
  label: string;
  goodHigh: boolean;
}

const NUTRIENT_COLS: NutrientCol[] = [
  { key: "protein", label: "단백질", goodHigh: true },
  { key: "fiber", label: "식이섬유", goodHigh: true },
  { key: "refined_carb", label: "정제탄수", goodHigh: false },
  { key: "fat", label: "지방", goodHigh: false },
  { key: "sodium", label: "나트륨", goodHigh: false },
];

function classifyHeatCell(col: NutrientCol, val: number | null | undefined): { cls: string; badge: string } {
  if (val == null) return { cls: "heat-neutral", badge: "" };
  if (col.goodHigh) {
    if (val >= 3.3) return { cls: "heat-good-2", badge: "" };
    if (val >= 2.4) return { cls: "heat-good-1", badge: "" };
    if (col.key === "fiber" && val < 2.0) return { cls: "heat-warn-2 is-flagged", badge: "부족" };
    if (val < 1.8) return { cls: "heat-warn-1 is-flagged", badge: "낮음" };
    return { cls: "heat-neutral", badge: "" };
  }
  // Lower is better (refined_carb, fat, sodium)
  if (val >= 3.8) return { cls: "heat-warn-3 is-flagged", badge: "높음" };
  if (val >= 3.3) return { cls: "heat-warn-2 is-flagged", badge: "주의" };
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
    return '<p class="empty-inline">식단 분류 데이터가 없습니다.</p>';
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
    .map(([rowLabel, agg]) => {
      const nuts = agg.nutrients ?? {};
      const score = agg.avg_score;
      const scoreCls = score != null && score >= 3.3 ? "heat-good-1" : score != null && score < 2.6 ? "heat-warn-2" : "heat-neutral";

      const nutCells = NUTRIENT_COLS.map((col) => {
        const val = nuts[col.key];
        const { cls, badge } = classifyHeatCell(col, val);
        const tipTitle = `${rowLabel} · ${col.label}`;
        const tipLines = [
          `평균 ${fmtNum(val, 2)} / 5.0 (${agg.meal_count}끼 기준)`,
          col.goodHigh ? "높을수록 양호 (식이섬유 < 2.0 부족)" : "낮을수록 양호 (>= 3.3 주의/높음)",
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
            <span class="muted num heat-count">${agg.meal_count}끼</span>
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
      <span><strong>↑</strong> 높을수록 좋음 (단백질·식이섬유)</span>
      <span><strong>↓</strong> 낮을수록 좋음 (정제탄수·지방·나트륨)</span>
      <span>점선 테두리 = 우선 개선 병목</span>
    </div>
    <div class="table-scroll-wrap" tabindex="0" role="region" aria-label="${axis === "type" ? "식사종류별" : "식사방식별"} 5대 영양소 병목 히트맵">
      <table class="heatmap-table">
        <caption class="visually-hidden">${axis === "type" ? "식사종류별" : "식사방식별"} 식단 점수 및 5대 지표 평균</caption>
        <thead>
          <tr>
            <th scope="col">${axis === "type" ? "식사종류" : "식사방식"}</th>
            <th scope="col" class="num">점수 ↑</th>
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
