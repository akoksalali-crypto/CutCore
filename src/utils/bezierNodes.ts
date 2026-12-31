import type { BezierAnchor, BezierNodeMode, VectorSubpath } from "../types";
import { roundMm } from "./coords";

export type Pt2 = [number, number];

function dist(a: Pt2, b: Pt2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function norm(dx: number, dy: number): Pt2 {
  const l = Math.hypot(dx, dy);
  if (l < 1e-9) return [1, 0];
  return [dx / l, dy / l];
}

function evalCubic(p0: Pt2, p1: Pt2, p2: Pt2, p3: Pt2, t: number): Pt2 {
  const u = 1 - t;
  const b0 = u * u * u;
  const b1 = 3 * u * u * t;
  const b2 = 3 * u * t * t;
  const b3 = t * t * t;
  return [
    b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
    b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
  ];
}

function pointToLineDist(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return dist(p, a);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

function flattenCubicRec(
  p0: Pt2,
  p1: Pt2,
  p2: Pt2,
  p3: Pt2,
  tol: number,
  depth: number,
  out: Pt2[],
): void {
  const d1 = pointToLineDist(p1, p0, p3);
  const d2 = pointToLineDist(p2, p0, p3);
  if (depth >= 9 || Math.max(d1, d2) <= tol) {
    out.push(p3);
    return;
  }
  const p01: Pt2 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  const p12: Pt2 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  const p23: Pt2 = [(p2[0] + p3[0]) / 2, (p2[1] + p3[1]) / 2];
  const p012: Pt2 = [(p01[0] + p12[0]) / 2, (p01[1] + p12[1]) / 2];
  const p123: Pt2 = [(p12[0] + p23[0]) / 2, (p12[1] + p23[1]) / 2];
  const p0123: Pt2 = [(p012[0] + p123[0]) / 2, (p012[1] + p123[1]) / 2];
  flattenCubicRec(p0, p01, p012, p0123, tol, depth + 1, out);
  flattenCubicRec(p0123, p123, p23, p3, tol, depth + 1, out);
}

function hasHandle(h?: Pt2 | null): h is Pt2 {
  return Array.isArray(h) && (Math.abs(h[0]) > 1e-4 || Math.abs(h[1]) > 1e-4);
}

export function cloneAnchor(a: BezierAnchor): BezierAnchor {
  return {
    x: a.x,
    y: a.y,
    inHandle: a.inHandle ? [a.inHandle[0], a.inHandle[1]] : null,
    outHandle: a.outHandle ? [a.outHandle[0], a.outHandle[1]] : null,
    mode: a.mode,
  };
}

/** Subpath'te parametrik `bezierNodes` varsa klonlar, yoksa `points`'ten cusp düğümler üretir. */
export function ensureBezierNodes(poly: VectorSubpath): BezierAnchor[] {
  if (poly.bezierNodes && poly.bezierNodes.length >= 2) {
    return poly.bezierNodes.map(cloneAnchor);
  }
  return poly.points.map(([x, y]) => ({
    x,
    y,
    inHandle: null,
    outHandle: null,
    mode: "cusp",
  }));
}

export function segmentControlPoints(
  a: BezierAnchor,
  b: BezierAnchor,
): { isCurve: boolean; p0: Pt2; p1: Pt2; p2: Pt2; p3: Pt2 } {
  const p0: Pt2 = [a.x, a.y];
  const p3: Pt2 = [b.x, b.y];
  const outH = hasHandle(a.outHandle) ? a.outHandle : null;
  const inH = hasHandle(b.inHandle) ? b.inHandle : null;
  const isCurve = Boolean(outH || inH);
  const p1: Pt2 = outH ? [a.x + outH[0], a.y + outH[1]] : p0;
  const p2: Pt2 = inH ? [b.x + inH[0], b.y + inH[1]] : p3;
  return { isCurve, p0, p1, p2, p3 };
}

/** Parametrik Bézier düğümlerini CAM/Konva uyumlu deterministik çokgene düzleştirir. */
export function flattenBezierNodes(
  nodes: BezierAnchor[],
  closed: boolean,
  tolMm = 0.04,
): Pt2[] {
  const n = nodes.length;
  if (n < 2) return nodes.map((a) => [a.x, a.y]);
  const out: Pt2[] = [[nodes[0].x, nodes[0].y]];
  const segCount = closed ? n : n - 1;
  const safeTol = Math.max(0.02, tolMm);
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % n];
    const seg = segmentControlPoints(a, b);
    if (!seg.isCurve) {
      out.push(seg.p3);
    } else {
      flattenCubicRec(seg.p0, seg.p1, seg.p2, seg.p3, safeTol, 0, out);
    }
  }
  if (closed && out.length >= 2) {
    if (dist(out[0], out[out.length - 1]) < 1e-4) {
      out.pop();
    }
  }
  return out;
}

