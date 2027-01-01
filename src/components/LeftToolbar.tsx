import { type ReactNode, useEffect, useRef, useState } from "react";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import {
  Circle,
  CircuitBoard,
  Crosshair,
  FileUp,
  Hexagon,
  ImagePlus,
  Minus,
  MousePointer2,
  PaintBucket,
  PenTool,
  Pencil,
  Ruler,
  Scissors,
  Slice,
  Square,
  Trash2,
  Type,
  Waypoints,
} from "lucide-react";
import {
  createShapeId,
  defaultLayers,
  matchOrCreateLayer,
  useAppStore,
} from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import { IMAGE_EXTS, importImagePathToCanvas } from "../utils/projectFileActions";
import type { ImageShape, ImportedVectorPath, ToolMode, VectorShape } from "../types";
import { getSelectionBounds } from "../utils/cadGeometry";
import { roundMm } from "../utils/coords";

interface ToolItem {
  id: ToolMode;
  label: string;
  shortLabel: string;
  shortcut: string;
  icon: ReactNode;
  activeClass?: string;
}

/** LightBurn tarzı bağımsız köşe yarıçap (Radius) özel SVG ikonu */
function RadiusCornerIcon() {
  return (
    <svg viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 16V10a6 6 0 0 1 6-6h6" stroke="#F59E0B" />
      <path d="M4 4h4M4 4v4" strokeDasharray="1.8 1.8" opacity="0.55" />
      <circle cx="4" cy="4" r="1.1" fill="currentColor" stroke="none" opacity="0.5" />
      <text x="10.2" y="16.5" fontSize="7.5" fontWeight="700" fill="currentColor" stroke="none">
        R
      </text>
    </svg>
  );
}

/** LightBurn tarzı nesne başlangıç noktası & yön oku özel SVG ikonu */
function StartPointIcon() {
  return (
    <svg viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 14.5C7 14.5 9.5 11.5 15.5 6" stroke="#10B981" />
      <path d="M11.5 5.5H16V10" stroke="#10B981" />
      <circle cx="4.5" cy="14.5" r="2.6" fill="#10B981" stroke="#FFFFFF" strokeWidth="0.9" />
    </svg>
  );
}

/** LightBurn tarzı Yay (Arc) çizim özel SVG ikonu */
function ArcToolIcon() {
  return (
    <svg viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 15A11 11 0 0 1 16 5" />
      <circle cx="4" cy="15" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="16" cy="5" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.5" fill="var(--lc-accent)" stroke="none" />
    </svg>
  );
}

const SELECT_TOOL: ToolItem = {
  id: "select",
  label: "Seçim / Marquee",
  shortLabel: "Seç",
  shortcut: "V",
  icon: <MousePointer2 className="w-4 h-4" />,
};

interface ToolGroup {
  id: string;
  label: string;
  shortLabel: string;
  items: ToolItem[];
}

const TOOL_GROUPS: ToolGroup[] = [
  {
    id: "shapes",
    label: "Şekiller (Kare / Daire / Çokgen)",
    shortLabel: "Şekiller",
    items: [
      { id: "rect", label: "Dikdörtgen", shortLabel: "Kare", shortcut: "R", icon: <Square className="w-4 h-4" /> },
      { id: "circle", label: "Daire / Elips", shortLabel: "Daire", shortcut: "C", icon: <Circle className="w-4 h-4" /> },
      { id: "polygon", label: "Çokgen / Yıldız", shortLabel: "Çokgen", shortcut: "G", icon: <Hexagon className="w-4 h-4" /> },
    ],
  },
  {
    id: "draw",
    label: "Çizim & Eğriler",
    shortLabel: "Çizim",
    items: [
      { id: "pen", label: "Kalem / Bezier", shortLabel: "Kalem", shortcut: "P", icon: <PenTool className="w-4 h-4" /> },
      { id: "freehand", label: "Serbest Çizim (Otomatik Bézier)", shortLabel: "Serbest", shortcut: "H", icon: <Pencil className="w-4 h-4" /> },
      { id: "line", label: "Çizgi", shortLabel: "Çizgi", shortcut: "L", icon: <Minus className="w-4 h-4" /> },
      { id: "arc", label: "Yay (Arc)", shortLabel: "Yay", shortcut: "A", icon: <ArcToolIcon /> },
    ],
  },
];

