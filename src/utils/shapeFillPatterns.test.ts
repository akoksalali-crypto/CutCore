import { describe, expect, it } from "vitest";
import {
  BUILTIN_FILL_PATTERNS,
  DEFAULT_GRADIENT_FILL,
  DEFAULT_PATTERN_FILL,
  DEFAULT_SOLID_FILL,
  hasActiveVisualFill,
  hydrateShapesWithFillPatternDataUrls,
  isFillableShape,
  resolveFillOpacity,
} from "./shapeFillPatterns";
import type { CanvasShape } from "../types";

describe("shapeFillPatterns", () => {
  it("defines 20 unique built-in pattern presets", () => {
    expect(BUILTIN_FILL_PATTERNS.length).toBe(20);
    const ids = new Set(BUILTIN_FILL_PATTERNS.map((p) => p.id));
    expect(ids.size).toBe(20);
    expect(ids.has("chevron_blue")).toBe(true);
  });

  it("correctly identifies fillable shapes", () => {
    const rect: CanvasShape = { id: "r1", type: "rect", layerId: "l1", x: 0, y: 0, width: 10, height: 10, rotation: 0 };
    const circle: CanvasShape = { id: "c1", type: "circle", layerId: "l1", x: 0, y: 0, width: 10, height: 10, rotation: 0 };
    const line: CanvasShape = { id: "ln1", type: "line", layerId: "l1", x1: 0, y1: 0, x2: 10, y2: 10 };
    const closedVec: CanvasShape = {
      id: "v1",
      type: "vector",
      layerId: "l1",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      origWidth: 10,
      origHeight: 10,
      rotation: 0,
      paths: [{ closed: true, points: [[0, 0], [10, 0], [5, 10]] }],
    };
    const openVec: CanvasShape = {
      id: "v2",
      type: "vector",
      layerId: "l1",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      origWidth: 10,
      origHeight: 10,
      rotation: 0,
      paths: [{ closed: false, points: [[0, 0], [10, 0], [5, 10]] }],
    };

    expect(isFillableShape(rect)).toBe(true);
    expect(isFillableShape(circle)).toBe(true);
    expect(isFillableShape(line)).toBe(false);
    expect(isFillableShape(closedVec)).toBe(true);
    expect(isFillableShape(openVec)).toBe(false);
  });

  it("checks active visual fill and clamps transparency opacity", () => {
    const base: CanvasShape = { id: "r1", type: "rect", layerId: "l1", x: 0, y: 0, width: 10, height: 10, rotation: 0 };
    expect(hasActiveVisualFill(base)).toBe(false);
    expect(hasActiveVisualFill({ ...base, fillStyle: { kind: "none" } })).toBe(false);
    expect(hasActiveVisualFill({ ...base, fillStyle: DEFAULT_SOLID_FILL })).toBe(true);
    expect(hasActiveVisualFill({ ...base, fillStyle: DEFAULT_GRADIENT_FILL })).toBe(true);
    expect(hasActiveVisualFill({ ...base, fillStyle: DEFAULT_PATTERN_FILL })).toBe(true);

    expect(resolveFillOpacity(undefined)).toBe(1);
    expect(resolveFillOpacity({ kind: "solid", transparencyPct: 0 })).toBe(1);
    expect(resolveFillOpacity({ kind: "solid", transparencyPct: 40 })).toBeCloseTo(0.6, 5);
    expect(resolveFillOpacity({ kind: "solid", transparencyPct: 120 })).toBe(0);
    expect(resolveFillOpacity({ kind: "solid", transparencyPct: -20 })).toBe(1);
  });

  it("leaves non-pattern shapes unchanged during Node hydration", () => {
    const shapes: CanvasShape[] = [
      { id: "r1", type: "rect", layerId: "l1", x: 0, y: 0, width: 10, height: 10, rotation: 0, fillStyle: DEFAULT_SOLID_FILL },
      { id: "ln1", type: "line", layerId: "l1", x1: 0, y1: 0, x2: 10, y2: 10 },
    ];
    const out = hydrateShapesWithFillPatternDataUrls(shapes);
    expect(out).toBe(shapes);
  });
});
