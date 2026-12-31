import { describe, expect, it } from "vitest";
import {
  applyEnvelopeOrSkew,
  buildBlendShapes,
  computeSmartGuides,
  findShapesAtPoint,
  fitFreehandToBezierSubpath,
  pickNextCycleShape,
  pickNextDigThroughShape,
  strokeHitsSubpath,
} from "./corelTools";
import type { RectShape } from "../types";

const rect = (id: string, x: number, y: number, w: number, h: number): RectShape => ({
  id,
  type: "rect",
  layerId: "layer-cut",
  x,
  y,
  width: w,
  height: h,
  rotation: 0,
  cornerRadius: 0,
});

describe("corelTools", () => {
  it("snaps dragged bounds with smart guides to neighbor edges and workbed center", () => {
    const drag = { minX: 49.4, maxX: 69.4, minY: 20, maxY: 40 };
    const other = [{ minX: 50, maxX: 80, minY: 60, maxY: 90 }];
    const res = computeSmartGuides(drag, other, 200, 200, 1.5);
    expect(Math.abs(res.dx - 0.6)).toBeLessThan(1e-4);
    expect(res.guides.some((g) => g.axis === "x" && g.pos === 50)).toBe(true);
  });

  it("snaps dragged bounds to user-placed ruler guides", () => {
    const drag = { minX: 40, maxX: 60, minY: 74.2, maxY: 94.2 };
    const res = computeSmartGuides(drag, [], 200, 200, 1.5, [
      { id: "g1", axis: "y", posMm: 75 },
      { id: "g2", axis: "x", posMm: 50.5 },
    ]);
    expect(Math.abs(res.dy - 0.8)).toBeLessThan(1e-4);
    expect(res.guides.some((g) => g.axis === "y" && g.pos === 75 && g.label === "Kılavuz")).toBe(true);
    expect(Math.abs(res.dx - 0.5)).toBeLessThan(1e-4);
    expect(res.guides.some((g) => g.axis === "x" && g.pos === 50.5 && g.label === "Kılavuz")).toBe(true);
  });

  it("deforms geometry with arch, perspective_top, and skew", () => {
    const r = rect("r1", 10, 10, 40, 20);
    const arch = applyEnvelopeOrSkew([r], { mode: "arch", strength: 0.5 });
    expect(arch[0].points.length).toBeGreaterThan(4);

    const persp = applyEnvelopeOrSkew([r], { mode: "perspective_top", strength: 0.8 });
    const topPts = persp[0].points.filter(([, y]) => Math.abs(y - 30) < 0.01);
    const topSpan = Math.max(...topPts.map(([x]) => x)) - Math.min(...topPts.map(([x]) => x));
    expect(topSpan).toBeLessThan(40);

    const skew = applyEnvelopeOrSkew([r], { mode: "skew", strength: 0, skewXDeg: 20, skewYDeg: 0 });
    expect(skew[0].points.some(([x]) => x > 50)).toBe(true);
  });

  it("blends two closed shapes smoothly with intermediate steps", () => {
    const a = rect("a", 0, 0, 20, 20);
    const b = rect("b", 60, 0, 40, 40);
    const steps = buildBlendShapes(a, b, 3, "layer-cut");
    expect(steps).toHaveLength(3);
    expect(steps[1].x).toBeGreaterThan(a.x);
    expect(steps[1].x).toBeLessThan(b.x);
  });

  it("fits freehand points into smooth Bezier subpath and auto-closes loops", () => {
    const raw: Array<[number, number]> = [
      [0, 0],
      [5, 2],
      [10, 8],
      [6, 15],
      [0, 12],
      [-2, 5],
      [0.5, 0.5],
    ];
    const sub = fitFreehandToBezierSubpath(raw, 0.25, 3.0);
    expect(sub).not.toBeNull();
    expect(sub!.closed).toBe(true);
    expect(sub!.bezierNodes!.some((n) => n.mode === "smooth")).toBe(true);
  });

  it("finds overlapping shapes at a point in top-to-bottom order while skipping hidden layers", () => {
    const bottom = rect("bottom", 0, 0, 40, 40);
    const hidden: RectShape = { ...rect("hidden", 5, 5, 30, 30), layerId: "layer-hidden" };
    const top = rect("top", 10, 10, 20, 20);
    const visible = new Set(["layer-cut"]);

    const stack = findShapesAtPoint([20, 20], [bottom, hidden, top], visible, 0.5);
    expect(stack.map((s) => s.id)).toEqual(["top", "bottom"]);
  });

  it("digs through stacked shapes with Alt+Click wrapping back to the top", () => {
    const s1 = rect("top", 0, 0, 20, 20);
    const s2 = rect("mid", 0, 0, 20, 20);
    const s3 = rect("bot", 0, 0, 20, 20);
    const stack3 = [s1, s2, s3];

    expect(pickNextDigThroughShape(stack3, "top")?.shape.id).toBe("mid");
    expect(pickNextDigThroughShape(stack3, "mid")?.shape.id).toBe("bot");
    expect(pickNextDigThroughShape(stack3, "bot")?.shape.id).toBe("top");

    const stack2 = [s1, s3];
    expect(pickNextDigThroughShape(stack2, null)?.shape.id).toBe("bot");
  });

  it("cycles visible canvas shapes forward (Tab) and backward (Shift+Tab)", () => {
    const a = rect("a", 0, 0, 10, 10);
    const h: RectShape = { ...rect("h", 0, 0, 10, 10), layerId: "layer-hidden" };
    const b = rect("b", 20, 0, 10, 10);
    const visible = new Set(["layer-cut"]);

    expect(pickNextCycleShape([a, h, b], visible, null, false)?.shape.id).toBe("a");
    expect(pickNextCycleShape([a, h, b], visible, "a", false)?.shape.id).toBe("b");
    expect(pickNextCycleShape([a, h, b], visible, "b", false)?.shape.id).toBe("a");
    expect(pickNextCycleShape([a, h, b], visible, null, true)?.shape.id).toBe("b");
    expect(pickNextCycleShape([a, h, b], visible, "a", true)?.shape.id).toBe("b");
  });

  it("checks stroke intersection against subpath edges while rejecting hollow interiors", () => {
    const sq = {
      points: [
        [0, 0],
        [40, 0],
        [40, 40],
        [0, 40],
      ] as Array<[number, number]>,
      closed: true,
    };
    expect(strokeHitsSubpath(sq, [20, 15], [20, 25], 0.5)).toBe(false);
    expect(strokeHitsSubpath(sq, [20, -2], [20, 2], 0.5)).toBe(true);
    expect(strokeHitsSubpath(sq, [0.3, 20], [0.3, 20], 0.5)).toBe(true);
  });
});
