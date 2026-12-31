import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { GripHorizontal, GripVertical, Pin, RotateCw } from "lucide-react";
import type { ToolbarId } from "../types";

interface DockableToolbarProps {
  id: ToolbarId;
  title: string;
  orientation: "horizontal" | "vertical";
  isFloating: boolean;
  floatX?: number;
  floatY?: number;
  dragging?: boolean;
  onDragStart: (id: ToolbarId, e: ReactPointerEvent<HTMLDivElement>) => void;
  onToggleFloatOrientation?: () => void;
  onDockReset?: () => void;
  children: ReactNode;
}

export function DockableToolbar({
  id,
  title,
  orientation,
  isFloating,
  floatX = 100,
  floatY = 100,
  dragging = false,
  onDragStart,
  onToggleFloatOrientation,
  onDockReset,
  children,
}: DockableToolbarProps) {
  const isHoriz = orientation === "horizontal";

  if (isFloating) {
    return (
      <div
        className={`fixed z-40 rounded-lg border border-border bg-panel/95 backdrop-blur-sm shadow-2xl overflow-hidden ${
          dragging ? "ring-2 ring-accent opacity-90" : ""
        }`}
        style={{
          left: floatX,
          top: floatY,
          maxWidth: isHoriz ? "calc(100vw - 24px)" : undefined,
          maxHeight: !isHoriz ? "calc(100vh - 80px)" : undefined,
        }}
      >
        <div
          onPointerDown={(e) => onDragStart(id, e)}
          title="Taşımak için sürükleyin (Üst/Alt/Sol/Sağ kenara bırakın)"
          className="h-6 px-2 bg-panel-alt border-b border-border flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none"
        >
          <div className="flex items-center gap-1 text-[10px] font-medium text-muted">
            <GripHorizontal className="w-3.5 h-3.5" />
            <span className="truncate">{title}</span>
          </div>
          <div className="flex items-center gap-0.5">
            {onToggleFloatOrientation && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onToggleFloatOrientation}
                title="Yatay / Dikey değiştir"
                className="p-0.5 rounded hover:bg-surface text-muted hover:text-text"
              >
                <RotateCw className="w-3 h-3" />
              </button>
            )}
            {onDockReset && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onDockReset}
                title="Varsayılan kenara sabitle"
                className="p-0.5 rounded hover:bg-surface text-muted hover:text-accent"
              >
                <Pin className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
        <div className={isHoriz ? "overflow-x-auto" : "overflow-y-auto"}>{children}</div>
      </div>
    );
  }

  return (
    <div
      className={`shrink-0 flex ${
        isHoriz
          ? "flex-row items-stretch max-w-full border-r border-border bg-panel-alt min-w-0"
          : "flex-col items-stretch border-r border-border bg-panel h-full min-h-0"
      } ${dragging ? "ring-1 ring-inset ring-accent opacity-80" : ""}`}
    >
      <div
        onPointerDown={(e) => onDragStart(id, e)}
        title={`${title} — Taşımak için sürükleyin`}
        className={`shrink-0 flex items-center justify-center text-muted hover:text-accent hover:bg-surface/60 cursor-grab active:cursor-grabbing select-none transition-colors ${
          isHoriz
            ? "w-5 border-r border-border"
            : "h-5 border-b border-border w-full"
        }`}
      >
        {isHoriz ? (
          <GripVertical className="w-3.5 h-3.5" />
        ) : (
          <GripHorizontal className="w-3.5 h-3.5" />
        )}
      </div>
      <div className={`flex-1 min-w-0 min-h-0 ${isHoriz ? "overflow-x-auto" : "overflow-y-auto"}`}>
        {children}
      </div>
    </div>
  );
}
