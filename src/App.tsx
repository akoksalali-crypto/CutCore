import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, RotateCcw, Upload, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { CutCoreHeader } from "./components/CutCoreHeader";
import { CutCoreRightPanel } from "./components/CutCoreRightPanel";
import { CutCoreStudioViews } from "./components/CutCoreStudioViews";
import { LeftToolbar } from "./components/LeftToolbar";
import { CanvasWorkspace } from "./components/CanvasWorkspace";
import { ShapePropertiesBar } from "./components/ShapePropertiesBar";
import { CadActionBar } from "./components/CadActionBar";
import { LayerBar } from "./components/LayerBar";
import { useAppStore } from "./store/useAppStore";
import { errorToText, isTauriRuntime, tauriApi } from "./services/tauriApi";
import {
  IMAGE_EXTS,
  PROJECT_EXTS,
  VECTOR_EXTS,
  importImagePathToCanvas,
  importVectorPathToCanvas,
  openProjectPath,
} from "./utils/projectFileActions";
import type { CanvasShape, LayerConfig } from "./types";

const ThemeModal = lazy(() => import("./components/ThemeModal").then((m) => ({ default: m.ThemeModal })));
const AppSettingsModal = lazy(() => import("./components/AppSettingsModal").then((m) => ({ default: m.AppSettingsModal })));
const BooleanAssistantModal = lazy(() => import("./components/BooleanAssistantModal").then((m) => ({ default: m.BooleanAssistantModal })));
const OffsetModal = lazy(() => import("./components/OffsetModal").then((m) => ({ default: m.OffsetModal })));
const ArrayWarpModal = lazy(() => import("./components/ArrayWarpModal").then((m) => ({ default: m.ArrayWarpModal })));
const TextModal = lazy(() => import("./components/TextModal").then((m) => ({ default: m.TextModal })));
const TraceImageModal = lazy(() => import("./components/TraceImageModal").then((m) => ({ default: m.TraceImageModal })));
const CutSettingsModal = lazy(() => import("./components/CutSettingsModal").then((m) => ({ default: m.CutSettingsModal })));
const ImageCropModal = lazy(() => import("./components/ImageCropModal").then((m) => ({ default: m.ImageCropModal })));
const EraseColorModal = lazy(() => import("./components/EraseColorModal").then((m) => ({ default: m.EraseColorModal })));
const ArtLibraryModal = lazy(() => import("./components/ArtLibraryModal").then((m) => ({ default: m.ArtLibraryModal })));

const AUTOSAVE_KEY = "cutcore-autosave-v1";

interface AutosavePayload {
  savedAt: string;
  workWidthMm: number;
  workHeightMm: number;
  layers: LayerConfig[];
  shapes: CanvasShape[];
}

