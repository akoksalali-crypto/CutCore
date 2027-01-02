import { useMemo, useRef, useState } from "react";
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
  LayoutGrid,
  Move,
  Palette,
  PenTool,
  Pin,
  Plus,
  Printer,
  RotateCcw,
  RotateCw,
  ScanLine,
  Scissors,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wrench,
  X,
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
import {
  CUTTING_MAT_KIND_LABELS,
  CUTTING_MAT_PRESETS,
  findCuttingMatPreset,
} from "../utils/cuttingMatVisual";
import {
  BUILTIN_FILL_PATTERNS,
  DEFAULT_GRADIENT_FILL,
  DEFAULT_PATTERN_FILL,
  DEFAULT_SOLID_FILL,
  GRADIENT_FILL_PRESETS,
  SOLID_FILL_SWATCHES,
  getPatternPreviewDataUrl,
  isFillableShape,
  resizeImageFileToPatternDataUrl,
} from "../utils/shapeFillPatterns";
import {
  computeRegistrationMarksLayout,
  countShapesInForbiddenZones,
} from "../utils/registrationMarks";
import {
  DEFAULT_SKETCH_FILL,
  SKETCH_FILL_PATTERNS,
  buildReleasedSketchVectorShape,
  shapeToLocalClosedPolylines,
} from "../utils/sketchFill";
import { DockablePanelCard } from "./DockablePanelCard";
import { NumericInput } from "./NumericInput";
import type { ImageShape, ShapeFillStyle, ShapeSketchFill, SketchFillPattern, VectorShape } from "../types";

const PANEL_LAYOUT_KEY = "cutcore-right-panel-layout-v1";
const PANEL_LABELS: Record<string, string> = {
  workspace: "Mat & Alan",
  regmarks: "Hizalama İşaretleri",
  image: "Görsel & Sticker",
  fill: "Dolgu Stili",
  sketch: "Çizim & Sketch",
  vinyl_tools: "Vinil Araçlar",
  layers: "Katmanlar",
};

interface PanelLayoutState {
  collapsed: Record<string, boolean>;
  floating: Record<string, boolean>;
  positions: Record<string, { x: number; y: number }>;
  zOrder: string[];
}

