import type {
  BoundsMm,
  CanvasShape,
  SnapSettings,
  VectorShape,
  VectorSubpath,
} from "../types";
import { roundMm } from "./coords";

export type Pt = [number, number];

export interface SnapHit {
  x: number;
  y: number;
  kind: "grid" | "endpoint" | "center";
}

export function rotatePointCCW(px: number, py: number, cx: number, cy: number, deg: number): Pt {
  if (Math.abs(deg) < 1e-6) return [px, py];
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

export function getShapeCorners(shape: CanvasShape): Pt[] {
  if (shape.type === "line") {
    return [
      [shape.x1, shape.y1],
      [shape.x2, shape.y2],
    ];
  }
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  return [
    rotatePointCCW(shape.x, shape.y, cx, cy, shape.rotation),
    rotatePointCCW(shape.x + shape.width, shape.y, cx, cy, shape.rotation),
    rotatePointCCW(shape.x + shape.width, shape.y + shape.height, cx, cy, shape.rotation),
    rotatePointCCW(shape.x, shape.y + shape.height, cx, cy, shape.rotation),
  ];
}

export function getShapeBounds(shape: CanvasShape): BoundsMm {
  if (shape.type === "line") {
    return {
      minX: Math.min(shape.x1, shape.x2),
      minY: Math.min(shape.y1, shape.y2),
      maxX: Math.max(shape.x1, shape.x2),
      maxY: Math.max(shape.y1, shape.y2),
    };
  }
  if (shape.type === "circle" && Math.abs(shape.rotation) < 1e-3) {
    return {
      minX: shape.x,
      minY: shape.y,
      maxX: shape.x + shape.width,
      maxY: shape.y + shape.height,
    };
  }
  const pts = getShapeCorners(shape);
  let minX = pts[0][0];
  let maxX = pts[0][0];
  let minY = pts[0][1];
  let maxY = pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    minX = Math.min(minX, pts[i][0]);
    maxX = Math.max(maxX, pts[i][0]);
    minY = Math.min(minY, pts[i][1]);
    maxY = Math.max(maxY, pts[i][1]);
  }
  return { minX, minY, maxX, maxY };
}

