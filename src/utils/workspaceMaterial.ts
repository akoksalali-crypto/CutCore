import { getShapeBounds } from "./cadGeometry";
import type { CanvasShape, LayerConfig } from "../types";

export type MaterialFinish =
  | "matte"
  | "glossy"
  | "metallic"
  | "glitter"
  | "holographic"
  | "kraft"
  | "transparent";

export type MaterialPlacement = "top_left" | "center" | "custom";

export interface WorkspaceMaterial {
  enabled: boolean;
  presetId: string;
  name: string;
  colorHex: string;
  finish: MaterialFinish;
  widthMm: number;
  heightMm: number;
  placement: MaterialPlacement;
  offsetXMm: number;
  offsetYMm: number;
  sheetOpacity: number;
  linkedVinylPresetId?: string;
}

export interface MaterialBoundsMm {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface WorkspaceMaterialPreset {
  id: string;
  name: string;
  colorHex: string;
  finish: MaterialFinish;
  linkedVinylPresetId?: string;
  note: string;
}

export const MATERIAL_FINISH_LABELS: Record<MaterialFinish, string> = {
  matte: "Mat",
  glossy: "Parlak",
  metallic: "Metalik",
  glitter: "Simli",
  holographic: "Holografik",
  kraft: "Kraft",
  transparent: "Şeffaf",
};

export const MATERIAL_COLOR_SWATCHES: Array<{ hex: string; name: string }> = [
  { hex: "#FFFFFF", name: "Beyaz" },
  { hex: "#18181B", name: "Siyah" },
  { hex: "#DC2626", name: "Kırmızı" },
  { hex: "#EA580C", name: "Turuncu" },
  { hex: "#FACC15", name: "Sarı" },
  { hex: "#10B981", name: "Zümrüt" },
  { hex: "#166534", name: "Koyu Yeşil" },
  { hex: "#2563EB", name: "Mavi" },
  { hex: "#1E3A8A", name: "Lacivert" },
  { hex: "#7C3AED", name: "Mor" },
  { hex: "#EC4899", name: "Pembe" },
  { hex: "#C49A6C", name: "Kraft" },
  { hex: "#D4AF37", name: "Altın" },
  { hex: "#CBD5E1", name: "Gümüş" },
  { hex: "#6EE7B7", name: "Nane" },
  { hex: "#FEF3C7", name: "Krem" },
];

export const MATERIAL_SIZE_PRESETS: Array<{ id: string; label: string; w: number; h: number }> = [
  { id: "a4", label: "A4 (210×297 mm)", w: 210, h: 297 },
  { id: "a5", label: "A5 (148×210 mm)", w: 148, h: 210 },
  { id: "a3", label: "A3 (297×420 mm)", w: 297, h: 420 },
  { id: "100x150", label: "100×150 mm", w: 100, h: 150 },
  { id: "200x300", label: "200×300 mm", w: 200, h: 300 },
  { id: "12x12", label: '12×12" (305×305 mm)', w: 304.8, h: 304.8 },
  { id: "letter", label: "US Letter (216×279 mm)", w: 215.9, h: 279.4 },
];

export const WORKSPACE_MATERIAL_PRESETS: WorkspaceMaterialPreset[] = [
  {
    id: "sticker-gloss",
    name: "Sticker Kağıdı (Parlak)",
    colorHex: "#FFFFFF",
    finish: "glossy",
    linkedVinylPresetId: "sticker-kiss",
    note: "Parlak beyaz Print & Cut etiket kağıdı.",
  },
  {
    id: "oracal-651",
    name: "Oracal 651 Mat Vinil",
    colorHex: "#18181B",
    finish: "matte",
    linkedVinylPresetId: "oracal-651",
    note: "Dış mekan yapışkanlı mat folyo.",
  },
  {
    id: "oracal-gloss",
    name: "Parlak Yapışkanlı Vinil",
    colorHex: "#DC2626",
    finish: "glossy",
    linkedVinylPresetId: "oracal-651",
    note: "Canlı renkli parlak reklam folyosu.",
  },
  {
    id: "htv-matte",
    name: "HTV Tekstil Vinil",
    colorHex: "#18181B",
    finish: "matte",
    linkedVinylPresetId: "htv-standard",
    note: "Ütüyle yapışan tekstil folyosu (ayna önerilir).",
  },
  {
    id: "htv-glitter",
    name: "Simli / Flock HTV",
    colorHex: "#7C3AED",
    finish: "glitter",
    linkedVinylPresetId: "htv-flock",
    note: "Dokulu simli transfer vinili (2 geçiş).",
  },
  {
    id: "kraft-card",
    name: "Kraft Karton 250g",
    colorHex: "#C49A6C",
    finish: "kraft",
    linkedVinylPresetId: "cardstock-250",
    note: "Doğal lifli kraft kutu/davetiye kartonu.",
  },
  {
    id: "cardstock",
    name: "Karton 250g (Mat)",
    colorHex: "#FEF3C7",
    finish: "matte",
    linkedVinylPresetId: "cardstock-250",
    note: "Kalın mat el işi ve paket kartonu.",
  },
  {
    id: "clear-vinyl",
    name: "Şeffaf Folyo / Asetat",
    colorHex: "#E2E8F0",
    finish: "transparent",
    linkedVinylPresetId: "sticker-kiss",
    note: "Saydam cam etiketi veya şablon folyosu.",
  },
  {
    id: "metallic-gold",
    name: "Metalik Altın Folyo",
    colorHex: "#D4AF37",
    finish: "metallic",
    linkedVinylPresetId: "oracal-651",
    note: "Fırçalanmış metalik altın vinil.",
  },
  {
    id: "holographic",
    name: "Holografik Vinil",
    colorHex: "#CBD5E1",
    finish: "holographic",
    linkedVinylPresetId: "sticker-kiss",
    note: "Işık yansımalı prizmatik sticker/vinil.",
  },
];

export const DEFAULT_WORKSPACE_MATERIAL: WorkspaceMaterial = {
  enabled: true,
  presetId: "sticker-gloss",
  name: "Sticker Kağıdı (Parlak)",
  colorHex: "#FFFFFF",
  finish: "glossy",
  widthMm: 210,
  heightMm: 297,
  placement: "top_left",
  offsetXMm: 0,
  offsetYMm: 0,
  sheetOpacity: 0.96,
  linkedVinylPresetId: "sticker-kiss",
};

const STORAGE_KEY = "cutcore-workspace-material-v1";
const VALID_FINISHES = new Set<MaterialFinish>([
  "matte",
  "glossy",
  "metallic",
  "glitter",
  "holographic",
  "kraft",
  "transparent",
]);
const VALID_PLACEMENTS = new Set<MaterialPlacement>(["top_left", "center", "custom"]);

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  }
  return fallback;
}