export function rebuildSubpathFromBezier(
  nodes: BezierAnchor[],
  closed: boolean,
  customStart?: boolean,
  tolMm = 0.04,
): VectorSubpath {
  const cleanNodes = nodes.map(cloneAnchor);
  const points = flattenBezierNodes(cleanNodes, closed, tolMm);
  return {
    points,
    closed,
    ...(customStart ? { customStart: true } : {}),
    bezierNodes: cleanNodes,
  };
}

/** Gerçek kübik Bézier (M / L / C / Z) SVG yol verisi (üstten aşağı +Y SVG koordinatında). */
export function bezierNodesToSvgD(
  nodes: BezierAnchor[],
  closed: boolean,
  workHeightMm: number,
): string {
  const n = nodes.length;
  if (n < 2) return "";
  const fy = (y: number) => (workHeightMm - y).toFixed(3);
  const parts: string[] = [`M ${nodes[0].x.toFixed(3)} ${fy(nodes[0].y)}`];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % n];
    const seg = segmentControlPoints(a, b);
    if (!seg.isCurve) {
      parts.push(`L ${seg.p3[0].toFixed(3)} ${fy(seg.p3[1])}`);
    } else {
      parts.push(
        `C ${seg.p1[0].toFixed(3)} ${fy(seg.p1[1])} ${seg.p2[0].toFixed(3)} ${fy(seg.p2[1])} ${seg.p3[0].toFixed(3)} ${fy(seg.p3[1])}`,
      );
    }
  }
  if (closed) parts.push("Z");
  return parts.join(" ");
}

function getNeighborIndices(n: number, closed: boolean, idx: number): [number | null, number | null] {
  const prev = idx > 0 ? idx - 1 : closed ? n - 1 : null;
  const next = idx < n - 1 ? idx + 1 : closed ? 0 : null;
  return [prev, next];
}

