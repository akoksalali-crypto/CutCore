import { Check, Palette, RotateCcw, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { THEME_PRESETS, resolveEffectiveAccent } from "../theme/themes";

const ACCENT_SWATCHES = [
  "#3B82F6",
  "#06B6D4",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#8B5CF6",
  "#EC4899",
];

export function ThemeModal() {
  const { theme, themeModalOpen, setTheme, resetTheme, setThemeModalOpen } = useAppStore();

  if (!themeModalOpen) return null;

  const effectiveAccent = resolveEffectiveAccent(theme);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setThemeModalOpen(false);
      }}
    >
      <div
        className="w-full max-w-xl rounded-xl bg-panel border border-border text-text shadow-2xl overflow-hidden"
      >
        {/* Başlık */}
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-b border-border">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold">Tema &amp; Görünüm Ayarları</h2>
          </div>
          <button
            type="button"
            onClick={() => setThemeModalOpen(false)}
            className="p-1 rounded hover:bg-surface text-muted hover:text-text"
            aria-label="Kapat"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-5 max-h-[80vh] overflow-y-auto">
          {/* Hazır Tema Kartları */}
          <section className="space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">
              Hazır Temalar
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {THEME_PRESETS.map((preset) => {
                const active = theme.presetId === preset.id;
                const c = preset.colors;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setTheme({ presetId: preset.id, accentOverride: null })}
                    className={`text-left rounded-lg border p-3 transition-all ${
                      active
                        ? "border-accent ring-1 ring-accent bg-surface"
                        : "border-border bg-panel-alt hover:border-muted"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-semibold text-text">{preset.name}</span>
                      {active && <Check className="w-3.5 h-3.5 text-accent" />}
                    </div>
                    <p className="text-[11px] text-muted mb-2.5 leading-snug">
                      {preset.description}
                    </p>
                    {/* Renk Önizleme Şeridi */}
                    <div className="flex items-center h-5 rounded overflow-hidden border border-black/20">
                      <span className="flex-1 h-full" style={{ backgroundColor: c.bg }} />
                      <span className="flex-1 h-full" style={{ backgroundColor: c.panel }} />
                      <span className="flex-1 h-full" style={{ backgroundColor: c.surface }} />
                      <span className="flex-1 h-full" style={{ backgroundColor: c.canvasBg }} />
                      <span className="w-6 h-full" style={{ backgroundColor: c.accent }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Vurgu Rengi */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                Vurgu Rengi (Accent)
              </span>
              <span className="text-[11px] font-mono text-muted">{effectiveAccent.toUpperCase()}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_SWATCHES.map((hex) => {
                const selected = effectiveAccent.toLowerCase() === hex.toLowerCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setTheme({ accentOverride: hex })}
                    className={`w-7 h-7 rounded-full border-2 transition-transform ${
                      selected ? "border-text scale-110" : "border-border hover:scale-105"
                    }`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  />
                );
              })}
              <label className="flex items-center gap-1.5 ml-1 px-2 py-1 rounded bg-surface border border-border text-[11px] cursor-pointer">
                <span>Özel</span>
                <input
                  type="color"
                  value={effectiveAccent}
                  onChange={(e) => setTheme({ accentOverride: e.target.value })}
                  className="w-5 h-5 bg-transparent border-0 p-0 cursor-pointer"
                />
              </label>
              {theme.accentOverride && (
                <button
                  type="button"
                  onClick={() => setTheme({ accentOverride: null })}
                  className="text-[11px] text-muted hover:text-text underline ml-auto"
                >
                  Tema rengine dön
                </button>
              )}
            </div>
          </section>

          {/* Izgara Ayarları */}
          <section className="space-y-2.5 bg-panel-alt border border-border rounded-lg p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-text">Çalışma Alanı Izgarası</span>
              <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={theme.showGrid}
                  onChange={(e) => setTheme({ showGrid: e.target.checked })}
                  className="accent-[var(--lc-accent)]"
                />
                <span>Görünür</span>
              </label>
            </div>
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-muted">
                <span>Izgara Kontrastı</span>
                <span className="font-mono">%{Math.round(theme.gridContrast * 100)}</span>
              </div>
              <input
                type="range"
                min={0.3}
                max={1.8}
                step={0.05}
                value={theme.gridContrast}
                disabled={!theme.showGrid}
                onChange={(e) => setTheme({ gridContrast: Number(e.target.value) })}
                className="w-full accent-[var(--lc-accent)] disabled:opacity-40"
              />
            </label>
          </section>

          {/* Arayüz Yoğunluğu */}
          <section className="flex items-center justify-between bg-panel-alt border border-border rounded-lg p-3">
            <div>
              <div className="text-xs font-medium text-text">Arayüz Yoğunluğu</div>
              <div className="text-[11px] text-muted">
                Küçük ekranlar için kompakt yazı boyutunu etkinleştir
              </div>
            </div>
            <div className="flex rounded-md border border-border overflow-hidden">
              {(["normal", "compact"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setTheme({ density: d })}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                    theme.density === d
                      ? "bg-accent text-white"
                      : "bg-surface text-muted hover:text-text"
                  }`}
                >
                  {d === "normal" ? "Normal" : "Kompakt"}
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Alt Bar */}
        <div className="flex items-center justify-between px-4 py-3 bg-panel-alt border-t border-border">
          <button
            type="button"
            onClick={resetTheme}
            className="h-8 px-3 rounded border border-border bg-surface hover:border-muted text-xs text-text flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Varsayılana Sıfırla</span>
          </button>
          <button
            type="button"
            onClick={() => setThemeModalOpen(false)}
            className="h-8 px-4 rounded bg-accent hover:opacity-90 text-white text-xs font-medium"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
}
