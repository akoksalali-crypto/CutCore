import { describe, expect, it } from "vitest";
import type {
  CanvasShape,
  CircleShape,
  LineShape,
  RectShape,
  VectorShape,
} from "../types";
import {
  boundsContain,
  boundsIntersect,
  computeArcFrom3Points,
  filletPolyline,
  filletSingleVertex,
  getSelectionBounds,
  getShapeBounds,
  mirrorShape,
  projectPointOnSegment,
  remapShapeBounds,
  resolveRectRadii,
  rotatePointCCW,
  splitSelectedForBoolean,
  stitchTwoOpenPaths,
  translateShape,
} from "./cadGeometry";

const makeRect = (overrides: Partial<RectShape> = {}): RectShape => ({
  id: "rect-1",
  type: "rect",
  layerId: "layer-cut",
  x: 10,
  y: 20,
  width: 40,
  height: 20,
  rotation: 0,
  ...overrides,
});

const makeCircle = (overrides: Partial<CircleShape> = {}): CircleShape => ({
  id: "circle-1",
  type: "circle",
  layerId: "layer-cut",
  x: 0,
  y: 0,
  width: 30,
  height: 30,
  rotation: 0,
  ...overrides,
});

const makeLine = (overrides: Partial<LineShape> = {}): LineShape => ({
  id: "line-1",
  type: "line",
  layerId: "layer-cut",
  x1: 5,
  y1: 15,
  x2: 25,
  y2: 35,
  ...overrides,
});

const makeVector = (overrides: Partial<VectorShape> = {}): VectorShape => ({
  id: "vec-1",
  type: "vector",
  layerId: "layer-cut",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  rotation: 0,
  origWidth: 10,
  origHeight: 10,
  paths: [
    {
      closed: true,
      points: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    },
  ],
  ...overrides,
});

