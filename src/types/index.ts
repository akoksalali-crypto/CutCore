export interface Position {
  x: number;
  y: number;
  z: number;
}

export interface PortInfo {
  name: string;
  description: string;
}

export interface WifiGrblDevice {
  host: string;
  port: number;
  hostname?: string | null;
  firmware: string;
  status?: string | null;
}

export interface GrblStatus {
  state: string;
  substate: number | null;
  mpos: Position;
  wpos: Position;
  wco: Position;
  feed: number;
  spindle: number;
  feed_override?: number;
  rapid_override?: number;
  spindle_override?: number;
  connected: boolean;
  simulated: boolean;
  legacy_09?: boolean;
  hybrid_firmware?: boolean;
}

export interface GrblSettings {
  s_max: number;
  laser_mode: boolean | null;
  soft_limits?: boolean | null;
  hard_limits?: boolean | null;
  homing_enabled?: boolean | null;
  homing_dir_mask?: number | null;
  homing_feed?: number | null;
  homing_seek?: number | null;
  homing_pull_off?: number | null;
  s_min?: number | null;
  steps_per_mm_x?: number | null;
  steps_per_mm_y?: number | null;
  steps_per_mm_z?: number | null;
  max_travel_x?: number | null;
  max_travel_y?: number | null;
  max_travel_z?: number | null;
  max_rate_x?: number | null;
  max_rate_y?: number | null;
  max_rate_z?: number | null;
  accel_x?: number | null;
  accel_y?: number | null;
  accel_z?: number | null;
}

export interface StreamProgress {
  active: boolean;
  paused: boolean;
  sent_lines: number;
  acked_lines: number;
  total_lines: number;
  percent: number;
  last_error: string | null;
}

export interface ConsoleEvent {
  direction: "tx" | "rx" | "sys" | "err" | string;
  message: string;
}

export interface ConsoleEntry {
  id: number;
  timestamp: string;
  direction: "tx" | "rx" | "sys" | "err" | string;
  message: string;
}

export interface DisconnectEvent {
  reason: string;
  unexpected: boolean;
}

export interface BoundsMm {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface JobSummary {
  lineCount: number;
  shapeCount: number;
  cutDistanceMm: number;
  travelDistanceMm: number;
  estimatedDurationSec: number;
  cutDurationSec?: number;
  travelDurationSec?: number;
  accelDurationSec?: number;
  bounds: BoundsMm;
  sMaxUsed: number;
  sampleHead: string[];
  sampleTail: string[];
  warnings?: string[];
}

export interface PreviewSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 0 = G0 boş hareket, 1..=255 = lazer gücü */
  power: number;
  endTimeSec: number;
  /** CNC Z derinliği (mm, negatif = malzeme içi) */
  zDepth?: number;
  /** Karşılık gelen 1-tabanlı G-code satır numarası */
  gcodeLine?: number;
}

export interface JobPreviewPayload {
  summary: JobSummary;
  segments: PreviewSegment[];
  workWidthMm: number;
  workHeightMm: number;
  downsampled: boolean;
  machineOrigin?: MachineOrigin;
  /** `startFrom` modunun tuvalden makine koordinatına uyguladığı [dx, dy] mm kaydırma */
  jobOffsetMm?: [number, number];
}

export type MachineOrigin = "bottom_left" | "top_left" | "bottom_right" | "top_right";
export type StartFromMode = "absolute" | "user_origin" | "current_position";
export type JobOriginAnchor = "bl" | "bc" | "br" | "ml" | "mc" | "mr" | "tl" | "tc" | "tr";
export type FinishMode = "return_origin" | "stay" | "park";
export type WcsCode = "G54" | "G55" | "G56" | "G57" | "G58" | "G59";
export type OptimizationOrderBy = "layer" | "group" | "priority";
export type FrameMode = "box" | "hull";
export type RealtimeOverrideAction =
  | "feed_reset"
  | "feed_plus_10"
  | "feed_minus_10"
  | "feed_plus_1"
  | "feed_minus_1"
  | "power_reset"
  | "power_plus_10"
  | "power_minus_10"
  | "power_plus_1"
  | "power_minus_1";

