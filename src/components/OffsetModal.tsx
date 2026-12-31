import { useEffect, useMemo, useState } from "react";
import { Layers2, X } from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { buildVectorShapeFromPolylines, shapeToWorldPolylines } from "../utils/cadGeometry";
import type { LayerConfig, OffsetJoin, VectorSubpath } from "../types";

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

function getViewBox(paths: VectorSubpath[]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths) {
    for (const [x, y] of p.points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, -y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, -y);
    }
  }
  if (!Number.isFinite(minX)) return "0 0 100 100";
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const pad = Math.max(w, h) * 0.14;
  return `${minX - pad} ${minY - pad} ${w + pad * 2} ${h + pad * 2}`;
}

export function OffsetModal() {
  const {
    offsetModalOpen,
    setOffsetModalOpen,
    shapes,
    layers,
    selectedShapeIds,
    addLayer,
    addShapes,
    deleteSelectedShape,
    replaceSelectedWithVector,
    setPreviewOverlayPaths,
    pushToast,
  } = useAppStore();

  const [direction, setDirection] = useState<"out" | "in" | "both">("out");
  const [distance, setDistance] = useState(2.0);
  const [steps, setSteps] = useState(1);
  const [separateLayers, setSeparateLayers] = useState(false);
  const [join, setJoin] = useState<OffsetJoin>("round");
  const [outerOnly, setOuterOnly] = useState(false);
  const [deleteOriginal, setDeleteOriginal] = useState(false);
  const [targetLayerId, setTargetLayerId] = useState<string>("__source__");
  const [stepGroups, setStepGroups] = useState<VectorSubpath[][]>([]);
  const [previewPaths, setPreviewPaths] = useState<VectorSubpath[]>([]);
  const [error, setError] = useState<string | null>(null);

  const basePaths = useMemo(() => {
    const out: VectorSubpath[] = [];
    for (const sh of shapes) {
      if (selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked) {
        out.push(...shapeToWorldPolylines(sh));
      }
    }
    return out;
  }, [shapes, selectedShapeIds]);

  useEffect(() => {
    if (!offsetModalOpen) return;
    if (basePaths.length === 0) {
      setError("Ofset için en az 1 vektör/şekil seçin.");
      setPreviewPaths([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const signed = direction === "in" ? -Math.abs(distance) : Math.abs(distance);
      if (steps > 1) {
        tauriApi
          .multiStepContour(basePaths, signed, steps, join, outerOnly, direction === "both")
          .then((rings) => {
            setStepGroups(rings);
            setPreviewPaths(rings.flat());
            setError(null);
          })
          .catch((err) => {
            setStepGroups([]);
            setPreviewPaths([]);
            setError(errorToText(err));
          });
      } else {
        tauriApi
          .offsetVectorPaths({
            paths: basePaths,
            distanceMm: signed,
            join,
            outerOnly,
            bothSides: direction === "both",
          })
          .then((res) => {
            setStepGroups(res.length > 0 ? [res] : []);
            setPreviewPaths(res);
            setError(null);
          })
          .catch((err) => {
            setStepGroups([]);
            setPreviewPaths([]);
            setError(errorToText(err));
          });
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [offsetModalOpen, basePaths, direction, distance, steps, join, outerOnly]);

  // Tuval üzerinde canlı kesikli önizleme katmanını senkron tut
  useEffect(() => {
    if (!offsetModalOpen) {
      setPreviewOverlayPaths([]);
      return;
    }
    setPreviewOverlayPaths(previewPaths);
    return () => setPreviewOverlayPaths([]);
  }, [offsetModalOpen, previewPaths, setPreviewOverlayPaths]);

  if (!offsetModalOpen) return null;

  const viewBox = getViewBox([...basePaths, ...previewPaths]);

  const handleApply = () => {
    if (previewPaths.length === 0) {
      pushToast("warning", error ?? "Uygulanacak geçerli ofset sonucu yok.");
      return;
    }
    if (steps > 1 && separateLayers && stepGroups.length > 1) {
      const palette = ["#EF4444", "#F59E0B", "#10B981", "#06B6D4", "#3B82F6", "#A855F7", "#EC4899"];
      const baseL = layers[0];
      const createdShapes = [];
      for (let i = 0; i < stepGroups.length; i++) {
        const lid = `layer-contour-${Date.now()}-${i}`;
        const color = palette[i % palette.length];
        const newLayer: LayerConfig = {
          ...(baseL ?? {
            mode: "line",
            speedMmMin: 600,
            powerPercent: 80,
            passes: 1,
            visible: true,
            output: true,
            lineIntervalMm: 0.1,
            fillAngleDeg: 0,
            crossHatch: false,
            kerfOffsetMm: 0,
            cutDirection: "auto",
            tabsEnabled: false,
            tabSpacingMm: 20,
            tabSizeMm: 1.5,
            overcutMm: 0,
            leadInMm: 0,
            leadAngleDeg: 45,
            airAssist: true,
            constantPower: false,
            zStepPerPassMm: 0,
          }),
          id: lid,
          name: `Kontur Adım ${i + 1} (${((i + 1) * distance).toFixed(1)}mm)`,
          color,
          swatchColor: color,
        };
        addLayer(newLayer);
        const vec = buildVectorShapeFromPolylines(createShapeId("cnt"), lid, stepGroups[i]);
        if (vec) createdShapes.push(vec);
      }
      if (deleteOriginal) deleteSelectedShape();
      if (createdShapes.length > 0) addShapes(createdShapes, true);
      setPreviewOverlayPaths([]);
      setOffsetModalOpen(false);
      pushToast("success", `${stepGroups.length} adımlı kontur ayrı katmanlara eklendi.`);
      return;
    }
    replaceSelectedWithVector(
      previewPaths,
      !deleteOriginal,
      targetLayerId === "__source__" ? undefined : targetLayerId,
    );
    setPreviewOverlayPaths([]);
    setOffsetModalOpen(false);
    pushToast(
      "success",
      steps > 1
        ? `${stepGroups.length} adımlı kontur uygulandı (${previewPaths.length} kontur).`
        : `Ofset uygulandı (${previewPaths.length} kontur).`,
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOffsetModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-lg rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <Layers2 className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold">Offset Shapes (Ofset Konturu)</h2>
          </div>
          <button
            type="button"
            onClick={() => setOffsetModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {/* Canlı Önizleme */}
          <div className="h-48 w-full rounded-lg bg-bg border border-border overflow-hidden flex items-center justify-center">
            <svg viewBox={viewBox} className="w-full h-full p-2">
              <path
                d={toSvgD(basePaths)}
                fill="none"
                stroke="var(--lc-muted)"
                strokeDasharray="2 2"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              {previewPaths.length > 0 && (
                <path
                  d={toSvgD(previewPaths)}
                  fill="var(--lc-accent)"
                  fillOpacity={0.14}
                  stroke="var(--lc-accent)"
                  strokeWidth={1.8}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          </div>
          {error && <div className="text-xs text-danger">{error}</div>}

          {/* Yön */}
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "out", label: "Dışa" },
                { id: "in", label: "İçe" },
                { id: "both", label: "İki Yön" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setDirection(item.id)}
                className={`h-8 rounded border text-xs font-medium ${
                  direction === item.id
                    ? "bg-accent border-accent text-white"
                    : "bg-surface border-border text-muted hover:text-text"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <label className="block">
              <span className="text-[11px] text-muted block mb-1">Adım Mesafesi (mm)</span>
              <input
                type="number"
                min={0.1}
                max={100}
                step={0.5}
                value={distance}
                onChange={(e) => setDistance(Math.max(0.1, Number(e.target.value) || 0.5))}
                className="w-full h-8 bg-bg border border-border rounded px-2 font-mono text-text"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-muted block mb-1">Adım Sayısı (1–20)</span>
              <input
                type="number"
                min={1}
                max={20}
                step={1}
                value={steps}
                onChange={(e) => setSteps(Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1))))}
                className="w-full h-8 bg-bg border border-border rounded px-2 font-mono text-text"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-muted block mb-1">Köşe Stili</span>
              <select
                value={join}
                onChange={(e) => setJoin(e.target.value as OffsetJoin)}
                className="w-full h-8 bg-bg border border-border rounded px-2 text-text"
              >
                <option value="round">Yuvarlak (Round)</option>
                <option value="miter">Sivri (Miter)</option>
                <option value="bevel">Pahlı (Bevel)</option>
              </select>
            </label>
          </div>
          {steps > 1 && (
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={separateLayers}
                onChange={(e) => setSeparateLayers(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Her kontur adımını ayrı katmana / renge ayır (3D Mandala / Vinil)</span>
            </label>
          )}

          <label className="block text-xs">
            <span className="text-[11px] text-muted block mb-1">Hedef Katman</span>
            <select
              value={targetLayerId}
              onChange={(e) => setTargetLayerId(e.target.value)}
              className="w-full h-8 bg-bg border border-border rounded px-2 text-text"
            >
              <option value="__source__">Orijinal Katman (Kaynak Şekil)</option>
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-center justify-between text-xs pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={outerOnly}
                onChange={(e) => setOuterOnly(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Yalnızca Dış Sınır</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteOriginal}
                onChange={(e) => setDeleteOriginal(e.target.checked)}
                className="accent-[var(--lc-accent)]"
              />
              <span>Orijinal Şekli Sil</span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 bg-panel-alt border-t border-border">
          <button
            type="button"
            onClick={() => setOffsetModalOpen(false)}
            className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs"
          >
            İptal
          </button>
          <button
            type="button"
            disabled={previewPaths.length === 0}
            onClick={handleApply}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 disabled:opacity-40 text-white text-xs font-medium"
          >
            Uygula
          </button>
        </div>
      </div>
    </div>
  );
}
