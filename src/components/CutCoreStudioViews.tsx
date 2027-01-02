import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Cpu,
  Download,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Grid,
  GripVertical,
  Info,
  Layers,
  Minus,
  PenTool,
  PictureInPicture2,
  Pin,
  Plug,
  Plus,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi, type SilhouetteJobProgress } from "../services/tauriApi";
import { SilhouettePreviewCanvas } from "./SilhouettePreviewCanvas";
import { DockablePanelCard } from "./DockablePanelCard";
import { NumericInput } from "./NumericInput";
import { buildVectorShapeFromPolylines, getSelectionBounds, remapShapeBounds, shapeToWorldPolylines, translateShape } from "../utils/cadGeometry";
import { assignDesignsToLabelCells, computeFitScaleForCell, computeLabelGridLayout, findNearestLabelCell, type LabelFillOrder } from "../utils/labelGrid";
import { LabelGridPanel } from "./LabelGridPanel";
import { resolveMaterialBoundsMm } from "../utils/workspaceMaterial";
import { getPatternPreviewDataUrl, resolveFillOpacity } from "../utils/shapeFillPatterns";

function resolvePrintPreviewStroke(
  hex: string,
  layerId: string,
  layers: LayerConfig[],
): string {
  const layer = layers.find((l) => l.id === layerId);
  const candidate = (layer?.swatchColor || hex || "#111827").trim();
  const m = /^#?([0-9a-fA-F]{6})$/.exec(candidate);
  if (m) {
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum > 0.72) return "#111827";
  }
  return candidate.startsWith("#") ? candidate : `#${candidate}`;
}
import {
  STICKER_CUT_MODE_LABELS,
  generateStickerContoursForImages,
  type StickerCutMode,
} from "../utils/stickerContour";
import {
  applyNestPlacementsToShapes,
  buildPrintCutNestGroups,
  clonePrintCutGroupShapes,
  getNextPrintCutGroupId,
  nestGroupsToParts,
  type PrintCutNestGroup,
} from "../utils/printCutNesting";
import {
  deleteCustomPageSize,
  deleteCustomVinylMaterial,
  loadCustomPageSizes,
  loadCustomVinylMaterials,
  mergeImportedVinylMaterialsJson,
  saveCustomPageSizes,
  saveCustomVinylMaterials,
  upsertCustomPageSize,
  upsertCustomVinylMaterial,
  type CustomPageSize,
  type CustomVinylMaterial,
} from "../utils/vinylUserPresets";
import {
  canVinylRedo,
  canVinylUndo,
  clearVinylHistory,
  cloneShapeOffsets,
  createVinylHistory,
  peekVinylRedoLabel,
  peekVinylUndoLabel,
  popVinylRedo,
  popVinylUndo,
  pushVinylHistory,
  type VinylHistoryState,
} from "../utils/vinylHistory";
import type { CanvasShape, ImageShape, LayerConfig, NestPartInput, SilhouetteCutAction, SilhouetteToolKind, VectorShape, VectorSubpath } from "../types";

type SendColumnId = "device_send" | "preview" | "layers";
type SendPanelId = "device" | "media" | "actions" | "layers";

const SEND_LAYOUT_STORAGE_KEY = "cutcore-send-layout-v1";
const DEFAULT_SEND_COL_ORDER: SendColumnId[] = ["device_send", "preview", "layers"];
const SEND_PANEL_LABELS: Record<SendPanelId, string> = {
  device: "Cihaz",
  media: "Makine & Reçete",
  actions: "Gönderim",
  layers: "Katmanlar",
};
const DEFAULT_SEND_PANEL_POS: Record<SendPanelId, { x: number; y: number }> = {
  device: { x: 80, y: 80 },
  media: { x: 120, y: 120 },
  actions: { x: 160, y: 160 },
  layers: { x: 240, y: 90 },
};

function isValidSendColOrder(val: unknown): val is SendColumnId[] {
  if (!Array.isArray(val) || val.length !== 3) return false;
  const set = new Set(val);
  return set.size === 3 && set.has("device_send") && set.has("preview") && set.has("layers");
}

