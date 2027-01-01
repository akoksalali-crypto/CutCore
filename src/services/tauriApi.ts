import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BooleanAssistantResult,
  BooleanOp,
  CanvasShape,
  CleanPathsResult,
  ConsoleEvent,
  CutShapesResult,
  DisconnectEvent,
  DrawbotArtRequest,
  DrawbotArtResult,
  EditedImageResult,
  EraseColorOp,
  EraseColorResult,
  Esp32BinInspectInfo,
  Esp32OtaResult,
  FirmwareFlashResult,
  FocusTestRequest,
  FrameMode,
  GeneratedPatternPayload,
  GeometryMetrics,
  GrblSettings,
  GrblStatus,
  HexInspectInfo,
  ImageCropRect,
  ImageDitherMode,
  ImportResult,
  IntervalTestRequest,
  JigResult,
  JobPreviewPayload,
  JobSummary,
  LanDashboardInfo,
  LayerConfig,
  LoadedLcoreProject,
  MachineConfig,
  MaskedImageResult,
  MaterialTestRequest,
  NestPartInput,
  NestResult,
  OffsetJoin,
  PcbImportOutput,
  PcbImportRequest,
  PcbPackageSummary,
  PortInfo,
  ProcessedImageResult,
  WifiGrblDevice,
  ProjectImageAsset,
  RealtimeOverrideAction,
  RectifiedCameraResult,
  ResumeBuildResult,
  SampledPathPoint,
  StreamProgress,
  TextToVectorRequest,
  TextVectorResult,
  TraceImageRequest,
  TraceImageResult,
  TrayInfo,
  VectorSubpath,
  WcsCode,
} from "../types";

import { hydrateShapesWithFillPatternDataUrls } from "../utils/shapeFillPatterns";
import { expandShapesWithSketchFill } from "../utils/sketchFill";

function stripLayerUiFields(layers: LayerConfig[]) {
  return layers.map(({ swatchColor: _swatch, ...rest }) => rest);
}

function stripSubpaths(paths: VectorSubpath[]) {
  return paths.map(({ bezierNodes: _bn, ...p }) => p);
}

/** Dev Base64 previewDataUrl ve UI-only alanlarını Rust IPC'ye göndermeden ayırır. */
function stripShapeUiFields(shapes: CanvasShape[]) {
  return expandShapesWithSketchFill(shapes).map((shape) => {
    if (shape.type === "image") {
      const {
        previewDataUrl: _preview,
        originalPreviewDataUrl: _origPreview,
        showOriginalInLaser: _showOrigLaser,
        sourceKind: _sourceKind,
        naturalWidth: _nw,
        naturalHeight: _nh,
        locked: _l,
        ...rest
      } = shape;
      return rest;
    }
    if (shape.type === "vector") {
      const { locked: _l, textMeta: _tm, fillStyle: _fs, sketchFill: _sf, paths, ...rest } = shape;
      return {
        ...rest,
        paths: paths.map(({ bezierNodes: _bn, ...p }) => p),
      };
    }
    if (shape.type === "rect" || shape.type === "circle") {
      const { locked: _l, fillStyle: _fs, sketchFill: _sf, ...rest } = shape;
      return rest;
    }
    const { locked: _l, ...rest } = shape;
    return rest;
  });
}

function stripShapeUiFieldsForPrint(shapes: CanvasShape[]) {
  return expandShapesWithSketchFill(hydrateShapesWithFillPatternDataUrls(shapes)).map((shape) => {
    if (shape.type === "image") {
      const {
        previewDataUrl: _preview,
        originalPreviewDataUrl: _origPreview,
        showOriginalInLaser: _showOrigLaser,
        sourceKind: _sourceKind,
        naturalWidth: _nw,
        naturalHeight: _nh,
        locked: _l,
        ...rest
      } = shape;
      return rest;
    }
    if (shape.type === "vector") {
      const { locked: _l, textMeta: _tm, sketchFill: _sf, paths, ...rest } = shape;
      return {
        ...rest,
        paths: paths.map(({ bezierNodes: _bn, ...p }) => p),
      };
    }
    if (shape.type === "rect" || shape.type === "circle") {
      const { locked: _l, sketchFill: _sf, ...rest } = shape;
      return rest;
    }
    const { locked: _l, ...rest } = shape;
    return rest;
  });
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window ||
      Boolean((globalThis as { isTauri?: boolean }).isTauri))
  );
}

function invoke<T>(cmd: string, args?: Parameters<typeof tauriInvoke>[1]): Promise<T> {
  if (!isTauriRuntime()) {
    return Promise.reject(
      new Error(
        "Rust masaüstü motoru tarayıcıda (localhost:1430) çalışmaz. Lütfen açık olan CutCore Studio masaüstü penceresini kullanın.",
      ),
    );
  }
  return tauriInvoke<T>(cmd, args);
}