export function getSelectionBounds(shapes: CanvasShape[]): BoundsMm | null {
  if (shapes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    const b = getShapeBounds(s);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return { minX, minY, maxX, maxY };
}

export function boundsContain(outer: BoundsMm, inner: BoundsMm): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

export function boundsIntersect(a: BoundsMm, b: BoundsMm): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

export function translateShape(shape: CanvasShape, dx: number, dy: number): CanvasShape {
  if (shape.type === "line") {
    return {
      ...shape,
      x1: roundMm(shape.x1 + dx),
      y1: roundMm(shape.y1 + dy),
      x2: roundMm(shape.x2 + dx),
      y2: roundMm(shape.y2 + dy),
    };
  }
  return {
    ...shape,
    x: roundMm(shape.x + dx),
    y: roundMm(shape.y + dy),
  };
}

/**
 * Bir şekli eski çoklu seçim sınır kutusundan (`oldBounds`) yeni sınır kutusuna (`newBounds`)
 * oransal/ölçekli olarak yeniden eşler. Dış/iç çapa noktaları, `cornerRadius`/`cornerRadii`,
 * `manualTabs` ve döndürülmüş şekil boyutları tek işlemde güncellenir.
 */
export function remapShapeBounds(
  shape: CanvasShape,
  oldBounds: BoundsMm,
  newBounds: BoundsMm,
): CanvasShape {
  const oldW = oldBounds.maxX - oldBounds.minX;
  const oldH = oldBounds.maxY - oldBounds.minY;
  const newW = newBounds.maxX - newBounds.minX;
  const newH = newBounds.maxY - newBounds.minY;
  const sx = oldW > 1e-4 ? newW / oldW : 1;
  const sy = oldH > 1e-4 ? newH / oldH : 1;

  const mapPt = (px: number, py: number): Pt => [
    oldW > 1e-4 ? newBounds.minX + (px - oldBounds.minX) * sx : px + (newBounds.minX - oldBounds.minX),
    oldH > 1e-4 ? newBounds.minY + (py - oldBounds.minY) * sy : py + (newBounds.minY - oldBounds.minY),
  ];

  const mapManualTabs = (tabs?: Pt[]): Pt[] | undefined =>
    tabs?.map(([tx, ty]) => {
      const [ntx, nty] = mapPt(tx, ty);
      return [roundMm(ntx), roundMm(nty)];
    });

  if (shape.type === "line") {
    const [nx1, ny1] = mapPt(shape.x1, shape.y1);
    const [nx2, ny2] = mapPt(shape.x2, shape.y2);
    return {
      ...shape,
      x1: roundMm(nx1),
      y1: roundMm(ny1),
      x2: roundMm(nx2),
      y2: roundMm(ny2),
      ...(shape.manualTabs ? { manualTabs: mapManualTabs(shape.manualTabs) } : {}),
    };
  }

  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const [ncx, ncy] = mapPt(cx, cy);

  let nextW: number;
  let nextH: number;
  if (Math.abs(shape.rotation) < 1e-3 || Math.abs(sx - sy) < 1e-4) {
    nextW = Math.max(0.2, shape.width * sx);
    nextH = Math.max(0.2, shape.height * sy);
  } else {
    const rad = (shape.rotation * Math.PI) / 180;
    const localSx = Math.hypot(Math.cos(rad) * sx, Math.sin(rad) * sy);
    const localSy = Math.hypot(-Math.sin(rad) * sx, Math.cos(rad) * sy);
    nextW = Math.max(0.2, shape.width * localSx);
    nextH = Math.max(0.2, shape.height * localSy);
  }

  const nextX = roundMm(ncx - nextW / 2);
  const nextY = roundMm(ncy - nextH / 2);
  const rScale = Math.min(sx, sy);

  if (shape.type === "rect") {
    return {
      ...shape,
      x: nextX,
      y: nextY,
      width: roundMm(nextW),
      height: roundMm(nextH),
      ...(shape.cornerRadius !== undefined
        ? {
            cornerRadius:
              shape.cornerRadius > 0
                ? roundMm(shape.cornerRadius * rScale)
                : shape.cornerRadius,
          }
        : {}),
      ...(shape.cornerRadii
        ? {
            cornerRadii: [
              roundMm(shape.cornerRadii[0] * rScale),
              roundMm(shape.cornerRadii[1] * rScale),
              roundMm(shape.cornerRadii[2] * rScale),
              roundMm(shape.cornerRadii[3] * rScale),
            ] as [number, number, number, number],
          }
        : {}),
      ...(shape.manualTabs ? { manualTabs: mapManualTabs(shape.manualTabs) } : {}),
    };
  }

  if (shape.type === "image") {
    return {
      ...shape,
      x: nextX,
      y: nextY,
      width: roundMm(nextW),
      height: roundMm(nextH),
    };
  }

  return {
    ...shape,
    x: nextX,
    y: nextY,
    width: roundMm(nextW),
    height: roundMm(nextH),
    ...(shape.manualTabs ? { manualTabs: mapManualTabs(shape.manualTabs) } : {}),
  };
}

/**
 * 4 köşe yarıçapını `[tl, tr, br, bl]` sırasıyla kenar çakışmasına karşı ölçekleyerek çözer.
 * Rust `resolve_rect_radii` ile birebir aynı formüldür.
 */
export function resolveRectRadii(
  width: number,
  height: number,
  cornerRadius?: number,
  cornerRadii?: [number, number, number, number],
): [number, number, number, number] {
  const base = Math.max(0, cornerRadius ?? 0);
  const raw: [number, number, number, number] = cornerRadii
    ? [
        Math.max(0, cornerRadii[0] || 0),
        Math.max(0, cornerRadii[1] || 0),
        Math.max(0, cornerRadii[2] || 0),
        Math.max(0, cornerRadii[3] || 0),
      ]
    : [base, base, base, base];

  const w = Math.max(0, width);
  const h = Math.max(0, height);
  let scale = 1;
  const pairs: Array<[number, number]> = [
    [raw[0] + raw[1], w],
    [raw[3] + raw[2], w],
    [raw[0] + raw[3], h],
    [raw[1] + raw[2], h],
  ];
  for (const [sum, limit] of pairs) {
    if (sum > limit && sum > 1e-6) {
      scale = Math.min(scale, limit / sum);
    }
  }
  if (scale < 1) {
    return [raw[0] * scale, raw[1] * scale, raw[2] * scale, raw[3] * scale];
  }
  return raw;
}

export function shapeToWorldPolylines(shape: CanvasShape): VectorSubpath[] {
  if (shape.type === "line") {
    return [
      {
        closed: false,
        points: [
          [shape.x1, shape.y1],
          [shape.x2, shape.y2],
        ],
      },
    ];
  }
  if (shape.type === "rect") {
    const { x, y, width, height, rotation } = shape;
    const [rTl, rTr, rBr, rBl] = resolveRectRadii(
      width,
      height,
      shape.cornerRadius,
      shape.cornerRadii,
    );
    if (rTl <= 1e-4 && rTr <= 1e-4 && rBr <= 1e-4 && rBl <= 1e-4) {
      return [{ closed: true, points: getShapeCorners(shape) }];
    }
    const cx = x + width / 2;
    const cy = y + height / 2;
    const segs = 8;
    // Makine koordinatı (+Y yukarı) için CCW köşe sırası: br -> tr -> tl -> bl
    const corners: Array<[number, number, number, number, Pt]> = [
      [rBr, x + width - rBr, y + rBr, -Math.PI / 2, [x + width, y]],
      [rTr, x + width - rTr, y + height - rTr, 0, [x + width, y + height]],
      [rTl, x + rTl, y + height - rTl, Math.PI / 2, [x, y + height]],
      [rBl, x + rBl, y + rBl, Math.PI, [x, y]],
    ];
    const pts: Pt[] = [];
    for (const [r, acx, acy, sa, sharp] of corners) {
      if (r <= 1e-4) {
        pts.push(rotatePointCCW(sharp[0], sharp[1], cx, cy, rotation));
      } else {
        for (let i = 0; i <= segs; i++) {
          const a = sa + (Math.PI / 2) * (i / segs);
          pts.push(rotatePointCCW(acx + r * Math.cos(a), acy + r * Math.sin(a), cx, cy, rotation));
        }
      }
    }
    return [{ closed: true, points: pts }];
  }
  if (shape.type === "circle") {
    const rx = shape.width / 2;
    const ry = shape.height / 2;
    const cx = shape.x + rx;
    const cy = shape.y + ry;
    const segs = 64;
    const pts: Pt[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (2 * Math.PI * i) / segs;
      pts.push(rotatePointCCW(cx + rx * Math.cos(a), cy + ry * Math.sin(a), cx, cy, shape.rotation));
    }
    return [{ closed: true, points: pts }];
  }
  if (shape.type === "vector") {
    const sx = shape.origWidth > 1e-6 ? shape.width / shape.origWidth : 1;
    const sy = shape.origHeight > 1e-6 ? shape.height / shape.origHeight : 1;
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    const rotHandle = (h?: Pt | null): Pt | null => {
      if (!h) return null;
      return rotatePointCCW(h[0] * sx, h[1] * sy, 0, 0, shape.rotation);
    };
    return shape.paths
      .filter((p) => p.points.length >= 2)
      .map((p) => ({
        closed: p.closed,
        ...(p.customStart ? { customStart: true } : {}),
        ...(p.bezierNodes && p.bezierNodes.length >= 2
          ? {
              bezierNodes: p.bezierNodes.map((a) => {
                const [wx, wy] = rotatePointCCW(
                  shape.x + a.x * sx,
                  shape.y + a.y * sy,
                  cx,
                  cy,
                  shape.rotation,
                );
                return {
                  x: wx,
                  y: wy,
                  inHandle: rotHandle(a.inHandle),
                  outHandle: rotHandle(a.outHandle),
                  mode: a.mode,
                };
              }),
            }
          : {}),
        points: p.points.map(([px, py]) =>
          rotatePointCCW(shape.x + px * sx, shape.y + py * sy, cx, cy, shape.rotation),
        ),
      }));
  }
  return [];
}

export function buildVectorShapeFromPolylines(
  id: string,
  layerId: string,
  polylines: VectorSubpath[],
  meta?: { groupId?: string; locked?: boolean },
): VectorShape | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const sub of polylines) {
    for (const [x, y] of sub.points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  const w = Math.max(0.5, roundMm(maxX - minX));
  const h = Math.max(0.5, roundMm(maxY - minY));
  return {
    id,
    type: "vector",
    layerId,
    x: roundMm(minX),
    y: roundMm(minY),
    width: w,
    height: h,
    rotation: 0,
    origWidth: w,
    origHeight: h,
    paths: polylines.map((sub) => ({
      closed: sub.closed,
      ...(sub.customStart ? { customStart: true } : {}),
      ...(sub.bezierNodes && sub.bezierNodes.length >= 2
        ? {
            bezierNodes: sub.bezierNodes.map((a) => ({
              x: a.x - minX,
              y: a.y - minY,
              inHandle: a.inHandle ? [a.inHandle[0], a.inHandle[1]] : null,
              outHandle: a.outHandle ? [a.outHandle[0], a.outHandle[1]] : null,
              mode: a.mode,
            })),
          }
        : {}),
      points: sub.points.map(([x, y]) => [x - minX, y - minY] as Pt),
    })),
    ...(meta?.groupId ? { groupId: meta.groupId } : {}),
    ...(meta?.locked ? { locked: meta.locked } : {}),
  };
}

export function mirrorShape(shape: CanvasShape, axis: "h" | "v", pivot: number): CanvasShape {
  if (shape.type === "line") {
    return axis === "h"
      ? { ...shape, x1: roundMm(2 * pivot - shape.x1), x2: roundMm(2 * pivot - shape.x2) }
      : { ...shape, y1: roundMm(2 * pivot - shape.y1), y2: roundMm(2 * pivot - shape.y2) };
  }
  if (shape.type === "vector") {
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    const newCx = axis === "h" ? 2 * pivot - cx : cx;
    const newCy = axis === "v" ? 2 * pivot - cy : cy;
    const paths = shape.paths.map((p) => ({
      closed: p.closed,
      ...(p.customStart ? { customStart: true } : {}),
      ...(p.bezierNodes && p.bezierNodes.length >= 2
        ? {
            bezierNodes: p.bezierNodes.map((a) => ({
              x: axis === "h" ? shape.origWidth - a.x : a.x,
              y: axis === "v" ? shape.origHeight - a.y : a.y,
              inHandle: a.inHandle
                ? (axis === "h" ? [-a.inHandle[0], a.inHandle[1]] : [a.inHandle[0], -a.inHandle[1]]) as Pt
                : null,
              outHandle: a.outHandle
                ? (axis === "h" ? [-a.outHandle[0], a.outHandle[1]] : [a.outHandle[0], -a.outHandle[1]]) as Pt
                : null,
              mode: a.mode,
            })),
          }
        : {}),
      points: p.points.map(([px, py]) =>
        (axis === "h" ? [shape.origWidth - px, py] : [px, shape.origHeight - py]) as Pt,
      ),
    }));
    return {
      ...shape,
      x: roundMm(newCx - shape.width / 2),
      y: roundMm(newCy - shape.height / 2),
      rotation: roundMm(-shape.rotation),
      paths,
    };
  }
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const newCx = axis === "h" ? 2 * pivot - cx : cx;
  const newCy = axis === "v" ? 2 * pivot - cy : cy;
  return {
    ...shape,
    x: roundMm(newCx - shape.width / 2),
    y: roundMm(newCy - shape.height / 2),
    rotation: roundMm(-shape.rotation),
  };
}

export function rotateShapeAround(
  shape: CanvasShape,
  degCCW: number,
  cx: number,
  cy: number,
): CanvasShape {
  if (shape.type === "line") {
    const p1 = rotatePointCCW(shape.x1, shape.y1, cx, cy, degCCW);
    const p2 = rotatePointCCW(shape.x2, shape.y2, cx, cy, degCCW);
    return {
      ...shape,
      x1: roundMm(p1[0]),
      y1: roundMm(p1[1]),
      x2: roundMm(p2[0]),
      y2: roundMm(p2[1]),
    };
  }
  const scx = shape.x + shape.width / 2;
  const scy = shape.y + shape.height / 2;
  const nextCenter = rotatePointCCW(scx, scy, cx, cy, degCCW);
  const nextRot = ((((shape.rotation + degCCW) % 360) + 360) % 360);
  const normRot = nextRot > 180 ? nextRot - 360 : nextRot;
  return {
    ...shape,
    x: roundMm(nextCenter[0] - shape.width / 2),
    y: roundMm(nextCenter[1] - shape.height / 2),
    rotation: roundMm(normRot),
  };
}

export function buildRegularPolygonShape(
  id: string,
  layerId: string,
  cx: number,
  cy: number,
  radiusMm: number,
  sides: number,
  star: boolean,
  innerRatio: number,
  startAngleRad: number,
): VectorShape {
  const n = Math.max(3, Math.min(32, Math.round(sides)));
  const rOuter = Math.max(0.5, radiusMm);
  const rInner = rOuter * Math.max(0.15, Math.min(0.9, innerRatio));
  const totalVerts = star ? n * 2 : n;
  const pts: Pt[] = [];
  for (let i = 0; i < totalVerts; i++) {
    const a = startAngleRad + (2 * Math.PI * i) / totalVerts;
    const r = star && i % 2 === 1 ? rInner : rOuter;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return buildVectorShapeFromPolylines(id, layerId, [{ closed: true, points: pts }])!;
}

/** Kapalı veya açık polyline köşelerini belirtilen yarıçapla teğet yay olarak yuvarlatır (Fillet). */
export function filletPolyline(pts: Pt[], closed: boolean, radiusMm: number): Pt[] {
  const n = pts.length;
  if (n < 3 || radiusMm <= 1e-4) return pts;
  const out: Pt[] = [];
  const segsPerArc = 6;

  for (let i = 0; i < n; i++) {
    const isEndpoint = !closed && (i === 0 || i === n - 1);
    if (isEndpoint) {
      out.push(pts[i]);
      continue;
    }
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const v1x = prev[0] - curr[0];
    const v1y = prev[1] - curr[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-5 || len2 < 1e-5) {
      out.push(curr);
      continue;
    }
    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const angle = Math.acos(dot);
    if (angle < 0.08 || angle > Math.PI - 0.05) {
      out.push(curr);
      continue;
    }

    const halfTan = Math.tan(angle / 2);
    const maxOffset = Math.min(len1, len2) * 0.45;
    const tangentDist = Math.min(radiusMm / halfTan, maxOffset);
    const effR = tangentDist * halfTan;

    const pStart: Pt = [curr[0] + u1x * tangentDist, curr[1] + u1y * tangentDist];
    const pEnd: Pt = [curr[0] + u2x * tangentDist, curr[1] + u2y * tangentDist];

    // Yay merkezi açıortay üzerinde
    let bx = u1x + u2x;
    let by = u1y + u2y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-6) {
      out.push(curr);
      continue;
    }
    bx /= bLen;
    by /= bLen;
    const centerDist = effR / Math.sin(angle / 2);
    const arcCx = curr[0] + bx * centerDist;
    const arcCy = curr[1] + by * centerDist;

    const a1 = Math.atan2(pStart[1] - arcCy, pStart[0] - arcCx);
    let a2 = Math.atan2(pEnd[1] - arcCy, pEnd[0] - arcCx);
    let sweep = a2 - a1;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;

    for (let s = 0; s <= segsPerArc; s++) {
      const a = a1 + sweep * (s / segsPerArc);
      out.push([arcCx + effR * Math.cos(a), arcCy + effR * Math.sin(a)]);
    }
  }
  return out;
}

/** Tek bir köşe düğümünü belirtilen yarıçapla teğet yay olarak yuvarlatır (diğer köşelere dokunmaz). */
export function filletSingleVertex(
  pts: Pt[],
  closed: boolean,
  vertexIdx: number,
  radiusMm: number,
): { points: Pt[]; arcPoints: Pt[] } | null {
  const n = pts.length;
  if (n < 3 || radiusMm <= 1e-4) return null;
  if (vertexIdx < 0 || vertexIdx >= n) return null;
  if (!closed && (vertexIdx === 0 || vertexIdx === n - 1)) return null;

  const prev = pts[(vertexIdx - 1 + n) % n];
  const curr = pts[vertexIdx];
  const next = pts[(vertexIdx + 1) % n];

  const v1x = prev[0] - curr[0];
  const v1y = prev[1] - curr[1];
  const v2x = next[0] - curr[0];
  const v2y = next[1] - curr[1];
  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 < 1e-5 || len2 < 1e-5) return null;

  const u1x = v1x / len1;
  const u1y = v1y / len1;
  const u2x = v2x / len2;
  const u2y = v2y / len2;
  const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
  const angle = Math.acos(dot);
  if (angle < 0.08 || angle > Math.PI - 0.05) return null;

  const halfTan = Math.tan(angle / 2);
  const maxOffset = Math.min(len1, len2) * 0.45;
  const tangentDist = Math.min(radiusMm / halfTan, maxOffset);
  const effR = tangentDist * halfTan;
  if (effR <= 1e-4) return null;

  const pStart: Pt = [curr[0] + u1x * tangentDist, curr[1] + u1y * tangentDist];
  const pEnd: Pt = [curr[0] + u2x * tangentDist, curr[1] + u2y * tangentDist];

  let bx = u1x + u2x;
  let by = u1y + u2y;
  const bLen = Math.hypot(bx, by);
  if (bLen < 1e-6) return null;
  bx /= bLen;
  by /= bLen;

  const centerDist = effR / Math.sin(angle / 2);
  const arcCx = curr[0] + bx * centerDist;
  const arcCy = curr[1] + by * centerDist;

  const a1 = Math.atan2(pStart[1] - arcCy, pStart[0] - arcCx);
  const a2 = Math.atan2(pEnd[1] - arcCy, pEnd[0] - arcCx);
  let sweep = a2 - a1;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;

  const segsPerArc = 8;
  const arcPoints: Pt[] = [];
  for (let s = 0; s <= segsPerArc; s++) {
    const a = a1 + sweep * (s / segsPerArc);
    arcPoints.push([arcCx + effR * Math.cos(a), arcCy + effR * Math.sin(a)]);
  }

  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    if (i === vertexIdx) {
      out.push(...arcPoints);
    } else {
      out.push(pts[i]);
    }
  }
  return { points: out, arcPoints };
}

