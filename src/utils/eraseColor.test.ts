import { describe, expect, it } from "vitest";
import { applyBrushStrokeToAlpha, applyEraseColorOpsToBuffer } from "./eraseColor";

function makeRingImage() {
  const w = 11;
  const h = 11;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 255;
    data[i * 4 + 1] = 255;
    data[i * 4 + 2] = 255;
    data[i * 4 + 3] = 255;
  }
  for (let y = 3; y <= 7; y++) {
    for (let x = 3; x <= 7; x++) {
      if (x === 3 || x === 7 || y === 3 || y === 7) {
        const b = (y * w + x) * 4;
        data[b] = 0;
        data[b + 1] = 0;
        data[b + 2] = 0;
        data[b + 3] = 255;
      }
    }
  }
  // Light gray halo pixel touching outer white (~5.9% distance, inside 5%..7.25% de-fringe band)
  const hb = (5 * w + 2) * 4;
  data[hb] = 240;
  data[hb + 1] = 240;
  data[hb + 2] = 240;
  data[hb + 3] = 255;
  return { data, w, h };
}

describe("applyEraseColorOpsToBuffer", () => {
  it("erases only contiguous exterior region and softens halo pixel", () => {
    const { data, w, h } = makeRingImage();
    const erased = applyEraseColorOpsToBuffer(data, w, h, [
      { xNorm: 0, yNorm: 0, tolerancePct: 5, contiguous: true, featherPx: 1 },
    ]);
    expect(erased).toBeGreaterThan(0);
    // Exterior corner erased
    expect(data[3]).toBe(0);
    // Enclosed white center (5,5) preserved
    expect(data[(5 * w + 5) * 4 + 3]).toBe(255);
    // Black border (3,3) preserved
    expect(data[(3 * w + 3) * 4 + 3]).toBe(255);
    // Adjacent halo pixel (2,5) de-fringed
    expect(data[(5 * w + 2) * 4 + 3]).toBeLessThan(255);
  });

  it("erases all matching pixels across image in global mode", () => {
    const { data, w, h } = makeRingImage();
    const erased = applyEraseColorOpsToBuffer(data, w, h, [
      { xNorm: 0, yNorm: 0, tolerancePct: 5, contiguous: false, featherPx: 0 },
    ]);
    expect(erased).toBeGreaterThan(90);
    expect(data[3]).toBe(0);
    expect(data[(5 * w + 5) * 4 + 3]).toBe(0);
    expect(data[(3 * w + 3) * 4 + 3]).toBe(255);
  });
});

describe("applyBrushStrokeToAlpha", () => {
  it("erases with hard and soft strokes and restores without exceeding original alpha", () => {
    const w = 21;
    const h = 21;
    const orig = new Uint8ClampedArray(w * h).fill(255);
    // Originally transparent pixel at (10,10) must never be restored above 0
    orig[10 * w + 10] = 0;
    const alpha = orig.slice();

    // Hard erase across center
    const resErase = applyBrushStrokeToAlpha(alpha, orig, w, h, 8, 10, 12, 10, 3, 1.0, "erase");
    expect(resErase).not.toBeNull();
    expect(resErase!.changed).toBeGreaterThan(0);
    expect(alpha[10 * w + 8]).toBe(0);
    expect(alpha[10 * w + 12]).toBe(0);
    expect(alpha[0]).toBe(255);

    // Restore center line
    const resRestore = applyBrushStrokeToAlpha(alpha, orig, w, h, 8, 10, 12, 10, 3, 1.0, "restore");
    expect(resRestore).not.toBeNull();
    expect(alpha[10 * w + 8]).toBe(255);
    expect(alpha[10 * w + 12]).toBe(255);
    // Originally transparent pixel stays 0
    expect(alpha[10 * w + 10]).toBe(0);

    // Soft feathered erase leaves semi-transparent edge
    const softRes = applyBrushStrokeToAlpha(alpha, orig, w, h, 10, 10, 10, 10, 6, 0.2, "erase");
    expect(softRes).not.toBeNull();
    expect(alpha[10 * w + 14]).toBeGreaterThan(0);
    expect(alpha[10 * w + 14]).toBeLessThan(255);
  });
});