function listen<T>(
  event: string,
  handler: Parameters<typeof tauriListen<T>>[1],
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return Promise.resolve(() => {});
  }
  return tauriListen<T>(event, handler);
}

export function errorToText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

export interface SilhouettePreviewSegment {
  x1Mm: number;
  y1Mm: number;
  x2Mm: number;
  y2Mm: number;
  isTravel: boolean;
  toolHolder: number;
  layerId: string;
  layerName: string;
  color: string;
  passIndex: number;
}

export interface SilhouetteDryRunResult {
  modelId: string;
  modelName: string;
  commandCount: number;
  byteCount: number;
  pathCount: number;
  totalCutLengthMm: number;
  totalTravelLengthMm: number;
  estimatedDurationSec: number;
  mediaWidthMm: number;
  mediaHeightMm: number;
  regmarkPointsMm: [number, number][];
  previewSegments: SilhouettePreviewSegment[];
  operations: Array<{
    layerId: string;
    layerName: string;
    toolHolder: number;
    toolKind: string;
    cutAction?: string;
    autobladeDepth: number;
    force: number;
    speed: number;
    passes: number;
    pathCount: number;
    cutLengthMm: number;
  }>;
  warnings: string[];
  previewCommands: string[];
  waitRegmark: boolean;
}

export interface SilhouetteJobProgress {
  phase: "checking" | "regmarks" | "sending" | "done" | "cancelled" | "error";
  sentBytes: number;
  totalBytes: number;
  percent: number;
  simulated: boolean;
  done: boolean;
  message: string;
}

