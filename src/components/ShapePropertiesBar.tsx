import { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowLeftRight,
  Bold,
  CornerUpRight,
  Italic,
  Link2,
  Lock,
  Navigation,
  Type,
  Unlink2,
  Unlink,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { getSelectionBounds, resolveRectRadii } from "../utils/cadGeometry";
import { roundMm } from "../utils/coords";
import { displayToMm, evaluateMathExpression, mmToDisplay } from "../utils/mathInput";
import { FontPicker } from "./FontPicker";
import { resolveVariableText } from "../utils/variableText";
import {
  attachTextShapeToTarget,
  findNearestPathTarget,
  mapFlatTextToCurve,
  resolveAttachedCurveSubpath,
  resolveTextFlatPaths,
} from "../utils/textOnPath";
import type { CanvasShape, RefOrigin9, TextMeta, TextVectorResult, VectorShape } from "../types";

const REF_GRID: Array<{ id: RefOrigin9; title: string }> = [
  { id: "tl", title: "Sol-Üst" },
  { id: "tc", title: "Orta-Üst" },
  { id: "tr", title: "Sağ-Üst" },
  { id: "ml", title: "Sol-Orta" },
  { id: "mc", title: "Merkez" },
  { id: "mr", title: "Sağ-Orta" },
  { id: "bl", title: "Sol-Alt" },
  { id: "bc", title: "Orta-Alt" },
  { id: "br", title: "Sağ-Alt" },
];

const FONT_PREVIEW_CACHE_MAX = 40;
const fontPreviewCache = new Map<string, TextVectorResult>();

function makeFontCacheKey(resolved: string, m: TextMeta): string {
  return `${resolved}|${m.fontFamily}|${m.heightMm}|${m.bold ? 1 : 0}|${m.italic ? 1 : 0}|${m.letterSpacingMm}|${m.lineSpacing}|${m.align}|${m.weld ? 1 : 0}`;
}

function getCachedFontPreview(key: string): TextVectorResult | undefined {
  const hit = fontPreviewCache.get(key);
  if (hit) {
    fontPreviewCache.delete(key);
    fontPreviewCache.set(key, hit);
  }
  return hit;
}

function setCachedFontPreview(key: string, val: TextVectorResult): void {
  if (fontPreviewCache.size >= FONT_PREVIEW_CACHE_MAX) {
    const oldest = fontPreviewCache.keys().next().value;
    if (oldest !== undefined) fontPreviewCache.delete(oldest);
  }
  fontPreviewCache.set(key, val);
}

interface ShapePropertiesBarProps {
  orientation?: "horizontal" | "vertical";
}

interface MiniNumProps {
  label: string;
  value: number;
  min?: number;
  step?: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}

function MiniNum({ label, value, min, step: _step = 0.5, disabled, onChange }: MiniNumProps) {
  const unitSystem = useAppStore((s) => s.appSettings.unitSystem);
  const displayVal = mmToDisplay(value, unitSystem);
  const fmt = (n: number) =>
    Number.isFinite(n)
      ? unitSystem === "in"
        ? String(Math.round(n * 1000) / 1000)
        : String(Math.round(n * 100) / 100)
      : "0";
  const [draft, setDraft] = useState<string>(() => fmt(displayVal));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(fmt(displayVal));
    }
  }, [displayVal, unitSystem, focused]);

  const commit = () => {
    const evaluated = evaluateMathExpression(draft, unitSystem);
    if (evaluated !== null) {
      let mm = displayToMm(evaluated, unitSystem);
      if (min !== undefined && mm < min) mm = min;
      onChange(roundMm(mm));
      setDraft(fmt(mmToDisplay(mm, unitSystem)));
    } else {
      setDraft(fmt(displayVal));
    }
  };

  return (
    <label className="flex items-center gap-1 text-[10px] text-muted shrink-0" title={`${label} — matematik ifadesi destekler (ör. 120/2, 50+3.5, 2in)`}>
      <span className="font-medium whitespace-nowrap">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setDraft(fmt(displayVal));
            e.currentTarget.blur();
          }
        }}
        className="w-16 h-6 bg-bg border border-border rounded px-1.5 font-mono text-[11px] text-right text-text disabled:opacity-40 focus:outline-none focus:border-accent"
      />
    </label>
  );
}

interface MiniPercentProps {
  label?: string;
  disabled?: boolean;
  onApplyPercent: (pct: number) => void;
}

function MiniPercent({ label = "%", disabled, onApplyPercent }: MiniPercentProps) {
  const [draft, setDraft] = useState("100");

  const commit = () => {
    const evaluated = evaluateMathExpression(draft, "mm");
    const pct = evaluated !== null ? evaluated : Number(draft.replace(",", "."));
    if (Number.isFinite(pct) && pct >= 1 && pct <= 10000 && Math.abs(pct - 100) > 1e-4) {
      onApplyPercent(pct);
    }
    setDraft("100");
  };

  return (
    <label
      className="flex items-center gap-1 text-[10px] text-muted shrink-0"
      title="Yüzde ölçek (%) — Enter ile uygular (1–10000)"
    >
      <span className="font-medium whitespace-nowrap">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            setDraft("100");
            e.currentTarget.blur();
          }
        }}
        className="w-14 h-6 bg-bg border border-border rounded px-1.5 font-mono text-[11px] text-right text-text disabled:opacity-40 focus:outline-none focus:border-accent"
      />
    </label>
  );
}

