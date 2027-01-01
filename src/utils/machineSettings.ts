import type {
  BoundsMm,
  CameraCalibration,
  DeviceProfile,
  FinishMode,
  GcodeMacro,
  JobOriginAnchor,
  MachineConfig,
  MachineOrigin,
  MachineSettings,
  OptimizationOrderBy,
  OptimizationSettings,
  PrintCutSettings,
  RotarySettings,
  SavedPosition,
  ScanningOffsetEntry,
  StartFromMode,
  WcsCode,
} from "../types";

export const MACHINE_SETTINGS_KEY = "cutcore-machine-v1";
export const DEVICE_PROFILES_KEY = "cutcore-devices-v1";
export const SAVED_POSITIONS_KEY = "cutcore-saved-pos-v1";
export const MACROS_KEY = "cutcore-macros-v1";

export const DEFAULT_OPTIMIZATION: OptimizationSettings = {
  cutInnerFirst: true,
  removeOverlappingLines: false,
  overlapToleranceMm: 0.05,
  orderBy: "layer",
  reduceTravel: true,
  hideBacklash: false,
};

export const DEFAULT_MACHINE_SETTINGS: MachineSettings = {
  workWidthMm: 304.8,
  workHeightMm: 304.8,
  machineOrigin: "bottom_left",
  startFrom: "absolute",
  jobOrigin: "bl",
  userOriginMm: [0, 0],
  finishMode: "return_origin",
  finishPosMm: [0, 0],
  autoHomeOnConnect: false,
  wcs: "G54",
  optimization: { ...DEFAULT_OPTIMIZATION },
  scanningOffsets: [],
  customStartGcode: "",
  customEndGcode: "",
  enableArcFitting: false,
  arcToleranceMm: 0.05,
  autoZFocusEnabled: false,
  materialThicknessMm: 0,
  focusZOffsetMm: 0,
  machineMode: "vinyl_plotter",
  rapidFeedMmMin: 6000,
  accelXMmS2: 1500,
  accelYMmS2: 1000,
  sMax: 1000,
  pointerOffsetEnabled: false,
  pointerOffsetXMm: 0,
  pointerOffsetYMm: 0,
  fastWhitespaceEnabled: false,
  fastWhitespaceSpeedMmMin: 6000,
  airAssistCmd: "M8",
  relativeZOnly: false,
  enableFireButton: true,
  firePowerPercent: 0.5,
  laserOnWhenFraming: false,
  defaultBaudRate: 115200,
  enableDtr: true,
  defaultConnectionType: "serial",
  defaultTcpHost: "192.168.4.1",
  defaultTcpPort: 23,
  transferMode: "buffered",
  vinyl: {
    mechanism: "gpgl",
    penUpVal: 90,
    penDownVal: 25,
    penDwellSec: 0.08,
    bladeOffsetMm: 0.25,
    swivelMinAngleDeg: 20,
    outputHpgl: false,
    overcutMm: 0.3,
    hpglForceGf: 0,
    mirrorHorizontal: false,
    hpglEndpoint: "",
  },
  drawbot: {
    mechanism: "servo",
    penUpVal: 90,
    penDownVal: 25,
    penUpDelayMs: 120,
    penDownDelayMs: 180,
    penDownFeedMmMin: 400,
    multiPenPause: true,
    penChangeParkMm: [0, 0],
    lineMergeTolMm: 0.25,
  },
  cnc: {
    safeZMm: 5,
    maxRpm: 24000,
    probePlateMm: 1.5,
  },
};

const VALID_ORDER_BY: OptimizationOrderBy[] = ["layer", "group", "priority"];

