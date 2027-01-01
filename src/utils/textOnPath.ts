import { shapeToWorldPolylines, type Pt } from "./cadGeometry";
import type { CanvasShape, LayerConfig, VectorShape, VectorSubpath } from "../types";

export interface OrientedCurve {
  points: Pt[];
  closed: boolean;
  cumLen: number[];
  totalLen: number;
}

export interface CurveSample {
  point: Pt;
  tangent: Pt;
  normal: Pt;
}

export interface CurveProjection {
  distToCurve: number;
  rawArcLen: number;
  closestPt: Pt;
  isInside: boolean;
  totalLen: number;
}

export interface PathTargetHit {
  shape: CanvasShape;
  subpath: VectorSubpath;
  distToCurve: number;
  closestPt: Pt;
  isInside: boolean;
}

export function signedPolygonArea(points: Pt[]): number {
  const n = points.length;
  if (n < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 * 0.5;
}

export function computePolylineArcLengths(
  points: Pt[],
  closed: boolean,
): { cumLen: number[]; totalLen: number } {
  const n = points.length;
  if (n === 0) return { cumLen: [], totalLen: 0 };
  const cumLen: number[] = [0];
  let total = 0;
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cumLen.push(total);
  }
  return { cumLen, totalLen: total };
}

/**
 * Kapalı eğrilerde varsayılan (flipSide=false) dış üst tarafta metnin soldan sağa
 * düz okunması için saat yönü (CW, alan < 0) kullanılır; böylece sol normal (-dy, dx)
 * dışarı bakar. `flipSide=true` iç taraf için CCW yönüne çevirir.
 */
export function prepareOrientedCurve(
  poly: VectorSubpath,
  flipSide: boolean,
  reverse: boolean,
): OrientedCurve {
  const rawPts = poly.points.map((p) => [p[0], p[1]] as Pt);
  if (rawPts.length < 2) {
    return { points: rawPts, closed: poly.closed, cumLen: [0], totalLen: 0 };
  }

  let pts = rawPts;
  if (poly.closed && pts.length >= 3) {
    const area = signedPolygonArea(pts);
    const wantCCW = flipSide;
    const isCCW = area > 0;
    if (wantCCW !== isCCW) {
      pts = [...pts].reverse();
    }
    if (reverse) {
      pts = [...pts].reverse();
    }
  } else if (flipSide !== reverse) {
    pts = [...pts].reverse();
  }

  const { cumLen, totalLen } = computePolylineArcLengths(pts, poly.closed);
  return { points: pts, closed: poly.closed, cumLen, totalLen };
}

