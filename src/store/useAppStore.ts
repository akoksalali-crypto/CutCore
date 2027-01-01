import { create } from "zustand";
import { DEFAULT_LABEL_GRID_SETTINGS } from "../utils/labelGrid";
import {
  DEFAULT_THEME_SETTINGS,
  applyThemeToDocument,
  loadThemeSettings,
  saveThemeSettings,
} from "../theme/themes";
import {
  DEFAULT_MACHINE_SETTINGS,
  loadDeviceProfiles,
  loadMachineSettings,
  loadMacros,
  loadSavedPositions,
  sanitizeMachineSettings,
  saveDeviceProfiles,
  saveMachineSettings,
  saveMacros,
  saveSavedPositions,
} from "../utils/machineSettings";
import {
  reverseSubpath,
  setStartNodeOnSubpath,
} from "../utils/bezierNodes";
import { tauriApi } from "../services/tauriApi";
import {
  getIncompatibleModalPatch,
  resolveModeCapabilities,
} from "../config/modeCapabilities";
import { computeToggledLaserOriginalShapes } from "../utils/imageCrop";
import {
  buildVectorShapeFromPolylines,
  filletPolyline,
  filletSingleVertex,
  getSelectionBounds,
  getShapeBounds,
  insertPointAndSetStart,
  mirrorShape,
  remapShapeBounds,
  resolveRectRadii,
  rotateShapeAround,
  shapeToWorldPolylines,
  stitchTwoOpenPaths,
  translateShape,
} from "../utils/cadGeometry";
import {
  DEFAULT_APP_SETTINGS,
  applyAppSettingsToDocument,
  loadAppSettings,
  saveAppSettings,
} from "../utils/appSettings";
import {
  DEFAULT_WORKSPACE_LAYOUT,
  loadWorkspaceLayout,
  saveWorkspaceLayout,
} from "../utils/layoutSettings";
import {
  DEFAULT_MATERIAL_PRESETS,
  loadMaterialLibrary,
  saveMaterialLibrary,
} from "../utils/materialLibrary";
import {
  loadWorkspaceMaterial,
  sanitizeWorkspaceMaterial,
  saveWorkspaceMaterial,
  type WorkspaceMaterial,
} from "../utils/workspaceMaterial";
import {
  findCuttingMatPreset,
  loadCuttingMatPrefs,
  saveCuttingMatPrefs,
} from "../utils/cuttingMatVisual";
import {
  DEFAULT_REGISTRATION_MARK_SETTINGS,
  loadRegistrationMarkSettings,
  sanitizeRegistrationMarkSettings,
  saveRegistrationMarkSettings,
  type RegistrationMarkSettings,
} from "../utils/registrationMarks";
import {
  groupPolylinesIntoGlyphComponents,
  rebuildAttachedTextShape,
} from "../utils/textOnPath";
import type {
  AlignKind,
  AppSettings,
  ArcDrawMode,
  BoundsMm,
  CanvasShape,
  ConnectionType,
  ConsoleEntry,
  DeviceProfile,
  GcodeMacro,
  GrblSettings,
  GrblStatus,
  JobPreviewPayload,
  JobSummary,
  LastInterruptedJob,
  LayerConfig,
  MachineSettings,
  MaterialPreset,
  PcbPackageSummary,
  PortInfo,
  PrintCutSettings,
  RecentProjectEntry,
  RectShape,
  RefOrigin9,
  RotarySettings,
  CrosshairRuler,
  LabelGridSettings,
  RulerGuide,
  SavedPosition,
  SnapSettings,
  StreamProgress,
  ThemeSettings,
  ToastMessage,
  ToolMode,
  ToolbarId,
  ToolbarLayoutItem,
  VectorShape,
  VectorSubpath,
  WorkspaceLayout,
} from "../types";
import { roundMm } from "../utils/coords";

const MAX_CONSOLE_ENTRIES = 500;
const MAX_HISTORY = 80;
const LAYER_PALETTE = [
  "#10B981",
  "#F59E0B",
  "#8B5CF6",
  "#EC4899",
  "#06B6D4",
  "#84CC16",
  "#F97316",
  "#6366F1",
];

let nextLogId = 1;
let nextToastId = 1;
let nextShapeNum = 1;
let nextLayerNum = 1;
let nextGroupNum = 1;

const defaultStatus: GrblStatus = {
  state: "Disconnected",
  substate: null,
  mpos: { x: 0, y: 0, z: 0 },
  wpos: { x: 0, y: 0, z: 0 },
  wco: { x: 0, y: 0, z: 0 },
  feed: 0,
  spindle: 0,
  connected: false,
  simulated: false,
};

const defaultProgress: StreamProgress = {
  active: false,
  paused: false,
  sent_lines: 0,
  acked_lines: 0,
  total_lines: 0,
  percent: 0,
  last_error: null,
};

export const defaultLayers: LayerConfig[] = [
  {
    id: "layer-engrave",
    name: "Kazıma (Siyah)",
    color: "#E5E7EB",
    swatchColor: "#111827",
    mode: "line",
    speedMmMin: 2400,
    powerPercent: 45,
    passes: 1,
    visible: true,
    output: true,
  },
  {
    id: "layer-cut",
    name: "Kesim (Kırmızı)",
    color: "#EF4444",
    swatchColor: "#EF4444",
    mode: "line",
    speedMmMin: 400,
    powerPercent: 90,
    passes: 1,
    visible: true,
    output: true,
  },
  {
    id: "layer-draw",
    name: "Çizim (Mavi)",
    color: "#3B82F6",
    swatchColor: "#3B82F6",
    mode: "line",
    speedMmMin: 3000,
    powerPercent: 20,
    passes: 1,
    visible: true,
    output: true,
  },
  {
    id: "layer-tool-1",
    name: "T1 Kılavuz (Turuncu)",
    color: "#F97316",
    swatchColor: "#F97316",
    mode: "line",
    speedMmMin: 1000,
    powerPercent: 0,
    passes: 1,
    visible: true,
    output: false,
    isToolLayer: true,
  },
  {
    id: "layer-tool-2",
    name: "T2 Kılavuz (Açık Mavi)",
    color: "#38BDF8",
    swatchColor: "#38BDF8",
    mode: "line",
    speedMmMin: 1000,
    powerPercent: 0,
    passes: 1,
    visible: true,
    output: false,
    isToolLayer: true,
  },
];

export const DEFAULT_LAYERS_KEY = "cutcore-default-layers-v1";

function cloneLayers(list: LayerConfig[]): LayerConfig[] {
  return list.map((l) => ({
    ...l,
    ...(l.subLayers ? { subLayers: l.subLayers.map((sl) => ({ ...sl })) } : {}),
  }));
}

export function hasSavedDefaultLayers(): boolean {
  try {
    return typeof window !== "undefined" && Boolean(window.localStorage.getItem(DEFAULT_LAYERS_KEY));
  } catch {
    return false;
  }
}

export function loadUserDefaultLayers(): LayerConfig[] {
  try {
    if (typeof window === "undefined") return cloneLayers(defaultLayers);
    const raw = window.localStorage.getItem(DEFAULT_LAYERS_KEY);
    if (!raw) return cloneLayers(defaultLayers);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return cloneLayers(defaultLayers);
    const valid = parsed.filter(
      (item): item is LayerConfig =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as LayerConfig).id === "string" &&
        typeof (item as LayerConfig).name === "string" &&
        typeof (item as LayerConfig).color === "string",
    );
    const hasProduction = valid.some((l) => !l.isToolLayer);
    if (!hasProduction) return cloneLayers(defaultLayers);
    const next = cloneLayers(valid);
    for (const toolLayer of defaultLayers.filter((l) => l.isToolLayer)) {
      if (!next.some((l) => l.id === toolLayer.id)) {
        next.push({ ...toolLayer });
      }
    }
    return next;
  } catch {
    return cloneLayers(defaultLayers);
  }
}

interface HistorySnapshot {
  shapes: CanvasShape[];
  layers: LayerConfig[];
  selectedShapeIds: string[];
}