export function sanitizeMachineSettings(parsed: Partial<MachineSettings>): MachineSettings {
  const optRaw = parsed.optimization as Partial<OptimizationSettings> | undefined;
  const optimization: OptimizationSettings = {
    cutInnerFirst: optRaw?.cutInnerFirst === undefined ? true : Boolean(optRaw.cutInnerFirst),
    removeOverlappingLines: Boolean(optRaw?.removeOverlappingLines),
    overlapToleranceMm:
      typeof optRaw?.overlapToleranceMm === "number" && Number.isFinite(optRaw.overlapToleranceMm)
        ? Math.min(1, Math.max(0.005, optRaw.overlapToleranceMm))
        : 0.05,
    orderBy: VALID_ORDER_BY.includes(optRaw?.orderBy as OptimizationOrderBy)
      ? (optRaw?.orderBy as OptimizationOrderBy)
      : "layer",
    reduceTravel: optRaw?.reduceTravel === undefined ? true : Boolean(optRaw.reduceTravel),
    hideBacklash: Boolean(optRaw?.hideBacklash),
  };

  const scanningOffsets: ScanningOffsetEntry[] = Array.isArray(parsed.scanningOffsets)
    ? parsed.scanningOffsets
        .filter(
          (e): e is ScanningOffsetEntry =>
            !!e &&
            typeof e.speedMmMin === "number" &&
            Number.isFinite(e.speedMmMin) &&
            typeof e.lineShiftMm === "number" &&
            Number.isFinite(e.lineShiftMm),
        )
        .map((e) => ({
          speedMmMin: Math.max(0, Math.round(e.speedMmMin)),
          lineShiftMm: Math.min(5, Math.max(-5, Math.round(e.lineShiftMm * 1000) / 1000)),
        }))
    : [];

  const camRaw = parsed.cameraCalibration as Partial<CameraCalibration> | undefined;
  const cameraCalibration: CameraCalibration | undefined = camRaw
    ? {
        homography:
          Array.isArray(camRaw.homography) &&
          camRaw.homography.length === 9 &&
          camRaw.homography.every((v) => typeof v === "number" && Number.isFinite(v))
            ? [...camRaw.homography]
            : null,
        radialK1:
          typeof camRaw.radialK1 === "number" && Number.isFinite(camRaw.radialK1)
            ? Math.min(0.6, Math.max(-0.6, camRaw.radialK1))
            : 0,
        shiftXMm:
          typeof camRaw.shiftXMm === "number" && Number.isFinite(camRaw.shiftXMm)
            ? camRaw.shiftXMm
            : 0,
        shiftYMm:
          typeof camRaw.shiftYMm === "number" && Number.isFinite(camRaw.shiftYMm)
            ? camRaw.shiftYMm
            : 0,
        scaleX:
          typeof camRaw.scaleX === "number" && Number.isFinite(camRaw.scaleX)
            ? Math.min(1.5, Math.max(0.5, camRaw.scaleX))
            : 1,
        scaleY:
          typeof camRaw.scaleY === "number" && Number.isFinite(camRaw.scaleY)
            ? Math.min(1.5, Math.max(0.5, camRaw.scaleY))
            : 1,
        opacity:
          typeof camRaw.opacity === "number" && Number.isFinite(camRaw.opacity)
            ? Math.min(1, Math.max(0.1, camRaw.opacity))
            : 0.45,
        showOverlay: camRaw.showOverlay === undefined ? true : Boolean(camRaw.showOverlay),
        deviceId: typeof camRaw.deviceId === "string" ? camRaw.deviceId : "",
      }
    : undefined;

  return {
    workWidthMm: clampDim(parsed.workWidthMm, DEFAULT_MACHINE_SETTINGS.workWidthMm),
    workHeightMm: clampDim(parsed.workHeightMm, DEFAULT_MACHINE_SETTINGS.workHeightMm),
    machineOrigin: VALID_ORIGINS.includes(parsed.machineOrigin as MachineOrigin)
      ? (parsed.machineOrigin as MachineOrigin)
      : DEFAULT_MACHINE_SETTINGS.machineOrigin,
    startFrom: VALID_START_FROM.includes(parsed.startFrom as StartFromMode)
      ? (parsed.startFrom as StartFromMode)
      : DEFAULT_MACHINE_SETTINGS.startFrom,
    jobOrigin: VALID_ANCHORS.includes(parsed.jobOrigin as JobOriginAnchor)
      ? (parsed.jobOrigin as JobOriginAnchor)
      : DEFAULT_MACHINE_SETTINGS.jobOrigin,
    userOriginMm: clampCoordPair(parsed.userOriginMm, [0, 0]),
    finishMode: VALID_FINISH.includes(parsed.finishMode as FinishMode)
      ? (parsed.finishMode as FinishMode)
      : DEFAULT_MACHINE_SETTINGS.finishMode,
    finishPosMm: clampCoordPair(parsed.finishPosMm, [0, 0]),
    autoHomeOnConnect: Boolean(parsed.autoHomeOnConnect),
    wcs: VALID_WCS.includes(parsed.wcs as WcsCode)
      ? (parsed.wcs as WcsCode)
      : DEFAULT_MACHINE_SETTINGS.wcs,
    optimization,
    scanningOffsets,
    customStartGcode: typeof parsed.customStartGcode === "string" ? parsed.customStartGcode : "",
    customEndGcode: typeof parsed.customEndGcode === "string" ? parsed.customEndGcode : "",
    enableArcFitting: Boolean(parsed.enableArcFitting),
    arcToleranceMm:
      typeof parsed.arcToleranceMm === "number" && Number.isFinite(parsed.arcToleranceMm)
        ? Math.min(0.5, Math.max(0.01, parsed.arcToleranceMm))
        : 0.05,
    autoZFocusEnabled: Boolean(parsed.autoZFocusEnabled),
    materialThicknessMm:
      typeof parsed.materialThicknessMm === "number" && Number.isFinite(parsed.materialThicknessMm)
        ? parsed.materialThicknessMm
        : 0,
    focusZOffsetMm:
      typeof parsed.focusZOffsetMm === "number" && Number.isFinite(parsed.focusZOffsetMm)
        ? parsed.focusZOffsetMm
        : 0,
    machineMode: "vinyl_plotter",
    rapidFeedMmMin:
      typeof parsed.rapidFeedMmMin === "number" && Number.isFinite(parsed.rapidFeedMmMin)
        ? Math.min(60000, Math.max(100, Math.round(parsed.rapidFeedMmMin)))
        : 6000,
    accelXMmS2:
      typeof parsed.accelXMmS2 === "number" && Number.isFinite(parsed.accelXMmS2)
        ? Math.min(50000, Math.max(10, Math.round(parsed.accelXMmS2)))
        : 1500,
    accelYMmS2:
      typeof parsed.accelYMmS2 === "number" && Number.isFinite(parsed.accelYMmS2)
        ? Math.min(50000, Math.max(10, Math.round(parsed.accelYMmS2)))
        : 1000,
    sMax:
      typeof parsed.sMax === "number" && Number.isFinite(parsed.sMax)
        ? Math.min(100000, Math.max(1, Math.round(parsed.sMax)))
        : 1000,
    pointerOffsetEnabled: Boolean(parsed.pointerOffsetEnabled),
    pointerOffsetXMm:
      typeof parsed.pointerOffsetXMm === "number" && Number.isFinite(parsed.pointerOffsetXMm)
        ? Math.min(200, Math.max(-200, Math.round(parsed.pointerOffsetXMm * 1000) / 1000))
        : 0,
    pointerOffsetYMm:
      typeof parsed.pointerOffsetYMm === "number" && Number.isFinite(parsed.pointerOffsetYMm)
        ? Math.min(200, Math.max(-200, Math.round(parsed.pointerOffsetYMm * 1000) / 1000))
        : 0,
    fastWhitespaceEnabled: Boolean(parsed.fastWhitespaceEnabled),
    fastWhitespaceSpeedMmMin:
      typeof parsed.fastWhitespaceSpeedMmMin === "number" &&
      Number.isFinite(parsed.fastWhitespaceSpeedMmMin)
        ? Math.min(60000, Math.max(100, Math.round(parsed.fastWhitespaceSpeedMmMin)))
        : 6000,
    airAssistCmd: parsed.airAssistCmd === "M7" ? "M7" : "M8",
    relativeZOnly: Boolean(parsed.relativeZOnly),
    enableFireButton:
      parsed.enableFireButton === undefined ? true : Boolean(parsed.enableFireButton),
    firePowerPercent:
      typeof parsed.firePowerPercent === "number" && Number.isFinite(parsed.firePowerPercent)
        ? Math.min(2.0, Math.max(0.1, Math.round(parsed.firePowerPercent * 10) / 10))
        : 0.5,
    laserOnWhenFraming: Boolean(parsed.laserOnWhenFraming),
    defaultBaudRate:
      typeof parsed.defaultBaudRate === "number" && Number.isFinite(parsed.defaultBaudRate)
        ? Math.min(1000000, Math.max(9600, Math.round(parsed.defaultBaudRate)))
        : 115200,
    enableDtr: parsed.enableDtr === undefined ? true : Boolean(parsed.enableDtr),
    defaultConnectionType: parsed.defaultConnectionType === "tcp" ? "tcp" : "serial",
    defaultTcpHost:
      typeof parsed.defaultTcpHost === "string" && parsed.defaultTcpHost.trim()
        ? parsed.defaultTcpHost.trim()
        : "192.168.4.1",
    defaultTcpPort:
      typeof parsed.defaultTcpPort === "number" && Number.isFinite(parsed.defaultTcpPort)
        ? Math.min(65535, Math.max(1, Math.round(parsed.defaultTcpPort)))
        : 23,
    transferMode: parsed.transferMode === "synchronous" ? "synchronous" : "buffered",
    vinyl: {
      mechanism:
        parsed.vinyl?.mechanism === "z_axis" ||
        parsed.vinyl?.mechanism === "hpgl" ||
        parsed.vinyl?.mechanism === "gpgl" ||
        parsed.vinyl?.mechanism === "dmpl"
          ? parsed.vinyl.mechanism
          : "servo",
      penUpVal: typeof parsed.vinyl?.penUpVal === "number" ? parsed.vinyl.penUpVal : 90,
      penDownVal: typeof parsed.vinyl?.penDownVal === "number" ? parsed.vinyl.penDownVal : 25,
      penDwellSec: typeof parsed.vinyl?.penDwellSec === "number" ? parsed.vinyl.penDwellSec : 0.08,
      bladeOffsetMm: typeof parsed.vinyl?.bladeOffsetMm === "number" ? parsed.vinyl.bladeOffsetMm : 0.25,
      swivelMinAngleDeg:
        typeof parsed.vinyl?.swivelMinAngleDeg === "number" ? parsed.vinyl.swivelMinAngleDeg : 20,
      outputHpgl: Boolean(parsed.vinyl?.outputHpgl),
      overcutMm:
        typeof parsed.vinyl?.overcutMm === "number" && Number.isFinite(parsed.vinyl.overcutMm)
          ? Math.max(0, Math.min(5, parsed.vinyl.overcutMm))
          : 0.3,
      hpglForceGf:
        typeof parsed.vinyl?.hpglForceGf === "number" && Number.isFinite(parsed.vinyl.hpglForceGf)
          ? Math.max(0, Math.min(500, Math.round(parsed.vinyl.hpglForceGf)))
          : 0,
      mirrorHorizontal: Boolean(parsed.vinyl?.mirrorHorizontal),
      hpglEndpoint:
        typeof parsed.vinyl?.hpglEndpoint === "string" ? parsed.vinyl.hpglEndpoint.trim() : "",
      printCalOffsetXMm:
        typeof parsed.vinyl?.printCalOffsetXMm === "number" && Number.isFinite(parsed.vinyl.printCalOffsetXMm)
          ? Math.max(-50, Math.min(50, Math.round(parsed.vinyl.printCalOffsetXMm * 100) / 100))
          : 0,
      printCalOffsetYMm:
        typeof parsed.vinyl?.printCalOffsetYMm === "number" && Number.isFinite(parsed.vinyl.printCalOffsetYMm)
          ? Math.max(-50, Math.min(50, Math.round(parsed.vinyl.printCalOffsetYMm * 100) / 100))
          : 0,
      printCalScaleXPct:
        typeof parsed.vinyl?.printCalScaleXPct === "number" && Number.isFinite(parsed.vinyl.printCalScaleXPct)
          ? Math.max(90, Math.min(110, Math.round(parsed.vinyl.printCalScaleXPct * 100) / 100))
          : 100,
      printCalScaleYPct:
        typeof parsed.vinyl?.printCalScaleYPct === "number" && Number.isFinite(parsed.vinyl.printCalScaleYPct)
          ? Math.max(90, Math.min(110, Math.round(parsed.vinyl.printCalScaleYPct * 100) / 100))
          : 100,
    },
    drawbot: {
      mechanism: parsed.drawbot?.mechanism === "z_axis" ? "z_axis" : "servo",
      penUpVal:
        typeof parsed.drawbot?.penUpVal === "number" && Number.isFinite(parsed.drawbot.penUpVal)
          ? parsed.drawbot.penUpVal
          : 90,
      penDownVal:
        typeof parsed.drawbot?.penDownVal === "number" && Number.isFinite(parsed.drawbot.penDownVal)
          ? parsed.drawbot.penDownVal
          : 25,
      penUpDelayMs:
        typeof parsed.drawbot?.penUpDelayMs === "number" && Number.isFinite(parsed.drawbot.penUpDelayMs)
          ? Math.max(0, Math.min(2000, Math.round(parsed.drawbot.penUpDelayMs)))
          : 120,
      penDownDelayMs:
        typeof parsed.drawbot?.penDownDelayMs === "number" &&
        Number.isFinite(parsed.drawbot.penDownDelayMs)
          ? Math.max(0, Math.min(2000, Math.round(parsed.drawbot.penDownDelayMs)))
          : 180,
      penDownFeedMmMin:
        typeof parsed.drawbot?.penDownFeedMmMin === "number" &&
        Number.isFinite(parsed.drawbot.penDownFeedMmMin)
          ? Math.max(50, Math.min(10000, Math.round(parsed.drawbot.penDownFeedMmMin)))
          : 400,
      multiPenPause:
        parsed.drawbot?.multiPenPause === undefined ? true : Boolean(parsed.drawbot.multiPenPause),
      penChangeParkMm:
        Array.isArray(parsed.drawbot?.penChangeParkMm) &&
        parsed.drawbot.penChangeParkMm.length === 2 &&
        Number.isFinite(parsed.drawbot.penChangeParkMm[0]) &&
        Number.isFinite(parsed.drawbot.penChangeParkMm[1])
          ? [parsed.drawbot.penChangeParkMm[0], parsed.drawbot.penChangeParkMm[1]]
          : [0, 0],
      lineMergeTolMm:
        typeof parsed.drawbot?.lineMergeTolMm === "number" &&
        Number.isFinite(parsed.drawbot.lineMergeTolMm)
          ? Math.max(0, Math.min(5, parsed.drawbot.lineMergeTolMm))
          : 0.25,
    },
    cnc: {
      safeZMm: typeof parsed.cnc?.safeZMm === "number" ? Math.max(1, parsed.cnc.safeZMm) : 5,
      maxRpm: typeof parsed.cnc?.maxRpm === "number" ? Math.max(1000, parsed.cnc.maxRpm) : 24000,
      probePlateMm:
        typeof parsed.cnc?.probePlateMm === "number" ? Math.max(0, parsed.cnc.probePlateMm) : 1.5,
    },
    ...(cameraCalibration ? { cameraCalibration } : {}),
  };
}

