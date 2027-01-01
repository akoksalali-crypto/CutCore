export type CuttingMatKind =
  | "standard"
  | "light_tack"
  | "strong_tack"
  | "electrostatic"
  | "matless_roll"
  | "page_only";

export interface CuttingMatPreset {
  id: string;
  label: string;
  shortTitle: string;
  w: number;
  h: number;
  kind: CuttingMatKind;
  gridUnit: "inch" | "mm";
  lipTopMm: number;
  lipSideMm: number;
  lipBottomMm: number;
  rimFill: string;
  rimBorder: string;
  bedTint: string;
  gridMajor: string;
  gridMinor: string;
  accentColor: string;
  swatchHex: string;
}

export const CUTTING_MAT_PRESETS: CuttingMatPreset[] = [
  {
    id: "cameo_12x12",
    label: 'Cameo 12×12" Standart Mat (305×305 mm)',
    shortTitle: 'Standart 12×12"',
    w: 304.8,
    h: 304.8,
    kind: "standard",
    gridUnit: "inch",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#e4ebf0",
    rimBorder: "#94a3b8",
    bedTint: "rgba(241, 246, 250, 0.72)",
    gridMajor: "rgba(71, 85, 105, 0.42)",
    gridMinor: "rgba(100, 116, 139, 0.20)",
    accentColor: "#0ea5e9",
    swatchHex: "#cbd5e1",
  },
  {
    id: "cameo_12x24",
    label: 'Cameo 12×24" Uzun Mat (305×610 mm)',
    shortTitle: 'Standart 12×24"',
    w: 304.8,
    h: 609.6,
    kind: "standard",
    gridUnit: "inch",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#e4ebf0",
    rimBorder: "#94a3b8",
    bedTint: "rgba(241, 246, 250, 0.72)",
    gridMajor: "rgba(71, 85, 105, 0.42)",
    gridMinor: "rgba(100, 116, 139, 0.20)",
    accentColor: "#0ea5e9",
    swatchHex: "#cbd5e1",
  },
  {
    id: "cameo_15x15",
    label: 'Cameo Plus 15×15" Mat (381×381 mm)',
    shortTitle: 'Plus 15×15"',
    w: 381,
    h: 381,
    kind: "standard",
    gridUnit: "inch",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#e4ebf0",
    rimBorder: "#94a3b8",
    bedTint: "rgba(241, 246, 250, 0.72)",
    gridMajor: "rgba(71, 85, 105, 0.42)",
    gridMinor: "rgba(100, 116, 139, 0.20)",
    accentColor: "#0ea5e9",
    swatchHex: "#cbd5e1",
  },
  {
    id: "portrait_8x12",
    label: 'Portrait 8×12" Mat (203×305 mm)',
    shortTitle: 'Portrait 8×12"',
    w: 203.2,
    h: 304.8,
    kind: "standard",
    gridUnit: "inch",
    lipTopMm: 18,
    lipSideMm: 10,
    lipBottomMm: 12,
    rimFill: "#e4ebf0",
    rimBorder: "#94a3b8",
    bedTint: "rgba(241, 246, 250, 0.72)",
    gridMajor: "rgba(71, 85, 105, 0.42)",
    gridMinor: "rgba(100, 116, 139, 0.20)",
    accentColor: "#0ea5e9",
    swatchHex: "#cbd5e1",
  },
  {
    id: "cameo_es_mat",
    label: "Electrostatic Mat — ES Mat (305×305 mm)",
    shortTitle: "ES Mat",
    w: 304.8,
    h: 304.8,
    kind: "electrostatic",
    gridUnit: "mm",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#eae6f5",
    rimBorder: "#8b5cf6",
    bedTint: "rgba(245, 243, 255, 0.65)",
    gridMajor: "rgba(109, 40, 217, 0.34)",
    gridMinor: "rgba(124, 58, 237, 0.14)",
    accentColor: "#7c3aed",
    swatchHex: "#a78bfa",
  },
  {
    id: "light_grip_12x12",
    label: 'Hafif Tutuşlu Mat — Light Tack 12×12"',
    shortTitle: 'Light Tack 12×12"',
    w: 304.8,
    h: 304.8,
    kind: "light_tack",
    gridUnit: "inch",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#dbeafe",
    rimBorder: "#60a5fa",
    bedTint: "rgba(239, 246, 255, 0.76)",
    gridMajor: "rgba(37, 99, 235, 0.36)",
    gridMinor: "rgba(59, 130, 246, 0.16)",
    accentColor: "#3b82f6",
    swatchHex: "#60a5fa",
  },
  {
    id: "strong_grip_12x12",
    label: 'Güçlü Tutuşlu Mat — Strong Tack 12×12"',
    shortTitle: 'Strong Tack 12×12"',
    w: 304.8,
    h: 304.8,
    kind: "strong_tack",
    gridUnit: "inch",
    lipTopMm: 20,
    lipSideMm: 11,
    lipBottomMm: 14,
    rimFill: "#ede9fe",
    rimBorder: "#7c3aed",
    bedTint: "rgba(245, 243, 255, 0.76)",
    gridMajor: "rgba(109, 40, 217, 0.38)",
    gridMinor: "rgba(124, 58, 237, 0.16)",
    accentColor: "#7c3aed",
    swatchHex: "#7c3aed",
  },
  {
    id: "matless_roll",
    label: "Matsız / Rulo Besleme (305×610 mm)",
    shortTitle: "Rulo (Matsız)",
    w: 304.8,
    h: 609.6,
    kind: "matless_roll",
    gridUnit: "mm",
    lipTopMm: 14,
    lipSideMm: 8,
    lipBottomMm: 14,
    rimFill: "transparent",
    rimBorder: "#64748b",
    bedTint: "rgba(248, 250, 252, 0.45)",
    gridMajor: "rgba(71, 85, 105, 0.32)",
    gridMinor: "rgba(100, 116, 139, 0.14)",
    accentColor: "#0f766e",
    swatchHex: "#14b8a6",
  },
  {
    id: "a4",
    label: "A4 Sayfa — Matsız (210×297 mm)",
    shortTitle: "A4 Matsız",
    w: 210,
    h: 297,
    kind: "page_only",
    gridUnit: "mm",
    lipTopMm: 0,
    lipSideMm: 0,
    lipBottomMm: 0,
    rimFill: "transparent",
    rimBorder: "#94a3b8",
    bedTint: "transparent",
    gridMajor: "rgba(71, 85, 105, 0.28)",
    gridMinor: "rgba(100, 116, 139, 0.14)",
    accentColor: "#64748b",
    swatchHex: "#f8fafc",
  },
  {
    id: "a3",
    label: "A3 Sayfa — Matsız (297×420 mm)",
    shortTitle: "A3 Matsız",
    w: 297,
    h: 420,
    kind: "page_only",
    gridUnit: "mm",
    lipTopMm: 0,
    lipSideMm: 0,
    lipBottomMm: 0,
    rimFill: "transparent",
    rimBorder: "#94a3b8",
    bedTint: "transparent",
    gridMajor: "rgba(71, 85, 105, 0.28)",
    gridMinor: "rgba(100, 116, 139, 0.14)",
    accentColor: "#64748b",
    swatchHex: "#f8fafc",
  },
  {
    id: "letter",
    label: "US Letter — Matsız (216×279 mm)",
    shortTitle: "Letter Matsız",
    w: 215.9,
    h: 279.4,
    kind: "page_only",
    gridUnit: "inch",
    lipTopMm: 0,
    lipSideMm: 0,
    lipBottomMm: 0,
    rimFill: "transparent",
    rimBorder: "#94a3b8",
    bedTint: "transparent",
    gridMajor: "rgba(71, 85, 105, 0.28)",
    gridMinor: "rgba(100, 116, 139, 0.14)",
    accentColor: "#64748b",
    swatchHex: "#f8fafc",
  },
];

