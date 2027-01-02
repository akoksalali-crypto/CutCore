import { useEffect, useMemo, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
} from "lucide-react";
import type { SilhouetteDryRunResult, SilhouetteJobProgress } from "../services/tauriApi";

interface SilhouettePreviewCanvasProps {
  dryRun: SilhouetteDryRunResult;
  liveProgress: SilhouetteJobProgress | null;
  onCancelSend?: () => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

const SPEEDS = [1, 4, 10, 20] as const;

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0.0 sn";
  if (sec < 60) return `${sec.toFixed(1)} sn`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m} dk ${s} sn`;
}

function normalizePreviewStrokeColor(hex: string): string {
  const candidate = (hex || "#a855f7").trim();
  const m = /^#?([0-9a-fA-F]{6})$/.exec(candidate);
  if (m) {
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum > 0.72) return "#111827";
  }
  return candidate.startsWith("#") ? candidate : `#${candidate}`;
}

export function SilhouettePreviewCanvas({
  dryRun,
  liveProgress,
  onCancelSend,
  expanded = false,
  onToggleExpand,
}: SilhouettePreviewCanvasProps) {
  const [playing, setPlaying] = useState(false);
  const [speedMult, setSpeedMult] = useState<number>(4);
  const [showTravels, setShowTravels] = useState(true);
  const [progress, setProgress] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 640, h: 420 });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const panDragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);

  const isSending = liveProgress !== null && !liveProgress.done;
  const mw = Math.max(20, dryRun.mediaWidthMm || 304.8);
  const mh = Math.max(20, dryRun.mediaHeightMm || 304.8);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setViewportSize({ w: r.width, h: r.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      const prevZoom = zoomRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextZoom = Math.max(0.5, Math.min(16, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 1e-4) return;
      const ratio = nextZoom / prevZoom;
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
      setPan((prev) => ({
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [expanded]);

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: MouseEvent) => {
      const drag = panDragRef.current;
      if (!drag) return;
      setPan({
        x: drag.panX + (e.clientX - drag.startX),
        y: drag.panY + (e.clientY - drag.startY),
      });
    };
    const onUp = () => {
      panDragRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isPanning]);

  // Canlı gönderim aktifken bıçak ilerlemesini gerçek gönderim yüzdesine bağla
  useEffect(() => {
    if (!liveProgress) return;
    setPlaying(false);
    setProgress(Math.max(0, Math.min(1, liveProgress.percent / 100)));
  }, [liveProgress?.phase, liveProgress?.percent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Yeni dry-run geldiğinde tam önizleme göster
  useEffect(() => {
    if (!isSending) {
      setPlaying(false);
      setProgress(1);
    }
  }, [dryRun.commandCount, dryRun.totalCutLengthMm]); // eslint-disable-line react-hooks/exhaustive-deps

  const { cumLen, totalLen, layerLegend } = useMemo(() => {
    const cum: number[] = [];
    let acc = 0;
    const legendMap = new Map<string, { name: string; color: string; holder: number }>();
    for (const seg of dryRun.previewSegments) {
      const d = Math.hypot(seg.x2Mm - seg.x1Mm, seg.y2Mm - seg.y1Mm);
      acc += d;
      cum.push(acc);
      if (!seg.isTravel && !legendMap.has(seg.layerId)) {
        legendMap.set(seg.layerId, {
          name: seg.layerName,
          color: normalizePreviewStrokeColor(seg.color || "#a855f7"),
          holder: seg.toolHolder,
        });
      }
    }
    return {
      cumLen: cum,
      totalLen: Math.max(acc, 0.001),
      layerLegend: Array.from(legendMap.values()),
    };
  }, [dryRun.previewSegments]);

  useEffect(() => {
    if (!playing || isSending) return;
    let raf = 0;
    let last = performance.now();
    const durationMs = Math.max(1200, (dryRun.estimatedDurationSec * 1000) / speedMult);
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      setProgress((prev) => {
        const next = prev + dt / durationMs;
        if (next >= 1) {
          setPlaying(false);
          return 1;
        }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, isSending, dryRun.estimatedDurationSec, speedMult]);

  const targetDist = progress * totalLen;
  const { activeIndex, headX, headY, headIsTravel, activeSeg } = useMemo(() => {
    const segs = dryRun.previewSegments;
    if (segs.length === 0) {
      return {
        activeIndex: -1,
        headX: 0,
        headY: 0,
        headIsTravel: true,
        activeSeg: null,
      };
    }
    if (progress <= 0) {
      return {
        activeIndex: -1,
        headX: segs[0].x1Mm,
        headY: segs[0].y1Mm,
        headIsTravel: true,
        activeSeg: segs[0],
      };
    }
    for (let i = 0; i < segs.length; i++) {
      if (cumLen[i] >= targetDist || i === segs.length - 1) {
        const prevD = i === 0 ? 0 : cumLen[i - 1];
        const span = Math.max(cumLen[i] - prevD, 1e-6);
        const t = Math.max(0, Math.min(1, (targetDist - prevD) / span));
        const sg = segs[i];
        return {
          activeIndex: i,
          headX: sg.x1Mm + (sg.x2Mm - sg.x1Mm) * t,
          headY: sg.y1Mm + (sg.y2Mm - sg.y1Mm) * t,
          headIsTravel: sg.isTravel,
          activeSeg: sg,
        };
      }
    }
    const last = segs[segs.length - 1];
    return {
      activeIndex: segs.length - 1,
      headX: last.x2Mm,
      headY: last.y2Mm,
      headIsTravel: last.isTravel,
      activeSeg: last,
    };
  }, [dryRun.previewSegments, cumLen, targetDist, progress]);

  // Tek geçişli, 60 FPS HTML5 Canvas çizimi (binlerce SVG DOM düğümü yerine)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(100, Math.floor(viewportSize.w));
    const cssH = Math.max(100, Math.floor(viewportSize.h));
    if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0f1116";
    ctx.fillRect(0, 0, cssW, cssH);

    const pad = 20;
    const baseScale = Math.min((cssW - pad * 2) / mw, (cssH - pad * 2) / mh);
    const scale = Math.max(0.05, baseScale * zoom);
    const originX = cssW * 0.5 + pan.x - (mw * scale) * 0.5;
    const originY = cssH * 0.5 + pan.y - (mh * scale) * 0.5;

    ctx.save();
    ctx.translate(originX, originY);

    // Mat / medya arka planı
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, mw * scale, mh * scale);

    // 10 mm ince ızgara
    ctx.beginPath();
    for (let x = 10; x < mw; x += 10) {
      if (x % 50 === 0) continue;
      ctx.moveTo(x * scale, 0);
      ctx.lineTo(x * scale, mh * scale);
    }
    for (let y = 10; y < mh; y += 10) {
      if (y % 50 === 0) continue;
      ctx.moveTo(0, y * scale);
      ctx.lineTo(mw * scale, y * scale);
    }
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // 50 mm ana ızgara
    ctx.beginPath();
    for (let x = 0; x <= mw; x += 50) {
      ctx.moveTo(x * scale, 0);
      ctx.lineTo(x * scale, mh * scale);
    }
    for (let y = 0; y <= mh; y += 50) {
      ctx.moveTo(0, y * scale);
      ctx.lineTo(mw * scale, y * scale);
    }
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Optik kayıt işaretleri
    for (const [rx, ry] of dryRun.regmarkPointsMm) {
      const px = rx * scale;
      const py = ry * scale;
      if (liveProgress?.phase === "regmarks") {
        ctx.beginPath();
        ctx.arc(px, py, Math.max(8, 8 * scale * 0.6), 0, Math.PI * 2);
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3, 3.2 * Math.min(scale, 2.2)), 0, Math.PI * 2);
      ctx.fillStyle = "#111827";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.2, 1.2 * Math.min(scale, 2.2)), 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
    }

    const segs = dryRun.previewSegments;

    // 1. Gelecek (soluk) kesim yolları — renge göre grupla
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.lineWidth = 1.1;
    ctx.lineCap = "round";
    let lastColor = "";
    ctx.beginPath();
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      if (sg.isTravel) continue;
      const col = normalizePreviewStrokeColor(sg.color || "#a855f7");
      if (col !== lastColor) {
        if (lastColor) ctx.stroke();
        ctx.beginPath();
        ctx.strokeStyle = col;
        lastColor = col;
      }
      ctx.moveTo(sg.x1Mm * scale, sg.y1Mm * scale);
      ctx.lineTo(sg.x2Mm * scale, sg.y2Mm * scale);
    }
    if (lastColor) ctx.stroke();
    ctx.restore();

    // 2. Boş geçiş (travel) çizgileri
    if (showTravels && activeIndex >= 0) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "rgba(100,116,139,0.5)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      for (let i = 0; i <= activeIndex && i < segs.length; i++) {
        const sg = segs[i];
        if (!sg.isTravel) continue;
        const ex = i === activeIndex ? headX : sg.x2Mm;
        const ey = i === activeIndex ? headY : sg.y2Mm;
        ctx.moveTo(sg.x1Mm * scale, sg.y1Mm * scale);
        ctx.lineTo(ex * scale, ey * scale);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 3. Tamamlanan / aktif kesim yolları — renge göre tek path batch
    if (activeIndex >= 0) {
      ctx.save();
      ctx.lineWidth = 1.9;
      ctx.lineCap = "round";
      let cutColor = "";
      ctx.beginPath();
      for (let i = 0; i <= activeIndex && i < segs.length; i++) {
        const sg = segs[i];
        if (sg.isTravel) continue;
        const col = normalizePreviewStrokeColor(sg.color || "#a855f7");
        if (col !== cutColor) {
          if (cutColor) ctx.stroke();
          ctx.beginPath();
          ctx.strokeStyle = col;
          cutColor = col;
        }
        const ex = i === activeIndex ? headX : sg.x2Mm;
        const ey = i === activeIndex ? headY : sg.y2Mm;
        ctx.moveTo(sg.x1Mm * scale, sg.y1Mm * scale);
        ctx.lineTo(ex * scale, ey * scale);
      }
      if (cutColor) ctx.stroke();
      ctx.restore();
    }

    // 4. Canlı bıçak kafası
    if (segs.length > 0) {
      const hx = headX * scale;
      const hy = headY * scale;
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, 8, 0, Math.PI * 2);
      ctx.fillStyle = headIsTravel ? "rgba(100,116,139,0.2)" : "rgba(16,185,129,0.25)";
      ctx.fill();
      if (headIsTravel) ctx.setLineDash([3, 2]);
      ctx.strokeStyle = headIsTravel ? "#475569" : "#059669";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
      ctx.fillStyle = headIsTravel ? "#475569" : "#059669";
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }, [
    dryRun,
    activeIndex,
    headX,
    headY,
    headIsTravel,
    showTravels,
    liveProgress?.phase,
    zoom,
    pan,
    viewportSize,
    mw,
    mh,
  ]);

  const statusTone =
    liveProgress?.phase === "done"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
      : liveProgress?.phase === "cancelled" || liveProgress?.phase === "error"
        ? "border-rose-500/40 bg-rose-500/10 text-rose-500"
        : liveProgress?.phase === "regmarks"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
          : "border-sky-500/40 bg-sky-500/10 text-sky-500";

  const content = (
    <div className={`flex flex-col gap-2 min-h-0 ${expanded ? "w-full h-full bg-panel p-4" : "flex-1"}`}>
      {liveProgress && (
        <div className={`px-2.5 py-1.5 rounded border flex items-center justify-between gap-2 text-[11px] shrink-0 ${statusTone}`}>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className={`w-2 h-2 rounded-full shrink-0 bg-current ${isSending ? "animate-pulse" : ""}`} />
            <span className="font-medium truncate">{liveProgress.message}</span>
            <span className="font-mono text-[10px] opacity-80 shrink-0">
              %{liveProgress.percent.toFixed(0)}
            </span>
          </div>
          {isSending && onCancelSend && (
            <button
              type="button"
              onClick={onCancelSend}
              className="h-6 px-2 rounded border border-rose-500/50 bg-rose-500/20 hover:bg-rose-500/35 text-rose-500 text-[10px] font-medium flex items-center gap-1 shrink-0"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              İptal Et
            </button>
          )}
        </div>
      )}

      {liveProgress && (
        <div className="h-1.5 rounded-full bg-bg overflow-hidden border border-border/60 shrink-0">
          <div
            className={`h-full transition-all duration-100 ${
              liveProgress.phase === "done"
                ? "bg-emerald-500"
                : liveProgress.phase === "cancelled" || liveProgress.phase === "error"
                  ? "bg-rose-500"
                  : liveProgress.phase === "regmarks"
                    ? "bg-amber-400"
                    : "bg-sky-400"
            }`}
            style={{ width: `${Math.max(0, Math.min(100, liveProgress.percent))}%` }}
          />
        </div>
      )}

      {/* Medya / Mat HTML5 Canvas Önizleme */}
      <div
        ref={viewportRef}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button")) return;
          panDragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            panX: pan.x,
            panY: pan.y,
          };
          setIsPanning(true);
        }}
        onDoubleClick={() => {
          setZoom(1);
          setPan({ x: 0, y: 0 });
        }}
        className={`flex-1 min-h-[210px] rounded-lg border border-border bg-[#0f1116] relative overflow-hidden select-none ${
          isPanning ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />

        <div className="absolute top-2 right-2 flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))}
            className="h-7 w-7 rounded border border-border bg-panel/90 hover:border-purple-400 flex items-center justify-center text-muted hover:text-text"
            title="Uzaklaştır"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="h-7 px-1.5 rounded border border-border bg-panel/90 flex items-center justify-center text-[10px] font-mono text-text min-w-[44px]">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(16, z * 1.25))}
            className="h-7 w-7 rounded border border-border bg-panel/90 hover:border-purple-400 flex items-center justify-center text-muted hover:text-text"
            title="Yakınlaştır"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="h-7 px-2 rounded border border-border bg-panel/90 hover:border-purple-400 flex items-center gap-1 text-[10px] text-muted hover:text-text"
            title="Görünümü sıfırla"
          >
            <RotateCcw className="w-3 h-3" />
            Sıfırla
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="h-7 w-7 rounded border border-border bg-panel/90 hover:border-purple-400 flex items-center justify-center text-muted hover:text-text"
              title={expanded ? "Küçült" : "Tam Ekran Önizleme"}
            >
              {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>

        <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/70 border border-border/60 text-[10px] font-mono text-white/90 pointer-events-none">
          {mw.toFixed(0)}×{mh.toFixed(0)} mm • Tahmini: {formatSec(dryRun.estimatedDurationSec)}
          {activeSeg ? ` • Tool ${activeSeg.toolHolder} (${activeSeg.layerName})` : ""}
        </div>
        <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/60 border border-border/60 text-[10px] text-slate-300 pointer-events-none">
          Tekerlek: Yakınlaştır • Sürükle: Kaydır • Çift Tık: Sıfırla
        </div>
      </div>

      {/* Oynatma / Zaman Çubuğu */}
      <div className="space-y-1.5 shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isSending}
            onClick={() => {
              if (progress >= 0.999) setProgress(0);
              setPlaying((p) => !p);
            }}
            className="h-7 px-2.5 rounded bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-medium flex items-center gap-1 disabled:opacity-40"
          >
            {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            <span>{playing ? "Duraklat" : "Oynat"}</span>
          </button>
          <button
            type="button"
            disabled={isSending}
            onClick={() => {
              setPlaying(false);
              setProgress(0);
            }}
            className="h-7 px-2 rounded border border-border bg-panel hover:bg-surface text-muted hover:text-text disabled:opacity-40"
            title="Başa sar"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <input
            type="range"
            min={0}
            max={1000}
            disabled={isSending}
            value={Math.round(progress * 1000)}
            onChange={(e) => {
              setPlaying(false);
              setProgress(Number(e.target.value) / 1000);
            }}
            className="flex-1 accent-[var(--lc-accent)] disabled:opacity-40"
          />
          <span className="w-10 text-right font-mono text-[10px] text-text">
            {Math.round(progress * 100)}%
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap text-[10px]">
          <div className="flex items-center gap-1">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setSpeedMult(sp)}
                className={`h-5 px-1.5 rounded border font-mono ${
                  speedMult === sp
                    ? "border-purple-400 bg-purple-500/20 text-purple-500 font-semibold"
                    : "border-border bg-panel text-muted hover:text-text"
                }`}
              >
                {sp}x
              </button>
            ))}
            <label className="flex items-center gap-1.5 ml-2 cursor-pointer text-muted hover:text-text">
              <input
                type="checkbox"
                checked={showTravels}
                onChange={(e) => setShowTravels(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Boş Geçişler ({dryRun.totalTravelLengthMm.toFixed(0)} mm)</span>
            </label>
          </div>
          <div className="flex items-center gap-2 font-mono text-muted">
            {layerLegend.map((lg, i) => (
              <span key={i} className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: lg.color }} />
                <span>{lg.name} (T{lg.holder})</span>
              </span>
            ))}
            <span className="text-text">
              X:{headX.toFixed(1)} Y:{headY.toFixed(1)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  if (expanded) {
    return (
      <div className="fixed inset-0 z-[120] bg-bg flex flex-col">
        {content}
      </div>
    );
  }

  return content;
}
