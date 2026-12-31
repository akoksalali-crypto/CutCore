import { describe, expect, it } from "vitest";
import type { CanvasShape, LayerConfig } from "../types";
import {
  escapeXmlAttr,
  exportShapesToDxf,
  exportShapesToSvg,
  hexToAci,
  parseProject,
  serializeProject,
} from "./exporters";

const sampleLayers: LayerConfig[] = [
  {
    id: 'layer-"cut"&<1>',
    name: "Cut Red",
    color: "#EF4444",
    swatchColor: "#EF4444",
    mode: "line",
    speedMmMin: 600,
    powerPercent: 80,
    passes: 1,
    lineIntervalMm: 0.1,
    kerfOffsetMm: 0,
    airAssist: true,
    output: true,
    visible: true,
  },
  {
    id: "layer-hidden",
    name: "Hidden",
    color: "#3B82F6",
    swatchColor: "#3B82F6",
    mode: "line",
    speedMmMin: 1000,
    powerPercent: 30,
    passes: 1,
    lineIntervalMm: 0.1,
    kerfOffsetMm: 0,
    airAssist: false,
    output: false,
    visible: false,
  },
];

const sampleShapes: CanvasShape[] = [
  {
    id: "rect-1",
    type: "rect",
    layerId: 'layer-"cut"&<1>',
    x: 10,
    y: 20,
    width: 30,
    height: 15,
    rotation: 0,
  },
  {
    id: "line-1",
    type: "line",
    layerId: 'layer-"cut"&<1>',
    x1: 0,
    y1: 0,
    x2: 25,
    y2: 0,
  },
  {
    id: "hidden-rect",
    type: "rect",
    layerId: "layer-hidden",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
  },
];

describe("exporters", () => {
  it("escapes XML attributes safely", () => {
    expect(escapeXmlAttr(`a&b"c'd<e>f`)).toBe("a&amp;b&quot;c&apos;d&lt;e&gt;f");
  });

  it("exports SVG with escaped layer attributes and omits hidden layers", () => {
    const svg = exportShapesToSvg(sampleShapes, sampleLayers, 200, 100);
    expect(svg).toContain('id="layer-&quot;cut&quot;&amp;&lt;1&gt;"');
    expect(svg).toContain('stroke="#EF4444"');
    expect(svg).not.toContain("layer-hidden");
    expect(svg).toContain("<path d=");
  });

  it("maps hex colors to nearest ACI code", () => {
    expect(hexToAci("#EF4444")).toBe(1);
    expect(hexToAci("#3B82F6")).toBe(5);
    expect(hexToAci("invalid")).toBe(7);
  });

  it("exports DXF with TABLES/LAYER section, LINE, POLYLINE and omits hidden layers", () => {
    const dxf = exportShapesToDxf(sampleShapes, sampleLayers);
    expect(dxf).toContain("\nTABLES\n");
    expect(dxf).toContain("\nLAYER\n");
    expect(dxf).toContain("\nCut_Red\n");
    expect(dxf).toContain("\n62\n1\n");
    expect(dxf).toContain("\nLINE\n");
    expect(dxf).toContain("\nPOLYLINE\n");
    expect(dxf).not.toContain("\nHidden\n");
    expect(dxf.endsWith("EOF")).toBe(true);
  });

  it("round-trips project JSON serialization", () => {
    const raw = serializeProject(sampleShapes, sampleLayers, 300, 200);
    const parsed = parseProject(raw);
    expect(parsed.format).toBe("lightcore-project");
    expect(parsed.version).toBe(1);
    expect(parsed.workWidthMm).toBe(300);
    expect(parsed.workHeightMm).toBe(200);
    expect(parsed.shapes).toHaveLength(3);
    expect(parsed.layers).toHaveLength(2);
    expect(() => parseProject("{}")).toThrow();
  });
});
