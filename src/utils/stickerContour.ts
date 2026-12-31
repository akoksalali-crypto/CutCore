import { createShapeId, useAppStore } from "../store/useAppStore";
import { tauriApi } from "../services/tauriApi";
import { buildVectorShapeFromPolylines } from "./cadGeometry";
import type { CanvasShape, ImageShape, LayerConfig, VectorShape, VectorSubpath } from "../types";

export function translateSubpaths(paths: VectorSubpath[], dx: number, dy: number): VectorSubpath[] {
  return paths.map((sp) => ({
    ...sp,
    points: sp.points.map(([px, py]) => [px + dx, py + dy] as [number, number]),
  }));
}

export const STICKER_KISS_LAYER_ID = "layer-sticker-kiss";
export const STICKER_DIE_LAYER_ID = "layer-sticker-die";

export type StickerCutMode = "kiss_die" | "kiss_only" | "die_only";

export const STICKER_CUT_MODE_LABELS: Record<StickerCutMode, string> = {
  kiss_die: "Kiss + Die",
  kiss_only: "Sadece Kiss-Cut",
  die_only: "Sadece Die-Cut",
};

export interface StickerContourOptions {
  cutMode?: StickerCutMode;
  borderOffsetMm: number;
  dieCutEnabled?: boolean;
  dieCutExtraMm: number;
  removeHoles: boolean;
  bgThreshold?: number;
}

export const DEFAULT_STICKER_CONTOUR_OPTIONS: StickerContourOptions = {
  cutMode: "kiss_die",
  borderOffsetMm: 2.0,
  dieCutEnabled: true,
  dieCutExtraMm: 2.0,
  removeHoles: true,
  bgThreshold: 235,
};

export function resolveStickerCutMode(
  options: Pick<StickerContourOptions, "cutMode" | "dieCutEnabled">,
): StickerCutMode {
  if (options.cutMode) return options.cutMode;
  return options.dieCutEnabled === false ? "kiss_only" : "kiss_die";
}

function makeStickerLayer(
  id: string,
  name: string,
  color: string,
  depth: number,
  force: number,
  speed: number,
  passes: number,
): LayerConfig {
  return {
    id,
    name,
    color,
    swatchColor: color,
    mode: "line",
    speedMmMin: speed * 600,
    powerPercent: 50,
    passes,
    visible: true,
    output: true,
    lineIntervalMm: 0.1,
    fillAngleDeg: 0,
    crossHatch: false,
    kerfOffsetMm: 0,
    vinylToolHolder: 1,
    vinylToolKind: "autoblade",
    vinylAutobladeDepth: depth,
    vinylForce: force,
    vinylSpeed: speed,
  };
}

/**
 * Saf birleştirme yardımcısı: hedef gruplardaki eski Kiss/Die konturlarını temizler,
 * görsellere `groupId` atar, eksik katmanları ekler ve yeni kontur şekillerini birleştirir.
 */
export function mergeStickerContourResult(
  currentShapes: CanvasShape[],
  currentLayers: LayerConfig[],
  imageGroupUpdates: Record<string, string>,
  replacedGroupIds: Set<string>,
  newContourShapes: VectorShape[],
  requiredLayers: LayerConfig[],
): { nextShapes: CanvasShape[]; nextLayers: LayerConfig[] } {
  const nextLayers = [...currentLayers];
  for (const layer of requiredLayers) {
    if (!nextLayers.some((l) => l.id === layer.id)) {
      nextLayers.push(layer);
    }
  }

  const filtered = currentShapes.filter((sh) => {
    if (
      sh.type === "vector" &&
      sh.groupId &&
      replacedGroupIds.has(sh.groupId) &&
      (sh.layerId === STICKER_KISS_LAYER_ID || sh.layerId === STICKER_DIE_LAYER_ID)
    ) {
      return false;
    }
    return true;
  });

  const updated = filtered.map((sh) => {
    const gid = imageGroupUpdates[sh.id];
    if (gid && sh.type === "image" && sh.groupId !== gid) {
      return { ...sh, groupId: gid };
    }
    return sh;
  });

  return {
    nextShapes: updated.concat(newContourShapes),
    nextLayers,
  };
}

export interface BatchStickerContourOutcome {
  processedCount: number;
  contourCount: number;
  usedAlphaCount: number;
  failedCount: number;
  firstError: string | null;
  nextShapes: CanvasShape[];
  nextLayers: LayerConfig[];
}

/**
 * Bir veya birden fazla seçili `ImageShape` için Kiss-Cut + opsiyonel Die-Cut konturu üretir.
 * Aynı gruptaki eski konturları temizleyip yenisiyle değiştirir ve tüm toplu işlemi
 * **tek atomik `Undo/Redo` adımında** tuvale kaydeder.
 */
