import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, PictureInPicture2, Pin, X } from "lucide-react";

export interface DockablePanelCardProps {
  id: string;
  title: string;
  icon: ReactNode;
  badge?: string | null;
  accentClass?: string;
  cardClass?: string;
  headerRight?: ReactNode;
  collapsed: boolean;
  onToggleCollapse: () => void;
  floating: boolean;
  onToggleFloat: () => void;
  position: { x: number; y: number };
  onMovePosition: (pos: { x: number; y: number }) => void;
  zIndex: number;
  onFocusFloat: () => void;
  floatWidthClass?: string;
  dockTooltip?: string;
  children: ReactNode;
}

export function DockablePanelCard({
  title,
  icon,
  badge,
  accentClass = "text-text",
  cardClass = "border-border bg-surface/60",
  headerRight,
  collapsed,
  onToggleCollapse,
  floating,
  onToggleFloat,
  position,
  onMovePosition,
  zIndex,
  onFocusFloat,
  floatWidthClass = "w-[296px]",
  dockTooltip = "Sağ panele geri sabitle",
  children,
}: DockablePanelCardProps) {
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  useEffect(() => {
    if (!floating) return;
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 120, d.originX + (e.clientX - d.startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - 48, d.originY + (e.clientY - d.startY)));
      onMovePosition({ x: nx, y: ny });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [floating, onMovePosition]);

  const headerContent = (
    <div
      onMouseDown={(e) => {
        if (!floating) return;
        const tag = (e.target as HTMLElement).closest("button,input,select,label");
        if (tag) return;
        e.preventDefault();
        onFocusFloat();
        dragRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          originX: position.x,
          originY: position.y,
        };
      }}
      className={`flex items-center justify-between gap-1.5 select-none ${
        floating ? "px-3 py-2 bg-panel-alt border-b border-border cursor-move" : ""
      }`}
    >
      <button
        type="button"
        onClick={onToggleCollapse}
        className={`flex items-center gap-1.5 min-w-0 flex-1 text-left ${accentClass}`}
        title={collapsed ? "Paneli genişlet" : "Paneli daralt"}
      >
        {collapsed ? (
          <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
        )}
        <span className="shrink-0 flex items-center">{icon}</span>
        <span className="text-[11px] font-bold uppercase tracking-wide truncate">{title}</span>
        {badge && (
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-700 text-[9px] font-semibold shrink-0">
            {badge}
          </span>
        )}
      </button>

      <div className="flex items-center gap-1 shrink-0">
        {headerRight}
        {floating ? (
          <>
            <button
              type="button"
              onClick={onToggleFloat}
              title={dockTooltip}
              className="h-5 w-5 rounded border border-border bg-panel hover:border-accent hover:text-accent flex items-center justify-center text-muted"
            >
              <Pin className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={onToggleFloat}
              title="Yüzen pencereyi kapat (sağ panele al)"
              className="h-5 w-5 rounded border border-border bg-panel hover:border-rose-500 hover:text-rose-600 flex items-center justify-center text-muted"
            >
              <X className="w-3 h-3" />
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onToggleFloat}
            title="Yüzen pencere olarak ayır"
            className="h-5 w-5 rounded border border-transparent hover:border-border hover:bg-panel text-muted hover:text-accent flex items-center justify-center transition-colors"
          >
            <PictureInPicture2 className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );

  if (floating) {
    return createPortal(
      <div
        onMouseDown={onFocusFloat}
        style={{
          left: Math.max(8, Math.min(window.innerWidth - 160, position.x)),
          top: Math.max(8, Math.min(window.innerHeight - 48, position.y)),
          zIndex,
        }}
        className={`fixed ${floatWidthClass} max-h-[82vh] flex flex-col rounded-xl border border-border bg-panel/98 backdrop-blur-sm shadow-2xl overflow-hidden`}
      >
        {headerContent}
        {!collapsed && (
          <div className="p-3 space-y-2.5 overflow-y-auto">{children}</div>
        )}
      </div>,
      document.body,
    );
  }

  return (
    <section className={`rounded-xl border p-3 ${collapsed ? "" : "space-y-2.5"} ${cardClass}`}>
      {headerContent}
      {!collapsed && children}
    </section>
  );
}
