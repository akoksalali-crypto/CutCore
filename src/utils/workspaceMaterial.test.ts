import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_MATERIAL,
  checkShapesOutsideMaterial,
  intersectBoundsMm,
  isDarkHexColor,
  resolveMaterialBoundsMm,
  resolveProofCutPaths,
  sanitizeWorkspaceMaterial,
} from "./workspaceMaterial";
import type { CanvasShape, LayerConfig } from "../types";

function makeRect(id: string, layerId: string, x: number, y: number, w: number, h: number): CanvasShape {
  return {
    id,
    type: "rect",
    layerId,
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    cornerRadius: 0,
  };
}

describe("workspaceMaterial", () => {
  it("resolves material bounds for top_left, center, and custom placements", () => {
    const base = { ...DEFAULT_WORKSPACE_MATERIAL, widthMm: 200, heightMm: 100 };

    const topLeft = resolveMaterialBoundsMm({ ...base, placement: "top_left" }, 300, 300);
    expect(topLeft).toEqual({ minX: 0, minY: 200, maxX: 200, maxY: 300, width: 200, height: 100 });

    const center = resolveMaterialBoundsMm({ ...base, placement: "center" }, 300, 300);
    expect(center).toEqual({ minX: 50, minY: 100, maxX: 250, maxY: 200, width: 200, height: 100 });

    const custom = resolveMaterialBoundsMm(
      { ...base, placement: "custom", offsetXMm: 25, offsetYMm: 40 },
      300,
      300,
    );
    expect(custom).toEqual({ minX: 25, minY: 160, maxX: 225, maxY: 260, width: 200, height: 100 });
  });

  it("detects shapes overflowing the material bounds and ignores hidden layers", () => {
    const matBounds = { minX: 0, minY: 0, maxX: 100, maxY: 100, width: 100, height: 100 };
    const shapes = [
      makeRect("ok", "l1", 10, 10, 40, 40),
      makeRect("out", "l1", 80, 20, 40, 30),
      makeRect("hidden-out", "l2", 150, 150, 20, 20),
    ];
    const visible = new Set(["l1"]);
    const res = checkShapesOutsideMaterial(shapes, matBounds, visible);
    expect(res.outCount).toBe(1);
    expect(res.outIds).toEqual(["out"]);
  });

  it("classifies dark colors and sanitizes invalid material values", () => {
    expect(isDarkHexColor("#18181B")).toBe(true);
    expect(isDarkHexColor("#1E3A8A")).toBe(true);
    expect(isDarkHexColor("#FFFFFF")).toBe(false);
    expect(isDarkHexColor("#FEF3C7")).toBe(false);

    const sanitized = sanitizeWorkspaceMaterial({
      widthMm: 9999,
      heightMm: -10,
      colorHex: "#abc",
      finish: "invalid",
      placement: "invalid",
      sheetOpacity: 0.05,
    });
    expect(sanitized.widthMm).toBe(2000);
    expect(sanitized.heightMm).toBe(10);
    expect(sanitized.colorHex).toBe("#AABBCC");
    expect(sanitized.finish).toBe(DEFAULT_WORKSPACE_MATERIAL.finish);
    expect(sanitized.placement).toBe(DEFAULT_WORKSPACE_MATERIAL.placement);
    expect(sanitized.sheetOpacity).toBe(0.25);
  });

  it("intersects material bounds with workbed and returns null when disjoint", () => {
    const a3 = { minX: 0, minY: -120, maxX: 297, maxY: 300, width: 297, height: 420 };
    const mat = { minX: 0, minY: 0, maxX: 305, maxY: 305, width: 305, height: 305 };
    expect(intersectBoundsMm(a3, mat)).toEqual({
      minX: 0,
      minY: 0,
      maxX: 297,
      maxY: 300,
      width: 297,
      height: 300,
    });
    const far = { minX: 500, minY: 500, maxX: 600, maxY: 600, width: 100, height: 100 };
    expect(intersectBoundsMm(far, mat)).toBeNull();
  });

  it("separates die outer cutouts from kiss score lines and ignores tool/hidden/open shapes", () => {
    const mkLayer = (id: string, extra?: Partial<LayerConfig>): LayerConfig => ({
      id,
      name: id,
      color: "#000000",
      swatchColor: "#000000",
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
      ...extra,
    });
    const layers: LayerConfig[] = [
      mkLayer("layer-sticker-die"),
      mkLayer("layer-sticker-kiss"),
      mkLayer("layer-cut"),
      mkLayer("layer-tool", { isToolLayer: true }),
      mkLayer("layer-hidden", { visible: false }),
    ];
    const shapes: CanvasShape[] = [
      makeRect("die1", "layer-sticker-die", 0, 0, 50, 50),
      makeRect("kiss1", "layer-sticker-kiss", 2, 2, 46, 46),
      makeRect("cut1", "layer-cut", 60, 0, 30, 30),
      makeRect("tool1", "layer-tool", 0, 0, 100, 100),
      makeRect("hid1", "layer-hidden", 0, 0, 80, 80),
      {
        id: "open1",
        type: "line",
        layerId: "layer-cut",
        x1: 0,
        y1: 0,
        x2: 20,
        y2: 20,
      },
    ];
    const res = resolveProofCutPaths(shapes, layers);
    expect(res.hasCutBoundary).toBe(true);
    expect(res.outerShapes.map((s) => s.id)).toEqual(["die1", "cut1"]);
    expect(res.kissScoreShapes.map((s) => s.id)).toEqual(["kiss1"]);

    // Without die layer, regular closed cut shapes define outer boundary
    const regular = resolveProofCutPaths([makeRect("c1", "layer-cut", 0, 0, 20, 20)], layers);
    expect(regular.hasCutBoundary).toBe(true);
    expect(regular.outerShapes.map((s) => s.id)).toEqual(["c1"]);
    expect(regular.kissScoreShapes).toEqual([]);
  });
});
