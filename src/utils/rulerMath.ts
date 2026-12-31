import { PX_PER_MM, canvasToMmX, canvasToMmY, mmToCanvasX, mmToCanvasY, roundMm } from "./coords";

export const RULER_SIZE_PX = 22;

export interface RulerStep {
  majorMm: number;
  minorDivs: number;
}

/**
 * Selects a clean `1–2–5 × 10^n` ruler step so major ticks stay at least `minMajorPx` apart.
 */
export function computeRulerStepMm(pxPerMm: number, minMajorPx = 48): RulerStep {
  const safeScale = Number.isFinite(pxPerMm) && pxPerMm > 1e-6 ? pxPerMm : PX_PER_MM;
  const minMm = minMajorPx / safeScale;
  const exp = Math.floor(Math.log10(minMm));
  const base = Math.pow(10, exp);
  const ratio = minMm / base;

  let majorMm: number;
  let minorDivs: number;
  if (ratio <= 1) {
    majorMm = 1 * base;
    minorDivs = 5;
  } else if (ratio <= 2) {
    majorMm = 2 * base;
    minorDivs = 4;
  } else if (ratio <= 5) {
    majorMm = 5 * base;
    minorDivs = 5;
  } else {
    majorMm = 10 * base;
    minorDivs = 5;
  }
  return { majorMm, minorDivs };
}

export function viewportXToWorldMm(viewportX: number, stagePosX: number, scale: number): number {
  const safeScale = Math.max(1e-6, scale);
  return canvasToMmX((viewportX - stagePosX) / safeScale);
}

export function worldMmToViewportX(worldMm: number, stagePosX: number, scale: number): number {
  return stagePosX + mmToCanvasX(worldMm) * scale;
}

export function viewportYToWorldMm(
  viewportY: number,
  stagePosY: number,
  scale: number,
  workHeightMm: number,
): number {
  const safeScale = Math.max(1e-6, scale);
  return canvasToMmY((viewportY - stagePosY) / safeScale, workHeightMm);
}

export function worldMmToViewportY(
  worldMm: number,
  stagePosY: number,
  scale: number,
  workHeightMm: number,
): number {
  return stagePosY + mmToCanvasY(worldMm, workHeightMm) * scale;
}

export function worldToDisplayCoord(worldMm: number, axisLengthMm: number, flipped: boolean): number {
  return roundMm(flipped ? axisLengthMm - worldMm : worldMm);
}

export function displayToWorldCoord(displayMm: number, axisLengthMm: number, flipped: boolean): number {
  return roundMm(flipped ? axisLengthMm - displayMm : displayMm);
}

/** Formats ruler tick numbers cleanly without floating-point artifacts. */
export function formatRulerLabel(val: number): string {
  const rounded = Math.round(val * 1000) / 1000;
  if (Math.abs(rounded) < 1e-6) return "0";
  if (Math.abs(rounded - Math.round(rounded)) < 1e-6) return String(Math.round(rounded));
  return rounded.toFixed(1).replace(/\.0$/, "");
}

/** Snaps a guide coordinate when Shift is held (to grid step if valid, else 1 mm). */
export function snapGuideMm(posMm: number, gridMm: number, shiftPressed: boolean): number {
  if (!shiftPressed) return roundMm(posMm);
  const step = Number.isFinite(gridMm) && gridMm > 0 ? gridMm : 1;
  return roundMm(Math.round(posMm / step) * step);
}