export function setNodeMode(
  nodes: BezierAnchor[],
  closed: boolean,
  idx: number,
  mode: BezierNodeMode,
): BezierAnchor[] {
  const n = nodes.length;
  if (idx < 0 || idx >= n) return nodes;
  const next = nodes.map(cloneAnchor);
  const a = next[idx];
  a.mode = mode;
  if (mode === "cusp") return next;

  const [prevIdx, nextIdx] = getNeighborIndices(n, closed, idx);
  const prevAnchor = prevIdx !== null ? next[prevIdx] : null;
  const nextAnchor = nextIdx !== null ? next[nextIdx] : null;

  // Teğet yönü: mevcut kolların ortalaması veya komşu birim vektörlerin açı ortayı (asimetrik kenarlarda kanca oluşmasını önler)
  let dirX = 1;
  let dirY = 0;
  let lenIn = a.inHandle ? Math.hypot(a.inHandle[0], a.inHandle[1]) : 0;
  let lenOut = a.outHandle ? Math.hypot(a.outHandle[0], a.outHandle[1]) : 0;

  const uIn: Pt2 | null = prevAnchor ? norm(a.x - prevAnchor.x, a.y - prevAnchor.y) : null;
  const uOut: Pt2 | null = nextAnchor ? norm(nextAnchor.x - a.x, nextAnchor.y - a.y) : null;

  if (lenIn > 1e-4 && lenOut > 1e-4 && a.inHandle && a.outHandle) {
    const [ix, iy] = norm(a.inHandle[0], a.inHandle[1]);
    const [ox, oy] = norm(a.outHandle[0], a.outHandle[1]);
    const bx = ox - ix;
    const by = oy - iy;
    if (Math.hypot(bx, by) > 1e-4) {
      [dirX, dirY] = norm(bx, by);
    } else if (uIn && uOut) {
      const sx = uIn[0] + uOut[0];
      const sy = uIn[1] + uOut[1];
      [dirX, dirY] = Math.hypot(sx, sy) > 1e-4 ? norm(sx, sy) : [-uIn[1], uIn[0]];
    }
  } else if (lenOut > 1e-4 && a.outHandle) {
    [dirX, dirY] = norm(a.outHandle[0], a.outHandle[1]);
  } else if (lenIn > 1e-4 && a.inHandle) {
    [dirX, dirY] = norm(-a.inHandle[0], -a.inHandle[1]);
  } else if (uIn && uOut) {
    const sx = uIn[0] + uOut[0];
    const sy = uIn[1] + uOut[1];
    [dirX, dirY] = Math.hypot(sx, sy) > 1e-4 ? norm(sx, sy) : [-uIn[1], uIn[0]];
  } else if (uOut) {
    [dirX, dirY] = uOut;
  } else if (uIn) {
    [dirX, dirY] = uIn;
  }

  const dPrev = prevAnchor ? dist([prevAnchor.x, prevAnchor.y], [a.x, a.y]) : 0;
  const dNext = nextAnchor ? dist([nextAnchor.x, nextAnchor.y], [a.x, a.y]) : 0;
  const refSpan = prevAnchor && nextAnchor ? Math.min(dPrev, dNext) : Math.max(dPrev, dNext);

  if (lenIn < 1e-4 && prevAnchor) {
    lenIn = Math.max(1.0, Math.min(dPrev * 0.35, refSpan * 0.65));
  }
  if (lenOut < 1e-4 && nextAnchor) {
    lenOut = Math.max(1.0, Math.min(dNext * 0.35, refSpan * 0.65));
  }

  if (mode === "symmetric") {
    const avg =
      prevAnchor && nextAnchor
        ? (lenIn + lenOut) / 2
        : prevAnchor
          ? lenIn
          : nextAnchor
            ? lenOut
            : Math.max(lenIn, lenOut, 1);
    lenIn = avg;
    lenOut = avg;
  }

  a.inHandle = prevAnchor ? [-dirX * lenIn, -dirY * lenIn] : null;
  a.outHandle = nextAnchor ? [dirX * lenOut, dirY * lenOut] : null;

  // Daha önce düz olan komşu kenarlarda eğrinin pürüzsüz başlaması için karşı uçlara da yumuşak kol ata
  if (prevAnchor && !hasHandle(prevAnchor.outHandle)) {
    prevAnchor.outHandle = [(a.x - prevAnchor.x) * 0.28, (a.y - prevAnchor.y) * 0.28];
  }
  if (nextAnchor && !hasHandle(nextAnchor.inHandle)) {
    nextAnchor.inHandle = [(a.x - nextAnchor.x) * 0.28, (a.y - nextAnchor.y) * 0.28];
  }
  return next;
}

export function resetNodeHandles(nodes: BezierAnchor[], idx: number): BezierAnchor[] {
  if (idx < 0 || idx >= nodes.length) return nodes;
  return nodes.map((a, i) =>
    i === idx ? { x: a.x, y: a.y, inHandle: null, outHandle: null, mode: "cusp" } : cloneAnchor(a),
  );
}

/**
 * Bir düğümün gelen (`in`) veya giden (`out`) Bézier kontrol kolunu taşır.
 * `breakCusp = true` (ör. Alt+Sürükle) düğümü anlık `cusp` moduna geçirerek kolu bağımsız kırar.
 */
