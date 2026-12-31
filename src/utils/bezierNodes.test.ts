import { describe, expect, it } from "vitest";
import {
  alignSelectedNodes,
  bezierNodesToSvgD,
  breakSubpathAtNode,
  convertSegmentToCurve,
  convertSegmentToLine,
  deleteNodesFromSubpath,
  deleteSegmentFromSubpath,
  ensureBezierNodes,
  filletOrChamferNode,
  findClosestTOnBezierSubpath,
  flattenBezierNodes,
  insertNodeOnBezierSegment,
  moveNodeHandle,
  rebuildSubpathFromBezier,
  reverseSubpath,
  setNodeMode,
} from "./bezierNodes";
import type { BezierAnchor, VectorSubpath } from "../types";

const squareNodes = (): BezierAnchor[] => [
  { x: 0, y: 0, mode: "cusp", inHandle: null, outHandle: null },
  { x: 20, y: 0, mode: "cusp", inHandle: null, outHandle: null },
  { x: 20, y: 20, mode: "cusp", inHandle: null, outHandle: null },
  { x: 0, y: 20, mode: "cusp", inHandle: null, outHandle: null },
];

describe("bezierNodes", () => {
  it("keeps straight segments compact and emits cubic curves when bent", () => {
    const sq = squareNodes();
    expect(flattenBezierNodes(sq, true)).toHaveLength(4);

    const curved = convertSegmentToCurve(sq, true, 0);
    const shifted = moveNodeHandle(curved, 0, "out", [5, 8], true);
    const flat = flattenBezierNodes(shifted, true, 0.08);
    expect(flat.length).toBeGreaterThan(6);

    const svgD = bezierNodesToSvgD(shifted, true, 100);
    expect(svgD).toContain(" C ");
    expect(svgD.endsWith("Z")).toBe(true);

    const backToLine = convertSegmentToLine(shifted, true, 0);
    expect(backToLine[0].outHandle).toBeNull();
    expect(backToLine[1].inHandle).toBeNull();
  });

  it("enforces smooth and symmetric handle constraints", () => {
    const smooth = setNodeMode(squareNodes(), true, 1, "smooth");
    expect(smooth[1].inHandle).not.toBeNull();
    expect(smooth[1].outHandle).not.toBeNull();

    const movedSmooth = moveNodeHandle(smooth, 1, "out", [0, 10], false);
    const inH = movedSmooth[1].inHandle!;
    // Karşı kol aynı eksende ters yönde (180°) kalmalı
    expect(Math.abs(inH[0])).toBeLessThan(1e-4);
    expect(inH[1]).toBeLessThan(0);

    const sym = setNodeMode(squareNodes(), true, 1, "symmetric");
    const movedSym = moveNodeHandle(sym, 1, "out", [6, 8], false);
    expect(movedSym[1].inHandle).toEqual([-6, -8]);

    // Alt ile kırıldığında cusp moduna geçer ve karşı kol sabit kalır
    const broken = moveNodeHandle(movedSym, 1, "out", [2, -5], true);
    expect(broken[1].mode).toBe("cusp");
    expect(broken[1].inHandle).toEqual([-6, -8]);
  });

  it("splits cubic segments accurately via De Casteljau", () => {
    const curved = moveNodeHandle(convertSegmentToCurve(squareNodes(), true, 0), 0, "out", [4, 12], true);
    const hit = findClosestTOnBezierSubpath(curved, true, [10, 6]);
    expect(hit.segIdx).toBe(0);
    const { nodes: splitNodes, insertedIdx } = insertNodeOnBezierSegment(curved, true, hit.segIdx, hit.t);
    expect(splitNodes).toHaveLength(5);
    expect(insertedIdx).toBe(1);
    expect(splitNodes[1].mode).toBe("smooth");
  });

  it("applies circular fillet and chamfer to sharp corners", () => {
    const filleted = filletOrChamferNode(squareNodes(), true, 1, 4, "fillet");
    expect(filleted).not.toBeNull();
    expect(filleted!).toHaveLength(5);
    expect(filleted![1].outHandle).not.toBeNull();
    expect(filleted![2].inHandle).not.toBeNull();

    const chamfered = filletOrChamferNode(squareNodes(), true, 1, 4, "chamfer");
    expect(chamfered).not.toBeNull();
    expect(chamfered!).toHaveLength(5);
    expect(chamfered![1].outHandle).toBeNull();
  });

  it("handles delete segment, delete nodes, break, reverse, and align", () => {
    const poly = rebuildSubpathFromBezier(squareNodes(), true);
    const cut = deleteSegmentFromSubpath(poly, 0);
    expect(cut).toHaveLength(1);
    expect(cut[0].closed).toBe(false);

    const tri = deleteNodesFromSubpath(poly, new Set([2]));
    expect(tri).not.toBeNull();
    expect(ensureBezierNodes(tri!)).toHaveLength(3);

    const opened = breakSubpathAtNode(poly, 1);
    expect(opened).toHaveLength(1);
    expect(opened[0].closed).toBe(false);

    const curved = rebuildSubpathFromBezier(
      moveNodeHandle(convertSegmentToCurve(squareNodes(), true, 0), 0, "out", [3, 6], true),
      true,
    );
    const rev = reverseSubpath(curved);
    expect(rev.bezierNodes![rev.bezierNodes!.length - 1].inHandle).toEqual([3, 6]);

    const openPoly: VectorSubpath = rebuildSubpathFromBezier(
      [
        { x: 0, y: 0, mode: "cusp" },
        { x: 10, y: 4, mode: "cusp" },
        { x: 20, y: 8, mode: "cusp" },
      ],
      false,
    );
    const aligned = alignSelectedNodes(
      [openPoly],
      [
        { pathIdx: 0, ptIdx: 0 },
        { pathIdx: 0, ptIdx: 2 },
      ],
      "y",
    );
    expect(aligned[0].bezierNodes![0].y).toBe(4);
    expect(aligned[0].bezierNodes![2].y).toBe(4);
  });

  it("uses angle-bisector tangent and neighbor easing for smooth corners on elongated rects", () => {
    const elongated: BezierAnchor[] = [
      { x: 0, y: 0, mode: "cusp", inHandle: null, outHandle: null },
      { x: 100, y: 0, mode: "cusp", inHandle: null, outHandle: null },
      { x: 100, y: 15, mode: "cusp", inHandle: null, outHandle: null },
      { x: 0, y: 15, mode: "cusp", inHandle: null, outHandle: null },
    ];
    const smooth = setNodeMode(elongated, true, 1, "smooth");
    const outH = smooth[1].outHandle!;
    const angleDeg = (Math.atan2(outH[1], outH[0]) * 180) / Math.PI;
    expect(Math.abs(angleDeg - 45)).toBeLessThan(1.0);
    // Komşu düz kenarlara yumuşak başlangıç kolu eklenmiş olmalı
    expect(smooth[0].outHandle).not.toBeNull();
    expect(smooth[2].inHandle).not.toBeNull();
    // Düzleştirilmiş eğri yeterli çözünürlükte yumuşak olmalı
    const flat = flattenBezierNodes(smooth, true, 0.04);
    expect(flat.length).toBeGreaterThanOrEqual(12);
  });
});
