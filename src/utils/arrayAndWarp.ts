import type { CanvasShape, VectorSubpath } from "../types";
import { createShapeId } from "../store/useAppStore";
import {
  buildVectorShapeFromPolylines,
  getSelectionBounds,
  mirrorShape,
  rotateShapeAround,
  shapeToWorldPolylines,
  translateShape,
  type Pt,
} from "./cadGeometry";

export interface GridArrayOptions {
  rows: number;
  cols: number;
  spacingX: number;
  spacingY: number;
  rowShiftX: number;
  mirrorAltX: boolean;
  mirrorAltY: boolean;
}

export interface CircularArrayOptions {
  count: number;
  centerX: number;
  centerY: number;
  startAngleDeg: number;
  totalAngleDeg: number;
  rotateObjects: boolean;
}

export interface PathArrayOptions {
  count: number;
  alignToTangent: boolean;
}

export interface WarpOptions {
  /** Sol-üst, Sağ-üst, Sağ-alt, Sol-alt (normalize 0..1 yerel çerçevede ofsetler) */
  corners: [Pt, Pt, Pt, Pt];
  /** Yatay yay / kemer bükülmesi (-1..+1) */
  archBend: number;
}

export function buildGridArray(
  sources: CanvasShape[],
  opts: GridArrayOptions,
): CanvasShape[] {
  const b = getSelectionBounds(sources);
  if (!b) return [];
  const bw = b.maxX - b.minX;
  const bh = b.maxY - b.minY;
  const rows = Math.max(1, Math.min(40, Math.round(opts.rows)));
  const cols = Math.max(1, Math.min(40, Math.round(opts.cols)));

  const created: CanvasShape[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue; // Orijinal korunur
      const dx = c * (bw + opts.spacingX) + r * opts.rowShiftX;
      const dy = r * (bh + opts.spacingY);
      const pivotX = (b.minX + b.maxX) / 2;
      const pivotY = (b.minY + b.maxY) / 2;

      for (const sh of sources) {
        let next: CanvasShape = { ...sh, id: createShapeId(sh.type), groupId: undefined, locked: false };
        if (opts.mirrorAltX && c % 2 === 1) {
          next = mirrorShape(next, "h", pivotX);
        }
        if (opts.mirrorAltY && r % 2 === 1) {
          next = mirrorShape(next, "v", pivotY);
        }
        created.push(translateShape(next, dx, dy));
      }
    }
  }
  return created;
}

export function buildCircularArray(
  sources: CanvasShape[],
  opts: CircularArrayOptions,
): CanvasShape[] {
  const count = Math.max(2, Math.min(120, Math.round(opts.count)));
  const isFullCircle = Math.abs(Math.abs(opts.totalAngleDeg) - 360) < 0.01;
  const stepDeg = isFullCircle
    ? opts.totalAngleDeg / count
    : opts.totalAngleDeg / (count - 1);

  const created: CanvasShape[] = [];
  for (let i = 1; i < count; i++) {
    const angleDeg = opts.startAngleDeg + stepDeg * i;
    for (const sh of sources) {
      const clone: CanvasShape = { ...sh, id: createShapeId(sh.type), groupId: undefined, locked: false };
      if (opts.rotateObjects) {
        created.push(rotateShapeAround(clone, angleDeg, opts.centerX, opts.centerY));
      } else {
        const b = getSelectionBounds([clone]);
        if (!b) continue;
        const scx = (b.minX + b.maxX) / 2;
        const scy = (b.minY + b.maxY) / 2;
        const rad = (angleDeg * Math.PI) / 180;
        const rx = scx - opts.centerX;
        const ry = scy - opts.centerY;
        const nx = opts.centerX + rx * Math.cos(rad) - ry * Math.sin(rad);
        const ny = opts.centerY + rx * Math.sin(rad) + ry * Math.cos(rad);
        created.push(translateShape(clone, nx - scx, ny - scy));
      }
    }
  }
  return created;
}

