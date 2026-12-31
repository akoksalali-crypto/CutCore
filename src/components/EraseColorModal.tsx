import { useEffect, useMemo, useRef, useState } from "react";
import { Eraser, Minus, Plus, Redo2, RotateCcw, Undo2, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { applyEraseColorOpsToBuffer } from "../utils/eraseColor";
import type { EraseColorOp, ImageShape } from "../types";

export function EraseColorModal() {
  const {
    eraseColorShapeId,
    setEraseColorShapeId,
    shapes,
    machineSettings,
    updateShape,
    updateShapeSilent,
    pushToast,
  } = useAppStore();

  const imgShape = useMemo(
    () =>
      shapes.find(
        (s): s is ImageShape => s.id === eraseColorShapeId && s.type === "image",
      ) ?? null,
    [shapes, eraseColorShapeId],
  );

  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null);
  const [ops, setOps] = useState<EraseColorOp[]>([]);
  const [redoOps, setRedoOps] = useState<EraseColorOp[]>([]);
  const [tolerancePct, setTolerancePct] = useState(16);
  const [contiguous, setContiguous] = useState(true);
  const [featherPx, setFeatherPx] = useState<0 | 1 | 2>(1);
  const [erasedCount, setErasedCount] = useState(0);
  const [hoverRgb, setHoverRgb] = useState<{ r: number; g: number; b: number; a: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [busySave, setBusySave] = useState(false);

  const baseImgDataRef = useRef<ImageData | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const close = () => {
    setEraseColorShapeId(null);
  };

  useEffect(() => {
    if (!imgShape) {
      setSourceUrl(null);
      setImgDims(null);
      setOps([]);
      setRedoOps([]);
      setErasedCount(0);
      setZoom(1);
      baseImgDataRef.current = null;
      return;
    }

    let alive = true;
    const fallback = imgShape.originalPreviewDataUrl || imgShape.previewDataUrl;
    if (imgShape.filePath) {
      void tauriApi
        .readImageDataUrl(imgShape.filePath, 1600)
        .then((url) => {
          if (alive) setSourceUrl(url);
        })
        .catch(() => {
          if (alive) setSourceUrl(fallback);
        });
    } else {
      setSourceUrl(fallback);
    }
    return () => {
      alive = false;
    };
  }, [imgShape?.id, imgShape?.filePath]);

  useEffect(() => {
    if (!sourceUrl) return;
    let alive = true;
    const img = new window.Image();
    img.onload = () => {
      if (!alive) return;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const ctx = off.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      baseImgDataRef.current = ctx.getImageData(0, 0, w, h);
      setImgDims({ w, h });
      setOps([]);
      setRedoOps([]);
      setErasedCount(0);
    };
    img.src = sourceUrl;
    return () => {
      alive = false;
    };
  }, [sourceUrl]);

  // Önizleme canvas'ını ops listesine göre anında yeniden çiz
  useEffect(() => {
    const base = baseImgDataRef.current;
    const canvas = canvasRef.current;
    if (!base || !canvas || !imgDims) return;
    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const work = new Uint8ClampedArray(base.data);
    const count = applyEraseColorOpsToBuffer(work, base.width, base.height, ops);
    setErasedCount(count);
    ctx.putImageData(new ImageData(work, base.width, base.height), 0, 0);
  }, [imgDims, ops]);

  useEffect(() => {
    if (!imgShape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          setRedoOps((r) => {
            if (r.length === 0) return r;
            const top = r[r.length - 1];
            setOps((prev) => [...prev, top]);
            return r.slice(0, -1);
          });
        } else {
          setOps((prev) => {
            if (prev.length === 0) return prev;
            const top = prev[prev.length - 1];
            setRedoOps((r) => [...r, top]);
            return prev.slice(0, -1);
          });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        setRedoOps((r) => {
          if (r.length === 0) return r;
          const top = r[r.length - 1];
          setOps((prev) => [...prev, top]);
          return r.slice(0, -1);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [imgShape]);

  if (!imgShape) return null;

  const getNormCoords = (ev: React.MouseEvent<HTMLCanvasElement>): { xNorm: number; yNorm: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const xNorm = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const yNorm = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    return { xNorm, yNorm };
  };

  const handleCanvasClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getNormCoords(ev);
    if (!pt) return;
    const nextOp: EraseColorOp = {
      xNorm: pt.xNorm,
      yNorm: pt.yNorm,
      tolerancePct,
      contiguous,
      featherPx,
    };
    setOps((prev) => [...prev, nextOp]);
    setRedoOps([]);
  };

  const handleCanvasMove = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getNormCoords(ev);
    const canvas = canvasRef.current;
    if (!pt || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const px = Math.min(canvas.width - 1, Math.max(0, Math.round(pt.xNorm * (canvas.width - 1))));
    const py = Math.min(canvas.height - 1, Math.max(0, Math.round(pt.yNorm * (canvas.height - 1))));
    const d = ctx.getImageData(px, py, 1, 1).data;
    setHoverRgb({ r: d[0], g: d[1], b: d[2], a: d[3] });
  };

  const handleUndo = () => {
    setOps((prev) => {
      if (prev.length === 0) return prev;
      const top = prev[prev.length - 1];
      setRedoOps((r) => [...r, top]);
      return prev.slice(0, -1);
    });
  };

  const handleRedo = () => {
    setRedoOps((r) => {
      if (r.length === 0) return r;
      const top = r[r.length - 1];
      setOps((prev) => [...prev, top]);
      return r.slice(0, -1);
    });
  };

  const handleApply = async () => {
    if (ops.length === 0) {
      close();
      return;
    }
    if (!imgShape.filePath) {
      pushToast("error", "Görselin disk dosyası bulunamadı.");
      return;
    }
    setBusySave(true);
    try {
      const res = await tauriApi.eraseImageColorSave(imgShape.filePath, imgShape.id, ops);
      const isVinyl = machineSettings.machineMode === "vinyl_plotter";
      updateShape(imgShape.id, {
        filePath: res.savedPath,
        originalPreviewDataUrl: res.previewDataUrl,
        previewDataUrl: res.previewDataUrl,
      });
      if (!isVinyl) {
        void tauriApi
          .processImageForLaser({
            id: imgShape.id,
            path: res.savedPath,
            targetWidthMm: Math.max(2, imgShape.width),
            dpi: imgShape.dpi,
            mode: imgShape.mode,
            brightness: imgShape.brightness,
            contrast: imgShape.contrast,
            invert: imgShape.invert,
            gamma: imgShape.gamma ?? 1.0,
            enhanceAmount: imgShape.enhanceAmount ?? 0.0,
            crop: imgShape.crop,
          })
          .then((proc) => updateShapeSilent(imgShape.id, { previewDataUrl: proc.previewDataUrl }))
          .catch(() => {});
      }
      pushToast(
        "success",
        `Arka plan temizlendi (${res.erasedPixels.toLocaleString("tr-TR")} piksel şeffaflaştırıldı).`,
      );
      close();
    } catch (err) {
      pushToast("error", `Renk silme hatası: ${errorToText(err)}`);
    } finally {
      setBusySave(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[86vh] rounded-xl border border-border bg-panel shadow-2xl flex flex-col overflow-hidden">
        {/* Başlık */}
        <div className="px-4 py-2.5 border-b border-border bg-panel-alt flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Eraser className="w-4 h-4 text-purple-400" />
            <div>
              <h2 className="text-sm font-semibold text-text">
                Arka Plan Renk Silici (Sihirli Değnek)
              </h2>
              <p className="text-[11px] text-muted">
                Şeffaflaştırmak istediğiniz arka plan rengine tıklayın. İşlem kayıpsız yeni PNG olarak kaydedilir.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={ops.length === 0}
              onClick={handleUndo}
              title="Geri Al (Ctrl+Z)"
              className="h-7 px-2 rounded border border-border bg-surface text-xs text-text disabled:opacity-40 flex items-center gap-1"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={redoOps.length === 0}
              onClick={handleRedo}
              title="Yinele (Ctrl+Y)"
              className="h-7 px-2 rounded border border-border bg-surface text-xs text-text disabled:opacity-40 flex items-center gap-1"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={ops.length === 0}
              onClick={() => {
                setOps([]);
                setRedoOps([]);
              }}
              className="h-7 px-2 rounded border border-border bg-surface text-xs text-text disabled:opacity-40 flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Sıfırla</span>
            </button>
            <button
              type="button"
              onClick={close}
              className="p-1.5 rounded hover:bg-surface text-muted hover:text-text"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Gövde */}
        <div className="flex-1 min-h-0 flex">
          <div className="w-64 border-r border-border p-3.5 space-y-3 text-xs overflow-y-auto shrink-0">
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-muted">Tolerans</span>
                <span className="font-mono text-text">%{tolerancePct}</span>
              </div>
              <input
                type="range"
                min={1}
                max={60}
                step={1}
                value={tolerancePct}
                onChange={(e) => setTolerancePct(Number(e.target.value))}
                className="w-full accent-[var(--lc-accent)]"
              />
            </label>

            <div className="space-y-1">
              <div className="text-[10px] font-semibold text-muted uppercase">Seçim Modu</div>
              <div className="grid grid-cols-1 gap-1">
                <button
                  type="button"
                  onClick={() => setContiguous(true)}
                  className={`h-7 px-2 rounded border text-left text-[11px] ${
                    contiguous
                      ? "border-accent bg-accent/15 text-accent font-medium"
                      : "border-border bg-bg text-muted hover:text-text"
                  }`}
                >
                  Bitişik Alan (Sihirli Değnek)
                </button>
                <button
                  type="button"
                  onClick={() => setContiguous(false)}
                  className={`h-7 px-2 rounded border text-left text-[11px] ${
                    !contiguous
                      ? "border-accent bg-accent/15 text-accent font-medium"
                      : "border-border bg-bg text-muted hover:text-text"
                  }`}
                >
                  Tüm Eşleşen Pikseller
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[10px] font-semibold text-muted uppercase">
                Kenar Temizleme (De-fringe)
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([0, 1, 2] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFeatherPx(f)}
                    className={`h-6 rounded border text-[11px] font-mono ${
                      featherPx === f
                        ? "border-purple-500 bg-purple-500/20 text-purple-300 font-medium"
                        : "border-border bg-bg text-muted hover:text-text"
                    }`}
                  >
                    {f} px
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 border-t border-border space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <span className="text-muted">Adım sayısı:</span>
                <span className="font-mono text-text">{ops.length}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Silinen piksel:</span>
                <span className="font-mono text-text">{erasedCount.toLocaleString("tr-TR")}</span>
              </div>
              {hoverRgb && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-muted">İmleç rengi:</span>
                  <span className="flex items-center gap-1.5 font-mono text-[10px] text-text">
                    <span
                      className="w-3.5 h-3.5 rounded border border-border"
                      style={{
                        backgroundColor: `rgba(${hoverRgb.r},${hoverRgb.g},${hoverRgb.b},${(hoverRgb.a / 255).toFixed(2)})`,
                      }}
                    />
                    {hoverRgb.a === 0 ? "Şeffaf" : `${hoverRgb.r},${hoverRgb.g},${hoverRgb.b}`}
                  </span>
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-border flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                className="h-7 w-7 rounded border border-border bg-bg flex items-center justify-center text-text"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-muted">%{Math.round(zoom * 100)}</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(6, Math.round((z + 0.25) * 100) / 100))}
                className="h-7 w-7 rounded border border-border bg-bg flex items-center justify-center text-text"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 min-w-0 min-h-0 overflow-auto p-6 flex items-center justify-center bg-bg"
            onWheel={(e) => {
              if (e.ctrlKey || Math.abs(e.deltaY) > 0) {
                const step = e.deltaY < 0 ? 0.15 : -0.15;
                setZoom((z) => Math.max(0.5, Math.min(6, Math.round((z + step) * 100) / 100)));
              }
            }}
          >
            {imgDims ? (
              <div
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: "center center",
                  backgroundImage:
                    "linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)",
                  backgroundSize: "16px 16px",
                  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
                  backgroundColor: "#f8fafc",
                }}
                className="shadow-xl border border-border rounded"
              >
                <canvas
                  ref={canvasRef}
                  onClick={handleCanvasClick}
                  onMouseMove={handleCanvasMove}
                  onMouseLeave={() => setHoverRgb(null)}
                  className="block max-w-[680px] max-h-[62vh] w-auto h-auto cursor-crosshair"
                />
              </div>
            ) : (
              <div className="text-xs text-muted">Görsel yükleniyor...</div>
            )}
          </div>
        </div>

        {/* Alt çubuk */}
        <div className="px-4 py-2.5 border-t border-border bg-panel-alt flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded border border-border bg-surface text-xs text-text hover:bg-panel"
          >
            İptal
          </button>
          <button
            type="button"
            disabled={busySave || !imgDims}
            onClick={() => void handleApply()}
            className="h-8 px-4 rounded bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-40"
          >
            {busySave ? "Kaydediliyor..." : "Uygula (Şeffaf PNG)"}
          </button>
        </div>
      </div>
    </div>
  );
}
