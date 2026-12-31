import type { LabelGridPreset, LabelGridSettings } from "../types";
import { roundMm } from "./coords";

export const LABEL_GRID_PRESETS_STORAGE_KEY = "cutcore-label-grid-presets-v1";

export const DEFAULT_LABEL_GRID_SETTINGS: LabelGridSettings = {
  enabled: false,
  cellWidthMm: 52.5,
  cellHeightMm: 33,
  gapXMm: 0,
  gapYMm: 0,
  marginLeftMm: 0,
  marginTopMm: 0,
  marginRightMm: 0,
  marginBottomMm: 0,
  cornerRadiusMm: 0,
  safeMarginMm: 1.5,
  snapToCells: true,
  disabledCells: [],
};

export const BUILTIN_LABEL_GRID_PRESETS: LabelGridPreset[] = [
  {
    id: "a4_4x9_52_5x33",
    name: "A4 4×9 — 52.5×33 mm (36 Etiket)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 52.5,
    cellHeightMm: 33,
    gapXMm: 0,
    gapYMm: 0,
    marginLeftMm: 0,
    marginTopMm: 0,
    marginRightMm: 0,
    marginBottomMm: 0,
    cornerRadiusMm: 0,
    safeMarginMm: 1.5,
    builtin: true,
  },
  {
    id: "a4_3x8_70x37",
    name: "A4 3×8 — 70×37 mm (24 Etiket)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 70,
    cellHeightMm: 37,
    gapXMm: 0,
    gapYMm: 0,
    marginLeftMm: 0,
    marginTopMm: 0.5,
    marginRightMm: 0,
    marginBottomMm: 0.5,
    cornerRadiusMm: 0,
    safeMarginMm: 1.5,
    builtin: true,
  },
  {
    id: "a4_3x7_70x42_4",
    name: "A4 3×7 — 70×42.4 mm (21 Etiket)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 70,
    cellHeightMm: 42.4,
    gapXMm: 0,
    gapYMm: 0,
    marginLeftMm: 0,
    marginTopMm: 0,
    marginRightMm: 0,
    marginBottomMm: 0,
    cornerRadiusMm: 0,
    safeMarginMm: 1.5,
    builtin: true,
  },
  {
    id: "a4_3x7_avery_l7160",
    name: "A4 3×7 — 63.5×38.1 mm (Avery L7160)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 63.5,
    cellHeightMm: 38.1,
    gapXMm: 2.5,
    gapYMm: 0,
    marginLeftMm: 7.2,
    marginTopMm: 15.1,
    marginRightMm: 7.2,
    marginBottomMm: 15.1,
    cornerRadiusMm: 2,
    safeMarginMm: 1.5,
    builtin: true,
  },
  {
    id: "a4_2x5_105x59_4",
    name: "A4 2×5 — 105×59.4 mm (10 Etiket)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 105,
    cellHeightMm: 59.4,
    gapXMm: 0,
    gapYMm: 0,
    marginLeftMm: 0,
    marginTopMm: 0,
    marginRightMm: 0,
    marginBottomMm: 0,
    cornerRadiusMm: 0,
    safeMarginMm: 2,
    builtin: true,
  },
  {
    id: "a4_2x4_105x74",
    name: "A4 2×4 — 105×74 mm (8 Etiket)",
    pageWidthMm: 210,
    pageHeightMm: 297,
    cellWidthMm: 105,
    cellHeightMm: 74,
    gapXMm: 0,
    gapYMm: 0,
    marginLeftMm: 0,
    marginTopMm: 0.5,
    marginRightMm: 0,
    marginBottomMm: 0.5,
    cornerRadiusMm: 0,
    safeMarginMm: 2,
    builtin: true,
  },
];

export interface LabelGridCell {
  key: string;
  row: number;
  col: number;
  index: number;
  /** Top-left X offset from the left edge of the sheet (mm). */
  xMm: number;
  /** Top-left Y offset from the top edge of the sheet (mm). */
  yMm: number;
  widthMm: number;
  heightMm: number;
  /** Center X offset from the left edge of the sheet (mm). */
  cxMm: number;
  /** Center Y offset from the top edge of the sheet (mm). */
  cyMm: number;
  disabled: boolean;
}

export interface LabelGridLayout {
  cols: number;
  rows: number;
  totalCount: number;
  activeCount: number;
  usedWidthMm: number;
  usedHeightMm: number;
  cells: LabelGridCell[];
}

