import { describe, expect, it } from "vitest";
import { MASK_SHAPE_PRESETS, buildPresetMaskSubpath } from "./imageMaskShapes";

describe("buildPresetMaskSubpath", () => {
  it("builds valid closed paths inside unrotated image bounds for all 5 presets", () => {
    const img = { x: 10, y: 20, width: 60, height: 40, rotation: 0 };
    for (const preset of MASK_SHAPE_PRESETS) {
      const sub = buildPresetMaskSubpath(img, preset.id);
      expect(sub.closed).toBe(true);
      expect(sub.points.length).toBeGreaterThanOrEqual(6);
      for (const [x, y] of sub.points) {
        expect(x).toBeGreaterThanOrEqual(img.x - 1e-3);
        expect(x).toBeLessThanOrEqual(img.x + img.width + 1e-3);
        expect(y).toBeGreaterThanOrEqual(img.y - 1e-3);
        expect(y).toBeLessThanOrEqual(img.y + img.height + 1e-3);
      }
    }
  });

  it("rotates preset mask vertices around the image center", () => {
    const img = { x: 0, y: 0, width: 40, height: 20, rotation: 90 };
    const sub = buildPresetMaskSubpath(img, "circle");
    const cx = img.x + img.width / 2;
    const cy = img.y + img.height / 2;
    const ys = sub.points.map((p) => p[1]);
    // After 90 deg rotation, width (40) spans along Y axis around cy=10 => [-10, 30]
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(40, 1);
    expect((Math.max(...ys) + Math.min(...ys)) / 2).toBeCloseTo(cy, 1);
    const xs = sub.points.map((p) => p[0]);
    expect((Math.max(...xs) + Math.min(...xs)) / 2).toBeCloseTo(cx, 1);
  });
});
