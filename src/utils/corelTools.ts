import type { BezierAnchor, BoundsMm, CanvasShape, RulerGuide, VectorShape, VectorSubpath } from "../types";
import { buildVectorShapeFromPolylines, getSelectionBounds, getShapeBounds, shapeToWorldPolylines, type Pt } from "./cadGeometry";
import { rebuildSubpathFromBezier, setNodeMode } from "./bezierNodes";
import { roundMm } from "./coords";

export interface SmartGuideLine {
  axis: "x" | "y";
  pos: number;
  start: number;
  end: number;
  label?: string;
}

/**
 * Sürüklenen nesnenin kenarlarını ve merkezini diğer şekiller + tabla merkeziyle hizalar.
 */
export function computeSmartGuides(
  dragBounds: BoundsMm,
  otherBounds: BoundsMm[],
  workWidthMm: number,
  workHeightMm: number,
  tolMm: number,
  rulerGuides?: RulerGuide[],
): { dx: number; dy: number; guides: SmartGuideLine[] } {
  const dragCx = (dragBounds.minX + dragBounds.maxX) / 2;
  const dragCy = (dragBounds.minY + dragBounds.maxY) / 2;
  const dragXs = [dragBounds.minX, dragCx, dragBounds.maxX];
  const dragYs = [dragBounds.minY, dragCy, dragBounds.maxY];

  const targetsX: Array<{ val: number; minY: number; maxY: number; label?: string }> = [
    { val: workWidthMm / 2, minY: 0, maxY: workHeightMm, label: "Merkez" },
  ];
  const targetsY: Array<{ val: number; minX: number; maxX: number; label?: string }> = [
    { val: workHeightMm / 2, minX: 0, maxX: workWidthMm, label: "Merkez" },
  ];
  if (rulerGuides && rulerGuides.length > 0) {
    for (const rg of rulerGuides) {
      if (rg.axis === "x") {
        targetsX.push({ val: rg.posMm, minY: 0, maxY: workHeightMm, label: "Kılavuz" });
      } else {
        targetsY.push({ val: rg.posMm, minX: 0, maxX: workWidthMm, label: "Kılavuz" });
      }
    }
  }
  for (const b of otherBounds) {
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    targetsX.push({ val: b.minX, minY: b.minY, maxY: b.maxY });
    targetsX.push({ val: cx, minY: b.minY, maxY: b.maxY });
    targetsX.push({ val: b.maxX, minY: b.minY, maxY: b.maxY });
    targetsY.push({ val: b.minY, minX: b.minX, maxX: b.maxX });
    targetsY.push({ val: cy, minX: b.minX, maxX: b.maxX });
    targetsY.push({ val: b.maxY, minX: b.minX, maxX: b.maxX });
  }

  let bestDx = 0;
  let bestAbsX = tolMm;
  let guideX: SmartGuideLine | null = null;
  for (const x0 of dragXs) {
    for (const t of targetsX) {
      const d = t.val - x0;
      if (Math.abs(d) < bestAbsX) {
        bestAbsX = Math.abs(d);
        bestDx = d;
        guideX = {
          axis: "x",
          pos: t.val,
          start: Math.min(dragBounds.minY, t.minY) - 6,
          end: Math.max(dragBounds.maxY, t.maxY) + 6,
          label: t.label,
        };
      }
    }
  }

  let bestDy = 0;
  let bestAbsY = tolMm;
  let guideY: SmartGuideLine | null = null;
  for (const y0 of dragYs) {
    for (const t of targetsY) {
      const d = t.val - y0;
      if (Math.abs(d) < bestAbsY) {
        bestAbsY = Math.abs(d);
        bestDy = d;
        guideY = {
          axis: "y",
          pos: t.val,
          start: Math.min(dragBounds.minX, t.minX) - 6,
          end: Math.max(dragBounds.maxX, t.maxX) + 6,
          label: t.label,
        };
      }
    }
  }

  const guides: SmartGuideLine[] = [];
  if (guideX) guides.push(guideX);
  if (guideY) guides.push(guideY);
  return { dx: bestDx, dy: bestDy, guides };
}

export type EnvelopeMode =
  | "arch"
  | "wave"
  | "bulge"
  | "pinch"
  | "flag"
  | "perspective_top"
  | "perspective_right"
  | "skew";

export interface EnvelopeWarpOptions {
  mode: EnvelopeMode;
  strength: number; // -1..1
  skewXDeg?: number;
  skewYDeg?: number;
}