function samplePolylineAtDist(pts: Pt[], closed: boolean, targetDist: number): { pt: Pt; angleDeg: number } | null {
  if (pts.length < 2) return null;
  const segCount = closed ? pts.length : pts.length - 1;
  let acc = 0;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + segLen >= targetDist || i === segCount - 1) {
      const t = segLen > 1e-6 ? Math.max(0, Math.min(1, (targetDist - acc) / segLen)) : 0;
      return {
        pt: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
        angleDeg: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
      };
    }
    acc += segLen;
  }
  return null;
}

export function buildCopyAlongPath(
  sources: CanvasShape[],
  pathShape: CanvasShape,
  opts: PathArrayOptions,
): CanvasShape[] {
  const polys = shapeToWorldPolylines(pathShape);
  if (polys.length === 0) return [];
  const main = polys[0];
  const segCount = main.closed ? main.points.length : main.points.length - 1;
  let totalLen = 0;
  for (let i = 0; i < segCount; i++) {
    const a = main.points[i];
    const b = main.points[(i + 1) % main.points.length];
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  if (totalLen < 1e-4) return [];

  const sb = getSelectionBounds(sources);
  if (!sb) return [];
  const scx = (sb.minX + sb.maxX) / 2;
  const scy = (sb.minY + sb.maxY) / 2;

  const count = Math.max(2, Math.min(120, Math.round(opts.count)));
  const created: CanvasShape[] = [];

  for (let i = 0; i < count; i++) {
    const d = main.closed ? (totalLen * i) / count : (totalLen * i) / (count - 1);
    const sample = samplePolylineAtDist(main.points, main.closed, d);
    if (!sample) continue;
    for (const sh of sources) {
      let next: CanvasShape = { ...sh, id: createShapeId(sh.type), groupId: undefined, locked: false };
      if (opts.alignToTangent) {
        next = rotateShapeAround(next, sample.angleDeg, scx, scy);
      }
      next = translateShape(next, sample.pt[0] - scx, sample.pt[1] - scy);
      created.push(next);
    }
  }
  return created;
}

function subdividePolyline(pts: Pt[], closed: boolean, maxStepMm = 2.0): Pt[] {
  if (pts.length < 2) return pts;
  const out: Pt[] = [];
  const segs = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / maxStepMm));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  if (!closed) out.push(pts[pts.length - 1]);
  return out;
}

export function warpShapesToPolylines(
  sources: CanvasShape[],
  opts: WarpOptions,
): VectorSubpath[] {
  const b = getSelectionBounds(sources);
  if (!b) return [];
  const w = Math.max(0.5, b.maxX - b.minX);
  const h = Math.max(0.5, b.maxY - b.minY);
  const [tl, tr, br, bl] = opts.corners;

  // Bilineer perspektif + arch kemer bükülmesi (u, v in [0,1], v=0 alt, v=1 üst)
  const mapUv = (u: number, v: number): Pt => {
    const topX = tl[0] * (1 - u) + tr[0] * u;
    const topY = tl[1] * (1 - u) + tr[1] * u;
    const botX = bl[0] * (1 - u) + br[0] * u;
    const botY = bl[1] * (1 - u) + br[1] * u;
    const wx = botX * (1 - v) + topX * v;
    let wy = botY * (1 - v) + topY * v;
    // Kemer bükülmesi
    wy += Math.sin(u * Math.PI) * opts.archBend * h * 0.5;
    return [b.minX + wx * w, b.minY + wy * h];
  };

  const out: VectorSubpath[] = [];
  for (const sh of sources) {
    for (const poly of shapeToWorldPolylines(sh)) {
      const dense = subdividePolyline(poly.points, poly.closed, 2.0);
      out.push({
        closed: poly.closed,
        points: dense.map(([px, py]) => {
          const u = (px - b.minX) / w;
          const v = (py - b.minY) / h;
          return mapUv(u, v);
        }),
      });
    }
  }
  return out;
}

export function buildWarpedVectorShape(
  sources: CanvasShape[],
  layerId: string,
  opts: WarpOptions,
) {
  const polys = warpShapesToPolylines(sources, opts);
  return buildVectorShapeFromPolylines(createShapeId("warp"), layerId, polys);
}
