import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";

const SHX_NAME = "Single-Line Laser (SHX)";

interface FontPickerProps {
  fonts: string[];
  value: string;
  sampleText: string;
  disabled?: boolean;
  compact?: boolean;
  onPreviewFont?: (font: string) => void;
  onSelectFont: (font: string) => void;
  onCancelPreview?: () => void;
}

export function FontPicker({
  fonts,
  value,
  sampleText,
  disabled,
  compact,
  onPreviewFont,
  onSelectFont,
  onCancelPreview,
}: FontPickerProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string>(value);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 300,
  });

  const cleanSample = useMemo(() => {
    const oneLine = sampleText.replace(/\s+/g, " ").trim();
    return oneLine ? oneLine.slice(0, 28) : "LightCore Örnek";
  }, [sampleText]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("tr-TR");
    const unique = Array.from(new Set([value, ...fonts].filter(Boolean)));
    const matches = q
      ? unique.filter((f) => f.toLocaleLowerCase("tr-TR").includes(q))
      : unique;
    matches.sort((a, b) => {
      if (a === SHX_NAME) return -1;
      if (b === SHX_NAME) return 1;
      return a.localeCompare(b, "tr");
    });
    return matches;
  }, [fonts, value, query]);

  const updatePopoverPos = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popW = Math.min(340, Math.max(260, rect.width + 80));
    const popH = 340;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= popH || spaceBelow >= rect.top
        ? Math.min(window.innerHeight - popH - 8, rect.bottom + 4)
        : Math.max(8, rect.top - popH - 4);
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
    setCoords({ top, left, width: popW });
  };

  const closeCancel = () => {
    setOpen(false);
    setQuery("");
    onCancelPreview?.();
  };

  const commitFont = (font: string) => {
    setOpen(false);
    setQuery("");
    onSelectFont(font);
  };

  useEffect(() => {
    if (!open) return;
    updatePopoverPos();
    setHighlighted(value);
    const t = window.setTimeout(() => searchRef.current?.focus(), 10);

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      closeCancel();
    };
    const onResize = () => updatePopoverPos();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open, value]);

  const moveHighlight = (delta: number) => {
    if (filtered.length === 0) return;
    const idx = filtered.indexOf(highlighted);
    const nextIdx =
      idx < 0
        ? 0
        : Math.max(0, Math.min(filtered.length - 1, idx + delta));
    const nextFont = filtered[nextIdx];
    setHighlighted(nextFont);
    onPreviewFont?.(nextFont);
    rowRefs.current.get(nextFont)?.scrollIntoView({ block: "nearest" });
  };

  const isShx = (f: string) => f === SHX_NAME;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (open) {
            closeCancel();
          } else {
            setOpen(true);
          }
        }}
        title={value}
        className={`flex items-center justify-between gap-1.5 rounded bg-bg border border-border hover:border-accent px-2 text-text text-left disabled:opacity-40 focus:outline-none focus:border-accent ${
          compact ? "h-6 max-w-[148px] text-[11px]" : "w-full h-8 text-xs"
        }`}
      >
        <span
          className={`truncate ${isShx(value) ? "font-mono text-[10px]" : ""}`}
          style={isShx(value) ? undefined : { fontFamily: `"${value}", sans-serif` }}
        >
          {value}
        </span>
        <ChevronDown className="w-3 h-3 text-muted shrink-0" />
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ top: coords.top, left: coords.left, width: coords.width }}
            className="fixed z-[9999] rounded-lg bg-panel border border-border shadow-2xl overflow-hidden flex flex-col text-text"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeCancel();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                e.stopPropagation();
                moveHighlight(1);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                e.stopPropagation();
                moveHighlight(-1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (highlighted && filtered.includes(highlighted)) {
                  commitFont(highlighted);
                } else if (filtered[0]) {
                  commitFont(filtered[0]);
                }
              }
            }}
          >
            {/* Arama */}
            <div className="p-2 bg-panel-alt border-b border-border flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-muted shrink-0" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  const nextQ = e.target.value.trim().toLocaleLowerCase("tr-TR");
                  const first = fonts.find((f) =>
                    f.toLocaleLowerCase("tr-TR").includes(nextQ),
                  );
                  if (first) {
                    setHighlighted(first);
                    onPreviewFont?.(first);
                  }
                }}
                placeholder="Font ara... (↑/↓ gezin, Enter seç, Esc iptal)"
                className="flex-1 bg-transparent text-xs text-text outline-none placeholder:text-muted/70"
              />
            </div>

            {/* Canlı Önizleme Şeridi */}
            <div className="px-3 py-2 bg-bg/90 border-b border-border">
              <div className="flex items-center justify-between text-[9px] text-muted mb-0.5">
                <span className="truncate">{highlighted}</span>
                {isShx(highlighted) && (
                  <span className="px-1 rounded bg-accent/20 text-accent font-mono">SHX</span>
                )}
              </div>
              <div
                className={`text-lg leading-tight truncate text-text ${
                  isShx(highlighted) ? "font-mono font-light tracking-wider" : ""
                }`}
                style={
                  isShx(highlighted)
                    ? undefined
                    : { fontFamily: `"${highlighted}", sans-serif` }
                }
              >
                {cleanSample}
              </div>
            </div>

            {/* Font Listesi */}
            <div className="max-h-56 overflow-y-auto divide-y divide-border/30">
              {filtered.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-muted">
                  Eşleşen font bulunamadı.
                </div>
              ) : (
                filtered.map((f) => {
                  const isActive = f === highlighted;
                  const isCurrent = f === value;
                  const shx = isShx(f);
                  return (
                    <button
                      key={f}
                      ref={(el) => {
                        if (el) rowRefs.current.set(f, el);
                        else rowRefs.current.delete(f);
                      }}
                      type="button"
                      onMouseEnter={() => {
                        if (highlighted !== f) {
                          setHighlighted(f);
                          onPreviewFont?.(f);
                        }
                      }}
                      onClick={() => commitFont(f)}
                      className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left transition-colors ${
                        isActive
                          ? "bg-accent/20 text-accent"
                          : "hover:bg-surface/60 text-text"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="w-3 shrink-0 flex items-center justify-center">
                          {isCurrent && <Check className="w-3 h-3 text-accent" />}
                        </span>
                        <span
                          className={`text-xs truncate ${shx ? "font-mono text-[11px]" : ""}`}
                          style={shx ? undefined : { fontFamily: `"${f}", sans-serif` }}
                        >
                          {f}
                        </span>
                        {shx && (
                          <span className="px-1 rounded bg-surface border border-border text-[9px] font-mono text-muted shrink-0">
                            SHX
                          </span>
                        )}
                      </div>
                      <span
                        className={`text-[11px] opacity-75 truncate max-w-[96px] shrink-0 ${
                          shx ? "font-mono font-light" : ""
                        }`}
                        style={shx ? undefined : { fontFamily: `"${f}", sans-serif` }}
                      >
                        {cleanSample}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
