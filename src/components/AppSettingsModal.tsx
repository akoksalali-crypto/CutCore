import { useEffect, useState } from "react";
import {
  Circle,
  Keyboard,
  LayoutGrid,
  MousePointer2,
  Palette,
  RotateCcw,
  Save,
  Settings,
  SlidersHorizontal,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { errorToText, tauriApi } from "../services/tauriApi";

type SettingsTab = "appearance" | "workspace";

const ICON_SCALE_PRESETS = [
  { label: "Küçük", value: 0.9 },
  { label: "Normal", value: 1.0 },
  { label: "Büyük", value: 1.25 },
  { label: "Çok Büyük", value: 1.5 },
];

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: "Ctrl + ,", desc: "Program Ayarları" },
  { keys: "Alt + Shift + W", desc: "Tuval görünümü: Tel Kafes / Dolu / Opak" },
  { keys: "V / R / C / L / G / P", desc: "Seçim ve çizim araçları" },
  { keys: "N / F / O", desc: "Düğüm, Bağımsız Radius, Başlangıç Noktası" },
  { keys: "Ctrl + Z / Ctrl + Y", desc: "Geri al / İleri al" },
  { keys: "Ctrl + G / Ctrl + U", desc: "Grupla / Grubu çöz" },
  { keys: "Space + Sürükle", desc: "Tuvali kaydır (Pan)" },
];