export function moveNodeHandle(
  nodes: BezierAnchor[],
  idx: number,
  side: "in" | "out",
  newRel: Pt2,
  breakCusp = false,
): BezierAnchor[] {
  if (idx < 0 || idx >= nodes.length) return nodes;
  const next = nodes.map(cloneAnchor);
  const a = next[idx];
  const rel: Pt2 = [newRel[0], newRel[1]];
  if (side === "in") a.inHandle = rel;
  else a.outHandle = rel;

  if (breakCusp) {
    a.mode = "cusp";
    return next;
  }

  const len = Math.hypot(rel[0], rel[1]);
  if (a.mode === "smooth" && len > 1e-4) {
    const [ux, uy] = [rel[0] / len, rel[1] / len];
    if (side === "in" && a.outHandle) {
      const oppLen = Math.hypot(a.outHandle[0], a.outHandle[1]);
      if (oppLen > 1e-4) a.outHandle = [-ux * oppLen, -uy * oppLen];
    } else if (side === "out" && a.inHandle) {
      const oppLen = Math.hypot(a.inHandle[0], a.inHandle[1]);
      if (oppLen > 1e-4) a.inHandle = [-ux * oppLen, -uy * oppLen];
    }
  } else if (a.mode === "symmetric") {
    if (side === "in") {
      a.outHandle = [-rel[0], -rel[1]];
    } else {
      a.inHandle = [-rel[0], -rel[1]];
    }
  }
  return next;
}

export function convertSegmentToCurve(
  nodes: BezierAnchor[],
  closed: boolean,
  segIdx: number,
): BezierAnchor[] {
  const n = nodes.length;
  const segCount = closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= segCount) return nodes;
  const next = nodes.map(cloneAnchor);
  const a = next[segIdx];
  const b = next[(segIdx + 1) % n];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (!hasHandle(a.outHandle)) {
    a.outHandle = [dx / 3, dy / 3];
  }
  if (!hasHandle(b.inHandle)) {
    b.inHandle = [-dx / 3, -dy / 3];
  }
  return next;
}

export function convertSegmentToLine(
  nodes: BezierAnchor[],
  closed: boolean,
  segIdx: number,
): BezierAnchor[] {
  const n = nodes.length;
  const segCount = closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= segCount) return nodes;
  const next = nodes.map(cloneAnchor);
  const a = next[segIdx];
  const b = next[(segIdx + 1) % n];
  a.outHandle = null;
  b.inHandle = null;
  if (a.mode !== "cusp") a.mode = "cusp";
  if (b.mode !== "cusp") b.mode = "cusp";
  return next;
}

/** De Casteljau ile eğri veya düz segmenti `t` parametresinde hassas ikiye böler. */
export function insertNodeOnBezierSegment(
  nodes: BezierAnchor[],
  closed: boolean,
  segIdx: number,
  t = 0.5,
): { nodes: BezierAnchor[]; insertedIdx: number } {
  const n = nodes.length;
  const segCount = closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= segCount) {
    return { nodes: nodes.map(cloneAnchor), insertedIdx: 0 };
  }
  const safeT = Math.min(0.99, Math.max(0.01, t));
  const next = nodes.map(cloneAnchor);
  const bIdx = (segIdx + 1) % n;
  const a = next[segIdx];
  const b = next[bIdx];
  const seg = segmentControlPoints(a, b);

  let inserted: BezierAnchor;
  if (!seg.isCurve) {
    inserted = {
      x: a.x + (b.x - a.x) * safeT,
      y: a.y + (b.y - a.y) * safeT,
      inHandle: null,
      outHandle: null,
      mode: "cusp",
    };
  } else {
    const lerp = (u: Pt2, v: Pt2): Pt2 => [
      u[0] + (v[0] - u[0]) * safeT,
      u[1] + (v[1] - u[1]) * safeT,
    ];
    const p01 = lerp(seg.p0, seg.p1);
    const p12 = lerp(seg.p1, seg.p2);
    const p23 = lerp(seg.p2, seg.p3);
    const p012 = lerp(p01, p12);
    const p123 = lerp(p12, p23);
    const mid = lerp(p012, p123);

    a.outHandle = [p01[0] - a.x, p01[1] - a.y];
    b.inHandle = [p23[0] - b.x, p23[1] - b.y];
    inserted = {
      x: mid[0],
      y: mid[1],
      inHandle: [p012[0] - mid[0], p012[1] - mid[1]],
      outHandle: [p123[0] - mid[0], p123[1] - mid[1]],
      mode: "smooth",
    };
  }

  const insertedIdx = segIdx + 1;
  next.splice(insertedIdx, 0, inserted);
  return { nodes: next, insertedIdx };
}