/** Kapalı veya açık yolda bir kenar noktasına düğüm ekleyip başlangıç noktası (`index 0`) yapar. */
export function insertPointAndSetStart(
  pts: Pt[],
  closed: boolean,
  insertAfterIdx: number,
  pt: Pt,
): Pt[] {
  const n = pts.length;
  if (n < 2) return pts;
  const idx = ((insertAfterIdx % n) + n) % n;
  const nextPts = [...pts];
  nextPts.splice(idx + 1, 0, pt);
  if (!closed) {
    return nextPts;
  }
  const start = idx + 1;
  return [...nextPts.slice(start), ...nextPts.slice(0, start)];
}

export function flattenCubicBezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps = 16): Pt[] {
  const pts: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0[0] +
      3 * mt * mt * t * p1[0] +
      3 * mt * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      mt * mt * mt * p0[1] +
      3 * mt * mt * t * p1[1] +
      3 * mt * t * t * p2[1] +
      t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

export function findSnapPoint(
  mm: { x: number; y: number },
  shapes: CanvasShape[],
  snap: SnapSettings,
  toleranceMm: number,
  excludeIds?: Set<string>,
): SnapHit | null {
  if (!snap.enabled) return null;

  let best: SnapHit | null = null;
  let bestDist = toleranceMm;

  if (snap.objects) {
    for (const sh of shapes) {
      if (excludeIds?.has(sh.id)) continue;
      if (sh.type === "line") {
        const candidates: Array<[number, number, SnapHit["kind"]]> = [
          [sh.x1, sh.y1, "endpoint"],
          [sh.x2, sh.y2, "endpoint"],
          [(sh.x1 + sh.x2) / 2, (sh.y1 + sh.y2) / 2, "center"],
        ];
        for (const [cx, cy, kind] of candidates) {
          const d = Math.hypot(cx - mm.x, cy - mm.y);
          if (d < bestDist) {
            bestDist = d;
            best = { x: cx, y: cy, kind };
          }
        }
      } else {
        const cx = sh.x + sh.width / 2;
        const cy = sh.y + sh.height / 2;
        const dc = Math.hypot(cx - mm.x, cy - mm.y);
        if (dc < bestDist) {
          bestDist = dc;
          best = { x: cx, y: cy, kind: "center" };
        }
        for (const [px, py] of getShapeCorners(sh)) {
          const dp = Math.hypot(px - mm.x, py - mm.y);
          if (dp < bestDist) {
            bestDist = dp;
            best = { x: px, y: py, kind: "endpoint" };
          }
        }
      }
    }
  }

  if (!best && snap.grid && snap.gridMm > 0) {
    const gx = Math.round(mm.x / snap.gridMm) * snap.gridMm;
    const gy = Math.round(mm.y / snap.gridMm) * snap.gridMm;
    const dg = Math.hypot(gx - mm.x, gy - mm.y);
    if (dg < toleranceMm) {
      best = { x: roundMm(gx), y: roundMm(gy), kind: "grid" };
    }
  }

  return best;
}

export interface ArcSolution {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  sweepAngle: number;
  sweepDeg: number;
  points: Pt[];
}

/** Dairesel yayı sagitta toleransı (≤ maxSagittaMm) ile adaptif örnekler. */
export function sampleCircularArc(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  maxSagittaMm = 0.05,
): Pt[] {
  const absSweep = Math.abs(sweepAngle);
  if (radius <= 1e-4 || absSweep < 1e-5) return [];
  const ratio = radius > maxSagittaMm ? Math.max(-1, Math.min(1, 1 - maxSagittaMm / radius)) : 0;
  const maxStep = ratio > 0 ? 2 * Math.acos(ratio) : Math.PI / 6;
  const segs = Math.max(12, Math.min(96, Math.ceil(absSweep / Math.max(1e-3, maxStep))));
  const pts: Pt[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = startAngle + sweepAngle * (i / segs);
    pts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return pts;
}

/** 3 noktadan (p1 başlangıç, p2 bitiş, p3 yay üzerindeki ara nokta) çevrel çember yayı çözer. */
export function computeArcFrom3Points(p1: Pt, p2: Pt, p3: Pt): ArcSolution | null {
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const [x3, y3] = p3;
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-6) return null;

  const s1 = x1 * x1 + y1 * y1;
  const s2 = x2 * x2 + y2 * y2;
  const s3 = x3 * x3 + y3 * y3;
  const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / d;
  const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / d;
  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (!Number.isFinite(radius) || radius < 0.05 || radius > 50000) return null;

  const twoPi = Math.PI * 2;
  const normCcw = (from: number, to: number) => (((to - from) % twoPi) + twoPi) % twoPi;
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  const a2 = Math.atan2(y2 - cy, x2 - cx);
  const a3 = Math.atan2(y3 - cy, x3 - cx);
  const d12 = normCcw(a1, a2);
  const d13 = normCcw(a1, a3);
  const sweepAngle = d13 < d12 ? d12 : -(twoPi - d12);
  const points = sampleCircularArc(cx, cy, radius, a1, sweepAngle);
  if (points.length < 2) return null;
  points[0] = p1;
  points[points.length - 1] = p2;

  return {
    cx,
    cy,
    radius,
    startAngle: a1,
    sweepAngle,
    sweepDeg: Math.abs((sweepAngle * 180) / Math.PI),
    points,
  };
}

/** Merkez + başlangıç + bitiş doğrultusundan yay çözer (opsiyonel sabit yarıçap destekli). */
export function computeArcFromCenter(
  center: Pt,
  startPt: Pt,
  endPt: Pt,
  largeArc = false,
  fixedRadiusMm?: number | null,
): ArcSolution | null {
  const autoR = Math.hypot(startPt[0] - center[0], startPt[1] - center[1]);
  const radius =
    fixedRadiusMm && Number.isFinite(fixedRadiusMm) && fixedRadiusMm > 0.2
      ? fixedRadiusMm
      : autoR;
  if (!Number.isFinite(radius) || radius < 0.05 || radius > 50000) return null;

  const a1 = Math.atan2(startPt[1] - center[1], startPt[0] - center[0]);
  const a2 = Math.atan2(endPt[1] - center[1], endPt[0] - center[0]);
  const twoPi = Math.PI * 2;
  let sweep = ((((a2 - a1) + Math.PI * 3) % twoPi) - Math.PI);
  if (Math.abs(sweep) < 1e-3) return null;
  if (largeArc) {
    sweep = sweep > 0 ? sweep - twoPi : sweep + twoPi;
  }
  const points = sampleCircularArc(center[0], center[1], radius, a1, sweep);
  if (points.length < 2) return null;
  return {
    cx: center[0],
    cy: center[1],
    radius,
    startAngle: a1,
    sweepAngle: sweep,
    sweepDeg: Math.abs((sweep * 180) / Math.PI),
    points,
  };
}

/** Bir noktanın AB segmenti üzerindeki dik izdüşümünü (`t ∈ [0.03, 0.97]`) döndürür. */
export function projectPointOnSegment(
  pt: Pt,
  a: Pt,
  b: Pt,
): { point: Pt; t: number; dist: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq > 1e-8
      ? Math.max(0.03, Math.min(0.97, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq))
      : 0.5;
  const point: Pt = [a[0] + t * dx, a[1] + t * dy];
  return { point, t, dist: Math.hypot(pt[0] - point[0], pt[1] - point[1]) };
}

/** Polyline üzerindeki düz bir segmenti ara noktadan geçen dairesel yaya büker. */
export function bendSegmentToArc(
  pts: Pt[],
  closed: boolean,
  segIdx: number,
  throughPt: Pt,
): { points: Pt[]; arc: ArcSolution } | null {
  const n = pts.length;
  if (n < 2) return null;
  const maxSeg = closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= maxSeg) return null;
  const a = pts[segIdx];
  const b = pts[(segIdx + 1) % n];
  const arc = computeArcFrom3Points(a, b, throughPt);
  if (!arc || arc.points.length < 3) return null;
  const middle = arc.points.slice(1, -1);
  const nextPts = [...pts];
  nextPts.splice(segIdx + 1, 0, ...middle);
  return { points: nextPts, arc };
}

