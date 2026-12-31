import { useMemo, useState } from "react";
import {
  AlignCenter,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Grid,
  Maximize2,
  MousePointerClick,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { LabelGridPreset } from "../types";
import {
  BUILTIN_LABEL_GRID_PRESETS,
  computeLabelGridLayout,
  loadUserLabelGridPresets,
  saveUserLabelGridPresets,
  type LabelFillOrder,
} from "../utils/labelGrid";
import { NumericInput } from "./NumericInput";

interface LabelGridPanelProps {
  sheetWidthMm: number;
  sheetHeightMm: number;
  sheetLabel?: string;
  hasSelection: boolean;
  markEditCellsMode?: boolean;
  onToggleMarkEditCellsMode?: () => void;
  overlapWarning?: string | null;
  onCenterInCell?: () => void;
  onFitToCell?: () => void;
  onFillAllCells?: () => void;
  selectedDesignCount?: number;
  fillOrder?: LabelFillOrder;
  onChangeFillOrder?: (order: LabelFillOrder) => void;
  defaultExpanded?: boolean;
}

export function LabelGridPanel({
  sheetWidthMm,
  sheetHeightMm,
  sheetLabel,
  hasSelection,
  markEditCellsMode = false,
  onToggleMarkEditCellsMode,
  overlapWarning,
  onCenterInCell,
  onFitToCell,
  onFillAllCells,
  selectedDesignCount = 1,
  fillOrder = "block",
  onChangeFillOrder,
  defaultExpanded = false,
}: LabelGridPanelProps) {
  const { labelGrid, setLabelGrid, clearDisabledLabelGridCells, pushToast } = useAppStore();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [userPresets, setUserPresets] = useState<LabelGridPreset[]>(() => loadUserLabelGridPresets());
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");

  const allPresets = useMemo(
    () => [...BUILTIN_LABEL_GRID_PRESETS, ...userPresets],
    [userPresets],
  );

  const layout = useMemo(
    () => computeLabelGridLayout(sheetWidthMm, sheetHeightMm, labelGrid),
    [sheetWidthMm, sheetHeightMm, labelGrid],
  );

  const activePresetId = useMemo(() => {
    const eps = 0.05;
    const match = allPresets.find(
      (p) =>
        Math.abs(p.cellWidthMm - labelGrid.cellWidthMm) < eps &&
        Math.abs(p.cellHeightMm - labelGrid.cellHeightMm) < eps &&
        Math.abs(p.gapXMm - labelGrid.gapXMm) < eps &&
        Math.abs(p.gapYMm - labelGrid.gapYMm) < eps &&
        Math.abs(p.marginLeftMm - labelGrid.marginLeftMm) < eps &&
        Math.abs(p.marginTopMm - labelGrid.marginTopMm) < eps &&
        Math.abs(p.marginRightMm - labelGrid.marginRightMm) < eps &&
        Math.abs(p.marginBottomMm - labelGrid.marginBottomMm) < eps &&
        Math.abs(p.cornerRadiusMm - labelGrid.cornerRadiusMm) < eps,
    );
    return match?.id ?? "__custom__";
  }, [allPresets, labelGrid]);

  const activeUserPreset = useMemo(
    () => userPresets.find((p) => p.id === activePresetId) ?? null,
    [userPresets, activePresetId],
  );

  const applyPreset = (id: string) => {
    const found = allPresets.find((p) => p.id === id);
    if (!found) return;
    setLabelGrid({
      enabled: true,
      cellWidthMm: found.cellWidthMm,
      cellHeightMm: found.cellHeightMm,
      gapXMm: found.gapXMm,
      gapYMm: found.gapYMm,
      marginLeftMm: found.marginLeftMm,
      marginTopMm: found.marginTopMm,
      marginRightMm: found.marginRightMm,
      marginBottomMm: found.marginBottomMm,
      cornerRadiusMm: found.cornerRadiusMm,
      safeMarginMm: found.safeMarginMm,
      disabledCells: [],
    });
  };

  const handleSavePreset = () => {
    const trimmed = presetNameDraft.trim();
    if (!trimmed) return;
    const created: LabelGridPreset = {
      id: `user-${Date.now()}`,
      name: trimmed,
      pageWidthMm: sheetWidthMm,
      pageHeightMm: sheetHeightMm,
      cellWidthMm: labelGrid.cellWidthMm,
      cellHeightMm: labelGrid.cellHeightMm,
      gapXMm: labelGrid.gapXMm,
      gapYMm: labelGrid.gapYMm,
      marginLeftMm: labelGrid.marginLeftMm,
      marginTopMm: labelGrid.marginTopMm,
      marginRightMm: labelGrid.marginRightMm,
      marginBottomMm: labelGrid.marginBottomMm,
      cornerRadiusMm: labelGrid.cornerRadiusMm,
      safeMarginMm: labelGrid.safeMarginMm,
    };
    const next = [...userPresets, created];
    setUserPresets(next);
    saveUserLabelGridPresets(next);
    setPresetNameDraft("");
    setSavingPreset(false);
    pushToast("success", `"${trimmed}" etiket şablonu kaydedildi.`);
  };

  const handleDeleteUserPreset = () => {
    if (!activeUserPreset) return;
    const next = userPresets.filter((p) => p.id !== activeUserPreset.id);
    setUserPresets(next);
    saveUserLabelGridPresets(next);
    pushToast("info", `"${activeUserPreset.name}" şablonu silindi.`);
  };

  const countBadge =
    layout.totalCount > 0
      ? layout.activeCount < layout.totalCount
        ? `${layout.activeCount}/${layout.totalCount}`
        : `${layout.cols}×${layout.rows} · ${layout.totalCount}`
      : "0";

  return (
    <div className="rounded-lg border border-border bg-panel/60 overflow-hidden">
      <div className="px-2 py-1.5 flex items-center justify-between gap-1.5 bg-panel-alt/60">
        <label
          className="flex items-center gap-1.5 min-w-0 cursor-pointer select-none"
          title="Etiket Bölümleme Kılavuzlarını Göster/Gizle (Ctrl+Shift+L)"
        >
          <input
            type="checkbox"
            checked={labelGrid.enabled}
            onChange={(e) => {
              const checked = e.target.checked;
              setLabelGrid({ enabled: checked });
              if (checked) setExpanded(true);
            }}
            className="accent-accent shrink-0"
          />
          <Grid className="w-3.5 h-3.5 text-purple-500 shrink-0" />
          <span className="text-[11px] font-semibold text-text truncate">
            Etiket Bölümleme
          </span>
        </label>

        <div className="flex items-center gap-1 shrink-0">
          {labelGrid.enabled && (
            <span className="px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/35 text-[9px] font-mono text-purple-600 font-semibold">
              {countBadge}
            </span>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="p-0.5 rounded hover:bg-surface text-muted hover:text-text"
            title={expanded ? "Paneli daralt" : "Ayarları aç"}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="p-2 space-y-2 border-t border-border/70 text-[10px]">
          <div className="flex items-center justify-between text-[10px] text-muted">
            <span className="truncate">{sheetLabel ?? "Hedef Kağıt"}</span>
            <span className="font-mono">
              {sheetWidthMm.toFixed(1).replace(/\.0$/, "")}×{sheetHeightMm.toFixed(1).replace(/\.0$/, "")} mm
            </span>
          </div>

          {/* Preset seçimi */}
          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <select
                value={activePresetId}
                onChange={(e) => {
                  if (e.target.value !== "__custom__") applyPreset(e.target.value);
                }}
                className="flex-1 min-w-0 h-6 rounded bg-bg border border-border px-1.5 text-[10px] text-text"
              >
                {activePresetId === "__custom__" && (
                  <option value="__custom__">Özel Ölçü ({layout.cols}×{layout.rows})</option>
                )}
                {BUILTIN_LABEL_GRID_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {userPresets.length > 0 && (
                  <optgroup label="Kayıtlı Şablonlarım">
                    {userPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <button
                type="button"
                onClick={() => setSavingPreset((v) => !v)}
                className="h-6 w-6 rounded border border-border bg-bg hover:border-accent flex items-center justify-center text-muted hover:text-text shrink-0"
                title="Mevcut ölçüyü şablon olarak kaydet"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
              </button>
              {activeUserPreset && (
                <button
                  type="button"
                  onClick={handleDeleteUserPreset}
                  className="h-6 w-6 rounded border border-border bg-bg hover:border-danger flex items-center justify-center text-muted hover:text-danger shrink-0"
                  title="Kayıtlı şablonu sil"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>

            {savingPreset && (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSavePreset();
                    if (e.key === "Escape") setSavingPreset(false);
                  }}
                  placeholder="Şablon adı (örn. A4 52.5×33)"
                  className="flex-1 min-w-0 h-6 rounded bg-bg border border-accent px-1.5 text-[10px] text-text outline-none"
                />
                <button
                  type="button"
                  onClick={handleSavePreset}
                  disabled={!presetNameDraft.trim()}
                  className="h-6 px-2 rounded bg-accent text-white font-semibold disabled:opacity-40"
                >
                  Kaydet
                </button>
              </div>
            )}
          </div>

          {/* Etiket Boyutları */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">Etiket En (mm)</span>
              <NumericInput
                min={5}
                max={1000}
                step={0.5}
                value={labelGrid.cellWidthMm}
                onChange={(v) => setLabelGrid({ cellWidthMm: Math.max(1, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">Etiket Yük. (mm)</span>
              <NumericInput
                min={5}
                max={1000}
                step={0.5}
                value={labelGrid.cellHeightMm}
                onChange={(v) => setLabelGrid({ cellHeightMm: Math.max(1, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">Aralık X (mm)</span>
              <NumericInput
                min={0}
                max={100}
                step={0.5}
                value={labelGrid.gapXMm}
                onChange={(v) => setLabelGrid({ gapXMm: Math.max(0, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">Aralık Y (mm)</span>
              <NumericInput
                min={0}
                max={100}
                step={0.5}
                value={labelGrid.gapYMm}
                onChange={(v) => setLabelGrid({ gapYMm: Math.max(0, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
          </div>

          {/* Kenar Boşlukları */}
          <div className="space-y-0.5">
            <span className="text-[9px] text-muted font-semibold uppercase tracking-wide">
              Sayfa Kenar Boşlukları (mm)
            </span>
            <div className="grid grid-cols-4 gap-1">
              <label className="space-y-0.5">
                <span className="text-[9px] text-muted">Üst</span>
                <NumericInput
                  min={0}
                  max={200}
                  step={0.5}
                  value={labelGrid.marginTopMm}
                  onChange={(v) => setLabelGrid({ marginTopMm: Math.max(0, v) })}
                  className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[9px] text-muted">Sol</span>
                <NumericInput
                  min={0}
                  max={200}
                  step={0.5}
                  value={labelGrid.marginLeftMm}
                  onChange={(v) => setLabelGrid({ marginLeftMm: Math.max(0, v) })}
                  className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[9px] text-muted">Alt</span>
                <NumericInput
                  min={0}
                  max={200}
                  step={0.5}
                  value={labelGrid.marginBottomMm}
                  onChange={(v) => setLabelGrid({ marginBottomMm: Math.max(0, v) })}
                  className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[9px] text-muted">Sağ</span>
                <NumericInput
                  min={0}
                  max={200}
                  step={0.5}
                  value={labelGrid.marginRightMm}
                  onChange={(v) => setLabelGrid({ marginRightMm: Math.max(0, v) })}
                  className="w-full h-6 rounded bg-bg border border-border px-1 font-mono text-[10px] text-text"
                />
              </label>
            </div>
          </div>

          {/* Köşe Yarıçapı ve İç Pay */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">Köşe R (mm)</span>
              <NumericInput
                min={0}
                max={30}
                step={0.5}
                value={labelGrid.cornerRadiusMm}
                onChange={(v) => setLabelGrid({ cornerRadiusMm: Math.max(0, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[9px] text-muted">İç Güvenli Pay (mm)</span>
              <NumericInput
                min={0}
                max={20}
                step={0.25}
                value={labelGrid.safeMarginMm}
                onChange={(v) => setLabelGrid({ safeMarginMm: Math.max(0, v) })}
                className="w-full h-6 rounded bg-bg border border-border px-1.5 font-mono text-[10px] text-text"
              />
            </label>
          </div>

          {/* Özet */}
          <div className="rounded border border-purple-500/30 bg-purple-500/10 px-2 py-1 flex items-center justify-between text-[10px]">
            <span className="text-text font-medium">
              {layout.cols} sütun × {layout.rows} satır
            </span>
            <span className="font-mono font-semibold text-purple-600">
              {layout.activeCount}/{layout.totalCount} aktif
            </span>
          </div>

          {/* Snap */}
          <label className="flex items-center gap-1.5 text-[10px] text-text cursor-pointer select-none">
            <input
              type="checkbox"
              checked={labelGrid.snapToCells}
              onChange={(e) => setLabelGrid({ snapToCells: e.target.checked })}
              className="accent-accent"
            />
            <span>Hücre Merkezine Mıknatısla (Snap)</span>
          </label>

          {/* Atlanacak hücre seçimi (Print & Cut) */}
          {onToggleMarkEditCellsMode && (
            <button
              type="button"
              onClick={onToggleMarkEditCellsMode}
              className={`w-full h-6 rounded border text-[10px] font-medium flex items-center justify-center gap-1 transition-colors ${
                markEditCellsMode
                  ? "border-amber-500 bg-amber-500/20 text-amber-700 font-semibold"
                  : "border-border bg-bg hover:border-purple-500/50 text-text"
              }`}
            >
              <MousePointerClick className="w-3 h-3" />
              <span>
                {markEditCellsMode
                  ? "Hücre İşaretlemeyi Bitir"
                  : "Atlanacak Hücreleri İşaretle"}
              </span>
            </button>
          )}

          {labelGrid.disabledCells.length > 0 && (
            <button
              type="button"
              onClick={clearDisabledLabelGridCells}
              className="w-full h-6 rounded border border-border bg-bg hover:border-accent text-[10px] text-muted hover:text-text flex items-center justify-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{labelGrid.disabledCells.length} hücre atlandı · Sıfırla</span>
            </button>
          )}

          {overlapWarning && (
            <div className="rounded border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-[9.5px] text-amber-700 leading-snug">
              {overlapWarning}
            </div>
          )}

          {/* Hızlı yerleştirme aksiyonları */}
          {(onCenterInCell || onFitToCell || onFillAllCells) && (
            <div className="space-y-1 pt-0.5 border-t border-border/60">
              <div className="grid grid-cols-2 gap-1">
                {onCenterInCell && (
                  <button
                    type="button"
                    disabled={!labelGrid.enabled || !hasSelection || layout.activeCount === 0}
                    onClick={onCenterInCell}
                    className="h-6 rounded border border-border bg-bg hover:border-accent text-[10px] text-text flex items-center justify-center gap-1 disabled:opacity-40"
                    title="Seçili nesneyi en yakın aktif hücrenin merkezine oturt"
                  >
                    <AlignCenter className="w-3 h-3" />
                    <span>Ortala</span>
                  </button>
                )}
                {onFitToCell && (
                  <button
                    type="button"
                    disabled={!labelGrid.enabled || !hasSelection || layout.activeCount === 0}
                    onClick={onFitToCell}
                    className="h-6 rounded border border-border bg-bg hover:border-accent text-[10px] text-text flex items-center justify-center gap-1 disabled:opacity-40"
                    title="Oranı koruyarak güvenli iç alana sığdır ve ortala"
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span>Sığdır</span>
                  </button>
                )}
              </div>
              {onFillAllCells && selectedDesignCount > 1 && onChangeFillOrder && (
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => onChangeFillOrder("block")}
                    className={`h-6 rounded border text-[9.5px] font-medium transition-colors ${
                      fillOrder === "block"
                        ? "border-purple-500 bg-purple-500/20 text-purple-600 font-semibold"
                        : "border-border bg-bg text-muted hover:text-text"
                    }`}
                  >
                    Eşit Blok (A·A·B·B)
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeFillOrder("alternate")}
                    className={`h-6 rounded border text-[9.5px] font-medium transition-colors ${
                      fillOrder === "alternate"
                        ? "border-purple-500 bg-purple-500/20 text-purple-600 font-semibold"
                        : "border-border bg-bg text-muted hover:text-text"
                    }`}
                  >
                    Sırayla (A·B·A·B)
                  </button>
                </div>
              )}
              {onFillAllCells && (
                <button
                  type="button"
                  disabled={!labelGrid.enabled || !hasSelection || layout.activeCount === 0}
                  onClick={onFillAllCells}
                  className="w-full h-7 rounded bg-purple-600 hover:bg-purple-500 text-white font-semibold text-[10px] flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Grid className="w-3 h-3" />
                  <span>
                    {selectedDesignCount > 1
                      ? `Tüm Hücrelere Doldur (${selectedDesignCount} Tasarım → ${layout.activeCount})`
                      : `Tüm Hücrelere Doldur (${layout.activeCount}×)`}
                  </span>
                </button>
              )}
            </div>
          )}

          <p className="text-[9px] text-muted leading-snug">
            Kılavuz çizgileri baskıya ve kesime dahil edilmez.
          </p>
        </div>
      )}
    </div>
  );
}
