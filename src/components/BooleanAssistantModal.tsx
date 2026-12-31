import { useEffect, useMemo, useState } from "react";
import { Shapes, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { splitSelectedForBoolean } from "../utils/cadGeometry";
import type { BooleanAssistantResult, VectorSubpath } from "../types";

function pathsToSvgPathD(paths: VectorSubpath[]): string {
  const parts: string[] = [];
  for (const p of paths) {
    if (p.points.length < 2) continue;
    parts.push(
      p.points
        .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${(-y).toFixed(2)}`)
        .join(" ") + (p.closed ? " Z" : ""),
    );
  }
  return parts.join(" ");
}

function calcViewBox(all: VectorSubpath[]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of all) {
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
  const pad = Math.max(w, h) * 0.12;
  return `${minX - pad} ${minY - pad} ${w + pad * 2} ${h + pad * 2}`;
}

const CARDS: Array<{ key: keyof BooleanAssistantResult; title: string; desc: string }> = [
  { key: "union", title: "Birleştir (A ∪ B)", desc: "İki şekli/grubu tek dış sınırda kaynaklar" },
  { key: "subtract", title: "Çıkar (A − B)", desc: "1. seçilen (A)'dan 2. seçilen (B)'yi keser" },
  { key: "subtractBa", title: "Ters Çıkar (B − A)", desc: "2. seçilen (B)'den 1. seçilen (A)'yı keser" },
  { key: "intersect", title: "Kesişim (A ∩ B)", desc: "Yalnızca ortak alanı bırakır" },
  { key: "xor", title: "Dışlama (XOR)", desc: "Kesişen ortak alanı boşaltır" },
];

export function BooleanAssistantModal() {
  const {
    booleanModalOpen,
    setBooleanModalOpen,
    shapes,
    selectedShapeIds,
    replaceSelectedWithVector,
    pushToast,
  } = useAppStore();

  const [preview, setPreview] = useState<BooleanAssistantResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { subject, clip, operandCount, subjectLabel, clipLabel, viewBox } = useMemo(() => {
    const ops = splitSelectedForBoolean(shapes, selectedShapeIds);
    return {
      ...ops,
      viewBox: calcViewBox([...ops.subject, ...ops.clip]),
    };
  }, [shapes, selectedShapeIds]);

  useEffect(() => {
    if (!booleanModalOpen) return;
    if (operandCount < 2 || subject.length === 0 || clip.length === 0) {
      setError("Boolean Assistant için en az 2 kapalı vektör/grup seçin.");
      setPreview(null);
      return;
    }
    setBusy(true);
    setError(null);
    tauriApi
      .booleanAssistantPreview(subject, clip)
      .then((res) => setPreview(res))
      .catch((err) => setError(errorToText(err)))
      .finally(() => setBusy(false));
  }, [booleanModalOpen, operandCount, subject, clip]);

  if (!booleanModalOpen) return null;

  const applyResult = (key: keyof BooleanAssistantResult, label: string) => {
    if (!preview) return;
    const paths = preview[key] ?? [];
    if (paths.length === 0) {
      pushToast("warning", `${label} sonucu boş alan döndürdü.`);
      return;
    }
    replaceSelectedWithVector(paths, false);
    setBooleanModalOpen(false);
    pushToast("success", `Boolean işlemi uygulandı: ${label}.`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setBooleanModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-3xl rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <Shapes className="w-4 h-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold">Boolean Assistant (5'li Canlı Önizleme)</h2>
              {operandCount >= 2 && (
                <div className="text-[10px] text-muted">
                  Tıklama sırası: <strong className="text-text">A = {subjectLabel}</strong> ·{" "}
                  <strong className="text-text">B = {clipLabel}</strong>
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBooleanModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4">
          {busy ? (
            <div className="py-12 text-center text-xs text-muted">
              i_overlay ile 5 Boolean sonucu hesaplanıyor...
            </div>
          ) : error ? (
            <div className="py-8 text-center text-xs text-danger">{error}</div>
          ) : preview ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {CARDS.map((card) => {
                const resPaths = preview[card.key] ?? [];
                const d = pathsToSvgPathD(resPaths);
                return (
                  <button
                    key={card.key}
                    type="button"
                    onClick={() => applyResult(card.key, card.title)}
                    className="group text-left rounded-lg border border-border bg-panel-alt hover:border-accent hover:bg-surface p-3 transition-all"
                  >
                    <div className="h-32 w-full rounded bg-bg border border-border mb-2 flex items-center justify-center overflow-hidden">
                      <svg viewBox={viewBox} className="w-full h-full p-2">
                        <path
                          d={pathsToSvgPathD([...subject, ...clip])}
                          fill="none"
                          stroke="var(--lc-muted)"
                          strokeOpacity={0.35}
                          strokeWidth={0.4}
                          strokeDasharray="1.5 1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                        {d && (
                          <path
                            d={d}
                            fill="var(--lc-accent)"
                            fillOpacity={0.28}
                            fillRule="evenodd"
                            stroke="var(--lc-accent)"
                            strokeWidth={1.8}
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                      </svg>
                    </div>
                    <div className="text-xs font-semibold text-text group-hover:text-accent">
                      {card.title}
                    </div>
                    <div className="text-[11px] text-muted">{card.desc}</div>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
