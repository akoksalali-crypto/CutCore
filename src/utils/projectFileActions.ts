import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import {
  createShapeId,
  defaultLayers,
  matchOrCreateLayer,
  useAppStore,
} from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import type { ImageShape, ImportedVectorPath, VectorShape } from "../types";
import { getSelectionBounds } from "./cadGeometry";
import { roundMm } from "./coords";
import {
  exportShapesToDxf,
  exportShapesToSvg,
  parseProject,
  serializeProject,
} from "./exporters";

export const PROJECT_EXTS = new Set(["ccore", "lcore", "json"]);
export const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff", "gif"]);
export const VECTOR_EXTS = new Set([
  "svg",
  "dxf",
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
]);
export const PCB_EXTS = new Set([
  "zip",
  "gbr",
  "ger",
  "drl",
  "xln",
  "gtl",
  "gbl",
  "gts",
  "gbs",
  "gto",
  "gbo",
  "gko",
  "gm1",
]);

function fileExt(path: string): string {
  return path.split(".").pop()?.toLowerCase() ?? "";
}

function computeSmartOrigin(
  itemW: number,
  itemH: number,
  replace: boolean,
): { x: number; y: number } {
  const s = useAppStore.getState();
  if (replace || s.shapes.length === 0) {
    return {
      x: Math.max(0, roundMm((s.workWidthMm - itemW) / 2)),
      y: Math.max(0, roundMm((s.workHeightMm - itemH) / 2)),
    };
  }
  const bounds = getSelectionBounds(s.shapes);
  if (!bounds) {
    return { x: 10, y: 10 };
  }
  const gapMm = 10;
  const nextX = roundMm(bounds.maxX + gapMm);
  if (nextX + itemW <= s.workWidthMm) {
    return { x: nextX, y: Math.max(0, roundMm(bounds.minY)) };
  }
  const nextY = roundMm(bounds.maxY + gapMm);
  if (nextY + itemH <= s.workHeightMm) {
    return { x: Math.max(0, roundMm(bounds.minX)), y: nextY };
  }
  return { x: nextX, y: Math.max(0, roundMm(bounds.minY)) };
}

export async function importImagePathToCanvas(
  filePath: string,
  replace = false,
): Promise<boolean> {
  const s = useAppStore.getState();
  try {
    const id = createShapeId("img");
    const defaultWidthMm = Math.min(80, s.workWidthMm * 0.4);
    const dpi = 254;
    const mode = "floyd_steinberg" as const;
    const raw = await tauriApi.readImageMetadataAndPreview(filePath, 1600);
    const naturalWidth = raw.naturalWidth;
    const naturalHeight = raw.naturalHeight;
    const targetWidthMm = defaultWidthMm;
    const targetHeightMm =
      raw.naturalWidth > 0 ? defaultWidthMm * (raw.naturalHeight / raw.naturalWidth) : defaultWidthMm;
    const previewDataUrl = raw.previewDataUrl;
    const originalPreviewDataUrl = raw.previewDataUrl;
    const infoText = `Renkli görsel eklendi (${raw.naturalWidth}×${raw.naturalHeight} px`;

    const { x, y } = computeSmartOrigin(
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
      filePath,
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
      s.replaceShapesWithImport([imageShape]);
    } else {
      s.addShape(imageShape);
    }
    s.setActiveTool("select");
    s.pushToast(
      "success",
      `${infoText}, ${imageShape.width}×${imageShape.height} mm).`,
    );
    return true;
  } catch (err) {
    s.pushToast("error", `Görsel içe aktarma hatası: ${errorToText(err)}`);
    return false;
  }
}

export async function importVectorPathToCanvas(
  filePath: string,
  replace = false,
): Promise<boolean> {
  const s = useAppStore.getState();
  try {
    const result = await tauriApi.importVectorFile(filePath);
    const baseLayers = replace
      ? defaultLayers.map((l) => ({ ...l }))
      : [...useAppStore.getState().layers];
    const extraLayers: typeof baseLayers = [];
    const groups = new Map<string, ImportedVectorPath[]>();
    const pushLayer = (newLayer: (typeof baseLayers)[number]) => {
      baseLayers.push(newLayer);
      extraLayers.push(newLayer);
    };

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

    const { x: baseX, y: baseY } = computeSmartOrigin(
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
        s.pushToast("warning", `Gömülü görsel işlenemedi: ${errorToText(err)}`);
      }
    }

    if (replace) {
      s.replaceShapesWithImport(shapesToAdd, extraLayers);
    } else {
      for (const l of extraLayers) s.addLayer(l);
      s.addShapes(shapesToAdd, true);
    }
    s.setActiveTool("select");

    const imgCount = (result.importedImages ?? []).length;
    s.pushToast(
      "success",
      imgCount > 0
        ? `${result.paths.length} yol ve ${imgCount} görsel içe aktarıldı (${result.widthMm.toFixed(1)}×${result.heightMm.toFixed(1)} mm).`
        : `${result.paths.length} vektör yolu içe aktarıldı (${result.widthMm.toFixed(1)}×${result.heightMm.toFixed(1)} mm).`,
    );
    for (const warn of result.warnings) s.pushToast("warning", warn);
    return true;
  } catch (err) {
    s.pushToast("error", `Vektör içe aktarma hatası: ${errorToText(err)}`);
    return false;
  }
}