export const DEFAULT_CUTTING_MAT_ID = "cameo_12x12";

export const CUTTING_MAT_KIND_LABELS: Record<CuttingMatKind, string> = {
  standard: "Standart",
  light_tack: "Light Tack",
  strong_tack: "Strong Tack",
  electrostatic: "ES Mat",
  matless_roll: "Rulo",
  page_only: "Matsız",
};

const STORAGE_KEY = "cutcore-cutting-mat-v1";

export function findCuttingMatPreset(
  id: string | undefined,
  workW?: number,
  workH?: number,
): CuttingMatPreset | null {
  if (id) {
    const exact = CUTTING_MAT_PRESETS.find((p) => p.id === id);
    if (exact) return exact;
  }
  if (typeof workW === "number" && typeof workH === "number") {
    const matched = CUTTING_MAT_PRESETS.find(
      (p) => Math.abs(p.w - workW) < 0.5 && Math.abs(p.h - workH) < 0.5,
    );
    if (matched) return matched;
  }
  return null;
}

export function loadCuttingMatPrefs(): { cuttingMatId: string; showCuttingMat: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { cuttingMatId: DEFAULT_CUTTING_MAT_ID, showCuttingMat: true };
    const parsed = JSON.parse(raw) as { cuttingMatId?: unknown; showCuttingMat?: unknown };
    const id =
      typeof parsed.cuttingMatId === "string" &&
      CUTTING_MAT_PRESETS.some((p) => p.id === parsed.cuttingMatId)
        ? parsed.cuttingMatId
        : DEFAULT_CUTTING_MAT_ID;
    const show = typeof parsed.showCuttingMat === "boolean" ? parsed.showCuttingMat : true;
    return { cuttingMatId: id, showCuttingMat: show };
  } catch {
    return { cuttingMatId: DEFAULT_CUTTING_MAT_ID, showCuttingMat: true };
  }
}

export function saveCuttingMatPrefs(prefs: {
  cuttingMatId: string;
  showCuttingMat: boolean;
}): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage kapalı/doluysa sessiz geç
  }
}
