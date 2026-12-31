import { useEffect, useRef, useState } from "react";
import { Check, Crop, RotateCcw, Sparkles, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { FULL_CROP, computeCroppedWorldTransform, normalizeCropRect } from "../utils/imageCrop";
import type { ImageCropRect, ImageShape } from "../types";

type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "move";

const ASPECT_PRESETS: Array<{ id: string; label: string; ratio: number | null }> = [
  { id: "free", label: "Serbest", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:4", label: "3:4", ratio: 3 / 4 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
];

export function ImageCropModal() {
  const {
    cropImageShapeId,
    setCropImageShapeId,
    shapes,
    machineSettings,
    updateShape,
    updateShapeSilent,
    pushToast,
  } = useAppStore();

  const imgShape = shapes.find(
    (s): s is ImageShape => s.id === cropImageShapeId && s.type === "image",
  );

  const [imgUrl, setImgUrl] = useState<string>("");
  const [natSize, setNatSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  const [cropRect, setCropRect] = useState<ImageCropRect>(FULL_CROP);
  const [aspectId, setAspectId] = useState<string>("free");
  const [busy, setBusy] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    handle: HandleId;
    startClientX: number;
    startClientY: number;
    startRect: ImageCropRect;
    stageW: number;
    stageH: number;
    lockedRatioNorm: number | null;
  } | null>(null);

  useEffect(() => {
    if (!imgShape) return;
    setCropRect(normalizeCropRect(imgShape.crop) ?? FULL_CROP);
    setAspectId("free");
    setNatSize({
      w: Math.max(1, imgShape.naturalWidth || 100),
      h: Math.max(1, imgShape.naturalHeight || 100),
    });
    const fallback = imgShape.originalPreviewDataUrl || imgShape.previewDataUrl;
    setImgUrl(fallback);

    let active = true;
    if (imgShape.filePath && imgShape.sourceKind !== "gerber_raster") {
      tauriApi
        .readImageDataUrl(imgShape.filePath, 1600)
        .then((url) => {
          if (active) setImgUrl(url);
        })
        .catch(() => {
          // Fallback zaten ayarlandı
        });
    }
    return () => {
      active = false;
    };
  }, [imgShape?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!imgShape) return;
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d || d.stageW < 1 || d.stageH < 1) return;
      const dx = (e.clientX - d.startClientX) / d.stageW;
      const dy = (e.clientY - d.startClientY) / d.stageH;
      const s = d.startRect;
      const minDim = 0.02;

      if (d.handle === "move") {
        const nx = Math.max(0, Math.min(1 - s.width, s.x + dx));
        const ny = Math.max(0, Math.min(1 - s.height, s.y + dy));
        setCropRect({ x: nx, y: ny, width: s.width, height: s.height });
        return;
      }

      let x0 = s.x;
      let y0 = s.y;
      let x1 = s.x + s.width;
      let y1 = s.y + s.height;

      if (d.handle.includes("w")) x0 = Math.max(0, Math.min(x1 - minDim, s.x + dx));
      if (d.handle.includes("e")) x1 = Math.min(1, Math.max(x0 + minDim, s.x + s.width + dx));
      if (d.handle.includes("n")) y0 = Math.max(0, Math.min(y1 - minDim, s.y + dy));
      if (d.handle.includes("s")) y1 = Math.min(1, Math.max(y0 + minDim, s.y + s.height + dy));

      const shiftRatio =
        e.shiftKey && d.lockedRatioNorm === null ? s.width / Math.max(0.01, s.height) : null;
      const targetNormRatio = d.lockedRatioNorm ?? shiftRatio;

      if (targetNormRatio !== null && d.handle.length === 2) {
        let w = x1 - x0;
        let h = y1 - y0;
        const desiredH = w / targetNormRatio;
        if (desiredH <= h) {
          h = desiredH;
        } else {
          w = h * targetNormRatio;
        }
        if (d.handle.includes("w")) x0 = Math.max(0, x1 - w);
        else x1 = Math.min(1, x0 + w);
        if (d.handle.includes("n")) y0 = Math.max(0, y1 - h);
        else y1 = Math.min(1, y0 + h);
      }

      setCropRect({
        x: x0,
        y: y0,
        width: Math.max(minDim, x1 - x0),
        height: Math.max(minDim, y1 - y0),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [imgShape?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!imgShape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setCropImageShapeId(null);
      } else if (e.key === "Enter") {
        e.preventDefault();
        applyCropRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [imgShape?.id, setCropImageShapeId]);

  const applyCropRef = useRef<() => void>(() => {});

  if (!imgShape) return null;

  const imgRatio = natSize.w / Math.max(1, natSize.h);
  const fullMmW = imgShape.width / Math.max(0.01, imgShape.crop?.width ?? 1);
  const fullMmH = imgShape.height / Math.max(0.01, imgShape.crop?.height ?? 1);
  const outMmW = fullMmW * cropRect.width;
  const outMmH = fullMmH * cropRect.height;
  const pxX = Math.round(cropRect.x * natSize.w);
  const pxY = Math.round(cropRect.y * natSize.h);
  const pxW = Math.max(1, Math.round(cropRect.width * natSize.w));
  const pxH = Math.max(1, Math.round(cropRect.height * natSize.h));

  const applyAspectPreset = (presetId: string, ratio: number | null) => {
    setAspectId(presetId);
    if (ratio === null) return;
    // Normalize oran = gerçek oran / görsel oranı
    const normRatio = ratio / Math.max(0.01, imgRatio);
    const cx = cropRect.x + cropRect.width * 0.5;
    const cy = cropRect.y + cropRect.height * 0.5;
    let w = cropRect.width;
    let h = w / normRatio;
    if (h > 1) {
      h = 1;
      w = h * normRatio;
    }
    if (w > 1) {
      w = 1;
      h = w / normRatio;
    }
    const x = Math.max(0, Math.min(1 - w, cx - w * 0.5));
    const y = Math.max(0, Math.min(1 - h, cy - h * 0.5));
    setCropRect({ x, y, width: w, height: h });
  };

  const handleAutoTrim = async () => {
    if (!imgShape.filePath) return;
    setBusy(true);
    try {
      const trimmed = await tauriApi.computeImageAutoTrimCrop(imgShape.filePath, 235, 4);
      if (trimmed) {
        setAspectId("free");
        setCropRect(trimmed);
        pushToast("info", "Boş kenarlar otomatik algılandı. Uygulamak için Enter veya Uygula.");
      } else {
        setCropRect(FULL_CROP);
        pushToast("info", "Kırpılacak boş kenar bulunamadı.");
      }
    } catch (err) {
      pushToast("error", `Otomatik kırpma hatası: ${errorToText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleApply = () => {
    const nextCrop = normalizeCropRect(cropRect);
    const transformed = computeCroppedWorldTransform(imgShape, nextCrop);
    updateShape(imgShape.id, {
      x: transformed.x,
      y: transformed.y,
      width: transformed.width,
      height: transformed.height,
      crop: transformed.crop,
    });

    if (
      machineSettings.machineMode !== "vinyl_plotter" &&
      imgShape.filePath &&
      imgShape.sourceKind !== "gerber_raster"
    ) {
      void tauriApi
        .processImageForLaser({
          id: imgShape.id,
          path: imgShape.filePath,
          targetWidthMm: transformed.width,
          dpi: imgShape.dpi,
          mode: imgShape.mode,
          brightness: imgShape.brightness,
          contrast: imgShape.contrast,
          invert: imgShape.invert,
          gamma: imgShape.gamma ?? 1.0,
          enhanceAmount: imgShape.enhanceAmount ?? 0.0,
          crop: transformed.crop,
        })
        .then((res) => {
          updateShapeSilent(imgShape.id, { previewDataUrl: res.previewDataUrl });
        })
        .catch(() => {
          // Ana kırpma kaydı zaten uygulandı
        });
    }

    pushToast(
      "success",
      transformed.crop
        ? `Görsel kırpıldı (${transformed.width}×${transformed.height} mm).`
        : "Görsel kırpması sıfırlandı.",
    );
    setCropImageShapeId(null);
  };

  applyCropRef.current = handleApply;

  const startDrag = (handle: HandleId, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const preset = ASPECT_PRESETS.find((p) => p.id === aspectId);
    const lockedRatioNorm =
      preset && preset.ratio !== null ? preset.ratio / Math.max(0.01, imgRatio) : null;
    dragRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: { ...cropRect },
      stageW: rect.width,
      stageH: rect.height,
      lockedRatioNorm,
    };
  };

  const handleStyle = (pos: string, cursor: string) =>
    `absolute w-3.5 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-white border-2 border-purple-500 shadow ${pos} ${cursor}`;

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/75 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCropImageShapeId(null);
      }}
    >
      <div className="bg-panel border border-border rounded-xl shadow-2xl w-[min(92vw,960px)] h-[min(86vh,760px)] flex flex-col overflow-hidden">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-text">
            <Crop className="w-4 h-4 text-purple-400" />
            <span>Görseli Kırp (Tahribatsız)</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {ASPECT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyAspectPreset(p.id, p.ratio)}
                className={`h-7 px-2 rounded border text-[11px] transition-colors ${
                  aspectId === p.id
                    ? "border-purple-400 bg-purple-500/20 text-purple-200 font-medium"
                    : "border-border bg-bg text-muted hover:text-text"
                }`}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAutoTrim()}
              className="h-7 px-2.5 rounded border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-medium flex items-center gap-1 disabled:opacity-40"
              title="Şeffaf veya beyaz boş kenarları otomatik sıkılaştır"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Otomatik Kırp
            </button>
            <button
              type="button"
              onClick={() => {
                setAspectId("free");
                setCropRect(FULL_CROP);
              }}
              className="h-7 px-2 rounded border border-border bg-bg hover:bg-surface text-[11px] text-muted hover:text-text flex items-center gap-1"
              title="Tam görsele sıfırla"
            >
              <RotateCcw className="w-3 h-3" />
              Sıfırla
            </button>
            <button
              type="button"
              onClick={() => setCropImageShapeId(null)}
              className="h-7 w-7 rounded hover:bg-surface flex items-center justify-center text-muted hover:text-text ml-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-[#111317] flex items-center justify-center p-6 overflow-hidden select-none">
          <div
            ref={stageRef}
            className="relative max-w-full max-h-full shadow-xl"
            style={{
              aspectRatio: `${natSize.w} / ${natSize.h}`,
              height: "100%",
              maxWidth: "100%",
              backgroundImage:
                "linear-gradient(45deg, #272b34 25%, transparent 25%), linear-gradient(-45deg, #272b34 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #272b34 75%), linear-gradient(-45deg, transparent 75%, #272b34 75%)",
              backgroundSize: "16px 16px",
              backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
              backgroundColor: "#1d2027",
            }}
          >
            {imgUrl && (
              <img
                src={imgUrl}
                alt="Kırpılacak görsel"
                draggable={false}
                onLoad={(e) => {
                  const im = e.currentTarget;
                  if (im.naturalWidth > 0 && im.naturalHeight > 0 && !imgShape.naturalWidth) {
                    setNatSize({ w: im.naturalWidth, h: im.naturalHeight });
                  }
                }}
                className="w-full h-full object-fill block pointer-events-none"
              />
            )}

            {/* Kırpma dışı karartma maskesi */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: "rgba(0,0,0,0.62)",
                clipPath: `polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${cropRect.x * 100}% ${cropRect.y * 100}%, ${cropRect.x * 100}% ${(cropRect.y + cropRect.height) * 100}%, ${(cropRect.x + cropRect.width) * 100}% ${(cropRect.y + cropRect.height) * 100}%, ${(cropRect.x + cropRect.width) * 100}% ${cropRect.y * 100}%, ${cropRect.x * 100}% ${cropRect.y * 100}%)`,
              }}
            />

            {/* Kırpma kutusu */}
            <div
              onMouseDown={(e) => startDrag("move", e)}
              className="absolute border-2 border-purple-400 cursor-move"
              style={{
                left: `${cropRect.x * 100}%`,
                top: `${cropRect.y * 100}%`,
                width: `${cropRect.width * 100}%`,
                height: `${cropRect.height * 100}%`,
              }}
            >
              {/* Üçler kuralı ızgarası */}
              <div className="absolute inset-0 pointer-events-none">
                <div className="absolute left-1/3 top-0 bottom-0 border-l border-white/25 border-dashed" />
                <div className="absolute left-2/3 top-0 bottom-0 border-l border-white/25 border-dashed" />
                <div className="absolute top-1/3 left-0 right-0 border-t border-white/25 border-dashed" />
                <div className="absolute top-2/3 left-0 right-0 border-t border-white/25 border-dashed" />
              </div>

              {/* 8 tutamaç */}
              <div onMouseDown={(e) => startDrag("nw", e)} className={handleStyle("left-0 top-0", "cursor-nwse-resize")} />
              <div onMouseDown={(e) => startDrag("n", e)} className={handleStyle("left-1/2 top-0", "cursor-ns-resize")} />
              <div onMouseDown={(e) => startDrag("ne", e)} className={handleStyle("left-full top-0", "cursor-nesw-resize")} />
              <div onMouseDown={(e) => startDrag("e", e)} className={handleStyle("left-full top-1/2", "cursor-ew-resize")} />
              <div onMouseDown={(e) => startDrag("se", e)} className={handleStyle("left-full top-full", "cursor-nwse-resize")} />
              <div onMouseDown={(e) => startDrag("s", e)} className={handleStyle("left-1/2 top-full", "cursor-ns-resize")} />
              <div onMouseDown={(e) => startDrag("sw", e)} className={handleStyle("left-0 top-full", "cursor-nesw-resize")} />
              <div onMouseDown={(e) => startDrag("w", e)} className={handleStyle("left-0 top-1/2", "cursor-ew-resize")} />
            </div>
          </div>
        </div>

        <div className="h-12 px-4 border-t border-border flex items-center justify-between gap-3 shrink-0 text-xs">
          <div className="text-muted font-mono text-[11px]">
            Sonuç: <span className="text-text">{outMmW.toFixed(1)}×{outMmH.toFixed(1)} mm</span>{" "}
            • Kaynak: {pxW}×{pxH} px (X:{pxX}, Y:{pxY}) •{" "}
            <span className="text-muted/80">Shift: Oran kilidi</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCropImageShapeId(null)}
              className="h-8 px-3 rounded border border-border bg-bg hover:bg-surface text-text"
            >
              İptal
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="h-8 px-3.5 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold flex items-center gap-1.5"
            >
              <Check className="w-3.5 h-3.5" />
              Kırpmayı Uygula
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
