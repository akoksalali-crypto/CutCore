import type { CanvasShape, LayerConfig } from "../types";
import { sanitizeWorkspaceMaterial, type WorkspaceMaterial } from "./workspaceMaterial";
import {
  sanitizeRegistrationMarkSettings,
  type RegistrationMarkSettings,
} from "./registrationMarks";
import { shapeToWorldPolylines } from "./cadGeometry";
import { bezierNodesToSvgD } from "./bezierNodes";

export interface ProjectFileV1 {
  format: "lightcore-project";
  version: 1;
  workWidthMm: number;
  workHeightMm: number;
  layers: LayerConfig[];
  shapes: CanvasShape[];
  workspaceMaterial?: WorkspaceMaterial;
  cuttingMatId?: string;
  registrationMarks?: RegistrationMarkSettings;
}

export function escapeXmlAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const ACI_PALETTE: ReadonlyArray<readonly [number, number, number, number]> = [
  [1, 239, 68, 68], // Red
  [2, 234, 179, 8], // Yellow
  [3, 34, 197, 94], // Green
  [4, 6, 182, 212], // Cyan
  [5, 59, 130, 246], // Blue
  [6, 217, 70, 239], // Magenta
  [7, 17, 24, 39], // Black/White
  [8, 107, 114, 128], // Dark Gray
  [9, 156, 163, 175], // Light Gray
  [30, 249, 115, 22], // Orange
];

export function hexToAci(hex: string): number {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return 7;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  let bestIdx = 7;
  let bestDist = Infinity;
  for (const [aci, pr, pg, pb] of ACI_PALETTE) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = aci;
    }
  }
  return bestIdx;
}

function sanitizeDxfLayerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 24) || "0";
}

