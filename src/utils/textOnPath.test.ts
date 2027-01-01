import { describe, expect, it } from "vitest";
import {
  arcLenOnOrientedCurve,
  attachTextShapeToTarget,
  findNearestPathTarget,
  groupPolylinesIntoGlyphComponents,
  mapFlatTextToCurve,
  prepareOrientedCurve,
  resolveTextFlatPaths,
} from "./textOnPath";
import type { CanvasShape, LayerConfig, VectorShape, VectorSubpath } from "../types";

function makeCircleSubpath(cx: number, cy: number, r: number, segs = 72): VectorSubpath {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return { points: pts, closed: true };
}

function makeRectGlyph(): VectorSubpath[] {
  // Simple glyph box from x=0..10, y=0..8 (baseline at y=0, top at y=8)
  return [
    {
      closed: true,
      points: [
        [0, 0],
        [10, 0],
        [10, 8],
        [0, 8],
      ],
    },
  ];
}

describe("textOnPath", () => {
  it("maps text upright on outside top of circle with positive normal offset", () => {
    const circle = makeCircleSubpath(50, 50, 20);
    const flat = makeRectGlyph();
    const oriented = prepareOrientedCurve(circle, false, false);
    const topStart = arcLenOnOrientedCurve([50, 70], oriented);

    const mapped = mapFlatTextToCurve(flat, circle, {
      startOffsetMm: topStart,
      normalOffsetMm: 0,
      flipSide: false,
      reverse: false,
    });
    expect(mapped).not.toBeNull();
    // Anchor at top should have outward normal pointing +Y
    expect(mapped!.anchorNormal[1]).toBeGreaterThan(0.95);
    // Text baseline starts at circle rim (y~70), top reaches ~78
    expect(mapped!.y + mapped!.height).toBeGreaterThan(75);

    const offsetMapped = mapFlatTextToCurve(flat, circle, {
      startOffsetMm: topStart,
      normalOffsetMm: 5,
      flipSide: false,
      reverse: false,
    });
    expect(offsetMapped).not.toBeNull();
    expect(offsetMapped!.y + offsetMapped!.height).toBeCloseTo(mapped!.y + mapped!.height + 5, 0);
  });

  it("flips inward normal when flipSide is true so bottom text reads upright", () => {
    const circle = makeCircleSubpath(50, 50, 20);
    const flat = makeRectGlyph();
    const oriented = prepareOrientedCurve(circle, true, false);
    const bottomStart = arcLenOnOrientedCurve([50, 30], oriented);

    const mapped = mapFlatTextToCurve(flat, circle, {
      startOffsetMm: bottomStart,
      normalOffsetMm: 0,
      flipSide: true,
      reverse: false,
    });
    expect(mapped).not.toBeNull();
    // Inside bottom normal points +Y (upward into the circle)
    expect(mapped!.anchorNormal[1]).toBeGreaterThan(0.95);
    expect(mapped!.anchorTangent[0]).toBeGreaterThan(0.95);
  });

  it("wraps cleanly across arc length seam on closed curves", () => {
    const circle = makeCircleSubpath(0, 0, 20);
    const flat = makeRectGlyph();
    const oriented = prepareOrientedCurve(circle, false, false);
    const a = mapFlatTextToCurve(flat, circle, {
      startOffsetMm: 0,
      normalOffsetMm: 0,
      flipSide: false,
      reverse: false,
    });
    const b = mapFlatTextToCurve(flat, circle, {
      startOffsetMm: oriented.totalLen,
      normalOffsetMm: 0,
      flipSide: false,
      reverse: false,
    });
    expect(a!.anchorWorldPt[0]).toBeCloseTo(b!.anchorWorldPt[0], 3);
    expect(a!.anchorWorldPt[1]).toBeCloseTo(b!.anchorWorldPt[1], 3);
  });

  it("finds nearest path target within snap radius and ignores images/self", () => {
    const layers: LayerConfig[] = [
      {
        id: "l1",
        name: "Cut",
        color: "#000",
        swatchColor: "#000",
        mode: "line",
        speedMmMin: 1000,
        powerPercent: 50,
        passes: 1,
        visible: true,
        output: true,
        lineIntervalMm: 0.1,
        fillAngleDeg: 0,
        crossHatch: false,
        kerfOffsetMm: 0,
      },
    ];
    const shapes: CanvasShape[] = [
      {
        id: "c1",
        type: "circle",
        layerId: "l1",
        x: 30,
        y: 30,
        width: 40,
        height: 40,
        rotation: 0,
      },
      {
        id: "im1",
        type: "image",
        layerId: "l1",
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
        filePath: "",
        previewDataUrl: "",
        naturalWidth: 10,
        naturalHeight: 10,
        dpi: 254,
        mode: "threshold",
        brightness: 0,
        contrast: 0,
        invert: false,
        minPower: 0,
        maxPower: 100,
        overscanMm: 0,
      },
    ];

    const hit = findNearestPathTarget([50, 72], shapes, layers, "self", 10);
    expect(hit).not.toBeNull();
    expect(hit!.shape.id).toBe("c1");
    expect(hit!.isInside).toBe(false);

    const hitInside = findNearestPathTarget([50, 68], shapes, layers, "self", 10);
    expect(hitInside!.isInside).toBe(true);

    const miss = findNearestPathTarget([120, 120], shapes, layers, "self", 10);
    expect(miss).toBeNull();
  });

  it("derives normalized scaled flatPaths for legacy text shapes lacking flatPaths", () => {
    const legacyText: VectorShape = {
      id: "t1",
      type: "vector",
      layerId: "l1",
      x: 20,
      y: 30,
      width: 20,
      height: 16,
      origWidth: 10,
      origHeight: 8,
      rotation: 0,
      paths: makeRectGlyph(),
      textMeta: {
        text: "HI",
        fontFamily: "Arial",
        heightMm: 16,
        bold: false,
        italic: false,
        letterSpacingMm: 0,
        lineSpacing: 1.2,
        align: "left",
        weld: false,
      },
    };
    const flat = resolveTextFlatPaths(legacyText);
    expect(flat).not.toBeNull();
    expect(flat!.widthMm).toBeCloseTo(20, 3);
    expect(flat!.heightMm).toBeCloseTo(16, 3);
    expect(flat!.paths[0].points[2]).toEqual([20, 16]);
  });

  it("attaches legacy text to a circle and shifts accurately with normalOffsetMm", () => {
    const circle: CanvasShape = {
      id: "c1",
      type: "circle",
      layerId: "l1",
      x: 30,
      y: 30,
      width: 40,
      height: 40,
      rotation: 0,
    };
    const legacyText: VectorShape = {
      id: "t2",
      type: "vector",
      layerId: "l1",
      x: 0,
      y: 0,
      width: 10,
      height: 8,
      origWidth: 10,
      origHeight: 8,
      rotation: 0,
      paths: makeRectGlyph(),
      textMeta: {
        text: "AB",
        fontFamily: "Arial",
        heightMm: 8,
        bold: false,
        italic: false,
        letterSpacingMm: 0,
        lineSpacing: 1.2,
        align: "left",
        weld: false,
      },
    };

    const basePatch = attachTextShapeToTarget(legacyText, circle, { normalOffsetMm: 0 });
    expect(basePatch).not.toBeNull();
    expect(basePatch!.textMeta!.attachedPathShapeId).toBe("c1");
    expect(basePatch!.textMeta!.flatPaths!.length).toBe(1);

    const outPatch = attachTextShapeToTarget(legacyText, circle, { normalOffsetMm: 6 });
    const inPatch = attachTextShapeToTarget(legacyText, circle, { normalOffsetMm: -4 });
    expect(outPatch).not.toBeNull();
    expect(inPatch).not.toBeNull();

    const avgRadius = (patch: Partial<VectorShape>) => {
      let sum = 0;
      let count = 0;
      for (const sub of patch.paths!) {
        for (const [px, py] of sub.points) {
          sum += Math.hypot(patch.x! + px - 50, patch.y! + py - 50);
          count++;
        }
      }
      return sum / count;
    };
    expect(avgRadius(outPatch!)).toBeGreaterThan(avgRadius(basePatch!) + 5);
    expect(avgRadius(inPatch!)).toBeLessThan(avgRadius(basePatch!) - 3.5);
  });

  it("groups letter inner holes with their outer contour when splitting text", () => {
    const oOuter: VectorSubpath = {
      closed: true,
      points: [
        [0, 0],
        [10, 0],
        [10, 12],
        [0, 12],
      ],
    };
    const oHole: VectorSubpath = {
      closed: true,
      points: [
        [2, 2],
        [8, 2],
        [8, 10],
        [2, 10],
      ],
    };
    const letterI: VectorSubpath = {
      closed: true,
      points: [
        [14, 0],
        [17, 0],
        [17, 12],
        [14, 12],
      ],
    };

    const comps = groupPolylinesIntoGlyphComponents([oOuter, oHole, letterI]);
    expect(comps.length).toBe(2);
    expect(comps[0].length).toBe(2);
    expect(comps[1].length).toBe(1);
    expect(comps[0][0]).toBe(oOuter);
    expect(comps[0][1]).toBe(oHole);
    expect(comps[1][0]).toBe(letterI);
  });

  it("returns a single component for a simple letter without holes", () => {
    const comps = groupPolylinesIntoGlyphComponents(makeRectGlyph());
    expect(comps.length).toBe(1);
    expect(comps[0].length).toBe(1);
  });
});
