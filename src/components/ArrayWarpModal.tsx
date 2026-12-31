import { useMemo, useState } from "react";
import { Grid3x3, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import {
  buildCircularArray,
  buildCopyAlongPath,
  buildGridArray,
  warpShapesToPolylines,
} from "../utils/arrayAndWarp";
import {
  applyEnvelopeOrSkew,
  buildBlendShapes,
  type EnvelopeMode,
} from "../utils/corelTools";
import { getSelectionBounds, shapeToWorldPolylines, type Pt } from "../utils/cadGeometry";
import type { CanvasShape, VectorSubpath } from "../types";

type TabId = "grid" | "circular" | "path" | "warp" | "envelope" | "blend";

function shapesToSvgD(shapes: CanvasShape[]): string {
  const parts: string[] = [];
  for (const sh of shapes) {
    for (const p of shapeToWorldPolylines(sh)) {
      if (p.points.length < 2) continue;
      parts.push(
        p.points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${(-y).toFixed(1)}`).join(" ") +
          (p.closed ? " Z" : ""),
      );
    }
  }
  return parts.join(" ");
}

function polysToSvgD(polys: VectorSubpath[]): string {
  return polys
    .filter((p) => p.points.length >= 2)
    .map(
      (p) =>
        p.points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${(-y).toFixed(1)}`).join(" ") +
        (p.closed ? " Z" : ""),
    )
    .join(" ");
}

function calcBoundsBox(shapes: CanvasShape[], fallback: [number, number, number, number]): string {
  const b = getSelectionBounds(shapes);
  if (!b) return fallback.join(" ");
  const w = Math.max(1, b.maxX - b.minX);
  const h = Math.max(1, b.maxY - b.minY);
  const pad = Math.max(w, h) * 0.14;
  return `${b.minX - pad} ${-b.maxY - pad} ${w + pad * 2} ${h + pad * 2}`;
}

export function ArrayWarpModal() {
  const {
    arrayWarpModalOpen,
    setArrayWarpModalOpen,
    shapes,
    selectedShapeIds,
    addShapes,
    replaceSelectedWithVector,
    pushToast,
  } = useAppStore();

  const [tab, setTab] = useState<TabId>("grid");

  // Izgara
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const [spacingX, setSpacingX] = useState(5);
  const [spacingY, setSpacingY] = useState(5);
  const [rowShiftX, setRowShiftX] = useState(0);
  const [mirrorAltX, setMirrorAltX] = useState(false);
  const [mirrorAltY, setMirrorAltY] = useState(false);

  // Dairesel
  const [circCount, setCircCount] = useState(8);
  const [radiusOffset, setRadiusOffset] = useState(30);
  const [totalAngle, setTotalAngle] = useState(360);
  const [rotateObjects, setRotateObjects] = useState(true);

  // Yol Boyunca
  const [pathCount, setPathCount] = useState(8);
  const [alignTangent, setAlignTangent] = useState(true);

  // Warp / Deform
  const [archBend, setArchBend] = useState(0.25);
  const [topPinch, setTopPinch] = useState(0.1);
  const [botPinch, setBotPinch] = useState(0);

  // Corel Zarf / Perspektif / Eğme (Envelope & Skew)
  const [envMode, setEnvMode] = useState<EnvelopeMode>("arch");
  const [envStrength, setEnvStrength] = useState(0.45);
  const [skewXDeg, setSkewXDeg] = useState(15);
  const [skewYDeg, setSkewYDeg] = useState(0);

  // Corel Geçiş (Blend)
  const [blendSteps, setBlendSteps] = useState(5);

  const selectedShapes = useMemo(
    () => shapes.filter((sh) => selectedShapeIds.includes(sh.id) && !sh.locked),
    [shapes, selectedShapeIds],
  );

  const selBounds = useMemo(() => getSelectionBounds(selectedShapes), [selectedShapes]);

  const preview = useMemo(() => {
    if (selectedShapes.length === 0 || !selBounds) {
      return { shapes: [] as CanvasShape[], polys: [] as VectorSubpath[], viewBox: "0 0 100 100" };
    }
    if (tab === "grid") {
      const created = buildGridArray(selectedShapes, {
        rows,
        cols,
        spacingX,
        spacingY,
        rowShiftX,
        mirrorAltX,
        mirrorAltY,
      });
      return {
        shapes: created,
        polys: [],
        viewBox: calcBoundsBox([...selectedShapes, ...created], [0, 0, 100, 100]),
      };
    }
    if (tab === "circular") {
      const cx = (selBounds.minX + selBounds.maxX) / 2;
      const cy = (selBounds.minY + selBounds.maxY) / 2 - radiusOffset;
      const created = buildCircularArray(selectedShapes, {
        count: circCount,
        centerX: cx,
        centerY: cy,
        startAngleDeg: 0,
        totalAngleDeg: totalAngle,
        rotateObjects,
      });
      return {
        shapes: created,
        polys: [],
        viewBox: calcBoundsBox([...selectedShapes, ...created], [0, 0, 100, 100]),
      };
    }
    if (tab === "path") {
      if (selectedShapes.length < 2) {
        return { shapes: [], polys: [], viewBox: "0 0 100 100" };
      }
      const pathShape = selectedShapes[selectedShapes.length - 1];
      const src = selectedShapes.slice(0, -1);
      const created = buildCopyAlongPath(src, pathShape, {
        count: pathCount,
        alignToTangent: alignTangent,
      });
      return {
        shapes: created,
        polys: [],
        viewBox: calcBoundsBox([pathShape, ...created], [0, 0, 100, 100]),
      };
    }
    if (tab === "envelope") {
      const polys = applyEnvelopeOrSkew(selectedShapes, {
        mode: envMode,
        strength: envStrength,
        skewXDeg,
        skewYDeg,
      });
      return {
        shapes: [],
        polys,
        viewBox: calcBoundsBox(selectedShapes, [0, 0, 100, 100]),
      };
    }
    if (tab === "blend") {
      if (selectedShapes.length !== 2) {
        return { shapes: [], polys: [], viewBox: "0 0 100 100" };
      }
      const created = buildBlendShapes(
        selectedShapes[0],
        selectedShapes[1],
        blendSteps,
        selectedShapes[0].layerId,
      );
      return {
        shapes: created,
        polys: [],
        viewBox: calcBoundsBox(selectedShapes, [0, 0, 100, 100]),
      };
    }
    const corners: [Pt, Pt, Pt, Pt] = [
      [topPinch, 1],
      [1 - topPinch, 1],
      [1 - botPinch, 0],
      [botPinch, 0],
    ];
    const polys = warpShapesToPolylines(selectedShapes, { corners, archBend });
    return {
      shapes: [],
      polys,
      viewBox: calcBoundsBox(selectedShapes, [0, 0, 100, 100]),
    };
  }, [
    selectedShapes,
    selBounds,
    tab,
    rows,
    cols,
    spacingX,
    spacingY,
    rowShiftX,
    mirrorAltX,
    mirrorAltY,
    circCount,
    radiusOffset,
    totalAngle,
    rotateObjects,
    pathCount,
    alignTangent,
    archBend,
    topPinch,
    botPinch,
    envMode,
    envStrength,
    skewXDeg,
    skewYDeg,
    blendSteps,
  ]);

  if (!arrayWarpModalOpen) return null;

  const handleApply = () => {
    if (selectedShapes.length === 0) {
      pushToast("warning", "Önce en az bir şekil seçin.");
      return;
    }
    if (tab === "warp" || tab === "envelope") {
      if (preview.polys.length === 0) {
        pushToast("warning", "Dönüşüm uygulanabilecek vektör/şekil bulunamadı.");
        return;
      }
      replaceSelectedWithVector(preview.polys, false);
      setArrayWarpModalOpen(false);
      pushToast("success", tab === "envelope" ? "Zarf / Eğme uygulandı." : "Warp / Deform uygulandı.");
      return;
    }
    if (preview.shapes.length === 0) {
      pushToast(
        "warning",
        tab === "path"
          ? "Yol boyunca kopyalamak için önce nesneyi, sonra hedef yolu (2+ şekil) seçin."
          : tab === "blend"
            ? "Geçiş (Blend) için tam olarak 2 şekil seçilmelidir."
            : "Oluşturulacak dizi öğesi bulunamadı.",
      );
      return;
    }
    addShapes(preview.shapes, true);
    setArrayWarpModalOpen(false);
    pushToast("success", `${preview.shapes.length} kopya oluşturuldu.`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setArrayWarpModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-2xl rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <Grid3x3 className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold">Dizi (Array) &amp; Deformasyon (Warp)</h2>
          </div>
          <button
            type="button"
            onClick={() => setArrayWarpModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sekmeler */}
        <div className="grid grid-cols-6 border-b border-border bg-panel-alt text-[11px]">
          {(
            [
              { id: "grid", label: "Izgara" },
              { id: "circular", label: "Dairesel" },
              { id: "path", label: "Yol" },
              { id: "warp", label: "Warp" },
              { id: "envelope", label: "Zarf / Eğme" },
              { id: "blend", label: "Geçiş (Blend)" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-9 font-medium border-b-2 transition-colors ${
                tab === t.id
                  ? "border-accent text-accent bg-panel"
                  : "border-transparent text-muted hover:text-text"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Canlı Önizleme */}
          <div className="h-56 rounded-lg bg-bg border border-border overflow-hidden flex items-center justify-center">
            <svg viewBox={preview.viewBox} className="w-full h-full p-2">
              <path
                d={shapesToSvgD(selectedShapes)}
                fill="none"
                stroke="var(--lc-muted)"
                strokeDasharray="2 2"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              {tab === "warp" || tab === "envelope" ? (
                <path
                  d={polysToSvgD(preview.polys)}
                  fill="none"
                  stroke="var(--lc-accent)"
                  strokeWidth={1.6}
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <path
                  d={shapesToSvgD(preview.shapes)}
                  fill="none"
                  stroke="var(--lc-accent)"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          </div>

          {/* Parametreler */}
          <div className="space-y-2.5 text-xs">
            {tab === "grid" && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <NumInput label="Satır" min={1} max={30} value={rows} onChange={setRows} />
                  <NumInput label="Sütun" min={1} max={30} value={cols} onChange={setCols} />
                  <NumInput label="X Aralık (mm)" value={spacingX} onChange={setSpacingX} />
                  <NumInput label="Y Aralık (mm)" value={spacingY} onChange={setSpacingY} />
                </div>
                <NumInput label="Satır Kaydırma X (mm)" value={rowShiftX} onChange={setRowShiftX} />
                <div className="flex gap-4 pt-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={mirrorAltX} onChange={(e) => setMirrorAltX(e.target.checked)} className="accent-[var(--lc-accent)]" />
                    <span>Alternatif X Ayna</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={mirrorAltY} onChange={(e) => setMirrorAltY(e.target.checked)} className="accent-[var(--lc-accent)]" />
                    <span>Alternatif Y Ayna</span>
                  </label>
                </div>
              </>
            )}

            {tab === "circular" && (
              <>
                <NumInput label="Kopya Sayısı" min={2} max={120} value={circCount} onChange={setCircCount} />
                <NumInput label="Merkez Yarıçapı (mm)" value={radiusOffset} onChange={setRadiusOffset} />
                <NumInput label="Toplam Açı (°)" min={10} max={360} value={totalAngle} onChange={setTotalAngle} />
                <label className="flex items-center gap-2 cursor-pointer pt-1">
                  <input type="checkbox" checked={rotateObjects} onChange={(e) => setRotateObjects(e.target.checked)} className="accent-[var(--lc-accent)]" />
                  <span>Nesneleri merkez açısına göre döndür</span>
                </label>
              </>
            )}

            {tab === "path" && (
              <>
                <p className="text-[11px] text-muted leading-snug">
                  Seçili son nesne <strong>hedef yol</strong>, diğerleri ise yol boyunca kopyalanacak nesne olarak kullanılır.
                </p>
                <NumInput label="Kopya Sayısı" min={2} max={120} value={pathCount} onChange={setPathCount} />
                <label className="flex items-center gap-2 cursor-pointer pt-1">
                  <input type="checkbox" checked={alignTangent} onChange={(e) => setAlignTangent(e.target.checked)} className="accent-[var(--lc-accent)]" />
                  <span>Yol teğet açısına hizala</span>
                </label>
              </>
            )}

            {tab === "warp" && (
              <>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Kemer Bükülmesi (Arch)</span>
                    <span className="font-mono text-text">{archBend.toFixed(2)}</span>
                  </div>
                  <input type="range" min={-1} max={1} step={0.05} value={archBend} onChange={(e) => setArchBend(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Üst Perspektif Daraltma</span>
                    <span className="font-mono text-text">{topPinch.toFixed(2)}</span>
                  </div>
                  <input type="range" min={-0.3} max={0.4} step={0.02} value={topPinch} onChange={(e) => setTopPinch(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Alt Perspektif Daraltma</span>
                    <span className="font-mono text-text">{botPinch.toFixed(2)}</span>
                  </div>
                  <input type="range" min={-0.3} max={0.4} step={0.02} value={botPinch} onChange={(e) => setBotPinch(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                </label>
              </>
            )}

            {tab === "envelope" && (
              <>
                <label className="block">
                  <span className="text-[11px] text-muted block mb-1">Zarf / Eğme Modu</span>
                  <select
                    value={envMode}
                    onChange={(e) => setEnvMode(e.target.value as EnvelopeMode)}
                    className="w-full h-8 bg-bg border border-border rounded px-2 text-xs text-text"
                  >
                    <option value="arch">Yay (Arch)</option>
                    <option value="wave">Dalga (Wave)</option>
                    <option value="bulge">Şişir / Fıçı (Bulge)</option>
                    <option value="pinch">İçe Bük (Pinch)</option>
                    <option value="flag">Bayrak (Flag)</option>
                    <option value="perspective_top">Üst Perspektif</option>
                    <option value="perspective_right">Sağ Perspektif</option>
                    <option value="skew">Eğme / Yatıklık (Skew)</option>
                  </select>
                </label>
                {envMode === "skew" ? (
                  <>
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px] text-muted">
                        <span>Yatay Eğme X (°)</span>
                        <span className="font-mono text-text">{skewXDeg}°</span>
                      </div>
                      <input type="range" min={-45} max={45} step={1} value={skewXDeg} onChange={(e) => setSkewXDeg(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                    </label>
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px] text-muted">
                        <span>Dikey Eğme Y (°)</span>
                        <span className="font-mono text-text">{skewYDeg}°</span>
                      </div>
                      <input type="range" min={-45} max={45} step={1} value={skewYDeg} onChange={(e) => setSkewYDeg(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                    </label>
                  </>
                ) : (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-muted">
                      <span>Şiddet</span>
                      <span className="font-mono text-text">{envStrength.toFixed(2)}</span>
                    </div>
                    <input type="range" min={-1} max={1} step={0.05} value={envStrength} onChange={(e) => setEnvStrength(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                  </label>
                )}
              </>
            )}

            {tab === "blend" && (
              <>
                <p className="text-[11px] text-muted leading-snug">
                  İki şekil arasında parametrik ara geçiş (Blend) adımları üretir.{" "}
                  <strong>Seçili şekil: {selectedShapes.length}/2</strong>
                </p>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Ara Adım Sayısı</span>
                    <span className="font-mono text-text">{blendSteps}</span>
                  </div>
                  <input type="range" min={1} max={40} step={1} value={blendSteps} onChange={(e) => setBlendSteps(Number(e.target.value))} className="w-full accent-[var(--lc-accent)]" />
                </label>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 bg-panel-alt border-t border-border">
          <button
            type="button"
            onClick={() => setArrayWarpModalOpen(false)}
            className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs"
          >
            İptal
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 text-white text-xs font-medium"
          >
            Uygula
          </button>
        </div>
      </div>
    </div>
  );
}

function NumInput({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="text-[11px] text-muted block mb-0.5">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step="any"
        value={value}
        onChange={(e) => {
          const parsed = Number(e.target.value);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
        className="w-full h-7 bg-bg border border-border rounded px-2 text-right font-mono text-xs text-text"
      />
    </label>
  );
}
