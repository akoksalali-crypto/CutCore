import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Crop,
  Eraser,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  Plus,
  Printer,
  ScanLine,
  Scissors,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { buildVectorShapeFromPolylines, getSelectionBounds, remapShapeBounds, shapeToWorldPolylines, translateShape } from "../utils/cadGeometry";
import { assignDesignsToLabelCells, computeFitScaleForCell, computeLabelGridLayout, findNearestLabelCell, type LabelFillOrder } from "../utils/labelGrid";
import { LabelGridPanel } from "./LabelGridPanel";
import { computeCroppedWorldTransform } from "../utils/imageCrop";
import {
  MASK_SHAPE_PRESETS,
  buildPresetMaskSubpath,
  type MaskShapePreset,
} from "../utils/imageMaskShapes";
import {
  MATERIAL_COLOR_SWATCHES,
  MATERIAL_FINISH_LABELS,
  MATERIAL_SIZE_PRESETS,
  WORKSPACE_MATERIAL_PRESETS,
  checkShapesOutsideMaterial,
  resolveMaterialBoundsMm,
  type MaterialFinish,
} from "../utils/workspaceMaterial";
import { VINYL_MATERIAL_PRESETS } from "../data/vinylPresets";
import {
  STICKER_CUT_MODE_LABELS,
  generateStickerContoursForImages,
  type StickerCutMode,
} from "../utils/stickerContour";
import { NumericInput } from "./NumericInput";
import type { ImageShape } from "../types";

const MAT_SIZE_PRESETS = [
  { id: "cameo_12x12", label: 'Cameo 12×12" (305×305 mm)', w: 304.8, h: 304.8 },
  { id: "cameo_12x24", label: 'Cameo 12×24" (305×610 mm)', w: 304.8, h: 609.6 },
  { id: "a4", label: "A4 Sayfa (210×297 mm)", w: 210, h: 297 },
  { id: "a3", label: "A3 Sayfa (297×420 mm)", w: 297, h: 420 },
  { id: "letter", label: "US Letter (216×279 mm)", w: 215.9, h: 279.4 },
];