export const tauriApi = {
  listSerialPorts: () => invoke<PortInfo[]>("list_serial_ports"),

  discoverWifiGrbl: () => invoke<WifiGrblDevice[]>("discover_wifi_grbl"),

  connectGrbl: (
    port: string,
    baudRate: number,
    simulated: boolean,
    enableDtr?: boolean,
  ) => invoke<void>("connect_grbl", { port, baudRate, simulated, enableDtr }),

  disconnectGrbl: () => invoke<void>("disconnect_grbl"),

  sendGrblLine: (line: string) => invoke<void>("send_grbl_line", { line }),

  sendGrblRealtime: (cmd: "?" | "!" | "~" | "\x18") =>
    invoke<void>("send_grbl_realtime", { cmd }),

  jogGrbl: (dx: number, dy: number, dz: number, feed: number) =>
    invoke<void>("jog_grbl", { dx, dy, dz, feed }),

  homeGrbl: () => invoke<void>("home_grbl"),

  unlockGrbl: () => invoke<void>("unlock_grbl"),

  setOriginGrbl: () => invoke<void>("set_origin_grbl"),

  queryGrblSettings: () => invoke<void>("query_grbl_settings"),

  writeGrblSetting: (id: number, value: number) =>
    invoke<void>("write_grbl_setting", { id, value }),

  goToPointGrbl: (x: number, y: number) =>
    invoke<void>("go_to_point_grbl", { x, y }),

  selectWcsGrbl: (wcs: WcsCode) => invoke<void>("select_wcs_grbl", { wcs }),

  setWcsOriginGrbl: (wcs: WcsCode) => invoke<void>("set_wcs_origin_grbl", { wcs }),

  emergencyStop: () => invoke<void>("emergency_stop"),

  sendRealtimeOverride: (action: RealtimeOverrideAction) =>
    invoke<void>("send_realtime_override", { action }),

  fireLaserGrbl: (enabled: boolean, powerPercent: number) =>
    invoke<void>("fire_laser_grbl", { enabled, powerPercent }),

  runMacroGrbl: (lines: string[]) => invoke<void>("run_macro_grbl", { lines }),

  importSvg: (path: string) => invoke<ImportResult>("import_svg", { path }),

  importDxf: (path: string) => invoke<ImportResult>("import_dxf", { path }),

  importVectorFile: (path: string) => invoke<ImportResult>("import_vector_file", { path }),

  inspectPcbPackage: (paths: string[]) =>
    invoke<PcbPackageSummary>("inspect_pcb_package", { paths }),

  importPcbPackage: (request: PcbImportRequest) =>
    invoke<PcbImportOutput>("import_pcb_package", { request }),

  processImageForLaser: (params: {
    id: string;
    path: string;
    targetWidthMm: number;
    dpi: number;
    mode: ImageDitherMode;
    brightness: number;
    contrast: number;
    invert: boolean;
    gamma?: number;
    enhanceAmount?: number;
    crop?: ImageCropRect;
  }) => invoke<ProcessedImageResult>("process_image_for_laser", params),

  evictCachedImage: (id: string) => invoke<void>("evict_cached_image", { id }),

  generateJob: (shapes: CanvasShape[], layers: LayerConfig[], machine: MachineConfig) =>
    invoke<JobSummary>("generate_job", {
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
    }),

  generatePreviewJob: (shapes: CanvasShape[], layers: LayerConfig[], machine: MachineConfig) =>
    invoke<JobPreviewPayload>("generate_preview_job", {
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
    }),

  startJob: () => invoke<void>("start_job"),

  pauseJob: () => invoke<void>("pause_job"),

  resumeJob: () => invoke<void>("resume_job"),

  abortJob: () => invoke<void>("abort_job"),

  frameJob: (
    shapes: CanvasShape[],
    layers: LayerConfig[],
    machine: MachineConfig,
    lowPowerFire: boolean,
    firePercent: number,
    frameMode: FrameMode = "box",
  ) =>
    invoke<void>("frame_job", {
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
      lowPowerFire,
      firePercent,
      frameMode,
    }),

  isJobActive: () => invoke<boolean>("is_job_active"),

  inspectAvrHex: (path: string) => invoke<HexInspectInfo>("inspect_avr_hex", { path }),

  inspectBundledHybridHex: () => invoke<HexInspectInfo>("inspect_bundled_hybrid_hex"),

  flashAvrFirmware: (
    port: string,
    hexPath: string,
    baudMode: "auto" | "57600" | "115200",
    verify: boolean,
  ) => invoke<FirmwareFlashResult>("flash_avr_firmware", { port, hexPath, baudMode, verify }),

  flashBundledHybridFirmware: (
    port: string,
    baudMode: "auto" | "57600" | "115200",
    verify: boolean,
  ) => invoke<FirmwareFlashResult>("flash_bundled_hybrid_firmware", { port, baudMode, verify }),

  inspectEsp32Bin: (path: string) => invoke<Esp32BinInspectInfo>("inspect_esp32_bin", { path }),

  flashEsp32Ota: (host: string, httpPort: number, endpoint: string, binPath: string) =>
    invoke<Esp32OtaResult>("flash_esp32_ota", { host, httpPort, endpoint, binPath }),

  generateDrawbotArt: (req: DrawbotArtRequest) =>
    invoke<DrawbotArtResult>("generate_drawbot_art", { req }),

  safeShutdownGrbl: () => invoke<void>("safe_shutdown_grbl"),

  saveTextFile: (path: string, content: string) =>
    invoke<void>("save_text_file", { path, content }),

  saveBase64PngFile: (path: string, pngDataUrl: string) =>
    invoke<void>("save_base64_png_file", { path, pngDataUrl }),

  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),

  saveLcoreProject: (
    path: string,
    manifestJson: string,
    imageAssets: ProjectImageAsset[],
  ) => invoke<number>("save_lcore_project", { path, manifestJson, imageAssets }),

  loadLcoreProject: (path: string) =>
    invoke<LoadedLcoreProject>("load_lcore_project", { path }),

  readImageDataUrl: (path: string, maxDim?: number) =>
    invoke<string>("read_image_data_url", { path, maxDim }),

  readImageMetadataAndPreview: (path: string, maxDim = 1600) =>
    invoke<{
      previewDataUrl: string;
      naturalWidth: number;
      naturalHeight: number;
    }>("read_image_metadata_and_preview", { path, maxDim }),

  computeImageAutoTrimCrop: (path: string, bgThreshold = 235, paddingPx = 4) =>
    invoke<ImageCropRect | null>("compute_image_auto_trim_crop", {
      path,
      bgThreshold,
      paddingPx,
    }),

  eraseImageColorSave: (sourcePath: string, shapeId: string, ops: EraseColorOp[]) =>
    invoke<EraseColorResult>("erase_image_color_save", {
      sourcePath,
      shapeId,
      ops,
    }),

  saveEditedImagePng: (shapeId: string, pngDataUrl: string) =>
    invoke<EditedImageResult>("save_edited_image_png", {
      shapeId,
      pngDataUrl,
    }),

  maskImageRgba: (params: {
    id: string;
    sourcePath?: string;
    fallbackDataUrl?: string;
    imgX: number;
    imgY: number;
    imgW: number;
    imgH: number;
    imgRotation: number;
    crop?: ImageCropRect;
    maskPaths: VectorSubpath[];
    trimToMask?: boolean;
  }) => invoke<MaskedImageResult>("mask_image_rgba", params),

  calibrateCameraHomography: (
    workPtsMm: [number, number][],
    imagePtsPx: [number, number][],
  ) =>
    invoke<number[]>("calibrate_camera_homography", {
      workPtsMm,
      imagePtsPx,
    }),

  rectifyCameraOverlay: (params: {
    imageBase64: string;
    homography: number[];
    workWidthMm: number;
    workHeightMm: number;
    outputWidthPx?: number;
    radialK1?: number;
  }) => invoke<RectifiedCameraResult>("rectify_camera_overlay", params),

  exportGcodeFile: (path: string) => invoke<number>("export_gcode_file", { path }),

  booleanVectorOps: (subject: VectorSubpath[], clip: VectorSubpath[], op: BooleanOp) =>
    invoke<VectorSubpath[]>("boolean_vector_ops", { subject, clip, op }),

  booleanAssistantPreview: (subject: VectorSubpath[], clip: VectorSubpath[]) =>
    invoke<BooleanAssistantResult>("boolean_assistant_preview", { subject, clip }),

  offsetVectorPaths: (params: {
    paths: VectorSubpath[];
    distanceMm: number;
    join: OffsetJoin;
    outerOnly: boolean;
    bothSides: boolean;
  }) => invoke<VectorSubpath[]>("offset_vector_paths", params),

  autoJoinPaths: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<VectorSubpath[]>("auto_join_paths", { paths, toleranceMm }),

  breakAtIntersections: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<VectorSubpath[]>("break_at_intersections", { paths, toleranceMm }),

  joinPathsSmart: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<VectorSubpath[]>("join_paths_smart", { paths, toleranceMm }),

  simplifyVectorPaths: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<VectorSubpath[]>("simplify_vector_paths", { paths, toleranceMm }),

  removeDuplicatePaths: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<{ paths: VectorSubpath[]; removedCount: number }>("remove_duplicate_paths", {
      paths,
      toleranceMm,
    }),

  trimOrExtendSegment: (params: {
    allPaths: VectorSubpath[];
    targetPathIdx: number;
    targetSegIdx: number;
    clickPt: [number, number];
    mode: "trim" | "extend";
  }) => invoke<VectorSubpath[]>("trim_or_extend_segment", params),

  listSystemFonts: () => invoke<string[]>("list_system_fonts"),

  textToVectorPaths: (request: TextToVectorRequest) =>
    invoke<TextVectorResult>("text_to_vector_paths", { request }),

  traceImageToVectors: (request: TraceImageRequest) =>
    invoke<TraceImageResult>("trace_image_to_vectors", { request }),

  virtualSegmentDelete: (
    allPaths: VectorSubpath[],
    strokeA: [number, number],
    strokeB: [number, number],
    hitTolMm: number,
    contextPaths: VectorSubpath[] = [],
  ) =>
    invoke<VectorSubpath[]>("virtual_segment_delete", {
      allPaths: stripSubpaths(allPaths),
      contextPaths: stripSubpaths(contextPaths),
      strokeA,
      strokeB,
      hitTolMm,
    }),

  knifeCutPaths: (
    paths: VectorSubpath[],
    cutStart: [number, number],
    cutEnd: [number, number],
    gapMm: number,
    autoClose: boolean,
  ) =>
    invoke<VectorSubpath[]>("knife_cut_paths", {
      paths: stripSubpaths(paths),
      cutStart,
      cutEnd,
      gapMm,
      autoClose,
    }),

  smartFillRegion: (
    allPaths: VectorSubpath[],
    seedPt: [number, number],
    snapGapMm: number,
  ) =>
    invoke<VectorSubpath>("smart_fill_region", {
      allPaths: stripSubpaths(allPaths),
      seedPt,
      snapGapMm,
    }),

  multiStepContour: (
    paths: VectorSubpath[],
    distanceMm: number,
    steps: number,
    join: OffsetJoin,
    outerOnly: boolean,
    bothSides: boolean,
  ) =>
    invoke<VectorSubpath[][]>("multi_step_contour", {
      paths: stripSubpaths(paths),
      distanceMm,
      steps,
      join,
      outerOnly,
      bothSides,
    }),

  applyMaskToImage: (params: {
    id: string;
    imgX: number;
    imgY: number;
    imgW: number;
    imgH: number;
    imgRotation: number;
    maskPaths: VectorSubpath[];
  }) => invoke<ProcessedImageResult>("apply_mask_to_image", params),

  cutShapesWithCutter: (targets: VectorSubpath[], cutter: VectorSubpath[]) =>
    invoke<CutShapesResult>("cut_shapes_with_cutter", { targets, cutter }),

  cleanVectorPaths: (paths: VectorSubpath[], toleranceMm: number) =>
    invoke<CleanPathsResult>("clean_vector_paths", { paths, toleranceMm }),

  samplePointsOnPaths: (
    paths: VectorSubpath[],
    mode: "divide" | "step",
    value: number,
    includeEndpoints: boolean,
  ) =>
    invoke<SampledPathPoint[]>("sample_points_on_paths", {
      paths,
      mode,
      value,
      includeEndpoints,
    }),

  computeGeometryMetrics: (paths: VectorSubpath[]) =>
    invoke<GeometryMetrics>("compute_geometry_metrics", { paths }),

  nestParts2d: (params: {
    parts: NestPartInput[];
    sheetW: number;
    sheetH: number;
    marginMm: number;
    spacingMm: number;
    rotationStepDeg: number;
    seed?: number;
    timeBudgetMs?: number;
  }) => invoke<NestResult>("nest_parts_2d", params),

  addCornerOvercuts: (
    paths: VectorSubpath[],
    toolDiameterMm: number,
    style: "dogbone" | "tbone" | "corner_loop",
  ) =>
    invoke<VectorSubpath[]>("add_corner_overcuts", {
      paths,
      toolDiameterMm,
      style,
    }),

  generateFingerBox: (params: {
    widthMm: number;
    depthMm: number;
    heightMm: number;
    thicknessMm: number;
    fingerWidthMm: number;
    kerfMm: number;
    openTop: boolean;
  }) => invoke<VectorSubpath[]>("generate_finger_box", params),

  resumeJobFromLine: (startLine: number) =>
    invoke<ResumeBuildResult>("resume_job_from_line", { startLine }),

  generateQrCodePaths: (params: {
    content: string;
    sizeMm: number;
    ecLevel: string;
    kerfShrinkMm: number;
  }) => invoke<VectorSubpath[]>("generate_qr_code_paths", params),

  generateCode128Paths: (params: {
    content: string;
    widthMm: number;
    heightMm: number;
    kerfShrinkMm: number;
  }) => invoke<VectorSubpath[]>("generate_code128_paths", params),

  generateLivingHinge: (params: {
    widthMm: number;
    heightMm: number;
    pitchMm: number;
    cutLenMm: number;
    bridgeMm: number;
    pattern: "straight" | "wave" | "diamond";
  }) => invoke<VectorSubpath[]>("generate_living_hinge", params),

  generateJigFrame: (params: {
    paths: VectorSubpath[];
    marginMm: number;
    clearanceMm: number;
  }) => invoke<JigResult>("generate_jig_frame", params),

  startLanDashboard: (port?: number, bindAll = false) =>
    invoke<LanDashboardInfo>("start_lan_dashboard", { port, bindAll }),

  stopLanDashboard: () => invoke<void>("stop_lan_dashboard"),

  getLanDashboardInfo: () => invoke<LanDashboardInfo>("get_lan_dashboard_info"),

  probeZGrbl: (maxTravelMm: number, feedMmMin: number, plateThicknessMm: number) =>
    invoke<void>("probe_z_grbl", { maxTravelMm, feedMmMin, plateThicknessMm }),

  generateWeedingPaths: (
    paths: VectorSubpath[],
    marginMm: number,
    hLines: number,
    vLines: number,
    clearanceMm = 1.0,
  ) =>
    invoke<VectorSubpath[]>("generate_weeding_paths", {
      paths,
      marginMm,
      hLines,
      vLines,
      clearanceMm,
    }),

  generateVinylRegistrationMarks: (
    paths: VectorSubpath[],
    marginMm: number,
    sizeMm: number,
    shapeKind: "square" | "diamond" | "cross_box",
    fourCorners: boolean,
  ) =>
    invoke<VectorSubpath[]>("generate_vinyl_registration_marks", {
      paths,
      marginMm,
      sizeMm,
      shapeKind,
      fourCorners,
    }),

  generateVinylTestCut: (sizeMm: number) =>
    invoke<VectorSubpath[]>("generate_vinyl_test_cut", { sizeMm }),

  sendHpglDirect: (
    endpoint: string,
    baudRate: number,
    shapes: CanvasShape[],
    layers: LayerConfig[],
    machine: MachineConfig,
    dryRun: boolean,
  ) =>
    invoke<{
      commandCount: number;
      bytesSent: number;
      dryRun: boolean;
      target: string;
      previewHead: string[];
      previewTail: string[];
    }>("send_hpgl_direct", {
      endpoint,
      baudRate,
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
      dryRun,
    }),

  planVinylTiling: (req: {
    paths: VectorSubpath[];
    sheetWidthMm: number;
    sheetHeightMm: number;
    overlapMm: number;
    addRegMarks: boolean;
    skipEmpty: boolean;
  }) =>
    invoke<{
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
    }>("plan_vinyl_tiling", { req }),

  exportTiledSheetsSvg: (
    dirPath: string,
    baseName: string,
    req: {
      paths: VectorSubpath[];
      sheetWidthMm: number;
      sheetHeightMm: number;
      overlapMm: number;
      addRegMarks: boolean;
      skipEmpty: boolean;
    },
  ) => invoke<string[]>("export_tiled_sheets_svg", { dirPath, baseName, req }),

  generatePrintCutSheet: (req: {
    pageWidthMm: number;
    pageHeightMm: number;
    markInsetMm: number;
    markBottomInsetMm?: number;
    markLengthMm: number;
    markThicknessMm: number;
    compactMarks: boolean;
    markStyle?: "silhouette_3" | "four_corner";
    bleedMm: number;
    placementMode?: "preserve" | "center" | "top_left";
    offsetXMm?: number;
    offsetYMm?: number;
    shapeOffsets?: Record<string, [number, number]>;
    sheetOriginXMm?: number;
    sheetOriginTopYMm?: number;
    hideCutLinesOnPrint?: boolean;
    pixelBleedEnabled?: boolean;
    shapes: CanvasShape[];
    layers: LayerConfig[];
  }) =>
    invoke<{
      svgContent: string;
      pageWidthMm: number;
      pageHeightMm: number;
      artBoundsMm: [number, number, number, number];
      safeAreaMm: [number, number, number, number];
      fitScale: number;
      regmarkBoxMm: [number, number, number, number];
      marks: Array<[number, number, number, number]>;
      forbiddenZonesMm: Array<[number, number, number, number]>;
      zoneWarnings: string[];
      placedShapes: Array<{
        shapeId: string;
        layerId: string;
        groupId: string | null;
        color: string;
        boundsMm: [number, number, number, number];
        paths: VectorSubpath[];
        bleedPaths: VectorSubpath[];
      }>;
      placedImages: Array<{
        shapeId: string;
        layerId: string;
        groupId: string | null;
        boundsMm: [number, number, number, number];
        rotationDeg: number;
        dataUrl: string;
        bleedMm: number;
      }>;
      markCount: number;
      bleedPathCount: number;
    }>("generate_print_cut_sheet", {
      req: {
        ...req,
        shapes: stripShapeUiFieldsForPrint(req.shapes),
        layers: stripLayerUiFields(req.layers),
      },
    }),

  exportPrintCutSheet: (
    path: string,
    format: "svg" | "png" | "pdf",
    dpi: number,
    req: {
      pageWidthMm: number;
      pageHeightMm: number;
      markInsetMm: number;
      markBottomInsetMm?: number;
      markLengthMm: number;
      markThicknessMm: number;
      compactMarks: boolean;
      markStyle?: "silhouette_3" | "four_corner";
      bleedMm: number;
      placementMode?: "preserve" | "center" | "top_left";
      offsetXMm?: number;
      offsetYMm?: number;
      shapeOffsets?: Record<string, [number, number]>;
      sheetOriginXMm?: number;
      sheetOriginTopYMm?: number;
      hideCutLinesOnPrint?: boolean;
      pixelBleedEnabled?: boolean;
      shapes: CanvasShape[];
      layers: LayerConfig[];
    },
  ) =>
    invoke<number>("export_print_cut_sheet", {
      path,
      format,
      dpi,
      req: {
        ...req,
        shapes: stripShapeUiFieldsForPrint(req.shapes),
        layers: stripLayerUiFields(req.layers),
      },
    }),

  detectCameraPageCorners: (imageBase64: string) =>
    invoke<Array<[number, number]>>("detect_camera_page_corners", { imageBase64 }),

  listPlotterCatalog: () =>
    invoke<
      Array<{
        id: string;
        name: string;
        vendor: string;
        protocol: "hpgl" | "gpgl" | "dmpl" | "servo" | "z_axis";
        dialect?: string;
        cutWidthMm: number;
        cutLengthMm: number;
        rollFeed: boolean;
        forceMin: number;
        forceMax: number;
        speedMaxMmS: number;
        speedStepsMax?: number;
        bladeOffsetMm: number;
        defaultBaud: number;
        defaultTcpPort: number;
        usbVid?: number | null;
        usbPid?: number | null;
        toolHolders?: number;
        quadRegmarks?: boolean;
        mats?: string[];
        tools?: string[];
        notes: string;
      }>
    >("list_plotter_catalog"),

  getVinylMediaPresets: () =>
    invoke<
      Array<{
        id: string;
        name: string;
        category: string;
        toolHolder: 1 | 2;
        toolKind: string;
        autobladeDepth: number;
        force: number;
        speed: number;
        passes: number;
        closedOvercutMm: number;
        lineOvercutMm: number;
        mirrorRecommended: boolean;
        trackEnhancing: boolean;
        matRecommended: string;
        notes: string;
      }>
    >("get_vinyl_media_presets"),

  discoverSilhouetteCutters: () =>
    invoke<
      Array<{
        id: string;
        name: string;
        transportKind: "usbprint" | "ble" | "serial" | "mock";
        endpoint: string;
        vid: number | null;
        pid: number | null;
        matchedModelId: string | null;
      }>
    >("discover_silhouette_cutters"),

  querySilhouetteCutter: (endpoint: string) =>
    invoke<{
      endpoint: string;
      firmware: string;
      statusCode: string;
      statusLabel: string;
      holder1Code: number | null;
      holder1Label: string;
      holder2Code: number | null;
      holder2Label: string;
    }>("query_silhouette_cutter", { endpoint }),

  buildSilhouetteDryRun: (request: {
    modelId: string;
    matId: string;
    mediaWidthMm: number;
    mediaHeightMm: number;
    defaultForce: number;
    defaultSpeed: number;
    cutOrder: "roller" | "speed" | "none";
    interiorFirst: boolean;
    mirrorHorizontal: boolean;
    weldOnCut: boolean;
    closedOvercutMm: number;
    lineOvercutMm: number;
    trackEnhancing: boolean;
    regmarks?: {
      widthMm: number;
      lengthMm: number;
      leftMm: number;
      topMm: number;
      autoSearch: boolean;
      quad: boolean;
      markLengthMm?: number;
      markThicknessMm?: number;
    } | null;
    printCal?: {
      offsetXMm: number;
      offsetYMm: number;
      scaleXPct: number;
      scaleYPct: number;
    } | null;
    shapes: CanvasShape[];
    layers: LayerConfig[];
  }) =>
    invoke<SilhouetteDryRunResult>("build_silhouette_dry_run", {
      request: {
        ...request,
        shapes: stripShapeUiFields(request.shapes),
        layers: stripLayerUiFields(request.layers),
      },
    }),

  cancelSilhouetteJob: () => invoke<void>("cancel_silhouette_job"),

  onSilhouetteJobProgress: (cb: (progress: SilhouetteJobProgress) => void): Promise<UnlistenFn> =>
    listen<SilhouetteJobProgress>("silhouette-job-progress", (ev) => cb(ev.payload)),

  sendSilhouetteJob: (
    endpoint: string,
    request: {
      modelId: string;
      matId: string;
      mediaWidthMm: number;
      mediaHeightMm: number;
      defaultForce: number;
      defaultSpeed: number;
      cutOrder: "roller" | "speed" | "none";
      interiorFirst: boolean;
      mirrorHorizontal: boolean;
      weldOnCut: boolean;
      closedOvercutMm: number;
      lineOvercutMm: number;
      trackEnhancing: boolean;
      regmarks?: {
        widthMm: number;
        lengthMm: number;
        leftMm: number;
        topMm: number;
        autoSearch: boolean;
        quad: boolean;
        markLengthMm?: number;
        markThicknessMm?: number;
      } | null;
      printCal?: {
        offsetXMm: number;
        offsetYMm: number;
        scaleXPct: number;
        scaleYPct: number;
      } | null;
      shapes: CanvasShape[];
      layers: LayerConfig[];
    },
  ) =>
    invoke<number>("send_silhouette_job", {
      endpoint,
      request: {
        ...request,
        shapes: stripShapeUiFields(request.shapes),
        layers: stripLayerUiFields(request.layers),
      },
    }),

  sendSilhouetteCalibrationTest: (
    endpoint: string,
    modelId: string,
    matId: string,
    mediaWidthMm: number,
    mediaHeightMm: number,
  ) =>
    invoke<number>("send_silhouette_calibration_test", {
      endpoint,
      modelId,
      matId,
      mediaWidthMm,
      mediaHeightMm,
    }),

  extractStickerContours: (req: {
    filePath: string;
    targetXMm: number;
    targetYMm: number;
    targetWidthMm: number;
    targetHeightMm: number;
    rotationDeg: number;
    bgThreshold?: number;
    borderOffsetMm: number;
    dieCutEnabled: boolean;
    dieCutExtraMm: number;
    removeHoles: boolean;
    crop?: ImageCropRect;
  }) =>
    invoke<{
      kissCutPaths: VectorSubpath[];
      dieCutPaths: VectorSubpath[];
      usedAlpha: boolean;
      contourCount: number;
    }>("extract_sticker_contours", { req }),

  exportPrinterCalibrationPdf: (
    path: string,
    pageW: number,
    pageH: number,
    markStyle: "silhouette_3" | "four_corner",
    dpi = 150,
  ) =>
    invoke<number>("export_printer_calibration_pdf", {
      path,
      pageW,
      pageH,
      markStyle,
      dpi,
    }),

  sendPrinterCalibrationCut: (
    endpoint: string,
    modelId: string,
    matId: string,
    pageW: number,
    pageH: number,
    markStyle: "silhouette_3" | "four_corner",
  ) =>
    invoke<number>("send_printer_calibration_cut", {
      endpoint,
      modelId,
      matId,
      pageW,
      pageH,
      markStyle,
    }),

  exportPlotterFile: (
    path: string,
    protocol: "hpgl" | "gpgl" | "dmpl",
    shapes: CanvasShape[],
    layers: LayerConfig[],
    machine: MachineConfig,
  ) =>
    invoke<number>("export_plotter_file", {
      path,
      protocol,
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
    }),

  sendPlotterDirect: (
    protocol: "hpgl" | "gpgl" | "dmpl",
    endpoint: string,
    baudRate: number,
    shapes: CanvasShape[],
    layers: LayerConfig[],
    machine: MachineConfig,
    dryRun: boolean,
  ) =>
    invoke<{
      commandCount: number;
      bytesSent: number;
      dryRun: boolean;
      target: string;
      previewHead: string[];
      previewTail: string[];
    }>("send_plotter_direct", {
      protocol,
      endpoint,
      baudRate,
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
      dryRun,
    }),

  generateSketchFill: (req: {
    paths: VectorSubpath[];
    pattern: "lines" | "cross_hatch" | "grid" | "concentric" | "spiral" | "stipple_grid";
    spacingMm: number;
    angleDeg: number;
    insetMm: number;
  }) =>
    invoke<{ paths: VectorSubpath[]; lineCount: number }>("generate_sketch_fill", { req }),

  generateRhinestoneTemplate: (req: {
    paths: VectorSubpath[];
    stoneSize: "ss6" | "ss8" | "ss10" | "ss12" | "ss16" | "ss20" | "ss30" | "custom";
    customStoneMm?: number;
    spacingMm: number;
    layout: "outline" | "fill" | "outline_fill";
    pattern: "hex" | "grid";
  }) =>
    invoke<{ paths: VectorSubpath[]; stoneCount: number; stoneDiameterMm: number }>(
      "generate_rhinestone_template",
      { req },
    ),

  exportHpglFile: (
    path: string,
    shapes: CanvasShape[],
    layers: LayerConfig[],
    machine: MachineConfig,
  ) =>
    invoke<number>("export_hpgl_file", {
      path,
      shapes: stripShapeUiFields(shapes),
      layers: stripLayerUiFields(layers),
      machine,
    }),

  generateMaterialTest: (request: MaterialTestRequest) =>
    invoke<GeneratedPatternPayload>("generate_material_test", { request }),

  generateFocusTest: (request: FocusTestRequest) =>
    invoke<GeneratedPatternPayload>("generate_focus_test", { request }),

  generateIntervalTest: (request: IntervalTestRequest) =>
    invoke<GeneratedPatternPayload>("generate_interval_test", { request }),

  onStatus: (cb: (status: GrblStatus) => void): Promise<UnlistenFn> =>
    listen<GrblStatus>("grbl-status", (e) => cb(e.payload)),

  onConsole: (cb: (entry: ConsoleEvent) => void): Promise<UnlistenFn> =>
    listen<ConsoleEvent>("grbl-console", (e) => cb(e.payload)),

  onStreamProgress: (cb: (p: StreamProgress) => void): Promise<UnlistenFn> =>
    listen<StreamProgress>("grbl-stream-progress", (e) => cb(e.payload)),

  onSettings: (cb: (s: GrblSettings) => void): Promise<UnlistenFn> =>
    listen<GrblSettings>("grbl-settings", (e) => cb(e.payload)),

  onError: (cb: (msg: string) => void): Promise<UnlistenFn> =>
    listen<string>("grbl-error", (e) => cb(e.payload)),

  onDisconnected: (cb: (d: DisconnectEvent) => void): Promise<UnlistenFn> =>
    listen<DisconnectEvent>("grbl-disconnected", (e) => cb(e.payload)),

  getTrayInfo: () => invoke<TrayInfo>("get_tray_info"),

  setCloseToTray: (enabled: boolean) => invoke<void>("set_close_to_tray", { enabled }),

  setAutostartEnabled: (enabled: boolean) =>
    invoke<boolean>("set_autostart_enabled", { enabled }),

  syncTrayStatus: (statusText: string, tooltipText: string) =>
    invoke<void>("sync_tray_status", { statusText, tooltipText }),

  openDataFolder: () => invoke<string>("open_data_folder"),

  openFileInSystem: (path: string) => invoke<void>("open_file_in_system", { path }),

  quitAppConfirmed: () => invoke<void>("quit_app_confirmed"),

  onTrayVisibility: (cb: (visible: boolean) => void): Promise<UnlistenFn> =>
    listen<boolean>("app-tray-visibility", (e) => cb(e.payload)),
};
