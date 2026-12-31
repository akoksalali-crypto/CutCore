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
