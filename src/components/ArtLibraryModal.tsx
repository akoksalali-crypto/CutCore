import { useMemo, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { BookMarked, Download, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import {
  artItemToSvgPath,
  loadArtLibraries,
  saveArtLibraries,
  type ArtLibraryCollection,
  type ArtLibraryItem,
} from "../utils/artLibrary";
import { shapeToWorldPolylines } from "../utils/cadGeometry";
import { roundMm } from "../utils/coords";
import { useT } from "../i18n/useT";

export function ArtLibraryModal() {
  const t = useT();
  const {
    artLibraryModalOpen,
    setArtLibraryModalOpen,
    shapes,
    selectedShapeIds,
    activeLayerId,
    layers,
    workWidthMm,
    workHeightMm,
    addShapes,
    pushToast,
  } = useAppStore();

  const [libs, setLibs] = useState<ArtLibraryCollection[]>(() => loadArtLibraries());
  const [activeLibId, setActiveLibId] = useState<string>(() => loadArtLibraries()[0]?.id ?? "lib-starter");
  const [search, setSearch] = useState("");
  const [newLibName, setNewLibName] = useState("");

  const activeLib = useMemo(
    () => libs.find((l) => l.id === activeLibId) ?? libs[0],
    [libs, activeLibId],
  );

  if (!artLibraryModalOpen) return null;

  const persist = (next: ArtLibraryCollection[]) => {
    setLibs(next);
    saveArtLibraries(next);
  };

  const handleCreateLibrary = () => {
    const name = newLibName.trim();
    if (!name) return;
    const id = `lib-${Date.now()}`;
    const next = [...libs, { id, name, items: [] }];
    persist(next);
    setActiveLibId(id);
    setNewLibName("");
  };

  const handleDeleteLibrary = (id: string) => {
    const target = libs.find((l) => l.id === id);
    if (!target || target.builtIn) return;
    const next = libs.filter((l) => l.id !== id);
    persist(next);
    setActiveLibId(next[0]?.id ?? "");
  };

  const handleAddSelected = () => {
    if (!activeLib) return;
    const selected = shapes.filter((s) => selectedShapeIds.includes(s.id) && s.type !== "image");
    if (selected.length === 0) {
      pushToast("warning", "Kütüphaneye eklemek için en az bir vektör nesnesi seçin.");
      return;
    }
    const allPolys = selected.flatMap((sh) => shapeToWorldPolylines(sh));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const sp of allPolys) {
      for (const [x, y] of sp.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) return;
    const item: ArtLibraryItem = {
      id: `art-${Date.now()}`,
      name: `Öğe ${activeLib.items.length + 1}`,
      widthMm: Math.max(0.5, roundMm(maxX - minX)),
      heightMm: Math.max(0.5, roundMm(maxY - minY)),
      paths: allPolys.map((sp) => ({
        closed: sp.closed,
        points: sp.points.map(([x, y]) => [roundMm(x - minX), roundMm(y - minY)]),
      })),
      createdAt: Date.now(),
    };
    persist(libs.map((l) => (l.id === activeLib.id ? { ...l, items: [item, ...l.items] } : l)));
    pushToast("success", `'${item.name}' kütüphaneye eklendi.`);
  };

  const handlePlaceItem = (item: ArtLibraryItem) => {
    const lid = activeLayerId || layers[0]?.id || "layer-cut";
    addShapes(
      [
        {
          id: createShapeId("vec"),
          type: "vector",
          layerId: lid,
          x: roundMm(Math.max(0, (workWidthMm - item.widthMm) / 2)),
          y: roundMm(Math.max(0, (workHeightMm - item.heightMm) / 2)),
          width: item.widthMm,
          height: item.heightMm,
          rotation: 0,
          origWidth: item.widthMm,
          origHeight: item.heightMm,
          paths: item.paths.map((sp) => ({
            closed: sp.closed,
            points: sp.points.map(([x, y]) => [x, y]),
          })),
        },
      ],
      true,
    );
    pushToast("success", `'${item.name}' tuvale eklendi.`);
  };

  const handleDeleteItem = (itemId: string) => {
    if (!activeLib) return;
    persist(
      libs.map((l) =>
        l.id === activeLib.id ? { ...l, items: l.items.filter((i) => i.id !== itemId) } : l,
      ),
    );
  };

  const handleExport = async () => {
    if (!activeLib) return;
    try {
      const path = await save({
        title: "Kütüphaneyi Dışa Aktar (.lcart)",
        defaultPath: `${activeLib.name}.lcart`,
        filters: [{ name: "LightCore Art Library", extensions: ["lcart", "json"] }],
      });
      if (!path) return;
      await tauriApi.saveTextFile(path, JSON.stringify(activeLib, null, 2));
      pushToast("success", "Kütüphane (.lcart) kaydedildi.");
    } catch (err) {
      pushToast("error", errorToText(err));
    }
  };

  const handleImport = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Kütüphane İçe Aktar (.lcart)",
        filters: [{ name: "LightCore Art Library", extensions: ["lcart", "json"] }],
      });
      if (!selected || typeof selected !== "string") return;
      const raw = await tauriApi.readTextFile(selected);
      const parsed = JSON.parse(raw) as ArtLibraryCollection;
      if (!parsed.name || !Array.isArray(parsed.items)) {
        throw new Error("Geçersiz .lcart kütüphane dosyası.");
      }
      const imported: ArtLibraryCollection = {
        ...parsed,
        id: `lib-${Date.now()}`,
        builtIn: false,
      };
      persist([...libs, imported]);
      setActiveLibId(imported.id);
      pushToast("success", `'${imported.name}' (${imported.items.length} öğe) içe aktarıldı.`);
    } catch (err) {
      pushToast("error", errorToText(err));
    }
  };

  const q = search.trim().toLowerCase();
  const visibleItems = (activeLib?.items ?? []).filter((it) =>
    !q ? true : it.name.toLowerCase().includes(q),
  );

  return (
    <div className="fixed inset-0 z-[100] bg-black/70 flex items-center justify-center p-4">
      <div className="bg-panel border border-border rounded-xl shadow-2xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-text">
            <BookMarked className="w-4 h-4 text-accent" />
            <span>{t("art.title")}</span>
          </div>
          <button type="button" onClick={() => setArtLibraryModalOpen(false)} className="h-7 w-7 rounded hover:bg-surface flex items-center justify-center text-muted hover:text-text">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 flex min-h-0">
          {/* Sol: Kütüphane Listesi */}
          <aside className="w-56 border-r border-border p-2.5 flex flex-col gap-2 shrink-0">
            <div className="flex gap-1">
              <input
                type="text"
                value={newLibName}
                onChange={(e) => setNewLibName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleCreateLibrary()}
                placeholder={t("art.newLibrary")}
                className="flex-1 h-7 bg-bg border border-border rounded px-2 text-xs text-text min-w-0"
              />
              <button type="button" onClick={handleCreateLibrary} className="h-7 w-7 rounded bg-accent text-white flex items-center justify-center shrink-0">
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-1">
              {libs.map((l) => (
                <div
                  key={l.id}
                  className={`flex items-center justify-between rounded px-2 py-1.5 text-xs cursor-pointer ${
                    activeLib?.id === l.id ? "bg-accent/20 text-accent font-medium" : "hover:bg-surface text-text"
                  }`}
                  onClick={() => setActiveLibId(l.id)}
                >
                  <span className="truncate">{l.name} ({l.items.length})</span>
                  {!l.builtIn && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteLibrary(l.id);
                      }}
                      className="text-muted hover:text-danger"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="space-y-1 pt-2 border-t border-border">
              <button type="button" onClick={handleAddSelected} className="w-full h-7 rounded bg-accent text-white text-[11px] font-medium hover:opacity-90">
                + {t("art.addSelected")}
              </button>
              <div className="grid grid-cols-2 gap-1">
                <button type="button" onClick={handleExport} className="h-7 rounded border border-border bg-surface text-[10px] text-text flex items-center justify-center gap-1 hover:border-accent">
                  <Download className="w-3 h-3" /> Dışa
                </button>
                <button type="button" onClick={handleImport} className="h-7 rounded border border-border bg-surface text-[10px] text-text flex items-center justify-center gap-1 hover:border-accent">
                  <Upload className="w-3 h-3" /> İçe
                </button>
              </div>
            </div>
          </aside>

          {/* Sağ: Öğe Grid */}
          <div className="flex-1 p-3 flex flex-col gap-2.5 min-w-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("art.search")}
                className="w-full h-7.5 pl-8 pr-2 bg-bg border border-border rounded text-xs text-text"
              />
            </div>
            <div className="flex-1 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 content-start">
              {visibleItems.map((item) => (
                <div key={item.id} className="rounded-lg border border-border bg-surface p-2 flex flex-col gap-1.5 hover:border-accent/60">
                  <div className="aspect-square rounded bg-bg border border-border flex items-center justify-center p-2">
                    <svg viewBox={`-2 -2 ${item.widthMm + 4} ${item.heightMm + 4}`} className="w-full h-full stroke-accent fill-none" strokeWidth={Math.max(item.widthMm, item.heightMm) * 0.035}>
                      <path d={artItemToSvgPath(item)} />
                    </svg>
                  </div>
                  <div className="text-[11px] font-medium text-text truncate">{item.name}</div>
                  <div className="text-[9px] font-mono text-muted">{item.widthMm.toFixed(1)}×{item.heightMm.toFixed(1)} mm</div>
                  <div className="flex gap-1">
                    <button type="button" onClick={() => handlePlaceItem(item)} className="flex-1 h-6 rounded bg-accent/20 border border-accent/50 text-accent text-[10px] font-medium hover:bg-accent hover:text-white">
                      {t("art.place")}
                    </button>
                    {!activeLib?.builtIn && (
                      <button type="button" onClick={() => handleDeleteItem(item.id)} className="h-6 w-6 rounded border border-border text-muted hover:text-danger flex items-center justify-center">
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {visibleItems.length === 0 && (
                <div className="col-span-full py-10 text-center text-xs text-muted">
                  Bu kütüphanede eşleşen öğe bulunamadı.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
