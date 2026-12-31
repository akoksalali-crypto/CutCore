import { Group, Rect, Shape, Text } from "react-konva";
import type { CrosshairRuler } from "../types";
import { PX_PER_MM, canvasToMmX, mmToCanvasX, mmToCanvasY } from "../utils/coords";
import { computeRulerStepMm, formatRulerLabel, snapGuideMm } from "../utils/rulerMath";

interface CanvasCrosshairRulersProps {
  rulers: CrosshairRuler[];
  locked: boolean;
  stagePos: { x: number; y: number };
  scale: number;
  viewportWidth: number;
  viewportHeight: number;
  workWidthMm: number;
  workHeightMm: number;
  gridMm: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onUpdate: (id: string, xMm: number, yMm: number) => void;
  onRemove: (id: string) => void;
}

export function CanvasCrosshairRulers({
  rulers,
  locked,
  stagePos,
  scale,
  viewportWidth,
  viewportHeight,
  workWidthMm,
  workHeightMm,
  gridMm,
  containerRef,
  onUpdate,
  onRemove,
}: CanvasCrosshairRulersProps) {
  const safeScale = Math.max(1e-6, scale);
  const invScale = 1 / safeScale;
  const minVisX = -stagePos.x / safeScale - 40 * invScale;
  const maxVisX = (viewportWidth - stagePos.x) / safeScale + 40 * invScale;
  const minVisY = -stagePos.y / safeScale - 40 * invScale;
  const maxVisY = (viewportHeight - stagePos.y) / safeScale + 40 * invScale;

  const { majorMm, minorDivs } = computeRulerStepMm(PX_PER_MM * safeScale, 48);
  const minorMm = majorMm / minorDivs;

  const mainStroke = locked ? "#0891B2" : "#06B6D4";
  const minorStroke = locked ? "rgba(8,145,178,0.65)" : "rgba(6,182,212,0.75)";
  const haloStroke = "rgba(15,23,42,0.85)";
  const labelFill = "#e0f2fe";

  return (
    <>
      {rulers.map((r) => {
        const ox = mmToCanvasX(r.xMm);
        const oy = mmToCanvasY(r.yMm, workHeightMm);

        return (
          <Group
            key={r.id}
            draggable={!locked}
            onDragEnd={(e) => {
              const rect = containerRef.current?.getBoundingClientRect();
              if (rect && (e.evt.clientX - rect.left < 0 || e.evt.clientY - rect.top < 0)) {
                e.target.position({ x: 0, y: 0 });
                onRemove(r.id);
                return;
              }
              const rawX = r.xMm + e.target.x() / PX_PER_MM;
              const rawY = r.yMm - e.target.y() / PX_PER_MM;
              const nextX = Math.max(-workWidthMm, Math.min(workWidthMm * 2, snapGuideMm(rawX, gridMm, e.evt.shiftKey)));
              const nextY = Math.max(-workHeightMm, Math.min(workHeightMm * 2, snapGuideMm(rawY, gridMm, e.evt.shiftKey)));
              e.target.position({ x: 0, y: 0 });
              onUpdate(r.id, nextX, nextY);
            }}
          >
            <Shape
              listening={false}
              perfectDrawEnabled={false}
              sceneFunc={(ctx) => {
                const raw = ctx._context;
                raw.save();

                // Axis hairlines
                raw.strokeStyle = mainStroke;
                raw.lineWidth = 1 * invScale;
                raw.beginPath();
                raw.moveTo(minVisX, oy);
                raw.lineTo(maxVisX, oy);
                raw.moveTo(ox, minVisY);
                raw.lineTo(ox, maxVisY);
                raw.stroke();

                const fontPx = 9.5 * invScale;
                raw.font = `${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
                raw.lineJoin = "round";

                // Horizontal ticks relative to r.xMm
                const startXIdx = Math.floor((canvasToMmX(minVisX) - r.xMm) / minorMm);
                const endXIdx = Math.ceil((canvasToMmX(maxVisX) - r.xMm) / minorMm);

                raw.textBaseline = "top";
                raw.textAlign = "left";

                for (let i = startXIdx; i <= endXIdx; i += 1) {
                  if (i === 0) continue;
                  const relMm = i * minorMm;
                  const cx = ox + relMm * PX_PER_MM;
                  const isMajor = ((i % minorDivs) + minorDivs) % minorDivs === 0;
                  const isMid =
                    !isMajor &&
                    minorDivs % 2 === 0 &&
                    ((i % (minorDivs / 2)) + minorDivs) % (minorDivs / 2) === 0;

                  raw.strokeStyle = isMajor ? mainStroke : minorStroke;
                  raw.lineWidth = (isMajor ? 1.15 : 0.85) * invScale;
                  raw.beginPath();
                  if (isMajor) {
                    raw.moveTo(cx, oy - 2 * invScale);
                    raw.lineTo(cx, oy + 9 * invScale);
                  } else {
                    raw.moveTo(cx, oy);
                    raw.lineTo(cx, oy + (isMid ? 6 : 4) * invScale);
                  }
                  raw.stroke();

                  if (isMajor) {
                    const label = formatRulerLabel(Math.abs(relMm));
                    raw.strokeStyle = haloStroke;
                    raw.lineWidth = 2.6 * invScale;
                    raw.strokeText(label, cx + 2.5 * invScale, oy + 2.5 * invScale);
                    raw.fillStyle = labelFill;
                    raw.fillText(label, cx + 2.5 * invScale, oy + 2.5 * invScale);
                  }
                }

                // Vertical ticks relative to oy (canvas Y increases downward, world Y increases upward)
                const minRelYMm = (oy - maxVisY) / PX_PER_MM;
                const maxRelYMm = (oy - minVisY) / PX_PER_MM;
                const startYIdx = Math.floor(minRelYMm / minorMm);
                const endYIdx = Math.ceil(maxRelYMm / minorMm);

                raw.textBaseline = "middle";
                raw.textAlign = "left";

                for (let i = startYIdx; i <= endYIdx; i += 1) {
                  if (i === 0) continue;
                  const relMm = i * minorMm;
                  const cy = oy - relMm * PX_PER_MM;
                  const isMajor = ((i % minorDivs) + minorDivs) % minorDivs === 0;
                  const isMid =
                    !isMajor &&
                    minorDivs % 2 === 0 &&
                    ((i % (minorDivs / 2)) + minorDivs) % (minorDivs / 2) === 0;

                  raw.strokeStyle = isMajor ? mainStroke : minorStroke;
                  raw.lineWidth = (isMajor ? 1.15 : 0.85) * invScale;
                  raw.beginPath();
                  if (isMajor) {
                    raw.moveTo(ox - 2 * invScale, cy);
                    raw.lineTo(ox + 9 * invScale, cy);
                  } else {
                    raw.moveTo(ox, cy);
                    raw.lineTo(ox + (isMid ? 6 : 4) * invScale, cy);
                  }
                  raw.stroke();

                  if (isMajor) {
                    const label = formatRulerLabel(Math.abs(relMm));
                    raw.strokeStyle = haloStroke;
                    raw.lineWidth = 2.6 * invScale;
                    raw.strokeText(label, ox + 10.5 * invScale, cy);
                    raw.fillStyle = labelFill;
                    raw.fillText(label, ox + 10.5 * invScale, cy);
                  }
                }

                raw.restore();
              }}
            />

            {/* Draggable 0-origin handle */}
            <Rect
              x={ox - 8 * invScale}
              y={oy - 8 * invScale}
              width={16 * invScale}
              height={16 * invScale}
              cornerRadius={3 * invScale}
              fill="rgba(15,23,42,0.88)"
              stroke={mainStroke}
              strokeWidth={1.25 * invScale}
              onMouseEnter={(e) => {
                const st = e.target.getStage();
                if (st && !locked) st.container().style.cursor = "move";
              }}
              onMouseLeave={(e) => {
                const st = e.target.getStage();
                if (st) st.container().style.cursor = "";
              }}
              onContextMenu={(e) => {
                if (locked) return;
                e.evt.preventDefault();
                e.cancelBubble = true;
                onRemove(r.id);
              }}
            />
            <Text
              listening={false}
              x={ox - 8 * invScale}
              y={oy - 5 * invScale}
              width={16 * invScale}
              align="center"
              text="0"
              fontSize={9.5 * invScale}
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              fontStyle="bold"
              fill={labelFill}
            />

            {/* One-click remove chip */}
            {!locked && (
              <>
                <Rect
                  x={ox - 18 * invScale}
                  y={oy - 18 * invScale}
                  width={12 * invScale}
                  height={12 * invScale}
                  cornerRadius={3 * invScale}
                  fill="rgba(15,23,42,0.9)"
                  stroke="#ef4444"
                  strokeWidth={1 * invScale}
                  onMouseEnter={(e) => {
                    const st = e.target.getStage();
                    if (st) st.container().style.cursor = "pointer";
                  }}
                  onMouseLeave={(e) => {
                    const st = e.target.getStage();
                    if (st) st.container().style.cursor = "";
                  }}
                  onMouseDown={(e) => {
                    e.cancelBubble = true;
                  }}
                  onClick={(e) => {
                    e.cancelBubble = true;
                    onRemove(r.id);
                  }}
                />
                <Text
                  listening={false}
                  x={ox - 18 * invScale}
                  y={oy - 17 * invScale}
                  width={12 * invScale}
                  align="center"
                  text="×"
                  fontSize={10 * invScale}
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  fontStyle="bold"
                  fill="#fca5a5"
                />
              </>
            )}
          </Group>
        );
      })}
    </>
  );
}