export function serializeProject(
  shapes: CanvasShape[],
  layers: LayerConfig[],
  workWidthMm: number,
  workHeightMm: number,
  workspaceMaterial?: WorkspaceMaterial,
  cuttingMatId?: string,
  registrationMarks?: RegistrationMarkSettings,
): string {
  const payload: ProjectFileV1 = {
    format: "lightcore-project",
    version: 1,
    workWidthMm,
    workHeightMm,
    layers,
    shapes,
    ...(workspaceMaterial ? { workspaceMaterial } : {}),
    ...(cuttingMatId ? { cuttingMatId } : {}),
    ...(registrationMarks ? { registrationMarks } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseProject(json: string): ProjectFileV1 {
  const parsed = JSON.parse(json) as Partial<ProjectFileV1>;
  if (parsed.format !== "lightcore-project" || !Array.isArray(parsed.shapes) || !Array.isArray(parsed.layers)) {
    throw new Error("Geçersiz LightCore proje dosyası (.lcore).");
  }
  return {
    format: "lightcore-project",
    version: 1,
    workWidthMm: typeof parsed.workWidthMm === "number" && parsed.workWidthMm > 0 ? parsed.workWidthMm : 300,
    workHeightMm: typeof parsed.workHeightMm === "number" && parsed.workHeightMm > 0 ? parsed.workHeightMm : 300,
    layers: parsed.layers,
    shapes: parsed.shapes,
    ...(parsed.workspaceMaterial
      ? { workspaceMaterial: sanitizeWorkspaceMaterial(parsed.workspaceMaterial) }
      : {}),
    ...(typeof parsed.cuttingMatId === "string" && parsed.cuttingMatId.trim()
      ? { cuttingMatId: parsed.cuttingMatId.trim() }
      : {}),
    ...(parsed.registrationMarks
      ? { registrationMarks: sanitizeRegistrationMarkSettings(parsed.registrationMarks) }
      : {}),
  };
}

export function exportShapesToSvg(
  shapes: CanvasShape[],
  layers: LayerConfig[],
  workWidthMm: number,
  workHeightMm: number,
): string {
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${workWidthMm}mm" height="${workHeightMm}mm" viewBox="0 0 ${workWidthMm} ${workHeightMm}">`,
  ];

  for (const layer of layers) {
    if (!layer.visible) continue;
    const layerShapes = shapes.filter((s) => s.layerId === layer.id && s.type !== "image");
    if (layerShapes.length === 0) continue;

    lines.push(
      `  <g id="${escapeXmlAttr(layer.id)}" fill="none" stroke="${escapeXmlAttr(layer.swatchColor)}" stroke-width="0.2">`,
    );
    for (const sh of layerShapes) {
      const polys = shapeToWorldPolylines(sh);
      for (const poly of polys) {
        if (poly.points.length < 2) continue;
        if (poly.bezierNodes && poly.bezierNodes.length >= 2) {
          lines.push(
            `    <path d="${bezierNodesToSvgD(poly.bezierNodes, poly.closed, workHeightMm)}" />`,
          );
          continue;
        }
        const dParts = poly.points.map(([x, y], i) => {
          const sy = workHeightMm - y;
          return `${i === 0 ? "M" : "L"} ${x.toFixed(3)} ${sy.toFixed(3)}`;
        });
        if (poly.closed) dParts.push("Z");
        lines.push(`    <path d="${dParts.join(" ")}" />`);
      }
    }
    lines.push(`  </g>`);
  }

  // Katmansız veya eşleşmeyen şekil güvenliği
  for (const sh of shapes) {
    if (sh.type === "image" || layerMap.has(sh.layerId)) continue;
    const polys = shapeToWorldPolylines(sh);
    for (const poly of polys) {
      if (poly.points.length < 2) continue;
      const dParts = poly.points.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(3)} ${(workHeightMm - y).toFixed(3)}`);
      if (poly.closed) dParts.push("Z");
      lines.push(`  <path d="${dParts.join(" ")}" fill="none" stroke="#111827" stroke-width="0.2" />`);
    }
  }

  lines.push(`</svg>`);
  return lines.join("\n");
}

export function exportShapesToDxf(shapes: CanvasShape[], layers: LayerConfig[]): string {
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const visibleLayers = layers.filter((l) => l.visible);
  const seenLayerNames = new Set<string>();
  const layerEntries: Array<{ name: string; aci: number }> = [];
  for (const l of visibleLayers) {
    const clean = sanitizeDxfLayerName(l.name);
    if (!seenLayerNames.has(clean)) {
      seenLayerNames.add(clean);
      layerEntries.push({ name: clean, aci: hexToAci(l.swatchColor) });
    }
  }

  const out: string[] = [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$INSUNITS",
    "70",
    "4",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "TABLES",
    "0",
    "TABLE",
    "2",
    "LAYER",
    "70",
    String(layerEntries.length + (seenLayerNames.has("0") ? 0 : 1)),
  ];

  if (!seenLayerNames.has("0")) {
    out.push("0", "LAYER", "2", "0", "70", "0", "62", "7", "6", "CONTINUOUS");
  }
  for (const entry of layerEntries) {
    out.push(
      "0", "LAYER",
      "2", entry.name,
      "70", "0",
      "62", String(entry.aci),
      "6", "CONTINUOUS",
    );
  }

  out.push(
    "0",
    "ENDTAB",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "ENTITIES",
  );

  for (const sh of shapes) {
    if (sh.type === "image") continue;
    const layer = layerMap.get(sh.layerId);
    if (layer && !layer.visible) continue;
    const layerName = sanitizeDxfLayerName(layer?.name ?? "0");

    const polys = shapeToWorldPolylines(sh);
    for (const poly of polys) {
      if (poly.points.length < 2) continue;
      if (!poly.closed && poly.points.length === 2) {
        const [p1, p2] = poly.points;
        out.push(
          "0", "LINE",
          "8", layerName,
          "10", p1[0].toFixed(4),
          "20", p1[1].toFixed(4),
          "30", "0",
          "11", p2[0].toFixed(4),
          "21", p2[1].toFixed(4),
          "31", "0",
        );
      } else {
        out.push(
          "0", "POLYLINE",
          "8", layerName,
          "66", "1",
          "70", poly.closed ? "1" : "0",
        );
        for (const [px, py] of poly.points) {
          out.push(
            "0", "VERTEX",
            "8", layerName,
            "10", px.toFixed(4),
            "20", py.toFixed(4),
            "30", "0",
          );
        }
        out.push("0", "SEQEND", "8", layerName);
      }
    }
  }

  out.push("0", "ENDSEC", "0", "EOF");
  return out.join("\n");
}
