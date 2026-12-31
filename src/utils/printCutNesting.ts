import type {
  BoundsMm,
  CanvasShape,
  LayerConfig,
  NestPartInput,
  NestPlacement,
  VectorSubpath,
} from "../types";
import {
  getSelectionBounds,
  rotatePointCCW,
  rotateShapeAround,
  shapeToWorldPolylines,
  translateShape,
} from "./cadGeometry";

export interface PrintCutNestGroup {
  groupKey: string;
  memberIds: string[];
  shapes: CanvasShape[];
  bounds: BoundsMm;
  hullPaths: VectorSubpath[];
}

function subpathArea(sp: VectorSubpath): number {
  const pts = sp.points;
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

function boundsToRectSubpath(b: BoundsMm): VectorSubpath {
  return {
    points: [
      [b.minX, b.minY],
      [b.maxX, b.minY],
      [b.maxX, b.maxY],
      [b.minX, b.maxY],
    ],
    closed: true,
    customStart: false,
  };
}

/**
 * Groups canvas shapes into atomic Print & Cut nesting units (e.g., sticker image + Kiss/Die contours sharing `groupId`).
 * Prefers the largest closed vector contour as the true-shape hull so irregular stickers interlock cleanly.
 */
export function buildPrintCutNestGroups(
  shapes: CanvasShape[],
  layers: LayerConfig[],
): PrintCutNestGroup[] {
  const activeLayerIds = new Set(
    layers.filter((l) => l.visible && !l.isToolLayer && l.output).map((l) => l.id),
  );

  const buckets = new Map<string, CanvasShape[]>();
  const order: string[] = [];

  for (const sh of shapes) {
    const key = sh.groupId ? `g:${sh.groupId}` : `s:${sh.id}`;
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)!.push(sh);
  }

  const groups: PrintCutNestGroup[] = [];
  for (const key of order) {
    const members = buckets.get(key) ?? [];
    if (!members.some((m) => activeLayerIds.has(m.layerId))) continue;
    const bounds = getSelectionBounds(members);
    if (!bounds) continue;

    // Pick the largest closed vector contour (typically Die-Cut or Kiss-Cut) for true-shape interlocking
    let bestContour: VectorSubpath | null = null;
    let bestArea = 0;
    for (const m of members) {
      if (m.type === "image") continue;
      for (const sp of shapeToWorldPolylines(m)) {
        if (!sp.closed || sp.points.length < 3) continue;
        const a = subpathArea(sp);
        if (a > bestArea) {
          bestArea = a;
          bestContour = sp;
        }
      }
    }

    groups.push({
      groupKey: key,
      memberIds: members.map((m) => m.id),
      shapes: members,
      bounds,
      hullPaths: bestContour ? [bestContour] : [boundsToRectSubpath(bounds)],
    });
  }

  return groups;
}

export function nestGroupsToParts(
  groups: PrintCutNestGroup[],
  quantityForGroup: (g: PrintCutNestGroup) => number = () => 1,
): NestPartInput[] {
  return groups.map((g) => ({
    id: g.groupKey,
    paths: g.hullPaths,
    quantity: Math.max(1, Math.min(200, Math.round(quantityForGroup(g)))),
  }));
}

function cloneShapeWithId(sh: CanvasShape, id: string, groupId?: string): CanvasShape {
  const cloned = JSON.parse(JSON.stringify(sh)) as CanvasShape;
  cloned.id = id;
  if (groupId !== undefined) {
    cloned.groupId = groupId;
  } else {
    delete cloned.groupId;
  }
  return cloned;
}

function getRotatedHullMin(
  hullPaths: VectorSubpath[],
  deg: number,
  cx: number,
  cy: number,
): { minX: number; minY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  for (const sp of hullPaths) {
    for (const [px, py] of sp.points) {
      const [rx, ry] = rotatePointCCW(px, py, cx, cy, deg);
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        if (rx < minX) minX = rx;
        if (ry < minY) minY = ry;
      }
    }
  }
  return Number.isFinite(minX) && Number.isFinite(minY) ? { minX, minY } : null;
}

/**
 * Applies Rust `NestPlacement[]` results rigidly to grouped shapes (zero drift between image & Kiss/Die contours).
 * Copies with `copyIndex > 0` are cloned with fresh IDs and a shared fresh `groupId`.
 */