export function findClosestTOnBezierSubpath(
  nodes: BezierAnchor[],
  closed: boolean,
  clickPt: Pt2,
): { segIdx: number; t: number; point: Pt2; dist: number } {
  const n = nodes.length;
  const segCount = closed ? n : n - 1;
  let bestSeg = 0;
  let bestT = 0.5;
  let bestPt: Pt2 = n > 0 ? [nodes[0].x, nodes[0].y] : [0, 0];
  let bestDist = Infinity;

  for (let si = 0; si < segCount; si++) {
    const seg = segmentControlPoints(nodes[si], nodes[(si + 1) % n]);
    if (!seg.isCurve) {
      const dx = seg.p3[0] - seg.p0[0];
      const dy = seg.p3[1] - seg.p0[1];
      const len2 = dx * dx + dy * dy;
      const t =
        len2 > 1e-9
          ? Math.max(
              0,
              Math.min(1, ((clickPt[0] - seg.p0[0]) * dx + (clickPt[1] - seg.p0[1]) * dy) / len2),
            )
          : 0;
      const pt: Pt2 = [seg.p0[0] + dx * t, seg.p0[1] + dy * t];
      const d = dist(clickPt, pt);
      if (d < bestDist) {
        bestDist = d;
        bestSeg = si;
        bestT = t;
        bestPt = pt;
      }
    } else {
      const samples = 24;
      let localBestT = 0.5;
      let localBestD = Infinity;
      let localBestPt = seg.p0;
      for (let k = 0; k <= samples; k++) {
        const t = k / samples;
        const pt = evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, t);
        const d = dist(clickPt, pt);
        if (d < localBestD) {
          localBestD = d;
          localBestT = t;
          localBestPt = pt;
        }
      }
      // İnce yerel arama
      let step = 0.5 / samples;
      for (let ref = 0; ref < 4; ref++) {
        for (const cand of [
          Math.max(0, localBestT - step),
          Math.min(1, localBestT + step),
        ]) {
          const pt = evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, cand);
          const d = dist(clickPt, pt);
          if (d < localBestD) {
            localBestD = d;
            localBestT = cand;
            localBestPt = pt;
          }
        }
        step *= 0.5;
      }
      if (localBestD < bestDist) {
        bestDist = localBestD;
        bestSeg = si;
        bestT = localBestT;
        bestPt = localBestPt;
      }
    }
  }

  return { segIdx: bestSeg, t: bestT, point: bestPt, dist: bestDist };
}

/**
 * Bir düğüm köşesine sabit yarıçaplı dairesel Fillet (kübik kappa yaklaşımı) veya düz Pah (Chamfer) uygular.
 */