function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export function createShapeId(prefix: string): string {
  const id = `${prefix}-${nextShapeNum}`;
  nextShapeNum += 1;
  return id;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function colorDistSq(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

export function matchOrCreateLayer(
  layers: LayerConfig[],
  colorHex: string | null,
  layerName: string,
  addLayer: (layer: LayerConfig) => void,
): string {
  const lowerName = layerName.trim().toLowerCase();
  if (lowerName && lowerName !== "0" && lowerName !== "svg") {
    const byName = layers.find((l) => l.name.toLowerCase().includes(lowerName));
    if (byName) return byName.id;
  }

  if (colorHex) {
    const rgb = hexToRgb(colorHex);
    if (rgb) {
      let bestId: string | null = null;
      let bestDist = Infinity;
      for (const l of layers) {
        const lRgb = hexToRgb(l.swatchColor) ?? hexToRgb(l.color);
        if (!lRgb) continue;
        const d = colorDistSq(rgb, lRgb);
        if (d < bestDist) {
          bestDist = d;
          bestId = l.id;
        }
      }
      if (bestId && bestDist <= 9000) {
        return bestId;
      }

      const newId = `layer-imp-${nextLayerNum++}`;
      const cleanName =
        lowerName && lowerName !== "0" && lowerName !== "svg"
          ? layerName.trim()
          : `İçe Aktar (${colorHex.toUpperCase()})`;
      const newLayer: LayerConfig = {
        id: newId,
        name: cleanName,
        color: colorHex.toUpperCase(),
        swatchColor: colorHex.toUpperCase(),
        mode: "line",
        speedMmMin: 1200,
        powerPercent: 60,
        passes: 1,
        visible: true,
        output: true,
      };
      addLayer(newLayer);
      return newId;
    }
  }

  return layers[0]?.id ?? "layer-engrave";
}

function expandWithGroups(shapes: CanvasShape[], ids: string[]): string[] {
  const selectedGroups = new Set<string>();
  const idSet = new Set(ids);
  for (const s of shapes) {
    if (idSet.has(s.id) && s.groupId) {
      selectedGroups.add(s.groupId);
    }
  }
  if (selectedGroups.size === 0) return Array.from(idSet);
  const out = new Set(idSet);
  for (const s of shapes) {
    if (s.groupId && selectedGroups.has(s.groupId)) {
      out.add(s.id);
    }
  }
  return Array.from(out);
}

function pushHistory(state: AppState): { historyPast: HistorySnapshot[]; historyFuture: HistorySnapshot[] } {
  const snap: HistorySnapshot = {
    shapes: state.shapes,
    layers: state.layers,
    selectedShapeIds: state.selectedShapeIds,
  };
  const next = [...state.historyPast, snap];
  return {
    historyPast: next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next,
    historyFuture: [],
  };
}

const initialTheme = loadThemeSettings();
if (typeof window !== "undefined") {
  applyThemeToDocument(initialTheme);
}

const initialMachineSettings = loadMachineSettings();
const initialDeviceState = loadDeviceProfiles(initialMachineSettings);
const activeInitialDevice =
  initialDeviceState.devices.find((d) => d.id === initialDeviceState.activeId) ??
  initialDeviceState.devices[0];
const initialEffectiveMachineSettings = activeInitialDevice?.settings ?? initialMachineSettings;
const initialSavedPositions = loadSavedPositions();
const initialMacros = loadMacros();
const initialWorkspaceLayout = loadWorkspaceLayout();
const initialAppSettings = loadAppSettings();
if (typeof window !== "undefined") {
  applyAppSettingsToDocument(initialAppSettings);
}
const initialMaterials = loadMaterialLibrary();

interface AppState {
  // Bağlantı & Makine
  connectionType: ConnectionType;
  tcpHost: string;
  tcpPort: number;
  recentProjects: RecentProjectEntry[];
  ports: PortInfo[];
  selectedPort: string;
  baudRate: number;
  simulated: boolean;
  connecting: boolean;
  status: GrblStatus;
  settings: GrblSettings;
  workWidthMm: number;
  workHeightMm: number;
  machineSettings: MachineSettings;
  machineSettingsModalOpen: boolean;
  devices: DeviceProfile[];
  activeDeviceId: string;
  savedPositions: SavedPosition[];
  macros: GcodeMacro[];
  laserFireActive: boolean;
  laserFirePercent: number;
  streamProgress: StreamProgress;
  jobSummary: JobSummary | null;
  jobPreview: JobPreviewPayload | null;
  previewModalOpen: boolean;

  // Tema
  theme: ThemeSettings;
  themeModalOpen: boolean;

  // Program Ayarları
  appSettings: AppSettings;
  appSettingsModalOpen: boolean;

  // Ekosistem Modalları (Faz 5)
  adjustImageModalOpen: boolean;
  cropImageShapeId: string | null;
  eraseColorShapeId: string | null;
  artLibraryModalOpen: boolean;
  cameraModalOpen: boolean;
  cameraOverlayDataUrl: string | null;
  camBamToolsModalOpen: boolean;
  workshopHubModalOpen: boolean;
  jobWizardModalOpen: boolean;
  activeWorkspaceTab: "design" | "printcut" | "craft" | "send";
  setActiveWorkspaceTab: (tab: "design" | "printcut" | "craft" | "send") => void;
  vinylProductionModalOpen: boolean;
  firmwareModalOpen: boolean;
  drawbotArtModalOpen: boolean;
  lastInterruptedJob: LastInterruptedJob | null;

  // PCB / Gerber İçe Aktarma Sihirbazı
  pcbPackage: PcbPackageSummary | null;
  pcbSourcePaths: string[];
  pcbModalOpen: boolean;

  // Faz 4B Vektör Modalları
  booleanModalOpen: boolean;
  offsetModalOpen: boolean;
  arrayWarpModalOpen: boolean;
  previewOverlayPaths: VectorSubpath[];
  setPreviewOverlayPaths: (paths: VectorSubpath[]) => void;

  // Faz 4C Metin & Trace Modalları
  textModalOpen: boolean;
  editingTextShapeId: string | null;
  traceModalOpen: boolean;

  // Faz 4D Lazer Araçları (Rotary / Print & Cut / Test Üreteçleri)
  laserToolsModalOpen: boolean;
  rotary: RotarySettings;
  printCut: PrintCutSettings;

  // Jog
  jogStepMm: number;
  jogFeedMmMin: number;
  frameLowPower: boolean;
  frameFirePercent: number;

  // CAD Araç Ayarları
  activeTool: ToolMode;
  activeLayerId: string;
  polygonSides: number;
  polygonStar: boolean;
  polygonInnerRatio: number;
  radiusToolMm: number;
  arcMode: ArcDrawMode;
  arcFixedRadiusMm: number | null;
  joinToleranceMm: number;
  refOrigin: RefOrigin9;
  guides: RulerGuide[];
  crosshairRulers: CrosshairRuler[];
  labelGrid: LabelGridSettings;
  showRulers: boolean;
  showGuides: boolean;
  guidesLocked: boolean;
  workspaceLayout: WorkspaceLayout;
  snap: SnapSettings;

  // Katmanlar, Şekiller & Çoklu Seçim
  layers: LayerConfig[];
  hasCustomDefaultLayers: boolean;
  cutSelectedOnly: boolean;
  cutSettingsLayerId: string | null;
  materialLibraryModalOpen: boolean;
  materials: MaterialPreset[];
  workspaceMaterial: WorkspaceMaterial;
  cuttingMatId: string;
  showCuttingMat: boolean;
  registrationMarks: RegistrationMarkSettings;
  materialPreviewMode: boolean;
  materialPreviewFlipH: boolean;
  patternPanMode: boolean;
  shapes: CanvasShape[];
  selectedShapeId: string | null;
  selectedShapeIds: string[];
  clipboardShapes: CanvasShape[];
  historyPast: HistorySnapshot[];
  historyFuture: HistorySnapshot[];

  // Konsol & Bildirimler
  consoleLogs: ConsoleEntry[];
  toasts: ToastMessage[];

  // Actions
  setConnectionType: (t: ConnectionType) => void;
  setTcpHost: (host: string) => void;
  setTcpPort: (port: number) => void;
  addRecentProject: (entry: RecentProjectEntry) => void;
  clearRecentProjects: () => void;
  setPorts: (ports: PortInfo[]) => void;
  setSelectedPort: (port: string) => void;
  setBaudRate: (baud: number) => void;
  setSimulated: (sim: boolean) => void;
  setConnecting: (val: boolean) => void;
  setStatus: (status: GrblStatus) => void;
  setSettings: (settings: GrblSettings) => void;
  setSMax: (sMax: number) => void;
  setMachineSettings: (patch: Partial<MachineSettings>) => void;
  resetMachineSettings: () => void;
  setMachineSettingsModalOpen: (open: boolean) => void;
  selectDevice: (id: string) => void;
  addDevice: (name: string, initialSettings?: Partial<MachineSettings>) => void;
  importDeviceProfiles: (profiles: Array<{ name: string; settings: MachineSettings }>) => void;
  duplicateDevice: (id: string) => void;
  renameDevice: (id: string, name: string) => void;
  deleteDevice: (id: string) => void;
  addSavedPosition: (name: string, x: number, y: number) => void;
  deleteSavedPosition: (id: string) => void;
  saveMacro: (macro: GcodeMacro) => void;
  deleteMacro: (id: string) => void;
  setLaserFireActive: (active: boolean) => void;
  setLaserFirePercent: (pct: number) => void;
  setStreamProgress: (p: StreamProgress) => void;
  setJobSummary: (summary: JobSummary | null) => void;
  setJobPreview: (preview: JobPreviewPayload | null) => void;
  setPreviewModalOpen: (open: boolean) => void;

  setTheme: (patch: Partial<ThemeSettings>) => void;
  resetTheme: () => void;
  setThemeModalOpen: (open: boolean) => void;

  setAppSettings: (patch: Partial<AppSettings>) => void;
  resetAppSettings: () => void;
  setAppSettingsModalOpen: (open: boolean) => void;
  setAdjustImageModalOpen: (open: boolean) => void;
  setCropImageShapeId: (shapeId: string | null) => void;
  setEraseColorShapeId: (shapeId: string | null) => void;
  setArtLibraryModalOpen: (open: boolean) => void;
  setCameraModalOpen: (open: boolean) => void;
  setCameraOverlayDataUrl: (url: string | null) => void;
  setCamBamToolsModalOpen: (open: boolean) => void;
  setWorkshopHubModalOpen: (open: boolean) => void;
  setJobWizardModalOpen: (open: boolean) => void;
  setVinylProductionModalOpen: (open: boolean) => void;
  setFirmwareModalOpen: (open: boolean) => void;
  setDrawbotArtModalOpen: (open: boolean) => void;
  applyJobWizardResult: (payload: {
    layers: LayerConfig[];
    shapes: CanvasShape[];
    selectedShapeIds: string[];
    activeLayerId: string;
    machineModePatch?: MachineSettings["machineMode"];
    optimizationPatch?: Partial<MachineSettings["optimization"]>;
  }) => void;
  setLastInterruptedJob: (job: LastInterruptedJob | null) => void;

  openPcbWizard: (pkg: PcbPackageSummary, sourcePaths: string[]) => void;
  closePcbWizard: () => void;

  setBooleanModalOpen: (open: boolean) => void;
  setOffsetModalOpen: (open: boolean) => void;
  setArrayWarpModalOpen: (open: boolean) => void;
  setTextModalOpen: (open: boolean) => void;
  openTextEditorForShape: (shapeId: string | null) => void;
  setTraceModalOpen: (open: boolean) => void;
  setLaserToolsModalOpen: (open: boolean) => void;
  setRotary: (patch: Partial<RotarySettings>) => void;
  setPrintCut: (patch: Partial<PrintCutSettings>) => void;
  reverseSelectedDirection: () => void;
  setVectorStartNode: (shapeId: string, pathIdx: number, ptIdx: number) => void;
  filletCornerOnShape: (
    shapeId: string,
    target:
      | { kind: "rect_corner"; cornerIdx: 0 | 1 | 2 | 3 }
      | { kind: "vector_vertex"; pathIdx: number; ptIdx: number },
    radiusMm: number,
  ) => void;
  setShapeStartPoint: (
    shapeId: string,
    pathIdx: number,
    target:
      | { kind: "vertex"; ptIdx: number }
      | { kind: "edge_mid"; segIdx: number; point: [number, number] },
  ) => void;
  reverseShapePathDirection: (shapeId: string, pathIdx?: number) => void;
  appendGeneratedPattern: (layers: Array<Omit<LayerConfig, "swatchColor">>, shapes: CanvasShape[]) => void;

  setJogStepMm: (step: number) => void;
  setJogFeedMmMin: (feed: number) => void;
  setFrameLowPower: (enabled: boolean) => void;
  setFrameFirePercent: (pct: number) => void;

  setActiveTool: (tool: ToolMode) => void;
  setActiveLayerId: (id: string) => void;
  setPolygonSides: (sides: number) => void;
  setPolygonStar: (star: boolean) => void;
  setPolygonInnerRatio: (ratio: number) => void;
  setRadiusToolMm: (mm: number) => void;
  setArcMode: (mode: ArcDrawMode) => void;
  setArcFixedRadiusMm: (r: number | null) => void;
  setRefOrigin: (o: RefOrigin9) => void;
  addGuide: (axis: "x" | "y", posMm: number) => void;
  addGuides: (items: Array<{ axis: "x" | "y"; posMm: number }>) => void;
  addCrosshairRuler: (xMm: number, yMm: number) => void;
  updateCrosshairRuler: (id: string, xMm: number, yMm: number) => void;
  removeCrosshairRuler: (id: string) => void;
  clearCrosshairRulers: () => void;
  setLabelGrid: (patch: Partial<LabelGridSettings>) => void;
  toggleLabelGridCell: (cellKey: string) => void;
  clearDisabledLabelGridCells: () => void;
  updateGuide: (id: string, posMm: number) => void;
  removeGuide: (id: string) => void;
  clearGuides: () => void;
  setShowRulers: (v: boolean) => void;
  setShowGuides: (v: boolean) => void;
  setGuidesLocked: (v: boolean) => void;
  toggleManualTabOnShape: (shapeId: string, pt: [number, number], tolMm: number) => void;
  moveManualTabOnShape: (shapeId: string, tabIdx: number, pt: [number, number]) => void;
  setJoinToleranceMm: (mm: number) => void;
  mergeVectorWithOtherOpenShape: (
    vecId: string,
    pathIdx: number,
    endSide: "start" | "end",
    targetShapeId: string,
    targetPathIdx: number,
    targetEnd: "start" | "end",
  ) => void;
  updateToolbarLayout: (id: ToolbarId, patch: Partial<ToolbarLayoutItem>) => void;
  resetWorkspaceLayout: () => void;
  setSnap: (patch: Partial<SnapSettings>) => void;

  // Katman İşlemleri
  addLayer: (layer: LayerConfig) => void;
  createCustomLayer: (name?: string, color?: string) => string;
  updateLayer: (id: string, patch: Partial<LayerConfig>) => void;
  reorderLayer: (layerId: string, dir: "up" | "down") => void;
  duplicateLayer: (layerId: string) => string | null;
  deleteLayer: (layerId: string) => void;
  mergeLayers: (sourceId: string, targetId: string) => void;
  splitLayer: (layerId: string, mode: "by_shape" | "open_vs_closed") => void;
  pruneEmptyLayers: () => void;
  saveLayersAsDefault: () => void;
  resetDefaultLayers: () => void;
  setCutSelectedOnly: (v: boolean) => void;
  openCutSettings: (layerId: string | null) => void;
  setMaterialLibraryModalOpen: (open: boolean) => void;
  setWorkspaceMaterial: (patch: Partial<WorkspaceMaterial>) => void;
  setCuttingMatId: (id: string) => void;
  setShowCuttingMat: (show: boolean) => void;
  setRegistrationMarks: (patch: Partial<RegistrationMarkSettings>) => void;
  resetRegistrationMarks: () => void;
  setMaterialPreviewMode: (on: boolean) => void;
  setMaterialPreviewFlipH: (flip: boolean) => void;
  setPatternPanMode: (active: boolean) => void;
  applyMaterialToLayer: (materialId: string, layerId: string) => void;
  addMaterialPreset: (preset: Omit<MaterialPreset, "id">) => void;
  deleteMaterialPreset: (id: string) => void;
  importMaterialPresets: (presets: MaterialPreset[]) => void;
  resetMaterialPresets: () => void;

  // Şekil & Geçmiş İşlemleri
  addShape: (shape: CanvasShape) => void;
  addShapes: (shapes: CanvasShape[], selectAll?: boolean) => void;
  commitAtomicCanvasState: (
    shapes: CanvasShape[],
    layers: LayerConfig[],
    selectedShapeIds?: string[],
  ) => void;
  updateShape: (id: string, patch: Partial<CanvasShape>, invalidateJob?: boolean) => void;
  updateShapeSilent: (id: string, patch: Partial<CanvasShape>) => void;
  toggleLaserOriginalImageView: () => {
    nextActive: boolean;
    affectedCount: number;
    scope: "selected" | "all";
  };
  translateSelected: (dx: number, dy: number) => void;
  duplicateAndTranslateSelected: (dx: number, dy: number) => void;
  resizeSelectedToBounds: (oldBounds: BoundsMm, newBounds: BoundsMm) => void;
  deleteSelectedShape: () => void;
  selectShape: (id: string | null, additive?: boolean) => void;
  selectShapes: (ids: string[]) => void;
  selectAllShapes: () => void;
  clearShapes: () => void;
  resetWorkspace: () => void;
  replaceShapesWithImport: (newShapes: CanvasShape[], extraLayers?: LayerConfig[]) => void;
  moveSelectedToLayer: (layerId: string) => void;

  undo: () => void;
  redo: () => void;
  cutSelected: () => void;
  copySelected: () => void;
  pasteClipboard: () => void;
  pasteClipboardInPlace: () => void;
  duplicateSelected: () => void;
  groupSelected: () => void;
  ungroupSelected: () => void;
  toggleLockSelected: () => void;
  reorderSelectedShapes: (dir: "front" | "forward" | "backward" | "back") => void;
  alignSelected: (kind: AlignKind) => void;
  distributeSelected: (axis: "h" | "v") => void;
  mirrorSelected: (axis: "h" | "v") => void;
  rotateSelected: (degCCW: number) => void;
  filletSelected: (radiusMm: number) => void;
  breakApartSelectedVector: () => void;
  ungroupTextIntoLetters: (shapeId?: string) => void;
  combineSelectedVectors: () => void;
  replaceSelectedWithVector: (
    polylines: VectorSubpath[],
    keepOriginal?: boolean,
    targetLayerId?: string,
  ) => void;
  replaceSelectedWithShapes: (newShapes: CanvasShape[], selectAll?: boolean) => void;
  convertSelectedToVector: () => void;
  updateVectorPaths: (shapeId: string, paths: VectorSubpath[]) => void;
  loadProjectState: (
    shapes: CanvasShape[],
    layers: LayerConfig[],
    workWidthMm: number,
    workHeightMm: number,
    workspaceMaterial?: WorkspaceMaterial,
    cuttingMatId?: string,
    registrationMarks?: RegistrationMarkSettings,
  ) => void;

  addConsoleLog: (direction: ConsoleEntry["direction"], message: string) => void;
  clearConsoleLogs: () => void;
  pushToast: (kind: ToastMessage["kind"], text: string) => void;
  dismissToast: (id: number) => void;
}

const initialCuttingMatPrefs = loadCuttingMatPrefs();

function resyncTextsAttachedTo(shapes: CanvasShape[], changedIds: Set<string>): CanvasShape[] {
  if (changedIds.size === 0) return shapes;
  let anyChanged = false;
  const next = shapes.map((sh) => {
    if (
      sh.type === "vector" &&
      sh.textMeta?.attachedPathShapeId &&
      changedIds.has(sh.textMeta.attachedPathShapeId) &&
      !changedIds.has(sh.id) &&
      !sh.locked
    ) {
      const patch = rebuildAttachedTextShape(sh, shapes);
      if (patch) {
        anyChanged = true;
        return { ...sh, ...patch } as VectorShape;
      }
    }
    return sh;
  });
  return anyChanged ? next : shapes;
}

export const useAppStore = create<AppState>((set, get) => ({
  connectionType: "serial",
  tcpHost: "192.168.4.1",
  tcpPort: 23,
  recentProjects: (() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("cutcore-recent-projects-v1") : null;
      return raw ? (JSON.parse(raw) as RecentProjectEntry[]).slice(0, 10) : [];
    } catch {
      return [];
    }
  })(),
  ports: [],
  selectedPort: "",
  baudRate: 115200,
  simulated: true,
  connecting: false,
  status: defaultStatus,
  settings: { s_max: 1000, laser_mode: null },
  workWidthMm: initialEffectiveMachineSettings.workWidthMm,
  workHeightMm: initialEffectiveMachineSettings.workHeightMm,
  machineSettings: initialEffectiveMachineSettings,
  machineSettingsModalOpen: false,
  devices: initialDeviceState.devices,
  activeDeviceId: initialDeviceState.activeId,
  savedPositions: initialSavedPositions,
  macros: initialMacros,
  laserFireActive: false,
  laserFirePercent: 0.5,
  streamProgress: defaultProgress,
  jobSummary: null,
  jobPreview: null,
  previewModalOpen: false,

  theme: initialTheme,
  themeModalOpen: false,

  appSettings: initialAppSettings,
  appSettingsModalOpen: false,
  adjustImageModalOpen: false,
  cropImageShapeId: null,
  eraseColorShapeId: null,
  artLibraryModalOpen: false,
  cameraModalOpen: false,
  cameraOverlayDataUrl: null,
  camBamToolsModalOpen: false,
  workshopHubModalOpen: false,
  jobWizardModalOpen: false,
  activeWorkspaceTab: "design",
  vinylProductionModalOpen: false,
  firmwareModalOpen: false,
  drawbotArtModalOpen: false,
  lastInterruptedJob: (() => {
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("lightcore-last-job-line-v1") : null;
      return raw ? (JSON.parse(raw) as LastInterruptedJob) : null;
    } catch {
      return null;
    }
  })(),

  pcbPackage: null,
  pcbSourcePaths: [],
  pcbModalOpen: false,

  booleanModalOpen: false,
  offsetModalOpen: false,
  arrayWarpModalOpen: false,
  previewOverlayPaths: [],
  setPreviewOverlayPaths: (previewOverlayPaths) => set({ previewOverlayPaths }),

  textModalOpen: false,
  editingTextShapeId: null,
  traceModalOpen: false,

  laserToolsModalOpen: false,
  rotary: { enabled: false, diameterMm: 70, mmPerRotation: 360 },
  printCut: {
    enabled: false,
    designP1: [0, 0],
    designP2: [100, 0],
    machineP1: [0, 0],
    machineP2: [100, 0],
    scale: false,
  },

  jogStepMm: 10,
  jogFeedMmMin: 1500,
  frameLowPower: false,
  frameFirePercent: 1,

  activeTool: "select",
  activeLayerId: "layer-cut",
  polygonSides: 6,
  polygonStar: false,
  polygonInnerRatio: 0.45,
  radiusToolMm: 3,
  arcMode: "3pt",
  arcFixedRadiusMm: null,
  joinToleranceMm: 0.5,
  refOrigin: "bl",
  guides: [],
  crosshairRulers: [],
  labelGrid: { ...DEFAULT_LABEL_GRID_SETTINGS },
  showRulers: true,
  showGuides: true,
  guidesLocked: false,
  workspaceLayout: initialWorkspaceLayout,
  snap: { enabled: true, grid: true, objects: true, gridMm: 5 },

  layers: loadUserDefaultLayers(),
  hasCustomDefaultLayers: hasSavedDefaultLayers(),
  cutSelectedOnly: false,
  cutSettingsLayerId: null,
  materialLibraryModalOpen: false,
  materials: initialMaterials,
  workspaceMaterial: loadWorkspaceMaterial(),
  cuttingMatId: initialCuttingMatPrefs.cuttingMatId,
  showCuttingMat: initialCuttingMatPrefs.showCuttingMat,
  registrationMarks: loadRegistrationMarkSettings(),
  materialPreviewMode: false,
  materialPreviewFlipH: false,
  patternPanMode: false,
  shapes: [],
  selectedShapeId: null,
  selectedShapeIds: [],
  clipboardShapes: [],
  historyPast: [],
  historyFuture: [],

  consoleLogs: [],
  toasts: [],

  setPorts: (ports) =>
    set((s) => ({
      ports,
      selectedPort:
        s.selectedPort && ports.some((p) => p.name === s.selectedPort)
          ? s.selectedPort
          : (ports[0]?.name ?? ""),
    })),
  setSelectedPort: (selectedPort) => set({ selectedPort }),
  setBaudRate: (baudRate) => set({ baudRate }),
  setConnectionType: (connectionType) => set({ connectionType }),
  setTcpHost: (tcpHost) => set({ tcpHost }),
  setTcpPort: (tcpPort) => set({ tcpPort: Math.max(1, Math.min(65535, Math.round(tcpPort) || 23)) }),
  addRecentProject: (entry) =>
    set((s) => {
      const next = [entry, ...s.recentProjects.filter((r) => r.path !== entry.path)].slice(0, 10);
      try {
        window.localStorage.setItem("cutcore-recent-projects-v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      return { recentProjects: next };
    }),
  clearRecentProjects: () => {
    try {
      window.localStorage.removeItem("cutcore-recent-projects-v1");
    } catch {
      // ignore
    }
    set({ recentProjects: [] });
  },
  setSimulated: (simulated) => set({ simulated }),
  setConnecting: (connecting) => set({ connecting }),
  setStatus: (status) =>
    set((s) => ({
      status,
      laserFireActive:
        !status.connected || status.state.toLowerCase() === "alarm" ? false : s.laserFireActive,
    })),
  setSettings: (settings) => set({ settings }),
  setSMax: (sMax) =>
    set((s) => ({
      settings: { ...s.settings, s_max: sMax > 0 ? sMax : 1000 },
      jobSummary: null,
      jobPreview: null,
    })),
  setMachineSettings: (patch) =>
    set((s) => {
      const next: MachineSettings = sanitizeMachineSettings({
        ...s.machineSettings,
        ...patch,
      });
      saveMachineSettings(next);
      const nextDevices = s.devices.map((d) =>
        d.id === s.activeDeviceId ? { ...d, settings: next } : d,
      );
      saveDeviceProfiles(nextDevices, s.activeDeviceId);
      const connPatch: Partial<AppState> = {};
      if (!s.status.connected) {
        if (patch.defaultBaudRate !== undefined) connPatch.baudRate = next.defaultBaudRate ?? 115200;
        if (patch.defaultConnectionType !== undefined)
          connPatch.connectionType = next.defaultConnectionType ?? "serial";
        if (patch.defaultTcpHost !== undefined) connPatch.tcpHost = next.defaultTcpHost ?? "192.168.4.1";
        if (patch.defaultTcpPort !== undefined) connPatch.tcpPort = next.defaultTcpPort ?? 23;
      }
      if (patch.laserOnWhenFraming !== undefined)
        connPatch.frameLowPower = Boolean(next.laserOnWhenFraming);
      if (patch.firePowerPercent !== undefined)
        connPatch.frameFirePercent = next.firePowerPercent ?? 0.5;
      const modalCleanup = getIncompatibleModalPatch(resolveModeCapabilities(next));
      return {
        machineSettings: next,
        devices: nextDevices,
        workWidthMm: next.workWidthMm,
        workHeightMm: next.workHeightMm,
        jobSummary: null,
        jobPreview: null,
        ...connPatch,
        ...modalCleanup,
      };
    }),
  resetMachineSettings: () => {
    const next: MachineSettings = sanitizeMachineSettings(DEFAULT_MACHINE_SETTINGS);
    saveMachineSettings(next);
    set((s) => {
      const nextDevices = s.devices.map((d) =>
        d.id === s.activeDeviceId ? { ...d, settings: next } : d,
      );
      saveDeviceProfiles(nextDevices, s.activeDeviceId);
      return {
        machineSettings: next,
        devices: nextDevices,
        workWidthMm: next.workWidthMm,
        workHeightMm: next.workHeightMm,
        frameLowPower: Boolean(next.laserOnWhenFraming),
        frameFirePercent: next.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: next.defaultBaudRate ?? 115200,
              connectionType: next.defaultConnectionType ?? "serial",
              tcpHost: next.defaultTcpHost ?? "192.168.4.1",
              tcpPort: next.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
      };
    });
  },
  setMachineSettingsModalOpen: (machineSettingsModalOpen) => set({ machineSettingsModalOpen }),

  selectDevice: (id) =>
    set((s) => {
      const found = s.devices.find((d) => d.id === id);
      if (!found) return s;
      const nextSettings = sanitizeMachineSettings(found.settings);
      saveMachineSettings(nextSettings);
      saveDeviceProfiles(s.devices, id);
      s.pushToast("info", `Aktif makine: ${found.name}`);
      const modalCleanup = getIncompatibleModalPatch(resolveModeCapabilities(nextSettings));
      return {
        activeDeviceId: id,
        machineSettings: nextSettings,
        workWidthMm: nextSettings.workWidthMm,
        workHeightMm: nextSettings.workHeightMm,
        frameLowPower: Boolean(nextSettings.laserOnWhenFraming),
        frameFirePercent: nextSettings.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: nextSettings.defaultBaudRate ?? 115200,
              connectionType: nextSettings.defaultConnectionType ?? "serial",
              tcpHost: nextSettings.defaultTcpHost ?? "192.168.4.1",
              tcpPort: nextSettings.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
        ...modalCleanup,
      };
    }),
  addDevice: (name, initialSettings) =>
    set((s) => {
      const id = `device-${Date.now()}`;
      const newDev: DeviceProfile = {
        id,
        name: name.trim() || `Makine ${s.devices.length + 1}`,
        settings: sanitizeMachineSettings({
          ...DEFAULT_MACHINE_SETTINGS,
          ...(initialSettings ?? {}),
        }),
      };
      const nextDevices = [...s.devices, newDev];
      saveDeviceProfiles(nextDevices, id);
      saveMachineSettings(newDev.settings);
      s.pushToast("success", `Yeni cihaz profili eklendi: ${newDev.name}`);
      return {
        devices: nextDevices,
        activeDeviceId: id,
        machineSettings: newDev.settings,
        workWidthMm: newDev.settings.workWidthMm,
        workHeightMm: newDev.settings.workHeightMm,
        frameLowPower: Boolean(newDev.settings.laserOnWhenFraming),
        frameFirePercent: newDev.settings.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: newDev.settings.defaultBaudRate ?? 115200,
              connectionType: newDev.settings.defaultConnectionType ?? "serial",
              tcpHost: newDev.settings.defaultTcpHost ?? "192.168.4.1",
              tcpPort: newDev.settings.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
      };
    }),
  importDeviceProfiles: (profiles) =>
    set((s) => {
      if (profiles.length === 0) return s;
      const now = Date.now();
      const added: DeviceProfile[] = profiles.map((p, idx) => ({
        id: `device-${now}-${idx}`,
        name: p.name.trim() || `İçe Aktarılan ${s.devices.length + idx + 1}`,
        settings: sanitizeMachineSettings(p.settings),
      }));
      const nextDevices = [...s.devices, ...added];
      const active = added[0];
      saveDeviceProfiles(nextDevices, active.id);
      saveMachineSettings(active.settings);
      s.pushToast(
        "success",
        `${added.length} cihaz profili içe aktarıldı; aktif: ${active.name}`,
      );
      return {
        devices: nextDevices,
        activeDeviceId: active.id,
        machineSettings: active.settings,
        workWidthMm: active.settings.workWidthMm,
        workHeightMm: active.settings.workHeightMm,
        frameLowPower: Boolean(active.settings.laserOnWhenFraming),
        frameFirePercent: active.settings.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: active.settings.defaultBaudRate ?? 115200,
              connectionType: active.settings.defaultConnectionType ?? "serial",
              tcpHost: active.settings.defaultTcpHost ?? "192.168.4.1",
              tcpPort: active.settings.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
      };
    }),
  duplicateDevice: (id) =>
    set((s) => {
      const src = s.devices.find((d) => d.id === id);
      if (!src) return s;
      const newId = `device-${Date.now()}`;
      const copy: DeviceProfile = {
        id: newId,
        name: `${src.name} (Kopya)`,
        settings: sanitizeMachineSettings(src.settings),
      };
      const nextDevices = [...s.devices, copy];
      saveDeviceProfiles(nextDevices, newId);
      saveMachineSettings(copy.settings);
      s.pushToast("success", `Cihaz profili kopyalandı: ${copy.name}`);
      return {
        devices: nextDevices,
        activeDeviceId: newId,
        machineSettings: copy.settings,
        workWidthMm: copy.settings.workWidthMm,
        workHeightMm: copy.settings.workHeightMm,
        frameLowPower: Boolean(copy.settings.laserOnWhenFraming),
        frameFirePercent: copy.settings.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: copy.settings.defaultBaudRate ?? 115200,
              connectionType: copy.settings.defaultConnectionType ?? "serial",
              tcpHost: copy.settings.defaultTcpHost ?? "192.168.4.1",
              tcpPort: copy.settings.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
      };
    }),
  renameDevice: (id, name) =>
    set((s) => {
      const trimmed = name.trim();
      if (!trimmed) return s;
      const nextDevices = s.devices.map((d) => (d.id === id ? { ...d, name: trimmed } : d));
      saveDeviceProfiles(nextDevices, s.activeDeviceId);
      return { devices: nextDevices };
    }),
  deleteDevice: (id) =>
    set((s) => {
      if (s.devices.length <= 1) {
        s.pushToast("warning", "En az bir cihaz profili kalmalıdır.");
        return s;
      }
      const nextDevices = s.devices.filter((d) => d.id !== id);
      const nextActiveId = s.activeDeviceId === id ? nextDevices[0].id : s.activeDeviceId;
      const nextActive = nextDevices.find((d) => d.id === nextActiveId) ?? nextDevices[0];
      saveDeviceProfiles(nextDevices, nextActive.id);
      saveMachineSettings(nextActive.settings);
      s.pushToast("info", "Cihaz profili silindi.");
      return {
        devices: nextDevices,
        activeDeviceId: nextActive.id,
        machineSettings: nextActive.settings,
        workWidthMm: nextActive.settings.workWidthMm,
        workHeightMm: nextActive.settings.workHeightMm,
        frameLowPower: Boolean(nextActive.settings.laserOnWhenFraming),
        frameFirePercent: nextActive.settings.firePowerPercent ?? 0.5,
        ...(!s.status.connected
          ? {
              baudRate: nextActive.settings.defaultBaudRate ?? 115200,
              connectionType: nextActive.settings.defaultConnectionType ?? "serial",
              tcpHost: nextActive.settings.defaultTcpHost ?? "192.168.4.1",
              tcpPort: nextActive.settings.defaultTcpPort ?? 23,
            }
          : {}),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  addSavedPosition: (name, x, y) =>
    set((s) => {
      const pos: SavedPosition = {
        id: `pos-${Date.now()}`,
        name: name.trim() || `Konum ${s.savedPositions.length + 1}`,
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
      };
      const next = [...s.savedPositions, pos];
      saveSavedPositions(next);
      s.pushToast("success", `Konum kaydedildi: ${pos.name} (${pos.x}, ${pos.y})`);
      return { savedPositions: next };
    }),
  deleteSavedPosition: (id) =>
    set((s) => {
      const next = s.savedPositions.filter((p) => p.id !== id);
      saveSavedPositions(next);
      return { savedPositions: next };
    }),

  saveMacro: (macro) =>
    set((s) => {
      const exists = s.macros.some((m) => m.id === macro.id);
      const next = exists
        ? s.macros.map((m) => (m.id === macro.id ? macro : m))
        : [...s.macros, macro];
      saveMacros(next);
      s.pushToast("success", `Makro kaydedildi: ${macro.name}`);
      return { macros: next };
    }),
  deleteMacro: (id) =>
    set((s) => {
      const next = s.macros.filter((m) => m.id !== id);
      saveMacros(next);
      return { macros: next };
    }),

  setLaserFireActive: (laserFireActive) => set({ laserFireActive }),
  setLaserFirePercent: (pct) =>
    set({ laserFirePercent: Math.min(5, Math.max(0.1, Number.isFinite(pct) ? pct : 0.5)) }),
  setStreamProgress: (streamProgress) => set({ streamProgress }),
  setJobSummary: (jobSummary) => set({ jobSummary }),
  setJobPreview: (jobPreview) => set({ jobPreview }),
  setPreviewModalOpen: (previewModalOpen) => set({ previewModalOpen }),

  setTheme: (patch) =>
    set((s) => {
      const next: ThemeSettings = { ...s.theme, ...patch };
      applyThemeToDocument(next);
      saveThemeSettings(next);
      return { theme: next };
    }),
  resetTheme: () => {
    const next = { ...DEFAULT_THEME_SETTINGS };
    applyThemeToDocument(next);
    saveThemeSettings(next);
    set({ theme: next });
  },
  setThemeModalOpen: (themeModalOpen) => set({ themeModalOpen }),

  setAppSettings: (patch) =>
    set((s) => {
      const next: AppSettings = {
        ...s.appSettings,
        ...patch,
      };
      next.toolbarIconScale = Math.min(1.6, Math.max(0.85, Math.round(next.toolbarIconScale * 100) / 100));
      next.uiFontScale = Math.min(1.3, Math.max(0.85, Math.round(next.uiFontScale * 100) / 100));
      applyAppSettingsToDocument(next);
      saveAppSettings(next);
      return { appSettings: next };
    }),
  resetAppSettings: () => {
    const next: AppSettings = { ...DEFAULT_APP_SETTINGS };
    applyAppSettingsToDocument(next);
    saveAppSettings(next);
    set({ appSettings: next });
  },
  setAppSettingsModalOpen: (appSettingsModalOpen) => set({ appSettingsModalOpen }),
  setAdjustImageModalOpen: (adjustImageModalOpen) => set({ adjustImageModalOpen }),
  setCropImageShapeId: (cropImageShapeId) => set({ cropImageShapeId }),
  setEraseColorShapeId: (eraseColorShapeId) => set({ eraseColorShapeId }),
  setArtLibraryModalOpen: (artLibraryModalOpen) => set({ artLibraryModalOpen }),
  setCameraModalOpen: (cameraModalOpen) => set({ cameraModalOpen }),
  setCameraOverlayDataUrl: (cameraOverlayDataUrl) => set({ cameraOverlayDataUrl }),
  setCamBamToolsModalOpen: (camBamToolsModalOpen) => set({ camBamToolsModalOpen }),
  setWorkshopHubModalOpen: (workshopHubModalOpen) => set({ workshopHubModalOpen }),
  setJobWizardModalOpen: (jobWizardModalOpen) => set({ jobWizardModalOpen }),
  setActiveWorkspaceTab: (activeWorkspaceTab) => set({ activeWorkspaceTab }),
  setVinylProductionModalOpen: (vinylProductionModalOpen) =>
    set((s) => ({
      vinylProductionModalOpen,
      activeWorkspaceTab: vinylProductionModalOpen ? "send" : s.activeWorkspaceTab === "send" ? "design" : s.activeWorkspaceTab,
    })),
  setFirmwareModalOpen: (firmwareModalOpen) => set({ firmwareModalOpen }),
  setDrawbotArtModalOpen: (drawbotArtModalOpen) => set({ drawbotArtModalOpen }),
  applyJobWizardResult: (payload) =>
    set((s) => {
      const nextMachineSettings =
        payload.machineModePatch || payload.optimizationPatch
          ? {
              ...s.machineSettings,
              ...(payload.machineModePatch ? { machineMode: payload.machineModePatch } : {}),
              ...(payload.optimizationPatch
                ? {
                    optimization: {
                      ...s.machineSettings.optimization,
                      ...payload.optimizationPatch,
                    },
                  }
                : {}),
            }
          : s.machineSettings;
      if (nextMachineSettings !== s.machineSettings) {
        saveMachineSettings(nextMachineSettings);
      }
      return {
        ...pushHistory(s),
        layers: payload.layers,
        shapes: payload.shapes,
        selectedShapeIds: payload.selectedShapeIds,
        selectedShapeId:
          payload.selectedShapeIds.length > 0
            ? payload.selectedShapeIds[payload.selectedShapeIds.length - 1]
            : null,
        activeLayerId: payload.activeLayerId,
        machineSettings: nextMachineSettings,
        jobSummary: null,
        jobPreview: null,
      };
    }),
  setLastInterruptedJob: (lastInterruptedJob) => {
    try {
      if (lastInterruptedJob) {
        window.localStorage.setItem("lightcore-last-job-line-v1", JSON.stringify(lastInterruptedJob));
      } else {
        window.localStorage.removeItem("lightcore-last-job-line-v1");
      }
    } catch {
      // ignore
    }
    set({ lastInterruptedJob });
  },

  openPcbWizard: (pcbPackage, pcbSourcePaths) =>
    set({ pcbPackage, pcbSourcePaths, pcbModalOpen: true }),
  closePcbWizard: () => set({ pcbModalOpen: false }),

  setBooleanModalOpen: (booleanModalOpen) => set({ booleanModalOpen }),
  setOffsetModalOpen: (offsetModalOpen) => set({ offsetModalOpen }),
  setArrayWarpModalOpen: (arrayWarpModalOpen) => set({ arrayWarpModalOpen }),
  setTextModalOpen: (textModalOpen) =>
    set((s) => ({
      textModalOpen,
      editingTextShapeId: textModalOpen ? s.editingTextShapeId : null,
    })),
  openTextEditorForShape: (shapeId) =>
    set({
      editingTextShapeId: shapeId,
      textModalOpen: true,
    }),
  setTraceModalOpen: (traceModalOpen) => set({ traceModalOpen }),
  setLaserToolsModalOpen: (laserToolsModalOpen) => set({ laserToolsModalOpen }),
  setRotary: (patch) => set((s) => ({ rotary: { ...s.rotary, ...patch }, jobSummary: null, jobPreview: null })),
  setPrintCut: (patch) => set((s) => ({ printCut: { ...s.printCut, ...patch }, jobSummary: null, jobPreview: null })),

  reverseSelectedDirection: () =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      let changed = 0;
      const next = s.shapes.map((sh) => {
        if (!idSet.has(sh.id) || sh.locked) return sh;
        if (sh.type === "line") {
          changed++;
          return { ...sh, x1: sh.x2, y1: sh.y2, x2: sh.x1, y2: sh.y1 };
        }
        if (sh.type === "vector") {
          changed++;
          return {
            ...sh,
            paths: sh.paths.map((p) => ({
              closed: p.closed,
              customStart: true,
              points:
                p.closed && p.points.length >= 2
                  ? [p.points[0], ...p.points.slice(1).reverse()]
                  : [...p.points].reverse(),
            })),
          };
        }
        return sh;
      });
      if (changed > 0) s.pushToast("info", `${changed} nesnenin kesim yönü ters çevrildi.`);
      return { ...pushHistory(s), shapes: next, jobSummary: null, jobPreview: null };
    }),

  setVectorStartNode: (shapeId, pathIdx, ptIdx) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === shapeId);
      if (!target || target.type !== "vector" || target.locked) return s;
      const poly = target.paths[pathIdx];
      if (!poly || !poly.closed || ptIdx < 0 || ptIdx >= poly.points.length) return s;
      const nextPaths = target.paths.map((p, i) =>
        i === pathIdx ? setStartNodeOnSubpath(p, ptIdx) : p,
      );
      s.pushToast("info", "Başlangıç düğümü güncellendi.");
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (sh.id === shapeId ? { ...target, paths: nextPaths } : sh)),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  filletCornerOnShape: (shapeId, target, radiusMm) =>
    set((s) => {
      const shape = s.shapes.find((sh) => sh.id === shapeId);
      if (!shape || shape.locked) return s;
      const r = Math.max(0, radiusMm);

      if (target.kind === "rect_corner") {
        if (shape.type !== "rect") return s;
        const base = shape.cornerRadii
          ? ([...shape.cornerRadii] as [number, number, number, number])
          : resolveRectRadii(shape.width, shape.height, shape.cornerRadius, undefined);
        base[target.cornerIdx] = r;
        const scaled = resolveRectRadii(shape.width, shape.height, 0, base);
        const nextRect: RectShape = {
          ...shape,
          cornerRadius: 0,
          cornerRadii: [
            Math.round(scaled[0] * 100) / 100,
            Math.round(scaled[1] * 100) / 100,
            Math.round(scaled[2] * 100) / 100,
            Math.round(scaled[3] * 100) / 100,
          ],
        };
        return {
          ...pushHistory(s),
          shapes: s.shapes.map((sh) => (sh.id === shapeId ? nextRect : sh)),
          jobSummary: null,
          jobPreview: null,
        };
      }

      if (shape.type !== "vector") return s;
      const worldPolys = shapeToWorldPolylines(shape);
      const poly = worldPolys[target.pathIdx];
      if (!poly) return s;
      const res = filletSingleVertex(poly.points, poly.closed, target.ptIdx, r);
      if (!res) {
        s.pushToast("warning", "Bu köşe yuvarlatılamadı (yarıçap çok küçük veya uç nokta).");
        return s;
      }
      const nextPolys = worldPolys.map((p, i) =>
        i === target.pathIdx ? { ...p, points: res.points } : p,
      );
      const rebuilt = buildVectorShapeFromPolylines(shape.id, shape.layerId, nextPolys, {
        groupId: shape.groupId,
        locked: shape.locked,
      });
      if (!rebuilt) return s;
      const nextShape = shape.manualTabs ? { ...rebuilt, manualTabs: shape.manualTabs } : rebuilt;
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (sh.id === shapeId ? nextShape : sh)),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  setShapeStartPoint: (shapeId, pathIdx, target) =>
    set((s) => {
      const shape = s.shapes.find((sh) => sh.id === shapeId);
      if (!shape || shape.locked || shape.type === "image") return s;

      const worldPolys = shapeToWorldPolylines(shape);
      const poly = worldPolys[pathIdx];
      if (!poly) return s;

      let nextPoints: [number, number][];
      if (target.kind === "vertex") {
        if (!poly.closed) {
          if (target.ptIdx === poly.points.length - 1) {
            nextPoints = [...poly.points].reverse();
          } else {
            nextPoints = poly.points;
          }
        } else {
          const i = ((target.ptIdx % poly.points.length) + poly.points.length) % poly.points.length;
          nextPoints = [...poly.points.slice(i), ...poly.points.slice(0, i)];
        }
      } else {
        nextPoints = insertPointAndSetStart(
          poly.points,
          poly.closed,
          target.segIdx,
          target.point,
        );
      }

      const nextPolys: VectorSubpath[] = worldPolys.map((p, i) =>
        i === pathIdx ? { ...p, points: nextPoints, customStart: true } : p,
      );

      const rebuilt = buildVectorShapeFromPolylines(shape.id, shape.layerId, nextPolys, {
        groupId: shape.groupId,
        locked: shape.locked,
      });
      if (!rebuilt) return s;

      s.pushToast("info", "Başlangıç noktası kilitlendi (G-code optimizasyonu koruyacak).");
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (sh.id === shapeId ? rebuilt : sh)),
        selectedShapeId: rebuilt.id,
        selectedShapeIds: [rebuilt.id],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  reverseShapePathDirection: (shapeId, pathIdx) =>
    set((s) => {
      const shape = s.shapes.find((sh) => sh.id === shapeId);
      if (!shape || shape.locked || shape.type === "image") return s;

      if (shape.type === "line") {
        s.pushToast("info", "Çizgi yönü ters çevrildi.");
        return {
          ...pushHistory(s),
          shapes: s.shapes.map((sh) =>
            sh.id === shapeId && sh.type === "line"
              ? { ...sh, x1: sh.x2, y1: sh.y2, x2: sh.x1, y2: sh.y1 }
              : sh,
          ),
          jobSummary: null,
          jobPreview: null,
        };
      }

      const worldPolys = shapeToWorldPolylines(shape);
      const nextPolys: VectorSubpath[] = worldPolys.map((p, i) => {
        if (pathIdx !== undefined && i !== pathIdx) return p;
        if (p.bezierNodes && p.bezierNodes.length >= 2) {
          return { ...reverseSubpath(p), customStart: true };
        }
        const pts =
          p.closed && p.points.length >= 2
            ? [p.points[0], ...p.points.slice(1).reverse()]
            : [...p.points].reverse();
        return { ...p, points: pts, customStart: true };
      });
      const rebuilt = buildVectorShapeFromPolylines(shape.id, shape.layerId, nextPolys, {
        groupId: shape.groupId,
        locked: shape.locked,
      });
      if (!rebuilt) return s;
      s.pushToast("info", "Kesim yönü ters çevrildi.");
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (sh.id === shapeId ? rebuilt : sh)),
        selectedShapeId: rebuilt.id,
        selectedShapeIds: [rebuilt.id],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  appendGeneratedPattern: (newLayers, newShapes) =>
    set((s) => {
      const mappedLayers: LayerConfig[] = newLayers.map((l) => ({
        ...l,
        swatchColor: l.color,
      }));
      const mergedLayers = [...s.layers];
      for (const ml of mappedLayers) {
        if (!mergedLayers.some((existing) => existing.id === ml.id)) {
          mergedLayers.push(ml);
        }
      }
      return {
        ...pushHistory(s),
        layers: mergedLayers,
        shapes: [...s.shapes, ...newShapes],
        selectedShapeIds: newShapes.map((sh) => sh.id),
        selectedShapeId: newShapes.length > 0 ? newShapes[newShapes.length - 1].id : null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  setJogStepMm: (jogStepMm) => set({ jogStepMm }),
  setJogFeedMmMin: (jogFeedMmMin) => set({ jogFeedMmMin }),
  setFrameLowPower: (frameLowPower) => set({ frameLowPower }),
  setFrameFirePercent: (frameFirePercent) => set({ frameFirePercent }),

  setActiveTool: (activeTool) =>
    set((s) => ({
      activeTool,
      patternPanMode: activeTool === "select" ? s.patternPanMode : false,
    })),
  setPatternPanMode: (patternPanMode) => set({ patternPanMode }),
  setActiveLayerId: (activeLayerId) => set({ activeLayerId }),
  setPolygonSides: (polygonSides) =>
    set({ polygonSides: Math.max(3, Math.min(32, Math.round(polygonSides))) }),
  setPolygonStar: (polygonStar) => set({ polygonStar }),
  setPolygonInnerRatio: (polygonInnerRatio) =>
    set({ polygonInnerRatio: Math.max(0.15, Math.min(0.9, polygonInnerRatio)) }),
  setRadiusToolMm: (radiusToolMm) =>
    set({ radiusToolMm: Math.min(200, Math.max(0.2, radiusToolMm)) }),
  setArcMode: (arcMode) => set({ arcMode }),
  setArcFixedRadiusMm: (arcFixedRadiusMm) =>
    set({
      arcFixedRadiusMm:
        arcFixedRadiusMm !== null && Number.isFinite(arcFixedRadiusMm) && arcFixedRadiusMm > 0.2
          ? Math.min(5000, arcFixedRadiusMm)
          : null,
    }),
  setRefOrigin: (refOrigin) => set({ refOrigin }),
  addGuide: (axis, posMm) =>
    set((s) => ({
      guides: [
        ...s.guides,
        { id: `guide-${Date.now()}-${s.guides.length}`, axis, posMm: roundMm(posMm) },
      ],
    })),
  addGuides: (items) =>
    set((s) => {
      if (items.length === 0) return s;
      const now = Date.now();
      return {
        guides: [
          ...s.guides,
          ...items.map((item, idx) => ({
            id: `guide-${now}-${s.guides.length + idx}`,
            axis: item.axis,
            posMm: roundMm(item.posMm),
          })),
        ],
      };
    }),
  updateGuide: (id, posMm) =>
    set((s) => ({
      guides: s.guides.map((g) => (g.id === id ? { ...g, posMm: roundMm(posMm) } : g)),
    })),
  removeGuide: (id) =>
    set((s) => ({ guides: s.guides.filter((g) => g.id !== id) })),
  clearGuides: () => set({ guides: [] }),
  addCrosshairRuler: (xMm, yMm) =>
    set((s) => ({
      crosshairRulers: [
        ...s.crosshairRulers,
        {
          id: `xruler-${Date.now()}-${s.crosshairRulers.length}`,
          xMm: roundMm(xMm),
          yMm: roundMm(yMm),
        },
      ],
    })),
  updateCrosshairRuler: (id, xMm, yMm) =>
    set((s) => ({
      crosshairRulers: s.crosshairRulers.map((r) =>
        r.id === id ? { ...r, xMm: roundMm(xMm), yMm: roundMm(yMm) } : r,
      ),
    })),
  removeCrosshairRuler: (id) =>
    set((s) => ({
      crosshairRulers: s.crosshairRulers.filter((r) => r.id !== id),
    })),
  clearCrosshairRulers: () => set({ crosshairRulers: [] }),
  setLabelGrid: (patch) =>
    set((s) => ({
      labelGrid: {
        ...s.labelGrid,
        ...patch,
      },
    })),
  toggleLabelGridCell: (cellKey) =>
    set((s) => {
      const exists = s.labelGrid.disabledCells.includes(cellKey);
      return {
        labelGrid: {
          ...s.labelGrid,
          disabledCells: exists
            ? s.labelGrid.disabledCells.filter((k) => k !== cellKey)
            : [...s.labelGrid.disabledCells, cellKey],
        },
      };
    }),
  clearDisabledLabelGridCells: () =>
    set((s) => ({
      labelGrid: {
        ...s.labelGrid,
        disabledCells: [],
      },
    })),
  setShowRulers: (showRulers) => set({ showRulers }),
  setShowGuides: (showGuides) => set({ showGuides }),
  setGuidesLocked: (guidesLocked) => set({ guidesLocked }),
  toggleManualTabOnShape: (shapeId, pt, tolMm) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === shapeId);
      if (!target || target.type === "image" || target.locked) return s;
      const existing = target.manualTabs ?? [];
      const hitIdx = existing.findIndex(
        ([tx, ty]) => Math.hypot(tx - pt[0], ty - pt[1]) <= Math.max(0.5, tolMm),
      );
      const nextTabs: [number, number][] =
        hitIdx >= 0
          ? existing.filter((_, i) => i !== hitIdx)
          : [...existing, [roundMm(pt[0]), roundMm(pt[1])]];
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) =>
          sh.id === shapeId ? ({ ...sh, manualTabs: nextTabs } as CanvasShape) : sh,
        ),
        jobSummary: null,
        jobPreview: null,
      };
    }),
  moveManualTabOnShape: (shapeId, tabIdx, pt) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === shapeId);
      if (!target || target.type === "image" || target.locked) return s;
      const existing = target.manualTabs ?? [];
      if (tabIdx < 0 || tabIdx >= existing.length) return s;
      const nextTabs = existing.map((t, i) =>
        i === tabIdx ? ([roundMm(pt[0]), roundMm(pt[1])] as [number, number]) : t,
      );
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) =>
          sh.id === shapeId ? ({ ...sh, manualTabs: nextTabs } as CanvasShape) : sh,
        ),
        jobSummary: null,
        jobPreview: null,
      };
    }),
  setJoinToleranceMm: (joinToleranceMm) =>
    set({
      joinToleranceMm: Number.isFinite(joinToleranceMm)
        ? Math.min(20, Math.max(0.05, Math.round(joinToleranceMm * 100) / 100))
        : 0.5,
    }),
  mergeVectorWithOtherOpenShape: (
    vecId,
    pathIdx,
    endSide,
    targetShapeId,
    targetPathIdx,
    targetEnd,
  ) =>
    set((s) => {
      const vec = s.shapes.find((sh) => sh.id === vecId);
      const other = s.shapes.find((sh) => sh.id === targetShapeId);
      if (!vec || !other || vec.locked || other.locked || vec.type !== "vector" || other.type === "image") {
        return s;
      }
      const vecPolys = shapeToWorldPolylines(vec);
      const otherPolys = shapeToWorldPolylines(other);
      const pA = vecPolys[pathIdx];
      const pB = otherPolys[targetPathIdx];
      if (!pA || !pB || pA.closed || pB.closed) return s;

      const stitched = stitchTwoOpenPaths(pA.points, endSide, pB.points, targetEnd, true);
      let closed = false;
      let finalPts = stitched;
      if (stitched.length >= 3) {
        const first = stitched[0];
        const last = stitched[stitched.length - 1];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 0.25) {
          finalPts = stitched.slice(0, -1);
          closed = true;
        }
      }

      const nextPolys: VectorSubpath[] = [
        ...vecPolys.map((p, i) => (i === pathIdx ? { closed, points: finalPts } : p)),
        ...otherPolys.filter((_, j) => j !== targetPathIdx),
      ];
      const rebuilt = buildVectorShapeFromPolylines(vec.id, vec.layerId, nextPolys, {
        groupId: vec.groupId,
        locked: vec.locked,
      });
      if (!rebuilt) return s;
      s.pushToast(
        "success",
        closed ? "İki şeklin uçları birleştirildi ve yol kapatıldı." : "İki şeklin uçları birleştirildi.",
      );
      return {
        ...pushHistory(s),
        shapes: s.shapes
          .filter((sh) => sh.id !== targetShapeId)
          .map((sh) => (sh.id === vecId ? rebuilt : sh)),
        selectedShapeId: rebuilt.id,
        selectedShapeIds: [rebuilt.id],
        jobSummary: null,
        jobPreview: null,
      };
    }),
  updateToolbarLayout: (id, patch) =>
    set((s) => {
      const next: WorkspaceLayout = {
        ...s.workspaceLayout,
        [id]: { ...s.workspaceLayout[id], ...patch },
      };
      saveWorkspaceLayout(next);
      return { workspaceLayout: next };
    }),
  resetWorkspaceLayout: () => {
    const next: WorkspaceLayout = {
      cad_file: { ...DEFAULT_WORKSPACE_LAYOUT.cad_file },
      cad_vector: { ...DEFAULT_WORKSPACE_LAYOUT.cad_vector },
      properties: { ...DEFAULT_WORKSPACE_LAYOUT.properties },
      cad_cam: { ...DEFAULT_WORKSPACE_LAYOUT.cad_cam },
      cad_arrange: { ...DEFAULT_WORKSPACE_LAYOUT.cad_arrange },
      tools: { ...DEFAULT_WORKSPACE_LAYOUT.tools },
      layers: { ...DEFAULT_WORKSPACE_LAYOUT.layers },
    };
    saveWorkspaceLayout(next);
    set({ workspaceLayout: next });
  },
  setSnap: (patch) => set((s) => ({ snap: { ...s.snap, ...patch } })),

  addLayer: (layer) =>
    set((s) => ({
      layers: s.layers.some((l) => l.id === layer.id) ? s.layers : [...s.layers, layer],
    })),

  createCustomLayer: (name, color) => {
    const id = `layer-custom-${nextLayerNum++}`;
    const chosenColor = color ?? LAYER_PALETTE[(nextLayerNum - 1) % LAYER_PALETTE.length];
    set((s) => ({
      ...pushHistory(s),
      layers: [
        ...s.layers,
        {
          id,
          name: name ?? `Katman ${s.layers.length + 1}`,
          color: chosenColor,
          swatchColor: chosenColor,
          mode: "line",
          speedMmMin: 1500,
          powerPercent: 50,
          passes: 1,
          visible: true,
          output: true,
        },
      ],
      activeLayerId: id,
    }));
    return id;
  },

  updateLayer: (id, patch) =>
    set((s) => ({
      layers: s.layers.map((l) => {
        if (l.id !== id) return l;
        const merged = { ...l, ...patch };
        if (l.isToolLayer) {
          return { ...merged, isToolLayer: true, output: false, mode: "line" };
        }
        return merged;
      }),
      jobSummary: null,
      jobPreview: null,
    })),

  mergeLayers: (sourceId, targetId) => {
    if (sourceId === targetId) return;
    set((s) => {
      const targetExists = s.layers.some((l) => l.id === targetId);
      if (!targetExists) return s;
      const movedCount = s.shapes.filter((sh) => sh.layerId === sourceId).length;
      const nextShapes = s.shapes.map((sh) =>
        sh.layerId === sourceId ? { ...sh, layerId: targetId } : sh,
      );
      const nextLayers = s.layers.filter((l) => l.id !== sourceId);
      get().pushToast("success", `${movedCount} nesne hedef katmana birleştirildi.`);
      return {
        ...pushHistory(s),
        shapes: nextShapes,
        layers: nextLayers,
        activeLayerId: s.activeLayerId === sourceId ? targetId : s.activeLayerId,
        jobSummary: null,
        jobPreview: null,
      };
    });
  },

  splitLayer: (layerId, mode) => {
    const s = get();
    const srcLayer = s.layers.find((l) => l.id === layerId);
    if (!srcLayer) return;
    const targets = s.shapes.filter((sh) => sh.layerId === layerId);
    if (targets.length === 0) {
      s.pushToast("warning", "Ayrıştırılacak nesne bulunmuyor.");
      return;
    }

    if (mode === "open_vs_closed") {
      const openShapes: CanvasShape[] = [];
      const closedShapes: CanvasShape[] = [];
      for (const sh of targets) {
        if (sh.type === "image") {
          closedShapes.push(sh);
          continue;
        }
        const polys = shapeToWorldPolylines(sh);
        const allOpen = polys.length > 0 && polys.every((p) => !p.closed);
        if (allOpen) openShapes.push(sh);
        else closedShapes.push(sh);
      }
      if (openShapes.length === 0 || closedShapes.length === 0) {
        s.pushToast("info", "Katmandaki tüm nesneler aynı tipte (hepsi açık veya hepsi kapalı).");
        return;
      }
      const openLayerId = `layer-split-${nextLayerNum++}`;
      const openLayer: LayerConfig = {
        ...srcLayer,
        id: openLayerId,
        name: `${srcLayer.name} (Açık)`,
        color: "#06B6D4",
        swatchColor: "#06B6D4",
      };
      const openIds = new Set(openShapes.map((o) => o.id));
      set((st) => ({
        ...pushHistory(st),
        layers: [...st.layers, openLayer],
        shapes: st.shapes.map((sh) =>
          openIds.has(sh.id) ? { ...sh, layerId: openLayerId } : sh,
        ),
        jobSummary: null,
        jobPreview: null,
      }));
      s.pushToast("success", `Katman ayrıştırıldı: ${openShapes.length} açık, ${closedShapes.length} kapalı.`);
      return;
    }

    // mode === "by_shape": her nesneyi kendi yeni katmanına ayır (maks 12 yeni katman güvenliği)
    if (targets.length < 2) {
      s.pushToast("info", "Şekillere ayrıştırmak için katmanda en az 2 nesne olmalı.");
      return;
    }
    const maxSplit = Math.min(targets.length - 1, 12);
    const newLayers: LayerConfig[] = [];
    const reassign = new Map<string, string>();
    for (let i = 1; i <= maxSplit; i++) {
      const nlId = `layer-split-${nextLayerNum++}`;
      const color = LAYER_PALETTE[(nextLayerNum - 1) % LAYER_PALETTE.length];
      newLayers.push({
        ...srcLayer,
        id: nlId,
        name: `${srcLayer.name} #${i + 1}`,
        color,
        swatchColor: color,
      });
      reassign.set(targets[i].id, nlId);
    }
    set((st) => ({
      ...pushHistory(st),
      layers: [...st.layers, ...newLayers],
      shapes: st.shapes.map((sh) =>
        reassign.has(sh.id) ? { ...sh, layerId: reassign.get(sh.id)! } : sh,
      ),
      jobSummary: null,
      jobPreview: null,
    }));
    s.pushToast("success", `${newLayers.length} yeni katman oluşturularak ayrıştırıldı.`);
  },

  pruneEmptyLayers: () =>
    set((s) => {
      const used = new Set(s.shapes.map((sh) => sh.layerId));
      const kept = s.layers.filter(
        (l) =>
          used.has(l.id) ||
          l.isToolLayer ||
          l.id === "layer-engrave" ||
          l.id === "layer-cut" ||
          l.id === "layer-draw",
      );
      const removed = s.layers.length - kept.length;
      if (removed === 0) {
        s.pushToast("info", "Temizlenecek boş özel katman yok.");
        return s;
      }
      s.pushToast("success", `${removed} boş katman temizlendi.`);
      return {
        ...pushHistory(s),
        layers: kept,
        activeLayerId: kept.some((l) => l.id === s.activeLayerId)
          ? s.activeLayerId
          : (kept[0]?.id ?? "layer-cut"),
      };
    }),

  reorderLayer: (layerId, dir) =>
    set((s) => {
      const idx = s.layers.findIndex((l) => l.id === layerId);
      if (idx < 0) return s;
      const targetIdx = dir === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= s.layers.length) return s;
      const next = [...s.layers];
      const [item] = next.splice(idx, 1);
      next.splice(targetIdx, 0, item);
      return {
        ...pushHistory(s),
        layers: next,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  duplicateLayer: (layerId) => {
    let newId: string | null = null;
    set((s) => {
      const src = s.layers.find((l) => l.id === layerId);
      if (!src) return s;
      const id = `layer-dup-${nextLayerNum++}`;
      newId = id;
      const color = LAYER_PALETTE[nextLayerNum % LAYER_PALETTE.length];
      const copy: LayerConfig = {
        ...src,
        id,
        name: `${src.name} (Kopya)`,
        color,
        swatchColor: color,
      };
      s.pushToast("success", `Katman çoğaltıldı: ${copy.name}`);
      return {
        ...pushHistory(s),
        layers: [...s.layers, copy],
        activeLayerId: id,
      };
    });
    return newId;
  },

  deleteLayer: (layerId) =>
    set((s) => {
      if (s.layers.length <= 1) {
        s.pushToast("warning", "En az bir katman kalmalıdır.");
        return s;
      }
      const target = s.layers.find((l) => l.id === layerId);
      if (!target) return s;
      if (target.isToolLayer) {
        s.pushToast("warning", "T1 / T2 araç katmanları silinemez.");
        return s;
      }
      const nextLayers = s.layers.filter((l) => l.id !== layerId);
      const fallbackId = nextLayers[0].id;
      const movedCount = s.shapes.filter((sh) => sh.layerId === layerId).length;
      const nextShapes = s.shapes.map((sh) =>
        sh.layerId === layerId ? { ...sh, layerId: fallbackId } : sh,
      );
      s.pushToast(
        "info",
        movedCount > 0
          ? `${target.name} silindi; ${movedCount} nesne ${nextLayers[0].name} katmanına taşındı.`
          : `${target.name} silindi.`,
      );
      return {
        ...pushHistory(s),
        layers: nextLayers,
        shapes: nextShapes,
        activeLayerId: s.activeLayerId === layerId ? fallbackId : s.activeLayerId,
        cutSettingsLayerId: s.cutSettingsLayerId === layerId ? null : s.cutSettingsLayerId,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  setCutSelectedOnly: (cutSelectedOnly) =>
    set({ cutSelectedOnly, jobSummary: null, jobPreview: null }),

  openCutSettings: (cutSettingsLayerId) => set({ cutSettingsLayerId }),

  setMaterialLibraryModalOpen: (materialLibraryModalOpen) => set({ materialLibraryModalOpen }),

  applyMaterialToLayer: (materialId, layerId) =>
    set((s) => {
      const mat = s.materials.find((m) => m.id === materialId);
      const layer = s.layers.find((l) => l.id === layerId);
      if (!mat || !layer) return s;
      const patch: Partial<LayerConfig> = {
        mode: mat.mode,
        speedMmMin: mat.speedMmMin,
        powerPercent: mat.powerPercent,
        passes: mat.passes,
        ...(mat.lineIntervalMm !== undefined ? { lineIntervalMm: mat.lineIntervalMm } : {}),
        ...(mat.fillAngleDeg !== undefined ? { fillAngleDeg: mat.fillAngleDeg } : {}),
        ...(mat.crossHatch !== undefined ? { crossHatch: mat.crossHatch } : {}),
        ...(mat.kerfOffsetMm !== undefined ? { kerfOffsetMm: mat.kerfOffsetMm } : {}),
        ...(mat.airAssist !== undefined ? { airAssist: mat.airAssist } : {}),
        ...(mat.constantPower !== undefined ? { constantPower: mat.constantPower } : {}),
        ...(mat.zStepPerPassMm !== undefined ? { zStepPerPassMm: mat.zStepPerPassMm } : {}),
      };
      s.pushToast("success", `"${mat.name}" profili "${layer.name}" katmanına uygulandı.`);
      return {
        ...pushHistory(s),
        layers: s.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  addMaterialPreset: (preset) =>
    set((s) => {
      const item: MaterialPreset = {
        ...preset,
        id: `mat-u-${Date.now()}`,
        builtin: false,
      };
      const next = [item, ...s.materials];
      saveMaterialLibrary(next);
      s.pushToast("success", `"${item.name}" malzeme kütüphanesine kaydedildi.`);
      return { materials: next };
    }),

  deleteMaterialPreset: (id) =>
    set((s) => {
      const next = s.materials.filter((m) => m.id !== id);
      saveMaterialLibrary(next);
      return { materials: next };
    }),

  importMaterialPresets: (presets) =>
    set((s) => {
      const existingIds = new Set(s.materials.map((m) => m.id));
      const merged = [
        ...presets.filter((p) => !existingIds.has(p.id)),
        ...s.materials,
      ];
      saveMaterialLibrary(merged);
      s.pushToast("success", `${presets.length} malzeme profili içe aktarıldı.`);
      return { materials: merged };
    }),

  resetMaterialPresets: () => {
    const next = DEFAULT_MATERIAL_PRESETS.map((m) => ({ ...m }));
    saveMaterialLibrary(next);
    set({ materials: next });
  },

  saveLayersAsDefault: () =>
    set((s) => {
      try {
        window.localStorage.setItem(DEFAULT_LAYERS_KEY, JSON.stringify(s.layers));
        s.pushToast(
          "success",
          `${s.layers.filter((l) => !l.isToolLayer).length} katman kullanıcı varsayılanı olarak kaydedildi.`,
        );
        return { hasCustomDefaultLayers: true };
      } catch {
        s.pushToast("error", "Varsayılan katmanlar kaydedilemedi (tarayıcı depolama hatası).");
        return {};
      }
    }),

  resetDefaultLayers: () =>
    set((s) => {
      try {
        window.localStorage.removeItem(DEFAULT_LAYERS_KEY);
      } catch {
        // ignore
      }
      const next = cloneLayers(defaultLayers);
      s.pushToast("info", "Varsayılan katman paleti fabrika ayarlarına döndürüldü.");
      return {
        layers: next,
        hasCustomDefaultLayers: false,
        activeLayerId: next.some((l) => l.id === s.activeLayerId) ? s.activeLayerId : "layer-cut",
      };
    }),

  addShape: (shape) =>
    set((s) => ({
      ...pushHistory(s),
      shapes: [...s.shapes, shape],
      selectedShapeId: shape.id,
      selectedShapeIds: [shape.id],
      jobSummary: null,
      jobPreview: null,
    })),

  addShapes: (newShapes, selectAll = false) =>
    set((s) => {
      const ids =
        newShapes.length === 0
          ? s.selectedShapeIds
          : selectAll
            ? newShapes.map((sh) => sh.id)
            : [newShapes[newShapes.length - 1].id];
      return {
        ...pushHistory(s),
        shapes: [...s.shapes, ...newShapes],
        selectedShapeIds: ids,
        selectedShapeId: ids.length > 0 ? ids[ids.length - 1] : null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  commitAtomicCanvasState: (nextShapes, nextLayers, nextSelectedShapeIds) =>
    set((s) => {
      const sel = nextSelectedShapeIds ?? s.selectedShapeIds;
      return {
        ...pushHistory(s),
        shapes: nextShapes,
        layers: nextLayers,
        selectedShapeIds: sel,
        selectedShapeId: sel.length > 0 ? sel[sel.length - 1] : null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  updateShape: (id, patch, invalidateJob = true) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === id);
      if (!target) return s;
      if (target.locked && !("locked" in patch)) return s;
      const mapped = s.shapes.map((sh) =>
        sh.id === id ? ({ ...sh, ...patch } as CanvasShape) : sh,
      );
      const nextShapes = resyncTextsAttachedTo(mapped, new Set([id]));
      return {
        ...pushHistory(s),
        shapes: nextShapes,
        jobSummary: invalidateJob ? null : s.jobSummary,
        jobPreview: invalidateJob ? null : s.jobPreview,
      };
    }),

  updateShapeSilent: (id, patch) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === id);
      if (!target) return s;
      if (target.locked && !("locked" in patch)) return s;
      const mapped = s.shapes.map((sh) =>
        sh.id === id ? ({ ...sh, ...patch } as CanvasShape) : sh,
      );
      return {
        shapes: resyncTextsAttachedTo(mapped, new Set([id])),
      };
    }),

  toggleLaserOriginalImageView: () => {
    const s = useAppStore.getState();
    const res = computeToggledLaserOriginalShapes(s.shapes, s.selectedShapeIds);
    if (res.affectedCount > 0) {
      set({ shapes: res.shapes });
    }
    return {
      nextActive: res.nextActive,
      affectedCount: res.affectedCount,
      scope: res.scope,
    };
  },

  translateSelected: (dx, dy) =>
    set((s) => {
      if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return s;
      const idSet = new Set(s.selectedShapeIds);
      const changed = new Set<string>();
      const mapped = s.shapes.map((sh) => {
        if (idSet.has(sh.id) && !sh.locked) {
          changed.add(sh.id);
          return translateShape(sh, dx, dy);
        }
        return sh;
      });
      return {
        ...pushHistory(s),
        shapes: resyncTextsAttachedTo(mapped, changed),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  duplicateAndTranslateSelected: (dx, dy) =>
    set((s) => {
      if (s.selectedShapeIds.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const groupRemap = new Map<string, string>();
      const cloned: CanvasShape[] = s.shapes
        .filter((sh) => idSet.has(sh.id))
        .map((sh) => {
          const newId = createShapeId(sh.type);
          const nextGroupId = sh.groupId
            ? (groupRemap.get(sh.groupId) ??
              (() => {
                const g = `grp-${nextGroupNum++}`;
                groupRemap.set(sh.groupId!, g);
                return g;
              })())
            : undefined;
          return {
            ...translateShape(sh, dx, dy),
            id: newId,
            groupId: nextGroupId,
            locked: false,
          };
        });
      if (cloned.length === 0) return s;
      const ids = cloned.map((c) => c.id);
      return {
        ...pushHistory(s),
        shapes: [...s.shapes, ...cloned],
        selectedShapeIds: ids,
        selectedShapeId: ids[ids.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  resizeSelectedToBounds: (oldBounds, newBounds) =>
    set((s) => {
      if (newBounds.maxX - newBounds.minX < 0.2 || newBounds.maxY - newBounds.minY < 0.2) {
        return s;
      }
      if (
        Math.abs(oldBounds.minX - newBounds.minX) < 1e-4 &&
        Math.abs(oldBounds.minY - newBounds.minY) < 1e-4 &&
        Math.abs(oldBounds.maxX - newBounds.maxX) < 1e-4 &&
        Math.abs(oldBounds.maxY - newBounds.maxY) < 1e-4
      ) {
        return s;
      }
      const idSet = new Set(s.selectedShapeIds);
      const changed = new Set<string>();
      const mapped = s.shapes.map((sh) => {
        if (idSet.has(sh.id) && !sh.locked) {
          changed.add(sh.id);
          return remapShapeBounds(sh, oldBounds, newBounds);
        }
        return sh;
      });
      return {
        ...pushHistory(s),
        shapes: resyncTextsAttachedTo(mapped, changed),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  deleteSelectedShape: () =>
    set((s) => {
      if (s.selectedShapeIds.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const lockedCount = s.shapes.filter((sh) => idSet.has(sh.id) && sh.locked).length;
      if (lockedCount === s.selectedShapeIds.length) {
        s.pushToast("warning", "Seçili nesneler kilitli; silmek için kilidi açın (Ctrl+L).");
        return s;
      }
      const deletedIds = new Set<string>();
      for (const sh of s.shapes) {
        if (idSet.has(sh.id) && !sh.locked) {
          deletedIds.add(sh.id);
          if (sh.type === "image") {
            void tauriApi.evictCachedImage(sh.id).catch(() => {});
          }
        }
      }
      const remaining = s.shapes
        .filter((sh) => !deletedIds.has(sh.id))
        .map((sh) => {
          if (
            sh.type === "vector" &&
            sh.textMeta?.attachedPathShapeId &&
            deletedIds.has(sh.textMeta.attachedPathShapeId)
          ) {
            return {
              ...sh,
              textMeta: { ...sh.textMeta, attachedPathShapeId: null },
            } as VectorShape;
          }
          return sh;
        });
      return {
        ...pushHistory(s),
        shapes: remaining,
        selectedShapeId: null,
        selectedShapeIds: [],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  selectShape: (id, additive = false) =>
    set((s) => {
      if (!id) return { selectedShapeId: null, selectedShapeIds: [], patternPanMode: false };
      const expanded = expandWithGroups(s.shapes, [id]);
      if (!additive) {
        return {
          selectedShapeIds: expanded,
          selectedShapeId: expanded[expanded.length - 1] ?? id,
          patternPanMode: false,
        };
      }
      const cur = new Set(s.selectedShapeIds);
      const allSelected = expanded.every((eid) => cur.has(eid));
      if (allSelected) {
        expanded.forEach((eid) => cur.delete(eid));
      } else {
        expanded.forEach((eid) => cur.add(eid));
      }
      const next = Array.from(cur);
      return {
        selectedShapeIds: next,
        selectedShapeId: next.length > 0 ? next[next.length - 1] : null,
        patternPanMode: false,
      };
    }),

  selectShapes: (ids) =>
    set((s) => {
      const expanded = expandWithGroups(s.shapes, ids);
      return {
        selectedShapeIds: expanded,
        selectedShapeId: expanded.length > 0 ? expanded[expanded.length - 1] : null,
        patternPanMode: false,
      };
    }),

  selectAllShapes: () =>
    set((s) => {
      const visibleLayers = new Set(s.layers.filter((l) => l.visible).map((l) => l.id));
      const ids = s.shapes.filter((sh) => visibleLayers.has(sh.layerId)).map((sh) => sh.id);
      return {
        selectedShapeIds: ids,
        selectedShapeId: ids.length > 0 ? ids[ids.length - 1] : null,
      };
    }),

  clearShapes: () =>
    set((s) => {
      for (const sh of s.shapes) {
        if (sh.type === "image") {
          void tauriApi.evictCachedImage(sh.id).catch(() => {});
        }
      }
      return {
        ...pushHistory(s),
        shapes: [],
        selectedShapeId: null,
        selectedShapeIds: [],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  resetWorkspace: () =>
    set((s) => {
      for (const sh of s.shapes) {
        if (sh.type === "image") {
          void tauriApi.evictCachedImage(sh.id).catch(() => {});
        }
      }
      const nextDefaults = loadUserDefaultLayers();
      return {
        ...pushHistory(s),
        shapes: [],
        layers: nextDefaults,
        activeLayerId: nextDefaults.some((l) => l.id === "layer-cut")
          ? "layer-cut"
          : (nextDefaults[0]?.id ?? "layer-cut"),
        selectedShapeId: null,
        selectedShapeIds: [],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  replaceShapesWithImport: (newShapes, extraLayers = []) =>
    set((s) => {
      const keepIds = new Set(newShapes.map((sh) => sh.id));
      for (const sh of s.shapes) {
        if (sh.type === "image" && !keepIds.has(sh.id)) {
          void tauriApi.evictCachedImage(sh.id).catch(() => {});
        }
      }
      const nextLayers: LayerConfig[] = loadUserDefaultLayers();
      const seen = new Set(nextLayers.map((l) => l.id));
      for (const l of extraLayers) {
        if (!seen.has(l.id)) {
          nextLayers.push(l);
          seen.add(l.id);
        }
      }
      for (const sh of newShapes) {
        if (!seen.has(sh.layerId)) {
          const existing = s.layers.find((l) => l.id === sh.layerId);
          if (existing) {
            nextLayers.push(existing);
            seen.add(existing.id);
          }
        }
      }
      const ids = newShapes.map((sh) => sh.id);
      const nextActiveLayerId = seen.has(s.activeLayerId)
        ? s.activeLayerId
        : (nextLayers[0]?.id ?? "layer-cut");
      return {
        ...pushHistory(s),
        shapes: newShapes,
        layers: nextLayers,
        activeLayerId: nextActiveLayerId,
        selectedShapeIds: ids,
        selectedShapeId: ids.length > 0 ? ids[ids.length - 1] : null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  moveSelectedToLayer: (layerId) =>
    set((s) => {
      if (s.selectedShapeIds.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (idSet.has(sh.id) ? { ...sh, layerId } : sh)),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  undo: () =>
    set((s) => {
      if (s.historyPast.length === 0) return s;
      const prev = s.historyPast[s.historyPast.length - 1];
      const currentSnap: HistorySnapshot = {
        shapes: s.shapes,
        layers: s.layers,
        selectedShapeIds: s.selectedShapeIds,
      };
      return {
        shapes: prev.shapes,
        layers: prev.layers,
        selectedShapeIds: prev.selectedShapeIds,
        selectedShapeId:
          prev.selectedShapeIds.length > 0
            ? prev.selectedShapeIds[prev.selectedShapeIds.length - 1]
            : null,
        historyPast: s.historyPast.slice(0, -1),
        historyFuture: [currentSnap, ...s.historyFuture].slice(0, MAX_HISTORY),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  redo: () =>
    set((s) => {
      if (s.historyFuture.length === 0) return s;
      const next = s.historyFuture[0];
      const currentSnap: HistorySnapshot = {
        shapes: s.shapes,
        layers: s.layers,
        selectedShapeIds: s.selectedShapeIds,
      };
      return {
        shapes: next.shapes,
        layers: next.layers,
        selectedShapeIds: next.selectedShapeIds,
        selectedShapeId:
          next.selectedShapeIds.length > 0
            ? next.selectedShapeIds[next.selectedShapeIds.length - 1]
            : null,
        historyPast: [...s.historyPast, currentSnap].slice(-MAX_HISTORY),
        historyFuture: s.historyFuture.slice(1),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  cutSelected: () => {
    const s = get();
    if (s.selectedShapeIds.length === 0) return;
    const idSet = new Set(s.selectedShapeIds);
    const unlocked = s.shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
    if (unlocked.length === 0) {
      s.pushToast("info", "Kesilecek kilitsiz nesne seçili değil.");
      return;
    }
    set((state) => ({
      ...pushHistory(state),
      clipboardShapes: unlocked,
      shapes: state.shapes
        .filter((sh) => !unlocked.some((u) => u.id === sh.id))
        .map((sh) => {
          if (
            sh.type === "vector" &&
            sh.textMeta?.attachedPathShapeId &&
            unlocked.some((u) => u.id === sh.textMeta!.attachedPathShapeId)
          ) {
            return {
              ...sh,
              textMeta: { ...sh.textMeta, attachedPathShapeId: null },
            } as VectorShape;
          }
          return sh;
        }),
      selectedShapeId: null,
      selectedShapeIds: [],
      jobSummary: null,
      jobPreview: null,
    }));
    get().pushToast("info", `${unlocked.length} nesne kesildi.`);
  },

  copySelected: () =>
    set((s) => {
      if (s.selectedShapeIds.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const copied = s.shapes.filter((sh) => idSet.has(sh.id));
      s.pushToast("info", `${copied.length} nesne kopyalandı.`);
      return { clipboardShapes: copied };
    }),

  pasteClipboard: () =>
    set((s) => {
      if (s.clipboardShapes.length === 0) return s;
      const groupRemap = new Map<string, string>();
      const pasted: CanvasShape[] = s.clipboardShapes.map((sh) => {
        const newId = createShapeId(sh.type);
        const nextGroupId = sh.groupId
          ? (groupRemap.get(sh.groupId) ??
            (() => {
              const g = `grp-${nextGroupNum++}`;
              groupRemap.set(sh.groupId!, g);
              return g;
            })())
          : undefined;
        return {
          ...translateShape(sh, 5, -5),
          id: newId,
          groupId: nextGroupId,
          locked: false,
        };
      });
      const ids = pasted.map((p) => p.id);
      return {
        ...pushHistory(s),
        shapes: [...s.shapes, ...pasted],
        selectedShapeIds: ids,
        selectedShapeId: ids[ids.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  pasteClipboardInPlace: () =>
    set((s) => {
      if (s.clipboardShapes.length === 0) return s;
      const groupRemap = new Map<string, string>();
      const pasted: CanvasShape[] = s.clipboardShapes.map((sh) => {
        const newId = createShapeId(sh.type);
        const nextGroupId = sh.groupId
          ? (groupRemap.get(sh.groupId) ??
            (() => {
              const g = `grp-${nextGroupNum++}`;
              groupRemap.set(sh.groupId!, g);
              return g;
            })())
          : undefined;
        return {
          ...translateShape(sh, 0, 0),
          id: newId,
          groupId: nextGroupId,
          locked: false,
        };
      });
      const ids = pasted.map((p) => p.id);
      s.pushToast("info", "Yerine yapıştırıldı.");
      return {
        ...pushHistory(s),
        shapes: [...s.shapes, ...pasted],
        selectedShapeIds: ids,
        selectedShapeId: ids[ids.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  reorderSelectedShapes: (dir) =>
    set((s) => {
      if (s.selectedShapeIds.length === 0 || s.shapes.length < 2) return s;
      const selSet = new Set(s.selectedShapeIds);
      let next = [...s.shapes];
      let changed = false;

      if (dir === "front") {
        const unselected = s.shapes.filter((sh) => !selSet.has(sh.id));
        const selected = s.shapes.filter((sh) => selSet.has(sh.id));
        next = [...unselected, ...selected];
        changed = next.some((sh, i) => sh.id !== s.shapes[i].id);
      } else if (dir === "back") {
        const selected = s.shapes.filter((sh) => selSet.has(sh.id));
        const unselected = s.shapes.filter((sh) => !selSet.has(sh.id));
        next = [...selected, ...unselected];
        changed = next.some((sh, i) => sh.id !== s.shapes[i].id);
      } else if (dir === "forward") {
        for (let i = next.length - 2; i >= 0; i--) {
          if (selSet.has(next[i].id) && !selSet.has(next[i + 1].id)) {
            [next[i], next[i + 1]] = [next[i + 1], next[i]];
            changed = true;
          }
        }
      } else if (dir === "backward") {
        for (let i = 1; i < next.length; i++) {
          if (selSet.has(next[i].id) && !selSet.has(next[i - 1].id)) {
            [next[i], next[i - 1]] = [next[i - 1], next[i]];
            changed = true;
          }
        }
      }

      if (!changed) return s;
      return {
        ...pushHistory(s),
        shapes: next,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  duplicateSelected: () => {
    get().copySelected();
    get().pasteClipboard();
  },

  groupSelected: () =>
    set((s) => {
      if (s.selectedShapeIds.length < 2) {
        s.pushToast("info", "Gruplamak için en az 2 nesne seçin.");
        return s;
      }
      const gid = `grp-${nextGroupNum++}`;
      const idSet = new Set(s.selectedShapeIds);
      s.pushToast("success", `${idSet.size} nesne gruplandı.`);
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (idSet.has(sh.id) ? { ...sh, groupId: gid } : sh)),
      };
    }),

  ungroupSelected: () =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const anyGrouped = s.shapes.some((sh) => idSet.has(sh.id) && sh.groupId);
      if (!anyGrouped) return s;
      s.pushToast("info", "Grup çözüldü.");
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) =>
          idSet.has(sh.id) ? { ...sh, groupId: undefined } : sh,
        ),
      };
    }),

  toggleLockSelected: () =>
    set((s) => {
      if (s.selectedShapeIds.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const selected = s.shapes.filter((sh) => idSet.has(sh.id));
      const allLocked = selected.every((sh) => sh.locked);
      const nextLock = !allLocked;
      s.pushToast("info", nextLock ? "Seçim kilitlendi." : "Kilit açıldı.");
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) =>
          idSet.has(sh.id) ? { ...sh, locked: nextLock } : sh,
        ),
      };
    }),

  alignSelected: (kind) =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
      if (targets.length === 0) return s;
      const selBounds = getSelectionBounds(targets);
      if (!selBounds) return s;

      if (kind === "workbed") {
        const dx = s.workWidthMm / 2 - (selBounds.minX + selBounds.maxX) / 2;
        const dy = s.workHeightMm / 2 - (selBounds.minY + selBounds.maxY) / 2;
        return {
          ...pushHistory(s),
          shapes: s.shapes.map((sh) =>
            idSet.has(sh.id) && !sh.locked ? translateShape(sh, dx, dy) : sh,
          ),
          jobSummary: null,
          jobPreview: null,
        };
      }

      const refBounds =
        targets.length === 1
          ? { minX: 0, minY: 0, maxX: s.workWidthMm, maxY: s.workHeightMm }
          : selBounds;

      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => {
          if (!idSet.has(sh.id) || sh.locked) return sh;
          const b = getShapeBounds(sh);
          let dx = 0;
          let dy = 0;
          switch (kind) {
            case "left":
              dx = refBounds.minX - b.minX;
              break;
            case "right":
              dx = refBounds.maxX - b.maxX;
              break;
            case "centerX":
              dx = (refBounds.minX + refBounds.maxX) / 2 - (b.minX + b.maxX) / 2;
              break;
            case "bottom":
              dy = refBounds.minY - b.minY;
              break;
            case "top":
              dy = refBounds.maxY - b.maxY;
              break;
            case "centerY":
              dy = (refBounds.minY + refBounds.maxY) / 2 - (b.minY + b.maxY) / 2;
              break;
          }
          return translateShape(sh, dx, dy);
        }),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  distributeSelected: (axis) =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes
        .filter((sh) => idSet.has(sh.id) && !sh.locked)
        .map((sh) => ({ sh, b: getShapeBounds(sh) }));
      if (targets.length < 3) {
        s.pushToast("info", "Eşit dağıtmak için en az 3 nesne seçin.");
        return s;
      }

      const moves = new Map<string, [number, number]>();
      if (axis === "h") {
        targets.sort((a, b) => (a.b.minX + a.b.maxX) / 2 - (b.b.minX + b.b.maxX) / 2);
        const firstC = (targets[0].b.minX + targets[0].b.maxX) / 2;
        const lastC =
          (targets[targets.length - 1].b.minX + targets[targets.length - 1].b.maxX) / 2;
        const step = (lastC - firstC) / (targets.length - 1);
        targets.forEach((item, i) => {
          const curC = (item.b.minX + item.b.maxX) / 2;
          moves.set(item.sh.id, [firstC + step * i - curC, 0]);
        });
      } else {
        targets.sort((a, b) => (a.b.minY + a.b.maxY) / 2 - (b.b.minY + b.b.maxY) / 2);
        const firstC = (targets[0].b.minY + targets[0].b.maxY) / 2;
        const lastC =
          (targets[targets.length - 1].b.minY + targets[targets.length - 1].b.maxY) / 2;
        const step = (lastC - firstC) / (targets.length - 1);
        targets.forEach((item, i) => {
          const curC = (item.b.minY + item.b.maxY) / 2;
          moves.set(item.sh.id, [0, firstC + step * i - curC]);
        });
      }

      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => {
          const mv = moves.get(sh.id);
          return mv ? translateShape(sh, mv[0], mv[1]) : sh;
        }),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  mirrorSelected: (axis) =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
      const b = getSelectionBounds(targets);
      if (!b) return s;
      const pivot = axis === "h" ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2;
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) =>
          idSet.has(sh.id) && !sh.locked ? mirrorShape(sh, axis, pivot) : sh,
        ),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  rotateSelected: (degCCW) =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes.filter((sh) => idSet.has(sh.id) && !sh.locked);
      const b = getSelectionBounds(targets);
      if (!b) return s;
      const cx = (b.minX + b.maxX) / 2;
      const cy = (b.minY + b.maxY) / 2;
      const changed = new Set<string>();
      const mapped = s.shapes.map((sh) => {
        if (idSet.has(sh.id) && !sh.locked) {
          changed.add(sh.id);
          return rotateShapeAround(sh, degCCW, cx, cy);
        }
        return sh;
      });
      return {
        ...pushHistory(s),
        shapes: resyncTextsAttachedTo(mapped, changed),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  filletSelected: (radiusMm) =>
    set((s) => {
      const r = Math.max(0, radiusMm);
      const idSet = new Set(s.selectedShapeIds);
      let changed = 0;
      const nextShapes = s.shapes.map((sh) => {
        if (!idSet.has(sh.id) || sh.locked) return sh;
        if (sh.type === "rect") {
          changed++;
          return {
            ...sh,
            cornerRadius: roundMm(Math.min(r, Math.min(sh.width, sh.height) / 2)),
          } as RectShape;
        }
        if (sh.type === "vector") {
          const filleted = sh.paths.map((p) => ({
            closed: p.closed,
            points: filletPolyline(p.points, p.closed, r),
          }));
          changed++;
          return { ...sh, paths: filleted };
        }
        return sh;
      });
      if (changed === 0) {
        s.pushToast("info", "Köşe yuvarlatma için dikdörtgen veya vektör seçin.");
        return s;
      }
      s.pushToast("success", `${changed} nesneye ${r.toFixed(1)} mm köşe yuvarlatma uygulandı.`);
      return {
        ...pushHistory(s),
        shapes: nextShapes,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  breakApartSelectedVector: () =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes.filter(
        (sh) => idSet.has(sh.id) && !sh.locked && sh.type === "vector" && sh.paths.length > 1,
      );
      if (targets.length === 0) {
        s.pushToast("info", "Parçalanacak çoklu alt-yollu vektör seçili değil.");
        return s;
      }
      const removeIds = new Set(targets.map((t) => t.id));
      const created: CanvasShape[] = [];
      for (const t of targets) {
        const worldPolys = shapeToWorldPolylines(t);
        for (const poly of worldPolys) {
          const v = buildVectorShapeFromPolylines(createShapeId("vec"), t.layerId, [poly]);
          if (v) created.push(v);
        }
      }
      const newIds = created.map((c) => c.id);
      s.pushToast("success", `${targets.length} vektör ${created.length} bağımsız yola ayrıldı.`);
      return {
        ...pushHistory(s),
        shapes: [...s.shapes.filter((sh) => !removeIds.has(sh.id)), ...created],
        selectedShapeIds: newIds,
        selectedShapeId: newIds[newIds.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  ungroupTextIntoLetters: (shapeId) =>
    set((s) => {
      const targetId = shapeId ?? s.selectedShapeId;
      if (!targetId) return s;
      const targetIdx = s.shapes.findIndex((sh) => sh.id === targetId);
      if (targetIdx < 0) return s;
      const target = s.shapes[targetIdx];
      if (target.locked || target.type !== "vector" || target.paths.length <= 1) {
        s.pushToast("info", "Ayrılacak birden fazla harf/parça bulunamadı.");
        return s;
      }
      const worldPolys = shapeToWorldPolylines(target);
      const components = groupPolylinesIntoGlyphComponents(worldPolys);
      if (components.length <= 1) {
        s.pushToast("info", "Ayrılacak birden fazla harf/parça bulunamadı.");
        return s;
      }
      const created: VectorShape[] = [];
      for (const comp of components) {
        const v = buildVectorShapeFromPolylines(createShapeId("vec"), target.layerId, comp);
        if (v) created.push(v);
      }
      if (created.length <= 1) {
        s.pushToast("info", "Ayrılacak birden fazla harf/parça bulunamadı.");
        return s;
      }
      const nextShapes = [...s.shapes];
      nextShapes.splice(targetIdx, 1, ...created);
      const newIds = created.map((c) => c.id);
      s.pushToast("success", `${created.length} harfe ayrıldı.`);
      return {
        ...pushHistory(s),
        shapes: nextShapes,
        selectedShapeIds: newIds,
        selectedShapeId: newIds[newIds.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  combineSelectedVectors: () =>
    set((s) => {
      const idSet = new Set(s.selectedShapeIds);
      const targets = s.shapes.filter(
        (sh) => idSet.has(sh.id) && !sh.locked && sh.type !== "image",
      );
      if (targets.length < 2) {
        s.pushToast("info", "Birleştirmek için en az 2 vektör/şekil seçin.");
        return s;
      }
      const polys: VectorSubpath[] = [];
      for (const t of targets) {
        polys.push(...shapeToWorldPolylines(t));
      }
      const merged = buildVectorShapeFromPolylines(
        createShapeId("vec"),
        targets[0].layerId,
        polys,
      );
      if (!merged) return s;
      const removeIds = new Set(targets.map((t) => t.id));
      s.pushToast("success", `${targets.length} nesne tek vektörde birleştirildi.`);
      return {
        ...pushHistory(s),
        shapes: [...s.shapes.filter((sh) => !removeIds.has(sh.id)), merged],
        selectedShapeIds: [merged.id],
        selectedShapeId: merged.id,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  replaceSelectedWithVector: (polylines, keepOriginal = false, targetLayerId) =>
    set((s) => {
      if (polylines.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const first = s.shapes.find((sh) => idSet.has(sh.id));
      const layerId = targetLayerId ?? first?.layerId ?? s.activeLayerId;
      const built = buildVectorShapeFromPolylines(createShapeId("vec"), layerId, polylines);
      if (!built) return s;
      const baseShapes = keepOriginal
        ? s.shapes
        : s.shapes.filter((sh) => !(idSet.has(sh.id) && !sh.locked && sh.type !== "image"));
      return {
        ...pushHistory(s),
        shapes: [...baseShapes, built],
        selectedShapeIds: [built.id],
        selectedShapeId: built.id,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  replaceSelectedWithShapes: (newShapes, selectAll = true) =>
    set((s) => {
      if (newShapes.length === 0) return s;
      const idSet = new Set(s.selectedShapeIds);
      const remaining = s.shapes.filter(
        (sh) => !(idSet.has(sh.id) && !sh.locked && sh.type !== "image"),
      );
      const ids = selectAll ? newShapes.map((sh) => sh.id) : [newShapes[newShapes.length - 1].id];
      return {
        ...pushHistory(s),
        shapes: [...remaining, ...newShapes],
        selectedShapeIds: ids,
        selectedShapeId: ids[ids.length - 1] ?? null,
        jobSummary: null,
        jobPreview: null,
      };
    }),

  convertSelectedToVector: () =>
    set((s) => {
      if (s.selectedShapeIds.length !== 1) return s;
      const target = s.shapes.find((sh) => sh.id === s.selectedShapeIds[0]);
      if (!target || target.type === "vector" || target.type === "image" || target.locked) return s;
      const polys = shapeToWorldPolylines(target);
      const v = buildVectorShapeFromPolylines(target.id, target.layerId, polys);
      if (!v) return s;
      return {
        ...pushHistory(s),
        shapes: s.shapes.map((sh) => (sh.id === target.id ? v : sh)),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  updateVectorPaths: (shapeId, paths) =>
    set((s) => {
      const target = s.shapes.find((sh) => sh.id === shapeId);
      if (!target || target.type !== "vector" || target.locked) return s;
      const rebuilt = buildVectorShapeFromPolylines(target.id, target.layerId, paths, {
        groupId: target.groupId,
        locked: target.locked,
      });
      if (!rebuilt) return s;
      const nextShape = target.manualTabs ? { ...rebuilt, manualTabs: target.manualTabs } : rebuilt;
      const mapped = s.shapes.map((sh) => (sh.id === shapeId ? nextShape : sh));
      return {
        ...pushHistory(s),
        shapes: resyncTextsAttachedTo(mapped, new Set([shapeId])),
        jobSummary: null,
        jobPreview: null,
      };
    }),

  setWorkspaceMaterial: (patch) =>
    set((s) => {
      const next = sanitizeWorkspaceMaterial({ ...s.workspaceMaterial, ...patch });
      saveWorkspaceMaterial(next);
      return { workspaceMaterial: next };
    }),
  setCuttingMatId: (id) =>
    set((s) => {
      const preset = findCuttingMatPreset(id);
      saveCuttingMatPrefs({ cuttingMatId: id, showCuttingMat: s.showCuttingMat });
      if (preset) {
        const nextMs: MachineSettings = {
          ...s.machineSettings,
          workWidthMm: preset.w,
          workHeightMm: preset.h,
        };
        saveMachineSettings(nextMs);
        return {
          cuttingMatId: id,
          workWidthMm: preset.w,
          workHeightMm: preset.h,
          machineSettings: nextMs,
        };
      }
      return { cuttingMatId: id };
    }),
  setShowCuttingMat: (showCuttingMat) =>
    set((s) => {
      saveCuttingMatPrefs({ cuttingMatId: s.cuttingMatId, showCuttingMat });
      return { showCuttingMat };
    }),
  setRegistrationMarks: (patch) =>
    set((s) => {
      const next = sanitizeRegistrationMarkSettings({ ...s.registrationMarks, ...patch });
      saveRegistrationMarkSettings(next);
      return { registrationMarks: next };
    }),
  resetRegistrationMarks: () =>
    set((s) => {
      const next = {
        ...DEFAULT_REGISTRATION_MARK_SETTINGS,
        enabled: s.registrationMarks.enabled,
      };
      saveRegistrationMarkSettings(next);
      return { registrationMarks: next };
    }),
  setMaterialPreviewMode: (materialPreviewMode) => set({ materialPreviewMode }),
  setMaterialPreviewFlipH: (materialPreviewFlipH) => set({ materialPreviewFlipH }),

  loadProjectState: (
    shapes,
    layers,
    workWidthMm,
    workHeightMm,
    workspaceMaterial,
    cuttingMatId,
    registrationMarks,
  ) =>
    set((s) => {
      const nextMs: MachineSettings = {
        ...s.machineSettings,
        workWidthMm,
        workHeightMm,
      };
      saveMachineSettings(nextMs);
      const nextMat = workspaceMaterial
        ? sanitizeWorkspaceMaterial(workspaceMaterial)
        : s.workspaceMaterial;
      if (workspaceMaterial) {
        saveWorkspaceMaterial(nextMat);
      }
      const nextMatId = cuttingMatId ?? s.cuttingMatId;
      if (cuttingMatId) {
        saveCuttingMatPrefs({ cuttingMatId: nextMatId, showCuttingMat: s.showCuttingMat });
      }
      const nextReg = registrationMarks
        ? sanitizeRegistrationMarkSettings(registrationMarks)
        : s.registrationMarks;
      if (registrationMarks) {
        saveRegistrationMarkSettings(nextReg);
      }
      return {
        ...pushHistory(s),
        shapes,
        layers,
        workWidthMm,
        workHeightMm,
        machineSettings: nextMs,
        workspaceMaterial: nextMat,
        cuttingMatId: nextMatId,
        registrationMarks: nextReg,
        activeLayerId: layers[0]?.id ?? "layer-cut",
        selectedShapeId: null,
        selectedShapeIds: [],
        jobSummary: null,
        jobPreview: null,
      };
    }),

  addConsoleLog: (direction, message) =>
    set((s) => {
      const entry: ConsoleEntry = {
        id: nextLogId++,
        timestamp: nowTime(),
        direction,
        message,
      };
      const next = [...s.consoleLogs, entry];
      return {
        consoleLogs:
          next.length > MAX_CONSOLE_ENTRIES
            ? next.slice(next.length - MAX_CONSOLE_ENTRIES)
            : next,
      };
    }),
  clearConsoleLogs: () => set({ consoleLogs: [] }),

  pushToast: (kind, text) => {
    const id = nextToastId++;
    set((s) => ({
      toasts: [...s.toasts.slice(-4), { id, kind, text }],
    }));
    window.setTimeout(() => {
      set((s) => ({
        toasts: s.toasts.filter((t) => t.id !== id),
      }));
    }, kind === "error" ? 6500 : 3800);
  },
  dismissToast: (id) =>
    set((s) => ({
      toasts: s.toasts.filter((t) => t.id !== id),
    })),
}));
