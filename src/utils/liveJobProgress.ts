import type { MachineOrigin, PreviewSegment } from "../types";
import { machineToCanvasMm } from "./machineSettings";

export interface LiveJobProgressIndex {
  ackedCount: number;
  sentCount: number;
}

function upperBoundGcodeLine(segments: PreviewSegment[], targetLine: number): number {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((segments[mid].gcodeLine ?? 0) <= targetLine) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Canlı GRBL akış ilerlemesini (`acked_lines`, `sent_lines`, `total_lines`) önizleme
 * segment dizisi indekslerine deterministik olarak eşler.
 * Segmentlerde `gcodeLine` varsa ikili arama ile tam satır hizalaması yapar; yoksa
 * segment indeks oranına düşer (örn. vinil veya eski kayıtlı işler).
 */
export function computeLiveJobProgressIndex(
  segments: PreviewSegment[],
  totalGcodeLines: number,
  ackedLines: number,
  sentLines: number,
  totalStreamLines: number,
): LiveJobProgressIndex {
  const n = segments.length;
  if (n === 0) return { ackedCount: 0, sentCount: 0 };

  const denom = totalStreamLines > 0 ? totalStreamLines : Math.max(1, totalGcodeLines);
  const ackedRatio = Math.max(0, Math.min(1, ackedLines / denom));
  const sentRatio = Math.max(ackedRatio, Math.min(1, sentLines / denom));

  const hasLineMap = (segments[n - 1].gcodeLine ?? 0) > 0;
  if (hasLineMap) {
    const baseLines = Math.max(1, totalGcodeLines);
    const ackLine = ackedRatio * baseLines;
    const sentLine = sentRatio * baseLines;
    const ackedCount = ackedLines <= 0 ? 0 : ackedLines >= denom ? n : upperBoundGcodeLine(segments, ackLine);
    const sentCount = sentLines <= 0 ? 0 : sentLines >= denom ? n : upperBoundGcodeLine(segments, sentLine);
    return {
      ackedCount,
      sentCount: Math.max(ackedCount, sentCount),
    };
  }

  const ackedCount = Math.round(ackedRatio * n);
  const sentCount = Math.round(sentRatio * n);
  return {
    ackedCount,
    sentCount: Math.max(ackedCount, sentCount),
  };
}

/**
 * Makinenin raporladığı `wpos` koordinatını tuval mm koordinatına çevirir.
 * `alignToJob` açıksa ve `jobOffsetMm` mevcutsa ters iş kaydırmasını uygular,
 * böylece `current_position` / `user_origin` modlarında imleç doğrudan tasarımın üzerinde görünür.
 */
export function resolveLiveLaserCanvasMm(
  wpos: { x: number; y: number },
  workWidthMm: number,
  workHeightMm: number,
  machineOrigin: MachineOrigin,
  jobOffsetMm?: [number, number],
  alignToJob = false,
): [number, number] {
  const [cx, cy] = machineToCanvasMm(wpos.x, wpos.y, workWidthMm, workHeightMm, machineOrigin);
  if (alignToJob && jobOffsetMm) {
    return [cx - jobOffsetMm[0], cy - jobOffsetMm[1]];
  }
  return [cx, cy];
}

/**
 * Bir önizleme segmentini tuval mm koordinatına çevirir ve istenirse `jobOffsetMm`
 * ters kaydırmasıyla doğrudan tuvaldeki tasarım üzerine hizalar.
 */
export function segmentToAlignedCanvasMm(
  seg: PreviewSegment,
  workWidthMm: number,
  workHeightMm: number,
  machineOrigin: MachineOrigin,
  jobOffsetMm?: [number, number],
  alignToJob = false,
): [number, number, number, number] {
  const [x1, y1] = machineToCanvasMm(seg.x1, seg.y1, workWidthMm, workHeightMm, machineOrigin);
  const [x2, y2] = machineToCanvasMm(seg.x2, seg.y2, workWidthMm, workHeightMm, machineOrigin);
  if (alignToJob && jobOffsetMm) {
    return [x1 - jobOffsetMm[0], y1 - jobOffsetMm[1], x2 - jobOffsetMm[0], y2 - jobOffsetMm[1]];
  }
  return [x1, y1, x2, y2];
}

export interface PhysicalProgressMatch {
  completedCount: number;
  partialSeg?: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    remX2: number;
    remY2: number;
    power: number;
  };
}

/**
 * GRBL'nin 15 blokluk hareket planlayıcı tamponu `ok` (`acked_lines`) yanıtını
 * motorlar henüz hareketi bitirmeden erken döner. Bu fonksiyon, tamamlanan
 * canlı izi fiziksel lazer kafası konumuna (`laserCanvasMm`) ileri-monoton
 * izdüşümle kilitleyerek izin imlecin önüne geçmesini engeller.
 */
export function syncProgressToLaserPos(
  segments: PreviewSegment[],
  ackedCount: number,
  prevCompletedCount: number,
  laserCanvasMm: [number, number],
  workWidthMm: number,
  workHeightMm: number,
  machineOrigin: MachineOrigin,
  jobOffsetMm: [number, number] | undefined,
  alignToJob: boolean,
  jobFinished: boolean,
): PhysicalProgressMatch {
  const n = segments.length;
  if (n === 0 || ackedCount <= 0) {
    return { completedCount: 0 };
  }
  const end = Math.min(ackedCount, n);
  if (jobFinished) {
    return { completedCount: end };
  }

  const safePrev = prevCompletedCount > end ? 0 : Math.max(0, prevCompletedCount);
  const start = Math.max(0, Math.min(safePrev, end - 1));
  const [lx, ly] = laserCanvasMm;

  let bestIdx = -1;
  let bestT = 0;
  let bestDistSq = Infinity;
  let bestPx = 0;
  let bestPy = 0;
  let bestCoords: [number, number, number, number] = [0, 0, 0, 0];

  for (let i = start; i < end; i++) {
    const coords = segmentToAlignedCanvasMm(
      segments[i],
      workWidthMm,
      workHeightMm,
      machineOrigin,
      jobOffsetMm,
      alignToJob,
    );
    const [x1, y1, x2, y2] = coords;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((lx - x1) * dx + (ly - y1) * dy) / lenSq)) : 1;
    const px = x1 + dx * t;
    const py = y1 + dy * t;
    const dSq = (lx - px) * (lx - px) + (ly - py) * (ly - py);

    // Eşit uzaklıkta zincirin ileri halkasını tercih et (monoton ilerleme)
    if (dSq < bestDistSq - 1e-4 || (Math.abs(dSq - bestDistSq) <= 1e-4 && i >= bestIdx)) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
      bestPx = px;
      bestPy = py;
      bestCoords = coords;
    }
  }

  if (bestIdx >= 0 && bestDistSq <= 25 * 25) {
    if (bestT >= 0.995) {
      return { completedCount: bestIdx + 1 };
    }
    return {
      completedCount: bestIdx,
      partialSeg: {
        x1: bestCoords[0],
        y1: bestCoords[1],
        x2: bestPx,
        y2: bestPy,
        remX2: bestCoords[2],
        remY2: bestCoords[3],
        power: segments[bestIdx].power,
      },
    };
  }

  return { completedCount: safePrev };
}