function samplePointAtArcLen(curve: OrientedCurve, dist: number): { point: Pt; segTangent: Pt } {
  const { points, closed, cumLen, totalLen } = curve;
  const n = points.length;
  if (n < 2 || totalLen < 1e-6) {
    return { point: points[0] ?? [0, 0], segTangent: [1, 0] };
  }

  if (closed) {
    const wrapped = ((dist % totalLen) + totalLen) % totalLen;
    const segCount = n;
    for (let i = 0; i < segCount; i++) {
      const segStart = cumLen[i];
      const segEnd = cumLen[i + 1];
      if (wrapped <= segEnd || i === segCount - 1) {
        const a = points[i];
        const b = points[(i + 1) % n];
        const len = segEnd - segStart;
        const t = len > 1e-9 ? (wrapped - segStart) / len : 0;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const inv = len > 1e-9 ? 1 / len : 1;
        return {
          point: [a[0] + dx * t, a[1] + dy * t],
          segTangent: [dx * inv, dy * inv],
        };
      }
    }
  } else {
    if (dist <= 0) {
      const a = points[0];
      const b = points[1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const tx = (b[0] - a[0]) / len;
      const ty = (b[1] - a[1]) / len;
      return { point: [a[0] + tx * dist, a[1] + ty * dist], segTangent: [tx, ty] };
    }
    if (dist >= totalLen) {
      const a = points[n - 2];
      const b = points[n - 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const tx = (b[0] - a[0]) / len;
      const ty = (b[1] - a[1]) / len;
      const extra = dist - totalLen;
      return { point: [b[0] + tx * extra, b[1] + ty * extra], segTangent: [tx, ty] };
    }
    for (let i = 0; i < n - 1; i++) {
      const segStart = cumLen[i];
      const segEnd = cumLen[i + 1];
      if (dist <= segEnd || i === n - 2) {
        const a = points[i];
        const b = points[i + 1];
        const len = segEnd - segStart;
        const t = len > 1e-9 ? (dist - segStart) / len : 0;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const inv = len > 1e-9 ? 1 / len : 1;
        return {
          point: [a[0] + dx * t, a[1] + dy * t],
          segTangent: [dx * inv, dy * inv],
        };
      }
    }
  }

  return { point: points[0], segTangent: [1, 0] };
}

export function sampleOrientedCurve(curve: OrientedCurve, dist: number): CurveSample {
  const base = samplePointAtArcLen(curve, dist);
  const eps = Math.min(0.25, Math.max(0.02, curve.totalLen * 0.002));
  const pPrev = samplePointAtArcLen(curve, dist - eps).point;
  const pNext = samplePointAtArcLen(curve, dist + eps).point;
  const vx = pNext[0] - pPrev[0];
  const vy = pNext[1] - pPrev[1];
  const vLen = Math.hypot(vx, vy);
  const tangent: Pt = vLen > 1e-6 ? [vx / vLen, vy / vLen] : base.segTangent;
  // Sağ-elli çerçeve: sol normal (-ty, tx) -> tangent × normal = +1 (harfler asla aynalanmaz)
  const normal: Pt = [-tangent[1], tangent[0]];
  return { point: base.point, tangent, normal };
}

function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] &&
      pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function projectPointOntoCurve(pt: Pt, poly: VectorSubpath): CurveProjection {
  const pts = poly.points;
  const n = pts.length;
  if (n < 2) {
    return {
      distToCurve: Infinity,
      rawArcLen: 0,
      closestPt: pts[0] ?? [0, 0],
      isInside: false,
      totalLen: 0,
    };
  }
  const { cumLen, totalLen } = computePolylineArcLengths(pts, poly.closed);
  const segCount = poly.closed ? n : n - 1;

  let bestDist = Infinity;
  let bestArc = 0;
  let bestPt: Pt = pts[0];
  let bestCross = 0;

  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-12
        ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq))
        : 0;
    const cx = a[0] + dx * t;
    const cy = a[1] + dy * t;
    const d = Math.hypot(pt[0] - cx, pt[1] - cy);
    if (d < bestDist) {
      bestDist = d;
      bestPt = [cx, cy];
      bestArc = cumLen[i] + Math.sqrt(lenSq) * t;
      bestCross = dx * (pt[1] - a[1]) - dy * (pt[0] - a[0]);
    }
  }

  const isInside =
    poly.closed && n >= 3 ? pointInPolygon(pt, pts) : bestCross < 0;

  return {
    distToCurve: bestDist,
    rawArcLen: bestArc,
    closestPt: bestPt,
    isInside,
    totalLen,
  };
}

export function arcLenOnOrientedCurve(closestPt: Pt, oriented: OrientedCurve): number {
  const pts = oriented.points;
  const n = pts.length;
  if (n < 2) return 0;
  const segCount = oriented.closed ? n : n - 1;
  let bestDist = Infinity;
  let bestArc = 0;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-12
        ? Math.max(0, Math.min(1, ((closestPt[0] - a[0]) * dx + (closestPt[1] - a[1]) * dy) / lenSq))
        : 0;
    const cx = a[0] + dx * t;
    const cy = a[1] + dy * t;
    const d = Math.hypot(closestPt[0] - cx, closestPt[1] - cy);
    if (d < bestDist) {
      bestDist = d;
      bestArc = oriented.cumLen[i] + Math.sqrt(lenSq) * t;
    }
  }
  return bestArc;
}