/** İki açık yolu seçilen uçlardan tek polyline olarak birleştirir. */
export function stitchTwoOpenPaths(
  aPts: Pt[],
  aSide: "start" | "end",
  bPts: Pt[],
  bSide: "start" | "end",
  mergePoints: boolean,
): Pt[] {
  const aOrd = aSide === "start" ? [...aPts].reverse() : [...aPts];
  const bOrd = bSide === "end" ? [...bPts].reverse() : [...bPts];
  if (aOrd.length === 0) return bOrd;
  if (bOrd.length === 0) return aOrd;
  if (mergePoints) {
    return [...aOrd.slice(0, -1), ...bOrd];
  }
  return [...aOrd, ...bOrd];
}

/** Açık bir ucu hedef noktaya bırakıldığında aynı vektör içindeki diğer uçla birleştirir veya yolu kapatır. */
export function mergeOpenPathsAtEndpoints(
  polys: VectorSubpath[],
  pathIdx: number,
  endSide: "start" | "end",
  droppedPt: Pt,
  toleranceMm: number,
): { paths: VectorSubpath[]; merged: boolean; closed: boolean } {
  const src = polys[pathIdx];
  if (!src || src.closed || src.points.length < 2) {
    return { paths: polys, merged: false, closed: false };
  }

  // 1) Kendi zıt ucu yakınsa yolu kapat
  const oppIdx = endSide === "start" ? src.points.length - 1 : 0;
  const oppPt = src.points[oppIdx];
  if (src.points.length >= 3 && Math.hypot(droppedPt[0] - oppPt[0], droppedPt[1] - oppPt[1]) <= toleranceMm) {
    const trimmed = endSide === "start" ? src.points.slice(1) : src.points.slice(0, -1);
    return {
      paths: polys.map((p, i) => (i === pathIdx ? { ...p, points: trimmed, closed: true } : p)),
      merged: true,
      closed: true,
    };
  }

  // 2) Diğer açık alt-yolların uçlarına bak
  let bestPath = -1;
  let bestSide: "start" | "end" = "start";
  let bestDist = toleranceMm;
  for (let j = 0; j < polys.length; j++) {
    if (j === pathIdx) continue;
    const cand = polys[j];
    if (cand.closed || cand.points.length < 2) continue;
    const ds = Math.hypot(droppedPt[0] - cand.points[0][0], droppedPt[1] - cand.points[0][1]);
    if (ds <= bestDist) {
      bestDist = ds;
      bestPath = j;
      bestSide = "start";
    }
    const last = cand.points[cand.points.length - 1];
    const de = Math.hypot(droppedPt[0] - last[0], droppedPt[1] - last[1]);
    if (de <= bestDist) {
      bestDist = de;
      bestPath = j;
      bestSide = "end";
    }
  }

  if (bestPath < 0) {
    return { paths: polys, merged: false, closed: false };
  }

  const stitched = stitchTwoOpenPaths(src.points, endSide, polys[bestPath].points, bestSide, true);
  let closed = false;
  let finalPts = stitched;
  if (stitched.length >= 3) {
    const first = stitched[0];
    const last = stitched[stitched.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= toleranceMm) {
      finalPts = stitched.slice(0, -1);
      closed = true;
    }
  }

  const next: VectorSubpath[] = [];
  for (let i = 0; i < polys.length; i++) {
    if (i === bestPath) continue;
    if (i === pathIdx) {
      next.push({ closed, points: finalPts });
    } else {
      next.push(polys[i]);
    }
  }
  return { paths: next, merged: true, closed };
}

