export interface CustomVinylMaterial {
  id: string;
  name: string;
  force: number;
  speed: number;
  passes: number;
  autobladeDepth?: number;
  closedOvercutMm: number;
  lineOvercutMm: number;
  mirrorRecommended: boolean;
  trackEnhancing: boolean;
  matRecommended: string;
  notes: string;
}

export interface CustomPageSize {
  id: string;
  name: string;
  w: number;
  h: number;
}

const MATERIALS_KEY = "lightcore-custom-vinyl-materials-v1";
const PAGE_SIZES_KEY = "lightcore-custom-page-sizes-v1";
export const MAX_CUSTOM_PRESETS = 100;

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function cleanName(name: string): string {
  return name.trim().slice(0, 80);
}

export function sanitizeCustomVinylMaterial(
  raw: Partial<CustomVinylMaterial>,
): CustomVinylMaterial | null {
  const name = cleanName(String(raw.name ?? ""));
  if (!name) return null;
  const id = String(raw.id ?? "").trim() || `cmat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name,
    force: Math.round(clamp(Number(raw.force ?? 18), 1, 40)),
    speed: Math.round(clamp(Number(raw.speed ?? 12), 1, 30)),
    passes: Math.round(clamp(Number(raw.passes ?? 1), 1, 10)),
    autobladeDepth:
      raw.autobladeDepth !== undefined && Number.isFinite(Number(raw.autobladeDepth))
        ? Math.round(clamp(Number(raw.autobladeDepth), -1, 10))
        : undefined,
    closedOvercutMm: Math.round(clamp(Number(raw.closedOvercutMm ?? 0.3), 0, 5) * 100) / 100,
    lineOvercutMm: Math.round(clamp(Number(raw.lineOvercutMm ?? 0.1), 0, 2) * 100) / 100,
    mirrorRecommended: Boolean(raw.mirrorRecommended),
    trackEnhancing: Boolean(raw.trackEnhancing),
    matRecommended: String(raw.matRecommended ?? "12x12") || "12x12",
    notes: String(raw.notes ?? "").slice(0, 240),
  };
}

export function sanitizeCustomPageSize(raw: Partial<CustomPageSize>): CustomPageSize | null {
  const name = cleanName(String(raw.name ?? ""));
  if (!name) return null;
  const w = Math.round(clamp(Number(raw.w ?? 210), 50, 1500) * 10) / 10;
  const h = Math.round(clamp(Number(raw.h ?? 297), 50, 1500) * 10) / 10;
  const id = String(raw.id ?? "").trim() || `cpage-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return { id, name, w, h };
}

export function upsertCustomVinylMaterial(
  list: CustomVinylMaterial[],
  item: CustomVinylMaterial,
): CustomVinylMaterial[] {
  const cleaned = sanitizeCustomVinylMaterial(item);
  if (!cleaned) return list;
  const idx = list.findIndex(
    (m) => m.id === cleaned.id || m.name.toLowerCase() === cleaned.name.toLowerCase(),
  );
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = { ...cleaned, id: list[idx].id };
    return next;
  }
  return [cleaned, ...list].slice(0, MAX_CUSTOM_PRESETS);
}

export function deleteCustomVinylMaterial(
  list: CustomVinylMaterial[],
  id: string,
): CustomVinylMaterial[] {
  return list.filter((m) => m.id !== id);
}

export function mergeImportedVinylMaterialsJson(
  existing: CustomVinylMaterial[],
  jsonText: string,
): { list: CustomVinylMaterial[]; addedCount: number } {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) {
    throw new Error("Geçersiz malzeme dosyası formatı (JSON dizisi bekleniyor).");
  }
  let next = existing.slice();
  let addedCount = 0;
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const cleaned = sanitizeCustomVinylMaterial(entry as Partial<CustomVinylMaterial>);
    if (!cleaned) continue;
    const alreadyExists = next.some(
      (m) => m.id === cleaned.id || m.name.toLowerCase() === cleaned.name.toLowerCase(),
    );
    next = upsertCustomVinylMaterial(next, cleaned);
    if (!alreadyExists) addedCount += 1;
  }
  return { list: next, addedCount };
}

export function upsertCustomPageSize(
  list: CustomPageSize[],
  item: CustomPageSize,
): CustomPageSize[] {
  const cleaned = sanitizeCustomPageSize(item);
  if (!cleaned) return list;
  const idx = list.findIndex(
    (p) => p.id === cleaned.id || p.name.toLowerCase() === cleaned.name.toLowerCase(),
  );
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = { ...cleaned, id: list[idx].id };
    return next;
  }
  return [cleaned, ...list].slice(0, MAX_CUSTOM_PRESETS);
}

export function deleteCustomPageSize(
  list: CustomPageSize[],
  id: string,
): CustomPageSize[] {
  return list.filter((p) => p.id !== id);
}

export function loadCustomVinylMaterials(): CustomVinylMaterial[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(MATERIALS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CustomVinylMaterial[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const clean = sanitizeCustomVinylMaterial(item as Partial<CustomVinylMaterial>);
      if (clean) out.push(clean);
      if (out.length >= MAX_CUSTOM_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomVinylMaterials(list: CustomVinylMaterial[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MATERIALS_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_PRESETS)));
  } catch {
    // quota error ignore
  }
}

export function loadCustomPageSizes(): CustomPageSize[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PAGE_SIZES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CustomPageSize[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const clean = sanitizeCustomPageSize(item as Partial<CustomPageSize>);
      if (clean) out.push(clean);
      if (out.length >= MAX_CUSTOM_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomPageSizes(list: CustomPageSize[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PAGE_SIZES_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_PRESETS)));
  } catch {
    // quota error ignore
  }
}