const VALID_ORIGINS: MachineOrigin[] = [
  "bottom_left",
  "top_left",
  "bottom_right",
  "top_right",
];
const VALID_START_FROM: StartFromMode[] = [
  "absolute",
  "user_origin",
  "current_position",
];
const VALID_ANCHORS: JobOriginAnchor[] = [
  "bl",
  "bc",
  "br",
  "ml",
  "mc",
  "mr",
  "tl",
  "tc",
  "tr",
];
const VALID_FINISH: FinishMode[] = ["return_origin", "stay", "park"];
const VALID_WCS: WcsCode[] = ["G54", "G55", "G56", "G57", "G58", "G59"];

function clampDim(val: unknown, fallback: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(5000, Math.max(10, Math.round(n * 100) / 100));
}

function clampCoordPair(val: unknown, fallback: [number, number]): [number, number] {
  if (!Array.isArray(val) || val.length < 2) return fallback;
  const x = Number(val[0]);
  const y = Number(val[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return fallback;
  return [
    Math.min(5000, Math.max(-5000, Math.round(x * 1000) / 1000)),
    Math.min(5000, Math.max(-5000, Math.round(y * 1000) / 1000)),
  ];
}

export function loadMachineSettings(): MachineSettings {
  if (typeof window === "undefined") {
    return { ...DEFAULT_MACHINE_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(MACHINE_SETTINGS_KEY);
    if (!raw) return sanitizeMachineSettings({});
    return sanitizeMachineSettings(JSON.parse(raw) as Partial<MachineSettings>);
  } catch {
    return sanitizeMachineSettings({});
  }
}

export const DEFAULT_MACROS: GcodeMacro[] = [
  { id: "macro-air-on", name: "Hava Aç", lines: ["M8"] },
  { id: "macro-air-off", name: "Hava Kapat", lines: ["M9"] },
  { id: "macro-center", name: "Merkeze Git", lines: ["G90 G0 X150 Y150"] },
];

export function loadDeviceProfiles(fallbackSettings: MachineSettings): {
  devices: DeviceProfile[];
  activeId: string;
} {
  const defaultList: DeviceProfile[] = [
    { id: "device-default", name: "Cameo / Vinil Plotter (Varsayılan)", settings: sanitizeMachineSettings(fallbackSettings) },
  ];
  if (typeof window === "undefined") {
    return { devices: defaultList, activeId: defaultList[0].id };
  }
  try {
    const raw = window.localStorage.getItem(DEVICE_PROFILES_KEY);
    if (!raw) return { devices: defaultList, activeId: defaultList[0].id };
    const parsed = JSON.parse(raw) as { devices?: DeviceProfile[]; activeId?: string };
    const list = Array.isArray(parsed.devices)
      ? parsed.devices
          .filter((d) => d && typeof d.id === "string" && typeof d.name === "string")
          .map((d) => ({
            id: d.id,
            name: d.name.trim() || "Makine",
            settings: sanitizeMachineSettings(d.settings ?? {}),
          }))
      : [];
    if (list.length === 0) return { devices: defaultList, activeId: defaultList[0].id };
    const activeId = list.some((d) => d.id === parsed.activeId) ? (parsed.activeId as string) : list[0].id;
    return { devices: list, activeId };
  } catch {
    return { devices: defaultList, activeId: defaultList[0].id };
  }
}

export function saveDeviceProfiles(devices: DeviceProfile[], activeId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEVICE_PROFILES_KEY, JSON.stringify({ devices, activeId }));
  } catch {
    // sessiz geç
  }
}

export function loadSavedPositions(): SavedPosition[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SAVED_POSITIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedPosition[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p) =>
        p &&
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        typeof p.x === "number" &&
        Number.isFinite(p.x) &&
        typeof p.y === "number" &&
        Number.isFinite(p.y),
    );
  } catch {
    return [];
  }
}