/** Açık alt-yolların başlangıç-bitiş mesafesi tolerans içindeyse yolu kapatır. */
export function closeOpenPathsWithTolerance(
  polys: VectorSubpath[],
  toleranceMm: number,
): { paths: VectorSubpath[]; closedCount: number } {
  let closedCount = 0;
  const tol = Math.max(0.05, toleranceMm);
  const paths = polys.map((p) => {
    if (p.closed || p.points.length < 3) return p;
    const first = p.points[0];
    const last = p.points[p.points.length - 1];
    const d = Math.hypot(first[0] - last[0], first[1] - last[1]);
    if (d > tol) return p;
    closedCount++;
    if (d <= 0.5) {
      const mid: Pt = [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2];
      return {
        ...p,
        closed: true,
        points: [mid, ...p.points.slice(1, -1)],
      };
    }
    return { ...p, closed: true };
  });
  return { paths, closedCount };
}

/** Edit Nodes `J` kısayolu: iki seçili düğümü birleştirir veya seçili açık yolu kapatır/ekler. */
export function joinSelectedNodesOrClose(
  polys: VectorSubpath[],
  primary: { pathIdx: number; ptIdx: number },
  secondary?: { pathIdx: number; ptIdx: number } | null,
): { paths: VectorSubpath[]; message: string } | null {
  const pA = polys[primary.pathIdx];
  if (!pA || !pA.points[primary.ptIdx]) return null;

  if (secondary && (secondary.pathIdx !== primary.pathIdx || secondary.ptIdx !== primary.ptIdx)) {
    const pB = polys[secondary.pathIdx];
    if (!pB || !pB.points[secondary.ptIdx]) return null;

    // Aynı alt-yol
    if (secondary.pathIdx === primary.pathIdx) {
      const n = pA.points.length;
      const i = primary.ptIdx;
      const j = secondary.ptIdx;
      const a = pA.points[i];
      const b = pA.points[j];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);

      // Açık yolun iki ucu -> kapat
      if (!pA.closed && ((i === 0 && j === n - 1) || (j === 0 && i === n - 1))) {
        if (n < 3) return null;
        const pts =
          d <= 0.5
            ? ([[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ...pA.points.slice(1, -1)] as Pt[])
            : pA.points;
        return {
          paths: polys.map((p, idx) =>
            idx === primary.pathIdx ? { ...p, points: pts, closed: true } : p,
          ),
          message: "Açık yolun iki ucu birleştirilip kapatıldı.",
        };
      }

      // Komşu iki düğümü tek düğüme indirge
      const adjacent = Math.abs(i - j) === 1 || (pA.closed && Math.abs(i - j) === n - 1);
      if (adjacent && n > (pA.closed ? 3 : 2)) {
        const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const keep = Math.min(i, j);
        const drop = Math.max(i, j);
        const nextPts = pA.points
          .map((pt, idx) => (idx === keep ? mid : pt))
          .filter((_, idx) => idx !== drop);
        return {
          paths: polys.map((p, idx) =>
            idx === primary.pathIdx ? { ...p, points: nextPts } : p,
          ),
          message: "Seçili iki komşu düğüm birleştirildi.",
        };
      }
      return null;
    }

    // İki farklı açık alt-yolun uç düğümleri
    if (!pA.closed && !pB.closed) {
      const aEnd = primary.ptIdx === 0 ? "start" : primary.ptIdx === pA.points.length - 1 ? "end" : null;
      const bEnd = secondary.ptIdx === 0 ? "start" : secondary.ptIdx === pB.points.length - 1 ? "end" : null;
      if (aEnd && bEnd) {
        const ptA = pA.points[primary.ptIdx];
        const ptB = pB.points[secondary.ptIdx];
        const mergePts = Math.hypot(ptA[0] - ptB[0], ptA[1] - ptB[1]) <= 0.5;
        const stitched = stitchTwoOpenPaths(pA.points, aEnd, pB.points, bEnd, mergePts);
        const next: VectorSubpath[] = [];
        for (let idx = 0; idx < polys.length; idx++) {
          if (idx === secondary.pathIdx) continue;
          next.push(idx === primary.pathIdx ? { closed: false, points: stitched } : polys[idx]);
        }
        return { paths: next, message: "İki açık yolun seçili uçları birleştirildi." };
      }
    }
    return null;
  }

  // Tek düğüm seçiliyken
  if (!pA.closed) {
    const isStart = primary.ptIdx === 0;
    const isEnd = primary.ptIdx === pA.points.length - 1;
    if (isStart || isEnd) {
      const endSide = isStart ? "start" : "end";
      const droppedPt = pA.points[primary.ptIdx];
      const merged = mergeOpenPathsAtEndpoints(polys, primary.pathIdx, endSide, droppedPt, 2.0);
      if (merged.merged) {
        return {
          paths: merged.paths,
          message: merged.closed
            ? "Açık uç birleştirildi ve yol kapatıldı."
            : "Yakındaki açık uçla birleştirildi.",
        };
      }
    }
    if (pA.points.length >= 3) {
      const first = pA.points[0];
      const last = pA.points[pA.points.length - 1];
      const d = Math.hypot(first[0] - last[0], first[1] - last[1]);
      const pts =
        d <= 0.5
          ? ([[(first[0] + last[0]) / 2, (first[1] + last[1]) / 2], ...pA.points.slice(1, -1)] as Pt[])
          : pA.points;
      return {
        paths: polys.map((p, idx) =>
          idx === primary.pathIdx ? { ...p, points: pts, closed: true } : p,
        ),
        message: "Açık yol kapatıldı.",
      };
    }
    return null;
  }

  // Kapalı yolda çok yakın komşu düğüm varsa kaynaştır
  const n = pA.points.length;
  if (n > 3) {
    const cur = pA.points[primary.ptIdx];
    const prevIdx = (primary.ptIdx - 1 + n) % n;
    const nextIdx = (primary.ptIdx + 1) % n;
    const dPrev = Math.hypot(cur[0] - pA.points[prevIdx][0], cur[1] - pA.points[prevIdx][1]);
    const dNext = Math.hypot(cur[0] - pA.points[nextIdx][0], cur[1] - pA.points[nextIdx][1]);
    const targetIdx = dPrev <= dNext ? prevIdx : nextIdx;
    if (Math.min(dPrev, dNext) <= 1.0) {
      const targetPt = pA.points[targetIdx];
      const mid: Pt = [(cur[0] + targetPt[0]) / 2, (cur[1] + targetPt[1]) / 2];
      const nextPts = pA.points
        .map((pt, idx) => (idx === targetIdx ? mid : pt))
        .filter((_, idx) => idx !== primary.ptIdx);
      return {
        paths: polys.map((p, idx) =>
          idx === primary.pathIdx ? { ...p, points: nextPts } : p,
        ),
        message: "Yakın komşu düğümle tek noktada birleştirildi.",
      };
    }
  }
  return null;
}

