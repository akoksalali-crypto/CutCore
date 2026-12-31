import type { LayerMode, MaterialPreset } from "../types";

export const MATERIAL_LIBRARY_KEY = "lightcore-materials-v1";

export const DEFAULT_MATERIAL_PRESETS: MaterialPreset[] = [
  {
    id: "mat-ply-3-cut",
    category: "Ahşap",
    name: "Kontrplak (Huş) — Kesim",
    thicknessMm: 3,
    mode: "line",
    speedMmMin: 360,
    powerPercent: 90,
    passes: 2,
    kerfOffsetMm: 0.08,
    airAssist: true,
    constantPower: false,
    zStepPerPassMm: 1.0,
    notes: "10W-20W diyot lazer başlangıç profili; hava desteği açık.",
    builtin: true,
  },
  {
    id: "mat-ply-3-engrave",
    category: "Ahşap",
    name: "Kontrplak (Huş) — Dolgu Kazıma",
    thicknessMm: 3,
    mode: "fill",
    speedMmMin: 3200,
    powerPercent: 45,
    passes: 1,
    lineIntervalMm: 0.12,
    fillAngleDeg: 0,
    crossHatch: false,
    airAssist: false,
    notes: "Temiz koyu kahverengi kazıma yüzeyi için.",
    builtin: true,
  },
  {
    id: "mat-acrylic-3-cut",
    category: "Akrilik",
    name: "Siyah Akrilik — Kesim",
    thicknessMm: 3,
    mode: "line",
    speedMmMin: 240,
    powerPercent: 95,
    passes: 2,
    kerfOffsetMm: 0.1,
    airAssist: true,
    zStepPerPassMm: 1.2,
    notes: "Diyot lazer yalnızca koyu/opak akrilikte etkilidir.",
    builtin: true,
  },
  {
    id: "mat-acrylic-3-engrave",
    category: "Akrilik",
    name: "Akrilik — Buzlu Kazıma",
    thicknessMm: 3,
    mode: "fill",
    speedMmMin: 2800,
    powerPercent: 35,
    passes: 1,
    lineIntervalMm: 0.1,
    fillAngleDeg: 0,
    crossHatch: false,
    airAssist: false,
    notes: "Düşük güçle mat beyaz yüzey oluşturur.",
    builtin: true,
  },
  {
    id: "mat-leather-engrave",
    category: "Deri",
    name: "Doğal Deri — Kazıma",
    thicknessMm: 2,
    mode: "fill",
    speedMmMin: 3000,
    powerPercent: 32,
    passes: 1,
    lineIntervalMm: 0.14,
    fillAngleDeg: 0,
    airAssist: true,
    notes: "Yanık kokusunu azaltmak için orta hava desteği önerilir.",
    builtin: true,
  },
  {
    id: "mat-cardboard-cut",
    category: "Kağıt",
    name: "Karton / Kraft — Kesim",
    thicknessMm: 1.5,
    mode: "line",
    speedMmMin: 900,
    powerPercent: 65,
    passes: 1,
    airAssist: true,
    notes: "Tek geçiş temiz kesim; yangın güvenliği için gözetimli çalıştırın.",
    builtin: true,
  },
  {
    id: "mat-anodized-alu",
    category: "Metal",
    name: "Anodize Alüminyum — Markalama",
    thicknessMm: 1,
    mode: "fill",
    speedMmMin: 1800,
    powerPercent: 85,
    passes: 1,
    lineIntervalMm: 0.08,
    fillAngleDeg: 0,
    crossHatch: true,
    airAssist: false,
    notes: "Boyalı/anodize yüzeyde yüksek kontrastlı beyaz markalama.",
    builtin: true,
  },
  {
    id: "mat-pcb-uv",
    category: "PCB",
    name: "FR-4 UV Dry Film Pozlama",
    thicknessMm: 1.6,
    mode: "fill",
    speedMmMin: 1500,
    powerPercent: 55,
    passes: 1,
    lineIntervalMm: 0.05,
    airAssist: false,
    constantPower: false,
    notes: "405nm UV diyot lazer pozlama başlangıç değeri.",
    builtin: true,
  },
];

const VALID_MODES: LayerMode[] = ["line", "fill", "offset_fill", "fill_line"];

export function loadMaterialLibrary(): MaterialPreset[] {
  if (typeof window === "undefined") {
    return DEFAULT_MATERIAL_PRESETS.map((m) => ({ ...m }));
  }
  try {
    const raw = window.localStorage.getItem(MATERIAL_LIBRARY_KEY);
    if (!raw) return DEFAULT_MATERIAL_PRESETS.map((m) => ({ ...m }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_MATERIAL_PRESETS.map((m) => ({ ...m }));
    }
    return sanitizePresets(parsed);
  } catch {
    return DEFAULT_MATERIAL_PRESETS.map((m) => ({ ...m }));
  }
}

export function saveMaterialLibrary(list: MaterialPreset[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MATERIAL_LIBRARY_KEY, JSON.stringify(list));
  } catch {
    // localStorage dolu/kapalıysa sessizce geç
  }
}

export function parseMaterialLibraryJson(raw: string): MaterialPreset[] {
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Malzeme kütüphanesi JSON dosyası bir dizi olmalıdır.");
  }
  const clean = sanitizePresets(parsed);
  if (clean.length === 0) {
    throw new Error("Dosyada geçerli malzeme reçetesi bulunamadı.");
  }
  return clean;
}

function sanitizePresets(arr: unknown[]): MaterialPreset[] {
  const out: MaterialPreset[] = [];
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i] as Partial<MaterialPreset>;
    if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
    const mode = VALID_MODES.includes(item.mode as LayerMode) ? (item.mode as LayerMode) : "line";
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id : `mat-imp-${Date.now()}-${i}`,
      category: typeof item.category === "string" && item.category.trim() ? item.category.trim() : "Özel",
      name: item.name.trim(),
      thicknessMm: Number.isFinite(Number(item.thicknessMm)) ? Math.max(0, Number(item.thicknessMm)) : 0,
      mode,
      speedMmMin: Number.isFinite(Number(item.speedMmMin)) ? Math.max(10, Number(item.speedMmMin)) : 600,
      powerPercent: Number.isFinite(Number(item.powerPercent))
        ? Math.min(100, Math.max(0, Number(item.powerPercent)))
        : 50,
      passes: Number.isFinite(Number(item.passes)) ? Math.max(1, Math.round(Number(item.passes))) : 1,
      lineIntervalMm: Number.isFinite(Number(item.lineIntervalMm)) ? Math.max(0.05, Number(item.lineIntervalMm)) : undefined,
      fillAngleDeg: Number.isFinite(Number(item.fillAngleDeg)) ? Number(item.fillAngleDeg) : undefined,
      crossHatch: typeof item.crossHatch === "boolean" ? item.crossHatch : undefined,
      kerfOffsetMm: Number.isFinite(Number(item.kerfOffsetMm)) ? Number(item.kerfOffsetMm) : undefined,
      airAssist: typeof item.airAssist === "boolean" ? item.airAssist : undefined,
      constantPower: typeof item.constantPower === "boolean" ? item.constantPower : undefined,
      zStepPerPassMm: Number.isFinite(Number(item.zStepPerPassMm)) ? Number(item.zStepPerPassMm) : undefined,
      notes: typeof item.notes === "string" ? item.notes : undefined,
      builtin: Boolean(item.builtin),
    });
  }
  return out;
}