export function saveSavedPositions(positions: SavedPosition[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SAVED_POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    // sessiz geç
  }
}

export function loadMacros(): GcodeMacro[] {
  if (typeof window === "undefined") return [...DEFAULT_MACROS];
  try {
    const raw = window.localStorage.getItem(MACROS_KEY);
    if (!raw) return [...DEFAULT_MACROS];
    const parsed = JSON.parse(raw) as GcodeMacro[];
    if (!Array.isArray(parsed)) return [...DEFAULT_MACROS];
    return parsed
      .filter((m) => m && typeof m.id === "string" && typeof m.name === "string" && Array.isArray(m.lines))
      .map((m) => ({
        id: m.id,
        name: m.name,
        lines: m.lines.filter((l): l is string => typeof l === "string"),
      }));
  } catch {
    return [...DEFAULT_MACROS];
  }
}

export function saveMacros(macros: GcodeMacro[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MACROS_KEY, JSON.stringify(macros));
  } catch {
    // sessiz geç
  }
}

export function saveMachineSettings(settings: MachineSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MACHINE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage dolu veya erişilemiyorsa sessizce geç
  }
}

export function originFlips(origin: MachineOrigin): { flipX: boolean; flipY: boolean } {
  return {
    flipX: origin === "bottom_right" || origin === "top_right",
    flipY: origin === "top_left" || origin === "top_right",
  };
}

