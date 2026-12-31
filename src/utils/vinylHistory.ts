export interface VinylHistoryEntry<TSnap> {
  label: string;
  before: TSnap;
  after: TSnap;
  mutatedCanvas: boolean;
}

export interface VinylHistoryState<TSnap> {
  past: VinylHistoryEntry<TSnap>[];
  future: VinylHistoryEntry<TSnap>[];
  maxEntries: number;
}

export function createVinylHistory<TSnap>(maxEntries = 40): VinylHistoryState<TSnap> {
  return {
    past: [],
    future: [],
    maxEntries: Math.max(1, maxEntries),
  };
}

export function clearVinylHistory<TSnap>(maxEntries = 40): VinylHistoryState<TSnap> {
  return createVinylHistory<TSnap>(maxEntries);
}

export function pushVinylHistory<TSnap>(
  state: VinylHistoryState<TSnap>,
  entry: VinylHistoryEntry<TSnap>,
): VinylHistoryState<TSnap> {
  const nextPast = [...state.past, entry];
  return {
    past: nextPast.length > state.maxEntries ? nextPast.slice(nextPast.length - state.maxEntries) : nextPast,
    future: [],
    maxEntries: state.maxEntries,
  };
}

export function popVinylUndo<TSnap>(
  state: VinylHistoryState<TSnap>,
): { state: VinylHistoryState<TSnap>; entry: VinylHistoryEntry<TSnap> | null } {
  if (state.past.length === 0) {
    return { state, entry: null };
  }
  const entry = state.past[state.past.length - 1];
  const nextFuture = [entry, ...state.future];
  return {
    state: {
      past: state.past.slice(0, -1),
      future: nextFuture.length > state.maxEntries ? nextFuture.slice(0, state.maxEntries) : nextFuture,
      maxEntries: state.maxEntries,
    },
    entry,
  };
}

export function popVinylRedo<TSnap>(
  state: VinylHistoryState<TSnap>,
): { state: VinylHistoryState<TSnap>; entry: VinylHistoryEntry<TSnap> | null } {
  if (state.future.length === 0) {
    return { state, entry: null };
  }
  const [entry, ...restFuture] = state.future;
  const nextPast = [...state.past, entry];
  return {
    state: {
      past: nextPast.length > state.maxEntries ? nextPast.slice(nextPast.length - state.maxEntries) : nextPast,
      future: restFuture,
      maxEntries: state.maxEntries,
    },
    entry,
  };
}

export function canVinylUndo<TSnap>(state: VinylHistoryState<TSnap>): boolean {
  return state.past.length > 0;
}

export function canVinylRedo<TSnap>(state: VinylHistoryState<TSnap>): boolean {
  return state.future.length > 0;
}

export function peekVinylUndoLabel<TSnap>(state: VinylHistoryState<TSnap>): string | null {
  if (state.past.length === 0) return null;
  return state.past[state.past.length - 1].label;
}

export function peekVinylRedoLabel<TSnap>(state: VinylHistoryState<TSnap>): string | null {
  if (state.future.length === 0) return null;
  return state.future[0].label;
}

export function cloneShapeOffsets(
  offsets: Record<string, [number, number]>,
): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const [key, value] of Object.entries(offsets)) {
    out[key] = [value[0], value[1]];
  }
  return out;
}