export function filletOrChamferNode(
  nodes: BezierAnchor[],
  closed: boolean,
  idx: number,
  radiusMm: number,
  kind: "fillet" | "chamfer",
): BezierAnchor[] | null {
  const n = nodes.length;
  if (n < 3) return null;
  if (!closed && (idx <= 0 || idx >= n - 1)) return null;
  const r = Math.max(0.05, radiusMm);
  const prevIdx = (idx - 1 + n) % n;
  const nextIdx = (idx + 1) % n;
  const prev = nodes[prevIdx];
  const curr = nodes[idx];
  const nextA = nodes[nextIdx];

  const l1 = dist([prev.x, prev.y], [curr.x, curr.y]);
  const l2 = dist([curr.x, curr.y], [nextA.x, nextA.y]);
  if (l1 < 0.1 || l2 < 0.1) return null;

  const u1 = norm(prev.x - curr.x, prev.y - curr.y);
  const u2 = norm(nextA.x - curr.x, nextA.y - curr.y);
  const cosTheta = Math.max(-0.9999, Math.min(0.9999, u1[0] * u2[0] + u1[1] * u2[1]));
  const theta = Math.acos(cosTheta);
  if (theta > Math.PI - 0.03 || theta < 0.05) return null;

  const halfTheta = theta / 2;
  const tangentDist =
    kind === "chamfer" ? Math.min(r, l1 * 0.48, l2 * 0.48) : r / Math.tan(halfTheta);
  const trim = Math.min(tangentDist, l1 * 0.48, l2 * 0.48);
  if (trim < 0.05) return null;

  const pA: Pt2 = [curr.x + u1[0] * trim, curr.y + u1[1] * trim];
  const pB: Pt2 = [curr.x + u2[0] * trim, curr.y + u2[1] * trim];

  let nodeA: BezierAnchor;
  let nodeB: BezierAnchor;

  if (kind === "chamfer") {
    nodeA = { x: pA[0], y: pA[1], inHandle: null, outHandle: null, mode: "cusp" };
    nodeB = { x: pB[0], y: pB[1], inHandle: null, outHandle: null, mode: "cusp" };
  } else {
    const effR = trim * Math.tan(halfTheta);
    const sweep = Math.PI - theta;
    const kappa = (4 / 3) * Math.tan(sweep / 4) * effR;
    nodeA = {
      x: pA[0],
      y: pA[1],
      inHandle: null,
      outHandle: [-u1[0] * kappa, -u1[1] * kappa],
      mode: "smooth",
    };
    nodeB = {
      x: pB[0],
      y: pB[1],
      inHandle: [-u2[0] * kappa, -u2[1] * kappa],
      outHandle: null,
      mode: "smooth",
    };
  }

  const out = nodes.map(cloneAnchor);
  out[prevIdx].outHandle = null;
  out[nextIdx].inHandle = null;
  out.splice(idx, 1, nodeA, nodeB);
  return out;
}

export function deleteSegmentFromSubpath(poly: VectorSubpath, segIdx: number): VectorSubpath[] {
  const nodes = ensureBezierNodes(poly);
  const n = nodes.length;
  const segCount = poly.closed ? n : n - 1;
  if (segIdx < 0 || segIdx >= segCount || n < 2) return [poly];

  if (poly.closed) {
    // Kapalı yolu kesilen segmentin bitiminden başlatarak açık yola çevir
    const nextStart = (segIdx + 1) % n;
    const rot = [...nodes.slice(nextStart), ...nodes.slice(0, nextStart)];
    rot[0].inHandle = null;
    rot[rot.length - 1].outHandle = null;
    return [rebuildSubpathFromBezier(rot, false, poly.customStart)];
  }

  const left = nodes.slice(0, segIdx + 1);
  const right = nodes.slice(segIdx + 1);
  const out: VectorSubpath[] = [];
  if (left.length >= 2) {
    left[left.length - 1].outHandle = null;
    out.push(rebuildSubpathFromBezier(left, false, poly.customStart));
  }
  if (right.length >= 2) {
    right[0].inHandle = null;
    out.push(rebuildSubpathFromBezier(right, false));
  }
  return out;
}

export function deleteNodesFromSubpath(
  poly: VectorSubpath,
  indices: Set<number>,
): VectorSubpath | null {
  const nodes = ensureBezierNodes(poly);
  const remaining = nodes.filter((_, i) => !indices.has(i));
  const minCount = poly.closed ? 3 : 2;
  if (remaining.length < minCount) return null;
  if (!poly.closed) {
    remaining[0].inHandle = null;
    remaining[remaining.length - 1].outHandle = null;
  }
  return rebuildSubpathFromBezier(remaining, poly.closed, poly.customStart);
}

