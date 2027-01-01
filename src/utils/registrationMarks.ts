import { getShapeBounds } from "./cadGeometry";
import type { CanvasShape } from "../types";

export type RegistrationMarkStyle = "silhouette_3" | "four_corner";

export interface RegistrationMarkSettings {
  enabled: boolean;
  style: RegistrationMarkStyle;
  lengthMm: number;
  thicknessMm: number;
  insetMm: number;
  bottomInsetMm: number;
  bleedEnabled: boolean;
  bleedMm: number;
}

export interface WorldRectMm {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RegistrationMarksLayout {
  marks: WorldRectMm[];
  forbiddenZones: WorldRectMm[];
  marginStrips: WorldRectMm[];
  safeCutRect: WorldRectMm;
}

export const REGISTRATION_MARKS_STORAGE_KEY = "cutcore-registration-marks-v1";
const REGISTRATION_SQUARE_MM = 5.0;

export const DEFAULT_REGISTRATION_MARK_SETTINGS: RegistrationMarkSettings = {
  enabled: false,
  style: "four_corner",
  lengthMm: 15,
  thicknessMm: 0.6,
  insetMm: 12,
  bottomInsetMm: 12,
  bleedEnabled: false,
  bleedMm: 0.5,
};

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeRegistrationMarkSettings(
  raw?: Partial<RegistrationMarkSettings> | null,
): RegistrationMarkSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_REGISTRATION_MARK_SETTINGS };
  }
  const style: RegistrationMarkStyle =
    raw.style === "silhouette_3" || raw.style === "four_corner"
      ? raw.style
      : DEFAULT_REGISTRATION_MARK_SETTINGS.style;
  return {
    enabled: Boolean(raw.enabled),
    style,
    lengthMm: Math.round(clampNum(raw.lengthMm, DEFAULT_REGISTRATION_MARK_SETTINGS.lengthMm, 5, 40) * 10) / 10,
    thicknessMm:
      Math.round(clampNum(raw.thicknessMm, DEFAULT_REGISTRATION_MARK_SETTINGS.thicknessMm, 0.3, 1.5) * 100) / 100,
    insetMm: Math.round(clampNum(raw.insetMm, DEFAULT_REGISTRATION_MARK_SETTINGS.insetMm, 6, 40) * 10) / 10,
    bottomInsetMm:
      Math.round(clampNum(raw.bottomInsetMm, DEFAULT_REGISTRATION_MARK_SETTINGS.bottomInsetMm, 6, 50) * 10) / 10,
    bleedEnabled: Boolean(raw.bleedEnabled),
    bleedMm: Math.round(clampNum(raw.bleedMm, DEFAULT_REGISTRATION_MARK_SETTINGS.bleedMm, 0.1, 5.0) * 100) / 100,
  };
}

export function loadRegistrationMarkSettings(): RegistrationMarkSettings {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_REGISTRATION_MARK_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(REGISTRATION_MARKS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_REGISTRATION_MARK_SETTINGS };
    return sanitizeRegistrationMarkSettings(JSON.parse(raw) as Partial<RegistrationMarkSettings>);
  } catch {
    return { ...DEFAULT_REGISTRATION_MARK_SETTINGS };
  }
}

export function saveRegistrationMarkSettings(settings: RegistrationMarkSettings): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(REGISTRATION_MARKS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Depolama kotası / gizli mod sessizce yutulur
  }
}

/**
 * Sayfa üst-sol orijinli koordinatı (print_sheet.rs ile birebir) dünya Y-yukarı mm dikdörtgenine çevirir.
 */
function pageRectToWorld(
  minX: number,
  maxY: number,
  px: number,
  py: number,
  pw: number,
  ph: number,
): WorldRectMm {
  return {
    x: minX + px,
    y: maxY - py - ph,
    w: pw,
    h: ph,
  };
}