export function sanitizeWorkspaceMaterial(raw: unknown): WorkspaceMaterial {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_WORKSPACE_MATERIAL };
  }
  const r = raw as Partial<WorkspaceMaterial>;
  const finish =
    typeof r.finish === "string" && VALID_FINISHES.has(r.finish as MaterialFinish)
      ? (r.finish as MaterialFinish)
      : DEFAULT_WORKSPACE_MATERIAL.finish;
  const placement =
    typeof r.placement === "string" && VALID_PLACEMENTS.has(r.placement as MaterialPlacement)
      ? (r.placement as MaterialPlacement)
      : DEFAULT_WORKSPACE_MATERIAL.placement;
  const widthMm =
    typeof r.widthMm === "number" && Number.isFinite(r.widthMm)
      ? clamp(r.widthMm, 10, 2000)
      : DEFAULT_WORKSPACE_MATERIAL.widthMm;
  const heightMm =
    typeof r.heightMm === "number" && Number.isFinite(r.heightMm)
      ? clamp(r.heightMm, 10, 3000)
      : DEFAULT_WORKSPACE_MATERIAL.heightMm;
  const offsetXMm =
    typeof r.offsetXMm === "number" && Number.isFinite(r.offsetXMm)
      ? clamp(r.offsetXMm, -1000, 2000)
      : 0;
  const offsetYMm =
    typeof r.offsetYMm === "number" && Number.isFinite(r.offsetYMm)
      ? clamp(r.offsetYMm, -1000, 3000)
      : 0;
  const sheetOpacity =
    typeof r.sheetOpacity === "number" && Number.isFinite(r.sheetOpacity)
      ? clamp(r.sheetOpacity, 0.25, 1)
      : DEFAULT_WORKSPACE_MATERIAL.sheetOpacity;

  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : DEFAULT_WORKSPACE_MATERIAL.enabled,
    presetId:
      typeof r.presetId === "string" && r.presetId.trim()
        ? r.presetId.trim()
        : DEFAULT_WORKSPACE_MATERIAL.presetId,
    name:
      typeof r.name === "string" && r.name.trim()
        ? r.name.trim().slice(0, 64)
        : DEFAULT_WORKSPACE_MATERIAL.name,
    colorHex: normalizeHex(r.colorHex, DEFAULT_WORKSPACE_MATERIAL.colorHex),
    finish,
    widthMm,
    heightMm,
    placement,
    offsetXMm,
    offsetYMm,
    sheetOpacity,
    linkedVinylPresetId:
      typeof r.linkedVinylPresetId === "string" && r.linkedVinylPresetId.trim()
        ? r.linkedVinylPresetId.trim()
        : undefined,
  };
}