export function ShapePropertiesBar({ orientation = "horizontal" }: ShapePropertiesBarProps) {
  const [aspectLocked, setAspectLocked] = useState(true);
  const [cornersLocked, setCornersLocked] = useState(false);
  const [systemFonts, setSystemFonts] = useState<string[]>(["Single-Line Laser (SHX)"]);
  const textReqRef = useRef(0);
  const previewOriginRef = useRef<{
    shapeId: string;
    paths: VectorShape["paths"];
    width: number;
    height: number;
    origWidth: number;
    origHeight: number;
    textMeta: TextMeta;
  } | null>(null);
  const sliderPreDragRef = useRef<{
    shapeId: string;
    snapshot: Partial<VectorShape>;
    lastPatch: Partial<VectorShape> | null;
  } | null>(null);
  const fontsLoadedRef = useRef(false);

  const isHoriz = orientation === "horizontal";

  const {
    shapes,
    layers,
    selectedShapeId,
    selectedShapeIds,
    activeTool,
    radiusToolMm,
    arcMode,
    arcFixedRadiusMm,
    polygonSides,
    polygonStar,
    refOrigin,
    setRefOrigin,
    setRadiusToolMm,
    setArcMode,
    setArcFixedRadiusMm,
    setPolygonSides,
    setPolygonStar,
    setActiveTool,
    setActiveLayerId,
    moveSelectedToLayer,
    selectShape,
    updateShape,
    updateShapeSilent,
    translateSelected,
    resizeSelectedToBounds,
    reverseShapePathDirection,
    openTextEditorForShape,
    pushToast,
  } = useAppStore();

  const selectedShape = shapes.find((sh) => sh.id === selectedShapeId) ?? null;
  const selectedTextShape: VectorShape | null =
    selectedShape && selectedShape.type === "vector" && selectedShape.textMeta
      ? selectedShape
      : null;

  useEffect(() => {
    if (!selectedTextShape || fontsLoadedRef.current) return;
    fontsLoadedRef.current = true;
    tauriApi
      .listSystemFonts()
      .then((list) => {
        if (list.length > 0) setSystemFonts(list);
      })
      .catch(() => {});
  }, [selectedTextShape?.id]);

  const previewFontOnCanvas = (shape: VectorShape, fontFamily: string) => {
    if (!shape.textMeta || shape.locked) return;
    if (!previewOriginRef.current || previewOriginRef.current.shapeId !== shape.id) {
      previewOriginRef.current = {
        shapeId: shape.id,
        paths: shape.paths,
        width: shape.width,
        height: shape.height,
        origWidth: shape.origWidth,
        origHeight: shape.origHeight,
        textMeta: { ...shape.textMeta },
      };
    }
    const baseMeta = previewOriginRef.current.textMeta;
    const previewMeta: TextMeta = { ...baseMeta, fontFamily };
    const resolved = resolveVariableText(
      previewMeta.text,
      previewMeta.serialStart ?? 1,
      previewMeta.serialPad ?? 3,
    );
    if (!resolved.trim()) return;

    const cacheKey = makeFontCacheKey(resolved, previewMeta);
    const cached = getCachedFontPreview(cacheKey);
    const reqId = ++textReqRef.current;

    if (cached) {
      const nextW = Math.max(0.5, roundMm(cached.widthMm));
      const nextH = Math.max(0.5, roundMm(cached.heightMm));
      updateShapeSilent(shape.id, {
        paths: cached.paths,
        width: nextW,
        height: nextH,
        origWidth: nextW,
        origHeight: nextH,
        textMeta: previewMeta,
      });
      return;
    }

    window.setTimeout(() => {
      if (reqId !== textReqRef.current) return;
      tauriApi
        .textToVectorPaths({
          text: resolved,
          fontFamily: previewMeta.fontFamily,
          heightMm: Math.max(1, previewMeta.heightMm),
          bold: previewMeta.bold,
          italic: previewMeta.italic,
          letterSpacingMm: previewMeta.letterSpacingMm,
          lineSpacing: previewMeta.lineSpacing,
          align: previewMeta.align,
          weld: previewMeta.weld,
          curvePath: previewMeta.curvePath ?? null,
        })
        .then((res) => {
          setCachedFontPreview(cacheKey, res);
          if (reqId !== textReqRef.current) return;
          const nextW = Math.max(0.5, roundMm(res.widthMm));
          const nextH = Math.max(0.5, roundMm(res.heightMm));
          updateShapeSilent(shape.id, {
            paths: res.paths,
            width: nextW,
            height: nextH,
            origWidth: nextW,
            origHeight: nextH,
            textMeta: previewMeta,
          });
        })
        .catch(() => {});
    }, 75);
  };

  const cancelFontPreview = (shape: VectorShape) => {
    textReqRef.current += 1;
    const orig = previewOriginRef.current;
    previewOriginRef.current = null;
    if (orig && orig.shapeId === shape.id) {
      updateShapeSilent(shape.id, {
        paths: orig.paths,
        width: orig.width,
        height: orig.height,
        origWidth: orig.origWidth,
        origHeight: orig.origHeight,
        textMeta: orig.textMeta,
      });
    }
  };

  const commitFontSelection = (shape: VectorShape, fontFamily: string) => {
    const orig = previewOriginRef.current;
    previewOriginRef.current = null;
    const baseMeta = orig && orig.shapeId === shape.id ? orig.textMeta : shape.textMeta;
    if (!baseMeta || shape.locked) return;
    // Önce orijinale sessizce çekmeden doğrudan önbellek varsa tek Undo adımıyla kaydet
    const nextMeta: TextMeta = { ...baseMeta, fontFamily };
    const resolved = resolveVariableText(
      nextMeta.text,
      nextMeta.serialStart ?? 1,
      nextMeta.serialPad ?? 3,
    );
    const cacheKey = makeFontCacheKey(resolved, nextMeta);
    const cached = getCachedFontPreview(cacheKey);
    if (cached) {
      const nextW = Math.max(0.5, roundMm(cached.widthMm));
      const nextH = Math.max(0.5, roundMm(cached.heightMm));
      updateShape(shape.id, {
        paths: cached.paths,
        width: nextW,
        height: nextH,
        origWidth: nextW,
        origHeight: nextH,
        textMeta: nextMeta,
      });
      return;
    }
    applyTextMetaPatch({ ...shape, textMeta: baseMeta }, { fontFamily });
  };

  const computePathOffsetPatch = (
    shape: VectorShape,
    patch: Partial<TextMeta>,
  ): Partial<VectorShape> => {
    const baseMeta = shape.textMeta!;
    const nextMeta: TextMeta = { ...baseMeta, ...patch };
    const curve = resolveAttachedCurveSubpath({ ...shape, textMeta: nextMeta }, shapes);
    const flat = resolveTextFlatPaths({ ...shape, textMeta: nextMeta });
    if (flat && flat.paths.length > 0 && curve) {
      const mapped = mapFlatTextToCurve(flat.paths, curve, {
        startOffsetMm: nextMeta.pathStartOffsetMm ?? 0,
        normalOffsetMm: nextMeta.pathNormalOffsetMm ?? 0,
        flipSide: Boolean(nextMeta.pathFlipSide),
        reverse: Boolean(nextMeta.pathReverse),
      });
      if (mapped) {
        return {
          x: roundMm(mapped.x),
          y: roundMm(mapped.y),
          width: roundMm(mapped.width),
          height: roundMm(mapped.height),
          origWidth: roundMm(mapped.width),
          origHeight: roundMm(mapped.height),
          rotation: 0,
          paths: mapped.paths,
          textMeta: {
            ...nextMeta,
            flatPaths: flat.paths,
            flatWidthMm: flat.widthMm,
            flatHeightMm: flat.heightMm,
            curvePath: curve,
          },
        };
      }
    }
    return { textMeta: nextMeta };
  };

  const applyPathOffsetLive = (shape: VectorShape, patch: Partial<TextMeta>) => {
    if (!shape.textMeta || shape.locked) return;
    updateShape(shape.id, computePathOffsetPatch(shape, patch));
  };

  const applyPathOffsetSilent = (shape: VectorShape, patch: Partial<TextMeta>) => {
    if (!shape.textMeta || shape.locked) return;
    if (!sliderPreDragRef.current || sliderPreDragRef.current.shapeId !== shape.id) {
      sliderPreDragRef.current = {
        shapeId: shape.id,
        snapshot: {
          x: shape.x,
          y: shape.y,
          width: shape.width,
          height: shape.height,
          origWidth: shape.origWidth,
          origHeight: shape.origHeight,
          rotation: shape.rotation,
          paths: shape.paths,
          textMeta: { ...shape.textMeta },
        },
        lastPatch: null,
      };
    }
    const nextPatch = computePathOffsetPatch(shape, patch);
    sliderPreDragRef.current.lastPatch = nextPatch;
    updateShapeSilent(shape.id, nextPatch);
  };

  const commitPathOffsetSlider = () => {
    const drag = sliderPreDragRef.current;
    sliderPreDragRef.current = null;
    if (drag?.lastPatch) {
      updateShapeSilent(drag.shapeId, drag.snapshot);
      updateShape(drag.shapeId, drag.lastPatch);
    }
  };

  const applyTextMetaPatch = (shape: VectorShape, patch: Partial<TextMeta>) => {
    if (!shape.textMeta || shape.locked) return;
    const nextMeta: TextMeta = { ...shape.textMeta, ...patch };
    updateShape(shape.id, { textMeta: nextMeta });

    const resolved = resolveVariableText(
      nextMeta.text,
      nextMeta.serialStart ?? 1,
      nextMeta.serialPad ?? 3,
    );
    if (!resolved.trim()) return;

    const reqId = ++textReqRef.current;
    window.setTimeout(() => {
      if (reqId !== textReqRef.current) return;
      tauriApi
        .textToVectorPaths({
          text: resolved,
          fontFamily: nextMeta.fontFamily,
          heightMm: Math.max(1, nextMeta.heightMm),
          bold: nextMeta.bold,
          italic: nextMeta.italic,
          letterSpacingMm: nextMeta.letterSpacingMm,
          lineSpacing: nextMeta.lineSpacing,
          align: nextMeta.align,
          weld: nextMeta.weld,
          curvePath: null,
        })
        .then((res) => {
          if (reqId !== textReqRef.current) return;
          const enrichedMeta: TextMeta = {
            ...nextMeta,
            flatPaths: res.paths,
            flatWidthMm: res.widthMm,
            flatHeightMm: res.heightMm,
          };
          const curve = resolveAttachedCurveSubpath({ ...shape, textMeta: enrichedMeta }, shapes);
          if (curve) {
            const mapped = mapFlatTextToCurve(res.paths, curve, {
              startOffsetMm: enrichedMeta.pathStartOffsetMm ?? 0,
              normalOffsetMm: enrichedMeta.pathNormalOffsetMm ?? 0,
              flipSide: Boolean(enrichedMeta.pathFlipSide),
              reverse: Boolean(enrichedMeta.pathReverse),
            });
            if (mapped) {
              updateShape(shape.id, {
                x: roundMm(mapped.x),
                y: roundMm(mapped.y),
                width: roundMm(mapped.width),
                height: roundMm(mapped.height),
                origWidth: roundMm(mapped.width),
                origHeight: roundMm(mapped.height),
                rotation: 0,
                paths: mapped.paths,
                textMeta: { ...enrichedMeta, curvePath: curve },
              });
              return;
            }
          }
          const nextW = Math.max(0.5, roundMm(res.widthMm));
          const nextH = Math.max(0.5, roundMm(res.heightMm));
          updateShape(shape.id, {
            paths: res.paths,
            width: nextW,
            height: nextH,
            origWidth: nextW,
            origHeight: nextH,
            textMeta: enrichedMeta,
          });
        })
        .catch((err) => {
          if (reqId === textReqRef.current) {
            pushToast("error", `Metin güncelleme hatası: ${errorToText(err)}`);
          }
        });
    }, 120);
  };
  const multiSelected =
    selectedShapeIds.length > 1
      ? shapes.filter((sh) => selectedShapeIds.includes(sh.id))
      : [];
  const multiBounds = multiSelected.length > 1 ? getSelectionBounds(multiSelected) : null;

  const containerCls = `flex items-center gap-2 select-none bg-panel-alt text-xs ${
    isHoriz ? "min-h-[var(--lc-bar-h)] py-0.5 px-2.5 flex-row min-w-max" : "p-2 flex-col items-stretch w-44"
  }`;

  const locked = Boolean(selectedShape?.locked);

  const renderLayerSelect = (targetShapes: CanvasShape[], isDisabled: boolean) => {
    const uniqueIds = Array.from(new Set(targetShapes.map((sh) => sh.layerId)));
    const commonLayerId = uniqueIds.length === 1 ? uniqueIds[0] : "";
    const commonLayer = layers.find((l) => l.id === commonLayerId) ?? null;
    return (
      <label
        className="flex items-center gap-1 h-6 px-1.5 rounded border border-border bg-panel text-[10px] shrink-0"
        title="Seçili nesnenin katmanını değiştir"
      >
        <span
          className="w-2.5 h-2.5 rounded-sm border border-black/25 shrink-0"
          style={{ backgroundColor: commonLayer?.swatchColor ?? "transparent" }}
        />
        <select
          value={commonLayerId}
          disabled={isDisabled}
          onChange={(e) => {
            const nextId = e.target.value;
            if (!nextId) return;
            const ly = layers.find((l) => l.id === nextId);
            moveSelectedToLayer(nextId);
            setActiveLayerId(nextId);
            if (ly) {
              pushToast(
                "info",
                `${targetShapes.length > 1 ? `${targetShapes.length} nesne` : "Seçili nesne"} "${ly.name}" katmanına taşındı.`,
              );
            }
          }}
          className="h-5 bg-transparent text-[10px] font-medium text-text focus:outline-none disabled:opacity-40 max-w-[130px] cursor-pointer"
        >
          {!commonLayerId && <option value="">Karışık Katman</option>}
          {layers.map((ly) => (
            <option key={ly.id} value={ly.id}>
              {ly.name}{ly.isToolLayer ? " (Kılavuz)" : ""}
            </option>
          ))}
        </select>
      </label>
    );
  };

  // Çoklu seçim
  if (multiBounds && selectedShapeIds.length > 1) {
    const unlockedMulti = multiSelected.filter((sh) => !sh.locked);
    const allLocked = unlockedMulti.length === 0;
    const activeBounds = getSelectionBounds(unlockedMulti) ?? multiBounds;
    const fracX = refOrigin.endsWith("l") ? 0 : refOrigin.endsWith("r") ? 1 : 0.5;
    const fracY = refOrigin.startsWith("b") ? 0 : refOrigin.startsWith("t") ? 1 : 0.5;
    const w = roundMm(activeBounds.maxX - activeBounds.minX);
    const h = roundMm(activeBounds.maxY - activeBounds.minY);
    const anchorX = roundMm(activeBounds.minX + fracX * w);
    const anchorY = roundMm(activeBounds.minY + fracY * h);

    const applyMultiResize = (nextW: number, nextH: number) => {
      if (allLocked) return;
      const safeW = Math.max(0.2, nextW);
      const safeH = Math.max(0.2, nextH);
      const newMinX = anchorX - fracX * safeW;
      const newMinY = anchorY - fracY * safeH;
      resizeSelectedToBounds(activeBounds, {
        minX: newMinX,
        maxX: newMinX + safeW,
        minY: newMinY,
        maxY: newMinY + safeH,
      });
    };

    return (
      <div className={containerCls}>
        <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold flex items-center gap-1 shrink-0">
          Seçim ({selectedShapeIds.length}) {allLocked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
        </span>
        {renderLayerSelect(multiSelected, allLocked)}
        <div
          className="grid grid-cols-3 gap-[2px] p-0.5 rounded bg-bg border border-border shrink-0"
          title="9-Noktalı Referans (X/Y konumu ve boyutlandırma çapası)"
        >
          {REF_GRID.map((dot) => (
            <button
              key={dot.id}
              type="button"
              onClick={() => setRefOrigin(dot.id)}
              title={dot.title}
              className={`w-2 h-2 rounded-[1px] ${
                refOrigin === dot.id ? "bg-accent" : "bg-surface hover:bg-muted/60"
              }`}
            />
          ))}
        </div>
        <MiniNum
          label="X"
          value={anchorX}
          disabled={allLocked}
          onChange={(v) => translateSelected(v - anchorX, 0)}
        />
        <MiniNum
          label="Y"
          value={anchorY}
          disabled={allLocked}
          onChange={(v) => translateSelected(0, v - anchorY)}
        />
        <div className={isHoriz ? "w-px h-5 bg-border shrink-0" : "h-px w-full bg-border"} />
        <MiniNum
          label="G"
          min={0.2}
          value={w}
          disabled={allLocked}
          onChange={(v) => {
            const safeW = Math.max(0.2, v);
            const nextH = aspectLocked && w > 1e-4 ? (h * safeW) / w : h;
            applyMultiResize(safeW, nextH);
          }}
        />
        <button
          type="button"
          onClick={() => setAspectLocked((v) => !v)}
          title={aspectLocked ? "En-boy oranı kilitli" : "En-boy oranı serbest"}
          className={`h-6 w-6 rounded border flex items-center justify-center shrink-0 ${
            aspectLocked ? "border-accent text-accent bg-accent/15" : "border-border text-muted"
          }`}
        >
          {aspectLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
        </button>
        <MiniNum
          label="Yü"
          min={0.2}
          value={h}
          disabled={allLocked}
          onChange={(v) => {
            const safeH = Math.max(0.2, v);
            const nextW = aspectLocked && h > 1e-4 ? (w * safeH) / h : w;
            applyMultiResize(nextW, safeH);
          }}
        />
        <MiniPercent
          label="%"
          disabled={allLocked}
          onApplyPercent={(pct) => applyMultiResize((w * pct) / 100, (h * pct) / 100)}
        />
        {multiSelected.length === 2 && (() => {
          const pairText = multiSelected.find(
            (sh): sh is VectorShape => sh.type === "vector" && Boolean(sh.textMeta) && !sh.locked,
          );
          const pairTarget = pairText
            ? multiSelected.find(
                (sh) => sh.id !== pairText.id && sh.type !== "image" && !(sh.type === "vector" && sh.textMeta),
              )
            : null;
          if (!pairText || !pairTarget) return null;
          return (
            <>
              <div className={isHoriz ? "w-px h-5 bg-border shrink-0" : "h-px w-full bg-border"} />
              <button
                type="button"
                onClick={() => {
                  const patch = attachTextShapeToTarget(pairText, pairTarget);
                  if (patch) {
                    updateShape(pairText.id, patch);
                    selectShape(pairText.id, false);
                    pushToast("success", "Metin seçili yola oturtuldu.");
                  } else {
                    pushToast("warning", "Metin seçili yola oturtulamadı.");
                  }
                }}
                title="Seçili canlı metni seçili şeklin yolu boyunca eğ (Text to Path)"
                className="h-6 px-2 rounded border border-emerald-500 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 text-[10px] font-semibold flex items-center gap-1 shrink-0"
              >
                <Type className="w-3 h-3" />
                <span>Yola Oturt (Text to Path)</span>
              </button>
            </>
          );
        })()}
      </div>
    );
  }

  // Seçim yokken aktif araç parametreleri
  if (!selectedShape) {
    if (activeTool === "radius") {
      return (
        <div className={containerCls}>
          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-semibold flex items-center gap-1 shrink-0">
            <CornerUpRight className="w-3 h-3" /> Köşe Radius
          </span>
          <MiniNum
            label="Yarıçap (mm)"
            min={0.2}
            step={0.5}
            value={roundMm(radiusToolMm)}
            onChange={(v) => setRadiusToolMm(Math.max(0.2, v))}
          />
          <span className="text-[10px] text-muted whitespace-nowrap">
            Yuvarlatmak için dikdörtgen veya vektör köşesine tıklayın.
          </span>
        </div>
      );
    }

    if (activeTool === "start_point") {
      return (
        <div className={containerCls}>
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px] font-semibold flex items-center gap-1 shrink-0">
            <Navigation className="w-3 h-3" /> Başlangıç Noktası
          </span>
          <span className="text-[10px] text-muted whitespace-nowrap">
            Önce bir şekle tıklayın, ardından düğüm veya kenar ortası seçin (Shift+Tık: yön çevir).
          </span>
        </div>
      );
    }

    if (activeTool === "arc") {
      return (
        <div className={containerCls}>
          <span className="px-1.5 py-0.5 rounded bg-accent/20 text-accent text-[10px] font-semibold shrink-0">
            Yay (Arc)
          </span>
          <button
            type="button"
            onClick={() => setArcMode("3pt")}
            className={`h-6 px-2 rounded border text-[10px] ${
              arcMode === "3pt"
                ? "border-accent bg-accent/20 text-accent"
                : "border-border bg-panel text-muted hover:text-text"
            }`}
          >
            3 Nokta
          </button>
          <button
            type="button"
            onClick={() => setArcMode("center")}
            className={`h-6 px-2 rounded border text-[10px] ${
              arcMode === "center"
                ? "border-accent bg-accent/20 text-accent"
                : "border-border bg-panel text-muted hover:text-text"
            }`}
          >
            Merkez
          </button>
          {arcMode === "center" && (
            <MiniNum
              label="Sabit R"
              min={0}
              step={0.5}
              value={arcFixedRadiusMm ?? 0}
              onChange={(v) => setArcFixedRadiusMm(v > 0.2 ? v : null)}
            />
          )}
          <span className="text-[10px] text-muted whitespace-nowrap">
            {arcMode === "3pt"
              ? "1. Başlangıç → 2. Bitiş → 3. Yay noktası"
              : "1. Merkez → 2. Başlangıç → 3. Bitiş"}
          </span>
        </div>
      );
    }

    if (activeTool === "polygon") {
      return (
        <div className={containerCls}>
          <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold shrink-0">
            Çokgen / Yıldız
          </span>
          <MiniNum
            label="Kenar"
            min={3}
            step={1}
            value={polygonSides}
            onChange={(v) => setPolygonSides(v)}
          />
          <label className="flex items-center gap-1 text-[10px] text-text cursor-pointer">
            <input
              type="checkbox"
              checked={polygonStar}
              onChange={(e) => setPolygonStar(e.target.checked)}
              className="accent-[var(--lc-accent)]"
            />
            <span>Yıldız</span>
          </label>
        </div>
      );
    }

    return (
      <div className={containerCls}>
        <span className="text-[11px] text-muted whitespace-nowrap">
          Boyut, konum, çap ve köşe yarıçapı düzenlemek için tuvalden bir şekil seçin.
        </span>
      </div>
    );
  }

  // Tekli DİKDÖRTGEN
  if (selectedShape.type === "rect") {
    const radii = resolveRectRadii(
      selectedShape.width,
      selectedShape.height,
      selectedShape.cornerRadius,
      selectedShape.cornerRadii,
    );
    const setCorner = (idx: 0 | 1 | 2 | 3, val: number) => {
      const v = Math.max(0, val);
      const next: [number, number, number, number] = cornersLocked
        ? [v, v, v, v]
        : [radii[0], radii[1], radii[2], radii[3]];
      if (!cornersLocked) next[idx] = v;
      updateShape(selectedShape.id, {
        cornerRadius: 0,
        cornerRadii: [
          Math.round(next[0] * 100) / 100,
          Math.round(next[1] * 100) / 100,
          Math.round(next[2] * 100) / 100,
          Math.round(next[3] * 100) / 100,
        ],
      });
    };

    return (
      <div className={containerCls}>
        <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold flex items-center gap-1 shrink-0">
          Dikdörtgen {locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
        </span>
        {renderLayerSelect([selectedShape], locked)}
        <MiniNum label="X" value={roundMm(selectedShape.x)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { x: v })} />
        <MiniNum label="Y" value={roundMm(selectedShape.y)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { y: v })} />
        <MiniNum
          label="G"
          min={0.5}
          value={roundMm(selectedShape.width)}
          disabled={locked}
          onChange={(v) => {
            const w = Math.max(0.5, v);
            if (aspectLocked && selectedShape.width > 1e-4) {
              updateShape(selectedShape.id, {
                width: w,
                height: roundMm(Math.max(0.5, (selectedShape.height * w) / selectedShape.width)),
              });
            } else {
              updateShape(selectedShape.id, { width: w });
            }
          }}
        />
        <button
          type="button"
          onClick={() => setAspectLocked((v) => !v)}
          title={aspectLocked ? "En-boy oranı kilitli" : "En-boy oranı serbest"}
          className={`h-6 w-6 rounded border flex items-center justify-center shrink-0 ${
            aspectLocked ? "border-accent text-accent bg-accent/15" : "border-border text-muted"
          }`}
        >
          {aspectLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
        </button>
        <MiniNum
          label="Yü"
          min={0.5}
          value={roundMm(selectedShape.height)}
          disabled={locked}
          onChange={(v) => {
            const h = Math.max(0.5, v);
            if (aspectLocked && selectedShape.height > 1e-4) {
              updateShape(selectedShape.id, {
                width: roundMm(Math.max(0.5, (selectedShape.width * h) / selectedShape.height)),
                height: h,
              });
            } else {
              updateShape(selectedShape.id, { height: h });
            }
          }}
        />
        <MiniNum label="Açı°" value={roundMm(selectedShape.rotation)} disabled={locked} step={1} onChange={(v) => updateShape(selectedShape.id, { rotation: v })} />

        <div className={isHoriz ? "w-px h-5 bg-border shrink-0" : "h-px w-full bg-border"} />

        <span className="text-[10px] text-muted shrink-0">R:</span>
        <MiniNum label="SÜ" min={0} value={roundMm(radii[0])} disabled={locked} onChange={(v) => setCorner(0, v)} />
        <MiniNum label="SaÜ" min={0} value={roundMm(radii[1])} disabled={locked} onChange={(v) => setCorner(1, v)} />
        <MiniNum label="SaA" min={0} value={roundMm(radii[2])} disabled={locked} onChange={(v) => setCorner(2, v)} />
        <MiniNum label="SA" min={0} value={roundMm(radii[3])} disabled={locked} onChange={(v) => setCorner(3, v)} />
        <button
          type="button"
          onClick={() => setCornersLocked((v) => !v)}
          title={cornersLocked ? "4 köşe yarıçapı eşitleniyor" : "Köşe yarıçapları bağımsız"}
          className={`h-6 px-1.5 rounded border text-[10px] flex items-center gap-1 shrink-0 ${
            cornersLocked ? "border-accent text-accent bg-accent/15" : "border-border text-muted"
          }`}
        >
          {cornersLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
        </button>

        {activeTool === "radius" && (
          <MiniNum label="Araç R" min={0.2} value={roundMm(radiusToolMm)} onChange={(v) => setRadiusToolMm(v)} />
        )}
        <button
          type="button"
          onClick={() => setActiveTool("start_point")}
          title="Başlangıç Noktası Aracı (O)"
          className={`h-6 px-1.5 rounded border text-[10px] flex items-center gap-1 shrink-0 ${
            activeTool === "start_point"
              ? "border-emerald-500 text-emerald-400 bg-emerald-500/20"
              : "border-border bg-panel text-text hover:border-emerald-500"
          }`}
        >
          <Navigation className="w-3 h-3" />
          <span>Başlangıç</span>
        </button>
        <MiniNum
          label="Güç%"
          min={1}
          step={5}
          value={roundMm(selectedShape.powerScale ?? 100)}
          disabled={locked}
          onChange={(v) => updateShape(selectedShape.id, { powerScale: Math.max(1, Math.min(100, v)) })}
        />
      </div>
    );
  }

  // Tekli DAİRE / ELİPS
  if (selectedShape.type === "circle") {
    const cx = selectedShape.x + selectedShape.width / 2;
    const cy = selectedShape.y + selectedShape.height / 2;
    return (
      <div className={containerCls}>
        <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold flex items-center gap-1 shrink-0">
          {Math.abs(selectedShape.width - selectedShape.height) < 0.05 ? "Daire" : "Elips"}{" "}
          {locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
        </span>
        {renderLayerSelect([selectedShape], locked)}
        <MiniNum
          label="Merkez X"
          value={roundMm(cx)}
          disabled={locked}
          onChange={(v) => updateShape(selectedShape.id, { x: roundMm(v - selectedShape.width / 2) })}
        />
        <MiniNum
          label="Merkez Y"
          value={roundMm(cy)}
          disabled={locked}
          onChange={(v) => updateShape(selectedShape.id, { y: roundMm(v - selectedShape.height / 2) })}
        />
        <MiniNum
          label="ØX"
          min={0.5}
          value={roundMm(selectedShape.width)}
          disabled={locked}
          onChange={(v) => {
            const d = Math.max(0.5, v);
            if (aspectLocked) {
              updateShape(selectedShape.id, {
                x: roundMm(cx - d / 2),
                y: roundMm(cy - d / 2),
                width: d,
                height: d,
              });
            } else {
              updateShape(selectedShape.id, { x: roundMm(cx - d / 2), width: d });
            }
          }}
        />
        <button
          type="button"
          onClick={() => setAspectLocked((v) => !v)}
          title={aspectLocked ? "Daire kilidi açık (ØX=ØY)" : "Serbest elips"}
          className={`h-6 w-6 rounded border flex items-center justify-center shrink-0 ${
            aspectLocked ? "border-accent text-accent bg-accent/15" : "border-border text-muted"
          }`}
        >
          {aspectLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
        </button>
        <MiniNum
          label="ØY"
          min={0.5}
          value={roundMm(selectedShape.height)}
          disabled={locked}
          onChange={(v) => {
            const d = Math.max(0.5, v);
            if (aspectLocked) {
              updateShape(selectedShape.id, {
                x: roundMm(cx - d / 2),
                y: roundMm(cy - d / 2),
                width: d,
                height: d,
              });
            } else {
              updateShape(selectedShape.id, { y: roundMm(cy - d / 2), height: d });
            }
          }}
        />
        <MiniNum
          label="R"
          min={0.25}
          value={roundMm(selectedShape.width / 2)}
          disabled={locked}
          onChange={(v) => {
            const d = Math.max(0.5, v * 2);
            updateShape(selectedShape.id, {
              x: roundMm(cx - d / 2),
              y: roundMm(cy - d / 2),
              width: d,
              height: d,
            });
          }}
        />
        <MiniNum label="Açı°" value={roundMm(selectedShape.rotation)} disabled={locked} step={1} onChange={(v) => updateShape(selectedShape.id, { rotation: v })} />
        <button
          type="button"
          onClick={() => setActiveTool("start_point")}
          title="Başlangıç Noktası Aracı (O)"
          className="h-6 px-1.5 rounded border border-border bg-panel text-text hover:border-emerald-500 text-[10px] flex items-center gap-1 shrink-0"
        >
          <Navigation className="w-3 h-3 text-emerald-500" />
          <span>Başlangıç</span>
        </button>
        <MiniNum
          label="Güç%"
          min={1}
          step={5}
          value={roundMm(selectedShape.powerScale ?? 100)}
          disabled={locked}
          onChange={(v) => updateShape(selectedShape.id, { powerScale: Math.max(1, Math.min(100, v)) })}
        />
      </div>
    );
  }

  // Tekli ÇİZGİ
  if (selectedShape.type === "line") {
    const dx = selectedShape.x2 - selectedShape.x1;
    const dy = selectedShape.y2 - selectedShape.y1;
    const len = Math.hypot(dx, dy);
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    return (
      <div className={containerCls}>
        <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold flex items-center gap-1 shrink-0">
          Çizgi {locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
        </span>
        {renderLayerSelect([selectedShape], locked)}
        <MiniNum label="X1" value={roundMm(selectedShape.x1)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { x1: v })} />
        <MiniNum label="Y1" value={roundMm(selectedShape.y1)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { y1: v })} />
        <MiniNum label="X2" value={roundMm(selectedShape.x2)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { x2: v })} />
        <MiniNum label="Y2" value={roundMm(selectedShape.y2)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { y2: v })} />
        <MiniNum
          label="Uzunluk"
          min={0.5}
          value={roundMm(len)}
          disabled={locked}
          onChange={(v) => {
            const nextLen = Math.max(0.5, v);
            const rad = (angleDeg * Math.PI) / 180;
            updateShape(selectedShape.id, {
              x2: roundMm(selectedShape.x1 + nextLen * Math.cos(rad)),
              y2: roundMm(selectedShape.y1 + nextLen * Math.sin(rad)),
            });
          }}
        />
        <MiniNum
          label="Açı°"
          step={1}
          value={roundMm(angleDeg)}
          disabled={locked}
          onChange={(v) => {
            const rad = (v * Math.PI) / 180;
            const rLen = Math.max(0.5, len);
            updateShape(selectedShape.id, {
              x2: roundMm(selectedShape.x1 + rLen * Math.cos(rad)),
              y2: roundMm(selectedShape.y1 + rLen * Math.sin(rad)),
            });
          }}
        />
        <button
          type="button"
          disabled={locked}
          onClick={() => reverseShapePathDirection(selectedShape.id)}
          className="h-6 px-1.5 rounded border border-border bg-panel hover:border-accent text-[10px] flex items-center gap-1 shrink-0 disabled:opacity-40"
        >
          <ArrowLeftRight className="w-3 h-3" />
          <span>Yön Çevir</span>
        </button>
        <MiniNum
          label="Güç%"
          min={1}
          step={5}
          value={roundMm(selectedShape.powerScale ?? 100)}
          disabled={locked}
          onChange={(v) => updateShape(selectedShape.id, { powerScale: Math.max(1, Math.min(100, v)) })}
        />
      </div>
    );
  }

  // Tekli CANLI METİN ŞEKLİ -> LightBurn tarzı Metin Özellik Araç Çubuğu
  if (selectedTextShape && selectedTextShape.textMeta) {
    const m = selectedTextShape.textMeta;
    const isSingleLine = m.fontFamily === "Single-Line Laser (SHX)";
    return (
      <div className={containerCls}>
        <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-400 text-[10px] font-semibold flex items-center gap-1 shrink-0">
          <Type className="w-3 h-3" /> Metin {locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
        </span>
        {renderLayerSelect([selectedTextShape], locked)}

        <input
          type="text"
          disabled={locked}
          value={m.text.replace(/\n/g, " ↵ ")}
          onChange={(e) =>
            applyTextMetaPatch(selectedTextShape, {
              text: e.target.value.replace(/ ↵ /g, "\n"),
            })
          }
          title="Metin içeriği (çok satırlı düzenleme için sağdaki butonu kullanın)"
          className="w-36 h-6 bg-bg border border-border rounded px-1.5 text-[11px] text-text focus:outline-none focus:border-accent disabled:opacity-40"
        />

        <button
          type="button"
          disabled={locked}
          onClick={() => openTextEditorForShape(selectedTextShape.id)}
          title="Çok satırlı / değişken metin penceresini aç"
          className="h-6 px-1.5 rounded border border-border bg-panel hover:border-accent text-[10px] text-text shrink-0 disabled:opacity-40"
        >
          Düzenle
        </button>

        <FontPicker
          compact
          disabled={locked}
          fonts={systemFonts}
          value={m.fontFamily}
          sampleText={m.text}
          onPreviewFont={(f) => previewFontOnCanvas(selectedTextShape, f)}
          onSelectFont={(f) => commitFontSelection(selectedTextShape, f)}
          onCancelPreview={() => cancelFontPreview(selectedTextShape)}
        />

        <MiniNum
          label="Yü"
          min={2}
          step={1}
          value={roundMm(m.heightMm)}
          disabled={locked}
          onChange={(v) => applyTextMetaPatch(selectedTextShape, { heightMm: Math.max(2, v) })}
        />

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={locked || isSingleLine}
            onClick={() => applyTextMetaPatch(selectedTextShape, { bold: !m.bold })}
            title="Kalın (Bold)"
            className={`h-6 w-6 rounded border flex items-center justify-center disabled:opacity-35 ${
              m.bold
                ? "border-accent bg-accent/20 text-accent"
                : "border-border bg-panel text-muted hover:text-text"
            }`}
          >
            <Bold className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={locked || isSingleLine}
            onClick={() => applyTextMetaPatch(selectedTextShape, { italic: !m.italic })}
            title="İtalik (Italic)"
            className={`h-6 w-6 rounded border flex items-center justify-center disabled:opacity-35 ${
              m.italic
                ? "border-accent bg-accent/20 text-accent"
                : "border-border bg-panel text-muted hover:text-text"
            }`}
          >
            <Italic className="w-3 h-3" />
          </button>
        </div>

        <MiniNum
          label="Harf"
          min={-2}
          step={0.2}
          value={roundMm(m.letterSpacingMm)}
          disabled={locked}
          onChange={(v) => applyTextMetaPatch(selectedTextShape, { letterSpacingMm: v })}
        />
        <MiniNum
          label="Satır"
          min={0.8}
          step={0.05}
          value={roundMm(m.lineSpacing)}
          disabled={locked}
          onChange={(v) => applyTextMetaPatch(selectedTextShape, { lineSpacing: Math.max(0.8, v) })}
        />

        <div className="flex items-center gap-0.5 shrink-0">
          {(
            [
              { id: "left", icon: <AlignLeft className="w-3 h-3" />, title: "Sola hizala" },
              { id: "center", icon: <AlignCenter className="w-3 h-3" />, title: "Ortala" },
              { id: "right", icon: <AlignRight className="w-3 h-3" />, title: "Sağa hizala" },
            ] as const
          ).map((a) => (
            <button
              key={a.id}
              type="button"
              disabled={locked}
              onClick={() => applyTextMetaPatch(selectedTextShape, { align: a.id })}
              title={a.title}
              className={`h-6 w-6 rounded border flex items-center justify-center disabled:opacity-40 ${
                m.align === a.id
                  ? "border-accent bg-accent/20 text-accent"
                  : "border-border bg-panel text-muted hover:text-text"
              }`}
            >
              {a.icon}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={locked || isSingleLine}
          onClick={() => applyTextMetaPatch(selectedTextShape, { weld: !m.weld })}
          title="Üst üste binen harfleri kaynakla (Weld)"
          className={`h-6 px-1.5 rounded border text-[10px] shrink-0 disabled:opacity-35 ${
            m.weld
              ? "border-accent bg-accent/20 text-accent font-medium"
              : "border-border bg-panel text-muted hover:text-text"
          }`}
        >
          Weld
        </button>

        <div className="w-px h-4 bg-border shrink-0" />
        <MiniNum label="X" value={roundMm(selectedTextShape.x)} disabled={locked} onChange={(v) => updateShape(selectedTextShape.id, { x: v })} />
        <MiniNum label="Y" value={roundMm(selectedTextShape.y)} disabled={locked} onChange={(v) => updateShape(selectedTextShape.id, { y: v })} />
        <MiniNum label="Açı°" value={roundMm(selectedTextShape.rotation)} disabled={locked} step={1} onChange={(v) => updateShape(selectedTextShape.id, { rotation: v })} />

        {!(m.attachedPathShapeId || m.curvePath) && (() => {
          const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
          const candidates = shapes.filter(
            (sh) =>
              sh.id !== selectedTextShape.id &&
              sh.type !== "image" &&
              !(sh.type === "vector" && sh.textMeta) &&
              visibleLayers.has(sh.layerId),
          );
          if (candidates.length === 0) return null;
          return (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                const center: [number, number] = [
                  selectedTextShape.x + selectedTextShape.width * 0.5,
                  selectedTextShape.y + selectedTextShape.height * 0.5,
                ];
                const nearest =
                  candidates.length === 1
                    ? candidates[0]
                    : findNearestPathTarget(center, candidates, layers, selectedTextShape.id, Infinity)?.shape ??
                      candidates[0];
                const patch = attachTextShapeToTarget(selectedTextShape, nearest);
                if (patch) {
                  updateShape(selectedTextShape.id, patch);
                  selectShape(selectedTextShape.id, false);
                  pushToast(
                    "success",
                    candidates.length === 1
                      ? "Metin yola oturtuldu. Konum için ⊕ tutamacını sürükleyebilirsiniz."
                      : "Metin en yakın yola oturtuldu. Farklı şekil için metin + şekli birlikte seçin veya ⊕ tutamacını sürükleyin.",
                  );
                } else {
                  pushToast("warning", "Metin yola oturtulamadı.");
                }
              }}
              title="Metni tuvaldeki en yakın şeklin yoluna oturt (veya ⊕ tutamacını sürükleyin)"
              className="h-6 px-1.5 rounded border border-emerald-500/70 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 text-[10px] font-medium shrink-0 disabled:opacity-40"
            >
              Yola Oturt
            </button>
          );
        })()}

        {(m.attachedPathShapeId || m.curvePath) && (() => {
          const targetShape = m.attachedPathShapeId
            ? shapes.find((sh) => sh.id === m.attachedPathShapeId) ?? null
            : null;
          const isGuide = targetShape?.layerId === "layer-tool-1";
          const curOffset = roundMm(m.pathNormalOffsetMm ?? 0);
          return (
            <>
              <div className="w-px h-4 bg-border shrink-0" />
              <MiniNum
                label="Mesafe"
                value={curOffset}
                disabled={locked}
                step={0.5}
                onChange={(v) => applyPathOffsetLive(selectedTextShape, { pathNormalOffsetMm: v })}
              />
              <input
                type="range"
                min={-30}
                max={40}
                step={0.5}
                disabled={locked}
                value={Math.max(-30, Math.min(40, curOffset))}
                onChange={(e) => {
                  const val = Math.round(Number(e.target.value) * 10) / 10;
                  applyPathOffsetSilent(selectedTextShape, { pathNormalOffsetMm: Math.abs(val) < 0.25 ? 0 : val });
                }}
                onPointerUp={commitPathOffsetSlider}
                onKeyUp={commitPathOffsetSlider}
                title="Yoldan dik mesafe kaydırıcısı (-30 .. +40 mm)"
                className="w-20 h-4 accent-emerald-500 cursor-pointer shrink-0 disabled:opacity-40"
              />
              {Math.abs(curOffset) > 0.01 && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => applyPathOffsetLive(selectedTextShape, { pathNormalOffsetMm: 0 })}
                  title="Dik mesafeyi 0 mm'ye sıfırla"
                  className="h-6 px-1 rounded border border-border bg-panel hover:border-emerald-500 text-[10px] font-mono text-muted hover:text-text shrink-0 disabled:opacity-40"
                >
                  0
                </button>
              )}
              <MiniNum
                label="Konum"
                value={roundMm(m.pathStartOffsetMm ?? 0)}
                disabled={locked}
                step={1}
                onChange={(v) => applyPathOffsetLive(selectedTextShape, { pathStartOffsetMm: v })}
              />
              <button
                type="button"
                disabled={locked}
                onClick={() => applyPathOffsetLive(selectedTextShape, { pathFlipSide: !m.pathFlipSide })}
                title="Metni yolun iç / dış tarafına al"
                className={`h-6 px-1.5 rounded border text-[10px] shrink-0 disabled:opacity-40 ${
                  m.pathFlipSide
                    ? "border-emerald-500 bg-emerald-500/20 text-emerald-700 font-medium"
                    : "border-border bg-panel text-muted hover:text-text"
                }`}
              >
                {m.pathFlipSide ? "İç" : "Dış"}
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() => applyPathOffsetLive(selectedTextShape, { pathReverse: !m.pathReverse })}
                title="Metin yönünü ters çevir (alt yarım düz okuma)"
                className={`h-6 px-1.5 rounded border text-[10px] shrink-0 disabled:opacity-40 ${
                  m.pathReverse
                    ? "border-accent bg-accent/20 text-accent font-medium"
                    : "border-border bg-panel text-muted hover:text-text"
                }`}
              >
                Ters
              </button>
              {targetShape && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    updateShape(targetShape.id, {
                      layerId: isGuide ? "layer-cut" : "layer-tool-1",
                    });
                    pushToast(
                      "info",
                      isGuide ? "Bağlı yol tekrar kesim katmanına (C01) alındı." : "Bağlı yol kılavuz katmanına (T1 — kesilmez) alındı.",
                    );
                  }}
                  title="Bağlı yolun kesilmeyecek kılavuz (T1) veya kesim (C01) olmasını değiştir"
                  className={`h-6 px-1.5 rounded border text-[10px] shrink-0 disabled:opacity-40 ${
                    isGuide
                      ? "border-amber-500 bg-amber-500/20 text-amber-700 font-medium"
                      : "border-border bg-panel text-muted hover:text-text"
                  }`}
                >
                  Kılavuz
                </button>
              )}
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  const flat = m.flatPaths;
                  const nextW = Math.max(0.5, roundMm(m.flatWidthMm ?? selectedTextShape.width));
                  const nextH = Math.max(0.5, roundMm(m.flatHeightMm ?? selectedTextShape.height));
                  updateShape(selectedTextShape.id, {
                    ...(flat && flat.length > 0 ? { paths: flat, width: nextW, height: nextH, origWidth: nextW, origHeight: nextH } : {}),
                    textMeta: {
                      ...m,
                      attachedPathShapeId: null,
                      curvePath: null,
                      pathStartOffsetMm: 0,
                      pathNormalOffsetMm: 0,
                      pathFlipSide: false,
                      pathReverse: false,
                    },
                  });
                  pushToast("info", "Metin yoldan ayrıldı (düz metin).");
                }}
                title="Metni yoldan ayır ve düz metne döndür"
                className="h-6 px-1.5 rounded border border-border bg-panel hover:border-rose-500 text-[10px] text-rose-600 shrink-0 disabled:opacity-40"
              >
                Ayır
              </button>
            </>
          );
        })()}

        <button
          type="button"
          disabled={locked}
          onClick={() => updateShape(selectedTextShape.id, { textMeta: undefined })}
          title="Metni ham vektör yoluna çevir (sonrasında düğüm düzenlenebilir)"
          className="h-6 px-1.5 rounded border border-border bg-panel hover:border-amber-500 text-[10px] text-amber-400 flex items-center gap-1 shrink-0 disabled:opacity-40"
        >
          <Unlink className="w-3 h-3" />
          <span>Yola Çevir</span>
        </button>
      </div>
    );
  }

  // Tekli VEKTÖR veya GÖRSEL
  const isImg = selectedShape.type === "image";
  const nodeCount =
    selectedShape.type === "vector"
      ? selectedShape.paths.reduce((acc, p) => acc + p.points.length, 0)
      : 0;

  return (
    <div className={containerCls}>
      <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold flex items-center gap-1 shrink-0">
        {isImg ? "Görsel" : "Vektör"} {locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
      </span>
      {renderLayerSelect([selectedShape], locked)}
      <MiniNum label="X" value={roundMm(selectedShape.x)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { x: v })} />
      <MiniNum label="Y" value={roundMm(selectedShape.y)} disabled={locked} onChange={(v) => updateShape(selectedShape.id, { y: v })} />
      <MiniNum
        label="G"
        min={0.5}
        value={roundMm(selectedShape.width)}
        disabled={locked}
        onChange={(v) => {
          const w = Math.max(0.5, v);
          if ((isImg || aspectLocked) && selectedShape.width > 1e-4) {
            updateShape(selectedShape.id, {
              width: w,
              height: roundMm(Math.max(0.5, (selectedShape.height * w) / selectedShape.width)),
            });
          } else {
            updateShape(selectedShape.id, { width: w });
          }
        }}
      />
      {!isImg && (
        <button
          type="button"
          onClick={() => setAspectLocked((v) => !v)}
          title={aspectLocked ? "En-boy oranı kilitli" : "En-boy oranı serbest"}
          className={`h-6 w-6 rounded border flex items-center justify-center shrink-0 ${
            aspectLocked ? "border-accent text-accent bg-accent/15" : "border-border text-muted"
          }`}
        >
          {aspectLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
        </button>
      )}
      <MiniNum
        label="Yü"
        min={0.5}
        value={roundMm(selectedShape.height)}
        disabled={locked}
        onChange={(v) => {
          const h = Math.max(0.5, v);
          if ((isImg || aspectLocked) && selectedShape.height > 1e-4) {
            updateShape(selectedShape.id, {
              width: roundMm(Math.max(0.5, (selectedShape.width * h) / selectedShape.height)),
              height: h,
            });
          } else {
            updateShape(selectedShape.id, { height: h });
          }
        }}
      />
      <MiniNum label="Açı°" value={roundMm(selectedShape.rotation)} disabled={locked} step={1} onChange={(v) => updateShape(selectedShape.id, { rotation: v })} />

      {selectedShape.type === "vector" && (
        <>
          <span className="text-[10px] font-mono text-muted shrink-0">
            {selectedShape.paths.length} yol / {nodeCount} düğüm
          </span>
          {activeTool === "radius" && (
            <MiniNum label="Araç R" min={0.2} value={roundMm(radiusToolMm)} onChange={(v) => setRadiusToolMm(v)} />
          )}
          <button
            type="button"
            onClick={() => setActiveTool("start_point")}
            title="Başlangıç Noktası Aracı (O)"
            className={`h-6 px-1.5 rounded border text-[10px] flex items-center gap-1 shrink-0 ${
              activeTool === "start_point"
                ? "border-emerald-500 text-emerald-400 bg-emerald-500/20"
                : "border-border bg-panel text-text hover:border-emerald-500"
            }`}
          >
            <Navigation className="w-3 h-3" />
            <span>Başlangıç</span>
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => reverseShapePathDirection(selectedShape.id)}
            className="h-6 px-1.5 rounded border border-border bg-panel hover:border-accent text-[10px] flex items-center gap-1 shrink-0 disabled:opacity-40"
          >
            <ArrowLeftRight className="w-3 h-3" />
            <span>Yön</span>
          </button>
          <MiniNum
            label="Güç%"
            min={1}
            step={5}
            value={roundMm(selectedShape.powerScale ?? 100)}
            disabled={locked}
            onChange={(v) => updateShape(selectedShape.id, { powerScale: Math.max(1, Math.min(100, v)) })}
          />
        </>
      )}

      {selectedShape.type === "image" && (
        <span className="text-[10px] font-mono text-muted shrink-0">
          {selectedShape.dpi} DPI • {selectedShape.mode}
        </span>
      )}
    </div>
  );
}
