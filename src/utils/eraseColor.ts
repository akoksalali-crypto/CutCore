import type { EraseColorOp } from "../types";

const MAX_RGB_DIST = Math.sqrt(255 * 255 * 3);

/**
 * RGBA piksel tamponu üzerinde sıralı renk silme işlemlerini (Rust `apply_erase_color_ops_rgba`
 * ile aynı Öklid RGB uzaklığı + 4-bağlı BFS + kenar de-fringe algoritması) uygular.
 * `Int32Array` kuyruk ve `Uint8Array` ziyaret maskesi ile 1600×1600 görsellerde akıcıdır.
 */
export function applyEraseColorOpsToBuffer(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  ops: EraseColorOp[],
): number {
  const total = width * height;
  if (width <= 0 || height <= 0 || ops.length === 0) return 0;

  let totalErased = 0;
  let visited: Uint8Array | null = null;
  let queue: Int32Array | null = null;
  let erasedMask: Uint8Array | null = null;
  let touchedMask: Uint8Array | null = null;

  for (const op of ops) {
    if (
      !Number.isFinite(op.xNorm) ||
      !Number.isFinite(op.yNorm) ||
      !Number.isFinite(op.tolerancePct)
    ) {
      continue;
    }

    const sx = Math.round(Math.max(0, Math.min(1, op.xNorm)) * Math.max(0, width - 1));
    const sy = Math.round(Math.max(0, Math.min(1, op.yNorm)) * Math.max(0, height - 1));
    const seedP = sy * width + sx;
    const seedBase = seedP * 4;
    const sr = data[seedBase];
    const sg = data[seedBase + 1];
    const sb = data[seedBase + 2];
    const sa = data[seedBase + 3];
    if (sa === 0) continue;

    const tol = Math.max(0.5, Math.min(80, op.tolerancePct));
    const thresh = (tol / 100) * MAX_RGB_DIST;
    const threshSq = thresh * thresh;

    if (!erasedMask) erasedMask = new Uint8Array(total);
    else erasedMask.fill(0);

    const erasedIndices: number[] = [];
    const wantFeather = op.featherPx > 0;

    if (op.contiguous) {
      if (!visited) visited = new Uint8Array(total);
      else visited.fill(0);
      if (!queue) queue = new Int32Array(total);

      let head = 0;
      let tail = 0;
      visited[seedP] = 1;
      queue[tail++] = seedP;

      while (head < tail) {
        const p = queue[head++];
        const base = p * 4;
        if (data[base + 3] === 0) continue;
        const dr = data[base] - sr;
        const dg = data[base + 1] - sg;
        const db = data[base + 2] - sb;
        if (dr * dr + dg * dg + db * db > threshSq) continue;

        data[base + 3] = 0;
        erasedMask[p] = 1;
        totalErased += 1;
        if (wantFeather) erasedIndices.push(p);

        const cx = p % width;
        const cy = (p - cx) / width;
        if (cx > 0) {
          const np = p - 1;
          if (visited[np] === 0) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        }
        if (cx + 1 < width) {
          const np = p + 1;
          if (visited[np] === 0) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        }
        if (cy > 0) {
          const np = p - width;
          if (visited[np] === 0) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        }
        if (cy + 1 < height) {
          const np = p + width;
          if (visited[np] === 0) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        }
      }
    } else {
      for (let p = 0; p < total; p++) {
        const base = p * 4;
        if (data[base + 3] === 0) continue;
        const dr = data[base] - sr;
        const dg = data[base + 1] - sg;
        const db = data[base + 2] - sb;
        if (dr * dr + dg * dg + db * db <= threshSq) {
          data[base + 3] = 0;
          erasedMask[p] = 1;
          totalErased += 1;
          if (wantFeather) erasedIndices.push(p);
        }
      }
    }

    const feather = Math.min(2, Math.max(0, Math.round(op.featherPx)));
    if (feather > 0 && erasedIndices.length > 0) {
      const haloOuter = Math.max(thresh * 1.45, thresh + 1);
      const haloOuterSq = haloOuter * haloOuter;
      if (!touchedMask) touchedMask = new Uint8Array(total);
      else touchedMask.fill(0);

      for (let i = 0; i < erasedIndices.length; i++) {
        const p = erasedIndices[i];
        const ex = p % width;
        const ey = (p - ex) / width;
        for (let dy = -feather; dy <= feather; dy++) {
          const ny = ey + dy;
          if (ny < 0 || ny >= height) continue;
          const rowOff = ny * width;
          for (let dx = -feather; dx <= feather; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = ex + dx;
            if (nx < 0 || nx >= width) continue;
            const np = rowOff + nx;
            if (erasedMask[np] !== 0 || touchedMask[np] !== 0) continue;
            const base = np * 4;
            const alpha = data[base + 3];
            if (alpha === 0) continue;
            const dr = data[base] - sr;
            const dg = data[base + 1] - sg;
            const db = data[base + 2] - sb;
            const dSq = dr * dr + dg * dg + db * db;
            if (dSq <= haloOuterSq) {
              touchedMask[np] = 1;
              const d = Math.sqrt(dSq);
              const ratio = Math.max(0, Math.min(1, (d - thresh) / (haloOuter - thresh)));
              data[base + 3] = Math.round(alpha * ratio);
            }
          }
        }
      }
    }
  }

  return totalErased;
}

