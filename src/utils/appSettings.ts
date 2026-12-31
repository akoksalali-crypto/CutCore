import type { AppSettings, CanvasRenderMode } from "../types";

export const APP_SETTINGS_KEY = "lightcore-app-settings-v1";

export const DEFAULT_APP_SETTINGS: AppSettings = {
  toolbarIconScale: 1.0,
  uiFontScale: 1.0,
  showToolbarLabels: false,
  canvasRenderMode: "filled_smooth",
  showFillHatch: true,
  dimNonOutputLayers: true,
  unitSystem: "mm",
  speedUnit: "mm_min",
  language: "tr",
  closeToTray: true,
};

function parseRenderMode(val: unknown): CanvasRenderMode {
  if (val === "wireframe" || val === "filled_smooth" || val === "filled_solid") {
    return val;
  }
  return DEFAULT_APP_SETTINGS.canvasRenderMode;
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

export function loadAppSettings(): AppSettings {
  if (typeof window === "undefined") {
    return { ...DEFAULT_APP_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(APP_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      toolbarIconScale: clamp(parsed.toolbarIconScale, 0.85, 1.6, 1.0),
      uiFontScale: clamp(parsed.uiFontScale, 0.85, 1.3, 1.0),
      showToolbarLabels: Boolean(parsed.showToolbarLabels),
      canvasRenderMode: parseRenderMode(parsed.canvasRenderMode),
      showFillHatch: parsed.showFillHatch === undefined ? true : Boolean(parsed.showFillHatch),
      dimNonOutputLayers:
        parsed.dimNonOutputLayers === undefined ? true : Boolean(parsed.dimNonOutputLayers),
      unitSystem: parsed.unitSystem === "in" ? "in" : "mm",
      speedUnit: parsed.speedUnit === "mm_sec" ? "mm_sec" : "mm_min",
      language: parsed.language === "en" ? "en" : "tr",
      closeToTray: parsed.closeToTray === undefined ? true : Boolean(parsed.closeToTray),
    };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveAppSettings(settings: AppSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage erişilemiyorsa sessizce geç
  }
}

export function applyAppSettingsToDocument(settings: AppSettings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const s = clamp(settings.toolbarIconScale, 0.85, 1.6, 1.0);
  const fs = clamp(settings.uiFontScale, 0.85, 1.3, 1.0);

  root.style.setProperty("--lc-tool-btn", `${Math.round(32 * s)}px`);
  root.style.setProperty("--lc-tool-icon", `${Math.round(16 * s)}px`);
  root.style.setProperty(
    "--lc-tool-bar-w",
    `${Math.round((settings.showToolbarLabels ? 62 : 46) * s)}px`,
  );
  root.style.setProperty(
    "--lc-tool-bar-h",
    `${Math.round((settings.showToolbarLabels ? 48 : 40) * s)}px`,
  );
  root.style.setProperty("--lc-cad-btn", `${Math.round(28 * s)}px`);
  root.style.setProperty("--lc-cad-icon", `${Math.round(14 * s)}px`);
  root.style.setProperty("--lc-bar-h", `${Math.round(36 * s)}px`);
  root.style.setProperty("--lc-layer-btn", `${Math.round(24 * s)}px`);

  if (Math.abs(fs - 1.0) > 0.005) {
    root.style.setProperty("--lc-ui-font", `${(13 * fs).toFixed(1)}px`);
  } else {
    root.style.removeProperty("--lc-ui-font");
  }
}