export function canvasToMachineMm(
  x: number,
  y: number,
  workW: number,
  workH: number,
  origin: MachineOrigin,
): [number, number] {
  const { flipX, flipY } = originFlips(origin);
  return [flipX ? workW - x : x, flipY ? workH - y : y];
}

export function machineToCanvasMm(
  mx: number,
  my: number,
  workW: number,
  workH: number,
  origin: MachineOrigin,
): [number, number] {
  const { flipX, flipY } = originFlips(origin);
  return [flipX ? workW - mx : mx, flipY ? workH - my : my];
}

export function machineOriginCornerCanvas(
  workW: number,
  workH: number,
  origin: MachineOrigin,
): [number, number] {
  return machineToCanvasMm(0, 0, workW, workH, origin);
}

export function computeAnchorOnBounds(
  bounds: BoundsMm,
  anchor: JobOriginAnchor,
): [number, number] {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  switch (anchor) {
    case "bc":
      return [cx, bounds.minY];
    case "br":
      return [bounds.maxX, bounds.minY];
    case "ml":
      return [bounds.minX, cy];
    case "mc":
      return [cx, cy];
    case "mr":
      return [bounds.maxX, cy];
    case "tl":
      return [bounds.minX, bounds.maxY];
    case "tc":
      return [cx, bounds.maxY];
    case "tr":
      return [bounds.maxX, bounds.maxY];
    case "bl":
    default:
      return [bounds.minX, bounds.minY];
  }
}

