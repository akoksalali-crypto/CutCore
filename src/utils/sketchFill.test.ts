import { describe, expect, it } from "vitest";
import {
  buildReleasedSketchVectorShape,
  expandShapesWithSketchFill,
  hasActiveSketchFill,
  shapeToLocalClosedPolylines,
} from "./sketchFill";
import type { CanvasShape, RectShape } from "../types";

describe("sketchFill", () => {
  const sampleRect: RectShape = {
    id: "r1",
    type: "rect",
    layerId: "layer-cut",
    x: 40,
    y: 50,
    width: 30,
    height: 20,
    rotation: 90,
    sketchFill: {
      pattern: "lines",
      spacingMm: 2,
      angleDeg: 0,
      insetMm: 0.5,
      generatedWidthMm: 30,
      generatedHeightMm: 20,
      localPaths: [
        {
          closed: false,
          points: [
            [1, 10],
            [29, 10],
          ],
        },
      ],
    },
  };

  it("extracts closed local polylines normalized at origin with zero rotation", () => {
    const polys = shapeToLocalClosedPolylines(sampleRect);
    expect(polys.length).toBe(1);
    expect(polys[0].closed).toBe(true);
    const xs = polys[0].points.map((p) => p[0]);
    const ys = polys[0].points.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(0, 3);
    expect(Math.max(...xs)).toBeCloseTo(30, 3);
    expect(Math.min(...ys)).toBeCloseTo(0, 3);
    expect(Math.max(...ys)).toBeCloseTo(20, 3);
  });

  it("releases sketch fill into rotated world VectorShape", () => {
    const released = buildReleasedSketchVectorShape(sampleRect, "sk1", "layer-draw");
    expect(released).not.toBeNull();
    expect(released!.layerId).toBe("layer-draw");
    // 90 deg CCW rotated horizontal line across center (55, 60) becomes vertical
    expect(released!.height).toBeCloseTo(28, 1);
  });

  it("expands sketch-filled shapes for downstream CAM IPC and keeps normal shapes intact", () => {
    const plain: CanvasShape = {
      id: "r2",
      type: "rect",
      layerId: "layer-cut",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      rotation: 0,
    };
    expect(hasActiveSketchFill(sampleRect)).toBe(true);
    expect(hasActiveSketchFill(plain)).toBe(false);

    const expanded = expandShapesWithSketchFill([sampleRect, plain]);
    expect(expanded.length).toBe(3);
    expect(expanded[0].id).toBe("r1");
    expect("sketchFill" in expanded[0]).toBe(false);
    expect(expanded[1].id).toBe("r1__sketch");
    expect(expanded[1].type).toBe("vector");
    expect(expanded[2]).toBe(plain);
  });
});