const EDIT_TOOL_GROUPS: ToolGroup[] = [
  {
    id: "path_edit",
    label: "Yol & Düğüm Araçları",
    shortLabel: "Yol",
    items: [
      { id: "edit_nodes", label: "Düğüm Düzenleme", shortLabel: "Düğüm", shortcut: "N", icon: <Waypoints className="w-4 h-4" /> },
      {
        id: "radius",
        label: "Köşe Radius (Bağımsız)",
        shortLabel: "Radius",
        shortcut: "F",
        icon: <RadiusCornerIcon />,
        activeClass: "bg-amber-500/20 border-amber-500 text-amber-400",
      },
      {
        id: "start_point",
        label: "Başlangıç Noktası",
        shortLabel: "Başl.",
        shortcut: "O",
        icon: <StartPointIcon />,
        activeClass: "bg-emerald-500/20 border-emerald-500 text-emerald-400",
      },
      {
        id: "tabs",
        label: "Manuel Sekme (Köprü)",
        shortLabel: "Sekme",
        shortcut: "B",
        icon: (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 16h6" />
            <path d="M16 16h6" />
            <path d="M8 16a4 4 0 0 1 8 0" />
            <circle cx="12" cy="8" r="2" fill="currentColor" stroke="none" />
          </svg>
        ),
        activeClass: "bg-orange-500/20 border-orange-500 text-orange-400",
      },
    ],
  },
];

const STANDALONE_EDIT_TOOLS: ToolItem[] = [
  {
    id: "virtual_delete",
    label: "Sanal Segment Sil (Corel X)",
    shortLabel: "SegSil",
    shortcut: "X",
    icon: <Scissors className="w-4 h-4" />,
    activeClass: "bg-red-500/20 border-red-500 text-red-400",
  },
  {
    id: "knife",
    label: "Bıçak / Çizgiyle Böl",
    shortLabel: "Bıçak",
    shortcut: "Q",
    icon: <Slice className="w-4 h-4" />,
    activeClass: "bg-rose-500/20 border-rose-500 text-rose-400",
  },
  {
    id: "smart_fill",
    label: "Akıllı Dolgu (Kapalı Bölge Çıkar)",
    shortLabel: "Dolgu",
    shortcut: "U",
    icon: <PaintBucket className="w-4 h-4" />,
    activeClass: "bg-cyan-500/20 border-cyan-500 text-cyan-400",
  },
  { id: "measure", label: "Ölçüm / Cetvel", shortLabel: "Ölçüm", shortcut: "M", icon: <Ruler className="w-4 h-4" /> },
  { id: "laser_pos", label: "Lazeri Taşı (Tıkla)", shortLabel: "Taşı", shortcut: "K", icon: <Crosshair className="w-4 h-4" /> },
];

const ALL_TOOL_GROUPS: ToolGroup[] = [...TOOL_GROUPS, ...EDIT_TOOL_GROUPS];