function loadSendLayout(): {
  colOrder: SendColumnId[];
  colHidden: { device_send: boolean; layers: boolean };
  panelCollapsed: Record<SendPanelId, boolean>;
} {
  const fallback = {
    colOrder: [...DEFAULT_SEND_COL_ORDER],
    colHidden: { device_send: false, layers: false },
    panelCollapsed: { device: false, media: false, actions: false, layers: false },
  };
  try {
    const raw = localStorage.getItem(SEND_LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<typeof fallback>;
    return {
      colOrder: isValidSendColOrder(parsed.colOrder) ? parsed.colOrder : fallback.colOrder,
      colHidden: {
        device_send: Boolean(parsed.colHidden?.device_send),
        layers: Boolean(parsed.colHidden?.layers),
      },
      panelCollapsed: {
        device: Boolean(parsed.panelCollapsed?.device),
        media: Boolean(parsed.panelCollapsed?.media),
        actions: Boolean(parsed.panelCollapsed?.actions),
        layers: Boolean(parsed.panelCollapsed?.layers),
      },
    };
  } catch {
    return fallback;
  }
}

const SIL_TOOL_OPTIONS: Array<{ id: SilhouetteToolKind; label: string }> = [
  { id: "autoblade", label: "AutoBlade (Oto)" },
  { id: "ratchet", label: "Manuel Bıçak (Ratchet)" },
  { id: "deep-cut", label: "Derin Bıçak (2 mm)" },
  { id: "kraft", label: "Kraft Bıçak (3 mm)" },
  { id: "rotary", label: "Döner Bıçak (Rotary)" },
  { id: "punch", label: "Ayıklama İğnesi" },
  { id: "pen", label: "Çizim Kalemi" },
  { id: "heat-pen", label: "Isı / Folyo Kalemi" },
  { id: "emboss", label: "Kabartma Ucu" },
];

const SIL_CUT_ACTION_OPTIONS: Array<{ id: SilhouetteCutAction; label: string; short: string }> = [
  { id: "cut", label: "Kes (Tam Kesim)", short: "Kes" },
  { id: "pop_out", label: "Aniden Beliren Kesim (Pop-Out)", short: "Pop-Out" },
  { id: "score", label: "Çiz (Score / Kırım)", short: "Çiz" },
  { id: "sketch", label: "Taslak (Sketch / Kalem)", short: "Taslak" },
  { id: "stipple", label: "Nokta (Stipple)", short: "Nokta" },
];

function isNonBladeSilhouetteTool(kind: string): boolean {
  return kind === "pen" || kind === "heat-pen" || kind === "emboss";
}

function getSilToolLabel(kind: string): string {
  return SIL_TOOL_OPTIONS.find((o) => o.id === kind)?.label ?? kind;
}

function getSilSpeedHint(speed: number): string {
  if (speed <= 4) return "Yavaş · Hassas";
  if (speed <= 10) return "Orta · Dengeli";
  return "Hızlı";
}

type TabId = "tiling" | "printcut" | "sketch" | "rhinestone" | "cameo";

interface VinylModalSnapshot {
  tab: TabId;
  pageW: number;
  pageH: number;
  bleedMm: number;
  markInsetMm: number;
  markBottomInsetMm?: number;
  markLengthMm: number;
  markThicknessMm: number;
  compactMarks: boolean;
  markStyle: "silhouette_3" | "four_corner";
  hideCutLinesOnPrint: boolean;
  pixelBleedEnabled: boolean;
  placementMode: "preserve" | "center" | "top_left";
  printOffsetX: number;
  printOffsetY: number;
  printShapeOffsets: Record<string, [number, number]>;
  selectedPrintShapeId: string | null;
  selectedPrintShapeIds?: string[];
  cameoSyncedShapes: VectorShape[] | null;
  silMediaW: number;
  silMediaH: number;
  silUseRegmarks: boolean;
  silRegQuad: boolean;
  silRegBox: [number, number, number, number];
  silMirror: boolean;
}

const MAT_LABELS: Record<string, string> = {
  none: "Matsız / Rulo",
  "12x12": '12×12" Mat (304.8 mm)',
  "12x24": '12×24" Mat (609.6 mm)',
  "15x15": '15×15" Mat (381 mm)',
  "8x12": '8×12" Mat (203 mm)',
  "8.5x12": '8.5×12" Mat (216 mm)',
  es_mat: "Elektrostatik Mat (ES Mat)",
};

const MAT_DIMS: Record<string, [number, number]> = {
  "12x12": [304.8, 304.8],
  "12x24": [304.8, 609.6],
  "15x15": [381.0, 381.0],
  "8x12": [203.2, 304.8],
  "8.5x12": [215.9, 304.8],
};

interface TileResultState {
  cols: number;
  rows: number;
  totalSheets: number;
  nonEmptySheets: number;
  boardWidthMm: number;
  boardHeightMm: number;
  sheets: Array<{
    col: number;
    row: number;
    originXMm: number;
    originYMm: number;
    widthMm: number;
    heightMm: number;
    paths: VectorSubpath[];
    markPaths: VectorSubpath[];
  }>;
}

const SHEET_PRESETS = [
  { label: "300×300 mm", w: 300, h: 300 },
  { label: "600×300 mm", w: 600, h: 300 },
  { label: "A4 (210×297)", w: 210, h: 297 },
  { label: "A3 (297×420)", w: 297, h: 420 },
];

const PAGE_PRESETS = [
  { label: "A4 (210×297 mm)", w: 210, h: 297 },
  { label: "US Letter (215.9×279.4)", w: 215.9, h: 279.4 },
  { label: "A3 (297×420 mm)", w: 297, h: 420 },
];

const STONE_SIZES = [
  { id: "ss6" as const, label: "SS6 (2.0 mm)" },
  { id: "ss8" as const, label: "SS8 (2.4 mm)" },
  { id: "ss10" as const, label: "SS10 (2.8 mm)" },
  { id: "ss12" as const, label: "SS12 (3.1 mm)" },
  { id: "ss16" as const, label: "SS16 (3.9 mm)" },
  { id: "ss20" as const, label: "SS20 (4.7 mm)" },
  { id: "ss30" as const, label: "SS30 (6.4 mm)" },
  { id: "custom" as const, label: "Özel Çap" },
];

function subpathViewBox(paths: VectorSubpath[]): { x: number; y: number; w: number; h: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const sp of paths) {
    for (const [px, py] of sp.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 100, h: 100, maxY: 100 };
  const pad = Math.max(2, Math.max(maxX - minX, maxY - minY) * 0.06);
  return {
    x: minX - pad,
    y: -pad,
    w: Math.max(1, maxX - minX + pad * 2),
    h: Math.max(1, maxY - minY + pad * 2),
    maxY,
  };
}

export function CutCoreStudioViews() {
  const {
    activeWorkspaceTab,
    setActiveWorkspaceTab,
    shapes,
    selectedShapeIds,
    layers,
    activeLayerId,
    machineSettings,
    setMachineSettings,
    workWidthMm,
    workHeightMm,
    workspaceMaterial,
    registrationMarks,
    setRegistrationMarks,
    updateLayer,
    reorderLayer,
    addShapes,
    commitAtomicCanvasState,
    labelGrid,
    setLabelGrid,
    toggleLabelGridCell,
    pushToast,
  } = useAppStore();

  const vinylProductionModalOpen = activeWorkspaceTab !== "design";
  const setVinylProductionModalOpen = (open: boolean) => {
    setActiveWorkspaceTab(open ? "send" : "design");
  };

  const [tab, setTab] = useState<TabId>("printcut");

  useEffect(() => {
    if (activeWorkspaceTab === "printcut") {
      setTab("printcut");
    } else if (activeWorkspaceTab === "send") {
      setTab("cameo");
      setSilPreviewOnlyLayerId(null);
      if (printPreview) {
        setSilRegBox(printPreview.regmarkBoxMm);
      }
      if (silMatId === "none" && Math.abs(silMediaW - 304.8) < 0.2 && Math.abs(silMediaH - 304.8) < 0.2) {
        if (workspaceMaterial.enabled) {
          const mb = resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm);
          setSilMediaW(Math.round(mb.width * 10) / 10);
          setSilMediaH(Math.round(mb.height * 10) / 10);
        } else {
          setSilMediaW(pageW);
          setSilMediaH(pageH);
        }
      }
    } else if (activeWorkspaceTab === "craft") {
      setTab((prev) =>
        prev === "tiling" || prev === "sketch" || prev === "rhinestone" ? prev : "tiling",
      );
    }
  }, [activeWorkspaceTab]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);

  // Paftalama (Tiling) ayarları
  const [sheetW, setSheetW] = useState(300);
  const [sheetH, setSheetH] = useState(300);
  const [overlapMm, setOverlapMm] = useState(15);
  const [addRegMarks, setAddRegMarks] = useState(true);
  const [skipEmpty, setSkipEmpty] = useState(true);
  const [tileResult, setTileResult] = useState<TileResultState | null>(null);
  const [selectedTileIdx, setSelectedTileIdx] = useState(0);
  const [tileZoom, setTileZoom] = useState(1);
  const [tilePan, setTilePan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isTilePanning, setIsTilePanning] = useState(false);
  const tileViewportRef = useRef<HTMLDivElement | null>(null);
  const tileDragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);
  const tileZoomRef = useRef(1);
  tileZoomRef.current = tileZoom;

  // Print & Cut baskı ayarları (tasarım tuvali ile tek kaynaktan senkron)
  const [pageW, setPageW] = useState(210);
  const [pageH, setPageH] = useState(297);
  const bleedMm = registrationMarks.bleedMm;
  const setBleedMm = (v: number) => setRegistrationMarks({ bleedMm: v });
  const markInsetMm = registrationMarks.insetMm;
  const setMarkInsetMm = (v: number) => setRegistrationMarks({ insetMm: v });
  const markBottomInsetMm = registrationMarks.bottomInsetMm;
  const setMarkBottomInsetMm = (v: number) => setRegistrationMarks({ bottomInsetMm: v });
  const markLengthMm = registrationMarks.lengthMm;
  const setMarkLengthMm = (v: number) => setRegistrationMarks({ lengthMm: v });
  const markThicknessMm = registrationMarks.thicknessMm;
  const setMarkThicknessMm = (v: number) => setRegistrationMarks({ thicknessMm: v });
  const [compactMarks, setCompactMarks] = useState(false);
  const markStyle = registrationMarks.style;
  const setMarkStyle = (v: "silhouette_3" | "four_corner") => setRegistrationMarks({ style: v });
  const [hideCutLinesOnPrint, setHideCutLinesOnPrint] = useState(true);
  const pixelBleedEnabled = registrationMarks.bleedEnabled;
  const setPixelBleedEnabled = (v: boolean) => setRegistrationMarks({ bleedEnabled: v });
  const [autoOpenExportedPdf, setAutoOpenExportedPdf] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem("cutcore-printcut-auto-open-pdf");
      return raw === null ? true : raw === "1";
    } catch {
      return true;
    }
  });
  const [printCalOpen, setPrintCalOpen] = useState(false);
  const [customPageSizes, setCustomPageSizes] = useState<CustomPageSize[]>(() => loadCustomPageSizes());
  const [savingPageName, setSavingPageName] = useState<string | null>(null);
  const [customMaterials, setCustomMaterials] = useState<CustomVinylMaterial[]>(() => loadCustomVinylMaterials());
  const [savingMatName, setSavingMatName] = useState<string | null>(null);
  const [silDisabledLayerIds, setSilDisabledLayerIds] = useState<Set<string>>(() => new Set());
  const [sendColOrder, setSendColOrder] = useState<SendColumnId[]>(() => loadSendLayout().colOrder);
  const [sendColHidden, setSendColHidden] = useState<{ device_send: boolean; layers: boolean }>(
    () => loadSendLayout().colHidden,
  );
  const [sendPanelCollapsed, setSendPanelCollapsed] = useState<Record<SendPanelId, boolean>>(
    () => loadSendLayout().panelCollapsed,
  );
  const [sendPanelFloating, setSendPanelFloating] = useState<Record<SendPanelId, boolean>>({
    device: false,
    media: false,
    actions: false,
    layers: false,
  });
  const [sendPanelPos, setSendPanelPos] = useState<Record<SendPanelId, { x: number; y: number }>>(
    DEFAULT_SEND_PANEL_POS,
  );
  const [sendPanelZ, setSendPanelZ] = useState<Record<SendPanelId, number>>({
    device: 80,
    media: 81,
    actions: 82,
    layers: 83,
  });
  const sendTopZRef = useRef(84);
  const [sendLayersCompact, setSendLayersCompact] = useState(false);
  const [sendCollapsedLayerIds, setSendCollapsedLayerIds] = useState<Set<string>>(() => new Set());
  const [draggedSendCol, setDraggedSendCol] = useState<SendColumnId | null>(null);
  const [dragOverSendCol, setDragOverSendCol] = useState<SendColumnId | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        SEND_LAYOUT_STORAGE_KEY,
        JSON.stringify({
          colOrder: sendColOrder,
          colHidden: sendColHidden,
          panelCollapsed: sendPanelCollapsed,
        }),
      );
    } catch {
      // ignore storage quota errors
    }
  }, [sendColOrder, sendColHidden, sendPanelCollapsed]);

  const moveSendColumn = useCallback((id: SendColumnId, dir: -1 | 1) => {
    setSendColOrder((prev) => {
      const idx = prev.indexOf(id);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[idx];
      next[idx] = next[nextIdx];
      next[nextIdx] = tmp;
      return next;
    });
  }, []);

  const reorderSendColumns = useCallback((fromId: SendColumnId, toId: SendColumnId) => {
    if (fromId === toId) return;
    setSendColOrder((prev) => {
      const fromIdx = prev.indexOf(fromId);
      const toIdx = prev.indexOf(toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const next = [...prev];
      const [item] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, item);
      return next;
    });
  }, []);

  const focusSendPanel = useCallback((id: SendPanelId) => {
    sendTopZRef.current += 1;
    const z = sendTopZRef.current;
    setSendPanelZ((prev) => ({ ...prev, [id]: z }));
  }, []);

  const toggleSendPanelCollapse = useCallback((id: SendPanelId) => {
    setSendPanelCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const toggleSendPanelFloat = useCallback((id: SendPanelId) => {
    setSendPanelFloating((prev) => {
      const nextVal = !prev[id];
      if (nextVal) {
        sendTopZRef.current += 1;
        const z = sendTopZRef.current;
        setSendPanelZ((zPrev) => ({ ...zPrev, [id]: z }));
      }
      return { ...prev, [id]: nextVal };
    });
  }, []);

  const moveSendPanelPos = useCallback((id: SendPanelId, pos: { x: number; y: number }) => {
    setSendPanelPos((prev) => ({ ...prev, [id]: pos }));
  }, []);

  const resetSendLayout = useCallback(() => {
    setSendColOrder([...DEFAULT_SEND_COL_ORDER]);
    setSendColHidden({ device_send: false, layers: false });
    setSendPanelCollapsed({ device: false, media: false, actions: false, layers: false });
    setSendPanelFloating({ device: false, media: false, actions: false, layers: false });
    setSendLayersCompact(false);
    setSendCollapsedLayerIds(new Set());
  }, []);
  const [stickerBorderMm, setStickerBorderMm] = useState(2.0);
  const [stickerCutMode, setStickerCutMode] = useState<StickerCutMode>("kiss_die");
  const [stickerDieExtraMm, setStickerDieExtraMm] = useState(2.0);
  const [stickerRemoveHoles, setStickerRemoveHoles] = useState(true);
  const [fillGapMm, setFillGapMm] = useState(3.0);
  const [nestRotStep, setNestRotStep] = useState<0 | 180 | 90 | 45 | 30>(90);
  const [lastNestSummary, setLastNestSummary] = useState<{
    mode: "pack" | "fill";
    placed: number;
    unplaced: number;
    utilizationPct: number;
    attempt: number;
    bestAttempt: number;
    bestPlaced: number;
    bestUtilizationPct: number;
    isCurrentBest: boolean;
  } | null>(null);
  const lastNestCtxRef = useRef<{
    mode: "pack" | "fill";
    baseShapes: CanvasShape[];
    targetGroups: PrintCutNestGroup[];
    parts: NestPartInput[];
    safeW: number;
    safeH: number;
    spacingMm: number;
    rotStep: number;
    attempt: number;
    best: {
      attempt: number;
      placed: number;
      unplaced: number;
      utilizationPct: number;
      shapes: CanvasShape[];
      placedMemberIds: string[];
    } | null;
  } | null>(null);
  const [placementMode, setPlacementMode] = useState<"preserve" | "center" | "top_left">("preserve");
  const [printOffsetX, setPrintOffsetX] = useState(0);
  const [printOffsetY, setPrintOffsetY] = useState(0);
  const [printShapeOffsets, setPrintShapeOffsets] = useState<Record<string, [number, number]>>({});
  const [editSkippedCells, setEditSkippedCells] = useState(false);
  const [labelFillOrder, setLabelFillOrder] = useState<LabelFillOrder>("block");
  const [selectedPrintShapeIds, setSelectedPrintShapeIds] = useState<string[]>([]);
  const selectedPrintShapeId =
    selectedPrintShapeIds.length > 0 ? selectedPrintShapeIds[selectedPrintShapeIds.length - 1] : null;
  const setSelectedPrintShapeId = useCallback((id: string | null) => {
    setSelectedPrintShapeIds(id ? [id] : []);
  }, []);
  const [printMarquee, setPrintMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const printMarqueeRef = useRef<{ x1: number; y1: number; x2: number; y2: number; additive: boolean } | null>(null);
  const [printRotateDeg, setPrintRotateDeg] = useState(90);
  const [printZoom, setPrintZoom] = useState(1);
  const [printPan, setPrintPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPrintPanning, setIsPrintPanning] = useState(false);
  const [liveDragDelta, setLiveDragDelta] = useState<{
    shapeId: string;
    dx: number;
    dy: number;
  } | null>(null);
  const printViewportRef = useRef<HTMLDivElement | null>(null);
  const printSvgRef = useRef<SVGSVGElement | null>(null);
  const printPanDragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);
  const printShapeDragRef = useRef<{
    shapeId: string;
    groupIds: string[];
    startClientX: number;
    startClientY: number;
    origOffsets: Record<string, [number, number]>;
    liveDx: number;
    liveDy: number;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
    groupCenterX: number;
    groupCenterY: number;
    altDuplicate?: boolean;
  } | null>(null);
  const printZoomRef = useRef(1);
  printZoomRef.current = printZoom;
  const [printPreview, setPrintPreview] = useState<
    Awaited<ReturnType<typeof tauriApi.generatePrintCutSheet>> | null
  >(null);
  const printPreviewRef = useRef<typeof printPreview>(null);
  printPreviewRef.current = printPreview;
  const [cameoSyncedShapes, setCameoSyncedShapes] = useState<VectorShape[] | null>(null);
  const cameoSyncedSourceShapesRef = useRef<CanvasShape[] | null>(null);
  useEffect(() => {
    if (
      cameoSyncedShapes !== null &&
      cameoSyncedSourceShapesRef.current !== null &&
      shapes !== cameoSyncedSourceShapesRef.current
    ) {
      cameoSyncedSourceShapesRef.current = null;
      setCameoSyncedShapes(null);
    }
  }, [shapes, cameoSyncedShapes]);
  const [liveDragGroupIds, setLiveDragGroupIds] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<VinylHistoryState<VinylModalSnapshot>>(() =>
    createVinylHistory<VinylModalSnapshot>(40),
  );
  const [isRefreshingPrint, setIsRefreshingPrint] = useState(false);
  const [printPreviewError, setPrintPreviewError] = useState<string | null>(null);
  const printReqIdRef = useRef(0);
  const printFgPendingRef = useRef(0);
  const printBgPendingRef = useRef(0);
  const refreshPrintCutRef = useRef<(overrides?: { background?: boolean }) => Promise<void>>(
    async () => { },
  );
  const deleteSelectedPrintShapeRef = useRef<() => void>(() => { });
  const rotateSelectedPrintShapeRef = useRef<(degCCW: number) => void>(() => { });
  const nudgeSelectedPrintShapeRef = useRef<(dxMm: number, dyMm: number) => void>(() => { });
  const duplicateSelectedPrintShapeRef = useRef<(deltaOverride?: { dxSvgMm: number; dySvgMm: number }) => void>(() => { });
  const mirrorSelectedPrintShapeRef = useRef<(axis: "h" | "v") => void>(() => { });
  const cyclePrintSelectionRef = useRef<(dir: 1 | -1) => void>(() => { });
  const alignSelectedPrintShapeRef = useRef<() => void>(() => { });
  const nudgeHistoryTimerRef = useRef<number | null>(null);
  const nudgeBeforeSnapshotRef = useRef<VinylModalSnapshot | null>(null);
  const selectedPrintShapeIdRef = useRef<string | null>(null);
  selectedPrintShapeIdRef.current = selectedPrintShapeId;
  const selectedPrintShapeIdsRef = useRef<string[]>([]);
  selectedPrintShapeIdsRef.current = selectedPrintShapeIds;
  const committedPageParamsRef = useRef({
    pageW: 210,
    pageH: 297,
    bleedMm: 0.5,
    markInsetMm: 12,
    markBottomInsetMm: 12,
    markLengthMm: 15,
    markThicknessMm: 0.6,
  });
  const committedOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const recordDragHistoryRef = useRef<(nextOffsets: Record<string, [number, number]>) => void>(() => { });
  const undoActionRef = useRef<() => void>(() => { });
  const redoActionRef = useRef<() => void>(() => { });

  // Silhouette CAMEO 5 Alpha / GP-GL kontrol
  const [silModels, setSilModels] = useState<Awaited<ReturnType<typeof tauriApi.listPlotterCatalog>>>([]);
  const [mediaPresets, setMediaPresets] = useState<Awaited<ReturnType<typeof tauriApi.getVinylMediaPresets>>>([]);
  const [cutters, setCutters] = useState<Awaited<ReturnType<typeof tauriApi.discoverSilhouetteCutters>>>([]);
  const [silEndpoint, setSilEndpoint] = useState("mock://cameo-5-alpha");
  const [silStatus, setSilStatus] = useState<Awaited<ReturnType<typeof tauriApi.querySilhouetteCutter>> | null>(null);
  const [silModelId, setSilModelId] = useState("silhouette-cameo-5-alpha");
  const [silMatId, setSilMatId] = useState<string>(() => {
    try {
      return localStorage.getItem("lightcore-sil-mat-id") || "12x12";
    } catch {
      return "12x12";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("lightcore-sil-mat-id", silMatId);
    } catch {
      // ignore storage quota errors
    }
  }, [silMatId]);
  const [silMediaW, setSilMediaW] = useState(304.8);
  const [silMediaH, setSilMediaH] = useState(304.8);
  const [silForce, setSilForce] = useState(10);
  const [silSpeed, setSilSpeed] = useState(5);
  const [silCutOrder, setSilCutOrder] = useState<"roller" | "speed" | "none">("roller");
  const [silInteriorFirst, setSilInteriorFirst] = useState(true);
  const [silMirror, setSilMirror] = useState(false);
  const [silWeld, setSilWeld] = useState(false);
  const [silClosedOvercut, setSilClosedOvercut] = useState(0.3);
  const [silLineOvercut, setSilLineOvercut] = useState(0.1);
  const [silTrackEnhance, setSilTrackEnhance] = useState(false);
  const [silUseRegmarks, setSilUseRegmarks] = useState(false);
  const [silRegQuad, setSilRegQuad] = useState(false);
  const [silRegBox, setSilRegBox] = useState<[number, number, number, number]>([12, 12, 186, 273]);
  const [silDryRun, setSilDryRun] = useState<Awaited<ReturnType<typeof tauriApi.buildSilhouetteDryRun>> | null>(null);
  const [silDryRunRefreshing, setSilDryRunRefreshing] = useState(false);
  const [silDryRunError, setSilDryRunError] = useState<string | null>(null);
  const [silPreviewOnlyLayerId, setSilPreviewOnlyLayerId] = useState<string | null>(null);
  const silDryRunSeqRef = useRef(0);
  const [silViewMode, setSilViewMode] = useState<"visual" | "commands">("visual");
  const [silPreviewExpanded, setSilPreviewExpanded] = useState(false);
  const [silLiveProgress, setSilLiveProgress] = useState<SilhouetteJobProgress | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState("");

  // Kalem / Folyo Dolgu (Sketch Fill)
  const [sketchPattern, setSketchPattern] = useState<
    "lines" | "cross_hatch" | "grid" | "concentric" | "spiral" | "stipple_grid"
  >("lines");
  const [sketchSpacing, setSketchSpacing] = useState(2.0);
  const [sketchAngle, setSketchAngle] = useState(45);
  const [sketchInset, setSketchInset] = useState(0.5);
  const [sketchPreview, setSketchPreview] = useState<VectorSubpath[] | null>(null);

  // Taş Şablonu (Rhinestone)
  const [stoneSize, setStoneSize] = useState<
    "ss6" | "ss8" | "ss10" | "ss12" | "ss16" | "ss20" | "ss30" | "custom"
  >("ss10");
  const [customStoneMm, setCustomStoneMm] = useState(3.0);
  const [stoneSpacing, setStoneSpacing] = useState(0.8);
  const [stoneLayout, setStoneLayout] = useState<"outline" | "fill" | "outline_fill">("outline_fill");
  const [stonePattern, setStonePattern] = useState<"hex" | "grid">("hex");
  const [stonePreview, setStonePreview] = useState<{
    paths: VectorSubpath[];
    stoneCount: number;
    stoneDiameterMm: number;
  } | null>(null);

  const targetVectorPaths = useMemo(() => {
    const sel = shapes.filter((s) => selectedShapeIds.includes(s.id) && s.type !== "image");
    const target = sel.length > 0 ? sel : shapes.filter((s) => s.type !== "image");
    return target.flatMap((s) => shapeToWorldPolylines(s));
  }, [shapes, selectedShapeIds]);

  const silhouetteModels = useMemo(
    () => silModels.filter((m) => m.dialect === "silhouette_cameo4"),
    [silModels],
  );
  const activeSilModel = useMemo(
    () => silhouetteModels.find((m) => m.id === silModelId) ?? silhouetteModels[0] ?? null,
    [silhouetteModels, silModelId],
  );

  useEffect(() => {
    if (!vinylProductionModalOpen) {
      setSilPreviewExpanded(false);
      return;
    }
    setHistory(clearVinylHistory<VinylModalSnapshot>(40));
    printFgPendingRef.current = 0;
    printBgPendingRef.current = 0;
    setBusy(false);
    setIsRefreshingPrint(false);
    committedPageParamsRef.current = {
      pageW,
      pageH,
      bleedMm,
      markInsetMm,
    markBottomInsetMm,
      markLengthMm,
      markThicknessMm,
    };
    committedOffsetRef.current = { x: printOffsetX, y: printOffsetY };
    void tauriApi.listPlotterCatalog().then(setSilModels).catch(() => { });
    void tauriApi.getVinylMediaPresets().then(setMediaPresets).catch(() => { });
    void tauriApi
      .discoverSilhouetteCutters()
      .then((list) => {
        setCutters(list);
        if (list.length > 0 && !list.some((c) => c.endpoint === silEndpoint)) {
          setSilEndpoint(list[0].endpoint);
        }
      })
      .catch(() => { });
  }, [vinylProductionModalOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const groupedMediaPresets = useMemo(() => {
    const map = new Map<string, typeof mediaPresets>();
    for (const p of mediaPresets) {
      const list = map.get(p.category) ?? [];
      list.push(p);
      map.set(p.category, list);
    }
    return Array.from(map.entries());
  }, [mediaPresets]);

  useEffect(() => {
    if (!vinylProductionModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      const isMod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      if (tab === "printcut") {
        if (isMod && e.shiftKey && k === "l") {
          e.preventDefault();
          e.stopPropagation();
          setLabelGrid({ enabled: !useAppStore.getState().labelGrid.enabled });
          return;
        }
        // Ok tuşları: Shift+←/→=±5° (Ctrl+Shift+←/→=±1°); taşıma: Ctrl/Alt=0.2 mm, Shift+↑/↓=5 mm, düz=1 mm
        if (
          e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight"
        ) {
          if (selectedPrintShapeIdRef.current) {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
              const deg = isMod ? 1 : 5;
              rotateSelectedPrintShapeRef.current(e.key === "ArrowLeft" ? deg : -deg);
              return;
            }
            const step = isMod || e.altKey ? 0.2 : e.shiftKey ? 5 : 1;
            const dx = e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
            const dy = e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0;
            nudgeSelectedPrintShapeRef.current(dx, dy);
          }
          return;
        }
        if (isMod && k === "a") {
          const pv = printPreviewRef.current;
          if (!pv) return;
          e.preventDefault();
          e.stopPropagation();
          const seenGroups = new Set<string>();
          const reps: string[] = [];
          for (const item of [...pv.placedImages, ...pv.placedShapes]) {
            const gk = item.groupId ? `g:${item.groupId}` : `s:${item.shapeId}`;
            if (!seenGroups.has(gk)) {
              seenGroups.add(gk);
              reps.push(item.shapeId);
            }
          }
          setSelectedPrintShapeIds(reps);
          return;
        }
        if (isMod && k === "d") {
          e.preventDefault();
          e.stopPropagation();
          duplicateSelectedPrintShapeRef.current();
          return;
        }
        if ((isMod || (!e.shiftKey && !e.altKey)) && (k === "0" || e.code === "Digit0" || e.code === "Numpad0")) {
          e.preventDefault();
          e.stopPropagation();
          setPrintZoom(1);
          setPrintPan({ x: 0, y: 0 });
          return;
        }
      }

      if (!isMod) {
        if (tab === "printcut") {
          if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            e.stopPropagation();
            deleteSelectedPrintShapeRef.current();
          } else if (k === "r" && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            rotateSelectedPrintShapeRef.current(e.shiftKey ? 90 : -90);
          } else if (k === "h" && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            mirrorSelectedPrintShapeRef.current("h");
          } else if (k === "v" && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            mirrorSelectedPrintShapeRef.current("v");
          } else if (e.key === "Tab" && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            cyclePrintSelectionRef.current(e.shiftKey ? -1 : 1);
          } else if (k === "g" && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            alignSelectedPrintShapeRef.current();
          } else if (e.key === "Escape" && selectedPrintShapeIdsRef.current.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setSelectedPrintShapeIds([]);
          } else if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
            e.preventDefault();
            e.stopPropagation();
            setPrintZoom((z) => Math.min(16, z * 1.25));
          } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
            e.preventDefault();
            e.stopPropagation();
            setPrintZoom((z) => Math.max(0.5, z / 1.25));
          }
        }
        return;
      }

      if (k === "z" && e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        redoActionRef.current();
      } else if (k === "z") {
        e.preventDefault();
        e.stopPropagation();
        undoActionRef.current();
      } else if (k === "y") {
        e.preventDefault();
        e.stopPropagation();
        redoActionRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (nudgeHistoryTimerRef.current !== null) {
        window.clearTimeout(nudgeHistoryTimerRef.current);
        nudgeHistoryTimerRef.current = null;
      }
    };
  }, [vinylProductionModalOpen, tab]);

  useEffect(() => {
    if (!vinylProductionModalOpen) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void tauriApi
      .onSilhouetteJobProgress((prog) => {
        if (active) setSilLiveProgress(prog);
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => { });
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [vinylProductionModalOpen]);

  // Print & Cut sekmesinde ayar değişimlerini önizleme tuvaline canlı ve yarışmasız yansıt
  const isDraggingPrintShape = liveDragDelta !== null;
  useEffect(() => {
    if (!vinylProductionModalOpen || tab !== "printcut") return;
    if (isDraggingPrintShape) return;
    if (shapes.length === 0) {
      setPrintPreview(null);
      return;
    }
    const delayMs = printPreview === null ? 0 : 120;
    const timer = window.setTimeout(() => {
      void refreshPrintCutRef.current({ background: true });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [ // eslint-disable-line react-hooks/exhaustive-deps
    vinylProductionModalOpen,
    tab,
    pageW,
    pageH,
    bleedMm,
    markInsetMm,
    markBottomInsetMm,
    markLengthMm,
    markThicknessMm,
    compactMarks,
    markStyle,
    hideCutLinesOnPrint,
    pixelBleedEnabled,
    placementMode,
    printOffsetX,
    printOffsetY,
    printShapeOffsets,
    workspaceMaterial,
    workWidthMm,
    workHeightMm,
    shapes,
    layers,
    isDraggingPrintShape,
  ]);

  useEffect(() => {
    setTileZoom(1);
    setTilePan({ x: 0, y: 0 });
  }, [selectedTileIdx, tileResult]);

  useEffect(() => {
    const el = tileViewportRef.current;
    if (!el || !vinylProductionModalOpen || tab !== "tiling" || !tileResult) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      const prevZoom = tileZoomRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextZoom = Math.max(0.5, Math.min(16, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 1e-4) return;
      const ratio = nextZoom / prevZoom;
      tileZoomRef.current = nextZoom;
      setTileZoom(nextZoom);
      setTilePan((prev) => ({
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      }));
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [vinylProductionModalOpen, tab, tileResult, selectedTileIdx]);

  useEffect(() => {
    if (!isTilePanning) return;
    const onMove = (e: MouseEvent) => {
      const drag = tileDragRef.current;
      if (!drag) return;
      setTilePan({
        x: drag.panX + (e.clientX - drag.startX),
        y: drag.panY + (e.clientY - drag.startY),
      });
    };
    const onUp = () => {
      tileDragRef.current = null;
      setIsTilePanning(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isTilePanning]);

  useEffect(() => {
    const el = printViewportRef.current;
    if (!el || !vinylProductionModalOpen || tab !== "printcut" || !printPreview) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      const prevZoom = printZoomRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextZoom = Math.max(0.5, Math.min(16, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 1e-4) return;
      const ratio = nextZoom / prevZoom;
      printZoomRef.current = nextZoom;
      setPrintZoom(nextZoom);
      setPrintPan((prev) => ({
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      }));
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [vinylProductionModalOpen, tab, printPreview]);

  useEffect(() => {
    if (!isPrintPanning) return;
    const onMove = (e: MouseEvent) => {
      const drag = printPanDragRef.current;
      if (!drag) return;
      setPrintPan({
        x: drag.panX + (e.clientX - drag.startX),
        y: drag.panY + (e.clientY - drag.startY),
      });
    };
    const onUp = () => {
      printPanDragRef.current = null;
      setIsPrintPanning(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isPrintPanning]);

  useEffect(() => {
    if (!liveDragDelta) return;
    const onMove = (e: MouseEvent) => {
      const drag = printShapeDragRef.current;
      const svgEl = printSvgRef.current;
      if (!drag || !svgEl || !printPreview) return;
      const rect = svgEl.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const mmPerPxX = printPreview.pageWidthMm / rect.width;
      const mmPerPxY = printPreview.pageHeightMm / rect.height;
      const rawDx = (e.clientX - drag.startClientX) * mmPerPxX;
      const rawDy = (e.clientY - drag.startClientY) * mmPerPxY;
      let dx = Math.max(drag.minDx, Math.min(drag.maxDx, rawDx));
      let dy = Math.max(drag.minDy, Math.min(drag.maxDy, rawDy));
      if (labelGrid.enabled && labelGrid.snapToCells && !e.altKey) {
        const snapLayout = computeLabelGridLayout(printPreview.pageWidthMm, printPreview.pageHeightMm, labelGrid);
        const snapTol = Math.min(6, Math.min(labelGrid.cellWidthMm, labelGrid.cellHeightMm) * 0.25);
        const nearest = findNearestLabelCell(drag.groupCenterX + dx, drag.groupCenterY + dy, snapLayout, snapTol);
        if (nearest) {
          dx = Math.max(drag.minDx, Math.min(drag.maxDx, nearest.cxMm - drag.groupCenterX));
          dy = Math.max(drag.minDy, Math.min(drag.maxDy, nearest.cyMm - drag.groupCenterY));
        }
      }
      drag.liveDx = dx;
      drag.liveDy = dy;
      setLiveDragDelta({ shapeId: drag.shapeId, dx, dy });
    };
    const onUp = () => {
      const drag = printShapeDragRef.current;
      printShapeDragRef.current = null;
      setLiveDragDelta(null);
      setLiveDragGroupIds(new Set());
      if (!drag) return;
      if (Math.abs(drag.liveDx) > 0.05 || Math.abs(drag.liveDy) > 0.05) {
        if (drag.altDuplicate) {
          duplicateSelectedPrintShapeRef.current({
            dxSvgMm: drag.liveDx,
            dySvgMm: drag.liveDy,
          });
          return;
        }
        const nextOffsets: Record<string, [number, number]> = { ...printShapeOffsets };
        for (const gid of drag.groupIds) {
          const orig = drag.origOffsets[gid] ?? [0, 0];
          nextOffsets[gid] = [
            Math.round((orig[0] + drag.liveDx) * 100) / 100,
            Math.round((orig[1] + drag.liveDy) * 100) / 100,
          ];
        }
        recordDragHistoryRef.current(nextOffsets);
        setPrintShapeOffsets(nextOffsets);
        void refreshPrintCut({ shapeOffsets: nextOffsets, background: true });
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [liveDragDelta !== null, printPreview, printShapeOffsets, labelGrid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!printMarquee) return;
    const toSvgMm = (clientX: number, clientY: number) => {
      const svgEl = printSvgRef.current;
      const pv = printPreviewRef.current;
      if (!svgEl || !pv) return null;
      const rect = svgEl.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return null;
      return {
        x: ((clientX - rect.left) / rect.width) * pv.pageWidthMm,
        y: ((clientY - rect.top) / rect.height) * pv.pageHeightMm,
      };
    };
    const onMove = (e: MouseEvent) => {
      const m = printMarqueeRef.current;
      const pt = toSvgMm(e.clientX, e.clientY);
      if (!m || !pt) return;
      m.x2 = pt.x;
      m.y2 = pt.y;
      setPrintMarquee({ x1: m.x1, y1: m.y1, x2: pt.x, y2: pt.y });
    };
    const onUp = () => {
      const m = printMarqueeRef.current;
      printMarqueeRef.current = null;
      setPrintMarquee(null);
      const pv = printPreviewRef.current;
      if (!m || !pv) return;
      const minX = Math.min(m.x1, m.x2);
      const maxX = Math.max(m.x1, m.x2);
      const minY = Math.min(m.y1, m.y2);
      const maxY = Math.max(m.y1, m.y2);
      if (maxX - minX < 1 && maxY - minY < 1) {
        if (!m.additive) setSelectedPrintShapeIds([]);
        return;
      }
      const seenGroups = new Set<string>();
      const hits: string[] = [];
      for (const item of [...pv.placedImages, ...pv.placedShapes]) {
        const [bx, by, bw, bh] = item.boundsMm;
        const intersects = bx < maxX && bx + bw > minX && by < maxY && by + bh > minY;
        if (!intersects) continue;
        const gk = item.groupId ? `g:${item.groupId}` : `s:${item.shapeId}`;
        if (!seenGroups.has(gk)) {
          seenGroups.add(gk);
          hits.push(item.shapeId);
        }
      }
      if (m.additive && selectedPrintShapeIdsRef.current.length > 0) {
        const next = new Set(selectedPrintShapeIdsRef.current);
        for (const id of hits) next.add(id);
        setSelectedPrintShapeIds(Array.from(next));
      } else {
        setSelectedPrintShapeIds(hits);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [printMarquee !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedPrintMemberSet = useMemo(() => {
    const out = new Set<string>();
    if (!printPreview || selectedPrintShapeIds.length === 0) return out;
    const allItems = [...printPreview.placedImages, ...printPreview.placedShapes];
    const selectedGroups = new Set<string>();
    for (const id of selectedPrintShapeIds) {
      out.add(id);
      const hit = allItems.find((x) => x.shapeId === id);
      if (hit?.groupId) selectedGroups.add(hit.groupId);
    }
    if (selectedGroups.size > 0) {
      for (const item of allItems) {
        if (item.groupId && selectedGroups.has(item.groupId)) {
          out.add(item.shapeId);
        }
      }
    }
    return out;
  }, [printPreview, selectedPrintShapeIds]);

  const selectedPrintDesignCount = useMemo(() => {
    if (selectedPrintShapeIds.length <= 1) return selectedPrintShapeIds.length;
    const allItems = printPreview ? [...printPreview.placedImages, ...printPreview.placedShapes] : [];
    const groupKeys = new Set<string>();
    for (const id of selectedPrintShapeIds) {
      const hit = allItems.find((x) => x.shapeId === id);
      const sh = hit ?? shapes.find((s) => s.id === id);
      groupKeys.add(sh?.groupId ? `g:${sh.groupId}` : `s:${id}`);
    }
    return groupKeys.size;
  }, [selectedPrintShapeIds, printPreview, shapes]);

  const designSheetOrigin = useMemo(() => {
    if (workspaceMaterial.enabled) {
      const mb = resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm);
      return { xMm: mb.minX, topYMm: mb.maxY };
    }
    return { xMm: 0, topYMm: workHeightMm };
  }, [workspaceMaterial, workWidthMm, workHeightMm]);

  const printLabelLayout = useMemo(
    () =>
      computeLabelGridLayout(
        printPreview?.pageWidthMm ?? pageW,
        printPreview?.pageHeightMm ?? pageH,
        labelGrid,
      ),
    [printPreview?.pageWidthMm, printPreview?.pageHeightMm, pageW, pageH, labelGrid],
  );

  const labelMarkOverlapWarning = useMemo(() => {
    if (!labelGrid.enabled || !printPreview || printPreview.forbiddenZonesMm.length === 0) return null;
    let overlapCount = 0;
    for (const cell of printLabelLayout.cells) {
      if (cell.disabled) continue;
      const hits = printPreview.forbiddenZonesMm.some(
        ([zx, zy, zw, zh]) =>
          cell.xMm < zx + zw &&
          cell.xMm + cell.widthMm > zx &&
          cell.yMm < zy + zh &&
          cell.yMm + cell.heightMm > zy,
      );
      if (hits) overlapCount += 1;
    }
    if (overlapCount === 0) return null;
    return `${overlapCount} aktif etiket hücresi kayıt işareti yasak bölgesiyle çakışıyor.`;
  }, [labelGrid.enabled, printPreview, printLabelLayout]);

  const outOfPageCount = useMemo(() => {
    if (!printPreview) return 0;
    const pw = printPreview.pageWidthMm;
    const ph = printPreview.pageHeightMm;
    let count = 0;
    for (const item of [...printPreview.placedImages, ...printPreview.placedShapes]) {
      const [bx, by, bw, bh] = item.boundsMm;
      if (bx < -0.5 || by < -0.5 || bx + bw > pw + 0.5 || by + bh > ph + 0.5) {
        count += 1;
      }
    }
    return count;
  }, [printPreview]);

  const currentTileReq = () => ({
    paths: targetVectorPaths,
    sheetWidthMm: Math.max(10, sheetW),
    sheetHeightMm: Math.max(10, sheetH),
    overlapMm: Math.max(0, overlapMm),
    addRegMarks,
    skipEmpty,
  });

  const currentPrintReq = (overrides?: {
    pageWidthMm?: number;
    pageHeightMm?: number;
    markInsetMm?: number;
    markBottomInsetMm?: number;
    markLengthMm?: number;
    markThicknessMm?: number;
    compactMarks?: boolean;
    markStyle?: "silhouette_3" | "four_corner";
    bleedMm?: number;
    placementMode?: "preserve" | "center" | "top_left";
    offsetXMm?: number;
    offsetYMm?: number;
    shapeOffsets?: Record<string, [number, number]>;
    hideCutLinesOnPrint?: boolean;
    pixelBleedEnabled?: boolean;
  }) => ({
    pageWidthMm: Math.max(50, overrides?.pageWidthMm ?? pageW),
    pageHeightMm: Math.max(50, overrides?.pageHeightMm ?? pageH),
    markInsetMm: Math.max(2, overrides?.markInsetMm ?? markInsetMm),
    markBottomInsetMm: Math.max(2, overrides?.markBottomInsetMm ?? markBottomInsetMm),
    markLengthMm: Math.max(3, overrides?.markLengthMm ?? markLengthMm),
    markThicknessMm: Math.max(0.2, overrides?.markThicknessMm ?? markThicknessMm),
    compactMarks: overrides?.compactMarks ?? compactMarks,
    markStyle: overrides?.markStyle ?? markStyle,
    bleedMm: Math.max(0, overrides?.bleedMm ?? bleedMm),
    placementMode: overrides?.placementMode ?? placementMode,
    offsetXMm: overrides?.offsetXMm ?? printOffsetX,
    offsetYMm: overrides?.offsetYMm ?? printOffsetY,
    shapeOffsets: overrides?.shapeOffsets ?? printShapeOffsets,
    sheetOriginXMm: designSheetOrigin.xMm,
    sheetOriginTopYMm: designSheetOrigin.topYMm,
    hideCutLinesOnPrint: overrides?.hideCutLinesOnPrint ?? hideCutLinesOnPrint,
    pixelBleedEnabled: overrides?.pixelBleedEnabled ?? pixelBleedEnabled,
    shapes,
    layers,
  });

  const refreshPrintCut = async (overrides?: {
    pageWidthMm?: number;
    pageHeightMm?: number;
    markInsetMm?: number;
    markBottomInsetMm?: number;
    markLengthMm?: number;
    markThicknessMm?: number;
    compactMarks?: boolean;
    markStyle?: "silhouette_3" | "four_corner";
    bleedMm?: number;
    placementMode?: "preserve" | "center" | "top_left";
    offsetXMm?: number;
    offsetYMm?: number;
    shapeOffsets?: Record<string, [number, number]>;
    hideCutLinesOnPrint?: boolean;
    pixelBleedEnabled?: boolean;
    shapesOverride?: typeof shapes;
    layersOverride?: typeof layers;
    background?: boolean;
  }) => {
    const reqId = ++printReqIdRef.current;
    const isBg = Boolean(overrides?.background);
    if (isBg) {
      printBgPendingRef.current += 1;
      setIsRefreshingPrint(true);
    } else {
      printFgPendingRef.current += 1;
      setBusy(true);
    }
    try {
      const base = currentPrintReq(overrides);
      const out = await tauriApi.generatePrintCutSheet({
        ...base,
        shapes: overrides?.shapesOverride ?? base.shapes,
        layers: overrides?.layersOverride ?? base.layers,
      });
      if (reqId === printReqIdRef.current) {
        setPrintPreview(out);
        setSilRegBox(out.regmarkBoxMm);
        setPrintPreviewError(null);
      }
    } catch (err) {
      if (reqId === printReqIdRef.current) {
        const msg = `Baskı önizleme hatası: ${errorToText(err)}`;
        setPrintPreviewError(msg);
        if (!isBg) {
          pushToast("error", msg);
        }
      }
    } finally {
      if (isBg) {
        printBgPendingRef.current = Math.max(0, printBgPendingRef.current - 1);
        if (printBgPendingRef.current === 0) {
          setIsRefreshingPrint(false);
        }
      } else {
        printFgPendingRef.current = Math.max(0, printFgPendingRef.current - 1);
        if (printFgPendingRef.current === 0) {
          setBusy(false);
        }
      }
    }
  };

  const captureSnapshot = (overrides?: Partial<VinylModalSnapshot>): VinylModalSnapshot => ({
    tab,
    pageW,
    pageH,
    bleedMm,
    markInsetMm,
    markBottomInsetMm,
    markLengthMm,
    markThicknessMm,
    compactMarks,
    markStyle,
    hideCutLinesOnPrint,
    pixelBleedEnabled,
    placementMode,
    printOffsetX,
    printOffsetY,
    printShapeOffsets: cloneShapeOffsets(printShapeOffsets),
    selectedPrintShapeId,
    selectedPrintShapeIds: [...selectedPrintShapeIds],
    cameoSyncedShapes,
    silMediaW,
    silMediaH,
    silUseRegmarks,
    silRegQuad,
    silRegBox: [...silRegBox] as [number, number, number, number],
    silMirror,
    ...overrides,
    ...(overrides?.printShapeOffsets
      ? { printShapeOffsets: cloneShapeOffsets(overrides.printShapeOffsets) }
      : {}),
    ...(overrides?.silRegBox
      ? { silRegBox: [...overrides.silRegBox] as [number, number, number, number] }
      : {}),
  });

  const recordHistory = (
    label: string,
    before: VinylModalSnapshot,
    after: VinylModalSnapshot,
    mutatedCanvas = false,
  ) => {
    setHistory((prev) =>
      pushVinylHistory(prev, {
        label,
        before,
        after,
        mutatedCanvas,
      }),
    );
  };

  const applySnapshot = (
    snap: VinylModalSnapshot,
    shouldRefreshPrintCut: boolean,
    storeShapesOverride?: typeof shapes,
    storeLayersOverride?: typeof layers,
  ) => {
    setTab(snap.tab);
    setPageW(snap.pageW);
    setPageH(snap.pageH);
    setBleedMm(snap.bleedMm);
    setMarkInsetMm(snap.markInsetMm);
    setMarkBottomInsetMm(snap.markBottomInsetMm ?? snap.markInsetMm);
    setMarkLengthMm(snap.markLengthMm);
    setMarkThicknessMm(snap.markThicknessMm);
    setCompactMarks(snap.compactMarks);
    setMarkStyle(snap.markStyle);
    setHideCutLinesOnPrint(snap.hideCutLinesOnPrint);
    setPixelBleedEnabled(snap.pixelBleedEnabled);
    setPlacementMode(snap.placementMode);
    setPrintOffsetX(snap.printOffsetX);
    setPrintOffsetY(snap.printOffsetY);
    setPrintShapeOffsets(cloneShapeOffsets(snap.printShapeOffsets));
    setSelectedPrintShapeIds(
      snap.selectedPrintShapeIds && snap.selectedPrintShapeIds.length > 0
        ? [...snap.selectedPrintShapeIds]
        : snap.selectedPrintShapeId
          ? [snap.selectedPrintShapeId]
          : [],
    );
    cameoSyncedSourceShapesRef.current = snap.cameoSyncedShapes ? shapes : null;
    setCameoSyncedShapes(snap.cameoSyncedShapes);
    setSilMediaW(snap.silMediaW);
    setSilMediaH(snap.silMediaH);
    setSilUseRegmarks(snap.silUseRegmarks);
    setSilRegQuad(snap.silRegQuad);
    setSilRegBox([...snap.silRegBox] as [number, number, number, number]);
    setSilMirror(snap.silMirror);
    setSilPreviewOnlyLayerId(null);
    committedPageParamsRef.current = {
      pageW: snap.pageW,
      pageH: snap.pageH,
      bleedMm: snap.bleedMm,
      markInsetMm: snap.markInsetMm,
      markBottomInsetMm: snap.markBottomInsetMm ?? snap.markInsetMm,
      markLengthMm: snap.markLengthMm,
      markThicknessMm: snap.markThicknessMm,
    };
    committedOffsetRef.current = { x: snap.printOffsetX, y: snap.printOffsetY };
    if (shouldRefreshPrintCut) {
      void refreshPrintCut({
        pageWidthMm: snap.pageW,
        pageHeightMm: snap.pageH,
        bleedMm: snap.bleedMm,
        markInsetMm: snap.markInsetMm,
        markBottomInsetMm: snap.markBottomInsetMm ?? snap.markInsetMm,
        markLengthMm: snap.markLengthMm,
        markThicknessMm: snap.markThicknessMm,
        compactMarks: snap.compactMarks,
        markStyle: snap.markStyle,
        placementMode: snap.placementMode,
        offsetXMm: snap.printOffsetX,
        offsetYMm: snap.printOffsetY,
        shapeOffsets: snap.printShapeOffsets,
        hideCutLinesOnPrint: snap.hideCutLinesOnPrint,
        pixelBleedEnabled: snap.pixelBleedEnabled,
        shapesOverride: storeShapesOverride,
        layersOverride: storeLayersOverride,
        background: true,
      });
    }
  };

  const handleVinylUndo = () => {
    if (busy || !canVinylUndo(history)) return;
    const { state: nextHist, entry } = popVinylUndo(history);
    if (!entry) return;
    setHistory(nextHist);
    if (entry.mutatedCanvas) {
      useAppStore.getState().undo();
    }
    const freshStore = useAppStore.getState();
    applySnapshot(
      entry.before,
      entry.before.tab === "printcut" || printPreview !== null,
      freshStore.shapes,
      freshStore.layers,
    );
    pushToast("info", `Geri alındı: ${entry.label}`);
  };

  const handleVinylRedo = () => {
    if (busy || !canVinylRedo(history)) return;
    const { state: nextHist, entry } = popVinylRedo(history);
    if (!entry) return;
    setHistory(nextHist);
    if (entry.mutatedCanvas) {
      useAppStore.getState().redo();
    }
    const freshStore = useAppStore.getState();
    applySnapshot(
      entry.after,
      entry.after.tab === "printcut" || printPreview !== null,
      freshStore.shapes,
      freshStore.layers,
    );
    pushToast("info", `Yinelendi: ${entry.label}`);
  };

  const commitOffsetInput = (patch?: { x?: number; y?: number }) => {
    const nextX = patch?.x ?? printOffsetX;
    const nextY = patch?.y ?? printOffsetY;
    if (
      nextX === committedOffsetRef.current.x &&
      nextY === committedOffsetRef.current.y
    ) {
      return;
    }
    const before = captureSnapshot({
      printOffsetX: committedOffsetRef.current.x,
      printOffsetY: committedOffsetRef.current.y,
    });
    const after = captureSnapshot({ printOffsetX: nextX, printOffsetY: nextY });
    committedOffsetRef.current = { x: nextX, y: nextY };
    recordHistory("Sayfa kaydırma", before, after, false);
    void refreshPrintCut({ offsetXMm: nextX, offsetYMm: nextY, background: true });
  };

  const commitPageParamsHistory = (
    patch?: Partial<{
      pageW: number;
      pageH: number;
      bleedMm: number;
      markInsetMm: number;
      markBottomInsetMm: number;
      markLengthMm: number;
      markThicknessMm: number;
    }>,
  ) => {
    const prev = committedPageParamsRef.current;
    const next = {
      pageW: patch?.pageW ?? pageW,
      pageH: patch?.pageH ?? pageH,
      bleedMm: patch?.bleedMm ?? bleedMm,
      markInsetMm: patch?.markInsetMm ?? markInsetMm,
      markBottomInsetMm: patch?.markBottomInsetMm ?? markBottomInsetMm,
      markLengthMm: patch?.markLengthMm ?? markLengthMm,
      markThicknessMm: patch?.markThicknessMm ?? markThicknessMm,
    };
    if (
      prev.pageW === next.pageW &&
      prev.pageH === next.pageH &&
      prev.bleedMm === next.bleedMm &&
      prev.markInsetMm === next.markInsetMm &&
      prev.markBottomInsetMm === next.markBottomInsetMm &&
      prev.markLengthMm === next.markLengthMm &&
      prev.markThicknessMm === next.markThicknessMm
    ) {
      return;
    }
    const before = captureSnapshot(prev);
    const after = captureSnapshot(next);
    committedPageParamsRef.current = next;
    recordHistory("Sayfa/işaret ayarı", before, after, false);
  };

  recordDragHistoryRef.current = (nextOffsets) => {
    const before = captureSnapshot();
    const after = captureSnapshot({ printShapeOffsets: nextOffsets });
    recordHistory("Parça taşıma", before, after, false);
  };
  const expandPrintAnchorIdsToShapes = (anchorIds: string[], allShapes: CanvasShape[]) => {
    const groupIds = new Set<string>();
    const directIds = new Set<string>();
    for (const id of anchorIds) {
      const sh = allShapes.find((s) => s.id === id);
      if (!sh) continue;
      if (sh.groupId) groupIds.add(sh.groupId);
      else directIds.add(sh.id);
    }
    return allShapes.filter(
      (s) => directIds.has(s.id) || (s.groupId ? groupIds.has(s.groupId) : false),
    );
  };

  const handleDeleteSelectedPrintShape = () => {
    if (busy || selectedPrintShapeIds.length === 0) return;
    const store = useAppStore.getState();
    const candidateShapes = expandPrintAnchorIdsToShapes(selectedPrintShapeIds, store.shapes);
    if (candidateShapes.length === 0) {
      setSelectedPrintShapeIds([]);
      return;
    }
    const unlockedIds = candidateShapes.filter((s) => !s.locked).map((s) => s.id);
    if (unlockedIds.length === 0) {
      pushToast("warning", "Seçili parça kilitli; silmek için kilidi açın (Ctrl+L).");
      return;
    }
    const before = captureSnapshot();
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    for (const id of unlockedIds) {
      delete nextOffsets[id];
    }
    store.selectShapes(unlockedIds);
    store.deleteSelectedShape();
    const fresh = useAppStore.getState();
    const after = captureSnapshot({
      printShapeOffsets: nextOffsets,
      selectedPrintShapeId: null,
      selectedPrintShapeIds: [],
      cameoSyncedShapes: null,
    });
    recordHistory("Seçili parçayı sil", before, after, true);
    setPrintShapeOffsets(nextOffsets);
    setSelectedPrintShapeIds([]);
    setCameoSyncedShapes(null);
    if (fresh.shapes.length === 0) {
      setPrintPreview(null);
    } else {
      void refreshPrintCut({
        shapeOffsets: nextOffsets,
        shapesOverride: fresh.shapes,
        layersOverride: fresh.layers,
        background: true,
      });
    }
    pushToast("info", unlockedIds.length > 1 ? `Seçili parçalar silindi (${unlockedIds.length} nesne).` : "Seçili parça silindi.");
  };

  const handleRotateSelectedPrintShape = (degCCW: number) => {
    if (busy || selectedPrintShapeIds.length === 0) return;
    if (!Number.isFinite(degCCW) || Math.abs(degCCW) < 1e-4) return;
    const store = useAppStore.getState();
    const candidateShapes = expandPrintAnchorIdsToShapes(selectedPrintShapeIds, store.shapes);
    if (candidateShapes.length === 0) {
      setSelectedPrintShapeIds([]);
      return;
    }
    const unlockedIds = candidateShapes.filter((s) => !s.locked).map((s) => s.id);
    if (unlockedIds.length === 0) {
      pushToast("warning", "Seçili parça kilitli; döndürmek için kilidi açın (Ctrl+L).");
      return;
    }
    const before = captureSnapshot();
    store.selectShapes(unlockedIds);
    store.rotateSelected(degCCW);
    const fresh = useAppStore.getState();
    const after = captureSnapshot({ cameoSyncedShapes: null });
    const displayDeg = Math.round(-degCCW * 10) / 10;
    recordHistory(`Parçayı döndür (${displayDeg > 0 ? `+${displayDeg}` : displayDeg}°)`, before, after, true);
    setCameoSyncedShapes(null);
    void refreshPrintCut({
      shapesOverride: fresh.shapes,
      layersOverride: fresh.layers,
      background: true,
    });
  };

  const getSelectedPrintSelectionBounds = (anchorIds: string[]) => {
    if (!printPreview || anchorIds.length === 0) return null;
    const allItems = [...printPreview.placedImages, ...printPreview.placedShapes];
    const selectedGroups = new Set<string>();
    const directIds = new Set<string>();
    const groupKeys = new Set<string>();
    for (const id of anchorIds) {
      const hit = allItems.find((x) => x.shapeId === id);
      if (!hit) continue;
      if (hit.groupId) {
        selectedGroups.add(hit.groupId);
        groupKeys.add(`g:${hit.groupId}`);
      } else {
        directIds.add(hit.shapeId);
        groupKeys.add(`s:${hit.shapeId}`);
      }
    }
    const members = allItems.filter(
      (x) => directIds.has(x.shapeId) || (x.groupId ? selectedGroups.has(x.groupId) : false),
    );
    if (members.length === 0) return null;
    let gMinX = Infinity;
    let gMinY = Infinity;
    let gMaxX = -Infinity;
    let gMaxY = -Infinity;
    for (const m of members) {
      gMinX = Math.min(gMinX, m.boundsMm[0]);
      gMinY = Math.min(gMinY, m.boundsMm[1]);
      gMaxX = Math.max(gMaxX, m.boundsMm[0] + m.boundsMm[2]);
      gMaxY = Math.max(gMaxY, m.boundsMm[1] + m.boundsMm[3]);
    }
    return {
      members,
      memberIds: members.map((m) => m.shapeId),
      groupCount: groupKeys.size,
      minX: gMinX,
      minY: gMinY,
      maxX: gMaxX,
      maxY: gMaxY,
      width: gMaxX - gMinX,
      height: gMaxY - gMinY,
    };
  };

  const getSelectedPrintGroupBounds = (targetId: string) =>
    getSelectedPrintSelectionBounds([targetId]);

  const handleNudgeSelectedPrintShape = (dxMm: number, dyMm: number) => {
    if (busy || selectedPrintShapeIds.length === 0 || !printPreview) return;
    const grp = getSelectedPrintSelectionBounds(selectedPrintShapeIds);
    if (!grp) return;
    const [sx, sy, sw, sh] =
      placementMode === "preserve"
        ? [0, 0, printPreview.pageWidthMm, printPreview.pageHeightMm]
        : printPreview.safeAreaMm;
    const clampedDx = Math.max(sx - grp.minX, Math.min(sx + sw - grp.maxX, dxMm));
    const clampedDy = Math.max(sy - grp.minY, Math.min(sy + sh - grp.maxY, dyMm));
    if (Math.abs(clampedDx) < 1e-4 && Math.abs(clampedDy) < 1e-4) return;

    if (!nudgeBeforeSnapshotRef.current) {
      nudgeBeforeSnapshotRef.current = captureSnapshot();
    }
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    for (const gid of grp.memberIds) {
      const orig = nextOffsets[gid] ?? [0, 0];
      nextOffsets[gid] = [
        Math.round((orig[0] + clampedDx) * 100) / 100,
        Math.round((orig[1] + clampedDy) * 100) / 100,
      ];
    }
    setPrintShapeOffsets(nextOffsets);
    void refreshPrintCut({ shapeOffsets: nextOffsets, background: true });

    if (nudgeHistoryTimerRef.current !== null) {
      window.clearTimeout(nudgeHistoryTimerRef.current);
    }
    nudgeHistoryTimerRef.current = window.setTimeout(() => {
      nudgeHistoryTimerRef.current = null;
      const beforeSnap = nudgeBeforeSnapshotRef.current;
      nudgeBeforeSnapshotRef.current = null;
      if (beforeSnap) {
        const afterSnap = captureSnapshot({ printShapeOffsets: nextOffsets });
        recordHistory("Parça kaydır (Ok)", beforeSnap, afterSnap, false);
      }
    }, 400);
  };

  const handleDuplicateSelectedPrintShape = (deltaOverride?: { dxSvgMm: number; dySvgMm: number }) => {
    if (busy || selectedPrintShapeIds.length === 0) return;
    const store = useAppStore.getState();
    const seenGroups = new Set<string>();
    const seedIds: string[] = [];
    for (const id of selectedPrintShapeIds) {
      const sh = store.shapes.find((s) => s.id === id);
      if (!sh) continue;
      const gk = sh.groupId ? `g:${sh.groupId}` : `s:${sh.id}`;
      if (!seenGroups.has(gk)) {
        seenGroups.add(gk);
        seedIds.push(id);
      }
    }
    if (seedIds.length === 0) {
      setSelectedPrintShapeIds([]);
      return;
    }

    let shiftX = 6;
    let shiftY = 0;
    const grp = getSelectedPrintSelectionBounds(selectedPrintShapeIds);
    if (printPreview && grp) {
      const [sx, sy, sw, sh] = printPreview.safeAreaMm;
      if (deltaOverride) {
        shiftX = deltaOverride.dxSvgMm;
        shiftY = deltaOverride.dySvgMm;
      } else {
        const gap = Math.max(1, fillGapMm);
        const rightFit = grp.maxX + gap + grp.width <= sx + sw + 0.05;
        const downFit = grp.maxY + gap + grp.height <= sy + sh + 0.05;
        if (rightFit) {
          shiftX = grp.width + gap;
          shiftY = 0;
        } else if (downFit) {
          shiftX = sx - grp.minX;
          shiftY = grp.height + gap;
        } else {
          shiftX = 6;
          shiftY = 6;
        }
      }
      shiftX = Math.max(sx - grp.minX, Math.min(sx + sw - grp.maxX, shiftX));
      shiftY = Math.max(sy - grp.minY, Math.min(sy + sh - grp.maxY, shiftY));
    }

    const before = captureSnapshot();
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    let curShapes = store.shapes;
    const newPrimaryIds: string[] = [];
    let totalCloned = 0;
    for (const seedId of seedIds) {
      const cloned = clonePrintCutGroupShapes(curShapes, seedId, createShapeId);
      if (!cloned) continue;
      curShapes = cloned.nextShapes;
      newPrimaryIds.push(cloned.primaryCloneId);
      totalCloned += cloned.clonedMembers.length;
      for (const [srcId, cloneId] of Object.entries(cloned.sourceToCloneId)) {
        const origOff = printShapeOffsets[srcId] ?? [0, 0];
        nextOffsets[cloneId] = [
          Math.round((origOff[0] + shiftX) * 100) / 100,
          Math.round((origOff[1] + shiftY) * 100) / 100,
        ];
      }
    }
    if (newPrimaryIds.length === 0) {
      setSelectedPrintShapeIds([]);
      return;
    }

    commitAtomicCanvasState(curShapes, store.layers, newPrimaryIds);
    const after = captureSnapshot({
      printShapeOffsets: nextOffsets,
      selectedPrintShapeId: newPrimaryIds[newPrimaryIds.length - 1],
      selectedPrintShapeIds: newPrimaryIds,
      cameoSyncedShapes: null,
    });
    recordHistory("Parçayı çoğalt", before, after, true);
    setPrintShapeOffsets(nextOffsets);
    setSelectedPrintShapeIds(newPrimaryIds);
    setCameoSyncedShapes(null);
    void refreshPrintCut({
      shapeOffsets: nextOffsets,
      shapesOverride: curShapes,
      layersOverride: store.layers,
      background: true,
    });
    pushToast("info", newPrimaryIds.length > 1 ? `${newPrimaryIds.length} grup çoğaltıldı (${totalCloned} nesne).` : totalCloned > 1 ? `Grup çoğaltıldı (${totalCloned} nesne).` : "Parça çoğaltıldı.");
  };

  const handleMirrorSelectedPrintShape = (axis: "h" | "v") => {
    if (busy || selectedPrintShapeIds.length === 0) return;
    const store = useAppStore.getState();
    const candidateShapes = expandPrintAnchorIdsToShapes(selectedPrintShapeIds, store.shapes);
    if (candidateShapes.length === 0) {
      setSelectedPrintShapeIds([]);
      return;
    }
    const unlockedIds = candidateShapes.filter((s) => !s.locked).map((s) => s.id);
    if (unlockedIds.length === 0) {
      pushToast("warning", "Seçili parça kilitli; aynalamak için kilidi açın (Ctrl+L).");
      return;
    }
    const before = captureSnapshot();
    store.selectShapes(unlockedIds);
    store.mirrorSelected(axis);
    const fresh = useAppStore.getState();
    const after = captureSnapshot({ cameoSyncedShapes: null });
    recordHistory(axis === "h" ? "Parçayı yatay aynala" : "Parçayı dikey aynala", before, after, true);
    setCameoSyncedShapes(null);
    void refreshPrintCut({
      shapesOverride: fresh.shapes,
      layersOverride: fresh.layers,
      background: true,
    });
  };

  const handleCyclePrintSelection = (dir: 1 | -1) => {
    if (!printPreview) return;
    const nextId = getNextPrintCutGroupId(
      printPreview.placedImages,
      printPreview.placedShapes,
      selectedPrintShapeId,
      dir,
    );
    if (nextId) setSelectedPrintShapeId(nextId);
  };

  const handleAlignSelectedPrintShape = () => {
    if (busy || selectedPrintShapeIds.length === 0 || !printPreview) return;
    const grp = getSelectedPrintSelectionBounds(selectedPrintShapeIds);
    if (!grp) return;
    const [sx, sy, sw, sh] = printPreview.safeAreaMm;
    const targetCenterX = sx + (sw - grp.width) / 2;
    const targetCenterY = sy + (sh - grp.height) / 2;
    const isNearCenter =
      Math.abs(grp.minX - targetCenterX) < 1.0 && Math.abs(grp.minY - targetCenterY) < 1.0;
    const targetX = isNearCenter ? sx : targetCenterX;
    const targetY = isNearCenter ? sy : targetCenterY;
    const dx = targetX - grp.minX;
    const dy = targetY - grp.minY;
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return;

    const before = captureSnapshot();
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    for (const gid of grp.memberIds) {
      const orig = nextOffsets[gid] ?? [0, 0];
      nextOffsets[gid] = [
        Math.round((orig[0] + dx) * 100) / 100,
        Math.round((orig[1] + dy) * 100) / 100,
      ];
    }
    const after = captureSnapshot({ printShapeOffsets: nextOffsets });
    recordHistory(isNearCenter ? "Parçayı sol-üste hizala" : "Parçayı ortala", before, after, false);
    setPrintShapeOffsets(nextOffsets);
    void refreshPrintCut({ shapeOffsets: nextOffsets, background: true });
  };

  const handlePrintCenterInCell = () => {
    if (busy || !selectedPrintShapeId || !printPreview) return;
    const grp = getSelectedPrintGroupBounds(selectedPrintShapeId);
    if (!grp) return;
    const gCx = grp.minX + grp.width * 0.5;
    const gCy = grp.minY + grp.height * 0.5;
    const target =
      findNearestLabelCell(gCx, gCy, printLabelLayout) ??
      printLabelLayout.cells.find((c) => !c.disabled) ??
      null;
    if (!target) return;
    const dx = target.cxMm - gCx;
    const dy = target.cyMm - gCy;
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return;

    const before = captureSnapshot();
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    for (const gid of grp.memberIds) {
      const orig = nextOffsets[gid] ?? [0, 0];
      nextOffsets[gid] = [
        Math.round((orig[0] + dx) * 100) / 100,
        Math.round((orig[1] + dy) * 100) / 100,
      ];
    }
    const after = captureSnapshot({ printShapeOffsets: nextOffsets });
    recordHistory("Etiket hücresine ortala", before, after, false);
    setPrintShapeOffsets(nextOffsets);
    void refreshPrintCut({ shapeOffsets: nextOffsets, background: true });
    pushToast("info", `Parça #${target.index} etiket hücresine ortalandı.`);
  };

  const handlePrintFitToCell = () => {
    if (busy || !selectedPrintShapeId || !printPreview) return;
    const grp = getSelectedPrintGroupBounds(selectedPrintShapeId);
    if (!grp || grp.width < 1e-4 || grp.height < 1e-4) return;
    const gCx = grp.minX + grp.width * 0.5;
    const gCy = grp.minY + grp.height * 0.5;
    const target =
      findNearestLabelCell(gCx, gCy, printLabelLayout) ??
      printLabelLayout.cells.find((c) => !c.disabled) ??
      null;
    if (!target) return;

    const store = useAppStore.getState();
    const memberSet = new Set(grp.memberIds);
    const targetShapes = store.shapes.filter((s) => memberSet.has(s.id) && !s.locked);
    if (targetShapes.length === 0) return;
    const oldBounds = getSelectionBounds(targetShapes);
    if (!oldBounds) return;
    const oldW = oldBounds.maxX - oldBounds.minX;
    const oldH = oldBounds.maxY - oldBounds.minY;
    if (oldW < 1e-4 || oldH < 1e-4) return;

    const fitScale = computeFitScaleForCell(
      oldW,
      oldH,
      labelGrid.cellWidthMm,
      labelGrid.cellHeightMm,
      labelGrid.safeMarginMm,
    );
    const newW = oldW * fitScale;
    const newH = oldH * fitScale;
    const oldCx = (oldBounds.minX + oldBounds.maxX) * 0.5;
    const oldCy = (oldBounds.minY + oldBounds.maxY) * 0.5;
    const newBounds = {
      minX: oldCx - newW * 0.5,
      maxX: oldCx + newW * 0.5,
      minY: oldCy - newH * 0.5,
      maxY: oldCy + newH * 0.5,
    };

    const nextShapes = store.shapes.map((sh) =>
      memberSet.has(sh.id) && !sh.locked ? remapShapeBounds(sh, oldBounds, newBounds) : sh,
    );
    const before = captureSnapshot();
    const nextOffsets = cloneShapeOffsets(printShapeOffsets);
    const dx = target.cxMm - gCx;
    const dy = target.cyMm - gCy;
    for (const gid of grp.memberIds) {
      const orig = nextOffsets[gid] ?? [0, 0];
      nextOffsets[gid] = [
        Math.round((orig[0] + dx) * 100) / 100,
        Math.round((orig[1] + dy) * 100) / 100,
      ];
    }

    commitAtomicCanvasState(nextShapes, store.layers, store.selectedShapeIds);
    const after = captureSnapshot({ printShapeOffsets: nextOffsets, cameoSyncedShapes: null });
    recordHistory("Etiket hücresine sığdır", before, after, true);
    setPrintShapeOffsets(nextOffsets);
    setCameoSyncedShapes(null);
    void refreshPrintCut({
      shapeOffsets: nextOffsets,
      shapesOverride: nextShapes,
      layersOverride: store.layers,
      background: true,
    });
    pushToast("success", `Parça #${target.index} etiket hücresine sığdırıldı.`);
  };

  const handlePrintFillAllCells = async () => {
    if (busy) return;
    const store = useAppStore.getState();
    const allGroups = buildPrintCutNestGroups(store.shapes, store.layers);
    if (allGroups.length === 0) {
      pushToast("warning", "Sayfayı doldurmak için en az bir etiket/şekil olmalıdır.");
      return;
    }
    const activeCells = printLabelLayout.cells.filter((c) => !c.disabled);
    if (activeCells.length === 0) {
      pushToast("warning", "Doldurulacak aktif etiket hücresi bulunamadı.");
      return;
    }

    const selIds =
      selectedPrintShapeIds.length > 0 ? selectedPrintShapeIds : store.selectedShapeIds;
    const selSet = new Set(selIds);
    const matchedGroups = allGroups.filter((g) => g.memberIds.some((id) => selSet.has(id)));
    const seedGroups = matchedGroups.length > 0 ? matchedGroups : [allGroups[0]];

    const keepSeedKeys = new Set(seedGroups.map((g) => g.groupKey));
    const otherProdIds = new Set<string>();
    for (const g of allGroups) {
      if (!keepSeedKeys.has(g.groupKey)) {
        for (const id of g.memberIds) otherProdIds.add(id);
      }
    }

    // Place each design directly at its target cell center in Design world coordinates
    // and switch to "preserve" mode so Design canvas and Print & Cut stay 1:1 synced.
    let curShapes = store.shapes.filter((sh) => !otherProdIds.has(sh.id));
    const assignments = assignDesignsToLabelCells(
      activeCells.length,
      seedGroups.length,
      labelFillOrder,
    );

    const before = captureSnapshot();
    const movedById = new Map<string, CanvasShape>();
    const usedSeed = new Set<number>();
    const clones: CanvasShape[] = [];

    for (let cellIdx = 0; cellIdx < activeCells.length; cellIdx += 1) {
      const designIdx = assignments[cellIdx];
      const seedGroup = seedGroups[designIdx];
      const cell = activeCells[cellIdx];
      const gcx = (seedGroup.bounds.minX + seedGroup.bounds.maxX) * 0.5;
      const gcy = (seedGroup.bounds.minY + seedGroup.bounds.maxY) * 0.5;
      const worldDx = designSheetOrigin.xMm + cell.cxMm - gcx;
      const worldDy = designSheetOrigin.topYMm - cell.cyMm - gcy;

      if (!usedSeed.has(designIdx)) {
        usedSeed.add(designIdx);
        for (const sh of seedGroup.shapes) {
          movedById.set(sh.id, translateShape(sh, worldDx, worldDy));
        }
      } else {
        const newGroupId = seedGroup.shapes.length > 1 ? createShapeId("lblgrp") : undefined;
        for (const sh of seedGroup.shapes) {
          const moved = translateShape(sh, worldDx, worldDy);
          clones.push({
            ...moved,
            id: createShapeId(sh.type),
            ...(newGroupId ? { groupId: newGroupId } : { groupId: undefined }),
          });
        }
      }
    }

    // Drop any seed groups that had no cell assigned (when activeCells < seedGroups)
    if (usedSeed.size < seedGroups.length) {
      const unusedIds = new Set<string>();
      seedGroups.forEach((g, idx) => {
        if (!usedSeed.has(idx)) {
          for (const mid of g.memberIds) unusedIds.add(mid);
        }
      });
      curShapes = curShapes.filter((sh) => !unusedIds.has(sh.id));
    }

    curShapes = [...curShapes.map((sh) => movedById.get(sh.id) ?? sh), ...clones];

    const usedPrimaryIds = seedGroups
      .filter((_, idx) => usedSeed.has(idx))
      .map((g) => g.memberIds[0]);
    const finalSelIds = usedPrimaryIds.length > 0 ? usedPrimaryIds : [seedGroups[0].memberIds[0]];

    commitAtomicCanvasState(curShapes, store.layers, finalSelIds);
    setPlacementMode("preserve");
    setPrintOffsetX(0);
    setPrintOffsetY(0);
    committedOffsetRef.current = { x: 0, y: 0 };
    setPrintShapeOffsets({});
    setSelectedPrintShapeIds(finalSelIds);
    setCameoSyncedShapes(null);
    const after = captureSnapshot({
      placementMode: "preserve",
      printOffsetX: 0,
      printOffsetY: 0,
      printShapeOffsets: {},
      selectedPrintShapeId: finalSelIds[finalSelIds.length - 1],
      selectedPrintShapeIds: finalSelIds,
      cameoSyncedShapes: null,
    });
    recordHistory("Etiket hücrelerini doldur", before, after, true);
    if (usedSeed.size > 1) {
      pushToast(
        "success",
        `${usedSeed.size} farklı tasarım ${activeCells.length} etiket hücresine dağıtıldı (${labelFillOrder === "block" ? "Eşit Blok" : "Sırayla"}).`,
      );
    } else {
      pushToast("success", `${activeCells.length} etiket hücresi merkezlenerek dolduruldu.`);
    }
    await refreshPrintCut({
      placementMode: "preserve",
      offsetXMm: 0,
      offsetYMm: 0,
      shapeOffsets: {},
      shapesOverride: curShapes,
      layersOverride: store.layers,
      background: true,
    });
  };

  refreshPrintCutRef.current = refreshPrintCut;
  deleteSelectedPrintShapeRef.current = handleDeleteSelectedPrintShape;
  rotateSelectedPrintShapeRef.current = handleRotateSelectedPrintShape;
  nudgeSelectedPrintShapeRef.current = handleNudgeSelectedPrintShape;
  duplicateSelectedPrintShapeRef.current = handleDuplicateSelectedPrintShape;
  mirrorSelectedPrintShapeRef.current = handleMirrorSelectedPrintShape;
  cyclePrintSelectionRef.current = handleCyclePrintSelection;
  alignSelectedPrintShapeRef.current = handleAlignSelectedPrintShape;
  undoActionRef.current = handleVinylUndo;
  redoActionRef.current = handleVinylRedo;

  const calOffsetX = machineSettings.vinyl?.printCalOffsetXMm ?? 0;
  const calOffsetY = machineSettings.vinyl?.printCalOffsetYMm ?? 0;
  const calScaleX = machineSettings.vinyl?.printCalScaleXPct ?? 100;
  const calScaleY = machineSettings.vinyl?.printCalScaleYPct ?? 100;

  const patchPrintCal = (patch: {
    printCalOffsetXMm?: number;
    printCalOffsetYMm?: number;
    printCalScaleXPct?: number;
    printCalScaleYPct?: number;
  }) => {
    setMachineSettings({
      vinyl: {
        mechanism: machineSettings.vinyl?.mechanism ?? "gpgl",
        penUpVal: machineSettings.vinyl?.penUpVal ?? 90,
        penDownVal: machineSettings.vinyl?.penDownVal ?? 25,
        penDwellSec: machineSettings.vinyl?.penDwellSec ?? 0.08,
        bladeOffsetMm: machineSettings.vinyl?.bladeOffsetMm ?? 0.25,
        swivelMinAngleDeg: machineSettings.vinyl?.swivelMinAngleDeg ?? 20,
        outputHpgl: machineSettings.vinyl?.outputHpgl ?? false,
        ...machineSettings.vinyl,
        ...patch,
      },
    });
  };

  const currentSilReq = (onlyLayerId?: string) => {
    const baseShapes = cameoSyncedShapes ?? shapes;
    const filteredLayers = (onlyLayerId
      ? layers.filter((l) => l.id === onlyLayerId && !l.isToolLayer)
      : layers.filter((l) => !l.isToolLayer && !silDisabledLayerIds.has(l.id))
    ).map((l) => ({ ...l, visible: true, output: true }));
    const allowedIds = new Set(filteredLayers.map((l) => l.id));
    const filteredShapes = baseShapes.filter((sh) => allowedIds.has(sh.layerId));
    return {
      modelId: silModelId,
      matId: silMatId,
      mediaWidthMm: Math.max(20, silMediaW),
      mediaHeightMm: Math.max(20, silMediaH),
      defaultForce: Math.max(1, silForce),
      defaultSpeed: Math.max(1, silSpeed),
      cutOrder: silCutOrder,
      interiorFirst: silInteriorFirst,
      mirrorHorizontal: silMirror,
      weldOnCut: silWeld,
      closedOvercutMm: Math.max(0, silClosedOvercut),
      lineOvercutMm: Math.max(0, silLineOvercut),
      trackEnhancing: silTrackEnhance,
      regmarks: silUseRegmarks
        ? {
          leftMm: silRegBox[0],
          topMm: silRegBox[1],
          widthMm: silRegBox[2],
          lengthMm: silRegBox[3],
          autoSearch: true,
          quad: silRegQuad,
          markLengthMm,
          markThicknessMm,
        }
        : null,
      printCal: silUseRegmarks
        ? {
          offsetXMm: calOffsetX,
          offsetYMm: calOffsetY,
          scaleXPct: calScaleX,
          scaleYPct: calScaleY,
        }
        : null,
      shapes: filteredShapes,
      layers: filteredLayers,
    };
  };

  const currentSilReqRef = useRef(currentSilReq);
  currentSilReqRef.current = currentSilReq;

  const isSilSending = Boolean(silLiveProgress && !silLiveProgress.done);

  useEffect(() => {
    if (activeWorkspaceTab !== "send" || tab !== "cameo" || isSilSending) return;
    const req = currentSilReqRef.current(silPreviewOnlyLayerId ?? undefined);
    const hasVectors = req.shapes.some((s) => s.type !== "image");
    if (!hasVectors) {
      silDryRunSeqRef.current += 1;
      setSilDryRun(null);
      setSilDryRunError(null);
      setSilDryRunRefreshing(false);
      return;
    }

    setSilDryRunRefreshing(true);
    const timer = window.setTimeout(() => {
      const seq = ++silDryRunSeqRef.current;
      void tauriApi
        .buildSilhouetteDryRun(req)
        .then((res) => {
          if (silDryRunSeqRef.current !== seq) return;
          setSilDryRun(res);
          setSilDryRunError(null);
        })
        .catch((err) => {
          if (silDryRunSeqRef.current !== seq) return;
          setSilDryRunError(errorToText(err));
        })
        .finally(() => {
          if (silDryRunSeqRef.current === seq) {
            setSilDryRunRefreshing(false);
          }
        });
    }, 140);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeWorkspaceTab,
    tab,
    isSilSending,
    silModelId,
    silMatId,
    silMediaW,
    silMediaH,
    silForce,
    silSpeed,
    silCutOrder,
    silInteriorFirst,
    silMirror,
    silWeld,
    silClosedOvercut,
    silLineOvercut,
    silTrackEnhance,
    silUseRegmarks,
    silRegQuad,
    silRegBox,
    markLengthMm,
    markThicknessMm,
    calOffsetX,
    calOffsetY,
    calScaleX,
    calScaleY,
    silDisabledLayerIds,
    silPreviewOnlyLayerId,
    cameoSyncedShapes,
    shapes,
    layers,
  ]);

  const handlePlanTiling = async () => {
    if (targetVectorPaths.length === 0) {
      pushToast("warning", "Paftalama için tuvalde en az bir vektör şekil olmalıdır.");
      return;
    }
    setBusy(true);
    try {
      const res = await tauriApi.planVinylTiling(currentTileReq());
      setTileResult(res);
      setSelectedTileIdx(0);
      pushToast(
        "success",
        `Paftalama hazır: ${res.cols}×${res.rows} ızgara (${res.nonEmptySheets} dolu pafta).`,
      );
    } catch (err) {
      pushToast("error", `Paftalama hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImportSelectedTile = () => {
    const tile = tileResult?.sheets[selectedTileIdx];
    if (!tile) return;
    const toAdd = [];
    const cutShape = buildVectorShapeFromPolylines(
      createShapeId(`tile-r${tile.row + 1}c${tile.col + 1}`),
      layers.find((l) => !l.isToolLayer)?.id ?? "layer-cut",
      tile.paths,
    );
    if (cutShape) toAdd.push(cutShape);
    if (tile.markPaths.length > 0) {
      const t1 = layers.find((l) => l.id === "layer-tool-1")?.id ?? "layer-tool-1";
      const markShape = buildVectorShapeFromPolylines(
        createShapeId(`tmark-r${tile.row + 1}c${tile.col + 1}`),
        t1,
        tile.markPaths,
      );
      if (markShape) toAdd.push(markShape);
    }
    if (toAdd.length === 0) {
      pushToast("warning", "Seçili paftada içe aktarılacak kesim yolu yok.");
      return;
    }
    addShapes(toAdd, true);
    pushToast(
      "success",
      `Pafta R${tile.row + 1}C${tile.col + 1} tuvale eklendi (kayıt işaretleri T1 katmanında).`,
    );
    setVinylProductionModalOpen(false);
  };

  const handleExportAllTiles = async () => {
    if (targetVectorPaths.length === 0) return;
    try {
      const dir = await open({ directory: true, title: "Pafta SVG Klasörünü Seç" });
      if (!dir || typeof dir !== "string") return;
      setBusy(true);
      const files = await tauriApi.exportTiledSheetsSvg(dir, "vinil_pafta", currentTileReq());
      pushToast("success", `${files.length} adet pafta SVG dosyası kaydedildi.`);
    } catch (err) {
      pushToast("error", `Pafta dışa aktarma hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewPrintCut = async () => {
    await refreshPrintCut();
  };

  const handleDirectPrintPrintCut = async () => {
    if (busy || shapes.length === 0) return;
    setBusy(true);
    try {
      const out = await tauriApi.generatePrintCutSheet(currentPrintReq());
      const iframe = document.createElement("iframe");
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      document.body.appendChild(iframe);

      const cleanup = () => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      };
      const timer = window.setTimeout(cleanup, 60_000);

      const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
      if (!doc) {
        window.clearTimeout(timer);
        cleanup();
        throw new Error("Yazdırma penceresi oluşturulamadı.");
      }

      doc.open();
      doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>
        @page { size: ${out.pageWidthMm}mm ${out.pageHeightMm}mm; margin: 0; }
        html, body { margin: 0; padding: 0; background: #fff; width: ${out.pageWidthMm}mm; height: ${out.pageHeightMm}mm; overflow: hidden; }
        svg { display: block; width: ${out.pageWidthMm}mm; height: ${out.pageHeightMm}mm; }
      </style></head><body>${out.svgContent}</body></html>`);
      doc.close();

      const win = iframe.contentWindow;
      if (win) {
        win.addEventListener("afterprint", () => {
          window.clearTimeout(timer);
          cleanup();
        });
      }
      window.setTimeout(() => {
        win?.focus();
        win?.print();
      }, 250);
      pushToast("info", "Yazdırma penceresi açıldı. Ölçeği %100 (Gerçek Boyut) olarak seçin.");
    } catch (err) {
      pushToast("error", `Doğrudan yazdırma hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportPrintCut = async (format: "svg" | "png" | "pdf") => {
    try {
      const titleMap = {
        pdf: "Print & Cut PDF Kaydet (1:1 Gerçek Boyut)",
        png: "Print & Cut PNG Kaydet (300 DPI)",
        svg: "Print & Cut SVG Kaydet",
      };
      const defaultMap = {
        pdf: "print_cut_1to1.pdf",
        png: "print_cut_300dpi.png",
        svg: "print_cut_sayfa.svg",
      };
      const extName = {
        pdf: "PDF Belge",
        png: "PNG Görsel",
        svg: "SVG Vektör",
      };
      const filePath = await save({
        title: titleMap[format],
        defaultPath: defaultMap[format],
        filters: [{ name: extName[format], extensions: [format] }],
      });
      if (!filePath) return;
      setBusy(true);
      const bytes = await tauriApi.exportPrintCutSheet(
        filePath,
        format,
        format === "svg" ? 96 : 300,
        currentPrintReq(),
      );
      pushToast(
        "success",
        `Print & Cut ${format.toUpperCase()} kaydedildi (${(bytes / 1024).toFixed(1)} KB). Baskıda '%100 / Gerçek Boyut' seçin.`,
      );
      if (format === "pdf" && autoOpenExportedPdf) {
        try {
          await tauriApi.openFileInSystem(filePath);
        } catch (openErr) {
          pushToast("warning", `PDF kaydedildi ancak otomatik açılamadı: ${errorToText(openErr)}`);
        }
      }
    } catch (err) {
      pushToast("error", `Baskı dışa aktarma hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const visibleStickerImages = shapes.filter((s): s is ImageShape => {
    if (s.type !== "image" || s.sourceKind === "gerber_raster") return false;
    const layer = layers.find((l) => l.id === s.layerId);
    return layer ? layer.visible && !layer.isToolLayer : true;
  });

  const handleGenerateStickerContour = async () => {
    const targets = visibleStickerImages;
    if (targets.length === 0) {
      pushToast("warning", "Tuvalde önce bir PNG veya JPG etiket görseli ekleyin.");
      return;
    }
    setBusy(true);
    try {
      const before = captureSnapshot();
      const outcome = await generateStickerContoursForImages(targets, {
        cutMode: stickerCutMode,
        borderOffsetMm: stickerBorderMm,
        dieCutExtraMm: stickerDieExtraMm,
        removeHoles: stickerRemoveHoles,
      });
      if (outcome.processedCount === 0) {
        if (outcome.firstError) {
          pushToast("error", `Sticker kontur hatası: ${outcome.firstError}`);
        }
        return;
      }
      setHideCutLinesOnPrint(true);
      const after = captureSnapshot({ hideCutLinesOnPrint: true });
      recordHistory("Sticker konturu oluştur", before, after, true);
      pushToast(
        "success",
        `Sticker konturu hazır (${outcome.processedCount} görsel, ${outcome.contourCount} kesim katmanı).`,
      );
      await refreshPrintCut({
        hideCutLinesOnPrint: true,
        shapesOverride: outcome.nextShapes,
        layersOverride: outcome.nextLayers,
        background: true,
      });
    } catch (err) {
      pushToast("error", `Sticker kontur hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleFillPageWithStickers = async () => {
    if (labelGrid.enabled && printLabelLayout.activeCount > 0) {
      await handlePrintFillAllCells();
      return;
    }
    const allGroups = buildPrintCutNestGroups(shapes, layers);
    if (allGroups.length === 0) {
      pushToast("warning", "Sayfayı doldurmak için en az bir etiket/şekil olmalıdır.");
      return;
    }
    const preferredId = selectedPrintShapeId ?? selectedShapeIds[0] ?? null;
    const seedGroup =
      (preferredId ? allGroups.find((g) => g.memberIds.includes(preferredId)) : undefined) ??
      allGroups[0];
    const seed = seedGroup.shapes;
    const otherProdIds = new Set<string>();
    for (const g of allGroups) {
      if (g.groupKey !== seedGroup.groupKey) {
        for (const id of g.memberIds) otherProdIds.add(id);
      }
    }
    const preservedShapes = shapes.filter((sh) => !otherProdIds.has(sh.id));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sh of seed) {
      if (sh.type === "line") {
        minX = Math.min(minX, sh.x1, sh.x2);
        minY = Math.min(minY, sh.y1, sh.y2);
        maxX = Math.max(maxX, sh.x1, sh.x2);
        maxY = Math.max(maxY, sh.y1, sh.y2);
      } else {
        minX = Math.min(minX, sh.x);
        minY = Math.min(minY, sh.y);
        maxX = Math.max(maxX, sh.x + sh.width);
        maxY = Math.max(maxY, sh.y + sh.height);
      }
    }
    const unitW = Math.max(1, maxX - minX);
    const unitH = Math.max(1, maxY - minY);
    const safeW = Math.max(10, pageW - 2 * (markInsetMm + 7 + bleedMm));
    const safeH = Math.max(10, pageH - 2 * (markInsetMm + 7 + bleedMm));
    const gap = Math.max(0.5, fillGapMm);
    const cols = Math.floor((safeW + gap) / (unitW + gap));
    const rows = Math.floor((safeH + gap) / (unitH + gap));
    const total = cols * rows;
    if (total <= 1) {
      pushToast("info", "Bu boyutta sayfaya yalnızca 1 adet etiket sığıyor.");
      return;
    }
    const clones: typeof shapes = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue;
        const dx = c * (unitW + gap);
        const dy = -r * (unitH + gap);
        const newGid = createShapeId(`stk-r${r}c${c}`);
        for (const sh of seed) {
          if (sh.type === "line") {
            clones.push({
              ...sh,
              id: createShapeId("copy"),
              groupId: newGid,
              x1: sh.x1 + dx,
              y1: sh.y1 + dy,
              x2: sh.x2 + dx,
              y2: sh.y2 + dy,
            });
          } else {
            clones.push({
              ...sh,
              id: createShapeId("copy"),
              groupId: newGid,
              x: sh.x + dx,
              y: sh.y + dy,
            });
          }
        }
      }
    }
    const before = captureSnapshot();
    const mergedShapes = preservedShapes.concat(clones);
    commitAtomicCanvasState(mergedShapes, layers, seedGroup.memberIds);
    setPlacementMode("top_left");
    setPrintOffsetX(0);
    setPrintOffsetY(0);
    setPrintShapeOffsets({});
    setSelectedPrintShapeId(seedGroup.memberIds[0]);
    setCameoSyncedShapes(null);
    committedOffsetRef.current = { x: 0, y: 0 };
    const after = captureSnapshot({
      placementMode: "top_left",
      printOffsetX: 0,
      printOffsetY: 0,
      printShapeOffsets: {},
      selectedPrintShapeId: seedGroup.memberIds[0],
      cameoSyncedShapes: null,
    });
    recordHistory("Sayfayı etiketle doldur", before, after, true);
    pushToast("success", `Sayfa dolduruldu: ${cols}×${rows} = ${total} adet etiket!`);
    await refreshPrintCut({
      placementMode: "top_left",
      offsetXMm: 0,
      offsetYMm: 0,
      shapeOffsets: {},
      shapesOverride: mergedShapes,
      background: true,
    });
  };

  const handleAutoNestPrintCut = async (
    mode: "pack" | "fill",
    opts?: { retry?: boolean; deep?: boolean },
  ) => {
    if (busy) return;
    const spacingMm = Math.max(0.5, fillGapMm);
    const safeW = printPreview?.safeAreaMm[2] ?? Math.max(20, pageW - 2 * markInsetMm - 8);
    const safeH = printPreview?.safeAreaMm[3] ?? Math.max(20, pageH - 2 * markInsetMm - 8);
    const existing = lastNestCtxRef.current;
    const isFollowUp = Boolean(opts?.retry || opts?.deep);
    const paramsMatch = Boolean(
      existing &&
        Math.abs(existing.safeW - safeW) < 0.1 &&
        Math.abs(existing.safeH - safeH) < 0.1 &&
        Math.abs(existing.spacingMm - spacingMm) < 0.05 &&
        existing.rotStep === nestRotStep,
    );
    const canReuseCtx = Boolean(isFollowUp && existing && existing.mode === mode && paramsMatch);

    let ctx = canReuseCtx ? existing! : null;
    if (!ctx) {
      if (isFollowUp && existing && existing.mode === mode) {
        let parts = existing.parts;
        if (mode === "fill" && existing.targetGroups.length > 0) {
          const seedGroup = existing.targetGroups[0];
          const bw = Math.max(1, seedGroup.bounds.maxX - seedGroup.bounds.minX);
          const bh = Math.max(1, seedGroup.bounds.maxY - seedGroup.bounds.minY);
          const approxArea = Math.max(10, bw * bh * 0.72);
          const maxQty = Math.min(120, Math.max(2, Math.floor((safeW * safeH) / approxArea) + 4));
          parts = nestGroupsToParts(existing.targetGroups, () => maxQty);
        }
        ctx = {
          mode,
          baseShapes: existing.baseShapes,
          targetGroups: existing.targetGroups,
          parts,
          safeW,
          safeH,
          spacingMm,
          rotStep: nestRotStep,
          attempt: 0,
          best: null,
        };
      } else {
        const allGroups = buildPrintCutNestGroups(shapes, layers);
        if (allGroups.length === 0) {
          pushToast("warning", "Otomatik yerleştirme için görünür en az bir baskı/kesim nesnesi olmalıdır.");
          return;
        }
        let targetGroups = allGroups;
        let parts: NestPartInput[];
        let baseShapes: CanvasShape[];
        if (mode === "fill") {
          const selId = selectedPrintShapeId ?? selectedShapeIds[0] ?? null;
          const seedGroup =
            (selId ? allGroups.find((g) => g.memberIds.includes(selId)) : undefined) ?? allGroups[0];
          targetGroups = [seedGroup];
          const bw = Math.max(1, seedGroup.bounds.maxX - seedGroup.bounds.minX);
          const bh = Math.max(1, seedGroup.bounds.maxY - seedGroup.bounds.minY);
          const approxArea = Math.max(10, bw * bh * 0.72);
          const maxQty = Math.min(120, Math.max(2, Math.floor((safeW * safeH) / approxArea) + 4));
          parts = nestGroupsToParts(targetGroups, () => maxQty);
          const otherProdIds = new Set<string>();
          for (const g of allGroups) {
            if (g.groupKey !== seedGroup.groupKey) {
              for (const id of g.memberIds) otherProdIds.add(id);
            }
          }
          baseShapes = JSON.parse(
            JSON.stringify(shapes.filter((sh) => !otherProdIds.has(sh.id))),
          ) as CanvasShape[];
        } else {
          parts = nestGroupsToParts(targetGroups, () => 1);
          baseShapes = JSON.parse(JSON.stringify(shapes)) as CanvasShape[];
        }
        ctx = {
          mode,
          baseShapes,
          targetGroups,
          parts,
          safeW,
          safeH,
          spacingMm,
          rotStep: nestRotStep,
          attempt: 0,
          best: null,
        };
      }
      lastNestCtxRef.current = ctx;
    }

    const nextAttempt = ctx.attempt + 1;
    const seed = opts?.deep ? nextAttempt + 100 : opts?.retry ? nextAttempt : 0;
    const timeBudgetMs = opts?.deep ? 3000 : 0;

    setBusy(true);
    try {
      const res = await tauriApi.nestParts2d({
        parts: ctx.parts,
        sheetW: ctx.safeW,
        sheetH: ctx.safeH,
        marginMm: 0,
        spacingMm: ctx.spacingMm,
        rotationStepDeg: ctx.rotStep,
        seed,
        timeBudgetMs,
      });

      if (res.placements.length === 0) {
        pushToast("warning", "Güvenli alana hiçbir parça sığmadı. Sayfa boyutunu veya açı adımını kontrol edin.");
        return;
      }

      const applied = applyNestPlacementsToShapes(
        ctx.targetGroups,
        res.placements,
        ctx.baseShapes,
        createShapeId,
        {
          keepUnplaced: mode === "pack",
          parkOffsetXMm: ctx.safeW + ctx.spacingMm + 10,
          parkSpacingMm: ctx.spacingMm,
        },
      );

      const placed = res.placements.length;
      const unplaced = mode === "pack" ? res.unplacedCount : 0;
      const utilPct = Math.round(res.utilizationPct * 10) / 10;

      ctx.attempt = nextAttempt;
      const isBetter =
        !ctx.best ||
        placed > ctx.best.placed ||
        (placed === ctx.best.placed && utilPct > ctx.best.utilizationPct + 0.05);
      if (isBetter) {
        ctx.best = {
          attempt: nextAttempt,
          placed,
          unplaced,
          utilizationPct: utilPct,
          shapes: JSON.parse(JSON.stringify(applied.shapes)) as CanvasShape[],
          placedMemberIds: [...applied.placedMemberIds],
        };
      }
      const best = ctx.best!;

      const before = captureSnapshot();
      commitAtomicCanvasState(applied.shapes, layers, applied.placedMemberIds.slice(0, 1));
      setPlacementMode("top_left");
      setPrintOffsetX(0);
      setPrintOffsetY(0);
      setPrintShapeOffsets({});
      setSelectedPrintShapeId(null);
      setCameoSyncedShapes(null);
      committedOffsetRef.current = { x: 0, y: 0 };
      const after = captureSnapshot({
        placementMode: "top_left",
        printOffsetX: 0,
        printOffsetY: 0,
        printShapeOffsets: {},
        selectedPrintShapeId: null,
        cameoSyncedShapes: null,
      });
      const label = opts?.deep
        ? `Derin Auto-Nest (#${nextAttempt})`
        : opts?.retry
          ? `Alternatif Dizilim (#${nextAttempt})`
          : mode === "fill"
            ? "Akıllı Auto-Nest doldur"
            : "Otomatik yerleştir (Auto-Nest)";
      recordHistory(label, before, after, true);
      setLastNestSummary({
        mode,
        placed,
        unplaced,
        utilizationPct: utilPct,
        attempt: nextAttempt,
        bestAttempt: best.attempt,
        bestPlaced: best.placed,
        bestUtilizationPct: best.utilizationPct,
        isCurrentBest: best.attempt === nextAttempt,
      });
      pushToast(
        "success",
        `${opts?.deep ? "Derin Ara (3 sn)" : opts?.retry ? `Deneme #${nextAttempt}` : mode === "fill" ? "Akıllı Doldur" : "Auto-Nest"}: ${placed} parça (%${utilPct.toFixed(1)})${best.attempt === nextAttempt && nextAttempt > 1 ? " — ★ Yeni En İyi!" : ""}`,
      );
      await refreshPrintCut({
        placementMode: "top_left",
        offsetXMm: 0,
        offsetYMm: 0,
        shapeOffsets: {},
        shapesOverride: applied.shapes,
        background: true,
      });
    } catch (err) {
      pushToast("error", `Auto-Nest hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBestNest = async () => {
    const ctx = lastNestCtxRef.current;
    if (busy || !ctx?.best) return;
    const best = ctx.best;
    const cloned = JSON.parse(JSON.stringify(best.shapes)) as CanvasShape[];
    const before = captureSnapshot();
    commitAtomicCanvasState(cloned, layers, best.placedMemberIds.slice(0, 1));
    setPlacementMode("top_left");
    setPrintOffsetX(0);
    setPrintOffsetY(0);
    setPrintShapeOffsets({});
    setSelectedPrintShapeId(null);
    setCameoSyncedShapes(null);
    committedOffsetRef.current = { x: 0, y: 0 };
    const after = captureSnapshot({
      placementMode: "top_left",
      printOffsetX: 0,
      printOffsetY: 0,
      printShapeOffsets: {},
      selectedPrintShapeId: null,
      cameoSyncedShapes: null,
    });
    recordHistory(`En iyi dizilime dön (#${best.attempt})`, before, after, true);
    setLastNestSummary({
      mode: ctx.mode,
      placed: best.placed,
      unplaced: best.unplaced,
      utilizationPct: best.utilizationPct,
      attempt: best.attempt,
      bestAttempt: best.attempt,
      bestPlaced: best.placed,
      bestUtilizationPct: best.utilizationPct,
      isCurrentBest: true,
    });
    pushToast("success", `En iyi dizilim geri yüklendi: #${best.attempt} (${best.placed} parça, %${best.utilizationPct.toFixed(1)}).`);
    await refreshPrintCut({
      placementMode: "top_left",
      offsetXMm: 0,
      offsetYMm: 0,
      shapeOffsets: {},
      shapesOverride: cloned,
      background: true,
    });
  };

  const handlePreviewSketch = async () => {
    if (targetVectorPaths.length === 0) {
      pushToast("warning", "Dolgu üretimi için kapalı bir vektör şekil seçin.");
      return;
    }
    setBusy(true);
    try {
      const res = await tauriApi.generateSketchFill({
        paths: targetVectorPaths,
        pattern: sketchPattern,
        spacingMm: sketchSpacing,
        angleDeg: sketchAngle,
        insetMm: sketchInset,
      });
      setSketchPreview(res.paths);
      pushToast("info", `Kalem dolgusu hazır (${res.lineCount} çizgi/halka).`);
    } catch (err) {
      pushToast("error", `Kalem dolgu hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddSketchToCanvas = () => {
    if (!sketchPreview || sketchPreview.length === 0) return;
    const lid = activeLayerId || layers.find((l) => !l.isToolLayer)?.id || "layer-cut";
    const sh = buildVectorShapeFromPolylines(createShapeId("sketch"), lid, sketchPreview);
    if (sh) {
      addShapes([sh], true);
      pushToast("success", "Kalem/folyo dolgu yolu tuvale eklendi.");
      setVinylProductionModalOpen(false);
    }
  };

  const handlePreviewStones = async () => {
    if (targetVectorPaths.length === 0) {
      pushToast("warning", "Taş şablonu için en az bir vektör şekil seçin.");
      return;
    }
    setBusy(true);
    try {
      const res = await tauriApi.generateRhinestoneTemplate({
        paths: targetVectorPaths,
        stoneSize,
        customStoneMm: stoneSize === "custom" ? customStoneMm : undefined,
        spacingMm: stoneSpacing,
        layout: stoneLayout,
        pattern: stonePattern,
      });
      setStonePreview(res);
      pushToast(
        "info",
        `Taş şablonu hazır: ${res.stoneCount} adet Ø${res.stoneDiameterMm.toFixed(1)} mm.`,
      );
    } catch (err) {
      pushToast("error", `Taş şablonu hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddStonesToCanvas = () => {
    if (!stonePreview || stonePreview.paths.length === 0) return;
    const lid = activeLayerId || layers.find((l) => !l.isToolLayer)?.id || "layer-cut";
    const sh = buildVectorShapeFromPolylines(createShapeId("stones"), lid, stonePreview.paths);
    if (sh) {
      addShapes([sh], true);
      pushToast("success", `${stonePreview.stoneCount} taşlı şablon tuvale eklendi.`);
      setVinylProductionModalOpen(false);
    }
  };

  const activeTile = tileResult?.sheets[selectedTileIdx] ?? null;

  if (!vinylProductionModalOpen) return null;

  return (
    <div className="flex-1 min-h-0 w-full bg-bg flex flex-col overflow-hidden">
      <div className="bg-panel w-full h-full flex flex-col overflow-hidden">
        <div className="h-10 px-4 border-b border-border flex items-center justify-between gap-2 shrink-0 bg-panel-alt">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-xs font-semibold text-text flex items-center gap-2 shrink-0">
              {activeWorkspaceTab === "printcut" ? (
                <>
                  <Printer className="w-4 h-4 text-purple-600" />
                  Print &amp; Cut Sayfa Yerleşimi
                </>
              ) : activeWorkspaceTab === "send" ? (
                <>
                  <Cpu className="w-4 h-4 text-emerald-600" />
                  Kesiciye Gönder (Cameo 5 Alpha / Plotter)
                </>
              ) : (
                <>
                  <Layers className="w-4 h-4 text-purple-600" />
                  Paftalama &amp; Craft Araçları
                </>
              )}
            </span>
            {activeWorkspaceTab === "send" && (() => {
              const orderChanged = sendColOrder.some((c, i) => c !== DEFAULT_SEND_COL_ORDER[i]);
              const anyHidden = sendColHidden.device_send || sendColHidden.layers;
              const floatingIds = (["device", "media", "actions", "layers"] as SendPanelId[]).filter(
                (pid) => sendPanelFloating[pid],
              );
              const showReset = orderChanged || anyHidden || floatingIds.length > 0;
              if (!showReset) return null;
              return (
                <div className="flex items-center gap-1 overflow-x-auto min-w-0">
                  {sendColHidden.device_send && (
                    <button
                      type="button"
                      onClick={() => setSendColHidden((prev) => ({ ...prev, device_send: false }))}
                      className="h-6 px-2 rounded-full border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-medium text-accent whitespace-nowrap shrink-0"
                    >
                      + Cihaz &amp; Gönderim
                    </button>
                  )}
                  {sendColHidden.layers && (
                    <button
                      type="button"
                      onClick={() => setSendColHidden((prev) => ({ ...prev, layers: false }))}
                      className="h-6 px-2 rounded-full border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-medium text-accent whitespace-nowrap shrink-0"
                    >
                      + Katmanlar
                    </button>
                  )}
                  {floatingIds.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => toggleSendPanelFloat(pid)}
                      title={`${SEND_PANEL_LABELS[pid]} panelini sütuna geri sabitle`}
                      className="h-6 px-2 rounded-full border border-border bg-bg hover:border-accent text-[10px] font-medium text-text flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Pin className="w-2.5 h-2.5 text-accent" />
                      {SEND_PANEL_LABELS[pid]}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={resetSendLayout}
                    title="Gönderim ekranı düzenini sıfırla"
                    className="h-6 px-2 rounded-full border border-border bg-bg hover:border-accent text-[10px] text-muted hover:text-text flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    Düzeni Sıfırla
                  </button>
                </div>
              );
            })()}
            {activeWorkspaceTab === "craft" && (
              <div className="flex rounded overflow-hidden border border-border bg-bg text-[11px] overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setTab("tiling")}
                  className={`h-7 px-2.5 flex items-center gap-1.5 whitespace-nowrap ${
                    tab === "tiling" ? "bg-purple-600 text-white font-medium" : "text-muted hover:text-text"
                  }`}
                >
                  <Grid className="w-3.5 h-3.5" />
                  Paftalama
                </button>
                <button
                  type="button"
                  onClick={() => setTab("sketch")}
                  className={`h-7 px-2.5 flex items-center gap-1.5 border-l border-border whitespace-nowrap ${
                    tab === "sketch" ? "bg-purple-600 text-white font-medium" : "text-muted hover:text-text"
                  }`}
                >
                  <PenTool className="w-3.5 h-3.5" />
                  Kalem Dolgu
                </button>
                <button
                  type="button"
                  onClick={() => setTab("rhinestone")}
                  className={`h-7 px-2.5 flex items-center gap-1.5 border-l border-border whitespace-nowrap ${
                    tab === "rhinestone" ? "bg-purple-600 text-white font-medium" : "text-muted hover:text-text"
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Taş Şablonu
                </button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center rounded border border-border bg-bg overflow-hidden">
              <button
                type="button"
                disabled={busy || !canVinylUndo(history)}
                onClick={handleVinylUndo}
                title={
                  peekVinylUndoLabel(history)
                    ? `Geri Al: ${peekVinylUndoLabel(history)} (Ctrl+Z)`
                    : "Geri Al (Ctrl+Z)"
                }
                className="h-7 px-2 flex items-center gap-1 text-[11px] text-text hover:bg-surface disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Geri Al</span>
                {history.past.length > 0 && (
                  <span className="text-[10px] font-mono text-muted">({history.past.length})</span>
                )}
              </button>
              <button
                type="button"
                disabled={busy || !canVinylRedo(history)}
                onClick={handleVinylRedo}
                title={
                  peekVinylRedoLabel(history)
                    ? `Yinele: ${peekVinylRedoLabel(history)} (Ctrl+Y)`
                    : "Yinele (Ctrl+Y)"
                }
                className="h-7 px-2 flex items-center gap-1 text-[11px] text-text border-l border-border hover:bg-surface disabled:opacity-35 disabled:hover:bg-transparent"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span>Yinele</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => setActiveWorkspaceTab("design")}
              title="Tasarım tuvaline dön"
              className="h-7 px-2 rounded border border-border bg-bg hover:bg-surface flex items-center gap-1 text-[11px] text-muted hover:text-text shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>Tuval</span>
            </button>
          </div>
        </div>

        {tab === "tiling" && (
          <div className="flex-1 flex min-h-0">
            <div className="w-72 border-r border-border p-3.5 space-y-3 text-xs overflow-y-auto shrink-0">
              <div className="space-y-1.5">
                <div className="text-[10px] font-semibold text-muted uppercase">Hazır Pafta Boyutu</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SHEET_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setSheetW(p.w);
                        setSheetH(p.h);
                      }}
                      className="h-7 px-2 rounded border border-border bg-bg hover:border-purple-500/60 text-[10px] text-text"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] text-muted">Pafta G (mm)</span>
                  <NumericInput min={10} max={5000} value={sheetW} onChange={setSheetW} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-muted">Pafta Y (mm)</span>
                  <NumericInput min={10} max={5000} value={sheetH} onChange={setSheetH} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[10px] text-muted">Bindirme / Overlap (mm)</span>
                <NumericInput min={0} max={200} step={1} value={overlapMm} onChange={setOverlapMm} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={addRegMarks} onChange={(e) => setAddRegMarks(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>3 Köşe Kayıt İşaretleri + Çentikler</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={skipEmpty} onChange={(e) => setSkipEmpty(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>Boş Paftaları Atla</span>
              </label>
              <div className="pt-1 space-y-1.5">
                <button type="button" disabled={busy} onClick={handlePlanTiling} className="w-full h-8 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold disabled:opacity-40">
                  {busy ? "Hesaplanıyor..." : "Paftaları Hesapla"}
                </button>
                <button type="button" disabled={!activeTile} onClick={handleImportSelectedTile} className="w-full h-8 rounded border border-purple-500/50 bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 font-medium disabled:opacity-40">
                  Seçili Paftayı Tuvale Al
                </button>
                <button type="button" disabled={busy || !tileResult} onClick={handleExportAllTiles} className="w-full h-8 rounded border border-border bg-surface hover:border-accent text-text flex items-center justify-center gap-1.5 disabled:opacity-40">
                  <Download className="w-3.5 h-3.5" />
                  Tüm Paftaları SVG Kaydet
                </button>
              </div>
            </div>
            <div className="flex-1 bg-bg p-3.5 flex flex-col gap-2.5 min-w-0 min-h-0">
              {!tileResult || !activeTile ? (
                <div className="flex-1 flex items-center justify-center text-xs text-muted text-center px-6">
                  Plotter eninden geniş tasarımları bindirmeli ve hizalama işaretli paftalara bölmek
                  için &ldquo;Paftaları Hesapla&rdquo; düğmesine tıklayın.
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2 shrink-0">
                    <div className="text-[11px] text-muted font-mono truncate">
                      Tasarım: {tileResult.boardWidthMm.toFixed(1)}×{tileResult.boardHeightMm.toFixed(1)} mm • Izgara:{" "}
                      {tileResult.cols}×{tileResult.rows} • Dolu: {tileResult.nonEmptySheets}/{tileResult.totalSheets} •{" "}
                      <span className="text-purple-300 font-semibold">
                        R{activeTile.row + 1}C{activeTile.col + 1} ({activeTile.widthMm.toFixed(0)}×{activeTile.heightMm.toFixed(0)} mm, {activeTile.paths.length} yol)
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setTileZoom((z) => Math.max(0.5, z / 1.25))}
                        title="Uzaklaştır"
                        className="h-6 w-6 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center justify-center text-muted hover:text-text"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-12 text-center text-[10px] font-mono text-text">
                        {Math.round(tileZoom * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => setTileZoom((z) => Math.min(16, z * 1.25))}
                        title="Yakınlaştır"
                        className="h-6 w-6 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center justify-center text-muted hover:text-text"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTileZoom(1);
                          setTilePan({ x: 0, y: 0 });
                        }}
                        title="Görünümü Sıfırla"
                        className="h-6 px-2 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center gap-1 text-[10px] text-muted hover:text-text"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Sıfırla
                      </button>
                    </div>
                  </div>

                  <div
                    ref={tileViewportRef}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      tileDragRef.current = {
                        startX: e.clientX,
                        startY: e.clientY,
                        panX: tilePan.x,
                        panY: tilePan.y,
                      };
                      setIsTilePanning(true);
                    }}
                    onDoubleClick={() => {
                      setTileZoom(1);
                      setTilePan({ x: 0, y: 0 });
                    }}
                    className={`flex-1 min-h-0 relative rounded-lg border border-border bg-[#0f1116] overflow-hidden select-none flex items-center justify-center ${isTilePanning ? "cursor-grabbing" : "cursor-grab"
                      }`}
                  >
                    <div
                      style={{
                        transform: `translate(${tilePan.x}px, ${tilePan.y}px) scale(${tileZoom})`,
                        transformOrigin: "center center",
                      }}
                      className="w-full h-full p-4 flex items-center justify-center pointer-events-none"
                    >
                      <svg
                        viewBox={`-4 -4 ${Math.max(1, activeTile.widthMm + 8)} ${Math.max(1, activeTile.heightMm + 8)}`}
                        className="w-full h-full max-w-full max-h-full"
                        preserveAspectRatio="xMidYMid meet"
                      >
                        <rect
                          x={0}
                          y={0}
                          width={Math.max(1, activeTile.widthMm)}
                          height={Math.max(1, activeTile.heightMm)}
                          fill="#151922"
                          stroke="#334155"
                          strokeWidth={1}
                          strokeDasharray="4 3"
                          vectorEffect="non-scaling-stroke"
                        />
                        {activeTile.paths.map((sp, i) => (
                          <path
                            key={`c-${i}`}
                            d={
                              sp.points
                                .map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(activeTile.heightMm - y).toFixed(2)}`)
                                .join(" ") + (sp.closed ? " Z" : "")
                            }
                            fill="none"
                            stroke="#c084fc"
                            strokeWidth={1.6}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {activeTile.markPaths.map((sp, i) => (
                          <path
                            key={`m-${i}`}
                            d={
                              sp.points
                                .map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(activeTile.heightMm - y).toFixed(2)}`)
                                .join(" ") + (sp.closed ? " Z" : "")
                            }
                            fill="none"
                            stroke="#f8fafc"
                            strokeWidth={1.2}
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </svg>
                    </div>
                    <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/60 border border-border/60 text-[10px] text-muted pointer-events-none">
                      Tekerlek: Yakınlaştır • Sürükle: Kaydır • Çift Tık: Sıfırla
                    </div>
                  </div>

                  <div className="shrink-0 flex gap-2 overflow-x-auto pb-1">
                    {tileResult.sheets.map((sh, idx) => (
                      <button
                        key={`${sh.row}-${sh.col}`}
                        type="button"
                        onClick={() => setSelectedTileIdx(idx)}
                        className={`w-32 shrink-0 p-1.5 rounded-lg border text-left transition-colors ${idx === selectedTileIdx
                          ? "border-purple-400 bg-purple-500/15"
                          : "border-border bg-panel hover:border-purple-500/50"
                          }`}
                      >
                        <div className="flex items-center justify-between text-[10px] font-mono font-semibold text-text mb-1">
                          <span>R{sh.row + 1}C{sh.col + 1}</span>
                          <span className="text-[9px] text-muted">{sh.paths.length}</span>
                        </div>
                        <svg viewBox={`0 0 ${Math.max(1, sh.widthMm)} ${Math.max(1, sh.heightMm)}`} className="w-full h-14 bg-[#111317] rounded border border-border/60">
                          {sh.paths.map((sp, i) => (
                            <path key={`c-${i}`} d={sp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(sh.heightMm - y).toFixed(2)}`).join(" ") + (sp.closed ? " Z" : "")} fill="none" stroke="#a855f7" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
                          ))}
                          {sh.markPaths.map((sp, i) => (
                            <path key={`m-${i}`} d={sp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(sh.heightMm - y).toFixed(2)}`).join(" ") + (sp.closed ? " Z" : "")} fill="none" stroke="#e5e7eb" strokeWidth={0.9} vectorEffect="non-scaling-stroke" />
                          ))}
                        </svg>
                        <div className="mt-0.5 text-[9px] font-mono text-muted text-center">{sh.widthMm.toFixed(0)}×{sh.heightMm.toFixed(0)} mm</div>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {tab === "printcut" && (
          <div className="flex-1 flex min-h-0">
            <div className="w-72 border-r border-border p-3.5 space-y-3 text-xs overflow-y-auto shrink-0">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold text-muted uppercase">Baskı Sayfası</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSavingPageName(savingPageName === null ? `${Math.round(pageW)}×${Math.round(pageH)}` : null)}
                      className="text-[9px] text-accent hover:underline flex items-center gap-0.5"
                      title="Mevcut sayfa boyutunu kaydet"
                    >
                      <Save className="w-2.5 h-2.5" />
                      Kaydet
                    </button>
                    {customPageSizes.some(
                      (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                    ) && (
                      <button
                        type="button"
                        onClick={() => {
                          const match = customPageSizes.find(
                            (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                          );
                          if (!match) return;
                          const next = deleteCustomPageSize(customPageSizes, match.id);
                          setCustomPageSizes(next);
                          saveCustomPageSizes(next);
                          pushToast("info", `Sayfa boyutu silindi: ${match.name}`);
                        }}
                        className="text-[9px] text-danger hover:underline flex items-center gap-0.5"
                        title="Bu özel sayfa boyutunu sil"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                </div>
                <select
                  value={
                    PAGE_PRESETS.find(
                      (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                    )?.label ??
                    customPageSizes.find(
                      (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                    )?.id ??
                    "__custom__"
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    const std = PAGE_PRESETS.find((item) => item.label === val);
                    const cst = customPageSizes.find((item) => item.id === val);
                    const target = std
                      ? { label: std.label, w: std.w, h: std.h }
                      : cst
                        ? { label: cst.name, w: cst.w, h: cst.h }
                        : null;
                    if (!target || (pageW === target.w && pageH === target.h)) return;
                    const before = captureSnapshot();
                    const after = captureSnapshot({ pageW: target.w, pageH: target.h });
                    recordHistory(`Sayfa boyutu: ${target.label}`, before, after, false);
                    setPageW(target.w);
                    setPageH(target.h);
                    committedPageParamsRef.current = {
                      ...committedPageParamsRef.current,
                      pageW: target.w,
                      pageH: target.h,
                    };
                    void refreshPrintCut({ pageWidthMm: target.w, pageHeightMm: target.h, background: true });
                  }}
                  className="w-full h-7 rounded bg-bg border border-border px-2 text-[11px] text-text"
                >
                  <optgroup label="Standart Boyutlar">
                    {PAGE_PRESETS.map((p) => (
                      <option key={p.label} value={p.label}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  {customPageSizes.length > 0 && (
                    <optgroup label="Özel Boyutlarım">
                      {customPageSizes.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.w}×{p.h} mm)
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!PAGE_PRESETS.some(
                    (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                  ) &&
                    !customPageSizes.some(
                      (p) => Math.abs(p.w - pageW) < 0.05 && Math.abs(p.h - pageH) < 0.05,
                    ) && (
                      <option value="__custom__">
                        Özel ({pageW}×{pageH} mm)
                      </option>
                    )}
                </select>
                {savingPageName !== null && (
                  <div className="flex gap-1 pt-0.5">
                    <input
                      type="text"
                      value={savingPageName}
                      onChange={(e) => setSavingPageName(e.target.value)}
                      placeholder="Boyut adı..."
                      className="flex-1 min-w-0 h-6 rounded bg-bg border border-border px-1.5 text-[10px] text-text"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const name = savingPageName.trim();
                        if (!name) return;
                        const next = upsertCustomPageSize(customPageSizes, {
                          id: `cpage-${Date.now()}`,
                          name,
                          w: pageW,
                          h: pageH,
                        });
                        setCustomPageSizes(next);
                        saveCustomPageSizes(next);
                        setSavingPageName(null);
                        pushToast("success", `Özel sayfa boyutu kaydedildi: ${name}`);
                      }}
                      className="h-6 px-2 rounded bg-accent text-white text-[10px]"
                    >
                      Ekle
                    </button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1"><span className="text-[10px] text-muted">Sayfa G (mm)</span><NumericInput min={50} max={1500} value={pageW} onChange={setPageW} onCommit={(v) => commitPageParamsHistory({ pageW: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">Sayfa Y (mm)</span><NumericInput min={50} max={1500} value={pageH} onChange={setPageH} onCommit={(v) => commitPageParamsHistory({ pageH: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">Taşma Payı / Bleed</span><NumericInput min={0} max={10} step={0.25} value={bleedMm} onChange={setBleedMm} onCommit={(v) => commitPageParamsHistory({ bleedMm: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">İşaret Kenar (mm)</span><NumericInput min={2} max={80} value={markInsetMm} onChange={setMarkInsetMm} onCommit={(v) => commitPageParamsHistory({ markInsetMm: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">Alt İşaret (mm)</span><NumericInput min={2} max={120} value={markBottomInsetMm} onChange={setMarkBottomInsetMm} onCommit={(v) => commitPageParamsHistory({ markBottomInsetMm: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">İşaret Kolu (mm)</span><NumericInput min={3} max={40} value={markLengthMm} onChange={setMarkLengthMm} onCommit={(v) => commitPageParamsHistory({ markLengthMm: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">Kalınlık (mm)</span><NumericInput min={0.2} max={3} step={0.1} value={markThicknessMm} onChange={setMarkThicknessMm} onCommit={(v) => commitPageParamsHistory({ markThicknessMm: v })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <div className="col-span-2 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setMarkBottomInsetMm(55);
                      commitPageParamsHistory({ markBottomInsetMm: 55 });
                      void refreshPrintCut({ markBottomInsetMm: 55, background: true });
                    }}
                    title="Matsız A4 beslemede alt kayıt işaretinin rulodan kaçmasını önlemek için alt payı 55 mm yapar"
                    className="h-5 px-2 rounded border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-[9.5px] text-sky-600 font-medium"
                  >
                    Matsız A4 Güvenli Alt Pay (55 mm)
                  </button>
                </div>
              </div>
              <label className="block space-y-1">
                <span className="text-[10px] text-muted">Kayıt İşareti Tipi</span>
                <select
                  value={markStyle}
                  onChange={(e) => {
                    const nextStyle: "silhouette_3" | "four_corner" =
                      e.target.value === "four_corner" ? "four_corner" : "silhouette_3";
                    if (nextStyle === markStyle) return;
                    const before = captureSnapshot();
                    const after = captureSnapshot({ markStyle: nextStyle });
                    recordHistory("Kayıt işareti tipi", before, after, false);
                    setMarkStyle(nextStyle);
                    void refreshPrintCut({ markStyle: nextStyle, background: true });
                  }}
                  className="w-full h-7 rounded bg-bg border border-border px-2 text-[11px] text-text"
                >
                  <option value="four_corner">Type 2 — 4 Köşe L (Cameo 5 Alpha)</option>
                  <option value="silhouette_3">Type 1 — 3 Köşe (Cameo 3 / 4 / 5)</option>
                </select>
              </label>
              <div className="space-y-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={compactMarks}
                    onChange={(e) => {
                      const next = e.target.checked;
                      const before = captureSnapshot();
                      const after = captureSnapshot({ compactMarks: next });
                      recordHistory("Kompakt işaretler", before, after, false);
                      setCompactMarks(next);
                      void refreshPrintCut({ compactMarks: next, background: true });
                    }}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Kompakt İşaretler (Kağıt Tasarrufu)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideCutLinesOnPrint}
                    onChange={(e) => {
                      const next = e.target.checked;
                      const before = captureSnapshot();
                      const after = captureSnapshot({ hideCutLinesOnPrint: next });
                      recordHistory("Kesim çizgilerini gizle", before, after, false);
                      setHideCutLinesOnPrint(next);
                      void refreshPrintCut({ hideCutLinesOnPrint: next, background: true });
                    }}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Baskıda Kesim Çizgilerini Gizle</span>
                </label>
                <label
                  className="flex items-center gap-2 cursor-pointer"
                  title="Şeffaf PNG kenarlarını dairesel olarak dışa doğru genişletir"
                >
                  <input
                    type="checkbox"
                    checked={pixelBleedEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      const before = captureSnapshot();
                      const after = captureSnapshot({ pixelBleedEnabled: next });
                      recordHistory("Piksel taşma payı", before, after, false);
                      setPixelBleedEnabled(next);
                      void refreshPrintCut({ pixelBleedEnabled: next, background: true });
                    }}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Piksel Taşma Payı (Print Bleed)</span>
                </label>
                <span className="text-[10px] text-muted block pl-5 -mt-0.5 leading-snug">
                  Yalnızca beyaz çerçevesiz tam kenar kesimlerde açın.
                </span>
              </div>

              {/* Tek Tık Sticker Konturu (Bölüm 7) */}
              <div className="p-2 rounded border border-amber-500/40 bg-amber-500/5 space-y-1.5">
                <div className="text-[10px] font-semibold text-amber-300 uppercase">Etiket / Sticker Konturu</div>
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
                      className={`h-6 rounded border text-[9px] font-medium transition-colors ${stickerCutMode === m.id
                        ? "border-amber-400 bg-amber-500/25 text-amber-400"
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
                <label className="flex items-center gap-1.5 cursor-pointer text-[10px]">
                  <input type="checkbox" checked={stickerRemoveHoles} onChange={(e) => setStickerRemoveHoles(e.target.checked)} className="accent-[var(--lc-accent)]" />
                  <span>Dış Siluet (İç delikleri yoksay)</span>
                </label>
                <button type="button" disabled={busy} onClick={() => void handleGenerateStickerContour()} className="w-full h-7 rounded bg-amber-600/85 hover:bg-amber-500 text-white font-semibold text-[11px] disabled:opacity-40">
                  Sticker Konturu Oluştur ({STICKER_CUT_MODE_LABELS[stickerCutMode]}{visibleStickerImages.length > 1 ? ` · ${visibleStickerImages.length} görsel` : ""})
                </button>
                <div className="flex gap-1.5 pt-0.5">
                  <NumericInput min={0.5} max={20} step={0.5} value={fillGapMm} onChange={setFillGapMm} className="w-14 h-7 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text" title="Etiket arası boşluk (mm)" />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFillPageWithStickers()}
                    title={
                      labelGrid.enabled
                        ? "Etiket bölümleme aktif: eski yerleşimi temizleyip yalnızca aktif hücrelerin merkezine doldurur"
                        : "Eski yerleşimi temizleyip sayfayı seçili etiketle doldurur"
                    }
                    className="flex-1 h-7 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 font-medium text-[10px] disabled:opacity-40"
                  >
                    {labelGrid.enabled && printLabelLayout.activeCount > 0
                      ? `Sayfayı Doldur (${printLabelLayout.activeCount} Hücre)`
                      : "Sayfayı Doldur (A4/A3)"}
                  </button>
                </div>
                <div className="pt-1.5 border-t border-border/60 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-semibold text-text">Otomatik Yerleştir (Auto-Nest)</span>
                    <select
                      value={nestRotStep}
                      onChange={(e) => setNestRotStep(Number(e.target.value) as 0 | 180 | 90 | 45 | 30)}
                      title="Parça döndürme açısı (doku/yön korumalı seçenek dahil)"
                      className="h-5 rounded bg-panel border border-border px-1 text-[9px] text-text"
                    >
                      <option value={0}>0° (Döndürme yok)</option>
                      <option value={180}>0° / 180° (Yön korumalı)</option>
                      <option value={90}>90° Adım</option>
                      <option value={45}>45° Adım</option>
                      <option value={30}>30° Adım</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={busy || shapes.length === 0}
                      onClick={() => void handleAutoNestPrintCut("pack")}
                      title="Mevcut tüm sticker/parçaları gerçek şekil sınırıyla güvenli alana en sıkı şekilde yerleştir"
                      className="h-7 rounded border border-accent/60 bg-accent/15 hover:bg-accent/25 text-text font-semibold text-[10px] disabled:opacity-40"
                    >
                      Otomatik Yerleştir
                    </button>
                    <button
                      type="button"
                      disabled={busy || shapes.length === 0}
                      onClick={() => void handleAutoNestPrintCut("fill")}
                      title="Seçili sticker'ı döndürerek ve iç içe geçirerek güvenli alana maksimum sayıda doldur"
                      className="h-7 rounded border border-emerald-500/60 bg-emerald-500/15 hover:bg-emerald-500/25 text-text font-semibold text-[10px] disabled:opacity-40"
                    >
                      Akıllı Doldur
                    </button>
                  </div>
                  {lastNestSummary && (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAutoNestPrintCut(lastNestSummary.mode, { retry: true })}
                          title="Orijinal parça üzerinden farklı strateji ve açı önceliğiyle yeni bir dizilim dener"
                          className="h-7 rounded border border-border bg-panel hover:bg-surface text-text font-medium text-[10px] flex items-center justify-center gap-1 disabled:opacity-40"
                        >
                          <RefreshCw className="w-3 h-3 text-accent" />
                          <span>Farklı Dizilim #{lastNestSummary.attempt + 1}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAutoNestPrintCut(lastNestSummary.mode, { deep: true })}
                          title="3 saniye boyunca 32'ye kadar farklı strateji ve permütasyonu yarıştırıp en iyisini seçer"
                          className="h-7 rounded border border-purple-500/60 bg-purple-500/15 hover:bg-purple-500/25 text-text font-medium text-[10px] flex items-center justify-center gap-1 disabled:opacity-40"
                        >
                          <Sparkles className="w-3 h-3 text-purple-400" />
                          <span>{busy ? "Aranıyor..." : "Derin Ara (3 sn)"}</span>
                        </button>
                      </div>
                      <div className="rounded bg-panel border border-border px-2 py-1 text-[9px] font-mono text-muted space-y-0.5">
                        <div className="flex items-center justify-between">
                          <span>
                            Deneme #{lastNestSummary.attempt} ·{" "}
                            <strong className="text-text">{lastNestSummary.placed}</strong> parça
                            {lastNestSummary.unplaced > 0 ? ` (${lastNestSummary.unplaced} sığmadı)` : ""}
                          </span>
                          <span className="text-emerald-500 font-semibold">
                            %{lastNestSummary.utilizationPct.toFixed(1)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-amber-500 font-semibold">
                            ★ En iyi: #{lastNestSummary.bestAttempt} · {lastNestSummary.bestPlaced} parça (%{lastNestSummary.bestUtilizationPct.toFixed(1)})
                          </span>
                          {!lastNestSummary.isCurrentBest && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRestoreBestNest()}
                              className="px-1.5 py-0.5 rounded border border-amber-500/60 bg-amber-500/15 hover:bg-amber-500/25 text-text font-sans text-[9px] font-medium shrink-0"
                            >
                              En İyiyi Geri Yükle
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="p-2 rounded border border-border/80 bg-bg/60 space-y-2">
                <div className="text-[10px] font-semibold text-muted uppercase">Sayfa Yerleşimi</div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const before = captureSnapshot();
                      const after = captureSnapshot({
                        placementMode: "preserve",
                        printOffsetX: 0,
                        printOffsetY: 0,
                      });
                      recordHistory("Sayfa yerleşimi: Tuval (1:1)", before, after, false);
                      setPlacementMode("preserve");
                      setPrintOffsetX(0);
                      setPrintOffsetY(0);
                      committedOffsetRef.current = { x: 0, y: 0 };
                      void refreshPrintCut({ placementMode: "preserve", offsetXMm: 0, offsetYMm: 0, background: true });
                    }}
                    title="Ana tasarım tuvalindeki gerçek koordinatları bozmadan 1:1 koru"
                    className={`h-6 rounded border text-[10px] ${placementMode === "preserve" ? "border-purple-400 bg-purple-500/20 text-amber-900 font-semibold" : "border-border bg-panel text-muted hover:text-text"}`}
                  >
                    Tuval (1:1)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const before = captureSnapshot();
                      const after = captureSnapshot({
                        placementMode: "center",
                        printOffsetX: 0,
                        printOffsetY: 0,
                      });
                      recordHistory("Sayfa yerleşimi: Ortala", before, after, false);
                      setPlacementMode("center");
                      setPrintOffsetX(0);
                      setPrintOffsetY(0);
                      committedOffsetRef.current = { x: 0, y: 0 };
                      void refreshPrintCut({ placementMode: "center", offsetXMm: 0, offsetYMm: 0, background: true });
                    }}
                    className={`h-6 rounded border text-[10px] ${placementMode === "center" ? "border-purple-400 bg-purple-500/20 text-amber-900" : "border-border bg-panel text-muted hover:text-text"}`}
                  >
                    Ortala
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const before = captureSnapshot();
                      const after = captureSnapshot({
                        placementMode: "top_left",
                        printOffsetX: 0,
                        printOffsetY: 0,
                      });
                      recordHistory("Sayfa yerleşimi: Sol-Üst", before, after, false);
                      setPlacementMode("top_left");
                      setPrintOffsetX(0);
                      setPrintOffsetY(0);
                      committedOffsetRef.current = { x: 0, y: 0 };
                      void refreshPrintCut({ placementMode: "top_left", offsetXMm: 0, offsetYMm: 0, background: true });
                    }}
                    className={`h-6 rounded border text-[10px] ${placementMode === "top_left" ? "border-purple-400 bg-purple-500/20 text-amber-900" : "border-border bg-panel text-muted hover:text-text"}`}
                  >
                    Sol-Üst
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const before = captureSnapshot();
                      const after = captureSnapshot({
                        placementMode: "preserve",
                        printOffsetX: 0,
                        printOffsetY: 0,
                        printShapeOffsets: {},
                        selectedPrintShapeId: null,
                        selectedPrintShapeIds: [],
                        cameoSyncedShapes: null,
                      });
                      recordHistory("Yerleşimi sıfırla", before, after, false);
                      setPlacementMode("preserve");
                      setPrintOffsetX(0);
                      setPrintOffsetY(0);
                      setPrintShapeOffsets({});
                      setSelectedPrintShapeId(null);
                      setCameoSyncedShapes(null);
                      committedOffsetRef.current = { x: 0, y: 0 };
                      void refreshPrintCut({
                        placementMode: "preserve",
                        offsetXMm: 0,
                        offsetYMm: 0,
                        shapeOffsets: {},
                        background: true,
                      });
                    }}
                    className="h-6 rounded border border-border bg-panel text-[10px] text-muted hover:text-text"
                  >
                    Sıfırla
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className="text-[9px] text-muted">Kaydır X (mm)</span>
                    <NumericInput
                      step={1}
                      value={printOffsetX}
                      onChange={setPrintOffsetX}
                      onCommit={(v) => commitOffsetInput({ x: v })}
                      className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9px] text-muted">Kaydır Y (mm)</span>
                    <NumericInput
                      step={1}
                      value={printOffsetY}
                      onChange={setPrintOffsetY}
                      onCommit={(v) => commitOffsetInput({ y: v })}
                      className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10px] text-text"
                    />
                  </label>
                </div>
                {selectedPrintShapeIds.length > 0 && printPreview && (() => {
                  const selBounds = getSelectedPrintSelectionBounds(selectedPrintShapeIds);
                  if (!selBounds) return null;
                  return (
                    <div className="pt-1 border-t border-border/60 space-y-1 text-[10px] font-mono">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-purple-300 truncate">
                          {selBounds.groupCount > 1
                            ? `${selBounds.groupCount} parça seçili`
                            : `X:${selBounds.minX.toFixed(1)} Y:${selBounds.minY.toFixed(1)}`}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              const next = cloneShapeOffsets(printShapeOffsets);
                              let changed = false;
                              for (const id of selBounds.memberIds) {
                                if (id in next) {
                                  delete next[id];
                                  changed = true;
                                }
                              }
                              if (!changed) return;
                              const before = captureSnapshot();
                              const after = captureSnapshot({ printShapeOffsets: next });
                              recordHistory("Parça konumunu sıfırla", before, after, false);
                              setPrintShapeOffsets(next);
                              void refreshPrintCut({ shapeOffsets: next, background: true });
                            }}
                            className="px-1.5 py-0.5 rounded border border-border bg-panel text-[9px] text-muted hover:text-text shrink-0"
                          >
                            Parçayı Sıfırla
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleDeleteSelectedPrintShape}
                            title="Seçili parçayı sil (Delete / Backspace)"
                            className="px-1.5 py-0.5 rounded border border-danger/50 bg-danger/10 hover:bg-danger/20 text-[9px] text-danger font-medium flex items-center gap-0.5 disabled:opacity-40 shrink-0"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            <span>Sil</span>
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRotateSelectedPrintShape(90)}
                          title="90° sola (saat yönünün tersine) döndür (Shift+R)"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text flex items-center justify-center gap-0.5 disabled:opacity-40"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>-90°</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRotateSelectedPrintShape(15)}
                          title="15° sola döndür"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text disabled:opacity-40"
                        >
                          -15°
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRotateSelectedPrintShape(-15)}
                          title="15° sağa döndür"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text disabled:opacity-40"
                        >
                          +15°
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRotateSelectedPrintShape(-90)}
                          title="90° sağa (saat yönünde) döndür (R)"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text flex items-center justify-center gap-0.5 disabled:opacity-40"
                        >
                          <RotateCw className="w-2.5 h-2.5" />
                          <span>+90°</span>
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[9px] font-sans text-muted shrink-0">Açı (°)</span>
                        <NumericInput
                          value={printRotateDeg}
                          min={-360}
                          max={360}
                          step={5}
                          onChange={setPrintRotateDeg}
                          title="Özel döndürme açısı (+ saat yönü, - tersi)"
                          className="flex-1 min-w-0 h-6 rounded bg-panel border border-border px-1.5 text-right font-mono text-[9px] text-text"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRotateSelectedPrintShape(-printRotateDeg)}
                          title="Girilen açı kadar döndür (+ saat yönü, - tersi)"
                          className="h-6 px-2.5 rounded border border-accent/60 bg-accent/15 hover:bg-accent/25 text-[9px] text-text font-sans font-medium disabled:opacity-40 shrink-0"
                        >
                          Döndür
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDuplicateSelectedPrintShape()}
                          title="Seçili parçayı çoğalt (Ctrl+D veya Alt+Sürükle)"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text flex items-center justify-center gap-0.5 disabled:opacity-40"
                        >
                          <Copy className="w-2.5 h-2.5" />
                          <span>Çoğalt</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMirrorSelectedPrintShape("h")}
                          title="Yatay aynala (H)"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text flex items-center justify-center gap-0.5 disabled:opacity-40"
                        >
                          <FlipHorizontal2 className="w-2.5 h-2.5" />
                          <span>Aynala Y</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMirrorSelectedPrintShape("v")}
                          title="Dikey aynala (V)"
                          className="h-6 rounded border border-border bg-panel hover:bg-surface text-[9px] text-text flex items-center justify-center gap-0.5 disabled:opacity-40"
                        >
                          <FlipVertical2 className="w-2.5 h-2.5" />
                          <span>Aynala D</span>
                        </button>
                      </div>
                      <div className="text-[8.5px] font-sans text-muted/90 leading-snug">
                        Ok: 1mm · Ctrl+Ok: 0.2mm · Shift+←/→: ±5° · Ctrl+D: Çoğalt · H/V: Aynala · G: Hizala · Tab: Seç
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="pt-1 space-y-1.5">
                <button type="button" disabled={busy} onClick={handlePreviewPrintCut} className="w-full h-8 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold disabled:opacity-40">
                  {busy ? "Üretiliyor..." : "Sayfa Önizleme"}
                </button>
                <button type="button" disabled={busy || shapes.length === 0} onClick={() => void handleDirectPrintPrintCut()} className="w-full h-8 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40">
                  <Printer className="w-3.5 h-3.5" />
                  Doğrudan Yazdır (1:1)
                </button>
                <button type="button" disabled={busy || shapes.length === 0} onClick={() => void handleExportPrintCut("pdf")} className="w-full h-8 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40">
                  <Download className="w-3.5 h-3.5" />
                  Baskı PDF (1:1 Gerçek Boyut)
                </button>
                <label className="flex items-center gap-1.5 cursor-pointer text-[10px] text-muted hover:text-text select-none px-0.5">
                  <input
                    type="checkbox"
                    checked={autoOpenExportedPdf}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoOpenExportedPdf(next);
                      try {
                        localStorage.setItem("cutcore-printcut-auto-open-pdf", next ? "1" : "0");
                      } catch {
                        // Ignore storage errors.
                      }
                    }}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>PDF oluşturulunca otomatik aç</span>
                </label>
                <div className="grid grid-cols-2 gap-1">
                  <button type="button" disabled={busy || shapes.length === 0} onClick={() => void handleExportPrintCut("png")} className="h-7 rounded border border-border bg-surface hover:border-accent text-text text-[10px] disabled:opacity-40">
                    PNG (300 DPI)
                  </button>
                  <button type="button" disabled={busy || shapes.length === 0} onClick={() => void handleExportPrintCut("svg")} className="h-7 rounded border border-purple-500/50 bg-purple-500/15 hover:bg-purple-500/25 text-amber-900 text-[10px] disabled:opacity-40">
                    Baskı SVG
                  </button>
                </div>
                {printPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      const synced: VectorShape[] = [];
                      for (const ps of printPreview.placedShapes) {
                        const lcPolys: VectorSubpath[] = ps.paths.map((sp) => ({
                          points: sp.points.map(([px, py]) => [px, printPreview.pageHeightMm - py]),
                          closed: sp.closed,
                          customStart: sp.customStart,
                        }));
                        const built = buildVectorShapeFromPolylines(ps.shapeId, ps.layerId, lcPolys);
                        if (built) synced.push(built);
                      }
                      const nextCameoSynced = synced.length > 0 ? synced : null;
                      const nextRegQuad = false;
                      const before = captureSnapshot();
                      const after = captureSnapshot({
                        cameoSyncedShapes: nextCameoSynced,
                        silMediaW: printPreview.pageWidthMm,
                        silMediaH: printPreview.pageHeightMm,
                        silUseRegmarks: true,
                        silRegQuad: nextRegQuad,
                        silRegBox: printPreview.regmarkBoxMm,
                        silMirror: false,
                        tab: "cameo",
                      });
                      recordHistory("Yerleşimi Cameo'ya aktar", before, after, false);
                      cameoSyncedSourceShapesRef.current = shapes;
                      setCameoSyncedShapes(nextCameoSynced);
                      setSilMediaW(printPreview.pageWidthMm);
                      setSilMediaH(printPreview.pageHeightMm);
                      setSilUseRegmarks(true);
                      setSilRegQuad(nextRegQuad);
                      setSilRegBox(printPreview.regmarkBoxMm);
                      setSilMirror(false);
                      setSilDisabledLayerIds(new Set());
                      setSilPreviewOnlyLayerId(null);
                      setTab("cameo");
                      setActiveWorkspaceTab("send");
                      pushToast("success", "Baskı yerleşimi ve kayıt işaretleri Kesiciye Gönder sekmesine aktarıldı.");
                    }}
                    className="w-full h-8 rounded border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-900 font-medium text-[11px]"
                  >
                    Yerleşimi Cameo&apos;ya Aktar →
                  </button>
                )}
              </div>

              {/* Yazıcı Baskı Ölçü Testi & Kalibrasyonu */}
              <div className="rounded border border-sky-500/40 bg-sky-500/5 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setPrintCalOpen((v) => !v)}
                  className="w-full px-2 py-1.5 flex items-center justify-between gap-1.5 text-[10px] font-semibold text-sky-300 uppercase hover:bg-sky-500/10 transition-colors"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span>Yazıcı Ölçü Testi &amp; Kalibrasyon</span>
                    {(calOffsetX !== 0 ||
                      calOffsetY !== 0 ||
                      calScaleX !== 100 ||
                      calScaleY !== 100) && (
                      <span
                        title="Özel kalibrasyon değeri aktif"
                        className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                      />
                    )}
                  </span>
                  {printCalOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                </button>
                {printCalOpen && (
                  <div className="px-2 pb-2 pt-1 space-y-1.5 border-t border-sky-500/25">
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const filePath = await save({
                            title: "Kalibrasyon PDF Kaydet (100 mm + 5 Hedef)",
                            defaultPath: "yazici_kalibrasyon_100mm.pdf",
                            filters: [{ name: "PDF Belge", extensions: ["pdf"] }],
                          });
                          if (!filePath) return;
                          setBusy(true);
                          try {
                            await tauriApi.exportPrinterCalibrationPdf(filePath, pageW, pageH, markStyle, 150);
                            pushToast("success", "Kalibrasyon PDF kaydedildi. %100 gerçek boyutta yazdırın.");
                          } catch (err) {
                            pushToast("error", errorToText(err));
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="h-6 rounded border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-900 text-[9px] disabled:opacity-40"
                      >
                        1. Test PDF
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void tauriApi
                            .sendPrinterCalibrationCut(silEndpoint, silModelId, silMatId, pageW, pageH, markStyle)
                            .then((b) => pushToast("success", `Kalibrasyon kesimi gönderildi (${b} B).`))
                            .catch((err) => pushToast("error", errorToText(err)))
                            .finally(() => setBusy(false));
                        }}
                        className="h-6 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-900 text-[9px] disabled:opacity-40"
                      >
                        2. Testi Kes
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <label className="space-y-0.5"><span className="text-[9px] text-muted">ΔX (mm)</span><NumericInput step={0.1} value={calOffsetX} onChange={(v) => patchPrintCal({ printCalOffsetXMm: v })} className="w-full h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-text" /></label>
                      <label className="space-y-0.5"><span className="text-[9px] text-muted">ΔY (mm)</span><NumericInput step={0.1} value={calOffsetY} onChange={(v) => patchPrintCal({ printCalOffsetYMm: v })} className="w-full h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-text" /></label>
                      <label className="space-y-0.5"><span className="text-[9px] text-muted">Ölçek X %</span><NumericInput step={0.1} min={90} max={110} value={calScaleX} onChange={(v) => patchPrintCal({ printCalScaleXPct: v })} className="w-full h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-text" /></label>
                      <label className="space-y-0.5"><span className="text-[9px] text-muted">Ölçek Y %</span><NumericInput step={0.1} min={90} max={110} value={calScaleY} onChange={(v) => patchPrintCal({ printCalScaleYPct: v })} className="w-full h-6 rounded bg-panel border border-border px-1 font-mono text-[10px] text-text" /></label>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="flex-1 bg-bg p-3.5 flex flex-col gap-2 min-w-0 min-h-0">
              {printPreviewError && (
                <div className="shrink-0 rounded-md border border-rose-500/50 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-700 font-medium">
                  {printPreviewError}
                </div>
              )}
              {!printPreview ? (
                <div className="flex-1 flex items-center justify-center text-xs text-muted text-center px-6">
                  Kayıt işaretli, taşma paylı (bleed) ve sürüklenebilir Print &amp; Cut baskı sayfasını
                  görmek için &ldquo;Sayfa Önizleme&rdquo;ye tıklayın.
                </div>
              ) : (
                <>
                  {outOfPageCount > 0 && (
                    <div className="shrink-0 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-800">
                      <span>
                        <strong>{outOfPageCount} nesne</strong> {printPreview.pageWidthMm.toFixed(0)}×{printPreview.pageHeightMm.toFixed(0)} mm baskı sayfasının dışına taşıyor (tasarım konumu 1:1 korundu).
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setPlacementMode("center");
                          setPrintOffsetX(0);
                          setPrintOffsetY(0);
                          void refreshPrintCut({
                            placementMode: "center",
                            offsetXMm: 0,
                            offsetYMm: 0,
                          });
                        }}
                        className="h-6 px-2.5 rounded border border-amber-600/60 bg-amber-500/20 hover:bg-amber-500/30 font-semibold text-amber-900 shrink-0"
                      >
                        Sayfaya Ortala
                      </button>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="text-[11px] font-mono text-muted truncate">
                        {printPreview.pageWidthMm.toFixed(0)}×{printPreview.pageHeightMm.toFixed(0)} mm • Ölçek %{Math.round(printPreview.fitScale * 100)} • {printPreview.placedImages.length} görsel • {printPreview.placedShapes.length} kesim • {printPreview.markCount} işaret
                      </div>
                      {isRefreshingPrint && (
                        <span className="text-[10px] text-purple-300 animate-pulse shrink-0">
                          Güncelleniyor...
                        </span>
                      )}
                      {hideCutLinesOnPrint && printPreview.placedImages.length > 0 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 shrink-0">
                          Baskıda kesim çizgisi gizli
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setLabelGrid({ enabled: !labelGrid.enabled })}
                        title="Etiket Bölümleme Kılavuzlarını Göster/Gizle (Ctrl+Shift+L)"
                        className={`h-6 px-2 rounded border flex items-center gap-1 text-[10px] transition-colors ${
                          labelGrid.enabled
                            ? "border-purple-500/60 bg-purple-500/15 text-purple-600 font-semibold"
                            : "border-border bg-panel text-muted hover:text-text hover:border-purple-500/40"
                        }`}
                      >
                        <Grid className="w-3 h-3" />
                        <span>Kılavuz</span>
                      </button>
                      <button type="button" onClick={() => setPrintZoom((z) => Math.max(0.5, z / 1.25))} className="h-6 w-6 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center justify-center text-muted hover:text-text" title="Uzaklaştır">
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-12 text-center text-[10px] font-mono text-text">{Math.round(printZoom * 100)}%</span>
                      <button type="button" onClick={() => setPrintZoom((z) => Math.min(16, z * 1.25))} className="h-6 w-6 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center justify-center text-muted hover:text-text" title="Yakınlaştır">
                        <Plus className="w-3 h-3" />
                      </button>
                      <button type="button" onClick={() => { setPrintZoom(1); setPrintPan({ x: 0, y: 0 }); }} className="h-6 px-2 rounded border border-border bg-panel hover:border-purple-500/60 flex items-center gap-1 text-[10px] text-muted hover:text-text">
                        <RotateCcw className="w-3 h-3" />
                        Sıfırla
                      </button>
                    </div>
                  </div>
                  <div
                    ref={printViewportRef}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      if (e.shiftKey && printPreview && printSvgRef.current) {
                        e.preventDefault();
                        const rect = printSvgRef.current.getBoundingClientRect();
                        if (rect.width >= 1 && rect.height >= 1) {
                          const x = ((e.clientX - rect.left) / rect.width) * printPreview.pageWidthMm;
                          const y = ((e.clientY - rect.top) / rect.height) * printPreview.pageHeightMm;
                          printMarqueeRef.current = { x1: x, y1: y, x2: x, y2: y, additive: true };
                          setPrintMarquee({ x1: x, y1: y, x2: x, y2: y });
                          return;
                        }
                      }
                      setSelectedPrintShapeIds([]);
                      printPanDragRef.current = {
                        startX: e.clientX,
                        startY: e.clientY,
                        panX: printPan.x,
                        panY: printPan.y,
                      };
                      setIsPrintPanning(true);
                    }}
                    onDoubleClick={() => {
                      setPrintZoom(1);
                      setPrintPan({ x: 0, y: 0 });
                    }}
                    className={`flex-1 min-h-0 relative rounded-lg border border-border bg-[#0f1116] overflow-hidden select-none flex items-center justify-center ${isPrintPanning ? "cursor-grabbing" : "cursor-grab"
                      }`}
                  >
                    <div
                      style={{
                        transform: `translate(${printPan.x}px, ${printPan.y}px) scale(${printZoom})`,
                        transformOrigin: "center center",
                      }}
                      className="w-full h-full p-4 flex items-center justify-center"
                    >
                      <svg
                        ref={printSvgRef}
                        viewBox={`0 0 ${printPreview.pageWidthMm} ${printPreview.pageHeightMm}`}
                        className="max-w-full max-h-full bg-white shadow-2xl rounded-sm"
                        preserveAspectRatio="xMidYMid meet"
                      >
                        <defs>
                          <pattern id="lc-crosshatch" width="3.5" height="3.5" patternUnits="userSpaceOnUse">
                            <path
                              d="M 0 3.5 L 3.5 0 M 0 0 L 3.5 3.5"
                              stroke="rgba(100, 116, 139, 0.36)"
                              strokeWidth="0.35"
                              fill="none"
                            />
                          </pattern>
                        </defs>
                        {/* Optik Sensör Taralı Yasak Bölgeler & Üst/Alt Boşluk Şeritleri (Tasarım tuvaliyle birebir) */}
                        <g pointerEvents="none">
                          {printPreview.forbiddenZonesMm.map(([zx, zy, zw, zh], zi) => (
                            <rect key={`kz-${zi}`} x={zx} y={zy} width={zw} height={zh} fill="url(#lc-crosshatch)" />
                          ))}
                          {printPreview.regmarkBoxMm[1] > 0.1 && (
                            <rect
                              x={0}
                              y={0}
                              width={printPreview.pageWidthMm}
                              height={printPreview.regmarkBoxMm[1]}
                              fill="url(#lc-crosshatch)"
                              opacity={0.45}
                            />
                          )}
                          {printPreview.pageHeightMm - (printPreview.regmarkBoxMm[1] + printPreview.regmarkBoxMm[3]) > 0.1 && (
                            <rect
                              x={0}
                              y={printPreview.regmarkBoxMm[1] + printPreview.regmarkBoxMm[3]}
                              width={printPreview.pageWidthMm}
                              height={
                                printPreview.pageHeightMm -
                                (printPreview.regmarkBoxMm[1] + printPreview.regmarkBoxMm[3])
                              }
                              fill="url(#lc-crosshatch)"
                              opacity={0.45}
                            />
                          )}
                        </g>
                        {/* Kırmızı Güvenli Baskı / Kesim Çerçevesi (Tasarım tuvaliyle birebir) */}
                        <rect
                          x={printPreview.regmarkBoxMm[0]}
                          y={printPreview.regmarkBoxMm[1]}
                          width={printPreview.regmarkBoxMm[2]}
                          height={printPreview.regmarkBoxMm[3]}
                          fill="none"
                          stroke="rgba(239, 68, 68, 0.72)"
                          strokeWidth={1}
                          vectorEffect="non-scaling-stroke"
                          pointerEvents="none"
                        />
                        {/* Sticker Görselleri (Grup Kilitli & Çoklu Seçim Sürükleme) */}
                        {(() => {
                          const startPrintItemDrag = (
                            e: React.MouseEvent,
                            itemShapeId: string,
                            itemGroupId?: string | null,
                          ) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            e.preventDefault();

                            const allItems = [...printPreview.placedImages, ...printPreview.placedShapes];
                            const itemGroupIds = new Set<string>(
                              itemGroupId
                                ? allItems.filter((x) => x.groupId === itemGroupId).map((x) => x.shapeId)
                                : [itemShapeId],
                            );

                            if (e.shiftKey) {
                              const alreadySelected = selectedPrintShapeIds.some((id) => itemGroupIds.has(id));
                              if (alreadySelected) {
                                setSelectedPrintShapeIds(selectedPrintShapeIds.filter((id) => !itemGroupIds.has(id)));
                              } else {
                                setSelectedPrintShapeIds([...selectedPrintShapeIds, itemShapeId]);
                              }
                              return;
                            }

                            const keepMulti =
                              selectedPrintShapeIds.length > 1 && selectedPrintMemberSet.has(itemShapeId);
                            const effectiveIds = keepMulti ? selectedPrintShapeIds : [itemShapeId];
                            if (!keepMulti) {
                              setSelectedPrintShapeIds([itemShapeId]);
                            }

                            const bounds = getSelectedPrintSelectionBounds(effectiveIds);
                            if (!bounds) return;
                            const [sx, sy, sw, sh] =
                              placementMode === "preserve"
                                ? [0, 0, printPreview.pageWidthMm, printPreview.pageHeightMm]
                                : printPreview.safeAreaMm;
                            const origOffsets: Record<string, [number, number]> = {};
                            for (const m of bounds.members) {
                              origOffsets[m.shapeId] = printShapeOffsets[m.shapeId] ?? [0, 0];
                            }
                            printShapeDragRef.current = {
                              shapeId: itemShapeId,
                              groupIds: bounds.memberIds,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origOffsets,
                              liveDx: 0,
                              liveDy: 0,
                              minDx: sx - bounds.minX,
                              maxDx: sx + sw - bounds.maxX,
                              minDy: sy - bounds.minY,
                              maxDy: sy + sh - bounds.maxY,
                              groupCenterX: (bounds.minX + bounds.maxX) * 0.5,
                              groupCenterY: (bounds.minY + bounds.maxY) * 0.5,
                              altDuplicate: e.altKey,
                            };
                            setLiveDragGroupIds(new Set(bounds.memberIds));
                            setLiveDragDelta({ shapeId: itemShapeId, dx: 0, dy: 0 });
                          };

                          return (
                            <>
                              {printPreview.placedImages.map((im) => {
                                const isMoving = liveDragGroupIds.has(im.shapeId);
                                const dx = isMoving && liveDragDelta ? liveDragDelta.dx : 0;
                                const dy = isMoving && liveDragDelta ? liveDragDelta.dy : 0;
                                const [bx, by, bw, bh] = im.boundsMm;
                                const rotTf =
                                  Math.abs(im.rotationDeg) > 1e-4
                                    ? `rotate(${-im.rotationDeg} ${bx + bw * 0.5} ${by + bh * 0.5})`
                                    : undefined;
                                return (
                                  <g
                                    key={`im-${im.shapeId}`}
                                    transform={dx !== 0 || dy !== 0 ? `translate(${dx}, ${dy})` : undefined}
                                    className="cursor-move"
                                    onMouseDown={(e) => startPrintItemDrag(e, im.shapeId, im.groupId)}
                                  >
                                    <image
                                      href={im.dataUrl}
                                      x={bx}
                                      y={by}
                                      width={bw}
                                      height={bh}
                                      preserveAspectRatio="none"
                                      transform={rotTf}
                                    />
                                    {selectedPrintMemberSet.has(im.shapeId) && (
                                      <rect x={bx - 0.6} y={by - 0.6} width={bw + 1.2} height={bh + 1.2} fill="none" stroke="#9333ea" strokeWidth={1.3} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                                    )}
                                  </g>
                                );
                              })}
                              {printPreview.placedShapes.map((ps) => {
                                const isSel = selectedPrintMemberSet.has(ps.shapeId);
                                const isMoving = liveDragGroupIds.has(ps.shapeId);
                                const dx = isMoving && liveDragDelta ? liveDragDelta.dx : 0;
                                const dy = isMoving && liveDragDelta ? liveDragDelta.dy : 0;
                                const hasImgs = printPreview.placedImages.length > 0;
                                const srcShape = shapes.find((sh) => sh.id === ps.shapeId);
                                const fillStyle =
                                  srcShape && srcShape.type !== "line" && srcShape.type !== "image"
                                    ? srcShape.fillStyle
                                    : undefined;
                                const hasVisualFill = Boolean(fillStyle && fillStyle.kind !== "none");
                                const closedPathD = ps.paths
                                  .filter((sp) => sp.closed && sp.points.length >= 3)
                                  .map(
                                    (sp) =>
                                      sp.points
                                        .map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`)
                                        .join(" ") + " Z",
                                  )
                                  .join(" ");
                                const patUrl =
                                  fillStyle?.kind === "pattern"
                                    ? fillStyle.patternDataUrl || getPatternPreviewDataUrl(fillStyle.patternId || "chevron_blue")
                                    : "";
                                const fillOp = resolveFillOpacity(fillStyle);
                                const [bx, by, bw, bh] = ps.boundsMm;
                                const patTileMm =
                                  28 *
                                  (Math.max(10, Math.min(800, fillStyle?.patternScalePct ?? 100)) / 100) *
                                  printPreview.fitScale;
                                const patCx = bx + bw * 0.5 + (fillStyle?.patternOffsetXMm ?? 0) * printPreview.fitScale;
                                const patCy = by + bh * 0.5 - (fillStyle?.patternOffsetYMm ?? 0) * printPreview.fitScale;
                                const patTransform = `translate(${patCx.toFixed(2)} ${patCy.toFixed(2)}) rotate(${(fillStyle?.patternAngleDeg ?? 0).toFixed(2)}) translate(${(-patTileMm * 0.5).toFixed(2)} ${(-patTileMm * 0.5).toFixed(2)})`;
                                const gradRad = ((fillStyle?.gradientAngleDeg ?? 45) * Math.PI) / 180;
                                return (
                                  <g
                                    key={ps.shapeId}
                                    transform={dx !== 0 || dy !== 0 ? `translate(${dx}, ${dy})` : undefined}
                                    className="cursor-move"
                                    onMouseDown={(e) => startPrintItemDrag(e, ps.shapeId, ps.groupId)}
                                  >
                              {hasVisualFill && fillStyle?.kind === "gradient" && (
                                <defs>
                                  {fillStyle.gradientType === "radial" ? (
                                    <radialGradient id={`pc-grad-${ps.shapeId}`} cx="50%" cy="50%" r="65%">
                                      <stop offset="0%" stopColor={fillStyle.gradientColor1 || "#7C3AED"} stopOpacity={fillOp} />
                                      <stop offset="100%" stopColor={fillStyle.gradientColor2 || "#10B981"} stopOpacity={fillOp} />
                                    </radialGradient>
                                  ) : (
                                    <linearGradient
                                      id={`pc-grad-${ps.shapeId}`}
                                      x1={`${50 - Math.cos(gradRad) * 50}%`}
                                      y1={`${50 - Math.sin(gradRad) * 50}%`}
                                      x2={`${50 + Math.cos(gradRad) * 50}%`}
                                      y2={`${50 + Math.sin(gradRad) * 50}%`}
                                    >
                                      <stop offset="0%" stopColor={fillStyle.gradientColor1 || "#7C3AED"} stopOpacity={fillOp} />
                                      <stop offset="100%" stopColor={fillStyle.gradientColor2 || "#10B981"} stopOpacity={fillOp} />
                                    </linearGradient>
                                  )}
                                </defs>
                              )}
                              {hasVisualFill && fillStyle?.kind === "pattern" && patUrl && (
                                <defs>
                                  <pattern
                                    id={`pc-pat-${ps.shapeId}`}
                                    patternUnits="userSpaceOnUse"
                                    width={patTileMm}
                                    height={patTileMm}
                                    patternTransform={patTransform}
                                  >
                                    <image
                                      href={patUrl}
                                      width={patTileMm}
                                      height={patTileMm}
                                      preserveAspectRatio="none"
                                      opacity={fillOp}
                                    />
                                  </pattern>
                                </defs>
                              )}
                              {hasVisualFill &&
                                ps.bleedPaths.map((bp, bi) => (
                                  <path
                                    key={`bl-${bi}`}
                                    d={bp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ") + " Z"}
                                    fill={
                                      fillStyle?.kind === "solid"
                                        ? fillStyle.colorHex || ps.color
                                        : ps.color
                                    }
                                    fillOpacity={0.75}
                                    stroke="none"
                                  />
                                ))}
                              {hasVisualFill && closedPathD && (
                                <path
                                  d={closedPathD}
                                  fill={
                                    fillStyle!.kind === "solid"
                                      ? fillStyle!.colorHex || "#7C3AED"
                                      : fillStyle!.kind === "gradient"
                                        ? `url(#pc-grad-${ps.shapeId})`
                                        : patUrl
                                          ? `url(#pc-pat-${ps.shapeId})`
                                          : "none"
                                  }
                                  fillOpacity={fillStyle!.kind === "solid" ? fillOp : 1}
                                  fillRule="evenodd"
                                  stroke="none"
                                />
                              )}
                              {ps.paths.map((sp, i) => (
                                <path
                                  key={`pt-${i}`}
                                  d={sp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ") + (sp.closed ? " Z" : "")}
                                  fill="none"
                                  stroke={resolvePrintPreviewStroke(ps.color, ps.layerId, layers)}
                                  strokeOpacity={hideCutLinesOnPrint ? 0.8 : 1}
                                  strokeWidth={hasImgs ? 1.2 : 1.1}
                                  strokeDasharray={hideCutLinesOnPrint ? "4 2" : undefined}
                                  vectorEffect="non-scaling-stroke"
                                />
                              ))}
                              {isSel && (
                                <rect
                                  x={ps.boundsMm[0] - 0.8}
                                  y={ps.boundsMm[1] - 0.8}
                                  width={ps.boundsMm[2] + 1.6}
                                  height={ps.boundsMm[3] + 1.6}
                                  fill="none"
                                  stroke="#9333ea"
                                  strokeWidth={1.5}
                                  strokeDasharray="4 2"
                                  vectorEffect="non-scaling-stroke"
                                  pointerEvents="none"
                                />
                              )}
                            </g>
                          );
                        })}
                            </>
                          );
                        })()}
                        <g fill="#111827" pointerEvents="none">
                          {printPreview.marks.map(([mx, my, mw, mh], mi) => (
                            <rect key={mi} x={mx} y={my} width={mw} height={mh} />
                          ))}
                        </g>
                        {printMarquee && (
                          <rect
                            x={Math.min(printMarquee.x1, printMarquee.x2)}
                            y={Math.min(printMarquee.y1, printMarquee.y2)}
                            width={Math.abs(printMarquee.x2 - printMarquee.x1)}
                            height={Math.abs(printMarquee.y2 - printMarquee.y1)}
                            fill="#9333ea"
                            fillOpacity={0.12}
                            stroke="#9333ea"
                            strokeWidth={1}
                            strokeDasharray="3 2"
                            vectorEffect="non-scaling-stroke"
                            pointerEvents="none"
                          />
                        )}
                        {/* Dinamik Etiket / Kağıt Bölümleme Kılavuzları (Yalnızca önizleme — baskıya girmez) */}
                        {labelGrid.enabled && printLabelLayout.cells.length > 0 && (
                          <g pointerEvents={editSkippedCells ? "auto" : "none"}>
                            {printLabelLayout.cells.map((cell) => {
                              const r = Math.min(labelGrid.cornerRadiusMm, cell.widthMm * 0.5, cell.heightMm * 0.5);
                              const sm = Math.max(0, labelGrid.safeMarginMm);
                              const showSafe =
                                !cell.disabled && sm > 0.1 && cell.widthMm > sm * 2 + 1 && cell.heightMm > sm * 2 + 1;
                              return (
                                <g
                                  key={`plg-${cell.key}`}
                                  className={editSkippedCells ? "cursor-pointer" : undefined}
                                  onMouseDown={
                                    editSkippedCells
                                      ? (e) => {
                                          e.stopPropagation();
                                          e.preventDefault();
                                          toggleLabelGridCell(cell.key);
                                        }
                                      : undefined
                                  }
                                >
                                  <rect
                                    x={cell.xMm}
                                    y={cell.yMm}
                                    width={cell.widthMm}
                                    height={cell.heightMm}
                                    rx={r}
                                    ry={r}
                                    fill={cell.disabled ? "#64748b" : editSkippedCells ? "#9333ea" : "none"}
                                    fillOpacity={cell.disabled ? 0.28 : editSkippedCells ? 0.04 : 0}
                                    stroke={cell.disabled ? "#64748b" : "#9333ea"}
                                    strokeOpacity={cell.disabled ? 0.65 : 0.78}
                                    strokeWidth={1}
                                    strokeDasharray="3 2"
                                    vectorEffect="non-scaling-stroke"
                                  />
                                  {showSafe && (
                                    <rect
                                      x={cell.xMm + sm}
                                      y={cell.yMm + sm}
                                      width={cell.widthMm - sm * 2}
                                      height={cell.heightMm - sm * 2}
                                      rx={Math.max(0, r - sm)}
                                      ry={Math.max(0, r - sm)}
                                      fill="none"
                                      stroke="#06b6d4"
                                      strokeOpacity={0.55}
                                      strokeWidth={0.7}
                                      strokeDasharray="1.5 2"
                                      vectorEffect="non-scaling-stroke"
                                      pointerEvents="none"
                                    />
                                  )}
                                  <text
                                    x={cell.xMm + 1.5}
                                    y={cell.yMm + 4.2}
                                    fontSize={3.2}
                                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                                    fill={cell.disabled ? "#475569" : "#7e22ce"}
                                    fillOpacity={0.75}
                                    pointerEvents="none"
                                  >
                                    {cell.disabled ? `${cell.index}×` : cell.index}
                                  </text>
                                </g>
                              );
                            })}
                          </g>
                        )}
                      </svg>
                    </div>
                    {printPreview.zoneWarnings.length > 0 && (
                      <div className="absolute top-2 left-2 right-2 px-2.5 py-1 rounded bg-red-950/90 border border-red-500/60 text-[10px] text-red-200 pointer-events-none">
                        {printPreview.zoneWarnings[0]}
                      </div>
                    )}
                    <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/65 border border-border/60 text-[10px] text-muted pointer-events-none">
                      {editSkippedCells
                        ? "Hücrelere tıklayarak atlanacak/aktif etiketleri işaretleyin"
                        : "Parçaya Sürükle: Taşı • Shift+Tık / Shift+Sürükle / Ctrl+A: Çoklu Seçim • Tekerlek: Zoom"}
                    </div>
                  </div>
                </>
              )}
            </div>
            {/* Sağ Etiket / Kağıt Bölümleme Paneli */}
            <div className="w-64 border-l border-border bg-panel-alt p-2.5 overflow-y-auto shrink-0">
              <LabelGridPanel
                sheetWidthMm={printPreview?.pageWidthMm ?? pageW}
                sheetHeightMm={printPreview?.pageHeightMm ?? pageH}
                sheetLabel="Print & Cut Sayfası"
                hasSelection={Boolean(selectedPrintShapeId && printPreview)}
                markEditCellsMode={editSkippedCells}
                onToggleMarkEditCellsMode={() => setEditSkippedCells((v) => !v)}
                overlapWarning={labelMarkOverlapWarning}
                onCenterInCell={handlePrintCenterInCell}
                onFitToCell={handlePrintFitToCell}
                onFillAllCells={handlePrintFillAllCells}
                selectedDesignCount={selectedPrintDesignCount}
                fillOrder={labelFillOrder}
                onChangeFillOrder={setLabelFillOrder}
                defaultExpanded
              />
            </div>
          </div>
        )}

        {tab === "sketch" && (
          <div className="flex-1 flex min-h-0">
            <div className="w-72 border-r border-border p-3.5 space-y-3 text-xs overflow-y-auto shrink-0">
              <label className="block space-y-1">
                <span className="text-[10px] text-muted">Dolgu Deseni (Kalem / Folyo)</span>
                <select value={sketchPattern} onChange={(e) => setSketchPattern(e.target.value as typeof sketchPattern)} className="w-full h-7 rounded bg-bg border border-border px-2 text-text">
                  <option value="lines">Paralel Çizgiler (Lines)</option>
                  <option value="cross_hatch">Çapraz Tarama (Cross-Hatch)</option>
                  <option value="grid">Izgara (Grid)</option>
                  <option value="concentric">Eş Merkezli Halkalar (Concentric)</option>
                  <option value="spiral">Arşimet Spirali (Spiral)</option>
                  <option value="stipple_grid">Noktalama Izgarası (Stipple)</option>
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1"><span className="text-[10px] text-muted">Aralık (mm)</span><NumericInput min={0.2} max={50} step={0.2} value={sketchSpacing} onChange={setSketchSpacing} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
                <label className="space-y-1"><span className="text-[10px] text-muted">Açı (°)</span><NumericInput min={-180} max={180} step={5} value={sketchAngle} onChange={setSketchAngle} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
              </div>
              <label className="block space-y-1"><span className="text-[10px] text-muted">İçe Çekme / Inset (mm)</span><NumericInput min={0} max={20} step={0.25} value={sketchInset} onChange={setSketchInset} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" /></label>
              <div className="pt-1 space-y-1.5">
                <button type="button" disabled={busy} onClick={handlePreviewSketch} className="w-full h-8 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold disabled:opacity-40">
                  {busy ? "Üretiliyor..." : "Dolgu Önizle"}
                </button>
                <button type="button" disabled={!sketchPreview || sketchPreview.length === 0} onClick={handleAddSketchToCanvas} className="w-full h-8 rounded border border-purple-500/50 bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 font-medium disabled:opacity-40">
                  Tuvale Ekle
                </button>
              </div>
            </div>
            <div className="flex-1 bg-bg p-4 flex flex-col items-center justify-center gap-2 min-w-0">
              {!sketchPreview ? (
                <div className="text-xs text-muted text-center px-6">
                  Seçili kapalı vektör şekiller için kalem, folyo veya kabartma ucu dolgusu üretin.
                </div>
              ) : (() => {
                const vb = subpathViewBox(sketchPreview);
                return (
                  <>
                    <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="w-full h-full max-h-[62vh] bg-[#111317] rounded border border-border">
                      {sketchPreview.map((sp, i) => (
                        <path key={i} d={sp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(vb.maxY - y).toFixed(2)}`).join(" ") + (sp.closed ? " Z" : "")} fill="none" stroke="#c084fc" strokeWidth={Math.max(0.2, Math.max(vb.w, vb.h) / 300)} />
                      ))}
                    </svg>
                    <div className="text-[11px] font-mono text-muted">{sketchPreview.length} yol üretildi</div>
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {tab === "rhinestone" && (
          <div className="flex-1 flex min-h-0">
            <div className="w-72 border-r border-border p-3.5 space-y-3 text-xs overflow-y-auto shrink-0">
              <label className="block space-y-1">
                <span className="text-[10px] text-muted">Taş Boyutu</span>
                <select value={stoneSize} onChange={(e) => setStoneSize(e.target.value as typeof stoneSize)} className="w-full h-7 rounded bg-bg border border-border px-2 text-text">
                  {STONE_SIZES.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
              </label>
              {stoneSize === "custom" && (
                <label className="block space-y-1">
                  <span className="text-[10px] text-muted">Özel Çap (mm)</span>
                  <NumericInput min={0.5} max={20} step={0.1} value={customStoneMm} onChange={setCustomStoneMm} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                </label>
              )}
              <label className="block space-y-1">
                <span className="text-[10px] text-muted">Taşlar Arası Boşluk (mm)</span>
                <NumericInput min={0.2} max={25} step={0.1} value={stoneSpacing} onChange={setStoneSpacing} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] text-muted">Yerleşim</span>
                  <select value={stoneLayout} onChange={(e) => setStoneLayout(e.target.value as typeof stoneLayout)} className="w-full h-7 rounded bg-bg border border-border px-1.5 text-text">
                    <option value="outline">Sadece Kontur</option>
                    <option value="fill">Sadece Dolgu</option>
                    <option value="outline_fill">Kontur + Dolgu</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-muted">Dolgu Dizilimi</span>
                  <select value={stonePattern} onChange={(e) => setStonePattern(e.target.value as typeof stonePattern)} className="w-full h-7 rounded bg-bg border border-border px-1.5 text-text">
                    <option value="hex">Altıgen (Hex)</option>
                    <option value="grid">Izgara (Grid)</option>
                  </select>
                </label>
              </div>
              <div className="pt-1 space-y-1.5">
                <button type="button" disabled={busy} onClick={handlePreviewStones} className="w-full h-8 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold disabled:opacity-40">
                  {busy ? "Hesaplanıyor..." : "Şablonu Önizle"}
                </button>
                <button type="button" disabled={!stonePreview || stonePreview.stoneCount === 0} onClick={handleAddStonesToCanvas} className="w-full h-8 rounded border border-purple-500/50 bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 font-medium disabled:opacity-40">
                  Tuvale Ekle
                </button>
              </div>
            </div>
            <div className="flex-1 bg-bg p-4 flex flex-col items-center justify-center gap-2 min-w-0">
              {!stonePreview ? (
                <div className="text-xs text-muted text-center px-6">
                  Tekstil taş şablonu (SS6–SS30) oluşturmak için şekil seçin ve &ldquo;Şablonu
                  Önizle&rdquo;ye tıklayın.
                </div>
              ) : (() => {
                const vb = subpathViewBox(stonePreview.paths);
                return (
                  <>
                    <svg viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} className="w-full h-full max-h-[62vh] bg-[#111317] rounded border border-border">
                      {stonePreview.paths.map((sp, i) => (
                        <path key={i} d={sp.points.map(([x, y], pi) => `${pi === 0 ? "M" : "L"}${x.toFixed(2)},${(vb.maxY - y).toFixed(2)}`).join(" ") + " Z"} fill="#f0abfc33" stroke="#e879f9" strokeWidth={Math.max(0.15, Math.max(vb.w, vb.h) / 360)} />
                      ))}
                    </svg>
                    <div className="text-[11px] font-mono text-muted">
                      {stonePreview.stoneCount} adet taş deliği • Ø{stonePreview.stoneDiameterMm.toFixed(1)} mm
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {tab === "cameo" && (() => {
          const activeShapes = cameoSyncedShapes ?? shapes;
          const layerCounts = new Map<string, number>();
          for (const sh of activeShapes) {
            if (sh.type === "image") continue;
            layerCounts.set(sh.layerId, (layerCounts.get(sh.layerId) ?? 0) + 1);
          }
          const queueLayers = layers.filter((l) => !l.isToolLayer && layerCounts.has(l.id));
          const toolLayerEntries = layers.filter((l) => l.isToolLayer && layerCounts.has(l.id));
          const enabledLayers = queueLayers.filter((l) => !silDisabledLayerIds.has(l.id));
          const totalActiveShapes = enabledLayers.reduce(
            (acc, l) => acc + (layerCounts.get(l.id) ?? 0),
            0,
          );
          const allEnabled = queueLayers.length > 0 && enabledLayers.length === queueLayers.length;
          const allLayersCollapsed =
            queueLayers.length > 0 && queueLayers.every((l) => sendCollapsedLayerIds.has(l.id));
          const dryRunOpsByLayer = new Map(
            (silDryRun?.operations ?? []).map((op) => [op.layerId, op]),
          );

          const makeColDragProps = (colId: SendColumnId) => ({
            onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
              if (!draggedSendCol || draggedSendCol === colId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dragOverSendCol !== colId) setDragOverSendCol(colId);
            },
            onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverSendCol((prev) => (prev === colId ? null : prev));
              }
            },
            onDrop: (e: React.DragEvent<HTMLDivElement>) => {
              e.preventDefault();
              const from = draggedSendCol;
              setDraggedSendCol(null);
              setDragOverSendCol(null);
              if (from && from !== colId) reorderSendColumns(from, colId);
            },
          });

          const makeHeaderDragProps = (colId: SendColumnId) => ({
            draggable: true,
            onDragStart: (e: React.DragEvent<HTMLDivElement>) => {
              if ((e.target as HTMLElement).closest("button,input,select,label")) {
                e.preventDefault();
                return;
              }
              setDraggedSendCol(colId);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", colId);
            },
            onDragEnd: () => {
              setDraggedSendCol(null);
              setDragOverSendCol(null);
            },
          });

          const renderColMoveButtons = (colId: SendColumnId) => {
            const colIdx = sendColOrder.indexOf(colId);
            return (
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={colIdx <= 0}
                  onClick={() => moveSendColumn(colId, -1)}
                  title="Sütunu sola taşı"
                  className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-text disabled:opacity-30 disabled:hover:border-transparent"
                >
                  <ArrowLeft className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={colIdx < 0 || colIdx >= sendColOrder.length - 1}
                  onClick={() => moveSendColumn(colId, 1)}
                  title="Sütunu sağa taşı"
                  className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-text disabled:opacity-30 disabled:hover:border-transparent"
                >
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            );
          };

          const renderDeviceCard = () => (
            <DockablePanelCard
              key="send-device"
              id="device"
              title="Cihaz Bağlantısı & Teşhis"
              icon={<Plug className="w-3.5 h-3.5 text-emerald-600" />}
              badge={
                silStatus
                  ? silStatus.statusCode === "0"
                    ? "Hazır"
                    : silStatus.statusLabel
                  : null
              }
              cardClass="border-border bg-panel"
              floatWidthClass="w-[330px]"
              dockTooltip="Sütuna geri sabitle"
              collapsed={sendPanelCollapsed.device}
              onToggleCollapse={() => toggleSendPanelCollapse("device")}
              floating={sendPanelFloating.device}
              onToggleFloat={() => toggleSendPanelFloat("device")}
              position={sendPanelPos.device}
              onMovePosition={(pos) => moveSendPanelPos("device", pos)}
              zIndex={sendPanelZ.device}
              onFocusFloat={() => focusSendPanel("device")}
              headerRight={
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void tauriApi
                      .discoverSilhouetteCutters()
                      .then((list) => {
                        setCutters(list);
                        pushToast("info", `${list.length} hedef listelendi.`);
                      })
                      .catch((err) => pushToast("error", errorToText(err)))
                      .finally(() => setBusy(false));
                  }}
                  title="Bağlı kesicileri tara"
                  className="h-5 px-1.5 rounded border border-border bg-bg hover:border-purple-500/60 text-[10px] flex items-center gap-1 text-text disabled:opacity-40"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  Tara
                </button>
              }
            >
              <div className="space-y-2 text-xs">
                <select
                  value={silEndpoint}
                  onChange={(e) => {
                    const nextEndpoint = e.target.value;
                    setSilEndpoint(nextEndpoint);
                    const chosen = cutters.find((c) => c.endpoint === nextEndpoint);
                    if (chosen?.matchedModelId) {
                      setSilModelId(chosen.matchedModelId);
                    }
                  }}
                  className="w-full h-7 rounded bg-bg border border-border px-2 text-text font-mono text-[11px]"
                >
                  {cutters.map((c) => {
                    const badge =
                      c.transportKind === "ble"
                        ? "Bluetooth BLE"
                        : c.transportKind === "usbprint"
                          ? "USB"
                          : c.transportKind === "serial"
                            ? "Seri"
                            : c.transportKind === "mock"
                              ? "Simülatör"
                              : String(c.transportKind).toUpperCase();
                    return (
                      <option key={c.id} value={c.endpoint}>
                        {c.name} [{badge}]
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void tauriApi
                      .querySilhouetteCutter(silEndpoint)
                      .then((st) => {
                        setSilStatus(st);
                        pushToast("success", `${st.firmware} — ${st.statusLabel}`);
                      })
                      .catch((err) => pushToast("error", `Sorgu hatası: ${errorToText(err)}`))
                      .finally(() => setBusy(false));
                  }}
                  className="w-full h-7 px-3 rounded border border-accent/50 bg-accent/10 hover:bg-accent/20 text-accent font-medium text-[11px] disabled:opacity-40"
                >
                  Cihazı Sorgula (Hareketsiz)
                </button>
                {silStatus && (
                  <div className="grid grid-cols-2 gap-1.5 pt-0.5 text-[10px] font-mono">
                    <div className="p-1.5 rounded bg-bg border border-border">
                      <div className="text-muted font-sans">Firmware</div>
                      <div className="text-text truncate">{silStatus.firmware}</div>
                    </div>
                    <div className="p-1.5 rounded bg-bg border border-border">
                      <div className="text-muted font-sans">Durum</div>
                      <div
                        className={
                          silStatus.statusCode === "0"
                            ? "text-emerald-600 font-semibold truncate"
                            : "text-amber-600 font-semibold truncate"
                        }
                      >
                        {silStatus.statusLabel}
                      </div>
                    </div>
                    <div className="p-1.5 rounded bg-bg border border-border">
                      <div className="text-muted font-sans">Yuva 1</div>
                      <div className="text-text truncate">{silStatus.holder1Label}</div>
                    </div>
                    <div className="p-1.5 rounded bg-bg border border-border">
                      <div className="text-muted font-sans">Yuva 2</div>
                      <div className="text-text truncate">{silStatus.holder2Label}</div>
                    </div>
                  </div>
                )}
              </div>
            </DockablePanelCard>
          );

          const renderMediaCard = () => (
            <DockablePanelCard
              key="send-media"
              id="media"
              title="Makine, Mat & Reçete"
              icon={<SlidersHorizontal className="w-3.5 h-3.5 text-purple-600" />}
              cardClass="border-border bg-panel"
              floatWidthClass="w-[330px]"
              dockTooltip="Sütuna geri sabitle"
              collapsed={sendPanelCollapsed.media}
              onToggleCollapse={() => toggleSendPanelCollapse("media")}
              floating={sendPanelFloating.media}
              onToggleFloat={() => toggleSendPanelFloat("media")}
              position={sendPanelPos.media}
              onMovePosition={(pos) => moveSendPanelPos("media", pos)}
              zIndex={sendPanelZ.media}
              onFocusFloat={() => focusSendPanel("media")}
            >
              <div className="space-y-2.5 text-xs">
                <label className="block space-y-1">
                  <span className="text-[10px] text-muted">Kesici Modeli</span>
                  <select
                    value={silModelId}
                    onChange={(e) => {
                      setSilModelId(e.target.value);
                    }}
                    className="w-full h-7 rounded bg-bg border border-border px-2 text-text"
                  >
                    {(silhouetteModels.length > 0
                      ? silhouetteModels
                      : [{ id: "silhouette-cameo-5-alpha", name: "Silhouette CAMEO 5 Alpha" }]
                    ).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Mat / Besleme</span>
                    <select
                      value={silMatId}
                      onChange={(e) => {
                        const next = e.target.value;
                        setSilMatId(next);
                        const d = MAT_DIMS[next];
                        if (d) {
                          setSilMediaW(d[0]);
                          setSilMediaH(d[1]);
                        } else if (next === "none") {
                          if ((cameoSyncedShapes || silUseRegmarks) && printPreview) {
                            setSilMediaW(printPreview.pageWidthMm);
                            setSilMediaH(printPreview.pageHeightMm);
                          } else if (workspaceMaterial.enabled) {
                            const mb = resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm);
                            setSilMediaW(Math.round(mb.width * 10) / 10);
                            setSilMediaH(Math.round(mb.height * 10) / 10);
                          } else {
                            setSilMediaW(pageW);
                            setSilMediaH(pageH);
                          }
                        }
                      }}
                      className="w-full h-7 rounded bg-bg border border-border px-2 text-text"
                    >
                      {(activeSilModel?.mats ?? ["none", "12x12", "12x24", "es_mat"]).map((mid) => (
                        <option key={mid} value={mid}>
                          {MAT_LABELS[mid] ?? mid}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Kesim Sırası</span>
                    <select
                      value={silCutOrder}
                      onChange={(e) => {
                        setSilCutOrder(e.target.value as "roller" | "speed" | "none");
                      }}
                      className="w-full h-7 rounded bg-bg border border-border px-2 text-text"
                    >
                      <option value="roller">Rulo Azalt (Önerilen)</option>
                      <option value="speed">Hız (En Yakın)</option>
                      <option value="none">Belge Sırası</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Medya G (mm)</span>
                    <NumericInput min={20} max={610} step={0.1} value={silMediaW} onChange={(v) => { setSilMediaW(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Medya Y (mm)</span>
                    <NumericInput min={20} max={3000} step={0.1} value={silMediaH} onChange={(v) => { setSilMediaH(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                </div>

                <div className="flex flex-wrap gap-1">
                  {[
                    { label: "A4", w: 210, h: 297 },
                    { label: "A3", w: 297, h: 420 },
                    { label: "Letter", w: 215.9, h: 279.4 },
                  ].map((sz) => (
                    <button
                      key={sz.label}
                      type="button"
                      onClick={() => {
                        setSilMediaW(sz.w);
                        setSilMediaH(sz.h);
                      }}
                      className="h-5 px-2 rounded border border-border bg-bg hover:border-accent text-[9.5px] text-muted hover:text-text"
                    >
                      {sz.label}
                    </button>
                  ))}
                  {workspaceMaterial.enabled && (
                    <button
                      type="button"
                      onClick={() => {
                        const mb = resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm);
                        setSilMediaW(Math.round(mb.width * 10) / 10);
                        setSilMediaH(Math.round(mb.height * 10) / 10);
                      }}
                      className="h-5 px-2 rounded border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[9.5px] text-accent font-medium"
                    >
                      Malzeme
                    </button>
                  )}
                </div>

                {silUseRegmarks &&
                  silMatId === "none" &&
                  silMediaH - (silRegBox[1] + silRegBox[3]) < 50 && (
                    <div className="p-2 rounded border border-red-500/50 bg-red-500/10 text-[10px] text-red-700 leading-snug">
                      <strong>Kağıt rulodan kaçabilir:</strong> Alt kayıt işareti kağıt alt kenarına{" "}
                      <span className="font-mono font-semibold">
                        {Math.max(0, silMediaH - (silRegBox[1] + silRegBox[3])).toFixed(1)} mm
                      </span>{" "}
                      mesafede (&lt; 50 mm). Kesim matı (12×12) kullanın veya Print &amp; Cut ekranında{" "}
                      <strong>Alt İşaret ≥ 55 mm / Kompakt İşaretler</strong> seçip yeniden yazdırın.
                    </div>
                  )}

                <div className="space-y-1 pt-1 border-t border-border/60">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-muted">Hazır Medya Reçetesi</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSavingMatName(savingMatName === null ? "" : null)}
                        title="Mevcut kuvvet/hız/overcut ayarını özel reçete olarak kaydet"
                        className="text-[9px] text-accent hover:underline flex items-center gap-0.5"
                      >
                        <Save className="w-2.5 h-2.5" />
                        Kaydet
                      </button>
                      {customMaterials.some((m) => m.id === selectedPresetId) && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = deleteCustomVinylMaterial(customMaterials, selectedPresetId);
                            setCustomMaterials(next);
                            saveCustomVinylMaterials(next);
                            setSelectedPresetId("");
                            pushToast("info", "Özel medya reçetesi silindi.");
                          }}
                          title="Seçili özel reçeteyi sil"
                          className="text-[9px] text-danger hover:underline"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={customMaterials.length === 0}
                        onClick={async () => {
                          const fp = await save({
                            title: "Özel Vinil Reçetelerini Dışa Aktar",
                            defaultPath: "lightcore_vinil_receteleri.json",
                            filters: [{ name: "JSON", extensions: ["json"] }],
                          });
                          if (!fp) return;
                          try {
                            await tauriApi.saveTextFile(fp, JSON.stringify(customMaterials, null, 2));
                            pushToast("success", `${customMaterials.length} reçete dışa aktarıldı.`);
                          } catch (err) {
                            pushToast("error", errorToText(err));
                          }
                        }}
                        title="Özel reçeteleri JSON olarak dışa aktar"
                        className="text-[9px] text-muted hover:text-text disabled:opacity-40"
                      >
                        <Download className="w-2.5 h-2.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const selected = await open({
                            title: "Özel Vinil Reçetelerini İçe Aktar",
                            multiple: false,
                            filters: [{ name: "JSON", extensions: ["json"] }],
                          });
                          if (typeof selected !== "string") return;
                          try {
                            const text = await tauriApi.readTextFile(selected);
                            const res = mergeImportedVinylMaterialsJson(customMaterials, text);
                            setCustomMaterials(res.list);
                            saveCustomVinylMaterials(res.list);
                            pushToast("success", `Reçeteler birleştirildi (+${res.addedCount} yeni).`);
                          } catch (err) {
                            pushToast("error", errorToText(err));
                          }
                        }}
                        title="JSON dosyasından özel reçete içe aktar"
                        className="text-[9px] text-muted hover:text-text"
                      >
                        <Upload className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  </div>
                  <select
                    value={selectedPresetId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setSelectedPresetId(pid);
                      const pr = mediaPresets.find((p) => p.id === pid);
                      const cm = customMaterials.find((m) => m.id === pid);
                      if (pr) {
                        setSilForce(pr.force);
                        setSilSpeed(pr.speed);
                        setSilClosedOvercut(pr.closedOvercutMm);
                        setSilLineOvercut(pr.lineOvercutMm);
                        setSilMirror(pr.mirrorRecommended);
                        setSilTrackEnhance(pr.trackEnhancing);
                        setSilMatId(pr.matRecommended);
                        const d = MAT_DIMS[pr.matRecommended];
                        if (d) {
                          setSilMediaW(d[0]);
                          setSilMediaH(d[1]);
                        }
                        pushToast("info", `Reçete yüklendi: ${pr.name} — ${pr.notes}`);
                      } else if (cm) {
                        setSilForce(cm.force);
                        setSilSpeed(cm.speed);
                        setSilClosedOvercut(cm.closedOvercutMm);
                        setSilLineOvercut(cm.lineOvercutMm);
                        setSilMirror(cm.mirrorRecommended);
                        setSilTrackEnhance(cm.trackEnhancing);
                        setSilMatId(cm.matRecommended);
                        const d = MAT_DIMS[cm.matRecommended];
                        if (d) {
                          setSilMediaW(d[0]);
                          setSilMediaH(d[1]);
                        }
                        pushToast("info", `Özel reçete yüklendi: ${cm.name}`);
                      }
                    }}
                    className="w-full h-7 rounded bg-bg border border-purple-500/40 px-2 text-text"
                  >
                    <option value="">Reçete Seç (Kağıt / Vinil / HTV / Karton / Kalem)…</option>
                    {groupedMediaPresets.map(([category, items]) => (
                      <optgroup key={category} label={category}>
                        {items.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} (F{p.force}/S{p.speed})
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {customMaterials.length > 0 && (
                      <optgroup label="Özel Reçetelerim">
                        {customMaterials.map((m) => (
                          <option key={m.id} value={m.id}>
                            ★ {m.name} (F{m.force}/S{m.speed})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  {savingMatName !== null && (
                    <div className="flex gap-1 pt-0.5">
                      <input
                        type="text"
                        value={savingMatName}
                        onChange={(e) => setSavingMatName(e.target.value)}
                        placeholder="Reçete adı (ör. Oracal 651)"
                        className="flex-1 min-w-0 h-6 rounded bg-bg border border-border px-1.5 text-[10px] text-text"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const name = savingMatName.trim();
                          if (!name) return;
                          const entry: CustomVinylMaterial = {
                            id: `cmat-${Date.now()}`,
                            name,
                            force: silForce,
                            speed: silSpeed,
                            passes: 1,
                            closedOvercutMm: silClosedOvercut,
                            lineOvercutMm: silLineOvercut,
                            mirrorRecommended: silMirror,
                            trackEnhancing: silTrackEnhance,
                            matRecommended: silMatId,
                            notes: "",
                          };
                          const next = upsertCustomVinylMaterial(customMaterials, entry);
                          setCustomMaterials(next);
                          saveCustomVinylMaterials(next);
                          setSelectedPresetId(
                            next.find((m) => m.name.toLowerCase() === name.toLowerCase())?.id ?? entry.id,
                          );
                          setSavingMatName(null);
                          pushToast("success", `Özel reçete kaydedildi: ${name}`);
                        }}
                        className="h-6 px-2 rounded bg-accent text-white text-[10px]"
                      >
                        Ekle
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Basınç (1–{activeSilModel?.forceMax ?? 40})</span>
                    <NumericInput min={1} max={activeSilModel?.forceMax ?? 40} value={silForce} onChange={(v) => { setSilForce(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Hız (1–{activeSilModel?.speedStepsMax ?? 30})</span>
                    <NumericInput min={1} max={activeSilModel?.speedStepsMax ?? 30} value={silSpeed} onChange={(v) => { setSilSpeed(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Kapalı Overcut (mm)</span>
                    <NumericInput min={0} max={5} step={0.05} value={silClosedOvercut} onChange={(v) => { setSilClosedOvercut(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Köşe Overcut (mm)</span>
                    <NumericInput min={0} max={2} step={0.05} value={silLineOvercut} onChange={(v) => { setSilLineOvercut(v); }} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                </div>

                <div className="space-y-1 text-[11px] pt-1 border-t border-border/60">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={silInteriorFirst} onChange={(e) => { setSilInteriorFirst(e.target.checked); }} className="accent-[var(--lc-accent)]" />
                    <span>İç Konturlar Önce</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={silMirror} disabled={silUseRegmarks} onChange={(e) => { setSilMirror(e.target.checked); }} className="accent-[var(--lc-accent)]" />
                    <span>Kesimde Yatay Aynala (HTV)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={silWeld} onChange={(e) => { setSilWeld(e.target.checked); }} className="accent-[var(--lc-accent)]" />
                    <span>Kesimde Kaynakla (Weld on Cut)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={silTrackEnhance} onChange={(e) => { setSilTrackEnhance(e.target.checked); }} className="accent-[var(--lc-accent)]" />
                    <span>Track Enhancing (FY0, F≥19)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={silUseRegmarks} onChange={(e) => { setSilUseRegmarks(e.target.checked); if (e.target.checked) setSilMirror(false); }} className="accent-[var(--lc-accent)]" />
                    <span>Optik Kayıt İşareti (Print &amp; Cut)</span>
                  </label>
                  {silUseRegmarks && (
                    <>
                      <label className="flex items-center gap-2 cursor-pointer pl-5 text-[10px] text-muted">
                        <input type="checkbox" checked={silRegQuad} onChange={(e) => { setSilRegQuad(e.target.checked); }} className="accent-[var(--lc-accent)]" />
                        <span>4-Noktalı Tarama (TB124 — Alpha)</span>
                      </label>
                      <div className="pl-5 text-[9.5px] font-mono text-muted">
                        Kutu: Sol {silRegBox[0].toFixed(1)} · Üst {silRegBox[1].toFixed(1)} · {silRegBox[2].toFixed(1)}×{silRegBox[3].toFixed(1)} mm
                      </div>
                    </>
                  )}
                </div>
              </div>
            </DockablePanelCard>
          );

          const renderActionsCard = () => (
            <DockablePanelCard
              key="send-actions"
              id="actions"
              title="İşlem, Gönderim & Özet"
              icon={<Send className="w-3.5 h-3.5 text-emerald-600" />}
              cardClass="border-border bg-surface/50"
              floatWidthClass="w-[310px]"
              dockTooltip="Sütuna geri sabitle"
              collapsed={sendPanelCollapsed.actions}
              onToggleCollapse={() => toggleSendPanelCollapse("actions")}
              floating={sendPanelFloating.actions}
              onToggleFloat={() => toggleSendPanelFloat("actions")}
              position={sendPanelPos.actions}
              onMovePosition={(pos) => moveSendPanelPos("actions", pos)}
              zIndex={sendPanelZ.actions}
              onFocusFloat={() => focusSendPanel("actions")}
            >
              <div className="space-y-2 text-xs">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSilPreviewOnlyLayerId(null);
                    setSilDryRunError(null);
                    const seq = ++silDryRunSeqRef.current;
                    setBusy(true);
                    setSilDryRunRefreshing(true);
                    void tauriApi
                      .buildSilhouetteDryRun(currentSilReq())
                      .then((res) => {
                        if (silDryRunSeqRef.current !== seq) return;
                        setSilDryRun(res);
                        setSilDryRunError(null);
                        pushToast(
                          "success",
                          `Doğrulama OK: ${res.commandCount} komut, ${res.pathCount} yol (${res.totalCutLengthMm.toFixed(1)} mm).`,
                        );
                      })
                      .catch((err) => {
                        if (silDryRunSeqRef.current !== seq) return;
                        const msg = errorToText(err);
                        setSilDryRun(null);
                        setSilDryRunError(msg);
                        pushToast("error", `Doğrulama hatası: ${msg}`);
                      })
                      .finally(() => {
                        if (silDryRunSeqRef.current === seq) {
                          setSilDryRunRefreshing(false);
                        }
                        setBusy(false);
                      });
                  }}
                  className="w-full h-9 px-3 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Doğrula / Dry-Run</span>
                </button>
                <button
                  type="button"
                  disabled={busy || silDryRunRefreshing || !silDryRun}
                  onClick={() => {
                    setSilViewMode("visual");
                    setSilLiveProgress({
                      phase: "checking",
                      sentBytes: 0,
                      totalBytes: silDryRun?.byteCount ?? 0,
                      percent: 0,
                      simulated: silEndpoint.startsWith("mock://"),
                      done: false,
                      message: "Kesici bağlantısı hazırlanıyor...",
                    });
                    setBusy(true);
                    void tauriApi
                      .sendSilhouetteJob(silEndpoint, currentSilReq(silPreviewOnlyLayerId ?? undefined))
                      .then((bytes) =>
                        pushToast("success", `Kesim işi gönderildi (${bytes} bayt → ${silEndpoint}).`),
                      )
                      .catch((err) => {
                        const msg = errorToText(err);
                        setSilLiveProgress((prev) =>
                          prev?.phase === "cancelled"
                            ? prev
                            : {
                              phase: "error",
                              sentBytes: prev?.sentBytes ?? 0,
                              totalBytes: prev?.totalBytes ?? 0,
                              percent: prev?.percent ?? 0,
                              simulated: silEndpoint.startsWith("mock://"),
                              done: true,
                              message: msg,
                            },
                        );
                        pushToast("error", `Gönderim hatası: ${msg}`);
                      })
                      .finally(() => setBusy(false));
                  }}
                  className="w-full h-9 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
                >
                  <Send className="w-4 h-4" />
                  <span>Kesiciye Gönder</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void tauriApi
                      .sendSilhouetteCalibrationTest(
                        silEndpoint,
                        silModelId,
                        silMatId,
                        silMediaW,
                        silMediaH,
                      )
                      .then((bytes) =>
                        pushToast("success", `Güvenli kalem testi gönderildi (${bytes} bayt).`),
                      )
                      .catch((err) => pushToast("error", `Test hatası: ${errorToText(err)}`))
                      .finally(() => setBusy(false));
                  }}
                  className="w-full h-8 px-3 rounded-lg border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
                >
                  <PenTool className="w-3.5 h-3.5" />
                  <span>Güvenli Kalem Testi (20×20)</span>
                </button>

                <div className="pt-2 border-t border-border/70 grid grid-cols-2 gap-1.5 font-mono">
                  <div className="px-2 py-1.5 rounded-lg bg-bg border border-border">
                    <div className="text-[9.5px] text-muted font-sans">Komut</div>
                    <div className="text-[12px] font-bold text-text">
                      {silDryRun ? silDryRun.commandCount.toLocaleString("tr-TR") : "—"}
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-lg bg-bg border border-border">
                    <div className="text-[9.5px] text-muted font-sans">Boyut</div>
                    <div className="text-[12px] font-bold text-text">
                      {silDryRun ? `${silDryRun.byteCount.toLocaleString("tr-TR")} B` : "—"}
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-lg bg-bg border border-border">
                    <div className="text-[9.5px] text-muted font-sans">Yol</div>
                    <div className="text-[12px] font-bold text-text">
                      {silDryRun ? silDryRun.pathCount.toLocaleString("tr-TR") : "—"}
                    </div>
                  </div>
                  <div className="px-2 py-1.5 rounded-lg bg-bg border border-border">
                    <div className="text-[9.5px] text-muted font-sans">Kesim Mesafesi</div>
                    <div className="text-[12px] font-bold text-text">
                      {silDryRun ? `${silDryRun.totalCutLengthMm.toFixed(1)} mm` : "—"}
                    </div>
                  </div>
                </div>
                {!silDryRun && (
                  <p className="text-[10px] text-muted leading-snug">
                    Gönderim öncesi komutu hesaplamak için Doğrula / Dry-Run&apos;a tıklayın.
                  </p>
                )}
              </div>
            </DockablePanelCard>
          );

          const renderLayersBulkBar = () => (
            <div className="px-2.5 py-1.5 border-b border-border/80 bg-surface/50 flex items-center justify-between gap-1.5 shrink-0">
              <button
                type="button"
                disabled={queueLayers.length === 0}
                onClick={() => {
                  setSilDisabledLayerIds(() => {
                    if (allEnabled) {
                      return new Set(queueLayers.map((l) => l.id));
                    }
                    return new Set();
                  });
                  setSilPreviewOnlyLayerId(null);
                }}
                className="h-6 px-2 rounded-md border border-border bg-panel hover:border-accent text-[10.5px] font-medium text-text disabled:opacity-40"
              >
                {allEnabled ? "Tümünü Kapat" : "Tümünü Aç"}
              </button>
              <button
                type="button"
                disabled={enabledLayers.length === 0}
                onClick={() => {
                  for (const l of enabledLayers) {
                    updateLayer(l.id, {
                      vinylForce: silForce,
                      vinylSpeed: silSpeed,
                    });
                  }
                  pushToast(
                    "info",
                    `Genel basınç (F${silForce}) ve hız (S${silSpeed}) ${enabledLayers.length} aktif katmana uygulandı.`,
                  );
                }}
                title="Genel basınç ve hız değerlerini aktif katmanlara dağıt"
                className="h-6 px-2 rounded-md border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10.5px] font-medium text-accent disabled:opacity-40"
              >
                Genel Ayarı Dağıt
              </button>
            </div>
          );

          const renderLayersBody = () => {
            const targetCutLayer =
              layers.find((l) => l.id === "layer-draw" && !l.isToolLayer) ??
              layers.find((l) => !l.isToolLayer) ??
              null;
            const toolNotice = toolLayerEntries.length > 0 && (
              <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-2.5 space-y-1.5 text-[10.5px] text-amber-800">
                <div className="flex items-start gap-1.5 leading-snug">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    <strong>Kılavuz katmanı kesime girmez:</strong>{" "}
                    {toolLayerEntries
                      .map((l) => `${l.name} (${layerCounts.get(l.id) ?? 0})`)
                      .join(", ")}{" "}
                    nesneleri kılavuz (T1/T2) katmanında olduğu için gizlendi.
                  </span>
                </div>
                {targetCutLayer && (
                  <button
                    type="button"
                    onClick={() => {
                      const toolLayerIds = new Set(toolLayerEntries.map((l) => l.id));
                      const st = useAppStore.getState();
                      const moveIds = st.shapes
                        .filter((sh) => sh.type !== "image" && toolLayerIds.has(sh.layerId))
                        .map((sh) => sh.id);
                      if (moveIds.length === 0) return;
                      st.selectShapes(moveIds);
                      st.moveSelectedToLayer(targetCutLayer.id);
                      st.setActiveLayerId(targetCutLayer.id);
                      cameoSyncedSourceShapesRef.current = null;
                      setCameoSyncedShapes(null);
                      setSilPreviewOnlyLayerId(null);
                      pushToast(
                        "success",
                        `${moveIds.length} nesne "${targetCutLayer.name}" katmanına taşındı.`,
                      );
                    }}
                    className="w-full h-6 px-2 rounded border border-amber-500/50 bg-panel hover:bg-amber-500/20 text-amber-900 font-semibold text-[10px]"
                  >
                    &ldquo;{targetCutLayer.name}&rdquo; Katmanına Taşı
                  </button>
                )}
              </div>
            );
            if (queueLayers.length === 0) {
              return (
                <div className="space-y-2.5">
                  {toolNotice}
                  <div className="rounded-lg border border-dashed border-border bg-panel/40 p-4 text-center text-[11px] text-muted">
                    Kesilebilir vektör katmanı yok.
                  </div>
                </div>
              );
            }
            return (
              <div className="space-y-2.5">
                {toolNotice}
                {queueLayers.map((layer, idx) => {
                  const enabled = !silDisabledLayerIds.has(layer.id);
                  const count = layerCounts.get(layer.id) ?? 0;
                  const holder = layer.vinylToolHolder ?? 1;
                  const toolKind: SilhouetteToolKind =
                    layer.vinylToolKind ?? (holder === 2 ? "pen" : "autoblade");
                  const cutAction: SilhouetteCutAction = layer.vinylCutAction ?? "cut";
                  const cutActionMeta =
                    SIL_CUT_ACTION_OPTIONS.find((a) => a.id === cutAction) ?? SIL_CUT_ACTION_OPTIONS[0];
                  const nonBlade = isNonBladeSilhouetteTool(toolKind) || cutAction === "sketch";
                  const autoDepthActive = holder === 1 && toolKind === "autoblade" && cutAction !== "sketch";
                  const depthVal = Math.max(0, Math.min(10, layer.vinylAutobladeDepth ?? 3));
                  const forceVal = Math.max(1, Math.min(40, layer.vinylForce ?? silForce));
                  const speedVal = Math.max(1, Math.min(30, layer.vinylSpeed ?? silSpeed));
                  const passesVal = Math.max(1, Math.min(10, layer.passes));
                  const dryOp = dryRunOpsByLayer.get(layer.id);
                  const isCardCollapsed = sendCollapsedLayerIds.has(layer.id);

                  const roleLabel =
                    layer.id === "layer-sticker-kiss"
                      ? "Kiss-Cut"
                      : layer.id === "layer-sticker-die"
                        ? "Die-Cut"
                        : nonBlade
                          ? "Çizim"
                          : "Kesim";

                  const forceBarColor =
                    forceVal >= 25
                      ? "bg-rose-500"
                      : forceVal >= 16
                        ? "bg-amber-500"
                        : "bg-emerald-500";

                  const warnings: Array<{ tone: "warn" | "info"; text: string }> = [];
                  if (holder === 2 && toolKind === "autoblade") {
                    warnings.push({
                      tone: "warn",
                      text: "Yuva 2'de AutoBlade otomatik ayarlanmaz — Yuva 1'e alın veya Manuel / Kalem seçin.",
                    });
                  }
                  if (forceVal >= 25) {
                    warnings.push({
                      tone: "warn",
                      text: "Yüksek basınç (F≥25): Kesim matı ve Track Enhancing önerilir.",
                    });
                  }
                  if (layer.id === "layer-sticker-kiss" && forceVal >= 22) {
                    warnings.push({
                      tone: "warn",
                      text: "Kiss-Cut için yüksek basınç: Taşıyıcı kağıdı kesebilir (önerilen F 8–16).",
                    });
                  }
                  if (nonBlade) {
                    warnings.push({
                      tone: "info",
                      text: "Çizim / kabartma ucunda bıçak ofseti ve overcut otomatik devre dışıdır.",
                    });
                  }

                  const hasWarn = warnings.some((w) => w.tone === "warn");

                  return (
                    <div
                      key={layer.id}
                      style={{ borderLeftColor: layer.swatchColor }}
                      className={`rounded-lg border border-l-4 p-2.5 space-y-2 shrink-0 transition-opacity ${
                        enabled
                          ? "bg-bg/95 border-border shadow-sm"
                          : "bg-bg/40 border-border/60 opacity-60"
                      }`}
                    >
                      {/* Başlık Satırı */}
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => {
                              setSilDisabledLayerIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.delete(layer.id);
                                else next.add(layer.id);
                                return next;
                              });
                              setSilPreviewOnlyLayerId(null);
                            }}
                            className="w-3.5 h-3.5 accent-[var(--lc-accent)] cursor-pointer shrink-0"
                          />
                          <span className="px-1 py-0.5 rounded bg-surface border border-border font-mono font-bold text-[10px] text-text shrink-0">
                            #{idx + 1}
                          </span>
                          <span
                            className="w-3 h-3 rounded-sm border border-black/25 shrink-0"
                            style={{ backgroundColor: layer.swatchColor }}
                          />
                          <span className="text-[12px] font-bold text-text truncate">
                            {layer.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-full bg-surface border border-border text-[9.5px] font-medium text-muted shrink-0">
                            {roleLabel} · {count}
                          </span>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            title="Yukarı taşı"
                            onClick={() => {
                              reorderLayer(layer.id, "up");
                            }}
                            className="h-6 w-6 rounded border border-border bg-panel hover:border-accent flex items-center justify-center text-text disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queueLayers.length - 1}
                            title="Aşağı taşı"
                            onClick={() => {
                              reorderLayer(layer.id, "down");
                            }}
                            className="h-6 w-6 rounded border border-border bg-panel hover:border-accent flex items-center justify-center text-text disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSendCollapsedLayerIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(layer.id)) next.delete(layer.id);
                                else next.add(layer.id);
                                return next;
                              });
                            }}
                            title={isCardCollapsed ? "Katman ayarlarını aç" : "Katman ayarlarını daralt"}
                            className="h-6 w-6 rounded border border-border bg-panel hover:border-accent flex items-center justify-center text-muted hover:text-text"
                          >
                            {isCardCollapsed ? (
                              <ChevronRight className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Kompakt Özet Şeridi (Her zaman görünür) */}
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted">
                        <span className="font-mono text-text/90">
                          Yuva {holder} · {getSilToolLabel(toolKind)}
                          {autoDepthActive ? ` D${depthVal}` : ""} · F{forceVal} · S{speedVal} · {passesVal}×
                        </span>
                        {cutAction !== "cut" && (
                          <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/40 text-[9.5px] text-indigo-700 font-semibold">
                            {cutActionMeta.short}
                          </span>
                        )}
                        {dryOp && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 font-mono text-[9.5px] text-emerald-700 font-medium">
                            {dryOp.pathCount} yol
                          </span>
                        )}
                        {!enabled && (
                          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[9.5px] text-amber-700 font-medium">
                            Atlanacak
                          </span>
                        )}
                        {enabled && (!layer.output || !layer.visible) && (
                          <span className="px-1.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/40 text-[9.5px] text-sky-700 font-medium">
                            Tasarımda kapalı (Gönderde aktif)
                          </span>
                        )}
                        {hasWarn && (
                          <span
                            title={warnings.filter((w) => w.tone === "warn").map((w) => w.text).join(" ")}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[9.5px] text-amber-700 font-medium"
                          >
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Uyarı
                          </span>
                        )}
                      </div>

                      {/* Detaylı Ayarlar */}
                      {!isCardCollapsed && (
                        <>
                          <div className="flex items-center gap-1.5 pt-1 border-t border-border/60">
                            <select
                              value=""
                              onChange={(e) => {
                                const pid = e.target.value;
                                if (!pid) return;
                                const pr = mediaPresets.find((p) => p.id === pid);
                                const cm = customMaterials.find((m) => m.id === pid);
                                if (pr) {
                                  updateLayer(layer.id, {
                                    vinylToolHolder: pr.toolHolder,
                                    vinylToolKind: pr.toolKind as SilhouetteToolKind,
                                    vinylAutobladeDepth: pr.autobladeDepth,
                                    vinylForce: pr.force,
                                    vinylSpeed: pr.speed,
                                    passes: Math.max(1, pr.passes),
                                  });
                                  pushToast("success", `"${layer.name}" ← ${pr.name} (F${pr.force} / S${pr.speed})`);
                                } else if (cm) {
                                  updateLayer(layer.id, {
                                    vinylForce: cm.force,
                                    vinylSpeed: cm.speed,
                                  });
                                  pushToast("success", `"${layer.name}" ← ${cm.name} (F${cm.force} / S${cm.speed})`);
                                }
                              }}
                              className="flex-1 min-w-0 h-7 rounded-md bg-panel border border-border hover:border-accent px-2 text-[10.5px] text-text"
                            >
                              <option value="">Reçete Uygula…</option>
                              {groupedMediaPresets.map(([category, items]) => (
                                <optgroup key={category} label={category}>
                                  {items.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name} (F{p.force}/S{p.speed})
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                              {customMaterials.length > 0 && (
                                <optgroup label="Özel Reçetelerim">
                                  {customMaterials.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      ★ {m.name} (F{m.force}/S{m.speed})
                                    </option>
                                  ))}
                                </optgroup>
                              )}
                            </select>

                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setSilPreviewOnlyLayerId(layer.id);
                                setSilViewMode("visual");
                                setSilDryRunError(null);
                                const seq = ++silDryRunSeqRef.current;
                                setBusy(true);
                                setSilDryRunRefreshing(true);
                                void tauriApi
                                  .buildSilhouetteDryRun(currentSilReq(layer.id))
                                  .then((res) => {
                                    if (silDryRunSeqRef.current !== seq) return;
                                    setSilDryRun(res);
                                    setSilDryRunError(null);
                                    pushToast(
                                      "success",
                                      `Katman doğrulandı (${layer.name}): ${res.pathCount} yol, ${res.totalCutLengthMm.toFixed(1)} mm.`,
                                    );
                                  })
                                  .catch((err) => {
                                    if (silDryRunSeqRef.current !== seq) return;
                                    const msg = errorToText(err);
                                    setSilDryRunError(msg);
                                    pushToast("error", msg);
                                  })
                                  .finally(() => {
                                    if (silDryRunSeqRef.current === seq) {
                                      setSilDryRunRefreshing(false);
                                    }
                                    setBusy(false);
                                  });
                              }}
                              title="Yalnızca bu katmanı doğrula / önizle"
                              className="h-7 px-2 rounded-md border border-accent/50 bg-accent/10 hover:bg-accent/20 text-accent text-[10.5px] font-semibold whitespace-nowrap shrink-0 disabled:opacity-40"
                            >
                              Sadece Önizle
                            </button>
                          </div>

                          {/* Eylem (Kesim Şekli) */}
                          <div className="space-y-1.5 pt-0.5">
                            <label className="space-y-1 block">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Eylem (Kesim Şekli)
                              </span>
                              <select
                                value={cutAction}
                                onChange={(e) => {
                                  const next = e.target.value as SilhouetteCutAction;
                                  if (next === "pop_out") {
                                    updateLayer(layer.id, {
                                      vinylCutAction: "pop_out",
                                      perforationCutMm:
                                        (layer.perforationCutMm ?? 0) > 0 ? layer.perforationCutMm : 6,
                                      perforationSkipMm:
                                        (layer.perforationSkipMm ?? 0) > 0 ? layer.perforationSkipMm : 0.8,
                                    });
                                  } else if (next === "stipple") {
                                    const cur = layer.perforationCutMm ?? 0;
                                    updateLayer(layer.id, {
                                      vinylCutAction: "stipple",
                                      perforationCutMm: cur > 0 && cur <= 20 ? cur : 2,
                                    });
                                  } else if (next === "sketch") {
                                    const isBlade =
                                      toolKind === "autoblade" ||
                                      toolKind === "ratchet" ||
                                      toolKind === "kraft" ||
                                      toolKind === "rotary";
                                    updateLayer(layer.id, {
                                      vinylCutAction: "sketch",
                                      ...(isBlade ? { vinylToolKind: "pen" as SilhouetteToolKind } : {}),
                                    });
                                  } else if (next === "score") {
                                    updateLayer(layer.id, {
                                      vinylCutAction: "score",
                                    });
                                  } else {
                                    updateLayer(layer.id, {
                                      vinylCutAction: "cut",
                                      ...(toolKind === "pen"
                                        ? { vinylToolKind: "autoblade" as SilhouetteToolKind }
                                        : {}),
                                    });
                                  }
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
                              >
                                {SIL_CUT_ACTION_OPTIONS.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>

                            {cutAction === "pop_out" && (
                              <div className="space-y-1 rounded-md border border-indigo-500/25 bg-indigo-500/5 p-1.5">
                                <div className="grid grid-cols-2 gap-1.5">
                                  <label className="space-y-0.5">
                                    <span className="text-[10px] text-muted block">Kesim Parçası (mm)</span>
                                    <NumericInput
                                      min={1}
                                      max={100}
                                      step={0.5}
                                      value={(layer.perforationCutMm ?? 0) > 0 ? layer.perforationCutMm! : 6}
                                      onChange={(v) => {
                                        updateLayer(layer.id, {
                                          perforationCutMm: Math.max(1, Math.min(100, v)),
                                        });
                                      }}
                                      className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10.5px] text-text"
                                    />
                                  </label>
                                  <label className="space-y-0.5">
                                    <span className="text-[10px] text-muted block">Tutma Köprüsü (mm)</span>
                                    <NumericInput
                                      min={0.2}
                                      max={10}
                                      step={0.1}
                                      value={(layer.perforationSkipMm ?? 0) > 0 ? layer.perforationSkipMm! : 0.8}
                                      onChange={(v) => {
                                        updateLayer(layer.id, {
                                          perforationSkipMm: Math.max(0.2, Math.min(10, v)),
                                        });
                                      }}
                                      className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10.5px] text-text"
                                    />
                                  </label>
                                </div>
                                <p className="text-[9.5px] text-muted leading-snug">
                                  Matsız kesimde parçayı sayfada tutar; kesim sonrası elle kolayca çıkarılır.
                                </p>
                              </div>
                            )}

                            {cutAction === "stipple" && (
                              <div className="space-y-1 rounded-md border border-indigo-500/25 bg-indigo-500/5 p-1.5">
                                <label className="space-y-0.5 block">
                                  <span className="text-[10px] text-muted block">Nokta Aralığı (mm)</span>
                                  <NumericInput
                                    min={0.5}
                                    max={20}
                                    step={0.5}
                                    value={
                                      (layer.perforationCutMm ?? 0) > 0 && (layer.perforationCutMm ?? 0) <= 20
                                        ? layer.perforationCutMm!
                                        : 2
                                    }
                                    onChange={(v) => {
                                      updateLayer(layer.id, {
                                        perforationCutMm: Math.max(0.5, Math.min(20, v)),
                                      });
                                    }}
                                    className="w-full h-6 rounded bg-panel border border-border px-1.5 font-mono text-[10.5px] text-text"
                                  />
                                </label>
                                <p className="text-[9.5px] text-muted leading-snug">
                                  Kontur boyunca düzenli mikro noktalar oluşturur (overcut kapalı).
                                </p>
                              </div>
                            )}

                            {cutAction === "score" && (
                              <p className="text-[9.5px] text-muted bg-surface/60 border border-border/60 rounded px-2 py-1 leading-snug">
                                Kırım/katlama çizgisi için overcut otomatik devre dışıdır; düşük basınç önerilir.
                              </p>
                            )}

                            {cutAction === "sketch" && (
                              <p className="text-[9.5px] text-muted bg-surface/60 border border-border/60 rounded px-2 py-1 leading-snug">
                                Kalem çizimi için bıçak açısı (<span className="font-mono">FC0</span>) ve AutoBlade derinlik (<span className="font-mono">TF</span>) komutları atlanır.
                              </p>
                            )}
                          </div>

                          {/* 2×3 Parametre Izgarası */}
                          <div className="grid grid-cols-2 gap-2 pt-0.5">
                            <label className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Takım Yuvası
                              </span>
                              <select
                                value={holder}
                                onChange={(e) => {
                                  updateLayer(layer.id, {
                                    vinylToolHolder: Number(e.target.value) as 1 | 2,
                                  });
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
                              >
                                <option value={1}>Yuva 1 (Ana)</option>
                                <option value={2}>Yuva 2 (İkincil)</option>
                              </select>
                            </label>

                            <label className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Takım / Uç Türü
                              </span>
                              <select
                                value={toolKind}
                                onChange={(e) => {
                                  updateLayer(layer.id, {
                                    vinylToolKind: e.target.value as SilhouetteToolKind,
                                  });
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 text-[11px] text-text"
                              >
                                {SIL_TOOL_OPTIONS.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <div className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Bıçak Derinliği (0–10)
                              </span>
                              {autoDepthActive ? (
                                <>
                                  <NumericInput
                                    min={0}
                                    max={10}
                                    value={depthVal}
                                    onChange={(v) => {
                                      updateLayer(layer.id, {
                                        vinylAutobladeDepth: Math.max(0, Math.min(10, Math.round(v))),
                                      });
                                    }}
                                    className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                                  />
                                  <div className="h-1 rounded-full bg-surface overflow-hidden">
                                    <div
                                      className="h-full bg-accent transition-all"
                                      style={{ width: `${(depthVal / 10) * 100}%` }}
                                    />
                                  </div>
                                </>
                              ) : (
                                <div className="w-full h-7 rounded-md bg-surface/70 border border-border/70 px-2 flex items-center text-[10.5px] text-muted">
                                  {nonBlade ? "Uygulanmaz" : "Manuel Bıçak"}
                                </div>
                              )}
                            </div>

                            <label className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Basınç / Force (1–40)
                              </span>
                              <NumericInput
                                min={1}
                                max={40}
                                value={forceVal}
                                onChange={(v) => {
                                  updateLayer(layer.id, { vinylForce: Math.round(v) });
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                              />
                              <div className="h-1 rounded-full bg-surface overflow-hidden">
                                <div
                                  className={`h-full transition-all ${forceBarColor}`}
                                  style={{ width: `${(forceVal / 40) * 100}%` }}
                                />
                              </div>
                            </label>

                            <label className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Hız / Speed (1–30)
                              </span>
                              <NumericInput
                                min={1}
                                max={30}
                                value={speedVal}
                                onChange={(v) => {
                                  updateLayer(layer.id, { vinylSpeed: Math.round(v) });
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                              />
                              <span className="text-[9.5px] text-muted block">
                                {getSilSpeedHint(speedVal)}
                              </span>
                            </label>

                            <label className="space-y-1">
                              <span className="text-[10.5px] font-medium text-muted block">
                                Paso / Geçiş (1–10)
                              </span>
                              <NumericInput
                                min={1}
                                max={10}
                                value={passesVal}
                                onChange={(v) => {
                                  updateLayer(layer.id, { passes: Math.max(1, Math.round(v)) });
                                }}
                                className="w-full h-7 rounded-md bg-panel border border-border px-2 font-mono text-[11px] text-text"
                              />
                              <span className="text-[9.5px] text-muted block">
                                {passesVal > 1 ? `${passesVal}× tekrar` : "Tek geçiş"}
                              </span>
                            </label>
                          </div>

                          {warnings.length > 0 && (
                            <div className="space-y-1 pt-1">
                              {warnings.map((w, wi) => (
                                <div
                                  key={wi}
                                  className={`flex items-start gap-1.5 px-2 py-1 rounded-md border text-[10px] font-medium leading-snug ${
                                    w.tone === "warn"
                                      ? "border-amber-500/50 bg-amber-500/10 text-amber-700"
                                      : "border-accent/40 bg-accent/10 text-accent"
                                  }`}
                                >
                                  {w.tone === "warn" ? (
                                    <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                  ) : (
                                    <Info className="w-3 h-3 shrink-0 mt-0.5" />
                                  )}
                                  <span>{w.text}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          };

          const renderFloatingLayersCard = () => (
            <DockablePanelCard
              key="send-layers-float"
              id="layers"
              title="Katmanlar"
              icon={<Layers className="w-3.5 h-3.5 text-accent" />}
              badge={`${enabledLayers.length}/${queueLayers.length} · ${totalActiveShapes} nesne`}
              cardClass="border-border bg-panel"
              floatWidthClass="w-[420px]"
              dockTooltip="Sütuna geri sabitle"
              collapsed={sendPanelCollapsed.layers}
              onToggleCollapse={() => toggleSendPanelCollapse("layers")}
              floating={sendPanelFloating.layers}
              onToggleFloat={() => toggleSendPanelFloat("layers")}
              position={sendPanelPos.layers}
              onMovePosition={(pos) => moveSendPanelPos("layers", pos)}
              zIndex={sendPanelZ.layers}
              onFocusFloat={() => focusSendPanel("layers")}
              headerRight={
                <button
                  type="button"
                  disabled={queueLayers.length === 0}
                  onClick={() => {
                    if (allLayersCollapsed) {
                      setSendCollapsedLayerIds(new Set());
                      setSendLayersCompact(false);
                    } else {
                      setSendCollapsedLayerIds(new Set(queueLayers.map((l) => l.id)));
                      setSendLayersCompact(true);
                    }
                  }}
                  title={allLayersCollapsed || sendLayersCompact ? "Tüm katmanları genişlet" : "Tüm katmanları daralt (Kompakt)"}
                  className="h-5 w-5 rounded border border-border bg-panel hover:border-accent flex items-center justify-center text-muted hover:text-text disabled:opacity-40"
                >
                  <ChevronsUpDown className="w-3 h-3" />
                </button>
              }
            >
              <div className="space-y-2.5 text-xs">
                <div className="-mx-3 -mt-3 mb-2">{renderLayersBulkBar()}</div>
                {renderLayersBody()}
              </div>
            </DockablePanelCard>
          );

          const hasDockedDeviceMiddle = !sendPanelFloating.device || !sendPanelFloating.media;
          const showDeviceColumn =
            !sendColHidden.device_send && (hasDockedDeviceMiddle || !sendPanelFloating.actions);
          const showLayersColumn = !sendColHidden.layers && !sendPanelFloating.layers;

          return (
            <div className="flex-1 flex min-h-0 overflow-hidden bg-bg divide-x divide-border">
              {sendColOrder.map((colId) => {
                const dropHighlight =
                  dragOverSendCol === colId ? "ring-2 ring-inset ring-accent/60" : "";

                if (colId === "device_send") {
                  if (!showDeviceColumn) return null;
                  return (
                    <div
                      key="col-device-send"
                      {...makeColDragProps("device_send")}
                      className={`w-[320px] xl:w-[340px] shrink-0 flex flex-col min-h-0 bg-panel/60 ${dropHighlight}`}
                    >
                      <div
                        {...makeHeaderDragProps("device_send")}
                        title="Sürükleyerek sütun sırasını değiştir"
                        className="h-9 px-2.5 border-b border-border bg-panel-alt flex items-center justify-between gap-1.5 shrink-0 cursor-grab active:cursor-grabbing select-none"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <GripVertical className="w-3.5 h-3.5 text-muted shrink-0" />
                          <Plug className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="text-[11px] font-bold text-text truncate">
                            Cihaz &amp; Gönderim
                          </span>
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          {renderColMoveButtons("device_send")}
                          <button
                            type="button"
                            onClick={() => setSendColHidden((prev) => ({ ...prev, device_send: true }))}
                            title="Sütunu gizle"
                            className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-text"
                          >
                            <EyeOff className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {hasDockedDeviceMiddle ? (
                        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5 text-xs">
                          {!sendPanelFloating.device && renderDeviceCard()}
                          {!sendPanelFloating.media && renderMediaCard()}
                        </div>
                      ) : (
                        <div className="flex-1 min-h-0" />
                      )}

                      {!sendPanelFloating.actions && (
                        <div className="shrink-0 border-t border-border bg-panel p-2.5 text-xs">
                          {renderActionsCard()}
                        </div>
                      )}
                    </div>
                  );
                }

                if (colId === "preview") {
                  return (
                    <div
                      key="col-preview"
                      {...makeColDragProps("preview")}
                      className={`flex-1 min-w-[320px] flex flex-col min-h-0 bg-bg ${dropHighlight}`}
                    >
                      <div
                        {...makeHeaderDragProps("preview")}
                        title="Sürükleyerek sütun sırasını değiştir"
                        className="h-9 px-3 border-b border-border bg-panel-alt flex items-center justify-between gap-2 shrink-0 cursor-grab active:cursor-grabbing select-none"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <GripVertical className="w-3.5 h-3.5 text-muted shrink-0" />
                          <span className="text-[11px] font-bold text-text truncate">
                            Dikey Önizleme
                          </span>
                          {silDryRun && (
                            <span className="px-2 py-0.5 rounded-full bg-accent/15 text-accent text-[10px] font-mono font-semibold whitespace-nowrap shrink-0">
                              {silDryRun.pathCount} yol · {silDryRun.totalCutLengthMm.toFixed(1)} mm
                            </span>
                          )}
                          {silDryRunRefreshing && (
                            <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-700 text-[10px] font-medium whitespace-nowrap shrink-0 animate-pulse">
                              Güncelleniyor…
                            </span>
                          )}
                          {silPreviewOnlyLayerId && (
                            <button
                              type="button"
                              onClick={() => setSilPreviewOnlyLayerId(null)}
                              title="Tüm aktif katmanları göster"
                              className="h-5 px-2 rounded-full border border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent text-[10px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
                            >
                              <span>
                                Tek Katman: {layers.find((l) => l.id === silPreviewOnlyLayerId)?.name ?? silPreviewOnlyLayerId}
                              </span>
                              <X className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <div className="flex rounded-md overflow-hidden border border-border bg-bg text-[10.5px]">
                            <button
                              type="button"
                              onClick={() => setSilViewMode("visual")}
                              className={`h-6 px-2 transition-colors ${
                                silViewMode === "visual"
                                  ? "bg-purple-600 text-white font-semibold"
                                  : "text-muted hover:text-text"
                              }`}
                            >
                              Görsel
                            </button>
                            <button
                              type="button"
                              onClick={() => setSilViewMode("commands")}
                              className={`h-6 px-2 border-l border-border transition-colors whitespace-nowrap ${
                                silViewMode === "commands"
                                  ? "bg-purple-600 text-white font-semibold"
                                  : "text-muted hover:text-text"
                              }`}
                            >
                              Operasyon &amp; GP-GL
                            </button>
                          </div>
                          {renderColMoveButtons("preview")}
                        </div>
                      </div>

                      <div className="flex-1 min-h-0 p-3 flex flex-col gap-2 overflow-hidden text-xs">
                        {cameoSyncedShapes && (
                          <div className="p-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 flex items-center justify-between gap-2 text-[11px] text-text shrink-0">
                            <span>Print &amp; Cut özel yerleşimi aktif ({cameoSyncedShapes.length} parça).</span>
                            <button
                              type="button"
                              onClick={() => {
                                const before = captureSnapshot();
                                const after = captureSnapshot({ cameoSyncedShapes: null });
                                recordHistory("Cameo yerleşim kilidini kaldır", before, after, false);
                                cameoSyncedSourceShapesRef.current = null;
                                setCameoSyncedShapes(null);
                                setSilPreviewOnlyLayerId(null);
                              }}
                              className="px-2 py-0.5 rounded border border-emerald-500/40 bg-panel text-[10px] text-text hover:border-emerald-400 shrink-0"
                            >
                              Orijinal Tuvale Dön
                            </button>
                          </div>
                        )}

                        {silDryRunError && (
                          <div className="p-2 rounded border border-rose-500/50 bg-rose-500/10 text-rose-700 text-[11px] font-medium shrink-0">
                            {silDryRunError}
                          </div>
                        )}

                        {!silDryRun ? (
                          <div className="flex-1 min-h-0 rounded-xl border border-dashed border-border bg-panel/40 flex items-center justify-center text-muted text-center p-6 leading-relaxed">
                            <div>
                              {silDryRunRefreshing ? (
                                <p className="font-medium text-text">Önizleme güncelleniyor…</p>
                              ) : queueLayers.length === 0 ? (
                                <p className="font-medium text-text">Tuvalde kesilebilir vektör şekil bulunamadı.</p>
                              ) : enabledLayers.length === 0 ? (
                                <p className="font-medium text-text">
                                  Tüm katmanlar kapalı. Önizleme için Katmanlar panelinden en az bir katmanı açın.
                                </p>
                              ) : (
                                <>
                                  <p className="font-medium text-text mb-1">Henüz doğrulama / önizleme yapılmadı</p>
                                  <p className="text-[11px]">
                                    &ldquo;Doğrula / Dry-Run&rdquo; butonuna tıklayarak katman planını,
                                    kesim yollarını ve GP-GL komutlarını görebilirsiniz.
                                    <br />
                                    Donanım olmadan &ldquo;Sanal CAMEO 5 Alpha (Simülatör)&rdquo; ile tüm akışı test edebilirsiniz.
                                  </p>
                                </>
                              )}
                            </div>
                          </div>
                        ) : (
                          <>
                            {silDryRun.warnings.length > 0 && (
                              <div className="shrink-0 max-h-24 overflow-y-auto space-y-1">
                                {silDryRun.warnings.map((w, i) => (
                                  <div key={i} className="p-2 rounded border border-amber-500/50 bg-amber-500/10 text-amber-700 text-[11px] font-medium">
                                    {w}
                                  </div>
                                ))}
                              </div>
                            )}
                            {silViewMode === "visual" ? (
                              <SilhouettePreviewCanvas
                                dryRun={silDryRun}
                                liveProgress={silLiveProgress}
                                expanded={silPreviewExpanded}
                                onToggleExpand={() => setSilPreviewExpanded((v) => !v)}
                                onCancelSend={() => {
                                  void tauriApi.cancelSilhouetteJob().catch(() => { });
                                }}
                              />
                            ) : (
                              <>
                                <div className="rounded border border-border bg-panel overflow-auto shrink-0 max-h-48">
                                  <table className="w-full text-[10px] font-mono">
                                    <thead className="bg-bg text-muted border-b border-border sticky top-0">
                                      <tr>
                                        <th className="text-left px-2 py-1">Katman</th>
                                        <th className="px-2 py-1">Yuva</th>
                                        <th className="px-2 py-1">Takım</th>
                                        <th className="px-2 py-1">Derinlik</th>
                                        <th className="px-2 py-1">F / S</th>
                                        <th className="px-2 py-1">Paso</th>
                                        <th className="text-right px-2 py-1">Yol</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border/40">
                                      {silDryRun.operations.map((op) => (
                                        <tr key={op.layerId}>
                                          <td className="px-2 py-1 text-text">{op.layerName}</td>
                                          <td className="text-center px-2 py-1">Tool {op.toolHolder}</td>
                                          <td className="text-center px-2 py-1">{op.toolKind}</td>
                                          <td className="text-center px-2 py-1">{op.autobladeDepth >= 0 ? op.autobladeDepth : "Man"}</td>
                                          <td className="text-center px-2 py-1">{op.force} / {op.speed}</td>
                                          <td className="text-center px-2 py-1">{op.passes}×</td>
                                          <td className="text-right px-2 py-1">{op.pathCount}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                                <pre className="flex-1 min-h-0 overflow-auto p-2 rounded border border-border bg-[#0d1015] text-slate-200 text-[10px] font-mono leading-relaxed">
                                  {silDryRun.previewCommands.join("\n")}
                                  {silDryRun.commandCount > silDryRun.previewCommands.length
                                    ? `\n… (+${silDryRun.commandCount - silDryRun.previewCommands.length} komut daha)`
                                    : ""}
                                </pre>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                }

                if (!showLayersColumn) return null;
                return (
                  <div
                    key="col-layers"
                    {...makeColDragProps("layers")}
                    className={`w-[370px] xl:w-[410px] shrink-0 flex flex-col min-h-0 bg-panel/60 text-xs ${dropHighlight}`}
                  >
                    <div
                      {...makeHeaderDragProps("layers")}
                      title="Sürükleyerek sütun sırasını değiştir"
                      className="h-9 px-2.5 border-b border-border bg-panel-alt flex items-center justify-between gap-1.5 shrink-0 cursor-grab active:cursor-grabbing select-none"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <GripVertical className="w-3.5 h-3.5 text-muted shrink-0" />
                        <Layers className="w-3.5 h-3.5 text-accent shrink-0" />
                        <span className="text-[11px] font-bold text-text truncate">
                          Katmanlar
                        </span>
                        <span className="px-1.5 py-0.5 rounded-full bg-accent/15 text-accent text-[10px] font-mono font-semibold shrink-0 whitespace-nowrap">
                          {enabledLayers.length}/{queueLayers.length} · {totalActiveShapes} nesne
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={queueLayers.length === 0}
                          onClick={() => {
                            if (allLayersCollapsed) {
                              setSendCollapsedLayerIds(new Set());
                              setSendLayersCompact(false);
                            } else {
                              setSendCollapsedLayerIds(new Set(queueLayers.map((l) => l.id)));
                              setSendLayersCompact(true);
                            }
                          }}
                          title={allLayersCollapsed || sendLayersCompact ? "Tüm katmanları genişlet" : "Tüm katmanları daralt (Kompakt)"}
                          className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-text disabled:opacity-35"
                        >
                          <ChevronsUpDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleSendPanelFloat("layers")}
                          title="Katman panelini yüzen pencere olarak ayır"
                          className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-accent"
                        >
                          <PictureInPicture2 className="w-3 h-3" />
                        </button>
                        {renderColMoveButtons("layers")}
                        <button
                          type="button"
                          onClick={() => setSendColHidden((prev) => ({ ...prev, layers: true }))}
                          title="Sütunu gizle"
                          className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel flex items-center justify-center text-muted hover:text-text"
                        >
                          <EyeOff className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {renderLayersBulkBar()}

                    <div className="flex-1 min-h-0 overflow-y-auto p-2.5">
                      {renderLayersBody()}
                    </div>
                  </div>
                );
              })}

              {sendPanelFloating.device && renderDeviceCard()}
              {sendPanelFloating.media && renderMediaCard()}
              {sendPanelFloating.actions && renderActionsCard()}
              {sendPanelFloating.layers && renderFloatingLayersCard()}
            </div>
          );
        })()}
      </div>
    </div>
  );
}
