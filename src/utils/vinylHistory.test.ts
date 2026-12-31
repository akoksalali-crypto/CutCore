import { describe, expect, it } from "vitest";
import {
  canVinylRedo,
  canVinylUndo,
  clearVinylHistory,
  cloneShapeOffsets,
  createVinylHistory,
  peekVinylRedoLabel,
  peekVinylUndoLabel,
  popVinylRedo,
  popVinylUndo,
  pushVinylHistory,
} from "./vinylHistory";

interface MockSnap {
  value: number;
  offsets: Record<string, [number, number]>;
}

describe("vinylHistory", () => {
  it("supports push, undo, and redo round-trip preserving metadata", () => {
    let h = createVinylHistory<MockSnap>(10);
    expect(canVinylUndo(h)).toBe(false);
    expect(canVinylRedo(h)).toBe(false);
    expect(peekVinylUndoLabel(h)).toBeNull();
    expect(peekVinylRedoLabel(h)).toBeNull();

    h = pushVinylHistory(h, {
      label: "Parça taşıma",
      before: { value: 0, offsets: {} },
      after: { value: 1, offsets: { a: [5, 10] } },
      mutatedCanvas: false,
    });
    h = pushVinylHistory(h, {
      label: "Sticker konturu oluştur",
      before: { value: 1, offsets: { a: [5, 10] } },
      after: { value: 2, offsets: { a: [5, 10] } },
      mutatedCanvas: true,
    });

    expect(canVinylUndo(h)).toBe(true);
    expect(canVinylRedo(h)).toBe(false);
    expect(peekVinylUndoLabel(h)).toBe("Sticker konturu oluştur");

    const undo1 = popVinylUndo(h);
    h = undo1.state;
    expect(undo1.entry?.label).toBe("Sticker konturu oluştur");
    expect(undo1.entry?.mutatedCanvas).toBe(true);
    expect(undo1.entry?.before.value).toBe(1);
    expect(peekVinylUndoLabel(h)).toBe("Parça taşıma");
    expect(peekVinylRedoLabel(h)).toBe("Sticker konturu oluştur");
    expect(canVinylRedo(h)).toBe(true);

    const redo1 = popVinylRedo(h);
    h = redo1.state;
    expect(redo1.entry?.label).toBe("Sticker konturu oluştur");
    expect(redo1.entry?.after.value).toBe(2);
    expect(canVinylRedo(h)).toBe(false);
    expect(h.past.length).toBe(2);
  });

  it("clears redo stack when pushing a new entry", () => {
    let h = createVinylHistory<number>(10);
    h = pushVinylHistory(h, { label: "A", before: 0, after: 1, mutatedCanvas: false });
    h = pushVinylHistory(h, { label: "B", before: 1, after: 2, mutatedCanvas: false });

    const u = popVinylUndo(h);
    h = u.state;
    expect(canVinylRedo(h)).toBe(true);

    h = pushVinylHistory(h, { label: "C", before: 1, after: 3, mutatedCanvas: false });
    expect(canVinylRedo(h)).toBe(false);
    expect(h.future).toEqual([]);
    expect(h.past.map((e) => e.label)).toEqual(["A", "C"]);
  });

  it("enforces maxEntries cap by dropping oldest entries", () => {
    let h = createVinylHistory<number>(2);
    h = pushVinylHistory(h, { label: "1", before: 0, after: 1, mutatedCanvas: false });
    h = pushVinylHistory(h, { label: "2", before: 1, after: 2, mutatedCanvas: false });
    h = pushVinylHistory(h, { label: "3", before: 2, after: 3, mutatedCanvas: false });

    expect(h.past.map((e) => e.label)).toEqual(["2", "3"]);

    h = clearVinylHistory<number>(5);
    expect(h.past).toEqual([]);
    expect(h.future).toEqual([]);
    expect(h.maxEntries).toBe(5);
  });

  it("returns null entry and unchanged state when undoing or redoing empty stacks", () => {
    const empty = createVinylHistory<number>(10);
    const u = popVinylUndo(empty);
    expect(u.entry).toBeNull();
    expect(u.state).toBe(empty);

    const r = popVinylRedo(empty);
    expect(r.entry).toBeNull();
    expect(r.state).toBe(empty);
  });

  it("cloneShapeOffsets creates independent tuple copies", () => {
    const original: Record<string, [number, number]> = {
      s1: [1.5, -2.5],
      s2: [10, 20],
    };
    const cloned = cloneShapeOffsets(original);
    cloned.s1[0] = 999;
    cloned.s3 = [3, 4];

    expect(original.s1).toEqual([1.5, -2.5]);
    expect(original.s2).toEqual([10, 20]);
    expect("s3" in original).toBe(false);
  });
});
