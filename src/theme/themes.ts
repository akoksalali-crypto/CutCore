import type { CanvasRenderMode, LayerConfig, ThemePreset, ThemeSettings } from "../types";

export const THEME_STORAGE_KEY = "cutcore-theme-v1";

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "workshop-dark",
    name: "Atölye Koyu",
    description: "Varsayılan dengeli koyu endüstriyel tema",
    isLight: false,
    colors: {
      bg: "#121417",
      panel: "#1E2228",
      panelAlt: "#181B20",
      surface: "#252A33",
      border: "#303641",
      text: "#E5E7EB",
      muted: "#94A3B8",
      accent: "#3B82F6",
      danger: "#EF4444",
      canvasBg: "#171A20",
      gridMinor: "#222730",
      gridMajor: "#333A46",
    },
  },
  {
    id: "night-carbon",
    name: "Gece Karbon",
    description: "Yüksek kontrastlı koyu siyah ve camgöbeği",
    isLight: false,
    colors: {
      bg: "#090B0E",
      panel: "#14171D",
      panelAlt: "#0F1217",
      surface: "#1B2029",
      border: "#262E3B",
      text: "#F1F5F9",
      muted: "#8B9BB4",
      accent: "#06B6D4",
      danger: "#F43F5E",
      canvasBg: "#0D1015",
      gridMinor: "#181D26",
      gridMajor: "#2A3342",
    },
  },
  {
    id: "laser-amber",
    name: "Lazer Kehribar",
    description: "Göz yormayan sıcak koyu tonlar ve kehribar",
    isLight: false,
    colors: {
      bg: "#151210",
      panel: "#221D1A",
      panelAlt: "#1B1714",
      surface: "#2B2420",
      border: "#3F352E",
      text: "#F3ECE4",
      muted: "#B4A393",
      accent: "#F59E0B",
      danger: "#EF4444",
      canvasBg: "#1A1613",
      gridMinor: "#28221D",
      gridMajor: "#43382F",
    },
  },
  {
    id: "cutcore-studio",
    name: "CutCore Stüdyo",
    description: "Varsayılan aydınlık mor/zümrüt tasarım stüdyosu teması",
    isLight: true,
    colors: {
      bg: "#F1F5F9",
      panel: "#FFFFFF",
      panelAlt: "#F8FAFC",
      surface: "#F1F5F9",
      border: "#E2E8F0",
      text: "#0F172A",
      muted: "#64748B",
      accent: "#7C3AED",
      danger: "#DC2626",
      canvasBg: "#F8FAFC",
      gridMinor: "#E2E8F0",
      gridMajor: "#CBD5E1",
    },
  },
  {
    id: "bright-studio",
    name: "Aydınlık Stüdyo",
    description: "Yüksek ışıkta net okunabilir açık tema",
    isLight: true,
    colors: {
      bg: "#F3F4F6",
      panel: "#FFFFFF",
      panelAlt: "#F9FAFB",
      surface: "#EEF2F7",
      border: "#D1D5DB",
      text: "#111827",
      muted: "#4B5563",
      accent: "#2563EB",
      danger: "#DC2626",
      canvasBg: "#FFFFFF",
      gridMinor: "#E5E7EB",
      gridMajor: "#CBD5E1",
    },
  },
];

export const DEFAULT_THEME_SETTINGS: ThemeSettings = {
  presetId: "cutcore-studio",
  accentOverride: null,
  showGrid: true,
  gridContrast: 1.0,
  density: "normal",
};

export function getThemePreset(presetId: string): ThemePreset {
  return THEME_PRESETS.find((p) => p.id === presetId) ?? THEME_PRESETS[0];
}

export function resolveEffectiveAccent(settings: ThemeSettings): string {
  const preset = getThemePreset(settings.presetId);
  return settings.accentOverride || preset.colors.accent;
}

export function loadThemeSettings(): ThemeSettings {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_THEME_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ThemeSettings>;
    const presetId = THEME_PRESETS.some((p) => p.id === parsed.presetId)
      ? (parsed.presetId as ThemeSettings["presetId"])
      : DEFAULT_THEME_SETTINGS.presetId;
    const accentOverride =
      typeof parsed.accentOverride === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.accentOverride)
        ? parsed.accentOverride
        : null;
    const gridContrast =
      typeof parsed.gridContrast === "number" && Number.isFinite(parsed.gridContrast)
        ? Math.min(2, Math.max(0.25, parsed.gridContrast))
        : DEFAULT_THEME_SETTINGS.gridContrast;
    return {
      presetId,
      accentOverride,
      showGrid: typeof parsed.showGrid === "boolean" ? parsed.showGrid : true,
      gridContrast,
      density: parsed.density === "compact" ? "compact" : "normal",
    };
  } catch {
    return { ...DEFAULT_THEME_SETTINGS };
  }
}

export function saveThemeSettings(settings: ThemeSettings): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Depolama dolu veya erişilemez olabilir; sessizce geç
  }
}

