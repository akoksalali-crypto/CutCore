import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brush,
  Eraser,
  Loader2,
  Minus,
  Plus,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { applyBrushStrokeToAlpha, applyEraseColorOpsToBuffer } from "../utils/eraseColor";
import type { ImageShape } from "../types";

type BgStudioTool = "wand" | "erase" | "restore";
type BackdropMode = "checker" | "dark" | "light";

const MAX_HISTORY = 25;

function countErasedPixels(origAlpha: Uint8ClampedArray, workingAlpha: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < origAlpha.length; i++) {
    if (origAlpha[i] > 0 && workingAlpha[i] === 0) count += 1;
  }
  return count;
}

export function EraseColorModal() {
  const {
    eraseColorShapeId,
    setEraseColorShapeId,
    shapes,
    updateShape,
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
  const [activeTool, setActiveTool] = useState<BgStudioTool>("wand");
  const [backdrop, setBackdrop] = useState<BackdropMode>("checker");

  // Sihirli değnek ayarları
  const [tolerancePct, setTolerancePct] = useState(16);
  const [contiguous, setContiguous] = useState(true);
  const [featherPx, setFeatherPx] = useState<0 | 1 | 2>(1);

  // Fırça ayarları (Silgi / Geri Getir)
  const [brushSizePx, setBrushSizePx] = useState(32);
  const [brushHardnessPct, setBrushHardnessPct] = useState(75);

  // Geçmiş & sayaçlar
  const [historyIndex, setHistoryIndex] = useState(0);
  const [historyLength, setHistoryLength] = useState(0);
  const [erasedCount, setErasedCount] = useState(0);
  const [hoverRgb, setHoverRgb] = useState<{ r: number; g: number; b: number; a: number } | null>(null);
  const [zoom, setZoom] = useState(1);

  // AI ve kayıt durumu
  const [busyAi, setBusyAi] = useState(false);
  const [aiStatusText, setAiStatusText] = useState<string | null>(null);
  const [busySave, setBusySave] = useState(false);

  const origImgDataRef = useRef<ImageData | null>(null);
  const origAlphaRef = useRef<Uint8ClampedArray | null>(null);
  const workingAlphaRef = useRef<Uint8ClampedArray | null>(null);
  const workingImgDataRef = useRef<ImageData | null>(null);
  const historyRef = useRef<Uint8ClampedArray[]>([]);
  const historyIdxRef = useRef<number>(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const brushCursorRef = useRef<HTMLDivElement | null>(null);

  const paintingRef = useRef<{ active: boolean; lastX: number; lastY: number; changed: boolean }>({
    active: false,
    lastX: 0,
    lastY: 0,
    changed: false,
  });

  const close = useCallback(() => {
    setEraseColorShapeId(null);
  }, [setEraseColorShapeId]);

  const syncHistoryState = useCallback(() => {
    const origA = origAlphaRef.current;
    const workA = workingAlphaRef.current;
    setHistoryIndex(historyIdxRef.current);
    setHistoryLength(historyRef.current.length);
    if (origA && workA) {
      setErasedCount(countErasedPixels(origA, workA));
    } else {
      setErasedCount(0);
    }
  }, []);

  const renderWorkingToCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const origData = origImgDataRef.current;
    const workA = workingAlphaRef.current;
    if (!canvas || !origData || !workA) return;
    if (canvas.width !== origData.width || canvas.height !== origData.height) {
      canvas.width = origData.width;
      canvas.height = origData.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let buf = workingImgDataRef.current;
    if (!buf || buf.width !== origData.width || buf.height !== origData.height) {
      buf = new ImageData(origData.width, origData.height);
      workingImgDataRef.current = buf;
    }
    const dst = buf.data;
    const src = origData.data;
    const n = workA.length;
    for (let i = 0; i < n; i++) {
      const b = i * 4;
      dst[b] = src[b];
      dst[b + 1] = src[b + 1];
      dst[b + 2] = src[b + 2];
      dst[b + 3] = workA[i];
    }
    ctx.putImageData(buf, 0, 0);
  }, []);

  const pushSnapshot = useCallback(
    (nextAlpha: Uint8ClampedArray) => {
      let hist = historyRef.current.slice(0, historyIdxRef.current + 1);
      hist.push(nextAlpha.slice());
      if (hist.length > MAX_HISTORY) {
        hist = hist.slice(hist.length - MAX_HISTORY);
      }
      historyRef.current = hist;
      historyIdxRef.current = hist.length - 1;
      workingAlphaRef.current = nextAlpha.slice();
      renderWorkingToCanvas();
      syncHistoryState();
    },
    [renderWorkingToCanvas, syncHistoryState],
  );

  const handleUndo = useCallback(() => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    workingAlphaRef.current = historyRef.current[historyIdxRef.current].slice();
    renderWorkingToCanvas();
    syncHistoryState();
  }, [renderWorkingToCanvas, syncHistoryState]);

  const handleRedo = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current += 1;
    workingAlphaRef.current = historyRef.current[historyIdxRef.current].slice();
    renderWorkingToCanvas();
    syncHistoryState();
  }, [renderWorkingToCanvas, syncHistoryState]);

  const handleReset = useCallback(() => {
    const origA = origAlphaRef.current;
    if (!origA) return;
    historyRef.current = [origA.slice()];
    historyIdxRef.current = 0;
    workingAlphaRef.current = origA.slice();
    renderWorkingToCanvas();
    syncHistoryState();
  }, [renderWorkingToCanvas, syncHistoryState]);

  // Kaynak görseli yükle
  useEffect(() => {
    if (!imgShape) {
      setSourceUrl(null);
      setImgDims(null);
      setZoom(1);
      setAiStatusText(null);
      setBusyAi(false);
      setActiveTool("wand");
      origImgDataRef.current = null;
      origAlphaRef.current = null;
      workingAlphaRef.current = null;
      workingImgDataRef.current = null;
      historyRef.current = [];
      historyIdxRef.current = 0;
      setHistoryIndex(0);
      setHistoryLength(0);
      setErasedCount(0);
      return;
    }

    let alive = true;
    const fallback = imgShape.originalPreviewDataUrl || imgShape.previewDataUrl;
    if (imgShape.filePath) {
      void tauriApi
        .readImageDataUrl(imgShape.filePath, 2400)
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

  // Görsel piksellerini ImageData + Alpha olarak hazırla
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
      const data = ctx.getImageData(0, 0, w, h);
      const n = w * h;
      const origA = new Uint8ClampedArray(n);
      for (let i = 0; i < n; i++) {
        origA[i] = data.data[i * 4 + 3];
      }
      origImgDataRef.current = data;
      origAlphaRef.current = origA;
      workingAlphaRef.current = origA.slice();
      workingImgDataRef.current = new ImageData(new Uint8ClampedArray(data.data), w, h);
      historyRef.current = [origA.slice()];
      historyIdxRef.current = 0;
      setImgDims({ w, h });
      syncHistoryState();
    };
    img.src = sourceUrl;
    return () => {
      alive = false;
    };
  }, [sourceUrl, syncHistoryState]);

  // Canvas mount olduğunda ilk çizimi yap
  useEffect(() => {
    if (imgDims) {
      renderWorkingToCanvas();
    }
  }, [imgDims, renderWorkingToCanvas]);

  // Klavye kısayolları: Esc, Ctrl+Z, Ctrl+Y, [ / ] fırça boyutu
  useEffect(() => {
    if (!imgShape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      } else if (e.key === "[") {
        setBrushSizePx((s) => Math.max(4, s - 4));
      } else if (e.key === "]") {
        setBrushSizePx((s) => Math.min(120, s + 4));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [imgShape, close, handleUndo, handleRedo]);

  if (!imgShape) return null;

  const getPixelCoords = (ev: { clientX: number; clientY: number }): { px: number; py: number; xNorm: number; yNorm: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const xNorm = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const yNorm = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const px = xNorm * Math.max(0, canvas.width - 1);
    const py = yNorm * Math.max(0, canvas.height - 1);
    return { px, py, xNorm, yNorm };
  };

  const updateBrushCursor = (clientX: number, clientY: number) => {
    const ring = brushCursorRef.current;
    const canvas = canvasRef.current;
    const wrap = canvasWrapRef.current;
    if (!ring || !canvas || !wrap) return;
    if (activeTool !== "erase" && activeTool !== "restore") {
      ring.style.opacity = "0";
      return;
    }
    const canvasRect = canvas.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    if (canvasRect.width <= 0) return;
    const scaleX = canvasRect.width / canvas.width;
    const dia = Math.max(6, brushSizePx * scaleX);
    const cx = clientX - wrapRect.left;
    const cy = clientY - wrapRect.top;
    ring.style.width = `${dia}px`;
    ring.style.height = `${dia}px`;
    ring.style.transform = `translate3d(${Math.round(cx - dia / 2)}px, ${Math.round(cy - dia / 2)}px, 0)`;
    ring.style.opacity = "1";
  };

  const hideBrushCursor = () => {
    if (brushCursorRef.current) brushCursorRef.current.style.opacity = "0";
  };

  const paintSegment = (x0: number, y0: number, x1: number, y1: number) => {
    const origA = origAlphaRef.current;
    const workA = workingAlphaRef.current;
    const workImg = workingImgDataRef.current;
    const canvas = canvasRef.current;
    if (!origA || !workA || !workImg || !canvas) return;
    const mode = activeTool === "restore" ? "restore" : "erase";
    const dirty = applyBrushStrokeToAlpha(
      workA,
      origA,
      canvas.width,
      canvas.height,
      x0,
      y0,
      x1,
      y1,
      brushSizePx / 2,
      brushHardnessPct / 100,
      mode,
    );
    if (!dirty) return;
    paintingRef.current.changed = true;
    const dst = workImg.data;
    const w = canvas.width;
    for (let y = dirty.minY; y <= dirty.maxY; y++) {
      const rowOff = y * w;
      for (let x = dirty.minX; x <= dirty.maxX; x++) {
        const p = rowOff + x;
        dst[p * 4 + 3] = workA[p];
      }
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(
        workImg,
        0,
        0,
        dirty.minX,
        dirty.minY,
        dirty.maxX - dirty.minX + 1,
        dirty.maxY - dirty.minY + 1,
      );
    }
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (busyAi || busySave) return;
    const pt = getPixelCoords(ev);
    if (!pt) return;

    if (activeTool === "wand") {
      const origData = origImgDataRef.current;
      const workA = workingAlphaRef.current;
      if (!origData || !workA) return;
      const copy = new Uint8ClampedArray(origData.data);
      for (let i = 0; i < workA.length; i++) {
        copy[i * 4 + 3] = workA[i];
      }
      const erased = applyEraseColorOpsToBuffer(copy, origData.width, origData.height, [
        {
          xNorm: pt.xNorm,
          yNorm: pt.yNorm,
          tolerancePct,
          contiguous,
          featherPx,
        },
      ]);
      if (erased === 0) {
        pushToast("info", "Tıklanan alanda silinecek opak piksel bulunamadı.");
        return;
      }
      const nextA = new Uint8ClampedArray(workA.length);
      for (let i = 0; i < workA.length; i++) {
        nextA[i] = copy[i * 4 + 3];
      }
      pushSnapshot(nextA);
      return;
    }

    ev.currentTarget.setPointerCapture(ev.pointerId);
    paintingRef.current = { active: true, lastX: pt.px, lastY: pt.py, changed: false };
    paintSegment(pt.px, pt.py, pt.px, pt.py);
    updateBrushCursor(ev.clientX, ev.clientY);
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    updateBrushCursor(ev.clientX, ev.clientY);
    const pt = getPixelCoords(ev);
    const canvas = canvasRef.current;
    if (!pt || !canvas) return;

    if (paintingRef.current.active && (activeTool === "erase" || activeTool === "restore")) {
      paintSegment(paintingRef.current.lastX, paintingRef.current.lastY, pt.px, pt.py);
      paintingRef.current.lastX = pt.px;
      paintingRef.current.lastY = pt.py;
      return;
    }

    const workImg = workingImgDataRef.current;
    if (workImg) {
      const ix = Math.min(workImg.width - 1, Math.max(0, Math.round(pt.px)));
      const iy = Math.min(workImg.height - 1, Math.max(0, Math.round(pt.py)));
      const b = (iy * workImg.width + ix) * 4;
      setHoverRgb({
        r: workImg.data[b],
        g: workImg.data[b + 1],
        b: workImg.data[b + 2],
        a: workImg.data[b + 3],
      });
    }
  };

  const handlePointerUp = () => {
    if (!paintingRef.current.active) return;
    const changed = paintingRef.current.changed;
    paintingRef.current.active = false;
    paintingRef.current.changed = false;
    if (changed && workingAlphaRef.current) {
      pushSnapshot(workingAlphaRef.current);
    }
  };

  const handleAiRemoveBg = async () => {
    const origData = origImgDataRef.current;
    const origA = origAlphaRef.current;
    if (!origData || !origA || busyAi || busySave) return;

    setBusyAi(true);
    setAiStatusText("AI modeli hazırlanıyor (ilk kullanımda indirilir)...");
    try {
      const off = document.createElement("canvas");
      off.width = origData.width;
      off.height = origData.height;
      const offCtx = off.getContext("2d");
      if (!offCtx) throw new Error("Canvas bağlamı oluşturulamadı.");
      offCtx.putImageData(origData, 0, 0);
      const srcBlob = await new Promise<Blob>((resolve, reject) => {
        off.toBlob((b) => (b ? resolve(b) : reject(new Error("Görsel Blob üretilemedi."))), "image/png");
      });

      const { removeBackground } = await import("@imgly/background-removal");
      const outBlob = await removeBackground(srcBlob, {
        model: "isnet_quint8",
        output: { format: "image/png" },
        progress: (key: string, current: number, total: number) => {
          const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
          if (key.includes("fetch")) {
            setAiStatusText(`AI modeli indiriliyor... %${pct}`);
          } else {
            setAiStatusText(`Arka plan ayrıştırılıyor... %${pct}`);
          }
        },
      });

      const outUrl = URL.createObjectURL(outBlob);
      try {
        const resImg = await new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new window.Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error("AI çıktısı okunamadı."));
          im.src = outUrl;
        });
        offCtx.clearRect(0, 0, off.width, off.height);
        offCtx.drawImage(resImg, 0, 0, off.width, off.height);
        const aiData = offCtx.getImageData(0, 0, off.width, off.height).data;
        const nextA = new Uint8ClampedArray(origA.length);
        for (let i = 0; i < origA.length; i++) {
          nextA[i] = Math.min(origA[i], aiData[i * 4 + 3]);
        }
        pushSnapshot(nextA);
        setActiveTool("erase");
        pushToast(
          "success",
          "AI arka plan temizlendi — ince rötuş için Silgi / Geri Getir fırçasını kullanabilirsiniz.",
        );
      } finally {
        URL.revokeObjectURL(outUrl);
      }
    } catch (err) {
      pushToast(
        "error",
        `AI arka plan kaldırma başarısız: ${errorToText(err)}. İlk kullanımda internet bağlantısı gerekebilir.`,
      );
    } finally {
      setBusyAi(false);
      setAiStatusText(null);
    }
  };

  const handleApply = async () => {
    if (historyIdxRef.current === 0) {
      close();
      return;
    }
    const origData = origImgDataRef.current;
    const workA = workingAlphaRef.current;
    if (!origData || !workA) {
      close();
      return;
    }
    setBusySave(true);
    try {
      const off = document.createElement("canvas");
      off.width = origData.width;
      off.height = origData.height;
      const ctx = off.getContext("2d");
      if (!ctx) throw new Error("Canvas bağlamı oluşturulamadı.");
      const out = new ImageData(origData.width, origData.height);
      const src = origData.data;
      const dst = out.data;
      for (let i = 0; i < workA.length; i++) {
        const b = i * 4;
        const a = workA[i];
        dst[b] = a === 0 ? 0 : src[b];
        dst[b + 1] = a === 0 ? 0 : src[b + 1];
        dst[b + 2] = a === 0 ? 0 : src[b + 2];
        dst[b + 3] = a;
      }
      ctx.putImageData(out, 0, 0);
      const pngDataUrl = off.toDataURL("image/png");
      const res = await tauriApi.saveEditedImagePng(imgShape.id, pngDataUrl);
      updateShape(imgShape.id, {
        filePath: res.savedPath,
        originalPreviewDataUrl: res.previewDataUrl,
        previewDataUrl: res.previewDataUrl,
        naturalWidth: res.width,
        naturalHeight: res.height,
      });
      pushToast(
        "success",
        `Arka plan kaydedildi (${erasedCount.toLocaleString("tr-TR")} piksel şeffaflaştırıldı).`,
      );
      close();
    } catch (err) {
      pushToast("error", `Kaydetme hatası: ${errorToText(err)}`);
    } finally {
      setBusySave(false);
    }
  };

  const backdropStyle: React.CSSProperties =
    backdrop === "dark"
      ? { backgroundColor: "#0f172a" }
      : backdrop === "light"
        ? { backgroundColor: "#ffffff" }
        : {
            backgroundImage:
              "linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)",
            backgroundSize: "16px 16px",
            backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
            backgroundColor: "#f8fafc",
          };

  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < historyLength - 1;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[86vh] rounded-xl border border-border bg-panel shadow-2xl flex flex-col overflow-hidden">
        {/* Başlık */}
        <div className="px-4 py-2.5 border-b border-border bg-panel-alt flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-text">
                Arka Plan Temizleme Stüdyosu
              </h2>
              <p className="text-[11px] text-muted">
                Tek Tık AI, Sihirli Değnek, Silgi ve Geri Getir fırçalarıyla kayıpsız şeffaf PNG oluşturun.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canUndo || busyAi}
              onClick={handleUndo}
              title="Geri Al (Ctrl+Z)"
              className="h-7 px-2 rounded border border-border bg-surface text-xs text-text disabled:opacity-40 flex items-center gap-1"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canRedo || busyAi}
              onClick={handleRedo}
              title="Yinele (Ctrl+Y)"
              className="h-7 px-2 rounded border border-border bg-surface text-xs text-text disabled:opacity-40 flex items-center gap-1"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canUndo || busyAi}
              onClick={handleReset}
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
          <div className="w-64 border-r border-border p-3.5 space-y-3.5 text-xs overflow-y-auto shrink-0">
            {/* Tek Tık AI */}
            <div className="space-y-1.5">
              <button
                type="button"
                disabled={!imgDims || busyAi || busySave}
                onClick={() => void handleAiRemoveBg()}
                className="w-full h-9 rounded-lg bg-gradient-to-r from-violet-600 to-emerald-500 hover:opacity-95 text-white font-semibold text-xs flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-45"
              >
                {busyAi ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>İşleniyor...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Tek Tık AI Arka Plan Sil</span>
                  </>
                )}
              </button>
              {aiStatusText ? (
                <div className="text-[10px] text-accent font-medium text-center leading-snug">
                  {aiStatusText}
                </div>
              ) : (
                <div className="text-[10px] text-muted leading-snug">
                  Fotoğraf yerel ONNX/WASM ile işlenir; ilk kullanımdan sonra çevrimdışı çalışır.
                </div>
              )}
            </div>

            {/* Araç seçici */}
            <div className="space-y-1 pt-2 border-t border-border">
              <div className="text-[10px] font-semibold text-muted uppercase">Düzenleme Aracı</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: "wand", label: "Değnek", icon: Wand2 },
                    { id: "erase", label: "Silgi", icon: Eraser },
                    { id: "restore", label: "Geri Getir", icon: Brush },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = activeTool === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setActiveTool(t.id)}
                      className={`h-12 rounded-md border flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                        active
                          ? t.id === "restore"
                            ? "border-emerald-500 bg-emerald-500/15 text-emerald-700"
                            : "border-accent bg-accent/15 text-accent"
                          : "border-border bg-bg text-muted hover:text-text"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Araca göre kontroller */}
            {activeTool === "wand" ? (
              <div className="space-y-3">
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
                            ? "border-accent bg-accent/15 text-accent font-medium"
                            : "border-border bg-bg text-muted hover:text-text"
                        }`}
                      >
                        {f} px
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-muted">Fırça Boyutu ([ / ])</span>
                    <span className="font-mono text-text">{brushSizePx} px</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={120}
                    step={2}
                    value={brushSizePx}
                    onChange={(e) => setBrushSizePx(Number(e.target.value))}
                    className="w-full accent-[var(--lc-accent)]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-muted">Kenar Sertliği</span>
                    <span className="font-mono text-text">%{brushHardnessPct}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={brushHardnessPct}
                    onChange={(e) => setBrushHardnessPct(Number(e.target.value))}
                    className="w-full accent-[var(--lc-accent)]"
                  />
                </label>

                <div className="text-[10px] text-muted leading-snug">
                  {activeTool === "erase"
                    ? "Silmek istediğiniz piksellerin üzerinden fırçayla geçin."
                    : "Orijinal görsel piksellerini geri yüklemek için fırçayla boyayın."}
                </div>
              </div>
            )}

            {/* Zemin görünümü */}
            <div className="space-y-1 pt-2 border-t border-border">
              <div className="text-[10px] font-semibold text-muted uppercase">Önizleme Zemini</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: "checker", label: "Dama" },
                    { id: "dark", label: "Koyu" },
                    { id: "light", label: "Açık" },
                  ] as const
                ).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setBackdrop(b.id)}
                    className={`h-6 rounded border text-[10px] ${
                      backdrop === b.id
                        ? "border-accent bg-accent/15 text-accent font-medium"
                        : "border-border bg-bg text-muted hover:text-text"
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Bilgi & yakınlaştırma */}
            <div className="pt-2 border-t border-border space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <span className="text-muted">Adım:</span>
                <span className="font-mono text-text">
                  {historyIndex}/{Math.max(0, historyLength - 1)}
                </span>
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
            ref={canvasWrapRef}
            className="flex-1 min-w-0 min-h-0 relative overflow-auto p-6 flex items-center justify-center bg-bg"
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
                  ...backdropStyle,
                }}
                className="shadow-xl border border-border rounded"
              >
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  onPointerLeave={() => {
                    hideBrushCursor();
                    setHoverRgb(null);
                  }}
                  className={`block max-w-[680px] max-h-[62vh] w-auto h-auto touch-none ${
                    activeTool === "wand" ? "cursor-crosshair" : "cursor-none"
                  }`}
                />
              </div>
            ) : (
              <div className="text-xs text-muted">Görsel yükleniyor...</div>
            )}

            {/* Canlı fırça imleci (60 FPS DOM ref) */}
            <div
              ref={brushCursorRef}
              className={`pointer-events-none absolute top-0 left-0 rounded-full border-2 shadow-sm ${
                activeTool === "restore" ? "border-emerald-500 bg-emerald-500/15" : "border-rose-500 bg-rose-500/15"
              }`}
              style={{ opacity: 0, width: 24, height: 24, transform: "translate3d(-9999px, -9999px, 0)" }}
            />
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
            disabled={busySave || busyAi || !imgDims}
            onClick={() => void handleApply()}
            className="h-8 px-4 rounded bg-accent hover:opacity-95 text-white text-xs font-semibold disabled:opacity-40"
          >
            {busySave ? "Kaydediliyor..." : "Uygula (Şeffaf PNG)"}
          </button>
        </div>
      </div>
    </div>
  );
}
