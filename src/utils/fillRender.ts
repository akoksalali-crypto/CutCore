import type Konva from "konva";
import type { CanvasShape } from "../types";
import { resolveRectRadii } from "./cadGeometry";
import { PX_PER_MM, machineDegToKonvaDeg, mmToCanvasX, mmToCanvasY } from "./coords";

export interface CanvasBoundsPx {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/**
 * [topLeft, topRight, bottomRight, bottomLeft] köşe radiuslu dikdörtgeni Path2D üzerine ekler.
 * Tüm WebView2 sürümlerinde deterministik çalışması için `roundRect` yerine `arcTo` kullanılır.
 */
export function appendRoundedRectPath(
  path: Path2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radii: [number, number, number, number],
): void {
  const maxR = Math.min(w, h) / 2;
  const tl = Math.max(0, Math.min(maxR, radii[0]));
  const tr = Math.max(0, Math.min(maxR, radii[1]));
  const br = Math.max(0, Math.min(maxR, radii[2]));
  const bl = Math.max(0, Math.min(maxR, radii[3]));

  if (tl < 1e-4 && tr < 1e-4 && br < 1e-4 && bl < 1e-4) {
    path.rect(x, y, w, h);
    return;
  }

  path.moveTo(x + tl, y);
  path.lineTo(x + w - tr, y);
  if (tr > 1e-4) path.arcTo(x + w, y, x + w, y + tr, tr);
  path.lineTo(x + w, y + h - br);
  if (br > 1e-4) path.arcTo(x + w, y + h, x + w - br, y + h, br);
  path.lineTo(x + bl, y + h);
  if (bl > 1e-4) path.arcTo(x, y + h, x, y + h - bl, bl);
  path.lineTo(x, y + tl);
  if (tl > 1e-4) path.arcTo(x, y, x + tl, y, tl);
  path.closePath();
}

/**
 * Şeklin kendi merkez-orijin yerel piksel uzayında (Konva transformlarıyla birebir eşleşen)
 * kapalı dolgu Path2D geometrisini üretir. Açık yollar ve görseller `null` döner.
 */
export function buildShapeLocalFillPath(shape: CanvasShape): Path2D | null {
  if (shape.type === "rect") {
    const wPx = shape.width * PX_PER_MM;
    const hPx = shape.height * PX_PER_MM;
    if (wPx < 1e-4 || hPx < 1e-4) return null;
    const [rTl, rTr, rBr, rBl] = resolveRectRadii(
      shape.width,
      shape.height,
      shape.cornerRadius,
      shape.cornerRadii,
    );
    const path = new Path2D();
    appendRoundedRectPath(path, -wPx / 2, -hPx / 2, wPx, hPx, [
      rTl * PX_PER_MM,
      rTr * PX_PER_MM,
      rBr * PX_PER_MM,
      rBl * PX_PER_MM,
    ]);
    return path;
  }

  if (shape.type === "circle") {
    const rx = (shape.width * PX_PER_MM) / 2;
    const ry = (shape.height * PX_PER_MM) / 2;
    if (rx < 1e-4 || ry < 1e-4) return null;
    const path = new Path2D();
    path.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    return path;
  }

  if (shape.type === "vector") {
    const wPx = shape.width * PX_PER_MM;
    const hPx = shape.height * PX_PER_MM;
    const sx = shape.origWidth > 1e-6 ? shape.width / shape.origWidth : 1;
    const sy = shape.origHeight > 1e-6 ? shape.height / shape.origHeight : 1;
    const path = new Path2D();
    let hasClosed = false;

    for (const sub of shape.paths) {
      if (!sub.closed || sub.points.length < 3) continue;
      const pts = sub.points;
      path.moveTo(pts[0][0] * sx * PX_PER_MM - wPx / 2, hPx / 2 - pts[0][1] * sy * PX_PER_MM);
      for (let i = 1; i < pts.length; i++) {
        path.lineTo(pts[i][0] * sx * PX_PER_MM - wPx / 2, hPx / 2 - pts[i][1] * sy * PX_PER_MM);
      }
      path.closePath();
      hasClosed = true;
    }

    return hasClosed ? path : null;
  }

  return null;
}

export function getShapeCanvasMatrix(
  shape: CanvasShape,
  workHeightMm: number,
  liveNode?: Konva.Node | null,
): DOMMatrix {
  if (shape.type === "line" || shape.type === "image") {
    return new DOMMatrix();
  }
  if (liveNode) {
    const x = liveNode.x();
    const y = liveNode.y();
    const rot = liveNode.rotation();
    const sx = liveNode.scaleX();
    const sy = liveNode.scaleY();
    return new DOMMatrix().translateSelf(x, y).rotateSelf(rot).scaleSelf(sx, sy);
  }
  const cxPx = mmToCanvasX(shape.x + shape.width / 2);
  const cyPx = mmToCanvasY(shape.y + shape.height / 2, workHeightMm);
  const konvaRot = machineDegToKonvaDeg(shape.rotation);
  return new DOMMatrix().translateSelf(cxPx, cyPx).rotateSelf(konvaRot);
}

export function buildLayerCompositeFillPath(
  shapes: CanvasShape[],
  localPaths: Map<string, Path2D>,
  workHeightMm: number,
  liveDraggingIds: Set<string>,
  shapeRefs: Map<string, Konva.Node>,
): { path: Path2D; bounds: CanvasBoundsPx } | null {
  const composite = new Path2D();
  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const shape of shapes) {
    if (shape.type === "line" || shape.type === "image") continue;
    const localPath = localPaths.get(shape.id);
    if (!localPath) continue;

    const liveNode = liveDraggingIds.has(shape.id) ? (shapeRefs.get(shape.id) ?? null) : null;
    const matrix = getShapeCanvasMatrix(shape, workHeightMm, liveNode);
    composite.addPath(localPath, matrix);
    count += 1;

    // Döndürme ve canlı ölçekleme için muhafazakâr sınır kutusu
    const sx = liveNode ? Math.abs(liveNode.scaleX()) : 1;
    const sy = liveNode ? Math.abs(liveNode.scaleY()) : 1;
    const wPx = shape.width * PX_PER_MM * sx;
    const hPx = shape.height * PX_PER_MM * sy;
    const cx = liveNode ? liveNode.x() : mmToCanvasX(shape.x + shape.width / 2);
    const cy = liveNode ? liveNode.y() : mmToCanvasY(shape.y + shape.height / 2, workHeightMm);
    const halfDiag = Math.hypot(wPx, hPx) / 2;

    if (cx - halfDiag < minX) minX = cx - halfDiag;
    if (cy - halfDiag < minY) minY = cy - halfDiag;
    if (cx + halfDiag > maxX) maxX = cx + halfDiag;
    if (cy + halfDiag > maxY) maxY = cy + halfDiag;
  }

