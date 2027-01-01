import {
  buildVectorShapeFromPolylines,
  rotatePointCCW,
  shapeToWorldPolylines,
} from "./cadGeometry";
import type {
  CanvasShape,
  ShapeSketchFill,
  SketchFillPattern,
  VectorShape,
  VectorSubpath,
} from "../types";

export type SketchFillableShape = Exclude<CanvasShape, { type: "line" } | { type: "image" }>;

export const DEFAULT_SKETCH_FILL: ShapeSketchFill = {
  pattern: "spiral",
  spacingMm: 2.5,
  angleDeg: 0,
  insetMm: 0.5,
};

export const SKETCH_FILL_PATTERNS: Array<{
  id: SketchFillPattern;
  label: string;
}> = [
  { id: "none", label: "Yok" },
  { id: "grid", label: "Izgara" },
  { id: "lines", label: "Çizgi" },
  { id: "concentric", label: "Eş Merkezli" },
  { id: "spiral", label: "Spiral" },
  { id: "stipple_grid", label: "Noktalama" },
];

export function hasActiveSketchFill(shape: CanvasShape): boolean {
  if (shape.type === "line" || shape.type === "image") return false;
  return Boolean(shape.sketchFill && shape.sketchFill.pattern !== "none");
}

/**
 * Rust `generate_sketch_fill` motoru için şeklin kendi yerel (x=0, y=0, rotation=0)
 * kapalı çokgen yollarını döndürür.
 */
export function shapeToLocalClosedPolylines(shape: SketchFillableShape): VectorSubpath[] {
  const localShape = { ...shape, x: 0, y: 0, rotation: 0 };
  return shapeToWorldPolylines(localShape).filter((p) => p.closed && p.points.length >= 3);
}

/**
 * Şeklin Konva yerel piksel uzayında (0..wPx, 0..hPx) canlı sketch dolgu yollarını çizer.
 */
export function drawShapeSketchFill(
  ctx: CanvasRenderingContext2D,
  shape: SketchFillableShape,
  wPx: number,
  hPx: number,
  pxPerMm: number,
  strokeColor: string,
  strokeWidth: number,
): void {
  const sf = shape.sketchFill;
  if (!sf || sf.pattern === "none" || !sf.localPaths || sf.localPaths.length === 0) return;
  const genW = sf.generatedWidthMm && sf.generatedWidthMm > 1e-4 ? sf.generatedWidthMm : shape.width;
  const genH = sf.generatedHeightMm && sf.generatedHeightMm > 1e-4 ? sf.generatedHeightMm : shape.height;
  const sx = genW > 1e-4 ? wPx / (genW * pxPerMm) : 1;
  const sy = genH > 1e-4 ? hPx / (genH * pxPerMm) : 1;

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const sub of sf.localPaths) {
    const pts = sub.points;
    if (pts.length < 2) continue;
    ctx.moveTo(pts[0][0] * sx * pxPerMm, hPx - pts[0][1] * sy * pxPerMm);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0] * sx * pxPerMm, hPx - pts[i][1] * sy * pxPerMm);
    }
    if (sub.closed) ctx.closePath();
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Boşaltma Efektleri (Release Effects): Canlı sketch dolgu yollarını
 * şeklin dünya konumuna ve açısına dönüştürerek bağımsız bir VectorShape olarak çıkarır.
 */
export function buildReleasedSketchVectorShape(
  shape: SketchFillableShape,
  newId: string,
  layerId: string,
): VectorShape | null {
  const sf = shape.sketchFill;
  if (!sf || sf.pattern === "none" || !sf.localPaths || sf.localPaths.length === 0) return null;
  const genW = sf.generatedWidthMm && sf.generatedWidthMm > 1e-4 ? sf.generatedWidthMm : shape.width;
  const genH = sf.generatedHeightMm && sf.generatedHeightMm > 1e-4 ? sf.generatedHeightMm : shape.height;
  const sx = genW > 1e-4 ? shape.width / genW : 1;
  const sy = genH > 1e-4 ? shape.height / genH : 1;
  const cx = shape.x + shape.width * 0.5;
  const cy = shape.y + shape.height * 0.5;

  const worldPaths: VectorSubpath[] = sf.localPaths
    .filter((p) => p.points.length >= 2)
    .map((sub) => ({
      closed: sub.closed,
      points: sub.points.map(([lx, ly]) => {
        const wx = shape.x + lx * sx;
        const wy = shape.y + ly * sy;
        return rotatePointCCW(wx, wy, cx, cy, shape.rotation);
      }),
    }));

  if (worldPaths.length === 0) return null;
  return buildVectorShapeFromPolylines(newId, layerId, worldPaths);
}

/**
 * Kesici, G-code ve Print & Cut IPC çağrılarında canlı sketch dolgusunu
 * eşlikçi VectorShape olarak açar; böylece Rust tarafı ekstra tip değişikliği olmadan
 * çizim/folyo çizgilerini doğrudan keser.
 */
export function expandShapesWithSketchFill(shapes: CanvasShape[]): CanvasShape[] {
  let hasAny = false;
  for (const sh of shapes) {
    if (
      sh.type !== "line" &&
      sh.type !== "image" &&
      sh.sketchFill &&
      sh.sketchFill.pattern !== "none" &&
      sh.sketchFill.localPaths &&
      sh.sketchFill.localPaths.length > 0
    ) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return shapes;

  const out: CanvasShape[] = [];
  for (const sh of shapes) {
    if (
      sh.type !== "line" &&
      sh.type !== "image" &&
      sh.sketchFill &&
      sh.sketchFill.pattern !== "none" &&
      sh.sketchFill.localPaths &&
      sh.sketchFill.localPaths.length > 0
    ) {
      const sf = sh.sketchFill;
      const { sketchFill: _sf, ...baseShape } = sh;
      out.push(baseShape as CanvasShape);
      const genW = sf.generatedWidthMm && sf.generatedWidthMm > 1e-4 ? sf.generatedWidthMm : sh.width;
      const genH = sf.generatedHeightMm && sf.generatedHeightMm > 1e-4 ? sf.generatedHeightMm : sh.height;
      const companion: VectorShape = {
        id: `${sh.id}__sketch`,
        type: "vector",
        layerId: sh.layerId,
        groupId: sh.groupId,
        cutPriority: sh.cutPriority,
        powerScale: sh.powerScale,
        x: sh.x,
        y: sh.y,
        width: sh.width,
        height: sh.height,
        rotation: sh.rotation,
        origWidth: genW,
        origHeight: genH,
        paths: sf.localPaths!,
      };
      out.push(companion);
    } else {
      out.push(sh);
    }
  }
  return out;
}