export function loadWorkspaceMaterial(): WorkspaceMaterial {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORKSPACE_MATERIAL };
    return sanitizeWorkspaceMaterial(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORKSPACE_MATERIAL };
  }
}

export function saveWorkspaceMaterial(mat: WorkspaceMaterial): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(mat));
  } catch {
    // localStorage kapalı/doluysa sessiz geç
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex, "#FFFFFF").slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function isDarkHexColor(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum < 0.34;
}

export function resolveMaterialBoundsMm(
  mat: WorkspaceMaterial,
  workW: number,
  workH: number,
): MaterialBoundsMm {
  const width = clamp(mat.widthMm, 10, 2000);
  const height = clamp(mat.heightMm, 10, 3000);
  if (mat.placement === "center") {
    const minX = (workW - width) / 2;
    const minY = (workH - height) / 2;
    return { minX, minY, maxX: minX + width, maxY: minY + height, width, height };
  }
  if (mat.placement === "custom") {
    const minX = mat.offsetXMm;
    const maxY = workH - mat.offsetYMm;
    return { minX, minY: maxY - height, maxX: minX + width, maxY, width, height };
  }
  // top_left
  return { minX: 0, minY: workH - height, maxX: width, maxY: workH, width, height };
}

export function checkShapesOutsideMaterial(
  shapes: CanvasShape[],
  matBounds: MaterialBoundsMm,
  visibleLayerIds?: Set<string>,
  epsMm = 0.2,
): { outCount: number; outIds: string[] } {
  const outIds: string[] = [];
  for (const sh of shapes) {
    if (visibleLayerIds && !visibleLayerIds.has(sh.layerId)) continue;
    const b = getShapeBounds(sh);
    if (
      b.minX < matBounds.minX - epsMm ||
      b.maxX > matBounds.maxX + epsMm ||
      b.minY < matBounds.minY - epsMm ||
      b.maxY > matBounds.maxY + epsMm
    ) {
      outIds.push(sh.id);
    }
  }
  return { outCount: outIds.length, outIds };
}

