export const PX_PER_MM = 2.5;

export function mmToCanvasX(mmX: number): number {
  return mmX * PX_PER_MM;
}

export function mmToCanvasY(mmY: number, workHeightMm: number): number {
  return (workHeightMm - mmY) * PX_PER_MM;
}

export function canvasToMmX(pxX: number): number {
  return pxX / PX_PER_MM;
}

export function canvasToMmY(pxY: number, workHeightMm: number): number {
  return workHeightMm - pxY / PX_PER_MM;
}

/** Makine koordinatında (+CCW) açıyı Konva açısına (+CW) çevirir. */
export function machineDegToKonvaDeg(deg: number): number {
  return -deg;
}

/** Konva açısını (+CW) makine koordinatı açısına (+CCW) çevirir. */
export function konvaDegToMachineDeg(deg: number): number {
  const raw = -deg;
  const normalized = ((raw % 360) + 360) % 360;
  return normalized > 180 ? normalized - 360 : normalized;
}

export function roundMm(val: number): number {
  return Math.round(val * 100) / 100;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs} sa ${mins % 60} dk ${secs} sn`;
  }
  if (mins > 0) {
    return `${mins} dk ${secs} sn`;
  }
  return `${secs} sn`;
}
