import { useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Download,
  FolderOpen,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  ScanLine,
  Sparkles,
  X,
} from "lucide-react";
import {
  createShapeId,
  matchOrCreateLayer,
  useAppStore,
} from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { buildVectorShapeFromPolylines } from "../utils/cadGeometry";
import type {
  ColorStackMode,
  ImageShape,
  LayerConfig,
  TraceImageRequest,
  TraceImageResult,
  TraceLayerOutput,
  TraceMode,
  VectorShape,
} from "../types";

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildFilteredSvg(
  layers: TraceLayerOutput[],
  widthMm: number,
  heightMm: number,
  mode: TraceMode,
): string {
  const header = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm.toFixed(2)}mm" height="${heightMm.toFixed(2)}mm" viewBox="0 0 ${widthMm.toFixed(2)} ${heightMm.toFixed(2)}">\n`;
  const body = layers
    .filter((l) => l.svgPathD.length > 0)
    .map((l) => {
      const id = xmlEsc(l.id);
      const name = xmlEsc(l.name);
      const color = xmlEsc(l.colorHex);
      if (mode === "centerline") {
        return `  <g id="${id}" data-name="${name}"><path d="${l.svgPathD}" fill="none" stroke="${color}" stroke-width="0.25" stroke-linecap="round" stroke-linejoin="round"/></g>`;
      }
      return `  <g id="${id}" data-name="${name}"><path d="${l.svgPathD}" fill="${color}" fill-rule="evenodd" stroke="none"/></g>`;
    })
    .join("\n");
  return `${header}${body}\n</svg>\n`;
}

