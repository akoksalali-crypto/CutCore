import { describe, expect, it } from "vitest";
import {
  BUILTIN_LABEL_GRID_PRESETS,
  DEFAULT_LABEL_GRID_SETTINGS,
  assignDesignsToLabelCells,
  computeFitScaleForCell,
  computeLabelGridLayout,
  findNearestLabelCell,
} from "./labelGrid";

describe("labelGrid", () => {
  it("computes exact 4x9 = 36 cells for A4 with 52.5x33 mm labels", () => {
    const layout = computeLabelGridLayout(210, 297, {
      ...DEFAULT_LABEL_GRID_SETTINGS,
      enabled: true,
      cellWidthMm: 52.5,
      cellHeightMm: 33,
    });

    expect(layout.cols).toBe(4);
    expect(layout.rows).toBe(9);
    expect(layout.totalCount).toBe(36);
    expect(layout.activeCount).toBe(36);
    expect(layout.usedWidthMm).toBeCloseTo(210, 2);
    expect(layout.usedHeightMm).toBeCloseTo(297, 2);

    const first = layout.cells[0];
    expect(first.key).toBe("0:0");
    expect(first.index).toBe(1);
    expect(first.xMm).toBe(0);
    expect(first.yMm).toBe(0);
    expect(first.cxMm).toBe(26.25);
    expect(first.cyMm).toBe(16.5);

    const last = layout.cells[35];
    expect(last.key).toBe("8:3");
    expect(last.index).toBe(36);
    expect(last.xMm).toBe(157.5);
    expect(last.yMm).toBe(264);
  });

  it("supports margins and gaps for Avery L7160 preset (3x7 = 21)", () => {
    const preset = BUILTIN_LABEL_GRID_PRESETS.find((p) => p.id === "a4_3x7_avery_l7160");
    expect(preset).toBeDefined();
    const layout = computeLabelGridLayout(preset!.pageWidthMm, preset!.pageHeightMm, {
      ...DEFAULT_LABEL_GRID_SETTINGS,
      enabled: true,
      cellWidthMm: preset!.cellWidthMm,
      cellHeightMm: preset!.cellHeightMm,
      gapXMm: preset!.gapXMm,
      gapYMm: preset!.gapYMm,
      marginLeftMm: preset!.marginLeftMm,
      marginTopMm: preset!.marginTopMm,
      marginRightMm: preset!.marginRightMm,
      marginBottomMm: preset!.marginBottomMm,
      cornerRadiusMm: preset!.cornerRadiusMm,
      safeMarginMm: preset!.safeMarginMm,
    });

    expect(layout.cols).toBe(3);
    expect(layout.rows).toBe(7);
    expect(layout.totalCount).toBe(21);
    expect(layout.cells[0].xMm).toBe(7.2);
    expect(layout.cells[0].yMm).toBe(15.1);
    expect(layout.cells[1].xMm).toBe(73.2); // 7.2 + 63.5 + 2.5
  });

  it("skips disabled cells in activeCount and findNearestLabelCell", () => {
    const layout = computeLabelGridLayout(210, 297, {
      ...DEFAULT_LABEL_GRID_SETTINGS,
      enabled: true,
      cellWidthMm: 52.5,
      cellHeightMm: 33,
      disabledCells: ["0:0", "0:1"],
    });

    expect(layout.totalCount).toBe(36);
    expect(layout.activeCount).toBe(34);

    const nearest = findNearestLabelCell(26.25, 16.5, layout);
    expect(nearest).not.toBeNull();
    expect(nearest!.key).toBe("1:0");

    const capped = findNearestLabelCell(26.25, 16.5, layout, 10);
    expect(capped).toBeNull();
  });

  it("computes proportional fit scale respecting safeMarginMm", () => {
    // Available box: (52.5 - 3) x (33 - 3) = 49.5 x 30
    const sWide = computeFitScaleForCell(99, 30, 52.5, 33, 1.5);
    expect(sWide).toBeCloseTo(0.5, 4);

    const sTall = computeFitScaleForCell(40, 60, 52.5, 33, 1.5);
    expect(sTall).toBeCloseTo(0.5, 4);
  });

  it("distributes multiple designs across cells in block and alternate orders", () => {
    const block36 = assignDesignsToLabelCells(36, 3, "block");
    expect(block36).toHaveLength(36);
    expect(block36.slice(0, 12).every((v) => v === 0)).toBe(true);
    expect(block36.slice(12, 24).every((v) => v === 1)).toBe(true);
    expect(block36.slice(24, 36).every((v) => v === 2)).toBe(true);

    const block10 = assignDesignsToLabelCells(10, 3, "block");
    expect(block10).toEqual([0, 0, 0, 0, 1, 1, 1, 2, 2, 2]);

    const alt6 = assignDesignsToLabelCells(6, 3, "alternate");
    expect(alt6).toEqual([0, 1, 2, 0, 1, 2]);

    expect(assignDesignsToLabelCells(0, 3, "block")).toEqual([]);
    expect(assignDesignsToLabelCells(4, 1, "alternate")).toEqual([0, 0, 0, 0]);
  });
});
