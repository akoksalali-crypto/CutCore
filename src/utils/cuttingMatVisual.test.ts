import { describe, expect, it } from "vitest";
import {
  CUTTING_MAT_PRESETS,
  DEFAULT_CUTTING_MAT_ID,
  findCuttingMatPreset,
} from "./cuttingMatVisual";

describe("cuttingMatVisual", () => {
  it("contains unique presets with valid positive dimensions", () => {
    const ids = new Set<string>();
    for (const p of CUTTING_MAT_PRESETS) {
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(p.w).toBeGreaterThan(0);
      expect(p.h).toBeGreaterThan(0);
      expect(p.lipTopMm).toBeGreaterThanOrEqual(0);
      expect(p.lipSideMm).toBeGreaterThanOrEqual(0);
      expect(p.lipBottomMm).toBeGreaterThanOrEqual(0);
    }
    expect(findCuttingMatPreset(DEFAULT_CUTTING_MAT_ID)?.id).toBe("cameo_12x12");
  });

  it("matches presets by exact id first and falls back to dimensions", () => {
    const exact = findCuttingMatPreset("strong_grip_12x12", 304.8, 304.8);
    expect(exact?.kind).toBe("strong_tack");

    const fallbackA4 = findCuttingMatPreset(undefined, 210.1, 296.9);
    expect(fallbackA4?.id).toBe("a4");

    expect(findCuttingMatPreset("unknown-id", 123, 456)).toBeNull();
  });
});
