import type { DockZone, ToolbarId, ToolbarLayoutItem, WorkspaceLayout } from "../types";

export const LAYOUT_SETTINGS_KEY = "lightcore-layout-v2";

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = {
  cad_file: { zone: "top", row: 0, order: 0, x: 72, y: 72, floatOrientation: "horizontal" },
  cad_vector: { zone: "top", row: 0, order: 1, x: 380, y: 72, floatOrientation: "horizontal" },
  properties: { zone: "top", row: 1, order: 0, x: 72, y: 120, floatOrientation: "horizontal" },
  cad_cam: { zone: "top", row: 1, order: 1, x: 480, y: 120, floatOrientation: "horizontal" },
  cad_arrange: { zone: "top", row: 1, order: 2, x: 760, y: 120, floatOrientation: "horizontal" },
  tools: { zone: "left", row: 0, order: 0, x: 16, y: 132, floatOrientation: "vertical" },
  layers: { zone: "bottom", row: 0, order: 0, x: 88, y: 520, floatOrientation: "horizontal" },
};

const VALID_ZONES: DockZone[] = ["top", "bottom", "left", "right", "floating"];
export const TOOLBAR_IDS: ToolbarId[] = [
  "cad_file",
  "cad_vector",
  "cad_cam",
  "cad_arrange",
  "properties",
  "tools",
  "layers",
];

export function cloneDefaultWorkspaceLayout(): WorkspaceLayout {
  return {
    cad_file: { ...DEFAULT_WORKSPACE_LAYOUT.cad_file },
    cad_vector: { ...DEFAULT_WORKSPACE_LAYOUT.cad_vector },
    properties: { ...DEFAULT_WORKSPACE_LAYOUT.properties },
    cad_cam: { ...DEFAULT_WORKSPACE_LAYOUT.cad_cam },
    cad_arrange: { ...DEFAULT_WORKSPACE_LAYOUT.cad_arrange },
    tools: { ...DEFAULT_WORKSPACE_LAYOUT.tools },
    layers: { ...DEFAULT_WORKSPACE_LAYOUT.layers },
  };
}

export function clampFloatingPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === "undefined") {
    return { x: Math.max(8, x), y: Math.max(56, y) };
  }
  const maxX = Math.max(40, window.innerWidth - 120);
  const maxY = Math.max(80, window.innerHeight - 80);
  return {
    x: Math.min(maxX, Math.max(8, Math.round(x))),
    y: Math.min(maxY, Math.max(56, Math.round(y))),
  };
}

export function loadWorkspaceLayout(): WorkspaceLayout {
  const fallback = cloneDefaultWorkspaceLayout();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(LAYOUT_SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Record<ToolbarId, Partial<ToolbarLayoutItem>>>;
    for (const id of TOOLBAR_IDS) {
      const item = parsed[id];
      if (!item) continue;
      const base = fallback[id];
      const clamped = clampFloatingPosition(
        Number.isFinite(Number(item.x)) ? Number(item.x) : base.x,
        Number.isFinite(Number(item.y)) ? Number(item.y) : base.y,
      );
      fallback[id] = {
        zone: VALID_ZONES.includes(item.zone as DockZone) ? (item.zone as DockZone) : base.zone,
        row: Number.isFinite(Number(item.row))
          ? Math.max(0, Math.min(3, Math.round(Number(item.row))))
          : (base.row ?? 0),
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : base.order,
        x: clamped.x,
        y: clamped.y,
        floatOrientation:
          item.floatOrientation === "vertical" || item.floatOrientation === "horizontal"
            ? item.floatOrientation
            : base.floatOrientation,
      };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveWorkspaceLayout(layout: WorkspaceLayout): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAYOUT_SETTINGS_KEY, JSON.stringify(layout));
  } catch {
    // localStorage erişilemiyorsa sessizce geç
  }
}