function subdividePolyline(pts: Pt[], closed: boolean, maxStepMm = 2.0): Pt[] {
  const n = pts.length;
  if (n < 2) return pts;
  const out: Pt[] = [];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.min(40, Math.ceil(d / maxStepMm)));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

/**
 * CorelDRAW Zarf / Perspektif / Eğme (Envelope, Perspective & Skew) dönüşümü.
 */
export function applyEnvelopeOrSkew(
  shapes: CanvasShape[],
  opts: EnvelopeWarpOptions,
): VectorSubpath[] {
  const bounds = getSelectionBounds(shapes);
  if (!bounds) return [];
  const w = Math.max(1e-3, bounds.maxX - bounds.minX);
  const h = Math.max(1e-3, bounds.maxY - bounds.minY);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const s = Math.max(-1, Math.min(1, opts.strength));
  const tanX = Math.tan(((opts.skewXDeg ?? 0) * Math.PI) / 180);
  const tanY = Math.tan(((opts.skewYDeg ?? 0) * Math.PI) / 180);

  const transformPt = ([x, y]: Pt): Pt => {
    const u = (x - bounds.minX) / w; // 0..1
    const v = (y - bounds.minY) / h; // 0..1
    const nu = u * 2 - 1; // -1..1
    const nv = v * 2 - 1; // -1..1
    switch (opts.mode) {
      case "arch": {
        const dy = Math.sin(u * Math.PI) * h * 0.45 * s;
        return [roundMm(x), roundMm(y + dy)];
      }
      case "wave": {
        const dy = Math.sin(u * Math.PI * 2) * h * 0.25 * s;
        return [roundMm(x), roundMm(y + dy)];
      }
      case "bulge": {
        const factor = 1 + (1 - nv * nv) * 0.4 * s;
        const factorY = 1 + (1 - nu * nu) * 0.4 * s;
        return [roundMm(cx + (x - cx) * factor), roundMm(cy + (y - cy) * factorY)];
      }
      case "pinch": {
        const factor = 1 - (1 - nv * nv) * 0.35 * s;
        return [roundMm(cx + (x - cx) * factor), roundMm(y)];
      }
      case "flag": {
        const dy = Math.sin(u * Math.PI * 2) * h * 0.3 * s * u;
        return [roundMm(x), roundMm(y + dy)];
      }
      case "perspective_top": {
        const taper = 1 - v * 0.55 * s;
        return [roundMm(cx + (x - cx) * Math.max(0.15, taper)), roundMm(y)];
      }
      case "perspective_right": {
        const taper = 1 - u * 0.55 * s;
        return [roundMm(x), roundMm(cy + (y - cy) * Math.max(0.15, taper))];
      }
      case "skew": {
        return [
          roundMm(x + (y - cy) * tanX),
          roundMm(y + (x - cx) * tanY),
        ];
      }
    }
  };

  const out: VectorSubpath[] = [];
  for (const sh of shapes) {
    if (sh.type === "image") continue;
    for (const p of shapeToWorldPolylines(sh)) {
      if (p.points.length < 2) continue;
      const pts =
        opts.mode === "skew"
          ? p.points
          : subdividePolyline(p.points, p.closed, Math.max(1.0, Math.min(w, h) / 28));
      out.push({
        closed: p.closed,
        points: pts.map(transformPt),
      });
    }
  }
  return out;
}

function resamplePolyline(pts: Pt[], closed: boolean, sampleCount: number): Pt[] {
  const n = pts.length;
  if (n < 2) return pts;
  const full = closed ? [...pts, pts[0]] : pts;
  const cum: number[] = [0];
  for (let i = 1; i < full.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(full[i][0] - full[i - 1][0], full[i][1] - full[i - 1][1]));
  }
  const total = cum[cum.length - 1];
  if (total < 1e-6) return Array.from({ length: sampleCount }, () => pts[0]);

  const count = closed ? sampleCount : sampleCount;
  const out: Pt[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = closed ? (total * k) / count : (total * k) / Math.max(1, count - 1);
    while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
    const segLen = Math.max(1e-9, cum[seg + 1] - cum[seg]);
    const t = Math.max(0, Math.min(1, (target - cum[seg]) / segLen));
    out.push([
      full[seg][0] + (full[seg + 1][0] - full[seg][0]) * t,
      full[seg][1] + (full[seg + 1][1] - full[seg][1]) * t,
    ]);
  }
  return out;
}

/**
 * CorelDRAW Blend (İki Şekil Arası Geçiş): `shapeA` ile `shapeB` arasında `steps` ara şekil üretir.
 */