async function routeSelectedFile(filePath: string): Promise<void> {
  const s = useAppStore.getState();
  const ext = fileExt(filePath);
  if (PROJECT_EXTS.has(ext)) {
    await openProjectPath(filePath);
  } else if (IMAGE_EXTS.has(ext)) {
    await importImagePathToCanvas(filePath, false);
  } else if (VECTOR_EXTS.has(ext)) {
    await importVectorPathToCanvas(filePath, false);
  } else if (PCB_EXTS.has(ext)) {
    const pkg = await tauriApi.inspectPcbPackage([filePath]);
    s.openPcbWizard(pkg, [filePath]);
  } else {
    s.pushToast("warning", `Desteklenmeyen dosya türü: .${ext}`);
  }
}

export async function handleNewWorkspace(): Promise<void> {
  const s = useAppStore.getState();
  if (s.shapes.length > 0) {
    const ok = await confirm(
      "Mevcut çalışma alanı temizlenecek ve yeni boş bir tuval açılacak. Devam etmek istiyor musunuz?",
      { title: "Yeni Çalışma Alanı", kind: "warning" },
    );
    if (!ok) return;
  }
  s.resetWorkspace();
  s.pushToast("info", "Yeni çalışma alanı açıldı.");
}

export async function openProjectPath(filePath: string): Promise<boolean> {
  const s = useAppStore.getState();
  try {
    const loaded = await tauriApi.loadLcoreProject(filePath);
    const proj = parseProject(loaded.manifestJson);
    const remappedShapes = await Promise.all(
      proj.shapes.map(async (sh) => {
        if (sh.type !== "image") return sh;
        const nextPath = loaded.extractedAssets[sh.id] ?? sh.filePath;
        try {
          const raw = await tauriApi.readImageMetadataAndPreview(nextPath, 1600);
          return {
            ...sh,
            filePath: nextPath,
            previewDataUrl: raw.previewDataUrl,
            originalPreviewDataUrl: raw.previewDataUrl,
            naturalWidth: raw.naturalWidth,
            naturalHeight: raw.naturalHeight,
          };
        } catch {
          return { ...sh, filePath: nextPath };
        }
      }),
    );
    s.loadProjectState(
      remappedShapes,
      proj.layers,
      proj.workWidthMm,
      proj.workHeightMm,
      proj.workspaceMaterial,
      proj.cuttingMatId,
      proj.registrationMarks,
    );
    const baseName = filePath.split(/[/\\]/).pop() ?? filePath;
    s.addRecentProject({ path: filePath, name: baseName, savedAt: Date.now() });
    s.pushToast(
      "success",
      `Proje açıldı (${remappedShapes.length} nesne, ${proj.layers.length} katman).`,
    );
    return true;
  } catch (err) {
    s.pushToast("error", `Proje açılamadı: ${errorToText(err)}`);
    return false;
  }
}