export function TraceImageModal() {
  const {
    traceModalOpen,
    setTraceModalOpen,
    shapes,
    selectedShapeId,
    layers: appLayers,
    workWidthMm,
    workHeightMm,
    addLayer,
    addShape,
    addShapes,
    deleteSelectedShape,
    pushToast,
  } = useAppStore();

  const selectedImg = useMemo(
    () =>
      shapes.find(
        (s) =>
          s.id === selectedShapeId &&
          s.type === "image" &&
          s.sourceKind !== "gerber_raster",
      ) as ImageShape | undefined,
    [shapes, selectedShapeId],
  );

  // Diskten doğrudan görsel seçme desteği
  const [diskPath, setDiskPath] = useState<string | null>(null);
  const [diskPreviewUrl, setDiskPreviewUrl] = useState<string | null>(null);
  const [diskWidthMm, setDiskWidthMm] = useState(100);

  // Mod ve parametreler
  const [mode, setMode] = useState<TraceMode>("contour");
  const [autoThreshold, setAutoThreshold] = useState(true);
  const [threshold, setThreshold] = useState(128);
  const [thresholdLow, setThresholdLow] = useState(0);
  const [denoiseLevel, setDenoiseLevel] = useState<0 | 1 | 2>(1);
  const [smoothMm, setSmoothMm] = useState(0.35);
  const [fitBezier, setFitBezier] = useState(true);
  const [cornerAngleDeg, setCornerAngleDeg] = useState(55);
  const [minAreaPx, setMinAreaPx] = useState(16);
  const [removeSpeckles, setRemoveSpeckles] = useState(true);
  const [invert, setInvert] = useState(false);

  // Çok renkli katman parametreleri
  const [colorCount, setColorCount] = useState(4);
  const [ignoreBackground, setIgnoreBackground] = useState(true);
  const [colorStackMode, setColorStackMode] = useState<ColorStackMode>("cutout");
  const [addVinylRegMarks, setAddVinylRegMarks] = useState(false);
  const [disabledLayerIds, setDisabledLayerIds] = useState<Set<string>>(new Set());

  // Merkez çizgisi parametreleri
  const [spurPrunePx, setSpurPrunePx] = useState(6);

  // Önizleme, pencere boyutu ve çıktı seçenekleri
  const [showOverlay, setShowOverlay] = useState(true);
  const [overlayOpacity, setOverlayOpacity] = useState(0.35);
  const [isMaximized, setIsMaximized] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [controlsWidth, setControlsWidth] = useState(320);
  const [viewZoom, setViewZoom] = useState(1);
  const [viewPan, setViewPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const modalBoxRef = useRef<HTMLDivElement | null>(null);
  const panStartRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [deleteOriginal, setDeleteOriginal] = useState(false);
  const [result, setResult] = useState<TraceImageResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);

  const sourcePath = diskPath ?? selectedImg?.filePath ?? null;
  const sourcePreviewUrl = diskPath ? diskPreviewUrl : (selectedImg?.previewDataUrl ?? null);
  const targetWidthMm = diskPath ? Math.max(5, diskWidthMm) : (selectedImg?.width ?? 100);
  const sourceIsCanvas = Boolean(!diskPath && selectedImg);

  // Modal kapanıp açıldığında disk seçimi sıfırlansın mı? Seçili görsel varsa ona dön
  useEffect(() => {
    if (traceModalOpen && selectedImg && !diskPath) {
      setDisabledLayerIds(new Set());
    }
    if (!traceModalOpen) {
      setDiskPath(null);
      setDiskPreviewUrl(null);
      setError(null);
      setDisabledLayerIds(new Set());
    }
  }, [traceModalOpen, selectedImg]);

  const buildRequest = (highQuality: boolean): TraceImageRequest | null => {
    if (!sourcePath) return null;
    return {
      path: sourcePath,
      targetWidthMm,
      threshold,
      invert,
      smoothMm,
      minAreaPx,
      removeSpeckles,
      mode,
      autoThreshold,
      thresholdLow,
      denoiseLevel,
      fitBezier,
      cornerAngleDeg,
      colorCount,
      ignoreBackground,
      colorStackMode,
      spurPrunePx,
      highQuality,
      crop: diskPath ? undefined : selectedImg?.crop,
    };
  };

  useEffect(() => {
    if (!traceModalOpen || !sourcePath) {
      setResult(null);
      return;
    }
    const req = buildRequest(false);
    if (!req) return;
    setBusy(true);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      tauriApi
        .traceImageToVectors(req)
        .then((res) => {
          if (cancelled) return;
          setResult(res);
          setError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setResult(null);
          setError(errorToText(err));
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    traceModalOpen,
    sourcePath,
    targetWidthMm,
    mode,
    autoThreshold,
    threshold,
    thresholdLow,
    denoiseLevel,
    smoothMm,
    fitBezier,
    cornerAngleDeg,
    minAreaPx,
    removeSpeckles,
    invert,
    colorCount,
    ignoreBackground,
    colorStackMode,
    spurPrunePx,
  ]);

  if (!traceModalOpen) return null;

  const handlePickDiskImage = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Vektörleştirilecek Görseli Seç (JPG, PNG, WebP, BMP)",
        filters: [
          {
            name: "Görsel (JPG, PNG, WebP, BMP, TIFF)",
            extensions: ["jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff", "gif"],
          },
        ],
      });
      if (!selected || typeof selected !== "string") return;
      setDiskPath(selected);
      setDisabledLayerIds(new Set());
      setViewZoom(1);
      setViewPan({ x: 0, y: 0 });
      setError(null);
      try {
        const url = await tauriApi.readImageDataUrl(selected, 900);
        setDiskPreviewUrl(url);
      } catch {
        setDiskPreviewUrl(null);
      }
    } catch (err) {
      pushToast("error", `Görsel seçilemedi: ${errorToText(err)}`);
    }
  };

  const toggleLayerEnabled = (id: string) => {
    setDisabledLayerIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const enabledLayers = result
    ? result.layers.filter((l) => !disabledLayerIds.has(l.id))
    : [];
  const enabledContours = enabledLayers.reduce((a, l) => a + l.contourCount, 0);
  const enabledPoints = enabledLayers.reduce((a, l) => a + l.pointCount, 0);

  const runHighQualityTrace = async (): Promise<TraceImageResult | null> => {
    const req = buildRequest(true);
    if (!req) return null;
    try {
      return await tauriApi.traceImageToVectors(req);
    } catch (err) {
      pushToast("error", `Vektörleştirme hatası: ${errorToText(err)}`);
      return null;
    }
  };

  const handleSaveSvg = async () => {
    if (!sourcePath || !result) return;
    const baseName =
      sourcePath
        .split(/[/\\]/)
        .pop()
        ?.replace(/\.[^.]+$/, "") ?? "traced";
    try {
      const outPath = await save({
        title: "SVG Olarak Kaydet",
        defaultPath: `${baseName}.svg`,
        filters: [{ name: "SVG Vektör", extensions: ["svg"] }],
      });
      if (!outPath) return;
      setCommitting(true);
      const hq = await runHighQualityTrace();
      if (!hq) return;
      const active = hq.layers.filter((l) => !disabledLayerIds.has(l.id));
      if (active.length === 0) {
        pushToast("warning", "En az bir katman seçili olmalıdır.");
        return;
      }
      const svgContent = buildFilteredSvg(active, hq.widthMm, hq.heightMm, mode);
      await tauriApi.saveTextFile(outPath, svgContent);
      pushToast(
        "success",
        `SVG kaydedildi (${active.length} katman, ${active.reduce((a, l) => a + l.contourCount, 0)} kontur${fitBezier ? ", kübik Bézier" : ""}).`,
      );
    } catch (err) {
      pushToast("error", `SVG kaydetme hatası: ${errorToText(err)}`);
    } finally {
      setCommitting(false);
    }
  };

  const handleApplyToCanvas = async () => {
    if (!sourcePath || !result) return;
    setCommitting(true);
    try {
      const hq = await runHighQualityTrace();
      if (!hq) return;
      const active = hq.layers.filter((l) => !disabledLayerIds.has(l.id));
      if (active.length === 0) {
        pushToast("warning", "Tuvale eklemek için en az bir katman seçili olmalıdır.");
        return;
      }

      const originX =
        sourceIsCanvas && selectedImg
          ? selectedImg.x
          : Math.max(0, (workWidthMm - hq.widthMm) / 2);
      const originY =
        sourceIsCanvas && selectedImg
          ? selectedImg.y
          : Math.max(0, (workHeightMm - hq.heightMm) / 2);

      if (sourceIsCanvas && deleteOriginal) {
        deleteSelectedShape();
      }

      if (mode === "color_layers") {
        const workingLayers: LayerConfig[] = [...appLayers];
        const newLayers: LayerConfig[] = [];
        const pushNewLayer = (l: LayerConfig) => {
          workingLayers.push(l);
          newLayers.push(l);
        };
        const toAdd: VectorShape[] = [];
        const createdLayerIds: string[] = [];
        for (const l of active) {
          const lid = matchOrCreateLayer(
            workingLayers,
            l.colorHex,
            `Trace ${l.colorHex}`,
            pushNewLayer,
          );
          if (!createdLayerIds.includes(lid)) createdLayerIds.push(lid);
          const shifted = l.paths.map((p) => ({
            closed: p.closed,
            points: p.points.map(([x, y]) => [x + originX, y + originY] as [number, number]),
          }));
          const vec = buildVectorShapeFromPolylines(createShapeId("trace"), lid, shifted);
          if (vec) toAdd.push(vec);
        }
        if (addVinylRegMarks && toAdd.length > 1 && createdLayerIds.length > 1) {
          try {
            const markPaths = await tauriApi.generateVinylRegistrationMarks(
              toAdd.flatMap((v) => v.paths.map((p) => ({ ...p, points: p.points.map(([px, py]) => [v.x + px, v.y + py] as [number, number]) }))),
              4,
              6,
              "square",
              false,
            );
            for (const lid of createdLayerIds) {
              const mShape = buildVectorShapeFromPolylines(createShapeId("reg"), lid, markPaths);
              if (mShape) toAdd.push(mShape);
            }
          } catch {
            // Hizalama işareti hatası içe aktarmayı engellemesin
          }
        }
        for (const nl of newLayers) addLayer(nl);
        if (toAdd.length > 0) addShapes(toAdd, true);
        setTraceModalOpen(false);
        pushToast(
          "success",
          `${toAdd.length} renk katmanı tuvale eklendi (${active.reduce((a, l) => a + l.contourCount, 0)} kontur).`,
        );
      } else {
        const flatPaths = active.flatMap((l) => l.paths);
        const shifted = flatPaths.map((p) => ({
          closed: p.closed,
          points: p.points.map(([x, y]) => [x + originX, y + originY] as [number, number]),
        }));
        const targetLayer =
          mode === "centerline" ? "layer-engrave" : "layer-cut";
        const vec = buildVectorShapeFromPolylines(
          createShapeId("trace"),
          targetLayer,
          shifted,
        );
        if (!vec) return;
        addShape(vec);
        setTraceModalOpen(false);
        pushToast(
          "success",
          `Vektörleştirme tamamlandı: ${hq.contourCount} kontur, ${hq.pointCount} nokta.`,
        );
      }
    } finally {
      setCommitting(false);
    }
  };

  const viewBox = result
    ? `0 0 ${Math.max(1, result.widthMm)} ${Math.max(1, result.heightMm)}`
    : "0 0 100 100";

  const fileLabel = sourcePath ? sourcePath.split(/[/\\]/).pop() : null;

  const resetView = () => {
    setViewZoom(1);
    setViewPan({ x: 0, y: 0 });
  };

  const handlePreviewWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!result) return;
    e.preventDefault();
    const rect = previewWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = Math.max(0.5, Math.min(16, viewZoom * factor));
    const ratio = nextZoom / viewZoom;
    setViewZoom(nextZoom);
    setViewPan((prev) => ({
      x: cx - (cx - prev.x) * ratio,
      y: cy - (cy - prev.y) * ratio,
    }));
  };

  const handlePreviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!result || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanning(true);
    panStartRef.current = { x: e.clientX, y: e.clientY, px: viewPan.x, py: viewPan.y };
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = panStartRef.current;
    if (!start) return;
    setViewPan({
      x: start.px + (e.clientX - start.x),
      y: start.py + (e.clientY - start.y),
    });
  };

  const handlePreviewPointerUp = () => {
    panStartRef.current = null;
    setPanning(false);
  };

  const startSplitterDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = controlsWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(260, Math.min(520, startW - (ev.clientX - startX)));
      setControlsWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startModalResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = modalBoxRef.current?.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect?.width ?? 1100;
    const startH = rect?.height ?? 720;
    setIsMaximized(false);
    const onMove = (ev: MouseEvent) => {
      setModalSize({
        w: Math.max(720, Math.min(window.innerWidth - 20, startW + (ev.clientX - startX))),
        h: Math.max(500, Math.min(window.innerHeight - 20, startH + (ev.clientY - startY))),
      });
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const modalStyle: React.CSSProperties = isMaximized
    ? { width: "98vw", height: "96vh" }
    : modalSize
      ? { width: modalSize.w, height: modalSize.h }
      : { width: "min(92vw, 1360px)", height: "88vh" };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-2 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setTraceModalOpen(false);
      }}
    >
      <div
        ref={modalBoxRef}
        style={modalStyle}
        className="relative flex flex-col rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden"
      >
        {/* Başlık */}
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-panel-alt border-b border-border shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ScanLine className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-sm font-semibold truncate">
              Görselden SVG / Vektör Çıkar (JPEG · PNG · WebP · BMP)
            </h2>
            {fileLabel && (
              <span className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-surface border border-border text-[10px] font-mono text-muted truncate max-w-[180px]">
                {fileLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handlePickDiskImage()}
              className="h-7 px-2.5 rounded border border-border bg-surface hover:border-accent text-[11px] text-text flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5 text-accent" />
              <span>Görsel Seç...</span>
            </button>
            <button
              type="button"
              onClick={() => setIsMaximized((v) => !v)}
              title={isMaximized ? "Pencereyi Küçült" : "Tam Ekran Büyüt"}
              className="p-1 rounded hover:bg-surface text-muted hover:text-text"
            >
              {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setTraceModalOpen(false)}
              title="Kapat"
              className="p-1 rounded hover:bg-surface text-muted hover:text-text"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mod Seçimi */}
        <div className="flex items-center justify-between gap-2 px-4 py-2 bg-bg/60 border-b border-border shrink-0 flex-wrap">
          <div className="flex items-center gap-1">
            {(
              [
                { id: "contour", label: "Kontur (S/B)", icon: ScanLine },
                { id: "color_layers", label: "Çok Renkli (Katmanlı)", icon: Layers },
                { id: "centerline", label: "Merkez Çizgisi", icon: Sparkles },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    setDisabledLayerIds(new Set());
                  }}
                  className={`h-7 px-2.5 rounded border text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                    active
                      ? "border-accent bg-accent/20 text-accent"
                      : "border-border bg-surface text-muted hover:text-text"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 text-[11px] text-muted">
            {!sourceIsCanvas && sourcePath && (
              <label className="flex items-center gap-1">
                <span>Genişlik (mm):</span>
                <input
                  type="number"
                  min={5}
                  max={2000}
                  step={5}
                  value={diskWidthMm}
                  onChange={(e) => setDiskWidthMm(Number(e.target.value) || 100)}
                  className="w-16 h-6 bg-bg border border-border rounded px-1.5 text-right font-mono text-[11px] text-text"
                />
              </label>
            )}
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={showOverlay}
                onChange={(e) => setShowOverlay(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Orijinal üzeri</span>
            </label>
            {showOverlay && (
              <label className="hidden sm:flex items-center gap-1" title="Arka plan görsel opaklığı (Fade Image)">
                <span>Soluk:</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                  className="w-16 accent-[var(--lc-accent)]"
                />
                <span className="font-mono w-8 text-right">{Math.round(overlayOpacity * 100)}%</span>
              </label>
            )}
            <div className="flex items-center gap-0.5 rounded border border-border bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setViewZoom((z) => Math.max(0.5, z / 1.25))}
                title="Uzaklaştır"
                className="w-5 h-5 rounded hover:bg-panel text-text flex items-center justify-center"
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={resetView}
                title="Sığdır / Görünümü Sıfırla"
                className="min-w-[42px] h-5 px-1 rounded hover:bg-panel font-mono text-[10px] text-text"
              >
                %{Math.round(viewZoom * 100)}
              </button>
              <button
                type="button"
                onClick={() => setViewZoom((z) => Math.min(16, z * 1.25))}
                title="Yakınlaştır"
                className="w-5 h-5 rounded hover:bg-panel text-text flex items-center justify-center"
              >
                <Plus className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={resetView}
                title="Görünümü Sıfırla (Çift tık)"
                className="w-5 h-5 rounded hover:bg-panel text-muted hover:text-text flex items-center justify-center"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Gövde — Genişleyen Tuval + Sürüklenebilir Ayırıcı + Kontroller */}
        <div className="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden">
          {/* Önizleme Alanı */}
          <div className="flex-1 min-w-0 min-h-[260px] flex flex-col gap-2 p-3 overflow-hidden">
            <div
              ref={previewWrapRef}
              onWheel={handlePreviewWheel}
              onPointerDown={handlePreviewPointerDown}
              onPointerMove={handlePreviewPointerMove}
              onPointerUp={handlePreviewPointerUp}
              onPointerCancel={handlePreviewPointerUp}
              onDoubleClick={resetView}
              className={`flex-1 min-h-0 rounded-lg bg-white/95 dark:bg-[#0f1216] border border-border overflow-hidden flex items-center justify-center relative select-none ${
                result ? (panning ? "cursor-grabbing" : "cursor-grab") : ""
              }`}
            >
              {!sourcePath ? (
                <div className="text-center space-y-3 p-6">
                  <p className="text-xs text-muted">
                    Tuvalde seçili bir görsel yok. Doğrudan diskten JPEG, PNG, WebP veya BMP seçebilirsiniz.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handlePickDiskImage()}
                    className="h-8 px-4 rounded bg-accent text-white text-xs font-medium hover:opacity-90 inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Görsel Seç (JPG / PNG)</span>
                  </button>
                </div>
              ) : result ? (
                <div
                  style={{
                    transform: `translate(${viewPan.x}px, ${viewPan.y}px) scale(${viewZoom})`,
                    transformOrigin: "center center",
                  }}
                  className="w-full h-full flex items-center justify-center p-2 pointer-events-none"
                >
                  <svg viewBox={viewBox} className="w-full h-full max-w-full max-h-full">
                    {showOverlay && sourcePreviewUrl && (
                      <image
                        href={sourcePreviewUrl}
                        x={0}
                        y={0}
                        width={result.widthMm}
                        height={result.heightMm}
                        opacity={overlayOpacity}
                        preserveAspectRatio="none"
                      />
                    )}
                    {enabledLayers.map((layer) =>
                      mode === "centerline" ? (
                        <path
                          key={layer.id}
                          d={layer.svgPathD}
                          fill="none"
                          stroke="var(--lc-accent)"
                          strokeWidth={1.6}
                          vectorEffect="non-scaling-stroke"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : (
                        <path
                          key={layer.id}
                          d={layer.svgPathD}
                          fill={mode === "color_layers" ? layer.colorHex : "var(--lc-accent)"}
                          fillOpacity={showOverlay ? 0.35 : 0.72}
                          fillRule="evenodd"
                          stroke={mode === "color_layers" ? layer.colorHex : "var(--lc-accent)"}
                          strokeWidth={1.1}
                          vectorEffect="non-scaling-stroke"
                        />
                      ),
                    )}
                  </svg>
                </div>
              ) : (
                <span className="text-xs text-muted px-4 text-center">
                  {busy ? "Vektör konturları hesaplanıyor..." : (error ?? "Önizleme yok")}
                </span>
              )}
              {result && (
                <span className="pointer-events-none absolute top-2 left-2 text-[10px] font-mono text-muted bg-panel/80 border border-border/60 px-1.5 py-0.5 rounded">
                  Tekerlek: Zoom · Sürükle: Kaydır · Çift tık: Sığdır
                </span>
              )}
            </div>

            {result && (
              <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-muted px-1 flex-wrap">
                <span>
                  {result.widthMm.toFixed(1)}×{result.heightMm.toFixed(1)} mm •{" "}
                  {enabledLayers.length}/{result.layers.length} katman • {enabledContours} kontur •{" "}
                  {enabledPoints} nokta
                </span>
                <span>
                  {mode !== "color_layers" && `Eşik: ${result.effectiveThreshold}`}
                  {fitBezier ? " • Bézier (M/L/C/Z)" : " • Polyline"}
                  {busy ? " • Güncelleniyor..." : ""}
                </span>
              </div>
            )}

            {/* Çok Renkli Mod Katman Listesi */}
            {mode === "color_layers" && result && result.layers.length > 0 && (
              <div className="rounded-lg border border-border bg-bg p-2 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted flex items-center justify-between">
                  <span>Çıkarılan Renk Katmanları</span>
                  <span>Tikle aç / kapat</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-28 overflow-y-auto">
                  {result.layers.map((layer) => {
                    const checked = !disabledLayerIds.has(layer.id);
                    return (
                      <label
                        key={layer.id}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded border text-[10px] cursor-pointer transition-colors ${
                          checked
                            ? "border-border bg-surface text-text"
                            : "border-border/50 bg-panel/40 text-muted opacity-55"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleLayerEnabled(layer.id)}
                          className="accent-[var(--lc-accent)] shrink-0"
                        />
                        <span
                          className="w-3 h-3 rounded-sm border border-black/30 shrink-0"
                          style={{ backgroundColor: layer.colorHex }}
                        />
                        <span className="font-mono truncate">{layer.colorHex}</span>
                        <span className="ml-auto font-mono text-[9px] text-muted shrink-0">
                          %{(layer.areaRatio * 100).toFixed(0)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Sürüklenebilir Dikey Ayırıcı */}
          <div
            onMouseDown={startSplitterDrag}
            title="Panel genişliğini ayarla"
            className="hidden md:flex w-1.5 shrink-0 cursor-col-resize bg-border/40 hover:bg-accent/60 transition-colors"
          />

          {/* Kontrol Paneli */}
          <div
            style={{ width: undefined }}
            className="w-full md:w-[var(--trace-ctrl-w)] shrink-0 overflow-y-auto p-3 border-t md:border-t-0 border-border space-y-3 text-xs"
            ref={(el) => {
              if (el) el.style.setProperty("--trace-ctrl-w", `${controlsWidth}px`);
            }}
          >
            {/* JPEG Temizleme */}
            <div className="space-y-1">
              <span className="text-[11px] text-muted block">JPEG Gürültü Temizleme</span>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { v: 0, label: "Kapalı" },
                    { v: 1, label: "Orta (Medyan)" },
                    { v: 2, label: "Güçlü (Bilateral)" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.v}
                    type="button"
                    onClick={() => setDenoiseLevel(opt.v)}
                    className={`h-7 rounded border text-[10px] ${
                      denoiseLevel === opt.v
                        ? "border-accent bg-accent/20 text-accent font-medium"
                        : "border-border bg-surface text-muted hover:text-text"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {mode === "color_layers" ? (
              <div className="space-y-2.5 p-2.5 rounded-lg border border-border bg-bg/50">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Renk Sayısı (K-Means++)</span>
                    <span className="font-mono text-text">{colorCount}</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={12}
                    value={colorCount}
                    onChange={(e) => {
                      setColorCount(Number(e.target.value));
                      setDisabledLayerIds(new Set());
                    }}
                    className="w-full accent-[var(--lc-accent)]"
                  />
                </label>

                <div className="space-y-1">
                  <span className="text-[11px] text-muted block">Katman Yerleşim Modu</span>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => setColorStackMode("cutout")}
                      className={`h-7 rounded border text-[10px] ${
                        colorStackMode === "cutout"
                          ? "border-accent bg-accent/20 text-accent font-medium"
                          : "border-border bg-surface text-muted hover:text-text"
                      }`}
                    >
                      Kesim (Cutout)
                    </button>
                    <button
                      type="button"
                      onClick={() => setColorStackMode("stacked")}
                      className={`h-7 rounded border text-[10px] ${
                        colorStackMode === "stacked"
                          ? "border-accent bg-accent/20 text-accent font-medium"
                          : "border-border bg-surface text-muted hover:text-text"
                      }`}
                    >
                      Üst Üste (Stacked)
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                  <input
                    type="checkbox"
                    checked={ignoreBackground}
                    onChange={(e) => setIgnoreBackground(e.target.checked)}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Arka plan rengini otomatik hariç tut</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                  <input
                    type="checkbox"
                    checked={addVinylRegMarks}
                    onChange={(e) => setAddVinylRegMarks(e.target.checked)}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Çok renkli vinil hizalama kareleri ekle (6 mm)</span>
                </label>
              </div>
            ) : (
              <div className="space-y-2.5 p-2.5 rounded-lg border border-border bg-bg/50">
                <label className="flex items-center gap-2 cursor-pointer text-[11px] font-medium">
                  <input
                    type="checkbox"
                    checked={autoThreshold}
                    onChange={(e) => setAutoThreshold(e.target.checked)}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>
                    Otomatik Eşik (Otsu){" "}
                    {autoThreshold && result && (
                      <span className="font-mono text-accent">[{result.effectiveThreshold}]</span>
                    )}
                  </span>
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Üst Eşik (Threshold)</span>
                    <span className="font-mono text-text">
                      {autoThreshold ? (result?.effectiveThreshold ?? threshold) : threshold}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={245}
                    disabled={autoThreshold}
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className="w-full accent-[var(--lc-accent)] disabled:opacity-40"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Alt Eşik (Bant Cutoff)</span>
                    <span className="font-mono text-text">{thresholdLow}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={220}
                    value={thresholdLow}
                    onChange={(e) => setThresholdLow(Number(e.target.value))}
                    className="w-full accent-[var(--lc-accent)]"
                  />
                </label>

                {mode === "centerline" && (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-muted">
                      <span>Kılçık Budama (px)</span>
                      <span className="font-mono text-text">{spurPrunePx}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={20}
                      value={spurPrunePx}
                      onChange={(e) => setSpurPrunePx(Number(e.target.value))}
                      className="w-full accent-[var(--lc-accent)]"
                    />
                  </label>
                )}

                <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                  <input
                    type="checkbox"
                    checked={invert}
                    onChange={(e) => setInvert(e.target.checked)}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Negatif (Invert — koyu zemin, açık şekil)</span>
                </label>
              </div>
            )}

            {/* Eğri / Sadeleştirme */}
            <div className="space-y-2.5 p-2.5 rounded-lg border border-border bg-bg/50">
              <label className="flex items-center gap-2 cursor-pointer text-[11px] font-medium">
                <input
                  type="checkbox"
                  checked={fitBezier}
                  onChange={(e) => setFitBezier(e.target.checked)}
                  className="accent-[var(--lc-accent)]"
                />
                <span>Kübik Bézier eğri uydurma (pürüzsüz SVG)</span>
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-muted">
                  <span>Yumuşatma / Tolerans (mm)</span>
                  <span className="font-mono text-text">{smoothMm.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={1.5}
                  step={0.05}
                  value={smoothMm}
                  onChange={(e) => setSmoothMm(Number(e.target.value))}
                  className="w-full accent-[var(--lc-accent)]"
                />
              </label>

              {fitBezier && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Köşe Koruma Açısı (°)</span>
                    <span className="font-mono text-text">{cornerAngleDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={120}
                    step={5}
                    value={cornerAngleDeg}
                    onChange={(e) => setCornerAngleDeg(Number(e.target.value))}
                    className="w-full accent-[var(--lc-accent)]"
                  />
                </label>
              )}

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-muted">
                  <span>Minimum Alan Filtresi (px²)</span>
                  <span className="font-mono text-text">{minAreaPx}</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={250}
                  step={2}
                  value={minAreaPx}
                  onChange={(e) => setMinAreaPx(Number(e.target.value))}
                  className="w-full accent-[var(--lc-accent)]"
                />
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                <input
                  type="checkbox"
                  checked={removeSpeckles}
                  onChange={(e) => setRemoveSpeckles(e.target.checked)}
                  className="accent-[var(--lc-accent)]"
                />
                <span>Küçük gürültü noktalarını temizle</span>
              </label>

              {sourceIsCanvas && (
                <label className="flex items-center gap-2 cursor-pointer text-[11px]">
                  <input
                    type="checkbox"
                    checked={deleteOriginal}
                    onChange={(e) => setDeleteOriginal(e.target.checked)}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Vektörleştirdikten sonra orijinal görseli sil</span>
                </label>
              )}
            </div>
          </div>
        </div>

        {/* Alt Aksiyon Çubuğu */}
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-panel-alt border-t border-border shrink-0 flex-wrap">
          <span className="text-[10px] text-muted">
            Kaydetme ve tuvale ekleme sırasında otomatik yüksek çözünürlük (1600 px) kullanılır.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTraceModalOpen(false)}
              className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs"
            >
              İptal
            </button>
            <button
              type="button"
              disabled={!result || enabledLayers.length === 0 || committing}
              onClick={() => void handleSaveSvg()}
              className="h-8 px-3.5 rounded border border-accent/60 bg-accent/15 hover:bg-accent/25 disabled:opacity-40 text-accent text-xs font-medium flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{committing ? "Hazırlanıyor..." : "SVG Olarak Kaydet"}</span>
            </button>
            <button
              type="button"
              disabled={!result || enabledLayers.length === 0 || committing}
              onClick={() => void handleApplyToCanvas()}
              className="h-8 px-4 rounded bg-accent hover:opacity-90 disabled:opacity-40 text-white text-xs font-medium"
            >
              {mode === "color_layers"
                ? `Katmanlı Ekle (${enabledLayers.length})`
                : "Tuvale Ekle"}
            </button>
          </div>
        </div>
        {/* Sağ Alt Köşe Yeniden Boyutlandırma Tutamacı */}
        {!isMaximized && (
          <div
            onMouseDown={startModalResize}
            title="Pencereyi yeniden boyutlandır"
            className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize z-10 flex items-end justify-end p-0.5 text-muted hover:text-accent"
          >
            <svg viewBox="0 0 10 10" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d="M9 2L2 9M9 5.5L5.5 9M9 9L9 9" />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