export function buildBlendShapes(
  shapeA: CanvasShape,
  shapeB: CanvasShape,
  steps: number,
  layerId: string,
): VectorShape[] {
  const polysA = shapeToWorldPolylines(shapeA);
  const polysB = shapeToWorldPolylines(shapeB);
  if (polysA.length === 0 || polysB.length === 0) return [];
  const pa = polysA[0];
  const pb = polysB[0];
  const samples = 64;
  const closed = pa.closed && pb.closed;
  const ra = resamplePolyline(pa.points, pa.closed, samples);
  let rb = resamplePolyline(pb.points, pb.closed, samples);

  // Kapalı yolda bükülmeyi (twist) önlemek için en iyi başlangıç kaydırmasını seç
  if (closed) {
    let bestShift = 0;
    let bestErr = Infinity;
    for (let shift = 0; shift < samples; shift++) {
      let err = 0;
      for (let i = 0; i < samples; i += 2) {
        const bPt = rb[(i + shift) % samples];
        const dx = ra[i][0] - bPt[0];
        const dy = ra[i][1] - bPt[1];
        err += dx * dx + dy * dy;
      }
      if (err < bestErr) {
        bestErr = err;
        bestShift = shift;
      }
    }
    if (bestShift > 0) {
      rb = [...rb.slice(bestShift), ...rb.slice(0, bestShift)];
    }
  }

  const count = Math.max(1, Math.min(40, Math.round(steps)));
  const out: VectorShape[] = [];
  for (let s = 1; s <= count; s++) {
    const t = s / (count + 1);
    const interp: Pt[] = ra.map((a, i) => [
      roundMm(a[0] + (rb[i][0] - a[0]) * t),
      roundMm(a[1] + (rb[i][1] - a[1]) * t),
    ]);
    const vec = buildVectorShapeFromPolylines(
      `blend-${Date.now()}-${s}-${Math.floor(Math.random() * 1000)}`,
      layerId,
      [{ points: interp, closed }],
    );
    if (vec) out.push(vec);
  }
  return out;
}

