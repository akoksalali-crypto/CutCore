import type {
  DeviceProfile,
  MachineOrigin,
  MachineSettings,
  ScanningOffsetEntry,
} from "../types";
import { sanitizeMachineSettings } from "../utils/machineSettings";

export type DevicePresetCategory =
  | "diode_laser"
  | "co2_laser"
  | "cnc"
  | "vinyl_plotter"
  | "drawbot";

export const DEVICE_CATEGORY_LABELS: Record<DevicePresetCategory, string> = {
  diode_laser: "Diyot Lazer",
  co2_laser: "CO2 Lazer",
  cnc: "2.5D CNC",
  vinyl_plotter: "Vinil & Plotter",
  drawbot: "Drawbot (Kalem)",
};

export interface DevicePreset {
  id: string;
  brand: string;
  model: string;
  category: DevicePresetCategory;
  description: string;
  tags: string[];
  recommendedSMax: number;
  recommendedAirAssist?: "M8" | "M7";
  pointerOffsetHint?: [number, number];
  settings: Partial<MachineSettings>;
}

export const BUILTIN_DEVICE_PRESETS: DevicePreset[] = [
  // --- Diyot Lazer (10) ---
  {
    id: "xtool-d1-pro",
    brand: "xTool",
    model: "D1 Pro (10W / 20W)",
    category: "diode_laser",
    description: "Kırmızı çapraz işaretçi ofsetli, yüksek hassasiyetli diyot lazer",
    tags: ["xtool", "d1", "pro", "diode", "crosshair", "10w", "20w"],
    recommendedSMax: 1000,
    pointerOffsetHint: [-16, 0],
    settings: {
      workWidthMm: 430,
      workHeightMm: 400,
      machineOrigin: "top_left",
      machineMode: "laser",
      rapidFeedMmMin: 12000,
      accelXMmS2: 2000,
      accelYMmS2: 1500,
      sMax: 1000,
      pointerOffsetEnabled: true,
      pointerOffsetXMm: -16,
      pointerOffsetYMm: 0,
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 10000,
    },
  },
  {
    id: "sculpfun-s9-s10",
    brand: "Sculpfun",
    model: "S9 / S10",
    category: "diode_laser",
    description: "Klasik 410×400 mm açık çerçeve diyot lazer",
    tags: ["sculpfun", "s9", "s10", "diode", "grbl"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 410,
      workHeightMm: 400,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      rapidFeedMmMin: 6000,
      accelXMmS2: 1000,
      accelYMmS2: 1000,
      sMax: 1000,
    },
  },
  {
    id: "sculpfun-s30-pro-max",
    brand: "Sculpfun",
    model: "S30 Pro / Pro Max",
    category: "diode_laser",
    description: "Limit switch ve M8 otomatik hava destekli 32-bit diyot lazer",
    tags: ["sculpfun", "s30", "pro", "max", "air assist", "diode"],
    recommendedSMax: 1000,
    recommendedAirAssist: "M8",
    settings: {
      workWidthMm: 410,
      workHeightMm: 400,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 8000,
      accelXMmS2: 1500,
      accelYMmS2: 1000,
      sMax: 1000,
      airAssistCmd: "M8",
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 8000,
    },
  },
  {
    id: "sculpfun-s30-ultra",
    brand: "Sculpfun",
    model: "S30 Ultra (600×600)",
    category: "diode_laser",
    description: "Geniş çalışma alanlı (600×600 mm) M8 hava destekli diyot lazer",
    tags: ["sculpfun", "s30", "ultra", "600x600", "air assist", "diode"],
    recommendedSMax: 1000,
    recommendedAirAssist: "M8",
    settings: {
      workWidthMm: 600,
      workHeightMm: 600,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 10000,
      accelXMmS2: 1500,
      accelYMmS2: 1000,
      sMax: 1000,
      airAssistCmd: "M8",
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 10000,
    },
  },
  {
    id: "atomstack-a20-s40",
    brand: "Atomstack",
    model: "A5 / A20 / S40 Pro",
    category: "diode_laser",
    description: "Homing ve M8 hava destekli popüler Atomstack serisi",
    tags: ["atomstack", "a5", "a20", "s10", "s40", "pro", "diode"],
    recommendedSMax: 1000,
    recommendedAirAssist: "M8",
    settings: {
      workWidthMm: 400,
      workHeightMm: 400,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 12000,
      accelXMmS2: 2000,
      accelYMmS2: 1500,
      sMax: 1000,
      airAssistCmd: "M8",
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 10000,
    },
  },
  {
    id: "ortur-lm3",
    brand: "Ortur",
    model: "Laser Master 3 (OLM3)",
    category: "diode_laser",
    description: "Yüksek hızlı ESP32/Wi-Fi uyumlu diyot lazer",
    tags: ["ortur", "olm3", "laser master 3", "wifi", "tcp", "diode"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 400,
      workHeightMm: 400,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 20000,
      accelXMmS2: 3000,
      accelYMmS2: 2000,
      sMax: 1000,
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 15000,
      enableDtr: false,
    },
  },
  {
    id: "creality-falcon2",
    brand: "Creality",
    model: "Falcon2 (12W / 22W / 40W)",
    category: "diode_laser",
    description: "25000 mm/dk rapid hızlı güçlü diyot lazer serisi",
    tags: ["creality", "falcon2", "falcon", "12w", "22w", "40w", "diode"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 400,
      workHeightMm: 415,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 25000,
      accelXMmS2: 3000,
      accelYMmS2: 2000,
      sMax: 1000,
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 18000,
    },
  },
  {
    id: "twotrees-ts2",
    brand: "TwoTrees",
    model: "TS2 (Auto Z-Focus)",
    category: "diode_laser",
    description: "Motorlu Z ekseni otomatik odaklamalı 450×450 mm diyot lazer",
    tags: ["twotrees", "ts2", "auto focus", "z-axis", "diode"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 450,
      workHeightMm: 450,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      autoZFocusEnabled: true,
      relativeZOnly: true,
      rapidFeedMmMin: 10000,
      accelXMmS2: 1500,
      accelYMmS2: 1000,
      sMax: 1000,
    },
  },
  {
    id: "neje-max-4",
    brand: "NEJE",
    model: "Max 4",
    category: "diode_laser",
    description: "810×460 mm geniş alanlı, motorlu Z eksenli diyot lazer",
    tags: ["neje", "max 4", "large", "z-axis", "diode"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 810,
      workHeightMm: 460,
      machineOrigin: "top_left",
      machineMode: "laser",
      autoZFocusEnabled: true,
      relativeZOnly: true,
      rapidFeedMmMin: 15000,
      accelXMmS2: 2000,
      accelYMmS2: 1500,
      sMax: 1000,
    },
  },
  {
    id: "diy-grbl-255",
    brand: "DIY / Klon",
    model: "EleksMaker GRBL 0.9–1.1 (255 PWM)",
    category: "diode_laser",
    description: "Klasik Arduino Nano / 8-bit 255 PWM GRBL uyumlu profil",
    tags: ["diy", "eleksmaker", "grbl", "255", "arduino", "clone"],
    recommendedSMax: 255,
    settings: {
      workWidthMm: 300,
      workHeightMm: 300,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      rapidFeedMmMin: 3000,
      accelXMmS2: 500,
      accelYMmS2: 500,
      sMax: 255,
    },
  },
  {
    id: "grbl-09i-200",
    brand: "DIY / GRBL 0.9i",
    model: "GRBL 0.9i 8-Bit (200×200 mm)",
    category: "diode_laser",
    description: "Klasik 8-bit Arduino / CH340 GRBL 0.9i (G91 Jog, 200×200 mm, 5000 mm/dk, 200 mm/s²)",
    tags: ["grbl", "0.9", "0.9i", "arduino", "ch340", "200x200", "legacy", "diy"],
    recommendedSMax: 255,
    settings: {
      workWidthMm: 200,
      workHeightMm: 200,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: false,
      rapidFeedMmMin: 5000,
      accelXMmS2: 200,
      accelYMmS2: 200,
      sMax: 255,
      defaultBaudRate: 115200,
      enableDtr: true,
    },
  },
  {
    id: "ls-esp32-pro-v21",
    brand: "MKS DLC32 / LS ESP32",
    model: "LS ESP32 Pro V2.1 (MKS DLC32)",
    category: "diode_laser",
    description: "ESP32 32-bit GRBL 1.1h (CH340 USB + Wi-Fi Telnet:8080, 450×450 mm)",
    tags: ["ls esp32", "esp32", "pro v2.1", "mks", "dlc32", "ch340", "wifi", "telnet", "diode"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 450,
      workHeightMm: 450,
      machineOrigin: "bottom_left",
      machineMode: "laser",
      autoHomeOnConnect: false,
      rapidFeedMmMin: 6000,
      accelXMmS2: 500,
      accelYMmS2: 500,
      sMax: 1000,
      defaultBaudRate: 115200,
      enableDtr: false,
      defaultTcpHost: "192.168.4.1",
      defaultTcpPort: 8080,
    },
  },

  // --- CO2 Lazer (3) ---
  {
    id: "k40-grbl",
    brand: "K40 CO2",
    model: "MKS DLC32 / MiniGerbil / GRBL",
    category: "co2_laser",
    description: "GRBL/FluidNC kartına yükseltilmiş masaüstü 40W CO2 lazer",
    tags: ["k40", "co2", "dlc32", "minigerbil", "grbl"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 300,
      workHeightMm: 200,
      machineOrigin: "top_left",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 18000,
      accelXMmS2: 3000,
      accelYMmS2: 2000,
      sMax: 1000,
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 14000,
    },
  },
  {
    id: "co2-6040-grbl",
    brand: "CO2 6040",
    model: "GRBL / FluidNC",
    category: "co2_laser",
    description: "Sağ-üst orijinli, yüksek ivmeli orta boy CO2 lazer",
    tags: ["co2", "6040", "600x400", "fluidnc", "air assist"],
    recommendedSMax: 1000,
    recommendedAirAssist: "M8",
    settings: {
      workWidthMm: 600,
      workHeightMm: 400,
      machineOrigin: "top_right",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 24000,
      accelXMmS2: 4000,
      accelYMmS2: 2500,
      sMax: 1000,
      airAssistCmd: "M8",
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 18000,
    },
  },
  {
    id: "co2-9060-grbl",
    brand: "CO2 9060",
    model: "GRBL / FluidNC",
    category: "co2_laser",
    description: "Geniş tabla 900×600 mm endüstriyel tip CO2 lazer",
    tags: ["co2", "9060", "900x600", "fluidnc", "air assist"],
    recommendedSMax: 1000,
    recommendedAirAssist: "M8",
    settings: {
      workWidthMm: 900,
      workHeightMm: 600,
      machineOrigin: "top_right",
      machineMode: "laser",
      autoHomeOnConnect: true,
      rapidFeedMmMin: 24000,
      accelXMmS2: 4000,
      accelYMmS2: 2500,
      sMax: 1000,
      airAssistCmd: "M8",
      fastWhitespaceEnabled: true,
      fastWhitespaceSpeedMmMin: 18000,
    },
  },

  // --- 2.5D CNC (3) ---
  {
    id: "cnc-3018-pro",
    brand: "CNC 3018",
    model: "Pro / Max",
    category: "cnc",
    description: "Ahşap, PCB ve pleksi için giriş seviyesi 3 eksen GRBL freze",
    tags: ["cnc", "3018", "pro", "max", "pcb", "milling"],
    recommendedSMax: 10000,
    settings: {
      workWidthMm: 300,
      workHeightMm: 180,
      machineOrigin: "bottom_left",
      machineMode: "cnc",
      rapidFeedMmMin: 2000,
      accelXMmS2: 300,
      accelYMmS2: 300,
      cnc: {
        safeZMm: 5,
        maxRpm: 10000,
        probePlateMm: 1.5,
      },
    },
  },
  {
    id: "genmitsu-4040-pro",
    brand: "SainSmart",
    model: "Genmitsu 4040-PRO",
    category: "cnc",
    description: "Alüminyum ve sert ağaç işleme uyumlu 400×400 mm masaüstü CNC",
    tags: ["sainsmart", "genmitsu", "4040", "pro", "cnc"],
    recommendedSMax: 24000,
    settings: {
      workWidthMm: 400,
      workHeightMm: 400,
      machineOrigin: "bottom_left",
      machineMode: "cnc",
      rapidFeedMmMin: 3000,
      accelXMmS2: 500,
      accelYMmS2: 500,
      cnc: {
        safeZMm: 6,
        maxRpm: 24000,
        probePlateMm: 1.5,
      },
    },
  },
  {
    id: "openbuilds-lead-1010",
    brand: "OpenBuilds",
    model: "LEAD 1010 / WorkBee / Shapeoko",
    category: "cnc",
    description: "750×750 mm ağır hizmet tipi atölye CNC router",
    tags: ["openbuilds", "lead", "workbee", "shapeoko", "cnc", "router"],
    recommendedSMax: 24000,
    settings: {
      workWidthMm: 750,
      workHeightMm: 750,
      machineOrigin: "bottom_left",
      machineMode: "cnc",
      rapidFeedMmMin: 5000,
      accelXMmS2: 800,
      accelYMmS2: 800,
      cnc: {
        safeZMm: 10,
        maxRpm: 24000,
        probePlateMm: 2.0,
      },
    },
  },

  // --- Vinil & Plotter (3) ---
  {
    id: "axidraw-a4-servo",
    brand: "AxiDraw / DIY",
    model: "CoreXY Kalem Plotter (A4 Servo)",
    category: "vinyl_plotter",
    description: "GRBL Servo (M3 S90/S25) kontrollü A4 çizim plotter profili",
    tags: ["axidraw", "plotter", "pen", "servo", "a4", "corexy"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 297,
      workHeightMm: 210,
      machineOrigin: "bottom_left",
      machineMode: "vinyl_plotter",
      rapidFeedMmMin: 6000,
      accelXMmS2: 1500,
      accelYMmS2: 1500,
      vinyl: {
        mechanism: "servo",
        penUpVal: 90,
        penDownVal: 25,
        penDwellSec: 0.08,
        bladeOffsetMm: 0,
        swivelMinAngleDeg: 20,
        outputHpgl: false,
      },
    },
  },
  {
    id: "vinyl-hpgl-720",
    brand: "HPGL Plotter",
    model: "Vinil Kesici 600×1000 (Roland / Graphtec)",
    category: "vinyl_plotter",
    description: "Ticari folyo/vinil kesiciler için HPGL + drag-knife ofset profili",
    tags: ["vinyl", "roland", "graphtec", "hpgl", "folyo", "720"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 600,
      workHeightMm: 1000,
      machineOrigin: "bottom_left",
      machineMode: "vinyl_plotter",
      rapidFeedMmMin: 12000,
      accelXMmS2: 2500,
      accelYMmS2: 2000,
      vinyl: {
        mechanism: "hpgl",
        penUpVal: 0,
        penDownVal: 0,
        penDwellSec: 0.05,
        bladeOffsetMm: 0.25,
        swivelMinAngleDeg: 20,
        outputHpgl: true,
      },
    },
  },
  {
    id: "cnc-dragknife-z",
    brand: "CNC Drag-Knife",
    model: "Z-Ekseni Vinil Bıçağı",
    category: "vinyl_plotter",
    description: "CNC freze üzerine takılan yaylı drag-knife bıçak için Z eksenli profil",
    tags: ["drag-knife", "z-axis", "vinyl", "cnc", "sticker"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 300,
      workHeightMm: 300,
      machineOrigin: "bottom_left",
      machineMode: "vinyl_plotter",
      rapidFeedMmMin: 4000,
      accelXMmS2: 800,
      accelYMmS2: 800,
      vinyl: {
        mechanism: "z_axis",
        penUpVal: 5,
        penDownVal: -0.2,
        penDwellSec: 0.05,
        bladeOffsetMm: 0.25,
        swivelMinAngleDeg: 20,
        outputHpgl: false,
      },
    },
  },

  // --- DRAWBOT / KALEM PLOTTER (3) ---
  {
    id: "drawbot-eleksdraw-a4",
    brand: "EleksMaker",
    model: "EleksDraw / Mana SE Drawbot (A4)",
    category: "drawbot",
    description: "ATmega328P + GRBL 1.1h + D11 servo kalem mekanizmalı A4 çizim robotu",
    tags: ["drawbot", "eleksdraw", "mana se", "pen", "a4", "servo"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 297,
      workHeightMm: 210,
      machineOrigin: "bottom_left",
      machineMode: "drawbot",
      rapidFeedMmMin: 4000,
      accelXMmS2: 200,
      accelYMmS2: 200,
      sMax: 1000,
      defaultBaudRate: 115200,
      enableDtr: true,
      enableFireButton: false,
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
    },
  },
  {
    id: "drawbot-idraw-axidraw-a4",
    brand: "iDraw / AxiDraw",
    model: "A4 Hassas Kalem Plotter",
    category: "drawbot",
    description: "Dolma kalem, teknik çizim kalemi ve fırça için yumuşak kalkış/iniş profilli A4 Drawbot",
    tags: ["drawbot", "idraw", "axidraw", "plotter", "a4", "fountain"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 297,
      workHeightMm: 210,
      machineOrigin: "bottom_left",
      machineMode: "drawbot",
      rapidFeedMmMin: 6000,
      accelXMmS2: 600,
      accelYMmS2: 600,
      sMax: 1000,
      enableFireButton: false,
      drawbot: {
        mechanism: "servo",
        penUpVal: 60,
        penDownVal: 20,
        penUpDelayMs: 100,
        penDownDelayMs: 150,
        penDownFeedMmMin: 400,
        multiPenPause: true,
        penChangeParkMm: [0, 0],
        lineMergeTolMm: 0.25,
      },
    },
  },
  {
    id: "drawbot-corexy-a3",
    brand: "DIY CoreXY",
    model: "A3 Büyük Format Drawbot",
    category: "drawbot",
    description: "Büyük boy poster ve eskiz portreler için 420×297 mm CoreXY kalem plotter",
    tags: ["drawbot", "corexy", "a3", "poster", "sketch"],
    recommendedSMax: 1000,
    settings: {
      workWidthMm: 420,
      workHeightMm: 297,
      machineOrigin: "bottom_left",
      machineMode: "drawbot",
      rapidFeedMmMin: 8000,
      accelXMmS2: 800,
      accelYMmS2: 800,
      sMax: 1000,
      enableFireButton: false,
      drawbot: {
        mechanism: "servo",
        penUpVal: 90,
        penDownVal: 25,
        penUpDelayMs: 120,
        penDownDelayMs: 180,
        penDownFeedMmMin: 400,
        multiPenPause: true,
        penChangeParkMm: [0, 0],
        lineMergeTolMm: 0.3,
      },
    },
  },
];