export function applyThemeToDocument(settings: ThemeSettings): void {
  const preset = getThemePreset(settings.presetId);
  const c = preset.colors;
  const accent = settings.accentOverride || c.accent;
  const root = document.documentElement;

  root.style.setProperty("--lc-bg", c.bg);
  root.style.setProperty("--lc-panel", c.panel);
  root.style.setProperty("--lc-panel-alt", c.panelAlt);
  root.style.setProperty("--lc-surface", c.surface);
  root.style.setProperty("--lc-border", c.border);
  root.style.setProperty("--lc-text", c.text);
  root.style.setProperty("--lc-muted", c.muted);
  root.style.setProperty("--lc-accent", accent);
  root.style.setProperty("--lc-danger", c.danger);
  root.style.setProperty("--lc-canvas-bg", c.canvasBg);
  root.style.setProperty("--lc-grid-minor", c.gridMinor);
  root.style.setProperty("--lc-grid-major", c.gridMajor);

  root.dataset.theme = preset.isLight ? "light" : "dark";
  root.dataset.density = settings.density;
}

/**
 * Açık temada Kazıma (Siyah) katmanı koyu (#111827), koyu temalarda açık (#E5E7EB) çizilir.
 */
export function resolveLayerStrokeColor(layer: LayerConfig, isLight: boolean): string {
  if (layer.id === "layer-engrave") {
    return isLight ? "#111827" : "#E5E7EB";
  }
  const normalized = layer.color.toUpperCase();
  if (isLight && (normalized === "#E5E7EB" || normalized === "#FFFFFF" || normalized === "#F3F4F6")) {
    return "#111827";
  }
  if (!isLight && (normalized === "#111827" || normalized === "#000000")) {
    return "#E5E7EB";
  }
  return layer.color;
}

export function hexToRgba(hex: string, alpha: number): string {
  const a = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
  const raw = hex.trim().replace(/^#/, "");
  let r = 148;
  let g = 163;
  let b = 184;
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  } else if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  }
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

export interface LayerVisualStyle {
  baseHex: string;
  isFillMode: boolean;
  showFill: boolean;
  fillRgba: string;
  hatchRgba: string;
  offsetRingRgba: string;
  strokeOpacity: number;
  strokeWidthFactor: number;
  nonOutputDimmed: boolean;
}

export function resolveLayerVisualStyle(
  layer: LayerConfig,
  isLight: boolean,
  renderMode: CanvasRenderMode,
  dimNonOutput: boolean,
  editingOverlayActive: boolean,
): LayerVisualStyle {
  const baseHex = resolveLayerStrokeColor(layer, isLight);
  if (layer.isToolLayer) {
    return {
      baseHex,
      isFillMode: false,
      showFill: false,
      fillRgba: "rgba(0,0,0,0)",
      hatchRgba: "rgba(0,0,0,0)",
      offsetRingRgba: "rgba(0,0,0,0)",
      strokeOpacity: 0.85,
      strokeWidthFactor: 0.9,
      nonOutputDimmed: true,
    };
  }
  const isFillMode =
    layer.mode === "fill" || layer.mode === "fill_line" || layer.mode === "offset_fill";
  const showFill = renderMode !== "wireframe" && isFillMode;
  const nonOutputDimmed = dimNonOutput && !layer.output;

  let fillAlpha = 0;
  if (showFill) {
    if (renderMode === "filled_smooth") {
      fillAlpha =
        layer.mode === "offset_fill"
          ? isLight
            ? 0.24
            : 0.28
          : isLight
            ? 0.34
            : 0.38;
    } else if (renderMode === "filled_solid") {
      fillAlpha =
        layer.mode === "offset_fill"
          ? isLight
            ? 0.68
            : 0.66
          : isLight
            ? 0.8
            : 0.78;
    }
  }

  if (nonOutputDimmed) fillAlpha *= 0.35;
  if (editingOverlayActive) fillAlpha *= 0.45;

  const hatchAlpha = showFill
    ? Math.min(0.65, fillAlpha * 0.95 + (isLight ? 0.14 : 0.16)) *
      (nonOutputDimmed ? 0.55 : 1) *
      (editingOverlayActive ? 0.6 : 1)
    : 0;
  const offsetRingAlpha = showFill ? Math.min(0.85, fillAlpha + 0.28) : 0;

  let strokeWidthFactor = 1.0;
  let strokeOpacity = nonOutputDimmed ? 0.38 : 1.0;

  if (showFill && layer.mode === "fill") {
    strokeWidthFactor = 0.6;
    strokeOpacity = nonOutputDimmed ? 0.35 : 0.58;
  } else if (showFill && layer.mode === "fill_line") {
    strokeWidthFactor = 1.35;
    strokeOpacity = nonOutputDimmed ? 0.45 : 1.0;
  } else if (showFill && layer.mode === "offset_fill") {
    strokeWidthFactor = 0.95;
    strokeOpacity = nonOutputDimmed ? 0.4 : 0.85;
  }

  return {
    baseHex,
    isFillMode,
    showFill,
    fillRgba: hexToRgba(baseHex, fillAlpha),
    hatchRgba: hexToRgba(baseHex, hatchAlpha),
    offsetRingRgba: hexToRgba(baseHex, offsetRingAlpha),
    strokeOpacity,
    strokeWidthFactor,
    nonOutputDimmed,
  };
}
