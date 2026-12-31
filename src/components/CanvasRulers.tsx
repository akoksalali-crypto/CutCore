import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Lock, Trash2, Unlock } from "lucide-react";
import type { BoundsMm } from "../types";
import { PX_PER_MM } from "../utils/coords";
import {
  RULER_SIZE_PX,
  computeRulerStepMm,
  formatRulerLabel,
  viewportXToWorldMm,
  viewportYToWorldMm,
  worldMmToViewportX,
  worldMmToViewportY,
  worldToDisplayCoord,
} from "../utils/rulerMath";

interface RulerCornerProps {
  showGuides: boolean;
  guidesLocked: boolean;
  guidesCount: number;
  crosshairRulersCount: number;
  onHideRulers: () => void;
  onToggleShowGuides: () => void;
  onToggleLockGuides: () => void;
  onAddCenterGuide: (axis: "x" | "y") => void;
  onClearGuides: () => void;
  onClearCrosshairRulers: () => void;
  onStartCrossGuideDrag: (clientX: number, clientY: number) => void;
}

export function RulerCorner({
  showGuides,
  guidesLocked,
  guidesCount,
  crosshairRulersCount,
  onHideRulers,
  onToggleShowGuides,
  onToggleLockGuides,
  onAddCenterGuide,
  onClearGuides,
  onClearCrosshairRulers,
  onStartCrossGuideDrag,
}: RulerCornerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative select-none" style={{ width: RULER_SIZE_PX, height: RULER_SIZE_PX }}>
      <button
        type="button"
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          suppressClickRef.current = false;
          dragCleanupRef.current?.();
          const startX = e.clientX;
          const startY = e.clientY;
          const cleanup = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (dragCleanupRef.current === cleanup) {
              dragCleanupRef.current = null;
            }
          };
          const onMove = (ev: MouseEvent) => {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 4) {
              cleanup();
              suppressClickRef.current = true;
              setOpen(false);
              onStartCrossGuideDrag(ev.clientX, ev.clientY);
            }
          };
          const onUp = () => {
            cleanup();
          };
          dragCleanupRef.current = cleanup;
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        }}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          setOpen((v) => !v);
        }}
        title="Tıkla: Cetvel & Kılavuz Menüsü | Sürükle: Ölçümlü Artı Cetvel Bırak (Shift: ızgaraya kilitle)"
        className="w-full h-full bg-panel-alt border-r border-b border-border flex items-center justify-center text-[8px] font-mono font-semibold text-muted hover:text-text hover:bg-surface cursor-crosshair"
      >
        mm
      </button>

      {open && (
        <div className="fixed z-[120] mt-0.5 w-52 rounded-lg border border-border bg-panel shadow-xl py-1 text-[11px] text-text">
          <button
            type="button"
            onClick={() => {
              onToggleShowGuides();
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              {showGuides ? <EyeOff className="w-3.5 h-3.5 text-muted" /> : <Eye className="w-3.5 h-3.5 text-accent" />}
              {showGuides ? "Kılavuzları Gizle" : "Kılavuzları Göster"}
            </span>
            <span className="font-mono text-[10px] text-muted">{guidesCount + crosshairRulersCount}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onToggleLockGuides();
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface flex items-center gap-1.5"
          >
            {guidesLocked ? <Unlock className="w-3.5 h-3.5 text-accent" /> : <Lock className="w-3.5 h-3.5 text-muted" />}
            <span>{guidesLocked ? "Kılavuz Kilidini Aç" : "Kılavuzları Kilitle"}</span>
          </button>

          <div className="my-1 border-t border-border" />

          <button
            type="button"
            onClick={() => {
              onAddCenterGuide("y");
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface text-left"
          >
            Yatay Merkez Kılavuzu Ekle
          </button>
          <button
            type="button"
            onClick={() => {
              onAddCenterGuide("x");
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface text-left"
          >
            Dikey Merkez Kılavuzu Ekle
          </button>

          <button
            type="button"
            disabled={guidesCount === 0}
            onClick={() => {
              onClearGuides();
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface text-left flex items-center gap-1.5 text-danger disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Tüm Kılavuzları Temizle</span>
          </button>

          <button
            type="button"
            disabled={crosshairRulersCount === 0}
            onClick={() => {
              onClearCrosshairRulers();
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface flex items-center justify-between text-danger disabled:opacity-40"
          >
            <span className="flex items-center gap-1.5">
              <Trash2 className="w-3.5 h-3.5" />
              <span>Tuval Cetvellerini Temizle</span>
            </span>
            <span className="font-mono text-[10px]">{crosshairRulersCount}</span>
          </button>

          <div className="my-1 border-t border-border" />

          <button
            type="button"
            onClick={() => {
              onHideRulers();
              setOpen(false);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-surface flex items-center justify-between text-muted hover:text-text"
          >
            <span>Cetvelleri Gizle</span>
            <span className="font-mono text-[10px]">Ctrl+R</span>
          </button>
        </div>
      )}
    </div>
  );
}

interface RulerProps {
  width: number;
  height: number;
  stagePosX: number;
  stagePosY: number;
  scale: number;
  workWidthMm: number;
  workHeightMm: number;
  originFlipX: boolean;
  originFlipY: boolean;
  selectionBounds: BoundsMm | null;
  themeKey: string;
  cursorMarkerRef: React.RefObject<HTMLDivElement>;
  onStartGuideDrag: (axis: "x" | "y", clientX: number, clientY: number) => void;
}

export function HorizontalRuler({
  width,
  stagePosX,
  scale,
  workWidthMm,
  originFlipX,
  selectionBounds,
  themeKey,
  cursorMarkerRef,
  onStartGuideDrag,
}: Omit<RulerProps, "height" | "stagePosY" | "workHeightMm" | "originFlipY">) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = Math.max(10, Math.floor(width));
    const h = RULER_SIZE_PX;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cs = getComputedStyle(document.documentElement);
    const colPanelAlt = cs.getPropertyValue("--lc-panel-alt").trim() || "#1e293b";
    const colSurface = cs.getPropertyValue("--lc-surface").trim() || "#334155";
    const colBorder = cs.getPropertyValue("--lc-border").trim() || "#475569";
    const colMuted = cs.getPropertyValue("--lc-muted").trim() || "#94a3b8";
    const colText = cs.getPropertyValue("--lc-text").trim() || "#f1f5f9";
    const colAccent = cs.getPropertyValue("--lc-accent").trim() || "#0ea5e9";

    // Out-of-bounds background
    ctx.fillStyle = colPanelAlt;
    ctx.fillRect(0, 0, w, h);

    // Workbed span highlight
    const bx0 = worldMmToViewportX(0, stagePosX, scale);
    const bx1 = worldMmToViewportX(workWidthMm, stagePosX, scale);
    const sx = Math.max(0, bx0);
    const ex = Math.min(w, bx1);
    if (ex > sx) {
      ctx.fillStyle = colSurface;
      ctx.fillRect(sx, 0, ex - sx, h);
    }

    // Selected-object band highlight (Illustrator / Figma style)
    if (selectionBounds) {
      const sel0 = worldMmToViewportX(selectionBounds.minX, stagePosX, scale);
      const sel1 = worldMmToViewportX(selectionBounds.maxX, stagePosX, scale);
      const rx0 = Math.max(0, Math.min(sel0, sel1));
      const rx1 = Math.min(w, Math.max(sel0, sel1));
      if (rx1 > rx0) {
        ctx.save();
        ctx.fillStyle = colAccent;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(rx0, 0, rx1 - rx0, h);
        ctx.globalAlpha = 0.95;
        ctx.fillRect(rx0, h - 3, rx1 - rx0, 3);
        ctx.fillRect(Math.round(rx0), 0, 1, h);
        ctx.fillRect(Math.round(rx1) - 1, 0, 1, h);
        ctx.restore();
      }
    }

    // Bottom separator line
    ctx.strokeStyle = colBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.stroke();

    // Adaptive 1-2-5 ticks
    const pxPerMm = PX_PER_MM * scale;
    const { majorMm, minorDivs } = computeRulerStepMm(pxPerMm, 48);
    const minorMm = majorMm / minorDivs;

    const minWorld = viewportXToWorldMm(0, stagePosX, scale);
    const maxWorld = viewportXToWorldMm(w, stagePosX, scale);
    const startIdx = Math.floor(minWorld / minorMm) - 1;
    const endIdx = Math.ceil(maxWorld / minorMm) + 1;

    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    for (let i = startIdx; i <= endIdx; i += 1) {
      const mm = i * minorMm;
      const vx = Math.round(worldMmToViewportX(mm, stagePosX, scale)) + 0.5;
      if (vx < -1 || vx > w + 1) continue;

      const isMajor = ((i % minorDivs) + minorDivs) % minorDivs === 0;
      const isMid = !isMajor && minorDivs % 2 === 0 && ((i % (minorDivs / 2)) + minorDivs) % (minorDivs / 2) === 0;
      const tickH = isMajor ? 10 : isMid ? 6 : 4;

      ctx.strokeStyle = isMajor ? colMuted : colBorder;
      ctx.beginPath();
      ctx.moveTo(vx, h - tickH);
      ctx.lineTo(vx, h);
      ctx.stroke();

      if (isMajor) {
        const labelVal = worldToDisplayCoord(mm, workWidthMm, originFlipX);
        ctx.fillStyle = Math.abs(mm) < 1e-6 || Math.abs(mm - workWidthMm) < 1e-6 ? colText : colMuted;
        ctx.fillText(formatRulerLabel(labelVal), vx + 2, 2);
      }
    }
  }, [width, stagePosX, scale, workWidthMm, originFlipX, selectionBounds, themeKey]);

  return (
    <div
      className="relative overflow-hidden select-none cursor-ns-resize"
      style={{ height: RULER_SIZE_PX }}
      title="Aşağı sürükleyerek yatay kılavuz çizgisi ekleyin (Shift: ızgaraya kilitle)"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        onStartGuideDrag("y", e.clientX, e.clientY);
      }}
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
      <div
        ref={cursorMarkerRef}
        className="pointer-events-none absolute top-0 bottom-0"
        style={{ left: 0, width: 2, backgroundColor: "#f59e0b", opacity: 0, willChange: "transform" }}
      >
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: -3,
            width: 0,
            height: 0,
            borderLeft: "4px solid transparent",
            borderRight: "4px solid transparent",
            borderTop: "5px solid #f59e0b",
          }}
        />
      </div>
    </div>
  );
}

export function VerticalRuler({
  height,
  stagePosY,
  scale,
  workHeightMm,
  originFlipY,
  selectionBounds,
  themeKey,
  cursorMarkerRef,
  onStartGuideDrag,
}: Omit<RulerProps, "width" | "stagePosX" | "workWidthMm" | "originFlipX">) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = RULER_SIZE_PX;
    const h = Math.max(10, Math.floor(height));
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cs = getComputedStyle(document.documentElement);
    const colPanelAlt = cs.getPropertyValue("--lc-panel-alt").trim() || "#1e293b";
    const colSurface = cs.getPropertyValue("--lc-surface").trim() || "#334155";
    const colBorder = cs.getPropertyValue("--lc-border").trim() || "#475569";
    const colMuted = cs.getPropertyValue("--lc-muted").trim() || "#94a3b8";
    const colText = cs.getPropertyValue("--lc-text").trim() || "#f1f5f9";
    const colAccent = cs.getPropertyValue("--lc-accent").trim() || "#0ea5e9";

    ctx.fillStyle = colPanelAlt;
    ctx.fillRect(0, 0, w, h);

    // Workbed Y span (world Y=0 at bottom, Y=workHeightMm at top)
    const byTop = worldMmToViewportY(workHeightMm, stagePosY, scale, workHeightMm);
    const byBot = worldMmToViewportY(0, stagePosY, scale, workHeightMm);
    const sy = Math.max(0, Math.min(byTop, byBot));
    const ey = Math.min(h, Math.max(byTop, byBot));
    if (ey > sy) {
      ctx.fillStyle = colSurface;
      ctx.fillRect(0, sy, w, ey - sy);
    }

    // Selected-object Y band highlight
    if (selectionBounds) {
      const selTop = worldMmToViewportY(selectionBounds.maxY, stagePosY, scale, workHeightMm);
      const selBot = worldMmToViewportY(selectionBounds.minY, stagePosY, scale, workHeightMm);
      const ry0 = Math.max(0, Math.min(selTop, selBot));
      const ry1 = Math.min(h, Math.max(selTop, selBot));
      if (ry1 > ry0) {
        ctx.save();
        ctx.fillStyle = colAccent;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(0, ry0, w, ry1 - ry0);
        ctx.globalAlpha = 0.95;
        ctx.fillRect(w - 3, ry0, 3, ry1 - ry0);
        ctx.fillRect(0, Math.round(ry0), w, 1);
        ctx.fillRect(0, Math.round(ry1) - 1, w, 1);
        ctx.restore();
      }
    }

    // Right separator line
    ctx.strokeStyle = colBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w - 0.5, 0);
    ctx.lineTo(w - 0.5, h);
    ctx.stroke();

    const pxPerMm = PX_PER_MM * scale;
    const { majorMm, minorDivs } = computeRulerStepMm(pxPerMm, 48);
    const minorMm = majorMm / minorDivs;

    const maxWorld = viewportYToWorldMm(0, stagePosY, scale, workHeightMm);
    const minWorld = viewportYToWorldMm(h, stagePosY, scale, workHeightMm);
    const startIdx = Math.floor(minWorld / minorMm) - 1;
    const endIdx = Math.ceil(maxWorld / minorMm) + 1;

    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    for (let i = startIdx; i <= endIdx; i += 1) {
      const mm = i * minorMm;
      const vy = Math.round(worldMmToViewportY(mm, stagePosY, scale, workHeightMm)) + 0.5;
      if (vy < -1 || vy > h + 1) continue;

      const isMajor = ((i % minorDivs) + minorDivs) % minorDivs === 0;
      const isMid = !isMajor && minorDivs % 2 === 0 && ((i % (minorDivs / 2)) + minorDivs) % (minorDivs / 2) === 0;
      const tickW = isMajor ? 10 : isMid ? 6 : 4;

      ctx.strokeStyle = isMajor ? colMuted : colBorder;
      ctx.beginPath();
      ctx.moveTo(w - tickW, vy);
      ctx.lineTo(w, vy);
      ctx.stroke();

      if (isMajor) {
        const labelVal = worldToDisplayCoord(mm, workHeightMm, originFlipY);
        ctx.save();
        ctx.translate(2, vy - 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillStyle = Math.abs(mm) < 1e-6 || Math.abs(mm - workHeightMm) < 1e-6 ? colText : colMuted;
        ctx.fillText(formatRulerLabel(labelVal), 0, 0);
        ctx.restore();
      }
    }
  }, [height, stagePosY, scale, workHeightMm, originFlipY, selectionBounds, themeKey]);

  return (
    <div
      className="relative overflow-hidden select-none cursor-ew-resize"
      style={{ width: RULER_SIZE_PX }}
      title="Sağa sürükleyerek dikey kılavuz çizgisi ekleyin (Shift: ızgaraya kilitle)"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        onStartGuideDrag("x", e.clientX, e.clientY);
      }}
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
      <div
        ref={cursorMarkerRef}
        className="pointer-events-none absolute left-0 right-0"
        style={{ top: 0, height: 2, backgroundColor: "#f59e0b", opacity: 0, willChange: "transform" }}
      >
        <div
          style={{
            position: "absolute",
            right: 0,
            top: -3,
            width: 0,
            height: 0,
            borderTop: "4px solid transparent",
            borderBottom: "4px solid transparent",
            borderLeft: "5px solid #f59e0b",
          }}
        />
      </div>
    </div>
  );
}