export function applyNestPlacementsToShapes(
  groups: PrintCutNestGroup[],
  placements: NestPlacement[],
  allShapes: CanvasShape[],
  makeId: (prefix: string) => string,
  options?: { keepUnplaced?: boolean; parkOffsetXMm?: number; parkSpacingMm?: number },
): { shapes: CanvasShape[]; placedCount: number; placedMemberIds: string[] } {
  const groupByKey = new Map(groups.map((g) => [g.groupKey, g]));
  const participatingIds = new Set<string>();
  for (const g of groups) {
    for (const id of g.memberIds) participatingIds.add(id);
  }

  const placedSourceKeys = new Set<string>();
  const outPlaced: CanvasShape[] = [];
  const placedMemberIds: string[] = [];
  let maxPlacedX = 0;

  for (const pl of placements) {
    const grp = groupByKey.get(pl.sourceId);
    if (!grp) continue;
    placedSourceKeys.add(grp.groupKey);

    const isClone = pl.copyIndex > 0;
    const newGroupId = isClone && grp.shapes.length > 1
      ? makeId("grp-nest")
      : isClone
        ? undefined
        : grp.shapes[0]?.groupId;

    const workingMembers = isClone
      ? grp.shapes.map((sh) => cloneShapeWithId(sh, makeId(sh.type), newGroupId))
      : grp.shapes.map((sh) => JSON.parse(JSON.stringify(sh)) as CanvasShape);

    const cx = (grp.bounds.minX + grp.bounds.maxX) / 2;
    const cy = (grp.bounds.minY + grp.bounds.maxY) / 2;
    const deg = pl.rotationDeg || 0;

    const rotated = Math.abs(deg) > 1e-4
      ? workingMembers.map((sh) => rotateShapeAround(sh, deg, cx, cy))
      : workingMembers;

    const rotHullMin = getRotatedHullMin(grp.hullPaths, deg, cx, cy);
    const fallbackBounds = rotHullMin ?? getSelectionBounds(rotated) ?? grp.bounds;
    const dx = pl.dx - fallbackBounds.minX;
    const dy = pl.dy - fallbackBounds.minY;
    const finalMembers = rotated.map((sh) => translateShape(sh, dx, dy));

    const finalBounds = getSelectionBounds(finalMembers);
    if (finalBounds && finalBounds.maxX > maxPlacedX) {
      maxPlacedX = finalBounds.maxX;
    }

    for (const m of finalMembers) {
      outPlaced.push(m);
      placedMemberIds.push(m.id);
    }
  }

  const preservedNonParticipating = allShapes.filter((sh) => !participatingIds.has(sh.id));
  const preservedUnplaced: CanvasShape[] = [];
  if (options?.keepUnplaced !== false) {
    const unplacedGroups = groups.filter((g) => !placedSourceKeys.has(g.groupKey));
    if (unplacedGroups.length > 0) {
      const parkX = options?.parkOffsetXMm ?? maxPlacedX + 10;
      const parkSpacing = options?.parkSpacingMm ?? 5;
      let cursorY = 0;
      for (const g of unplacedGroups) {
        const dx = parkX - g.bounds.minX;
        const dy = cursorY - g.bounds.minY;
        const h = Math.max(0.5, g.bounds.maxY - g.bounds.minY);
        for (const sh of g.shapes) {
          preservedUnplaced.push(translateShape(sh, dx, dy));
        }
        cursorY += h + parkSpacing;
      }
    }
  }

  return {
    shapes: [...preservedNonParticipating, ...outPlaced, ...preservedUnplaced],
    placedCount: placements.length,
    placedMemberIds,
  };
}

/**
 * Clones a Print & Cut group (all shapes sharing `targetShape`'s `groupId`, or just `targetShape`)
 * with fresh IDs and a fresh shared `groupId` when the group has multiple members.
 */
export function clonePrintCutGroupShapes(
  allShapes: CanvasShape[],
  targetShapeId: string,
  makeId: (prefix: string) => string,
): {
  nextShapes: CanvasShape[];
  clonedMembers: CanvasShape[];
  sourceToCloneId: Record<string, string>;
  primaryCloneId: string;
} | null {
  const targetShape = allShapes.find((s) => s.id === targetShapeId);
  if (!targetShape) return null;

  const members = targetShape.groupId
    ? allShapes.filter((s) => s.groupId === targetShape.groupId)
    : [targetShape];

  const newGroupId = members.length > 1 ? makeId("grp-dup") : undefined;
  const sourceToCloneId: Record<string, string> = {};
  const clonedMembers: CanvasShape[] = [];

  for (const sh of members) {
    const newId = makeId(sh.type);
    const cloned = cloneShapeWithId(sh, newId, newGroupId);
    sourceToCloneId[sh.id] = newId;
    clonedMembers.push(cloned);
  }

  return {
    nextShapes: [...allShapes, ...clonedMembers],
    clonedMembers,
    sourceToCloneId,
    primaryCloneId: sourceToCloneId[targetShape.id] ?? clonedMembers[0].id,
  };
}

/**
 * Returns the next/previous unique Print & Cut group representative `shapeId` for Tab cycling.
 * Prefers `placedImages` first, then unrepresented `placedShapes` grouped by `groupId ?? shapeId`.
 */
export function getNextPrintCutGroupId(
  placedImages: ReadonlyArray<{ shapeId: string; groupId?: string | null }>,
  placedShapes: ReadonlyArray<{ shapeId: string; groupId?: string | null }>,
  currentSelectedId: string | null,
  dir: 1 | -1,
): string | null {
  const seenKeys = new Set<string>();
  const reps: Array<{ key: string; shapeId: string }> = [];
  const memberToRep = new Map<string, string>();

  for (const im of placedImages) {
    const key = im.groupId ? `g:${im.groupId}` : `s:${im.shapeId}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      reps.push({ key, shapeId: im.shapeId });
    }
    const rep = reps.find((r) => r.key === key);
    if (rep) memberToRep.set(im.shapeId, rep.shapeId);
  }

  for (const ps of placedShapes) {
    const key = ps.groupId ? `g:${ps.groupId}` : `s:${ps.shapeId}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      reps.push({ key, shapeId: ps.shapeId });
    }
    const rep = reps.find((r) => r.key === key);
    if (rep) memberToRep.set(ps.shapeId, rep.shapeId);
  }

  if (reps.length === 0) return null;
  if (!currentSelectedId) {
    return dir === 1 ? reps[0].shapeId : reps[reps.length - 1].shapeId;
  }

  const normalizedId = memberToRep.get(currentSelectedId) ?? currentSelectedId;
  const idx = reps.findIndex((r) => r.shapeId === normalizedId);
  if (idx === -1) {
    return dir === 1 ? reps[0].shapeId : reps[reps.length - 1].shapeId;
  }
  const nextIdx = (idx + dir + reps.length) % reps.length;
  return reps[nextIdx].shapeId;
}
