import { describe, expect, it } from "vitest";
import {
  computeCroppedWorldTransform,
  computeKonvaCropPixels,
  computeToggledLaserOriginalShapes,
  isLaserOriginalActive,
  normalizeCropRect,
} from "./imageCrop";
import type { CanvasShape, ImageShape } from "../types";

describe("imageCrop", () => {
  it("normalizes invalid or full-image rects to undefined and clamps bounds", () => {
    expect(normalizeCropRect(undefined)).toBeUndefined();
    expect(normalizeCropRect({ x: 0, y: 0, width: 1, height: 1 })).toBeUndefined();
    expect(normalizeCropRect({ x: Number.NaN, y: 0, width: 0.5, height: 0.5 })).toBeUndefined();
    expect(normalizeCropRect({ x: -0.2, y: 0.1, width: 1.5, height: 0.5 })).toEqual({
      x: 0,
      y: 0.1,
      width: 1,
      height: 0.5,
    });
  });

  it("keeps cropped region pinned in Y-up world coordinates (unrotated)", () => {
    const base = { x: 10, y: 20, width: 100, height: 80, rotation: 0 };
    // Üstten %25, soldan %20, genişlik %50, yükseklik %50 kırp
    const cropped = computeCroppedWorldTransform(base, {
      x: 0.2,
      y: 0.25,
      width: 0.5,
      height: 0.5,
    });
    // Soldan 20mm içeri -> x=30, genişlik=50
    // Üst kenar (100)'den 20mm aşağı -> üst=80, yükseklik=40 -> y=40
    expect(cropped.x).toBeCloseTo(30, 2);
    expect(cropped.y).toBeCloseTo(40, 2);
    expect(cropped.width).toBeCloseTo(50, 2);
    expect(cropped.height).toBeCloseTo(40, 2);
    expect(cropped.crop).toEqual({ x: 0.2, y: 0.25, width: 0.5, height: 0.5 });

    // Sıfırlama -> tam orijinal (10, 20, 100, 80)
    const reset = computeCroppedWorldTransform({ ...base, ...cropped }, undefined);
    expect(reset.x).toBeCloseTo(10, 2);
    expect(reset.y).toBeCloseTo(20, 2);
    expect(reset.width).toBeCloseTo(100, 2);
    expect(reset.height).toBeCloseTo(80, 2);
    expect(reset.crop).toBeUndefined();
  });

  it("keeps cropped region pinned when image is rotated 90 degrees CCW", () => {
    const base = { x: 0, y: 0, width: 100, height: 60, rotation: 90 };
    // Sağ yarıyı kırp (localDx = +25, localDy = 0 -> CCW 90° -> worldDx = 0, worldDy = +25)
    const cropped = computeCroppedWorldTransform(base, {
      x: 0.5,
      y: 0,
      width: 0.5,
      height: 1,
    });
    const nextCx = cropped.x + cropped.width * 0.5;
    const nextCy = cropped.y + cropped.height * 0.5;
    expect(nextCx).toBeCloseTo(50, 2);
    expect(nextCy).toBeCloseTo(30 + 25, 2);
    expect(cropped.width).toBeCloseTo(50, 2);
    expect(cropped.height).toBeCloseTo(60, 2);
  });

  it("computes Konva pixel crop rect safely", () => {
    expect(computeKonvaCropPixels(1000, 800, undefined)).toBeUndefined();
    expect(computeKonvaCropPixels(1000, 800, { x: 0.1, y: 0.25, width: 0.5, height: 0.5 })).toEqual({
      x: 100,
      y: 200,
      width: 500,
      height: 400,
    });
  });

  it("toggles original laser view on selected images only, or all when none selected", () => {
    const mkImg = (id: string, gerber = false, showOrig = false): ImageShape => ({
      id,
      type: "image",
      layerId: "layer-engrave",
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      rotation: 0,
      filePath: `${id}.png`,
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
      sourceKind: gerber ? "gerber_raster" : "file",
      showOriginalInLaser: showOrig,
    });

    const initial: CanvasShape[] = [mkImg("a"), mkImg("b"), mkImg("g", true)];

    // Seçim varken sadece seçili olan değişmeli
    const t1 = computeToggledLaserOriginalShapes(initial, ["a"]);
    expect(t1.scope).toBe("selected");
    expect(t1.affectedCount).toBe(1);
    expect(t1.nextActive).toBe(true);
    expect((t1.shapes[0] as ImageShape).showOriginalInLaser).toBe(true);
    expect((t1.shapes[1] as ImageShape).showOriginalInLaser).toBe(false);
    expect((t1.shapes[2] as ImageShape).showOriginalInLaser).toBe(false);
    expect(isLaserOriginalActive(t1.shapes, ["a"])).toBe(true);
    expect(isLaserOriginalActive(t1.shapes, [])).toBe(false);

    // Seçim yokken tüm (Gerber olmayan) görseller açılmalı
    const t2 = computeToggledLaserOriginalShapes(t1.shapes, []);
    expect(t2.scope).toBe("all");
    expect(t2.affectedCount).toBe(2);
    expect(t2.nextActive).toBe(true);
    expect((t2.shapes[0] as ImageShape).showOriginalInLaser).toBe(true);
    expect((t2.shapes[1] as ImageShape).showOriginalInLaser).toBe(true);
    expect((t2.shapes[2] as ImageShape).showOriginalInLaser).toBe(false);

    // Tekrar basınca hepsi kapanmalı
    const t3 = computeToggledLaserOriginalShapes(t2.shapes, []);
    expect(t3.nextActive).toBe(false);
    expect((t3.shapes[0] as ImageShape).showOriginalInLaser).toBe(false);
    expect((t3.shapes[1] as ImageShape).showOriginalInLaser).toBe(false);
  });
});