export function CutCoreRightPanel() {
  const {
    shapes,
    layers,
    selectedShapeId,
    selectedShapeIds,
    workWidthMm,
    workHeightMm,
    machineSettings,
    setMachineSettings,
    workspaceMaterial,
    setWorkspaceMaterial,
    labelGrid,
    commitAtomicCanvasState,
    materialPreviewMode,
    setMaterialPreviewMode,
    setActiveWorkspaceTab,
    activeLayerId,
    setActiveLayerId,
    createCustomLayer,
    updateLayer,
    reorderLayer,
    openCutSettings,
    selectShapes,
    moveSelectedToLayer,
    updateShape,
    setCropImageShapeId,
    setEraseColorShapeId,
    setTraceModalOpen,
    addShapes,
    deleteSelectedShape,
    pushToast,
  } = useAppStore();

  const [focusedLayerId, setFocusedLayerId] = useState<string>("layer-cut");
  const [labelFillOrder, setLabelFillOrder] = useState<LabelFillOrder>("block");
  const [stickerCutMode, setStickerCutMode] = useState<StickerCutMode>("kiss_die");
  const [stickerBorderMm, setStickerBorderMm] = useState(2.0);
  const [stickerDieExtraMm, setStickerDieExtraMm] = useState(2.0);
  const [stickerRemoveHoles, setStickerRemoveHoles] = useState(true);
  const [busySticker, setBusySticker] = useState(false);
  const [busyTrim, setBusyTrim] = useState(false);
  const [busyMask, setBusyMask] = useState(false);
  const [keepMaskCutLine, setKeepMaskCutLine] = useState(true);

  const [weedOpen, setWeedOpen] = useState(false);
  const [weedMarginMm, setWeedMarginMm] = useState(4);
  const [weedHLines, setWeedHLines] = useState(1);
  const [weedVLines, setWeedVLines] = useState(1);
  const [weedClearanceMm, setWeedClearanceMm] = useState(1.0);
  const [regShape, setRegShape] = useState<"square" | "diamond" | "cross_box">("square");
  const [regFourCorners, setRegFourCorners] = useState(false);

  const selectedShape = shapes.find((s) => s.id === selectedShapeId) ?? null;
  const selectedImages = shapes.filter(
    (s): s is ImageShape => selectedShapeIds.includes(s.id) && s.type === "image",
  );
  const selectedVectorsForMask = shapes.filter(
    (s) => selectedShapeIds.includes(s.id) && s.type !== "image",
  );
  const selectedImage: ImageShape | null =
    selectedShape?.type === "image"
      ? selectedShape
      : selectedImages.length === 1
        ? selectedImages[0]
        : null;

  const handleApplyMaskToImage = async (
    img: ImageShape,
    preset?: MaskShapePreset,
  ) => {
    const maskPaths = preset
      ? [buildPresetMaskSubpath(img, preset)]
      : selectedVectorsForMask.flatMap((v) => shapeToWorldPolylines(v));
    if (maskPaths.length === 0) {
      pushToast("info", "Maskelemek için en az 1 kapalı vektör seçin veya hazır şekil kullanın.");
      return;
    }
    setBusyMask(true);
    try {
      const res = await tauriApi.maskImageRgba({
        id: img.id,
        sourcePath: img.filePath || undefined,
        fallbackDataUrl: img.originalPreviewDataUrl || img.previewDataUrl,
        imgX: img.x,
        imgY: img.y,
        imgW: img.width,
        imgH: img.height,
        imgRotation: img.rotation,
        crop: img.crop,
        maskPaths,
        trimToMask: true,
      });
      updateShape(img.id, {
        filePath: res.savedPath,
        originalPreviewDataUrl: res.previewDataUrl,
        previewDataUrl: res.previewDataUrl,
        naturalWidth: res.width,
        naturalHeight: res.height,
        x: res.xMm,
        y: res.yMm,
        width: res.widthMm,
        height: res.heightMm,
        crop: undefined,
      });

      if (preset && keepMaskCutLine) {
        const cutLayerId = layers.some((l) => l.id === activeLayerId)
          ? activeLayerId
          : layers[0]?.id ?? "layer-cut";
        const vecShape = buildVectorShapeFromPolylines(createShapeId("mask"), cutLayerId, maskPaths);
        if (vecShape) {
          addShapes([vecShape], false);
          selectShapes([img.id, vecShape.id]);
        }
      } else if (!preset && !keepMaskCutLine && selectedVectorsForMask.length > 0) {
        const vecIds = selectedVectorsForMask.map((v) => v.id);
        selectShapes(vecIds);
        deleteSelectedShape();
        selectShapes([img.id]);
      }

      pushToast(
        "success",
        keepMaskCutLine
          ? "Görsel şekle kırpıldı (Kesim çizgisi korundu)."
          : "Görsel şekle kırpıldı.",
      );
    } catch (err) {
      pushToast("error", `Maskeleme hatası: ${errorToText(err)}`);
    } finally {
      setBusyMask(false);
    }
  };

  const focusedLayer = layers.find((l) => l.id === focusedLayerId) ?? layers[0] ?? null;

  const layerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const sh of shapes) map.set(sh.layerId, (map.get(sh.layerId) ?? 0) + 1);
    return map;
  }, [shapes]);

  const currentMatId =
    MAT_SIZE_PRESETS.find(
      (p) => Math.abs(p.w - workWidthMm) < 0.5 && Math.abs(p.h - workHeightMm) < 0.5,
    )?.id ?? "custom";

  const currentMaterialSizeId =
    Math.abs(workspaceMaterial.widthMm - workWidthMm) < 0.5 &&
    Math.abs(workspaceMaterial.heightMm - workHeightMm) < 0.5
      ? "match_mat"
      : MATERIAL_SIZE_PRESETS.find(
          (p) =>
            Math.abs(p.w - workspaceMaterial.widthMm) < 0.5 &&
            Math.abs(p.h - workspaceMaterial.heightMm) < 0.5,
        )?.id ?? "custom";

  const matBounds = useMemo(
    () => resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm),
    [workspaceMaterial, workWidthMm, workHeightMm],
  );

  const labelSheetBounds = useMemo(
    () =>
      workspaceMaterial.enabled
        ? matBounds
        : { minX: 0, minY: 0, maxX: workWidthMm, maxY: workHeightMm, width: workWidthMm, height: workHeightMm },
    [workspaceMaterial.enabled, matBounds, workWidthMm, workHeightMm],
  );

  const labelLayout = useMemo(
    () => computeLabelGridLayout(labelSheetBounds.width, labelSheetBounds.height, labelGrid),
    [labelSheetBounds.width, labelSheetBounds.height, labelGrid],
  );

  const activeSelectionIds = useMemo(
    () => (selectedShapeIds.length > 0 ? selectedShapeIds : selectedShapeId ? [selectedShapeId] : []),
    [selectedShapeIds, selectedShapeId],
  );

  const getUnlockedSelection = () => {
    const idSet = new Set(activeSelectionIds);
    return shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
  };

  const handleCenterInLabelCell = () => {
    const sel = getUnlockedSelection();
    if (sel.length === 0 || labelLayout.activeCount === 0) return;
    const bounds = getSelectionBounds(sel);
    if (!bounds) return;
    const selCx = (bounds.minX + bounds.maxX) * 0.5;
    const selCy = (bounds.minY + bounds.maxY) * 0.5;
    const target =
      findNearestLabelCell(selCx - labelSheetBounds.minX, labelSheetBounds.maxY - selCy, labelLayout) ??
      labelLayout.cells.find((c) => !c.disabled) ??
      null;
    if (!target) return;
    const dx = labelSheetBounds.minX + target.cxMm - selCx;
    const dy = labelSheetBounds.maxY - target.cyMm - selCy;
    if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return;
    const idSet = new Set(sel.map((s) => s.id));
    const nextShapes = shapes.map((sh) => (idSet.has(sh.id) ? translateShape(sh, dx, dy) : sh));
    commitAtomicCanvasState(nextShapes, layers, activeSelectionIds);
    pushToast("info", `Seçim #${target.index} etiket hücresine ortalandı.`);
  };

  const handleFitToLabelCell = () => {
    const sel = getUnlockedSelection();
    if (sel.length === 0 || labelLayout.activeCount === 0) return;
    const bounds = getSelectionBounds(sel);
    if (!bounds) return;
    const oldW = bounds.maxX - bounds.minX;
    const oldH = bounds.maxY - bounds.minY;
    if (oldW < 1e-4 || oldH < 1e-4) return;
    const selCx = (bounds.minX + bounds.maxX) * 0.5;
    const selCy = (bounds.minY + bounds.maxY) * 0.5;
    const target =
      findNearestLabelCell(selCx - labelSheetBounds.minX, labelSheetBounds.maxY - selCy, labelLayout) ??
      labelLayout.cells.find((c) => !c.disabled) ??
      null;
    if (!target) return;
    const fitScale = computeFitScaleForCell(
      oldW,
      oldH,
      labelGrid.cellWidthMm,
      labelGrid.cellHeightMm,
      labelGrid.safeMarginMm,
    );
    const newW = oldW * fitScale;
    const newH = oldH * fitScale;
    const targetCx = labelSheetBounds.minX + target.cxMm;
    const targetCy = labelSheetBounds.maxY - target.cyMm;
    const newBounds = {
      minX: targetCx - newW * 0.5,
      maxX: targetCx + newW * 0.5,
      minY: targetCy - newH * 0.5,
      maxY: targetCy + newH * 0.5,
    };
    const idSet = new Set(sel.map((s) => s.id));
    const nextShapes = shapes.map((sh) => (idSet.has(sh.id) ? remapShapeBounds(sh, bounds, newBounds) : sh));
    commitAtomicCanvasState(nextShapes, layers, activeSelectionIds);
    pushToast("success", `Seçim #${target.index} etiket hücresine sığdırıldı.`);
  };

  const selectedDesignUnits = useMemo(() => {
    const idSet = new Set(activeSelectionIds);
    const unlocked = shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
    const buckets = new Map<string, typeof shapes>();
    const order: string[] = [];
    for (const sh of unlocked) {
      const key = sh.groupId ? `g:${sh.groupId}` : `s:${sh.id}`;
      if (!buckets.has(key)) {
        buckets.set(key, []);
        order.push(key);
      }
      buckets.get(key)!.push(sh);
    }
    return order.map((k) => buckets.get(k)!);
  }, [shapes, activeSelectionIds]);

  const handleFillAllLabelCells = () => {
    if (selectedDesignUnits.length === 0) return;
    const activeCells = labelLayout.cells.filter((c) => !c.disabled);
    if (activeCells.length === 0) return;

    const assignments = assignDesignsToLabelCells(
      activeCells.length,
      selectedDesignUnits.length,
      labelFillOrder,
    );

    const movedById = new Map<string, (typeof shapes)[number]>();
    const clones: typeof shapes = [];
    const usedUnits = new Set<number>();

    for (let cellIdx = 0; cellIdx < activeCells.length; cellIdx += 1) {
      const unitIdx = assignments[cellIdx];
      const unit = selectedDesignUnits[unitIdx];
      const uBounds = getSelectionBounds(unit);
      if (!uBounds) continue;
      const cell = activeCells[cellIdx];
      const uCx = (uBounds.minX + uBounds.maxX) * 0.5;
      const uCy = (uBounds.minY + uBounds.maxY) * 0.5;
      const dx = labelSheetBounds.minX + cell.cxMm - uCx;
      const dy = labelSheetBounds.maxY - cell.cyMm - uCy;

      if (!usedUnits.has(unitIdx)) {
        usedUnits.add(unitIdx);
        for (const sh of unit) {
          movedById.set(sh.id, translateShape(sh, dx, dy));
        }
      } else {
        const newGroupId = unit.length > 1 ? createShapeId("lblgrp") : undefined;
        for (const sh of unit) {
          const moved = translateShape(sh, dx, dy);
          clones.push({
            ...moved,
            id: createShapeId(sh.type),
            ...(newGroupId ? { groupId: newGroupId } : { groupId: undefined }),
          });
        }
      }
    }

    const baseShapes = shapes.map((sh) => movedById.get(sh.id) ?? sh);
    commitAtomicCanvasState([...baseShapes, ...clones], layers, activeSelectionIds);
    if (usedUnits.size > 1) {
      pushToast(
        "success",
        `${usedUnits.size} farklı tasarım ${activeCells.length} etiket hücresine dağıtıldı (${labelFillOrder === "block" ? "Eşit Blok" : "Sırayla"}).`,
      );
    } else {
      pushToast("success", `${activeCells.length} etiket hücresi dolduruldu.`);
    }
  };

  const matOverflow = useMemo(() => {
    if (!workspaceMaterial.enabled || shapes.length === 0) {
      return { outCount: 0, outIds: [] as string[] };
    }
    const vis = new Set(layers.filter((l) => l.visible).map((l) => l.id));
    return checkShapesOutsideMaterial(shapes, matBounds, vis);
  }, [workspaceMaterial.enabled, shapes, layers, matBounds]);

  const linkedVinylPreset = useMemo(
    () =>
      workspaceMaterial.linkedVinylPresetId
        ? VINYL_MATERIAL_PRESETS.find((v) => v.id === workspaceMaterial.linkedVinylPresetId) ?? null
        : null,
    [workspaceMaterial.linkedVinylPresetId],
  );

  const handleApplyMaterialCutPreset = () => {
    if (!linkedVinylPreset) return;
    setMachineSettings({
      vinyl: {
        ...(machineSettings.vinyl ?? {
          mechanism: "gpgl",
          penUpVal: 90,
          penDownVal: 25,
          penDwellSec: 0.08,
          bladeOffsetMm: 0.25,
          swivelMinAngleDeg: 20,
          outputHpgl: false,
          overcutMm: 0.3,
          hpglForceGf: 14,
          mirrorHorizontal: false,
          hpglEndpoint: "",
        }),
        bladeOffsetMm: linkedVinylPreset.bladeOffsetMm,
        overcutMm: linkedVinylPreset.overcutMm,
        hpglForceGf: linkedVinylPreset.hpglForceGf,
        mirrorHorizontal: linkedVinylPreset.mirrorHorizontal,
      },
    });
    const targetLayer = layers.find((l) => l.id === activeLayerId) ?? layers[0];
    if (targetLayer) {
      updateLayer(targetLayer.id, {
        speedMmMin: linkedVinylPreset.speedMmMin,
        passes: linkedVinylPreset.passes,
      });
    }
    pushToast(
      "success",
      `${linkedVinylPreset.name} kesim ayarları uygulandı (Basınç: ${linkedVinylPreset.hpglForceGf}, Hız: ${linkedVinylPreset.speedMmMin}, ${linkedVinylPreset.passes} geçiş${linkedVinylPreset.mirrorHorizontal ? ", Ayna açık" : ""}).`,
    );
  };

  const handleStickerGenerate = () => {
    if (!selectedImage) return;
    const selImgs = shapes.filter(
      (s): s is ImageShape => s.type === "image" && selectedShapeIds.includes(s.id),
    );
    const targets = selImgs.length > 0 ? selImgs : [selectedImage];
    setBusySticker(true);
    void generateStickerContoursForImages(targets, {
      cutMode: stickerCutMode,
      borderOffsetMm: stickerBorderMm,
      dieCutExtraMm: stickerDieExtraMm,
      removeHoles: stickerRemoveHoles,
    })
      .then((res) => {
        if (res.processedCount > 0) {
          pushToast(
            "success",
            `${res.processedCount} görsel için ${STICKER_CUT_MODE_LABELS[stickerCutMode]} konturu hazır (${res.contourCount} yol).`,
          );
        } else if (res.firstError) {
          pushToast("error", `Sticker kontur hatası: ${res.firstError}`);
        }
      })
      .finally(() => setBusySticker(false));
  };

  return (
    <aside className="w-[320px] shrink-0 bg-panel border-l border-border flex flex-col overflow-y-auto p-3 space-y-3 text-xs">
      {/* 1. Mat & Çalışma Alanı */}
      <section className="rounded-xl border border-border bg-surface/60 p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted">
            Mat &amp; Çalışma Alanı
          </span>
          <label className="flex items-center gap-1.5 text-[10px] text-text cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(machineSettings.vinyl?.mirrorHorizontal)}
              onChange={(e) =>
                setMachineSettings({
                  vinyl: { ...machineSettings.vinyl, mirrorHorizontal: e.target.checked } as typeof machineSettings.vinyl,
                })
              }
              className="accent-[var(--lc-accent)]"
            />
            <span>HTV Ayna</span>
          </label>
        </div>

        <select
          value={currentMatId}
          onChange={(e) => {
            const found = MAT_SIZE_PRESETS.find((p) => p.id === e.target.value);
            if (!found) return;
            setMachineSettings({ workWidthMm: found.w, workHeightMm: found.h });
          }}
          className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
        >
          {MAT_SIZE_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          {currentMatId === "custom" && (
            <option value="custom">
              Özel ({Math.round(workWidthMm)}×{Math.round(workHeightMm)} mm)
            </option>
          )}
        </select>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-0.5">
            <span className="text-[10px] text-muted">Genişlik (mm)</span>
            <NumericInput
              min={50}
              max={1500}
              value={workWidthMm}
              onChange={(v) => setMachineSettings({ workWidthMm: v })}
              className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
            />
          </label>
          <label className="space-y-0.5">
            <span className="text-[10px] text-muted">Yükseklik (mm)</span>
            <NumericInput
              min={50}
              max={3000}
              value={workHeightMm}
              onChange={(v) => setMachineSettings({ workHeightMm: v })}
              className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
            />
          </label>
        </div>

        {/* Malzeme Seçimi, Renk, Ebat & Önizleme */}
        <div className="pt-2.5 border-t border-border/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-text cursor-pointer select-none">
              <input
                type="checkbox"
                checked={workspaceMaterial.enabled}
                onChange={(e) => setWorkspaceMaterial({ enabled: e.target.checked })}
                className="accent-[var(--lc-accent)]"
              />
              <span>Malzeme Sayfası</span>
            </label>
            {linkedVinylPreset && (
              <button
                type="button"
                onClick={handleApplyMaterialCutPreset}
                title={`${linkedVinylPreset.name} — Basınç: ${linkedVinylPreset.hpglForceGf}, Hız: ${linkedVinylPreset.speedMmMin}, Ofset: ${linkedVinylPreset.bladeOffsetMm} mm`}
                className="h-5 px-1.5 rounded border border-border bg-panel hover:border-accent text-[9.5px] text-accent flex items-center gap-1"
              >
                <SlidersHorizontal className="w-2.5 h-2.5" />
                <span>Kesime Uygula</span>
              </button>
            )}
          </div>

          <select
            value={workspaceMaterial.presetId}
            onChange={(e) => {
              const found = WORKSPACE_MATERIAL_PRESETS.find((p) => p.id === e.target.value);
              if (!found) return;
              setWorkspaceMaterial({
                enabled: true,
                presetId: found.id,
                name: found.name,
                colorHex: found.colorHex,
                finish: found.finish,
                linkedVinylPresetId: found.linkedVinylPresetId,
              });
            }}
            className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
          >
            {WORKSPACE_MATERIAL_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          {/* Renk Kartelası */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-muted">Renk &amp; Yüzey</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={workspaceMaterial.colorHex}
                  onChange={(e) => setWorkspaceMaterial({ colorHex: e.target.value.toUpperCase() })}
                  title="Özel malzeme rengi seç"
                  className="w-5 h-5 rounded border border-border bg-transparent cursor-pointer p-0"
                />
                <span className="font-mono text-[10px] text-muted">{workspaceMaterial.colorHex}</span>
                <select
                  value={workspaceMaterial.finish}
                  onChange={(e) =>
                    setWorkspaceMaterial({ finish: e.target.value as MaterialFinish })
                  }
                  className="h-5 rounded bg-panel border border-border px-1 text-[10px] text-text"
                >
                  {(Object.keys(MATERIAL_FINISH_LABELS) as MaterialFinish[]).map((fk) => (
                    <option key={fk} value={fk}>
                      {MATERIAL_FINISH_LABELS[fk]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-8 gap-1">
              {MATERIAL_COLOR_SWATCHES.map((sw) => {
                const active = workspaceMaterial.colorHex.toUpperCase() === sw.hex;
                return (
                  <button
                    key={sw.hex}
                    type="button"
                    title={sw.name}
                    onClick={() => setWorkspaceMaterial({ colorHex: sw.hex })}
                    className={`h-4 rounded border transition-transform ${
                      active
                        ? "border-accent ring-1 ring-accent scale-110"
                        : "border-border/80 hover:scale-105"
                    }`}
                    style={{ backgroundColor: sw.hex }}
                  />
                );
              })}
            </div>
          </div>

          {/* Malzeme Ebatı */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1">
              <select
                value={currentMaterialSizeId}
                onChange={(e) => {
                  if (e.target.value === "match_mat") {
                    setWorkspaceMaterial({ widthMm: workWidthMm, heightMm: workHeightMm });
                    return;
                  }
                  const found = MATERIAL_SIZE_PRESETS.find((p) => p.id === e.target.value);
                  if (found) setWorkspaceMaterial({ widthMm: found.w, heightMm: found.h });
                }}
                className="flex-1 min-w-0 h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
              >
                <option value="match_mat">Mat ile Eşitle ({Math.round(workWidthMm)}×{Math.round(workHeightMm)})</option>
                {MATERIAL_SIZE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                {currentMaterialSizeId === "custom" && (
                  <option value="custom">
                    Özel ({Math.round(workspaceMaterial.widthMm)}×{Math.round(workspaceMaterial.heightMm)} mm)
                  </option>
                )}
              </select>
              <button
                type="button"
                title="Malzeme yönünü çevir (Yatay / Dikey)"
                onClick={() =>
                  setWorkspaceMaterial({
                    widthMm: workspaceMaterial.heightMm,
                    heightMm: workspaceMaterial.widthMm,
                  })
                }
                className="h-7 w-7 shrink-0 rounded-md border border-border bg-panel hover:border-accent flex items-center justify-center text-muted hover:text-text"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted">Malzeme G (mm)</span>
                <NumericInput
                  min={10}
                  max={2000}
                  value={workspaceMaterial.widthMm}
                  onChange={(v) => setWorkspaceMaterial({ widthMm: v })}
                  className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted">Malzeme Y (mm)</span>
                <NumericInput
                  min={10}
                  max={3000}
                  value={workspaceMaterial.heightMm}
                  onChange={(v) => setWorkspaceMaterial({ heightMm: v })}
                  className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                />
              </label>
            </div>
          </div>

          {/* Konum */}
          <div className="space-y-1">
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "top_left", label: "Sol-Üst" },
                  { id: "center", label: "Merkez" },
                  { id: "custom", label: "Özel" },
                ] as const
              ).map((pos) => (
                <button
                  key={pos.id}
                  type="button"
                  onClick={() => setWorkspaceMaterial({ placement: pos.id })}
                  className={`h-6 rounded border text-[10px] ${
                    workspaceMaterial.placement === pos.id
                      ? "border-accent bg-accent/15 text-accent font-medium"
                      : "border-border bg-panel text-muted hover:text-text"
                  }`}
                >
                  {pos.label}
                </button>
              ))}
            </div>
            {workspaceMaterial.placement === "custom" && (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">X (mm)</span>
                  <NumericInput
                    min={-1000}
                    max={2000}
                    value={workspaceMaterial.offsetXMm}
                    onChange={(v) => setWorkspaceMaterial({ offsetXMm: v })}
                    className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-muted">Y Üst (mm)</span>
                  <NumericInput
                    min={-1000}
                    max={3000}
                    value={workspaceMaterial.offsetYMm}
                    onChange={(v) => setWorkspaceMaterial({ offsetYMm: v })}
                    className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Sınır taşma uyarısı */}
          {workspaceMaterial.enabled && shapes.length > 0 && (
            <div
              className={`rounded-md px-2 py-1 text-[10px] font-medium border ${
                matOverflow.outCount > 0
                  ? "border-amber-500/60 bg-amber-500/10 text-amber-700"
                  : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"
              }`}
            >
              {matOverflow.outCount > 0
                ? `${matOverflow.outCount} nesne malzeme sınırının dışına taşıyor.`
                : "Tüm nesneler malzeme sınırları içinde."}
            </div>
          )}

          {/* Malzeme Önizleme (Proof) */}
          <button
            type="button"
            onClick={() => setMaterialPreviewMode(!materialPreviewMode)}
            className={`w-full h-7 rounded-md font-semibold text-[11px] flex items-center justify-center gap-1.5 transition-colors ${
              materialPreviewMode
                ? "bg-accent text-white shadow-sm"
                : "border border-accent/40 bg-panel hover:bg-accent/10 text-accent"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{materialPreviewMode ? "Önizlemeden Çık" : "Malzeme Önizleme (Proof)"}</span>
          </button>

          {/* Dinamik Etiket / Kağıt Bölümleme (Baskıya / kesime girmez) */}
          <LabelGridPanel
            sheetWidthMm={labelSheetBounds.width}
            sheetHeightMm={labelSheetBounds.height}
            sheetLabel={workspaceMaterial.enabled ? "Seçili Malzeme" : "Çalışma Alanı"}
            hasSelection={activeSelectionIds.length > 0}
            onCenterInCell={handleCenterInLabelCell}
            onFitToCell={handleFitToLabelCell}
            onFillAllCells={handleFillAllLabelCells}
            selectedDesignCount={selectedDesignUnits.length}
            fillOrder={labelFillOrder}
            onChangeFillOrder={setLabelFillOrder}
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => setActiveWorkspaceTab("printcut")}
            className="h-7 rounded-md border border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent font-medium text-[11px] flex items-center justify-center gap-1"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print &amp; Cut</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveWorkspaceTab("send")}
            className="h-7 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] flex items-center justify-center gap-1"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Gönder</span>
          </button>
        </div>
      </section>

      {/* 2. Seçili Görsel Araçları */}
      {selectedImage && (
        <section className="rounded-xl border border-accent/40 bg-accent/5 p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wide text-accent flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5" />
              Görsel &amp; Sticker
            </span>
            <span className="text-[10px] font-mono text-muted">
              {selectedImage.width.toFixed(0)}×{selectedImage.height.toFixed(0)} mm
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => setCropImageShapeId(selectedImage.id)}
              className="h-7 rounded-md bg-panel border border-border hover:border-accent text-[11px] text-text flex items-center justify-center gap-1"
            >
              <Crop className="w-3.5 h-3.5 text-accent" />
              <span>Kırp{selectedImage.crop ? "*" : ""}</span>
            </button>
            <button
              type="button"
              disabled={busyTrim || !selectedImage.filePath}
              onClick={() => {
                if (!selectedImage.filePath) return;
                setBusyTrim(true);
                void tauriApi
                  .computeImageAutoTrimCrop(selectedImage.filePath, 235, 4)
                  .then((trimmed) => {
                    if (!trimmed) {
                      pushToast("info", "Kırpılacak boş kenar bulunamadı.");
                      return;
                    }
                    const next = computeCroppedWorldTransform(selectedImage, trimmed);
                    updateShape(selectedImage.id, {
                      x: next.x,
                      y: next.y,
                      width: next.width,
                      height: next.height,
                      crop: next.crop,
                    });
                    pushToast("success", `Otomatik kırpıldı (${next.width}×${next.height} mm).`);
                  })
                  .catch((err) => pushToast("error", errorToText(err)))
                  .finally(() => setBusyTrim(false));
              }}
              className="h-7 rounded-md bg-panel border border-border hover:border-emerald-500 text-[11px] text-emerald-700 flex items-center justify-center gap-1 disabled:opacity-40"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Oto</span>
            </button>
            <button
              type="button"
              onClick={() => setEraseColorShapeId(selectedImage.id)}
              className="h-7 rounded-md bg-panel border border-border hover:border-purple-500 text-[11px] text-purple-700 flex items-center justify-center gap-1"
              title="Arka planı temizle (Tek Tık AI / Sihirli Değnek / Silgi & Geri Getir Fırçası)"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>AI / Sil</span>
            </button>
          </div>

          {/* Şekle Kırp (Vektör Maskeleme) */}
          <div className="p-2.5 rounded-lg border border-border bg-panel/70 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase text-text">Şekle Kırp (Maske)</span>
              <label className="flex items-center gap-1 text-[10px] text-muted cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={keepMaskCutLine}
                  onChange={(e) => setKeepMaskCutLine(e.target.checked)}
                  className="rounded accent-[var(--lc-accent)]"
                />
                <span>Kesim çizgisini koru</span>
              </label>
            </div>
            {selectedVectorsForMask.length > 0 && (
              <button
                type="button"
                disabled={busyMask}
                onClick={() => void handleApplyMaskToImage(selectedImage)}
                className="w-full h-7 rounded-md bg-accent hover:opacity-95 text-white text-[11px] font-semibold disabled:opacity-40"
              >
                {busyMask ? "Kırpılıyor..." : "Seçili Vektörle Kırp (Maske)"}
              </button>
            )}
            <div className="grid grid-cols-5 gap-1">
              {MASK_SHAPE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={busyMask}
                  onClick={() => void handleApplyMaskToImage(selectedImage, preset.id)}
                  className="h-7 rounded border border-border bg-bg hover:border-accent hover:text-accent text-[10px] text-text transition-colors disabled:opacity-40"
                  title={`Görseli ${preset.label} şekline kırp`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setTraceModalOpen(true)}
            className="w-full h-7 rounded-md bg-panel border border-border hover:border-accent text-[11px] text-text flex items-center justify-center gap-1.5"
          >
            <ScanLine className="w-3.5 h-3.5 text-accent" />
            <span>Vektörleştir (Trace / Çok Renkli)</span>
          </button>

          <div className="p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/5 space-y-2">
            <div className="text-[10px] font-bold uppercase text-amber-500 flex items-center gap-1">
              <Scissors className="w-3 h-3" />
              Etiket Konturu
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "kiss_die", label: "Kiss + Die" },
                  { id: "kiss_only", label: "Sadece Kiss" },
                  { id: "die_only", label: "Sadece Die" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setStickerCutMode(m.id)}
                  className={`h-6 rounded border text-[9px] font-semibold ${
                    stickerCutMode === m.id
                      ? "border-amber-500 bg-amber-500/20 text-amber-500"
                      : "border-border bg-panel text-muted hover:text-text"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="space-y-0.5">
                <span className="text-[9px] text-muted">Kenarlık (mm)</span>
                <NumericInput min={0} max={15} step={0.5} value={stickerBorderMm} onChange={setStickerBorderMm} className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text" />
              </label>
              <label className={`space-y-0.5 ${stickerCutMode !== "kiss_die" ? "opacity-45" : ""}`}>
                <span className="text-[9px] text-muted">Die-Cut +mm</span>
                <NumericInput min={0.5} max={15} step={0.5} disabled={stickerCutMode !== "kiss_die"} value={stickerDieExtraMm} onChange={setStickerDieExtraMm} className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text disabled:cursor-not-allowed" />
              </label>
            </div>
            <label className="flex items-center gap-1.5 text-[10px] cursor-pointer">
              <input
                type="checkbox"
                checked={stickerRemoveHoles}
                onChange={(e) => setStickerRemoveHoles(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Dış Siluet (İç delikleri yoksay)</span>
            </label>
            <button
              type="button"
              disabled={busySticker}
              onClick={handleStickerGenerate}
              className="w-full h-7 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] disabled:opacity-40"
            >
              {busySticker ? "Üretiliyor..." : `${STICKER_CUT_MODE_LABELS[stickerCutMode]} Oluştur`}
            </button>
          </div>
        </section>
      )}

      {/* 3. Hızlı Vinil & Ayıklama Araçları */}
      <section className="rounded-xl border border-border bg-surface/60 p-3 space-y-2">
        <div className="text-[11px] font-bold uppercase tracking-wide text-muted">
          Vinil Hızlı Araçlar
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={async () => {
              try {
                const paths = await tauriApi.generateVinylTestCut(10);
                const sh = buildVectorShapeFromPolylines(
                  createShapeId("vtest"),
                  layers[0]?.id ?? "layer-cut",
                  paths,
                );
                if (sh) {
                  addShapes([sh], true);
                  pushToast("success", "10×10 mm Vinil Test Kesimi eklendi.");
                }
              } catch (err) {
                pushToast("error", errorToText(err));
              }
            }}
            className="h-7 rounded-md border border-border bg-panel hover:border-accent text-[11px] text-text font-medium"
          >
            Test 10×10
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const sel = shapes.filter((s) => selectedShapeIds.includes(s.id) && s.type !== "image");
                const target = sel.length > 0 ? sel : shapes.filter((s) => s.type !== "image");
                const paths = await tauriApi.generateWeedingPaths(
                  target.flatMap((s) => shapeToWorldPolylines(s)),
                  weedMarginMm,
                  weedHLines,
                  weedVLines,
                  weedClearanceMm,
                );
                const sh = buildVectorShapeFromPolylines(
                  createShapeId("weed"),
                  layers[0]?.id ?? "layer-cut",
                  paths,
                );
                if (sh) {
                  addShapes([sh], true);
                  pushToast("success", "Kontur-duyarlı akıllı ayıklama kutusu eklendi.");
                }
              } catch (err) {
                pushToast("error", errorToText(err));
              }
            }}
            className="h-7 rounded-md border border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent text-[11px] font-medium"
          >
            Akıllı Ayıkla
          </button>
        </div>

        <button
          type="button"
          onClick={() => setWeedOpen((v) => !v)}
          className="w-full h-6 px-2 rounded-md border border-border bg-panel hover:bg-surface text-[10px] text-muted flex items-center justify-between"
        >
          <span>Ayıklama &amp; Hizalama Ayarları</span>
          {weedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>

        {weedOpen && (
          <div className="p-2 rounded-lg border border-border bg-panel space-y-2 text-[10px]">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="space-y-0.5"><span className="text-[9px] text-muted">Kenar (mm)</span><NumericInput min={1} max={50} step={0.5} value={weedMarginMm} onChange={setWeedMarginMm} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-text" /></label>
              <label className="space-y-0.5"><span className="text-[9px] text-muted">Boşluk (mm)</span><NumericInput min={0} max={20} step={0.5} value={weedClearanceMm} onChange={setWeedClearanceMm} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-text" /></label>
              <label className="space-y-0.5"><span className="text-[9px] text-muted">Yatay Çizgi</span><NumericInput min={0} max={10} value={weedHLines} onChange={(v) => setWeedHLines(Math.round(v))} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-text" /></label>
              <label className="space-y-0.5"><span className="text-[9px] text-muted">Dikey Çizgi</span><NumericInput min={0} max={10} value={weedVLines} onChange={(v) => setWeedVLines(Math.round(v))} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-text" /></label>
            </div>
            <div className="flex items-center gap-1 pt-1 border-t border-border">
              <select
                value={regShape}
                onChange={(e) => setRegShape(e.target.value as "square" | "diamond" | "cross_box")}
                className="flex-1 h-6 rounded bg-bg border border-border px-1 text-text"
              >
                <option value="square">Kare</option>
                <option value="diamond">Elmas</option>
                <option value="cross_box">Kare + Artı</option>
              </select>
              <label className="flex items-center gap-1 cursor-pointer text-text">
                <input type="checkbox" checked={regFourCorners} onChange={(e) => setRegFourCorners(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>4 Köşe</span>
              </label>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  const vecs = shapes.filter((s) => s.type !== "image");
                  if (vecs.length === 0) {
                    pushToast("warning", "Önce tuvale vektör ekleyin.");
                    return;
                  }
                  const activeLayerIds = Array.from(
                    new Set(
                      vecs
                        .map((v) => v.layerId)
                        .filter((lid) => {
                          const l = layers.find((ly) => ly.id === lid);
                          return l && !l.isToolLayer && l.visible;
                        }),
                    ),
                  );
                  if (activeLayerIds.length === 0) return;
                  const markPaths = await tauriApi.generateVinylRegistrationMarks(
                    vecs.flatMap((v) => shapeToWorldPolylines(v)),
                    4,
                    6,
                    regShape,
                    regFourCorners,
                  );
                  const toAdd = activeLayerIds
                    .map((lid) => buildVectorShapeFromPolylines(createShapeId("reg"), lid, markPaths))
                    .filter((x): x is NonNullable<typeof x> => Boolean(x));
                  if (toAdd.length > 0) {
                    addShapes(toAdd, true);
                    pushToast("success", `${toAdd.length} katmana hizalama işareti eklendi.`);
                  }
                } catch (err) {
                  pushToast("error", errorToText(err));
                }
              }}
              className="w-full h-6 rounded border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 font-semibold"
            >
              Hizalama Kareleri (Tüm Katmanlar)
            </button>
          </div>
        )}
      </section>

      {/* 4. Kesim Katmanları */}
      <section className="rounded-xl border border-border bg-surface/60 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-accent" />
            Kesim Katmanları
          </span>
          <button
            type="button"
            onClick={() => createCustomLayer(`Katman ${layers.length}`)}
            className="h-6 px-2 rounded-md border border-border bg-panel hover:border-accent text-[10px] text-text flex items-center gap-1"
          >
            <Plus className="w-3 h-3" />
            <span>Ekle</span>
          </button>
        </div>

        <div className="rounded-lg border border-border bg-panel divide-y divide-border/60 max-h-[240px] overflow-y-auto">
          {layers.map((layer) => {
            const count = layerCounts.get(layer.id) ?? 0;
            const isFocused = focusedLayer?.id === layer.id;
            const spd = layer.vinylSpeed ?? Math.max(1, Math.round(layer.speedMmMin / 60));
            const force = layer.vinylForce ?? 18;
            return (
              <div
                key={layer.id}
                onClick={(e) => {
                  setFocusedLayerId(layer.id);
                  setActiveLayerId(layer.id);
                  if (e.shiftKey) {
                    selectShapes(shapes.filter((s) => s.layerId === layer.id).map((s) => s.id));
                  }
                }}
                onDoubleClick={() => openCutSettings(layer.id)}
                className={`px-2 py-1.5 flex items-center gap-1.5 cursor-pointer text-[10px] ${
                  isFocused ? "bg-accent/10" : "hover:bg-surface/60"
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-sm border border-black/25 shrink-0"
                  style={{ backgroundColor: layer.swatchColor }}
                />
                <span className="truncate font-medium text-text flex-1">
                  {layer.name} <span className="font-mono text-muted">({count})</span>
                </span>
                {!layer.isToolLayer && (
                  <span className="font-mono text-[9px] text-muted whitespace-nowrap">
                    T{layer.vinylToolHolder ?? 1}·V{spd}·F{force}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    updateLayer(layer.id, { visible: !layer.visible });
                  }}
                  className="text-muted hover:text-text"
                >
                  {layer.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3 opacity-40" />}
                </button>
                {!layer.isToolLayer && (
                  <input
                    type="checkbox"
                    checked={layer.output}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateLayer(layer.id, { output: e.target.checked })}
                    className="accent-[var(--lc-accent)] w-3 h-3"
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    reorderLayer(layer.id, "up");
                  }}
                  className="text-muted hover:text-text"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    reorderLayer(layer.id, "down");
                  }}
                  className="text-muted hover:text-text"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        {focusedLayer && !focusedLayer.isToolLayer && (
          <div className="p-2 rounded-lg border border-border bg-panel space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-text truncate">{focusedLayer.name}</span>
              <div className="flex items-center gap-1">
                {selectedShapeIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => moveSelectedToLayer(focusedLayer.id)}
                    className="h-5 px-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-700 text-[9px] font-medium"
                  >
                    Seçimi Ata
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openCutSettings(focusedLayer.id)}
                  className="h-5 px-1.5 rounded border border-border bg-bg hover:border-accent text-[9px] text-accent flex items-center gap-0.5"
                >
                  <Settings2 className="w-2.5 h-2.5" />
                  <span>Detay</span>
                </button>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-1 text-[9px]">
              <label className="space-y-0.5">
                <span className="text-muted">Yuva</span>
                <select
                  value={focusedLayer.vinylToolHolder ?? 1}
                  onChange={(e) => updateLayer(focusedLayer.id, { vinylToolHolder: Number(e.target.value) as 1 | 2 })}
                  className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text"
                >
                  <option value={1}>T1</option>
                  <option value={2}>T2</option>
                </select>
              </label>
              <label className="space-y-0.5">
                <span className="text-muted">Kuvvet</span>
                <NumericInput min={1} max={40} value={focusedLayer.vinylForce ?? 18} onChange={(v) => updateLayer(focusedLayer.id, { vinylForce: Math.round(v) })} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text" />
              </label>
              <label className="space-y-0.5">
                <span className="text-muted">Hız</span>
                <NumericInput min={1} max={30} value={focusedLayer.vinylSpeed ?? 12} onChange={(v) => updateLayer(focusedLayer.id, { vinylSpeed: Math.round(v) })} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text" />
              </label>
              <label className="space-y-0.5">
                <span className="text-muted">Paso</span>
                <NumericInput min={1} max={10} value={focusedLayer.passes} onChange={(v) => updateLayer(focusedLayer.id, { passes: Math.max(1, Math.round(v)) })} className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text" />
              </label>
            </div>
          </div>
        )}
      </section>
    </aside>
  );
}