export function computeRegistrationMarksLayout(
  sheetBounds: { minX: number; minY: number; maxX: number; maxY: number },
  settings: RegistrationMarkSettings,
): RegistrationMarksLayout {
  const pageW = Math.max(20, sheetBounds.maxX - sheetBounds.minX);
  const pageH = Math.max(20, sheetBounds.maxY - sheetBounds.minY);
  const minSide = Math.min(pageW, pageH);

  const maxInset = Math.max(6, minSide * 0.35);
  const inset = Math.max(6, Math.min(settings.insetMm, maxInset));
  const bottomInset = Math.max(6, Math.min(settings.bottomInsetMm, Math.max(6, pageH * 0.35)));
  const maxArm = Math.max(3, (minSide - 2 * inset) * 0.45);
  const arm = Math.max(3, Math.min(settings.lengthMm, maxArm));
  const thick = Math.max(0.3, Math.min(settings.thicknessMm, 2.0));
  const sq = Math.min(REGISTRATION_SQUARE_MM, arm);

  const boxX0 = inset;
  const boxY0 = inset;
  const boxX1 = Math.max(boxX0 + 10, pageW - inset);
  const boxY1 = Math.max(boxY0 + 10, pageH - bottomInset);

  const isQuad = settings.style === "four_corner";
  const pageMarks: Array<[number, number, number, number]> = [
    [boxX0, boxY0, sq, sq],
    [boxX1 - arm, boxY0, arm, thick],
    [boxX1 - thick, boxY0, thick, arm],
    [boxX0, boxY1 - thick, arm, thick],
    [boxX0, boxY1 - arm, thick, arm],
  ];
  if (isQuad) {
    pageMarks.push(
      [boxX1 - arm, boxY1 - thick, arm, thick],
      [boxX1 - thick, boxY1 - arm, thick, arm],
    );
  }

  const kz = arm + 2.0;
  const pageZones: Array<[number, number, number, number]> = [
    [boxX0, boxY0, kz, kz],
    [boxX1 - kz, boxY0, kz, kz],
    [boxX0, boxY1 - kz, kz, kz],
  ];
  if (isQuad) {
    pageZones.push([boxX1 - kz, boxY1 - kz, kz, kz]);
  }

  const marginStrips: WorldRectMm[] = [
    pageRectToWorld(sheetBounds.minX, sheetBounds.maxY, 0, 0, pageW, inset),
    pageRectToWorld(sheetBounds.minX, sheetBounds.maxY, 0, pageH - bottomInset, pageW, bottomInset),
  ];

  const safeCutRect: WorldRectMm = {
    x: sheetBounds.minX + inset,
    y: sheetBounds.minY + bottomInset,
    w: Math.max(1, pageW - 2 * inset),
    h: Math.max(1, pageH - inset - bottomInset),
  };

  return {
    marks: pageMarks.map(([px, py, pw, ph]) =>
      pageRectToWorld(sheetBounds.minX, sheetBounds.maxY, px, py, pw, ph),
    ),
    forbiddenZones: pageZones.map(([px, py, pw, ph]) =>
      pageRectToWorld(sheetBounds.minX, sheetBounds.maxY, px, py, pw, ph),
    ),
    marginStrips,
    safeCutRect,
  };
}

function rectOverlapsBounds(
  r: WorldRectMm,
  b: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return (
    b.minX < r.x + r.w - 0.05 &&
    b.maxX > r.x + 0.05 &&
    b.minY < r.y + r.h - 0.05 &&
    b.maxY > r.y + 0.05
  );
}

export function countShapesInForbiddenZones(
  shapes: CanvasShape[],
  visibleLayerIds: Set<string>,
  layout: RegistrationMarksLayout,
): number {
  let count = 0;
  for (const sh of shapes) {
    if (!visibleLayerIds.has(sh.layerId)) continue;
    const b = getShapeBounds(sh);
    if (layout.forbiddenZones.some((z) => rectOverlapsBounds(z, b))) {
      count += 1;
    }
  }
  return count;
}