export async function handleOpenProject(): Promise<void> {
  const s = useAppStore.getState();
  try {
    const selected = await open({
      multiple: false,
      title: "Dosya / Proje Aç (.ccore, .lcore, SVG, DXF, JPG, PNG)",
      filters: [
        {
          name: "Tüm Desteklenen (Proje, Görsel, Vektör)",
          extensions: [
            "ccore",
            "lcore",
            "json",
            "png",
            "jpg",
            "jpeg",
            "webp",
            "bmp",
            "tif",
            "tiff",
            "gif",
            "svg",
            "dxf",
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
        { name: "CutCore / LightCore Proje (.ccore, .lcore)", extensions: ["ccore", "lcore", "json"] },
        {
          name: "Görsel (JPG, PNG, WebP, BMP)",
          extensions: ["jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff", "gif"],
        },
        {
          name: "Vektör (SVG, DXF, LBRN2, PDF, AI, PLT, G-code)",
          extensions: ["svg", "dxf", "lbrn", "lbrn2", "pdf", "ai", "plt", "hpgl", "nc", "gcode", "gc", "tap"],
        },
      ],
    });
    if (!selected || typeof selected !== "string") return;
    await routeSelectedFile(selected);
  } catch (err) {
    s.pushToast("error", `Dosya açılamadı: ${errorToText(err)}`);
  }
}

export async function handleImportAnyFile(): Promise<void> {
  const s = useAppStore.getState();
  try {
    const selected = await open({
      multiple: false,
      title: "Görsel / Vektör İçe Aktar (JPG, PNG, SVG, DXF)",
      filters: [
        {
          name: "Tüm Desteklenen (JPG, PNG, SVG, DXF, LBRN2, PDF, AI, PLT, G-code)",
          extensions: [
            "jpg",
            "jpeg",
            "png",
            "webp",
            "bmp",
            "tif",
            "tiff",
            "gif",
            "svg",
            "dxf",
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
            "ccore",
            "lcore",
          ],
        },
        {
          name: "Görsel (JPG, PNG, WebP, BMP)",
          extensions: ["jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff", "gif"],
        },
        {
          name: "Vektör (SVG, DXF, LBRN2, PDF, AI, PLT, G-code)",
          extensions: ["svg", "dxf", "lbrn", "lbrn2", "pdf", "ai", "plt", "hpgl", "nc", "gcode", "gc", "tap"],
        },
        { name: "CutCore / LightCore Proje (.ccore, .lcore)", extensions: ["ccore", "lcore", "json"] },
      ],
    });
    if (!selected || typeof selected !== "string") return;
    await routeSelectedFile(selected);
  } catch (err) {
    s.pushToast("error", `İçe aktarma hatası: ${errorToText(err)}`);
  }
}

export async function handleSaveProject(): Promise<void> {
  const s = useAppStore.getState();
  try {
    const path = await save({
      title: "CutCore Projesini Kaydet",
      defaultPath: "proje.ccore",
      filters: [{ name: "CutCore Proje", extensions: ["ccore", "lcore"] }],
    });
    if (!path) return;
    const content = serializeProject(
      s.shapes,
      s.layers,
      s.workWidthMm,
      s.workHeightMm,
      s.workspaceMaterial,
      s.cuttingMatId,
      s.registrationMarks,
    );
    const imageAssets = s.shapes
      .filter((sh): sh is ImageShape => sh.type === "image" && Boolean(sh.filePath))
      .map((sh) => ({ id: sh.id, filePath: sh.filePath }));
    const embedded = await tauriApi.saveLcoreProject(path, content, imageAssets);
    const baseName = path.split(/[/\\]/).pop() ?? path;
    s.addRecentProject({ path, name: baseName, savedAt: Date.now() });
    s.pushToast(
      "success",
      embedded > 0
        ? `Taşınabilir proje (.ccore) kaydedildi (${embedded} görsel gömüldü).`
        : "Proje (.ccore) kaydedildi.",
    );
  } catch (err) {
    s.pushToast("error", `Proje kaydedilemedi: ${errorToText(err)}`);
  }
}

export async function handleExportGcode(): Promise<void> {
  const s = useAppStore.getState();
  try {
    const path = await save({
      title: "G-code Dışa Aktar",
      defaultPath: "lightcore_job.nc",
      filters: [{ name: "G-code", extensions: ["nc", "gcode", "gc"] }],
    });
    if (!path) return;
    const count = await tauriApi.exportGcodeFile(path);
    s.pushToast("success", `G-code kaydedildi (${count.toLocaleString("tr-TR")} satır).`);
  } catch (err) {
    s.pushToast("error", `G-code dışa aktarma hatası: ${errorToText(err)}`);
  }
}

export async function handleExportSvgOrDxf(fmt: "svg" | "dxf"): Promise<void> {
  const s = useAppStore.getState();
  try {
    const path = await save({
      title: fmt === "svg" ? "SVG Dışa Aktar" : "DXF Dışa Aktar",
      defaultPath: `cutcore_export.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
    });
    if (!path) return;
    const content =
      fmt === "svg"
        ? exportShapesToSvg(s.shapes, s.layers, s.workWidthMm, s.workHeightMm)
        : exportShapesToDxf(s.shapes, s.layers);
    await tauriApi.saveTextFile(path, content);
    s.pushToast("success", `${fmt.toUpperCase()} dosyası kaydedildi.`);
  } catch (err) {
    s.pushToast("error", `${fmt.toUpperCase()} dışa aktarma hatası: ${errorToText(err)}`);
  }
}

export async function handleImportPcbDialog(): Promise<void> {
  const s = useAppStore.getState();
  try {
    const selected = await open({
      multiple: true,
      title: "PCB Paketi Seç (Gerber / Excellon / ZIP)",
      filters: [
        {
          name: "PCB Gerber/Excellon",
          extensions: [
            "zip",
            "gbr",
            "ger",
            "drl",
            "xln",
            "gtl",
            "gbl",
            "gts",
            "gbs",
            "gto",
            "gbo",
            "gko",
            "gm1",
          ],
        },
      ],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;
    const pkg = await tauriApi.inspectPcbPackage(paths);
    s.openPcbWizard(pkg, paths);
  } catch (err) {
    s.pushToast("error", `PCB paketi okunamadı: ${errorToText(err)}`);
  }
}