  if (count === 0 || !Number.isFinite(minX)) return null;
  return {
    path: composite,
    bounds: {
      minX,
      minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    },
  };
}

const HATCH_CACHE_MAX = 64;
const hatchTileCache = new Map<string, HTMLCanvasElement>();

/**
 * Yönlü tarama (Fill) ve çapraz tarama (Cross-Hatch) önizlemesi için önbellekli 16×16 karo canvas üretir.
 */
export function getHatchTileCanvas(colorRgba: string, crossHatch: boolean): HTMLCanvasElement {
  const key = `${colorRgba}|${crossHatch ? "x" : "h"}`;
  const existing = hatchTileCache.get(key);
  if (existing) {
    // Basit LRU yenileme
    hatchTileCache.delete(key);
    hatchTileCache.set(key, existing);
    return existing;
  }

  const size = 16;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext("2d");
  if (ctx) {
    ctx.strokeStyle = colorRgba;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 4.5);
    ctx.lineTo(size, 4.5);
    ctx.moveTo(0, 12.5);
    ctx.lineTo(size, 12.5);
    if (crossHatch) {
      ctx.moveTo(4.5, 0);
      ctx.lineTo(4.5, size);
      ctx.moveTo(12.5, 0);
      ctx.lineTo(12.5, size);
    }
    ctx.stroke();
  }

  if (hatchTileCache.size >= HATCH_CACHE_MAX) {
    const oldestKey = hatchTileCache.keys().next().value;
    if (oldestKey !== undefined) {
      hatchTileCache.delete(oldestKey);
    }
  }
  hatchTileCache.set(key, tile);
  return tile;
}