export function findNearestPathTarget(
  pt: Pt,
  shapes: CanvasShape[],
  layers: LayerConfig[],
  excludeShapeId: string,
  snapRadiusMm: number,
): PathTargetHit | null {
  const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
  let best: PathTargetHit | null = null;
  let bestDist = snapRadiusMm;

  for (const sh of shapes) {
    if (sh.id === excludeShapeId || sh.type === "image") continue;
    if (sh.type === "vector" && sh.textMeta) continue;
    if (!visibleLayers.has(sh.layerId)) continue;
    const polys = shapeToWorldPolylines(sh);
    for (const sub of polys) {
      if (sub.points.length < 2) continue;
      const proj = projectPointOntoCurve(pt, sub);
      if (proj.distToCurve <= bestDist) {
        bestDist = proj.distToCurve;
        best = {
          shape: sh,
          subpath: sub,
          distToCurve: proj.distToCurve,
          closestPt: proj.closestPt,
          isInside: proj.isInside,
        };
      }
    }
  }
  return best;
}

export function mapFlatTextToCurve(
  flatPaths: VectorSubpath[],
  curve: VectorSubpath,
  opts: {
    startOffsetMm: number;
    normalOffsetMm: number;
    flipSide: boolean;
    reverse: boolean;
  },
): {
  paths: VectorSubpath[];
  x: number;
  y: number;
  width: number;
  height: number;
  anchorWorldPt: Pt;
  anchorNormal: Pt;
  anchorTangent: Pt;
  totalLen: number;
} | null {
  if (flatPaths.length === 0 || curve.points.length < 2) return null;
  const oriented = prepareOrientedCurve(curve, opts.flipSide, opts.reverse);
  if (oriented.totalLen < 1e-4) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const worldSubs: Array<{ points: Pt[]; closed: boolean }> = [];
  for (const sub of flatPaths) {
    if (sub.points.length < 2) continue;
    const pts: Pt[] = [];
    for (const [lx, ly] of sub.points) {
      const s = opts.startOffsetMm + lx;
      const nOff = ly + opts.normalOffsetMm;
      const sample = sampleOrientedCurve(oriented, s);
      const wx = sample.point[0] + sample.normal[0] * nOff;
      const wy = sample.point[1] + sample.normal[1] * nOff;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      pts.push([wx, wy]);
    }
    worldSubs.push({ points: pts, closed: sub.closed });
  }

  if (!Number.isFinite(minX)) return null;

  const localPaths: VectorSubpath[] = worldSubs.map((sub) => ({
    closed: sub.closed,
    points: sub.points.map(([wx, wy]) => [wx - minX, wy - minY]),
  }));

  const anchor = sampleOrientedCurve(oriented, opts.startOffsetMm);
  return {
    paths: localPaths,
    x: minX,
    y: minY,
    width: Math.max(0.5, maxX - minX),
    height: Math.max(0.5, maxY - minY),
    anchorWorldPt: anchor.point,
    anchorNormal: anchor.normal,
    anchorTangent: anchor.tangent,
    totalLen: oriented.totalLen,
  };
}

export function resolveAttachedCurveSubpath(
  textShape: VectorShape,
  allShapes: CanvasShape[],
): VectorSubpath | null {
  const m = textShape.textMeta;
  if (!m) return null;
  if (m.attachedPathShapeId) {
    const target = allShapes.find(
      (sh) => sh.id === m.attachedPathShapeId && sh.type !== "image",
    );
    if (target) {
      const polys = shapeToWorldPolylines(target);
      if (polys[0] && polys[0].points.length >= 2) {
        return polys[0];
      }
    }
  }
  return m.curvePath && m.curvePath.points.length >= 2 ? m.curvePath : null;
}

