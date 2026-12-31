import { describe, expect, it } from "vitest";
import type { ImageShape, LayerConfig, RectShape, VectorShape } from "../types";
import { getSelectionBounds, shapeToWorldPolylines } from "./cadGeometry";
import {
  applyNestPlacementsToShapes,
  buildPrintCutNestGroups,
  clonePrintCutGroupShapes,
  getNextPrintCutGroupId,
  nestGroupsToParts,
} from "./printCutNesting";

const layers: LayerConfig[] = [
  {
    id: "layer-print",
    name: "Baskı",
    color: "#000000",
    swatchColor: "#000000",
    mode: "line",
    speedMmMin: 1000,
    powerPercent: 50,
    passes: 1,
    visible: true,
    output: true,
  },
  {
    id: "layer-tool-1",
    name: "T1",
    color: "#f59e0b",
    swatchColor: "#f59e0b",
    mode: "line",
    speedMmMin: 1000,
    powerPercent: 0,
    passes: 1,
    visible: true,
    output: false,
    isToolLayer: true,
  },
];

describe("printCutNesting", () => {
  it("groups sticker image + vector contour by groupId and uses contour as true-shape hull", () => {
    const img: ImageShape = {
      id: "img-1",
      type: "image",
      layerId: "layer-print",
      groupId: "stk-1",
      filePath: "a.png",
      previewDataUrl: "data:image/png;base64,AA==",
      naturalWidth: 400,
      naturalHeight: 400,
      x: 10,
      y: 10,
      width: 40,
      height: 40,
      rotation: 0,
      mode: "threshold",
      contrast: 0,
      brightness: 0,
      invert: false,
      minPower: 0,
      maxPower: 100,
      dpi: 150,
      overscanMm: 1,
    };
    const dieContour: VectorShape = {
      id: "vec-1",
      type: "vector",
      layerId: "layer-print",
      groupId: "stk-1",
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      origWidth: 40,
      origHeight: 40,
      rotation: 0,
      paths: [
        {
          points: [
            [10, 10],
            [50, 10],
            [50, 22],
            [22, 22],
            [22, 50],
            [10, 50],
          ],
          closed: true,
          customStart: false,
        },
      ],
    };
    const toolRect: RectShape = {
      id: "tool-1",
      type: "rect",
      layerId: "layer-tool-1",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
      cornerRadius: 0,
    };

    const groups = buildPrintCutNestGroups([img, dieContour, toolRect], layers);
    expect(groups).toHaveLength(1);
    expect(groups[0].memberIds).toEqual(["img-1", "vec-1"]);
    expect(groups[0].hullPaths[0].points).toHaveLength(6); // L-shaped true contour

    const parts = nestGroupsToParts(groups);
    expect(parts[0].quantity).toBe(1);
    expect(parts[0].paths[0].points).toHaveLength(6);
  });

  it("rotates and translates group members rigidly and clones copies with unique IDs", () => {
    const img: ImageShape = {
      id: "img-1",
      type: "image",
      layerId: "layer-print",
      groupId: "stk-1",
      filePath: "a.png",
      previewDataUrl: "data:image/png;base64,AA==",
      naturalWidth: 400,
      naturalHeight: 200,
      x: 10,
      y: 10,
      width: 40,
      height: 20,
      rotation: 0,
      mode: "threshold",
      contrast: 0,
      brightness: 0,
      invert: false,
      minPower: 0,
      maxPower: 100,
      dpi: 150,
      overscanMm: 1,
    };
    const rectContour: RectShape = {
      id: "vec-1",
      type: "rect",
      layerId: "layer-print",
      groupId: "stk-1",
      x: 10,
      y: 10,
      width: 40,
      height: 20,
      rotation: 0,
      cornerRadius: 0,
    };
    const groups = buildPrintCutNestGroups([img, rectContour], layers);
    let seq = 1;
    const makeId = (prefix: string) => `${prefix}-c${seq++}`;

    const applied = applyNestPlacementsToShapes(
      groups,
      [
        { sourceId: "g:stk-1", copyIndex: 0, dx: 5, dy: 8, rotationDeg: 90, placedPaths: [] },
        { sourceId: "g:stk-1", copyIndex: 1, dx: 30, dy: 8, rotationDeg: 0, placedPaths: [] },
      ],
      [img, rectContour],
      makeId,
    );

    expect(applied.placedCount).toBe(2);
    expect(applied.shapes).toHaveLength(4);

    // Original rotated 90° and placed at (5, 8): both image & contour share exact bounds (20x40)
    const orig0 = applied.shapes.slice(0, 2);
    const b0 = getSelectionBounds(orig0)!;
    expect(b0.minX).toBeCloseTo(5, 4);
    expect(b0.minY).toBeCloseTo(8, 4);
    expect(b0.maxX - b0.minX).toBeCloseTo(20, 4);
    expect(b0.maxY - b0.minY).toBeCloseTo(40, 4);

    // Clone gets distinct IDs and a fresh shared groupId
    const clone1 = applied.shapes.slice(2, 4);
    expect(clone1[0].id).not.toBe("img-1");
    expect(clone1[1].id).not.toBe("vec-1");
    expect(clone1[0].groupId).toBe(clone1[1].groupId);
    expect(clone1[0].groupId).not.toBe("stk-1");
    const b1 = getSelectionBounds(clone1)!;
    expect(b1.minX).toBeCloseTo(30, 4);
    expect(b1.minY).toBeCloseTo(8, 4);
  });

  it("aligns rotated irregular vector contours to placement (dx, dy) even when paired with padded images", () => {
    const paddedImg: ImageShape = {
      id: "img-pad",
      type: "image",
      layerId: "layer-print",
      groupId: "stk-pad",
      filePath: "pad.png",
      previewDataUrl: "data:image/png;base64,AA==",
      naturalWidth: 600,
      naturalHeight: 600,
      x: 0,
      y: 0,
      width: 60,
      height: 60,
      rotation: 0,
      mode: "threshold",
      contrast: 0,
      brightness: 0,
      invert: false,
      minPower: 0,
      maxPower: 100,
      dpi: 150,
      overscanMm: 1,
    };
    const irregularContour: VectorShape = {
      id: "vec-irr",
      type: "vector",
      layerId: "layer-print",
      groupId: "stk-pad",
      x: 12,
      y: 14,
      width: 30,
      height: 28,
      origWidth: 30,
      origHeight: 28,
      rotation: 0,
      paths: [
        {
          points: [
            [0, 0],
            [30, 2],
            [18, 12],
            [28, 28],
            [4, 24],
            [10, 10],
          ],
          closed: true,
          customStart: false,
        },
      ],
    };

    const groups = buildPrintCutNestGroups([paddedImg, irregularContour], layers);
    expect(groups).toHaveLength(1);

    for (const deg of [30, 45, 90, 180]) {
      const targetX = 22.5;
      const targetY = 17.25;
      const applied = applyNestPlacementsToShapes(
        groups,
        [{ sourceId: "g:stk-pad", copyIndex: 0, dx: targetX, dy: targetY, rotationDeg: deg, placedPaths: [] }],
        [paddedImg, irregularContour],
        (p) => `${p}-x`,
      );
      const placedVec = applied.shapes.find((s) => s.id === "vec-irr")!;
      const polylines = shapeToWorldPolylines(placedVec);
      let minX = Infinity;
      let minY = Infinity;
      for (const sp of polylines) {
        for (const [x, y] of sp.points) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
        }
      }
      expect(minX).toBeCloseTo(targetX, 1);
      expect(minY).toBeCloseTo(targetY, 1);
    }
  });

  it("parks unplaced groups cleanly outside parkOffsetXMm without overlapping placed shapes", () => {
    const placedRect: RectShape = {
      id: "r-placed",
      type: "rect",
      layerId: "layer-print",
      x: 5,
      y: 5,
      width: 30,
      height: 20,
      rotation: 0,
      cornerRadius: 0,
    };
    const unplacedRect: RectShape = {
      id: "r-unplaced",
      type: "rect",
      layerId: "layer-print",
      x: 5,
      y: 5,
      width: 40,
      height: 25,
      rotation: 0,
      cornerRadius: 0,
    };

    const groups = buildPrintCutNestGroups([placedRect, unplacedRect], layers);
    const applied = applyNestPlacementsToShapes(
      groups,
      [{ sourceId: "s:r-placed", copyIndex: 0, dx: 0, dy: 0, rotationDeg: 0, placedPaths: [] }],
      [placedRect, unplacedRect],
      (p) => `${p}-x`,
      { keepUnplaced: true, parkOffsetXMm: 100, parkSpacingMm: 5 },
    );

    const outPlaced = applied.shapes.find((s) => s.id === "r-placed")!;
    const outUnplaced = applied.shapes.find((s) => s.id === "r-unplaced")!;
    const bPlaced = getSelectionBounds([outPlaced])!;
    const bUnplaced = getSelectionBounds([outUnplaced])!;

    expect(bPlaced.maxX).toBeLessThanOrEqual(30.01);
    expect(bUnplaced.minX).toBeCloseTo(100, 3);
    expect(bUnplaced.minX).toBeGreaterThan(bPlaced.maxX);
  });

  it("clones a grouped Print & Cut piece with fresh IDs, fresh shared groupId, and source-to-clone mapping", () => {
    const img: ImageShape = {
      id: "img-a",
      type: "image",
      layerId: "layer-print",
      groupId: "grp-a",
      filePath: "a.png",
      previewDataUrl: "data:image/png;base64,AA==",
      naturalWidth: 200,
      naturalHeight: 200,
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      rotation: 0,
      mode: "threshold",
      contrast: 0,
      brightness: 0,
      invert: false,
      minPower: 0,
      maxPower: 100,
      dpi: 150,
      overscanMm: 1,
    };
    const contour: RectShape = {
      id: "rect-a",
      type: "rect",
      layerId: "layer-print",
      groupId: "grp-a",
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      rotation: 0,
      cornerRadius: 0,
    };
    const solo: RectShape = {
      id: "rect-solo",
      type: "rect",
      layerId: "layer-print",
      x: 50,
      y: 10,
      width: 15,
      height: 15,
      rotation: 0,
      cornerRadius: 0,
    };
    let seq = 1;
    const res = clonePrintCutGroupShapes([img, contour, solo], "img-a", (p) => `${p}-d${seq++}`);
    expect(res).not.toBeNull();
    expect(res!.nextShapes).toHaveLength(5);
    expect(res!.clonedMembers).toHaveLength(2);
    expect(res!.clonedMembers[0].groupId).toBe(res!.clonedMembers[1].groupId);
    expect(res!.clonedMembers[0].groupId).not.toBe("grp-a");
    expect(res!.primaryCloneId).toBe(res!.sourceToCloneId["img-a"]);
    expect(res!.sourceToCloneId["rect-a"]).toBe(res!.clonedMembers[1].id);
    expect(clonePrintCutGroupShapes([img, contour], "missing", (p) => p)).toBeNull();
  });

  it("cycles uniquely through Print & Cut groups forward and backward", () => {
    const imgs = [
      { shapeId: "img-1", groupId: "g1" },
      { shapeId: "img-2", groupId: "g2" },
    ];
    const shs = [
      { shapeId: "cut-1", groupId: "g1" },
      { shapeId: "cut-2", groupId: "g2" },
      { shapeId: "solo-3", groupId: null },
    ];
    expect(getNextPrintCutGroupId(imgs, shs, null, 1)).toBe("img-1");
    expect(getNextPrintCutGroupId(imgs, shs, null, -1)).toBe("solo-3");
    expect(getNextPrintCutGroupId(imgs, shs, "img-1", 1)).toBe("img-2");
    // Member belonging to g1 normalizes to img-1 before stepping
    expect(getNextPrintCutGroupId(imgs, shs, "cut-1", 1)).toBe("img-2");
    expect(getNextPrintCutGroupId(imgs, shs, "img-2", 1)).toBe("solo-3");
    expect(getNextPrintCutGroupId(imgs, shs, "solo-3", 1)).toBe("img-1");
    expect(getNextPrintCutGroupId(imgs, shs, "img-1", -1)).toBe("solo-3");
    expect(getNextPrintCutGroupId([], [], null, 1)).toBeNull();
  });
});