export function intersectBoundsMm(
  a: MaterialBoundsMm,
  b: MaterialBoundsMm,
): MaterialBoundsMm | null {
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);
  if (maxX <= minX + 1e-4 || maxY <= minY + 1e-4) {
    return null;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

const STICKER_DIE_LAYER = "layer-sticker-die";
const STICKER_KISS_LAYER = "layer-sticker-kiss";

export function resolveProofCutPaths(
  shapes: CanvasShape[],
  layers: LayerConfig[],
): { outerShapes: CanvasShape[]; kissScoreShapes: CanvasShape[]; hasCutBoundary: boolean } {
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const closedCutShapes: CanvasShape[] = [];
  for (const sh of shapes) {
    if (sh.type === "image" || sh.type === "line") continue;
    const layer = layerMap.get(sh.layerId);
    if (!layer || !layer.visible || layer.isToolLayer || layer.output === false) continue;
    if (
      sh.type === "rect" ||
      sh.type === "circle" ||
      (sh.type === "vector" && sh.paths.some((p) => p.closed && p.points.length >= 3))
    ) {
      closedCutShapes.push(sh);
    }
  }
  const hasDieLayer = closedCutShapes.some((sh) => sh.layerId === STICKER_DIE_LAYER);
  if (hasDieLayer) {
    const outerShapes = closedCutShapes.filter((sh) => sh.layerId !== STICKER_KISS_LAYER);
    const kissScoreShapes = closedCutShapes.filter((sh) => sh.layerId === STICKER_KISS_LAYER);
    return {
      outerShapes,
      kissScoreShapes,
      hasCutBoundary: outerShapes.length > 0,
    };
  }
  return {
    outerShapes: closedCutShapes,
    kissScoreShapes: [],
    hasCutBoundary: closedCutShapes.length > 0,
  };
}

const textureCache = new Map<string, HTMLCanvasElement>();
const TEXTURE_CACHE_MAX = 40;

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function getMaterialTextureCanvas(
  colorHex: string,
  finish: MaterialFinish,
): HTMLCanvasElement | null {
  if (finish === "matte" || finish === "glossy") return null;
  if (typeof document === "undefined") return null;

  const norm = normalizeHex(colorHex, "#FFFFFF");
  const key = `${finish}|${norm}`;
  const cached = textureCache.get(key);
  if (cached) return cached;

  const size = finish === "holographic" ? 128 : 96;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const [r, g, b] = hexToRgb(norm);
  const dark = isDarkHexColor(norm);
  const rand = seededRand(r * 73856093 ^ g * 19349663 ^ b * 83492791 ^ size);

  if (finish === "kraft") {
    ctx.fillStyle = norm;
    ctx.fillRect(0, 0, size, size);
    // Lif ve benekler
    for (let i = 0; i < 420; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const alpha = 0.04 + rand() * 0.1;
      ctx.fillStyle = rand() > 0.45 ? `rgba(74, 48, 22, ${alpha})` : `rgba(255, 244, 214, ${alpha * 0.8})`;
      ctx.fillRect(x, y, 1 + rand() * 1.5, 1);
    }
    ctx.lineWidth = 0.8;
    for (let i = 0; i < 48; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const len = 3 + rand() * 9;
      const ang = (rand() - 0.5) * 0.9;
      ctx.strokeStyle = rand() > 0.5 ? "rgba(74,48,22,0.12)" : "rgba(255,244,214,0.12)";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();
    }
  } else if (finish === "glitter") {
    ctx.fillStyle = norm;
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 520; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const rad = 0.6 + rand() * 1.3;
      const pick = rand();
      if (pick < 0.35) {
        ctx.fillStyle = `rgba(255, 255, 255, ${0.28 + rand() * 0.45})`;
      } else if (pick < 0.7) {
        ctx.fillStyle = dark ? `rgba(0, 0, 0, ${0.22 + rand() * 0.3})` : `rgba(100, 116, 139, ${0.14 + rand() * 0.22})`;
      } else {
        const rr = Math.min(255, r + 48);
        const gg = Math.min(255, g + 48);
        const bb = Math.min(255, b + 48);
        ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, 0.55)`;
      }
      ctx.fillRect(x, y, rad, rad);
    }
  } else if (finish === "metallic") {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, `rgba(${Math.min(255, r + 32)}, ${Math.min(255, g + 32)}, ${Math.min(255, b + 32)}, 1)`);
    grad.addColorStop(0.45, norm);
    grad.addColorStop(0.7, `rgba(${Math.max(0, r - 28)}, ${Math.max(0, g - 28)}, ${Math.max(0, b - 28)}, 1)`);
    grad.addColorStop(1, `rgba(${Math.min(255, r + 24)}, ${Math.min(255, g + 24)}, ${Math.min(255, b + 24)}, 1)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    // İnce fırçalanmış metal çizgileri
    for (let y = 0; y < size; y += 2) {
      const a = 0.03 + rand() * 0.06;
      ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a * 0.9})`;
      ctx.fillRect(0, y, size, 1);
    }
  } else if (finish === "holographic") {
    ctx.fillStyle = norm;
    ctx.fillRect(0, 0, size, size);
    const prism = ctx.createLinearGradient(0, 0, size, size);
    prism.addColorStop(0, "rgba(244, 114, 182, 0.38)");
    prism.addColorStop(0.2, "rgba(167, 139, 250, 0.38)");
    prism.addColorStop(0.4, "rgba(96, 165, 250, 0.38)");
    prism.addColorStop(0.6, "rgba(52, 211, 153, 0.38)");
    prism.addColorStop(0.8, "rgba(251, 191, 36, 0.38)");
    prism.addColorStop(1, "rgba(244, 114, 182, 0.38)");
    ctx.fillStyle = prism;
    ctx.fillRect(0, 0, size, size);
    // Çapraz parlama şeritleri
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 6;
    for (let i = -size; i < size * 2; i += 28) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + size, size);
      ctx.stroke();
    }
  } else if (finish === "transparent") {
    // Saydam / buzlu folyo için hafif dama zemin
    const cell = 12;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.18)`;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "rgba(148, 163, 184, 0.14)";
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) {
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }
  }

  if (textureCache.size >= TEXTURE_CACHE_MAX) {
    const oldest = textureCache.keys().next().value;
    if (oldest !== undefined) textureCache.delete(oldest);
  }
  textureCache.set(key, canvas);
  return canvas;
}