export function serializeDeviceProfiles(devices: DeviceProfile[]): string {
  return JSON.stringify(
    {
      format: "lightcore-device-v1",
      exportedAt: new Date().toISOString(),
      devices,
    },
    null,
    2,
  );
}

export interface ParsedDeviceImport {
  profiles: Array<{ name: string; settings: MachineSettings }>;
  format: "lcdev" | "lbdev";
  warnings: string[];
}

function mapLbOriginCorner(val: unknown): MachineOrigin {
  const n = typeof val === "number" ? val : Number(val);
  switch (n) {
    case 1:
      return "bottom_right";
    case 2:
      return "top_right";
    case 3:
      return "top_left";
    default:
      return "bottom_left";
  }
}

function parseLbScanOffsets(raw: unknown): ScanningOffsetEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ScanningOffsetEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const speedRaw =
      typeof obj.Speed === "number"
        ? obj.Speed
        : typeof obj.speed === "number"
          ? obj.speed
          : typeof obj.speedMmMin === "number"
            ? obj.speedMmMin / 60
            : NaN;
    const shiftRaw =
      typeof obj.LineShift === "number"
        ? obj.LineShift
        : typeof obj.lineShift === "number"
          ? obj.lineShift
          : typeof obj.lineShiftMm === "number"
            ? obj.lineShiftMm
            : typeof obj.Offset === "number"
              ? obj.Offset
              : NaN;
    if (Number.isFinite(speedRaw) && Number.isFinite(shiftRaw)) {
      out.push({
        speedMmMin: Math.max(0, Math.round(speedRaw * 60)),
        lineShiftMm: Math.min(5, Math.max(-5, Math.round(shiftRaw * 1000) / 1000)),
      });
    }
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function parseDeviceFileContent(raw: string): ParsedDeviceImport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Geçersiz JSON dosyası. Lütfen geçerli bir .lcdev veya .lbdev dosyası seçin.");
  }

  const warnings: string[] = [];

  // LightBurn .lbdev formatı: { DeviceList: [...] }
  if (isRecord(parsed) && Array.isArray(parsed.DeviceList)) {
    const profiles: Array<{ name: string; settings: MachineSettings }> = [];
    for (const dev of parsed.DeviceList) {
      if (!isRecord(dev)) continue;
      const name =
        (typeof dev.DisplayName === "string" && dev.DisplayName.trim()) ||
        (typeof dev.Name === "string" && dev.Name.trim()) ||
        `LightBurn Cihaz ${profiles.length + 1}`;
      const lbSets = isRecord(dev.Settings) ? dev.Settings : {};

      const partial: Partial<MachineSettings> = {
        workWidthMm: typeof dev.Width === "number" ? dev.Width : 300,
        workHeightMm: typeof dev.Height === "number" ? dev.Height : 300,
        autoHomeOnConnect: Boolean(dev.HomeOnStartup),
        machineOrigin: mapLbOriginCorner(dev.OriginCorner ?? lbSets.OriginCorner),
      };

      if (typeof lbSets.Sim_RapidSpeed === "number" && Number.isFinite(lbSets.Sim_RapidSpeed)) {
        partial.rapidFeedMmMin = Math.round(lbSets.Sim_RapidSpeed * 60);
      }
      if (typeof lbSets.Sim_XAccel === "number" && Number.isFinite(lbSets.Sim_XAccel)) {
        partial.accelXMmS2 = Math.round(lbSets.Sim_XAccel);
      }
      if (typeof lbSets.Sim_YAccel === "number" && Number.isFinite(lbSets.Sim_YAccel)) {
        partial.accelYMmS2 = Math.round(lbSets.Sim_YAccel);
      }
      if (typeof lbSets.StartGCode === "string") {
        partial.customStartGcode = lbSets.StartGCode;
      }
      if (typeof lbSets.EndGCode === "string") {
        partial.customEndGcode = lbSets.EndGCode;
      }
      if (
        typeof lbSets.FinishPosX === "number" &&
        typeof lbSets.FinishPosY === "number" &&
        Number.isFinite(lbSets.FinishPosX) &&
        Number.isFinite(lbSets.FinishPosY)
      ) {
        partial.finishPosMm = [lbSets.FinishPosX, lbSets.FinishPosY];
      }
      if (lbSets.ReturnToFinishPos === true) {
        partial.finishMode = "park";
      }
      const offsets = parseLbScanOffsets(lbSets.ScanOffsets ?? lbSets.ScanningOffsetTable);
      if (offsets.length > 0) {
        partial.scanningOffsets = offsets;
      }

      if (typeof lbSets.SValueMax === "number" && Number.isFinite(lbSets.SValueMax)) {
        partial.sMax = Math.round(lbSets.SValueMax);
      }
      if (typeof lbSets.EnablePointerOffset === "boolean") {
        partial.pointerOffsetEnabled = lbSets.EnablePointerOffset;
      }
      if (typeof lbSets.PointerOffsetX === "number" && Number.isFinite(lbSets.PointerOffsetX)) {
        partial.pointerOffsetXMm = lbSets.PointerOffsetX;
      }
      if (typeof lbSets.PointerOffsetY === "number" && Number.isFinite(lbSets.PointerOffsetY)) {
        partial.pointerOffsetYMm = lbSets.PointerOffsetY;
      }
      if (typeof lbSets.EnableFastWhitespace === "boolean") {
        partial.fastWhitespaceEnabled = lbSets.EnableFastWhitespace;
      }
      if (
        typeof lbSets.FastWhitespaceSpeed === "number" &&
        Number.isFinite(lbSets.FastWhitespaceSpeed)
      ) {
        partial.fastWhitespaceSpeedMmMin = Math.round(lbSets.FastWhitespaceSpeed * 60);
      }
      if (lbSets.AirAssistM7 === true) {
        partial.airAssistCmd = "M7";
      }
      if (typeof lbSets.RelativeZOnly === "boolean") {
        partial.relativeZOnly = lbSets.RelativeZOnly;
      }
      if (typeof lbSets.EnableLaserFireButton === "boolean") {
        partial.enableFireButton = lbSets.EnableLaserFireButton;
      }
      if (typeof lbSets.LaserFirePower === "number" && Number.isFinite(lbSets.LaserFirePower)) {
        partial.firePowerPercent = lbSets.LaserFirePower;
      }
      if (typeof lbSets.BaudRate === "number" && Number.isFinite(lbSets.BaudRate)) {
        partial.defaultBaudRate = Math.round(lbSets.BaudRate);
      }
      if (typeof lbSets.DTR === "boolean") {
        partial.enableDtr = lbSets.DTR;
      }

      profiles.push({
        name,
        settings: sanitizeMachineSettings(partial),
      });
    }

    if (profiles.length === 0) {
      throw new Error(".lbdev dosyasında içe aktarılabilir cihaz bulunamadı.");
    }
    return { profiles, format: "lbdev", warnings };
  }

  // LightCore .lcdev formatı: { format: "lightcore-device-v1", devices: [...] }
  if (isRecord(parsed) && parsed.format === "lightcore-device-v1" && Array.isArray(parsed.devices)) {
    const profiles = parsed.devices
      .filter((d): d is Record<string, unknown> => isRecord(d))
      .map((d, idx) => ({
        name:
          (typeof d.name === "string" && d.name.trim()) || `İçe Aktarılan Cihaz ${idx + 1}`,
        settings: sanitizeMachineSettings(isRecord(d.settings) ? (d.settings as Partial<MachineSettings>) : {}),
      }));
    if (profiles.length === 0) {
      throw new Error(".lcdev dosyasında cihaz profili bulunamadı.");
    }
    return { profiles, format: "lcdev", warnings };
  }

  // Doğrudan DeviceProfile[] dizisi
  if (Array.isArray(parsed)) {
    const profiles = parsed
      .filter((d): d is Record<string, unknown> => isRecord(d))
      .map((d, idx) => ({
        name:
          (typeof d.name === "string" && d.name.trim()) || `İçe Aktarılan Cihaz ${idx + 1}`,
        settings: sanitizeMachineSettings(isRecord(d.settings) ? (d.settings as Partial<MachineSettings>) : {}),
      }));
    if (profiles.length === 0) {
      throw new Error("Dosyada geçerli cihaz profili dizisi bulunamadı.");
    }
    return { profiles, format: "lcdev", warnings };
  }

  // Tekil { name, settings } objesi
  if (isRecord(parsed) && isRecord(parsed.settings)) {
    const name =
      (typeof parsed.name === "string" && parsed.name.trim()) || "İçe Aktarılan Cihaz";
    return {
      profiles: [
        {
          name,
          settings: sanitizeMachineSettings(parsed.settings as Partial<MachineSettings>),
        },
      ],
      format: "lcdev",
      warnings,
    };
  }

  throw new Error("Desteklenmeyen cihaz profili formatı. Lütfen .lcdev veya LightBurn .lbdev dosyası seçin.");
}
