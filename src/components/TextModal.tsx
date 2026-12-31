import { useEffect, useMemo, useRef, useState } from "react";
import { Type, X } from "lucide-react";
import { FontPicker } from "./FontPicker";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { buildVectorShapeFromPolylines, shapeToWorldPolylines } from "../utils/cadGeometry";
import type { VectorSubpath } from "../types";
import { roundMm } from "../utils/coords";
import { resolveVariableText } from "../utils/variableText";

function toSvgD(paths: VectorSubpath[]): string {
  return paths
    .filter((p) => p.points.length >= 2)
    .map(
      (p) =>
        p.points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${(-y).toFixed(2)}`).join(" ") +
        (p.closed ? " Z" : ""),
    )
    .join(" ");
}

export function TextModal() {
  const {
    textModalOpen,
    editingTextShapeId,
    setTextModalOpen,
    activeLayerId,
    workWidthMm,
    workHeightMm,
    shapes,
    selectedShapeIds,
    addShape,
    updateShape,
    pushToast,
  } = useAppStore();

  const editingShape = useMemo(
    () =>
      editingTextShapeId
        ? shapes.find((s) => s.id === editingTextShapeId && s.type === "vector") ?? null
        : null,
    [editingTextShapeId, shapes],
  );

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [fonts, setFonts] = useState<string[]>(["Single-Line Laser (SHX)"]);
  const [text, setText] = useState("LightCore\nStudio");
  const [fontFamily, setFontFamily] = useState("Single-Line Laser (SHX)");
  const [previewFontOverride, setPreviewFontOverride] = useState<string | null>(null);
  const [heightMm, setHeightMm] = useState(14);
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  const [letterSpacingMm, setLetterSpacingMm] = useState(0);
  const [lineSpacing, setLineSpacing] = useState(1.25);
  const [align, setAlign] = useState<"left" | "center" | "right">("center");
  const [weld, setWeld] = useState(false);
  const [applyToPath, setApplyToPath] = useState(false);
  const [serialStart, setSerialStart] = useState(1);
  const [serialPad, setSerialPad] = useState(3);
  const [preview, setPreview] = useState<{ paths: VectorSubpath[]; widthMm: number; heightMm: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const curveCandidate = useMemo(() => {
    if (selectedShapeIds.length !== 1) return null;
    const sh = shapes.find((s) => s.id === selectedShapeIds[0]);
    if (!sh || sh.type === "image") return null;
    const polys = shapeToWorldPolylines(sh);
    return polys[0] ?? null;
  }, [shapes, selectedShapeIds]);

  useEffect(() => {
    if (!textModalOpen) return;
    tauriApi
      .listSystemFonts()
      .then((list) => {
        if (list.length > 0) setFonts(list);
      })
      .catch(() => {});
  }, [textModalOpen]);

  useEffect(() => {
    if (!textModalOpen) return;
    const focusTimer = window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTextModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [textModalOpen, setTextModalOpen]);

  // Mevcut canlı metin şekli düzenleniyorsa alanları onun textMeta verisiyle doldur
  useEffect(() => {
    if (!textModalOpen || !editingShape || editingShape.type !== "vector" || !editingShape.textMeta) {
      return;
    }
    const m = editingShape.textMeta;
    setText(m.text);
    setFontFamily(m.fontFamily);
    setHeightMm(m.heightMm);
    setBold(m.bold);
    setItalic(m.italic);
    setLetterSpacingMm(m.letterSpacingMm);
    setLineSpacing(m.lineSpacing);
    setAlign(m.align);
    setWeld(m.weld);
    if (typeof m.serialStart === "number") setSerialStart(m.serialStart);
    if (typeof m.serialPad === "number") setSerialPad(m.serialPad);
  }, [textModalOpen, editingShape?.id]);

  const resolvedText = useMemo(
    () => resolveVariableText(text, serialStart, serialPad),
    [text, serialStart, serialPad],
  );

  const effectiveFont = previewFontOverride ?? fontFamily;

  useEffect(() => {
    if (!textModalOpen) return;
    if (!resolvedText.trim()) {
      setPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      tauriApi
        .textToVectorPaths({
          text: resolvedText,
          fontFamily: effectiveFont,
          heightMm: Math.max(1, heightMm),
          bold,
          italic,
          letterSpacingMm,
          lineSpacing,
          align,
          weld,
          curvePath: applyToPath && curveCandidate ? curveCandidate : null,
        })
        .then((res) => {
          setPreview(res);
          setError(null);
        })
        .catch((err) => {
          setPreview(null);
          setError(errorToText(err));
        });
    }, previewFontOverride ? 80 : 150);
    return () => window.clearTimeout(timer);
  }, [
    textModalOpen,
    resolvedText,
    effectiveFont,
    previewFontOverride,
    heightMm,
    bold,
    italic,
    letterSpacingMm,
    lineSpacing,
    align,
    weld,
    applyToPath,
    curveCandidate,
  ]);

  if (!textModalOpen) return null;

  const isSingleLine = effectiveFont === "Single-Line Laser (SHX)";
  const viewBox = preview
    ? `-4 ${-(preview.heightMm + 4)} ${Math.max(10, preview.widthMm + 8)} ${Math.max(10, preview.heightMm + 8)}`
    : "0 0 100 40";

  const handleAdd = () => {
    if (!preview || preview.paths.length === 0) {
      pushToast("warning", error ?? "Eklenecek geçerli metin yolu yok.");
      return;
    }
    const textMeta = {
      text,
      fontFamily,
      heightMm: Math.max(1, heightMm),
      bold,
      italic,
      letterSpacingMm,
      lineSpacing,
      align,
      weld,
      serialStart,
      serialPad,
      curvePath: applyToPath && curveCandidate ? curveCandidate : null,
    };

    if (editingShape && editingShape.type === "vector") {
      const nextW = Math.max(0.5, roundMm(preview.widthMm));
      const nextH = Math.max(0.5, roundMm(preview.heightMm));
      updateShape(editingShape.id, {
        paths: preview.paths,
        width: nextW,
        height: nextH,
        origWidth: nextW,
        origHeight: nextH,
        textMeta,
      });
      setTextModalOpen(false);
      pushToast("success", `Metin güncellendi (${nextW.toFixed(1)}×${nextH.toFixed(1)} mm).`);
      return;
    }

    const cx = Math.max(0, roundMm((workWidthMm - preview.widthMm) / 2));
    const cy = Math.max(0, roundMm((workHeightMm - preview.heightMm) / 2));
    const shifted = preview.paths.map((p) => ({
      closed: p.closed,
      points: p.points.map(([x, y]) => [x + cx, y + cy] as [number, number]),
    }));
    const v = buildVectorShapeFromPolylines(createShapeId("txt"), activeLayerId, shifted);
    if (v) {
      v.textMeta = textMeta;
      addShape(v);
      if (text.includes("{serial}")) {
        setSerialStart((n) => n + 1);
      }
      setTextModalOpen(false);
      pushToast("success", `Metin eklendi (${preview.widthMm.toFixed(1)}×${preview.heightMm.toFixed(1)} mm).`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setTextModalOpen(false);
      }}
    >
      <div className="w-full max-w-2xl rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <Type className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold">
              {editingShape ? "Metni Düzenle" : "Metin Oluştur (TrueType / SHX Single-Line)"}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setTextModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {/* Canlı Önizleme */}
          <div className="h-36 w-full rounded-lg bg-bg border border-border flex items-center justify-center overflow-hidden">
            {preview ? (
              <svg viewBox={viewBox} className="w-full h-full p-2">
                <path
                  d={toSvgD(preview.paths)}
                  fill={isSingleLine ? "none" : "var(--lc-accent)"}
                  fillOpacity={isSingleLine ? 0 : 0.16}
                  fillRule="evenodd"
                  stroke="var(--lc-accent)"
                  strokeWidth={isSingleLine ? 1.5 : 1.0}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            ) : (
              <span className="text-xs text-muted">{error ?? "Önizleme için metin girin"}</span>
            )}
          </div>

          <textarea
            ref={textareaRef}
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Metin yazın..."
            className="w-full rounded bg-bg border border-border px-2.5 py-1.5 text-sm text-text"
          />

          {/* Değişken Metin Şablonları */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-muted">Değişken:</span>
            {[
              { tag: "{date}", label: "Tarih" },
              { tag: "{time}", label: "Saat" },
              { tag: "{serial}", label: "Seri No" },
            ].map((v) => (
              <button
                key={v.tag}
                type="button"
                onClick={() => setText((t) => `${t}${v.tag}`)}
                className="px-2 py-0.5 rounded bg-surface border border-border hover:border-accent text-text font-mono text-[10px]"
              >
                +{v.label}
              </button>
            ))}
            {text.includes("{serial}") && (
              <div className="flex items-center gap-1.5 ml-auto text-[10px] text-muted">
                <span>Başlangıç</span>
                <input
                  type="number"
                  value={serialStart}
                  onChange={(e) => setSerialStart(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                  className="w-14 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-text"
                />
                <span>Hane</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={serialPad}
                  onChange={(e) => setSerialPad(Math.min(8, Math.max(1, Number(e.target.value) || 3)))}
                  className="w-10 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-text"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <label className="col-span-2 block">
              <span className="text-[11px] text-muted block mb-0.5">
                Font (gezinirken canlı önizleme)
                {useAppStore.getState().machineSettings.machineMode === "drawbot" && (
                  <span className="ml-1.5 text-teal-400">· Drawbot: Single-Line (SHX) önerilir</span>
                )}
              </span>
              <FontPicker
                fonts={fonts}
                value={fontFamily}
                sampleText={resolvedText || "LightCore Studio"}
                onPreviewFont={(f) => setPreviewFontOverride(f)}
                onSelectFont={(f) => {
                  setPreviewFontOverride(null);
                  setFontFamily(f);
                }}
                onCancelPreview={() => setPreviewFontOverride(null)}
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-muted block mb-0.5">Yükseklik (mm)</span>
              <input
                type="number"
                min={2}
                max={200}
                step={1}
                value={heightMm}
                onChange={(e) => setHeightMm(Math.max(2, Number(e.target.value) || 10))}
                className="w-full h-8 bg-bg border border-border rounded px-2 font-mono text-text"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-muted block mb-0.5">Hizalama</span>
              <select
                value={align}
                onChange={(e) => setAlign(e.target.value as "left" | "center" | "right")}
                className="w-full h-8 bg-bg border border-border rounded px-2 text-text"
              >
                <option value="left">Sola</option>
                <option value="center">Ortala</option>
                <option value="right">Sağa</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs items-end">
            <label className="block">
              <span className="text-[11px] text-muted block mb-0.5">Harf Aralığı (mm)</span>
              <input
                type="number"
                min={-2}
                max={20}
                step={0.2}
                value={letterSpacingMm}
                onChange={(e) => setLetterSpacingMm(Number(e.target.value) || 0)}
                className="w-full h-7 bg-bg border border-border rounded px-2 font-mono text-text"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-muted block mb-0.5">Satır Çarpanı</span>
              <input
                type="number"
                min={0.8}
                max={3}
                step={0.05}
                value={lineSpacing}
                onChange={(e) => setLineSpacing(Math.max(0.8, Number(e.target.value) || 1.25))}
                className="w-full h-7 bg-bg border border-border rounded px-2 font-mono text-text"
              />
            </label>
            <div className="flex gap-3 h-7 items-center col-span-2">
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={bold} disabled={isSingleLine} onChange={(e) => setBold(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>Kalın</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={italic} disabled={isSingleLine} onChange={(e) => setItalic(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>İtalik</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer" title="Üst üste binen harfleri tek kontura kaynaklar">
                <input type="checkbox" checked={weld} disabled={isSingleLine} onChange={(e) => setWeld(e.target.checked)} className="accent-[var(--lc-accent)]" />
                <span>Weld</span>
              </label>
            </div>
          </div>

          {curveCandidate && (
            <label className="flex items-center gap-2 text-xs text-accent cursor-pointer bg-accent/10 border border-accent/30 rounded px-2.5 py-1.5">
              <input
                type="checkbox"
                checked={applyToPath}
                onChange={(e) => setApplyToPath(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Seçili yol boyunca yerleştir (Apply Path to Text)</span>
            </label>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 bg-panel-alt border-t border-border">
          <button
            type="button"
            onClick={() => setTextModalOpen(false)}
            className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs"
          >
            İptal
          </button>
          <button
            type="button"
            disabled={!preview || preview.paths.length === 0}
            onClick={handleAdd}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 disabled:opacity-40 text-white text-xs font-medium"
          >
            {editingShape ? "Güncelle" : "Tuvale Ekle"}
          </button>
        </div>
      </div>
    </div>
  );
}