describe("cadGeometry", () => {
  describe("rotatePointCCW", () => {
    it("returns the same point when angle is zero", () => {
      const [x, y] = rotatePointCCW(12, 34, 5, 6, 0);
      expect(x).toBe(12);
      expect(y).toBe(34);
    });

    it("rotates 90 degrees CCW around origin", () => {
      const [x, y] = rotatePointCCW(10, 0, 0, 0, 90);
      expect(x).toBeCloseTo(0, 6);
      expect(y).toBeCloseTo(10, 6);
    });

    it("rotates 180 degrees around an arbitrary center", () => {
      const [x, y] = rotatePointCCW(15, 10, 10, 10, 180);
      expect(x).toBeCloseTo(5, 6);
      expect(y).toBeCloseTo(10, 6);
    });
  });

  describe("getShapeBounds & getSelectionBounds", () => {
    it("computes bounds for rect, circle, line, and vector", () => {
      expect(getShapeBounds(makeRect())).toEqual({
        minX: 10,
        minY: 20,
        maxX: 50,
        maxY: 40,
      });
      expect(getShapeBounds(makeCircle())).toEqual({
        minX: 0,
        minY: 0,
        maxX: 30,
        maxY: 30,
      });
      expect(getShapeBounds(makeLine({ x1: 25, y1: 35, x2: 5, y2: 15 }))).toEqual({
        minX: 5,
        minY: 15,
        maxX: 25,
        maxY: 35,
      });
      expect(getShapeBounds(makeVector({ x: 5, y: 8, width: 12, height: 6 }))).toEqual({
        minX: 5,
        minY: 8,
        maxX: 17,
        maxY: 14,
      });
    });

    it("computes expanded bounds for a 90-degree rotated rect", () => {
      const rotated = makeRect({ x: 0, y: 0, width: 40, height: 20, rotation: 90 });
      const b = getShapeBounds(rotated);
      // Center is (20, 10), rotated 90 deg becomes width 20, height 40
      expect(b.minX).toBeCloseTo(10, 5);
      expect(b.maxX).toBeCloseTo(30, 5);
      expect(b.minY).toBeCloseTo(-10, 5);
      expect(b.maxY).toBeCloseTo(30, 5);
    });

    it("returns null for empty selection and union bounds for multiple shapes", () => {
      expect(getSelectionBounds([])).toBeNull();
      const union = getSelectionBounds([makeRect(), makeCircle()]);
      expect(union).toEqual({ minX: 0, minY: 0, maxX: 50, maxY: 40 });
    });
  });

  describe("boundsContain & boundsIntersect", () => {
    const outer = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const inner = { minX: 10, minY: 10, maxX: 50, maxY: 50 };
    const overlap = { minX: 40, minY: 40, maxX: 120, maxY: 120 };
    const disjoint = { minX: 110, minY: 110, maxX: 150, maxY: 150 };

    it("checks containment accurately", () => {
      expect(boundsContain(outer, inner)).toBe(true);
      expect(boundsContain(outer, overlap)).toBe(false);
      expect(boundsContain(inner, outer)).toBe(false);
    });

    it("checks intersection accurately", () => {
      expect(boundsIntersect(outer, inner)).toBe(true);
      expect(boundsIntersect(outer, overlap)).toBe(true);
      expect(boundsIntersect(outer, disjoint)).toBe(false);
    });
  });

  describe("translateShape & mirrorShape", () => {
    it("translates rect and line shapes", () => {
      const movedRect = translateShape(makeRect(), 5, -10) as RectShape;
      expect(movedRect.x).toBe(15);
      expect(movedRect.y).toBe(10);

      const movedLine = translateShape(makeLine(), -2, 3) as LineShape;
      expect(movedLine.x1).toBe(3);
      expect(movedLine.y1).toBe(18);
      expect(movedLine.x2).toBe(23);
      expect(movedLine.y2).toBe(38);
    });

    it("mirrors rect, line, and vector horizontally and vertically", () => {
      const mr = mirrorShape(makeRect({ x: 10, y: 20, width: 20, height: 10, rotation: 15 }), "h", 50) as RectShape;
      // Original center X = 20 -> mirrored around 50 -> 80 -> new x = 70
      expect(mr.x).toBe(70);
      expect(mr.y).toBe(20);
      expect(mr.rotation).toBe(-15);

      const ml = mirrorShape(makeLine({ x1: 10, y1: 5, x2: 20, y2: 15 }), "v", 20) as LineShape;
      expect(ml.y1).toBe(35);
      expect(ml.y2).toBe(25);
      expect(ml.x1).toBe(10);

      const mv = mirrorShape(makeVector({ x: 0, y: 0, width: 10, height: 10, origWidth: 10, origHeight: 10 }), "h", 10) as VectorShape;
      expect(mv.x).toBe(10);
      expect(mv.paths[0].points[0]).toEqual([10, 0]);
      expect(mv.paths[0].points[1]).toEqual([0, 0]);
    });
  });

  describe("resolveRectRadii", () => {
    it("uses uniform cornerRadius when cornerRadii is not provided", () => {
      expect(resolveRectRadii(40, 20, 5)).toEqual([5, 5, 5, 5]);
    });

    it("supports independent 4 corners", () => {
      expect(resolveRectRadii(40, 30, 0, [2, 4, 6, 8])).toEqual([2, 4, 6, 8]);
    });

    it("proportionally clamps radii when adjacent sum exceeds width or height", () => {
      const [tl, tr, br, bl] = resolveRectRadii(20, 10, 0, [10, 10, 0, 0]);
      // Top edge fits (20 <= 20), left edge fits (10 <= 10), right edge fits (10 <= 10)
      expect([tl, tr, br, bl]).toEqual([10, 10, 0, 0]);

      const clamped = resolveRectRadii(10, 10, 8);
      // Each edge sum is 16 > 10 => scale = 10/16 = 0.625 => 8 * 0.625 = 5
      expect(clamped[0]).toBeCloseTo(5, 6);
      expect(clamped[1]).toBeCloseTo(5, 6);
      expect(clamped[2]).toBeCloseTo(5, 6);
      expect(clamped[3]).toBeCloseTo(5, 6);
    });

    it("clamps negative radii to zero", () => {
      expect(resolveRectRadii(40, 20, -3)).toEqual([0, 0, 0, 0]);
    });
  });

  describe("filletPolyline & filletSingleVertex", () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ];

    it("rounds corners on a closed square polyline", () => {
      const filleted = filletPolyline(square, true, 3);
      expect(filleted.length).toBeGreaterThan(square.length);
      // Sharp corner (0,0) should no longer exist in the rounded output
      expect(filleted.some(([x, y]) => Math.hypot(x, y) < 0.05)).toBe(false);
    });

    it("keeps endpoints intact on an open polyline", () => {
      const open: Array<[number, number]> = [
        [0, 0],
        [20, 0],
        [20, 20],
      ];
      const filleted = filletPolyline(open, false, 3);
      expect(filleted[0]).toEqual([0, 0]);
      expect(filleted[filleted.length - 1]).toEqual([20, 20]);
      expect(filleted.length).toBeGreaterThan(3);
    });

    it("fillets only the requested single vertex", () => {
      const res = filletSingleVertex(square, true, 1, 3);
      expect(res).not.toBeNull();
      expect(res!.arcPoints.length).toBeGreaterThan(2);
      // Vertices 0, 2, 3 remain untouched
      expect(res!.points[0]).toEqual([0, 0]);
      expect(res!.points[res!.points.length - 2]).toEqual([20, 20]);
      expect(res!.points[res!.points.length - 1]).toEqual([0, 20]);
      // Open path endpoint cannot be filleted
      expect(filletSingleVertex([[0, 0], [10, 0], [10, 10]], false, 0, 2)).toBeNull();
    });
  });

  describe("computeArcFrom3Points", () => {
    it("returns null for collinear points", () => {
      expect(computeArcFrom3Points([0, 0], [10, 0], [5, 0])).toBeNull();
    });

    it("computes a semicircle arc through the top apex", () => {
      const arc = computeArcFrom3Points([10, 0], [-10, 0], [0, 10]);
      expect(arc).not.toBeNull();
      expect(arc!.cx).toBeCloseTo(0, 5);
      expect(arc!.cy).toBeCloseTo(0, 5);
      expect(arc!.radius).toBeCloseTo(10, 5);
      expect(arc!.sweepDeg).toBeCloseTo(180, 2);
      expect(arc!.points[0]).toEqual([10, 0]);
      expect(arc!.points[arc!.points.length - 1]).toEqual([-10, 0]);
    });
  });

  describe("projectPointOnSegment", () => {
    it("projects an interior point perpendicularly", () => {
      const proj = projectPointOnSegment([5, 4], [0, 0], [10, 0]);
      expect(proj.point[0]).toBeCloseTo(5, 6);
      expect(proj.point[1]).toBeCloseTo(0, 6);
      expect(proj.t).toBeCloseTo(0.5, 6);
      expect(proj.dist).toBeCloseTo(4, 6);
    });

    it("clamps projection parameter to [0.03, 0.97]", () => {
      const left = projectPointOnSegment([-10, 0], [0, 0], [10, 0]);
      const right = projectPointOnSegment([20, 0], [0, 0], [10, 0]);
      expect(left.t).toBeCloseTo(0.03, 6);
      expect(right.t).toBeCloseTo(0.97, 6);
    });
  });

  describe("stitchTwoOpenPaths", () => {
    it("stitches end-to-start and merges duplicate junction point", () => {
      const merged = stitchTwoOpenPaths(
        [
          [0, 0],
          [10, 0],
        ],
        "end",
        [
          [10, 0],
          [20, 0],
        ],
        "start",
        true,
      );
      expect(merged).toEqual([
        [0, 0],
        [10, 0],
        [20, 0],
      ]);
    });

    it("reverses segments when stitching start-to-end", () => {
      const stitched = stitchTwoOpenPaths(
        [
          [10, 0],
          [20, 0],
        ],
        "start",
        [
          [0, 0],
          [10, 0],
        ],
        "end",
        true,
      );
      expect(stitched).toEqual([
        [20, 0],
        [10, 0],
        [0, 0],
      ]);
    });
  });

  describe("splitSelectedForBoolean", () => {
    it("respects click order for A vs B operands", () => {
      const a = makeRect({ id: "a", x: 0, y: 0 });
      const b = makeCircle({ id: "b", x: 20, y: 0 });
      const shapes: CanvasShape[] = [a, b];

      const ab = splitSelectedForBoolean(shapes, ["a", "b"]);
      expect(ab.operandCount).toBe(2);
      expect(ab.subjectLabel).toBe("Şekil A");
      expect(ab.clipLabel).toBe("Şekil B");
      // Rect has 4 vertices, circle has 64 vertices
      expect(ab.subject[0].points.length).toBe(4);
      expect(ab.clip[0].points.length).toBe(64);

      const ba = splitSelectedForBoolean(shapes, ["b", "a"]);
      expect(ba.subject[0].points.length).toBe(64);
      expect(ba.clip[0].points.length).toBe(4);
    });

    it("groups shapes by groupId into a single operand unit", () => {
      const g1 = makeRect({ id: "r1", groupId: "grp-1", x: 0, y: 0 });
      const g2 = makeRect({ id: "r2", groupId: "grp-1", x: 10, y: 0 });
      const b = makeCircle({ id: "c1", x: 25, y: 0 });
      const locked = makeRect({ id: "locked", locked: true });

      const ops = splitSelectedForBoolean([g1, g2, b, locked], ["r1", "r2", "c1", "locked"]);
      expect(ops.operandCount).toBe(2);
      expect(ops.subject.length).toBe(2);
      expect(ops.clip.length).toBe(1);
      expect(ops.subjectLabel).toContain("Grup A");
      expect(ops.subjectLabel).toContain("2 parça");
    });

    it("handles fewer than 2 operands gracefully", () => {
      const a = makeRect({ id: "a" });
      const single = splitSelectedForBoolean([a], ["a"]);
      expect(single.operandCount).toBe(1);
      expect(single.clip).toEqual([]);
      expect(single.clipLabel).toBe("—");
    });
  });

  describe("remapShapeBounds", () => {
    it("uniformly scales multiple shapes while keeping top-left anchor pinned", () => {
      const rect = makeRect({
        id: "r1",
        x: 10,
        y: 10,
        width: 20,
        height: 10,
        cornerRadius: 2,
        cornerRadii: [1, 2, 3, 4],
        manualTabs: [[20, 10]],
      });
      const circle = makeCircle({ id: "c1", x: 30, y: 20, width: 10, height: 10 });
      const line: LineShape = {
        id: "l1",
        type: "line",
        layerId: "layer-cut",
        x1: 10,
        y1: 20,
        x2: 40,
        y2: 30,
      };
      const vec: VectorShape = {
        id: "v1",
        type: "vector",
        layerId: "layer-cut",
        x: 10,
        y: 10,
        width: 30,
        height: 20,
        origWidth: 30,
        origHeight: 20,
        rotation: 0,
        paths: [{ closed: true, points: [[0, 0], [30, 0], [30, 20], [0, 20]] }],
      };

      const oldBounds = { minX: 10, minY: 10, maxX: 40, maxY: 30 };
      const newBounds = { minX: 10, minY: -10, maxX: 70, maxY: 30 }; // 2x anchored at (10, 30)

      const r2 = remapShapeBounds(rect, oldBounds, newBounds) as RectShape;
      expect(r2.x).toBeCloseTo(10, 3);
      expect(r2.y).toBeCloseTo(-10, 3);
      expect(r2.width).toBeCloseTo(40, 3);
      expect(r2.height).toBeCloseTo(20, 3);
      expect(r2.cornerRadius).toBeCloseTo(4, 3);
      expect(r2.cornerRadii).toEqual([2, 4, 6, 8]);
      expect(r2.manualTabs).toEqual([[30, -10]]);

      const c2 = remapShapeBounds(circle, oldBounds, newBounds) as CircleShape;
      expect(c2.x).toBeCloseTo(50, 3);
      expect(c2.y).toBeCloseTo(10, 3);
      expect(c2.width).toBeCloseTo(20, 3);
      expect(c2.height).toBeCloseTo(20, 3);

      const l2 = remapShapeBounds(line, oldBounds, newBounds) as LineShape;
      expect(l2.x1).toBeCloseTo(10, 3);
      expect(l2.y1).toBeCloseTo(10, 3);
      expect(l2.x2).toBeCloseTo(70, 3);
      expect(l2.y2).toBeCloseTo(30, 3);

      const v2 = remapShapeBounds(vec, oldBounds, newBounds) as VectorShape;
      expect(v2.x).toBeCloseTo(10, 3);
      expect(v2.y).toBeCloseTo(-10, 3);
      expect(v2.width).toBeCloseTo(60, 3);
      expect(v2.height).toBeCloseTo(40, 3);
    });

    it("keeps bottom-right anchor pinned when scaling from top-left", () => {
      const rect = makeRect({ id: "r1", x: 10, y: 10, width: 20, height: 10 });
      const oldBounds = { minX: 10, minY: 10, maxX: 30, maxY: 20 };
      const newBounds = { minX: -10, minY: 10, maxX: 30, maxY: 30 }; // 2x pinned at (30, 10)
      const r2 = remapShapeBounds(rect, oldBounds, newBounds) as RectShape;
      expect(r2.x).toBeCloseTo(-10, 3);
      expect(r2.y).toBeCloseTo(10, 3);
      expect(r2.width).toBeCloseTo(40, 3);
      expect(r2.height).toBeCloseTo(20, 3);
    });

    it("applies non-uniform scaling to rotated rects and handles zero-width bounds", () => {
      const rotRect = makeRect({ id: "rot", x: 10, y: 10, width: 20, height: 10, rotation: 90 });
      const oldBounds = { minX: 0, minY: 0, maxX: 40, maxY: 30 };
      const newBounds = { minX: 0, minY: 0, maxX: 80, maxY: 15 }; // sx=2, sy=0.5
      const res = remapShapeBounds(rotRect, oldBounds, newBounds) as RectShape;
      // Local width is along world Y (sy=0.5), local height is along world X (sx=2)
      expect(res.width).toBeCloseTo(10, 3);
      expect(res.height).toBeCloseTo(20, 3);

      const vLine: LineShape = {
        id: "vl",
        type: "line",
        layerId: "layer-cut",
        x1: 5,
        y1: 0,
        x2: 5,
        y2: 10,
      };
      const zeroW = remapShapeBounds(
        vLine,
        { minX: 5, minY: 0, maxX: 5, maxY: 10 },
        { minX: 12, minY: 0, maxX: 12, maxY: 20 },
      ) as LineShape;
      expect(zeroW.x1).toBeCloseTo(12, 3);
      expect(zeroW.x2).toBeCloseTo(12, 3);
      expect(zeroW.y1).toBeCloseTo(0, 3);
      expect(zeroW.y2).toBeCloseTo(20, 3);
    });
  });
});