export function AppSettingsModal() {
  const [tab, setTab] = useState<SettingsTab>("appearance");
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [trayDataDir, setTrayDataDir] = useState("");

  const {
    appSettings,
    appSettingsModalOpen,
    setAppSettings,
    resetAppSettings,
    setAppSettingsModalOpen,
    setThemeModalOpen,
    setMachineSettingsModalOpen,
    resetWorkspaceLayout,
    pushToast,
  } = useAppStore();

  useEffect(() => {
    if (!appSettingsModalOpen) return;
    tauriApi
      .getTrayInfo()
      .then((info) => {
        setAutostartEnabled(info.autostartEnabled);
        setTrayDataDir(info.dataDir);
      })
      .catch(() => {});
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAppSettingsModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [appSettingsModalOpen, setAppSettingsModalOpen]);

  if (!appSettingsModalOpen) return null;

  const iconPct = Math.round(appSettings.toolbarIconScale * 100);
  const fontPct = Math.round(appSettings.uiFontScale * 100);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setAppSettingsModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-3xl h-[540px] max-h-[90vh] rounded-xl bg-panel border border-border text-text shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Başlık */}
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold">Program Ayarları</h2>
              <p className="text-[11px] text-muted">
                Araç çubuğu ikon boyutları, arayüz ölçeği ve çalışma alanı tercihleri
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAppSettingsModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
            aria-label="Kapat"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Gövde: Kategori Menüsü + İçerik */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <nav className="w-48 shrink-0 bg-panel-alt border-r border-border p-2 space-y-1">
            <button
              type="button"
              onClick={() => setTab("appearance")}
              className={`w-full px-3 py-2 rounded-lg text-left text-xs flex items-center gap-2 transition-colors ${
                tab === "appearance"
                  ? "bg-accent/20 text-accent font-medium border border-accent/40"
                  : "text-muted hover:text-text hover:bg-surface border border-transparent"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Görünüm &amp; İkonlar</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("workspace")}
              className={`w-full px-3 py-2 rounded-lg text-left text-xs flex items-center gap-2 transition-colors ${
                tab === "workspace"
                  ? "bg-accent/20 text-accent font-medium border border-accent/40"
                  : "text-muted hover:text-text hover:bg-surface border border-transparent"
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              <span>Çalışma Alanı</span>
            </button>
          </nav>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {tab === "appearance" ? (
              <>
                {/* Araç Çubuğu İkon Boyutu */}
                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-text">
                        Araç Çubuğu İkon Boyutu
                      </div>
                      <div className="text-[10px] text-muted mt-0.5">
                        Sol çizim araçları, CAD işlem çubuğu ve alt katman paletini vektörel olarak ölçekler
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-bg border border-border font-mono text-xs text-accent">
                      %{iconPct}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[10px] font-mono text-muted">85%</span>
                    <input
                      type="range"
                      min={85}
                      max={160}
                      step={5}
                      value={iconPct}
                      onChange={(e) =>
                        setAppSettings({ toolbarIconScale: Number(e.target.value) / 100 })
                      }
                      className="flex-1 accent-[var(--lc-accent)]"
                    />
                    <span className="text-[10px] font-mono text-muted">160%</span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {ICON_SCALE_PRESETS.map((p) => {
                      const active = Math.abs(appSettings.toolbarIconScale - p.value) < 0.02;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setAppSettings({ toolbarIconScale: p.value })}
                          className={`h-7 px-2.5 rounded border text-[11px] transition-colors ${
                            active
                              ? "bg-accent/20 border-accent text-accent font-medium"
                              : "bg-panel border-border text-muted hover:text-text"
                          }`}
                        >
                          {p.label} (%{Math.round(p.value * 100)})
                        </button>
                      );
                    })}
                  </div>

                  {/* Canlı Önizleme */}
                  <div className="pt-2 border-t border-border">
                    <div className="text-[10px] text-muted mb-1.5">Canlı Önizleme</div>
                    <div className="flex items-center gap-2 p-2 rounded bg-bg border border-border overflow-x-auto">
                      <div className="lc-tool-btn rounded-md border border-accent bg-accent/20 text-accent flex flex-col items-center justify-center px-1">
                        <MousePointer2 />
                        {appSettings.showToolbarLabels && (
                          <span className="text-[9px] leading-none mt-0.5">Seç</span>
                        )}
                      </div>
                      <div className="lc-tool-btn rounded-md border border-border bg-surface text-text flex flex-col items-center justify-center px-1">
                        <Square />
                        {appSettings.showToolbarLabels && (
                          <span className="text-[9px] leading-none mt-0.5">Kare</span>
                        )}
                      </div>
                      <div className="lc-tool-btn rounded-md border border-border bg-surface text-text flex flex-col items-center justify-center px-1">
                        <Circle />
                        {appSettings.showToolbarLabels && (
                          <span className="text-[9px] leading-none mt-0.5">Daire</span>
                        )}
                      </div>
                      <div className="w-px h-6 bg-border mx-1" />
                      <div className="lc-cad-btn rounded border border-border bg-panel text-text flex items-center justify-center px-1">
                        <Save />
                      </div>
                      <div className="lc-cad-btn rounded border border-border bg-panel text-text flex items-center justify-center px-1">
                        <Undo2 />
                      </div>
                      <div className="w-px h-6 bg-border mx-1" />
                      <div className="lc-layer-btn rounded bg-red-500 text-white text-[10px] font-mono font-bold flex items-center justify-center px-1">
                        01
                      </div>
                    </div>
                  </div>
                </section>

                {/* Etiket Gösterimi */}
                <section className="bg-surface border border-border rounded-lg p-3.5">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-semibold text-text">
                        Sol Araç Çubuğunda Kısa Etiket Göster
                      </div>
                      <div className="text-[10px] text-muted mt-0.5">
                        Çizim ve düzenleme ikonlarının altında Türkçe kısa isimler gösterir
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={appSettings.showToolbarLabels}
                      onChange={(e) => setAppSettings({ showToolbarLabels: e.target.checked })}
                      className="accent-[var(--lc-accent)] w-4 h-4"
                    />
                  </label>
                </section>

                {/* Dil Seçimi (TR / EN) */}
                <section className="bg-surface border border-border rounded-lg p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-text">
                      {appSettings.language === "en" ? "Interface Language" : "Arayüz Dili"}
                    </div>
                    <div className="text-[10px] text-muted mt-0.5">
                      {appSettings.language === "en"
                        ? "Instant Turkish / English switch without reload"
                        : "Sayfa yenilenmeden anında Türkçe / İngilizce geçişi"}
                    </div>
                  </div>
                  <div className="flex rounded overflow-hidden border border-border bg-bg shrink-0">
                    <button
                      type="button"
                      onClick={() => setAppSettings({ language: "tr" })}
                      className={`h-7 px-3 text-xs font-medium ${
                        appSettings.language !== "en" ? "bg-accent text-white" : "text-muted hover:text-text"
                      }`}
                    >
                      TR
                    </button>
                    <button
                      type="button"
                      onClick={() => setAppSettings({ language: "en" })}
                      className={`h-7 px-3 text-xs font-medium border-l border-border ${
                        appSettings.language === "en" ? "bg-accent text-white" : "text-muted hover:text-text"
                      }`}
                    >
                      EN
                    </button>
                  </div>
                </section>

                {/* Sistem Tepsisi & Windows Başlangıç */}
                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-2.5">
                  <div className="text-xs font-semibold text-text">
                    Sistem Tepsisi & Windows Başlangıcı
                  </div>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs text-text">Kapatınca (X) Tepsiye Gizle</div>
                      <div className="text-[10px] text-muted">
                        Arka planda GRBL ve LAN izleme çalışmaya devam eder; gizliyken ağır grafikler uyur.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={appSettings.closeToTray !== false}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAppSettings({ closeToTray: checked });
                        void tauriApi.setCloseToTray(checked).catch(() => {});
                      }}
                      className="accent-[var(--lc-accent)] w-4 h-4 shrink-0"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs text-text">Windows Açılışında Tepside Başlat</div>
                      <div className="text-[10px] text-muted">
                        `HKCU\...\Run` üzerine `--tray-only` bayrağıyla otomatik başlangıç kaydı ekler.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autostartEnabled}
                      onChange={(e) => {
                        const want = e.target.checked;
                        tauriApi
                          .setAutostartEnabled(want)
                          .then((applied) => {
                            setAutostartEnabled(applied);
                            pushToast(
                              "success",
                              applied
                                ? "Windows açılışında başlatma etkinleştirildi."
                                : "Otomatik başlatma kaldırıldı.",
                            );
                          })
                          .catch((err) => pushToast("error", errorToText(err)));
                      }}
                      className="accent-[var(--lc-accent)] w-4 h-4 shrink-0"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/60">
                    <button
                      type="button"
                      onClick={() =>
                        tauriApi
                          .openDataFolder()
                          .catch((err) => pushToast("error", errorToText(err)))
                      }
                      title={trayDataDir}
                      className="h-7 px-2.5 rounded border border-border bg-bg text-[11px] text-text hover:border-accent"
                    >
                      Veri Klasörünü Aç
                    </button>
                    <button
                      type="button"
                      onClick={() => void tauriApi.quitAppConfirmed()}
                      className="h-7 px-2.5 rounded border border-red-500/50 bg-red-500/15 text-[11px] text-red-400 hover:bg-red-500/25 font-medium"
                    >
                      Uygulamadan Güvenli Çıkış
                    </button>
                  </div>
                </section>

                {/* Genel Arayüz Yazı Boyutu */}
                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-text">
                        Genel Arayüz Yazı Boyutu
                      </div>
                      <div className="text-[10px] text-muted mt-0.5">
                        Panel, sekme ve etiket yazı boyutunu ayarlar
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded bg-bg border border-border font-mono text-xs text-accent">
                        %{fontPct}
                      </span>
                      {Math.abs(appSettings.uiFontScale - 1.0) > 0.01 && (
                        <button
                          type="button"
                          onClick={() => setAppSettings({ uiFontScale: 1.0 })}
                          className="h-6 px-1.5 rounded border border-border bg-panel text-[10px] text-muted hover:text-text"
                        >
                          %100
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[10px] font-mono text-muted">85%</span>
                    <input
                      type="range"
                      min={85}
                      max={130}
                      step={5}
                      value={fontPct}
                      onChange={(e) =>
                        setAppSettings({ uiFontScale: Number(e.target.value) / 100 })
                      }
                      className="flex-1 accent-[var(--lc-accent)]"
                    />
                    <span className="text-[10px] font-mono text-muted">130%</span>
                  </div>
                </section>

                {/* Tuval Mod Görünümü (Line / Fill) */}
                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-3">
                  <div>
                    <div className="text-xs font-semibold text-text">
                      Tuval Mod Görünümü (Line / Fill)
                    </div>
                    <div className="text-[10px] text-muted mt-0.5">
                      Katman moduna göre (Line, Fill, Offset Fill, Fill+Line) nesnelerin tuvaldeki önizleme stilini belirler
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "wireframe", label: "Tel Kafes" },
                        { id: "filled_smooth", label: "Dolu (Yarı Saydam)" },
                        { id: "filled_solid", label: "Dolu (Opak)" },
                      ] as const
                    ).map((opt) => {
                      const active = appSettings.canvasRenderMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAppSettings({ canvasRenderMode: opt.id })}
                          className={`h-8 px-2 rounded border text-[11px] transition-colors ${
                            active
                              ? "bg-accent/20 border-accent text-accent font-medium"
                              : "bg-panel border-border text-muted hover:text-text"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  <label className="flex items-center justify-between gap-3 cursor-pointer pt-1 border-t border-border/70">
                    <span className="text-[11px] text-text">
                      Dolgu katmanlarında tarama açısı / çapraz tarama çizgilerini göster
                    </span>
                    <input
                      type="checkbox"
                      checked={appSettings.showFillHatch}
                      onChange={(e) => setAppSettings({ showFillHatch: e.target.checked })}
                      className="accent-[var(--lc-accent)] w-4 h-4 shrink-0"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-[11px] text-text">
                      Çıktısı kapalı katmanları tuvalde soluklaştır
                    </span>
                    <input
                      type="checkbox"
                      checked={appSettings.dimNonOutputLayers}
                      onChange={(e) => setAppSettings({ dimNonOutputLayers: e.target.checked })}
                      className="accent-[var(--lc-accent)] w-4 h-4 shrink-0"
                    />
                  </label>
                </section>
              </>
            ) : (
              <>
                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-2.5">
                  <div className="text-xs font-semibold text-text">Hızlı Ayar Erişimi</div>
                  <div className="grid sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAppSettingsModalOpen(false);
                        setThemeModalOpen(true);
                      }}
                      className="p-3 rounded-lg border border-border bg-panel hover:border-accent text-left space-y-1 transition-colors"
                    >
                      <Palette className="w-4 h-4 text-accent" />
                      <div className="text-xs font-medium text-text">Tema &amp; Renkler</div>
                      <div className="text-[10px] text-muted">Koyu/Açık temalar ve ızgara</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAppSettingsModalOpen(false);
                        setMachineSettingsModalOpen(true);
                      }}
                      className="p-3 rounded-lg border border-border bg-panel hover:border-accent text-left space-y-1 transition-colors"
                    >
                      <Settings className="w-4 h-4 text-accent" />
                      <div className="text-xs font-medium text-text">Makine &amp; Orijin</div>
                      <div className="text-[10px] text-muted">Alan, Home ve GRBL $$</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        resetWorkspaceLayout();
                        pushToast("info", "Araç çubuğu düzeni varsayılana sıfırlandı.");
                      }}
                      className="p-3 rounded-lg border border-border bg-panel hover:border-accent text-left space-y-1 transition-colors"
                    >
                      <LayoutGrid className="w-4 h-4 text-accent" />
                      <div className="text-xs font-medium text-text">Düzeni Sıfırla</div>
                      <div className="text-[10px] text-muted">Çubukları varsayılan konuma al</div>
                    </button>
                  </div>
                </section>

                <section className="bg-surface border border-border rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-text">
                    <Keyboard className="w-3.5 h-3.5 text-accent" />
                    <span>Önemli Klavye Kısayolları</span>
                  </div>
                  <div className="divide-y divide-border/70">
                    {SHORTCUTS.map((s) => (
                      <div key={s.keys} className="py-1.5 flex items-center justify-between text-xs gap-3">
                        <span className="text-muted">{s.desc}</span>
                        <kbd className="px-1.5 py-0.5 rounded bg-bg border border-border font-mono text-[10px] text-text whitespace-nowrap">
                          {s.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>

        {/* Alt Bar */}
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-t border-border">
          <button
            type="button"
            onClick={() => {
              resetAppSettings();
              pushToast("info", "Program ayarları varsayılana sıfırlandı.");
            }}
            className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Varsayılana Sıfırla</span>
          </button>
          <button
            type="button"
            onClick={() => setAppSettingsModalOpen(false)}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 text-white text-xs font-medium"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
}