export interface BooleanOperands {
  subject: VectorSubpath[];
  clip: VectorSubpath[];
  all: VectorSubpath[];
  operandCount: number;
  subjectLabel: string;
  clipLabel: string;
}

/**
 * Seçili şekilleri gerçek tıklama sırasına (`selectedShapeIds`) ve grup anahtarına
 * (`groupId ?? id`) göre A (ilk tıklanan) / B (kalanlar) olarak ayırır.
 */
export function splitSelectedForBoolean(
  shapes: CanvasShape[],
  selectedShapeIds: string[],
): BooleanOperands {
  const byId = new Map<string, CanvasShape>();
  for (const sh of shapes) {
    byId.set(sh.id, sh);
  }

  const orderedSelected: CanvasShape[] = [];
  const seenIds = new Set<string>();
  for (const id of selectedShapeIds) {
    if (seenIds.has(id)) continue;
    const sh = byId.get(id);
    if (!sh || sh.type === "image" || sh.locked) continue;
    seenIds.add(id);
    orderedSelected.push(sh);
  }

  const unitOrder: string[] = [];
  const unitShapes = new Map<string, CanvasShape[]>();
  for (const sh of orderedSelected) {
    const key = sh.groupId ?? sh.id;
    let bucket = unitShapes.get(key);
    if (!bucket) {
      bucket = [];
      unitShapes.set(key, bucket);
      unitOrder.push(key);
    }
    bucket.push(sh);
  }

  const all: VectorSubpath[] = [];
  for (const sh of orderedSelected) {
    all.push(...shapeToWorldPolylines(sh));
  }

  if (unitOrder.length < 2) {
    return {
      subject: all,
      clip: [],
      all,
      operandCount: unitOrder.length,
      subjectLabel: unitOrder.length === 1 ? (unitShapes.get(unitOrder[0])?.[0]?.groupId ? "Grup A" : "Şekil A") : "—",
      clipLabel: "—",
    };
  }

  const firstKey = unitOrder[0];
  const firstGroup = unitShapes.get(firstKey) ?? [];
  const subject: VectorSubpath[] = [];
  for (const sh of firstGroup) {
    subject.push(...shapeToWorldPolylines(sh));
  }

  const clip: VectorSubpath[] = [];
  let clipHasGroup = false;
  for (let i = 1; i < unitOrder.length; i++) {
    const grp = unitShapes.get(unitOrder[i]) ?? [];
    if (grp.some((g) => Boolean(g.groupId))) clipHasGroup = true;
    for (const sh of grp) {
      clip.push(...shapeToWorldPolylines(sh));
    }
  }

  return {
    subject,
    clip,
    all,
    operandCount: unitOrder.length,
    subjectLabel: firstGroup.length > 1 || firstGroup[0]?.groupId ? `Grup A (${firstGroup.length} parça)` : "Şekil A",
    clipLabel:
      unitOrder.length > 2
        ? `Grup B (${unitOrder.length - 1} birim)`
        : clipHasGroup
          ? "Grup B"
          : "Şekil B",
  };
}