export function LeftToolbar({
  orientation = "vertical",
}: {
  orientation?: "horizontal" | "vertical";
} = {}) {
  const isHoriz = orientation === "horizontal";
  const [busyImport, setBusyImport] = useState(false);
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [lastToolByGroup, setLastToolByGroup] = useState<Record<string, ToolMode>>({
    shapes: "rect",
    draw: "pen",
    path_edit: "edit_nodes",
  });
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLElement | null>(null);

  const {
    activeTool,
    setActiveTool,
    radiusToolMm,
    setRadiusToolMm,
    appSettings,
    selectedShapeIds,
    deleteSelectedShape,
    workWidthMm,
    workHeightMm,
    addLayer,
    addShape,
    addShapes,
    replaceShapesWithImport,
    openPcbWizard,
    pushToast,
  } = useAppStore();

  const askReplaceOrAppend = async (): Promise<boolean> => {
    if (useAppStore.getState().shapes.length === 0) return true;
    return confirm(
      "Tuvalde mevcut nesneler var. Mevcut tuvali temizleyip yalnızca bu yeni dosyayı mı açmak istersiniz?\n\n(Hayır seçerseniz mevcut tasarımın yanına eklenir.)",
      {
        title: "Yeni Dosya İçe Aktar",
        kind: "info",
        okLabel: "Evet, Temizleyip Aç",
        cancelLabel: "Hayır, Yanına Ekle",
      },
    );
  };

  const computePlacementOrigin = (
    itemW: number,
    itemH: number,
    replace: boolean,
  ): { x: number; y: number } => {
    const centeredX = Math.max(0, roundMm((workWidthMm - itemW) / 2));
    const centeredY = Math.max(0, roundMm((workHeightMm - itemH) / 2));
    if (replace) return { x: centeredX, y: centeredY };

    const bounds = getSelectionBounds(useAppStore.getState().shapes);
    if (!bounds) return { x: centeredX, y: centeredY };

    const gapMm = 10;
    const nextX = roundMm(bounds.maxX + gapMm);
    if (nextX + itemW <= workWidthMm) {
      return { x: nextX, y: Math.max(0, roundMm(bounds.minY)) };
    }
    const nextY = roundMm(bounds.maxY + gapMm);
    if (nextY + itemH <= workHeightMm) {
      return { x: Math.max(0, roundMm(bounds.minX)), y: nextY };
    }
    return { x: nextX, y: Math.max(0, roundMm(bounds.minY)) };
  };

  const handleImportVector = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Vektör / Görsel / Proje Dosyası İçe Aktar",
        filters: [
          {
            name: "Tüm Desteklenen (SVG, DXF, JPG, PNG, LBRN2, PDF, AI, PLT, G-code)",
            extensions: [
              "svg",
              "dxf",
              "png",
              "jpg",
              "jpeg",
              "webp",
              "bmp",
              "tif",
              "tiff",
              "gif",
              "lbrn",
              "lbrn2",
              "pdf",
              "ai",
              "plt",
              "hpgl",
              "nc",
              "gcode",
              "gc",
              "tap",
            ],
          },
          {
            name: "Görsel (PNG / JPG / WebP / BMP)",
            extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif"],
          },
          { name: "SVG / DXF", extensions: ["svg", "dxf"] },
          { name: "LightBurn (.lbrn / .lbrn2)", extensions: ["lbrn", "lbrn2"] },
          { name: "PDF / Adobe Illustrator (.pdf / .ai)", extensions: ["pdf", "ai"] },
          { name: "HPGL / PLT (.plt / .hpgl)", extensions: ["plt", "hpgl"] },
          { name: "G-code (.nc / .gcode / .tap)", extensions: ["nc", "gcode", "gc", "tap"] },
        ],
      });
      if (!selected || typeof selected !== "string") return;

      const replace = await askReplaceOrAppend();
      const ext = selected.split(".").pop()?.toLowerCase() ?? "";
      if (IMAGE_EXTS.has(ext)) {
        setBusyImport(true);
        await importImagePathToCanvas(selected, replace);
        return;
      }

      setBusyImport(true);
      const result = await tauriApi.importVectorFile(selected);

      const baseLayers = replace
        ? defaultLayers.map((l) => ({ ...l }))
        : [...useAppStore.getState().layers];
      const extraLayers: typeof baseLayers = [];
      const groups = new Map<string, ImportedVectorPath[]>();
      const pushLayer = (newLayer: (typeof baseLayers)[number]) => {
        baseLayers.push(newLayer);
        extraLayers.push(newLayer);
      };

      // .lbrn2 gibi kaynaklardan gelen tam katman ayarlarını uygula
      for (const meta of result.importedLayers ?? []) {
        const existing = baseLayers.find(
          (l) => l.name.trim().toLowerCase() === meta.name.trim().toLowerCase(),
        );
        if (existing) {
          existing.mode = meta.mode;
          existing.speedMmMin = meta.speedMmMin;
          existing.powerPercent = meta.powerPercent;
          existing.passes = meta.passes;
          existing.lineIntervalMm = meta.lineIntervalMm;
          existing.kerfOffsetMm = meta.kerfOffsetMm;
          existing.airAssist = meta.airAssist;
          existing.output = meta.output;
          existing.color = meta.colorHex;
        } else {
          pushLayer({
            id: `layer-imp-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            name: meta.name,
            color: meta.colorHex,
            swatchColor: meta.colorHex,
            mode: meta.mode,
            speedMmMin: meta.speedMmMin,
            powerPercent: meta.powerPercent,
            passes: meta.passes,
            visible: true,
            output: meta.output,
            lineIntervalMm: meta.lineIntervalMm,
            fillAngleDeg: 0,
            crossHatch: false,
            kerfOffsetMm: meta.kerfOffsetMm,
            cutDirection: "auto",
            tabsEnabled: false,
            tabSpacingMm: 20,
            tabSizeMm: 1.5,
            overcutMm: 0,
            leadInMm: 0,
            leadAngleDeg: 45,
            airAssist: meta.airAssist,
            constantPower: false,
            zStepPerPassMm: 0,
          });
        }
      }

      for (const path of result.paths) {
        const lid = matchOrCreateLayer(baseLayers, path.colorHex, path.layerName, pushLayer);
        const list = groups.get(lid);
        if (list) list.push(path);
        else groups.set(lid, [path]);
      }

      const { x: baseX, y: baseY } = computePlacementOrigin(
        result.widthMm,
        result.heightMm,
        replace,
      );

      const shapesToAdd: (VectorShape | ImageShape)[] = [];
      for (const [layerId, paths] of groups.entries()) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of paths) {
          for (const [px, py] of p.points) {
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
          }
        }
        if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue;

        const w = Math.max(0.5, roundMm(maxX - minX));
        const h = Math.max(0.5, roundMm(maxY - minY));
        shapesToAdd.push({
          id: createShapeId("vec"),
          type: "vector",
          layerId,
          x: roundMm(baseX + minX),
          y: roundMm(baseY + minY),
          width: w,
          height: h,
          rotation: 0,
          origWidth: w,
          origHeight: h,
          paths: paths.map((p) => ({
            closed: p.closed,
            points: p.points.map(([px, py]) => [px - minX, py - minY] as [number, number]),
          })),
        });
      }

      // Gömülü .lbrn2 Bitmap görsellerini işle ve ekle
      for (const bmp of result.importedImages ?? []) {
        const lid = matchOrCreateLayer(baseLayers, bmp.colorHex, bmp.layerName, pushLayer);
        const id = createShapeId("img");
        try {
          const raw = await tauriApi.readImageMetadataAndPreview(bmp.filePath, 1600);
          shapesToAdd.push({
            id,
            type: "image",
            layerId: lid,
            x: roundMm(baseX + bmp.x),
            y: roundMm(baseY + bmp.y),
            width: roundMm(bmp.width),
            height: roundMm(bmp.height),
            rotation: roundMm(bmp.rotation),
            filePath: bmp.filePath,
            previewDataUrl: raw.previewDataUrl,
            originalPreviewDataUrl: raw.previewDataUrl,
            dpi: bmp.dpi || 254,
            mode: "floyd_steinberg",
            brightness: 0,
            contrast: 0,
            invert: false,
            gamma: 1.0,
            enhanceAmount: 0.0,
            minPower: 0,
            maxPower: 60,
            overscanMm: 3,
            naturalWidth: raw.naturalWidth,
            naturalHeight: raw.naturalHeight,
          });
        } catch (err) {
          pushToast("warning", `Gömülü görsel işlenemedi: ${errorToText(err)}`);
        }
      }

      if (replace) {
        replaceShapesWithImport(shapesToAdd, extraLayers);
      } else {
        for (const l of extraLayers) {
          addLayer(l);
        }
        addShapes(shapesToAdd, true);
      }
      setActiveTool("select");

      const imgCount = (result.importedImages ?? []).length;
      pushToast(
        "success",
        imgCount > 0
          ? `${result.paths.length} yol ve ${imgCount} görsel içe aktarıldı (${result.widthMm.toFixed(1)}×${result.heightMm.toFixed(1)} mm).`
          : `${result.paths.length} vektör yolu içe aktarıldı (${result.widthMm.toFixed(1)}×${result.heightMm.toFixed(1)} mm).`,
      );
      for (const warn of result.warnings) {
        pushToast("warning", warn);
      }
    } catch (err) {
      pushToast("error", `Vektör içe aktarma hatası: ${errorToText(err)}`);
    } finally {
      setBusyImport(false);
    }
  };

  const handleImportImage = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Görsel İçe Aktar (PNG / JPG)",
        filters: [
          { name: "Görsel Dosyaları", extensions: ["png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff", "gif"] },
        ],
      });
      if (!selected || typeof selected !== "string") return;

      const replace = await askReplaceOrAppend();

      setBusyImport(true);
      const id = createShapeId("img");
      const defaultWidthMm = Math.min(80, workWidthMm * 0.4);
      const dpi = 254;
      const mode = "floyd_steinberg" as const;
      const raw = await tauriApi.readImageMetadataAndPreview(selected, 1600);
      const naturalWidth = raw.naturalWidth;
      const naturalHeight = raw.naturalHeight;
      const targetWidthMm = defaultWidthMm;
      const targetHeightMm =
        raw.naturalWidth > 0 ? defaultWidthMm * (raw.naturalHeight / raw.naturalWidth) : defaultWidthMm;
      const previewDataUrl = raw.previewDataUrl;
      const originalPreviewDataUrl = raw.previewDataUrl;
      const infoText = `Renkli görsel eklendi (${raw.naturalWidth}×${raw.naturalHeight} px`;

      const { x, y } = computePlacementOrigin(
        targetWidthMm,
        targetHeightMm,
        replace,
      );

      const imageShape: ImageShape = {
        id,
        type: "image",
        layerId: "layer-engrave",
        x,
        y,
        width: roundMm(targetWidthMm),
        height: roundMm(targetHeightMm),
        rotation: 0,
        filePath: selected,
        previewDataUrl,
        originalPreviewDataUrl,
        naturalWidth,
        naturalHeight,
        dpi,
        mode,
        brightness: 0,
        contrast: 0,
        invert: false,
        minPower: 0,
        maxPower: 80,
        overscanMm: 3,
      };

      if (replace) {
        replaceShapesWithImport([imageShape]);
      } else {
        addShape(imageShape);
      }
      setActiveTool("select");
      pushToast(
        "success",
        `${infoText}, ${imageShape.width}×${imageShape.height} mm).`,
      );
    } catch (err) {
      pushToast("error", `Görsel içe aktarma hatası: ${errorToText(err)}`);
    } finally {
      setBusyImport(false);
    }
  };

  const handleImportPcb = async () => {
    try {
      const selected = await open({
        multiple: true,
        title: "Gerber / PCB Paketi İçe Aktar (ZIP, .gbr, .drl)",
        filters: [
          {
            name: "PCB / Gerber / Excellon",
            extensions: [
              "zip", "gbr", "gtl", "gbl", "gts", "gbs", "gto", "gbo",
              "gm1", "gko", "drl", "xln", "exc",
            ],
          },
          { name: "ZIP Arşivi", extensions: ["zip"] },
        ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;

      setBusyImport(true);
      const pkg = await tauriApi.inspectPcbPackage(paths);
      openPcbWizard(pkg, paths);
    } catch (err) {
      pushToast("error", `PCB paketi okunamadı: ${errorToText(err)}`);
    } finally {
      setBusyImport(false);
    }
  };

  const showLabels = appSettings.showToolbarLabels;

  // Klavye kısayolu ile araç değiştiğinde ilgili grup ikonunu güncelle
  useEffect(() => {
    for (const grp of ALL_TOOL_GROUPS) {
      if (grp.items.some((item) => item.id === activeTool)) {
        setLastToolByGroup((prev) =>
          prev[grp.id] === activeTool ? prev : { ...prev, [grp.id]: activeTool },
        );
        break;
      }
    }
  }, [activeTool]);

  // Dışarı tıklama veya Escape ile açık alt menüyü kapat
  useEffect(() => {
    if (!openGroupId) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (flyoutRef.current?.contains(target) || toolbarRef.current?.contains(target)) {
        return;
      }
      setOpenGroupId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenGroupId(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openGroupId]);

  const toggleGroupFlyout = (groupId: string, btnEl: HTMLButtonElement) => {
    if (openGroupId === groupId) {
      setOpenGroupId(null);
      return;
    }
    const rect = btnEl.getBoundingClientRect();
    const estW = 240;
    const estH = 56;
    if (isHoriz) {
      setFlyoutPos({
        top: Math.max(8, Math.min(window.innerHeight - estH, rect.bottom + 6)),
        left: Math.max(8, Math.min(window.innerWidth - estW, rect.left)),
      });
    } else {
      setFlyoutPos({
        top: Math.max(8, Math.min(window.innerHeight - estH, rect.top)),
        left: Math.max(8, Math.min(window.innerWidth - estW, rect.right + 6)),
      });
    }
    setOpenGroupId(groupId);
  };

  const renderToolBtn = (tool: ToolItem) => {
    const active = activeTool === tool.id;
    return (
      <button
        key={tool.id}
        type="button"
        onClick={() => {
          setActiveTool(tool.id);
          setOpenGroupId(null);
        }}
        title={`${tool.label} (${tool.shortcut})`}
        className={`lc-tool-btn rounded-md flex flex-col items-center justify-center border transition-colors ${
          showLabels ? "px-1 py-0.5" : ""
        } ${
          active
            ? (tool.activeClass ?? "bg-accent/20 border-accent text-accent")
            : "bg-surface border-border text-muted hover:text-text hover:border-muted"
        }`}
      >
        {tool.icon}
        {showLabels && <span className="text-[9px] leading-tight mt-0.5 whitespace-nowrap">{tool.shortLabel}</span>}
      </button>
    );
  };

  const renderGroupTrigger = (group: ToolGroup) => {
    const lastId = lastToolByGroup[group.id] ?? group.items[0].id;
    const currentTool = group.items.find((i) => i.id === lastId) ?? group.items[0];
    const groupActive = group.items.some((i) => i.id === activeTool);
    const isOpen = openGroupId === group.id;
    return (
      <button
        key={group.id}
        type="button"
        onClick={(e) => toggleGroupFlyout(group.id, e.currentTarget)}
        title={`${group.label} — Alt araçlar için tıklayın (Aktif: ${currentTool.label} · ${currentTool.shortcut})`}
        className={`relative lc-tool-btn rounded-md flex flex-col items-center justify-center border transition-colors ${
          showLabels ? "px-1 py-0.5" : ""
        } ${
          groupActive
            ? (currentTool.activeClass ?? "bg-accent/20 border-accent text-accent")
            : isOpen
              ? "bg-surface border-accent text-accent"
              : "bg-surface border-border text-muted hover:text-text hover:border-muted"
        }`}
      >
        {currentTool.icon}
        {showLabels && (
          <span className="text-[9px] leading-tight mt-0.5 whitespace-nowrap">
            {currentTool.shortLabel}
          </span>
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0.5 bottom-0.5 w-0 h-0 border-l-[5px] border-l-transparent border-b-[5px] border-b-current opacity-65"
        />
      </button>
    );
  };

  const activeFlyoutGroup = ALL_TOOL_GROUPS.find((g) => g.id === openGroupId) ?? null;

  const divider = (
    <div
      className={
        isHoriz ? "h-5 border-l border-border mx-0.5 shrink-0" : "w-7 border-t border-border my-0.5 shrink-0"
      }
    />
  );

  return (
    <aside
      ref={toolbarRef}
      style={{
        width: isHoriz ? undefined : "var(--lc-tool-bar-w)",
        height: isHoriz ? "var(--lc-tool-bar-h)" : undefined,
      }}
      className={`shrink-0 bg-panel flex items-center gap-1 ${
        isHoriz
          ? "px-1.5 flex-row min-w-max"
          : "py-1.5 flex-col overflow-y-auto"
      }`}
    >
      <div className={`flex items-center gap-1 ${isHoriz ? "flex-row" : "flex-col"}`}>
        {renderToolBtn(SELECT_TOOL)}
        {TOOL_GROUPS.map(renderGroupTrigger)}

        <button
          type="button"
          onClick={() => {
            setActiveTool("text");
            setOpenGroupId(null);
          }}
          title="Canlı Metin Aracı — Tuvale tıkla ve doğrudan yaz (T)"
          className={`lc-tool-btn rounded-md flex flex-col items-center justify-center border transition-colors ${
            activeTool === "text"
              ? "bg-accent border-accent text-white shadow-sm"
              : "bg-surface border-border text-text hover:text-accent hover:border-accent"
          } ${showLabels ? "px-1 py-0.5" : ""}`}
        >
          <Type className="w-4 h-4" />
          {showLabels && <span className="text-[9px] leading-tight mt-0.5">Metin</span>}
        </button>

        {divider}

        {EDIT_TOOL_GROUPS.map(renderGroupTrigger)}
        {STANDALONE_EDIT_TOOLS.map(renderToolBtn)}

        {activeTool === "radius" && (
          <label
            title="Bağımsız Köşe Yarıçapı (mm)"
            className={`flex items-center gap-0.5 ${isHoriz ? "ml-0.5" : "flex-col mt-0.5"}`}
          >
            <span className="text-[9px] font-mono text-amber-400 leading-none">R</span>
            <input
              type="number"
              min={0.2}
              max={200}
              step={0.5}
              value={radiusToolMm}
              onChange={(e) => setRadiusToolMm(Math.max(0.2, Number(e.target.value) || 0.2))}
              className={`${
                isHoriz ? "w-12" : "w-10"
              } h-6 bg-bg border border-amber-500/60 rounded px-1 text-center font-mono text-[10px] text-text focus:outline-none focus:border-amber-400`}
            />
          </label>
        )}

        {divider}

        <button
          type="button"
          disabled={busyImport}
          onClick={(e) => toggleGroupFlyout("import", e.currentTarget)}
          title="İçe Aktar (SVG/DXF, Resim, PCB/Gerber) — Alt menü için tıklayın"
          className={`relative lc-tool-btn rounded-md flex flex-col items-center justify-center border transition-colors disabled:opacity-40 ${
            openGroupId === "import"
              ? "bg-surface border-accent text-accent"
              : "bg-surface border-border text-text hover:text-accent hover:border-accent"
          } ${showLabels ? "px-1 py-0.5" : ""}`}
        >
          <FileUp className="w-4 h-4" />
          {showLabels && <span className="text-[9px] leading-tight mt-0.5 whitespace-nowrap">İçe Al</span>}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-0.5 bottom-0.5 w-0 h-0 border-l-[5px] border-l-transparent border-b-[5px] border-b-current opacity-65"
          />
        </button>

        {divider}

        <button
          type="button"
          onClick={() => {
            setOpenGroupId(null);
            deleteSelectedShape();
          }}
          disabled={selectedShapeIds.length === 0}
          title="Seçili nesneyi sil (Delete)"
          className={`lc-tool-btn rounded-md flex flex-col items-center justify-center border bg-surface border-border text-muted hover:text-danger hover:border-danger/60 disabled:opacity-35 ${
            showLabels ? "px-1 py-0.5" : ""
          }`}
        >
          <Trash2 className="w-4 h-4" />
          {showLabels && <span className="text-[9px] leading-tight mt-0.5">Sil</span>}
        </button>
      </div>

      {/* Tek Satır Yüzen Alt Araç Menüsü (Flyout) */}
      {(activeFlyoutGroup || openGroupId === "import") && (
        <div
          ref={flyoutRef}
          style={{ top: flyoutPos.top, left: flyoutPos.left }}
          className="fixed z-50 rounded-lg bg-panel border border-border shadow-2xl p-1 flex flex-row items-center gap-1"
        >
          {activeFlyoutGroup &&
            activeFlyoutGroup.items.map((item) => {
              const active = activeTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTool(item.id);
                    setOpenGroupId(null);
                  }}
                  title={`${item.label} (${item.shortcut})`}
                  className={`h-9 px-2 rounded-md border flex flex-row items-center gap-1.5 text-[11px] whitespace-nowrap transition-colors ${
                    active
                      ? (item.activeClass ?? "bg-accent/20 border-accent text-accent font-medium")
                      : "bg-surface border-border text-text hover:border-accent hover:text-accent"
                  }`}
                >
                  {item.icon}
                  <span>{item.shortLabel}</span>
                  <span className="text-[9px] font-mono opacity-60">{item.shortcut}</span>
                </button>
              );
            })}
          {openGroupId === "import" && (
            <>
              <button
                type="button"
                disabled={busyImport}
                onClick={() => {
                  setOpenGroupId(null);
                  void handleImportVector();
                }}
                title="SVG / DXF / LBRN2 / PDF / AI / PLT / G-code İçe Aktar"
                className="h-9 px-2 rounded-md border bg-surface border-border text-text hover:border-accent hover:text-accent flex items-center gap-1.5 text-[11px] whitespace-nowrap disabled:opacity-40"
              >
                <FileUp className="w-4 h-4" />
                <span>Vektör</span>
              </button>
              <button
                type="button"
                disabled={busyImport}
                onClick={() => {
                  setOpenGroupId(null);
                  void handleImportImage();
                }}
                title="Görsel (PNG/JPG) İçe Aktar"
                className="h-9 px-2 rounded-md border bg-surface border-border text-text hover:border-accent hover:text-accent flex items-center gap-1.5 text-[11px] whitespace-nowrap disabled:opacity-40"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Resim</span>
              </button>
              <button
                type="button"
                disabled={busyImport}
                onClick={() => {
                  setOpenGroupId(null);
                  void handleImportPcb();
                }}
                title="Gerber / PCB (ZIP, .gbr, .drl) İçe Aktar"
                className="h-9 px-2 rounded-md border bg-surface border-border text-text hover:border-accent hover:text-accent flex items-center gap-1.5 text-[11px] whitespace-nowrap disabled:opacity-40"
              >
                <CircuitBoard className="w-4 h-4" />
                <span>PCB</span>
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
