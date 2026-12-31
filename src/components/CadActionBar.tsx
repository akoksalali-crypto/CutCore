import { useState } from "react";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  CircleDot,
  Clock,
  Combine,
  Copy,
  FileCode2,
  FilePlus2,
  FlaskConical,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Grid3x3,
  Group,
  Layers2,
  Link2,
  Lock,
  Magnet,
  Maximize,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  ScanLine,
  Scissors,
  Shapes,
  Slice,
  SplitSquareHorizontal,
  SquareDashedMousePointer,
  Type,
  Undo2,
  Ungroup,
  Unlock,
} from "lucide-react";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";
import {
  buildVectorShapeFromPolylines,
  closeOpenPathsWithTolerance,
  shapeToWorldPolylines,
  splitSelectedForBoolean,
} from "../utils/cadGeometry";
import type { ImageShape, VectorSubpath } from "../types";
import {
  handleExportGcode,
  handleExportSvgOrDxf,
  handleNewWorkspace,
  handleOpenProject,
  handleSaveProject,
  openProjectPath,
} from "../utils/projectFileActions";

export type CadBarSection = "all" | "file" | "vector" | "cam" | "arrange";

export function CadActionBar({
  orientation = "horizontal",
  section = "all",
}: {
  orientation?: "horizontal" | "vertical";
  section?: CadBarSection;
} = {}) {
  const isHoriz = orientation === "horizontal";
  const show = (s: Exclude<CadBarSection, "all">) => section === "all" || section === s;
  const div = (
    <div
      className={
        isHoriz
          ? "w-px h-5 bg-border mx-1 shrink-0"
          : "h-px w-5 bg-border my-1 shrink-0"
      }
    />
  );

  const {
    shapes,
    workWidthMm,
    workHeightMm,
    selectedShapeId,
    selectedShapeIds,
    historyPast,
    historyFuture,
    activeTool,
    polygonSides,
    polygonStar,
    radiusToolMm,
    arcMode,
    arcFixedRadiusMm,
    joinToleranceMm,
    snap,
    undo,
    redo,
    duplicateSelected,
    groupSelected,
    ungroupSelected,
    toggleLockSelected,
    alignSelected,
    distributeSelected,
    mirrorSelected,
    rotateSelected,
    filletSelected,
    breakApartSelectedVector,
    combineSelectedVectors,
    replaceSelectedWithVector,
    replaceSelectedWithShapes,
    updateShape,
    addShapes,
    setBooleanModalOpen,
    setOffsetModalOpen,
    setArrayWarpModalOpen,
    setTextModalOpen,
    setTraceModalOpen,
    setActiveWorkspaceTab,
    reverseSelectedDirection,
    reverseShapePathDirection,
    setPolygonSides,
    setPolygonStar,
    setRadiusToolMm,
    setArcMode,
    setArcFixedRadiusMm,
    setJoinToleranceMm,
    setSnap,
    appSettings,
    setAppSettings,
    selectShapes,
    addGuide,
    recentProjects,
    clearRecentProjects,
    pushToast,
  } = useAppStore();

  const [recentMenuOpen, setRecentMenuOpen] = useState(false);

  const hasSel = selectedShapeIds.length > 0;
  const anyLocked = shapes.some((s) => selectedShapeIds.includes(s.id) && s.locked);

  const handleDeleteDuplicates = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const res = await tauriApi.removeDuplicatePaths(all, 0.05);
      if (res.removedCount === 0) {
        pushToast("info", "Çift (yinelenen) yol bulunamadı.");
        return;
      }
      replaceSelectedWithVector(res.paths, false);
      pushToast("success", `${res.removedCount} çift yol kaldırıldı.`);
    } catch (err) {
      pushToast("error", `Çift silme hatası: ${errorToText(err)}`);
    }
  };

  const handleSelectOpenShapes = () => {
    const openIds = shapes
      .filter((sh) => {
        if (sh.type === "line") return true;
        if (sh.type === "vector") return sh.paths.some((p) => !p.closed);
        return false;
      })
      .map((sh) => sh.id);
    if (openIds.length === 0) {
      pushToast("info", "Tuvalde açık yol bulunamadı.");
      return;
    }
    selectShapes(openIds);
    pushToast("info", `${openIds.length} açık şekil seçildi.`);
  };

  const handleSimplifySelected = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const beforePts = all.reduce((a, p) => a + p.points.length, 0);
      const simp = await tauriApi.simplifyVectorPaths(all, 0.1);
      const afterPts = simp.reduce((a, p) => a + p.points.length, 0);
      replaceSelectedWithVector(simp, false);
      pushToast("success", `Yol basitleştirildi: ${beforePts} → ${afterPts} düğüm.`);
    } catch (err) {
      pushToast("error", `Basitleştirme hatası: ${errorToText(err)}`);
    }
  };

  const onOpenRecentProject = async (filePath: string) => {
    const ok = await openProjectPath(filePath);
    if (ok) setRecentMenuOpen(false);
  };

  const handleQuickBoolean = async (op: "weld" | "union" | "subtract" | "intersect", label: string) => {
    const ops = splitSelectedForBoolean(shapes, selectedShapeIds);
    if (ops.operandCount < 2 || ops.subject.length === 0 || ops.clip.length === 0) {
      pushToast("info", `${label} için en az 2 kapalı şekil veya grup seçin.`);
      return;
    }
    try {
      const res = await tauriApi.booleanVectorOps(ops.subject, ops.clip, op);
      if (res.length === 0) {
        pushToast("warning", `${label} sonucu boş alan döndürdü.`);
        return;
      }
      replaceSelectedWithVector(res, false);
      pushToast("success", `${label} tamamlandı (${res.length} kontur).`);
    } catch (err) {
      pushToast("error", `${label} hatası: ${errorToText(err)}`);
    }
  };

  const handleAutoJoin = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const joined = await tauriApi.autoJoinPaths(all, joinToleranceMm);
      replaceSelectedWithVector(joined, false);
      pushToast(
        "success",
        `Auto-Join (${joinToleranceMm.toFixed(2)} mm): ${all.length} → ${joined.length} yol.`,
      );
    } catch (err) {
      pushToast("error", `Auto-Join hatası: ${errorToText(err)}`);
    }
  };

  const handleClosePaths = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const joined = await tauriApi.autoJoinPaths(all, joinToleranceMm);
      const closed = closeOpenPathsWithTolerance(joined, joinToleranceMm);
      replaceSelectedWithVector(closed.paths, false);
      if (closed.closedCount > 0) {
        pushToast(
          "success",
          `${closed.closedCount} açık yol kapatıldı (tolerans ${joinToleranceMm.toFixed(2)} mm).`,
        );
      } else {
        pushToast(
          "info",
          `Tolerans (${joinToleranceMm.toFixed(2)} mm) içinde kapatılacak açık yol bulunamadı.`,
        );
      }
    } catch (err) {
      pushToast("error", `Yol kapatma hatası: ${errorToText(err)}`);
    }
  };

  const handleBreakAtIntersections = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const tol = Math.min(joinToleranceMm, 0.25);
      const broken = await tauriApi.breakAtIntersections(all, tol);
      const layerId = selected[0].layerId;
      const pieces = broken
        .map((sp) => buildVectorShapeFromPolylines(createShapeId("brk"), layerId, [sp]))
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (pieces.length === 0) {
        pushToast("warning", "Kesişim parçası üretilemedi.");
        return;
      }
      replaceSelectedWithShapes(pieces, true);
      pushToast(
        "success",
        `Kesişimlerden parçalandı: ${all.length} → ${pieces.length} bağımsız parça.`,
      );
    } catch (err) {
      pushToast("error", `Kesişim parçalama hatası: ${errorToText(err)}`);
    }
  };

  const handleSmartJoin = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length === 0) return;
    try {
      const all: VectorSubpath[] = [];
      for (const sh of selected) all.push(...shapeToWorldPolylines(sh));
      const joined = await tauriApi.joinPathsSmart(all, joinToleranceMm);
      replaceSelectedWithVector(joined, false);
      pushToast(
        "success",
        `Akıllı Join (${joinToleranceMm.toFixed(2)} mm): ${all.length} → ${joined.length} yol.`,
      );
    } catch (err) {
      pushToast("error", `Join hatası: ${errorToText(err)}`);
    }
  };

  const handleApplyMask = async () => {
    const selected = shapes.filter((sh) => selectedShapeIds.includes(sh.id));
    const img = selected.find((sh) => sh.type === "image") as ImageShape | undefined;
    const vecs = selected.filter((sh) => sh.type !== "image");
    if (!img || vecs.length === 0) {
      pushToast("info", "Maskelemek için 1 görsel ve en az 1 kapalı vektör seçin.");
      return;
    }
    const maskPaths: VectorSubpath[] = [];
    for (const v of vecs) maskPaths.push(...shapeToWorldPolylines(v));
    try {
      const res = await tauriApi.maskImageRgba({
        id: img.id,
        sourcePath: img.filePath || undefined,
        fallbackDataUrl: img.originalPreviewDataUrl || img.previewDataUrl,
        imgX: img.x,
        imgY: img.y,
        imgW: img.width,
        imgH: img.height,
        imgRotation: img.rotation,
        crop: img.crop,
        maskPaths,
        trimToMask: true,
      });
      updateShape(img.id, {
        filePath: res.savedPath,
        originalPreviewDataUrl: res.previewDataUrl,
        previewDataUrl: res.previewDataUrl,
        naturalWidth: res.width,
        naturalHeight: res.height,
        x: res.xMm,
        y: res.yMm,
        width: res.widthMm,
        height: res.heightMm,
        crop: undefined,
      });
      pushToast("success", "Görsel vektör şekle kırpıldı (Kesim çizgisi korundu).");
    } catch (err) {
      pushToast("error", `Maskeleme hatası: ${errorToText(err)}`);
    }
  };

  const handleCutShapes = async () => {
    const selected = shapes.filter(
      (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image" && !sh.locked,
    );
    if (selected.length < 2) {
      pushToast("info", "Cut Shapes için hedef şekil(ler)i ve son olarak kesici kapalı vektörü seçin.");
      return;
    }
    const cutterShape = selected[selected.length - 1];
    const targetShapes = selected.slice(0, -1);
    const cutter = shapeToWorldPolylines(cutterShape);
    const targets: VectorSubpath[] = [];
    for (const t of targetShapes) targets.push(...shapeToWorldPolylines(t));

    try {
      const res = await tauriApi.cutShapesWithCutter(targets, cutter);
      const created = [];
      if (res.inside.length > 0) {
        const vin = buildVectorShapeFromPolylines(createShapeId("cut-in"), targetShapes[0].layerId, res.inside);
        if (vin) created.push(vin);
      }
      if (res.outside.length > 0) {
        const vout = buildVectorShapeFromPolylines(createShapeId("cut-out"), targetShapes[0].layerId, res.outside);
        if (vout) created.push(vout);
      }
      if (created.length === 0) {
        pushToast("warning", "Kesme işlemi sonuç üretmedi.");
        return;
      }
      addShapes(created, true);
      pushToast("success", `Cut Shapes tamamlandı: ${res.inside.length} iç, ${res.outside.length} dış parça.`);
    } catch (err) {
      pushToast("error", `Cut Shapes hatası: ${errorToText(err)}`);
    }
  };

  const btn =
    "lc-cad-btn px-1.5 rounded border border-transparent hover:border-border hover:bg-surface disabled:opacity-35 text-text flex items-center justify-center transition-colors shrink-0";

  return (
    <div
      style={{
        minHeight: isHoriz ? "var(--lc-bar-h)" : undefined,
        minWidth: isHoriz ? undefined : "calc(var(--lc-cad-btn) + 14px)",
      }}
      className={`shrink-0 bg-panel-alt flex items-center gap-1 select-none ${
        isHoriz
          ? "px-2 py-0.5 flex-row w-auto min-w-max"
          : "py-2 px-1 flex-col min-h-max"
      }`}
    >
      {show("file") && (
      <>
      {/* Dosya / Proje / Export */}
      <button type="button" onClick={handleNewWorkspace} title="Yeni Çalışma Alanı" className={btn}>
        <FilePlus2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={handleOpenProject} title="Dosya / Proje Aç (.lcore, SVG, DXF, JPG, PNG)" className={btn}>
        <FolderOpen className="w-3.5 h-3.5" />
      </button>
      <div className="relative">
        <button
          type="button"
          onClick={() => setRecentMenuOpen((v) => !v)}
          title="Son Açılan Projeler"
          className={btn}
        >
          <Clock className="w-3.5 h-3.5" />
        </button>
        {recentMenuOpen && (
          <div className="absolute left-0 top-full mt-1 z-50 w-64 rounded border border-border bg-panel shadow-xl py-1 text-xs">
            <div className="px-2.5 py-1 flex items-center justify-between border-b border-border text-[10px] font-semibold text-muted">
              <span>Son Projeler</span>
              {recentProjects.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearRecentProjects();
                    setRecentMenuOpen(false);
                  }}
                  className="text-danger hover:underline"
                >
                  Temizle
                </button>
              )}
            </div>
            {recentProjects.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-muted">Henüz proje kaydı yok.</div>
            ) : (
              recentProjects.map((r) => (
                <button
                  key={r.path}
                  type="button"
                  onClick={() => void onOpenRecentProject(r.path)}
                  title={r.path}
                  className="w-full text-left px-2.5 py-1.5 hover:bg-surface truncate text-text"
                >
                  {r.name}
                </button>
              ))
            )}
          </div>
        )}
      </div>
      <button type="button" onClick={handleSaveProject} title="Proje Kaydet (.lcore)" className={btn}>
        <Save className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={handleExportGcode} title="G-code Kaydet (.nc)" className={`${btn} gap-1 text-[10px] font-mono`}>
        <FileCode2 className="w-3.5 h-3.5 text-accent" />
        <span>NC</span>
      </button>
      <button type="button" onClick={() => handleExportSvgOrDxf("svg")} disabled={shapes.length === 0} title="SVG Dışa Aktar" className={`${btn} text-[10px] font-mono`}>
        SVG
      </button>
      <button type="button" onClick={() => handleExportSvgOrDxf("dxf")} disabled={shapes.length === 0} title="DXF Dışa Aktar" className={`${btn} text-[10px] font-mono`}>
        DXF
      </button>

      <div className="w-px h-5 bg-border mx-1 shrink-0" />

      {/* Undo / Redo / Duplicate */}
      <button type="button" onClick={undo} disabled={historyPast.length === 0} title="Geri Al (Ctrl+Z)" className={btn}>
        <Undo2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={redo} disabled={historyFuture.length === 0} title="İleri Al (Ctrl+Y)" className={btn}>
        <Redo2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={duplicateSelected} disabled={!hasSel} title="Çoğalt (Ctrl+D)" className={btn}>
        <Copy className="w-3.5 h-3.5" />
      </button>

      <div className="w-px h-5 bg-border mx-1 shrink-0" />

      {/* Grup / Kilit / Vektör Parçala-Birleştir */}
      <button type="button" onClick={groupSelected} disabled={selectedShapeIds.length < 2} title="Grupla (Ctrl+G)" className={btn}>
        <Group className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={ungroupSelected} disabled={!hasSel} title="Grubu Çöz (Ctrl+U)" className={btn}>
        <Ungroup className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={toggleLockSelected} disabled={!hasSel} title="Kilitle / Aç (Ctrl+L)" className={btn}>
        {anyLocked ? <Unlock className="w-3.5 h-3.5 text-amber-500" /> : <Lock className="w-3.5 h-3.5" />}
      </button>
      <button type="button" onClick={breakApartSelectedVector} disabled={!hasSel} title="Vektörü Parçala (Break Apart)" className={btn}>
        <Scissors className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={combineSelectedVectors} disabled={selectedShapeIds.length < 2} title="Vektörleri Birleştir (Combine)" className={btn}>
        <Combine className="w-3.5 h-3.5" />
      </button>
      </>
      )}

      {section === "all" && div}

      {show("vector") && (
      <>
      {/* Faz 4B: LightBurn 4'lü Welding/Boolean, Offset, Auto-Join, Dizi / Warp */}
      <button type="button" onClick={() => handleQuickBoolean("weld", "Weld")} disabled={selectedShapeIds.length < 2} title="Tümünü Kaynakla (Weld)" className={`${btn} gap-0.5 text-[10px]`}>
        <Shapes className="w-3.5 h-3.5 text-accent" />
        <span>Weld</span>
      </button>
      <button type="button" onClick={() => handleQuickBoolean("union", "Boolean Union")} disabled={selectedShapeIds.length < 2} title="Grup Duyarlı Birleştir (A ∪ B)" className={`${btn} text-[10px]`}>
        <span>Union</span>
      </button>
      <button type="button" onClick={() => handleQuickBoolean("subtract", "Boolean Subtract (A − B)")} disabled={selectedShapeIds.length < 2} title="1. Seçilenden 2. Seçileni Çıkar (A − B)" className={`${btn} text-[10px]`}>
        <span>Sub</span>
      </button>
      <button type="button" onClick={() => handleQuickBoolean("intersect", "Boolean Intersect")} disabled={selectedShapeIds.length < 2} title="Kesişen Ortak Alanı Bırak (A ∩ B)" className={`${btn} text-[10px]`}>
        <span>Int</span>
      </button>
      <button type="button" onClick={() => setBooleanModalOpen(true)} disabled={selectedShapeIds.length < 2} title="Boolean Assistant (5'li Canlı Önizleme, Ctrl+B)" className={`${btn} text-[10px] font-mono`}>
        Bool
      </button>
      <button type="button" onClick={() => setOffsetModalOpen(true)} disabled={!hasSel} title="Offset Shapes (İçe/Dışa Ofset)" className={`${btn} gap-0.5 text-[10px]`}>
        <Layers2 className="w-3.5 h-3.5" />
        <span>Ofset</span>
      </button>
      <button type="button" onClick={handleAutoJoin} disabled={!hasSel} title={`Açık Uçları Otomatik Birleştir (Auto-Join, ${joinToleranceMm} mm)`} className={btn}>
        <Link2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={handleClosePaths} disabled={!hasSel} title={`Açık Yolları Toleransla Kapat (Close Path, ${joinToleranceMm} mm)`} className={btn}>
        <CircleDot className="w-3.5 h-3.5 text-emerald-500" />
      </button>
      <button type="button" onClick={handleBreakAtIntersections} disabled={!hasSel} title="CamBam: Kesişim Noktalarından Parçala (Break at Intersections)" className={`${btn} gap-0.5 text-[10px]`}>
        <SplitSquareHorizontal className="w-3.5 h-3.5 text-amber-500" />
        <span>Kesişim</span>
      </button>
      <button type="button" onClick={handleSmartJoin} disabled={!hasSel} title={`Kesişen / Üst Üste Binen Nesneleri Birleştir (Smart Join, ${joinToleranceMm} mm)`} className={`${btn} gap-0.5 text-[10px]`}>
        <Combine className="w-3.5 h-3.5 text-cyan-500" />
        <span>Join</span>
      </button>
      <button type="button" onClick={handleDeleteDuplicates} disabled={!hasSel} title="Yinelenen (Çift) Yolları Sil" className={`${btn} text-[10px]`}>
        ÇiftSil
      </button>
      <button type="button" onClick={handleSelectOpenShapes} disabled={shapes.length === 0} title="Tüm Açık Yolları Seç" className={`${btn} text-[10px]`}>
        Açık
      </button>
      <button type="button" onClick={handleSimplifySelected} disabled={!hasSel} title="Düğümleri Basitleştir (RDP 0.1 mm)" className={`${btn} text-[10px]`}>
        Sade
      </button>
      <button type="button" onClick={() => addGuide("y", workHeightMm / 2)} title="Yatay Kılavuz Çizgisi Ekle (çift tıkla sil)" className={`${btn} text-[10px] font-mono text-cyan-400`}>
        +H
      </button>
      <button type="button" onClick={() => addGuide("x", workWidthMm / 2)} title="Dikey Kılavuz Çizgisi Ekle (çift tıkla sil)" className={`${btn} text-[10px] font-mono text-cyan-400`}>
        +V
      </button>
      <button
        type="button"
        onClick={() =>
          setAppSettings({ unitSystem: appSettings.unitSystem === "mm" ? "in" : "mm" })
        }
        title="Ölçü birimini değiştir (mm ↔ in)"
        className={`${btn} text-[10px] font-mono border-border`}
      >
        {appSettings.unitSystem}
      </button>
      <button type="button" onClick={() => setArrayWarpModalOpen(true)} disabled={!hasSel} title="Dizi (Izgara / Dairesel / Yol) & Warp" className={`${btn} gap-0.5 text-[10px]`}>
        <Grid3x3 className="w-3.5 h-3.5" />
        <span>Dizi</span>
      </button>
      </>
      )}

      {section === "all" && div}

      {show("cam") && (
      <>
      {/* Faz 4C: Metin, Trace, Maske, Cut Shapes */}
      <button type="button" onClick={() => setTextModalOpen(true)} title="Metin Oluştur (T)" className={btn}>
        <Type className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => setTraceModalOpen(true)} title="Görselden SVG / Vektör Çıkar (Trace Image)" className={btn}>
        <ScanLine className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={handleApplyMask} disabled={selectedShapeIds.length < 2} title="Görseli Vektörle Maskele (Apply Mask)" className={btn}>
        <SquareDashedMousePointer className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={handleCutShapes} disabled={selectedShapeIds.length < 2} title="Şekille Kes (Cut Shapes — son seçili kesicidir)" className={btn}>
        <Slice className="w-3.5 h-3.5" />
      </button>

      <div className="w-px h-5 bg-border mx-1 shrink-0" />

      {/* CutCore Hızlı Sekme Geçişleri */}
      <button
        type="button"
        onClick={() => setActiveWorkspaceTab("printcut")}
        title="Print & Cut sayfa yerleşimi ve kayıt işaretlerine geç"
        className={`${btn} gap-1 text-[10px] font-semibold border-purple-500/40 bg-purple-500/10 text-purple-700`}
      >
        <span>Print &amp; Cut</span>
      </button>
      <button
        type="button"
        onClick={() => setActiveWorkspaceTab("send")}
        title="Cameo 5 Alpha / Plotter kesim ve gönderim ekranına geç"
        className={`${btn} gap-1 text-[10px] font-semibold border-emerald-500/40 bg-emerald-500/10 text-emerald-700`}
      >
        <FlaskConical className="w-3.5 h-3.5" />
        <span>Gönder</span>
      </button>
      <button
        type="button"
        onClick={reverseSelectedDirection}
        disabled={!hasSel}
        title="Kesim yönünü ters çevir (CW ↔ CCW)"
        className={`${btn} text-[10px] font-mono`}
      >
        ⇄
      </button>
      </>
      )}

      {section === "all" && div}

      {show("arrange") && (
      <>
      {/* Hizalama */}
      <button type="button" onClick={() => alignSelected("left")} disabled={!hasSel} title="Sola Hizala" className={btn}>
        <AlignStartVertical className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("centerX")} disabled={!hasSel} title="Yatay Ortala" className={btn}>
        <AlignCenterVertical className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("right")} disabled={!hasSel} title="Sağa Hizala" className={btn}>
        <AlignEndVertical className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("top")} disabled={!hasSel} title="Üste Hizala" className={btn}>
        <AlignStartHorizontal className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("centerY")} disabled={!hasSel} title="Dikey Ortala" className={btn}>
        <AlignCenterHorizontal className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("bottom")} disabled={!hasSel} title="Alta Hizala" className={btn}>
        <AlignEndHorizontal className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => alignSelected("workbed")} disabled={!hasSel} title="Çalışma Alanına Ortala" className={btn}>
        <Maximize className="w-3.5 h-3.5 text-accent" />
      </button>

      <div className="w-px h-5 bg-border mx-1 shrink-0" />

      {/* Dağıtma, Aynalama, Döndürme */}
      <button type="button" onClick={() => distributeSelected("h")} disabled={selectedShapeIds.length < 3} title="Yatay Eşit Dağıt" className={btn}>
        <AlignHorizontalDistributeCenter className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => distributeSelected("v")} disabled={selectedShapeIds.length < 3} title="Dikey Eşit Dağıt" className={btn}>
        <AlignVerticalDistributeCenter className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => mirrorSelected("h")} disabled={!hasSel} title="Yatay Aynala" className={btn}>
        <FlipHorizontal2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => mirrorSelected("v")} disabled={!hasSel} title="Dikey Aynala" className={btn}>
        <FlipVertical2 className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => rotateSelected(90)} disabled={!hasSel} title="90° Sola Döndür (+CCW)" className={btn}>
        <RotateCcw className="w-3.5 h-3.5" />
      </button>
      <button type="button" onClick={() => rotateSelected(-90)} disabled={!hasSel} title="90° Sağa Döndür (-CW)" className={btn}>
        <RotateCw className="w-3.5 h-3.5" />
      </button>
      </>
      )}

      {section === "all" && div}

      {show("cam") && (
      <>
      {/* Snap Kontrolleri */}
      <button
        type="button"
        onClick={() => setSnap({ enabled: !snap.enabled })}
        title="Yakalama (Snap) Aç/Kapat"
        className={`h-7 px-1.5 rounded border text-[10px] flex items-center gap-1 shrink-0 ${
          snap.enabled
            ? "border-accent/60 bg-accent/15 text-accent"
            : "border-transparent text-muted hover:bg-surface"
        }`}
      >
        <Magnet className="w-3.5 h-3.5" />
        <span>Snap</span>
      </button>
      <select
        value={snap.gridMm}
        onChange={(e) => setSnap({ gridMm: Number(e.target.value) })}
        title="Izgara ve yakalama adımı (mm)"
        className="h-6 bg-bg border border-border rounded px-1 text-[10px] font-mono text-text shrink-0"
      >
        <option value={0.5}>0.5mm</option>
        <option value={1}>1mm</option>
        <option value={2}>2mm</option>
        <option value={5}>5mm</option>
        <option value={10}>10mm</option>
        <option value={25}>25mm</option>
      </select>

      {/* Bağlamsal Araç Seçenekleri */}
      {activeTool === "polygon" && (
        <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-border text-[10px] text-text shrink-0">
          <span className="text-muted">Kenar:</span>
          <input
            type="number"
            min={3}
            max={32}
            value={polygonSides}
            onChange={(e) => setPolygonSides(Number(e.target.value) || 6)}
            className="w-10 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[10px]"
          />
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={polygonStar}
              onChange={(e) => setPolygonStar(e.target.checked)}
              className="accent-[var(--lc-accent)]"
            />
            <span>Yıldız</span>
          </label>
        </div>
      )}

      {activeTool === "pen" && (
        <div className="ml-2 pl-2 border-l border-border text-[10px] text-accent whitespace-nowrap shrink-0">
          Tıkla: Köşe • Sürükle: Bezier Eğri • Enter/Sağ Tık: Bitir
        </div>
      )}

      {activeTool === "arc" && (
        <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-border text-[10px] shrink-0">
          <button
            type="button"
            onClick={() => setArcMode("3pt")}
            className={`h-6 px-2 rounded border ${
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
            className={`h-6 px-2 rounded border ${
              arcMode === "center"
                ? "border-accent bg-accent/20 text-accent"
                : "border-border bg-panel text-muted hover:text-text"
            }`}
          >
            Merkez
          </button>
          {arcMode === "center" && (
            <label className="flex items-center gap-1 text-muted">
              <span>R:</span>
              <input
                type="number"
                min={0}
                step={0.5}
                placeholder="Oto"
                value={arcFixedRadiusMm ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) setArcFixedRadiusMm(null);
                  else {
                    const n = Number(raw);
                    setArcFixedRadiusMm(Number.isFinite(n) && n > 0.2 ? n : null);
                  }
                }}
                className="w-12 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[10px] text-text"
              />
            </label>
          )}
          <span className="text-muted whitespace-nowrap">
            {arcMode === "3pt"
              ? "1. Başlangıç → 2. Bitiş → 3. Yay noktası"
              : "1. Merkez → 2. Başlangıç → 3. Bitiş (Shift: Büyük yay)"}
          </span>
        </div>
      )}

      {activeTool === "edit_nodes" && (
        <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-border text-[10px] shrink-0">
          <label className="flex items-center gap-1 text-muted">
            <span>Tol:</span>
            <input
              type="number"
              min={0.05}
              max={20}
              step={0.1}
              value={joinToleranceMm}
              onChange={(e) => setJoinToleranceMm(Number(e.target.value) || 0.5)}
              title="Düğüm birleştirme / yol kapatma toleransı (mm)"
              className="w-11 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[10px] text-text"
            />
          </label>
          <span className="text-accent whitespace-nowrap">
            Sürükle/Uç Bırak: Birleştir • J: Birleştir/Kapat • Shift+Tık: 2. Düğüm • Çift Tık/I: İmlece Ekle • Elmas: Yay • D/S/B/O/T/E
          </span>
        </div>
      )}

      {activeTool === "radius" && (
        <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-border text-[10px] shrink-0">
          <span className="text-amber-400 font-medium">Köşe Radius (mm):</span>
          <input
            type="number"
            min={0.2}
            max={200}
            step={0.5}
            value={radiusToolMm}
            onChange={(e) => setRadiusToolMm(Math.max(0.2, Number(e.target.value) || 0.2))}
            className="w-12 h-6 bg-bg border border-amber-500/60 rounded px-1 text-right font-mono text-[10px] text-text"
          />
          <button
            type="button"
            disabled={!hasSel}
            onClick={() => filletSelected(radiusToolMm)}
            className="h-6 px-2 rounded border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-400 disabled:opacity-40 whitespace-nowrap"
          >
            Tüm Köşelere Uygula
          </button>
          <span className="text-muted whitespace-nowrap">Tek köşeye tıklayın</span>
        </div>
      )}

      {activeTool === "start_point" && (
        <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-border text-[10px] shrink-0">
          <span className="text-emerald-400 font-medium">Başlangıç Noktası:</span>
          <button
            type="button"
            disabled={!selectedShapeId}
            onClick={() => selectedShapeId && reverseShapePathDirection(selectedShapeId)}
            className="h-6 px-2 rounded border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 disabled:opacity-40 whitespace-nowrap"
          >
            Yönü Çevir (R)
          </button>
          <span className="text-muted whitespace-nowrap">
            Düğüm veya kenar ortasına tıklayın • Shift+Tık: Yön
          </span>
        </div>
      )}

      {activeTool === "laser_pos" && (
        <div className="ml-2 pl-2 border-l border-border text-[10px] text-amber-500 whitespace-nowrap shrink-0">
          Lazeri taşımak için tuvalde bir noktaya tıklayın (G0)
        </div>
      )}
      </>
      )}
    </div>
  );
}
