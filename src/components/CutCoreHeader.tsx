import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Grid,
  Moon,
  PenTool,
  Printer,
  Redo2,
  Scissors,
  Send,
  Sun,
  Undo2,
} from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { getThemePreset } from "../theme/themes";
import {
  DEFAULT_STICKER_CONTOUR_OPTIONS,
  generateStickerContoursForImages,
} from "../utils/stickerContour";
import { SIZING_TEMPLATES, createSizingTemplateShape } from "../utils/sizingTemplates";
import {
  handleExportSvgOrDxf,
  handleImportAnyFile,
  handleNewWorkspace,
  handleOpenProject,
  handleSaveProject,
  openProjectPath,
} from "../utils/projectFileActions";
import type { ImageShape } from "../types";

type MenuId = "file" | "edit" | "design" | "templates" | "view";

interface MenuItemDef {
  kind?: "item";
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}
interface MenuSepDef {
  kind: "sep";
}
interface MenuSubDef {
  kind: "submenu";
  label: string;
  items: MenuEntry[];
}
type MenuEntry = MenuItemDef | MenuSepDef | MenuSubDef;

const WORKSPACE_TABS = [
  { id: "design" as const, label: "Tasarım", icon: PenTool },
  { id: "printcut" as const, label: "Print & Cut", icon: Printer },
  { id: "craft" as const, label: "Paftalama & Craft", icon: Grid },
  { id: "send" as const, label: "Kesiciye Gönder", icon: Send },
];

