import { describe, expect, it } from "vitest";
import {
  deleteCustomPageSize,
  deleteCustomVinylMaterial,
  mergeImportedVinylMaterialsJson,
  sanitizeCustomPageSize,
  sanitizeCustomVinylMaterial,
  upsertCustomPageSize,
  upsertCustomVinylMaterial,
} from "./vinylUserPresets";

describe("vinylUserPresets", () => {
  it("clamps and sanitizes custom vinyl material entries", () => {
    const mat = sanitizeCustomVinylMaterial({
      name: "  Oracal 651 Parlak  ",
      force: 99,
      speed: 0,
      passes: 25,
      closedOvercutMm: -1,
      lineOvercutMm: 9,
      mirrorRecommended: false,
      trackEnhancing: true,
      matRecommended: "12x12",
      notes: "Test edildi",
    });
    expect(mat).not.toBeNull();
    expect(mat?.name).toBe("Oracal 651 Parlak");
    expect(mat?.force).toBe(40);
    expect(mat?.speed).toBe(1);
    expect(mat?.passes).toBe(10);
    expect(mat?.closedOvercutMm).toBe(0);
    expect(mat?.lineOvercutMm).toBe(2);
  });

  it("upserts, merges imported JSON without duplicates, and deletes materials", () => {
    let list = upsertCustomVinylMaterial([], {
      id: "m1",
      name: "PU HTV Beyaz",
      force: 16,
      speed: 10,
      passes: 1,
      closedOvercutMm: 0.3,
      lineOvercutMm: 0.1,
      mirrorRecommended: true,
      trackEnhancing: false,
      matRecommended: "12x12",
      notes: "",
    });
    expect(list).toHaveLength(1);

    const merged = mergeImportedVinylMaterialsJson(
      list,
      JSON.stringify([
        { name: "pu htv beyaz", force: 18, speed: 9, passes: 1 },
        { name: "Laminasyonlu Kuşe", force: 26, speed: 6, passes: 2 },
      ]),
    );
    expect(merged.addedCount).toBe(1);
    expect(merged.list).toHaveLength(2);
    expect(merged.list.find((m) => m.name.toLowerCase() === "pu htv beyaz")?.force).toBe(18);

    list = deleteCustomVinylMaterial(merged.list, "m1");
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("Laminasyonlu Kuşe");
  });

  it("throws on malformed JSON import", () => {
    expect(() => mergeImportedVinylMaterialsJson([], "{}")).toThrow();
  });

  it("sanitizes, upserts and deletes custom page sizes", () => {
    expect(sanitizeCustomPageSize({ name: "  ", w: 210, h: 297 })).toBeNull();
    let pages = upsertCustomPageSize([], { id: "p1", name: "Etiket 13x18", w: 130, h: 180 });
    expect(pages).toHaveLength(1);
    pages = upsertCustomPageSize(pages, { id: "p2", name: "Etiket 13x18", w: 135, h: 185 });
    expect(pages).toHaveLength(1);
    expect(pages[0].w).toBe(135);
    pages = deleteCustomPageSize(pages, pages[0].id);
    expect(pages).toHaveLength(0);
  });
});