export function resolveTextFlatPaths(
  shape: VectorShape,
): { paths: VectorSubpath[]; widthMm: number; heightMm: number } | null {
  const m = shape.textMeta;
  if (m?.flatPaths && m.flatPaths.length > 0) {
    return {
      paths: m.flatPaths,
      widthMm: m.flatWidthMm ?? shape.width,
      heightMm: m.flatHeightMm ?? shape.height,
    };
  }
  if (!m?.curvePath && !m?.attachedPathShapeId && shape.paths.length > 0) {
    const sx = shape.origWidth > 1e-6 ? shape.width / shape.origWidth : 1;
    const sy = shape.origHeight > 1e-6 ? shape.height / shape.origHeight : 1;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const scaled: VectorSubpath[] = [];
    for (const sub of shape.paths) {
      if (sub.points.length < 2) continue;
      const pts: Pt[] = sub.points.map(([px, py]) => {
        const nx = px * sx;
        const ny = py * sy;
        if (nx < minX) minX = nx;
        if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny;
        if (ny > maxY) maxY = ny;
        return [nx, ny];
      });
      scaled.push({ points: pts, closed: sub.closed });
    }
    if (!Number.isFinite(minX) || scaled.length === 0) return null;
    const normalized: VectorSubpath[] = scaled.map((sub) => ({
      closed: sub.closed,
      points: sub.points.map(([nx, ny]) => [nx - minX, ny - minY]),
    }));
    return {
      paths: normalized,
      widthMm: Math.max(0.5, maxX - minX),
      heightMm: Math.max(0.5, maxY - minY),
    };
  }
  return null;
}

export function attachTextShapeToTarget(
  textShape: VectorShape,
  targetShape: CanvasShape,
  opts?: {
    startOffsetMm?: number;
    normalOffsetMm?: number;
    flipSide?: boolean;
    reverse?: boolean;
  },
): Partial<VectorShape> | null {
  const m = textShape.textMeta;
  if (!m || targetShape.type === "image") return null;
  const flat = resolveTextFlatPaths(textShape);
  if (!flat || flat.paths.length === 0) return null;
  const polys = shapeToWorldPolylines(targetShape);
  const curve = polys[0];
  if (!curve || curve.points.length < 2) return null;

  const flipSide = opts?.flipSide ?? Boolean(m.pathFlipSide);
  const reverse = opts?.reverse ?? Boolean(m.pathReverse);
  const normalOffsetMm = opts?.normalOffsetMm ?? m.pathNormalOffsetMm ?? 0;

  let startOffsetMm = opts?.startOffsetMm;
  if (startOffsetMm === undefined) {
    if (m.attachedPathShapeId === targetShape.id && typeof m.pathStartOffsetMm === "number") {
      startOffsetMm = m.pathStartOffsetMm;
    } else if (curve.closed) {
      let minX = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of curve.points) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      const oriented = prepareOrientedCurve(curve, flipSide, reverse);
      const topMidPt: Pt = [(minX + maxX) * 0.5, maxY];
      const topArc = arcLenOnOrientedCurve(topMidPt, oriented);
      startOffsetMm = Math.round((topArc - flat.widthMm * 0.5) * 100) / 100;
    } else {
      startOffsetMm = 0;
    }
  }

  const mapped = mapFlatTextToCurve(flat.paths, curve, {
    startOffsetMm,
    normalOffsetMm,
    flipSide,
    reverse,
  });
  if (!mapped) return null;

  return {
    x: Math.round(mapped.x * 100) / 100,
    y: Math.round(mapped.y * 100) / 100,
    width: Math.round(mapped.width * 100) / 100,
    height: Math.round(mapped.height * 100) / 100,
    origWidth: Math.round(mapped.width * 100) / 100,
    origHeight: Math.round(mapped.height * 100) / 100,
    rotation: 0,
    paths: mapped.paths,
    textMeta: {
      ...m,
      attachedPathShapeId: targetShape.id,
      curvePath: curve,
      flatPaths: flat.paths,
      flatWidthMm: flat.widthMm,
      flatHeightMm: flat.heightMm,
      pathStartOffsetMm: startOffsetMm,
      pathNormalOffsetMm: normalOffsetMm,
      pathFlipSide: flipSide,
      pathReverse: reverse,
    },
  };
}