export async function generateStickerContoursForImages(
  targetImages: ImageShape[],
  options: StickerContourOptions = DEFAULT_STICKER_CONTOUR_OPTIONS,
): Promise<BatchStickerContourOutcome> {
  const store = useAppStore.getState();
  const validImages = targetImages.filter((im) => im.sourceKind !== "gerber_raster");
  if (validImages.length === 0) {
    return {
      processedCount: 0,
      contourCount: 0,
      usedAlphaCount: 0,
      failedCount: 0,
      firstError: null,
      nextShapes: store.shapes,
      nextLayers: store.layers,
    };
  }

  const imageGroupUpdates: Record<string, string> = {};
  const replacedGroupIds = new Set<string>();
  const newContourShapes: VectorShape[] = [];
  const requiredLayers: LayerConfig[] = [];

  let processedCount = 0;
  let usedAlphaCount = 0;
  let failedCount = 0;
  let firstError: string | null = null;
  let needKissLayer = false;
  let needDieLayer = false;
  const mode = resolveStickerCutMode(options);
  type ExtractRes = Awaited<ReturnType<typeof tauriApi.extractStickerContours>>;
  const extractCache = new Map<string, { baseX: number; baseY: number; res: ExtractRes }>();

  for (const img of validImages) {
    try {
      const src = img.filePath || img.originalPreviewDataUrl || img.previewDataUrl || "";
      const cropKey = img.crop
        ? `${img.crop.x.toFixed(4)},${img.crop.y.toFixed(4)},${img.crop.width.toFixed(4)},${img.crop.height.toFixed(4)}`
        : "full";
      const cacheKey = `${src}|${cropKey}|${img.width.toFixed(3)}|${img.height.toFixed(3)}|${img.rotation.toFixed(3)}|${mode}|${options.borderOffsetMm}|${options.dieCutExtraMm}|${options.removeHoles}|${options.bgThreshold ?? 235}`;

      const cached = extractCache.get(cacheKey);
      let kissPaths: VectorSubpath[];
      let diePaths: VectorSubpath[];
      let usedAlpha: boolean;

      if (cached) {
        const dx = img.x - cached.baseX;
        const dy = img.y - cached.baseY;
        kissPaths = translateSubpaths(cached.res.kissCutPaths, dx, dy);
        diePaths = translateSubpaths(cached.res.dieCutPaths, dx, dy);
        usedAlpha = cached.res.usedAlpha;
      } else {
        const res = await tauriApi.extractStickerContours({
          filePath: src,
          targetXMm: img.x,
          targetYMm: img.y,
          targetWidthMm: img.width,
          targetHeightMm: img.height,
          rotationDeg: img.rotation,
          bgThreshold: options.bgThreshold ?? 235,
          borderOffsetMm: options.borderOffsetMm,
          dieCutEnabled: mode === "kiss_die",
          dieCutExtraMm: options.dieCutExtraMm,
          removeHoles: options.removeHoles,
          crop: img.crop,
        });
        extractCache.set(cacheKey, { baseX: img.x, baseY: img.y, res });
        kissPaths = res.kissCutPaths;
        diePaths = res.dieCutPaths;
        usedAlpha = res.usedAlpha;
      }

      const gid = img.groupId ?? createShapeId("stk");
      imageGroupUpdates[img.id] = gid;
      replacedGroupIds.add(gid);

      let emittedForImg = false;

      if (mode === "die_only") {
        // Tekli Die-Cut modunda doğrudan borderOffsetMm mesafesinden tam kesim üret
        const dieVec = buildVectorShapeFromPolylines(
          createShapeId("die"),
          STICKER_DIE_LAYER_ID,
          kissPaths,
          { groupId: gid },
        );
        if (dieVec) {
          newContourShapes.push(dieVec);
          needDieLayer = true;
          emittedForImg = true;
        }
      } else {
        const kissVec = buildVectorShapeFromPolylines(
          createShapeId("kiss"),
          STICKER_KISS_LAYER_ID,
          kissPaths,
          { groupId: gid },
        );
        if (kissVec) {
          newContourShapes.push(kissVec);
          needKissLayer = true;
          emittedForImg = true;
        }

        if (mode === "kiss_die" && diePaths.length > 0) {
          const dieVec = buildVectorShapeFromPolylines(
            createShapeId("die"),
            STICKER_DIE_LAYER_ID,
            diePaths,
            { groupId: gid },
          );
          if (dieVec) {
            newContourShapes.push(dieVec);
            needDieLayer = true;
            emittedForImg = true;
          }
        }
      }

      if (emittedForImg) {
        processedCount += 1;
        if (usedAlpha) usedAlphaCount += 1;
      }
    } catch (err) {
      failedCount += 1;
      if (!firstError) {
        firstError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  if (newContourShapes.length === 0) {
    return {
      processedCount: 0,
      contourCount: 0,
      usedAlphaCount: 0,
      failedCount,
      firstError,
      nextShapes: store.shapes,
      nextLayers: store.layers,
    };
  }

  if (needKissLayer) {
    requiredLayers.push(
      makeStickerLayer(STICKER_KISS_LAYER_ID, "Kiss-Cut (Yarım Kesim)", "#F59E0B", 2, 14, 6, 1),
    );
  }
  if (needDieLayer) {
    requiredLayers.push(
      makeStickerLayer(STICKER_DIE_LAYER_ID, "Die-Cut (Tam Kesim)", "#EF4444", 4, 26, 4, 2),
    );
  }

  const latest = useAppStore.getState();
  const { nextShapes, nextLayers } = mergeStickerContourResult(
    latest.shapes,
    latest.layers,
    imageGroupUpdates,
    replacedGroupIds,
    newContourShapes,
    requiredLayers,
  );
  latest.commitAtomicCanvasState(nextShapes, nextLayers, latest.selectedShapeIds);

  return {
    processedCount,
    contourCount: newContourShapes.length,
    usedAlphaCount,
    failedCount,
    firstError,
    nextShapes,
    nextLayers,
  };
}