export function App() {
  const {
    activeWorkspaceTab,
    shapes,
    layers,
    workWidthMm,
    workHeightMm,
    toasts,
    dismissToast,
    loadProjectState,
    pushToast,
  } = useAppStore();

  const [recoveryData, setRecoveryData] = useState<AutosavePayload | null>(null);
  const [fileDropHover, setFileDropHover] = useState(false);
  const autosaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as AutosavePayload;
      if (
        parsed &&
        Array.isArray(parsed.shapes) &&
        parsed.shapes.length > 0 &&
        Array.isArray(parsed.layers) &&
        parsed.layers.length > 0 &&
        useAppStore.getState().shapes.length === 0
      ) {
        setRecoveryData(parsed);
      }
    } catch {
      // ignore invalid autosave
    }
  }, []);

  // Boyut tahmini 2 MB üstündeyse senkron JSON.stringify yapmadan güvenli atla
  useEffect(() => {
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    if (shapes.length === 0) return;
    autosaveTimerRef.current = window.setTimeout(() => {
      try {
        const compactShapes = shapes.map((sh) =>
          sh.type === "image" && sh.filePath && sh.originalPreviewDataUrl
            ? { ...sh, originalPreviewDataUrl: undefined }
            : sh,
        );
        let estBytes = 1024 + layers.length * 512;
        for (const sh of compactShapes) {
          if (sh.type === "image") {
            estBytes += (sh.previewDataUrl?.length ?? 0) + (sh.originalPreviewDataUrl?.length ?? 0) + 512;
          } else if (sh.type === "vector") {
            for (const p of sh.paths) estBytes += p.points.length * 24 + 64;
          } else {
            estBytes += 256;
          }
          if (estBytes > 2_000_000) break;
        }
        if (estBytes > 2_000_000) return;
        const json = JSON.stringify({
          savedAt: new Date().toISOString(),
          workWidthMm,
          workHeightMm,
          layers,
          shapes: compactShapes,
        } satisfies AutosavePayload);
        if (json.length <= 2_000_000) {
          window.localStorage.setItem(AUTOSAVE_KEY, json);
        }
      } catch {
        // quota ignore
      }
    }, 3000);
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, [shapes, layers, workWidthMm, workHeightMm]);

  // Sürükle-bırak dosya açma
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!alive) return;
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setFileDropHover(true);
        } else if (event.payload.type === "leave") {
          setFileDropHover(false);
        } else if (event.payload.type === "drop") {
          setFileDropHover(false);
          for (const fullPath of event.payload.paths) {
            const ext = fullPath.split(".").pop()?.toLowerCase() ?? "";
            try {
              if (PROJECT_EXTS.has(ext)) {
                await openProjectPath(fullPath);
              } else if (VECTOR_EXTS.has(ext)) {
                await importVectorPathToCanvas(fullPath);
              } else if (IMAGE_EXTS.has(ext)) {
                await importImagePathToCanvas(fullPath);
              } else if (ext === "json") {
                const raw = await tauriApi.readTextFile(fullPath);
                const parsed = JSON.parse(raw) as Partial<AutosavePayload>;
                if (Array.isArray(parsed.shapes) && Array.isArray(parsed.layers)) {
                  loadProjectState(
                    parsed.shapes,
                    parsed.layers,
                    parsed.workWidthMm ?? workWidthMm,
                    parsed.workHeightMm ?? workHeightMm,
                  );
                }
              } else {
                pushToast("warning", `Desteklenmeyen dosya türü: .${ext}`);
              }
            } catch (err) {
              pushToast("error", `Dosya açılamadı: ${errorToText(err)}`);
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [loadProjectState, pushToast]);

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-bg text-text">
      <CutCoreHeader />

      {recoveryData && (
        <div className="shrink-0 px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/40 text-xs flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-amber-500">
            <RotateCcw className="w-3.5 h-3.5" />
            <span>
              Önceki oturumdan otomatik yedek bulundu ({recoveryData.shapes.length} nesne,{" "}
              {new Date(recoveryData.savedAt).toLocaleTimeString("tr-TR")}).
            </span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                loadProjectState(
                  recoveryData.shapes,
                  recoveryData.layers,
                  recoveryData.workWidthMm,
                  recoveryData.workHeightMm,
                );
                setRecoveryData(null);
                pushToast("success", "Otomatik yedek kurtarıldı.");
              }}
              className="h-6 px-2.5 rounded bg-amber-500 text-black font-medium text-[11px]"
            >
              Kurtar
            </button>
            <button
              type="button"
              onClick={() => {
                window.localStorage.removeItem(AUTOSAVE_KEY);
                setRecoveryData(null);
              }}
              className="h-6 px-2 rounded border border-border bg-surface text-[11px] text-muted hover:text-text"
            >
              Yoksay
            </button>
          </div>
        </div>
      )}

      {fileDropHover && (
        <div className="fixed inset-0 z-[100] pointer-events-none bg-accent/15 border-4 border-dashed border-accent flex items-center justify-center">
          <div className="px-6 py-4 rounded-xl bg-panel/95 border border-accent shadow-2xl flex items-center gap-3 text-sm font-semibold text-accent">
            <Upload className="w-5 h-5" />
            <span>Dosyayı bırakın (SVG, DXF, LBRN2, PDF, AI, PLT, PNG/JPG, .ccore / .lcore)</span>
          </div>
        </div>
      )}

      {/* Tasarım Stüdyosu */}
      <div className={activeWorkspaceTab === "design" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
        <div className="shrink-0 flex flex-col border-b border-border bg-panel-alt">
          <div className="flex items-center gap-2 overflow-x-auto px-2 border-b border-border/60">
            <CadActionBar orientation="horizontal" />
          </div>
          <div className="flex items-center overflow-x-auto px-2">
            <ShapePropertiesBar orientation="horizontal" />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          <LeftToolbar orientation="vertical" />
          <CanvasWorkspace />
          <CutCoreRightPanel />
        </div>

        <div className="shrink-0 border-t border-border bg-panel-alt">
          <LayerBar orientation="horizontal" />
        </div>
      </div>

      {/* Print & Cut / Paftalama & Craft / Kesiciye Gönder */}
      <div className={activeWorkspaceTab !== "design" ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
        <CutCoreStudioViews />
      </div>

      <Suspense fallback={null}>
        <ThemeModal />
        <AppSettingsModal />
        <BooleanAssistantModal />
        <OffsetModal />
        <ArrayWarpModal />
        <TextModal />
        <TraceImageModal />
        <CutSettingsModal />
        <ImageCropModal />
        <EraseColorModal />
        <ArtLibraryModal />
      </Suspense>

      {/* Bildirimler */}
      <div className="fixed bottom-12 right-[332px] z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
        {toasts.map((t) => {
          const style =
            t.kind === "error"
              ? "bg-red-950/95 border-red-500/60 text-red-100"
              : t.kind === "warning"
                ? "bg-amber-950/95 border-amber-500/60 text-amber-100"
                : t.kind === "success"
                  ? "bg-emerald-950/95 border-emerald-500/60 text-emerald-100"
                  : "bg-panel/95 border-accent/60 text-text";
          const Icon =
            t.kind === "error"
              ? AlertCircle
              : t.kind === "warning"
                ? AlertTriangle
                : t.kind === "success"
                  ? CheckCircle2
                  : Info;
          return (
            <div
              key={t.id}
              className={`pointer-events-auto border rounded-lg px-3 py-2 shadow-lg flex items-start gap-2 text-xs ${style}`}
            >
              <Icon className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1 leading-snug">{t.text}</span>
              <button type="button" onClick={() => dismissToast(t.id)} className="opacity-60 hover:opacity-100">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default App;