function loadPanelLayout(): PanelLayoutState {
  const defaults: PanelLayoutState = {
    collapsed: { regmarks: true, sketch: true, vinyl_tools: true },
    floating: {},
    positions: {},
    zOrder: [],
  };
  try {
    const raw = localStorage.getItem(PANEL_LAYOUT_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PanelLayoutState>;
    return {
      collapsed: { ...defaults.collapsed, ...(parsed.collapsed ?? {}) },
      floating: parsed.floating ?? {},
      positions: parsed.positions ?? {},
      zOrder: Array.isArray(parsed.zOrder) ? parsed.zOrder : [],
    };
  } catch {
    return defaults;
  }
}

function savePanelLayout(layout: PanelLayoutState): void {
  try {
    localStorage.setItem(PANEL_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // ignore storage errors
  }
}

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
    cuttingMatId,
    setCuttingMatId,
    showCuttingMat,
    setShowCuttingMat,
    registrationMarks,
    setRegistrationMarks,
    resetRegistrationMarks,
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
    updateShapeSilent,
    patternPanMode,
    setPatternPanMode,
    setCropImageShapeId,
    setEraseColorShapeId,
    setTraceModalOpen,
    addShapes,
    deleteSelectedShape,
    pushToast,
  } = useAppStore();

  const [labelFillOrder, setLabelFillOrder] = useState<LabelFillOrder>("block");
  const [stickerCutMode, setStickerCutMode] = useState<StickerCutMode>("kiss_die");
  const [stickerBorderMm, setStickerBorderMm] = useState(2.0);
  const [stickerDieExtraMm, setStickerDieExtraMm] = useState(2.0);
  const [stickerRemoveHoles, setStickerRemoveHoles] = useState(true);
  const [busySticker, setBusySticker] = useState(false);
  const [busyTrim, setBusyTrim] = useState(false);
  const [busyMask, setBusyMask] = useState(false);
  const [keepMaskCutLine, setKeepMaskCutLine] = useState(true);
  const [regMoreOpen, setRegMoreOpen] = useState(false);
  const [panelLayout, setPanelLayout] = useState<PanelLayoutState>(() => loadPanelLayout());
  const updatePanelLayout = (fn: (prev: PanelLayoutState) => PanelLayoutState) => {
    setPanelLayout((prev) => {
      const next = fn(prev);
      savePanelLayout(next);
      return next;
    });
  };
  const togglePanelCollapse = (id: string) =>
    updatePanelLayout((prev) => ({
      ...prev,
      collapsed: { ...prev.collapsed, [id]: !prev.collapsed[id] },
    }));
  const togglePanelFloat = (id: string) =>
    updatePanelLayout((prev) => {
      const nextFloat = !prev.floating[id];
      const nextPos = { ...prev.positions };
      if (nextFloat && !nextPos[id]) {
        const floatCount = Object.values(prev.floating).filter(Boolean).length;
        const baseX = Math.max(24, window.innerWidth - 340 - 300 - (floatCount % 3) * 26);
        const baseY = Math.max(56, 72 + (floatCount % 4) * 32);
        nextPos[id] = { x: baseX, y: baseY };
      }
      const nextZ = nextFloat
        ? [...prev.zOrder.filter((z) => z !== id), id]
        : prev.zOrder.filter((z) => z !== id);
      return {
        ...prev,
        floating: { ...prev.floating, [id]: nextFloat },
        positions: nextPos,
        zOrder: nextZ,
        collapsed: nextFloat ? { ...prev.collapsed, [id]: false } : prev.collapsed,
      };
    });
  const focusFloatingPanel = (id: string) =>
    updatePanelLayout((prev) => ({
      ...prev,
      zOrder: [...prev.zOrder.filter((z) => z !== id), id],
    }));
  const moveFloatingPanel = (id: string, pos: { x: number; y: number }) =>
    updatePanelLayout((prev) => ({
      ...prev,
      positions: { ...prev.positions, [id]: pos },
    }));
  const dockAllPanels = () =>
    updatePanelLayout((prev) => ({ ...prev, floating: {}, zOrder: [] }));
  const getPanelZ = (id: string) => {
    const idx = panelLayout.zOrder.indexOf(id);
    return 35 + Math.min(9, idx >= 0 ? idx : 0);
  };
  const floatingIds = Object.keys(panelLayout.floating).filter((k) => panelLayout.floating[k]);
  const [_fillTabOverride, setFillTabOverride] = useState<"none" | "solid" | "gradient" | "pattern">("none");
  const patternFileRef = useRef<HTMLInputElement | null>(null);
  const fillSliderPreRef = useRef<Array<{ id: string; fillStyle: ShapeFillStyle | undefined }> | null>(null);
  const sketchReqRef = useRef(0);
  const sketchTimerRef = useRef<number | null>(null);
  const [busySketch, setBusySketch] = useState(false);
  const patternThumbs = useMemo(
    () =>
      BUILTIN_FILL_PATTERNS.map((p) => ({
        ...p,
        url: getPatternPreviewDataUrl(p.id),
      })),
    [],
  );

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

  const fillableSelected = shapes.filter(
    (s): s is Exclude<typeof s, { type: "line" } | { type: "image" }> =>
      selectedShapeIds.includes(s.id) && !s.locked && isFillableShape(s),
  );
  const primaryFillable = fillableSelected[0] ?? null;
  const activeFillStyle = primaryFillable?.fillStyle;
  const isFilled = Boolean(activeFillStyle && activeFillStyle.kind !== "none");
  const effectiveFillTab: "none" | "solid" | "gradient" | "pattern" =
    activeFillStyle?.kind === "solid" ||
    activeFillStyle?.kind === "gradient" ||
    activeFillStyle?.kind === "pattern"
      ? activeFillStyle.kind
      : "none";

  const applyFillToSelected = (
    next: ShapeFillStyle | undefined | ((cur: ShapeFillStyle | undefined) => ShapeFillStyle),
    silent = false,
  ) => {
    if (fillableSelected.length === 0) return;
    if (silent && !fillSliderPreRef.current) {
      fillSliderPreRef.current = fillableSelected.map((sh) => ({ id: sh.id, fillStyle: sh.fillStyle }));
    }
    for (const sh of fillableSelected) {
      const value = typeof next === "function" ? next(sh.fillStyle) : next;
      if (silent) {
        updateShapeSilent(sh.id, { fillStyle: value });
      } else {
        updateShape(sh.id, { fillStyle: value });
      }
    }
    if (!next && patternPanMode) {
      setPatternPanMode(false);
    }
  };

  const commitFillSlider = () => {
    const pre = fillSliderPreRef.current;
    fillSliderPreRef.current = null;
    if (!pre) return;
    const latest = useAppStore.getState().shapes;
    for (const item of pre) {
      const cur = latest.find((s) => s.id === item.id);
      if (cur && cur.type !== "line" && cur.type !== "image") {
        const finalFill = cur.fillStyle;
        updateShapeSilent(item.id, { fillStyle: item.fillStyle });
        updateShape(item.id, { fillStyle: finalFill });
      }
    }
  };

  const activeSketchFill: ShapeSketchFill | undefined = primaryFillable?.sketchFill;

  const regenerateSketchForTargets = (
    targets: Array<Exclude<typeof shapes[number], { type: "line" } | { type: "image" }>>,
    cfg: Omit<ShapeSketchFill, "localPaths" | "generatedWidthMm" | "generatedHeightMm">,
    commit = false,
  ) => {
    if (cfg.pattern === "none") {
      for (const sh of targets) {
        if (commit) updateShape(sh.id, { sketchFill: undefined });
        else updateShapeSilent(sh.id, { sketchFill: undefined });
      }
      return;
    }
    const reqId = ++sketchReqRef.current;
    if (sketchTimerRef.current !== null) {
      window.clearTimeout(sketchTimerRef.current);
    }
    sketchTimerRef.current = window.setTimeout(() => {
      setBusySketch(true);
      void Promise.all(
        targets.map(async (sh) => {
          const polys = shapeToLocalClosedPolylines(sh);
          if (polys.length === 0 || cfg.pattern === "none") return;
          const res = await tauriApi.generateSketchFill({
            paths: polys,
            pattern: cfg.pattern,
            spacingMm: Math.max(0.3, cfg.spacingMm),
            angleDeg: cfg.angleDeg,
            insetMm: Math.max(0, cfg.insetMm),
          });
          if (reqId !== sketchReqRef.current) return;
          const nextSf: ShapeSketchFill = {
            ...cfg,
            localPaths: res.paths,
            generatedWidthMm: sh.width,
            generatedHeightMm: sh.height,
          };
          if (commit) updateShape(sh.id, { sketchFill: nextSf });
          else updateShapeSilent(sh.id, { sketchFill: nextSf });
        }),
      )
        .catch((err) => {
          if (reqId === sketchReqRef.current) {
            pushToast("error", `Sketch dolgu hatası: ${errorToText(err)}`);
          }
        })
        .finally(() => {
          if (reqId === sketchReqRef.current) setBusySketch(false);
        });
    }, 90);
  };

  const applySketchPatch = (
    patch: Partial<ShapeSketchFill>,
    commit = false,
  ) => {
    if (fillableSelected.length === 0) return;
    const base = primaryFillable?.sketchFill ?? DEFAULT_SKETCH_FILL;
    const nextCfg = {
      pattern: patch.pattern ?? base.pattern,
      spacingMm: patch.spacingMm ?? base.spacingMm,
      angleDeg: patch.angleDeg ?? base.angleDeg,
      insetMm: patch.insetMm ?? base.insetMm,
    };
    for (const sh of fillableSelected) {
      if (nextCfg.pattern === "none") {
        updateShape(sh.id, { sketchFill: undefined });
      } else {
        updateShapeSilent(sh.id, {
          sketchFill: {
            ...(sh.sketchFill ?? {}),
            ...nextCfg,
          },
        });
      }
    }
    if (nextCfg.pattern !== "none") {
      regenerateSketchForTargets(fillableSelected, nextCfg, commit);
    }
  };

  const handleReleaseSketchEffects = () => {
    const drawLayerId =
      layers.find((l) => l.id === "layer-draw" || l.name.toLowerCase().includes("çizim"))?.id ??
      primaryFillable?.layerId ??
      "layer-cut";
    const released: VectorShape[] = [];
    for (const sh of fillableSelected) {
      const vec = buildReleasedSketchVectorShape(sh, createShapeId("sketch"), drawLayerId);
      if (vec) released.push(vec);
    }
    if (released.length === 0) {
      pushToast("info", "Ayırılacak aktif sketch dolgusu bulunamadı.");
      return;
    }
    for (const sh of fillableSelected) {
      if (sh.sketchFill) updateShape(sh.id, { sketchFill: undefined });
    }
    addShapes(released, true);
    pushToast("success", `${released.length} sketch dolgusu bağımsız vektör yoluna ayrıldı.`);
  };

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

  const focusedLayer = layers.find((l) => l.id === activeLayerId) ?? layers[0] ?? null;

  const selectedLayerIds = useMemo(() => {
    const idSet = new Set(selectedShapeIds);
    const out = new Set<string>();
    for (const sh of shapes) {
      if (idSet.has(sh.id)) out.add(sh.layerId);
    }
    return out;
  }, [shapes, selectedShapeIds]);

  const layerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const sh of shapes) map.set(sh.layerId, (map.get(sh.layerId) ?? 0) + 1);
    return map;
  }, [shapes]);

  const activeMatPreset = useMemo(
    () => findCuttingMatPreset(cuttingMatId, workWidthMm, workHeightMm),
    [cuttingMatId, workWidthMm, workHeightMm],
  );
  const currentMatId =
    activeMatPreset &&
    Math.abs(activeMatPreset.w - workWidthMm) < 0.5 &&
    Math.abs(activeMatPreset.h - workHeightMm) < 0.5
      ? activeMatPreset.id
      : "custom";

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

  const regZoneWarningCount = useMemo(() => {
    if (!registrationMarks.enabled || shapes.length === 0) return 0;
    const sheetBounds = workspaceMaterial.enabled
      ? { minX: matBounds.minX, minY: matBounds.minY, maxX: matBounds.maxX, maxY: matBounds.maxY }
      : { minX: 0, minY: 0, maxX: workWidthMm, maxY: workHeightMm };
    const layout = computeRegistrationMarksLayout(sheetBounds, registrationMarks);
    const vis = new Set(layers.filter((l) => l.visible).map((l) => l.id));
    return countShapesInForbiddenZones(shapes, vis, layout);
  }, [registrationMarks, shapes, layers, workspaceMaterial.enabled, matBounds, workWidthMm, workHeightMm]);

  return (
    <aside className="w-[320px] shrink-0 bg-panel border-l border-border flex flex-col overflow-y-auto p-3 space-y-3 text-xs">
      {/* Yüzen panel geri çağırma çubuğu */}
      {floatingIds.length > 0 && (
        <div className="rounded-lg border border-accent/35 bg-accent/5 p-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-semibold text-accent">Yüzen Paneller ({floatingIds.length})</span>
            <button
              type="button"
              onClick={dockAllPanels}
              className="text-muted hover:text-text underline"
            >
              Tümünü Sabitle
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {floatingIds.map((fid) => (
              <button
                key={fid}
                type="button"
                onClick={() => togglePanelFloat(fid)}
                className="h-5 px-1.5 rounded border border-border bg-panel hover:border-accent text-[10px] text-text flex items-center gap-1"
                title="Sağ panele geri sabitle"
              >
                <Pin className="w-2.5 h-2.5 text-accent" />
                <span>{PANEL_LABELS[fid] ?? fid}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 1. Mat & Çalışma Alanı */}
      <DockablePanelCard
        id="workspace"
        title="Mat & Çalışma Alanı"
        icon={<LayoutGrid className="w-3.5 h-3.5 text-accent" />}
        accentClass="text-muted"
        collapsed={Boolean(panelLayout.collapsed.workspace)}
        onToggleCollapse={() => togglePanelCollapse("workspace")}
        floating={Boolean(panelLayout.floating.workspace)}
        onToggleFloat={() => togglePanelFloat("workspace")}
        position={panelLayout.positions.workspace ?? { x: 40, y: 80 }}
        onMovePosition={(pos) => moveFloatingPanel("workspace", pos)}
        zIndex={getPanelZ("workspace")}
        onFocusFloat={() => focusFloatingPanel("workspace")}
        headerRight={
          <label className="flex items-center gap-1 text-[10px] text-text cursor-pointer mr-0.5">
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
            <span>HTV</span>
          </label>
        }
      >
        <select
          value={currentMatId}
          onChange={(e) => {
            const found = CUTTING_MAT_PRESETS.find((p) => p.id === e.target.value);
            if (!found) return;
            setCuttingMatId(found.id);
          }}
          className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
        >
          {CUTTING_MAT_PRESETS.map((p) => (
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

        {activeMatPreset && (
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-panel border border-border text-text font-medium">
              <span
                className="w-2.5 h-2.5 rounded-sm border border-black/25 shrink-0"
                style={{ backgroundColor: activeMatPreset.swatchHex }}
              />
              <span>{CUTTING_MAT_KIND_LABELS[activeMatPreset.kind]}</span>
              <span className="text-muted">· {activeMatPreset.gridUnit === "inch" ? 'inç' : 'mm'}</span>
            </span>
            <label className="flex items-center gap-1.5 text-muted hover:text-text cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showCuttingMat}
                onChange={(e) => setShowCuttingMat(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Mat Görseli</span>
            </label>
          </div>
        )}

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
      </DockablePanelCard>

      {/* 1.5. Hizalama İşaretleri (Print & Cut — Tasarım Tuvaliyle Senkron) */}
      <DockablePanelCard
        id="regmarks"
        title="Hizalama İşaretleri"
        icon={<Printer className="w-3.5 h-3.5 text-rose-500" />}
        badge={registrationMarks.enabled ? "Açık" : null}
        accentClass={registrationMarks.enabled ? "text-text" : "text-muted"}
        cardClass={registrationMarks.enabled ? "border-rose-500/40 bg-rose-500/5" : "border-border bg-surface/60"}
        collapsed={Boolean(panelLayout.collapsed.regmarks)}
        onToggleCollapse={() => togglePanelCollapse("regmarks")}
        floating={Boolean(panelLayout.floating.regmarks)}
        onToggleFloat={() => togglePanelFloat("regmarks")}
        position={panelLayout.positions.regmarks ?? { x: 80, y: 110 }}
        onMovePosition={(pos) => moveFloatingPanel("regmarks", pos)}
        zIndex={getPanelZ("regmarks")}
        onFocusFloat={() => focusFloatingPanel("regmarks")}
      >
        <label className="flex items-center gap-2 text-[11px] font-medium text-text cursor-pointer select-none">
          <input
            type="checkbox"
            checked={registrationMarks.enabled}
            onChange={(e) => setRegistrationMarks({ enabled: e.target.checked })}
            className="rounded accent-rose-500"
          />
          <span>Hizalama İşaretlerini Etkinleştir</span>
        </label>

        <div className="space-y-2 text-[11px]">
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                { id: "silhouette_3", label: "Silhouette 3 Köşe" },
                { id: "four_corner", label: "4 Köşe" },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setRegistrationMarks({ style: st.id })}
                className={`h-6 rounded border text-[10px] font-medium ${
                  registrationMarks.style === st.id
                    ? "border-rose-500 bg-rose-500/15 text-rose-700 font-semibold"
                    : "border-border bg-panel text-muted hover:text-text"
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-muted">
              <span>Uzunluk</span>
              <span className="font-mono text-text">{registrationMarks.lengthMm.toFixed(1)} mm</span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={5}
                max={35}
                step={0.5}
                value={registrationMarks.lengthMm}
                onChange={(e) => setRegistrationMarks({ lengthMm: Number(e.target.value) })}
                className="flex-1 accent-rose-500"
              />
              <NumericInput
                min={5}
                max={40}
                step={0.5}
                value={registrationMarks.lengthMm}
                onChange={(v) => setRegistrationMarks({ lengthMm: v })}
                className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-muted">
              <span>Kalınlık</span>
              <span className="font-mono text-text">{registrationMarks.thicknessMm.toFixed(2)} mm</span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={0.3}
                max={1.5}
                step={0.05}
                value={registrationMarks.thicknessMm}
                onChange={(e) => setRegistrationMarks({ thicknessMm: Number(e.target.value) })}
                className="flex-1 accent-rose-500"
              />
              <NumericInput
                min={0.3}
                max={1.5}
                step={0.05}
                value={registrationMarks.thicknessMm}
                onChange={(v) => setRegistrationMarks({ thicknessMm: v })}
                className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-muted">
              <span>Ek / Kenar Payı</span>
              <span className="font-mono text-text">{registrationMarks.insetMm.toFixed(1)} mm</span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={6}
                max={35}
                step={0.5}
                value={registrationMarks.insetMm}
                onChange={(e) =>
                  setRegistrationMarks({
                    insetMm: Number(e.target.value),
                    bottomInsetMm: Number(e.target.value),
                  })
                }
                className="flex-1 accent-rose-500"
              />
              <NumericInput
                min={6}
                max={40}
                step={0.5}
                value={registrationMarks.insetMm}
                onChange={(v) => setRegistrationMarks({ insetMm: v, bottomInsetMm: v })}
                className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setRegMoreOpen((v) => !v)}
            className="flex items-center gap-1 text-[10px] text-muted hover:text-text font-medium"
          >
            {regMoreOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            <span>Daha Fazla Ayar</span>
          </button>
          {regMoreOpen && (
            <div className="space-y-1 pl-2 border-l-2 border-border">
              <div className="flex items-center justify-between text-[10px] text-muted">
                <span>Alt Kenar Payı</span>
                <span className="font-mono text-text">{registrationMarks.bottomInsetMm.toFixed(1)} mm</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="range"
                  min={6}
                  max={45}
                  step={0.5}
                  value={registrationMarks.bottomInsetMm}
                  onChange={(e) => setRegistrationMarks({ bottomInsetMm: Number(e.target.value) })}
                  className="flex-1 accent-rose-500"
                />
                <NumericInput
                  min={6}
                  max={50}
                  step={0.5}
                  value={registrationMarks.bottomInsetMm}
                  onChange={(v) => setRegistrationMarks({ bottomInsetMm: v })}
                  className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
                />
              </div>
            </div>
          )}

          {registrationMarks.enabled && regZoneWarningCount > 0 && (
            <div className="rounded-md px-2 py-1 text-[10px] font-medium border border-amber-500/60 bg-amber-500/10 text-amber-700">
              {regZoneWarningCount} nesne taralı sensör yasak bölgesine taşıyor.
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={resetRegistrationMarks}
              className="h-7 rounded-md border border-border bg-panel hover:border-accent text-[10px] text-text flex items-center justify-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Varsayılanlar</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveWorkspaceTab("printcut")}
              className="h-7 rounded-md border border-rose-500/50 bg-rose-500/10 hover:bg-rose-500/20 text-[10px] font-semibold text-rose-700 flex items-center justify-center gap-1"
            >
              <Printer className="w-3 h-3" />
              <span>Yazdır</span>
            </button>
          </div>

          <div className="pt-1.5 border-t border-border/60 space-y-1.5">
            <label className="flex items-center gap-2 text-[11px] text-text cursor-pointer select-none">
              <input
                type="checkbox"
                checked={registrationMarks.bleedEnabled}
                onChange={(e) => setRegistrationMarks({ bleedEnabled: e.target.checked })}
                className="rounded accent-rose-500"
              />
              <span>Taşmayı Etkinleştir (Bleed)</span>
            </label>
            {registrationMarks.bleedEnabled && (
              <div className="flex items-center gap-1.5">
                <input
                  type="range"
                  min={0.1}
                  max={5.0}
                  step={0.1}
                  value={registrationMarks.bleedMm}
                  onChange={(e) => setRegistrationMarks({ bleedMm: Number(e.target.value) })}
                  className="flex-1 accent-rose-500"
                />
                <NumericInput
                  min={0.1}
                  max={5.0}
                  step={0.1}
                  value={registrationMarks.bleedMm}
                  onChange={(v) => setRegistrationMarks({ bleedMm: v })}
                  className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
                />
              </div>
            )}
          </div>
        </div>
      </DockablePanelCard>

      {/* 2. Seçili Görsel Araçları */}
      {selectedImage && (
        <DockablePanelCard
          id="image"
          title="Görsel & Sticker"
          icon={<ImageIcon className="w-3.5 h-3.5 text-accent" />}
          accentClass="text-accent"
          cardClass="border-accent/40 bg-accent/5"
          collapsed={Boolean(panelLayout.collapsed.image)}
          onToggleCollapse={() => togglePanelCollapse("image")}
          floating={Boolean(panelLayout.floating.image)}
          onToggleFloat={() => togglePanelFloat("image")}
          position={panelLayout.positions.image ?? { x: 110, y: 140 }}
          onMovePosition={(pos) => moveFloatingPanel("image", pos)}
          zIndex={getPanelZ("image")}
          onFocusFloat={() => focusFloatingPanel("image")}
          headerRight={
            <span className="text-[10px] font-mono text-muted mr-0.5">
              {selectedImage.width.toFixed(0)}×{selectedImage.height.toFixed(0)}
            </span>
          }
        >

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
        </DockablePanelCard>
      )}

      {/* 2.5. Dolgu Stili (Düz Renk / Gradyan / Desen) */}
      {fillableSelected.length > 0 && primaryFillable && (
        <DockablePanelCard
          id="fill"
          title="Dolgu Stili"
          icon={<Palette className="w-3.5 h-3.5 text-emerald-600" />}
          accentClass="text-emerald-700"
          cardClass="border-emerald-500/40 bg-emerald-500/5"
          collapsed={Boolean(panelLayout.collapsed.fill)}
          onToggleCollapse={() => togglePanelCollapse("fill")}
          floating={Boolean(panelLayout.floating.fill)}
          onToggleFloat={() => togglePanelFloat("fill")}
          position={panelLayout.positions.fill ?? { x: 140, y: 120 }}
          onMovePosition={(pos) => moveFloatingPanel("fill", pos)}
          zIndex={getPanelZ("fill")}
          onFocusFloat={() => focusFloatingPanel("fill")}
          headerRight={
            activeFillStyle && activeFillStyle.kind !== "none" ? (
              <button
                type="button"
                onClick={() => applyFillToSelected(undefined)}
                className="h-5 px-1.5 rounded border border-border bg-panel hover:border-rose-500 text-[10px] text-rose-600 flex items-center gap-0.5 mr-0.5"
                title="Dolguyu temizle"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            ) : undefined
          }
        >

          {/* 4 Sekme: İçi Boş / Düz Renk / Gradyan / Desen */}
          <div className="grid grid-cols-4 gap-1">
            {(
              [
                { id: "none", label: "İçi Boş" },
                { id: "solid", label: "Düz" },
                { id: "gradient", label: "Gradyan" },
                { id: "pattern", label: "Desen" },
              ] as const
            ).map((tab) => {
              const active = effectiveFillTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFillTabOverride(tab.id);
                    if (tab.id === "none") {
                      applyFillToSelected(undefined);
                    } else if (tab.id === "solid") {
                      applyFillToSelected((cur) => ({
                        ...DEFAULT_SOLID_FILL,
                        ...(cur?.kind === "solid" ? cur : {}),
                        transparencyPct: cur?.transparencyPct ?? 0,
                        kind: "solid",
                      }));
                    } else if (tab.id === "gradient") {
                      applyFillToSelected((cur) => ({
                        ...DEFAULT_GRADIENT_FILL,
                        ...(cur?.kind === "gradient" ? cur : {}),
                        transparencyPct: cur?.transparencyPct ?? 0,
                        kind: "gradient",
                      }));
                    } else {
                      applyFillToSelected((cur) => ({
                        ...DEFAULT_PATTERN_FILL,
                        ...(cur?.kind === "pattern" ? cur : {}),
                        transparencyPct: cur?.transparencyPct ?? 0,
                        kind: "pattern",
                      }));
                    }
                  }}
                  className={`h-7 rounded-md border text-[10px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                      : "border-border bg-panel text-muted hover:text-text"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {!isFilled && (
            <div className="text-[10px] text-muted bg-panel/60 border border-border/60 rounded-md px-2 py-1.5">
              İçi boş — baskıda yalnızca dış kontur kullanılır, iç alan doldurulmaz.
            </div>
          )}

          {/* Düz Renk Sekmesi */}
          {isFilled && effectiveFillTab === "solid" && (
            <div className="space-y-2">
              <div className="grid grid-cols-8 gap-1">
                {SOLID_FILL_SWATCHES.map((sw) => {
                  const sel =
                    activeFillStyle?.kind === "solid" &&
                    (activeFillStyle.colorHex || "").toUpperCase() === sw.hex.toUpperCase();
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      title={sw.label}
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...DEFAULT_SOLID_FILL,
                          transparencyPct: cur?.transparencyPct ?? 0,
                          colorHex: sw.hex,
                        }))
                      }
                      style={{ backgroundColor: sw.hex }}
                      className={`h-5 rounded border transition-transform ${
                        sel ? "border-emerald-600 ring-2 ring-emerald-400 scale-105" : "border-border/80"
                      }`}
                    />
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={activeFillStyle?.colorHex || DEFAULT_SOLID_FILL.colorHex}
                  onChange={(e) =>
                    applyFillToSelected(
                      (cur) => ({
                        ...DEFAULT_SOLID_FILL,
                        transparencyPct: cur?.transparencyPct ?? 0,
                        colorHex: e.target.value,
                      }),
                      true,
                    )
                  }
                  onBlur={commitFillSlider}
                  className="w-8 h-6 rounded border border-border bg-panel cursor-pointer"
                />
                <span className="text-[11px] font-mono text-muted uppercase">
                  {activeFillStyle?.colorHex || DEFAULT_SOLID_FILL.colorHex}
                </span>
              </div>
            </div>
          )}

          {/* Gradyan Sekmesi */}
          {effectiveFillTab === "gradient" && (
            <div className="space-y-2">
              <div className="grid grid-cols-4 gap-1">
                {GRADIENT_FILL_PRESETS.map((gp) => (
                  <button
                    key={gp.id}
                    type="button"
                    title={gp.label}
                    onClick={() =>
                      applyFillToSelected((cur) => ({
                        kind: "gradient",
                        transparencyPct: cur?.transparencyPct ?? 0,
                        gradientType: gp.type,
                        gradientColor1: gp.color1,
                        gradientColor2: gp.color2,
                        gradientAngleDeg: gp.angleDeg,
                      }))
                    }
                    style={{
                      background:
                        gp.type === "radial"
                          ? `radial-gradient(circle, ${gp.color1}, ${gp.color2})`
                          : `linear-gradient(${gp.angleDeg}deg, ${gp.color1}, ${gp.color2})`,
                    }}
                    className="h-6 rounded border border-border/80 hover:scale-[1.03] transition-transform"
                  />
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(["linear", "radial"] as const).map((gt) => (
                  <button
                    key={gt}
                    type="button"
                    onClick={() =>
                      applyFillToSelected((cur) => ({
                        ...DEFAULT_GRADIENT_FILL,
                        ...(cur?.kind === "gradient" ? cur : {}),
                        gradientType: gt,
                      }))
                    }
                    className={`h-6 rounded border text-[10px] ${
                      (activeFillStyle?.gradientType || "linear") === gt
                        ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                        : "border-border bg-panel text-muted"
                    }`}
                  >
                    {gt === "linear" ? "Doğrusal" : "Dairesel"}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-[10px] text-muted">
                  <span>1</span>
                  <input
                    type="color"
                    value={activeFillStyle?.gradientColor1 || "#7C3AED"}
                    onChange={(e) =>
                      applyFillToSelected(
                        (cur) => ({
                          ...DEFAULT_GRADIENT_FILL,
                          ...(cur?.kind === "gradient" ? cur : {}),
                          gradientColor1: e.target.value,
                        }),
                        true,
                      )
                    }
                    onBlur={commitFillSlider}
                    className="w-7 h-5 rounded border border-border bg-panel cursor-pointer"
                  />
                </label>
                <label className="flex items-center gap-1 text-[10px] text-muted">
                  <span>2</span>
                  <input
                    type="color"
                    value={activeFillStyle?.gradientColor2 || "#10B981"}
                    onChange={(e) =>
                      applyFillToSelected(
                        (cur) => ({
                          ...DEFAULT_GRADIENT_FILL,
                          ...(cur?.kind === "gradient" ? cur : {}),
                          gradientColor2: e.target.value,
                        }),
                        true,
                      )
                    }
                    onBlur={commitFillSlider}
                    className="w-7 h-5 rounded border border-border bg-panel cursor-pointer"
                  />
                </label>
                {(activeFillStyle?.gradientType || "linear") === "linear" && (
                  <label className="flex-1 flex items-center gap-1 text-[10px] text-muted">
                    <span className="font-mono shrink-0">{Math.round(activeFillStyle?.gradientAngleDeg ?? 45)}°</span>
                    <input
                      type="range"
                      min={0}
                      max={360}
                      step={5}
                      value={activeFillStyle?.gradientAngleDeg ?? 45}
                      onChange={(e) =>
                        applyFillToSelected(
                          (cur) => ({
                            ...DEFAULT_GRADIENT_FILL,
                            ...(cur?.kind === "gradient" ? cur : {}),
                            gradientAngleDeg: Number(e.target.value),
                          }),
                          true,
                        )
                      }
                      onPointerUp={commitFillSlider}
                      onKeyUp={commitFillSlider}
                      className="flex-1 accent-emerald-500"
                    />
                  </label>
                )}
              </div>
            </div>
          )}

          {/* Desen Sekmesi */}
          {effectiveFillTab === "pattern" && (
            <div className="space-y-2">
              <div className="grid grid-cols-5 gap-1">
                {patternThumbs.map((pat) => {
                  const sel =
                    activeFillStyle?.kind === "pattern" &&
                    !activeFillStyle.patternDataUrl &&
                    (activeFillStyle.patternId || "chevron_blue") === pat.id;
                  return (
                    <button
                      key={pat.id}
                      type="button"
                      title={pat.label}
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...DEFAULT_PATTERN_FILL,
                          ...(cur?.kind === "pattern" ? cur : {}),
                          kind: "pattern",
                          patternId: pat.id,
                          patternDataUrl: undefined,
                        }))
                      }
                      className={`h-8 rounded border overflow-hidden transition-transform ${
                        sel ? "border-emerald-600 ring-2 ring-emerald-400 scale-[1.04]" : "border-border hover:border-accent"
                      }`}
                    >
                      {pat.url && (
                        <img
                          src={pat.url}
                          alt={pat.label}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <input
                ref={patternFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void resizeImageFileToPatternDataUrl(file, 512)
                    .then((url) => {
                      applyFillToSelected((cur) => ({
                        ...DEFAULT_PATTERN_FILL,
                        ...(cur?.kind === "pattern" ? cur : {}),
                        kind: "pattern",
                        patternId: "custom",
                        patternDataUrl: url,
                      }));
                      pushToast("success", "Özel desen uygulandı.");
                    })
                    .catch((err) => pushToast("error", errorToText(err)));
                }}
              />
              <button
                type="button"
                onClick={() => patternFileRef.current?.click()}
                className="w-full h-7 rounded-md border border-dashed border-emerald-500/60 bg-panel hover:bg-emerald-500/10 text-[11px] text-emerald-700 font-medium flex items-center justify-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Özel Desen Yükle (PNG/JPG)</span>
              </button>
            </div>
          )}

          {/* Şeffaflık (tüm aktif dolgular için) */}
          {activeFillStyle && activeFillStyle.kind !== "none" && (
            <div className="space-y-1 pt-1 border-t border-border/60">
              <div className="flex items-center justify-between text-[10px] text-muted">
                <span>Şeffaflık</span>
                <span className="font-mono text-text">{Math.round(activeFillStyle.transparencyPct ?? 0)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={activeFillStyle.transparencyPct ?? 0}
                onChange={(e) =>
                  applyFillToSelected(
                    (cur) => ({
                      ...(cur ?? DEFAULT_SOLID_FILL),
                      transparencyPct: Number(e.target.value),
                    }),
                    true,
                  )
                }
                onPointerUp={commitFillSlider}
                onKeyUp={commitFillSlider}
                className="w-full accent-emerald-500"
              />
            </div>
          )}

          {/* Daha Fazla Seçenek (Desen kontrolleri) */}
          {activeFillStyle?.kind === "pattern" && (
            <div className="space-y-2 pt-1.5 border-t border-border/60">
              <div className="text-[10px] font-semibold text-muted uppercase">Daha Fazla Seçenek</div>

              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                <div className="space-y-0.5">
                  <span className="text-muted block">En-Boy Oranı</span>
                  <div className="grid grid-cols-2 gap-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...(cur ?? DEFAULT_PATTERN_FILL),
                          patternPreserveAspect: false,
                        }))
                      }
                      className={`h-6 rounded border text-[9px] ${
                        activeFillStyle.patternPreserveAspect === false
                          ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                          : "border-border bg-panel text-muted"
                      }`}
                    >
                      Esnet
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...(cur ?? DEFAULT_PATTERN_FILL),
                          patternPreserveAspect: true,
                        }))
                      }
                      className={`h-6 rounded border text-[9px] ${
                        activeFillStyle.patternPreserveAspect !== false
                          ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                          : "border-border bg-panel text-muted"
                      }`}
                    >
                      Koru
                    </button>
                  </div>
                </div>
                <div className="space-y-0.5">
                  <span className="text-muted block">Yansıtma Deseni</span>
                  <div className="grid grid-cols-2 gap-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...(cur ?? DEFAULT_PATTERN_FILL),
                          patternMirrorX: !cur?.patternMirrorX,
                        }))
                      }
                      className={`h-6 rounded border text-[9px] ${
                        activeFillStyle.patternMirrorX
                          ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                          : "border-border bg-panel text-muted"
                      }`}
                    >
                      Yatay
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...(cur ?? DEFAULT_PATTERN_FILL),
                          patternMirrorY: !cur?.patternMirrorY,
                        }))
                      }
                      className={`h-6 rounded border text-[9px] ${
                        activeFillStyle.patternMirrorY
                          ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                          : "border-border bg-panel text-muted"
                      }`}
                    >
                      Dikey
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span>Ölçeklendir</span>
                  <span className="font-mono text-text">{Math.round(activeFillStyle.patternScalePct ?? 100)}%</span>
                </div>
                <input
                  type="range"
                  min={25}
                  max={400}
                  step={5}
                  value={activeFillStyle.patternScalePct ?? 100}
                  onChange={(e) =>
                    applyFillToSelected(
                      (cur) => ({
                        ...(cur ?? DEFAULT_PATTERN_FILL),
                        patternScalePct: Number(e.target.value),
                      }),
                      true,
                    )
                  }
                  onPointerUp={commitFillSlider}
                  onKeyUp={commitFillSlider}
                  className="w-full accent-emerald-500"
                />
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={fillableSelected.length !== 1}
                  onClick={() => setPatternPanMode(!patternPanMode)}
                  className={`flex-1 h-7 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-40 ${
                    patternPanMode
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-border bg-panel text-text hover:border-emerald-500"
                  }`}
                  title="Aktifken şeklin üzerinde sürükleyerek deseni kaydırın"
                >
                  <Move className="w-3.5 h-3.5" />
                  <span>{patternPanMode ? "Gezdirme Açık" : "Desen Gezdirme"}</span>
                </button>
                {((activeFillStyle.patternOffsetXMm ?? 0) !== 0 ||
                  (activeFillStyle.patternOffsetYMm ?? 0) !== 0) && (
                  <button
                    type="button"
                    onClick={() =>
                      applyFillToSelected((cur) => ({
                        ...(cur ?? DEFAULT_PATTERN_FILL),
                        patternOffsetXMm: 0,
                        patternOffsetYMm: 0,
                      }))
                    }
                    className="h-7 px-2 rounded-md border border-border bg-panel hover:border-emerald-500 text-[10px] font-mono text-muted"
                    title="Desen kaydırmasını 0,0 sıfırla"
                  >
                    0,0
                  </button>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span className="flex items-center gap-1">
                    <RotateCw className="w-3 h-3" /> Döndür / Açı
                  </span>
                  <span className="font-mono text-text">{Math.round(activeFillStyle.patternAngleDeg ?? 0)}°</span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[0, 90, 180, 270].map((deg) => (
                    <button
                      key={deg}
                      type="button"
                      onClick={() =>
                        applyFillToSelected((cur) => ({
                          ...(cur ?? DEFAULT_PATTERN_FILL),
                          patternAngleDeg: deg,
                        }))
                      }
                      className={`h-6 rounded border text-[10px] font-mono ${
                        Math.round(activeFillStyle.patternAngleDeg ?? 0) % 360 === deg
                          ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-semibold"
                          : "border-border bg-panel text-muted hover:text-text"
                      }`}
                    >
                      {deg}°
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={360}
                  step={1}
                  value={activeFillStyle.patternAngleDeg ?? 0}
                  onChange={(e) =>
                    applyFillToSelected(
                      (cur) => ({
                        ...(cur ?? DEFAULT_PATTERN_FILL),
                        patternAngleDeg: Number(e.target.value),
                      }),
                      true,
                    )
                  }
                  onPointerUp={commitFillSlider}
                  onKeyUp={commitFillSlider}
                  className="w-full accent-emerald-500"
                />
              </div>
            </div>
          )}
        </DockablePanelCard>
      )}

      {/* 2.6. Çizim & Sketch Dolgu (Silhouette Çizim ve Noktalama) */}
      {fillableSelected.length > 0 && primaryFillable && (
        <DockablePanelCard
          id="sketch"
          title="Çizim & Sketch Dolgu"
          icon={<PenTool className="w-3.5 h-3.5 text-cyan-600" />}
          badge={activeSketchFill && activeSketchFill.pattern !== "none" ? "Aktif" : null}
          accentClass={activeSketchFill && activeSketchFill.pattern !== "none" ? "text-cyan-700" : "text-muted"}
          cardClass={
            activeSketchFill && activeSketchFill.pattern !== "none"
              ? "border-cyan-500/45 bg-cyan-500/5"
              : "border-border bg-surface/60"
          }
          collapsed={Boolean(panelLayout.collapsed.sketch)}
          onToggleCollapse={() => togglePanelCollapse("sketch")}
          floating={Boolean(panelLayout.floating.sketch)}
          onToggleFloat={() => togglePanelFloat("sketch")}
          position={panelLayout.positions.sketch ?? { x: 165, y: 155 }}
          onMovePosition={(pos) => moveFloatingPanel("sketch", pos)}
          zIndex={getPanelZ("sketch")}
          onFocusFloat={() => focusFloatingPanel("sketch")}
        >
          <div className="grid grid-cols-6 gap-1">
            {SKETCH_FILL_PATTERNS.map((pat) => {
              const curPat: SketchFillPattern = activeSketchFill?.pattern ?? "none";
              const active = curPat === pat.id;
              return (
                <button
                  key={pat.id}
                  type="button"
                  title={pat.label}
                  onClick={() => applySketchPatch({ pattern: pat.id }, true)}
                  className={`h-8 rounded-md border flex items-center justify-center transition-colors ${
                    active
                      ? "border-cyan-600 bg-cyan-500/20 text-cyan-700 ring-1 ring-cyan-400"
                      : "border-border bg-panel text-muted hover:text-text hover:border-cyan-500/50"
                  }`}
                >
                  <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.7">
                    {pat.id === "none" && (
                      <>
                        <rect x="4" y="4" width="16" height="16" rx="1.5" />
                        <path d="M5 5l14 14M19 5L5 19" />
                      </>
                    )}
                    {pat.id === "grid" && (
                      <>
                        <circle cx="12" cy="12" r="8" />
                        <path d="M7 9h10M7 15h10M9 7v10M15 7v10" />
                      </>
                    )}
                    {pat.id === "lines" && (
                      <>
                        <circle cx="12" cy="12" r="8" />
                        <path d="M5.5 9h13M4.5 12h15M5.5 15h13" />
                      </>
                    )}
                    {pat.id === "concentric" && (
                      <>
                        <circle cx="12" cy="12" r="8" />
                        <circle cx="12" cy="12" r="5" />
                        <circle cx="12" cy="12" r="2" />
                      </>
                    )}
                    {pat.id === "spiral" && (
                      <path
                        strokeLinecap="round"
                        d="M12 12c0-1.2 1.2-1.8 2.2-1.2 1.6 1 1.5 3.4-.2 4.6-2.5 1.8-6.2.8-7.4-2.2-1.4-3.7.8-8 4.8-8.8 4.4-.9 8.6 2.2 8.9 6.8"
                      />
                    )}
                    {pat.id === "stipple_grid" && (
                      <>
                        <circle cx="7" cy="7" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="12" cy="7" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="17" cy="7" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="9.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="14.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="7" cy="17" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none" />
                        <circle cx="17" cy="17" r="1.2" fill="currentColor" stroke="none" />
                      </>
                    )}
                  </svg>
                </button>
              );
            })}
          </div>

          {activeSketchFill && activeSketchFill.pattern !== "none" ? (
            <div className="space-y-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span>Aralıklar</span>
                  <span className="font-mono text-text">
                    {activeSketchFill.spacingMm.toFixed(2)} mm
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="range"
                    min={0.4}
                    max={15}
                    step={0.1}
                    value={activeSketchFill.spacingMm}
                    onChange={(e) => applySketchPatch({ spacingMm: Number(e.target.value) }, false)}
                    onPointerUp={() => applySketchPatch({}, true)}
                    className="flex-1 accent-cyan-600"
                  />
                  <NumericInput
                    min={0.3}
                    max={25}
                    step={0.1}
                    value={activeSketchFill.spacingMm}
                    onChange={(v) => applySketchPatch({ spacingMm: v }, true)}
                    className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span>Açı</span>
                  <span className="font-mono text-text">{activeSketchFill.angleDeg.toFixed(0)}°</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="range"
                    min={-90}
                    max={90}
                    step={1}
                    value={activeSketchFill.angleDeg}
                    onChange={(e) => applySketchPatch({ angleDeg: Number(e.target.value) }, false)}
                    onPointerUp={() => applySketchPatch({}, true)}
                    className="flex-1 accent-cyan-600"
                  />
                  <NumericInput
                    min={-180}
                    max={180}
                    step={1}
                    value={activeSketchFill.angleDeg}
                    onChange={(v) => applySketchPatch({ angleDeg: v }, true)}
                    className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span>İç Boşluk (Inset)</span>
                  <span className="font-mono text-text">{activeSketchFill.insetMm.toFixed(1)} mm</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="range"
                    min={0}
                    max={6}
                    step={0.1}
                    value={activeSketchFill.insetMm}
                    onChange={(e) => applySketchPatch({ insetMm: Number(e.target.value) }, false)}
                    onPointerUp={() => applySketchPatch({}, true)}
                    className="flex-1 accent-cyan-600"
                  />
                  <NumericInput
                    min={0}
                    max={15}
                    step={0.1}
                    value={activeSketchFill.insetMm}
                    onChange={(v) => applySketchPatch({ insetMm: v }, true)}
                    className="w-12 h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-right text-text"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={busySketch || !activeSketchFill.localPaths?.length}
                onClick={handleReleaseSketchEffects}
                className="w-full h-7 rounded-md border border-cyan-600/50 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] font-semibold text-cyan-800 disabled:opacity-40"
              >
                {busySketch ? "Hesaplanıyor..." : "Boşaltma Efektleri (Vektöre Ayır)"}
              </button>
            </div>
          ) : (
            <div className="text-[10px] text-muted">
              Kalem / folyo çizim dolgusu uygulamak için yukarıdan bir desen seçin.
            </div>
          )}
        </DockablePanelCard>
      )}

      {/* 3. Hızlı Vinil & Ayıklama Araçları */}
      <DockablePanelCard
        id="vinyl_tools"
        title="Vinil Hızlı Araçlar"
        icon={<Wrench className="w-3.5 h-3.5 text-muted" />}
        accentClass="text-muted"
        collapsed={Boolean(panelLayout.collapsed.vinyl_tools)}
        onToggleCollapse={() => togglePanelCollapse("vinyl_tools")}
        floating={Boolean(panelLayout.floating.vinyl_tools)}
        onToggleFloat={() => togglePanelFloat("vinyl_tools")}
        position={panelLayout.positions.vinyl_tools ?? { x: 170, y: 180 }}
        onMovePosition={(pos) => moveFloatingPanel("vinyl_tools", pos)}
        zIndex={getPanelZ("vinyl_tools")}
        onFocusFloat={() => focusFloatingPanel("vinyl_tools")}
      >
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
      </DockablePanelCard>

      {/* 4. Kesim Katmanları */}
      <DockablePanelCard
        id="layers"
        title="Kesim Katmanları"
        icon={<Layers className="w-3.5 h-3.5 text-accent" />}
        accentClass="text-muted"
        collapsed={Boolean(panelLayout.collapsed.layers)}
        onToggleCollapse={() => togglePanelCollapse("layers")}
        floating={Boolean(panelLayout.floating.layers)}
        onToggleFloat={() => togglePanelFloat("layers")}
        position={panelLayout.positions.layers ?? { x: 200, y: 200 }}
        onMovePosition={(pos) => moveFloatingPanel("layers", pos)}
        zIndex={getPanelZ("layers")}
        onFocusFloat={() => focusFloatingPanel("layers")}
        headerRight={
          <button
            type="button"
            onClick={() => createCustomLayer(`Katman ${layers.length}`)}
            className="h-5 px-1.5 rounded border border-border bg-panel hover:border-accent text-[10px] text-text flex items-center gap-0.5 mr-0.5"
          >
            <Plus className="w-2.5 h-2.5" />
            <span>Ekle</span>
          </button>
        }
      >

        <div className="rounded-lg border border-border bg-panel divide-y divide-border/60 max-h-[240px] overflow-y-auto">
          {layers.map((layer) => {
            const count = layerCounts.get(layer.id) ?? 0;
            const isFocused = focusedLayer?.id === layer.id;
            const hasSelected = selectedLayerIds.has(layer.id);
            const canAssignHere =
              selectedShapeIds.length > 0 &&
              !(selectedLayerIds.size === 1 && hasSelected);
            const spd = layer.vinylSpeed ?? Math.max(1, Math.round(layer.speedMmMin / 60));
            const force = layer.vinylForce ?? 18;
            return (
              <div
                key={layer.id}
                onClick={(e) => {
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
                <span className="truncate font-medium text-text flex-1 flex items-center gap-1 min-w-0">
                  <span className="truncate">
                    {layer.name} <span className="font-mono text-muted">({count})</span>
                  </span>
                  {hasSelected && (
                    <span className="px-1 py-0 rounded bg-accent/20 text-accent text-[8.5px] font-semibold shrink-0">
                      Seçili
                    </span>
                  )}
                </span>
                {canAssignHere && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      moveSelectedToLayer(layer.id);
                      setActiveLayerId(layer.id);
                      pushToast(
                        "info",
                        `${selectedShapeIds.length > 1 ? `${selectedShapeIds.length} nesne` : "Seçili nesne"} "${layer.name}" katmanına taşındı.`,
                      );
                    }}
                    title={`Seçili nesneleri "${layer.name}" katmanına taşı`}
                    className="h-4 px-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 text-[8.5px] font-semibold shrink-0"
                  >
                    → Ata
                  </button>
                )}
                {!layer.isToolLayer && (
                  <span className="font-mono text-[9px] text-muted whitespace-nowrap">
                    T{layer.vinylToolHolder ?? 1}·F{force}·S{spd}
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
                    onClick={() => {
                      moveSelectedToLayer(focusedLayer.id);
                      pushToast(
                        "info",
                        `${selectedShapeIds.length > 1 ? `${selectedShapeIds.length} nesne` : "Seçili nesne"} "${focusedLayer.name}" katmanına taşındı.`,
                      );
                    }}
                    className="h-5 px-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 text-[9px] font-medium"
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
      </DockablePanelCard>
    </aside>
  );
}
