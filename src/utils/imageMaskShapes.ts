import { rotatePointCCW, type Pt } from "./cadGeometry";
import type { ImageShape, VectorSubpath } from "../types";

export type MaskShapePreset = "circle" | "rounded_rect" | "heart" | "star" | "hexagon";

export const MASK_SHAPE_PRESETS: Array<{ id: MaskShapePreset; label: string }> = [
  { id: "circle", label: "Daire" },
  { id: "rounded_rect", label: "Yuvarlak" },
  { id: "heart", label: "Kalp" },
  { id: "star", label: "Yıldız" },
  { id: "hexagon", label: "Altıgen" },
];

/**
 * Verilen görselin dünya koordinatlarına (`x, y, width, height, rotation`) göre
 * kapalı bir hazır maske vektör yolu üretir.
 */
export function buildPresetMaskSubpath(
  shape: Pick<ImageShape, "x" | "y" | "width" | "height" | "rotation">,
  preset: MaskShapePreset,
): VectorSubpath {
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const rx = Math.max(0.25, shape.width / 2);
  const ry = Math.max(0.25, shape.height / 2);

  const localPts: Pt[] = [];

  if (preset === "circle") {
    const segs = 72;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      localPts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  } else if (preset === "rounded_rect") {
    const w = shape.width;
    const h = shape.height;
    const r = Math.min(w, h) * 0.18;
    const segs = 10;
    const corners: Array<[number, number, number]> = [
      [shape.x + w - r, shape.y + h - r, 0],
      [shape.x + r, shape.y + h - r, Math.PI / 2],
      [shape.x + r, shape.y + r, Math.PI],
      [shape.x + w - r, shape.y + r, (3 * Math.PI) / 2],
    ];
    for (const [ccx, ccy, startA] of corners) {
      for (let i = 0; i <= segs; i++) {
        const a = startA + (i / segs) * (Math.PI / 2);
        localPts.push([ccx + r * Math.cos(a), ccy + r * Math.sin(a)]);
      }
    }
  } else if (preset === "heart") {
    const segs = 96;
    const raw: Pt[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < segs; i++) {
      const t = (i / segs) * Math.PI * 2;
      const hx = 16 * Math.pow(Math.sin(t), 3);
      const hy =
        13 * Math.cos(t) -
        5 * Math.cos(2 * t) -
        2 * Math.cos(3 * t) -
        Math.cos(4 * t);
      if (hx < minX) minX = hx;
      if (hx > maxX) maxX = hx;
      if (hy < minY) minY = hy;
      if (hy > maxY) maxY = hy;
      raw.push([hx, hy]);
    }
    const hw = Math.max(1e-3, maxX - minX);
    const hh = Math.max(1e-3, maxY - minY);
    for (const [hx, hy] of raw) {
      const nx = (hx - minX) / hw;
      const ny = (hy - minY) / hh;
      localPts.push([shape.x + nx * shape.width, shape.y + ny * shape.height]);
    }
  } else if (preset === "star") {
    const spikes = 5;
    const innerRatio = 0.44;
    const raw: Pt[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < spikes * 2; i++) {
      const a = Math.PI / 2 + (i * Math.PI) / spikes;
      const rad = i % 2 === 0 ? 1 : innerRatio;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      raw.push([px, py]);
    }
    const rw = Math.max(1e-3, maxX - minX);
    const rh = Math.max(1e-3, maxY - minY);
    for (const [px, py] of raw) {
      localPts.push([
        shape.x + ((px - minX) / rw) * shape.width,
        shape.y + ((py - minY) / rh) * shape.height,
      ]);
    }
  } else {
    // hexagon (flat-top / pointy-top balanced inside bounding box)
    const sides = 6;
    const raw: Pt[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < sides; i++) {
      const a = Math.PI / 2 + (i * Math.PI * 2) / sides;
      const px = Math.cos(a);
      const py = Math.sin(a);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      raw.push([px, py]);
    }
    const rw = Math.max(1e-3, maxX - minX);
    const rh = Math.max(1e-3, maxY - minY);
    for (const [px, py] of raw) {
      localPts.push([
        shape.x + ((px - minX) / rw) * shape.width,
        shape.y + ((py - minY) / rh) * shape.height,
      ]);
    }
  }

  const pts =
    Math.abs(shape.rotation) > 1e-4
      ? localPts.map(([px, py]) => rotatePointCCW(px, py, cx, cy, shape.rotation))
      : localPts;

  return {
    points: pts,
    closed: true,
  };
}
