import { describe, expect, it } from "vitest";
import {
  SIZING_TEMPLATES,
  buildSizingTemplatePolylines,
  createSizingTemplateShape,
} from "./sizingTemplates";

describe("sizingTemplates", () => {
  it("builds centered polylines for every defined template", () => {
    for (const tpl of SIZING_TEMPLATES) {
      const polys = buildSizingTemplatePolylines(tpl.id, 150, 150);
      expect(polys.length).toBeGreaterThanOrEqual(2);
      const shape = createSizingTemplateShape(`tpl-${tpl.id}`, tpl.id, 300, 300);
      expect(shape).not.toBeNull();
      expect(shape?.layerId).toBe("layer-tool-1");
      if (shape) {
        const cx = shape.x + shape.width * 0.5;
        expect(Math.abs(cx - 150)).toBeLessThan(1e-2);
      }
    }
  });

  it("includes center fold line for folding cards", () => {
    const polys = buildSizingTemplatePolylines("card_a6", 150, 150);
    expect(polys).toHaveLength(2);
    expect(polys[0].closed).toBe(true);
    expect(polys[1].closed).toBe(false);
    expect(polys[1].points[0][0]).toBeCloseTo(150, 3);
  });

  it("returns empty list for unknown template id", () => {
    expect(buildSizingTemplatePolylines("unknown", 100, 100)).toEqual([]);
  });
});
