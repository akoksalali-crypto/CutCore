import { EyeOff, Plus } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

interface LayerBarProps {
  orientation?: "horizontal" | "vertical";
}

export function LayerBar({ orientation = "horizontal" }: LayerBarProps) {
  const isHoriz = orientation === "horizontal";

  const {
    layers,
    shapes,
    activeLayerId,
    selectedShapeIds,
    setActiveLayerId,
    moveSelectedToLayer,
    selectShapes,
    updateLayer,
    createCustomLayer,
    openCutSettings,
    pushToast,
  } = useAppStore();

  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? layers[0] ?? null;
  const selectedIdSet = new Set(selectedShapeIds);
  const selectedLayerIds = new Set(
    shapes.filter((sh) => selectedIdSet.has(sh.id)).map((sh) => sh.layerId),
  );
  const moveAndNotify = (layerId: string, layerName: string) => {
    const movedAny = shapes.some((sh) => selectedIdSet.has(sh.id) && sh.layerId !== layerId);
    moveSelectedToLayer(layerId);
    setActiveLayerId(layerId);
    if (movedAny) {
      pushToast(
        "info",
        `${selectedShapeIds.length > 1 ? `${selectedShapeIds.length} nesne` : "Seçili nesne"} "${layerName}" katmanına taşındı.`,
      );
    }
  };

  return (
    <div
      style={{ minHeight: isHoriz ? "var(--lc-bar-h)" : undefined }}
      className={`flex items-center gap-1.5 select-none bg-panel-alt ${
        isHoriz ? "px-2 py-0.5 flex-row min-w-max" : "py-2 px-1 flex-col min-h-max"
      }`}
    >
      <div className={`flex items-center gap-1 ${isHoriz ? "flex-row" : "flex-col"}`}>
        {layers
          .filter((l) => !l.isToolLayer)
          .map((layer, idx) => {
            const isActive = layer.id === activeLayerId;
            const hasSelected = selectedLayerIds.has(layer.id);
            const code = String(idx).padStart(2, "0");
            const count = shapes.filter((sh) => sh.layerId === layer.id).length;
            const holder = layer.vinylToolHolder ?? 1;
            const force = layer.vinylForce ?? 18;
            const spd = layer.vinylSpeed ?? 12;

            return (
              <button
                key={layer.id}
                type="button"
                onClick={(e) => {
                  if (e.shiftKey && (e.ctrlKey || e.metaKey)) {
                    const ids = shapes
                      .filter((sh) => sh.layerId === layer.id)
                      .map((sh) => sh.id);
                    const cur = new Set(selectedShapeIds);
                    const allSelected = ids.length > 0 && ids.every((id) => cur.has(id));
                    if (allSelected) {
                      const removeSet = new Set(ids);
                      selectShapes(selectedShapeIds.filter((id) => !removeSet.has(id)));
                    } else {
                      selectShapes(Array.from(new Set([...selectedShapeIds, ...ids])));
                    }
                    setActiveLayerId(layer.id);
                    return;
                  }
                  if (e.shiftKey) {
                    const ids = shapes
                      .filter((sh) => sh.layerId === layer.id)
                      .map((sh) => sh.id);
                    selectShapes(ids);
                    setActiveLayerId(layer.id);
                    return;
                  }
                  if (selectedShapeIds.length > 0) {
                    moveAndNotify(layer.id, layer.name);
                  } else {
                    setActiveLayerId(layer.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  updateLayer(layer.id, { visible: !layer.visible });
                }}
                onDoubleClick={() => openCutSettings(layer.id)}
                title={`${code} • ${layer.name} (T${holder} · F${force} · S${spd}, ${count} nesne)\nSol tık: Seçimi ata / Aktif yap • Çift tık: Kesim Ayarları • Shift+Tık: Katmandakileri seç • Ctrl+Shift+Tık: Seçime ekle/çıkar • Sağ tık: Görünürlük`}
                className={`lc-layer-btn relative px-1 rounded border text-[10px] font-mono font-bold flex items-center justify-center transition-all ${
                  isActive
                    ? "ring-2 ring-accent ring-offset-1 ring-offset-panel border-white"
                    : layer.output
                      ? "border-black/30 hover:scale-105"
                      : "border-dashed border-white/60 opacity-65 hover:opacity-100"
                } ${!layer.visible ? "opacity-35" : ""}`}
                style={{
                  backgroundColor: layer.swatchColor,
                  color: isDarkHex(layer.swatchColor) ? "#FFFFFF" : "#111827",
                }}
              >
                <span>{code}</span>
                {hasSelected && (
                  <span
                    title="Seçili nesne bu katmanda"
                    className="w-2 h-2 rounded-full bg-accent border border-white absolute -bottom-1 -right-1"
                  />
                )}
                {!layer.visible && (
                  <EyeOff className="w-2.5 h-2.5 absolute -top-1 -right-1 bg-panel rounded-full text-text p-[1px]" />
                )}
              </button>
            );
          })}

        {layers.some((l) => l.isToolLayer) && (
          <div className={isHoriz ? "w-px h-5 bg-border mx-0.5" : "h-px w-5 bg-border my-0.5"} />
        )}

        {layers
          .filter((l) => l.isToolLayer)
          .map((layer, tIdx) => {
            const isActive = layer.id === activeLayerId;
            const hasSelected = selectedLayerIds.has(layer.id);
            const code = layer.id === "layer-tool-2" ? "T2" : layer.id === "layer-tool-1" ? "T1" : `T${tIdx + 1}`;
            const count = shapes.filter((sh) => sh.layerId === layer.id).length;

            return (
              <button
                key={layer.id}
                type="button"
                onClick={(e) => {
                  if (e.shiftKey && (e.ctrlKey || e.metaKey)) {
                    const ids = shapes
                      .filter((sh) => sh.layerId === layer.id)
                      .map((sh) => sh.id);
                    const cur = new Set(selectedShapeIds);
                    const allSelected = ids.length > 0 && ids.every((id) => cur.has(id));
                    if (allSelected) {
                      const removeSet = new Set(ids);
                      selectShapes(selectedShapeIds.filter((id) => !removeSet.has(id)));
                    } else {
                      selectShapes(Array.from(new Set([...selectedShapeIds, ...ids])));
                    }
                    setActiveLayerId(layer.id);
                    return;
                  }
                  if (e.shiftKey) {
                    const ids = shapes
                      .filter((sh) => sh.layerId === layer.id)
                      .map((sh) => sh.id);
                    selectShapes(ids);
                    setActiveLayerId(layer.id);
                    return;
                  }
                  if (selectedShapeIds.length > 0) {
                    moveAndNotify(layer.id, layer.name);
                  } else {
                    setActiveLayerId(layer.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  updateLayer(layer.id, { visible: !layer.visible });
                }}
                title={`${code} • ${layer.name} (${count} nesne)\nKılavuz Katmanı: Kesim üretimine girmez; yalnızca çerçeveleme, hizalama ve maskeleme içindir.\nShift+Tık: Seç • Ctrl+Shift+Tık: Seçime ekle/çıkar • Sağ tık: Görünürlük`}
                className={`lc-layer-btn relative px-1 rounded border border-dashed text-[10px] font-mono font-bold flex items-center justify-center transition-all ${
                  isActive
                    ? "ring-2 ring-accent ring-offset-1 ring-offset-panel border-white"
                    : "border-white/75 hover:scale-105"
                } ${!layer.visible ? "opacity-35" : ""}`}
                style={{
                  backgroundColor: layer.swatchColor,
                  color: isDarkHex(layer.swatchColor) ? "#FFFFFF" : "#111827",
                }}
              >
                <span>{code}</span>
                {hasSelected && (
                  <span
                    title="Seçili nesne bu katmanda"
                    className="w-2 h-2 rounded-full bg-accent border border-white absolute -bottom-1 -right-1"
                  />
                )}
                {!layer.visible && (
                  <EyeOff className="w-2.5 h-2.5 absolute -top-1 -right-1 bg-panel rounded-full text-text p-[1px]" />
                )}
              </button>
            );
          })}

        <button
          type="button"
          onClick={() => {
            const id = createCustomLayer();
            setActiveLayerId(id);
          }}
          title="Yeni Katman Ekle"
          className="lc-layer-btn px-1 rounded border border-border bg-surface hover:border-accent text-muted hover:text-accent flex items-center justify-center shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {isHoriz && activeLayer && (
        <div className="flex items-center gap-2 pl-2 ml-1 border-l border-border text-[11px] text-muted font-mono whitespace-nowrap">
          <span className="text-text font-sans font-medium">{activeLayer.name}</span>
          {activeLayer.isToolLayer ? (
            <span className="font-sans text-[10px] text-amber-600">Kılavuz (Kesilmez)</span>
          ) : (
            <>
              <span>T{activeLayer.vinylToolHolder ?? 1}</span>
              <span>F{activeLayer.vinylForce ?? 18}</span>
              <span>S{activeLayer.vinylSpeed ?? 12}</span>
            </>
          )}
          {!activeLayer.isToolLayer && !activeLayer.output && (
            <span className="text-amber-500 font-sans text-[10px]">Çıktı Kapalı</span>
          )}
        </div>
      )}
    </div>
  );
}

function isDarkHex(hex: string): boolean {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return true;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b < 145;
}