export function breakSubpathAtNode(poly: VectorSubpath, idx: number): VectorSubpath[] {
  const nodes = ensureBezierNodes(poly);
  const n = nodes.length;
  if (idx < 0 || idx >= n) return [poly];

  if (poly.closed) {
    const startCopy = cloneAnchor(nodes[idx]);
    const endCopy = cloneAnchor(nodes[idx]);
    startCopy.inHandle = null;
    endCopy.outHandle = null;
    const rot = [startCopy, ...nodes.slice(idx + 1), ...nodes.slice(0, idx), endCopy];
    return [rebuildSubpathFromBezier(rot, false, poly.customStart)];
  }

  if (idx <= 0 || idx >= n - 1) return [poly];
  const left = nodes.slice(0, idx + 1).map(cloneAnchor);
  const right = nodes.slice(idx).map(cloneAnchor);
  left[left.length - 1].outHandle = null;
  right[0].inHandle = null;
  return [
    rebuildSubpathFromBezier(left, false, poly.customStart),
    rebuildSubpathFromBezier(right, false),
  ];
}

export function reverseSubpath(poly: VectorSubpath): VectorSubpath {
  if (poly.bezierNodes && poly.bezierNodes.length >= 2) {
    const revNodes: BezierAnchor[] = [...poly.bezierNodes].reverse().map((a) => ({
      x: a.x,
      y: a.y,
      inHandle: a.outHandle ? [a.outHandle[0], a.outHandle[1]] : null,
      outHandle: a.inHandle ? [a.inHandle[0], a.inHandle[1]] : null,
      mode: a.mode,
    }));
    return rebuildSubpathFromBezier(revNodes, poly.closed, poly.customStart);
  }
  return {
    ...poly,
    points: [...poly.points].reverse(),
  };
}

export function setStartNodeOnSubpath(poly: VectorSubpath, idx: number): VectorSubpath {
  if (!poly.closed) return { ...poly, customStart: true };
  if (poly.bezierNodes && poly.bezierNodes.length >= 3) {
    const n = poly.bezierNodes.length;
    const k = ((idx % n) + n) % n;
    const rot = [...poly.bezierNodes.slice(k), ...poly.bezierNodes.slice(0, k)].map(cloneAnchor);
    return rebuildSubpathFromBezier(rot, true, true);
  }
  const n = poly.points.length;
  const k = ((idx % n) + n) % n;
  return {
    ...poly,
    customStart: true,
    points: [...poly.points.slice(k), ...poly.points.slice(0, k)],
  };
}

export function alignSelectedNodes(
  polys: VectorSubpath[],
  targets: Array<{ pathIdx: number; ptIdx: number }>,
  axis: "x" | "y",
): VectorSubpath[] {
  if (targets.length < 2) return polys;
  const byPath = new Map<number, Set<number>>();
  const vals: number[] = [];
  for (const t of targets) {
    const p = polys[t.pathIdx];
    if (!p) continue;
    const nodes = ensureBezierNodes(p);
    const a = nodes[t.ptIdx];
    if (!a) continue;
    vals.push(axis === "x" ? a.x : a.y);
    let set = byPath.get(t.pathIdx);
    if (!set) {
      set = new Set();
      byPath.set(t.pathIdx, set);
    }
    set.add(t.ptIdx);
  }
  if (vals.length < 2) return polys;
  const avg = roundMm(vals.reduce((s, v) => s + v, 0) / vals.length);

  return polys.map((poly, pi) => {
    const set = byPath.get(pi);
    if (!set) return poly;
    const nodes = ensureBezierNodes(poly).map((a, idx) =>
      set.has(idx)
        ? {
            ...a,
            x: axis === "x" ? avg : a.x,
            y: axis === "y" ? avg : a.y,
          }
        : a,
    );
    return rebuildSubpathFromBezier(nodes, poly.closed, poly.customStart);
  });
}
