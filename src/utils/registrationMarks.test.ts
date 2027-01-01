import { describe, expect, it } from "vitest";
import {
  DEFAULT_REGISTRATION_MARK_SETTINGS,
  computeRegistrationMarksLayout,
  countShapesInForbiddenZones,
} from "./registrationMarks";
import type { CanvasShape } from "../types";

describe("registrationMarks", () => {
  const a4 = { minX: 0, minY: 0, maxX: 210, maxY: 297 };

  it("computes 5 marks and 3 zones for silhouette_3 style", () => {
    const layout = computeRegistrationMarksLayout(a4, {
      ...DEFAULT_REGISTRATION_MARK_SETTINGS,
      enabled: true,
      style: "silhouette_3",
      insetMm: 12,
      bottomInsetMm: 12,
      lengthMm: 15,
    });
    expect(layout.marks.length).toBe(5);
    expect(layout.forbiddenZones.length).toBe(3);
    // Sol-üst kare (world Y-yukarı): x = 12, y = 297 - 12 - 5 = 280
    expect(layout.marks[0]).toEqual({ x: 12, y: 280, w: 5, h: 5 });
    expect(layout.safeCutRect).toEqual({ x: 12, y: 12, w: 186, h: 273 });
  });

  it("computes 7 marks and 4 zones for four_corner style", () => {
    const layout = computeRegistrationMarksLayout(a4, {
      ...DEFAULT_REGISTRATION_MARK_SETTINGS,
      enabled: true,
      style: "four_corner",
      insetMm: 12,
      bottomInsetMm: 15,
      lengthMm: 20,
    });
    expect(layout.marks.length).toBe(7);
    expect(layout.forbiddenZones.length).toBe(4);
    expect(layout.marginStrips[1]).toEqual({ x: 0, y: 0, w: 210, h: 15 });
  });

  it("detects shapes overlapping corner forbidden zones and ignores centered shapes", () => {
    const layout = computeRegistrationMarksLayout(a4, {
      ...DEFAULT_REGISTRATION_MARK_SETTINGS,
      enabled: true,
      style: "four_corner",
      insetMm: 12,
      lengthMm: 15,
    });
    const vis = new Set(["l1"]);
    const inCorner: CanvasShape = {
      id: "s1",
      type: "rect",
      layerId: "l1",
      x: 15,
      y: 275,
      width: 10,
      height: 10,
      rotation: 0,
    };
    const centered: CanvasShape = {
      id: "s2",
      type: "rect",
      layerId: "l1",
      x: 90,
      y: 130,
      width: 30,
      height: 30,
      rotation: 0,
    };
    expect(countShapesInForbiddenZones([inCorner, centered], vis, layout)).toBe(1);
    expect(countShapesInForbiddenZones([centered], vis, layout)).toBe(0);
  });
});
