import { describe, expect, it } from "vitest";
import { PX_PER_MM } from "./coords";
import {
  computeRulerStepMm,
  displayToWorldCoord,
  formatRulerLabel,
  snapGuideMm,
  viewportXToWorldMm,
  viewportYToWorldMm,
  worldMmToViewportX,
  worldMmToViewportY,
  worldToDisplayCoord,
} from "./rulerMath";

describe("rulerMath", () => {
  it("picks 1-2-5 x 10^n major steps across zoom levels", () => {
    expect(computeRulerStepMm(PX_PER_MM * 10).majorMm).toBe(2); // 25 px/mm -> 2 mm = 50 px
    expect(computeRulerStepMm(PX_PER_MM * 2).majorMm).toBe(10); // 5 px/mm -> 10 mm = 50 px
    expect(computeRulerStepMm(PX_PER_MM * 1).majorMm).toBe(20); // 2.5 px/mm -> 20 mm = 50 px
    expect(computeRulerStepMm(PX_PER_MM * 0.25).majorMm).toBe(100); // 0.625 px/mm -> 100 mm = 62.5 px
    expect(computeRulerStepMm(PX_PER_MM * 40).majorMm).toBe(0.5); // 100 px/mm -> 0.5 mm = 50 px
  });

  it("round-trips viewport px and world mm for X and Y axes", () => {
    const stageX = 64.5;
    const stageY = 38.2;
    const scale = 1.75;
    const workH = 200;

    for (const x of [0, 12.5, 100, 300]) {
      const vx = worldMmToViewportX(x, stageX, scale);
      expect(viewportXToWorldMm(vx, stageX, scale)).toBeCloseTo(x, 6);
    }
    for (const y of [0, 25.25, 100, 200]) {
      const vy = worldMmToViewportY(y, stageY, scale, workH);
      expect(viewportYToWorldMm(vy, stageY, scale, workH)).toBeCloseTo(y, 6);
    }
  });

  it("converts world coordinates for all 4 origin corner flips", () => {
    expect(worldToDisplayCoord(30, 200, false)).toBe(30);
    expect(worldToDisplayCoord(30, 200, true)).toBe(170);
    expect(displayToWorldCoord(170, 200, true)).toBe(30);
    expect(displayToWorldCoord(30, 200, false)).toBe(30);
  });

  it("formats tick labels without -0 or float noise", () => {
    expect(formatRulerLabel(-0)).toBe("0");
    expect(formatRulerLabel(50.000001)).toBe("50");
    expect(formatRulerLabel(2.5)).toBe("2.5");
  });

  it("snaps guide coordinates to grid step only when Shift is pressed", () => {
    expect(snapGuideMm(12.34, 5, false)).toBe(12.34);
    expect(snapGuideMm(12.34, 5, true)).toBe(10);
    expect(snapGuideMm(12.8, 5, true)).toBe(15);
    expect(snapGuideMm(12.6, 0, true)).toBe(13);
  });
});