export interface OptimizationSettings {
  cutInnerFirst: boolean;
  removeOverlappingLines: boolean;
  overlapToleranceMm: number;
  orderBy: OptimizationOrderBy;
  reduceTravel: boolean;
  hideBacklash: boolean;
}

export interface ScanningOffsetEntry {
  speedMmMin: number;
  lineShiftMm: number;
}

export interface DeviceProfile {
  id: string;
  name: string;
  settings: MachineSettings;
}

export interface SavedPosition {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface GcodeMacro {
  id: string;
  name: string;
  lines: string[];
}

export interface CameraCalibration {
  homography: number[] | null;
  radialK1: number;
  shiftXMm: number;
  shiftYMm: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  showOverlay: boolean;
  deviceId: string;
}

export type MachineMode = "laser" | "cnc" | "vinyl_plotter" | "drawbot";
export type AirAssistCmd = "M8" | "M7";
export type TransferMode = "buffered" | "synchronous";
export type VinylMechanism = "servo" | "z_axis" | "hpgl" | "gpgl" | "dmpl";
export type SilhouetteToolKind =
  | "autoblade"
  | "ratchet"
  | "deep-cut"
  | "kraft"
  | "rotary"
  | "punch"
  | "pen"
  | "heat-pen"
  | "emboss";
export type SilhouetteCutAction = "cut" | "pop_out" | "score" | "sketch" | "stipple";
export type CncOpMode =
  | "profile_outside"
  | "profile_inside"
  | "profile_on"
  | "pocket"
  | "drill"
  | "vcarve";

export interface VinylPlotterConfig {
  mechanism: VinylMechanism;
  penUpVal: number;
  penDownVal: number;
  penDwellSec: number;
  bladeOffsetMm: number;
  swivelMinAngleDeg: number;
  outputHpgl: boolean;
  overcutMm?: number;
  hpglForceGf?: number;
  mirrorHorizontal?: boolean;
  hpglEndpoint?: string;
  printCalOffsetXMm?: number;
  printCalOffsetYMm?: number;
  printCalScaleXPct?: number;
  printCalScaleYPct?: number;
}

export interface CncGlobalConfig {
  safeZMm: number;
  maxRpm: number;
  probePlateMm: number;
}

export interface CncToolPreset {
  id: string;
  name: string;
  diameterMm: number;
  stepdownMm: number;
  feedMmMin: number;
  plungeMmMin: number;
  rpm: number;
  vbitAngleDeg?: number;
}

export interface MachineSettings {
  workWidthMm: number;
  workHeightMm: number;
  machineOrigin: MachineOrigin;
  startFrom: StartFromMode;
  jobOrigin: JobOriginAnchor;
  userOriginMm: [number, number];
  finishMode: FinishMode;
  finishPosMm: [number, number];
  autoHomeOnConnect: boolean;
  wcs: WcsCode;
  optimization: OptimizationSettings;
  scanningOffsets: ScanningOffsetEntry[];
  customStartGcode: string;
  customEndGcode: string;
  enableArcFitting?: boolean;
  arcToleranceMm?: number;
  autoZFocusEnabled?: boolean;
  materialThicknessMm?: number;
  focusZOffsetMm?: number;
  machineMode?: MachineMode;
  rapidFeedMmMin?: number;
  accelXMmS2?: number;
  accelYMmS2?: number;
  sMax?: number;
  pointerOffsetEnabled?: boolean;
  pointerOffsetXMm?: number;
  pointerOffsetYMm?: number;
  fastWhitespaceEnabled?: boolean;
  fastWhitespaceSpeedMmMin?: number;
  airAssistCmd?: AirAssistCmd;
  relativeZOnly?: boolean;
  enableFireButton?: boolean;
  firePowerPercent?: number;
  laserOnWhenFraming?: boolean;
  defaultBaudRate?: number;
  enableDtr?: boolean;
  defaultConnectionType?: "serial" | "tcp";
  defaultTcpHost?: string;
  defaultTcpPort?: number;
  transferMode?: TransferMode;
  vinyl?: VinylPlotterConfig;
  drawbot?: DrawbotSettings;
  cnc?: CncGlobalConfig;
  cameraCalibration?: CameraCalibration;
}

export interface DrawbotSettings {
  mechanism: "servo" | "z_axis";
  penUpVal: number;
  penDownVal: number;
  penUpDelayMs: number;
  penDownDelayMs: number;
  penDownFeedMmMin: number;
  multiPenPause: boolean;
  penChangeParkMm: [number, number];
  lineMergeTolMm: number;
}

export type LayerMode = "line" | "fill" | "offset_fill" | "fill_line";
export type CutDirection = "auto" | "cw" | "ccw";
export type FillGroupMode = "all" | "group" | "individual";
export type UnitSystem = "mm" | "in";
export type SpeedUnit = "mm_min" | "mm_sec";
export type RefOrigin9 = "bl" | "bc" | "br" | "ml" | "mc" | "mr" | "tl" | "tc" | "tr";

export interface RulerGuide {
  id: string;
  axis: "x" | "y";
  posMm: number;
}

export interface CrosshairRuler {
  id: string;
  xMm: number;
  yMm: number;
}

export interface LabelGridSettings {
  enabled: boolean;
  cellWidthMm: number;
  cellHeightMm: number;
  gapXMm: number;
  gapYMm: number;
  marginLeftMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  cornerRadiusMm: number;
  safeMarginMm: number;
  snapToCells: boolean;
  disabledCells: string[];
}

export interface LabelGridPreset {
  id: string;
  name: string;
  pageWidthMm: number;
  pageHeightMm: number;
  cellWidthMm: number;
  cellHeightMm: number;
  gapXMm: number;
  gapYMm: number;
  marginLeftMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  cornerRadiusMm: number;
  safeMarginMm: number;
  builtin?: boolean;
}

export interface SubLayerConfig {
  mode: LayerMode;
  speedMmMin: number;
  powerPercent: number;
  passes: number;
  lineIntervalMm?: number;
  fillAngleDeg?: number;
  crossHatch?: boolean;
  fillOverscanMm?: number;
  kerfOffsetMm?: number;
  airAssist?: boolean;
  constantPower?: boolean;
  zStepPerPassMm?: number;
  perforationEnabled?: boolean;
  perforationCutMm?: number;
  perforationSkipMm?: number;
}

export interface MachineConfig {
  workWidthMm: number;
  workHeightMm: number;
  sMax: number;
  rotaryEnabled?: boolean;
  rotaryDiameterMm?: number;
  rotaryMmPerRotation?: number;
  printCutEnabled?: boolean;
  printCutDesignP1?: [number, number];
  printCutDesignP2?: [number, number];
  printCutMachineP1?: [number, number];
  printCutMachineP2?: [number, number];
  printCutScale?: boolean;
  machineOrigin?: MachineOrigin;
  startFrom?: StartFromMode;
  jobOrigin?: JobOriginAnchor;
  userOriginMm?: [number, number];
  currentPosMm?: [number, number];
  finishMode?: FinishMode;
  finishPosMm?: [number, number];
  wcs?: WcsCode;
  optimization?: OptimizationSettings;
  scanningOffsets?: ScanningOffsetEntry[];
  customStartGcode?: string;
  customEndGcode?: string;
  enableArcFitting?: boolean;
  arcToleranceMm?: number;
  autoZFocusEnabled?: boolean;
  materialThicknessMm?: number;
  focusZOffsetMm?: number;
  machineMode?: MachineMode;
  rapidFeedMmMin?: number;
  accelXMmS2?: number;
  accelYMmS2?: number;
  pointerOffsetEnabled?: boolean;
  pointerOffsetXMm?: number;
  pointerOffsetYMm?: number;
  fastWhitespaceEnabled?: boolean;
  fastWhitespaceSpeedMmMin?: number;
  airAssistCmd?: AirAssistCmd;
  relativeZOnly?: boolean;
  vinyl?: VinylPlotterConfig;
  drawbot?: DrawbotSettings;
  cnc?: CncGlobalConfig;
}

export interface LayerConfig {
  id: string;
  name: string;
  color: string;
  swatchColor: string;
  mode: LayerMode;
  speedMmMin: number;
  powerPercent: number;
  passes: number;
  visible: boolean;
  output: boolean;
  lineIntervalMm?: number;
  fillAngleDeg?: number;
  crossHatch?: boolean;
  kerfOffsetMm?: number;
  tabsEnabled?: boolean;
  tabSpacingMm?: number;
  tabSizeMm?: number;
  leadInMm?: number;
  leadOutMm?: number;
  leadAngleDeg?: number;
  overcutMm?: number;
  cutDirection?: CutDirection;
  airAssist?: boolean;
  constantPower?: boolean;
  zStepPerPassMm?: number;
  isToolLayer?: boolean;
  fillOverscanMm?: number;
  perforationEnabled?: boolean;
  perforationCutMm?: number;
  perforationSkipMm?: number;
  fillGroupMode?: FillGroupMode;
  subLayers?: SubLayerConfig[];
  rampEnabled?: boolean;
  rampLengthMm?: number;
  rampOuterPowerPct?: number;
  leadInType?: "line" | "arc";
  tabExcludeCorners?: boolean;
  tabPowerPercent?: number;
  bladeOffsetOverrideMm?: number;
  penSwapPause?: boolean;
  vinylToolHolder?: 1 | 2;
  vinylToolKind?: SilhouetteToolKind;
  vinylCutAction?: SilhouetteCutAction;
  vinylAutobladeDepth?: number;
  vinylForce?: number;
  vinylSpeed?: number;
  cncOp?: CncOpMode;
  cncToolDiameterMm?: number;
  cncCutDepthMm?: number;
  cncStepdownMm?: number;
  cncPlungeFeedMmMin?: number;
  cncSpindleRpm?: number;
  cncRampPlunge?: boolean;
  cncTabHeightMm?: number;
  cncFinishingAllowanceMm?: number;
  cncVbitAngleDeg?: number;
}

export interface MaterialPreset {
  id: string;
  category: string;
  name: string;
  thicknessMm: number;
  mode: LayerMode;
  speedMmMin: number;
  powerPercent: number;
  passes: number;
  lineIntervalMm?: number;
  fillAngleDeg?: number;
  crossHatch?: boolean;
  kerfOffsetMm?: number;
  airAssist?: boolean;
  constantPower?: boolean;
  zStepPerPassMm?: number;
  notes?: string;
  builtin?: boolean;
}

export interface RotarySettings {
  enabled: boolean;
  diameterMm: number;
  mmPerRotation: number;
}

export interface PrintCutSettings {
  enabled: boolean;
  designP1: [number, number];
  designP2: [number, number];
  machineP1: [number, number];
  machineP2: [number, number];
  scale: boolean;
}

export interface MaterialTestRequest {
  rows: number;
  cols: number;
  minSpeed: number;
  maxSpeed: number;
  minPower: number;
  maxPower: number;
  boxSizeMm: number;
  gapMm: number;
  mode: "fill" | "line";
  lineIntervalMm: number;
  originX: number;
  originY: number;
}

export interface FocusTestRequest {
  lines: number;
  lengthMm: number;
  spacingMm: number;
  speedMmMin: number;
  powerPercent: number;
  originX: number;
  originY: number;
}

export interface IntervalTestRequest {
  count: number;
  minIntervalMm: number;
  maxIntervalMm: number;
  boxWidthMm: number;
  boxHeightMm: number;
  gapMm: number;
  speedMmMin: number;
  powerPercent: number;
  originX: number;
  originY: number;
}

export interface GeneratedPatternPayload {
  layers: Array<Omit<LayerConfig, "swatchColor">>;
  shapes: CanvasShape[];
  summaryText: string;
}

export type ToolMode =
  | "select"
  | "text"
  | "rect"
  | "circle"
  | "line"
  | "arc"
  | "polygon"
  | "pen"
  | "freehand"
  | "edit_nodes"
  | "radius"
  | "start_point"
  | "tabs"
  | "virtual_delete"
  | "knife"
  | "smart_fill"
  | "measure"
  | "laser_pos";

export type ArcDrawMode = "3pt" | "center";

export type ToolbarId =
  | "cad_file"
  | "cad_vector"
  | "cad_cam"
  | "cad_arrange"
  | "properties"
  | "tools"
  | "layers";
export type DockZone = "top" | "bottom" | "left" | "right" | "floating";

export interface ToolbarLayoutItem {
  zone: DockZone;
  row?: number;
  order: number;
  x: number;
  y: number;
  floatOrientation: "horizontal" | "vertical";
}

export type WorkspaceLayout = Record<ToolbarId, ToolbarLayoutItem>;

export type CanvasRenderMode = "wireframe" | "filled_smooth" | "filled_solid";

export type AppLanguage = "tr" | "en";
export type ConnectionType = "serial" | "tcp";

export interface RecentProjectEntry {
  path: string;
  name: string;
  savedAt: number;
}

export interface AppSettings {
  toolbarIconScale: number;
  uiFontScale: number;
  showToolbarLabels: boolean;
  canvasRenderMode: CanvasRenderMode;
  showFillHatch: boolean;
  dimNonOutputLayers: boolean;
  unitSystem: UnitSystem;
  speedUnit: SpeedUnit;
  language: AppLanguage;
  closeToTray?: boolean;
}

export interface TrayInfo {
  enabled: boolean;
  closeToTray: boolean;
  autostartEnabled: boolean;
  dataDir: string;
}

export type BooleanOp = "weld" | "union" | "subtract" | "intersect" | "xor";

export type OffsetJoin = "round" | "miter" | "bevel";

export interface BooleanAssistantResult {
  union: VectorSubpath[];
  subtract: VectorSubpath[];
  subtractBa?: VectorSubpath[];
  intersect: VectorSubpath[];
  xor: VectorSubpath[];
}

export interface TextToVectorRequest {
  text: string;
  fontFamily: string;
  heightMm: number;
  bold: boolean;
  italic: boolean;
  letterSpacingMm: number;
  lineSpacing: number;
  align: "left" | "center" | "right";
  weld: boolean;
  curvePath: VectorSubpath | null;
}

export interface TextVectorResult {
  paths: VectorSubpath[];
  widthMm: number;
  heightMm: number;
}

export type TraceMode = "contour" | "color_layers" | "centerline";
export type ColorStackMode = "cutout" | "stacked";

export interface TraceImageRequest {
  path: string;
  targetWidthMm: number;
  threshold: number;
  invert: boolean;
  smoothMm: number;
  minAreaPx: number;
  removeSpeckles: boolean;
  mode?: TraceMode;
  autoThreshold?: boolean;
  thresholdLow?: number;
  denoiseLevel?: number;
  fitBezier?: boolean;
  cornerAngleDeg?: number;
  colorCount?: number;
  ignoreBackground?: boolean;
  colorStackMode?: ColorStackMode;
  spurPrunePx?: number;
  highQuality?: boolean;
  crop?: ImageCropRect;
}

export interface TraceLayerOutput {
  id: string;
  name: string;
  colorHex: string;
  svgPathD: string;
  paths: VectorSubpath[];
  contourCount: number;
  pointCount: number;
  areaRatio: number;
}

export interface TraceImageResult {
  paths: VectorSubpath[];
  widthMm: number;
  heightMm: number;
  contourCount: number;
  pointCount: number;
  effectiveThreshold: number;
  layers: TraceLayerOutput[];
  svgDocument: string;
}

export interface CutShapesResult {
  inside: VectorSubpath[];
  outside: VectorSubpath[];
}

export type AlignKind =
  | "left"
  | "centerX"
  | "right"
  | "top"
  | "centerY"
  | "bottom"
  | "workbed";

export interface SnapSettings {
  enabled: boolean;
  grid: boolean;
  objects: boolean;
  gridMm: number;
}

export type ImageDitherMode =
  | "floyd_steinberg"
  | "jarvis"
  | "stucki"
  | "atkinson"
  | "ordered"
  | "halftone"
  | "threshold"
  | "grayscale"
  | "pass_through";

export type BezierNodeMode = "cusp" | "smooth" | "symmetric";

export interface BezierAnchor {
  x: number;
  y: number;
  /** Ankraj noktasına göre bağıl gelen kontrol kolu [dx, dy] (mm) */
  inHandle?: [number, number] | null;
  /** Ankraj noktasına göre bağıl giden kontrol kolu [dx, dy] (mm) */
  outHandle?: [number, number] | null;
  mode: BezierNodeMode;
}

export interface VectorSubpath {
  points: [number, number][];
  closed: boolean;
  customStart?: boolean;
  /** Parametrik kübik Bézier düğümleri (varsa points bundan türetilir) */
  bezierNodes?: BezierAnchor[];
}

export interface ImportedVectorPath {
  id: string;
  points: [number, number][];
  closed: boolean;
  colorHex: string | null;
  layerName: string;
}

export interface ImportedLayerMeta {
  name: string;
  colorHex: string;
  mode: LayerMode;
  speedMmMin: number;
  powerPercent: number;
  minPowerPercent: number;
  passes: number;
  lineIntervalMm: number;
  kerfOffsetMm: number;
  airAssist: boolean;
  output: boolean;
}

export interface ImportedBitmapMeta {
  id: string;
  filePath: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  layerName: string;
  colorHex: string | null;
  dpi: number;
}

export interface ImportResult {
  paths: ImportedVectorPath[];
  widthMm: number;
  heightMm: number;
  skippedEntities: number;
  warnings: string[];
  importedLayers?: ImportedLayerMeta[];
  importedImages?: ImportedBitmapMeta[];
}

export interface ProjectImageAsset {
  id: string;
  filePath: string;
}

export interface LoadedLcoreProject {
  manifestJson: string;
  extractedAssets: Record<string, string>;
}

export interface RectifiedCameraResult {
  overlayDataUrl: string;
  widthPx: number;
  heightPx: number;
}

export interface CleanPathsResult {
  paths: VectorSubpath[];
  removedNodes: number;
}

export interface SampledPathPoint {
  x: number;
  y: number;
  angleDeg: number;
}

export interface GeometryMetrics {
  pathCount: number;
  closedCount: number;
  openCount: number;
  nodeCount: number;
  totalLengthMm: number;
  totalAreaMm2: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  widthMm: number;
  heightMm: number;
}

export interface NestPartInput {
  id: string;
  paths: VectorSubpath[];
  quantity: number;
}

export interface NestPlacement {
  sourceId: string;
  copyIndex: number;
  dx: number;
  dy: number;
  rotationDeg: number;
  placedPaths: VectorSubpath[];
}

export interface NestResult {
  placements: NestPlacement[];
  unplacedCount: number;
  usedWidthMm: number;
  usedHeightMm: number;
  utilizationPct: number;
}

export interface ResumeBuildResult {
  lines: string[];
  effectiveStartLine: number;
  snappedBack: number;
  modalX: number;
  modalY: number;
  modalZ: number;
  modalFeed: number;
  modalPower: number;
}

export interface JigResult {
  outerFrame: VectorSubpath;
  cutouts: VectorSubpath[];
  regHoles: VectorSubpath[];
}

export interface LanDashboardInfo {
  running: boolean;
  port: number;
  pin: string;
  url: string;
  bindAll: boolean;
}

export interface LastInterruptedJob {
  ackedLines: number;
  totalLines: number;
  savedAt: number;
}

export interface ProcessedImageResult {
  id: string;
  previewDataUrl: string;
  widthPx: number;
  heightPx: number;
  targetWidthMm: number;
  targetHeightMm: number;
  naturalWidth: number;
  naturalHeight: number;
}

export type ShapeFillKind = "none" | "solid" | "gradient" | "pattern";

export interface ShapeFillStyle {
  kind: ShapeFillKind;
  /** 0 = tam opak, 100 = tamamen şeffaf */
  transparencyPct?: number;
  colorHex?: string;
  gradientType?: "linear" | "radial";
  gradientColor1?: string;
  gradientColor2?: string;
  gradientAngleDeg?: number;
  patternId?: string;
  patternDataUrl?: string;
  patternScalePct?: number;
  patternAngleDeg?: number;
  patternOffsetXMm?: number;
  patternOffsetYMm?: number;
  patternPreserveAspect?: boolean;
  patternMirrorX?: boolean;
  patternMirrorY?: boolean;
}

export type SketchFillPattern =
  | "none"
  | "lines"
  | "cross_hatch"
  | "grid"
  | "concentric"
  | "spiral"
  | "stipple_grid";

export interface ShapeSketchFill {
  pattern: SketchFillPattern;
  spacingMm: number;
  angleDeg: number;
  insetMm: number;
  localPaths?: VectorSubpath[];
  generatedWidthMm?: number;
  generatedHeightMm?: number;
}

export interface RectShape {
  id: string;
  type: "rect";
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  cornerRadius?: number;
  /** Bağımsız 4 köşe yarıçapı (ekran görünümü: `[sol-üst, sağ-üst, sağ-alt, sol-alt]`). */
  cornerRadii?: [number, number, number, number];
  fillStyle?: ShapeFillStyle;
  sketchFill?: ShapeSketchFill;
  groupId?: string;
  cutPriority?: number;
  powerScale?: number;
  manualTabs?: [number, number][];
  locked?: boolean;
}

export interface CircleShape {
  id: string;
  type: "circle";
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  fillStyle?: ShapeFillStyle;
  sketchFill?: ShapeSketchFill;
  groupId?: string;
  cutPriority?: number;
  powerScale?: number;
  manualTabs?: [number, number][];
  locked?: boolean;
}

export interface LineShape {
  id: string;
  type: "line";
  layerId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  groupId?: string;
  cutPriority?: number;
  powerScale?: number;
  manualTabs?: [number, number][];
  locked?: boolean;
}

export interface TextMeta {
  text: string;
  fontFamily: string;
  heightMm: number;
  bold: boolean;
  italic: boolean;
  letterSpacingMm: number;
  lineSpacing: number;
  align: "left" | "center" | "right";
  weld: boolean;
  serialStart?: number;
  serialPad?: number;
  curvePath?: VectorSubpath | null;
  attachedPathShapeId?: string | null;
  pathStartOffsetMm?: number;
  pathNormalOffsetMm?: number;
  pathFlipSide?: boolean;
  pathReverse?: boolean;
  flatPaths?: VectorSubpath[];
  flatWidthMm?: number;
  flatHeightMm?: number;
}

export interface VectorShape {
  id: string;
  type: "vector";
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  origWidth: number;
  origHeight: number;
  paths: VectorSubpath[];
  textMeta?: TextMeta;
  fillStyle?: ShapeFillStyle;
  sketchFill?: ShapeSketchFill;
  groupId?: string;
  cutPriority?: number;
  powerScale?: number;
  manualTabs?: [number, number][];
  locked?: boolean;
}

export interface ImageCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EraseColorOp {
  xNorm: number;
  yNorm: number;
  tolerancePct: number;
  contiguous: boolean;
  featherPx: number;
}

export interface EraseColorResult {
  savedPath: string;
  previewDataUrl: string;
  width: number;
  height: number;
  erasedPixels: number;
}

export interface EditedImageResult {
  savedPath: string;
  previewDataUrl: string;
  width: number;
  height: number;
}

export interface MaskedImageResult {
  savedPath: string;
  previewDataUrl: string;
  width: number;
  height: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

export interface ImageShape {
  id: string;
  type: "image";
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  filePath: string;
  previewDataUrl: string;
  originalPreviewDataUrl?: string;
  showOriginalInLaser?: boolean;
  crop?: ImageCropRect;
  sourceKind?: "file" | "gerber_raster";
  naturalWidth: number;
  naturalHeight: number;
  dpi: number;
  mode: ImageDitherMode;
  brightness: number;
  contrast: number;
  invert: boolean;
  gamma?: number;
  enhanceAmount?: number;
  minPower: number;
  maxPower: number;
  overscanMm: number;
  groupId?: string;
  cutPriority?: number;
  locked?: boolean;
}

export type CanvasShape = RectShape | CircleShape | LineShape | VectorShape | ImageShape;

export interface ToastMessage {
  id: number;
  kind: "error" | "warning" | "info" | "success";
  text: string;
}

export interface ThemePalette {
  bg: string;
  panel: string;
  panelAlt: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  danger: string;
  canvasBg: string;
  gridMinor: string;
  gridMajor: string;
}

export interface ThemePreset {
  id: "cutcore-studio" | "workshop-dark" | "night-carbon" | "laser-amber" | "bright-studio";
  name: string;
  description: string;
  isLight: boolean;
  colors: ThemePalette;
}

export interface ThemeSettings {
  presetId: ThemePreset["id"];
  accentOverride: string | null;
  showGrid: boolean;
  gridContrast: number;
  density: "normal" | "compact";
}

export type PcbLayerRole =
  | "top_copper"
  | "bottom_copper"
  | "top_mask"
  | "bottom_mask"
  | "top_silk"
  | "bottom_silk"
  | "edge_cuts"
  | "drill"
  | "unknown";

export type PcbCamMode = "raster" | "isolation" | "centerline" | "drill";

export type PcbProfile = "uv_dry_film" | "paint_ablation" | "copper_isolation";

export interface PcbLayerSummary {
  id: string;
  fileName: string;
  role: PcbLayerRole;
  format: "gerber" | "excellon";
  defaultMode: PcbCamMode;
  entityCount: number;
  fiducialCount: number;
  fileFunction: string | null;
  filePolarity: string | null;
  mirrorXDefault: boolean;
  warnings: string[];
}

export interface PcbPackageSummary {
  layers: PcbLayerSummary[];
  boardOriginX: number;
  boardOriginY: number;
  boardWidthMm: number;
  boardHeightMm: number;
  hasEdgeCuts: boolean;
  fiducialCount: number;
  warnings: string[];
}

export interface PcbImportLayerSpec {
  id: string;
  enabled: boolean;
  role: PcbLayerRole;
  mode: PcbCamMode;
  mirrorX: boolean;
  invert: boolean;
  dpi: number;
  beamDiameterMm: number;
  passes: number;
  isolationStepMm: number;
  rubout: boolean;
  drillMode: "crosshair" | "circle" | "both";
}

export interface PcbImportRequest {
  sourcePaths: string[];
  layers: PcbImportLayerSpec[];
  includeFiducials: boolean;
  fiducialSizeMm: number;
}

export interface PcbImportedVectorLayer {
  id: string;
  name: string;
  role: string;
  colorHex: string;
  paths: ImportedVectorPath[];
  warnings: string[];
}

export interface PcbImportedRasterLayer {
  id: string;
  name: string;
  role: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  dpi: number;
  widthPx: number;
  heightPx: number;
  previewDataUrl: string;
  warnings: string[];
}

export interface PcbImportOutput {
  boardWidthMm: number;
  boardHeightMm: number;
  vectorLayers: PcbImportedVectorLayer[];
  rasterLayers: PcbImportedRasterLayer[];
  warnings: string[];
}

export interface HexInspectInfo {
  fileName: string;
  byteCount: number;
  pageCount: number;
  minAddr: number;
  maxAddr: number;
  bootloaderSafe: boolean;
}

export interface FirmwareProgressEvent {
  phase: "sync" | "signature" | "write" | "verify" | "done" | string;
  percent: number;
  message: string;
  page: number;
  totalPages: number;
}

export interface FirmwareFlashResult {
  baudUsed: number;
  chipSignature: string;
  chipName: string;
  bytesWritten: number;
  pagesWritten: number;
  verified: boolean;
  durationSec: number;
}

export interface Esp32BinInspectInfo {
  fileName: string;
  byteCount: number;
  validMagic: boolean;
  segmentCount: number;
  crc32Hex: string;
}

export interface Esp32OtaResult {
  host: string;
  port: number;
  endpoint: string;
  httpStatus: number;
  bytesSent: number;
  crc32Hex: string;
  responseSnippet: string;
  durationSec: number;
}

export type DrawbotArtStyle = "squiggle" | "spiral" | "cross_hatch" | "stipple_tsp";

export interface DrawbotArtRequest {
  imageId: string;
  sourceDataUrl?: string;
  widthMm: number;
  heightMm: number;
  style: DrawbotArtStyle;
  lineSpacingMm: number;
  amplitudeMm: number;
  contrast: number;
  invert: boolean;
  maxPoints: number;
}

export interface DrawbotArtResult {
  paths: VectorSubpath[];
  pathCount: number;
  pointCount: number;
  travelMm: number;
  drawMm: number;
}