/**
 * Alpha kanalı üzerinde (Silgi veya Geri Getir) yumuşak/sert fırça darbesi uygular.
 * `x0, y0 -> x1, y1` arasını otomatik örnekleyerek kesintisiz çizgi üretir.
 * Dönen değer güncellenen dirty rect bilgisidir (`null` = değişiklik yok).
 */
export function applyBrushStrokeToAlpha(
  alpha: Uint8ClampedArray,
  origAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radiusPx: number,
  hardness: number,
  mode: "erase" | "restore",
): { changed: number; minX: number; minY: number; maxX: number; maxY: number } | null {
  if (width <= 0 || height <= 0 || radiusPx <= 0) return null;
  const r = Math.max(1, radiusPx);
  const rSq = r * r;
  const h = Math.max(0, Math.min(1, hardness));
  const softSpan = Math.max(1e-4, 1 - h);

  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, r * 0.25);
  const steps = Math.max(1, Math.ceil(dist / step));

  let changed = 0;
  let dirtyMinX = width;
  let dirtyMinY = height;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    const cx = x0 + dx * u;
    const cy = y0 + dy * u;
    const minX = Math.max(0, Math.floor(cx - r));
    const maxX = Math.min(width - 1, Math.ceil(cx + r));
    const minY = Math.max(0, Math.floor(cy - r));
    const maxY = Math.min(height - 1, Math.ceil(cy + r));

    for (let y = minY; y <= maxY; y++) {
      const oy = y - cy;
      const oySq = oy * oy;
      const rowOff = y * width;
      for (let x = minX; x <= maxX; x++) {
        const ox = x - cx;
        const dSq = ox * ox + oySq;
        if (dSq > rSq) continue;

        const d = Math.sqrt(dSq);
        const t = d / r;
        const strength = t <= h ? 1 : Math.max(0, Math.min(1, 1 - (t - h) / softSpan));
        if (strength <= 0) continue;

        const p = rowOff + x;
        const cur = alpha[p];
        let next = cur;
        if (mode === "erase") {
          const target = Math.round(255 * (1 - strength));
          if (target < cur) {
            next = strength >= 0.999 ? 0 : Math.min(cur, target);
          }
        } else {
          const origA = origAlpha[p];
          if (origA > cur) {
            const target = Math.round(cur + (origA - cur) * strength);
            next = Math.min(origA, Math.max(cur, strength >= 0.999 ? origA : target));
          }
        }

        if (next !== cur) {
          alpha[p] = next;
          changed += 1;
          if (x < dirtyMinX) dirtyMinX = x;
          if (x > dirtyMaxX) dirtyMaxX = x;
          if (y < dirtyMinY) dirtyMinY = y;
          if (y > dirtyMaxY) dirtyMaxY = y;
        }
      }
    }
  }

  if (changed === 0) return null;
  return { changed, minX: dirtyMinX, minY: dirtyMinY, maxX: dirtyMaxX, maxY: dirtyMaxY };
}
