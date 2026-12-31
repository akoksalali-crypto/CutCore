import type { CanvasShape, ImageCropRect, ImageShape } from "../types";

export const FULL_CROP: ImageCropRect = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
};

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function roundMmLocal(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Normalize edilmiş kırpma dikdörtgenini `[0..1]` aralığına sıkıştırır.
 * Geçersizse veya neredeyse tam görsel ise `undefined` döner.
 */
export function normalizeCropRect(crop?: ImageCropRect | null): ImageCropRect | undefined {
  if (!crop) return undefined;
  if (
    !Number.isFinite(crop.x) ||
    !Number.isFinite(crop.y) ||
    !Number.isFinite(crop.width) ||
    !Number.isFinite(crop.height)
  ) {
    return undefined;
  }
  const x = Math.max(0, Math.min(0.99, crop.x));
  const y = Math.max(0, Math.min(0.99, crop.y));
  const width = Math.max(0.01, Math.min(1 - x, crop.width));
  const height = Math.max(0.01, Math.min(1 - y, crop.height));
  if (x <= 1e-4 && y <= 1e-4 && width >= 0.9999 && height >= 0.9999) {
    return undefined;
  }
  return {
    x: round4(x),
    y: round4(y),
    width: round4(width),
    height: round4(height),
  };
}

/**
 * Kırpma değiştiğinde kalan piksellerin tuvaldeki fiziksel yerini ve mm/px ölçeğini koruyarak
 * yeni `(x, y, width, height, crop)` dönüşümünü hesaplar.
 *
 * Koordinat sistemi:
 * - LightCore dünyası: Y yukarı (`y` alt kenar, `y + height` üst kenar), CCW pozitif rotasyon.
 * - Görsel kırpma (`crop`): Y aşağı (`0` üst kenar, `1` alt kenar).
 */
export function computeCroppedWorldTransform(
  shape: {
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    crop?: ImageCropRect;
  },
  nextCropRaw?: ImageCropRect | null,
): {
  x: number;
  y: number;
  width: number;
  height: number;
  crop: ImageCropRect | undefined;
} {
  const prevCrop = normalizeCropRect(shape.crop) ?? FULL_CROP;
  const nextCropNorm = normalizeCropRect(nextCropRaw);
  const nextCrop = nextCropNorm ?? FULL_CROP;

  const fullW = shape.width / Math.max(0.01, prevCrop.width);
  const fullH = shape.height / Math.max(0.01, prevCrop.height);

  // Önceki kırpılmış şeklin merkezi (dünya mm)
  const prevCx = shape.x + shape.width * 0.5;
  const prevCy = shape.y + shape.height * 0.5;

  // Tam görselin merkezi -> önceki kırpma merkezi ofseti (yerel, Y yukarı)
  const prevCenterNormX = prevCrop.x + prevCrop.width * 0.5;
  const prevCenterNormY = prevCrop.y + prevCrop.height * 0.5;
  const nextCenterNormX = nextCrop.x + nextCrop.width * 0.5;
  const nextCenterNormY = nextCrop.y + nextCrop.height * 0.5;

  const localDx = (nextCenterNormX - prevCenterNormX) * fullW;
  const localDy = (prevCenterNormY - nextCenterNormY) * fullH; // Y-down -> Y-up

  const rad = (shape.rotation * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const worldDx = localDx * cosR - localDy * sinR;
  const worldDy = localDx * sinR + localDy * cosR;

  const nextW = Math.max(1, fullW * nextCrop.width);
  const nextH = Math.max(1, fullH * nextCrop.height);
  const nextCx = prevCx + worldDx;
  const nextCy = prevCy + worldDy;

  return {
    x: roundMmLocal(nextCx - nextW * 0.5),
    y: roundMmLocal(nextCy - nextH * 0.5),
    width: roundMmLocal(nextW),
    height: roundMmLocal(nextH),
    crop: nextCropNorm,
  };
}

/**
 * Konva `Image` bileşeni için piksel cinsinden kırpma dikdörtgeni döner.
 */
export function computeKonvaCropPixels(
  imgWidth: number,
  imgHeight: number,
  crop?: ImageCropRect | null,
): { x: number; y: number; width: number; height: number } | undefined {
  const norm = normalizeCropRect(crop);
  if (!norm || imgWidth <= 0 || imgHeight <= 0) return undefined;
  const x = Math.max(0, Math.min(imgWidth - 1, Math.round(norm.x * imgWidth)));
  const y = Math.max(0, Math.min(imgHeight - 1, Math.round(norm.y * imgHeight)));
  const width = Math.max(1, Math.min(imgWidth - x, Math.round(norm.width * imgWidth)));
  const height = Math.max(1, Math.min(imgHeight - y, Math.round(norm.height * imgHeight)));
  return { x, y, width, height };
}

/**
 * Lazer modunda "orijinal görsel" göz düğmesinin etki edeceği hedef görselleri belirler:
 * seçili (Gerber olmayan) görsel varsa yalnızca onları, yoksa tuvaldeki tüm görselleri döner.
 */
export function getLaserOriginalToggleTargets(
  shapes: CanvasShape[],
  selectedShapeIds: string[],
): ImageShape[] {
  const nonGerberImages = shapes.filter(
    (s): s is ImageShape => s.type === "image" && s.sourceKind !== "gerber_raster",
  );
  if (nonGerberImages.length === 0) return [];
  const selectedSet = new Set(selectedShapeIds);
  const selectedImages = nonGerberImages.filter((im) => selectedSet.has(im.id));
  return selectedImages.length > 0 ? selectedImages : nonGerberImages;
}

export function isLaserOriginalActive(
  shapes: CanvasShape[],
  selectedShapeIds: string[],
): boolean {
  const targets = getLaserOriginalToggleTargets(shapes, selectedShapeIds);
  return targets.length > 0 && targets.every((im) => Boolean(im.showOriginalInLaser));
}

export function computeToggledLaserOriginalShapes(
  shapes: CanvasShape[],
  selectedShapeIds: string[],
): {
  shapes: CanvasShape[];
  nextActive: boolean;
  affectedCount: number;
  scope: "selected" | "all";
} {
  const nonGerberImages = shapes.filter(
    (s): s is ImageShape => s.type === "image" && s.sourceKind !== "gerber_raster",
  );
  const selectedSet = new Set(selectedShapeIds);
  const selectedImages = nonGerberImages.filter((im) => selectedSet.has(im.id));
  const scope: "selected" | "all" = selectedImages.length > 0 ? "selected" : "all";
  const targets = selectedImages.length > 0 ? selectedImages : nonGerberImages;
  if (targets.length === 0) {
    return { shapes, nextActive: false, affectedCount: 0, scope };
  }
  const targetIds = new Set(targets.map((im) => im.id));
  const nextActive = !targets.every((im) => Boolean(im.showOriginalInLaser));
  const nextShapes = shapes.map((sh) => {
    if (sh.type === "image" && targetIds.has(sh.id)) {
      return { ...sh, showOriginalInLaser: nextActive };
    }
    return sh;
  });
  return {
    shapes: nextShapes,
    nextActive,
    affectedCount: targets.length,
    scope,
  };
}