export function rebuildAttachedTextShape(
  textShape: VectorShape,
  allShapes: CanvasShape[],
): Partial<VectorShape> | null {
  const m = textShape.textMeta;
  if (!m) return null;
  const flat = resolveTextFlatPaths(textShape);
  if (!flat || flat.paths.length === 0) return null;
  const curve = resolveAttachedCurveSubpath(textShape, allShapes);
  if (!curve) return null;
  const mapped = mapFlatTextToCurve(flat.paths, curve, {
    startOffsetMm: m.pathStartOffsetMm ?? 0,
    normalOffsetMm: m.pathNormalOffsetMm ?? 0,
    flipSide: Boolean(m.pathFlipSide),
    reverse: Boolean(m.pathReverse),
  });
  if (!mapped) return null;
  return {
    x: mapped.x,
    y: mapped.y,
    width: mapped.width,
    height: mapped.height,
    origWidth: mapped.width,
    origHeight: mapped.height,
    rotation: 0,
    paths: mapped.paths,
    textMeta: {
      ...m,
      flatPaths: flat.paths,
      flatWidthMm: flat.widthMm,
      flatHeightMm: flat.heightMm,
      curvePath: curve,
    },
  };
}

/**
 * Alt yolları dış kontur + doğrudan iç boşluk (delik) gruplarına ayırır.
 * Örneğin 'O' harfinin dış halkası ve iç deliği tek bileşende kalırken 'I' harfi ayrı bileşen olur.
 * Açık alt yollar (örn. SHX single-line fontlar) bireysel bileşen olarak korunur.
 */
export function groupPolylinesIntoGlyphComponents(polylines: VectorSubpath[]): VectorSubpath[][] {
  const valid = polylines.filter((p) => p.points.length >= 2);
  if (valid.length <= 1) return valid.length === 1 ? [[valid[0]]] : [];

  const meta = valid.map((p) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of p.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const isClosed = Boolean(p.closed && p.points.length >= 3);
    const absArea = isClosed ? Math.abs(signedPolygonArea(p.points)) : 0;
    return { sub: p, minX, minY, maxX, maxY, isClosed, absArea };
  });

  const components: VectorSubpath[][] = [];
  const outerMap = new Map<number, VectorSubpath[]>();
  const parentOf = new Map<number, number>();
  const isOddDepth = new Set<number>();

  // İlk geçiş: her kapalı yolun kapsanma derinliğini ve en küçük kapsayıcısını bul
  for (let i = 0; i < meta.length; i++) {
    const cur = meta[i];
    if (!cur.isClosed) continue;
    const probe = cur.sub.points[0];
    let depth = 0;
    let smallestParent = -1;
    let smallestArea = Infinity;

    for (let j = 0; j < meta.length; j++) {
      if (i === j) continue;
      const cand = meta[j];
      if (!cand.isClosed || cand.absArea <= cur.absArea + 1e-6) continue;
      if (
        probe[0] < cand.minX - 1e-6 ||
        probe[0] > cand.maxX + 1e-6 ||
        probe[1] < cand.minY - 1e-6 ||
        probe[1] > cand.maxY + 1e-6
      ) {
        continue;
      }
      if (pointInPolygon(probe, cand.sub.points)) {
        depth++;
        if (cand.absArea < smallestArea) {
          smallestArea = cand.absArea;
          smallestParent = j;
        }
      }
    }

    if (depth % 2 === 1 && smallestParent >= 0) {
      isOddDepth.add(i);
      parentOf.set(i, smallestParent);
    } else {
      outerMap.set(i, [cur.sub]);
    }
  }

  // İkinci geçiş: delikleri doğrudan bağlı oldukları dış kontur bileşenine ekle
  for (const idx of isOddDepth) {
    const parentIdx = parentOf.get(idx);
    if (parentIdx !== undefined && outerMap.has(parentIdx)) {
      outerMap.get(parentIdx)!.push(meta[idx].sub);
    } else {
      outerMap.set(idx, [meta[idx].sub]);
    }
  }

  // Orijinal sırayı koruyarak bileşenleri döndür (açık yollar bireysel bileşen olarak kalır)
  for (let i = 0; i < meta.length; i++) {
    if (!meta[i].isClosed) {
      components.push([meta[i].sub]);
    } else if (outerMap.has(i)) {
      components.push(outerMap.get(i)!);
    }
  }

  return components;
}
