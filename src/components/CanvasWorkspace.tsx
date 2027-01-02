import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Ellipse,
  Group,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Shape,
  Stage,
  Text,
  Transformer,
} from "react-konva";
import type Konva from "konva";
import { save } from "@tauri-apps/plugin-dialog";
import { ChevronDown, ChevronRight, Crosshair, Download, Eye, FlipHorizontal2, Maximize2, Minus, OctagonX, Plus } from "lucide-react";
import {
  checkShapesOutsideMaterial,
  getMaterialTextureCanvas,
  intersectBoundsMm,
  isDarkHexColor,
  resolveMaterialBoundsMm,
  resolveProofCutPaths,
  type MaterialBoundsMm,
} from "../utils/workspaceMaterial";
import { findCuttingMatPreset } from "../utils/cuttingMatVisual";
import { computeRegistrationMarksLayout } from "../utils/registrationMarks";
import {
  arcLenOnOrientedCurve,
  attachTextShapeToTarget,
  findNearestPathTarget,
  mapFlatTextToCurve,
  prepareOrientedCurve,
  resolveAttachedCurveSubpath,
  resolveTextFlatPaths,
} from "../utils/textOnPath";
import { resolveVariableText } from "../utils/variableText";
import {
  MACHINE_ORIGIN_LABELS,
  START_FROM_LABELS,
  canvasToMachineMm,
  computeAnchorOnBounds,
  machineOriginCornerCanvas,
  machineToCanvasMm,
  originFlips,
} from "../utils/machineSettings";
import {
  computeLiveJobProgressIndex,
  resolveLiveLaserCanvasMm,
  segmentToAlignedCanvasMm,
  syncProgressToLaserPos,
} from "../utils/liveJobProgress";
import { createShapeId, useAppStore } from "../store/useAppStore";
import { resolveModeCapabilities } from "../config/modeCapabilities";
import { HorizontalRuler, RulerCorner, VerticalRuler } from "./CanvasRulers";
import { CanvasCrosshairRulers } from "./CanvasCrosshairRulers";
import { computeLabelGridLayout } from "../utils/labelGrid";
import {
  RULER_SIZE_PX,
  displayToWorldCoord,
  formatRulerLabel,
  snapGuideMm,
  viewportXToWorldMm,
  viewportYToWorldMm,
  worldMmToViewportX,
  worldMmToViewportY,
  worldToDisplayCoord,
} from "../utils/rulerMath";
import { errorToText, tauriApi } from "../services/tauriApi";
import {
  getThemePreset,
  hexToRgba,
  resolveEffectiveAccent,
  resolveLayerStrokeColor,
  resolveLayerVisualStyle,
  type LayerVisualStyle,
} from "../theme/themes";
import {
  appendRoundedRectPath,
  buildLayerCompositeFillPath,
  buildShapeLocalFillPath,
  getHatchTileCanvas,
} from "../utils/fillRender";
import { drawShapeVisualFill, hasActiveVisualFill } from "../utils/shapeFillPatterns";
import {
  drawShapeSketchFill,
  hasActiveSketchFill,
  shapeToLocalClosedPolylines,
} from "../utils/sketchFill";
import { computeCroppedWorldTransform, computeKonvaCropPixels } from "../utils/imageCrop";
import {
  DEFAULT_STICKER_CONTOUR_OPTIONS,
  STICKER_CUT_MODE_LABELS,
  generateStickerContoursForImages,
  type StickerCutMode,
} from "../utils/stickerContour";
import {
  boundsContain,
  boundsIntersect,
  buildRegularPolygonShape,
  buildVectorShapeFromPolylines,
  computeArcFrom3Points,
  computeArcFromCenter,
  filletSingleVertex,
  findSnapPoint,
  flattenCubicBezier,
  getSelectionBounds,
  getShapeBounds,
  joinSelectedNodesOrClose,
  mergeOpenPathsAtEndpoints,
  projectPointOnSegment,
  resolveRectRadii,
  rotatePointCCW,
  shapeToWorldPolylines,
  splitSelectedForBoolean,
  type Pt,
  type SnapHit,
} from "../utils/cadGeometry";
import {
  computeSmartGuides,
  findShapesAtPoint,
  fitFreehandToBezierSubpath,
  pickNextCycleShape,
  pickNextDigThroughShape,
  strokeHitsSubpath,
  subpathBounds,
  type SmartGuideLine,
} from "../utils/corelTools";
import {
  alignSelectedNodes,
  breakSubpathAtNode,
  convertSegmentToCurve,
  convertSegmentToLine,
  deleteNodesFromSubpath,
  deleteSegmentFromSubpath,
  ensureBezierNodes,
  filletOrChamferNode,
  findClosestTOnBezierSubpath,
  flattenBezierNodes,
  insertNodeOnBezierSegment,
  moveNodeHandle,
  rebuildSubpathFromBezier,
  resetNodeHandles,
  setNodeMode,
  setStartNodeOnSubpath,
} from "../utils/bezierNodes";
import type {
  ArcDrawMode,
  BezierAnchor,
  BezierNodeMode,
  CanvasRenderMode,
  CanvasShape,
  BoundsMm,
  CircleShape,
  ImageShape,
  JobPreviewPayload,
  LayerConfig,
  LineShape,
  MachineOrigin,
  RectShape,
  VectorShape,
  VectorSubpath,
} from "../types";
import {
  PX_PER_MM,
  canvasToMmX,
  canvasToMmY,
  formatDuration,
  konvaDegToMachineDeg,
  machineDegToKonvaDeg,
  mmToCanvasX,
  mmToCanvasY,
  roundMm,
} from "../utils/coords";

interface StageSize {
  width: number;
  height: number;
}

type DraftShape =
  | { type: "rect" | "circle" | "line" | "polygon"; startX: number; startY: number; curX: number; curY: number }
  | { type: "marquee"; startX: number; startY: number; curX: number; curY: number; additive: boolean }
  | null;

interface PenAnchor {
  x: number;
  y: number;
  outX: number;
  outY: number;
}

interface MeasureState {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  locked: boolean;
}

const MIN_SCALE = 0.08;
const MAX_SCALE = 120;

const RENDER_MODE_LABELS: Record<CanvasRenderMode, string> = {
  wireframe: "Tel Kafes",
  filled_smooth: "Dolu",
  filled_solid: "Opak",
};

const RENDER_MODE_ORDER: CanvasRenderMode[] = ["filled_smooth", "wireframe", "filled_solid"];

interface RasterNodeProps {
  shape: ImageShape;
  isSelected: boolean;
  isVinylMode: boolean;
  scale: number;
  workHeightMm: number;
  accent: string;
  draggable: boolean;
  registerRef: (id: string, node: Konva.Node | null) => void;
  onSelect: (shapeId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  onContextMenu: (shapeId: string, e: Konva.KonvaEventObject<PointerEvent>) => void;
  onMouseEnter: (shapeId: string) => void;
  onMouseLeave: (shapeId: string) => void;
  onDragStart: (shape: ImageShape) => void;
  onDragMove: (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) => void;
  onDragEnd: (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) => void;
  onTransformStart: (shape: ImageShape) => void;
  onTransform: (shape: ImageShape, e: Konva.KonvaEventObject<Event>) => void;
  onTransformEnd: (shape: ImageShape, e: Konva.KonvaEventObject<Event>) => void;
}

const SHARED_IMG_CACHE_MAX = 60;
const sharedHtmlImageCache = new Map<string, HTMLImageElement>();
const sharedOrigUrlCache = new Map<string, string>();
const sharedOrigUrlInflight = new Map<string, Promise<string>>();
const sharedLaserProcessCache = new Map<string, string>();
const sharedLaserProcessInflight = new Map<string, Promise<string>>();

function getCachedHtmlImage(src: string): HTMLImageElement | null {
  const hit = sharedHtmlImageCache.get(src);
  if (hit && hit.complete && hit.naturalWidth > 0) {
    return hit;
  }
  return null;
}

function setCachedHtmlImage(src: string, img: HTMLImageElement): void {
  if (sharedHtmlImageCache.size >= SHARED_IMG_CACHE_MAX) {
    const oldest = sharedHtmlImageCache.keys().next().value;
    if (oldest !== undefined) sharedHtmlImageCache.delete(oldest);
  }
  sharedHtmlImageCache.set(src, img);
}

function getOrLoadOrigDataUrl(filePath: string): Promise<string> {
  const cached = sharedOrigUrlCache.get(filePath);
  if (cached) return Promise.resolve(cached);
  const inflight = sharedOrigUrlInflight.get(filePath);
  if (inflight) return inflight;
  const p = tauriApi
    .readImageDataUrl(filePath, 1600)
    .then((url) => {
      if (sharedOrigUrlCache.size >= SHARED_IMG_CACHE_MAX) {
        const oldest = sharedOrigUrlCache.keys().next().value;
        if (oldest !== undefined) sharedOrigUrlCache.delete(oldest);
      }
      sharedOrigUrlCache.set(filePath, url);
      return url;
    })
    .finally(() => {
      sharedOrigUrlInflight.delete(filePath);
    });
  sharedOrigUrlInflight.set(filePath, p);
  return p;
}

function getOrProcessLaserImage(sh: ImageShape): Promise<string> {
  const cropKey = sh.crop
    ? `${sh.crop.x.toFixed(4)},${sh.crop.y.toFixed(4)},${sh.crop.width.toFixed(4)},${sh.crop.height.toFixed(4)}`
    : "full";
  const key = `${sh.filePath}|${Math.max(2, sh.width)}|${sh.dpi}|${sh.mode}|${sh.brightness}|${sh.contrast}|${sh.invert ? 1 : 0}|${sh.gamma ?? 1.0}|${sh.enhanceAmount ?? 0.0}|${cropKey}`;
  const cached = sharedLaserProcessCache.get(key);
  if (cached) {
    sharedLaserProcessCache.delete(key);
    sharedLaserProcessCache.set(key, cached);
    return Promise.resolve(cached);
  }
  const inflight = sharedLaserProcessInflight.get(key);
  if (inflight) return inflight;
  const p = tauriApi
    .processImageForLaser({
      id: sh.id,
      path: sh.filePath,
      targetWidthMm: Math.max(2, sh.width),
      dpi: sh.dpi,
      mode: sh.mode,
      brightness: sh.brightness,
      contrast: sh.contrast,
      invert: sh.invert,
      gamma: sh.gamma ?? 1.0,
      enhanceAmount: sh.enhanceAmount ?? 0.0,
      crop: sh.crop,
    })
    .then((res) => {
      if (sharedLaserProcessCache.size >= SHARED_IMG_CACHE_MAX) {
        const oldest = sharedLaserProcessCache.keys().next().value;
        if (oldest !== undefined) sharedLaserProcessCache.delete(oldest);
      }
      sharedLaserProcessCache.set(key, res.previewDataUrl);
      return res.previewDataUrl;
    })
    .finally(() => {
      sharedLaserProcessInflight.delete(key);
    });
  sharedLaserProcessInflight.set(key, p);
  return p;
}

const RasterImageNode = memo(function RasterImageNode({
  shape,
  isSelected,
  isVinylMode,
  scale,
  workHeightMm,
  accent,
  draggable,
  registerRef,
  onSelect,
  onContextMenu,
  onMouseEnter,
  onMouseLeave,
  onDragStart,
  onDragMove,
  onDragEnd,
  onTransformStart,
  onTransform,
  onTransformEnd,
}: RasterNodeProps) {
  const [htmlImg, setHtmlImg] = useState<HTMLImageElement | null>(() => {
    const isGerberInit = shape.sourceKind === "gerber_raster";
    const wantOrig = (isVinylMode || Boolean(shape.showOriginalInLaser)) && !isGerberInit;
    const initSrc = wantOrig
      ? (shape.originalPreviewDataUrl || sharedOrigUrlCache.get(shape.filePath) || shape.previewDataUrl)
      : shape.previewDataUrl;
    return initSrc ? getCachedHtmlImage(initSrc) : null;
  });
  const [lazyOrigUrl, setLazyOrigUrl] = useState<string | null>(
    () => (shape.filePath ? sharedOrigUrlCache.get(shape.filePath) ?? null : null),
  );

  const isGerber = shape.sourceKind === "gerber_raster";
  const showOriginalColor = (isVinylMode || Boolean(shape.showOriginalInLaser)) && !isGerber;

  // Vinil modunda renkli/şeffaf orijinal önizleme yoksa diskten tekil (deduplicated) olarak yükle
  useEffect(() => {
    if (!showOriginalColor || shape.originalPreviewDataUrl || !shape.filePath) {
      return;
    }
    const memHit = sharedOrigUrlCache.get(shape.filePath);
    if (memHit) {
      setLazyOrigUrl(memHit);
      return;
    }
    let active = true;
    void getOrLoadOrigDataUrl(shape.filePath)
      .then((url) => {
        if (!active) return;
        setLazyOrigUrl(url);
      })
      .catch(() => {
        // Dosya taşınmışsa mevcut previewDataUrl ile devam edilir
      });
    return () => {
      active = false;
    };
  }, [showOriginalColor, shape.filePath, shape.originalPreviewDataUrl]);

  const activeSrc = showOriginalColor
    ? (shape.originalPreviewDataUrl || lazyOrigUrl || shape.previewDataUrl)
    : shape.previewDataUrl;

  useEffect(() => {
    if (!activeSrc) {
      setHtmlImg(null);
      return;
    }
    const cached = getCachedHtmlImage(activeSrc);
    if (cached) {
      setHtmlImg(cached);
      return;
    }
    let active = true;
    const img = new window.Image();
    img.onload = () => {
      setCachedHtmlImage(activeSrc, img);
      if (active) setHtmlImg(img);
    };
    img.src = activeSrc;
    return () => {
      active = false;
    };
  }, [activeSrc]);

  const groupRef = useCallback(
    (n: Konva.Group | null) => registerRef(shape.id, n),
    [shape.id, registerRef],
  );
  const handleSelect = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => onSelect(shape.id, e),
    [onSelect, shape.id],
  );
  const handleContextMenu = useCallback(
    (e: Konva.KonvaEventObject<PointerEvent>) => onContextMenu(shape.id, e),
    [onContextMenu, shape.id],
  );
  const handleMouseEnter = useCallback(() => onMouseEnter(shape.id), [onMouseEnter, shape.id]);
  const handleMouseLeave = useCallback(() => onMouseLeave(shape.id), [onMouseLeave, shape.id]);
  const handleDragStart = useCallback(() => onDragStart(shape), [onDragStart, shape]);
  const handleDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => onDragMove(shape, isSelected, e),
    [onDragMove, shape, isSelected],
  );
  const handleDragEnd = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => onDragEnd(shape, isSelected, e),
    [onDragEnd, shape, isSelected],
  );
  const handleTransformStart = useCallback(
    () => onTransformStart(shape),
    [onTransformStart, shape],
  );
  const handleTransform = useCallback(
    (e: Konva.KonvaEventObject<Event>) => onTransform(shape, e),
    [onTransform, shape],
  );
  const handleTransformEnd = useCallback(
    (e: Konva.KonvaEventObject<Event>) => onTransformEnd(shape, e),
    [onTransformEnd, shape],
  );

  const cxPx = mmToCanvasX(shape.x + shape.width / 2);
  const cyPx = mmToCanvasY(shape.y + shape.height / 2, workHeightMm);
  const wPx = shape.width * PX_PER_MM;
  const hPx = shape.height * PX_PER_MM;
  const konvaRot = machineDegToKonvaDeg(shape.rotation);

  const hasOrigSrc = Boolean(shape.originalPreviewDataUrl || lazyOrigUrl);
  const cropX = shape.crop?.x;
  const cropY = shape.crop?.y;
  const cropW = shape.crop?.width;
  const cropH = shape.crop?.height;

  // Lazer modunda Rust previewDataUrl'i zaten kırpılmış üretir; çift kırpmayı önlemek için
  // Konva crop yalnızca işlemsiz orijinal renkli önizleme gösterilirken uygulanır.
  const konvaCrop = useMemo(() => {
    if (!showOriginalColor || !htmlImg || !hasOrigSrc) return undefined;
    if (cropX === undefined || cropY === undefined || cropW === undefined || cropH === undefined) {
      return undefined;
    }
    return computeKonvaCropPixels(htmlImg.naturalWidth, htmlImg.naturalHeight, {
      x: cropX,
      y: cropY,
      width: cropW,
      height: cropH,
    });
  }, [showOriginalColor, htmlImg, hasOrigSrc, cropX, cropY, cropW, cropH]);

  return (
    <Group
      ref={groupRef}
      x={cxPx}
      y={cyPx}
      width={wPx}
      height={hPx}
      offsetX={wPx / 2}
      offsetY={hPx / 2}
      rotation={konvaRot}
      draggable={draggable}
      onClick={handleSelect}
      onContextMenu={handleContextMenu}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onTransformStart={handleTransformStart}
      onTransform={handleTransform}
      onTransformEnd={handleTransformEnd}
    >
      <Rect
        x={0}
        y={0}
        width={wPx}
        height={hPx}
        fill={showOriginalColor ? "transparent" : "#FFFFFF"}
        stroke={isSelected ? accent : "rgba(148,163,184,0.45)"}
        strokeWidth={(isSelected ? 1.8 : 0.8) / scale}
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
      />
      {htmlImg && (
        <KonvaImage
          image={htmlImg}
          x={0}
          y={0}
          width={wPx}
          height={hPx}
          crop={konvaCrop}
          imageSmoothingEnabled={showOriginalColor}
          listening={false}
          perfectDrawEnabled={false}
          shadowForStrokeEnabled={false}
        />
      )}
    </Group>
  );
});

export function CanvasWorkspace() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const multiProxyRef = useRef<Konva.Rect | null>(null);
  const shapeRefs = useRef<Map<string, Konva.Node>>(new Map());
  const fillBackdropLayerRef = useRef<Konva.Layer | null>(null);
  const selectionAntsLayerRef = useRef<Konva.Layer | null>(null);
  const liveJobLayerRef = useRef<Konva.Layer | null>(null);
  const lastPhysCompletedRef = useRef<number>(0);
  const livePathCacheRef = useRef<{
    preview: JobPreviewPayload | null;
    alignToJob: boolean;
    workW: number;
    workH: number;
    origin: MachineOrigin;
    drawnCount: number;
    cutPath: Path2D;
  }>({
    preview: null,
    alignToJob: true,
    workW: 0,
    workH: 0,
    origin: "bottom_left",
    drawnCount: 0,
    cutPath: new Path2D(),
  });
  const [liveOverlayStyle, setLiveOverlayStyle] = useState<"erase" | "burn">("erase");
  const [liveAlignToJob, setLiveAlignToJob] = useState(true);
  const [showLiveTrail, setShowLiveTrail] = useState(false);
  const antsPhaseRef = useRef<number>(0);
  const liveDraggingIdsRef = useRef<Set<string>>(new Set());

  const [size, setSize] = useState<StageSize>({ width: 800, height: 600 });
  const [scale, setScale] = useState(1);
  const [stagePos, setStagePos] = useState({ x: 60, y: 40 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [shiftDown, setShiftDown] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ pointerX: number; pointerY: number; stageX: number; stageY: number } | null>(null);
  const handleMouseUpRef = useRef<() => void>(() => {});
  const multiLiveSnapRef = useRef<{
    cx0: number;
    cy0: number;
    w0: number;
    h0: number;
    nodes: Array<{
      id: string;
      node: Konva.Node;
      x: number;
      y: number;
      scaleX: number;
      scaleY: number;
      rotation: number;
    }>;
  } | null>(null);
  const [draft, setDraft] = useState<DraftShape>(null);
  const cursorMmRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cursorXTextRef = useRef<HTMLSpanElement | null>(null);
  const cursorYTextRef = useRef<HTMLSpanElement | null>(null);
  const cursorMarkerHRef = useRef<HTMLDivElement | null>(null);
  const cursorMarkerVRef = useRef<HTMLDivElement | null>(null);
  const dimLinesOverlayRef = useRef<HTMLDivElement | null>(null);
  const hudCardRef = useRef<HTMLDivElement | null>(null);
  const hudXRef = useRef<HTMLSpanElement | null>(null);
  const hudYRef = useRef<HTMLSpanElement | null>(null);
  const hudWRef = useRef<HTMLSpanElement | null>(null);
  const hudHRef = useRef<HTMLSpanElement | null>(null);
  const hudExtraRef = useRef<HTMLDivElement | null>(null);
  const hudInteractionActiveRef = useRef(false);
  const hoveredShapeIdRef = useRef<string | null>(null);
  const [inlineTextId, setInlineTextId] = useState<string | null>(null);
  const [inlineTextDraft, setInlineTextDraft] = useState<string>("");
  const inlineInputRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineTextReqRef = useRef(0);
  const [pathSnapHighlight, setPathSnapHighlight] = useState<VectorSubpath | null>(null);
  const [textOffsetHud, setTextOffsetHud] = useState<{ x: number; y: number; text: string } | null>(null);
  const textHandleDragRef = useRef<{
    shapeId: string;
    startPointerMm: Pt;
    startShapeX: number;
    startShapeY: number;
    wasAttached: boolean;
    preDragSnapshot: Partial<VectorShape>;
    lastCommittedPatch: Partial<VectorShape> | null;
  } | null>(null);
  const textNormalDragRef = useRef<{
    shapeId: string;
    anchorMm: Pt;
    railBaseMm: Pt;
    normalVec: Pt;
    curve: VectorSubpath;
    flatPaths: VectorSubpath[];
    flatWidthMm: number;
    flatHeightMm: number;
    startOff: number;
    flipSide: boolean;
    reverse: boolean;
    preDragSnapshot: Partial<VectorShape>;
    lastPatch: Partial<VectorShape> | null;
  } | null>(null);
  const flatPathsHydratedRef = useRef<Set<string>>(new Set());
  const sketchSyncBusyRef = useRef<Map<string, string>>(new Map());
  const [draggingNewGuide, setDraggingNewGuide] = useState<
    | { axis: "x" | "y"; worldMm: number; viewportPx: number; overRuler: boolean }
    | { axis: "xy"; worldMmX: number; worldMmY: number; viewportPxX: number; viewportPxY: number; overRuler: boolean }
    | null
  >(null);
  const [editingGuide, setEditingGuide] = useState<{
    id: string;
    axis: "x" | "y";
    draft: string;
    x: number;
    y: number;
  } | null>(null);
  const [penCursorMm, setPenCursorMm] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [snapHit, setSnapHit] = useState<SnapHit | null>(null);

  // Pen / Bezier aracı state'i
  const [penAnchors, setPenAnchors] = useState<PenAnchor[]>([]);
  const [penDraggingHandle, setPenDraggingHandle] = useState(false);
  // Ölçüm / Cetvel state'i
  const [measure, setMeasure] = useState<MeasureState | null>(null);
  // Edit Nodes seçili düğüm & çoklu düğüm seçimi
  const [activeNode, setActiveNode] = useState<{ pathIdx: number; ptIdx: number } | null>(null);
  const [secondaryNode, setSecondaryNode] = useState<{ pathIdx: number; ptIdx: number } | null>(null);
  const [selectedNodes, setSelectedNodes] = useState<Array<{ pathIdx: number; ptIdx: number }>>([]);
  const [bezierDragPreview, setBezierDragPreview] = useState<{
    pathIdx: number;
    nodes: BezierAnchor[];
    closed: boolean;
  } | null>(null);
  const bezierDragPreviewRef = useRef<typeof bezierDragPreview>(null);
  const multiNodeDragRef = useRef<{
    startX: number;
    startY: number;
    origByPath: Map<number, BezierAnchor[]>;
  } | null>(null);
  const singleNodeDragBaseRef = useRef<BezierAnchor[] | null>(null);
  const [dragJoinTarget, setDragJoinTarget] = useState<{
    kind: "same" | "other";
    shapeId: string;
    pathIdx: number;
    endSide: "start" | "end";
    point: Pt;
  } | null>(null);
  const dragJoinRef = useRef<typeof dragJoinTarget>(null);
  // Edit Nodes kenar üzerinde canlı izdüşüm (tam imleç noktasına düğüm ekleme)
  const [hoverEdgeProj, setHoverEdgeProj] = useState<{
    pathIdx: number;
    segIdx: number;
    t: number;
    point: Pt;
  } | null>(null);
  const [nodeCtxMenu, setNodeCtxMenu] = useState<
    | {
        kind: "node";
        x: number;
        y: number;
        shapeId: string;
        pathIdx: number;
        ptIdx: number;
      }
    | {
        kind: "segment";
        x: number;
        y: number;
        shapeId: string;
        pathIdx: number;
        segIdx: number;
        t: number;
        point: Pt;
      }
    | null
  >(null);
  const [nodeCoordXDraft, setNodeCoordXDraft] = useState("0");
  const [nodeCoordYDraft, setNodeCoordYDraft] = useState("0");
  const [nodeCornerSizeDraft, setNodeCornerSizeDraft] = useState("2");
  // CorelDRAW etkileşimli araç durumları
  const [freehandPts, setFreehandPts] = useState<Pt[] | null>(null);
  const freehandPtsRef = useRef<Pt[] | null>(null);
  const [slashDraft, setSlashDraft] = useState<{
    tool: "virtual_delete" | "knife";
    start: Pt;
    cur: Pt;
  } | null>(null);
  const slashDraftRef = useRef<{
    tool: "virtual_delete" | "knife";
    start: Pt;
    cur: Pt;
  } | null>(null);
  const lastHandledMouseUpEvtRef = useRef<Event | null>(null);
  const virtualDeleteBusyRef = useRef(false);
  const [smartGuides, setSmartGuides] = useState<SmartGuideLine[]>([]);
  // Edit Nodes kenar yaya bükme sürükleme önizlemesi
  const [bendDrag, setBendDrag] = useState<{
    pathIdx: number;
    segIdx: number;
    previewPts: Pt[];
    radius: number;
    throughPt: Pt;
  } | null>(null);
  // Arc çizim taslağı (3 nokta veya merkez)
  const [arcDraft, setArcDraft] = useState<{
    mode: ArcDrawMode;
    p1: Pt;
    p2?: Pt;
    cur: Pt;
    shift?: boolean;
  } | null>(null);
  // Radius aracı hover hedefi
  const [hoverRadius, setHoverRadius] = useState<{
    shapeId: string;
    kind: "rect_corner" | "vector_vertex";
    cornerIdx?: 0 | 1 | 2 | 3;
    pathIdx?: number;
    ptIdx?: number;
    cornerPt: Pt;
    arcPoints: Pt[];
  } | null>(null);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    shapeId: string;
  } | null>(null);
  const [openCtxGroup, setOpenCtxGroup] = useState<string | null>(null);

  const {
    workWidthMm,
    workHeightMm,
    machineSettings,
    activeTool,
    activeLayerId,
    setActiveLayerId,
    moveSelectedToLayer,
    polygonSides,
    polygonStar,
    polygonInnerRatio,
    radiusToolMm,
    arcMode,
    arcFixedRadiusMm,
    joinToleranceMm,
    guides,
    crosshairRulers,
    showRulers,
    showGuides,
    guidesLocked,
    addGuide,
    addCrosshairRuler,
    updateCrosshairRuler,
    removeCrosshairRuler,
    clearCrosshairRulers,
    updateGuide,
    removeGuide,
    clearGuides,
    setShowRulers,
    setShowGuides,
    setGuidesLocked,
    toggleManualTabOnShape,
    moveManualTabOnShape,
    cameraOverlayDataUrl,
    snap,
    layers,
    shapes,
    selectedShapeId,
    selectedShapeIds,
    status,
    jobPreview,
    streamProgress,
    theme,
    appSettings,
    setAppSettings,
    addShape,
    updateShape,
    updateShapeSilent,
    toggleLaserOriginalImageView,
    replaceSelectedWithShapes,
    translateSelected,
    duplicateAndTranslateSelected,
    resizeSelectedToBounds,
    rotateSelected,
    mirrorSelected,
    alignSelected,
    selectShape,
    selectShapes,
    selectAllShapes,
    deleteSelectedShape,
    setActiveTool,
    undo,
    redo,
    historyPast,
    historyFuture,
    clipboardShapes,
    cutSelected,
    copySelected,
    pasteClipboard,
    pasteClipboardInPlace,
    duplicateSelected,
    groupSelected,
    ungroupSelected,
    toggleLockSelected,
    reorderSelectedShapes,
    convertSelectedToVector,
    breakApartSelectedVector,
    ungroupTextIntoLetters,
    combineSelectedVectors,
    replaceSelectedWithVector,
    updateVectorPaths,
    setVectorStartNode,
    filletCornerOnShape,
    setShapeStartPoint,
    reverseShapePathDirection,
    mergeVectorWithOtherOpenShape,
    setTextModalOpen,
    setOffsetModalOpen,
    setTraceModalOpen,
    setAdjustImageModalOpen,
    setCropImageShapeId,
    setEraseColorShapeId,
    openTextEditorForShape,
    openCutSettings,
    previewOverlayPaths,
    workspaceMaterial,
    cuttingMatId,
    showCuttingMat,
    registrationMarks,
    labelGrid,
    setLabelGrid,
    materialPreviewMode,
    setMaterialPreviewMode,
    materialPreviewFlipH,
    setMaterialPreviewFlipH,
    patternPanMode,
    setPatternPanMode,
    pushToast,
  } = useAppStore();

  const updateCursorReadout = useCallback(
    (mm: { x: number; y: number }) => {
      cursorMmRef.current = mm;
      const [mx, my] = canvasToMachineMm(
        mm.x,
        mm.y,
        workWidthMm,
        workHeightMm,
        machineSettings.machineOrigin,
      );
      if (cursorXTextRef.current) cursorXTextRef.current.textContent = mx.toFixed(1);
      if (cursorYTextRef.current) cursorYTextRef.current.textContent = my.toFixed(1);
      if (cursorMarkerHRef.current) {
        const vx = worldMmToViewportX(mm.x, stagePos.x, scale);
        cursorMarkerHRef.current.style.opacity = "1";
        cursorMarkerHRef.current.style.transform = `translate3d(${vx}px, 0, 0)`;
      }
      if (cursorMarkerVRef.current) {
        const vy = worldMmToViewportY(mm.y, stagePos.y, scale, workHeightMm);
        cursorMarkerVRef.current.style.opacity = "1";
        cursorMarkerVRef.current.style.transform = `translate3d(0, ${vy}px, 0)`;
      }
    },
    [workWidthMm, workHeightMm, machineSettings.machineOrigin, stagePos.x, stagePos.y, scale],
  );

  useEffect(() => {
    updateCursorReadout(cursorMmRef.current);
  }, [updateCursorReadout]);

  const setDimLinesVisible = useCallback((visible: boolean) => {
    if (dimLinesOverlayRef.current) {
      dimLinesOverlayRef.current.style.opacity = visible ? "1" : "0";
    }
  }, []);

  const hideCursorHud = useCallback(() => {
    if (hudCardRef.current) {
      hudCardRef.current.style.opacity = "0";
    }
  }, []);

  const updateCursorHud = useCallback(
    (
      pointerX: number,
      pointerY: number,
      minX: number,
      minY: number,
      maxX: number,
      maxY: number,
      extra?: string,
    ) => {
      const card = hudCardRef.current;
      if (!card) return;
      const { flipX, flipY } = originFlips(machineSettings.machineOrigin);
      const refX = flipX ? maxX : minX;
      const refY = flipY ? maxY : minY;
      const [mx, my] = canvasToMachineMm(
        refX,
        refY,
        workWidthMm,
        workHeightMm,
        machineSettings.machineOrigin,
      );
      const wMm = Math.max(0, maxX - minX);
      const hMm = Math.max(0, maxY - minY);
      if (hudXRef.current) hudXRef.current.textContent = `${mx.toFixed(1)} mm`;
      if (hudYRef.current) hudYRef.current.textContent = `${my.toFixed(1)} mm`;
      if (hudWRef.current) hudWRef.current.textContent = `${wMm.toFixed(1)} mm`;
      if (hudHRef.current) hudHRef.current.textContent = `${hMm.toFixed(1)} mm`;
      if (hudExtraRef.current) {
        if (extra) {
          hudExtraRef.current.textContent = extra;
          hudExtraRef.current.style.display = "block";
        } else {
          hudExtraRef.current.textContent = "";
          hudExtraRef.current.style.display = "none";
        }
      }
      const cardW = card.offsetWidth || 168;
      const cardH = card.offsetHeight || 52;
      const offset = 16;
      const margin = 8;
      let tx = pointerX + offset;
      if (tx + cardW + margin > size.width) tx = pointerX - cardW - offset;
      tx = Math.max(margin, Math.min(tx, Math.max(margin, size.width - cardW - margin)));
      let ty = pointerY + offset;
      if (ty + cardH + margin > size.height) ty = pointerY - cardH - offset;
      ty = Math.max(margin, Math.min(ty, Math.max(margin, size.height - cardH - margin)));
      card.style.transform = `translate3d(${Math.round(tx)}px, ${Math.round(ty)}px, 0)`;
      card.style.opacity = "1";
    },
    [machineSettings.machineOrigin, workWidthMm, workHeightMm, size.width, size.height],
  );

  const updateCursorHudFromStage = useCallback(
    (minX: number, minY: number, maxX: number, maxY: number, extra?: string) => {
      const p = stageRef.current?.getPointerPosition();
      if (p) updateCursorHud(p.x, p.y, minX, minY, maxX, maxY, extra);
    },
    [updateCursorHud],
  );

  useEffect(() => {
    if (activeTool !== "select") {
      hoveredShapeIdRef.current = null;
      hudInteractionActiveRef.current = false;
      hideCursorHud();
      setDimLinesVisible(true);
    } else if (selectedShapeIds.length === 0 && !selectedShapeId && !hoveredShapeIdRef.current) {
      hideCursorHud();
      setDimLinesVisible(true);
    }
  }, [activeTool, selectedShapeIds.length, selectedShapeId, hideCursorHud, setDimLinesVisible]);

  const [camOverlayImg, setCamOverlayImg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!cameraOverlayDataUrl) {
      setCamOverlayImg(null);
      return;
    }
    const im = new window.Image();
    im.onload = () => setCamOverlayImg(im);
    im.src = cameraOverlayDataUrl;
  }, [cameraOverlayDataUrl]);

  const preset = getThemePreset(theme.presetId);
  const effectiveAccent = resolveEffectiveAccent(theme);
  const renderMode = appSettings.canvasRenderMode;
  const effectiveRenderMode = materialPreviewMode ? "filled_solid" : renderMode;
  const [proofTrimWaste, setProofTrimWaste] = useState(true);

  const matBounds = useMemo(
    () => resolveMaterialBoundsMm(workspaceMaterial, workWidthMm, workHeightMm),
    [workspaceMaterial, workWidthMm, workHeightMm],
  );
  const matX = mmToCanvasX(matBounds.minX);
  const matY = mmToCanvasY(matBounds.maxY, workHeightMm);
  const matW = matBounds.width * PX_PER_MM;
  const matH = matBounds.height * PX_PER_MM;

  const clampedMatBounds = useMemo(() => {
    const workbed: MaterialBoundsMm = {
      minX: 0,
      minY: 0,
      maxX: workWidthMm,
      maxY: workHeightMm,
      width: workWidthMm,
      height: workHeightMm,
    };
    return workspaceMaterial.enabled ? intersectBoundsMm(matBounds, workbed) : workbed;
  }, [workspaceMaterial.enabled, matBounds, workWidthMm, workHeightMm]);

  const cMatX = clampedMatBounds ? mmToCanvasX(clampedMatBounds.minX) : 0;
  const cMatY = clampedMatBounds ? mmToCanvasY(clampedMatBounds.maxY, workHeightMm) : 0;
  const cMatW = clampedMatBounds ? clampedMatBounds.width * PX_PER_MM : 0;
  const cMatH = clampedMatBounds ? clampedMatBounds.height * PX_PER_MM : 0;

  const proofCutInfo = useMemo(
    () =>
      materialPreviewMode
        ? resolveProofCutPaths(shapes, layers)
        : { outerShapes: [] as CanvasShape[], kissScoreShapes: [] as CanvasShape[], hasCutBoundary: false },
    [materialPreviewMode, shapes, layers],
  );

  const proofOuterShapePaths = useMemo(() => {
    if (!materialPreviewMode || !proofCutInfo.hasCutBoundary) return [] as Path2D[];
    const list: Path2D[] = [];
    for (const sh of proofCutInfo.outerShapes) {
      const polys = shapeToWorldPolylines(sh).filter((p) => p.closed && p.points.length >= 3);
      if (polys.length === 0) continue;
      const p2d = new Path2D();
      for (const poly of polys) {
        const pts = poly.points;
        p2d.moveTo(mmToCanvasX(pts[0][0]), mmToCanvasY(pts[0][1], workHeightMm));
        for (let i = 1; i < pts.length; i++) {
          p2d.lineTo(mmToCanvasX(pts[i][0]), mmToCanvasY(pts[i][1], workHeightMm));
        }
        p2d.closePath();
      }
      list.push(p2d);
    }
    return list;
  }, [materialPreviewMode, proofCutInfo, workHeightMm]);

  const proofKissPolys = useMemo(() => {
    if (!materialPreviewMode || proofCutInfo.kissScoreShapes.length === 0) {
      return [] as VectorSubpath[];
    }
    const polys: VectorSubpath[] = [];
    for (const sh of proofCutInfo.kissScoreShapes) {
      for (const p of shapeToWorldPolylines(sh)) {
        if (p.points.length >= 2) polys.push(p);
      }
    }
    return polys;
  }, [materialPreviewMode, proofCutInfo.kissScoreShapes]);

  const useCutoutMask =
    materialPreviewMode && proofTrimWaste && proofCutInfo.hasCutBoundary && proofOuterShapePaths.length > 0;

  const proofClipFunc = useCallback(
    (ctx: Konva.Context) => {
      if (!clampedMatBounds) {
        ctx.beginPath();
        ctx.rect(0, 0, 0, 0);
        return;
      }
      ctx.beginPath();
      ctx.rect(cMatX, cMatY, cMatW, cMatH);
      if (!useCutoutMask) return;
      ctx.clip();
      ctx.beginPath();
      for (const sh of proofCutInfo.outerShapes) {
        const polys = shapeToWorldPolylines(sh).filter((p) => p.closed && p.points.length >= 3);
        for (const poly of polys) {
          const pts = poly.points;
          ctx.moveTo(mmToCanvasX(pts[0][0]), mmToCanvasY(pts[0][1], workHeightMm));
          for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(mmToCanvasX(pts[i][0]), mmToCanvasY(pts[i][1], workHeightMm));
          }
          ctx.closePath();
        }
      }
    },
    [clampedMatBounds, cMatX, cMatY, cMatW, cMatH, useCutoutMask, proofCutInfo.outerShapes, workHeightMm],
  );

  const matIsDark =
    workspaceMaterial.enabled &&
    workspaceMaterial.finish !== "transparent" &&
    isDarkHexColor(workspaceMaterial.colorHex);
  const activeCuttingMat = useMemo(
    () => findCuttingMatPreset(cuttingMatId, workWidthMm, workHeightMm),
    [cuttingMatId, workWidthMm, workHeightMm],
  );
  const useCuttingMatBackdrop = Boolean(
    !materialPreviewMode &&
      showCuttingMat &&
      activeCuttingMat &&
      activeCuttingMat.kind !== "page_only",
  );
  const regMarksLayout = useMemo(() => {
    if (!registrationMarks.enabled || materialPreviewMode) return null;
    const sheetBounds = workspaceMaterial.enabled
      ? {
          minX: matBounds.minX,
          minY: matBounds.minY,
          maxX: matBounds.maxX,
          maxY: matBounds.maxY,
        }
      : { minX: 0, minY: 0, maxX: workWidthMm, maxY: workHeightMm };
    return computeRegistrationMarksLayout(sheetBounds, registrationMarks);
  }, [registrationMarks, materialPreviewMode, workspaceMaterial.enabled, matBounds, workWidthMm, workHeightMm]);
  const regMarkHatchTile = useMemo(() => {
    if (!regMarksLayout || typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = 10;
    c.height = 10;
    const hCtx = c.getContext("2d");
    if (hCtx) {
      hCtx.strokeStyle = "rgba(100, 116, 139, 0.32)";
      hCtx.lineWidth = 1;
      hCtx.beginPath();
      hCtx.moveTo(0, 10);
      hCtx.lineTo(10, 0);
      hCtx.moveTo(0, 0);
      hCtx.lineTo(10, 10);
      hCtx.stroke();
    }
    return c;
  }, [Boolean(regMarksLayout)]);
  const activeLiveTextShape = useMemo(() => {
    if (selectedShapeIds.length !== 1 || !selectedShapeId) return null;
    const sh = shapes.find((s) => s.id === selectedShapeId);
    return sh && sh.type === "vector" && sh.textMeta && !sh.locked ? sh : null;
  }, [shapes, selectedShapeId, selectedShapeIds.length]);

  useEffect(() => {
    if (!activeLiveTextShape || !activeLiveTextShape.textMeta) return;
    const m = activeLiveTextShape.textMeta;
    if (m.flatPaths && m.flatPaths.length > 0) return;
    if (flatPathsHydratedRef.current.has(activeLiveTextShape.id)) return;
    const resolved = resolveVariableText(m.text, m.serialStart ?? 1, m.serialPad ?? 3);
    if (!resolved.trim()) return;
    flatPathsHydratedRef.current.add(activeLiveTextShape.id);
    const id = activeLiveTextShape.id;
    void tauriApi
      .textToVectorPaths({
        text: resolved,
        fontFamily: m.fontFamily,
        heightMm: Math.max(1, m.heightMm),
        bold: m.bold,
        italic: m.italic,
        letterSpacingMm: m.letterSpacingMm,
        lineSpacing: m.lineSpacing,
        align: m.align,
        weld: m.weld,
        curvePath: null,
      })
      .then((res) => {
        const latest = useAppStore.getState().shapes.find((s) => s.id === id);
        if (!latest || latest.type !== "vector" || !latest.textMeta) return;
        updateShapeSilent(id, {
          textMeta: {
            ...latest.textMeta,
            flatPaths: res.paths,
            flatWidthMm: res.widthMm,
            flatHeightMm: res.heightMm,
          },
        });
      })
      .catch(() => {
        flatPathsHydratedRef.current.delete(id);
      });
  }, [activeLiveTextShape, updateShapeSilent]);

  // Şekil boyutu değiştiğinde veya localPaths eksikse canlı sketch dolgusunu yenile
  useEffect(() => {
    const pending: Array<{
      id: string;
      sig: string;
      shape: Exclude<CanvasShape, { type: "line" } | { type: "image" }>;
    }> = [];
    for (const sh of shapes) {
      if (sh.type === "line" || sh.type === "image") continue;
      const sf = sh.sketchFill;
      if (!sf || sf.pattern === "none") {
        sketchSyncBusyRef.current.delete(sh.id);
        continue;
      }
      const needsGen =
        !sf.localPaths ||
        Math.abs(sh.width - (sf.generatedWidthMm ?? -1)) > 0.25 ||
        Math.abs(sh.height - (sf.generatedHeightMm ?? -1)) > 0.25;
      if (!needsGen) continue;
      const sig = `${sf.pattern}|${sf.spacingMm}|${sf.angleDeg}|${sf.insetMm}|${sh.width.toFixed(1)}|${sh.height.toFixed(1)}`;
      if (sketchSyncBusyRef.current.get(sh.id) === sig) continue;
      pending.push({ id: sh.id, sig, shape: sh });
    }
    if (pending.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const item of pending) {
        sketchSyncBusyRef.current.set(item.id, item.sig);
        const polys = shapeToLocalClosedPolylines(item.shape);
        const sf = item.shape.sketchFill!;
        if (polys.length === 0 || sf.pattern === "none") continue;
        void tauriApi
          .generateSketchFill({
            paths: polys,
            pattern: sf.pattern,
            spacingMm: Math.max(0.3, sf.spacingMm),
            angleDeg: sf.angleDeg,
            insetMm: Math.max(0, sf.insetMm),
          })
          .then((res) => {
            const latest = useAppStore.getState().shapes.find((s) => s.id === item.id);
            if (!latest || latest.type === "line" || latest.type === "image" || !latest.sketchFill) return;
            updateShapeSilent(item.id, {
              sketchFill: {
                ...latest.sketchFill,
                localPaths: res.paths,
                generatedWidthMm: latest.width,
                generatedHeightMm: latest.height,
              },
            });
          })
          .catch(() => {
            sketchSyncBusyRef.current.delete(item.id);
          });
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [shapes, updateShapeSilent]);

  const inlineTextShape = useMemo(
    () =>
      inlineTextId
        ? shapes.find(
            (sh): sh is VectorShape =>
              sh.id === inlineTextId && sh.type === "vector" && Boolean(sh.textMeta),
          ) ?? null
        : null,
    [inlineTextId, shapes],
  );

  useEffect(() => {
    if (!inlineTextId) return;
    const t = window.setTimeout(() => {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [inlineTextId]);

  const openInlineTextEditor = useCallback((sh: VectorShape) => {
    if (!sh.textMeta || sh.locked) return;
    setInlineTextId(sh.id);
    setInlineTextDraft(sh.textMeta.text);
  }, []);

  const applyInlineTextUpdate = useCallback(
    (shape: VectorShape, nextRawText: string) => {
      const m = shape.textMeta;
      if (!m || shape.locked) return;
      const nextMeta = { ...m, text: nextRawText };
      const resolved = resolveVariableText(nextRawText, m.serialStart ?? 1, m.serialPad ?? 3);
      if (!resolved.trim()) {
        updateShapeSilent(shape.id, { textMeta: nextMeta });
        return;
      }
      const reqId = ++inlineTextReqRef.current;
      window.setTimeout(() => {
        if (reqId !== inlineTextReqRef.current) return;
        tauriApi
          .textToVectorPaths({
            text: resolved,
            fontFamily: nextMeta.fontFamily,
            heightMm: Math.max(1, nextMeta.heightMm),
            bold: nextMeta.bold,
            italic: nextMeta.italic,
            letterSpacingMm: nextMeta.letterSpacingMm,
            lineSpacing: nextMeta.lineSpacing,
            align: nextMeta.align,
            weld: nextMeta.weld,
            curvePath: null,
          })
          .then((res) => {
            if (reqId !== inlineTextReqRef.current) return;
            const enrichedMeta = {
              ...nextMeta,
              flatPaths: res.paths,
              flatWidthMm: res.widthMm,
              flatHeightMm: res.heightMm,
            };
            const curve = resolveAttachedCurveSubpath({ ...shape, textMeta: enrichedMeta }, useAppStore.getState().shapes);
            if (curve) {
              const mapped = mapFlatTextToCurve(res.paths, curve, {
                startOffsetMm: enrichedMeta.pathStartOffsetMm ?? 0,
                normalOffsetMm: enrichedMeta.pathNormalOffsetMm ?? 0,
                flipSide: Boolean(enrichedMeta.pathFlipSide),
                reverse: Boolean(enrichedMeta.pathReverse),
              });
              if (mapped) {
                updateShapeSilent(shape.id, {
                  x: roundMm(mapped.x),
                  y: roundMm(mapped.y),
                  width: roundMm(mapped.width),
                  height: roundMm(mapped.height),
                  origWidth: roundMm(mapped.width),
                  origHeight: roundMm(mapped.height),
                  rotation: 0,
                  paths: mapped.paths,
                  textMeta: { ...enrichedMeta, curvePath: curve },
                });
                return;
              }
            }
            const nextW = Math.max(0.5, roundMm(res.widthMm));
            const nextH = Math.max(0.5, roundMm(res.heightMm));
            updateShapeSilent(shape.id, {
              paths: res.paths,
              width: nextW,
              height: nextH,
              origWidth: nextW,
              origHeight: nextH,
              textMeta: enrichedMeta,
            });
          })
          .catch(() => {});
      }, 45);
    },
    [updateShapeSilent],
  );

  const createLiveTextAt = useCallback(
    async (mm: { x: number; y: number }) => {
      const defaultFont = "Arial";
      const defaultText = "Metin";
      try {
        const res = await tauriApi
          .textToVectorPaths({
            text: defaultText,
            fontFamily: defaultFont,
            heightMm: 14,
            bold: false,
            italic: false,
            letterSpacingMm: 0,
            lineSpacing: 1.25,
            align: "left",
            weld: false,
            curvePath: null,
          })
          .catch(() =>
            tauriApi.textToVectorPaths({
              text: defaultText,
              fontFamily: "Single-Line Laser (SHX)",
              heightMm: 14,
              bold: false,
              italic: false,
              letterSpacingMm: 0,
              lineSpacing: 1.25,
              align: "left",
              weld: false,
              curvePath: null,
            }),
          );
        const w = Math.max(0.5, roundMm(res.widthMm));
        const h = Math.max(0.5, roundMm(res.heightMm));
        const shifted = res.paths.map((p) => ({
          closed: p.closed,
          points: p.points.map(([px, py]) => [px + mm.x, py + mm.y] as [number, number]),
        }));
        const v = buildVectorShapeFromPolylines(createShapeId("txt"), activeLayerId, shifted);
        if (!v) return;
        v.textMeta = {
          text: defaultText,
          fontFamily: defaultFont,
          heightMm: 14,
          bold: false,
          italic: false,
          letterSpacingMm: 0,
          lineSpacing: 1.25,
          align: "left",
          weld: false,
          flatPaths: res.paths,
          flatWidthMm: w,
          flatHeightMm: h,
          attachedPathShapeId: null,
          pathStartOffsetMm: 0,
          pathNormalOffsetMm: 0,
          pathFlipSide: false,
          pathReverse: false,
        };
        addShape(v);
        setActiveTool("select");
        openInlineTextEditor(v);
      } catch (err) {
        pushToast("error", `Metin oluşturulamadı: ${errorToText(err)}`);
      }
    },
    [activeLayerId, addShape, openInlineTextEditor, pushToast, setActiveTool],
  );
  const matTextureCanvas = useMemo(
    () =>
      workspaceMaterial.enabled
        ? getMaterialTextureCanvas(workspaceMaterial.colorHex, workspaceMaterial.finish)
        : null,
    [workspaceMaterial.enabled, workspaceMaterial.colorHex, workspaceMaterial.finish],
  );
  const matOverflow = useMemo(() => {
    if (!workspaceMaterial.enabled || shapes.length === 0) {
      return { outCount: 0, outIds: [] as string[] };
    }
    const vis = new Set(layers.filter((l) => l.visible).map((l) => l.id));
    return checkShapesOutsideMaterial(shapes, matBounds, vis);
  }, [workspaceMaterial.enabled, shapes, layers, matBounds]);
  const proofMirrorActive =
    materialPreviewMode && Boolean(machineSettings.vinyl?.mirrorHorizontal) && materialPreviewFlipH;
  const proofCenterX = clampedMatBounds
    ? mmToCanvasX((clampedMatBounds.minX + clampedMatBounds.maxX) / 2)
    : matX + matW / 2;
  const showFillHatch = appSettings.showFillHatch;
  const dimNonOutput = appSettings.dimNonOutputLayers;
  const editingOverlayActive =
    activeTool === "edit_nodes" || activeTool === "radius" || activeTool === "start_point";
  const boardW = mmToCanvasX(workWidthMm);
  const boardH = mmToCanvasX(workHeightMm);

  const fitView = useCallback(
    (containerW: number, containerH: number) => {
      const margin = 56;
      const sx = (containerW - margin * 2) / boardW;
      const sy = (containerH - margin * 2) / boardH;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min(sx, sy)));
      setScale(nextScale);
      setStagePos({
        x: (containerW - boardW * nextScale) / 2,
        y: (containerH - boardH * nextScale) / 2,
      });
    },
    [boardW, boardH],
  );

  const fitSelection = useCallback(
    (containerW: number, containerH: number) => {
      if (selectedShapeIds.length === 0) {
        fitView(containerW, containerH);
        return;
      }
      const idSet = new Set(selectedShapeIds);
      const selected = shapes.filter((s) => idSet.has(s.id));
      const bounds = getSelectionBounds(selected);
      if (!bounds) {
        fitView(containerW, containerH);
        return;
      }
      const x1 = mmToCanvasX(bounds.minX);
      const x2 = mmToCanvasX(bounds.maxX);
      const y1 = mmToCanvasY(bounds.maxY, workHeightMm);
      const y2 = mmToCanvasY(bounds.minY, workHeightMm);
      const selW = Math.max(1, x2 - x1);
      const selH = Math.max(1, y2 - y1);
      const margin = 56;
      const sx = (containerW - margin * 2) / selW;
      const sy = (containerH - margin * 2) / selH;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min(sx, sy)));
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      setScale(nextScale);
      setStagePos({
        x: containerW / 2 - cx * nextScale,
        y: containerH / 2 - cy * nextScale,
      });
    },
    [selectedShapeIds, shapes, workHeightMm, fitView],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const cx = size.width / 2;
      const cy = size.height / 2;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
      const worldX = (cx - stagePos.x) / scale;
      const worldY = (cy - stagePos.y) / scale;
      setScale(nextScale);
      setStagePos({
        x: cx - worldX * nextScale,
        y: cy - worldY * nextScale,
      });
    },
    [scale, stagePos.x, stagePos.y, size.width, size.height],
  );

  // Konteyner boyutunu izle
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let initialized = false;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      setSize({ width: rect.width, height: rect.height });
      if (!initialized) {
        initialized = true;
        fitView(rect.width, rect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitView]);

  const finishPenPath = useCallback(
    (closed: boolean) => {
      if (penAnchors.length < 2) {
        setPenAnchors([]);
        setPenDraggingHandle(false);
        return;
      }
      const pts: Pt[] = [[penAnchors[0].x, penAnchors[0].y]];
      for (let i = 1; i < penAnchors.length; i++) {
        const prev = penAnchors[i - 1];
        const curr = penAnchors[i];
        const hasOut = Math.hypot(prev.outX - prev.x, prev.outY - prev.y) > 0.05;
        if (hasOut) {
          // Simetrik basit eğri kontrol noktası
          const p0: Pt = [prev.x, prev.y];
          const p1: Pt = [prev.outX, prev.outY];
          const p2: Pt = [curr.x, curr.y];
          const p3: Pt = [curr.x, curr.y];
          pts.push(...flattenCubicBezier(p0, p1, p2, p3, 14));
        } else {
          pts.push([curr.x, curr.y]);
        }
      }
      const vShape = buildVectorShapeFromPolylines(
        createShapeId("pen"),
        activeLayerId,
        [{ closed, points: pts }],
      );
      if (vShape) addShape(vShape);
      setPenAnchors([]);
      setPenDraggingHandle(false);
      setActiveTool("select");
    },
    [penAnchors, activeLayerId, addShape, setActiveTool],
  );

  // Araç değişince geçici durumları temizle
  useEffect(() => {
    if (activeTool !== "pen") {
      setPenAnchors([]);
      setPenDraggingHandle(false);
    }
    if (activeTool !== "measure") {
      setMeasure(null);
    }
    if (activeTool === "edit_nodes") {
      convertSelectedToVector();
    } else {
      setActiveNode(null);
      setSecondaryNode(null);
      setSelectedNodes([]);
      setNodeCtxMenu(null);
      setBezierDragPreview(null);
      bezierDragPreviewRef.current = null;
    }
    setDraft(null);
  }, [activeTool, convertSelectedToVector]);

  // Klavye kısayolları
  useEffect(() => {
    const isInputFocused = () => {
      const tag = document.activeElement?.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select";
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return;
      if (document.querySelector(".fixed.inset-0")) return;

      if (e.altKey && e.shiftKey && e.code === "KeyW") {
        e.preventDefault();
        const curIdx = RENDER_MODE_ORDER.indexOf(appSettings.canvasRenderMode);
        const nextMode = RENDER_MODE_ORDER[(curIdx + 1) % RENDER_MODE_ORDER.length];
        setAppSettings({ canvasRenderMode: nextMode });
        pushToast("info", `Tuval görünümü: ${RENDER_MODE_LABELS[nextMode]}`);
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (e.code === "Digit0" || e.code === "Numpad0" || e.key === "0") {
          e.preventDefault();
          if (e.shiftKey) {
            fitSelection(size.width, size.height);
          } else {
            fitView(size.width, size.height);
          }
          return;
        }
        if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
          e.preventDefault();
          zoomBy(1.25);
          return;
        }
        if (e.key === "-" || e.code === "NumpadSubtract") {
          e.preventDefault();
          zoomBy(1 / 1.25);
          return;
        }
        if (k === "z" && e.shiftKey) {
          e.preventDefault();
          redo();
          return;
        }
        if (k === "z") {
          e.preventDefault();
          undo();
          return;
        }
        if (k === "y") {
          e.preventDefault();
          redo();
          return;
        }
        if (k === "r") {
          e.preventDefault();
          setShowRulers(!showRulers);
          return;
        }
        if (k === "l" && e.shiftKey) {
          e.preventDefault();
          setLabelGrid({ enabled: !labelGrid.enabled });
          return;
        }
        if (k === "x") {
          e.preventDefault();
          cutSelected();
          return;
        }
        if (k === "c") {
          e.preventDefault();
          copySelected();
          return;
        }
        if (k === "v" && e.shiftKey) {
          e.preventDefault();
          pasteClipboardInPlace();
          return;
        }
        if (k === "v") {
          e.preventDefault();
          pasteClipboard();
          return;
        }
        if (k === "d") {
          e.preventDefault();
          duplicateSelected();
          return;
        }
        if (k === "g") {
          e.preventDefault();
          groupSelected();
          return;
        }
        if (k === "u") {
          e.preventDefault();
          ungroupSelected();
          return;
        }
        if (k === "l") {
          e.preventDefault();
          toggleLockSelected();
          return;
        }
        if (k === "a") {
          e.preventDefault();
          selectAllShapes();
          return;
        }
        if (k === "b") {
          e.preventDefault();
          if (useAppStore.getState().selectedShapeIds.length >= 2) {
            useAppStore.getState().setBooleanModalOpen(true);
          } else {
            pushToast("info", "Boolean Assistant (Ctrl+B) için en az 2 şekil seçin.");
          }
          return;
        }
      }

      if (e.code === "Space") {
        e.preventDefault();
        setSpaceDown(true);
      } else if (activeTool === "edit_nodes" && selectedShapeId) {
        const targetVec = shapes.find((sh) => sh.id === selectedShapeId && sh.type === "vector") as VectorShape | undefined;
        // Türkçe Q klavye (ı/i) uyumu için önce fiziksel e.code kontrol edilir
        const codeMap: Record<string, string> = {
          KeyI: "i",
          KeyD: "d",
          KeyS: "s",
          KeyC: "c",
          KeyB: "b",
          KeyO: "o",
          KeyJ: "j",
          KeyT: "t",
          KeyE: "e",
        };
        const rawKey = e.key.toLowerCase();
        const k = codeMap[e.code] ?? (rawKey === "ı" ? "i" : rawKey);
        if (
          targetVec &&
          (k === "i" ||
            k === "d" ||
            k === "s" ||
            k === "c" ||
            k === "b" ||
            k === "t" ||
            k === "e" ||
            k === "o" ||
            k === "j")
        ) {
          e.preventDefault();
          const worldPolys = shapeToWorldPolylines(targetVec);
          // İmlece en yakın segment ve tam Bézier/düz izdüşüm noktasını bul
          const findNearestSeg = () => {
            let bestP = 0;
            let bestS = 0;
            let bestT = 0.5;
            let bestDist = Infinity;
            let bestPt: Pt = [cursorMmRef.current.x, cursorMmRef.current.y];
            worldPolys.forEach((poly, pi) => {
              const nodes = ensureBezierNodes(poly);
              const hit = findClosestTOnBezierSubpath(nodes, poly.closed, [
                cursorMmRef.current.x,
                cursorMmRef.current.y,
              ]);
              if (hit.dist < bestDist) {
                bestDist = hit.dist;
                bestP = pi;
                bestS = hit.segIdx;
                bestT = hit.t;
                bestPt = hit.point;
              }
            });
            return { bestP, bestS, bestT, bestPt };
          };

          if (k === "i") {
            const { bestP, bestS, bestT, bestPt } = findNearestSeg();
            const poly = worldPolys[bestP];
            if (poly) {
              const useHover =
                hoverEdgeProj &&
                hoverEdgeProj.pathIdx === bestP &&
                hoverEdgeProj.segIdx === bestS;
              const nodes = ensureBezierNodes(poly);
              const { nodes: nextNodes, insertedIdx } = insertNodeOnBezierSegment(
                nodes,
                poly.closed,
                bestS,
                useHover ? hoverEdgeProj.t : bestT,
              );
              const nextSub = rebuildSubpathFromBezier(nextNodes, poly.closed, poly.customStart);
              const nextPolys = worldPolys.map((p, i) => (i === bestP ? nextSub : p));
              updateVectorPaths(targetVec.id, nextPolys);
              setActiveNode({ pathIdx: bestP, ptIdx: insertedIdx });
              setSelectedNodes([{ pathIdx: bestP, ptIdx: insertedIdx }]);
              setHoverEdgeProj(null);
              const ptShow = useHover ? hoverEdgeProj.point : bestPt;
              pushToast(
                "info",
                `İmleç konumuna düğüm eklendi (${ptShow[0].toFixed(1)}, ${ptShow[1].toFixed(1)} mm).`,
              );
            }
            return;
          }
          if (k === "d" && (activeNode || selectedNodes.length > 0)) {
            const targets =
              selectedNodes.length > 0
                ? selectedNodes
                : activeNode
                  ? [activeNode]
                  : [];
            const byPath = new Map<number, Set<number>>();
            for (const t of targets) {
              let set = byPath.get(t.pathIdx);
              if (!set) {
                set = new Set();
                byPath.set(t.pathIdx, set);
              }
              set.add(t.ptIdx);
            }
            let changed = false;
            const nextPolys = worldPolys.map((p, i) => {
              const set = byPath.get(i);
              if (!set) return p;
              const res = deleteNodesFromSubpath(p, set);
              if (!res) return p;
              changed = true;
              return res;
            });
            if (changed) {
              updateVectorPaths(targetVec.id, nextPolys);
              setActiveNode(null);
              setSecondaryNode(null);
              setSelectedNodes([]);
            }
            return;
          }
          if ((k === "s" || k === "c") && (activeNode || selectedNodes.length > 0)) {
            const targetMode: BezierNodeMode = k === "s" ? "smooth" : "cusp";
            const targets =
              selectedNodes.length > 0
                ? selectedNodes
                : activeNode
                  ? [activeNode]
                  : [];
            const byPath = new Map<number, number[]>();
            for (const t of targets) {
              const list = byPath.get(t.pathIdx) ?? [];
              list.push(t.ptIdx);
              byPath.set(t.pathIdx, list);
            }
            const nextPolys = worldPolys.map((p, i) => {
              const idxs = byPath.get(i);
              if (!idxs) return p;
              let nodes = ensureBezierNodes(p);
              for (const idx of idxs) {
                nodes = setNodeMode(nodes, p.closed, idx, targetMode);
              }
              return rebuildSubpathFromBezier(nodes, p.closed, p.customStart);
            });
            updateVectorPaths(targetVec.id, nextPolys);
            pushToast(
              "info",
              targetMode === "smooth"
                ? "Düğüm Yumuşak (Smooth Bézier) yapıldı — kolları sürükleyebilirsiniz."
                : "Düğüm Keskin Köşe (Cusp) yapıldı.",
            );
            return;
          }
          if (k === "b" && activeNode) {
            const poly = worldPolys[activeNode.pathIdx];
            if (poly) {
              const split = breakSubpathAtNode(poly, activeNode.ptIdx);
              const nextPolys = [...worldPolys];
              nextPolys.splice(activeNode.pathIdx, 1, ...split);
              updateVectorPaths(targetVec.id, nextPolys);
              setActiveNode(null);
              setSecondaryNode(null);
              setSelectedNodes([]);
              pushToast("info", "Yol seçili düğümden kırıldı.");
            }
            return;
          }
          if (k === "o" && activeNode) {
            const nextPolys = worldPolys.map((p, i) =>
              i === activeNode.pathIdx ? setStartNodeOnSubpath(p, activeNode.ptIdx) : p,
            );
            updateVectorPaths(targetVec.id, nextPolys);
            setActiveNode({ pathIdx: activeNode.pathIdx, ptIdx: 0 });
            setSelectedNodes([{ pathIdx: activeNode.pathIdx, ptIdx: 0 }]);
            pushToast("info", "Kesim başlangıç noktası güncellendi.");
            return;
          }
          if (k === "j" && activeNode) {
            const joined = joinSelectedNodesOrClose(worldPolys, activeNode, secondaryNode);
            if (joined) {
              updateVectorPaths(targetVec.id, joined.paths);
              setSecondaryNode(null);
              pushToast("success", joined.message);
            } else {
              pushToast(
                "info",
                "Birleştirmek için açık bir uç seçin veya Shift+Tık ile 2 düğüm seçin.",
              );
            }
            return;
          }
          if (k === "t" || k === "e") {
            const { bestP, bestS } = findNearestSeg();
            void tauriApi
              .trimOrExtendSegment({
                allPaths: worldPolys,
                targetPathIdx: bestP,
                targetSegIdx: bestS,
                clickPt: [cursorMmRef.current.x, cursorMmRef.current.y],
                mode: k === "t" ? "trim" : "extend",
              })
              .then((res) => {
                updateVectorPaths(targetVec.id, res);
                pushToast("info", k === "t" ? "Segment budandı (Trim)." : "Segment uzatıldı (Extend).");
              })
              .catch((err) => pushToast("warning", errorToText(err)));
            return;
          }
        }
      }

      if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!document.querySelector(".fixed.inset-0") && shapes.length > 0) {
          const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
          const picked = pickNextCycleShape(shapes, visibleLayers, selectedShapeId, e.shiftKey);
          if (picked) {
            e.preventDefault();
            selectShape(picked.shape.id, false);
            if (activeTool !== "select" && activeTool !== "edit_nodes") {
              setActiveTool("select");
            }
            pushToast("info", `Nesne seçildi (${picked.index + 1}/${picked.total}).`);
          }
          return;
        }
      }

      if (e.key === "Shift") {
        setShiftDown(true);
      }
      if (
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight") &&
        selectedShapeIds.length > 0
      ) {
        e.preventDefault();
        if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          const deg = e.ctrlKey || e.metaKey ? 1 : 5;
          useAppStore.getState().rotateSelected(e.key === "ArrowLeft" ? deg : -deg);
          return;
        }
        const step = e.ctrlKey || e.metaKey ? 0.1 : e.shiftKey ? 5 : 1;
        const dx = e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
        const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
        translateSelected(dx, dy);
        return;
      }

      if (e.key === "Delete" || e.key === "Backspace") {
        if (document.querySelector(".fixed.inset-0")) return;
        e.preventDefault();
        deleteSelectedShape();
      } else if (e.key === "Enter" && activeTool === "pen") {
        e.preventDefault();
        finishPenPath(false);
      } else if (e.key === "Escape") {
        if (inlineTextId) {
          setInlineTextId(null);
          return;
        }
        if (patternPanMode) {
          setPatternPanMode(false);
          return;
        }
        if (materialPreviewMode) {
          setMaterialPreviewMode(false);
          return;
        }
        setDraft(null);
        setPenAnchors([]);
        setArcDraft(null);
        setBendDrag(null);
        freehandPtsRef.current = null;
        setFreehandPts(null);
        slashDraftRef.current = null;
        setSlashDraft(null);
        setSmartGuides([]);
        setHoverEdgeProj(null);
        setSecondaryNode(null);
        dragJoinRef.current = null;
        setDragJoinTarget(null);
        setMeasure(null);
        setActiveTool("select");
      } else if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const lowerAlt = e.key.toLowerCase();
        if (lowerAlt === "p" && selectedShapeIds.length > 0) {
          e.preventDefault();
          alignSelected("workbed");
          return;
        }
        if (selectedShapeIds.length >= 2) {
          if (lowerAlt === "l") {
            e.preventDefault();
            alignSelected("left");
            return;
          }
          if (lowerAlt === "r") {
            e.preventDefault();
            alignSelected("right");
            return;
          }
          if (lowerAlt === "t") {
            e.preventDefault();
            alignSelected("top");
            return;
          }
          if (lowerAlt === "b") {
            e.preventDefault();
            alignSelected("bottom");
            return;
          }
          if (lowerAlt === "c") {
            e.preventDefault();
            alignSelected("centerX");
            return;
          }
          if (lowerAlt === "e") {
            e.preventDefault();
            alignSelected("centerY");
            return;
          }
        }
      } else if (!e.ctrlKey && !e.metaKey) {
        const lower = e.key.toLowerCase();
        if (activeTool === "start_point" && lower === "r" && selectedShapeId) {
          e.preventDefault();
          reverseShapePathDirection(selectedShapeId);
          return;
        }
        switch (lower) {
          case "v":
            setActiveTool("select");
            break;
          case "r":
            setActiveTool("rect");
            break;
          case "c":
            setActiveTool("circle");
            break;
          case "l":
            setActiveTool("line");
            break;
          case "a":
            setActiveTool("arc");
            break;
          case "g":
            setActiveTool("polygon");
            break;
          case "p":
            setActiveTool("pen");
            break;
          case "h":
            setActiveTool("freehand");
            break;
          case "x":
            setActiveTool("virtual_delete");
            break;
          case "q":
            setActiveTool("knife");
            break;
          case "u":
            setActiveTool("smart_fill");
            break;
          case "n":
            setActiveTool("edit_nodes");
            break;
          case "f":
            setActiveTool("radius");
            break;
          case "o":
            setActiveTool("start_point");
            break;
          case "b":
            setActiveTool("tabs");
            break;
          case "m":
            setActiveTool("measure");
            break;
          case "k":
            setActiveTool("laser_pos");
            break;
          case "t":
            e.preventDefault();
            setActiveTool("text");
            break;
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        setShiftDown(false);
      }
      if (e.code === "Space") {
        setSpaceDown(false);
        setIsPanning(false);
        panStartRef.current = null;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    activeTool,
    finishPenPath,
    deleteSelectedShape,
    setActiveTool,
    materialPreviewMode,
    setMaterialPreviewMode,
    patternPanMode,
    setPatternPanMode,
    inlineTextId,
    undo,
    redo,
    cutSelected,
    copySelected,
    pasteClipboard,
    pasteClipboardInPlace,
    duplicateSelected,
    groupSelected,
    ungroupSelected,
    toggleLockSelected,
    selectAllShapes,
    selectedShapeId,
    selectedShapeIds.length,
    translateSelected,
    shapes,
    activeNode,
    updateVectorPaths,
    setVectorStartNode,
    setTextModalOpen,
    pushToast,
    appSettings.canvasRenderMode,
    setAppSettings,
    fitView,
    fitSelection,
    zoomBy,
    size.width,
    size.height,
    showRulers,
    setShowRulers,
    labelGrid.enabled,
    setLabelGrid,
  ]);

  const selectedSet = useMemo(() => new Set(selectedShapeIds), [selectedShapeIds]);

  const multiSelectionBounds = useMemo(() => {
    if (selectedShapeIds.length <= 1) return null;
    const unlocked = shapes.filter((sh) => selectedSet.has(sh.id) && !sh.locked);
    if (unlocked.length === 0) return null;
    return getSelectionBounds(unlocked);
  }, [selectedShapeIds.length, shapes, selectedSet]);

  const designLabelSheetBounds = useMemo(
    () =>
      workspaceMaterial.enabled
        ? matBounds
        : { minX: 0, minY: 0, maxX: workWidthMm, maxY: workHeightMm, width: workWidthMm, height: workHeightMm },
    [workspaceMaterial.enabled, matBounds, workWidthMm, workHeightMm],
  );

  const designLabelLayout = useMemo(
    () =>
      labelGrid.enabled
        ? computeLabelGridLayout(designLabelSheetBounds.width, designLabelSheetBounds.height, labelGrid)
        : null,
    [labelGrid, designLabelSheetBounds.width, designLabelSheetBounds.height],
  );

  const allSnapGuides = useMemo(() => {
    const out = [...guides];
    for (const r of crosshairRulers) {
      out.push({ id: `${r.id}-x`, axis: "x", posMm: r.xMm });
      out.push({ id: `${r.id}-y`, axis: "y", posMm: r.yMm });
    }
    if (designLabelLayout && labelGrid.snapToCells && designLabelLayout.activeCount > 0) {
      const seenX = new Set<number>();
      const seenY = new Set<number>();
      for (const cell of designLabelLayout.cells) {
        if (cell.disabled) continue;
        const wx = Math.round((designLabelSheetBounds.minX + cell.cxMm) * 100) / 100;
        const wy = Math.round((designLabelSheetBounds.maxY - cell.cyMm) * 100) / 100;
        if (!seenX.has(wx)) {
          seenX.add(wx);
          out.push({ id: `lg-x-${cell.col}`, axis: "x", posMm: wx });
        }
        if (!seenY.has(wy)) {
          seenY.add(wy);
          out.push({ id: `lg-y-${cell.row}`, axis: "y", posMm: wy });
        }
      }
    }
    return out;
  }, [
    guides,
    crosshairRulers,
    designLabelLayout,
    labelGrid.snapToCells,
    designLabelSheetBounds.minX,
    designLabelSheetBounds.maxY,
  ]);

  const rulerSelectionBounds = useMemo(() => {
    const ids = selectedShapeIds.length > 0 ? selectedShapeIds : selectedShapeId ? [selectedShapeId] : [];
    if (ids.length === 0) return null;
    const idSet = new Set(ids);
    const sel = shapes.filter((sh) => idSet.has(sh.id));
    if (sel.length === 0) return null;
    return getSelectionBounds(sel);
  }, [selectedShapeIds, selectedShapeId, shapes]);

  useEffect(() => {
    if (!hudInteractionActiveRef.current) {
      setDimLinesVisible(true);
    }
  }, [rulerSelectionBounds, setDimLinesVisible]);

  // Drag-out guide creation from fixed rulers
  useEffect(() => {
    if (!draggingNewGuide) return;
    const axis = draggingNewGuide.axis;
    const onMove = (ev: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (axis === "x") {
        const relX = ev.clientX - rect.left;
        const rawMm = viewportXToWorldMm(relX, stagePos.x, scale);
        const worldMm = snapGuideMm(rawMm, snap.gridMm, ev.shiftKey);
        const viewportPx = worldMmToViewportX(worldMm, stagePos.x, scale);
        setDraggingNewGuide({ axis, worldMm, viewportPx, overRuler: relX < 0 });
      } else if (axis === "y") {
        const relY = ev.clientY - rect.top;
        const rawMm = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
        const worldMm = snapGuideMm(rawMm, snap.gridMm, ev.shiftKey);
        const viewportPx = worldMmToViewportY(worldMm, stagePos.y, scale, workHeightMm);
        setDraggingNewGuide({ axis, worldMm, viewportPx, overRuler: relY < 0 });
      } else {
        const relX = ev.clientX - rect.left;
        const relY = ev.clientY - rect.top;
        const rawMmX = viewportXToWorldMm(relX, stagePos.x, scale);
        const rawMmY = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
        const worldMmX = snapGuideMm(rawMmX, snap.gridMm, ev.shiftKey);
        const worldMmY = snapGuideMm(rawMmY, snap.gridMm, ev.shiftKey);
        const viewportPxX = worldMmToViewportX(worldMmX, stagePos.x, scale);
        const viewportPxY = worldMmToViewportY(worldMmY, stagePos.y, scale, workHeightMm);
        setDraggingNewGuide({
          axis: "xy",
          worldMmX,
          worldMmY,
          viewportPxX,
          viewportPxY,
          overRuler: relX < 0 || relY < 0,
        });
      }
    };
    const onUp = (ev: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        if (axis === "x") {
          const relX = ev.clientX - rect.left;
          if (relX >= 0) {
            const rawMm = viewportXToWorldMm(relX, stagePos.x, scale);
            const worldMm = snapGuideMm(rawMm, snap.gridMm, ev.shiftKey);
            if (!showGuides) setShowGuides(true);
            addGuide("x", Math.max(-workWidthMm, Math.min(workWidthMm * 2, worldMm)));
          }
        } else if (axis === "y") {
          const relY = ev.clientY - rect.top;
          if (relY >= 0) {
            const rawMm = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
            const worldMm = snapGuideMm(rawMm, snap.gridMm, ev.shiftKey);
            if (!showGuides) setShowGuides(true);
            addGuide("y", Math.max(-workHeightMm, Math.min(workHeightMm * 2, worldMm)));
          }
        } else {
          const relX = ev.clientX - rect.left;
          const relY = ev.clientY - rect.top;
          if (relX >= 0 && relY >= 0) {
            const rawMmX = viewportXToWorldMm(relX, stagePos.x, scale);
            const rawMmY = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
            const worldMmX = snapGuideMm(rawMmX, snap.gridMm, ev.shiftKey);
            const worldMmY = snapGuideMm(rawMmY, snap.gridMm, ev.shiftKey);
            const clampedX = Math.max(-workWidthMm, Math.min(workWidthMm * 2, worldMmX));
            const clampedY = Math.max(-workHeightMm, Math.min(workHeightMm * 2, worldMmY));
            if (!showGuides) setShowGuides(true);
            addCrosshairRuler(clampedX, clampedY);
          }
        }
      }
      setDraggingNewGuide(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setDraggingNewGuide(null);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [draggingNewGuide?.axis, stagePos.x, stagePos.y, scale, workWidthMm, workHeightMm, snap.gridMm, showGuides, setShowGuides, addGuide, addCrosshairRuler]);

  const handleStartGuideDrag = useCallback(
    (axis: "x" | "y", clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (axis === "x") {
        const relX = clientX - rect.left;
        const worldMm = viewportXToWorldMm(relX, stagePos.x, scale);
        setDraggingNewGuide({ axis, worldMm, viewportPx: relX, overRuler: relX < 0 });
      } else {
        const relY = clientY - rect.top;
        const worldMm = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
        setDraggingNewGuide({ axis, worldMm, viewportPx: relY, overRuler: relY < 0 });
      }
    },
    [stagePos.x, stagePos.y, scale, workHeightMm],
  );

  const handleStartCrossGuideDrag = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      const worldMmX = viewportXToWorldMm(relX, stagePos.x, scale);
      const worldMmY = viewportYToWorldMm(relY, stagePos.y, scale, workHeightMm);
      setDraggingNewGuide({
        axis: "xy",
        worldMmX,
        worldMmY,
        viewportPxX: relX,
        viewportPxY: relY,
        overRuler: relX < 0 || relY < 0,
      });
    },
    [stagePos.x, stagePos.y, scale, workHeightMm],
  );

  // Transformer bağlantısı (tek kilitli olmayan şekle veya çoklu seçimde proxy kutuya bağla)
  useEffect(() => {
    const tr = transformerRef.current;
    if (!tr) return;
    if (activeTool !== "select") {
      tr.nodes([]);
      tr.getLayer()?.batchDraw();
      return;
    }
    if (selectedShapeIds.length === 1 && selectedShapeId) {
      const shape = shapes.find((s) => s.id === selectedShapeId);
      const node = shapeRefs.current.get(selectedShapeId);
      if (!node || !shape || shape.type === "line" || shape.locked) {
        tr.nodes([]);
      } else {
        tr.nodes([node]);
      }
      tr.getLayer()?.batchDraw();
      return;
    }
    if (selectedShapeIds.length > 1 && multiSelectionBounds && multiProxyRef.current) {
      tr.nodes([multiProxyRef.current]);
      tr.forceUpdate();
      tr.getLayer()?.batchDraw();
      return;
    }
    tr.nodes([]);
    tr.getLayer()?.batchDraw();
  }, [activeTool, selectedShapeId, selectedShapeIds.length, shapes, multiSelectionBounds]);

  const layerMap = useMemo(() => {
    const m = new Map<
      string,
      {
        layer: LayerConfig;
        color: string;
        visible: boolean;
        style: LayerVisualStyle;
      }
    >();
    for (const l of layers) {
      const style = resolveLayerVisualStyle(
        l,
        preset.isLight,
        renderMode,
        dimNonOutput,
        editingOverlayActive,
      );
      m.set(l.id, {
        layer: l,
        color: resolveLayerStrokeColor(l, preset.isLight),
        visible: l.visible,
        style,
      });
    }
    return m;
  }, [layers, preset.isLight, renderMode, dimNonOutput, editingOverlayActive]);

  // Şekil başına yerel merkez-orijin Path2D önbelleği (pan/zoom sırasında yeniden kurulmaz)
  const localFillPaths = useMemo(() => {
    const cache = new Map<string, Path2D>();
    for (const sh of shapes) {
      const p = buildShapeLocalFillPath(sh);
      if (p) cache.set(sh.id, p);
    }
    return cache;
  }, [shapes]);

  const shapesByLayer = useMemo(() => {
    const grouped = new Map<string, CanvasShape[]>();
    for (const sh of shapes) {
      const arr = grouped.get(sh.layerId);
      if (arr) {
        arr.push(sh);
      } else {
        grouped.set(sh.layerId, [sh]);
      }
    }
    return grouped;
  }, [shapes]);

  // Dolgu arka plan katmanını mod/tema/ölçek/şekil değişiminde senkron çiz
  useEffect(() => {
    fillBackdropLayerRef.current?.batchDraw();
  }, [shapes, layers, preset.isLight, renderMode, showFillHatch, dimNonOutput, editingOverlayActive, scale]);

  // Canlı iş izi görünürlüğünü akış durumu ve jobPreview ile senkronla
  useEffect(() => {
    if (streamProgress.active) {
      setShowLiveTrail(true);
    }
  }, [streamProgress.active]);

  useEffect(() => {
    if (!jobPreview) {
      setShowLiveTrail(false);
    }
  }, [jobPreview]);

  const liveTrackingVisible = Boolean(
    jobPreview && (streamProgress.active || (showLiveTrail && streamProgress.acked_lines > 0)),
  );
  const liveAlignEffective = Boolean(
    liveTrackingVisible && liveAlignToJob && jobPreview?.jobOffsetMm,
  );
  const [laserCanvasMmX, laserCanvasMmY] = resolveLiveLaserCanvasMm(
    status.wpos,
    workWidthMm,
    workHeightMm,
    machineSettings.machineOrigin,
    jobPreview?.jobOffsetMm,
    liveAlignEffective,
  );
  const laserX = mmToCanvasX(laserCanvasMmX);
  const laserY = mmToCanvasY(laserCanvasMmY, workHeightMm);

  const liveProgressIdx = useMemo(() => {
    if (!liveTrackingVisible || !jobPreview || jobPreview.segments.length === 0) {
      return { ackedCount: 0, sentCount: 0 };
    }
    return computeLiveJobProgressIndex(
      jobPreview.segments,
      jobPreview.summary.lineCount,
      streamProgress.acked_lines,
      streamProgress.sent_lines,
      streamProgress.total_lines,
    );
  }, [
    liveTrackingVisible,
    jobPreview,
    streamProgress.acked_lines,
    streamProgress.sent_lines,
    streamProgress.total_lines,
  ]);

  useEffect(() => {
    if (!jobPreview || streamProgress.acked_lines === 0) {
      lastPhysCompletedRef.current = 0;
    }
  }, [jobPreview, streamProgress.acked_lines]);

  const physicalProgress = useMemo(() => {
    if (!liveTrackingVisible || !jobPreview || jobPreview.segments.length === 0) {
      return { completedCount: 0, partialSeg: undefined };
    }
    const jobFinished = !streamProgress.active && streamProgress.percent >= 99.5;
    const match = syncProgressToLaserPos(
      jobPreview.segments,
      liveProgressIdx.ackedCount,
      lastPhysCompletedRef.current,
      [laserCanvasMmX, laserCanvasMmY],
      workWidthMm,
      workHeightMm,
      machineSettings.machineOrigin,
      jobPreview.jobOffsetMm,
      liveAlignEffective,
      jobFinished,
    );
    lastPhysCompletedRef.current = match.completedCount;
    return match;
  }, [
    liveTrackingVisible,
    jobPreview,
    liveProgressIdx.ackedCount,
    laserCanvasMmX,
    laserCanvasMmY,
    workWidthMm,
    workHeightMm,
    machineSettings.machineOrigin,
    liveAlignEffective,
    streamProgress.active,
    streamProgress.percent,
  ]);

  useEffect(() => {
    liveJobLayerRef.current?.batchDraw();
  }, [
    liveProgressIdx,
    physicalProgress,
    liveOverlayStyle,
    liveAlignEffective,
    liveTrackingVisible,
    laserCanvasMmX,
    laserCanvasMmY,
    scale,
    preset.colors.canvasBg,
  ]);

  const beginLiveFillSync = useCallback((shapeId: string) => {
    liveDraggingIdsRef.current.add(shapeId);
    fillBackdropLayerRef.current?.batchDraw();
    selectionAntsLayerRef.current?.batchDraw();
  }, []);

  const updateLiveFillSync = useCallback((shapeId: string) => {
    if (!liveDraggingIdsRef.current.has(shapeId)) {
      liveDraggingIdsRef.current.add(shapeId);
    }
    fillBackdropLayerRef.current?.batchDraw();
  }, []);

  const endLiveFillSync = useCallback((shapeId: string) => {
    liveDraggingIdsRef.current.delete(shapeId);
    fillBackdropLayerRef.current?.batchDraw();
    selectionAntsLayerRef.current?.batchDraw();
  }, []);

  const beginMultiLiveTransform = useCallback(
    (cx0: number, cy0: number, w0: number, h0: number) => {
      const snapped: Array<{
        id: string;
        node: Konva.Node;
        x: number;
        y: number;
        scaleX: number;
        scaleY: number;
        rotation: number;
      }> = [];
      for (const sh of shapes) {
        if (!selectedSet.has(sh.id) || sh.locked) continue;
        const n = shapeRefs.current.get(sh.id);
        if (!n) continue;
        liveDraggingIdsRef.current.add(sh.id);
        snapped.push({
          id: sh.id,
          node: n,
          x: n.x(),
          y: n.y(),
          scaleX: n.scaleX(),
          scaleY: n.scaleY(),
          rotation: n.rotation(),
        });
      }
      multiLiveSnapRef.current = { cx0, cy0, w0, h0, nodes: snapped };
      selectionAntsLayerRef.current?.batchDraw();
    },
    [shapes, selectedSet],
  );

  const endMultiLiveTransform = useCallback(() => {
    const snap = multiLiveSnapRef.current;
    if (snap) {
      for (const s of snap.nodes) {
        s.node.position({ x: s.x, y: s.y });
        s.node.scaleX(s.scaleX);
        s.node.scaleY(s.scaleY);
        s.node.rotation(s.rotation);
        liveDraggingIdsRef.current.delete(s.id);
      }
      multiLiveSnapRef.current = null;
    }
    fillBackdropLayerRef.current?.batchDraw();
    selectionAntsLayerRef.current?.batchDraw();
  }, []);

  // LightBurn "marching ants" (yürüyen karıncalar) için önbellekli Path2D kovaları
  const selectedAntsPaths = useMemo(() => {
    const single = new Path2D();
    const grouped = new Path2D();
    const lockedSingle = new Path2D();
    const lockedGrouped = new Path2D();
    let hasSingle = false;
    let hasGrouped = false;
    let hasLockedSingle = false;
    let hasLockedGrouped = false;
    const MAX_ANTS_DETAILED_SHAPES = 24;
    const MAX_ANTS_DETAILED_VERTICES = 2400;
    const useBboxFallback = selectedShapeIds.length > MAX_ANTS_DETAILED_SHAPES;
    let vertexCount = 0;
    let exceededBudget = useBboxFallback;

    const addBboxPath = (target: Path2D, sh: CanvasShape) => {
      const b = getShapeBounds(sh);
      const x0 = mmToCanvasX(b.minX);
      const y0 = mmToCanvasY(b.maxY, workHeightMm);
      const x1 = mmToCanvasX(b.maxX);
      const y1 = mmToCanvasY(b.minY, workHeightMm);
      target.rect(x0, y0, Math.max(0.5, x1 - x0), Math.max(0.5, y1 - y0));
      vertexCount += 4;
    };

    if (selectedShapeIds.length > 0) {
      const selSet = new Set(selectedShapeIds);
      for (const sh of shapes) {
        if (!selSet.has(sh.id)) continue;
        const lInfo = layerMap.get(sh.layerId);
        if (lInfo && !lInfo.visible) continue;

        const isGrouped = Boolean(sh.groupId);
        let target: Path2D;
        if (sh.locked) {
          if (isGrouped) {
            target = lockedGrouped;
            hasLockedGrouped = true;
          } else {
            target = lockedSingle;
            hasLockedSingle = true;
          }
        } else if (isGrouped) {
          target = grouped;
          hasGrouped = true;
        } else {
          target = single;
          hasSingle = true;
        }

        if (exceededBudget) {
          addBboxPath(target, sh);
          continue;
        }

        let polys = shapeToWorldPolylines(sh);
        if (polys.length === 0 && sh.type === "image") {
          const cx = sh.x + sh.width / 2;
          const cy = sh.y + sh.height / 2;
          const corners: Pt[] = [
            rotatePointCCW(sh.x, sh.y, cx, cy, sh.rotation),
            rotatePointCCW(sh.x + sh.width, sh.y, cx, cy, sh.rotation),
            rotatePointCCW(sh.x + sh.width, sh.y + sh.height, cx, cy, sh.rotation),
            rotatePointCCW(sh.x, sh.y + sh.height, cx, cy, sh.rotation),
          ];
          polys = [{ closed: true, points: corners }];
        }
        if (polys.length === 0) continue;

        let shapeVerts = 0;
        for (const poly of polys) shapeVerts += poly.points.length;
        if (vertexCount + shapeVerts > MAX_ANTS_DETAILED_VERTICES) {
          exceededBudget = true;
          addBboxPath(target, sh);
          continue;
        }

        for (const poly of polys) {
          if (poly.points.length < 2) continue;
          target.moveTo(
            mmToCanvasX(poly.points[0][0]),
            mmToCanvasY(poly.points[0][1], workHeightMm),
          );
          for (let i = 1; i < poly.points.length; i++) {
            target.lineTo(
              mmToCanvasX(poly.points[i][0]),
              mmToCanvasY(poly.points[i][1], workHeightMm),
            );
          }
          if (poly.closed) {
            target.closePath();
          }
        }
        vertexCount += shapeVerts;
      }
    }

    return {
      single,
      grouped,
      lockedSingle,
      lockedGrouped,
      hasSingle,
      hasGrouped,
      hasLockedSingle,
      hasLockedGrouped,
      hasAny: hasSingle || hasGrouped || hasLockedSingle || hasLockedGrouped,
      animate: !exceededBudget,
    };
  }, [shapes, selectedShapeIds, layerMap, workHeightMm]);

  // 20 FPS throttled yürüyen karıncalar animasyonu (seçim yokken veya çok yoğun seçimde sıfır CPU)
  useEffect(() => {
    if (!selectedAntsPaths.hasAny || !selectedAntsPaths.animate) return;
    let rafId = 0;
    let lastTs = 0;
    const tick = (now: number) => {
      if (now - lastTs >= 90) {
        lastTs = now;
        if (
          !document.hidden &&
          liveDraggingIdsRef.current.size === 0 &&
          !document.querySelector(".fixed.inset-0")
        ) {
          antsPhaseRef.current = (antsPhaseRef.current + 1.5) % 10000;
          selectionAntsLayerRef.current?.batchDraw();
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [selectedAntsPaths.hasAny, selectedAntsPaths.animate]);

  useEffect(() => {
    selectionAntsLayerRef.current?.batchDraw();
  }, [scale, preset.isLight, selectedAntsPaths, previewOverlayPaths]);

  const getBoardPointerMm = (applySnap: boolean) => {
    const stage = stageRef.current;
    if (!stage) return null;
    const pointer = stage.getPointerPosition();
    if (!pointer) return null;
    const raw = {
      x: canvasToMmX((pointer.x - stagePos.x) / scale),
      y: canvasToMmY((pointer.y - stagePos.y) / scale, workHeightMm),
    };
    if (!applySnap) {
      setSnapHit((prev) => (prev === null ? prev : null));
      return raw;
    }
    const tolMm = 8 / (PX_PER_MM * scale);
    const hit = findSnapPoint(raw, shapes, snap, tolMm);
    setSnapHit(hit);
    return hit ? { x: hit.x, y: hit.y } : raw;
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const factor = e.evt.deltaY < 0 ? 1.16 : 1 / 1.16;
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
    const worldX = (pointer.x - stagePos.x) / scale;
    const worldY = (pointer.y - stagePos.y) / scale;

    setScale(nextScale);
    setStagePos({
      x: pointer.x - worldX * nextScale,
      y: pointer.y - worldY * nextScale,
    });
  };

  const handleMouseDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    if (e.evt.button === 1 || spaceDown) {
      e.evt.preventDefault();
      setIsPanning(true);
      panStartRef.current = {
        pointerX: pointer.x,
        pointerY: pointer.y,
        stageX: stagePos.x,
        stageY: stagePos.y,
      };
      return;
    }

    // Sağ tık: Pen çizimini bitir
    if (e.evt.button === 2 && activeTool === "pen" && penAnchors.length >= 2) {
      e.evt.preventDefault();
      finishPenPath(false);
      return;
    }

    if (e.evt.button !== 0) return;

    const wantSnap = activeTool !== "select";
    const mm = getBoardPointerMm(wantSnap);
    if (!mm) return;

    if (activeTool === "laser_pos") {
      if (!status.connected) {
        pushToast("warning", "Lazeri taşımak için önce GRBL bağlantısını kurun.");
      } else {
        const tx = Math.max(0, Math.min(workWidthMm, roundMm(mm.x)));
        const ty = Math.max(0, Math.min(workHeightMm, roundMm(mm.y)));
        const [mx, my] = canvasToMachineMm(
          tx,
          ty,
          workWidthMm,
          workHeightMm,
          machineSettings.machineOrigin,
        );
        void tauriApi
          .sendGrblLine(`G0 X${mx.toFixed(2)} Y${my.toFixed(2)}`)
          .then(() =>
            pushToast("info", `Lazer taşınıyor → X${mx.toFixed(1)} Y${my.toFixed(1)}`),
          )
          .catch((err) => pushToast("error", errorToText(err)));
      }
      return;
    }

    if (activeTool === "text") {
      const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
      const hits = findShapesAtPoint([mm.x, mm.y], shapes, visibleLayers, 4 / (PX_PER_MM * scale));
      const existingTxt = hits.find(
        (h): h is VectorShape => h.type === "vector" && Boolean(h.textMeta) && !h.locked,
      );
      if (existingTxt) {
        selectShape(existingTxt.id, false);
        setActiveTool("select");
        openInlineTextEditor(existingTxt);
      } else {
        void createLiveTextAt(mm);
      }
      return;
    }

    if (activeTool === "measure") {
      if (!measure || measure.locked) {
        setMeasure({ startX: mm.x, startY: mm.y, endX: mm.x, endY: mm.y, locked: false });
      } else {
        setMeasure({ ...measure, endX: mm.x, endY: mm.y, locked: true });
      }
      return;
    }

    if (activeTool === "pen") {
      // Başlangıç noktasına yakınsa yolu kapat
      if (penAnchors.length >= 3) {
        const dClose = Math.hypot(mm.x - penAnchors[0].x, mm.y - penAnchors[0].y);
        if (dClose < 8 / (PX_PER_MM * scale)) {
          finishPenPath(true);
          return;
        }
      }
      setPenAnchors((prev) => [...prev, { x: mm.x, y: mm.y, outX: mm.x, outY: mm.y }]);
      setPenDraggingHandle(true);
      return;
    }

    if (activeTool === "edit_nodes") {
      if (e.target === stage || e.target.name() === "workbed-bg") {
        setActiveNode(null);
        setSecondaryNode(null);
        setSelectedNodes([]);
        setNodeCtxMenu(null);
      }
      return;
    }

    if (activeTool === "arc") {
      const clicked: Pt = [mm.x, mm.y];
      if (!arcDraft) {
        setArcDraft({ mode: arcMode, p1: clicked, cur: clicked, shift: e.evt.shiftKey });
      } else if (!arcDraft.p2) {
        if (Math.hypot(clicked[0] - arcDraft.p1[0], clicked[1] - arcDraft.p1[1]) >= 0.4) {
          setArcDraft({ ...arcDraft, p2: clicked, cur: clicked, shift: e.evt.shiftKey });
        }
      } else {
        const sol =
          arcDraft.mode === "3pt"
            ? computeArcFrom3Points(arcDraft.p1, arcDraft.p2, clicked)
            : computeArcFromCenter(arcDraft.p1, arcDraft.p2, clicked, e.evt.shiftKey, arcFixedRadiusMm);
        const pts: Pt[] = sol ? sol.points : [arcDraft.p1, arcDraft.p2];
        const vec = buildVectorShapeFromPolylines(createShapeId("arc"), activeLayerId, [
          { closed: false, points: pts },
        ]);
        if (vec) {
          addShape(vec);
          pushToast(
            "success",
            sol
              ? `Yay oluşturuldu (R=${sol.radius.toFixed(1)} mm, ${sol.sweepDeg.toFixed(0)}°).`
              : "Noktalar doğrusal olduğu için çizgi oluşturuldu.",
          );
        }
        setArcDraft(null);
      }
      return;
    }

    if (activeTool === "radius") {
      if (hoverRadius) {
        if (hoverRadius.kind === "rect_corner" && hoverRadius.cornerIdx !== undefined) {
          filletCornerOnShape(
            hoverRadius.shapeId,
            { kind: "rect_corner", cornerIdx: hoverRadius.cornerIdx },
            radiusToolMm,
          );
        } else if (
          hoverRadius.kind === "vector_vertex" &&
          hoverRadius.pathIdx !== undefined &&
          hoverRadius.ptIdx !== undefined
        ) {
          filletCornerOnShape(
            hoverRadius.shapeId,
            { kind: "vector_vertex", pathIdx: hoverRadius.pathIdx, ptIdx: hoverRadius.ptIdx },
            radiusToolMm,
          );
        }
        setHoverRadius(null);
      } else if (e.target === stage || e.target.name() === "workbed-bg") {
        selectShape(null);
      }
      return;
    }

    if (activeTool === "start_point" || activeTool === "tabs") {
      if (e.target === stage || e.target.name() === "workbed-bg") {
        selectShape(null);
      }
      return;
    }

    if (activeTool === "freehand") {
      const startPts: Pt[] = [[mm.x, mm.y]];
      freehandPtsRef.current = startPts;
      setFreehandPts(startPts);
      return;
    }

    if (activeTool === "virtual_delete" || activeTool === "knife") {
      const nextSlash = { tool: activeTool, start: [mm.x, mm.y] as Pt, cur: [mm.x, mm.y] as Pt };
      slashDraftRef.current = nextSlash;
      setSlashDraft(nextSlash);
      return;
    }

    if (activeTool === "smart_fill") {
      const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
      const allPolys = shapes
        .filter((sh) => visibleLayers.has(sh.layerId) && sh.type !== "image")
        .flatMap((sh) => shapeToWorldPolylines(sh));
      void tauriApi
        .smartFillRegion(allPolys, [mm.x, mm.y], 0.15)
        .then((poly) => {
          const vec = buildVectorShapeFromPolylines(createShapeId("fill"), activeLayerId, [poly]);
          if (vec) {
            addShape(vec);
            pushToast("success", "Akıllı dolgu: kapalı bölgeden yeni vektör oluşturuldu.");
          }
        })
        .catch((err) => pushToast("warning", errorToText(err)));
      return;
    }

    if (activeTool === "select") {
      if (e.target === stage || e.target.name() === "workbed-bg") {
        if (e.evt.altKey && tryAltDigThroughSelect(mm, e.evt.shiftKey)) {
          return;
        }
        setDraft({
          type: "marquee",
          startX: mm.x,
          startY: mm.y,
          curX: mm.x,
          curY: mm.y,
          additive: e.evt.shiftKey,
        });
      }
      return;
    }

    setDraft({
      type: activeTool,
      startX: mm.x,
      startY: mm.y,
      curX: mm.x,
      curY: mm.y,
    });
  };

  const handleMouseMove = () => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    if (cursorMarkerHRef.current) {
      cursorMarkerHRef.current.style.opacity = "1";
      cursorMarkerHRef.current.style.transform = `translate3d(${pointer.x - 1}px, 0, 0)`;
    }
    if (cursorMarkerVRef.current) {
      cursorMarkerVRef.current.style.opacity = "1";
      cursorMarkerVRef.current.style.transform = `translate3d(0, ${pointer.y - 1}px, 0)`;
    }

    if (isPanning && panStartRef.current) {
      hideCursorHud();
      setStagePos({
        x: panStartRef.current.stageX + (pointer.x - panStartRef.current.pointerX),
        y: panStartRef.current.stageY + (pointer.y - panStartRef.current.pointerY),
      });
      return;
    }

    const wantSnap =
      (activeTool !== "select" &&
        activeTool !== "virtual_delete" &&
        activeTool !== "freehand") ||
      (draft !== null && draft.type !== "marquee");
    const mm = getBoardPointerMm(wantSnap);
    if (!mm) return;
    updateCursorReadout(mm);
    if (activeTool === "pen" && penAnchors.length > 0) {
      setPenCursorMm(mm);
    }

    if (activeTool === "pen" && penDraggingHandle && penAnchors.length > 0) {
      setPenAnchors((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        next[next.length - 1] = { ...last, outX: mm.x, outY: mm.y };
        return next;
      });
    }

    if (activeTool === "measure" && measure && !measure.locked) {
      setMeasure({ ...measure, endX: mm.x, endY: mm.y });
    }

    if (activeTool === "arc" && arcDraft) {
      setArcDraft({ ...arcDraft, cur: [mm.x, mm.y] });
    }

    if (activeTool === "freehand" && freehandPtsRef.current) {
      const curPts = freehandPtsRef.current;
      const last = curPts[curPts.length - 1];
      if (Math.hypot(mm.x - last[0], mm.y - last[1]) >= 0.5) {
        const nextPts: Pt[] = [...curPts, [mm.x, mm.y]];
        freehandPtsRef.current = nextPts;
        setFreehandPts(nextPts);
      }
      return;
    }

    if (slashDraftRef.current) {
      const nextSlash = { ...slashDraftRef.current, cur: [mm.x, mm.y] as Pt };
      slashDraftRef.current = nextSlash;
      setSlashDraft(nextSlash);
      return;
    }

    if (activeTool === "edit_nodes" && selectedShapeId && !bendDrag && !bezierDragPreview) {
      const targetVec = shapes.find(
        (sh) => sh.id === selectedShapeId && sh.type === "vector" && !sh.locked,
      ) as VectorShape | undefined;
      if (targetVec) {
        const worldPolys = shapeToWorldPolylines(targetVec);
        const totalPts = worldPolys.reduce((acc, p) => acc + ensureBezierNodes(p).length, 0);
        if (totalPts <= 600) {
          const hitTolMm = 12 / (PX_PER_MM * scale);
          const nodeGuardMm = 6 / (PX_PER_MM * scale);
          let nearNode = false;
          for (const poly of worldPolys) {
            for (const a of ensureBezierNodes(poly)) {
              if (Math.hypot(mm.x - a.x, mm.y - a.y) < nodeGuardMm) {
                nearNode = true;
                break;
              }
            }
            if (nearNode) break;
          }
          if (nearNode) {
            setHoverEdgeProj(null);
          } else {
            let best: typeof hoverEdgeProj = null;
            let bestDist = hitTolMm;
            worldPolys.forEach((poly, pi) => {
              const nodes = ensureBezierNodes(poly);
              const hit = findClosestTOnBezierSubpath(nodes, poly.closed, [mm.x, mm.y]);
              if (hit.dist < bestDist) {
                bestDist = hit.dist;
                best = { pathIdx: pi, segIdx: hit.segIdx, t: hit.t, point: hit.point };
              }
            });
            setHoverEdgeProj(best);
          }
        } else if (hoverEdgeProj) {
          setHoverEdgeProj(null);
        }
      } else if (hoverEdgeProj) {
        setHoverEdgeProj(null);
      }
    } else if (hoverEdgeProj && activeTool !== "edit_nodes") {
      setHoverEdgeProj(null);
    }

    if (activeTool === "radius") {
      const hitTolMm = 14 / (PX_PER_MM * scale);
      const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
      let bestDist = hitTolMm;
      let found: typeof hoverRadius = null;

      for (const sh of shapes) {
        if (sh.locked || !visibleLayers.has(sh.layerId)) continue;
        if (sh.type === "rect") {
          const cx = sh.x + sh.width / 2;
          const cy = sh.y + sh.height / 2;
          // [tl, tr, br, bl] ekran sırası (+Y yukarı)
          const rawCorners: Array<[0 | 1 | 2 | 3, Pt]> = [
            [0, [sh.x, sh.y + sh.height]],
            [1, [sh.x + sh.width, sh.y + sh.height]],
            [2, [sh.x + sh.width, sh.y]],
            [3, [sh.x, sh.y]],
          ];
          for (const [cornerIdx, rawPt] of rawCorners) {
            const worldPt = rotatePointCCW(rawPt[0], rawPt[1], cx, cy, sh.rotation);
            const d = Math.hypot(mm.x - worldPt[0], mm.y - worldPt[1]);
            if (d < bestDist) {
              bestDist = d;
              const nextR = Math.min(radiusToolMm, Math.min(sh.width, sh.height) / 2);
              const arcPts: Pt[] = [];
              const segs = 8;
              let acx = rawPt[0];
              let acy = rawPt[1];
              let startA = 0;
              if (cornerIdx === 0) {
                acx = sh.x + nextR;
                acy = sh.y + sh.height - nextR;
                startA = Math.PI / 2;
              } else if (cornerIdx === 1) {
                acx = sh.x + sh.width - nextR;
                acy = sh.y + sh.height - nextR;
                startA = 0;
              } else if (cornerIdx === 2) {
                acx = sh.x + sh.width - nextR;
                acy = sh.y + nextR;
                startA = -Math.PI / 2;
              } else {
                acx = sh.x + nextR;
                acy = sh.y + nextR;
                startA = Math.PI;
              }
              for (let s = 0; s <= segs; s++) {
                const a = startA + (Math.PI / 2) * (s / segs);
                arcPts.push(rotatePointCCW(acx + nextR * Math.cos(a), acy + nextR * Math.sin(a), cx, cy, sh.rotation));
              }
              found = {
                shapeId: sh.id,
                kind: "rect_corner",
                cornerIdx,
                cornerPt: worldPt,
                arcPoints: arcPts,
              };
            }
          }
        } else if (sh.type === "vector") {
          const wPolys = shapeToWorldPolylines(sh);
          wPolys.forEach((poly, pi) => {
            poly.points.forEach((pt, vi) => {
              const d = Math.hypot(mm.x - pt[0], mm.y - pt[1]);
              if (d < bestDist) {
                const res = filletSingleVertex(poly.points, poly.closed, vi, radiusToolMm);
                if (res) {
                  bestDist = d;
                  found = {
                    shapeId: sh.id,
                    kind: "vector_vertex",
                    pathIdx: pi,
                    ptIdx: vi,
                    cornerPt: pt,
                    arcPoints: res.arcPoints,
                  };
                }
              }
            });
          });
        }
      }
      setHoverRadius(found);
    } else if (hoverRadius) {
      setHoverRadius(null);
    }

    if (draft) {
      hideCursorHud();
      setDraft({ ...draft, curX: mm.x, curY: mm.y });
      return;
    }

    if (materialPreviewMode) {
      hideCursorHud();
      return;
    }

    if (activeTool === "select" && !hudInteractionActiveRef.current && !spaceDown) {
      const hoveredId = hoveredShapeIdRef.current;
      if (hoveredId) {
        const hoveredShape = shapes.find((sh) => sh.id === hoveredId);
        if (hoveredShape) {
          const b =
            selectedShapeIds.length > 1 && selectedSet.has(hoveredId) && multiSelectionBounds
              ? multiSelectionBounds
              : getShapeBounds(hoveredShape);
          updateCursorHud(pointer.x, pointer.y, b.minX, b.minY, b.maxX, b.maxY);
        } else {
          hoveredShapeIdRef.current = null;
          hideCursorHud();
        }
      } else {
        hideCursorHud();
      }
    }
  };

  const handleMouseUp = () => {
    if (isPanning) {
      setIsPanning(false);
      panStartRef.current = null;
      return;
    }

    if (penDraggingHandle) {
      setPenDraggingHandle(false);
      return;
    }

    const activeFreehand = freehandPtsRef.current ?? freehandPts;
    if (activeFreehand) {
      freehandPtsRef.current = null;
      setFreehandPts(null);
      const sub = fitFreehandToBezierSubpath(activeFreehand, 0.35, 3.0);
      if (sub) {
        const vec = buildVectorShapeFromPolylines(createShapeId("free"), activeLayerId, [sub]);
        if (vec) {
          addShape(vec);
          pushToast(
            "success",
            sub.closed
              ? "Serbest çizim kapalı Bézier şekline dönüştürüldü."
              : "Serbest çizim yumuşak Bézier yoluna dönüştürüldü.",
          );
        }
      }
      return;
    }

    const sd = slashDraftRef.current ?? slashDraft;
    if (sd) {
      slashDraftRef.current = null;
      setSlashDraft(null);
      const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
      if (sd.tool === "virtual_delete") {
        if (virtualDeleteBusyRef.current) return;
        const hitTol = Math.max(0.6, 6 / (PX_PER_MM * scale));
        const pad = Math.max(2, hitTol);
        const box = {
          minX: Math.min(sd.start[0], sd.cur[0]) - pad,
          minY: Math.min(sd.start[1], sd.cur[1]) - pad,
          maxX: Math.max(sd.start[0], sd.cur[0]) + pad,
          maxY: Math.max(sd.start[1], sd.cur[1]) + pad,
        };
        const bboxCandidates = shapes.filter(
          (sh) =>
            !sh.locked &&
            sh.type !== "image" &&
            visibleLayers.has(sh.layerId) &&
            boundsIntersect(box, getShapeBounds(sh)),
        );
        const matchedCandidates: Array<{
          cand: CanvasShape;
          polys: VectorSubpath[];
          hitBox: BoundsMm;
        }> = [];
        for (const sh of bboxCandidates) {
          const polys = shapeToWorldPolylines(sh);
          if (polys.length === 0) continue;
          let hMinX = Infinity;
          let hMinY = Infinity;
          let hMaxX = -Infinity;
          let hMaxY = -Infinity;
          let anyHit = false;
          for (const sub of polys) {
            if (!strokeHitsSubpath(sub, sd.start, sd.cur, hitTol)) continue;
            const sb = subpathBounds(sub);
            if (!sb) continue;
            anyHit = true;
            if (sb.minX < hMinX) hMinX = sb.minX;
            if (sb.minY < hMinY) hMinY = sb.minY;
            if (sb.maxX > hMaxX) hMaxX = sb.maxX;
            if (sb.maxY > hMaxY) hMaxY = sb.maxY;
          }
          if (anyHit) {
            matchedCandidates.push({
              cand: sh,
              polys,
              hitBox: {
                minX: hMinX - 0.2,
                minY: hMinY - 0.2,
                maxX: hMaxX + 0.2,
                maxY: hMaxY + 0.2,
              },
            });
          }
        }
        if (matchedCandidates.length === 0) {
          pushToast(
            "info",
            "Silinecek çizgi parçası bulunamadı. Silmek istediğiniz segmentin üzerine tıklayın veya çizgi üzerinden geçirin.",
          );
          return;
        }
        let uMinX = Infinity;
        let uMinY = Infinity;
        let uMaxX = -Infinity;
        let uMaxY = -Infinity;
        for (const mc of matchedCandidates) {
          if (mc.hitBox.minX < uMinX) uMinX = mc.hitBox.minX;
          if (mc.hitBox.minY < uMinY) uMinY = mc.hitBox.minY;
          if (mc.hitBox.maxX > uMaxX) uMaxX = mc.hitBox.maxX;
          if (mc.hitBox.maxY > uMaxY) uMaxY = mc.hitBox.maxY;
        }
        const hitUnionBox: BoundsMm = {
          minX: uMinX,
          minY: uMinY,
          maxX: uMaxX,
          maxY: uMaxY,
        };
        const matchedPolysById = new Map(matchedCandidates.map((mc) => [mc.cand.id, mc.polys]));
        const neighborSubpaths = shapes
          .filter((sh) => sh.type !== "image" && visibleLayers.has(sh.layerId))
          .map((sh) => ({ sh, bounds: getShapeBounds(sh) }))
          .filter((entry) => boundsIntersect(hitUnionBox, entry.bounds))
          .map((entry) => {
            const polys = matchedPolysById.get(entry.sh.id) ?? shapeToWorldPolylines(entry.sh);
            const items = polys
              .map((sub) => ({ sub, bb: subpathBounds(sub) }))
              .filter(
                (it): it is { sub: VectorSubpath; bb: BoundsMm } =>
                  it.bb !== null && boundsIntersect(hitUnionBox, it.bb),
              );
            return { id: entry.sh.id, items };
          });

        virtualDeleteBusyRef.current = true;
        void Promise.all(
          matchedCandidates.map(async ({ cand, polys, hitBox }) => {
            const contextPolys: VectorSubpath[] = [];
            for (const nb of neighborSubpaths) {
              if (nb.id === cand.id) continue;
              for (const it of nb.items) {
                if (boundsIntersect(hitBox, it.bb)) {
                  contextPolys.push(it.sub);
                }
              }
            }
            try {
              const keptPolys = await tauriApi.virtualSegmentDelete(
                polys,
                sd.start,
                sd.cur,
                hitTol,
                contextPolys,
              );
              return { cand, keptPolys };
            } catch {
              return null;
            }
          }),
        )
          .then((results) => {
            const modifiedIds: string[] = [];
            const replacementShapes: VectorShape[] = [];
            for (const item of results) {
              if (!item) continue;
              modifiedIds.push(item.cand.id);
              if (item.keptPolys.length > 0) {
                const rebuilt = buildVectorShapeFromPolylines(
                  item.cand.id,
                  item.cand.layerId,
                  item.keptPolys,
                  { groupId: item.cand.groupId },
                );
                if (rebuilt) {
                  replacementShapes.push(
                    item.cand.type === "vector" && item.cand.manualTabs
                      ? { ...rebuilt, manualTabs: item.cand.manualTabs }
                      : rebuilt,
                  );
                }
              }
            }
            if (modifiedIds.length === 0) {
              pushToast(
                "info",
                "Silinecek çizgi parçası bulunamadı. Silmek istediğiniz segmentin üzerine tıklayın veya çizgi üzerinden geçirin.",
              );
              return;
            }
            selectShapes(modifiedIds);
            if (replacementShapes.length === 0) {
              deleteSelectedShape();
            } else {
              replaceSelectedWithShapes(replacementShapes, false);
            }
            pushToast("success", "Sanal segment silindi.");
          })
          .finally(() => {
            virtualDeleteBusyRef.current = false;
          });
        return;
      }

      const box = {
        minX: Math.min(sd.start[0], sd.cur[0]) - 2,
        minY: Math.min(sd.start[1], sd.cur[1]) - 2,
        maxX: Math.max(sd.start[0], sd.cur[0]) + 2,
        maxY: Math.max(sd.start[1], sd.cur[1]) + 2,
      };
      const targetShapes =
        selectedShapeIds.length > 0
          ? shapes.filter(
              (sh) => selectedSet.has(sh.id) && !sh.locked && sh.type !== "image" && visibleLayers.has(sh.layerId),
            )
          : shapes.filter(
              (sh) =>
                !sh.locked &&
                sh.type !== "image" &&
                visibleLayers.has(sh.layerId) &&
                boundsIntersect(box, getShapeBounds(sh)),
            );
      if (targetShapes.length === 0) {
        pushToast("info", "Çizginin kestiği düzenlenebilir şekil bulunamadı.");
        return;
      }
      const targetIds = targetShapes.map((sh) => sh.id);
      const allPolys = targetShapes.flatMap((sh) => shapeToWorldPolylines(sh));
      void tauriApi
        .knifeCutPaths(allPolys, sd.start, sd.cur, 0.1, true)
        .then((pieces) => {
          const newShapes: VectorShape[] = [];
          pieces.forEach((p, idx) => {
            const vec = buildVectorShapeFromPolylines(
              createShapeId(`cut${idx}`),
              targetShapes[0].layerId,
              [p],
            );
            if (vec) newShapes.push(vec);
          });
          if (newShapes.length > 0) {
            selectShapes(targetIds);
            replaceSelectedWithShapes(newShapes, true);
            pushToast("success", `Bıçak kesimi: ${newShapes.length} parça oluşturuldu.`);
          }
        })
        .catch((err) => pushToast("warning", errorToText(err)));
      return;
    }

    if (!draft) return;

    if (draft.type === "marquee") {
      const dx = Math.abs(draft.curX - draft.startX);
      const dy = Math.abs(draft.curY - draft.startY);
      if (dx < 0.4 && dy < 0.4) {
        if (!draft.additive) selectShape(null);
        setDraft(null);
        return;
      }
      const box = {
        minX: Math.min(draft.startX, draft.curX),
        minY: Math.min(draft.startY, draft.curY),
        maxX: Math.max(draft.startX, draft.curX),
        maxY: Math.max(draft.startY, draft.curY),
      };
      const crossing = draft.curX < draft.startX; // LightBurn: sağdan sola kesişen, soldan sağa tam kapsanan
      const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
      const matched = shapes
        .filter((sh) => {
          if (!visibleLayers.has(sh.layerId)) return false;
          const b = getShapeBounds(sh);
          return crossing ? boundsIntersect(box, b) : boundsContain(box, b);
        })
        .map((sh) => sh.id);

      if (draft.additive) {
        selectShapes(Array.from(new Set([...selectedShapeIds, ...matched])));
      } else {
        selectShapes(matched);
      }
      setDraft(null);
      return;
    }

    if (draft.type === "line") {
      const len = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
      if (len >= 0.5) {
        const line: LineShape = {
          id: createShapeId("line"),
          type: "line",
          layerId: activeLayerId,
          x1: roundMm(draft.startX),
          y1: roundMm(draft.startY),
          x2: roundMm(draft.curX),
          y2: roundMm(draft.curY),
        };
        addShape(line);
      }
    } else if (draft.type === "polygon") {
      const r = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
      if (r >= 0.8) {
        const startAng = Math.atan2(draft.curY - draft.startY, draft.curX - draft.startX);
        const poly = buildRegularPolygonShape(
          createShapeId("poly"),
          activeLayerId,
          draft.startX,
          draft.startY,
          r,
          polygonSides,
          polygonStar,
          polygonInnerRatio,
          startAng,
        );
        addShape(poly);
      }
    } else {
      const minX = Math.min(draft.startX, draft.curX);
      const minY = Math.min(draft.startY, draft.curY);
      const w = Math.abs(draft.curX - draft.startX);
      const h = Math.abs(draft.curY - draft.startY);
      if (w >= 0.5 && h >= 0.5) {
        const common = {
          layerId: activeLayerId,
          x: roundMm(minX),
          y: roundMm(minY),
          width: roundMm(w),
          height: roundMm(h),
          rotation: 0,
        };
        if (draft.type === "rect") {
          const rect: RectShape = {
            id: createShapeId("rect"),
            type: "rect",
            cornerRadius: 0,
            ...common,
          };
          addShape(rect);
        } else {
          const circle: CircleShape = { id: createShapeId("circle"), type: "circle", ...common };
          addShape(circle);
        }
      }
    }

    setDraft(null);
    setActiveTool("select");
  };

  handleMouseUpRef.current = handleMouseUp;

  // Marquee/çizim/pan/sanal silme/bıçak/serbest çizim sürüklemeleri tuval dışına taşsa da takip et ve sonlandır
  const isDraftActive = draft !== null;
  const draftType = draft?.type ?? null;
  const isSlashActive = slashDraft !== null;
  const isFreehandActive = freehandPts !== null;
  useEffect(() => {
    if (!isDraftActive && !isSlashActive && !isFreehandActive && !isPanning && !penDraggingHandle) return;

    const onWindowMouseMove = (ev: MouseEvent) => {
      const container = stageRef.current?.container();
      if (!container) return;
      if (ev.target instanceof Node && container.contains(ev.target)) return;
      const rect = container.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;

      if (isPanning && panStartRef.current) {
        setStagePos({
          x: panStartRef.current.stageX + (px - panStartRef.current.pointerX),
          y: panStartRef.current.stageY + (py - panStartRef.current.pointerY),
        });
        return;
      }

      const raw = {
        x: canvasToMmX((px - stagePos.x) / scale),
        y: canvasToMmY((py - stagePos.y) / scale, workHeightMm),
      };

      if (isSlashActive && slashDraftRef.current) {
        const nextSlash = { ...slashDraftRef.current, cur: [raw.x, raw.y] as Pt };
        slashDraftRef.current = nextSlash;
        setSlashDraft(nextSlash);
        return;
      }

      if (isFreehandActive && freehandPtsRef.current) {
        const curPts = freehandPtsRef.current;
        const last = curPts[curPts.length - 1];
        if (Math.hypot(raw.x - last[0], raw.y - last[1]) >= 0.5) {
          const nextPts: Pt[] = [...curPts, [raw.x, raw.y]];
          freehandPtsRef.current = nextPts;
          setFreehandPts(nextPts);
        }
        return;
      }

      if (draftType !== null) {
        let nextX = raw.x;
        let nextY = raw.y;
        if (draftType !== "marquee") {
          const tolMm = 8 / (PX_PER_MM * scale);
          const hit = findSnapPoint(raw, shapes, snap, tolMm);
          setSnapHit(hit);
          if (hit) {
            nextX = hit.x;
            nextY = hit.y;
          }
        } else {
          setSnapHit(null);
        }
        setDraft((prev) => (prev ? { ...prev, curX: nextX, curY: nextY } : null));
      }
    };

    const onWindowMouseUp = (ev: MouseEvent) => {
      if (lastHandledMouseUpEvtRef.current === ev) return;
      lastHandledMouseUpEvtRef.current = ev;
      handleMouseUpRef.current();
    };

    window.addEventListener("mousemove", onWindowMouseMove);
    window.addEventListener("mouseup", onWindowMouseUp);
    return () => {
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
    };
  }, [isDraftActive, draftType, isSlashActive, isFreehandActive, isPanning, penDraggingHandle, stagePos.x, stagePos.y, scale, workHeightMm, shapes, snap]);

  // Izgara çizgileri (snap.gridMm değerine bağlı, tek Canvas2D <Shape> ile 60 FPS çizim)
  const { flipX: originFlipX, flipY: originFlipY } = originFlips(machineSettings.machineOrigin);
  const gridLines = useMemo(() => {
    const minorStep = Math.max(0.5, snap.gridMm || 5);
    const majorStep = minorStep < 5 ? minorStep * 10 : minorStep * 5;
    const minorPx = minorStep * PX_PER_MM * scale;
    const minorOpacity = Math.min(1, 0.75 * theme.gridContrast);
    const majorOpacity = Math.min(1, 0.95 * theme.gridContrast);

    const els: ReactNode[] = [];
    if (theme.showGrid) {
      els.push(
        <Shape
          key="grid-canvas"
          listening={false}
          perfectDrawEnabled={false}
          shadowForStrokeEnabled={false}
          sceneFunc={(ctx) => {
            // İnce ızgara çizgileri (çok uzak zoom'da çamurlaşmayı önle)
            if (minorPx >= 3.5) {
              ctx.save();
              ctx.strokeStyle = matIsDark ? "rgba(255,255,255,0.20)" : preset.colors.gridMinor;
              ctx.globalAlpha = minorOpacity;
              ctx.lineWidth = 0.7 / scale;
              ctx.beginPath();
              const nxMax = Math.floor(workWidthMm / minorStep + 1e-6);
              for (let i = 0; i <= nxMax; i++) {
                const x = i * minorStep;
                const px = mmToCanvasX(x);
                ctx.moveTo(px, 0);
                ctx.lineTo(px, boardH);
              }
              const nyMax = Math.floor(workHeightMm / minorStep + 1e-6);
              for (let i = 0; i <= nyMax; i++) {
                const y = i * minorStep;
                const py = mmToCanvasY(y, workHeightMm);
                ctx.moveTo(0, py);
                ctx.lineTo(boardW, py);
              }
              ctx.stroke();
              ctx.restore();
            }

            // Ana ızgara çizgileri
            ctx.save();
            ctx.strokeStyle = matIsDark ? "rgba(255,255,255,0.34)" : preset.colors.gridMajor;
            ctx.globalAlpha = majorOpacity;
            ctx.lineWidth = 1.1 / scale;
            ctx.beginPath();
            const mxMax = Math.floor(workWidthMm / majorStep + 1e-6);
            for (let i = 0; i <= mxMax; i++) {
              const x = i * majorStep;
              const px = mmToCanvasX(x);
              ctx.moveTo(px, 0);
              ctx.lineTo(px, boardH);
            }
            const myMax = Math.floor(workHeightMm / majorStep + 1e-6);
            for (let i = 0; i <= myMax; i++) {
              const y = i * majorStep;
              const py = mmToCanvasY(y, workHeightMm);
              ctx.moveTo(0, py);
              ctx.lineTo(boardW, py);
            }
            ctx.stroke();
            ctx.restore();
          }}
        />,
      );
    }

    // Cetvel etiketleri (sabit üst/sol cetveller kapalıyken yedek olarak gösterilir)
    if (!showRulers) {
      let labelStep = majorStep;
      while (labelStep * PX_PER_MM * scale < 34 && labelStep < Math.max(workWidthMm, workHeightMm)) {
        labelStep *= 2;
      }

      const lxMax = Math.floor(workWidthMm / labelStep + 1e-6);
      for (let i = 0; i <= lxMax; i++) {
        const x = Math.round(i * labelStep * 100) / 100;
        const px = mmToCanvasX(x);
        const labelX = originFlipX ? Math.round((workWidthMm - x) * 100) / 100 : x;
        els.push(
          <Text
            key={`tx-${x}`}
            x={px + 2 / scale}
            y={boardH + 4 / scale}
            text={`${labelX}`}
            fontSize={10 / scale}
            fill={preset.colors.muted}
            listening={false}
          />,
        );
      }

      const lyMax = Math.floor(workHeightMm / labelStep + 1e-6);
      for (let i = 0; i <= lyMax; i++) {
        const y = Math.round(i * labelStep * 100) / 100;
        const py = mmToCanvasY(y, workHeightMm);
        const labelY = originFlipY ? Math.round((workHeightMm - y) * 100) / 100 : y;
        els.push(
          <Text
            key={`ty-${y}`}
            x={-26 / scale}
            y={py - 5 / scale}
            text={`${labelY}`}
            fontSize={10 / scale}
            fill={preset.colors.muted}
            width={22 / scale}
            align="right"
            listening={false}
          />,
        );
      }
    }

    return els;
  }, [
    workWidthMm,
    workHeightMm,
    boardW,
    boardH,
    scale,
    snap.gridMm,
    theme.showGrid,
    theme.gridContrast,
    preset,
    originFlipX,
    originFlipY,
    showRulers,
    matIsDark,
  ]);

  const registerRef = useCallback((id: string, node: Konva.Node | null) => {
    if (node) {
      shapeRefs.current.set(id, node);
    } else {
      shapeRefs.current.delete(id);
    }
  }, []);

  const tryAltDigThroughSelect = (
    mm: { x: number; y: number },
    additive: boolean,
    fallbackShapeId?: string,
  ): boolean => {
    const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
    const hitTolMm = Math.max(0.8, 12 / (PX_PER_MM * scale));
    let stack = findShapesAtPoint([mm.x, mm.y], shapes, visibleLayers, hitTolMm);
    if (fallbackShapeId && !stack.some((s) => s.id === fallbackShapeId)) {
      const fb = shapes.find((s) => s.id === fallbackShapeId && visibleLayers.has(s.layerId));
      if (fb) stack = [fb, ...stack];
    }
    const picked = pickNextDigThroughShape(stack, selectedShapeId);
    if (!picked) return false;
    selectShape(picked.shape.id, additive);
    if (picked.total > 1) {
      pushToast("info", `Alttaki nesne seçildi (${picked.index + 1}/${picked.total}).`);
    }
    return true;
  };

  const handleShapeClick = (shapeId: string, e: Konva.KonvaEventObject<MouseEvent>) => {
    setContextMenu(null);
    if (activeTool === "select") {
      e.cancelBubble = true;
      if (e.evt.altKey) {
        const mm = getBoardPointerMm(false);
        if (mm && tryAltDigThroughSelect(mm, e.evt.shiftKey, shapeId)) return;
      }
      selectShape(shapeId, e.evt.shiftKey);
    } else if (activeTool === "edit_nodes") {
      e.cancelBubble = true;
      selectShape(shapeId, false);
      convertSelectedToVector();
      setActiveNode(null);
    } else if (activeTool === "start_point") {
      e.cancelBubble = true;
      selectShape(shapeId, false);
    } else if (activeTool === "tabs") {
      e.cancelBubble = true;
      const sh = shapes.find((s) => s.id === shapeId);
      const rawPt = getBoardPointerMm(false);
      if (sh && sh.type !== "image" && !sh.locked && rawPt) {
        const polys = shapeToWorldPolylines(sh);
        let bestPt: Pt | null = null;
        let bestD = Infinity;
        for (const poly of polys) {
          const n = poly.points.length;
          const sc = poly.closed ? n : n - 1;
          for (let i = 0; i < sc; i++) {
            const a = poly.points[i];
            const b = poly.points[(i + 1) % n];
            const proj = projectPointOnSegment([rawPt.x, rawPt.y], a, b);
            const d = Math.hypot(proj.point[0] - rawPt.x, proj.point[1] - rawPt.y);
            if (d < bestD) {
              bestD = d;
              bestPt = proj.point;
            }
          }
        }
        if (bestPt) {
          toggleManualTabOnShape(shapeId, bestPt, Math.max(1.0, 4 / (PX_PER_MM * scale)));
        }
      }
    } else if (activeTool === "radius") {
      e.cancelBubble = true;
      const sh = shapes.find((s) => s.id === shapeId);
      if (sh && (sh.type === "circle" || sh.type === "line")) {
        pushToast("info", "Köşe yuvarlatma yalnızca dikdörtgen ve vektör köşelerinde kullanılabilir.");
      }
    }
  };

  // Vinil -> Lazer mod geçişinde henüz lazer dithering uygulanmamış görselleri otomatik işle
  const caps = useMemo(() => resolveModeCapabilities(machineSettings), [machineSettings]);
  const isVinylMode = caps.mode === "vinyl_plotter";
  const laserSyncBusyRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (isVinylMode) return;
    for (const sh of shapes) {
      if (sh.type !== "image" || sh.sourceKind === "gerber_raster" || !sh.filePath) continue;
      if (!sh.originalPreviewDataUrl || sh.previewDataUrl !== sh.originalPreviewDataUrl) continue;
      if (laserSyncBusyRef.current.has(sh.id)) continue;
      laserSyncBusyRef.current.add(sh.id);
      void getOrProcessLaserImage(sh)
        .then((previewDataUrl) => {
          updateShapeSilent(sh.id, { previewDataUrl });
        })
        .catch(() => {
          // Sessiz hata toleransı
        })
        .finally(() => {
          laserSyncBusyRef.current.delete(sh.id);
        });
    }
  }, [isVinylMode, shapes, updateShapeSilent]);

  const handleShapeContextMenu = (shapeId: string, e: Konva.KonvaEventObject<PointerEvent>) => {
    e.evt.preventDefault();
    e.cancelBubble = true;
    const containerRect = containerRef.current?.getBoundingClientRect();
    const relX = containerRect ? e.evt.clientX - containerRect.left : e.evt.clientX;
    const relY = containerRect ? e.evt.clientY - containerRect.top : e.evt.clientY;
    if (activeTool === "edit_nodes" && shapeId === selectedShapeId && hoverEdgeProj) {
      setContextMenu(null);
      setNodeCtxMenu({
        kind: "segment",
        x: relX,
        y: relY,
        shapeId,
        pathIdx: hoverEdgeProj.pathIdx,
        segIdx: hoverEdgeProj.segIdx,
        t: hoverEdgeProj.t,
        point: hoverEdgeProj.point,
      });
      return;
    }
    setNodeCtxMenu(null);
    if (!selectedSet.has(shapeId)) {
      selectShape(shapeId, false);
    }
    setOpenCtxGroup(null);
    setContextMenu({ x: relX, y: relY, shapeId });
  };

  const rasterActionRef = useRef<{
    onSelect: (shapeId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
    onContextMenu: (shapeId: string, e: Konva.KonvaEventObject<PointerEvent>) => void;
    onMouseEnter: (shapeId: string) => void;
    onMouseLeave: (shapeId: string) => void;
    onDragStart: (shape: ImageShape) => void;
    onDragMove: (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) => void;
    onDragEnd: (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) => void;
    onTransformStart: (shape: ImageShape) => void;
    onTransform: (shape: ImageShape, e: Konva.KonvaEventObject<Event>) => void;
    onTransformEnd: (shape: ImageShape, e: Konva.KonvaEventObject<Event>) => void;
  }>({
    onSelect: () => {},
    onContextMenu: () => {},
    onMouseEnter: () => {},
    onMouseLeave: () => {},
    onDragStart: () => {},
    onDragMove: () => {},
    onDragEnd: () => {},
    onTransformStart: () => {},
    onTransform: () => {},
    onTransformEnd: () => {},
  });

  rasterActionRef.current = {
    onSelect: (shapeId, e) => handleShapeClick(shapeId, e),
    onContextMenu: (shapeId, e) => handleShapeContextMenu(shapeId, e),
    onMouseEnter: (shapeId) => {
      if (activeTool === "select") hoveredShapeIdRef.current = shapeId;
    },
    onMouseLeave: (shapeId) => {
      if (hoveredShapeIdRef.current === shapeId) {
        hoveredShapeIdRef.current = null;
        if (!hudInteractionActiveRef.current) hideCursorHud();
      }
    },
    onDragStart: () => {
      hudInteractionActiveRef.current = true;
      setDimLinesVisible(false);
    },
    onDragMove: (shape, isSelected, e) => {
      const node = e.target;
      const dxMm = canvasToMmX(node.x()) - (shape.x + shape.width / 2);
      const dyMm = canvasToMmY(node.y(), workHeightMm) - (shape.y + shape.height / 2);
      if (selectedShapeIds.length > 1 && isSelected && multiSelectionBounds) {
        updateCursorHudFromStage(
          multiSelectionBounds.minX + dxMm,
          multiSelectionBounds.minY + dyMm,
          multiSelectionBounds.maxX + dxMm,
          multiSelectionBounds.maxY + dyMm,
          e.evt.altKey ? "Kopyala" : undefined,
        );
      } else {
        updateCursorHudFromStage(
          shape.x + dxMm,
          shape.y + dyMm,
          shape.x + dxMm + shape.width,
          shape.y + dyMm + shape.height,
        );
      }
    },
    onDragEnd: (shape, isSelected, e) => {
      hudInteractionActiveRef.current = false;
      setDimLinesVisible(true);
      hideCursorHud();
      const node = e.target;
      const cxPx = mmToCanvasX(shape.x + shape.width / 2);
      const cyPx = mmToCanvasY(shape.y + shape.height / 2, workHeightMm);
      const dxMm = canvasToMmX(node.x()) - (shape.x + shape.width / 2);
      const dyMm = canvasToMmY(node.y(), workHeightMm) - (shape.y + shape.height / 2);
      if (selectedShapeIds.length > 1 && isSelected) {
        node.position({ x: cxPx, y: cyPx });
        if (e.evt.altKey) {
          duplicateAndTranslateSelected(dxMm, dyMm);
        } else {
          translateSelected(dxMm, dyMm);
        }
      } else {
        updateShape(shape.id, {
          x: roundMm(shape.x + dxMm),
          y: roundMm(shape.y + dyMm),
        });
      }
    },
    onTransformStart: () => {
      hudInteractionActiveRef.current = true;
      setDimLinesVisible(false);
    },
    onTransform: (shape, e) => {
      const node = e.target;
      const wPx = shape.width * PX_PER_MM;
      const nextW = Math.max(2, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
      const effNatW = shape.naturalWidth * (shape.crop?.width ?? 1);
      const effNatH = shape.naturalHeight * (shape.crop?.height ?? 1);
      const aspect =
        effNatW > 0 && effNatH > 0
          ? effNatH / effNatW
          : shape.height / Math.max(0.5, shape.width);
      const nextH = Math.max(2, nextW * aspect);
      const nextCxMm = canvasToMmX(node.x());
      const nextCyMm = canvasToMmY(node.y(), workHeightMm);
      const nextRot = konvaDegToMachineDeg(node.rotation());
      const extra =
        Math.abs(nextRot - shape.rotation) > 0.05 ? `${nextRot.toFixed(1)}°` : undefined;
      updateCursorHudFromStage(
        nextCxMm - nextW / 2,
        nextCyMm - nextH / 2,
        nextCxMm + nextW / 2,
        nextCyMm + nextH / 2,
        extra,
      );
    },
    onTransformEnd: (shape, e) => {
      hudInteractionActiveRef.current = false;
      setDimLinesVisible(true);
      hideCursorHud();
      const node = e.target;
      const wPx = shape.width * PX_PER_MM;
      const nextW = Math.max(2, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
      const effNatW = shape.naturalWidth * (shape.crop?.width ?? 1);
      const effNatH = shape.naturalHeight * (shape.crop?.height ?? 1);
      const aspect =
        effNatW > 0 && effNatH > 0
          ? effNatH / effNatW
          : shape.height / Math.max(0.5, shape.width);
      const nextH = Math.max(2, nextW * aspect);
      const nextCxMm = canvasToMmX(node.x());
      const nextCyMm = canvasToMmY(node.y(), workHeightMm);
      const nextRot = konvaDegToMachineDeg(node.rotation());
      node.scaleX(1);
      node.scaleY(1);
      updateShape(shape.id, {
        x: roundMm(nextCxMm - nextW / 2),
        y: roundMm(nextCyMm - nextH / 2),
        width: roundMm(nextW),
        height: roundMm(nextH),
        rotation: roundMm(nextRot),
      });
    },
  };

  const onRasterSelect = useCallback(
    (shapeId: string, e: Konva.KonvaEventObject<MouseEvent>) =>
      rasterActionRef.current.onSelect(shapeId, e),
    [],
  );
  const onRasterContextMenu = useCallback(
    (shapeId: string, e: Konva.KonvaEventObject<PointerEvent>) =>
      rasterActionRef.current.onContextMenu(shapeId, e),
    [],
  );
  const onRasterMouseEnter = useCallback(
    (shapeId: string) => rasterActionRef.current.onMouseEnter(shapeId),
    [],
  );
  const onRasterMouseLeave = useCallback(
    (shapeId: string) => rasterActionRef.current.onMouseLeave(shapeId),
    [],
  );
  const onRasterDragStart = useCallback(
    (shape: ImageShape) => rasterActionRef.current.onDragStart(shape),
    [],
  );
  const onRasterDragMove = useCallback(
    (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) =>
      rasterActionRef.current.onDragMove(shape, isSelected, e),
    [],
  );
  const onRasterDragEnd = useCallback(
    (shape: ImageShape, isSelected: boolean, e: Konva.KonvaEventObject<DragEvent>) =>
      rasterActionRef.current.onDragEnd(shape, isSelected, e),
    [],
  );
  const onRasterTransformStart = useCallback(
    (shape: ImageShape) => rasterActionRef.current.onTransformStart(shape),
    [],
  );
  const onRasterTransform = useCallback(
    (shape: ImageShape, e: Konva.KonvaEventObject<Event>) =>
      rasterActionRef.current.onTransform(shape, e),
    [],
  );
  const onRasterTransformEnd = useCallback(
    (shape: ImageShape, e: Konva.KonvaEventObject<Event>) =>
      rasterActionRef.current.onTransformEnd(shape, e),
    [],
  );

  const handleShapeDblClick = (shapeId: string, e: Konva.KonvaEventObject<MouseEvent>) => {
    if (activeTool !== "select") return;
    const sh = shapes.find((s) => s.id === shapeId);
    if (sh && sh.type === "vector" && sh.textMeta) {
      e.cancelBubble = true;
      selectShape(shapeId, false);
      openInlineTextEditor(sh);
    }
  };

  const startPatternPan = useCallback(
    (shape: Exclude<CanvasShape, { type: "line" } | { type: "image" }>, e: Konva.KonvaEventObject<MouseEvent>) => {
      if (!shape.fillStyle || shape.fillStyle.kind !== "pattern" || shape.locked) return;
      e.cancelBubble = true;
      e.evt.preventDefault();
      const startClientX = e.evt.clientX;
      const startClientY = e.evt.clientY;
      const startOffX = shape.fillStyle.patternOffsetXMm ?? 0;
      const startOffY = shape.fillStyle.patternOffsetYMm ?? 0;
      const rotDeg = shape.rotation;
      const preDragStyle = { ...shape.fillStyle };
      let latestStyle = { ...shape.fillStyle };
      const curScale = scale;

      const onMove = (ev: MouseEvent) => {
        const dxMm = (ev.clientX - startClientX) / (PX_PER_MM * curScale);
        const dyMm = -(ev.clientY - startClientY) / (PX_PER_MM * curScale);
        const [lx, ly] = rotatePointCCW(dxMm, dyMm, 0, 0, -rotDeg);
        latestStyle = {
          ...preDragStyle,
          patternOffsetXMm: Math.round((startOffX + lx) * 100) / 100,
          patternOffsetYMm: Math.round((startOffY + ly) * 100) / 100,
        };
        updateShapeSilent(shape.id, { fillStyle: latestStyle });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (
          latestStyle.patternOffsetXMm !== preDragStyle.patternOffsetXMm ||
          latestStyle.patternOffsetYMm !== preDragStyle.patternOffsetYMm
        ) {
          updateShapeSilent(shape.id, { fillStyle: preDragStyle });
          updateShape(shape.id, { fillStyle: latestStyle });
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [scale, updateShape, updateShapeSilent],
  );

  const renderVectorShape = (
    shape: VectorShape,
    stroke: string,
    isSelected: boolean,
    strokeWidth: number,
    style: LayerVisualStyle,
  ) => {
    const cxPx = mmToCanvasX(shape.x + shape.width / 2);
    const cyPx = mmToCanvasY(shape.y + shape.height / 2, workHeightMm);
    const wPx = shape.width * PX_PER_MM;
    const hPx = shape.height * PX_PER_MM;
    const sx = shape.origWidth > 1e-6 ? shape.width / shape.origWidth : 1;
    const sy = shape.origHeight > 1e-6 ? shape.height / shape.origHeight : 1;
    const konvaRot = machineDegToKonvaDeg(shape.rotation);
    const effectiveStroke = isSelected && shape.locked ? "#F59E0B" : stroke;
    const baseOpacity = isSelected ? 1 : style.strokeOpacity;
    const effectiveOpacity =
      activeTool === "edit_nodes" && isSelected && bezierDragPreview !== null
        ? baseOpacity * 0.25
        : baseOpacity;
    const openDashedOnFill = style.isFillMode && style.showFill;
    const dimDashed = style.nonOutputDimmed && !isSelected;
    const isPatternPanTarget =
      patternPanMode &&
      isSelected &&
      activeTool === "select" &&
      !shape.locked &&
      shape.fillStyle?.kind === "pattern";

    return (
      <Shape
        key={shape.id}
        ref={(n) => registerRef(shape.id, n)}
        x={cxPx}
        y={cyPx}
        width={wPx}
        height={hPx}
        offsetX={wPx / 2}
        offsetY={hPx / 2}
        rotation={konvaRot}
        stroke={effectiveStroke}
        strokeWidth={strokeWidth}
        hitStrokeWidth={12 / scale}
        opacity={effectiveOpacity}
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        draggable={activeTool === "select" && !spaceDown && !shape.locked && !isPatternPanTarget}
        onMouseDown={(e) => {
          if (isPatternPanTarget) startPatternPan(shape, e);
        }}
        onClick={(e) => handleShapeClick(shape.id, e)}
        onDblClick={(e) => handleShapeDblClick(shape.id, e)}
        onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
        onMouseEnter={() => {
          if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
        }}
        onMouseLeave={() => {
          if (hoveredShapeIdRef.current === shape.id) {
            hoveredShapeIdRef.current = null;
            if (!hudInteractionActiveRef.current) hideCursorHud();
          }
        }}
        onDragStart={() => {
          hudInteractionActiveRef.current = true;
          setDimLinesVisible(false);
          beginLiveFillSync(shape.id);
        }}
        onDragMove={(e) => {
          const node = e.target;
          if (!e.evt.altKey && selectedShapeIds.length <= 1) {
            const curCx = canvasToMmX(node.x());
            const curCy = canvasToMmY(node.y(), workHeightMm);
            const dragB = {
              minX: curCx - shape.width / 2,
              maxX: curCx + shape.width / 2,
              minY: curCy - shape.height / 2,
              maxY: curCy + shape.height / 2,
            };
            const visibleIds = new Set(layers.filter((l) => l.visible).map((l) => l.id));
            const others = shapes
              .filter((o) => o.id !== shape.id && visibleIds.has(o.layerId))
              .map((o) => getShapeBounds(o));
            const tolMm = Math.max(0.8, 6 / (PX_PER_MM * scale));
            const res = computeSmartGuides(dragB, others, workWidthMm, workHeightMm, tolMm, showGuides ? allSnapGuides : undefined);
            if (Math.abs(res.dx) > 1e-4 || Math.abs(res.dy) > 1e-4) {
              node.position({
                x: mmToCanvasX(curCx + res.dx),
                y: mmToCanvasY(curCy + res.dy, workHeightMm),
              });
            }
            setSmartGuides(res.guides);
          } else if (smartGuides.length > 0) {
            setSmartGuides([]);
          }
          const finalCx = canvasToMmX(node.x());
          const finalCy = canvasToMmY(node.y(), workHeightMm);
          if (selectedShapeIds.length > 1 && selectedSet.has(shape.id) && multiSelectionBounds) {
            const dxMm = finalCx - (shape.x + shape.width / 2);
            const dyMm = finalCy - (shape.y + shape.height / 2);
            updateCursorHudFromStage(
              multiSelectionBounds.minX + dxMm,
              multiSelectionBounds.minY + dyMm,
              multiSelectionBounds.maxX + dxMm,
              multiSelectionBounds.maxY + dyMm,
              e.evt.altKey ? "Kopyala" : undefined,
            );
          } else {
            updateCursorHudFromStage(
              finalCx - shape.width / 2,
              finalCy - shape.height / 2,
              finalCx + shape.width / 2,
              finalCy + shape.height / 2,
            );
          }
          updateLiveFillSync(shape.id);
        }}
        onDragEnd={(e) => {
          hudInteractionActiveRef.current = false;
          setDimLinesVisible(true);
          hideCursorHud();
          setSmartGuides([]);
          endLiveFillSync(shape.id);
          const node = e.target;
          const dxMm = canvasToMmX(node.x()) - (shape.x + shape.width / 2);
          const dyMm = canvasToMmY(node.y(), workHeightMm) - (shape.y + shape.height / 2);
          if (selectedShapeIds.length > 1 && selectedSet.has(shape.id)) {
            node.position({ x: cxPx, y: cyPx });
            if (e.evt.altKey) {
              duplicateAndTranslateSelected(dxMm, dyMm);
            } else {
              translateSelected(dxMm, dyMm);
            }
          } else {
            updateShape(shape.id, {
              x: roundMm(shape.x + dxMm),
              y: roundMm(shape.y + dyMm),
            });
          }
        }}
        onTransformStart={() => {
          hudInteractionActiveRef.current = true;
          setDimLinesVisible(false);
          beginLiveFillSync(shape.id);
        }}
        onTransform={(e) => {
          const node = e.target;
          const nextW = Math.max(0.5, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
          const nextH = Math.max(0.5, (hPx * Math.abs(node.scaleY())) / PX_PER_MM);
          const nextCxMm = canvasToMmX(node.x());
          const nextCyMm = canvasToMmY(node.y(), workHeightMm);
          const nextRot = konvaDegToMachineDeg(node.rotation());
          const extra =
            Math.abs(nextRot - shape.rotation) > 0.05 ? `${nextRot.toFixed(1)}°` : undefined;
          updateCursorHudFromStage(
            nextCxMm - nextW / 2,
            nextCyMm - nextH / 2,
            nextCxMm + nextW / 2,
            nextCyMm + nextH / 2,
            extra,
          );
          updateLiveFillSync(shape.id);
        }}
        onTransformEnd={(e) => {
          hudInteractionActiveRef.current = false;
          setDimLinesVisible(true);
          hideCursorHud();
          endLiveFillSync(shape.id);
          const node = e.target;
          const nextW = Math.max(0.5, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
          const nextH = Math.max(0.5, (hPx * Math.abs(node.scaleY())) / PX_PER_MM);
          const nextCxMm = canvasToMmX(node.x());
          const nextCyMm = canvasToMmY(node.y(), workHeightMm);
          const nextRot = konvaDegToMachineDeg(node.rotation());
          node.scaleX(1);
          node.scaleY(1);
          updateShape(shape.id, {
            x: roundMm(nextCxMm - nextW / 2),
            y: roundMm(nextCyMm - nextH / 2),
            width: roundMm(nextW),
            height: roundMm(nextH),
            rotation: roundMm(nextRot),
          });
        }}
        sceneFunc={(ctx, konvaShape) => {
          const hasClosed = shape.paths.some((sub) => sub.closed && sub.points.length >= 2);
          const hasOpen = shape.paths.some((sub) => !sub.closed && sub.points.length >= 2);

          if (hasClosed) {
            if (effectiveRenderMode !== "wireframe" && hasActiveVisualFill(shape) && shape.fillStyle) {
              const fillPath = new Path2D();
              for (const sub of shape.paths) {
                if (!sub.closed || sub.points.length < 3) continue;
                const pts = sub.points;
                fillPath.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
                for (let i = 1; i < pts.length; i++) {
                  fillPath.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
                }
                fillPath.closePath();
              }
              drawShapeVisualFill(
                ctx._context as CanvasRenderingContext2D,
                fillPath,
                { x: 0, y: 0, width: wPx, height: hPx },
                shape.fillStyle,
                PX_PER_MM,
                () => stageRef.current?.batchDraw(),
              );
            }
            if (hasActiveSketchFill(shape)) {
              drawShapeSketchFill(
                ctx._context as CanvasRenderingContext2D,
                shape,
                wPx,
                hPx,
                PX_PER_MM,
                effectiveStroke,
                Math.max(0.75 / scale, strokeWidth * 0.85),
              );
            }
            ctx.save();
            ctx.beginPath();
            for (const sub of shape.paths) {
              if (!sub.closed || sub.points.length < 2) continue;
              const pts = sub.points;
              ctx.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
              for (let i = 1; i < pts.length; i++) {
                ctx.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
              }
              ctx.closePath();
            }
            if (dimDashed) {
              ctx.setLineDash([5 / scale, 4 / scale]);
            }
            ctx.strokeShape(konvaShape);
            ctx.restore();
          }

          if (hasOpen) {
            ctx.save();
            ctx.beginPath();
            for (const sub of shape.paths) {
              if (sub.closed || sub.points.length < 2) continue;
              const pts = sub.points;
              ctx.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
              for (let i = 1; i < pts.length; i++) {
                ctx.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
              }
            }
            if (openDashedOnFill || dimDashed) {
              ctx.setLineDash([5 / scale, 3.5 / scale]);
            }
            ctx.strokeShape(konvaShape);
            ctx.restore();
          }
        }}
        hitFunc={(ctx, konvaShape) => {
          if (shape.textMeta) {
            ctx.beginPath();
            ctx.rect(0, 0, wPx, hPx);
            ctx.closePath();
            ctx.fillStrokeShape(konvaShape);
            return;
          }
          if (style.showFill || hasActiveVisualFill(shape)) {
            const hasClosed = shape.paths.some((sub) => sub.closed && sub.points.length >= 2);
            const hasOpen = shape.paths.some((sub) => !sub.closed && sub.points.length >= 2);
            if (hasClosed) {
              ctx.beginPath();
              for (const sub of shape.paths) {
                if (!sub.closed || sub.points.length < 2) continue;
                const pts = sub.points;
                ctx.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
                for (let i = 1; i < pts.length; i++) {
                  ctx.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
                }
                ctx.closePath();
              }
              ctx.fillStrokeShape(konvaShape);
            }
            if (hasOpen) {
              ctx.beginPath();
              for (const sub of shape.paths) {
                if (sub.closed || sub.points.length < 2) continue;
                const pts = sub.points;
                ctx.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
                for (let i = 1; i < pts.length; i++) {
                  ctx.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
                }
              }
              ctx.strokeShape(konvaShape);
            }
            return;
          }
          ctx.beginPath();
          for (const sub of shape.paths) {
            if (sub.points.length < 2) continue;
            const pts = sub.points;
            ctx.moveTo(pts[0][0] * sx * PX_PER_MM, hPx - pts[0][1] * sy * PX_PER_MM);
            for (let i = 1; i < pts.length; i++) {
              ctx.lineTo(pts[i][0] * sx * PX_PER_MM, hPx - pts[i][1] * sy * PX_PER_MM);
            }
            if (sub.closed) ctx.closePath();
          }
          ctx.strokeShape(konvaShape);
        }}
      />
    );
  };

  const renderShape = (shape: CanvasShape) => {
    const lInfo = layerMap.get(shape.layerId);
    if (lInfo && !lInfo.visible) return null;
    const stroke = lInfo?.color ?? (preset.isLight ? "#111827" : "#E5E7EB");
    const style: LayerVisualStyle = lInfo?.style ?? {
      baseHex: stroke,
      isFillMode: false,
      showFill: false,
      fillRgba: "rgba(0,0,0,0)",
      hatchRgba: "rgba(0,0,0,0)",
      offsetRingRgba: "rgba(0,0,0,0)",
      strokeOpacity: 1,
      strokeWidthFactor: 1,
      nonOutputDimmed: false,
    };
    const isSelected = selectedSet.has(shape.id);
    if (useCutoutMask && shape.type !== "image" && !style.showFill) {
      return null;
    }
    const strokeWidth = ((isSelected ? 2.1 : 1.5) * (isSelected ? 1 : style.strokeWidthFactor)) / scale;
    const effectiveOpacity = isSelected ? 1 : style.strokeOpacity;
    const canDrag = activeTool === "select" && !spaceDown && !shape.locked;

    if (shape.type === "line") {
      const x1Px = mmToCanvasX(shape.x1);
      const y1Px = mmToCanvasY(shape.y1, workHeightMm);
      const x2Px = mmToCanvasX(shape.x2);
      const y2Px = mmToCanvasY(shape.y2, workHeightMm);
      const lineDash =
        (style.isFillMode && style.showFill) || (style.nonOutputDimmed && !isSelected)
          ? [5 / scale, 3.5 / scale]
          : undefined;
      return (
        <Line
          key={shape.id}
          ref={(n) => registerRef(shape.id, n)}
          points={[x1Px, y1Px, x2Px, y2Px]}
          stroke={isSelected ? (shape.locked ? "#F59E0B" : effectiveAccent) : stroke}
          strokeWidth={strokeWidth}
          opacity={effectiveOpacity}
          dash={lineDash}
          hitStrokeWidth={12 / scale}
          draggable={canDrag}
          onClick={(e) => handleShapeClick(shape.id, e)}
          onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
          onMouseEnter={() => {
            if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
          }}
          onMouseLeave={() => {
            if (hoveredShapeIdRef.current === shape.id) {
              hoveredShapeIdRef.current = null;
              if (!hudInteractionActiveRef.current) hideCursorHud();
            }
          }}
          onDragStart={() => {
            hudInteractionActiveRef.current = true;
            setDimLinesVisible(false);
          }}
          onDragMove={(e) => {
            const node = e.target;
            const dxMm = canvasToMmX(node.x());
            const dyMm = -node.y() / PX_PER_MM;
            if (selectedShapeIds.length > 1 && isSelected && multiSelectionBounds) {
              updateCursorHudFromStage(
                multiSelectionBounds.minX + dxMm,
                multiSelectionBounds.minY + dyMm,
                multiSelectionBounds.maxX + dxMm,
                multiSelectionBounds.maxY + dyMm,
                e.evt.altKey ? "Kopyala" : undefined,
              );
            } else {
              updateCursorHudFromStage(
                Math.min(shape.x1, shape.x2) + dxMm,
                Math.min(shape.y1, shape.y2) + dyMm,
                Math.max(shape.x1, shape.x2) + dxMm,
                Math.max(shape.y1, shape.y2) + dyMm,
              );
            }
          }}
          onDragEnd={(e) => {
            hudInteractionActiveRef.current = false;
            setDimLinesVisible(true);
            hideCursorHud();
            const node = e.target;
            const dxMm = canvasToMmX(node.x());
            const dyMm = -node.y() / PX_PER_MM;
            node.position({ x: 0, y: 0 });
            if (selectedShapeIds.length > 1 && isSelected) {
              if (e.evt.altKey) {
                duplicateAndTranslateSelected(dxMm, dyMm);
              } else {
                translateSelected(dxMm, dyMm);
              }
            } else {
              updateShape(shape.id, {
                x1: roundMm(shape.x1 + dxMm),
                y1: roundMm(shape.y1 + dyMm),
                x2: roundMm(shape.x2 + dxMm),
                y2: roundMm(shape.y2 + dyMm),
              });
            }
          }}
        />
      );
    }

    if (shape.type === "vector") {
      return renderVectorShape(shape, stroke, isSelected, strokeWidth, style);
    }

    if (shape.type === "image") {
      return (
        <RasterImageNode
          key={shape.id}
          shape={shape}
          isSelected={materialPreviewMode ? false : isSelected}
          isVinylMode={isVinylMode}
          scale={scale}
          workHeightMm={workHeightMm}
          accent={shape.locked ? "#F59E0B" : effectiveAccent}
          draggable={canDrag}
          registerRef={registerRef}
          onSelect={onRasterSelect}
          onContextMenu={onRasterContextMenu}
          onMouseEnter={onRasterMouseEnter}
          onMouseLeave={onRasterMouseLeave}
          onDragStart={onRasterDragStart}
          onDragMove={onRasterDragMove}
          onDragEnd={onRasterDragEnd}
          onTransformStart={onRasterTransformStart}
          onTransform={onRasterTransform}
          onTransformEnd={onRasterTransformEnd}
        />
      );
    }

    const cxMm = shape.x + shape.width / 2;
    const cyMm = shape.y + shape.height / 2;
    const cxPx = mmToCanvasX(cxMm);
    const cyPx = mmToCanvasY(cyMm, workHeightMm);
    const wPx = shape.width * PX_PER_MM;
    const hPx = shape.height * PX_PER_MM;
    const konvaRot = machineDegToKonvaDeg(shape.rotation);

    const handleDragStart = () => {
      hudInteractionActiveRef.current = true;
      setDimLinesVisible(false);
      beginLiveFillSync(shape.id);
    };
    const handleDragMove = (e: Konva.KonvaEventObject<DragEvent>) => {
      const node = e.target;
      if (!e.evt.altKey && selectedShapeIds.length <= 1) {
        const curCx = canvasToMmX(node.x());
        const curCy = canvasToMmY(node.y(), workHeightMm);
        const dragB = {
          minX: curCx - shape.width / 2,
          maxX: curCx + shape.width / 2,
          minY: curCy - shape.height / 2,
          maxY: curCy + shape.height / 2,
        };
        const visibleIds = new Set(layers.filter((l) => l.visible).map((l) => l.id));
        const others = shapes
          .filter((o) => o.id !== shape.id && visibleIds.has(o.layerId))
          .map((o) => getShapeBounds(o));
        const tolMm = Math.max(0.8, 6 / (PX_PER_MM * scale));
        const res = computeSmartGuides(dragB, others, workWidthMm, workHeightMm, tolMm, showGuides ? allSnapGuides : undefined);
        if (Math.abs(res.dx) > 1e-4 || Math.abs(res.dy) > 1e-4) {
          node.position({
            x: mmToCanvasX(curCx + res.dx),
            y: mmToCanvasY(curCy + res.dy, workHeightMm),
          });
        }
        setSmartGuides(res.guides);
      } else if (smartGuides.length > 0) {
        setSmartGuides([]);
      }
      const finalCx = canvasToMmX(node.x());
      const finalCy = canvasToMmY(node.y(), workHeightMm);
      if (selectedShapeIds.length > 1 && isSelected && multiSelectionBounds) {
        const dxMm = finalCx - cxMm;
        const dyMm = finalCy - cyMm;
        updateCursorHudFromStage(
          multiSelectionBounds.minX + dxMm,
          multiSelectionBounds.minY + dyMm,
          multiSelectionBounds.maxX + dxMm,
          multiSelectionBounds.maxY + dyMm,
          e.evt.altKey ? "Kopyala" : undefined,
        );
      } else {
        updateCursorHudFromStage(
          finalCx - shape.width / 2,
          finalCy - shape.height / 2,
          finalCx + shape.width / 2,
          finalCy + shape.height / 2,
        );
      }
      updateLiveFillSync(shape.id);
    };
    const handleDragEnd = (e: Konva.KonvaEventObject<DragEvent>) => {
      hudInteractionActiveRef.current = false;
      setDimLinesVisible(true);
      hideCursorHud();
      setSmartGuides([]);
      endLiveFillSync(shape.id);
      const node = e.target;
      const dxMm = canvasToMmX(node.x()) - cxMm;
      const dyMm = canvasToMmY(node.y(), workHeightMm) - cyMm;
      if (selectedShapeIds.length > 1 && isSelected) {
        node.position({ x: cxPx, y: cyPx });
        if (e.evt.altKey) {
          duplicateAndTranslateSelected(dxMm, dyMm);
        } else {
          translateSelected(dxMm, dyMm);
        }
      } else {
        updateShape(shape.id, {
          x: roundMm(shape.x + dxMm),
          y: roundMm(shape.y + dyMm),
        });
      }
    };

    const handleTransformStart = () => {
      hudInteractionActiveRef.current = true;
      setDimLinesVisible(false);
      beginLiveFillSync(shape.id);
    };
    const handleTransform = (e: Konva.KonvaEventObject<Event>) => {
      const node = e.target;
      const nextW = Math.max(0.5, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
      const nextH = Math.max(0.5, (hPx * Math.abs(node.scaleY())) / PX_PER_MM);
      const nextCxMm = canvasToMmX(node.x());
      const nextCyMm = canvasToMmY(node.y(), workHeightMm);
      const nextRot = konvaDegToMachineDeg(node.rotation());
      const extra =
        Math.abs(nextRot - shape.rotation) > 0.05 ? `${nextRot.toFixed(1)}°` : undefined;
      updateCursorHudFromStage(
        nextCxMm - nextW / 2,
        nextCyMm - nextH / 2,
        nextCxMm + nextW / 2,
        nextCyMm + nextH / 2,
        extra,
      );
      updateLiveFillSync(shape.id);
    };
    const handleTransformEnd = (e: Konva.KonvaEventObject<Event>) => {
      hudInteractionActiveRef.current = false;
      setDimLinesVisible(true);
      hideCursorHud();
      endLiveFillSync(shape.id);
      const node = e.target;
      const nextW = Math.max(0.5, (wPx * Math.abs(node.scaleX())) / PX_PER_MM);
      const nextH = Math.max(0.5, (hPx * Math.abs(node.scaleY())) / PX_PER_MM);
      const nextCxMm = canvasToMmX(node.x());
      const nextCyMm = canvasToMmY(node.y(), workHeightMm);
      const nextRot = konvaDegToMachineDeg(node.rotation());
      node.scaleX(1);
      node.scaleY(1);
      updateShape(shape.id, {
        x: roundMm(nextCxMm - nextW / 2),
        y: roundMm(nextCyMm - nextH / 2),
        width: roundMm(nextW),
        height: roundMm(nextH),
        rotation: roundMm(nextRot),
      });
    };

    const shapeStroke = isSelected && shape.locked ? "#F59E0B" : stroke;
    const shapeFill = style.showFill ? "rgba(0,0,0,0.001)" : undefined;
    const shapeDash = style.nonOutputDimmed && !isSelected ? [5 / scale, 4 / scale] : undefined;
    const useVisualFill = effectiveRenderMode !== "wireframe" && hasActiveVisualFill(shape) && Boolean(shape.fillStyle);
    const useSketchFill = hasActiveSketchFill(shape);
    const useCustomScene = useVisualFill || useSketchFill;
    const isPatternPanTarget =
      patternPanMode &&
      isSelected &&
      activeTool === "select" &&
      !shape.locked &&
      shape.fillStyle?.kind === "pattern";

    if (shape.type === "rect") {
      const [rTl, rTr, rBr, rBl] = resolveRectRadii(
        shape.width,
        shape.height,
        shape.cornerRadius,
        shape.cornerRadii,
      );
      const cornerPx: [number, number, number, number] = [
        rTl * PX_PER_MM,
        rTr * PX_PER_MM,
        rBr * PX_PER_MM,
        rBl * PX_PER_MM,
      ];
      if (useCustomScene) {
        return (
          <Shape
            key={shape.id}
            ref={(n) => registerRef(shape.id, n)}
            x={cxPx}
            y={cyPx}
            width={wPx}
            height={hPx}
            offsetX={wPx / 2}
            offsetY={hPx / 2}
            rotation={konvaRot}
            stroke={shapeStroke}
            strokeWidth={strokeWidth}
            hitStrokeWidth={12 / scale}
            opacity={effectiveOpacity}
            dash={shapeDash}
            perfectDrawEnabled={false}
            shadowForStrokeEnabled={false}
            draggable={canDrag && !isPatternPanTarget}
            onMouseDown={(e) => {
              if (isPatternPanTarget) startPatternPan(shape, e);
            }}
            onClick={(e) => handleShapeClick(shape.id, e)}
            onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
            onMouseEnter={() => {
              if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
            }}
            onMouseLeave={() => {
              if (hoveredShapeIdRef.current === shape.id) {
                hoveredShapeIdRef.current = null;
                if (!hudInteractionActiveRef.current) hideCursorHud();
              }
            }}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
            onTransformStart={handleTransformStart}
            onTransform={handleTransform}
            onTransformEnd={handleTransformEnd}
            sceneFunc={(ctx, konvaShape) => {
              const p = new Path2D();
              appendRoundedRectPath(p, 0, 0, wPx, hPx, cornerPx);
              const rawCtx = ctx._context as CanvasRenderingContext2D;
              if (useVisualFill && shape.fillStyle) {
                drawShapeVisualFill(
                  rawCtx,
                  p,
                  { x: 0, y: 0, width: wPx, height: hPx },
                  shape.fillStyle,
                  PX_PER_MM,
                  () => stageRef.current?.batchDraw(),
                );
              }
              if (useSketchFill) {
                drawShapeSketchFill(
                  rawCtx,
                  shape,
                  wPx,
                  hPx,
                  PX_PER_MM,
                  shapeStroke,
                  Math.max(0.75 / scale, strokeWidth * 0.85),
                );
              }
              rawCtx.save();
              rawCtx.strokeStyle = shapeStroke;
              rawCtx.lineWidth = strokeWidth;
              if (shapeDash) rawCtx.setLineDash(shapeDash);
              rawCtx.stroke(p);
              rawCtx.restore();
              void konvaShape;
            }}
            hitFunc={(ctx, konvaShape) => {
              ctx.beginPath();
              ctx.rect(0, 0, wPx, hPx);
              ctx.closePath();
              ctx.fillStrokeShape(konvaShape);
            }}
          />
        );
      }
      return (
        <Rect
          key={shape.id}
          ref={(n) => registerRef(shape.id, n)}
          x={cxPx}
          y={cyPx}
          width={wPx}
          height={hPx}
          offsetX={wPx / 2}
          offsetY={hPx / 2}
          rotation={konvaRot}
          cornerRadius={cornerPx}
          stroke={shapeStroke}
          strokeWidth={strokeWidth}
          hitStrokeWidth={12 / scale}
          opacity={effectiveOpacity}
          dash={shapeDash}
          fill={shapeFill}
          draggable={canDrag}
          onClick={(e) => handleShapeClick(shape.id, e)}
          onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
          onMouseEnter={() => {
            if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
          }}
          onMouseLeave={() => {
            if (hoveredShapeIdRef.current === shape.id) {
              hoveredShapeIdRef.current = null;
              if (!hudInteractionActiveRef.current) hideCursorHud();
            }
          }}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onTransformStart={handleTransformStart}
          onTransform={handleTransform}
          onTransformEnd={handleTransformEnd}
        />
      );
    }

    if (useCustomScene) {
      return (
        <Shape
          key={shape.id}
          ref={(n) => registerRef(shape.id, n)}
          x={cxPx}
          y={cyPx}
          width={wPx}
          height={hPx}
          offsetX={wPx / 2}
          offsetY={hPx / 2}
          rotation={konvaRot}
          stroke={shapeStroke}
          strokeWidth={strokeWidth}
          hitStrokeWidth={12 / scale}
          opacity={effectiveOpacity}
          dash={shapeDash}
          perfectDrawEnabled={false}
          shadowForStrokeEnabled={false}
          draggable={canDrag && !isPatternPanTarget}
          onMouseDown={(e) => {
            if (isPatternPanTarget) startPatternPan(shape, e);
          }}
          onClick={(e) => handleShapeClick(shape.id, e)}
          onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
          onMouseEnter={() => {
            if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
          }}
          onMouseLeave={() => {
            if (hoveredShapeIdRef.current === shape.id) {
              hoveredShapeIdRef.current = null;
              if (!hudInteractionActiveRef.current) hideCursorHud();
            }
          }}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onTransformStart={handleTransformStart}
          onTransform={handleTransform}
          onTransformEnd={handleTransformEnd}
          sceneFunc={(ctx, konvaShape) => {
            const p = new Path2D();
            p.ellipse(wPx / 2, hPx / 2, Math.max(0.1, wPx / 2), Math.max(0.1, hPx / 2), 0, 0, Math.PI * 2);
            const rawCtx = ctx._context as CanvasRenderingContext2D;
            if (useVisualFill && shape.fillStyle) {
              drawShapeVisualFill(
                rawCtx,
                p,
                { x: 0, y: 0, width: wPx, height: hPx },
                shape.fillStyle,
                PX_PER_MM,
                () => stageRef.current?.batchDraw(),
              );
            }
            if (useSketchFill) {
              drawShapeSketchFill(
                rawCtx,
                shape,
                wPx,
                hPx,
                PX_PER_MM,
                shapeStroke,
                Math.max(0.75 / scale, strokeWidth * 0.85),
              );
            }
            rawCtx.save();
            rawCtx.strokeStyle = shapeStroke;
            rawCtx.lineWidth = strokeWidth;
            if (shapeDash) rawCtx.setLineDash(shapeDash);
            rawCtx.stroke(p);
            rawCtx.restore();
            void konvaShape;
          }}
          hitFunc={(ctx, konvaShape) => {
            ctx.beginPath();
            ctx.ellipse(wPx / 2, hPx / 2, Math.max(0.1, wPx / 2), Math.max(0.1, hPx / 2), 0, 0, Math.PI * 2);
            ctx.closePath();
            ctx.fillStrokeShape(konvaShape);
          }}
        />
      );
    }

    return (
      <Ellipse
        key={shape.id}
        ref={(n) => registerRef(shape.id, n)}
        x={cxPx}
        y={cyPx}
        radiusX={wPx / 2}
        radiusY={hPx / 2}
        rotation={konvaRot}
        stroke={shapeStroke}
        strokeWidth={strokeWidth}
        hitStrokeWidth={12 / scale}
        opacity={effectiveOpacity}
        dash={shapeDash}
        fill={shapeFill}
        draggable={canDrag}
        onClick={(e) => handleShapeClick(shape.id, e)}
        onContextMenu={(e) => handleShapeContextMenu(shape.id, e)}
        onMouseEnter={() => {
          if (activeTool === "select") hoveredShapeIdRef.current = shape.id;
        }}
        onMouseLeave={() => {
          if (hoveredShapeIdRef.current === shape.id) {
            hoveredShapeIdRef.current = null;
            if (!hudInteractionActiveRef.current) hideCursorHud();
          }
        }}
        onDragStart={handleDragStart}
        onDragMove={handleDragMove}
        onDragEnd={handleDragEnd}
        onTransformStart={handleTransformStart}
        onTransform={handleTransform}
        onTransformEnd={handleTransformEnd}
      />
    );
  };

  const renderDraft = () => {
    if (!draft) return null;

    if (draft.type === "marquee") {
      const crossing = draft.curX < draft.startX;
      const x1 = mmToCanvasX(Math.min(draft.startX, draft.curX));
      const y1 = mmToCanvasY(Math.max(draft.startY, draft.curY), workHeightMm);
      const w = Math.abs(draft.curX - draft.startX) * PX_PER_MM;
      const h = Math.abs(draft.curY - draft.startY) * PX_PER_MM;
      return (
        <Rect
          x={x1}
          y={y1}
          width={w}
          height={h}
          stroke={crossing ? "#10B981" : effectiveAccent}
          strokeWidth={1.2 / scale}
          dash={crossing ? [5 / scale, 3 / scale] : undefined}
          fill={crossing ? "rgba(16, 185, 129, 0.10)" : "rgba(59, 130, 246, 0.12)"}
          listening={false}
        />
      );
    }

    const activeLayerInfo = layerMap.get(activeLayerId);
    const stroke = activeLayerInfo?.color ?? effectiveAccent;
    const draftFill = activeLayerInfo?.style.showFill ? activeLayerInfo.style.fillRgba : undefined;
    if (draft.type === "line") {
      return (
        <Line
          points={[
            mmToCanvasX(draft.startX),
            mmToCanvasY(draft.startY, workHeightMm),
            mmToCanvasX(draft.curX),
            mmToCanvasY(draft.curY, workHeightMm),
          ]}
          stroke={stroke}
          strokeWidth={1.6 / scale}
          dash={[6 / scale, 4 / scale]}
          listening={false}
        />
      );
    }

    if (draft.type === "polygon") {
      const r = Math.hypot(draft.curX - draft.startX, draft.curY - draft.startY);
      const startAng = Math.atan2(draft.curY - draft.startY, draft.curX - draft.startX);
      const n = polygonSides;
      const totalVerts = polygonStar ? n * 2 : n;
      const pts: number[] = [];
      for (let i = 0; i < totalVerts; i++) {
        const a = startAng + (2 * Math.PI * i) / totalVerts;
        const rr = polygonStar && i % 2 === 1 ? r * polygonInnerRatio : r;
        pts.push(
          mmToCanvasX(draft.startX + rr * Math.cos(a)),
          mmToCanvasY(draft.startY + rr * Math.sin(a), workHeightMm),
        );
      }
      return (
        <Line
          points={pts}
          closed
          stroke={stroke}
          fill={draftFill}
          strokeWidth={1.6 / scale}
          dash={[6 / scale, 4 / scale]}
          listening={false}
        />
      );
    }

    const minX = Math.min(draft.startX, draft.curX);
    const minY = Math.min(draft.startY, draft.curY);
    const w = Math.abs(draft.curX - draft.startX);
    const h = Math.abs(draft.curY - draft.startY);
    const wPx = w * PX_PER_MM;
    const hPx = h * PX_PER_MM;
    const cxPx = mmToCanvasX(minX + w / 2);
    const cyPx = mmToCanvasY(minY + h / 2, workHeightMm);

    if (draft.type === "rect") {
      return (
        <Rect
          x={cxPx - wPx / 2}
          y={cyPx - hPx / 2}
          width={wPx}
          height={hPx}
          stroke={stroke}
          fill={draftFill}
          strokeWidth={1.6 / scale}
          dash={[6 / scale, 4 / scale]}
          listening={false}
        />
      );
    }
    return (
      <Ellipse
        x={cxPx}
        y={cyPx}
        radiusX={wPx / 2}
        radiusY={hPx / 2}
        stroke={stroke}
        fill={draftFill}
        strokeWidth={1.6 / scale}
        dash={[6 / scale, 4 / scale]}
        listening={false}
      />
    );
  };

  // Pen canlı önizlemesi
  const renderPenPreview = () => {
    if (activeTool !== "pen" || penAnchors.length === 0) return null;
    const pts: number[] = [];
    const first = penAnchors[0];
    pts.push(mmToCanvasX(first.x), mmToCanvasY(first.y, workHeightMm));
    for (let i = 1; i < penAnchors.length; i++) {
      const prev = penAnchors[i - 1];
      const curr = penAnchors[i];
      if (Math.hypot(prev.outX - prev.x, prev.outY - prev.y) > 0.05) {
        const seg = flattenCubicBezier(
          [prev.x, prev.y],
          [prev.outX, prev.outY],
          [curr.x, curr.y],
          [curr.x, curr.y],
          12,
        );
        for (const [sx, sy] of seg) {
          pts.push(mmToCanvasX(sx), mmToCanvasY(sy, workHeightMm));
        }
      } else {
        pts.push(mmToCanvasX(curr.x), mmToCanvasY(curr.y, workHeightMm));
      }
    }
    const last = penAnchors[penAnchors.length - 1];
    return (
      <Group listening={false}>
        <Line points={pts} stroke={effectiveAccent} strokeWidth={1.6 / scale} />
        <Line
          points={[
            mmToCanvasX(last.x),
            mmToCanvasY(last.y, workHeightMm),
            mmToCanvasX(penCursorMm.x),
            mmToCanvasY(penCursorMm.y, workHeightMm),
          ]}
          stroke={effectiveAccent}
          strokeWidth={1.1 / scale}
          dash={[4 / scale, 4 / scale]}
        />
        {penAnchors.map((a, idx) => (
          <Group key={idx}>
            {Math.hypot(a.outX - a.x, a.outY - a.y) > 0.05 && (
              <Line
                points={[
                  mmToCanvasX(a.x),
                  mmToCanvasY(a.y, workHeightMm),
                  mmToCanvasX(a.outX),
                  mmToCanvasY(a.outY, workHeightMm),
                ]}
                stroke="#F59E0B"
                strokeWidth={1 / scale}
              />
            )}
            <Ellipse
              x={mmToCanvasX(a.x)}
              y={mmToCanvasY(a.y, workHeightMm)}
              radiusX={3.2 / scale}
              radiusY={3.2 / scale}
              fill={idx === 0 ? "#10B981" : effectiveAccent}
            />
          </Group>
        ))}
      </Group>
    );
  };

  // Ölçüm / Cetvel çizgisi
  const renderMeasure = () => {
    if (!measure) return null;
    const dx = measure.endX - measure.startX;
    const dy = measure.endY - measure.startY;
    const dist = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const x1 = mmToCanvasX(measure.startX);
    const y1 = mmToCanvasY(measure.startY, workHeightMm);
    const x2 = mmToCanvasX(measure.endX);
    const y2 = mmToCanvasY(measure.endY, workHeightMm);
    const label = `${dist.toFixed(2)} mm  (ΔX ${dx.toFixed(1)}, ΔY ${dy.toFixed(1)}, ${angle.toFixed(1)}°)`;
    return (
      <Group listening={false}>
        <Line
          points={[x1, y1, x2, y2]}
          stroke="#F59E0B"
          strokeWidth={1.6 / scale}
          dash={[6 / scale, 3 / scale]}
        />
        <Ellipse x={x1} y={y1} radiusX={3.5 / scale} radiusY={3.5 / scale} fill="#F59E0B" />
        <Ellipse x={x2} y={y2} radiusX={3.5 / scale} radiusY={3.5 / scale} fill="#F59E0B" />
        <Text
          x={(x1 + x2) / 2 + 6 / scale}
          y={(y1 + y2) / 2 - 14 / scale}
          text={label}
          fontSize={11 / scale}
          fill="#F59E0B"
        />
      </Group>
    );
  };

  const renderEditNodes = () => {
    if (activeTool !== "edit_nodes" || !selectedShapeId) return null;
    const vec = shapes.find((sh) => sh.id === selectedShapeId && sh.type === "vector") as VectorShape | undefined;
    if (!vec) return null;
    const worldPolys = shapeToWorldPolylines(vec);
    const totalPts = worldPolys.reduce((acc, p) => acc + ensureBezierNodes(p).length, 0);
    if (totalPts > 600) {
      return (
        <Text
          x={mmToCanvasX(vec.x)}
          y={mmToCanvasY(vec.y + vec.height + 3, workHeightMm)}
          text={`Düğüm sayısı çok yüksek (${totalPts}); düzenleme için vektörü parçalayın.`}
          fontSize={10 / scale}
          fill="#F59E0B"
          listening={false}
        />
      );
    }

    return (
      <Group>
        {/* Kenar ortası büküm tutamaçları (düz kenarı doğrudan kübik Bézier eğrisine bükmek için sürükleyin) */}
        {worldPolys.map((poly, pi) => {
          const bNodes = ensureBezierNodes(poly);
          const n = bNodes.length;
          const segCount = poly.closed ? n : n - 1;
          if (segCount > 64 || vec.locked) return null;
          return Array.from({ length: segCount }).map((_, si) => {
            const a = bNodes[si];
            const b = bNodes[(si + 1) % n];
            const hasOut = Boolean(a.outHandle && (Math.abs(a.outHandle[0]) > 1e-4 || Math.abs(a.outHandle[1]) > 1e-4));
            const hasIn = Boolean(b.inHandle && (Math.abs(b.inHandle[0]) > 1e-4 || Math.abs(b.inHandle[1]) > 1e-4));
            if (hasOut || hasIn) return null;
            const segLen = Math.hypot(b.x - a.x, b.y - a.y);
            if (segLen * PX_PER_MM * scale < 28) return null;
            const mid: Pt = [(a.x + b.x) / 2, (a.y + b.y) / 2];
            return (
              <Rect
                key={`bend-${pi}-${si}`}
                x={mmToCanvasX(mid[0]) - 2.6 / scale}
                y={mmToCanvasY(mid[1], workHeightMm) - 2.6 / scale}
                width={5.2 / scale}
                height={5.2 / scale}
                rotation={45}
                fill="rgba(6,182,212,0.35)"
                stroke="#06B6D4"
                strokeWidth={1 / scale}
                draggable
                onMouseDown={(e) => {
                  e.cancelBubble = true;
                }}
                onDragMove={(e) => {
                  const nx = canvasToMmX(e.target.x());
                  const ny = canvasToMmY(e.target.y(), workHeightMm);
                  const dxPull = (nx - mid[0]) * (4 / 3);
                  const dyPull = (ny - mid[1]) * (4 / 3);
                  const nextNodes = bNodes.map((nd, idx) => {
                    if (idx === si) {
                      return { ...nd, outHandle: [dxPull + (b.x - a.x) / 3, dyPull + (b.y - a.y) / 3] as Pt };
                    }
                    if (idx === (si + 1) % n) {
                      return { ...nd, inHandle: [dxPull + (a.x - b.x) / 3, dyPull + (a.y - b.y) / 3] as Pt };
                    }
                    return nd;
                  });
                  bezierDragPreviewRef.current = { pathIdx: pi, nodes: nextNodes, closed: poly.closed };
                  setBezierDragPreview({ pathIdx: pi, nodes: nextNodes, closed: poly.closed });
                }}
                onDragEnd={(e) => {
                  const nx = canvasToMmX(e.target.x());
                  const ny = canvasToMmY(e.target.y(), workHeightMm);
                  setBezierDragPreview(null);
                  bezierDragPreviewRef.current = null;
                  const dxPull = (nx - mid[0]) * (4 / 3);
                  const dyPull = (ny - mid[1]) * (4 / 3);
                  const nextNodes = bNodes.map((nd, idx) => {
                    if (idx === si) {
                      return { ...nd, outHandle: [dxPull + (b.x - a.x) / 3, dyPull + (b.y - a.y) / 3] as Pt };
                    }
                    if (idx === (si + 1) % n) {
                      return { ...nd, inHandle: [dxPull + (a.x - b.x) / 3, dyPull + (a.y - b.y) / 3] as Pt };
                    }
                    return nd;
                  });
                  const nextSub = rebuildSubpathFromBezier(nextNodes, poly.closed, poly.customStart);
                  const nextPolys = worldPolys.map((wp, wpi) => (wpi === pi ? nextSub : wp));
                  updateVectorPaths(vec.id, nextPolys);
                  pushToast("info", "Kenar pürüzsüz Bézier eğrisine büküldü.");
                }}
              />
            );
          });
        })}

        {/* Büküm canlı yay önizlemesi */}
        {bendDrag && bendDrag.previewPts.length >= 2 && (
          <Group listening={false}>
            <Line
              points={bendDrag.previewPts.flatMap(([px, py]) => [
                mmToCanvasX(px),
                mmToCanvasY(py, workHeightMm),
              ])}
              stroke="#06B6D4"
              strokeWidth={2 / scale}
              dash={[5 / scale, 3 / scale]}
            />
            <Text
              x={mmToCanvasX(bendDrag.throughPt[0]) + 8 / scale}
              y={mmToCanvasY(bendDrag.throughPt[1], workHeightMm) - 14 / scale}
              text={`R=${bendDrag.radius.toFixed(1)}mm`}
              fontSize={10 / scale}
              fill="#06B6D4"
            />
          </Group>
        )}

        {/* İmleç kenar izdüşüm önizlemesi (Çift tık / I ile tam bu noktaya düğüm ekle) */}
        {hoverEdgeProj && !bendDrag && !dragJoinTarget && (
          <Group listening={false}>
            <Ellipse
              x={mmToCanvasX(hoverEdgeProj.point[0])}
              y={mmToCanvasY(hoverEdgeProj.point[1], workHeightMm)}
              radiusX={4.8 / scale}
              radiusY={4.8 / scale}
              stroke="#06B6D4"
              strokeWidth={1.6 / scale}
              fill="rgba(6,182,212,0.25)"
            />
            <Text
              x={mmToCanvasX(hoverEdgeProj.point[0]) + 7 / scale}
              y={mmToCanvasY(hoverEdgeProj.point[1], workHeightMm) - 13 / scale}
              text="+ Çift tık / I"
              fontSize={9 / scale}
              fill="#06B6D4"
            />
          </Group>
        )}

        {/* Sürükleyip bırakınca birleştirme hedef halkası */}
        {dragJoinTarget && (
          <Group listening={false}>
            <Ellipse
              x={mmToCanvasX(dragJoinTarget.point[0])}
              y={mmToCanvasY(dragJoinTarget.point[1], workHeightMm)}
              radiusX={8 / scale}
              radiusY={8 / scale}
              stroke="#10B981"
              strokeWidth={2 / scale}
              fill="rgba(16,185,129,0.2)"
            />
            <Text
              x={mmToCanvasX(dragJoinTarget.point[0]) + 10 / scale}
              y={mmToCanvasY(dragJoinTarget.point[1], workHeightMm) - 14 / scale}
              text="Bırak: Birleştir"
              fontSize={9.5 / scale}
              fill="#10B981"
            />
          </Group>
        )}

        {/* Canlı Bézier kontrol kolu sürükleme önizlemesi (60 FPS) */}
        {bezierDragPreview && (() => {
          const previewPts = flattenBezierNodes(
            bezierDragPreview.nodes,
            bezierDragPreview.closed,
            0.04,
          );
          if (previewPts.length < 2) return null;
          return (
            <Line
              points={previewPts.flatMap(([px, py]) => [
                mmToCanvasX(px),
                mmToCanvasY(py, workHeightMm),
              ])}
              closed={bezierDragPreview.closed}
              stroke="#06B6D4"
              strokeWidth={2.2 / scale}
              listening={false}
            />
          );
        })()}

        {/* Seçili / aktif düğümler ve komşu eğri uçları için CorelDRAW tarzı Bézier Kontrol Kolları */}
        {!vec.locked &&
          worldPolys.map((poly, pi) => {
            const nodes =
              bezierDragPreview?.pathIdx === pi
                ? bezierDragPreview.nodes
                : ensureBezierNodes(poly);
            const n = nodes.length;
            const isNodeSel = (i: number) =>
              (activeNode?.pathIdx === pi && activeNode?.ptIdx === i) ||
              (secondaryNode?.pathIdx === pi && secondaryNode?.ptIdx === i) ||
              selectedNodes.some((sn) => sn.pathIdx === pi && sn.ptIdx === i);

            return nodes.map((anchor, idx) => {
              const sel = isNodeSel(idx);
              const prevNeighborSel = isNodeSel(idx === 0 ? (poly.closed ? n - 1 : -1) : idx - 1);
              const nextNeighborSel = isNodeSel(
                idx === n - 1 ? (poly.closed ? 0 : -1) : idx + 1,
              );
              const showIn = sel || nextNeighborSel;
              const showOut = sel || prevNeighborSel;
              if (!showIn && !showOut) return null;
              const ax = mmToCanvasX(anchor.x);
              const ay = mmToCanvasY(anchor.y, workHeightMm);
              const sides: Array<{
                side: "in" | "out";
                rel: [number, number] | null | undefined;
                isOwn: boolean;
              }> = [];
              if (showIn) sides.push({ side: "in", rel: anchor.inHandle, isOwn: sel });
              if (showOut) sides.push({ side: "out", rel: anchor.outHandle, isOwn: sel });
              return sides.map(({ side, rel, isOwn }) => {
                if (!rel || (Math.abs(rel[0]) < 1e-4 && Math.abs(rel[1]) < 1e-4)) return null;
                const hx = mmToCanvasX(anchor.x + rel[0]);
                const hy = mmToCanvasY(anchor.y + rel[1], workHeightMm);
                const hColor = isOwn ? "#06B6D4" : "#38BDF8";
                return (
                  <Group key={`bh-${pi}-${idx}-${side}`}>
                    <Line
                      points={[ax, ay, hx, hy]}
                      stroke={hColor}
                      strokeWidth={1.25 / scale}
                      dash={[3 / scale, 2 / scale]}
                      listening={false}
                    />
                    <Ellipse
                      x={hx}
                      y={hy}
                      radiusX={4.2 / scale}
                      radiusY={4.2 / scale}
                      fill={hColor}
                      stroke="#FFFFFF"
                      strokeWidth={1 / scale}
                      draggable
                      onMouseEnter={(e) => {
                        const st = e.target.getStage();
                        if (st) st.container().style.cursor = "grab";
                      }}
                      onMouseLeave={(e) => {
                        const st = e.target.getStage();
                        if (st) st.container().style.cursor = "";
                      }}
                      onMouseDown={(e) => {
                        e.cancelBubble = true;
                        const base = ensureBezierNodes(poly);
                        bezierDragPreviewRef.current = {
                          pathIdx: pi,
                          nodes: base,
                          closed: poly.closed,
                        };
                        setBezierDragPreview({
                          pathIdx: pi,
                          nodes: base,
                          closed: poly.closed,
                        });
                      }}
                      onDragMove={(e) => {
                        const nx = canvasToMmX(e.target.x());
                        const ny = canvasToMmY(e.target.y(), workHeightMm);
                        const baseNodes =
                          bezierDragPreviewRef.current?.pathIdx === pi
                            ? bezierDragPreviewRef.current.nodes
                            : ensureBezierNodes(poly);
                        const updated = moveNodeHandle(
                          baseNodes,
                          idx,
                          side,
                          [nx - anchor.x, ny - anchor.y],
                          e.evt.altKey,
                        );
                        bezierDragPreviewRef.current = {
                          pathIdx: pi,
                          nodes: updated,
                          closed: poly.closed,
                        };
                        setBezierDragPreview({
                          pathIdx: pi,
                          nodes: updated,
                          closed: poly.closed,
                        });
                      }}
                      onDragEnd={() => {
                        const final = bezierDragPreviewRef.current;
                        bezierDragPreviewRef.current = null;
                        setBezierDragPreview(null);
                        if (!final || final.pathIdx !== pi) return;
                        const nextSub = rebuildSubpathFromBezier(
                          final.nodes,
                          poly.closed,
                          poly.customStart,
                        );
                        const nextPolys = worldPolys.map((wp, wpi) =>
                          wpi === pi ? nextSub : wp,
                        );
                        updateVectorPaths(vec.id, nextPolys);
                      }}
                    />
                  </Group>
                );
              });
            });
          })}

        {worldPolys.map((poly, pi) => {
          const anchors =
            bezierDragPreview?.pathIdx === pi
              ? bezierDragPreview.nodes
              : ensureBezierNodes(poly);
          return anchors.map((anchor, idx) => {
            const pt: Pt = [anchor.x, anchor.y];
            const isActive = activeNode?.pathIdx === pi && activeNode?.ptIdx === idx;
            const isMulti = selectedNodes.some((sn) => sn.pathIdx === pi && sn.ptIdx === idx);
            const isSecondary =
              (secondaryNode?.pathIdx === pi && secondaryNode?.ptIdx === idx) ||
              (isMulti && !isActive);
            const isEndpoint = !poly.closed && (idx === 0 || idx === anchors.length - 1);
            const endSide: "start" | "end" = idx === 0 ? "start" : "end";
            const fill = isActive
              ? "#F59E0B"
              : isSecondary
                ? "#A855F7"
                : idx === 0
                  ? "#10B981"
                  : effectiveAccent;
            const isSmoothNode = anchor.mode === "smooth" || anchor.mode === "symmetric";
            const nodeR = (isActive || isSecondary ? 5.2 : 3.7) / scale;
            const commonProps = {
              x: mmToCanvasX(pt[0]),
              y: mmToCanvasY(pt[1], workHeightMm),
              fill,
              stroke: "#FFFFFF",
              strokeWidth: (anchor.mode === "symmetric" ? 1.5 : 0.9) / scale,
              draggable: !vec.locked,
              onContextMenu: (e: Konva.KonvaEventObject<PointerEvent>) => {
                e.evt.preventDefault();
                e.cancelBubble = true;
                setContextMenu(null);
                setActiveNode({ pathIdx: pi, ptIdx: idx });
                setSelectedNodes((prev) =>
                  prev.some((sn) => sn.pathIdx === pi && sn.ptIdx === idx)
                    ? prev
                    : [{ pathIdx: pi, ptIdx: idx }],
                );
                const [mx, my] = canvasToMachineMm(
                  anchor.x,
                  anchor.y,
                  workWidthMm,
                  workHeightMm,
                  machineSettings.machineOrigin,
                );
                setNodeCoordXDraft(mx.toFixed(2));
                setNodeCoordYDraft(my.toFixed(2));
                const containerRect = containerRef.current?.getBoundingClientRect();
                const relX = containerRect ? e.evt.clientX - containerRect.left : e.evt.clientX;
                const relY = containerRect ? e.evt.clientY - containerRect.top : e.evt.clientY;
                setNodeCtxMenu({
                  kind: "node",
                  x: relX,
                  y: relY,
                  shapeId: vec.id,
                  pathIdx: pi,
                  ptIdx: idx,
                });
              },
              onMouseDown: (e: Konva.KonvaEventObject<MouseEvent>) => {
                e.cancelBubble = true;
                setNodeCtxMenu(null);
                if (e.evt.shiftKey) {
                  setSelectedNodes((prev) => {
                    const exists = prev.some((sn) => sn.pathIdx === pi && sn.ptIdx === idx);
                    if (exists) return prev.filter((sn) => !(sn.pathIdx === pi && sn.ptIdx === idx));
                    return [...prev, { pathIdx: pi, ptIdx: idx }];
                  });
                  if (activeNode) setSecondaryNode({ pathIdx: pi, ptIdx: idx });
                  else setActiveNode({ pathIdx: pi, ptIdx: idx });
                } else {
                  setActiveNode({ pathIdx: pi, ptIdx: idx });
                  setSecondaryNode(null);
                  setSelectedNodes([{ pathIdx: pi, ptIdx: idx }]);
                }
              },
              onDragStart: () => {
                const isInMulti =
                  selectedNodes.length > 1 &&
                  selectedNodes.some((sn) => sn.pathIdx === pi && sn.ptIdx === idx);
                if (isInMulti) {
                  const origByPath = new Map<number, BezierAnchor[]>();
                  worldPolys.forEach((wp, wpi) => {
                    if (selectedNodes.some((sn) => sn.pathIdx === wpi)) {
                      origByPath.set(wpi, ensureBezierNodes(wp));
                    }
                  });
                  multiNodeDragRef.current = {
                    startX: anchor.x,
                    startY: anchor.y,
                    origByPath,
                  };
                  singleNodeDragBaseRef.current = null;
                } else {
                  multiNodeDragRef.current = null;
                  singleNodeDragBaseRef.current = ensureBezierNodes(poly);
                }
              },
              onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => {
                const nx = canvasToMmX(e.target.x());
                const ny = canvasToMmY(e.target.y(), workHeightMm);
                const multiDrag = multiNodeDragRef.current;
                if (multiDrag) {
                  const base = multiDrag.origByPath.get(pi);
                  if (base) {
                    const dx = nx - multiDrag.startX;
                    const dy = ny - multiDrag.startY;
                    const shifted = base.map((a, aidx) =>
                      selectedNodes.some((sn) => sn.pathIdx === pi && sn.ptIdx === aidx)
                        ? { ...a, x: a.x + dx, y: a.y + dy }
                        : a,
                    );
                    bezierDragPreviewRef.current = {
                      pathIdx: pi,
                      nodes: shifted,
                      closed: poly.closed,
                    };
                    setBezierDragPreview({
                      pathIdx: pi,
                      nodes: shifted,
                      closed: poly.closed,
                    });
                  }
                  return;
                }

                let livePt: Pt = [nx, ny];
                if (isEndpoint) {
                  const snapTolMm = Math.max(joinToleranceMm, 10 / (PX_PER_MM * scale));
                  let best: typeof dragJoinTarget = null;
                  let bestDist = snapTolMm;

                  worldPolys.forEach((wp, wpi) => {
                    if (wp.closed || wp.points.length < 2) return;
                    const candidates: Array<["start" | "end", Pt]> = [
                      ["start", wp.points[0]],
                      ["end", wp.points[wp.points.length - 1]],
                    ];
                    for (const [side, cpt] of candidates) {
                      if (wpi === pi && side === endSide) continue;
                      const d = Math.hypot(nx - cpt[0], ny - cpt[1]);
                      if (d < bestDist) {
                        bestDist = d;
                        best = {
                          kind: "same",
                          shapeId: vec.id,
                          pathIdx: wpi,
                          endSide: side,
                          point: cpt,
                        };
                      }
                    }
                  });

                  if (!best) {
                    const visibleLayers = new Set(layers.filter((l) => l.visible).map((l) => l.id));
                    for (const other of shapes) {
                      if (
                        other.id === vec.id ||
                        other.locked ||
                        other.type === "image" ||
                        !visibleLayers.has(other.layerId)
                      ) {
                        continue;
                      }
                      const oPolys = shapeToWorldPolylines(other);
                      oPolys.forEach((op, opi) => {
                        if (op.closed || op.points.length < 2) return;
                        const cands: Array<["start" | "end", Pt]> = [
                          ["start", op.points[0]],
                          ["end", op.points[op.points.length - 1]],
                        ];
                        for (const [side, cpt] of cands) {
                          const d = Math.hypot(nx - cpt[0], ny - cpt[1]);
                          if (d < bestDist) {
                            bestDist = d;
                            best = {
                              kind: "other",
                              shapeId: other.id,
                              pathIdx: opi,
                              endSide: side,
                              point: cpt,
                            };
                          }
                        }
                      });
                    }
                  }

                  dragJoinRef.current = best;
                  setDragJoinTarget(best);
                  if (best) livePt = (best as NonNullable<typeof dragJoinTarget>).point;
                }

                const base = singleNodeDragBaseRef.current ?? ensureBezierNodes(poly);
                const updated = base.map((a, aidx) =>
                  aidx === idx ? { ...a, x: livePt[0], y: livePt[1] } : a,
                );
                bezierDragPreviewRef.current = {
                  pathIdx: pi,
                  nodes: updated,
                  closed: poly.closed,
                };
                setBezierDragPreview({
                  pathIdx: pi,
                  nodes: updated,
                  closed: poly.closed,
                });
              },
              onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => {
                const target = dragJoinRef.current;
                dragJoinRef.current = null;
                setDragJoinTarget(null);
                bezierDragPreviewRef.current = null;
                setBezierDragPreview(null);
                singleNodeDragBaseRef.current = null;

                const multiDrag = multiNodeDragRef.current;
                multiNodeDragRef.current = null;
                if (multiDrag) {
                  const nx = canvasToMmX(e.target.x());
                  const ny = canvasToMmY(e.target.y(), workHeightMm);
                  const dx = nx - multiDrag.startX;
                  const dy = ny - multiDrag.startY;
                  const nextPolys = worldPolys.map((wp, wpi) => {
                    const base = multiDrag.origByPath.get(wpi);
                    if (!base) return wp;
                    const shifted = base.map((a, aidx) =>
                      selectedNodes.some((sn) => sn.pathIdx === wpi && sn.ptIdx === aidx)
                        ? { ...a, x: a.x + dx, y: a.y + dy }
                        : a,
                    );
                    return rebuildSubpathFromBezier(shifted, wp.closed, wp.customStart);
                  });
                  updateVectorPaths(vec.id, nextPolys);
                  return;
                }

                if (isEndpoint && target) {
                  if (target.kind === "same") {
                    const snapTolMm = Math.max(joinToleranceMm, 10 / (PX_PER_MM * scale)) * 1.5;
                    const res = mergeOpenPathsAtEndpoints(
                      worldPolys,
                      pi,
                      endSide,
                      target.point,
                      snapTolMm,
                    );
                    if (res.merged) {
                      updateVectorPaths(vec.id, res.paths);
                      setActiveNode(null);
                      setSecondaryNode(null);
                      setSelectedNodes([]);
                      pushToast(
                        "success",
                        res.closed
                          ? "Uçlar birleştirildi ve yol kapatıldı."
                          : "İki açık uç birleştirildi.",
                      );
                      return;
                    }
                  } else {
                    mergeVectorWithOtherOpenShape(
                      vec.id,
                      pi,
                      endSide,
                      target.shapeId,
                      target.pathIdx,
                      target.endSide,
                    );
                    setActiveNode(null);
                    setSecondaryNode(null);
                    setSelectedNodes([]);
                    return;
                  }
                }

                const nx = canvasToMmX(e.target.x());
                const ny = canvasToMmY(e.target.y(), workHeightMm);
                const tolMm = 8 / (PX_PER_MM * scale);
                const hit = findSnapPoint({ x: nx, y: ny }, shapes, snap, tolMm, new Set([vec.id]));
                const finalPt: Pt = hit ? [hit.x, hit.y] : [nx, ny];
                const nextNodes = ensureBezierNodes(poly).map((a, aidx) =>
                  aidx === idx ? { ...a, x: finalPt[0], y: finalPt[1] } : a,
                );
                const nextSub = rebuildSubpathFromBezier(nextNodes, poly.closed, poly.customStart);
                const nextPolys = worldPolys.map((wp, wpi) => (wpi === pi ? nextSub : wp));
                updateVectorPaths(vec.id, nextPolys);
              },
            };

            return isSmoothNode ? (
              <Ellipse
                key={`${pi}-${idx}`}
                {...commonProps}
                radiusX={nodeR}
                radiusY={nodeR}
              />
            ) : (
              <Rect
                key={`${pi}-${idx}`}
                {...commonProps}
                width={nodeR * 1.85}
                height={nodeR * 1.85}
                offsetX={nodeR * 0.925}
                offsetY={nodeR * 0.925}
              />
            );
          });
        })}
      </Group>
    );
  };

  const selectedShape = shapes.find((s) => s.id === selectedShapeId) ?? null;
  const [originMmX, originMmY] = machineOriginCornerCanvas(
    workWidthMm,
    workHeightMm,
    machineSettings.machineOrigin,
  );
  const originPxX = mmToCanvasX(originMmX);
  const originPxY = mmToCanvasY(originMmY, workHeightMm);
  const xDir = originFlipX ? -1 : 1;
  const yDir = originFlipY ? 1 : -1;

  const [uoCanvasMmX, uoCanvasMmY] = machineToCanvasMm(
    machineSettings.userOriginMm[0],
    machineSettings.userOriginMm[1],
    workWidthMm,
    workHeightMm,
    machineSettings.machineOrigin,
  );
  const uoPxX = mmToCanvasX(uoCanvasMmX);
  const uoPxY = mmToCanvasY(uoCanvasMmY, workHeightMm);

  const outputLayerIds = useMemo(
    () => new Set(layers.filter((l) => l.output).map((l) => l.id)),
    [layers],
  );
  const activeJobAnchorPx = useMemo(() => {
    if (machineSettings.startFrom === "absolute") return null;
    const outputShapes = shapes.filter((sh) => outputLayerIds.has(sh.layerId));
    const b = getSelectionBounds(outputShapes);
    if (!b) return null;
    const [ax, ay] = computeAnchorOnBounds(b, machineSettings.jobOrigin);
    return { x: mmToCanvasX(ax), y: mmToCanvasY(ay, workHeightMm) };
  }, [
    machineSettings.startFrom,
    machineSettings.jobOrigin,
    shapes,
    outputLayerIds,
    workHeightMm,
  ]);
  const cursorClass = isPanning
    ? "cursor-grabbing"
    : spaceDown
      ? "cursor-grab"
      : activeTool === "text"
        ? "cursor-text"
        : activeTool !== "select"
          ? "cursor-crosshair"
          : "cursor-default";

  return (
    <main className="flex-1 min-w-0 relative bg-bg overflow-hidden flex flex-col">
      <div
        className={`flex-1 min-h-0 relative ${
          showRulers ? "grid" : "flex flex-col"
        }`}
        style={
          showRulers
            ? {
                gridTemplateColumns: `${RULER_SIZE_PX}px minmax(0, 1fr)`,
                gridTemplateRows: `${RULER_SIZE_PX}px minmax(0, 1fr)`,
              }
            : undefined
        }
      >
        {showRulers && (
          <>
            <RulerCorner
              showGuides={showGuides}
              guidesLocked={guidesLocked}
              guidesCount={guides.length}
              crosshairRulersCount={crosshairRulers.length}
              onHideRulers={() => setShowRulers(false)}
              onToggleShowGuides={() => setShowGuides(!showGuides)}
              onToggleLockGuides={() => setGuidesLocked(!guidesLocked)}
              onAddCenterGuide={(axis) => {
                if (!showGuides) setShowGuides(true);
                addGuide(axis, axis === "x" ? workWidthMm / 2 : workHeightMm / 2);
              }}
              onClearGuides={clearGuides}
              onClearCrosshairRulers={clearCrosshairRulers}
              onStartCrossGuideDrag={handleStartCrossGuideDrag}
            />
            <HorizontalRuler
              width={size.width}
              stagePosX={stagePos.x}
              scale={scale}
              workWidthMm={workWidthMm}
              originFlipX={originFlipX}
              selectionBounds={rulerSelectionBounds}
              themeKey={`${theme.presetId}-${theme.accentOverride ?? ""}`}
              cursorMarkerRef={cursorMarkerHRef}
              onStartGuideDrag={handleStartGuideDrag}
            />
            <VerticalRuler
              height={size.height}
              stagePosY={stagePos.y}
              scale={scale}
              workHeightMm={workHeightMm}
              originFlipY={originFlipY}
              selectionBounds={rulerSelectionBounds}
              themeKey={`${theme.presetId}-${theme.accentOverride ?? ""}`}
              cursorMarkerRef={cursorMarkerVRef}
              onStartGuideDrag={handleStartGuideDrag}
            />
          </>
        )}
        <div
          ref={containerRef}
          onMouseLeave={() => {
            if (cursorMarkerHRef.current) cursorMarkerHRef.current.style.opacity = "0";
            if (cursorMarkerVRef.current) cursorMarkerVRef.current.style.opacity = "0";
            hoveredShapeIdRef.current = null;
            if (!hudInteractionActiveRef.current) hideCursorHud();
          }}
          className={`flex-1 min-w-0 min-h-0 relative overflow-hidden ${cursorClass}`}
        >
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          x={stagePos.x}
          y={stagePos.y}
          scaleX={scale}
          scaleY={scale}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={(e) => {
            lastHandledMouseUpEvtRef.current = e.evt;
            handleMouseUp();
          }}
          onDblClick={() => {
            if (activeTool === "pen" && penAnchors.length >= 2) {
              finishPenPath(false);
              return;
            }
            if (activeTool === "edit_nodes" && selectedShapeId && hoverEdgeProj) {
              const targetVec = shapes.find(
                (sh) => sh.id === selectedShapeId && sh.type === "vector" && !sh.locked,
              ) as VectorShape | undefined;
              if (targetVec) {
                const worldPolys = shapeToWorldPolylines(targetVec);
                const poly = worldPolys[hoverEdgeProj.pathIdx];
                if (poly) {
                  const nodes = ensureBezierNodes(poly);
                  const { nodes: nextNodes, insertedIdx } = insertNodeOnBezierSegment(
                    nodes,
                    poly.closed,
                    hoverEdgeProj.segIdx,
                    hoverEdgeProj.t,
                  );
                  const nextSub = rebuildSubpathFromBezier(nextNodes, poly.closed, poly.customStart);
                  const nextPolys = worldPolys.map((p, i) =>
                    i === hoverEdgeProj.pathIdx ? nextSub : p,
                  );
                  updateVectorPaths(targetVec.id, nextPolys);
                  setActiveNode({ pathIdx: hoverEdgeProj.pathIdx, ptIdx: insertedIdx });
                  setSelectedNodes([{ pathIdx: hoverEdgeProj.pathIdx, ptIdx: insertedIdx }]);
                  setHoverEdgeProj(null);
                  pushToast(
                    "info",
                    `İmleç konumuna düğüm eklendi (${hoverEdgeProj.point[0].toFixed(1)}, ${hoverEdgeProj.point[1].toFixed(1)} mm).`,
                  );
                }
              }
            }
          }}
          onContextMenu={(e) => {
            e.evt.preventDefault();
            if (activeTool === "edit_nodes" && selectedShapeId && hoverEdgeProj) {
              const containerRect = containerRef.current?.getBoundingClientRect();
              const relX = containerRect ? e.evt.clientX - containerRect.left : e.evt.clientX;
              const relY = containerRect ? e.evt.clientY - containerRect.top : e.evt.clientY;
              setContextMenu(null);
              setNodeCtxMenu({
                kind: "segment",
                x: relX,
                y: relY,
                shapeId: selectedShapeId,
                pathIdx: hoverEdgeProj.pathIdx,
                segIdx: hoverEdgeProj.segIdx,
                t: hoverEdgeProj.t,
                point: hoverEdgeProj.point,
              });
            }
          }}
        >
          {/* Çalışma Alanı ve Izgara */}
          <Layer>
            {useCuttingMatBackdrop && activeCuttingMat && (
              <Shape
                name="cutting-mat-visual"
                listening={false}
                perfectDrawEnabled={false}
                sceneFunc={(ctx) => {
                  const raw = ctx._context as CanvasRenderingContext2D;
                  const lipTop = activeCuttingMat.lipTopMm * PX_PER_MM;
                  const lipSide = activeCuttingMat.lipSideMm * PX_PER_MM;
                  const lipBot = activeCuttingMat.lipBottomMm * PX_PER_MM;
                  const ox = -lipSide;
                  const oy = -lipTop;
                  const ow = boardW + lipSide * 2;
                  const oh = boardH + lipTop + lipBot;
                  const isDarkTheme = !preset.isLight;

                  raw.save();
                  if (activeCuttingMat.kind === "matless_roll") {
                    // Matsız rulo besleme: yan baskı tekerleği kılavuz şeritleri + üst yön oku
                    raw.fillStyle = isDarkTheme ? "rgba(15,23,42,0.55)" : activeCuttingMat.bedTint;
                    raw.fillRect(0, 0, boardW, boardH);
                    const trackW = 8 * PX_PER_MM;
                    raw.fillStyle = "rgba(20, 184, 166, 0.14)";
                    raw.fillRect(-trackW, 0, trackW, boardH);
                    raw.fillRect(boardW, 0, trackW, boardH);
                    raw.strokeStyle = "rgba(20, 184, 166, 0.55)";
                    raw.lineWidth = 1.2 / scale;
                    raw.setLineDash([6 / scale, 5 / scale]);
                    raw.beginPath();
                    raw.moveTo(0, 0);
                    raw.lineTo(0, boardH);
                    raw.moveTo(boardW, 0);
                    raw.lineTo(boardW, boardH);
                    raw.stroke();
                    raw.setLineDash([]);
                    // Üst rulo besleme oku
                    const ax = boardW / 2;
                    const ay = -lipTop * 0.55;
                    const ar = 7 * PX_PER_MM;
                    raw.fillStyle = activeCuttingMat.accentColor;
                    raw.beginPath();
                    raw.moveTo(ax, ay - ar * 0.55);
                    raw.lineTo(ax + ar * 0.7, ay + ar * 0.45);
                    raw.lineTo(ax - ar * 0.7, ay + ar * 0.45);
                    raw.closePath();
                    raw.fill();
                  } else {
                    // Plastik kesim matı gövdesi + yumuşak gölge
                    const rad = Math.min(ow, oh) * 0.025;
                    raw.save();
                    raw.shadowColor = isDarkTheme ? "rgba(0,0,0,0.45)" : "rgba(15,23,42,0.18)";
                    raw.shadowBlur = 14 / scale;
                    raw.shadowOffsetY = 4 / scale;
                    raw.beginPath();
                    raw.roundRect(ox, oy, ow, oh, rad);
                    raw.fillStyle = isDarkTheme ? "rgba(30,41,59,0.78)" : activeCuttingMat.rimFill;
                    raw.fill();
                    raw.restore();

                    raw.beginPath();
                    raw.roundRect(ox, oy, ow, oh, rad);
                    raw.strokeStyle = activeCuttingMat.rimBorder;
                    raw.lineWidth = 1.5 / scale;
                    raw.stroke();

                    // Mat yapışkan kesim alanı
                    raw.fillStyle = isDarkTheme ? "rgba(15,23,42,0.52)" : activeCuttingMat.bedTint;
                    raw.fillRect(0, 0, boardW, boardH);

                    // Mat baskılı ızgara çizgileri (inç veya mm)
                    const majorMm = activeCuttingMat.gridUnit === "inch" ? 25.4 : 20;
                    const minorMm = activeCuttingMat.gridUnit === "inch" ? 12.7 : 10;
                    const minorStepPx = minorMm * PX_PER_MM;
                    const majorStepPx = majorMm * PX_PER_MM;

                    if (minorStepPx * scale >= 10) {
                      raw.strokeStyle = isDarkTheme ? "rgba(255,255,255,0.08)" : activeCuttingMat.gridMinor;
                      raw.lineWidth = 0.7 / scale;
                      raw.beginPath();
                      for (let x = 0; x <= boardW + 0.5; x += minorStepPx) {
                        raw.moveTo(x, 0);
                        raw.lineTo(x, boardH);
                      }
                      for (let y = 0; y <= boardH + 0.5; y += minorStepPx) {
                        raw.moveTo(0, y);
                        raw.lineTo(boardW, y);
                      }
                      raw.stroke();
                    }

                    raw.strokeStyle = isDarkTheme ? "rgba(255,255,255,0.18)" : activeCuttingMat.gridMajor;
                    raw.lineWidth = 1.1 / scale;
                    raw.beginPath();
                    for (let x = 0; x <= boardW + 0.5; x += majorStepPx) {
                      raw.moveTo(x, 0);
                      raw.lineTo(x, boardH);
                    }
                    for (let y = 0; y <= boardH + 0.5; y += majorStepPx) {
                      raw.moveTo(0, y);
                      raw.lineTo(boardW, y);
                    }
                    raw.stroke();

                    // Mat dış çerçeve çizgisi
                    raw.strokeStyle = activeCuttingMat.accentColor;
                    raw.globalAlpha = 0.55;
                    raw.lineWidth = 1.25 / scale;
                    raw.strokeRect(0, 0, boardW, boardH);
                    raw.globalAlpha = 1;

                    // Kenar cetvel sayıları (inç: 1..12, mm: 2..30 cm)
                    if (majorStepPx * scale >= 24) {
                      raw.fillStyle = isDarkTheme ? "rgba(226,232,240,0.58)" : "rgba(51,65,85,0.68)";
                      raw.font = `600 ${Math.max(8, 10 / scale)}px ui-monospace, SFMono-Regular, monospace`;
                      raw.textAlign = "center";
                      raw.textBaseline = "middle";
                      const xCount = Math.floor(boardW / majorStepPx + 1e-4);
                      for (let i = 1; i <= xCount; i++) {
                        const lbl = activeCuttingMat.gridUnit === "inch" ? String(i) : String(i * 2);
                        raw.fillText(lbl, i * majorStepPx - majorStepPx * 0.5, -lipTop * 0.25);
                      }
                      const yCount = Math.floor(boardH / majorStepPx + 1e-4);
                      for (let i = 1; i <= yCount; i++) {
                        const lbl = activeCuttingMat.gridUnit === "inch" ? String(i) : String(i * 2);
                        raw.fillText(lbl, -lipSide * 0.5, i * majorStepPx - majorStepPx * 0.5);
                      }
                    }

                    // Üst yükleme yönü oku (▲)
                    const ax = boardW / 2;
                    const ay = -lipTop * 0.58;
                    const ar = 6.5 * PX_PER_MM;
                    raw.fillStyle = isDarkTheme ? "rgba(226,232,240,0.72)" : "rgba(71,85,105,0.78)";
                    raw.beginPath();
                    raw.moveTo(ax, ay - ar * 0.52);
                    raw.lineTo(ax + ar * 0.72, ay + ar * 0.42);
                    raw.lineTo(ax - ar * 0.72, ay + ar * 0.42);
                    raw.closePath();
                    raw.fill();

                    if (scale >= 0.42) {
                      raw.fillStyle = isDarkTheme ? "rgba(226,232,240,0.55)" : "rgba(71,85,105,0.65)";
                      raw.font = `700 ${Math.max(8, 9.5 / scale)}px system-ui, sans-serif`;
                      raw.textAlign = "right";
                      raw.textBaseline = "middle";
                      raw.fillText(
                        `CutCore · ${activeCuttingMat.shortTitle}`,
                        boardW - 2,
                        boardH + lipBot * 0.52,
                      );
                    }
                  }
                  raw.restore();
                }}
              />
            )}
            <Rect
              name="workbed-bg"
              x={0}
              y={0}
              width={boardW}
              height={boardH}
              fill={
                materialPreviewMode
                  ? preset.isLight
                    ? "#e2e8f0"
                    : "#0b1120"
                  : useCuttingMatBackdrop
                    ? "transparent"
                    : preset.colors.canvasBg
              }
              stroke={preset.colors.border}
              strokeWidth={1.5 / scale}
            />
            {!materialPreviewMode && workspaceMaterial.enabled && (
              <Group listening={false}>
                <Rect
                  x={matX}
                  y={matY}
                  width={matW}
                  height={matH}
                  fill={matTextureCanvas ? undefined : workspaceMaterial.colorHex}
                  fillPatternImage={
                    matTextureCanvas ? (matTextureCanvas as unknown as HTMLImageElement) : undefined
                  }
                  fillPatternScale={{ x: 1 / scale, y: 1 / scale }}
                  opacity={workspaceMaterial.sheetOpacity}
                  shadowColor="rgba(0,0,0,0.12)"
                  shadowBlur={8 / scale}
                  shadowOffsetY={2 / scale}
                  stroke={matOverflow.outCount > 0 ? "#EF4444" : effectiveAccent}
                  strokeWidth={(matOverflow.outCount > 0 ? 1.8 : 1.1) / scale}
                  dash={matOverflow.outCount > 0 ? [6 / scale, 4 / scale] : undefined}
                />
                {workspaceMaterial.finish === "glossy" && (
                  <Rect
                    x={matX}
                    y={matY}
                    width={matW}
                    height={matH}
                    fillLinearGradientStartPoint={{ x: 0, y: 0 }}
                    fillLinearGradientEndPoint={{ x: matW, y: matH }}
                    fillLinearGradientColorStops={[
                      0,
                      "rgba(255,255,255,0.26)",
                      0.35,
                      "rgba(255,255,255,0.06)",
                      0.55,
                      "rgba(255,255,255,0)",
                      0.78,
                      "rgba(255,255,255,0.12)",
                      1,
                      "rgba(255,255,255,0)",
                    ]}
                    listening={false}
                  />
                )}
                <Text
                  x={matX + 5 / scale}
                  y={matY + 4 / scale}
                  text={`${workspaceMaterial.name} · ${Math.round(matBounds.width)}×${Math.round(matBounds.height)} mm`}
                  fontSize={10 / scale}
                  fill={matIsDark ? "rgba(255,255,255,0.72)" : "rgba(15,23,42,0.58)"}
                  listening={false}
                />
              </Group>
            )}
            {regMarksLayout && (
              <Shape
                name="registration-marks-overlay"
                listening={false}
                perfectDrawEnabled={false}
                shadowForStrokeEnabled={false}
                sceneFunc={(ctx) => {
                  const rawCtx = ctx._context as CanvasRenderingContext2D;
                  rawCtx.save();

                  // Önbellekli çapraz tarama deseni (sensör yasak bölgeleri ve üst/alt boşluk şeritleri)
                  if (regMarkHatchTile) {
                    const pat = rawCtx.createPattern(regMarkHatchTile, "repeat");
                    if (pat) {
                      pat.setTransform(new DOMMatrix().scaleSelf(1 / scale, 1 / scale));
                      rawCtx.fillStyle = pat;
                      for (const z of regMarksLayout.forbiddenZones) {
                        rawCtx.fillRect(
                          mmToCanvasX(z.x),
                          mmToCanvasY(z.y + z.h, workHeightMm),
                          z.w * PX_PER_MM,
                          z.h * PX_PER_MM,
                        );
                      }
                      rawCtx.globalAlpha = 0.45;
                      for (const s of regMarksLayout.marginStrips) {
                        rawCtx.fillRect(
                          mmToCanvasX(s.x),
                          mmToCanvasY(s.y + s.h, workHeightMm),
                          s.w * PX_PER_MM,
                          s.h * PX_PER_MM,
                        );
                      }
                      rawCtx.globalAlpha = 1;
                    }
                  }

                  // Kırmızı güvenli baskı / kesim çerçevesi
                  const sr = regMarksLayout.safeCutRect;
                  rawCtx.strokeStyle = "rgba(239, 68, 68, 0.72)";
                  rawCtx.lineWidth = 1 / scale;
                  rawCtx.strokeRect(
                    mmToCanvasX(sr.x),
                    mmToCanvasY(sr.y + sr.h, workHeightMm),
                    sr.w * PX_PER_MM,
                    sr.h * PX_PER_MM,
                  );

                  // Optik kayıt işaretleri (sol-üst kare + L köşe işaretleri)
                  rawCtx.fillStyle = "#111827";
                  for (const m of regMarksLayout.marks) {
                    rawCtx.fillRect(
                      mmToCanvasX(m.x),
                      mmToCanvasY(m.y + m.h, workHeightMm),
                      m.w * PX_PER_MM,
                      m.h * PX_PER_MM,
                    );
                  }

                  rawCtx.restore();
                }}
              />
            )}
            {materialPreviewMode && clampedMatBounds && useCutoutMask && (
              <Shape
                listening={false}
                perfectDrawEnabled={false}
                sceneFunc={(ctx) => {
                  const rawCtx = ctx._context as CanvasRenderingContext2D;
                  rawCtx.save();
                  rawCtx.beginPath();
                  rawCtx.rect(cMatX, cMatY, cMatW, cMatH);
                  rawCtx.clip();
                  if (proofMirrorActive) {
                    rawCtx.translate(proofCenterX, 0);
                    rawCtx.scale(-1, 1);
                    rawCtx.translate(-proofCenterX, 0);
                  }
                  let fillStyle: string | CanvasPattern = workspaceMaterial.enabled
                    ? workspaceMaterial.colorHex
                    : "#FFFFFF";
                  if (workspaceMaterial.enabled && matTextureCanvas) {
                    const pat = rawCtx.createPattern(matTextureCanvas, "repeat");
                    if (pat) {
                      pat.setTransform(new DOMMatrix().scaleSelf(1 / scale, 1 / scale));
                      fillStyle = pat;
                    }
                  }
                  for (const shapePath of proofOuterShapePaths) {
                    rawCtx.save();
                    rawCtx.shadowColor = "rgba(0,0,0,0.28)";
                    rawCtx.shadowBlur = 18 / scale;
                    rawCtx.shadowOffsetY = 5 / scale;
                    rawCtx.fillStyle = fillStyle;
                    rawCtx.fill(shapePath, "evenodd");
                    rawCtx.restore();

                    if (workspaceMaterial.enabled && workspaceMaterial.finish === "glossy") {
                      rawCtx.save();
                      rawCtx.clip(shapePath, "evenodd");
                      const sheen = rawCtx.createLinearGradient(cMatX, cMatY, cMatX + cMatW, cMatY + cMatH);
                      sheen.addColorStop(0, "rgba(255,255,255,0.26)");
                      sheen.addColorStop(0.35, "rgba(255,255,255,0.06)");
                      sheen.addColorStop(0.55, "rgba(255,255,255,0)");
                      sheen.addColorStop(0.78, "rgba(255,255,255,0.12)");
                      sheen.addColorStop(1, "rgba(255,255,255,0)");
                      rawCtx.fillStyle = sheen;
                      rawCtx.fillRect(cMatX, cMatY, cMatW, cMatH);
                      rawCtx.restore();
                    }

                    rawCtx.strokeStyle = matIsDark
                      ? "rgba(255,255,255,0.24)"
                      : "rgba(15,23,42,0.24)";
                    rawCtx.lineWidth = 1 / scale;
                    rawCtx.stroke(shapePath);
                  }
                  rawCtx.restore();
                }}
              />
            )}
            {materialPreviewMode && clampedMatBounds && !useCutoutMask && (
              <Group listening={false}>
                <Rect
                  x={cMatX}
                  y={cMatY}
                  width={cMatW}
                  height={cMatH}
                  fill={
                    workspaceMaterial.enabled && matTextureCanvas
                      ? undefined
                      : workspaceMaterial.enabled
                        ? workspaceMaterial.colorHex
                        : "#FFFFFF"
                  }
                  fillPatternImage={
                    workspaceMaterial.enabled && matTextureCanvas
                      ? (matTextureCanvas as unknown as HTMLImageElement)
                      : undefined
                  }
                  fillPatternScale={{ x: 1 / scale, y: 1 / scale }}
                  opacity={1}
                  shadowColor="rgba(0,0,0,0.32)"
                  shadowBlur={24 / scale}
                  shadowOffsetY={7 / scale}
                  stroke="rgba(15,23,42,0.22)"
                  strokeWidth={1.0 / scale}
                />
                {workspaceMaterial.enabled && workspaceMaterial.finish === "glossy" && (
                  <Rect
                    x={cMatX}
                    y={cMatY}
                    width={cMatW}
                    height={cMatH}
                    fillLinearGradientStartPoint={{ x: 0, y: 0 }}
                    fillLinearGradientEndPoint={{ x: cMatW, y: cMatH }}
                    fillLinearGradientColorStops={[
                      0,
                      "rgba(255,255,255,0.26)",
                      0.35,
                      "rgba(255,255,255,0.06)",
                      0.55,
                      "rgba(255,255,255,0)",
                      0.78,
                      "rgba(255,255,255,0.12)",
                      1,
                      "rgba(255,255,255,0)",
                    ]}
                    listening={false}
                  />
                )}
              </Group>
            )}
            {!materialPreviewMode && camOverlayImg && (machineSettings.cameraCalibration?.showOverlay ?? true) && (
              <KonvaImage
                image={camOverlayImg}
                x={mmToCanvasX(machineSettings.cameraCalibration?.shiftXMm ?? 0)}
                y={-mmToCanvasX(machineSettings.cameraCalibration?.shiftYMm ?? 0)}
                width={boardW * (machineSettings.cameraCalibration?.scaleX ?? 1)}
                height={boardH * (machineSettings.cameraCalibration?.scaleY ?? 1)}
                opacity={machineSettings.cameraCalibration?.opacity ?? 0.45}
                listening={false}
              />
            )}
            {!materialPreviewMode && gridLines}

            {/* Makine Orijini (Home 0,0) - Kırmızı Kare & Eksen Okları */}
            {!materialPreviewMode && (
              <>
                <Line
                  points={[originPxX, originPxY, originPxX + xDir * (28 / scale), originPxY]}
                  stroke="#EF4444"
                  strokeWidth={2 / scale}
                  listening={false}
                />
                <Line
                  points={[originPxX, originPxY, originPxX, originPxY + yDir * (28 / scale)]}
                  stroke="#10B981"
                  strokeWidth={2 / scale}
                  listening={false}
                />
                <Rect
                  x={originPxX - 4 / scale}
                  y={originPxY - 4 / scale}
                  width={8 / scale}
                  height={8 / scale}
                  fill="#EF4444"
                  stroke="#FFFFFF"
                  strokeWidth={0.8 / scale}
                  listening={false}
                />
                <Text
                  x={originFlipX ? originPxX - 32 / scale : originPxX + 6 / scale}
                  y={originFlipY ? originPxY + 6 / scale : originPxY - 16 / scale}
                  text="(0,0)"
                  fontSize={9 / scale}
                  fill={preset.colors.muted}
                  listening={false}
                />

                {/* Aktif İş Orijini Göstergesi (Yeşil) */}
                {machineSettings.startFrom === "absolute" && (
                  <Ellipse
                    x={originPxX}
                    y={originPxY}
                    radiusX={7 / scale}
                    radiusY={7 / scale}
                    stroke="#10B981"
                    strokeWidth={1.6 / scale}
                    listening={false}
                  />
                )}
                {machineSettings.startFrom === "user_origin" && (
                  <Group x={uoPxX} y={uoPxY} listening={false}>
                    <Ellipse radiusX={6.5 / scale} radiusY={6.5 / scale} stroke="#10B981" strokeWidth={1.6 / scale} />
                    <Line points={[-9 / scale, 0, 9 / scale, 0]} stroke="#10B981" strokeWidth={1.2 / scale} />
                    <Line points={[0, -9 / scale, 0, 9 / scale]} stroke="#10B981" strokeWidth={1.2 / scale} />
                    <Text x={8 / scale} y={-12 / scale} text="UO" fontSize={9 / scale} fill="#10B981" />
                  </Group>
                )}
                {activeJobAnchorPx && (
                  <Ellipse
                    x={activeJobAnchorPx.x}
                    y={activeJobAnchorPx.y}
                    radiusX={4.5 / scale}
                    radiusY={4.5 / scale}
                    fill="#10B981"
                    stroke="#FFFFFF"
                    strokeWidth={1 / scale}
                    listening={false}
                  />
                )}
              </>
            )}
          </Layer>

          {/* Katman Bazlı Even-Odd Dolgu Arka Plan Katmanı */}
          <Layer ref={fillBackdropLayerRef} listening={false} hitGraphEnabled={false}>
            <Group
              clipFunc={materialPreviewMode ? proofClipFunc : undefined}
              x={proofMirrorActive ? proofCenterX : 0}
              y={0}
              offsetX={proofMirrorActive ? proofCenterX : 0}
              scaleX={proofMirrorActive ? -1 : 1}
            >
              {effectiveRenderMode !== "wireframe" &&
                layers.map((layer) => {
                  if (!layer.visible) return null;
                  const lInfo = layerMap.get(layer.id);
                  if (!lInfo || !lInfo.style.showFill) return null;
                  const layerShapes = shapesByLayer.get(layer.id);
                  if (!layerShapes || layerShapes.length === 0) return null;
                  const style = lInfo.style;
                  return (
                    <Shape
                      key={`fill-backdrop-${layer.id}-${effectiveRenderMode}-${showFillHatch ? 1 : 0}-${layer.fillAngleDeg ?? 0}-${layer.crossHatch ? 1 : 0}-${style.fillRgba}-${scale}`}
                      listening={false}
                      perfectDrawEnabled={false}
                      shadowForStrokeEnabled={false}
                      sceneFunc={(ctx) => {
                        const composite = buildLayerCompositeFillPath(
                          layerShapes,
                          localFillPaths,
                          workHeightMm,
                          liveDraggingIdsRef.current,
                          shapeRefs.current,
                        );
                        if (!composite) return;
                        const rawCtx = ctx._context as CanvasRenderingContext2D;
                        const { path, bounds } = composite;

                        rawCtx.save();
                        rawCtx.fillStyle = style.fillRgba;
                        rawCtx.fill(path, "evenodd");

                        if (showFillHatch && (layer.mode === "fill" || layer.mode === "fill_line")) {
                          rawCtx.save();
                          rawCtx.clip(path, "evenodd");
                          const tile = getHatchTileCanvas(style.hatchRgba, Boolean(layer.crossHatch));
                          const pattern = rawCtx.createPattern(tile, "repeat");
                          if (pattern) {
                            const angleDeg = layer.fillAngleDeg ?? 0;
                            pattern.setTransform(
                              new DOMMatrix().scaleSelf(1 / scale, 1 / scale).rotateSelf(-angleDeg),
                            );
                            rawCtx.fillStyle = pattern;
                            const pad = 4 / scale;
                            rawCtx.fillRect(
                              bounds.minX - pad,
                              bounds.minY - pad,
                              bounds.width + pad * 2,
                              bounds.height + pad * 2,
                            );
                          }
                          rawCtx.restore();
                        }

                        if (layer.mode === "offset_fill") {
                          rawCtx.save();
                          rawCtx.clip(path, "evenodd");
                          rawCtx.strokeStyle = style.offsetRingRgba;
                          rawCtx.lineWidth = 4.5 / scale;
                          rawCtx.setLineDash([]);
                          rawCtx.stroke(path);
                          rawCtx.strokeStyle = hexToRgba(style.baseHex, 0.22);
                          rawCtx.lineWidth = 10.5 / scale;
                          rawCtx.setLineDash([4 / scale, 4 / scale]);
                          rawCtx.stroke(path);
                          rawCtx.restore();
                        }

                        rawCtx.restore();
                      }}
                    />
                  );
                })}
            </Group>
          </Layer>

          {/* Şekiller ve Transformer */}
          <Layer listening={!materialPreviewMode}>
            <Group
              clipFunc={materialPreviewMode ? proofClipFunc : undefined}
              x={proofMirrorActive ? proofCenterX : 0}
              y={0}
              offsetX={proofMirrorActive ? proofCenterX : 0}
              scaleX={proofMirrorActive ? -1 : 1}
            >
              {shapes.map(renderShape)}
              {useCutoutMask && proofKissPolys.length > 0 && (
                <Shape
                  listening={false}
                  perfectDrawEnabled={false}
                  sceneFunc={(ctx) => {
                    const rawCtx = ctx._context as CanvasRenderingContext2D;
                    rawCtx.save();
                    rawCtx.strokeStyle = matIsDark
                      ? "rgba(255,255,255,0.34)"
                      : "rgba(15,23,42,0.28)";
                    rawCtx.lineWidth = 0.85 / scale;
                    rawCtx.setLineDash([4 / scale, 3 / scale]);
                    rawCtx.beginPath();
                    for (const poly of proofKissPolys) {
                      const pts = poly.points;
                      rawCtx.moveTo(mmToCanvasX(pts[0][0]), mmToCanvasY(pts[0][1], workHeightMm));
                      for (let i = 1; i < pts.length; i++) {
                        rawCtx.lineTo(mmToCanvasX(pts[i][0]), mmToCanvasY(pts[i][1], workHeightMm));
                      }
                      if (poly.closed) rawCtx.closePath();
                    }
                    rawCtx.stroke();
                    rawCtx.restore();
                  }}
                />
              )}
            </Group>
            {!materialPreviewMode && renderDraft()}
            {!materialPreviewMode && renderPenPreview()}
            {activeTool === "arc" && arcDraft && (() => {
              const p1x = mmToCanvasX(arcDraft.p1[0]);
              const p1y = mmToCanvasY(arcDraft.p1[1], workHeightMm);
              if (!arcDraft.p2) {
                const cx = mmToCanvasX(arcDraft.cur[0]);
                const cy = mmToCanvasY(arcDraft.cur[1], workHeightMm);
                const distMm = Math.hypot(arcDraft.cur[0] - arcDraft.p1[0], arcDraft.cur[1] - arcDraft.p1[1]);
                return (
                  <Group listening={false}>
                    <Line
                      points={[p1x, p1y, cx, cy]}
                      stroke={effectiveAccent}
                      strokeWidth={1.5 / scale}
                      dash={[4 / scale, 3 / scale]}
                    />
                    <Ellipse x={p1x} y={p1y} radiusX={3.8 / scale} radiusY={3.8 / scale} fill={effectiveAccent} />
                    <Text
                      x={(p1x + cx) / 2 + 6 / scale}
                      y={(p1y + cy) / 2 - 12 / scale}
                      text={`${arcDraft.mode === "center" ? "R" : "L"}=${distMm.toFixed(1)}mm`}
                      fontSize={10 / scale}
                      fill={effectiveAccent}
                    />
                  </Group>
                );
              }
              const sol =
                arcDraft.mode === "3pt"
                  ? computeArcFrom3Points(arcDraft.p1, arcDraft.p2, arcDraft.cur)
                  : computeArcFromCenter(arcDraft.p1, arcDraft.p2, arcDraft.cur, arcDraft.shift, arcFixedRadiusMm);
              const pts = sol ? sol.points : [arcDraft.p1, arcDraft.p2];
              const p2x = mmToCanvasX(arcDraft.p2[0]);
              const p2y = mmToCanvasY(arcDraft.p2[1], workHeightMm);
              return (
                <Group listening={false}>
                  <Line
                    points={pts.flatMap(([px, py]) => [mmToCanvasX(px), mmToCanvasY(py, workHeightMm)])}
                    stroke={effectiveAccent}
                    strokeWidth={2 / scale}
                  />
                  {sol && (
                    <>
                      <Line
                        points={[
                          mmToCanvasX(sol.cx) - 5 / scale,
                          mmToCanvasY(sol.cy, workHeightMm),
                          mmToCanvasX(sol.cx) + 5 / scale,
                          mmToCanvasY(sol.cy, workHeightMm),
                        ]}
                        stroke="#F59E0B"
                        strokeWidth={1.2 / scale}
                      />
                      <Line
                        points={[
                          mmToCanvasX(sol.cx),
                          mmToCanvasY(sol.cy, workHeightMm) - 5 / scale,
                          mmToCanvasX(sol.cx),
                          mmToCanvasY(sol.cy, workHeightMm) + 5 / scale,
                        ]}
                        stroke="#F59E0B"
                        strokeWidth={1.2 / scale}
                      />
                    </>
                  )}
                  <Ellipse x={p1x} y={p1y} radiusX={3.8 / scale} radiusY={3.8 / scale} fill="#10B981" />
                  <Ellipse x={p2x} y={p2y} radiusX={3.8 / scale} radiusY={3.8 / scale} fill={effectiveAccent} />
                  {sol && (
                    <Text
                      x={mmToCanvasX(arcDraft.cur[0]) + 8 / scale}
                      y={mmToCanvasY(arcDraft.cur[1], workHeightMm) - 14 / scale}
                      text={`R=${sol.radius.toFixed(1)}mm • ${sol.sweepDeg.toFixed(0)}°`}
                      fontSize={10 / scale}
                      fill={effectiveAccent}
                    />
                  )}
                </Group>
              );
            })()}
            {renderEditNodes()}
            {/* CorelDRAW Akıllı Hizalama Kılavuzları (Smart Guides) */}
            {smartGuides.length > 0 && (
              <Group listening={false}>
                {smartGuides.map((g, gi) => (
                  <Group key={`sg-${gi}`}>
                    <Line
                      points={
                        g.axis === "x"
                          ? [
                              mmToCanvasX(g.pos),
                              mmToCanvasY(g.start, workHeightMm),
                              mmToCanvasX(g.pos),
                              mmToCanvasY(g.end, workHeightMm),
                            ]
                          : [
                              mmToCanvasX(g.start),
                              mmToCanvasY(g.pos, workHeightMm),
                              mmToCanvasX(g.end),
                              mmToCanvasY(g.pos, workHeightMm),
                            ]
                      }
                      stroke="#EC4899"
                      strokeWidth={1.1 / scale}
                      dash={[4 / scale, 3 / scale]}
                    />
                    {g.label && (
                      <Text
                        x={
                          g.axis === "x"
                            ? mmToCanvasX(g.pos) + 4 / scale
                            : mmToCanvasX((g.start + g.end) / 2)
                        }
                        y={
                          g.axis === "x"
                            ? mmToCanvasY((g.start + g.end) / 2, workHeightMm)
                            : mmToCanvasY(g.pos, workHeightMm) - 12 / scale
                        }
                        text={g.label}
                        fontSize={9 / scale}
                        fill="#EC4899"
                      />
                    )}
                  </Group>
                ))}
              </Group>
            )}
            {/* Serbest Çizim (Freehand) Canlı İzi */}
            {freehandPts && freehandPts.length >= 2 && (
              <Line
                points={freehandPts.flatMap(([px, py]) => [
                  mmToCanvasX(px),
                  mmToCanvasY(py, workHeightMm),
                ])}
                stroke={effectiveAccent}
                strokeWidth={1.8 / scale}
                lineCap="round"
                lineJoin="round"
                listening={false}
              />
            )}
            {/* Sanal Segment Silme / Bıçak Kesim Hattı */}
            {slashDraft && (
              <Line
                points={[
                  mmToCanvasX(slashDraft.start[0]),
                  mmToCanvasY(slashDraft.start[1], workHeightMm),
                  mmToCanvasX(slashDraft.cur[0]),
                  mmToCanvasY(slashDraft.cur[1], workHeightMm),
                ]}
                stroke={slashDraft.tool === "virtual_delete" ? "#EF4444" : "#F43F5E"}
                strokeWidth={1.8 / scale}
                dash={[6 / scale, 3 / scale]}
                listening={false}
              />
            )}
            {activeTool === "radius" && hoverRadius && (
              <Group listening={false}>
                {hoverRadius.arcPoints.length >= 2 && (
                  <Line
                    points={hoverRadius.arcPoints.flatMap(([px, py]) => [
                      mmToCanvasX(px),
                      mmToCanvasY(py, workHeightMm),
                    ])}
                    stroke="#F59E0B"
                    strokeWidth={2.4 / scale}
                    dash={[5 / scale, 3 / scale]}
                  />
                )}
                <Ellipse
                  x={mmToCanvasX(hoverRadius.cornerPt[0])}
                  y={mmToCanvasY(hoverRadius.cornerPt[1], workHeightMm)}
                  radiusX={6 / scale}
                  radiusY={6 / scale}
                  stroke="#F59E0B"
                  strokeWidth={1.8 / scale}
                  fill="rgba(245,158,11,0.2)"
                />
                <Text
                  x={mmToCanvasX(hoverRadius.cornerPt[0]) + 8 / scale}
                  y={mmToCanvasY(hoverRadius.cornerPt[1], workHeightMm) - 14 / scale}
                  text={`R=${radiusToolMm.toFixed(1)}mm`}
                  fontSize={10 / scale}
                  fill="#F59E0B"
                />
              </Group>
            )}
            {/* Cetvel Kılavuz Çizgileri (Sürüklenebilir, cetvele bırakarak sil, çift tıkla düzenle) */}
            {showGuides &&
              guides.map((g) => {
                const minVisX = -stagePos.x / scale - 200;
                const maxVisX = (size.width - stagePos.x) / scale + 200;
                const minVisY = -stagePos.y / scale - 200;
                const maxVisY = (size.height - stagePos.y) / scale + 200;
                return g.axis === "x" ? (
                  <Line
                    key={g.id}
                    points={[mmToCanvasX(g.posMm), minVisY, mmToCanvasX(g.posMm), maxVisY]}
                    stroke={guidesLocked ? "#0891B2" : "#06B6D4"}
                    strokeWidth={1.2 / scale}
                    dash={guidesLocked ? [2 / scale, 3 / scale] : [6 / scale, 4 / scale]}
                    hitStrokeWidth={10 / scale}
                    draggable={!guidesLocked}
                    dragBoundFunc={(pos) => ({ x: pos.x, y: stagePos.y })}
                    onMouseEnter={(e) => {
                      const st = e.target.getStage();
                      if (st && !guidesLocked) st.container().style.cursor = "ew-resize";
                    }}
                    onMouseLeave={(e) => {
                      const st = e.target.getStage();
                      if (st) st.container().style.cursor = "";
                    }}
                    onDragEnd={(e) => {
                      const rect = containerRef.current?.getBoundingClientRect();
                      if (rect && e.evt.clientX - rect.left < 0) {
                        removeGuide(g.id);
                        return;
                      }
                      const rawMm = canvasToMmX(e.target.x() + mmToCanvasX(g.posMm));
                      const nextMm = snapGuideMm(rawMm, snap.gridMm, e.evt.shiftKey);
                      e.target.position({ x: 0, y: 0 });
                      updateGuide(g.id, Math.max(-workWidthMm, Math.min(workWidthMm * 2, nextMm)));
                    }}
                    onDblClick={(e) => {
                      e.cancelBubble = true;
                      const rect = containerRef.current?.getBoundingClientRect();
                      setEditingGuide({
                        id: g.id,
                        axis: "x",
                        draft: formatRulerLabel(worldToDisplayCoord(g.posMm, workWidthMm, originFlipX)),
                        x: rect ? e.evt.clientX - rect.left : 80,
                        y: rect ? e.evt.clientY - rect.top : 80,
                      });
                    }}
                  />
                ) : (
                  <Line
                    key={g.id}
                    points={[minVisX, mmToCanvasY(g.posMm, workHeightMm), maxVisX, mmToCanvasY(g.posMm, workHeightMm)]}
                    stroke={guidesLocked ? "#0891B2" : "#06B6D4"}
                    strokeWidth={1.2 / scale}
                    dash={guidesLocked ? [2 / scale, 3 / scale] : [6 / scale, 4 / scale]}
                    hitStrokeWidth={10 / scale}
                    draggable={!guidesLocked}
                    dragBoundFunc={(pos) => ({ x: stagePos.x, y: pos.y })}
                    onMouseEnter={(e) => {
                      const st = e.target.getStage();
                      if (st && !guidesLocked) st.container().style.cursor = "ns-resize";
                    }}
                    onMouseLeave={(e) => {
                      const st = e.target.getStage();
                      if (st) st.container().style.cursor = "";
                    }}
                    onDragEnd={(e) => {
                      const rect = containerRef.current?.getBoundingClientRect();
                      if (rect && e.evt.clientY - rect.top < 0) {
                        removeGuide(g.id);
                        return;
                      }
                      const rawMm = canvasToMmY(e.target.y() + mmToCanvasY(g.posMm, workHeightMm), workHeightMm);
                      const nextMm = snapGuideMm(rawMm, snap.gridMm, e.evt.shiftKey);
                      e.target.position({ x: 0, y: 0 });
                      updateGuide(g.id, Math.max(-workHeightMm, Math.min(workHeightMm * 2, nextMm)));
                    }}
                    onDblClick={(e) => {
                      e.cancelBubble = true;
                      const rect = containerRef.current?.getBoundingClientRect();
                      setEditingGuide({
                        id: g.id,
                        axis: "y",
                        draft: formatRulerLabel(worldToDisplayCoord(g.posMm, workHeightMm, originFlipY)),
                        x: rect ? e.evt.clientX - rect.left : 80,
                        y: rect ? e.evt.clientY - rect.top : 80,
                      });
                    }}
                  />
                );
              })}

            {/* Dinamik Etiket / Kağıt Bölümleme Kılavuzları (Baskıya / Kesime Dahil Edilmez) */}
            {labelGrid.enabled && designLabelLayout && designLabelLayout.cells.length > 0 && (
              <Shape
                listening={false}
                perfectDrawEnabled={false}
                sceneFunc={(ctx) => {
                  const raw = ctx._context;
                  const invScale = 1 / Math.max(1e-6, scale);
                  const radPx = Math.max(0, labelGrid.cornerRadiusMm * PX_PER_MM);
                  const safePx = Math.max(0, labelGrid.safeMarginMm * PX_PER_MM);
                  const drawRoundRect = (x: number, y: number, w: number, h: number, r: number) => {
                    const rr = Math.min(r, w * 0.5, h * 0.5);
                    raw.beginPath();
                    if (rr > 0.25) {
                      raw.moveTo(x + rr, y);
                      raw.lineTo(x + w - rr, y);
                      raw.quadraticCurveTo(x + w, y, x + w, y + rr);
                      raw.lineTo(x + w, y + h - rr);
                      raw.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
                      raw.lineTo(x + rr, y + h);
                      raw.quadraticCurveTo(x, y + h, x, y + h - rr);
                      raw.lineTo(x, y + rr);
                      raw.quadraticCurveTo(x, y, x + rr, y);
                      raw.closePath();
                    } else {
                      raw.rect(x, y, w, h);
                    }
                  };

                  raw.save();
                  for (const cell of designLabelLayout.cells) {
                    const cx = mmToCanvasX(designLabelSheetBounds.minX + cell.xMm);
                    const cy = mmToCanvasY(designLabelSheetBounds.maxY - cell.yMm, workHeightMm);
                    const cw = cell.widthMm * PX_PER_MM;
                    const ch = cell.heightMm * PX_PER_MM;

                    if (cell.disabled) {
                      drawRoundRect(cx, cy, cw, ch, radPx);
                      raw.fillStyle = "rgba(148,163,184,0.22)";
                      raw.fill();
                    }

                    // Outer label boundary
                    raw.setLineDash([4 * invScale, 3 * invScale]);
                    raw.strokeStyle = cell.disabled ? "rgba(148,163,184,0.6)" : "rgba(147,51,234,0.72)";
                    raw.lineWidth = 1.1 * invScale;
                    drawRoundRect(cx, cy, cw, ch, radPx);
                    raw.stroke();

                    // Inner safe margin
                    if (!cell.disabled && safePx > 0.2 && cw > safePx * 2 + 2 && ch > safePx * 2 + 2) {
                      raw.setLineDash([2 * invScale, 2.5 * invScale]);
                      raw.strokeStyle = "rgba(6,182,212,0.52)";
                      raw.lineWidth = 0.85 * invScale;
                      drawRoundRect(
                        cx + safePx,
                        cy + safePx,
                        cw - safePx * 2,
                        ch - safePx * 2,
                        Math.max(0, radPx - safePx),
                      );
                      raw.stroke();
                    }

                    // Subtle cell index when large enough on screen
                    if (cw * scale >= 26 && ch * scale >= 18) {
                      raw.setLineDash([]);
                      raw.font = `${9 * invScale}px ui-monospace, SFMono-Regular, Menlo, monospace`;
                      raw.textBaseline = "top";
                      raw.textAlign = "left";
                      raw.fillStyle = cell.disabled ? "rgba(148,163,184,0.65)" : "rgba(147,51,234,0.7)";
                      raw.fillText(String(cell.index), cx + 3 * invScale, cy + 2.5 * invScale);
                    }
                  }
                  raw.restore();
                }}
              />
            )}

            {showGuides && crosshairRulers.length > 0 && (
              <CanvasCrosshairRulers
                rulers={crosshairRulers}
                locked={guidesLocked}
                stagePos={stagePos}
                scale={scale}
                viewportWidth={size.width}
                viewportHeight={size.height}
                workWidthMm={workWidthMm}
                workHeightMm={workHeightMm}
                gridMm={snap.gridMm}
                containerRef={containerRef}
                onUpdate={updateCrosshairRuler}
                onRemove={removeCrosshairRuler}
              />
            )}

            {/* Manuel Tutma Köprüleri (Manual Tabs) — tıklama ile sil, sürükleme ile konturda kaydır */}
            {shapes.map((sh) => {
              if (sh.type === "image" || !sh.manualTabs || sh.manualTabs.length === 0) return null;
              return sh.manualTabs.map(([tx, ty], ti) => (
                <Ellipse
                  key={`mt-${sh.id}-${ti}`}
                  x={mmToCanvasX(tx)}
                  y={mmToCanvasY(ty, workHeightMm)}
                  radiusX={4.5 / scale}
                  radiusY={4.5 / scale}
                  fill="#F97316"
                  stroke="#FFFFFF"
                  strokeWidth={1.1 / scale}
                  listening={activeTool === "tabs"}
                  draggable={activeTool === "tabs" && !sh.locked}
                  onDragEnd={(e) => {
                    e.cancelBubble = true;
                    if (sh.locked) return;
                    const dropMmX = canvasToMmX(e.target.x());
                    const dropMmY = canvasToMmY(e.target.y(), workHeightMm);
                    const polys = shapeToWorldPolylines(sh);
                    let bestPt: Pt | null = null;
                    let bestD = Infinity;
                    for (const poly of polys) {
                      const n = poly.points.length;
                      const sc = poly.closed ? n : n - 1;
                      for (let i = 0; i < sc; i++) {
                        const a = poly.points[i];
                        const b = poly.points[(i + 1) % n];
                        const proj = projectPointOnSegment([dropMmX, dropMmY], a, b);
                        const d = Math.hypot(proj.point[0] - dropMmX, proj.point[1] - dropMmY);
                        if (d < bestD) {
                          bestD = d;
                          bestPt = proj.point;
                        }
                      }
                    }
                    if (bestPt) {
                      e.target.position({
                        x: mmToCanvasX(bestPt[0]),
                        y: mmToCanvasY(bestPt[1], workHeightMm),
                      });
                      moveManualTabOnShape(sh.id, ti, bestPt);
                    } else {
                      e.target.position({
                        x: mmToCanvasX(tx),
                        y: mmToCanvasY(ty, workHeightMm),
                      });
                    }
                  }}
                  onClick={(e) => {
                    if (activeTool === "tabs") {
                      e.cancelBubble = true;
                      toggleManualTabOnShape(sh.id, [tx, ty], 2.0);
                    }
                  }}
                />
              ));
            })}

            {activeTool === "start_point" &&
              shapes
                .filter((sh) => selectedSet.has(sh.id) && sh.type !== "image" && !sh.locked)
                .map((sh) => {
                  const polys = shapeToWorldPolylines(sh);
                  return (
                    <Group key={`sp-${sh.id}`}>
                      {polys.map((poly, pi) => {
                        const n = poly.points.length;
                        if (n < 2) return null;
                        const p0 = poly.points[0];
                        const p1 = poly.points[1];
                        const dx = p1[0] - p0[0];
                        const dy = p1[1] - p0[1];
                        const dLen = Math.hypot(dx, dy) || 1;
                        const ux = dx / dLen;
                        const uy = dy / dLen;
                        const arrowLenMm = 14 / (PX_PER_MM * scale);
                        const tipX = mmToCanvasX(p0[0] + ux * arrowLenMm);
                        const tipY = mmToCanvasY(p0[1] + uy * arrowLenMm, workHeightMm);
                        const p0x = mmToCanvasX(p0[0]);
                        const p0y = mmToCanvasY(p0[1], workHeightMm);
                        const wing = 5 / scale;
                        const ang = Math.atan2(tipY - p0y, tipX - p0x);
                        const w1x = tipX - wing * Math.cos(ang - 0.55);
                        const w1y = tipY - wing * Math.sin(ang - 0.55);
                        const w2x = tipX - wing * Math.cos(ang + 0.55);
                        const w2y = tipY - wing * Math.sin(ang + 0.55);
                        const segCount = poly.closed ? n : n - 1;
                        const maxMids = segCount <= 48 ? segCount : 0;

                        return (
                          <Group key={`sp-${sh.id}-${pi}`}>
                            <Line
                              points={[p0x, p0y, tipX, tipY]}
                              stroke="#10B981"
                              strokeWidth={2.2 / scale}
                              listening={false}
                            />
                            <Line
                              points={[w1x, w1y, tipX, tipY, w2x, w2y]}
                              stroke="#10B981"
                              strokeWidth={2 / scale}
                              listening={false}
                            />
                            {poly.points.map((pt, vi) => {
                              const isStart = vi === 0;
                              if (!isStart && n > 96 && vi % 4 !== 0) return null;
                              return (
                                <Ellipse
                                  key={`spv-${pi}-${vi}`}
                                  x={mmToCanvasX(pt[0])}
                                  y={mmToCanvasY(pt[1], workHeightMm)}
                                  radiusX={(isStart ? 6 : 3.8) / scale}
                                  radiusY={(isStart ? 6 : 3.8) / scale}
                                  fill={isStart ? "#10B981" : preset.colors.panel}
                                  stroke="#10B981"
                                  strokeWidth={1.6 / scale}
                                  onClick={(ev) => {
                                    ev.cancelBubble = true;
                                    if (ev.evt.shiftKey) {
                                      reverseShapePathDirection(sh.id, pi);
                                    } else {
                                      setShapeStartPoint(sh.id, pi, { kind: "vertex", ptIdx: vi });
                                    }
                                  }}
                                />
                              );
                            })}
                            {Array.from({ length: maxMids }).map((_, si) => {
                              const a = poly.points[si];
                              const b = poly.points[(si + 1) % n];
                              const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
                              return (
                                <Rect
                                  key={`spm-${pi}-${si}`}
                                  x={mmToCanvasX(mid[0]) - 2.6 / scale}
                                  y={mmToCanvasY(mid[1], workHeightMm) - 2.6 / scale}
                                  width={5.2 / scale}
                                  height={5.2 / scale}
                                  rotation={45}
                                  fill="rgba(16,185,129,0.28)"
                                  stroke="#10B981"
                                  strokeWidth={1 / scale}
                                  onClick={(ev) => {
                                    ev.cancelBubble = true;
                                    if (ev.evt.shiftKey) {
                                      reverseShapePathDirection(sh.id, pi);
                                    } else {
                                      setShapeStartPoint(sh.id, pi, {
                                        kind: "edge_mid",
                                        segIdx: si,
                                        point: mid,
                                      });
                                    }
                                  }}
                                />
                              );
                            })}
                          </Group>
                        );
                      })}
                    </Group>
                  );
                })}
            {renderMeasure()}

            {/* Yakalama (Snap) Göstergesi */}
            {snapHit && activeTool !== "select" && (
              <Ellipse
                x={mmToCanvasX(snapHit.x)}
                y={mmToCanvasY(snapHit.y, workHeightMm)}
                radiusX={4.5 / scale}
                radiusY={4.5 / scale}
                stroke={snapHit.kind === "grid" ? "#06B6D4" : "#10B981"}
                strokeWidth={1.5 / scale}
                listening={false}
              />
            )}

            {activeTool === "select" && selectedShapeIds.length > 1 && multiSelectionBounds && (() => {
              const rawW = (multiSelectionBounds.maxX - multiSelectionBounds.minX) * PX_PER_MM;
              const rawH = (multiSelectionBounds.maxY - multiSelectionBounds.minY) * PX_PER_MM;
              const proxyW = Math.max(2 / scale, rawW);
              const proxyH = Math.max(2 / scale, rawH);
              const proxyCx = mmToCanvasX((multiSelectionBounds.minX + multiSelectionBounds.maxX) / 2);
              const proxyCy = mmToCanvasY((multiSelectionBounds.minY + multiSelectionBounds.maxY) / 2, workHeightMm);
              const handleSize = 18 / scale;
              return (
                <>
                  <Rect
                    ref={multiProxyRef}
                    x={proxyCx}
                    y={proxyCy}
                    offsetX={proxyW / 2}
                    offsetY={proxyH / 2}
                    width={proxyW}
                    height={proxyH}
                    listening={false}
                    fill="rgba(59, 130, 246, 0.04)"
                    stroke={effectiveAccent}
                    strokeWidth={1 / scale}
                    dash={[4 / scale, 3 / scale]}
                    onTransformStart={() => {
                      hudInteractionActiveRef.current = true;
                      setDimLinesVisible(false);
                      beginMultiLiveTransform(proxyCx, proxyCy, proxyW, proxyH);
                    }}
                    onTransform={(e) => {
                      const n = e.target;
                      const snapData = multiLiveSnapRef.current;
                      if (!snapData) return;
                      const rotDeg = n.rotation();
                      const sx = n.scaleX();
                      const sy = n.scaleY();
                      const curCx = n.x();
                      const curCy = n.y();
                      const curW = (snapData.w0 * Math.abs(sx)) / PX_PER_MM;
                      const curH = (snapData.h0 * Math.abs(sy)) / PX_PER_MM;
                      const curCxMm = canvasToMmX(curCx);
                      const curCyMm = canvasToMmY(curCy, workHeightMm);
                      if (Math.abs(rotDeg) > 1e-3) {
                        const rad = (rotDeg * Math.PI) / 180;
                        const cos = Math.cos(rad);
                        const sin = Math.sin(rad);
                        for (const s of snapData.nodes) {
                          const nx = curCx + (s.x - snapData.cx0) * cos - (s.y - snapData.cy0) * sin;
                          const ny = curCy + (s.x - snapData.cx0) * sin + (s.y - snapData.cy0) * cos;
                          s.node.position({ x: nx, y: ny });
                          s.node.rotation(s.rotation + rotDeg);
                        }
                        const machDeg = konvaDegToMachineDeg(rotDeg);
                        updateCursorHudFromStage(
                          curCxMm - curW / 2,
                          curCyMm - curH / 2,
                          curCxMm + curW / 2,
                          curCyMm + curH / 2,
                          `${machDeg >= 0 ? "+" : ""}${machDeg.toFixed(1)}°`,
                        );
                      } else {
                        for (const s of snapData.nodes) {
                          const nx = curCx + (s.x - snapData.cx0) * sx;
                          const ny = curCy + (s.y - snapData.cy0) * sy;
                          s.node.position({ x: nx, y: ny });
                          s.node.scaleX(s.scaleX * sx);
                          s.node.scaleY(s.scaleY * sy);
                        }
                        updateCursorHudFromStage(
                          curCxMm - curW / 2,
                          curCyMm - curH / 2,
                          curCxMm + curW / 2,
                          curCyMm + curH / 2,
                        );
                      }
                      fillBackdropLayerRef.current?.batchDraw();
                      n.getLayer()?.batchDraw();
                    }}
                    onTransformEnd={(e) => {
                      hudInteractionActiveRef.current = false;
                      setDimLinesVisible(true);
                      hideCursorHud();
                      const node = e.target;
                      const rotDeg = node.rotation();
                      const sx = node.scaleX();
                      const sy = node.scaleY();
                      const curCx = node.x();
                      const curCy = node.y();
                      endMultiLiveTransform();
                      node.scaleX(1);
                      node.scaleY(1);
                      node.rotation(0);
                      node.position({ x: proxyCx, y: proxyCy });
                      if (Math.abs(rotDeg) > 1e-3) {
                        rotateSelected(roundMm(konvaDegToMachineDeg(rotDeg)));
                      } else {
                        const finalW = Math.max(0.5, (node.width() * Math.abs(sx)) / PX_PER_MM);
                        const finalH = Math.max(0.5, (node.height() * Math.abs(sy)) / PX_PER_MM);
                        const newCxMm = canvasToMmX(curCx);
                        const newCyMm = canvasToMmY(curCy, workHeightMm);
                        const newBounds = {
                          minX: newCxMm - finalW / 2,
                          maxX: newCxMm + finalW / 2,
                          minY: newCyMm - finalH / 2,
                          maxY: newCyMm + finalH / 2,
                        };
                        resizeSelectedToBounds(multiSelectionBounds, newBounds);
                      }
                    }}
                  />
                  {/* Merkez Taşıma & Bağlam Menüsü Tutamacı (Alt+Sürükle = Kopyala) */}
                  <Group
                    x={proxyCx}
                    y={proxyCy}
                    draggable={activeTool === "select" && !spaceDown}
                    onMouseEnter={(e) => {
                      const st = e.target.getStage();
                      if (st) st.container().style.cursor = "move";
                    }}
                    onMouseLeave={(e) => {
                      const st = e.target.getStage();
                      if (st) st.container().style.cursor = "";
                    }}
                    onContextMenu={(e) => {
                      const firstId = selectedShapeIds[0];
                      if (firstId) handleShapeContextMenu(firstId, e);
                    }}
                    onDragStart={() => {
                      hudInteractionActiveRef.current = true;
                      setDimLinesVisible(false);
                      beginMultiLiveTransform(proxyCx, proxyCy, proxyW, proxyH);
                    }}
                    onDragMove={(e) => {
                      const dxPx = e.target.x() - proxyCx;
                      const dyPx = e.target.y() - proxyCy;
                      const snapData = multiLiveSnapRef.current;
                      if (snapData) {
                        for (const s of snapData.nodes) {
                          s.node.position({ x: s.x + dxPx, y: s.y + dyPx });
                        }
                      }
                      multiProxyRef.current?.position({ x: proxyCx + dxPx, y: proxyCy + dyPx });
                      const dxMm = dxPx / PX_PER_MM;
                      const dyMm = -dyPx / PX_PER_MM;
                      updateCursorHudFromStage(
                        multiSelectionBounds.minX + dxMm,
                        multiSelectionBounds.minY + dyMm,
                        multiSelectionBounds.maxX + dxMm,
                        multiSelectionBounds.maxY + dyMm,
                        e.evt.altKey ? "Kopyala" : undefined,
                      );
                      fillBackdropLayerRef.current?.batchDraw();
                      e.target.getLayer()?.batchDraw();
                    }}
                    onDragEnd={(e) => {
                      hudInteractionActiveRef.current = false;
                      setDimLinesVisible(true);
                      hideCursorHud();
                      const dxPx = e.target.x() - proxyCx;
                      const dyPx = e.target.y() - proxyCy;
                      const dxMm = dxPx / PX_PER_MM;
                      const dyMm = -dyPx / PX_PER_MM;
                      e.target.position({ x: proxyCx, y: proxyCy });
                      multiProxyRef.current?.position({ x: proxyCx, y: proxyCy });
                      endMultiLiveTransform();
                      if (e.evt.altKey) {
                        duplicateAndTranslateSelected(dxMm, dyMm);
                      } else {
                        translateSelected(dxMm, dyMm);
                      }
                    }}
                  >
                    <Rect
                      x={-handleSize / 2}
                      y={-handleSize / 2}
                      width={handleSize}
                      height={handleSize}
                      cornerRadius={4 / scale}
                      fill={preset.colors.panel}
                      stroke={effectiveAccent}
                      strokeWidth={1.3 / scale}
                      opacity={0.88}
                    />
                    <Line
                      points={[-handleSize * 0.28, 0, handleSize * 0.28, 0]}
                      stroke={effectiveAccent}
                      strokeWidth={1.4 / scale}
                      listening={false}
                    />
                    <Line
                      points={[0, -handleSize * 0.28, 0, handleSize * 0.28]}
                      stroke={effectiveAccent}
                      strokeWidth={1.4 / scale}
                      listening={false}
                    />
                  </Group>
                </>
              );
            })()}

            {!materialPreviewMode && (
              <Transformer
                ref={transformerRef}
                rotateEnabled
                rotationSnaps={
                  shiftDown
                    ? [
                        0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180,
                        -15, -30, -45, -60, -75, -90, -105, -120, -135, -150, -165,
                      ]
                    : undefined
                }
                rotationSnapTolerance={7}
                borderStroke={effectiveAccent}
                anchorStroke={effectiveAccent}
                anchorFill={preset.colors.panel}
                anchorSize={8}
                keepRatio={selectedShapeIds.length > 1 || selectedShape?.type === "image"}
                boundBoxFunc={(oldBox, newBox) =>
                  newBox.width < 2 || newBox.height < 2 ? oldBox : newBox
                }
              />
            )}

            {/* Yola Metin Oturtma: Hedef yol vurgusu + ⊕ Tutamacı + Dik Mesafe Kaydırıcısı (Transformer üzerinde) */}
            {!materialPreviewMode &&
              activeTool === "select" &&
              activeLiveTextShape &&
              activeLiveTextShape.textMeta &&
              (() => {
                const tm = activeLiveTextShape.textMeta;
                const flatResolved = resolveTextFlatPaths(activeLiveTextShape);
                const flatPaths = flatResolved?.paths ?? null;
                const flatWidthMm = flatResolved?.widthMm ?? activeLiveTextShape.width;
                const flatHeightMm = flatResolved?.heightMm ?? activeLiveTextShape.height;
                const curve = resolveAttachedCurveSubpath(activeLiveTextShape, shapes);
                const isAttached = Boolean(curve);
                const flipSide = Boolean(tm.pathFlipSide);
                const reverse = Boolean(tm.pathReverse);
                const startOff = tm.pathStartOffsetMm ?? 0;
                const normOff = tm.pathNormalOffsetMm ?? 0;

                let anchorMm: Pt = [activeLiveTextShape.x - 4 / scale, activeLiveTextShape.y - 4 / scale];
                let normalVec: Pt = [0, 1];
                let tangentVec: Pt = [1, 0];
                if (isAttached && curve && flatPaths && flatPaths.length > 0) {
                  const mapped = mapFlatTextToCurve(flatPaths, curve, {
                    startOffsetMm: startOff,
                    normalOffsetMm: normOff,
                    flipSide,
                    reverse,
                  });
                  if (mapped) {
                    anchorMm = mapped.anchorWorldPt;
                    normalVec = mapped.anchorNormal;
                    tangentVec = mapped.anchorTangent;
                  }
                }
                const axPx = mmToCanvasX(anchorMm[0]);
                const ayPx = mmToCanvasY(anchorMm[1], workHeightMm);
                const handleR = 8 / scale;

                const railSideMm = 24 / (PX_PER_MM * scale);
                const railBaseMm: Pt = [
                  anchorMm[0] - tangentVec[0] * railSideMm,
                  anchorMm[1] - tangentVec[1] * railSideMm,
                ];
                const railMinMm = Math.min(-18, normOff - 10);
                const railMaxMm = Math.max(24, normOff + 12);
                const r0x = mmToCanvasX(railBaseMm[0] + normalVec[0] * railMinMm);
                const r0y = mmToCanvasY(railBaseMm[1] + normalVec[1] * railMinMm, workHeightMm);
                const r1x = mmToCanvasX(railBaseMm[0] + normalVec[0] * railMaxMm);
                const r1y = mmToCanvasY(railBaseMm[1] + normalVec[1] * railMaxMm, workHeightMm);
                const baseTickX = mmToCanvasX(railBaseMm[0]);
                const baseTickY = mmToCanvasY(railBaseMm[1], workHeightMm);
                const knobMmX = railBaseMm[0] + normalVec[0] * normOff;
                const knobMmY = railBaseMm[1] + normalVec[1] * normOff;
                const knobX = mmToCanvasX(knobMmX);
                const knobY = mmToCanvasY(knobMmY, workHeightMm);
                const anchorOffsetX = mmToCanvasX(anchorMm[0] + normalVec[0] * normOff);
                const anchorOffsetY = mmToCanvasY(anchorMm[1] + normalVec[1] * normOff, workHeightMm);
                const knobAngleDeg = (Math.atan2(-normalVec[1], normalVec[0]) * 180) / Math.PI;

                const capturePreDragSnapshot = (sh: VectorShape): Partial<VectorShape> => ({
                  x: sh.x,
                  y: sh.y,
                  width: sh.width,
                  height: sh.height,
                  origWidth: sh.origWidth,
                  origHeight: sh.origHeight,
                  rotation: sh.rotation,
                  paths: sh.paths,
                  textMeta: sh.textMeta ? { ...sh.textMeta } : undefined,
                });

                return (
                  <>
                    {pathSnapHighlight && pathSnapHighlight.points.length >= 2 && (
                      <Line
                        points={pathSnapHighlight.points.flatMap(([px, py]) => [
                          mmToCanvasX(px),
                          mmToCanvasY(py, workHeightMm),
                        ])}
                        closed={pathSnapHighlight.closed}
                        stroke="#10B981"
                        strokeWidth={2.4 / scale}
                        dash={[6 / scale, 4 / scale]}
                        listening={false}
                      />
                    )}

                    {/* Dik mesafe rayı ve kaydırıcı topuzu (⊕ ile çakışmaması için teğet yönünde yan ofsetli) */}
                    {isAttached && curve && flatPaths && flatPaths.length > 0 && (
                      <>
                        {/* 0 mm taban bağlantı çizgisi (⊕ -> ray 0 noktası) */}
                        <Line
                          points={[axPx, ayPx, baseTickX, baseTickY]}
                          stroke="#10B981"
                          strokeOpacity={0.55}
                          strokeWidth={1.1 / scale}
                          dash={[2.5 / scale, 2.5 / scale]}
                          listening={false}
                        />
                        {/* Ray çizgisi */}
                        <Line
                          points={[r0x, r0y, r1x, r1y]}
                          stroke="#10B981"
                          strokeWidth={1.4 / scale}
                          dash={[3.5 / scale, 2.5 / scale]}
                          listening={false}
                        />
                        {/* Topuzdan metin taban ofsetine kısa kılavuz */}
                        <Line
                          points={[knobX, knobY, anchorOffsetX, anchorOffsetY]}
                          stroke="#10B981"
                          strokeOpacity={0.7}
                          strokeWidth={1.2 / scale}
                          listening={false}
                        />
                        {/* 0 mm işaret noktası */}
                        <Ellipse
                          x={baseTickX}
                          y={baseTickY}
                          radiusX={2.6 / scale}
                          radiusY={2.6 / scale}
                          fill="#10B981"
                          listening={false}
                        />
                        <Group
                          x={knobX}
                          y={knobY}
                          rotation={knobAngleDeg}
                          draggable
                          onMouseDown={(ev) => {
                            ev.cancelBubble = true;
                          }}
                          onMouseEnter={(ev) => {
                            const st = ev.target.getStage();
                            if (st) st.container().style.cursor = "ns-resize";
                          }}
                          onMouseLeave={(ev) => {
                            const st = ev.target.getStage();
                            if (st) st.container().style.cursor = "";
                          }}
                          onDragStart={(ev) => {
                            ev.cancelBubble = true;
                            hudInteractionActiveRef.current = true;
                            setDimLinesVisible(false);
                            const fresh = useAppStore
                              .getState()
                              .shapes.find((s) => s.id === activeLiveTextShape.id);
                            if (!fresh || fresh.type !== "vector" || !fresh.textMeta) {
                              textNormalDragRef.current = null;
                              return;
                            }
                            const freshFlat = resolveTextFlatPaths(fresh);
                            const freshCurve = resolveAttachedCurveSubpath(fresh, useAppStore.getState().shapes);
                            if (!freshFlat || !freshCurve) {
                              textNormalDragRef.current = null;
                              return;
                            }
                            textNormalDragRef.current = {
                              shapeId: fresh.id,
                              anchorMm,
                              railBaseMm,
                              normalVec,
                              curve: freshCurve,
                              flatPaths: freshFlat.paths,
                              flatWidthMm: freshFlat.widthMm,
                              flatHeightMm: freshFlat.heightMm,
                              startOff: fresh.textMeta.pathStartOffsetMm ?? 0,
                              flipSide: Boolean(fresh.textMeta.pathFlipSide),
                              reverse: Boolean(fresh.textMeta.pathReverse),
                              preDragSnapshot: capturePreDragSnapshot(fresh),
                              lastPatch: null,
                            };
                          }}
                          onDragMove={(ev) => {
                            ev.cancelBubble = true;
                            const d = textNormalDragRef.current;
                            const p = ev.target.getStage()?.getPointerPosition();
                            if (!d || !p) return;
                            const wx = canvasToMmX((p.x - stagePos.x) / scale);
                            const wy = canvasToMmY((p.y - stagePos.y) / scale, workHeightMm);
                            const rawOff =
                              (wx - d.railBaseMm[0]) * d.normalVec[0] +
                              (wy - d.railBaseMm[1]) * d.normalVec[1];
                            const snapped = Math.abs(rawOff) < 0.7 ? 0 : rawOff;
                            const nextOff = Math.round(Math.max(-80, Math.min(120, snapped)) * 10) / 10;
                            ev.target.position({
                              x: mmToCanvasX(d.railBaseMm[0] + d.normalVec[0] * nextOff),
                              y: mmToCanvasY(d.railBaseMm[1] + d.normalVec[1] * nextOff, workHeightMm),
                            });
                            const latest = useAppStore
                              .getState()
                              .shapes.find((s) => s.id === d.shapeId);
                            if (!latest || latest.type !== "vector" || !latest.textMeta) return;
                            const mapped = mapFlatTextToCurve(d.flatPaths, d.curve, {
                              startOffsetMm: d.startOff,
                              normalOffsetMm: nextOff,
                              flipSide: d.flipSide,
                              reverse: d.reverse,
                            });
                            if (mapped) {
                              const patch: Partial<VectorShape> = {
                                x: roundMm(mapped.x),
                                y: roundMm(mapped.y),
                                width: roundMm(mapped.width),
                                height: roundMm(mapped.height),
                                origWidth: roundMm(mapped.width),
                                origHeight: roundMm(mapped.height),
                                rotation: 0,
                                paths: mapped.paths,
                                textMeta: {
                                  ...latest.textMeta,
                                  flatPaths: d.flatPaths,
                                  flatWidthMm: d.flatWidthMm,
                                  flatHeightMm: d.flatHeightMm,
                                  pathNormalOffsetMm: nextOff,
                                  curvePath: d.curve,
                                },
                              };
                              d.lastPatch = patch;
                              updateShapeSilent(d.shapeId, patch);
                              setTextOffsetHud({
                                x: p.x + 14,
                                y: p.y - 10,
                                text: `Mesafe: ${nextOff >= 0 ? "+" : ""}${nextOff.toFixed(1)} mm`,
                              });
                            }
                          }}
                          onDragEnd={(ev) => {
                            ev.cancelBubble = true;
                            hudInteractionActiveRef.current = false;
                            setDimLinesVisible(true);
                            setTextOffsetHud(null);
                            const d = textNormalDragRef.current;
                            textNormalDragRef.current = null;
                            if (d?.lastPatch) {
                              updateShapeSilent(d.shapeId, d.preDragSnapshot);
                              updateShape(d.shapeId, d.lastPatch);
                            }
                          }}
                        >
                          <Rect
                            x={-9 / scale}
                            y={-6 / scale}
                            width={18 / scale}
                            height={12 / scale}
                            cornerRadius={6 / scale}
                            fill="#10B981"
                            stroke="#FFFFFF"
                            strokeWidth={1.5 / scale}
                            shadowColor="rgba(0,0,0,0.25)"
                            shadowBlur={4 / scale}
                          />
                          <Line
                            points={[-5 / scale, 0, 5 / scale, 0]}
                            stroke="#FFFFFF"
                            strokeWidth={1.3 / scale}
                            listening={false}
                          />
                          <Line
                            points={[-2.6 / scale, -2.4 / scale, -5.2 / scale, 0, -2.6 / scale, 2.4 / scale]}
                            stroke="#FFFFFF"
                            strokeWidth={1.3 / scale}
                            lineCap="round"
                            lineJoin="round"
                            listening={false}
                          />
                          <Line
                            points={[2.6 / scale, -2.4 / scale, 5.2 / scale, 0, 2.6 / scale, 2.4 / scale]}
                            stroke="#FFFFFF"
                            strokeWidth={1.3 / scale}
                            lineCap="round"
                            lineJoin="round"
                            listening={false}
                          />
                        </Group>
                      </>
                    )}

                    {/* ⊕ 4 Yönlü Yola Bağlama / Konum Kaydırma Tutamacı */}
                    <Group
                      x={axPx}
                      y={ayPx}
                      draggable
                      onMouseDown={(ev) => {
                        ev.cancelBubble = true;
                      }}
                      onMouseEnter={(ev) => {
                        const st = ev.target.getStage();
                        if (st) st.container().style.cursor = "move";
                      }}
                      onMouseLeave={(ev) => {
                        const st = ev.target.getStage();
                        if (st) st.container().style.cursor = "";
                      }}
                      onDragStart={(ev) => {
                        ev.cancelBubble = true;
                        hudInteractionActiveRef.current = true;
                        setDimLinesVisible(false);
                        const p = ev.target.getStage()?.getPointerPosition();
                        const wx = p ? canvasToMmX((p.x - stagePos.x) / scale) : anchorMm[0];
                        const wy = p ? canvasToMmY((p.y - stagePos.y) / scale, workHeightMm) : anchorMm[1];
                        textHandleDragRef.current = {
                          shapeId: activeLiveTextShape.id,
                          startPointerMm: [wx, wy],
                          startShapeX: activeLiveTextShape.x,
                          startShapeY: activeLiveTextShape.y,
                          wasAttached: isAttached,
                          preDragSnapshot: capturePreDragSnapshot(activeLiveTextShape),
                          lastCommittedPatch: null,
                        };
                      }}
                      onDragMove={(ev) => {
                        ev.cancelBubble = true;
                        const dState = textHandleDragRef.current;
                        const p = ev.target.getStage()?.getPointerPosition();
                        if (!dState || !p) return;
                        const wx = canvasToMmX((p.x - stagePos.x) / scale);
                        const wy = canvasToMmY((p.y - stagePos.y) / scale, workHeightMm);

                        const snapRad = dState.wasAttached ? 18 : 12;
                        const hit = findNearestPathTarget(
                          [wx, wy],
                          shapes,
                          layers,
                          activeLiveTextShape.id,
                          snapRad,
                        );

                        if (hit && flatPaths && flatPaths.length > 0) {
                          const nextFlip = hit.isInside;
                          const nextRev = reverse;
                          const oriented = prepareOrientedCurve(hit.subpath, nextFlip, nextRev);
                          const nextStart = roundMm(arcLenOnOrientedCurve(hit.closestPt, oriented));
                          const mapped = mapFlatTextToCurve(flatPaths, hit.subpath, {
                            startOffsetMm: nextStart,
                            normalOffsetMm: normOff,
                            flipSide: nextFlip,
                            reverse: nextRev,
                          });
                          if (mapped) {
                            const patch: Partial<VectorShape> = {
                              x: roundMm(mapped.x),
                              y: roundMm(mapped.y),
                              width: roundMm(mapped.width),
                              height: roundMm(mapped.height),
                              origWidth: roundMm(mapped.width),
                              origHeight: roundMm(mapped.height),
                              rotation: 0,
                              paths: mapped.paths,
                              textMeta: {
                                ...tm,
                                flatPaths,
                                flatWidthMm,
                                flatHeightMm,
                                attachedPathShapeId: hit.shape.id,
                                curvePath: hit.subpath,
                                pathStartOffsetMm: nextStart,
                                pathNormalOffsetMm: normOff,
                                pathFlipSide: nextFlip,
                                pathReverse: nextRev,
                              },
                            };
                            dState.wasAttached = true;
                            dState.lastCommittedPatch = patch;
                            updateShapeSilent(activeLiveTextShape.id, patch);
                            setPathSnapHighlight(hit.subpath);
                            setTextOffsetHud({
                              x: p.x + 14,
                              y: p.y - 12,
                              text: `${nextFlip ? "İç" : "Dış"} · Konum ${nextStart.toFixed(1)} mm`,
                            });
                            ev.target.position({
                              x: mmToCanvasX(mapped.anchorWorldPt[0]),
                              y: mmToCanvasY(mapped.anchorWorldPt[1], workHeightMm),
                            });
                            return;
                          }
                        }

                        // Yoldan uzağa çekildi → ayır ve düz metin olarak taşı
                        setPathSnapHighlight(null);
                        setTextOffsetHud(null);
                        if (dState.wasAttached && flatPaths && flatPaths.length > 0) {
                          const nextW = Math.max(0.5, roundMm(flatWidthMm));
                          const nextH = Math.max(0.5, roundMm(flatHeightMm));
                          const patch: Partial<VectorShape> = {
                            x: roundMm(wx),
                            y: roundMm(wy),
                            width: nextW,
                            height: nextH,
                            origWidth: nextW,
                            origHeight: nextH,
                            paths: flatPaths,
                            textMeta: {
                              ...tm,
                              flatPaths,
                              flatWidthMm,
                              flatHeightMm,
                              attachedPathShapeId: null,
                              curvePath: null,
                              pathStartOffsetMm: 0,
                              pathNormalOffsetMm: 0,
                              pathFlipSide: false,
                              pathReverse: false,
                            },
                          };
                          dState.wasAttached = false;
                          dState.lastCommittedPatch = patch;
                          updateShapeSilent(activeLiveTextShape.id, patch);
                        } else {
                          const dx = wx - dState.startPointerMm[0];
                          const dy = wy - dState.startPointerMm[1];
                          const patch: Partial<VectorShape> = {
                            x: roundMm(dState.startShapeX + dx),
                            y: roundMm(dState.startShapeY + dy),
                          };
                          dState.lastCommittedPatch = patch;
                          updateShapeSilent(activeLiveTextShape.id, patch);
                        }
                      }}
                      onDragEnd={(ev) => {
                        ev.cancelBubble = true;
                        hudInteractionActiveRef.current = false;
                        setDimLinesVisible(true);
                        setPathSnapHighlight(null);
                        setTextOffsetHud(null);
                        const dState = textHandleDragRef.current;
                        textHandleDragRef.current = null;
                        if (dState?.lastCommittedPatch) {
                          updateShapeSilent(dState.shapeId, dState.preDragSnapshot);
                          updateShape(dState.shapeId, dState.lastCommittedPatch);
                        }
                      }}
                    >
                      <Ellipse
                        radiusX={handleR}
                        radiusY={handleR}
                        fill="#FFFFFF"
                        stroke={isAttached ? "#10B981" : "#0F172A"}
                        strokeWidth={1.6 / scale}
                        shadowColor="rgba(0,0,0,0.22)"
                        shadowBlur={4 / scale}
                      />
                      <Line
                        points={[-handleR * 0.55, 0, handleR * 0.55, 0]}
                        stroke={isAttached ? "#10B981" : "#0F172A"}
                        strokeWidth={1.3 / scale}
                        listening={false}
                      />
                      <Line
                        points={[0, -handleR * 0.55, 0, handleR * 0.55]}
                        stroke={isAttached ? "#10B981" : "#0F172A"}
                        strokeWidth={1.3 / scale}
                        listening={false}
                      />
                    </Group>
                  </>
                );
              })()}
          </Layer>

          {/* LightBurn Seçim Konturu (Marching Ants: tekil '- - -', gruplu '— · — ·') */}
          <Layer
            ref={selectionAntsLayerRef}
            listening={false}
            hitGraphEnabled={false}
            visible={!materialPreviewMode}
          >
            <Shape
              listening={false}
              perfectDrawEnabled={false}
              sceneFunc={(ctx) => {
                if (
                  (!selectedAntsPaths.hasAny && previewOverlayPaths.length === 0) ||
                  liveDraggingIdsRef.current.size > 0
                ) {
                  return;
                }
                const raw = ctx._context as CanvasRenderingContext2D;
                raw.save();
                raw.lineWidth = 2.0 / scale;
                raw.lineCap = "butt";
                raw.lineJoin = "round";
                const phase = antsPhaseRef.current / scale;

                const drawSingle = (path: Path2D, brightColor: string) => {
                  raw.strokeStyle = "#0F172A";
                  raw.setLineDash([4.5 / scale, 9.5 / scale]);
                  raw.lineDashOffset = -phase;
                  raw.stroke(path);

                  raw.strokeStyle = brightColor;
                  raw.setLineDash([4.5 / scale, 9.5 / scale]);
                  raw.lineDashOffset = -(phase + 4.5 / scale);
                  raw.stroke(path);
                };

                const drawGrouped = (path: Path2D, brightColor: string) => {
                  raw.strokeStyle = brightColor;
                  raw.setLineDash([6 / scale, 3 / scale, 2 / scale, 7 / scale]);
                  raw.lineDashOffset = -phase;
                  raw.stroke(path);

                  raw.strokeStyle = "#0F172A";
                  raw.setLineDash([3 / scale, 2 / scale, 3 / scale, 10 / scale]);
                  raw.lineDashOffset = -(phase + 6 / scale);
                  raw.stroke(path);
                };

                if (selectedAntsPaths.hasSingle) {
                  drawSingle(selectedAntsPaths.single, "#FFFFFF");
                }
                if (selectedAntsPaths.hasGrouped) {
                  drawGrouped(selectedAntsPaths.grouped, "#FFFFFF");
                }
                if (selectedAntsPaths.hasLockedSingle) {
                  drawSingle(selectedAntsPaths.lockedSingle, "#F59E0B");
                }
                if (selectedAntsPaths.hasLockedGrouped) {
                  drawGrouped(selectedAntsPaths.lockedGrouped, "#F59E0B");
                }

                if (previewOverlayPaths.length > 0) {
                  const overlayPath = new Path2D();
                  for (const poly of previewOverlayPaths) {
                    if (poly.points.length < 2) continue;
                    overlayPath.moveTo(
                      mmToCanvasX(poly.points[0][0]),
                      mmToCanvasY(poly.points[0][1], workHeightMm),
                    );
                    for (let i = 1; i < poly.points.length; i++) {
                      overlayPath.lineTo(
                        mmToCanvasX(poly.points[i][0]),
                        mmToCanvasY(poly.points[i][1], workHeightMm),
                      );
                    }
                    if (poly.closed) overlayPath.closePath();
                  }
                  raw.strokeStyle = "#06B6D4";
                  raw.lineWidth = 2.0 / scale;
                  raw.setLineDash([6 / scale, 4 / scale]);
                  raw.lineDashOffset = 0;
                  raw.stroke(overlayPath);
                }

                raw.restore();
              }}
            />
          </Layer>

          {/* Canlı İş İlerleme Katmanı (Artımlı 60 FPS — Sile Sile / Boya) */}
          <Layer ref={liveJobLayerRef} listening={false} hitGraphEnabled={false}>
            {liveTrackingVisible && jobPreview && (
              <Shape
                listening={false}
                perfectDrawEnabled={false}
                shadowForStrokeEnabled={false}
                sceneFunc={(ctx) => {
                  const cache = livePathCacheRef.current;
                  const segs = jobPreview.segments;
                  const completed = physicalProgress.completedCount;
                  const partial = physicalProgress.partialSeg;
                  const sent = liveProgressIdx.sentCount;
                  const needReset =
                    cache.preview !== jobPreview ||
                    cache.alignToJob !== liveAlignEffective ||
                    cache.workW !== workWidthMm ||
                    cache.workH !== workHeightMm ||
                    cache.origin !== machineSettings.machineOrigin ||
                    completed < cache.drawnCount;

                  if (needReset) {
                    cache.preview = jobPreview;
                    cache.alignToJob = liveAlignEffective;
                    cache.workW = workWidthMm;
                    cache.workH = workHeightMm;
                    cache.origin = machineSettings.machineOrigin;
                    cache.drawnCount = 0;
                    cache.cutPath = new Path2D();
                  }

                  const endIdx = Math.min(completed, segs.length);
                  for (let i = cache.drawnCount; i < endIdx; i++) {
                    const seg = segs[i];
                    if (seg.power <= 0) continue;
                    const [x1, y1, x2, y2] = segmentToAlignedCanvasMm(
                      seg,
                      workWidthMm,
                      workHeightMm,
                      machineSettings.machineOrigin,
                      jobPreview.jobOffsetMm,
                      liveAlignEffective,
                    );
                    cache.cutPath.moveTo(mmToCanvasX(x1), mmToCanvasY(y1, workHeightMm));
                    cache.cutPath.lineTo(mmToCanvasX(x2), mmToCanvasY(y2, workHeightMm));
                  }
                  cache.drawnCount = endIdx;

                  const raw = ctx._context as CanvasRenderingContext2D;
                  raw.save();
                  raw.lineCap = "round";
                  raw.lineJoin = "round";

                  const hasPartialCut = Boolean(partial && partial.power > 0);
                  const partialPath = hasPartialCut && partial ? new Path2D() : null;
                  if (partialPath && partial) {
                    partialPath.moveTo(mmToCanvasX(partial.x1), mmToCanvasY(partial.y1, workHeightMm));
                    partialPath.lineTo(mmToCanvasX(partial.x2), mmToCanvasY(partial.y2, workHeightMm));
                  }

                  if (cache.drawnCount > 0 || partialPath) {
                    if (liveOverlayStyle === "erase") {
                      raw.globalAlpha = 0.8;
                      raw.strokeStyle = preset.colors.canvasBg;
                      raw.lineWidth = 3.2 / scale;
                      if (cache.drawnCount > 0) raw.stroke(cache.cutPath);
                      if (partialPath) raw.stroke(partialPath);

                      raw.globalAlpha = 0.35;
                      raw.strokeStyle = "#10B981";
                      raw.lineWidth = 1.0 / scale;
                      if (cache.drawnCount > 0) raw.stroke(cache.cutPath);
                      if (partialPath) raw.stroke(partialPath);
                    } else {
                      raw.globalAlpha = 0.85;
                      raw.strokeStyle = "#F97316";
                      raw.lineWidth = 2.2 / scale;
                      if (cache.drawnCount > 0) raw.stroke(cache.cutPath);
                      if (partialPath) raw.stroke(partialPath);
                    }
                  }

                  // Fiziksel lazer kafasının önündeki onaylanmış/tamponlanmış planlayıcı hareketleri
                  const sentEnd = Math.min(Math.max(sent, liveProgressIdx.ackedCount), segs.length);
                  const lookaheadStart = endIdx + (partial ? 1 : 0);
                  if (partial || sentEnd > lookaheadStart) {
                    const pendingPath = new Path2D();
                    let hasPending = false;
                    if (partial && partial.power > 0) {
                      pendingPath.moveTo(mmToCanvasX(partial.x2), mmToCanvasY(partial.y2, workHeightMm));
                      pendingPath.lineTo(mmToCanvasX(partial.remX2), mmToCanvasY(partial.remY2, workHeightMm));
                      hasPending = true;
                    }
                    for (let i = lookaheadStart; i < sentEnd; i++) {
                      const seg = segs[i];
                      if (seg.power <= 0) continue;
                      const [x1, y1, x2, y2] = segmentToAlignedCanvasMm(
                        seg,
                        workWidthMm,
                        workHeightMm,
                        machineSettings.machineOrigin,
                        jobPreview.jobOffsetMm,
                        liveAlignEffective,
                      );
                      pendingPath.moveTo(mmToCanvasX(x1), mmToCanvasY(y1, workHeightMm));
                      pendingPath.lineTo(mmToCanvasX(x2), mmToCanvasY(y2, workHeightMm));
                      hasPending = true;
                    }
                    if (hasPending) {
                      raw.globalAlpha = 0.9;
                      raw.strokeStyle = "#06B6D4";
                      raw.lineWidth = 1.4 / scale;
                      raw.setLineDash([4 / scale, 3 / scale]);
                      raw.stroke(pendingPath);
                    }
                  }
                  raw.restore();
                }}
              />
            )}
          </Layer>

          {/* Canlı Lazer Kafası Göstergesi */}
          {status.connected && (
            <Layer listening={false}>
              <Group x={laserX} y={laserY}>
                {status.spindle > 0 && (
                  <>
                    <Ellipse
                      x={0}
                      y={0}
                      radiusX={9 / scale}
                      radiusY={9 / scale}
                      fill="rgba(239, 68, 68, 0.28)"
                    />
                    <Ellipse
                      x={0}
                      y={0}
                      radiusX={2.2 / scale}
                      radiusY={2.2 / scale}
                      fill="#EF4444"
                    />
                  </>
                )}
                <Line points={[-10 / scale, 0, 10 / scale, 0]} stroke={status.spindle > 0 ? "#EF4444" : "#F59E0B"} strokeWidth={1.6 / scale} />
                <Line points={[0, -10 / scale, 0, 10 / scale]} stroke={status.spindle > 0 ? "#EF4444" : "#F59E0B"} strokeWidth={1.6 / scale} />
                <Ellipse x={0} y={0} radiusX={4 / scale} radiusY={4 / scale} stroke={status.spindle > 0 ? "#EF4444" : "#F59E0B"} strokeWidth={1.5 / scale} />
              </Group>
            </Layer>
          )}
        </Stage>

        {/* Yola metin oturtma canlı mesafe / konum rozeti */}
        {textOffsetHud && (
          <div
            className="pointer-events-none absolute top-0 left-0 z-40 px-2 py-0.5 rounded bg-panel/95 border border-emerald-500 text-[10px] font-mono text-text shadow-md whitespace-nowrap"
            style={{
              transform: `translate3d(${Math.round(Math.min(size.width - 140, Math.max(8, textOffsetHud.x)))}px, ${Math.round(Math.min(size.height - 28, Math.max(8, textOffsetHud.y)))}px, 0)`,
            }}
          >
            {textOffsetHud.text}
          </div>
        )}

        {/* Desen Gezdirme Modu Üst Bandı */}
        {patternPanMode && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 rounded-full border border-emerald-500 bg-panel/95 shadow-xl px-3.5 py-1.5 flex items-center gap-2.5 text-xs text-text">
            <span className="font-semibold text-emerald-600">Desen Gezdirme</span>
            <span className="text-muted">Şeklin içinde sürükleyerek deseni konumlandırın · Esc: Çık</span>
            <button
              type="button"
              onClick={() => setPatternPanMode(false)}
              className="h-6 px-2.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
            >
              Bitir
            </button>
          </div>
        )}

        {/* Tuval Üzerinde Doğrudan Canlı Metin Düzenleyici */}
        {inlineTextShape && inlineTextShape.textMeta && (() => {
          const left = worldMmToViewportX(inlineTextShape.x, stagePos.x, scale);
          const top = worldMmToViewportY(inlineTextShape.y + inlineTextShape.height, stagePos.y, scale, workHeightMm);
          const boxW = Math.max(120, inlineTextShape.width * PX_PER_MM * scale);
          const clampedLeft = Math.min(Math.max(8, left), Math.max(8, size.width - Math.max(220, boxW)));
          const clampedTop = Math.min(Math.max(8, top - 46), Math.max(8, size.height - 96));
          return (
            <div
              className="absolute z-40 rounded-lg border-2 border-emerald-500 bg-panel/95 shadow-xl p-1.5 flex items-start gap-1.5"
              style={{ left: clampedLeft, top: clampedTop, minWidth: 220 }}
              onMouseDown={(ev) => ev.stopPropagation()}
            >
              <textarea
                ref={inlineInputRef}
                rows={Math.min(4, Math.max(1, inlineTextDraft.split("\n").length))}
                value={inlineTextDraft}
                onChange={(ev) => {
                  const val = ev.target.value;
                  setInlineTextDraft(val);
                  applyInlineTextUpdate(inlineTextShape, val);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === "Escape") {
                    ev.preventDefault();
                    setInlineTextId(null);
                  } else if (ev.key === "Enter" && !ev.shiftKey) {
                    ev.preventDefault();
                    setInlineTextId(null);
                  }
                }}
                className="flex-1 min-w-[140px] bg-bg border border-border rounded px-2 py-1 text-xs text-text focus:outline-none focus:border-emerald-500 resize-none"
                placeholder="Metin yazın..."
              />
              <div className="flex flex-col gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setInlineTextId(null)}
                  className="h-6 px-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-semibold"
                >
                  Tamam
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = inlineTextShape.id;
                    setInlineTextId(null);
                    openTextEditorForShape(id);
                  }}
                  className="h-6 px-2 rounded border border-border bg-surface hover:border-accent text-[10px] text-text"
                >
                  Gelişmiş…
                </button>
              </div>
            </div>
          );
        })()}

        {/* Seçili nesne ölçü çizgileri (W / H) */}
        {!materialPreviewMode &&
          activeTool === "select" &&
          rulerSelectionBounds &&
          (() => {
            const leftPx = worldMmToViewportX(rulerSelectionBounds.minX, stagePos.x, scale);
            const rightPx = worldMmToViewportX(rulerSelectionBounds.maxX, stagePos.x, scale);
            const topPx = worldMmToViewportY(
              rulerSelectionBounds.maxY,
              stagePos.y,
              scale,
              workHeightMm,
            );
            const bottomPx = worldMmToViewportY(
              rulerSelectionBounds.minY,
              stagePos.y,
              scale,
              workHeightMm,
            );
            const wMm = Math.max(0, rulerSelectionBounds.maxX - rulerSelectionBounds.minX);
            const hMm = Math.max(0, rulerSelectionBounds.maxY - rulerSelectionBounds.minY);
            const offset = 16;
            const tick = 4;
            const extGap = 4;
            const extOver = 4;
            const wLineY = bottomPx + offset;
            const hLineX = leftPx - offset;
            const showW =
              rightPx >= -40 &&
              leftPx <= size.width + 40 &&
              wLineY >= -40 &&
              wLineY <= size.height + 40;
            const showH =
              bottomPx >= -40 &&
              topPx <= size.height + 40 &&
              hLineX >= -40 &&
              hLineX <= size.width + 40;
            if (!showW && !showH) return null;
            return (
              <div
                ref={dimLinesOverlayRef}
                className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
                style={{ opacity: 1 }}
              >
                <svg className="absolute inset-0 w-full h-full overflow-visible">
                  {showW && (
                    <g stroke={effectiveAccent} strokeWidth={1.25} fill="none">
                      <line
                        x1={leftPx}
                        y1={bottomPx + extGap}
                        x2={leftPx}
                        y2={wLineY + extOver}
                        strokeOpacity={0.45}
                      />
                      <line
                        x1={rightPx}
                        y1={bottomPx + extGap}
                        x2={rightPx}
                        y2={wLineY + extOver}
                        strokeOpacity={0.45}
                      />
                      <line x1={leftPx} y1={wLineY} x2={rightPx} y2={wLineY} />
                      <line x1={leftPx} y1={wLineY - tick} x2={leftPx} y2={wLineY + tick} />
                      <line x1={rightPx} y1={wLineY - tick} x2={rightPx} y2={wLineY + tick} />
                    </g>
                  )}
                  {showH && (
                    <g stroke={effectiveAccent} strokeWidth={1.25} fill="none">
                      <line
                        x1={leftPx - extGap}
                        y1={topPx}
                        x2={hLineX - extOver}
                        y2={topPx}
                        strokeOpacity={0.45}
                      />
                      <line
                        x1={leftPx - extGap}
                        y1={bottomPx}
                        x2={hLineX - extOver}
                        y2={bottomPx}
                        strokeOpacity={0.45}
                      />
                      <line x1={hLineX} y1={topPx} x2={hLineX} y2={bottomPx} />
                      <line x1={hLineX - tick} y1={topPx} x2={hLineX + tick} y2={topPx} />
                      <line x1={hLineX - tick} y1={bottomPx} x2={hLineX + tick} y2={bottomPx} />
                    </g>
                  )}
                </svg>
                {showW && (
                  <div
                    className="absolute px-1.5 py-0.5 rounded bg-panel/95 border border-border text-[10px] font-mono tabular-nums text-text shadow-sm whitespace-nowrap leading-none"
                    style={{
                      left: (leftPx + rightPx) / 2,
                      top: wLineY + 5,
                      transform: "translateX(-50%)",
                    }}
                  >
                    <span className="text-accent font-semibold mr-1">W</span>
                    {wMm.toFixed(2)} mm
                  </div>
                )}
                {showH && (
                  <div
                    className="absolute px-1.5 py-0.5 rounded bg-panel/95 border border-border text-[10px] font-mono tabular-nums text-text shadow-sm whitespace-nowrap leading-none"
                    style={{
                      left: hLineX - 6,
                      top: (topPx + bottomPx) / 2,
                      transform: "translate(-100%, -50%)",
                    }}
                  >
                    <span className="text-accent font-semibold mr-1">H</span>
                    {hMm.toFixed(2)} mm
                  </div>
                )}
              </div>
            );
          })()}

        {/* İmleç / sürükleme / boyutlandırma koordinat ve boyut kartı (60 FPS DOM ref) */}
        <div
          ref={hudCardRef}
          className="pointer-events-none absolute top-0 left-0 z-30 rounded-md bg-panel/95 border border-border shadow-lg px-2 py-1 text-[10px] font-mono tabular-nums text-text whitespace-nowrap will-change-transform"
          style={{ opacity: 0, transform: "translate3d(-9999px, -9999px, 0)" }}
        >
          <div className="grid grid-cols-2 gap-x-2.5 gap-y-0.5 items-center leading-tight">
            <div>
              <span className="text-accent font-semibold mr-1">X</span>
              <span ref={hudXRef}>0.0 mm</span>
            </div>
            <div>
              <span className="text-accent font-semibold mr-1">Y</span>
              <span ref={hudYRef}>0.0 mm</span>
            </div>
            <div>
              <span className="text-muted font-semibold mr-1">W</span>
              <span ref={hudWRef}>0.0 mm</span>
            </div>
            <div>
              <span className="text-muted font-semibold mr-1">H</span>
              <span ref={hudHRef}>0.0 mm</span>
            </div>
          </div>
          <div
            ref={hudExtraRef}
            className="mt-0.5 pt-0.5 border-t border-border/60 text-accent font-semibold text-center leading-tight"
            style={{ display: "none" }}
          />
        </div>

        {/* Cetvelden sürüklenerek oluşturulan kılavuz önizlemesi */}
        {draggingNewGuide && !draggingNewGuide.overRuler && (
          <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
            {draggingNewGuide.axis === "xy" ? (
              <>
                <div
                  className="absolute top-0 bottom-0 border-l border-dashed border-cyan-400"
                  style={{ left: draggingNewGuide.viewportPxX }}
                />
                <div
                  className="absolute left-0 right-0 border-t border-dashed border-cyan-400"
                  style={{ top: draggingNewGuide.viewportPxY }}
                />
                <div
                  className="absolute w-2 h-2 -ml-1 -mt-1 rounded-full bg-cyan-400"
                  style={{ left: draggingNewGuide.viewportPxX, top: draggingNewGuide.viewportPxY }}
                />
                <div
                  className="absolute rounded bg-panel/95 border border-cyan-400 px-1.5 py-0.5 text-[10px] font-mono text-text shadow whitespace-nowrap"
                  style={{
                    left: Math.min(size.width - 140, Math.max(4, draggingNewGuide.viewportPxX + 8)),
                    top: Math.min(size.height - 28, Math.max(4, draggingNewGuide.viewportPxY + 8)),
                  }}
                >
                  X {formatRulerLabel(worldToDisplayCoord(draggingNewGuide.worldMmX, workWidthMm, originFlipX))} · Y {formatRulerLabel(worldToDisplayCoord(draggingNewGuide.worldMmY, workHeightMm, originFlipY))} mm
                </div>
              </>
            ) : draggingNewGuide.axis === "x" ? (
              <>
                <div
                  className="absolute top-0 bottom-0 border-l border-dashed border-cyan-400"
                  style={{ left: draggingNewGuide.viewportPx }}
                />
                <div
                  className="absolute top-2 rounded bg-panel/95 border border-cyan-400 px-1.5 py-0.5 text-[10px] font-mono text-text shadow"
                  style={{ left: Math.min(size.width - 70, Math.max(4, draggingNewGuide.viewportPx + 6)) }}
                >
                  X {formatRulerLabel(worldToDisplayCoord(draggingNewGuide.worldMm, workWidthMm, originFlipX))} mm
                </div>
              </>
            ) : (
              <>
                <div
                  className="absolute left-0 right-0 border-t border-dashed border-cyan-400"
                  style={{ top: draggingNewGuide.viewportPx }}
                />
                <div
                  className="absolute left-2 rounded bg-panel/95 border border-cyan-400 px-1.5 py-0.5 text-[10px] font-mono text-text shadow"
                  style={{ top: Math.min(size.height - 26, Math.max(4, draggingNewGuide.viewportPx + 6)) }}
                >
                  Y {formatRulerLabel(worldToDisplayCoord(draggingNewGuide.worldMm, workHeightMm, originFlipY))} mm
                </div>
              </>
            )}
          </div>
        )}

        {/* Kılavuz çizgisi hassas konum düzenleme penceresi (çift tıklama) */}
        {editingGuide && (
          <div
            className="absolute z-40 rounded-lg border border-border bg-panel shadow-xl p-2 flex items-center gap-1.5 text-[11px]"
            style={{
              left: Math.min(Math.max(8, editingGuide.x), Math.max(8, size.width - 230)),
              top: Math.min(Math.max(8, editingGuide.y), Math.max(8, size.height - 46)),
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <span className="font-mono font-semibold text-cyan-500">
              {editingGuide.axis.toUpperCase()}
            </span>
            <input
              type="number"
              step="0.1"
              autoFocus
              value={editingGuide.draft}
              onChange={(e) =>
                setEditingGuide((prev) => (prev ? { ...prev, draft: e.target.value } : null))
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setEditingGuide(null);
                } else if (e.key === "Enter") {
                  const parsed = Number(editingGuide.draft);
                  if (Number.isFinite(parsed)) {
                    const worldMm =
                      editingGuide.axis === "x"
                        ? displayToWorldCoord(parsed, workWidthMm, originFlipX)
                        : displayToWorldCoord(parsed, workHeightMm, originFlipY);
                    updateGuide(editingGuide.id, worldMm);
                  }
                  setEditingGuide(null);
                }
              }}
              className="w-16 h-6 px-1.5 rounded bg-bg border border-border font-mono text-right text-text"
            />
            <span className="text-[10px] text-muted">mm</span>
            <button
              type="button"
              onClick={() => {
                const parsed = Number(editingGuide.draft);
                if (Number.isFinite(parsed)) {
                  const worldMm =
                    editingGuide.axis === "x"
                      ? displayToWorldCoord(parsed, workWidthMm, originFlipX)
                      : displayToWorldCoord(parsed, workHeightMm, originFlipY);
                  updateGuide(editingGuide.id, worldMm);
                }
                setEditingGuide(null);
              }}
              className="h-6 px-2 rounded bg-accent text-white font-medium text-[10px]"
            >
              Tamam
            </button>
            <button
              type="button"
              onClick={() => {
                removeGuide(editingGuide.id);
                setEditingGuide(null);
              }}
              className="h-6 px-1.5 rounded border border-border bg-surface hover:border-danger text-danger text-[10px]"
            >
              Sil
            </button>
          </div>
        )}

        {liveTrackingVisible && jobPreview ? (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-2.5 py-1 rounded-full bg-panel/95 border border-accent/70 text-[11px] text-text shadow-md flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${
                streamProgress.active ? "bg-emerald-500 animate-pulse" : "bg-muted"
              }`}
            />
            <span className="font-mono font-semibold">%{streamProgress.percent.toFixed(1)}</span>
            <span className="font-mono text-muted">
              {streamProgress.acked_lines.toLocaleString("tr-TR")}/
              {streamProgress.total_lines.toLocaleString("tr-TR")} satır
            </span>
            {streamProgress.active && jobPreview.summary.estimatedDurationSec > 0 && (
              <span className="font-mono text-muted">
                · Kalan ~
                {formatDuration(
                  Math.max(
                    0,
                    jobPreview.summary.estimatedDurationSec * (1 - streamProgress.percent / 100),
                  ),
                )}
              </span>
            )}
            <button
              type="button"
              onClick={() => setLiveOverlayStyle((v) => (v === "erase" ? "burn" : "erase"))}
              title="Canlı iz stilini değiştir (Sile Sile / Boya)"
              className="px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface text-[10px]"
            >
              {liveOverlayStyle === "erase" ? "Sile Sile" : "Boya"}
            </button>
            <button
              type="button"
              onClick={() => setLiveAlignToJob((v) => !v)}
              title="İmleç ve izi tuvaldeki işin üstüne veya ham makine koordinatına hizala"
              className={`px-1.5 py-0.5 rounded border text-[10px] ${
                liveAlignToJob
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-border bg-bg text-muted hover:text-text"
              }`}
            >
              {liveAlignToJob ? "İş Üstü" : "Makine"}
            </button>
            {!streamProgress.active && (
              <button
                type="button"
                onClick={() => setShowLiveTrail(false)}
                className="px-1.5 py-0.5 rounded border border-border bg-bg hover:bg-surface text-[10px] text-muted hover:text-text"
              >
                Temizle
              </button>
            )}
          </div>
        ) : null}

        {materialPreviewMode && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 px-2.5 py-1 rounded-full bg-panel/95 border border-accent/60 text-[11px] text-text shadow-lg flex items-center gap-2">
            <span
              className="w-3 h-3 rounded-sm border border-border shrink-0"
              style={{ backgroundColor: workspaceMaterial.colorHex }}
            />
            <span className="font-semibold whitespace-nowrap">
              {workspaceMaterial.name} · {Math.round(matBounds.width)}×{Math.round(matBounds.height)} mm
            </span>
            {proofCutInfo.hasCutBoundary && (
              <div className="flex items-center p-0.5 rounded-full border border-border bg-bg">
                <button
                  type="button"
                  onClick={() => setProofTrimWaste(true)}
                  className={`h-5 px-2 rounded-full text-[10px] font-medium transition-colors ${
                    proofTrimWaste
                      ? "bg-accent text-white"
                      : "text-muted hover:text-text"
                  }`}
                >
                  Kesilmiş
                </button>
                <button
                  type="button"
                  onClick={() => setProofTrimWaste(false)}
                  className={`h-5 px-2 rounded-full text-[10px] font-medium transition-colors ${
                    !proofTrimWaste
                      ? "bg-accent text-white"
                      : "text-muted hover:text-text"
                  }`}
                >
                  Tam Sayfa
                </button>
              </div>
            )}
            {machineSettings.vinyl?.mirrorHorizontal && (
              <button
                type="button"
                onClick={() => setMaterialPreviewFlipH(!materialPreviewFlipH)}
                className={`h-6 px-2 rounded-full border text-[10px] font-medium flex items-center gap-1 ${
                  materialPreviewFlipH
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border bg-bg text-muted hover:text-text"
                }`}
              >
                <FlipHorizontal2 className="w-3 h-3" />
                <span>{materialPreviewFlipH ? "Ütülenmiş (Düz)" : "Kesim (Ayna)"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  const stage = stageRef.current;
                  if (!stage) return;
                  const path = await save({
                    title: "Malzeme Önizleme PNG Kaydet",
                    defaultPath: "cutcore-onizleme.png",
                    filters: [{ name: "PNG Görsel", extensions: ["png"] }],
                  });
                  if (!path) return;
                  let exportBounds: MaterialBoundsMm = clampedMatBounds ?? {
                    minX: 0,
                    minY: 0,
                    maxX: workWidthMm,
                    maxY: workHeightMm,
                    width: workWidthMm,
                    height: workHeightMm,
                  };
                  if (useCutoutMask && clampedMatBounds) {
                    const selB = getSelectionBounds(proofCutInfo.outerShapes);
                    if (selB) {
                      const padMm = 6;
                      const padded: MaterialBoundsMm = {
                        minX: selB.minX - padMm,
                        minY: selB.minY - padMm,
                        maxX: selB.maxX + padMm,
                        maxY: selB.maxY + padMm,
                        width: selB.maxX - selB.minX + padMm * 2,
                        height: selB.maxY - selB.minY + padMm * 2,
                      };
                      const tight = intersectBoundsMm(padded, clampedMatBounds);
                      if (tight) exportBounds = tight;
                    }
                  }
                  const targetX = mmToCanvasX(exportBounds.minX);
                  const targetY = mmToCanvasY(exportBounds.maxY, workHeightMm);
                  const targetW = exportBounds.width * PX_PER_MM;
                  const targetH = exportBounds.height * PX_PER_MM;
                  const prevPos = stage.position();
                  const prevScaleX = stage.scaleX();
                  const prevScaleY = stage.scaleY();
                  try {
                    const fitScale = Math.min(
                      Math.max(0.1, (size.width - 24) / Math.max(1, targetW)),
                      Math.max(0.1, (size.height - 24) / Math.max(1, targetH)),
                    );
                    const cropX = (size.width - targetW * fitScale) / 2;
                    const cropY = (size.height - targetH * fitScale) / 2;
                    stage.position({
                      x: cropX - targetX * fitScale,
                      y: cropY - targetY * fitScale,
                    });
                    stage.scale({ x: fitScale, y: fitScale });
                    stage.batchDraw();
                    const dataUrl = stage.toDataURL({
                      x: cropX,
                      y: cropY,
                      width: targetW * fitScale,
                      height: targetH * fitScale,
                      pixelRatio: 2,
                      mimeType: "image/png",
                    });
                    await tauriApi.saveBase64PngFile(path, dataUrl);
                    pushToast("success", "Malzeme önizlemesi PNG olarak kaydedildi.");
                  } catch (err) {
                    pushToast("error", `Önizleme PNG hatası: ${errorToText(err)}`);
                  } finally {
                    stage.position(prevPos);
                    stage.scale({ x: prevScaleX, y: prevScaleY });
                    stage.batchDraw();
                  }
                })();
              }}
              className="h-6 px-2 rounded-full border border-border bg-bg hover:border-accent text-[10px] text-text flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>PNG Kaydet</span>
            </button>
            <button
              type="button"
              onClick={() => setMaterialPreviewMode(false)}
              className="h-6 px-2 rounded-full bg-accent text-white text-[10px] font-semibold"
            >
              Tasarım (Esc)
            </button>
          </div>
        )}

        <div className="absolute top-3 right-3 flex items-center gap-1.5">
          <div
            className="h-8 p-0.5 rounded bg-panel/90 border border-border flex items-center gap-0.5 shadow-sm"
            title="Tuval görünüm modu (Alt+Shift+W)"
          >
            {(
              [
                { id: "wireframe", label: "Tel Kafes" },
                { id: "filled_smooth", label: "Dolu" },
                { id: "filled_solid", label: "Opak" },
              ] as const
            ).map((opt) => {
              const active = !materialPreviewMode && renderMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    if (materialPreviewMode) setMaterialPreviewMode(false);
                    setAppSettings({ canvasRenderMode: opt.id });
                  }}
                  className={`h-7 px-2 rounded text-[11px] transition-colors ${
                    active
                      ? "bg-accent text-white font-medium"
                      : "text-muted hover:text-text hover:bg-surface"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMaterialPreviewMode(!materialPreviewMode)}
              title="Malzeme üzerinde canlı önizleme (Proof)"
              className={`h-7 px-2 rounded text-[11px] flex items-center gap-1 transition-colors ${
                materialPreviewMode
                  ? "bg-emerald-600 text-white font-medium"
                  : "text-muted hover:text-text hover:bg-surface"
              }`}
            >
              <Eye className="w-3 h-3" />
              <span>Önizleme</span>
            </button>
          </div>
          <button
            type="button"
            disabled={selectedShapeIds.length === 0}
            onClick={() => fitSelection(size.width, size.height)}
            title="Seçili nesneye yakınlaş (Ctrl+Shift+0)"
            className="h-8 px-2.5 rounded bg-panel/90 hover:bg-surface disabled:opacity-40 border border-border text-xs text-text flex items-center gap-1.5 shadow-sm"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>Seçim</span>
          </button>
          <button
            type="button"
            onClick={() => fitView(size.width, size.height)}
            title="Çalışma alanını ekrana sığdır (Ctrl+0) · Seçime sığdır (Ctrl+Shift+0)"
            className="h-8 px-2.5 rounded bg-panel/90 hover:bg-surface border border-border text-xs text-text flex items-center gap-1.5 shadow-sm"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Sığdır</span>
          </button>
        </div>

        {/* Yüzer Endüstriyel Acil Durdur (Panik) Butonu */}
        {(caps.grblDirectControls || status.connected) && (
          <div className="absolute bottom-4 right-4 z-20">
            {status.connected &&
              (status.state.toLowerCase() === "run" || status.state.toLowerCase() === "alarm") && (
                <span className="pointer-events-none absolute -inset-1.5 rounded-full bg-red-500/45 animate-pulse" />
              )}
            <button
              type="button"
              disabled={!status.connected}
              aria-label="Acil Durdur"
              title="ACİL DURDUR / Soft Reset (\x18)"
              onClick={() => {
                void tauriApi
                  .emergencyStop()
                  .then(() =>
                    pushToast("warning", "Acil durdurma (\\x18 Soft Reset) gönderildi."),
                  )
                  .catch((err) =>
                    pushToast("error", `Acil durdurma hatası: ${errorToText(err)}`),
                  );
              }}
              className={`relative w-14 h-14 p-1 rounded-full bg-amber-400/90 border-2 border-neutral-900 shadow-[0_6px_22px_rgba(0,0,0,0.55)] transition-all ${
                status.connected
                  ? "hover:scale-105 active:scale-95 cursor-pointer"
                  : "opacity-45 grayscale-[35%] cursor-not-allowed"
              }`}
            >
              <span className="w-full h-full rounded-full bg-gradient-to-b from-red-500 via-red-600 to-red-800 border border-red-300/60 shadow-[inset_0_2px_3px_rgba(255,255,255,0.4),0_2px_6px_rgba(127,29,29,0.8)] hover:from-red-400 hover:to-red-700 text-white flex flex-col items-center justify-center leading-none">
                <OctagonX className="w-5 h-5" />
                <span className="text-[8px] font-extrabold tracking-wider mt-0.5">
                  {appSettings.language === "en" ? "STOP" : "ACİL"}
                </span>
              </span>
            </button>
          </div>
        )}

        {/* Düğüm & Kenar Sağ Tık Bağlam Menüsü (CorelDRAW / LightBurn) */}
        {nodeCtxMenu && (() => {
          const vec = shapes.find(
            (s) => s.id === nodeCtxMenu.shapeId && s.type === "vector",
          ) as VectorShape | undefined;
          if (!vec) return null;
          const worldPolys = shapeToWorldPolylines(vec);
          const poly = worldPolys[nodeCtxMenu.pathIdx];
          if (!poly) return null;
          const closeMenu = () => setNodeCtxMenu(null);
          const menuBtn =
            "w-full px-3 py-1.5 text-left text-xs text-text hover:bg-accent/15 hover:text-accent flex items-center justify-between gap-3";
          const sep = <div className="my-1 border-t border-border/70" />;
          const nodes = ensureBezierNodes(poly);

          const applyNodes = (nextNodes: BezierAnchor[], nextActive?: number, msg?: string) => {
            const sub = rebuildSubpathFromBezier(nextNodes, poly.closed, poly.customStart);
            const nextPolys = worldPolys.map((p, i) => (i === nodeCtxMenu.pathIdx ? sub : p));
            updateVectorPaths(vec.id, nextPolys);
            if (nextActive !== undefined) {
              setActiveNode({ pathIdx: nodeCtxMenu.pathIdx, ptIdx: nextActive });
              setSelectedNodes([{ pathIdx: nodeCtxMenu.pathIdx, ptIdx: nextActive }]);
            }
            if (msg) pushToast("info", msg);
          };

          const menuW = 248;
          const menuH = nodeCtxMenu.kind === "node" ? 410 : 210;

          return (
            <>
              <div
                className="absolute inset-0 z-30"
                onClick={closeMenu}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  closeMenu();
                }}
              />
              <div
                style={{
                  left: Math.max(8, Math.min(size.width - menuW - 8, nodeCtxMenu.x)),
                  top: Math.max(8, Math.min(size.height - menuH - 8, nodeCtxMenu.y)),
                  width: menuW,
                }}
                className="absolute z-40 rounded-lg bg-panel border border-border shadow-2xl py-1 overflow-hidden text-xs"
              >
                {nodeCtxMenu.kind === "node" ? (() => {
                  const ptIdx = nodeCtxMenu.ptIdx;
                  const anchor = nodes[ptIdx];
                  if (!anchor) return null;
                  const existingTabIdx = (vec.manualTabs ?? []).findIndex(
                    ([tx, ty]) => Math.hypot(tx - anchor.x, ty - anchor.y) < 1.5,
                  );
                  const cornerR = Math.max(
                    0.05,
                    Number(nodeCornerSizeDraft.replace(",", ".")) || 2,
                  );
                  return (
                    <>
                      <div className="px-3 py-1 text-[10px] font-semibold text-muted uppercase tracking-wide flex items-center justify-between">
                        <span>Düğüm #{ptIdx + 1}</span>
                        <span className="font-mono text-accent">
                          {anchor.mode === "smooth"
                            ? "Smooth"
                            : anchor.mode === "symmetric"
                              ? "Simetrik"
                              : "Cusp"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          applyNodes(setNodeMode(nodes, poly.closed, ptIdx, "smooth"), ptIdx, "Yumuşak düğüm (Smooth Bézier).");
                        }}
                      >
                        <span>Yumuşak Düğüm (Smooth)</span>
                        <span className="text-[10px] font-mono text-muted">S</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          applyNodes(setNodeMode(nodes, poly.closed, ptIdx, "symmetric"), ptIdx, "Simetrik düğüm.");
                        }}
                      >
                        <span>Simetrik Düğüm</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          applyNodes(setNodeMode(nodes, poly.closed, ptIdx, "cusp"), ptIdx, "Keskin köşe düğümü (Cusp).");
                        }}
                      >
                        <span>Keskin Köşe (Cusp)</span>
                        <span className="text-[10px] font-mono text-muted">C</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          applyNodes(resetNodeHandles(nodes, ptIdx), ptIdx, "Kontrol kolları sıfırlandı.");
                        }}
                      >
                        <span>Kolları Sıfırla (Sivri Köşe)</span>
                      </button>

                      <div className="px-3 py-1.5 flex items-center gap-1.5">
                        <span className="text-[10px] text-muted shrink-0">R/Pah:</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={nodeCornerSizeDraft}
                          onChange={(e) => setNodeCornerSizeDraft(e.target.value)}
                          className="w-12 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[11px] text-text"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            closeMenu();
                            const res = filletOrChamferNode(nodes, poly.closed, ptIdx, cornerR, "fillet");
                            if (res) applyNodes(res, ptIdx, `Köşe yuvarlatıldı (R=${cornerR} mm).`);
                            else pushToast("warning", "Bu düğümde Fillet uygulanamadı.");
                          }}
                          className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent text-[10px] text-text"
                        >
                          Fillet
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            closeMenu();
                            const res = filletOrChamferNode(nodes, poly.closed, ptIdx, cornerR, "chamfer");
                            if (res) applyNodes(res, ptIdx, `Pah kırıldı (${cornerR} mm).`);
                            else pushToast("warning", "Bu düğümde Pah uygulanamadı.");
                          }}
                          className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent text-[10px] text-text"
                        >
                          Pah
                        </button>
                      </div>

                      {sep}
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          const split = breakSubpathAtNode(poly, ptIdx);
                          const nextPolys = [...worldPolys];
                          nextPolys.splice(nodeCtxMenu.pathIdx, 1, ...split);
                          updateVectorPaths(vec.id, nextPolys);
                          setActiveNode(null);
                          setSelectedNodes([]);
                          pushToast("info", "Yol bu düğümden kırıldı.");
                        }}
                      >
                        <span>Yolu Böl / Kır (Break)</span>
                        <span className="text-[10px] font-mono text-muted">B</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          const joined = joinSelectedNodesOrClose(
                            worldPolys,
                            { pathIdx: nodeCtxMenu.pathIdx, ptIdx },
                            secondaryNode,
                          );
                          if (joined) {
                            updateVectorPaths(vec.id, joined.paths);
                            setSecondaryNode(null);
                            pushToast("success", joined.message);
                          } else {
                            pushToast("info", "Birleştirmek için açık uç veya 2 düğüm seçin.");
                          }
                        }}
                      >
                        <span>Birleştir / Kapat (Join)</span>
                        <span className="text-[10px] font-mono text-muted">J</span>
                      </button>

                      {sep}
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          const nextPolys = worldPolys.map((p, i) =>
                            i === nodeCtxMenu.pathIdx ? setStartNodeOnSubpath(p, ptIdx) : p,
                          );
                          updateVectorPaths(vec.id, nextPolys);
                          setActiveNode({ pathIdx: nodeCtxMenu.pathIdx, ptIdx: 0 });
                          setSelectedNodes([{ pathIdx: nodeCtxMenu.pathIdx, ptIdx: 0 }]);
                          pushToast("info", "Kesim başlangıç noktası güncellendi.");
                        }}
                      >
                        <span>Başlangıç Noktası Yap</span>
                        <span className="text-[10px] font-mono text-muted">O</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          reverseShapePathDirection(vec.id, nodeCtxMenu.pathIdx);
                        }}
                      >
                        <span>Kesim Yönünü Ters Çevir</span>
                      </button>
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          const curTabs = vec.manualTabs ?? [];
                          const nextTabs =
                            existingTabIdx >= 0
                              ? curTabs.filter((_, i) => i !== existingTabIdx)
                              : [...curTabs, [anchor.x, anchor.y] as Pt];
                          updateShape(vec.id, { manualTabs: nextTabs });
                          pushToast(
                            "info",
                            existingTabIdx >= 0
                              ? "Tutucu köprü (Tab) kaldırıldı."
                              : "Bu düğüme tutucu köprü (Tab) eklendi.",
                          );
                        }}
                      >
                        <span>
                          {existingTabIdx >= 0 ? "Köprü (Tab) Kaldır" : "Köprü (Tab) Ekle"}
                        </span>
                      </button>

                      {sep}
                      <div className="px-3 py-1.5 flex items-center gap-1">
                        <span className="text-[10px] text-muted">X:</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={nodeCoordXDraft}
                          onChange={(e) => setNodeCoordXDraft(e.target.value)}
                          className="w-14 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[10px] text-text"
                        />
                        <span className="text-[10px] text-muted">Y:</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={nodeCoordYDraft}
                          onChange={(e) => setNodeCoordYDraft(e.target.value)}
                          className="w-14 h-6 bg-bg border border-border rounded px-1 text-right font-mono text-[10px] text-text"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const mx = Number(nodeCoordXDraft.replace(",", "."));
                            const my = Number(nodeCoordYDraft.replace(",", "."));
                            if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
                            const [cx, cy] = machineToCanvasMm(
                              mx,
                              my,
                              workWidthMm,
                              workHeightMm,
                              machineSettings.machineOrigin,
                            );
                            closeMenu();
                            const nextNodes = nodes.map((a, i) =>
                              i === ptIdx ? { ...a, x: cx, y: cy } : a,
                            );
                            applyNodes(nextNodes, ptIdx, `Düğüm (${mx.toFixed(1)}, ${my.toFixed(1)}) konumuna taşındı.`);
                          }}
                          className="h-6 px-2 rounded bg-accent text-white text-[10px] font-medium"
                        >
                          Taşı
                        </button>
                      </div>

                      {selectedNodes.length >= 2 && (
                        <div className="px-3 pb-1.5 flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              closeMenu();
                              const nextPolys = alignSelectedNodes(worldPolys, selectedNodes, "y");
                              updateVectorPaths(vec.id, nextPolys);
                              pushToast("info", "Seçili düğümler yatay hizalandı.");
                            }}
                            className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent text-[10px] text-text"
                          >
                            Yatay Hizala
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              closeMenu();
                              const nextPolys = alignSelectedNodes(worldPolys, selectedNodes, "x");
                              updateVectorPaths(vec.id, nextPolys);
                              pushToast("info", "Seçili düğümler dikey hizalandı.");
                            }}
                            className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent text-[10px] text-text"
                          >
                            Dikey Hizala
                          </button>
                        </div>
                      )}

                      {sep}
                      <button
                        type="button"
                        className="w-full px-3 py-1.5 text-left text-xs text-danger hover:bg-danger/15 flex items-center justify-between"
                        onClick={() => {
                          closeMenu();
                          const delSet = new Set(
                            selectedNodes
                              .filter((sn) => sn.pathIdx === nodeCtxMenu.pathIdx)
                              .map((sn) => sn.ptIdx),
                          );
                          delSet.add(ptIdx);
                          const res = deleteNodesFromSubpath(poly, delSet);
                          if (res) {
                            const nextPolys = worldPolys.map((p, i) =>
                              i === nodeCtxMenu.pathIdx ? res : p,
                            );
                            updateVectorPaths(vec.id, nextPolys);
                            setActiveNode(null);
                            setSelectedNodes([]);
                          } else {
                            pushToast("warning", "Minimum düğüm sayısının altına inilemez.");
                          }
                        }}
                      >
                        <span>Düğümü Sil</span>
                        <span className="text-[10px] font-mono opacity-80">D</span>
                      </button>
                    </>
                  );
                })() : (
                  <>
                    <div className="px-3 py-1 text-[10px] font-semibold text-muted uppercase tracking-wide">
                      Kenar / Segment #{nodeCtxMenu.segIdx + 1}
                    </div>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        const { nodes: nextNodes, insertedIdx } = insertNodeOnBezierSegment(
                          nodes,
                          poly.closed,
                          nodeCtxMenu.segIdx,
                          nodeCtxMenu.t,
                        );
                        applyNodes(nextNodes, insertedIdx, "Kenara yeni düğüm eklendi.");
                      }}
                    >
                      <span>Buraya Düğüm Ekle</span>
                      <span className="text-[10px] font-mono text-muted">I</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        applyNodes(
                          convertSegmentToCurve(nodes, poly.closed, nodeCtxMenu.segIdx),
                          nodeCtxMenu.segIdx,
                          "Kenar eğriye (Bézier) çevrildi.",
                        );
                      }}
                    >
                      <span>Eğriye Çevir (Bézier)</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        applyNodes(
                          convertSegmentToLine(nodes, poly.closed, nodeCtxMenu.segIdx),
                          nodeCtxMenu.segIdx,
                          "Kenar doğruya (Line) çevrildi.",
                        );
                      }}
                    >
                      <span>Doğruya Çevir (Line)</span>
                    </button>
                    {sep}
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        void tauriApi
                          .trimOrExtendSegment({
                            allPaths: worldPolys,
                            targetPathIdx: nodeCtxMenu.pathIdx,
                            targetSegIdx: nodeCtxMenu.segIdx,
                            clickPt: nodeCtxMenu.point,
                            mode: "trim",
                          })
                          .then((res) => {
                            updateVectorPaths(vec.id, res);
                            pushToast("info", "Segment budandı (Trim).");
                          })
                          .catch((err) => pushToast("warning", errorToText(err)));
                      }}
                    >
                      <span>Segmenti Buda (Trim)</span>
                      <span className="text-[10px] font-mono text-muted">T</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        void tauriApi
                          .trimOrExtendSegment({
                            allPaths: worldPolys,
                            targetPathIdx: nodeCtxMenu.pathIdx,
                            targetSegIdx: nodeCtxMenu.segIdx,
                            clickPt: nodeCtxMenu.point,
                            mode: "extend",
                          })
                          .then((res) => {
                            updateVectorPaths(vec.id, res);
                            pushToast("info", "Segment uzatıldı (Extend).");
                          })
                          .catch((err) => pushToast("warning", errorToText(err)));
                      }}
                    >
                      <span>Segmenti Uzat (Extend)</span>
                      <span className="text-[10px] font-mono text-muted">E</span>
                    </button>
                    {sep}
                    <button
                      type="button"
                      className="w-full px-3 py-1.5 text-left text-xs text-danger hover:bg-danger/15 flex items-center justify-between"
                      onClick={() => {
                        closeMenu();
                        const res = deleteSegmentFromSubpath(poly, nodeCtxMenu.segIdx);
                        const nextPolys = [...worldPolys];
                        nextPolys.splice(nodeCtxMenu.pathIdx, 1, ...res);
                        updateVectorPaths(vec.id, nextPolys);
                        setActiveNode(null);
                        setSelectedNodes([]);
                        pushToast("info", "Segment silindi.");
                      }}
                    >
                      <span>Segmenti Sil</span>
                    </button>
                  </>
                )}
              </div>
            </>
          );
        })()}

        {/* Sağ Tık Bağlam Menüsü */}
        {contextMenu && (() => {
          const ctxShape = shapes.find((s) => s.id === contextMenu.shapeId) ?? null;
          if (!ctxShape) return null;
          const isLiveText = ctxShape.type === "vector" && Boolean(ctxShape.textMeta);
          const pairSelected =
            selectedShapeIds.length === 2
              ? selectedShapeIds
                  .map((id) => shapes.find((sh) => sh.id === id))
                  .filter((sh): sh is CanvasShape => Boolean(sh))
              : [];
          const pairText =
            pairSelected.length === 2
              ? pairSelected.find(
                  (sh): sh is VectorShape => sh.type === "vector" && Boolean(sh.textMeta) && !sh.locked,
                ) ?? null
              : null;
          const pairTarget =
            pairText && pairSelected.length === 2
              ? pairSelected.find(
                  (sh) => sh.id !== pairText.id && sh.type !== "image" && !(sh.type === "vector" && sh.textMeta),
                ) ?? null
              : null;
          const closeMenu = () => {
            setContextMenu(null);
            setOpenCtxGroup(null);
          };
          const menuBtn =
            "w-full px-3 py-1.5 text-left text-xs text-text hover:bg-accent/15 hover:text-accent flex items-center justify-between gap-3 disabled:opacity-40 disabled:pointer-events-none";
          const subBtn =
            "w-full pl-6 pr-3 py-1.5 text-left text-[11px] text-text hover:bg-accent/15 hover:text-accent flex items-center justify-between gap-3 disabled:opacity-40 disabled:pointer-events-none";
          const toggleGroup = (id: string) =>
            setOpenCtxGroup((cur) => (cur === id ? null : id));
          const renderGroupHeader = (id: string, label: string) => {
            const expanded = openCtxGroup === id;
            return (
              <button
                type="button"
                className={`${menuBtn} font-medium ${expanded ? "bg-accent/10 text-accent" : ""}`}
                onClick={() => toggleGroup(id)}
              >
                <span>{label}</span>
                {expanded ? (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" />
                )}
              </button>
            );
          };
          const handleWeldCtx = () => {
            closeMenu();
            if (isLiveText && selectedShapeIds.length <= 1) {
              const polys = shapeToWorldPolylines(ctxShape);
              void tauriApi
                .booleanVectorOps(polys, [], "weld")
                .then((res) => {
                  if (res.length === 0) {
                    pushToast("warning", "Kaynak sonucu boş alan döndürdü.");
                    return;
                  }
                  replaceSelectedWithVector(res, false);
                  pushToast("success", `Kaynaklandırıldı (${res.length} kontur).`);
                })
                .catch((err) => pushToast("error", `Kaynak hatası: ${errorToText(err)}`));
              return;
            }
            const ops = splitSelectedForBoolean(shapes, selectedShapeIds);
            if (ops.operandCount < 2 || ops.subject.length === 0 || ops.clip.length === 0) {
              pushToast("info", "Kaynaklamak için en az 2 kapalı şekil seçin.");
              return;
            }
            void tauriApi
              .booleanVectorOps(ops.subject, ops.clip, "weld")
              .then((res) => {
                if (res.length === 0) {
                  pushToast("warning", "Kaynak sonucu boş alan döndürdü.");
                  return;
                }
                replaceSelectedWithVector(res, false);
                pushToast("success", `Kaynaklandırıldı (${res.length} kontur).`);
              })
              .catch((err) => pushToast("error", `Kaynak hatası: ${errorToText(err)}`));
          };

          const hasStickerGroup = ctxShape.type === "image" && ctxShape.sourceKind !== "gerber_raster" && caps.stickerContours;
          const showPathGroup = ctxShape.type !== "image";

          return (
            <>
              <div
                className="absolute inset-0 z-30"
                onClick={closeMenu}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  closeMenu();
                }}
              />
              <div
                style={{
                  left: Math.max(8, Math.min(size.width - 236, contextMenu.x)),
                  top: Math.max(8, Math.min(size.height - 420, contextMenu.y)),
                }}
                className="absolute z-40 w-56 max-h-[85vh] overflow-y-auto rounded-lg bg-panel border border-border shadow-2xl py-1"
              >
                {/* Üst Geri Al / Yinele Satırı */}
                <div className="px-2 py-1 flex items-center gap-1 border-b border-border/70 mb-1">
                  <button
                    type="button"
                    disabled={historyPast.length === 0}
                    onClick={() => {
                      closeMenu();
                      undo();
                    }}
                    className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent hover:text-accent text-[11px] font-medium disabled:opacity-35 disabled:pointer-events-none"
                    title="Geri Al (Ctrl+Z)"
                  >
                    Geri Al
                  </button>
                  <button
                    type="button"
                    disabled={historyFuture.length === 0}
                    onClick={() => {
                      closeMenu();
                      redo();
                    }}
                    className="flex-1 h-6 rounded border border-border bg-surface hover:border-accent hover:text-accent text-[11px] font-medium disabled:opacity-35 disabled:pointer-events-none"
                    title="Yinele (Ctrl+Y)"
                  >
                    Yinele
                  </button>
                </div>

                {pairText && pairTarget && (
                  <>
                    <button
                      type="button"
                      className={`${menuBtn} text-emerald-600 font-medium`}
                      onClick={() => {
                        closeMenu();
                        const patch = attachTextShapeToTarget(pairText, pairTarget);
                        if (patch) {
                          updateShape(pairText.id, patch);
                          selectShape(pairText.id, false);
                          pushToast("success", "Metin seçili yola oturtuldu.");
                        } else {
                          pushToast("warning", "Metin seçili yola oturtulamadı.");
                        }
                      }}
                    >
                      <span>Metni Yola Oturt</span>
                      <span className="text-[10px] opacity-80">Text to Path</span>
                    </button>
                    <div className="my-1 border-t border-border/70" />
                  </>
                )}
                {isLiveText && (
                  <>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        openTextEditorForShape(ctxShape.id);
                      }}
                    >
                      <span>Metni Düzenle</span>
                      <span className="text-[10px] text-muted">Çok satırlı</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      disabled={ctxShape.locked}
                      onClick={handleWeldCtx}
                    >
                      <span>Kaynaklandır (Weld)</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        setOffsetModalOpen(true);
                      }}
                    >
                      <span>Kontur (Ofset)...</span>
                    </button>
                    {ctxShape.paths.length > 1 && (
                      <button
                        type="button"
                        className={menuBtn}
                        disabled={ctxShape.locked}
                        onClick={() => {
                          closeMenu();
                          ungroupTextIntoLetters(ctxShape.id);
                        }}
                      >
                        <span>Harflere Ayır</span>
                        <span className="text-[10px] text-muted">Grubu Dağıt</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={menuBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        updateShape(ctxShape.id, { textMeta: undefined });
                      }}
                    >
                      <span>Düz Vektöre Çevir</span>
                    </button>
                    <div className="my-1 border-t border-border/70" />
                  </>
                )}
                {!isLiveText && ctxShape.type !== "image" && (
                  <>
                    <button
                      type="button"
                      className={menuBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        setOffsetModalOpen(true);
                      }}
                    >
                      <span>Kontur (Ofset)...</span>
                    </button>
                    {selectedShapeIds.length >= 2 && (
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={handleWeldCtx}
                      >
                        <span>Kaynaklandır (Weld)</span>
                      </button>
                    )}
                    <div className="my-1 border-t border-border/70" />
                  </>
                )}
                {ctxShape.type === "image" && ctxShape.sourceKind !== "gerber_raster" && (
                  <>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        setCropImageShapeId(ctxShape.id);
                      }}
                    >
                      <span>Görseli Kırp (Crop)...</span>
                    </button>
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        setEraseColorShapeId(ctxShape.id);
                      }}
                    >
                      <span>Arka Plan Temizle...</span>
                    </button>
                    {selectedShapeIds.length >= 2 &&
                      shapes.some(
                        (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image",
                      ) && (
                        <button
                          type="button"
                          className={menuBtn}
                          onClick={() => {
                            closeMenu();
                            const vecs = shapes.filter(
                              (sh) => selectedShapeIds.includes(sh.id) && sh.type !== "image",
                            );
                            const maskPaths: VectorSubpath[] = [];
                            for (const v of vecs) maskPaths.push(...shapeToWorldPolylines(v));
                            void tauriApi
                              .maskImageRgba({
                                id: ctxShape.id,
                                sourcePath: ctxShape.filePath || undefined,
                                fallbackDataUrl:
                                  ctxShape.originalPreviewDataUrl || ctxShape.previewDataUrl,
                                imgX: ctxShape.x,
                                imgY: ctxShape.y,
                                imgW: ctxShape.width,
                                imgH: ctxShape.height,
                                imgRotation: ctxShape.rotation,
                                crop: ctxShape.crop,
                                maskPaths,
                                trimToMask: true,
                              })
                              .then((res) => {
                                updateShape(ctxShape.id, {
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
                                pushToast(
                                  "success",
                                  "Görsel seçili vektör şekle kırpıldı (Kesim çizgisi korundu).",
                                );
                              })
                              .catch((err) =>
                                pushToast("error", `Maskeleme hatası: ${errorToText(err)}`),
                              );
                          }}
                        >
                          <span>Seçili Vektörle Kırp (Maske)</span>
                        </button>
                      )}
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        if (!ctxShape.filePath) return;
                        void tauriApi
                          .computeImageAutoTrimCrop(ctxShape.filePath, 235, 4)
                          .then((trimmed) => {
                            if (!trimmed) {
                              pushToast("info", "Kırpılacak boş kenar bulunamadı.");
                              return;
                            }
                            const next = computeCroppedWorldTransform(ctxShape, trimmed);
                            updateShape(ctxShape.id, {
                              x: next.x,
                              y: next.y,
                              width: next.width,
                              height: next.height,
                              crop: next.crop,
                            });
                            pushToast("success", `Otomatik kırpıldı (${next.width}×${next.height} mm).`);
                          })
                          .catch((err) => pushToast("error", errorToText(err)));
                      }}
                    >
                      <span>Otomatik Kenar Kırp</span>
                    </button>
                    {ctxShape.crop && (
                      <button
                        type="button"
                        className={menuBtn}
                        onClick={() => {
                          closeMenu();
                          const next = computeCroppedWorldTransform(ctxShape, undefined);
                          updateShape(ctxShape.id, {
                            x: next.x,
                            y: next.y,
                            width: next.width,
                            height: next.height,
                            crop: undefined,
                          });
                          pushToast("info", "Görsel kırpması sıfırlandı.");
                        }}
                      >
                        <span>Kırpmayı Sıfırla</span>
                      </button>
                    )}
                    {hasStickerGroup && (
                      <>
                        {renderGroupHeader("sticker", "Sticker Konturu")}
                        {openCtxGroup === "sticker" &&
                          (
                            [
                              { id: "kiss_die", label: "Kiss + Die" },
                              { id: "kiss_only", label: "Sadece Kiss-Cut" },
                              { id: "die_only", label: "Sadece Die-Cut" },
                            ] as Array<{ id: StickerCutMode; label: string }>
                          ).map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              className={subBtn}
                              onClick={() => {
                                closeMenu();
                                const selImgs = shapes.filter(
                                  (s): s is ImageShape =>
                                    s.type === "image" &&
                                    s.sourceKind !== "gerber_raster" &&
                                    selectedShapeIds.includes(s.id),
                                );
                                const targets = selImgs.length > 0 ? selImgs : [ctxShape];
                                void generateStickerContoursForImages(targets, {
                                  ...DEFAULT_STICKER_CONTOUR_OPTIONS,
                                  cutMode: item.id,
                                }).then((res) => {
                                  if (res.processedCount > 0) {
                                    pushToast(
                                      "success",
                                      `${res.processedCount} görsel için ${STICKER_CUT_MODE_LABELS[item.id]} konturu oluşturuldu (${res.contourCount} yol).`,
                                    );
                                  } else if (res.firstError) {
                                    pushToast("error", `Sticker kontur hatası: ${res.firstError}`);
                                  }
                                });
                              }}
                            >
                              <span>{item.label}</span>
                            </button>
                          ))}
                      </>
                    )}
                    <button
                      type="button"
                      className={menuBtn}
                      onClick={() => {
                        closeMenu();
                        setTraceModalOpen(true);
                      }}
                    >
                      <span>Görseli Vektörleştir (Trace)...</span>
                    </button>
                    {caps.laserImageProcessing && (
                      <>
                        <button
                          type="button"
                          className={menuBtn}
                          onClick={() => {
                            closeMenu();
                            setAdjustImageModalOpen(true);
                          }}
                        >
                          <span>Görsel Ayarları (Karşılaştır)...</span>
                        </button>
                        <button
                          type="button"
                          className={menuBtn}
                          onClick={() => {
                            closeMenu();
                            const res = toggleLaserOriginalImageView();
                            if (res.affectedCount > 0) {
                              pushToast(
                                "info",
                                res.nextActive
                                  ? `${res.scope === "selected" ? "Seçili görselde" : "Tüm görsellerde"} orijinal renkli görünüm açık (lazer çıktısını etkilemez).`
                                  : `${res.scope === "selected" ? "Seçili görselde" : "Tüm görsellerde"} lazer önizleme görünümüne dönüldü.`,
                              );
                            }
                          }}
                        >
                          <span>
                            {ctxShape.showOriginalInLaser
                              ? "Lazer Önizlemeye Dön"
                              : "Orijinal Görseli Göster"}
                          </span>
                        </button>
                      </>
                    )}
                    <div className="my-1 border-t border-border/70" />
                  </>
                )}

                {/* Pano Bloğu */}
                <button
                  type="button"
                  className={menuBtn}
                  disabled={ctxShape.locked}
                  onClick={() => {
                    closeMenu();
                    cutSelected();
                  }}
                >
                  <span>Kes</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+X</span>
                </button>
                <button
                  type="button"
                  className={menuBtn}
                  onClick={() => {
                    closeMenu();
                    copySelected();
                  }}
                >
                  <span>Kopyala</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+C</span>
                </button>
                <button
                  type="button"
                  className={menuBtn}
                  disabled={clipboardShapes.length === 0}
                  onClick={() => {
                    closeMenu();
                    pasteClipboard();
                  }}
                >
                  <span>Yapıştır</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+V</span>
                </button>
                <button
                  type="button"
                  className={menuBtn}
                  disabled={clipboardShapes.length === 0}
                  onClick={() => {
                    closeMenu();
                    pasteClipboardInPlace();
                  }}
                >
                  <span>Yerine Yapıştır</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+Shift+V</span>
                </button>
                <button
                  type="button"
                  className={menuBtn}
                  onClick={() => {
                    closeMenu();
                    duplicateSelected();
                  }}
                >
                  <span>Çoğalt</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+D</span>
                </button>

                <div className="my-1 border-t border-border/70" />

                {selectedShapeIds.length >= 2 && (
                  <button
                    type="button"
                    className={menuBtn}
                    onClick={() => {
                      closeMenu();
                      groupSelected();
                    }}
                  >
                    <span>Grupla</span>
                    <span className="text-[10px] font-mono text-muted">Ctrl+G</span>
                  </button>
                )}
                {ctxShape.groupId && (
                  <button
                    type="button"
                    className={menuBtn}
                    onClick={() => {
                      closeMenu();
                      ungroupSelected();
                    }}
                  >
                    <span>Grubu Çöz</span>
                    <span className="text-[10px] font-mono text-muted">Ctrl+U</span>
                  </button>
                )}
                <button
                  type="button"
                  className={menuBtn}
                  onClick={() => {
                    closeMenu();
                    toggleLockSelected();
                  }}
                >
                  <span>{ctxShape.locked ? "Kilidi Aç" : "Kilitle"}</span>
                  <span className="text-[10px] font-mono text-muted">Ctrl+L</span>
                </button>

                <div className="my-1 border-t border-border/70" />

                {/* Tıklayınca Açılan Gruplu Alt Menüler */}
                {showPathGroup && (
                  <>
                    {renderGroupHeader("path", "Yol & Birleştirme")}
                    {openCtxGroup === "path" && (
                      <>
                        {selectedShapeIds.length >= 2 && (
                          <button
                            type="button"
                            className={subBtn}
                            onClick={() => {
                              closeMenu();
                              combineSelectedVectors();
                            }}
                          >
                            <span>Birleşik Yol Yap</span>
                          </button>
                        )}
                        {ctxShape.type === "vector" && ctxShape.paths.length > 1 && (
                          <button
                            type="button"
                            className={subBtn}
                            disabled={ctxShape.locked}
                            onClick={() => {
                              closeMenu();
                              breakApartSelectedVector();
                            }}
                          >
                            <span>Birleşik Yolu Serbest Bırak</span>
                          </button>
                        )}
                        {ctxShape.type !== "vector" && (
                          <button
                            type="button"
                            className={subBtn}
                            disabled={ctxShape.locked}
                            onClick={() => {
                              closeMenu();
                              convertSelectedToVector();
                            }}
                          >
                            <span>Yola Çevir (Vektör)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={subBtn}
                          onClick={() => {
                            closeMenu();
                            setActiveTool("start_point");
                          }}
                        >
                          <span>Başlangıç Noktası</span>
                          <span className="text-[10px] font-mono text-muted">O</span>
                        </button>
                        <button
                          type="button"
                          className={subBtn}
                          disabled={ctxShape.locked}
                          onClick={() => {
                            closeMenu();
                            reverseShapePathDirection(ctxShape.id);
                          }}
                        >
                          <span>Kesim Yönünü Çevir</span>
                        </button>
                      </>
                    )}
                  </>
                )}

                {renderGroupHeader("transform", "Döndür & Aynala")}
                {openCtxGroup === "transform" && (
                  <>
                    <button
                      type="button"
                      className={subBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        mirrorSelected("h");
                      }}
                    >
                      <span>Yatay Aynala</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        mirrorSelected("v");
                      }}
                    >
                      <span>Dikey Aynala</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        rotateSelected(-90);
                      }}
                    >
                      <span>90° Saat Yönüne</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        rotateSelected(90);
                      }}
                    >
                      <span>90° Saat Tersine</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      disabled={ctxShape.locked}
                      onClick={() => {
                        closeMenu();
                        alignSelected("workbed");
                      }}
                    >
                      <span>Çalışma Alanına Ortala</span>
                    </button>
                  </>
                )}

                {renderGroupHeader("zorder", "Sırala (Z-Düzeni)")}
                {openCtxGroup === "zorder" && (
                  <>
                    <button
                      type="button"
                      className={subBtn}
                      onClick={() => {
                        closeMenu();
                        reorderSelectedShapes("front");
                      }}
                    >
                      <span>Üste Getir</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      onClick={() => {
                        closeMenu();
                        reorderSelectedShapes("forward");
                      }}
                    >
                      <span>Öne Getir</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      onClick={() => {
                        closeMenu();
                        reorderSelectedShapes("backward");
                      }}
                    >
                      <span>Geri Gönder</span>
                    </button>
                    <button
                      type="button"
                      className={subBtn}
                      onClick={() => {
                        closeMenu();
                        reorderSelectedShapes("back");
                      }}
                    >
                      <span>Alta Gönder</span>
                    </button>
                  </>
                )}

                <div className="my-1 border-t border-border/70" />
                {renderGroupHeader("layer", "Katmana Taşı")}
                {openCtxGroup === "layer" &&
                  layers.map((ly) => {
                    const isCurrent = ctxShape.layerId === ly.id;
                    return (
                      <button
                        key={ly.id}
                        type="button"
                        className={subBtn}
                        onClick={() => {
                          closeMenu();
                          moveSelectedToLayer(ly.id);
                          setActiveLayerId(ly.id);
                          pushToast(
                            "info",
                            `${selectedShapeIds.length > 1 ? `${selectedShapeIds.length} nesne` : "Seçili nesne"} "${ly.name}" katmanına taşındı.`,
                          );
                        }}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-sm border border-black/25 shrink-0"
                            style={{ backgroundColor: ly.swatchColor }}
                          />
                          <span className="truncate">
                            {ly.name}
                            {ly.isToolLayer ? " (Kılavuz)" : ""}
                          </span>
                        </span>
                        {isCurrent && <span className="text-accent text-[10px] font-bold">●</span>}
                      </button>
                    );
                  })}
                <button
                  type="button"
                  className={menuBtn}
                  onClick={() => {
                    closeMenu();
                    openCutSettings(ctxShape.layerId);
                  }}
                >
                  <span>Katman Kesim Ayarları</span>
                </button>
                <div className="my-1 border-t border-border/70" />
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left text-xs text-danger hover:bg-danger/15 flex items-center justify-between"
                  onClick={() => {
                    closeMenu();
                    deleteSelectedShape();
                  }}
                >
                  <span>Sil</span>
                  <span className="text-[10px] font-mono opacity-80">Del</span>
                </button>
              </div>
            </>
          );
        })()}
        </div>
      </div>

      {/* Alt Durum Çubuğu */}
      <footer className="h-7 shrink-0 bg-panel-alt border-t border-border px-3 flex items-center justify-between text-[11px] text-muted font-mono">
        <div className="flex items-center gap-4">
          <span>
            İmleç: X <span ref={cursorXTextRef} className="text-text">0.0</span> mm, Y{" "}
            <span ref={cursorYTextRef} className="text-text">0.0</span> mm
          </span>
          <span>
            Alan: {workWidthMm}×{workHeightMm} mm •{" "}
            {MACHINE_ORIGIN_LABELS[machineSettings.machineOrigin]} •{" "}
            {START_FROM_LABELS[machineSettings.startFrom]}
          </span>
          <span>
            Izgara: <span className="text-text">{snap.gridMm}</span> mm
          </span>
          <span>
            Görünüm: <span className="text-text">{RENDER_MODE_LABELS[renderMode]}</span>
          </span>
          <span>
            Nesne: {shapes.length}
            {selectedShapeIds.length > 0 ? ` (${selectedShapeIds.length} seçili)` : ""}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden lg:inline opacity-75">
            Ctrl+Z/Y: Geri/İleri • Ctrl+G/U: Grup • Del: Sil • Marquee: Soldan→İç, Sağdan→Kesişen • Alt+Tık: Alta İn • Tab: Sıradaki
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => zoomBy(1 / 1.25)}
              title="Uzaklaştır (Ctrl+-)"
              className="w-5 h-5 rounded border border-border/70 bg-surface hover:border-accent text-text flex items-center justify-center"
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => fitView(size.width, size.height)}
              title="Çalışma alanını sığdır (Ctrl+0)"
              className="min-w-[54px] text-center text-text hover:text-accent"
            >
              %{Math.round(scale * 100)}
            </button>
            <button
              type="button"
              onClick={() => zoomBy(1.25)}
              title="Yakınlaştır (Ctrl++)"
              className="w-5 h-5 rounded border border-border/70 bg-surface hover:border-accent text-text flex items-center justify-center"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
        </div>
      </footer>
    </main>
  );
}