function rdpSimple(pts: Pt[], eps: number): Pt[] {
  if (pts.length <= 2 || eps <= 1e-6) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  let maxD = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d =
      len < 1e-9
        ? Math.hypot(p[0] - a[0], p[1] - a[1])
        : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const left = rdpSimple(pts.slice(0, idx + 1), eps);
    const right = rdpSimple(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

/**
 * Serbest çizim (Freehand) noktalarını yumuşak Bézier yoluna dönüştürür.
 */
export function fitFreehandToBezierSubpath(
  rawPts: Pt[],
  smoothMm = 0.4,
  closeTolMm = 3.0,
): VectorSubpath | null {
  if (rawPts.length < 2) return null;
  let simplified = rdpSimple(rawPts, Math.max(0.2, smoothMm));
  let closed = false;
  if (simplified.length >= 4) {
    const first = simplified[0];
    const last = simplified[simplified.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= closeTolMm) {
      closed = true;
      simplified = simplified.slice(0, -1);
    }
  }
  if (simplified.length < 2) return null;

  let nodes: BezierAnchor[] = simplified.map(([x, y]) => ({
    x,
    y,
    inHandle: null,
    outHandle: null,
    mode: "cusp",
  }));
  const startIdx = closed ? 0 : 1;
  const endIdx = closed ? nodes.length : nodes.length - 1;
  for (let i = startIdx; i < endIdx; i++) {
    nodes = setNodeMode(nodes, closed, i, "smooth");
  }
  return rebuildSubpathFromBezier(nodes, closed);
}

function distPtToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointInClosedPolygon(pt: Pt, poly: Pt[]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointHitsShape(pt: Pt, sh: CanvasShape, hitTolMm: number): boolean {
  const b = getShapeBounds(sh);
  if (
    pt[0] < b.minX - hitTolMm ||
    pt[0] > b.maxX + hitTolMm ||
    pt[1] < b.minY - hitTolMm ||
    pt[1] > b.maxY + hitTolMm
  ) {
    return false;
  }

  if (sh.type === "image") {
    const cx = sh.x + sh.width / 2;
    const cy = sh.y + sh.height / 2;
    const rad = (-sh.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = pt[0] - cx;
    const dy = pt[1] - cy;
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    return Math.abs(lx) <= sh.width / 2 + hitTolMm && Math.abs(ly) <= sh.height / 2 + hitTolMm;
  }

  const polys = shapeToWorldPolylines(sh);
  for (const sub of polys) {
    const pts = sub.points;
    const n = pts.length;
    if (n < 2) continue;
    const segCount = sub.closed ? n : n - 1;
    for (let i = 0; i < segCount; i++) {
      if (distPtToSegment(pt, pts[i], pts[(i + 1) % n]) <= hitTolMm) {
        return true;
      }
    }
    if (sub.closed && n >= 3 && pointInClosedPolygon(pt, pts)) {
      return true;
    }
  }
  return false;
}

/**
 * Verilen noktada üst üste binen görünür nesneleri görsel sırayla (üstten alta) döndürür.
 */
export function findShapesAtPoint(
  ptMm: Pt,
  shapes: CanvasShape[],
  visibleLayerIds: Set<string>,
  hitTolMm: number,
): CanvasShape[] {
  const hits: CanvasShape[] = [];
  for (let i = shapes.length - 1; i >= 0; i--) {
    const sh = shapes[i];
    if (!visibleLayerIds.has(sh.layerId)) continue;
    if (pointHitsShape(ptMm, sh, hitTolMm)) {
      hits.push(sh);
    }
  }
  return hits;
}

/**
 * CorelDRAW Alt+Tık: Üst üste binmiş nesnelerden bir alttakini seçer (en alttan tekrar üste döner).
 */
export function pickNextDigThroughShape(
  stackTopToBottom: CanvasShape[],
  currentSelectedId: string | null,
): { shape: CanvasShape; index: number; total: number } | null {
  const total = stackTopToBottom.length;
  if (total === 0) return null;
  const curIdx = currentSelectedId ? stackTopToBottom.findIndex((s) => s.id === currentSelectedId) : -1;
  const nextIdx = curIdx >= 0 ? (curIdx + 1) % total : total >= 2 ? 1 : 0;
  return { shape: stackTopToBottom[nextIdx], index: nextIdx, total };
}

/**
 * Tuvaldeki görünür nesneler arasında Tab (ileri / alttan üste) veya Shift+Tab (geri) ile gezinir.
 */
export function pickNextCycleShape(
  shapes: CanvasShape[],
  visibleLayerIds: Set<string>,
  currentSelectedId: string | null,
  reverse: boolean,
): { shape: CanvasShape; index: number; total: number } | null {
  const visible = shapes.filter((sh) => visibleLayerIds.has(sh.layerId));
  const total = visible.length;
  if (total === 0) return null;
  const curIdx = currentSelectedId ? visible.findIndex((s) => s.id === currentSelectedId) : -1;
  let nextIdx: number;
  if (!reverse) {
    nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % total;
  } else {
    nextIdx = curIdx < 0 ? total - 1 : (curIdx - 1 + total) % total;
  }
  return { shape: visible[nextIdx], index: nextIdx, total };
}

export function subpathBounds(sub: VectorSubpath): BoundsMm | null {
  const pts = sub.points;
  if (pts.length === 0) return null;
  let minX = pts[0][0];
  let minY = pts[0][1];
  let maxX = pts[0][0];
  let maxY = pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const px = pts[i][0];
    const py = pts[i][1];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return { minX, minY, maxX, maxY };
}

function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-10) return false;
  const qpx = c[0] - a[0];
  const qpy = c[1] - a[1];
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  const eps = 1e-6;
  return t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps;
}

function segToSegDist(a: Pt, b: Pt, c: Pt, d: Pt): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    distPtToSegment(a, c, d),
    distPtToSegment(b, c, d),
    distPtToSegment(c, a, b),
    distPtToSegment(d, a, b),
  );
}

/**
 * `(a, b)` silme/kesme çizgisinin verilen alt yolun herhangi bir kenarına `tolMm` mesafesinde
 * dokunup dokunmadığını hızlı bbox elemesiyle kontrol eder.
 */
export function strokeHitsSubpath(
  sub: VectorSubpath,
  a: Pt,
  b: Pt,
  tolMm: number,
): boolean {
  const pts = sub.points;
  const n = pts.length;
  if (n < 2) return false;
  const bb = subpathBounds(sub);
  if (!bb) return false;
  const sMinX = Math.min(a[0], b[0]) - tolMm;
  const sMaxX = Math.max(a[0], b[0]) + tolMm;
  const sMinY = Math.min(a[1], b[1]) - tolMm;
  const sMaxY = Math.max(a[1], b[1]) + tolMm;
  if (bb.maxX < sMinX || bb.minX > sMaxX || bb.maxY < sMinY || bb.minY > sMaxY) {
    return false;
  }
  const segCount = sub.closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    if (segToSegDist(pts[i], pts[(i + 1) % n], a, b) <= tolMm) {
      return true;
    }
  }
  return false;
}
