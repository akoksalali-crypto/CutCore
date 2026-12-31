import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Copy,
  Eye,
  EyeOff,
  Merge,
  Plus,
  Settings2,
  Split,
  Trash2,
  Wind,
  X,
  Zap,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { resolveModeCapabilities } from "../config/modeCapabilities";
import type { CutDirection, FillGroupMode, LayerMode, SubLayerConfig } from "../types";
import { roundMm } from "../utils/coords";

export function CutSettingsModal() {
  const {
    layers,
    shapes,
    settings,
    machineSettings,
    cutSettingsLayerId,
    openCutSettings,
    updateLayer,
    duplicateLayer,
    deleteLayer,
    mergeLayers,
    splitLayer,
    hasCustomDefaultLayers,
    saveLayersAsDefault,
    resetDefaultLayers,
    setMaterialLibraryModalOpen,
    addMaterialPreset,
  } = useAppStore();

  const caps = useMemo(() => resolveModeCapabilities(machineSettings), [machineSettings]);

  const layerIdx = cutSettingsLayerId
    ? layers.findIndex((l) => l.id === cutSettingsLayerId)
    : -1;
  const layer = layerIdx >= 0 ? layers[layerIdx] : null;

  useEffect(() => {
    if (!cutSettingsLayerId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") openCutSettings(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cutSettingsLayerId, openCutSettings]);

  if (!layer) return null;

  const code = `C${String(layerIdx).padStart(2, "0")}`;
  const shapeCount = shapes.filter((sh) => sh.layerId === layer.id).length;
  const otherLayers = layers.filter((l) => l.id !== layer.id);
  const sVal = Math.round((layer.powerPercent / 100) * settings.s_max);
  const speedMmSec = layer.speedMmMin / 60;
  const intervalMm = Math.max(0.02, layer.lineIntervalMm ?? 0.15);
  const lpi = 25.4 / intervalMm;
  const showFill =
    layer.mode === "fill" || layer.mode === "offset_fill" || layer.mode === "fill_line";

  const handleSaveToLibrary = () => {
    addMaterialPreset({
      category: "Özel",
      name: `${layer.name} Profili`,
      thicknessMm: 3,
      mode: layer.mode,
      speedMmMin: layer.speedMmMin,
      powerPercent: layer.powerPercent,
      passes: layer.passes,
      lineIntervalMm: layer.lineIntervalMm,
      fillAngleDeg: layer.fillAngleDeg,
      crossHatch: layer.crossHatch,
      kerfOffsetMm: layer.kerfOffsetMm,
      airAssist: layer.airAssist,
      constantPower: layer.constantPower,
      zStepPerPassMm: layer.zStepPerPassMm,
      notes: "Cut Settings Editor üzerinden kaydedildi.",
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) openCutSettings(null);
      }}
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] rounded-xl bg-panel border border-border text-text shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Başlık */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2.5 min-w-0">
            <input
              type="color"
              value={/^#[0-9a-fA-F]{6}$/.test(layer.swatchColor) ? layer.swatchColor : "#EF4444"}
              onChange={(e) =>
                updateLayer(layer.id, {
                  swatchColor: e.target.value.toUpperCase(),
                  color: e.target.value.toUpperCase(),
                })
              }
              title="Katman rengini değiştir"
              className="w-7 h-7 rounded cursor-pointer border border-border bg-transparent shrink-0"
            />
            <span className="px-1.5 py-0.5 rounded bg-bg border border-border font-mono text-xs text-accent shrink-0">
              {code}
            </span>
            <input
              type="text"
              value={layer.name}
              onChange={(e) => updateLayer(layer.id, { name: e.target.value })}
              className="h-7 px-2 rounded bg-bg border border-border text-sm font-semibold text-text min-w-[160px]"
            />
            <span className="text-[11px] font-mono text-muted shrink-0">
              ({shapeCount} nesne)
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMaterialLibraryModalOpen(true)}
              className="h-7 px-2 rounded border border-border bg-surface hover:border-accent text-[11px] flex items-center gap-1"
            >
              <BookOpen className="w-3.5 h-3.5 text-accent" />
              <span>Kütüphane</span>
            </button>
            <button
              type="button"
              onClick={handleSaveToLibrary}
              className="h-7 px-2 rounded border border-border bg-surface hover:border-emerald-500 text-[11px] flex items-center gap-1"
              title="Bu katman ayarlarını malzeme kütüphanesine yeni reçete olarak ekle"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-500" />
              <span>Reçete Kaydet</span>
            </button>
            <button
              type="button"
              onClick={() => openCutSettings(null)}
              className="p-1 rounded hover:bg-surface text-muted hover:text-text"
              aria-label="Kapat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* İçerik: 2 Kolonlu Düzen */}
        <div className="flex-1 overflow-y-auto p-4 grid md:grid-cols-2 gap-4">
          {/* Sol Kolon: Temel Lazer Ayarları */}
          <section className="bg-surface border border-border rounded-lg p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-muted uppercase tracking-wide flex items-center gap-1.5">
                <Settings2 className="w-3.5 h-3.5 text-accent" />
                Temel Kesim / Kazıma
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                  className="flex items-center gap-1 text-muted hover:text-text"
                >
                  {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>Göster</span>
                </button>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={layer.output}
                    onChange={(e) => updateLayer(layer.id, { output: e.target.checked })}
                    className="accent-[var(--lc-accent)]"
                  />
                  <span>Çıktı</span>
                </label>
              </div>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-muted">İşlem Modu</span>
              <select
                value={layer.mode}
                onChange={(e) => updateLayer(layer.id, { mode: e.target.value as LayerMode })}
                className="w-full h-8 px-2 rounded bg-bg border border-border text-text"
              >
                <option value="line">Line (Çizgi Kesim / Kazıma)</option>
                <option value="fill">Fill (Çift Yönlü Tarama Dolgu)</option>
                <option value="offset_fill">Offset Fill (İçe Kontur Dolgu)</option>
                <option value="fill_line">Fill + Line (Önce Dolgu, Sonra Çevre)</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <label className="space-y-1">
                <span className="text-muted flex justify-between">
                  <span>Hız (mm/dk)</span>
                  <span className="font-mono text-[10px]">{speedMmSec.toFixed(1)} mm/sn</span>
                </span>
                <DraftNumberInput
                  min={10}
                  step={50}
                  value={layer.speedMmMin}
                  onCommit={(v) => updateLayer(layer.id, { speedMmMin: v })}
                  className="w-full h-8 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>

              {caps.powerPercentControl && (
                <label className="space-y-1">
                  <span className="text-muted flex justify-between">
                    <span>Güç (%)</span>
                    <span className="font-mono text-[10px] text-accent">S{sVal}</span>
                  </span>
                  <DraftNumberInput
                    min={0}
                    max={100}
                    step={1}
                    value={layer.powerPercent}
                    onCommit={(v) => updateLayer(layer.id, { powerPercent: v })}
                    className="w-full h-8 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                </label>
              )}

              <label className="space-y-1">
                <span className="text-muted">Tekrar (Passes)</span>
                <DraftNumberInput
                  min={1}
                  max={50}
                  step={1}
                  round
                  value={layer.passes}
                  onCommit={(v) => updateLayer(layer.id, { passes: v })}
                  className="w-full h-8 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>

              {caps.zAxisControl && (
                <label className="space-y-1">
                  <span className="text-muted">Z Adımı / Pass (mm)</span>
                  <input
                    type="number"
                    step={0.1}
                    value={layer.zStepPerPassMm ?? 0}
                    onChange={(e) =>
                      updateLayer(layer.id, { zStepPerPassMm: Number(e.target.value) || 0 })
                    }
                    title="Pozitif değer her geçişte odak noktasını aşağı (-Z) indirir"
                    className="w-full h-8 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                </label>
              )}
            </div>

            {caps.airAssistAndConstantPower && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-border bg-panel cursor-pointer text-xs">
                  <span className="flex items-center gap-1.5">
                    <Wind className="w-3.5 h-3.5 text-cyan-500" />
                    <span>Hava (M8/M9)</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={layer.airAssist ?? false}
                    onChange={(e) => updateLayer(layer.id, { airAssist: e.target.checked })}
                    className="accent-[var(--lc-accent)]"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-border bg-panel cursor-pointer text-xs">
                  <span className="flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-amber-500" />
                    <span>Sabit Güç (M3)</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={layer.constantPower ?? false}
                    onChange={(e) => updateLayer(layer.id, { constantPower: e.target.checked })}
                    className="accent-[var(--lc-accent)]"
                  />
                </label>
              </div>
            )}
          </section>

          {/* Sağ Kolon: Dolgu & Gelişmiş CAM */}
          <section className="bg-surface border border-border rounded-lg p-3.5 space-y-3">
            <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">
              Dolgu &amp; Gelişmiş CAM
            </div>

            {showFill && (
              <div className="p-2.5 rounded border border-border/80 bg-bg/50 space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-muted text-[11px]">Satır Aralığı (mm)</span>
                    <input
                      type="number"
                      min={0.02}
                      max={5}
                      step={0.01}
                      value={roundMm(intervalMm)}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          lineIntervalMm: Math.max(0.02, Number(e.target.value) || 0.15),
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted text-[11px]">LPI (Lines/in)</span>
                    <input
                      type="number"
                      min={5}
                      max={1270}
                      step={5}
                      value={Math.round(lpi)}
                      onChange={(e) => {
                        const nextLpi = Math.max(5, Number(e.target.value) || 170);
                        updateLayer(layer.id, {
                          lineIntervalMm: Math.round((25.4 / nextLpi) * 1000) / 1000,
                        });
                      }}
                      className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                    />
                  </label>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] text-muted">
                    <span>Açı (°)</span>
                    <input
                      type="number"
                      step={5}
                      value={layer.fillAngleDeg ?? 0}
                      onChange={(e) =>
                        updateLayer(layer.id, { fillAngleDeg: Number(e.target.value) || 0 })
                      }
                      className="w-16 h-7 px-1.5 rounded bg-bg border border-border font-mono text-right text-text"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={layer.crossHatch ?? false}
                      onChange={(e) => updateLayer(layer.id, { crossHatch: e.target.checked })}
                      className="accent-[var(--lc-accent)]"
                    />
                    <span>Çapraz Tarama</span>
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted text-[11px]">Dolgu Gruplama</span>
                    <select
                      value={layer.fillGroupMode ?? "all"}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          fillGroupMode: e.target.value as FillGroupMode,
                        })
                      }
                      className="w-full h-7 px-1.5 rounded bg-bg border border-border text-text"
                    >
                      <option value="all">Tümünü Birlikte</option>
                      <option value="group">Grupları Birlikte</option>
                      <option value="individual">Her Şekli Ayrı</option>
                    </select>
                  </label>
                </div>
                <label className="flex items-center justify-between gap-2 text-[11px] text-muted pt-1 border-t border-border/60">
                  <span>Dolgu Overscan (mm)</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    step={0.5}
                    value={layer.fillOverscanMm ?? 0}
                    onChange={(e) =>
                      updateLayer(layer.id, {
                        fillOverscanMm: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    title="Vektör Fill tarama satırı başında/sonunda lazer kapalı hızlanma payı"
                    className="w-20 h-7 px-1.5 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                </label>

                <div className="pt-1 border-t border-border/60 space-y-1.5">
                  <label className="flex items-center justify-between cursor-pointer text-[11px]">
                    <span className="text-text font-medium">Rampa Modu (Damga / Eğimli Kenar)</span>
                    <input
                      type="checkbox"
                      checked={layer.rampEnabled ?? false}
                      onChange={(e) => updateLayer(layer.id, { rampEnabled: e.target.checked })}
                      className="accent-[var(--lc-accent)]"
                    />
                  </label>
                  {layer.rampEnabled && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-0.5 text-[10px]">
                        <span className="text-muted">Uzunluk (mm)</span>
                        <input
                          type="number"
                          min={0.2}
                          step={0.2}
                          value={layer.rampLengthMm ?? 2.0}
                          onChange={(e) =>
                            updateLayer(layer.id, {
                              rampLengthMm: Math.max(0.2, Number(e.target.value) || 2.0),
                            })
                          }
                          className="w-full h-6 px-1.5 rounded bg-bg border border-border font-mono text-right text-text"
                        />
                      </label>
                      <label className="space-y-0.5 text-[10px]">
                        <span className="text-muted">Dış Güç (%)</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={layer.rampOuterPowerPct ?? 15}
                          onChange={(e) =>
                            updateLayer(layer.id, {
                              rampOuterPowerPct: Math.min(100, Math.max(0, Number(e.target.value) || 15)),
                            })
                          }
                          className="w-full h-6 px-1.5 rounded bg-bg border border-border font-mono text-right text-text"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Perforasyon (Kesikli Kesim) */}
            <div className="p-2.5 rounded border border-border/80 bg-bg/50 space-y-2 text-xs">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="font-medium text-text">Perforasyon (Kesikli Kesim)</span>
                <input
                  type="checkbox"
                  checked={layer.perforationEnabled ?? false}
                  onChange={(e) =>
                    updateLayer(layer.id, { perforationEnabled: e.target.checked })
                  }
                  className="accent-[var(--lc-accent)]"
                />
              </label>
              {layer.perforationEnabled && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-muted text-[11px]">Kes (mm)</span>
                    <input
                      type="number"
                      min={0.1}
                      step={0.5}
                      value={layer.perforationCutMm ?? 3}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          perforationCutMm: Math.max(0.1, Number(e.target.value) || 3),
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-muted text-[11px]">Atla (mm)</span>
                    <input
                      type="number"
                      min={0.1}
                      step={0.5}
                      value={layer.perforationSkipMm ?? 1.5}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          perforationSkipMm: Math.max(0.1, Number(e.target.value) || 1.5),
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Kerf Offset (mm)</span>
                <input
                  type="number"
                  step={0.02}
                  value={layer.kerfOffsetMm ?? 0}
                  onChange={(e) =>
                    updateLayer(layer.id, { kerfOffsetMm: Number(e.target.value) || 0 })
                  }
                  className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Overcut (mm)</span>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={layer.overcutMm ?? 0}
                  onChange={(e) =>
                    updateLayer(layer.id, { overcutMm: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Lead-In (mm)</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={layer.leadInMm ?? 0}
                  onChange={(e) =>
                    updateLayer(layer.id, { leadInMm: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Lead-Out (mm)</span>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={layer.leadOutMm ?? 0}
                  onChange={(e) =>
                    updateLayer(layer.id, { leadOutMm: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Lead-In Tipi</span>
                <select
                  value={layer.leadInType ?? "line"}
                  onChange={(e) =>
                    updateLayer(layer.id, { leadInType: e.target.value as "line" | "arc" })
                  }
                  className="w-full h-7 px-1.5 rounded bg-bg border border-border text-text"
                >
                  <option value="line">Doğrusal</option>
                  <option value="arc">Teğetsel Yay</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Lead Açısı (°)</span>
                <input
                  type="number"
                  step={5}
                  value={layer.leadAngleDeg ?? 45}
                  onChange={(e) =>
                    updateLayer(layer.id, { leadAngleDeg: Number(e.target.value) || 45 })
                  }
                  className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                />
              </label>
              <label className="space-y-1">
                <span className="text-muted text-[11px]">Kesim Yönü</span>
                <select
                  value={layer.cutDirection ?? "auto"}
                  onChange={(e) =>
                    updateLayer(layer.id, { cutDirection: e.target.value as CutDirection })
                  }
                  className="w-full h-7 px-1.5 rounded bg-bg border border-border text-text"
                >
                  <option value="auto">Otomatik</option>
                  <option value="cw">Saat Yönü (CW)</option>
                  <option value="ccw">Ters (CCW)</option>
                </select>
              </label>
            </div>

            {/* Köprüler (Tabs) */}
            <div className="p-2.5 rounded border border-border/80 bg-bg/50 space-y-2 text-xs">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="font-medium">Tutma Köprüleri (Tabs / Bridges)</span>
                <input
                  type="checkbox"
                  checked={layer.tabsEnabled ?? false}
                  onChange={(e) => updateLayer(layer.id, { tabsEnabled: e.target.checked })}
                  className="accent-[var(--lc-accent)]"
                />
              </label>
              {layer.tabsEnabled && (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-2">
                    <label className="space-y-1">
                      <span className="text-muted text-[11px]">Aralık (mm)</span>
                      <input
                        type="number"
                        min={5}
                        step={5}
                        value={layer.tabSpacingMm ?? 40}
                        onChange={(e) =>
                          updateLayer(layer.id, {
                            tabSpacingMm: Math.max(5, Number(e.target.value) || 40),
                          })
                        }
                        className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-muted text-[11px]">Boyut (mm)</span>
                      <input
                        type="number"
                        min={0.1}
                        step={0.1}
                        value={layer.tabSizeMm ?? 0.6}
                        onChange={(e) =>
                          updateLayer(layer.id, {
                            tabSizeMm: Math.max(0.1, Number(e.target.value) || 0.6),
                          })
                        }
                        className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-muted text-[11px]">Güç (%)</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={5}
                        value={layer.tabPowerPercent ?? 0}
                        onChange={(e) =>
                          updateLayer(layer.id, {
                            tabPowerPercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                          })
                        }
                        className="w-full h-7 px-2 rounded bg-bg border border-border font-mono text-right text-text"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer text-[11px] text-muted">
                    <input
                      type="checkbox"
                      checked={layer.tabExcludeCorners ?? true}
                      onChange={(e) => updateLayer(layer.id, { tabExcludeCorners: e.target.checked })}
                      className="accent-[var(--lc-accent)]"
                    />
                    <span>Keskin köşelerden kaçın (Smart Tabs)</span>
                  </label>
                </div>
              )}
            </div>

            {/* Vinil / Plotter Katman Ayarları */}
            {machineSettings.machineMode === "vinyl_plotter" && (
              <div className="p-2.5 rounded border border-purple-500/40 bg-purple-500/5 space-y-2 text-xs">
                <div className="font-semibold text-purple-400">
                  Vinil / Plotter Katman Ayarları (Cameo 5 Alpha Çift Yuva)
                </div>
                <div className="grid grid-cols-2 gap-2 items-center">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Katman Bıçak Ofseti (-1 = genel)</span>
                    <input type="number" step={0.05} min={-1} max={3} value={layer.bladeOffsetOverrideMm ?? -1} onChange={(e) => updateLayer(layer.id, { bladeOffsetOverrideMm: Number(e.target.value) })} className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text" />
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-[11px] text-muted pt-4">
                    <input type="checkbox" checked={Boolean(layer.penSwapPause)} onChange={(e) => updateLayer(layer.id, { penSwapPause: e.target.checked })} className="accent-[var(--lc-accent)]" />
                    <span>Katman Öncesi Kalem Değişim (M0)</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-purple-500/20">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Takım Yuvası (Tool Holder)</span>
                    <select
                      value={layer.vinylToolHolder ?? 1}
                      onChange={(e) =>
                        updateLayer(layer.id, { vinylToolHolder: Number(e.target.value) === 2 ? 2 : 1 })
                      }
                      className="w-full h-7 rounded bg-bg border border-border px-2 text-text"
                    >
                      <option value={1}>Yuva 1 (Ana Kesim)</option>
                      <option value={2}>Yuva 2 (Kalem / Enerjili)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Takım Türü</span>
                    <select
                      value={layer.vinylToolKind ?? "autoblade"}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          vinylToolKind: e.target.value as NonNullable<typeof layer.vinylToolKind>,
                        })
                      }
                      className="w-full h-7 rounded bg-bg border border-border px-2 text-text"
                    >
                      <option value="autoblade">AutoBlade</option>
                      <option value="pen">Kalem / Sketch (FC0)</option>
                      <option value="heat-pen">Heat Pen (Folyo)</option>
                      <option value="emboss">Emboss (Kabartma)</option>
                      <option value="ratchet">Ratchet Bıçak</option>
                      <option value="deep-cut">Deep-Cut Bıçak</option>
                      <option value="kraft">Kraft Bıçak</option>
                      <option value="rotary">Rotary Bıçak</option>
                      <option value="punch">Punch (Delik)</option>
                    </select>
                  </label>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">AutoBlade (0–10, -1=Man)</span>
                    <input
                      type="number"
                      min={-1}
                      max={10}
                      value={layer.vinylAutobladeDepth ?? -1}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          vinylAutobladeDepth: Math.max(-1, Math.min(10, Number(e.target.value))),
                        })
                      }
                      className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Basınç (1–40, 0=Genel)</span>
                    <input
                      type="number"
                      min={0}
                      max={40}
                      value={layer.vinylForce ?? 0}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          vinylForce: Math.max(0, Math.min(40, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-muted">Hız (1–30, 0=Genel)</span>
                    <input
                      type="number"
                      min={0}
                      max={30}
                      value={layer.vinylSpeed ?? 0}
                      onChange={(e) =>
                        updateLayer(layer.id, {
                          vinylSpeed: Math.max(0, Math.min(30, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-full h-7 rounded bg-bg border border-border px-2 font-mono text-text"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Alt Katmanlar (Sub-Layers) */}
            <div className="p-2.5 rounded border border-border/80 bg-bg/50 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium">
                  Alt Katmanlar ({(layer.subLayers ?? []).length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next: SubLayerConfig = {
                      mode: "line",
                      speedMmMin: Math.max(100, Math.round(layer.speedMmMin * 0.5)),
                      powerPercent: layer.powerPercent,
                      passes: 1,
                      lineIntervalMm: layer.lineIntervalMm ?? 0.15,
                      fillAngleDeg: layer.fillAngleDeg ?? 0,
                      crossHatch: false,
                      fillOverscanMm: 0,
                      kerfOffsetMm: 0,
                      airAssist: layer.airAssist ?? false,
                      constantPower: layer.constantPower ?? false,
                      zStepPerPassMm: 0,
                      perforationEnabled: false,
                      perforationCutMm: 3,
                      perforationSkipMm: 1.5,
                    };
                    updateLayer(layer.id, { subLayers: [...(layer.subLayers ?? []), next] });
                  }}
                  className="h-6 px-2 rounded border border-accent/50 bg-accent/15 text-accent text-[10px] flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" /> Geçiş Ekle
                </button>
              </div>
              {(layer.subLayers ?? []).map((sub, sIdx) => (
                <div
                  key={sIdx}
                  className="grid grid-cols-[1fr_60px_54px_40px_22px] gap-1 items-center bg-panel p-1.5 rounded border border-border/60 text-[10px]"
                >
                  <select
                    value={sub.mode}
                    onChange={(e) => {
                      const next = (layer.subLayers ?? []).map((it, i) =>
                        i === sIdx ? { ...it, mode: e.target.value as LayerMode } : it,
                      );
                      updateLayer(layer.id, { subLayers: next });
                    }}
                    className="h-6 px-1 rounded bg-bg border border-border text-text"
                  >
                    <option value="line">Line</option>
                    <option value="fill">Fill</option>
                    <option value="offset_fill">OFill</option>
                    <option value="fill_line">F+L</option>
                  </select>
                  <DraftNumberInput
                    min={10}
                    value={sub.speedMmMin}
                    onCommit={(v) => {
                      const next = (layer.subLayers ?? []).map((it, i) =>
                        i === sIdx ? { ...it, speedMmMin: v } : it,
                      );
                      updateLayer(layer.id, { subLayers: next });
                    }}
                    title="Hız (mm/dk)"
                    className="h-6 px-1 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                  <DraftNumberInput
                    min={0}
                    max={100}
                    value={sub.powerPercent}
                    onCommit={(v) => {
                      const next = (layer.subLayers ?? []).map((it, i) =>
                        i === sIdx ? { ...it, powerPercent: v } : it,
                      );
                      updateLayer(layer.id, { subLayers: next });
                    }}
                    title="Güç (%)"
                    className="h-6 px-1 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={sub.passes}
                    onChange={(e) => {
                      const next = (layer.subLayers ?? []).map((it, i) =>
                        i === sIdx ? { ...it, passes: Math.max(1, Math.round(Number(e.target.value) || 1)) } : it,
                      );
                      updateLayer(layer.id, { subLayers: next });
                    }}
                    title="Geçiş"
                    className="h-6 px-1 rounded bg-bg border border-border font-mono text-right text-text"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = (layer.subLayers ?? []).filter((_, i) => i !== sIdx);
                      updateLayer(layer.id, { subLayers: next });
                    }}
                    className="h-6 w-5 flex items-center justify-center text-muted hover:text-danger"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Alt İşlem Çubuğu */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-panel-alt border-t border-border">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const copyId = duplicateLayer(layer.id);
                if (copyId) openCutSettings(copyId);
              }}
              className="h-7 px-2 rounded border border-border bg-surface hover:border-accent text-[11px] flex items-center gap-1"
            >
              <Copy className="w-3 h-3" />
              <span>Çoğalt</span>
            </button>

            <div className="flex items-center gap-1 px-1.5 h-7 rounded border border-border bg-surface text-[11px]">
              <Merge className="w-3 h-3 text-muted" />
              <select
                defaultValue=""
                disabled={otherLayers.length === 0}
                onChange={(e) => {
                  if (e.target.value) {
                    mergeLayers(layer.id, e.target.value);
                    openCutSettings(e.target.value);
                  }
                  e.target.value = "";
                }}
                className="bg-transparent text-[11px] text-text focus:outline-none disabled:opacity-40"
              >
                <option value="">Birleştir...</option>
                {otherLayers.map((ol) => (
                  <option key={ol.id} value={ol.id}>
                    → {ol.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1 px-1.5 h-7 rounded border border-border bg-surface text-[11px]">
              <Split className="w-3 h-3 text-muted" />
              <select
                defaultValue=""
                disabled={shapeCount < 2}
                onChange={(e) => {
                  if (e.target.value === "by_shape" || e.target.value === "open_vs_closed") {
                    splitLayer(layer.id, e.target.value);
                  }
                  e.target.value = "";
                }}
                className="bg-transparent text-[11px] text-text focus:outline-none disabled:opacity-40"
              >
                <option value="">Ayrıştır...</option>
                <option value="by_shape">Her Nesne Ayrı</option>
                <option value="open_vs_closed">Açık / Kapalı</option>
              </select>
            </div>

            <button
              type="button"
              disabled={layers.length <= 1}
              onClick={() => deleteLayer(layer.id)}
              className="h-7 px-2 rounded border border-border bg-surface hover:border-danger text-danger text-[11px] flex items-center gap-1 disabled:opacity-35"
            >
              <Trash2 className="w-3 h-3" />
              <span>Sil</span>
            </button>

            <button
              type="button"
              onClick={saveLayersAsDefault}
              title="Mevcut katman isimlerini ve ayarlarını kullanıcı varsayılanı olarak kaydet (her açılışta ve yeni projede yüklenir)"
              className="h-7 px-2.5 rounded border border-accent/50 bg-accent/10 hover:bg-accent/20 text-text text-[11px] font-medium"
            >
              Varsayılan Kaydet
            </button>

            {hasCustomDefaultLayers && (
              <button
                type="button"
                onClick={resetDefaultLayers}
                title="Kaydedilmiş özel katman paletini silip fabrika varsayılanlarına dön"
                className="h-7 px-2 rounded border border-border bg-surface hover:bg-bg text-muted hover:text-text text-[11px]"
              >
                Varsayılanı Sıfırla
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => openCutSettings(null)}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 text-white text-xs font-medium"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
}

interface DraftNumberInputProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  round?: boolean;
  title?: string;
  className?: string;
  onCommit: (val: number) => void;
}

function DraftNumberInput({
  value,
  min,
  max,
  step = 1,
  round = false,
  title,
  className,
  onCommit,
}: DraftNumberInputProps) {
  const fmt = (v: number) => (Number.isFinite(v) ? String(v) : "0");
  const [draft, setDraft] = useState(() => fmt(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(fmt(value));
    }
  }, [value, focused]);

  const clampAndCommit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") {
      setDraft(fmt(value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(fmt(value));
      return;
    }
    let next = round ? Math.round(parsed) : parsed;
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    onCommit(next);
    setDraft(fmt(next));
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      title={title}
      value={focused ? draft : fmt(value)}
      onFocus={(e) => {
        setFocused(true);
        setDraft(fmt(value));
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (trimmed === "") return;
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) return;
        const next = round ? Math.round(parsed) : parsed;
        if (min !== undefined && next < min) return;
        if (max !== undefined && next > max) return;
        onCommit(next);
      }}
      onBlur={(e) => {
        setFocused(false);
        clampAndCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          setDraft(fmt(value));
          setFocused(false);
          e.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}