function clampNonNegative(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Computes row-major label cells in top-down sheet coordinates (x right, y down)
 * for any material/page size and dynamic label dimensions.
 */
export function computeLabelGridLayout(
  sheetWidthMm: number,
  sheetHeightMm: number,
  settings: LabelGridSettings,
): LabelGridLayout {
  const sheetW = clampNonNegative(sheetWidthMm);
  const sheetH = clampNonNegative(sheetHeightMm);
  const cellW = Math.max(1, Number.isFinite(settings.cellWidthMm) ? settings.cellWidthMm : 52.5);
  const cellH = Math.max(1, Number.isFinite(settings.cellHeightMm) ? settings.cellHeightMm : 33);
  const gapX = clampNonNegative(settings.gapXMm);
  const gapY = clampNonNegative(settings.gapYMm);
  const ml = clampNonNegative(settings.marginLeftMm);
  const mt = clampNonNegative(settings.marginTopMm);
  const mr = clampNonNegative(settings.marginRightMm);
  const mb = clampNonNegative(settings.marginBottomMm);

  const usableW = Math.max(0, sheetW - ml - mr);
  const usableH = Math.max(0, sheetH - mt - mb);

  const cols = usableW + 0.05 >= cellW ? Math.floor((usableW + gapX + 0.05) / (cellW + gapX)) : 0;
  const rows = usableH + 0.05 >= cellH ? Math.floor((usableH + gapY + 0.05) / (cellH + gapY)) : 0;

  const disabledSet = new Set(settings.disabledCells ?? []);
  const cells: LabelGridCell[] = [];
  let activeCount = 0;

  for (let row = 0; row < rows; row += 1) {
    const yMm = mt + row * (cellH + gapY);
    for (let col = 0; col < cols; col += 1) {
      const xMm = ml + col * (cellW + gapX);
      const key = `${row}:${col}`;
      const disabled = disabledSet.has(key);
      if (!disabled) activeCount += 1;
      cells.push({
        key,
        row,
        col,
        index: row * cols + col + 1,
        xMm: roundMm(xMm),
        yMm: roundMm(yMm),
        widthMm: roundMm(cellW),
        heightMm: roundMm(cellH),
        cxMm: roundMm(xMm + cellW * 0.5),
        cyMm: roundMm(yMm + cellH * 0.5),
        disabled,
      });
    }
  }

  const usedWidthMm = cols > 0 ? roundMm(cols * cellW + (cols - 1) * gapX) : 0;
  const usedHeightMm = rows > 0 ? roundMm(rows * cellH + (rows - 1) * gapY) : 0;

  return {
    cols,
    rows,
    totalCount: cells.length,
    activeCount,
    usedWidthMm,
    usedHeightMm,
    cells,
  };
}

/**
 * Returns the nearest active (non-disabled) label cell to `(cxMm, cyMm)` in top-down sheet coordinates.
 */
export function findNearestLabelCell(
  cxMm: number,
  cyMm: number,
  layout: LabelGridLayout,
  maxDistMm = Infinity,
): LabelGridCell | null {
  let best: LabelGridCell | null = null;
  let bestDist = maxDistMm;
  for (const cell of layout.cells) {
    if (cell.disabled) continue;
    const d = Math.hypot(cell.cxMm - cxMm, cell.cyMm - cyMm);
    if (d <= bestDist) {
      bestDist = d;
      best = cell;
    }
  }
  return best;
}

/**
 * Computes a proportional scale factor so a `(boundsW, boundsH)` object fits inside
 * a `(cellW, cellH)` label cell honoring `safeMarginMm` on each side.
 */
export function computeFitScaleForCell(
  boundsW: number,
  boundsH: number,
  cellW: number,
  cellH: number,
  safeMarginMm: number,
): number {
  if (!Number.isFinite(boundsW) || !Number.isFinite(boundsH) || boundsW <= 1e-4 || boundsH <= 1e-4) {
    return 1;
  }
  const margin = clampNonNegative(safeMarginMm);
  const availW = Math.max(1, cellW - margin * 2);
  const availH = Math.max(1, cellH - margin * 2);
  return Math.min(availW / boundsW, availH / boundsH);
}

export function loadUserLabelGridPresets(): LabelGridPreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(LABEL_GRID_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LabelGridPreset =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        Number.isFinite(item.cellWidthMm) &&
        Number.isFinite(item.cellHeightMm),
    );
  } catch {
    return [];
  }
}

export function saveUserLabelGridPresets(presets: LabelGridPreset[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LABEL_GRID_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota/availability errors.
  }
}

export type LabelFillOrder = "block" | "alternate";

/**
 * Assigns design indices (`0..designCount-1`) across `cellCount` active label cells.
 * - `"block"`: divides cells evenly into contiguous blocks (e.g. 36 cells, 3 designs -> 12 A, 12 B, 12 C).
 * - `"alternate"`: cycles through designs one by one (e.g. A, B, C, A, B, C...).
 */
export function assignDesignsToLabelCells(
  cellCount: number,
  designCount: number,
  order: LabelFillOrder,
): number[] {
  if (cellCount <= 0 || designCount <= 0) return [];
  if (designCount === 1) return Array.from({ length: cellCount }, () => 0);
  if (order === "alternate") {
    return Array.from({ length: cellCount }, (_, i) => i % designCount);
  }
  const base = Math.floor(cellCount / designCount);
  const rem = cellCount % designCount;
  const out: number[] = [];
  for (let d = 0; d < designCount; d += 1) {
    const qty = base + (d < rem ? 1 : 0);
    for (let k = 0; k < qty; k += 1) {
      out.push(d);
    }
  }
  return out;
}