export const MACHINE_ORIGIN_LABELS: Record<MachineOrigin, string> = {
  bottom_left: "Sol-Alt",
  top_left: "Sol-Üst",
  bottom_right: "Sağ-Alt",
  top_right: "Sağ-Üst",
};

export const START_FROM_LABELS: Record<StartFromMode, string> = {
  absolute: "Mutlak",
  user_origin: "Kullanıcı Orijini",
  current_position: "Mevcut Konum",
};

export function buildMachineConfig(params: {
  workWidthMm: number;
  workHeightMm: number;
  sMax: number;
  rotary: RotarySettings;
  printCut: PrintCutSettings;
  machineSettings: MachineSettings;
  currentPosMm: [number, number];
}): MachineConfig {
  const {
    workWidthMm,
    workHeightMm,
    sMax,
    rotary,
    printCut,
    machineSettings,
    currentPosMm,
  } = params;
  return {
    workWidthMm,
    workHeightMm,
    sMax,
    rotaryEnabled: rotary.enabled,
    rotaryDiameterMm: rotary.diameterMm,
    rotaryMmPerRotation: rotary.mmPerRotation,
    printCutEnabled: printCut.enabled,
    printCutDesignP1: printCut.designP1,
    printCutDesignP2: printCut.designP2,
    printCutMachineP1: printCut.machineP1,
    printCutMachineP2: printCut.machineP2,
    printCutScale: printCut.scale,
    machineOrigin: machineSettings.machineOrigin,
    startFrom: machineSettings.startFrom,
    jobOrigin: machineSettings.jobOrigin,
    userOriginMm: machineSettings.userOriginMm,
    currentPosMm,
    finishMode: machineSettings.finishMode,
    finishPosMm: machineSettings.finishPosMm,
    wcs: machineSettings.wcs,
    optimization: machineSettings.optimization,
    scanningOffsets: machineSettings.scanningOffsets,
    customStartGcode: machineSettings.customStartGcode,
    customEndGcode: machineSettings.customEndGcode,
    enableArcFitting: Boolean(machineSettings.enableArcFitting),
    arcToleranceMm: machineSettings.arcToleranceMm ?? 0.05,
    autoZFocusEnabled: Boolean(machineSettings.autoZFocusEnabled),
    materialThicknessMm: machineSettings.materialThicknessMm ?? 0,
    focusZOffsetMm: machineSettings.focusZOffsetMm ?? 0,
    machineMode: "vinyl_plotter",
    rapidFeedMmMin: machineSettings.rapidFeedMmMin ?? 6000,
    accelXMmS2: machineSettings.accelXMmS2 ?? 1500,
    accelYMmS2: machineSettings.accelYMmS2 ?? 1000,
    pointerOffsetEnabled: Boolean(machineSettings.pointerOffsetEnabled),
    pointerOffsetXMm: machineSettings.pointerOffsetXMm ?? 0,
    pointerOffsetYMm: machineSettings.pointerOffsetYMm ?? 0,
    fastWhitespaceEnabled: Boolean(machineSettings.fastWhitespaceEnabled),
    fastWhitespaceSpeedMmMin: machineSettings.fastWhitespaceSpeedMmMin ?? 6000,
    airAssistCmd: machineSettings.airAssistCmd ?? "M8",
    relativeZOnly: Boolean(machineSettings.relativeZOnly),
    vinyl: machineSettings.vinyl,
    drawbot: machineSettings.drawbot,
    cnc: machineSettings.cnc,
  };
}
