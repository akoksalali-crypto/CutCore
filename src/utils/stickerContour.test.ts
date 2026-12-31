import { describe, expect, it } from "vitest";
import type { CanvasShape, LayerConfig, VectorShape } from "../types";
import {
  STICKER_DIE_LAYER_ID,
  STICKER_KISS_LAYER_ID,
  mergeStickerContourResult,
  resolveStickerCutMode,
  translateSubpaths,
} from "./stickerContour";

function sampleLayers(): LayerConfig[] {
  return [
    {
      id: "layer-engrave",
      name: "Görsel",
      color: "#38BDF8",
      swatchColor: "#38BDF8",
      mode: "fill",
      speedMmMin: 1200,
      powerPercent: 50,
      passes: 1,
      visible: true,
      output: true,
    },
  ];
}

function sampleVector(id: string, layerId: string, groupId?: string): VectorShape {
  return {
    id,
    type: "vector",
    layerId,
    groupId,
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    rotation: 0,
    origWidth: 20,
    origHeight: 20,
    paths: [{ points: [[0, 0], [20, 0], [20, 20], [0, 20]], closed: true }],
  };
}

describe("mergeStickerContourResult", () => {
  it("replaces old Kiss/Die contours in the same group without touching other shapes", () => {
    const img: CanvasShape = {
      id: "img-1",
      type: "image",
      layerId: "layer-engrave",
      x: 10,
      y: 10,
      width: 30,
      height: 30,
      rotation: 0,
      filePath: "a.png",
      previewDataUrl: "",
      naturalWidth: 100,
      naturalHeight: 100,
      dpi: 254,
      mode: "floyd_steinberg",
      brightness: 0,
      contrast: 0,
      invert: false,
      minPower: 0,
      maxPower: 80,
      overscanMm: 2,
      groupId: "stk-1",
    };
    const oldKiss = sampleVector("old-kiss", STICKER_KISS_LAYER_ID, "stk-1");
    const oldDie = sampleVector("old-die", STICKER_DIE_LAYER_ID, "stk-1");
    const otherKiss = sampleVector("other-kiss", STICKER_KISS_LAYER_ID, "stk-2");
    const normalVec = sampleVector("vec-1", "layer-engrave", "stk-1");

    const newKiss = sampleVector("new-kiss", STICKER_KISS_LAYER_ID, "stk-1");
    const newDie = sampleVector("new-die", STICKER_DIE_LAYER_ID, "stk-1");

    const res = mergeStickerContourResult(
      [img, oldKiss, oldDie, otherKiss, normalVec],
      sampleLayers(),
      { "img-1": "stk-1" },
      new Set(["stk-1"]),
      [newKiss, newDie],
      [
        {
          id: STICKER_KISS_LAYER_ID,
          name: "Kiss-Cut",
          color: "#F59E0B",
          swatchColor: "#F59E0B",
          mode: "line",
          speedMmMin: 3600,
          powerPercent: 50,
          passes: 1,
          visible: true,
          output: true,
        },
      ],
    );

    const ids = res.nextShapes.map((s) => s.id);
    expect(ids).toEqual(["img-1", "other-kiss", "vec-1", "new-kiss", "new-die"]);
    expect(res.nextLayers.some((l) => l.id === STICKER_KISS_LAYER_ID)).toBe(true);
  });

  it("assigns groupId to ungrouped image and avoids duplicate layer creation", () => {
    const img: CanvasShape = {
      id: "img-2",
      type: "image",
      layerId: "layer-engrave",
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      rotation: 0,
      filePath: "b.png",
      previewDataUrl: "",
      naturalWidth: 100,
      naturalHeight: 100,
      dpi: 254,
      mode: "floyd_steinberg",
      brightness: 0,
      contrast: 0,
      invert: false,
      minPower: 0,
      maxPower: 80,
      overscanMm: 2,
    };
    const existingLayers: LayerConfig[] = [
      ...sampleLayers(),
      {
        id: STICKER_KISS_LAYER_ID,
        name: "Kiss-Cut",
        color: "#F59E0B",
        swatchColor: "#F59E0B",
        mode: "line",
        speedMmMin: 3600,
        powerPercent: 50,
        passes: 1,
        visible: true,
        output: true,
      },
    ];
    const res = mergeStickerContourResult(
      [img],
      existingLayers,
      { "img-2": "stk-new" },
      new Set(["stk-new"]),
      [sampleVector("k1", STICKER_KISS_LAYER_ID, "stk-new")],
      [existingLayers[1]],
    );
    expect(res.nextShapes[0].groupId).toBe("stk-new");
    expect(res.nextLayers.filter((l) => l.id === STICKER_KISS_LAYER_ID)).toHaveLength(1);
  });

  it("resolves sticker cut mode and legacy dieCutEnabled fallback", () => {
    expect(resolveStickerCutMode({ cutMode: "die_only" })).toBe("die_only");
    expect(resolveStickerCutMode({ cutMode: "kiss_only" })).toBe("kiss_only");
    expect(resolveStickerCutMode({ cutMode: "kiss_die" })).toBe("kiss_die");
    expect(resolveStickerCutMode({ dieCutEnabled: false })).toBe("kiss_only");
    expect(resolveStickerCutMode({ dieCutEnabled: true })).toBe("kiss_die");
    expect(resolveStickerCutMode({})).toBe("kiss_die");
  });

  it("translateSubpaths shifts coordinates cleanly without mutating source", () => {
    const src = [
      {
        points: [[10, 20], [30, 40]] as [number, number][],
        closed: true,
        customStart: true,
      },
    ];
    const shifted = translateSubpaths(src, 15, -5);
    expect(shifted[0].points).toEqual([[25, 15], [45, 35]]);
    expect(shifted[0].closed).toBe(true);
    expect(shifted[0].customStart).toBe(true);
    expect(src[0].points).toEqual([[10, 20], [30, 40]]);
  });
});