export function CutCoreHeader() {
  const {
    activeWorkspaceTab,
    setActiveWorkspaceTab,
    shapes,
    workWidthMm,
    workHeightMm,
    selectedShapeIds,
    historyPast,
    historyFuture,
    clipboardShapes,
    recentProjects,
    clearRecentProjects,
    appSettings,
    setAppSettings,
    theme,
    setTheme,
    undo,
    redo,
    copySelected,
    pasteClipboard,
    duplicateSelected,
    deleteSelectedShape,
    selectAllShapes,
    groupSelected,
    ungroupSelected,
    toggleLockSelected,
    setArtLibraryModalOpen,
    setTextModalOpen,
    setTraceModalOpen,
    setCropImageShapeId,
    setEraseColorShapeId,
    setOffsetModalOpen,
    setBooleanModalOpen,
    setArrayWarpModalOpen,
    setThemeModalOpen,
    setAppSettingsModalOpen,
    resetWorkspaceLayout,
    pushToast,
  } = useAppStore();

  const isEn = appSettings.language === "en";
  const preset = getThemePreset(theme.presetId);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
        setOpenSub(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setOpenSub(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  const closeAll = () => {
    setOpenMenu(null);
    setOpenSub(null);
  };

  const runAction = (fn: () => void | Promise<unknown>) => {
    closeAll();
    void fn();
  };

  const hasSel = selectedShapeIds.length > 0;
  const selectedImages = shapes.filter(
    (s): s is ImageShape => s.type === "image" && selectedShapeIds.includes(s.id),
  );
  const hasSelectedImage = selectedImages.length > 0;
  const renderMode = appSettings.canvasRenderMode ?? "filled_smooth";

  const recentItems: MenuEntry[] =
    recentProjects.length === 0
      ? [{ label: "Henüz proje kaydı yok", disabled: true, onSelect: () => {} }]
      : [
          ...recentProjects.map((r) => ({
            label: r.name,
            onSelect: () => void openProjectPath(r.path),
          })),
          { kind: "sep" as const },
          {
            label: "Son Projeleri Temizle",
            danger: true,
            onSelect: () => clearRecentProjects(),
          },
        ];

  const menus: Array<{ id: MenuId; label: string; items: MenuEntry[] }> = [
    {
      id: "file",
      label: isEn ? "File" : "Dosya",
      items: [
        { label: "Yeni Çalışma Alanı", shortcut: "Ctrl+N", onSelect: handleNewWorkspace },
        { label: "Dosya / Proje Aç (.ccore / .lcore)...", shortcut: "Ctrl+O", onSelect: handleOpenProject },
        {
          label: "Görsel / Vektör İçe Aktar (PNG, JPG, SVG, DXF, PDF)...",
          onSelect: () => void handleImportAnyFile(),
        },
        { kind: "submenu", label: "Son Projeler", items: recentItems },
        { label: "Proje Kaydet (.ccore)", shortcut: "Ctrl+S", onSelect: handleSaveProject },
        { kind: "sep" },
        { label: "SVG Dışa Aktar", disabled: shapes.length === 0, onSelect: () => void handleExportSvgOrDxf("svg") },
        { label: "DXF Dışa Aktar", disabled: shapes.length === 0, onSelect: () => void handleExportSvgOrDxf("dxf") },
      ],
    },
    {
      id: "edit",
      label: isEn ? "Edit" : "Düzen",
      items: [
        { label: "Geri Al", shortcut: "Ctrl+Z", disabled: historyPast.length === 0, onSelect: undo },
        { label: "Yinele", shortcut: "Ctrl+Y", disabled: historyFuture.length === 0, onSelect: redo },
        { kind: "sep" },
        { label: "Kopyala", shortcut: "Ctrl+C", disabled: !hasSel, onSelect: copySelected },
        { label: "Yapıştır", shortcut: "Ctrl+V", disabled: clipboardShapes.length === 0, onSelect: pasteClipboard },
        { label: "Çoğalt", shortcut: "Ctrl+D", disabled: !hasSel, onSelect: duplicateSelected },
        { label: "Sil", shortcut: "Del", disabled: !hasSel, danger: true, onSelect: deleteSelectedShape },
        { kind: "sep" },
        { label: "Tümünü Seç", shortcut: "Ctrl+A", disabled: shapes.length === 0, onSelect: selectAllShapes },
        { label: "Grupla", shortcut: "Ctrl+G", disabled: selectedShapeIds.length < 2, onSelect: groupSelected },
        { label: "Grubu Çöz", shortcut: "Ctrl+U", disabled: !hasSel, onSelect: ungroupSelected },
        { label: "Kilitle / Aç", shortcut: "Ctrl+L", disabled: !hasSel, onSelect: toggleLockSelected },
      ],
    },
    {
      id: "design",
      label: isEn ? "Design" : "Tasarım",
      items: [
        { label: "Metin Oluştur", shortcut: "T", onSelect: () => setTextModalOpen(true) },
        { label: "Görselden SVG / Vektör Çıkar (Trace)...", onSelect: () => setTraceModalOpen(true) },
        {
          label: "Görseli Kırp (Crop)...",
          disabled: !hasSelectedImage,
          onSelect: () => {
            if (selectedImages[0]) setCropImageShapeId(selectedImages[0].id);
          },
        },
        {
          label: "Arka Plan Temizle (AI / Fırça / Sihirli Değnek)...",
          disabled: !hasSelectedImage,
          onSelect: () => {
            if (selectedImages[0]) setEraseColorShapeId(selectedImages[0].id);
          },
        },
        {
          label: "Sticker Konturu Oluştur (Kiss + Die)",
          disabled: !hasSelectedImage,
          onSelect: () => {
            void generateStickerContoursForImages(selectedImages, DEFAULT_STICKER_CONTOUR_OPTIONS).then((res) => {
              if (res.processedCount > 0) {
                pushToast("success", `${res.processedCount} görsel için Kiss + Die konturu oluşturuldu.`);
              } else if (res.firstError) {
                pushToast("error", `Sticker kontur hatası: ${res.firstError}`);
              }
            });
          },
        },
        { kind: "sep" },
        { label: "Ofset / Çoklu Kontur...", disabled: !hasSel, onSelect: () => setOffsetModalOpen(true) },
        { label: "Boolean Yardımcısı", shortcut: "Ctrl+B", disabled: selectedShapeIds.length < 2, onSelect: () => setBooleanModalOpen(true) },
        { label: "Dizi / Zarf / Perspektif / Blend...", disabled: !hasSel, onSelect: () => setArrayWarpModalOpen(true) },
        { kind: "sep" },
        { label: "Sanat Kütüphanesi", onSelect: () => setArtLibraryModalOpen(true) },
      ],
    },
    {
      id: "templates",
      label: isEn ? "Templates" : "Şablonlar",
      items: SIZING_TEMPLATES.map((tpl) => ({
        label: tpl.label,
        onSelect: () => {
          const sh = createSizingTemplateShape(
            createShapeId("tpl"),
            tpl.id,
            workWidthMm,
            workHeightMm,
          );
          if (sh) {
            useAppStore.getState().addShapes([sh], true);
            setActiveWorkspaceTab("design");
            pushToast("success", `Kılavuz şablonu eklendi (T1): ${tpl.label}`);
          }
        },
      })),
    },
    {
      id: "view",
      label: isEn ? "View" : "Görünüm",
      items: [
        { label: "Tel Kafes", checked: renderMode === "wireframe", onSelect: () => setAppSettings({ canvasRenderMode: "wireframe" }) },
        { label: "Dolu", checked: renderMode === "filled_smooth", onSelect: () => setAppSettings({ canvasRenderMode: "filled_smooth" }) },
        { label: "Opak", checked: renderMode === "filled_solid", onSelect: () => setAppSettings({ canvasRenderMode: "filled_solid" }) },
        { kind: "sep" },
        { label: "Tema & Görünüm Ayarları...", onSelect: () => setThemeModalOpen(true) },
        { label: "Program Ayarları...", shortcut: "Ctrl+,", onSelect: () => setAppSettingsModalOpen(true) },
        { label: "Araç Çubuğu Düzenini Sıfırla", onSelect: resetWorkspaceLayout },
      ],
    },
  ];

  const renderEntry = (entry: MenuEntry, idx: number, menuKey: string) => {
    if (entry.kind === "sep") {
      return <div key={`${menuKey}-sep-${idx}`} className="my-1 border-t border-border/70" />;
    }
    if (entry.kind === "submenu") {
      const subKey = `${menuKey}:${entry.label}`;
      const isOpen = openSub === subKey;
      return (
        <div
          key={subKey}
          className="relative"
          onMouseEnter={() => setOpenSub(subKey)}
          onMouseLeave={() => setOpenSub((cur) => (cur === subKey ? null : cur))}
        >
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left text-[12px] text-text hover:bg-accent/15 hover:text-accent flex items-center justify-between gap-4"
          >
            <span>{entry.label}</span>
            <ChevronRight className="w-3.5 h-3.5 opacity-70" />
          </button>
          {isOpen && (
            <div className="absolute left-full top-0 ml-0.5 min-w-[210px] rounded-lg border border-border bg-panel shadow-2xl py-1 z-50">
              {entry.items.map((sub, sIdx) => renderEntry(sub, sIdx, subKey))}
            </div>
          )}
        </div>
      );
    }
    return (
      <button
        key={`${menuKey}-${entry.label}-${idx}`}
        type="button"
        disabled={entry.disabled}
        onClick={() => runAction(entry.onSelect)}
        className={`w-full px-3 py-1.5 text-left text-[12px] flex items-center justify-between gap-5 disabled:opacity-40 disabled:pointer-events-none ${
          entry.danger ? "text-danger hover:bg-danger/15" : "text-text hover:bg-accent/15 hover:text-accent"
        }`}
      >
        <span className="flex items-center gap-2">
          <span className="w-3.5 inline-flex justify-center">
            {entry.checked ? <Check className="w-3.5 h-3.5 text-accent" /> : null}
          </span>
          <span>{entry.label}</span>
        </span>
        {entry.shortcut && <span className="text-[10px] font-mono text-muted">{entry.shortcut}</span>}
      </button>
    );
  };

  return (
    <header
      ref={barRef}
      className="h-11 shrink-0 bg-panel border-b border-border px-3 flex items-center justify-between gap-3 select-none z-40"
    >
      {/* Sol: CutCore Studio Logo + Kompakt Menüler */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-border shrink-0">
          <span className="w-7 h-7 rounded-lg bg-gradient-to-br from-violet-600 to-emerald-500 text-white flex items-center justify-center shadow-sm">
            <Scissors className="w-4 h-4" />
          </span>
          <div className="leading-none hidden sm:block">
            <div className="text-[12px] font-bold text-text tracking-tight">CutCore Studio</div>
            <div className="text-[9px] text-muted font-medium">Vinyl &amp; Print-Cut</div>
          </div>
        </div>

        <nav className="flex items-center gap-0.5">
          {menus.map((menu) => {
            const active = openMenu === menu.id;
            return (
              <div key={menu.id} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu(active ? null : menu.id)}
                  onMouseEnter={() => {
                    if (openMenu && openMenu !== menu.id) {
                      setOpenMenu(menu.id);
                      setOpenSub(null);
                    }
                  }}
                  className={`h-7 px-2 rounded-md text-[12px] transition-colors ${
                    active ? "bg-accent/15 text-accent font-medium" : "text-text/85 hover:bg-surface"
                  }`}
                >
                  {menu.label}
                </button>
                {active && (
                  <div className="absolute left-0 top-full mt-1 min-w-[235px] rounded-lg border border-border bg-panel shadow-2xl py-1 z-50">
                    {menu.items.map((entry, idx) => renderEntry(entry, idx, menu.id))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Orta: 4 Ana Stüdyo Sekmesi */}
      <div className="flex items-center p-0.5 rounded-lg bg-surface border border-border gap-0.5 shrink-0">
        {WORKSPACE_TABS.map((t) => {
          const Icon = t.icon;
          const active = activeWorkspaceTab === t.id;
          const activeCls =
            t.id === "send"
              ? "bg-emerald-600 text-white shadow-sm"
              : "bg-accent text-white shadow-sm";
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveWorkspaceTab(t.id)}
              className={`h-7 px-3 rounded-md text-[11px] font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                active ? activeCls : "text-muted hover:text-text hover:bg-panel/70"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Sağ: Hızlı Undo/Redo, Tema Geçişi & Mat Boyutu */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={historyPast.length === 0}
          onClick={undo}
          title="Geri Al (Ctrl+Z)"
          className="h-7 w-7 rounded-md border border-border bg-bg hover:bg-surface text-text flex items-center justify-center disabled:opacity-35"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={historyFuture.length === 0}
          onClick={redo}
          title="Yinele (Ctrl+Y)"
          className="h-7 w-7 rounded-md border border-border bg-bg hover:bg-surface text-text flex items-center justify-center disabled:opacity-35"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setTheme({ presetId: preset.isLight ? "workshop-dark" : "cutcore-studio" })}
          title={preset.isLight ? "Koyu temaya geç" : "Aydınlık Stüdyo temasına geç"}
          className="h-7 w-7 rounded-md border border-border bg-bg hover:bg-surface text-text flex items-center justify-center"
        >
          {preset.isLight ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        </button>
        <span className="h-7 px-2 rounded-md border border-border bg-surface text-[10px] font-mono text-muted flex items-center whitespace-nowrap">
          {Math.round(workWidthMm)}×{Math.round(workHeightMm)} mm
        </span>
      </div>
    </header>
  );
}
