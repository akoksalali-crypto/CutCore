import type { CanvasShape, ShapeFillStyle } from "../types";

export interface BuiltinFillPattern {
  id: string;
  label: string;
  category: "geo" | "classic" | "craft" | "texture";
}

export interface GradientFillPreset {
  id: string;
  label: string;
  color1: string;
  color2: string;
  angleDeg: number;
  type: "linear" | "radial";
}

export const BASE_PATTERN_TILE_MM = 28;

export const SOLID_FILL_SWATCHES: Array<{ hex: string; label: string }> = [
  { hex: "#FFFFFF", label: "Beyaz" },
  { hex: "#111827", label: "Siyah" },
  { hex: "#6B7280", label: "Gri" },
  { hex: "#EF4444", label: "Kırmızı" },
  { hex: "#F97316", label: "Turuncu" },
  { hex: "#FACC15", label: "Sarı" },
  { hex: "#84CC16", label: "Limon Yeşili" },
  { hex: "#10B981", label: "Zümrüt" },
  { hex: "#06B6D4", label: "Turkuaz" },
  { hex: "#3B82F6", label: "Mavi" },
  { hex: "#6366F1", label: "İndigo" },
  { hex: "#7C3AED", label: "Mor" },
  { hex: "#EC4899", label: "Pembe" },
  { hex: "#FDA4AF", label: "Pastel Gül" },
  { hex: "#C4B5FD", label: "Lavanta" },
  { hex: "#D6B48C", label: "Kraft" },
];

export const GRADIENT_FILL_PRESETS: GradientFillPreset[] = [
  { id: "sunset", label: "Gün Batımı", color1: "#F97316", color2: "#EC4899", angleDeg: 135, type: "linear" },
  { id: "violet_mint", label: "Mor-Nane", color1: "#7C3AED", color2: "#10B981", angleDeg: 45, type: "linear" },
  { id: "ocean", label: "Okyanus", color1: "#0284C7", color2: "#2DD4BF", angleDeg: 90, type: "linear" },
  { id: "gold", label: "Altın", color1: "#FDE047", color2: "#B45309", angleDeg: 120, type: "linear" },
  { id: "cotton", label: "Pamuk Şeker", color1: "#F9A8D4", color2: "#93C5FD", angleDeg: 45, type: "linear" },
  { id: "berry", label: "Orman Meyvesi", color1: "#BE123C", color2: "#7C3AED", angleDeg: 180, type: "linear" },
  { id: "glow", label: "Işıltı (Radial)", color1: "#FEF08A", color2: "#F97316", angleDeg: 0, type: "radial" },
  { id: "silver", label: "Metalik Gri", color1: "#F3F4F6", color2: "#6B7280", angleDeg: 135, type: "linear" },
];

export const BUILTIN_FILL_PATTERNS: BuiltinFillPattern[] = [
  { id: "chevron_blue", label: "Mavi Chevron", category: "geo" },
  { id: "checker_bw", label: "Dama Siyah/Beyaz", category: "classic" },
  { id: "stripes_navy", label: "Lacivert Çizgi", category: "classic" },
  { id: "stripes_pastel", label: "Pastel Çizgi", category: "classic" },
  { id: "polka_sky", label: "Mavi Puantiye", category: "classic" },
  { id: "polka_berry", label: "Bordo Puantiye", category: "classic" },
  { id: "gingham_mint", label: "Nane Kareli", category: "classic" },
  { id: "gingham_pink", label: "Pembe Kareli", category: "classic" },
  { id: "diamonds_geo", label: "Elmas Geometrik", category: "geo" },
  { id: "ikat_violet", label: "Mor Ikat", category: "geo" },
  { id: "terrazzo_warm", label: "Sıcak Terrazzo", category: "craft" },
  { id: "marble_gold", label: "Altın Mermer", category: "texture" },
  { id: "floral_daisy", label: "Papatya", category: "craft" },
  { id: "hearts_rose", label: "Gül Kalpler", category: "craft" },
  { id: "stars_night", label: "Gece Yıldızları", category: "craft" },
  { id: "leopard_sand", label: "Leopar Kum", category: "craft" },
  { id: "honeycomb_amber", label: "Bal Peteği", category: "geo" },
  { id: "linen_kraft", label: "Kraft Keten", category: "texture" },
  { id: "denim_indigo", label: "İndigo Kot", category: "texture" },
  { id: "waves_aqua", label: "Su Dalgaları", category: "geo" },
];

export const DEFAULT_SOLID_FILL: ShapeFillStyle = {
  kind: "solid",
  colorHex: "#7C3AED",
  transparencyPct: 0,
};

export const DEFAULT_GRADIENT_FILL: ShapeFillStyle = {
  kind: "gradient",
  gradientType: "linear",
  gradientColor1: "#7C3AED",
  gradientColor2: "#10B981",
  gradientAngleDeg: 45,
  transparencyPct: 0,
};

export const DEFAULT_PATTERN_FILL: ShapeFillStyle = {
  kind: "pattern",
  patternId: "chevron_blue",
  patternScalePct: 100,
  patternAngleDeg: 0,
  patternOffsetXMm: 0,
  patternOffsetYMm: 0,
  patternPreserveAspect: true,
  patternMirrorX: false,
  patternMirrorY: false,
  transparencyPct: 0,
};

export function isFillableShape(shape: CanvasShape): boolean {
  if (shape.type === "rect" || shape.type === "circle") return true;
  if (shape.type === "vector") {
    return shape.paths.some((sub) => sub.closed && sub.points.length >= 3);
  }
  return false;
}

export function hasActiveVisualFill(shape: CanvasShape): boolean {
  if (!isFillableShape(shape)) return false;
  if (shape.type === "line" || shape.type === "image") return false;
  const fs = shape.fillStyle;
  if (!fs || fs.kind === "none") return false;
  return true;
}

export function resolveFillOpacity(fill?: ShapeFillStyle | null): number {
  if (!fill) return 1;
  const tr = Number.isFinite(fill.transparencyPct) ? (fill.transparencyPct as number) : 0;
  return Math.max(0, Math.min(1, 1 - tr / 100));
}

function drawBuiltinTile(ctx: CanvasRenderingContext2D, patternId: string, s: number): void {
  ctx.clearRect(0, 0, s, s);
  switch (patternId) {
    case "chevron_blue": {
      ctx.fillStyle = "#EBF3FA";
      ctx.fillRect(0, 0, s, s);
      const rows = 4;
      const rh = s / rows;
      const colors = ["#111827", "#60A5FA", "#1E3A8A", "#93C5FD"];
      for (let r = -1; r <= rows + 1; r++) {
        ctx.fillStyle = colors[((r % colors.length) + colors.length) % colors.length];
        const y = r * rh;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(s * 0.25, y + rh * 0.5);
        ctx.lineTo(s * 0.5, y);
        ctx.lineTo(s * 0.75, y + rh * 0.5);
        ctx.lineTo(s, y);
        ctx.lineTo(s, y + rh * 0.46);
        ctx.lineTo(s * 0.75, y + rh * 0.96);
        ctx.lineTo(s * 0.5, y + rh * 0.46);
        ctx.lineTo(s * 0.25, y + rh * 0.96);
        ctx.lineTo(0, y + rh * 0.46);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2;
      for (let r = 0; r < rows; r++) {
        const cx = r % 2 === 0 ? s * 0.25 : s * 0.75;
        const cy = (r + 0.5) * rh;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 6);
        ctx.lineTo(cx + 5, cy);
        ctx.lineTo(cx, cy + 6);
        ctx.lineTo(cx - 5, cy);
        ctx.closePath();
        ctx.stroke();
      }
      break;
    }
    case "checker_bw": {
      const cells = 4;
      const cs = s / cells;
      for (let r = 0; r < cells; r++) {
        for (let c = 0; c < cells; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? "#111827" : "#F9FAFB";
          ctx.fillRect(c * cs, r * cs, cs, cs);
        }
      }
      break;
    }
    case "stripes_navy": {
      ctx.fillStyle = "#F8FAFC";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "#1E293B";
      const sh = s / 8;
      for (let i = 0; i < 8; i += 2) {
        ctx.fillRect(0, i * sh, s, sh);
      }
      break;
    }
    case "stripes_pastel": {
      const bands = ["#FDE68A", "#FBCFE8", "#BFDBFE", "#BBF7D0"];
      const bw = s / 8;
      for (let i = 0; i < 8; i++) {
        ctx.fillStyle = bands[i % bands.length];
        ctx.fillRect(i * bw, 0, bw, s);
      }
      break;
    }
    case "polka_sky": {
      ctx.fillStyle = "#7DD3FC";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "#FFFFFF";
      const step = s / 4;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const ox = r % 2 === 0 ? step * 0.5 : 0;
          ctx.beginPath();
          ctx.arc((c * step + ox) % s, r * step + step * 0.5, 7, 0, Math.PI * 2);
          ctx.fill();
          if (ox === 0 && c === 0) {
            ctx.beginPath();
            ctx.arc(s, r * step + step * 0.5, 7, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      break;
    }
    case "polka_berry": {
      ctx.fillStyle = "#4C1D3D";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "#F472B6";
      const step = s / 4;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const ox = r % 2 === 1 ? step * 0.5 : 0;
          ctx.beginPath();
          ctx.arc((c * step + ox) % s, r * step + step * 0.5, 5.5, 0, Math.PI * 2);
          ctx.fill();
          if (c === 0 && ox === 0) {
            ctx.beginPath();
            ctx.arc(s, r * step + step * 0.5, 5.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      break;
    }
    case "gingham_mint": {
      ctx.fillStyle = "#ECFDF5";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "rgba(16, 185, 129, 0.35)";
      const cell = s / 4;
      for (let i = 0; i < 4; i += 2) {
        ctx.fillRect(i * cell, 0, cell, s);
        ctx.fillRect(0, i * cell, s, cell);
      }
      break;
    }
    case "gingham_pink": {
      ctx.fillStyle = "#FFF1F2";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "rgba(244, 63, 94, 0.32)";
      const cell = s / 4;
      for (let i = 0; i < 4; i += 2) {
        ctx.fillRect(i * cell, 0, cell, s);
        ctx.fillRect(0, i * cell, s, cell);
      }
      break;
    }
    case "diamonds_geo": {
      ctx.fillStyle = "#F3F4F6";
      ctx.fillRect(0, 0, s, s);
      const q = s / 4;
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2.5;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const cx = (c + 0.5) * q;
          const cy = (r + 0.5) * q;
          ctx.fillStyle = (r + c) % 2 === 0 ? "#6366F1" : "#FFFFFF";
          ctx.beginPath();
          ctx.moveTo(cx, cy - q * 0.45);
          ctx.lineTo(cx + q * 0.45, cy);
          ctx.lineTo(cx, cy + q * 0.45);
          ctx.lineTo(cx - q * 0.45, cy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
      break;
    }
    case "ikat_violet": {
      ctx.fillStyle = "#EDE9FE";
      ctx.fillRect(0, 0, s, s);
      const colors = ["#5B21B6", "#7C3AED", "#A78BFA", "#1F2937"];
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const cx = (c + 0.5) * (s / 4);
          const cy = (r + 0.5) * (s / 4);
          ctx.fillStyle = colors[(r * 3 + c) % colors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy - 14);
          ctx.lineTo(cx + 12, cy);
          ctx.lineTo(cx, cy + 14);
          ctx.lineTo(cx - 12, cy);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case "terrazzo_warm": {
      ctx.fillStyle = "#FAF5EE";
      ctx.fillRect(0, 0, s, s);
      const chips: Array<[number, number, number, string, number]> = [
        [20, 24, 14, "#D97757", 0.3],
        [68, 18, 11, "#1F2937", 1.1],
        [108, 36, 13, "#EAB308", -0.5],
        [36, 74, 15, "#6B8E78", 0.8],
        [86, 66, 10, "#DC6B4A", -0.2],
        [16, 108, 12, "#9CA3AF", 0.4],
        [66, 104, 14, "#1E293B", -0.7],
        [112, 100, 12, "#F59E0B", 0.6],
      ];
      for (const [cx, cy, rad, col, ang] of chips) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(-rad, -rad * 0.4);
        ctx.lineTo(rad * 0.8, -rad * 0.7);
        ctx.lineTo(rad * 0.5, rad * 0.6);
        ctx.lineTo(-rad * 0.6, rad * 0.8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      break;
    }
    case "marble_gold": {
      ctx.fillStyle = "#F8FAFC";
      ctx.fillRect(0, 0, s, s);
      const veins = [
        { col: "rgba(148,163,184,0.35)", w: 6, y0: 18, y1: 68 },
        { col: "rgba(100,116,139,0.28)", w: 3, y0: 96, y1: 30 },
        { col: "rgba(217,119,6,0.55)", w: 2.2, y0: 54, y1: 112 },
        { col: "rgba(234,179,8,0.45)", w: 1.6, y0: 12, y1: 92 },
      ];
      for (const v of veins) {
        ctx.strokeStyle = v.col;
        ctx.lineWidth = v.w;
        ctx.beginPath();
        ctx.moveTo(0, v.y0);
        ctx.bezierCurveTo(s * 0.35, v.y1, s * 0.65, v.y0, s, v.y0);
        ctx.stroke();
      }
      break;
    }
    case "floral_daisy": {
      ctx.fillStyle = "#FEF3C7";
      ctx.fillRect(0, 0, s, s);
      const centers: Array<[number, number]> = [
        [32, 32],
        [96, 32],
        [0, 96],
        [64, 96],
        [128, 96],
      ];
      for (const [cx, cy] of centers) {
        ctx.fillStyle = "#FFFFFF";
        for (let k = 0; k < 6; k++) {
          const a = (k * Math.PI) / 3;
          ctx.beginPath();
          ctx.ellipse(cx + Math.cos(a) * 11, cy + Math.sin(a) * 11, 7, 5, a, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "#F59E0B";
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "hearts_rose": {
      ctx.fillStyle = "#FFE4E6";
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = "#E11D48";
      const drawHeart = (hx: number, hy: number, sc: number) => {
        ctx.save();
        ctx.translate(hx, hy);
        ctx.scale(sc, sc);
        ctx.beginPath();
        ctx.moveTo(0, 6);
        ctx.bezierCurveTo(-10, -2, -12, -12, -4, -12);
        ctx.bezierCurveTo(-1, -12, 0, -9, 0, -7);
        ctx.bezierCurveTo(0, -9, 1, -12, 4, -12);
        ctx.bezierCurveTo(12, -12, 10, -2, 0, 6);
        ctx.fill();
        ctx.restore();
      };
      drawHeart(32, 34, 1.3);
      drawHeart(96, 34, 1.3);
      drawHeart(64, 98, 1.3);
      drawHeart(0, 98, 1.3);
      drawHeart(128, 98, 1.3);
      break;
    }
    case "stars_night": {
      ctx.fillStyle = "#1E1B4B";
      ctx.fillRect(0, 0, s, s);
      const drawStar = (sx: number, sy: number, rOut: number, col: string) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const r = k % 2 === 0 ? rOut : rOut * 0.44;
          const a = (k * Math.PI) / 5 - Math.PI / 2;
          const px = sx + Math.cos(a) * r;
          const py = sy + Math.sin(a) * r;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      };
      drawStar(28, 28, 13, "#FDE047");
      drawStar(92, 22, 9, "#FEF9C3");
      drawStar(64, 68, 14, "#FACC15");
      drawStar(24, 98, 8, "#C4B5FD");
      drawStar(104, 96, 11, "#FDE047");
      break;
    }
    case "leopard_sand": {
      ctx.fillStyle = "#E7D3B3";
      ctx.fillRect(0, 0, s, s);
      const spots: Array<[number, number, number]> = [
        [24, 24, 12],
        [84, 30, 14],
        [52, 72, 13],
        [108, 90, 12],
        [20, 102, 11],
      ];
      for (const [cx, cy, r] of spots) {
        ctx.fillStyle = "#92572C";
        ctx.beginPath();
        ctx.ellipse(cx, cy, r, r * 0.8, 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#2C1810";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.85, 0.4, Math.PI * 1.4);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.85, Math.PI * 1.6, Math.PI * 2.15);
        ctx.stroke();
      }
      break;
    }
    case "honeycomb_amber": {
      ctx.fillStyle = "#FEF3C7";
      ctx.fillRect(0, 0, s, s);
      const r = 18;
      const dx = r * 1.5;
      const dy = r * Math.sqrt(3);
      ctx.strokeStyle = "#D97706";
      ctx.lineWidth = 3;
      for (let col = -1; col <= 6; col++) {
        for (let row = -1; row <= 6; row++) {
          const cx = col * dx;
          const cy = row * dy + (col % 2 === 0 ? 0 : dy / 2);
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k * Math.PI) / 3;
            const px = cx + r * Math.cos(a);
            const py = cy + r * Math.sin(a);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = (row + col) % 3 === 0 ? "#FDE68A" : "#FCD34D";
          ctx.fill();
          ctx.stroke();
        }
      }
      break;
    }
    case "linen_kraft": {
      ctx.fillStyle = "#D6B48C";
      ctx.fillRect(0, 0, s, s);
      ctx.strokeStyle = "rgba(120, 80, 40, 0.16)";
      ctx.lineWidth = 1;
      for (let i = 0; i < s; i += 4) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, s);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(s, i);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      for (let i = 2; i < s; i += 8) {
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(s, i);
        ctx.stroke();
      }
      break;
    }
    case "denim_indigo": {
      ctx.fillStyle = "#1E3A5F";
      ctx.fillRect(0, 0, s, s);
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1.2;
      for (let i = -s; i < s * 2; i += 4) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + s, s);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(15,23,42,0.22)";
      for (let i = 0; i < s; i += 6) {
        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(s, i);
        ctx.stroke();
      }
      break;
    }
    case "waves_aqua":
    default: {
      ctx.fillStyle = "#E0F2FE";
      ctx.fillRect(0, 0, s, s);
      const colors = ["#0284C7", "#38BDF8", "#0EA5E9", "#7DD3FC"];
      ctx.lineWidth = 6;
      for (let row = -1; row <= 5; row++) {
        ctx.strokeStyle = colors[((row % colors.length) + colors.length) % colors.length];
        const y = row * (s / 4);
        ctx.beginPath();
        ctx.moveTo(0, y + 10);
        ctx.bezierCurveTo(s * 0.25, y - 6, s * 0.75, y + 26, s, y + 10);
        ctx.stroke();
      }
      break;
    }
  }
}

const tileCache = new Map<string, HTMLCanvasElement>();
const previewUrlCache = new Map<string, string>();
const customImgCache = new Map<string, HTMLImageElement>();
const customMirrorCache = new Map<string, HTMLCanvasElement>();
const TILE_CACHE_MAX = 80;

function makeMirroredTile(
  source: HTMLCanvasElement | HTMLImageElement,
  w: number,
  h: number,
  mirrorX: boolean,
  mirrorY: boolean,
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = mirrorX ? w * 2 : w;
  c.height = mirrorY ? h * 2 : h;
  const ctx = c.getContext("2d");
  if (!ctx) return c;
  ctx.drawImage(source, 0, 0, w, h);
  if (mirrorX) {
    ctx.save();
    ctx.translate(w * 2, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, 0, 0, w, h);
    ctx.restore();
  }
  if (mirrorY) {
    ctx.save();
    ctx.translate(0, h * 2);
    ctx.scale(1, -1);
    ctx.drawImage(source, 0, 0, w, h);
    ctx.restore();
  }
  if (mirrorX && mirrorY) {
    ctx.save();
    ctx.translate(w * 2, h * 2);
    ctx.scale(-1, -1);
    ctx.drawImage(source, 0, 0, w, h);
    ctx.restore();
  }
  return c;
}

export function getPatternTileCanvas(
  patternId: string,
  mirrorX = false,
  mirrorY = false,
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const key = `${patternId}|${mirrorX ? 1 : 0}|${mirrorY ? 1 : 0}`;
  const hit = tileCache.get(key);
  if (hit) {
    tileCache.delete(key);
    tileCache.set(key, hit);
    return hit;
  }

  const baseKey = `${patternId}|0|0`;
  let base = tileCache.get(baseKey);
  if (!base) {
    base = document.createElement("canvas");
    base.width = 128;
    base.height = 128;
    const ctx = base.getContext("2d");
    if (ctx) drawBuiltinTile(ctx, patternId, 128);
    tileCache.set(baseKey, base);
  }

  const result = mirrorX || mirrorY ? makeMirroredTile(base, 128, 128, mirrorX, mirrorY) : base;
  if (mirrorX || mirrorY) {
    tileCache.set(key, result);
  }
  if (tileCache.size > TILE_CACHE_MAX) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) tileCache.delete(oldest);
  }
  return result;
}

export function getPatternPreviewDataUrl(patternId: string): string {
  const hit = previewUrlCache.get(patternId);
  if (hit) return hit;
  const tile = getPatternTileCanvas(patternId, false, false);
  if (!tile) return "";
  const url = tile.toDataURL("image/png");
  previewUrlCache.set(patternId, url);
  return url;
}

export function getCustomPatternTile(
  dataUrl: string,
  mirrorX: boolean,
  mirrorY: boolean,
  onLoad?: () => void,
): HTMLCanvasElement | HTMLImageElement | null {
  if (typeof document === "undefined" || !dataUrl) return null;
  let img = customImgCache.get(dataUrl);
  if (!img) {
    img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      onLoad?.();
    };
    img.src = dataUrl;
    customImgCache.set(dataUrl, img);
    return null;
  }
  if (!img.complete || img.naturalWidth === 0) return null;
  if (!mirrorX && !mirrorY) return img;
  const mKey = `${dataUrl.slice(0, 48)}|${dataUrl.length}|${mirrorX ? 1 : 0}|${mirrorY ? 1 : 0}`;
  const cached = customMirrorCache.get(mKey);
  if (cached) return cached;
  const mirrored = makeMirroredTile(img, img.naturalWidth, img.naturalHeight, mirrorX, mirrorY);
  customMirrorCache.set(mKey, mirrored);
  return mirrored;
}

export function drawShapeVisualFill(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  bounds: { x: number; y: number; width: number; height: number },
  fillStyle: ShapeFillStyle,
  pxPerMm: number,
  onAsyncImageLoad?: () => void,
): boolean {
  if (!fillStyle || fillStyle.kind === "none") return false;
  const opacity = resolveFillOpacity(fillStyle);
  if (opacity <= 0.001) return true;

  ctx.save();
  ctx.clip(path, "evenodd");
  ctx.globalAlpha *= opacity;

  if (fillStyle.kind === "solid") {
    ctx.fillStyle = fillStyle.colorHex || "#7C3AED";
    ctx.fillRect(bounds.x - 1, bounds.y - 1, bounds.width + 2, bounds.height + 2);
    ctx.restore();
    return true;
  }

  if (fillStyle.kind === "gradient") {
    const c1 = fillStyle.gradientColor1 || "#7C3AED";
    const c2 = fillStyle.gradientColor2 || "#10B981";
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    if (fillStyle.gradientType === "radial") {
      const r = Math.max(1, Math.hypot(bounds.width, bounds.height) * 0.5);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
    } else {
      const rad = ((fillStyle.gradientAngleDeg ?? 45) * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = Math.sin(rad);
      const halfSpan = (Math.abs(bounds.width * dx) + Math.abs(bounds.height * dy)) * 0.5;
      const grad = ctx.createLinearGradient(
        cx - dx * halfSpan,
        cy - dy * halfSpan,
        cx + dx * halfSpan,
        cy + dy * halfSpan,
      );
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
    }
    ctx.fillRect(bounds.x - 1, bounds.y - 1, bounds.width + 2, bounds.height + 2);
    ctx.restore();
    return true;
  }

  if (fillStyle.kind === "pattern") {
    const mirrorX = Boolean(fillStyle.patternMirrorX);
    const mirrorY = Boolean(fillStyle.patternMirrorY);
    const tile = fillStyle.patternDataUrl
      ? getCustomPatternTile(fillStyle.patternDataUrl, mirrorX, mirrorY, onAsyncImageLoad)
      : getPatternTileCanvas(fillStyle.patternId || "chevron_blue", mirrorX, mirrorY);

    if (!tile) {
      ctx.restore();
      return false;
    }

    const tileW = tile instanceof HTMLImageElement ? tile.naturalWidth : tile.width;
    const tileH = tile instanceof HTMLImageElement ? tile.naturalHeight : tile.height;
    if (tileW < 1 || tileH < 1) {
      ctx.restore();
      return false;
    }

    const angleDeg = fillStyle.patternAngleDeg ?? 0;
    const oxPx = (fillStyle.patternOffsetXMm ?? 0) * pxPerMm;
    const oyPx = -(fillStyle.patternOffsetYMm ?? 0) * pxPerMm;

    if (fillStyle.patternPreserveAspect === false) {
      const cx = bounds.x + bounds.width / 2 + oxPx;
      const cy = bounds.y + bounds.height / 2 + oyPx;
      ctx.translate(cx, cy);
      ctx.rotate((angleDeg * Math.PI) / 180);
      ctx.drawImage(tile, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
      ctx.restore();
      return true;
    }

    const pattern = ctx.createPattern(tile, "repeat");
    if (pattern) {
      const baseTileSpan = mirrorX ? tileW * 0.5 : tileW;
      const scalePct = Math.max(10, Math.min(800, fillStyle.patternScalePct ?? 100));
      const scaleFactor = ((scalePct / 100) * (BASE_PATTERN_TILE_MM * pxPerMm)) / baseTileSpan;
      const cx = bounds.x + bounds.width / 2 + oxPx;
      const cy = bounds.y + bounds.height / 2 + oyPx;
      const matrix = new DOMMatrix()
        .translateSelf(cx, cy)
        .rotateSelf(angleDeg)
        .scaleSelf(scaleFactor, scaleFactor)
        .translateSelf(-tileW / 2, -tileH / 2);
      pattern.setTransform(matrix);
      ctx.fillStyle = pattern;
      ctx.fillRect(bounds.x - 1, bounds.y - 1, bounds.width + 2, bounds.height + 2);
      ctx.restore();
      return true;
    }
  }

  ctx.restore();
  return false;
}

export function hydrateShapesWithFillPatternDataUrls(shapes: CanvasShape[]): CanvasShape[] {
  let anyChanged = false;
  const next = shapes.map((sh) => {
    if (sh.type === "line" || sh.type === "image") return sh;
    const fs = sh.fillStyle;
    if (!fs || fs.kind !== "pattern" || fs.patternDataUrl) return sh;
    const url = getPatternPreviewDataUrl(fs.patternId || "chevron_blue");
    if (!url) return sh;
    anyChanged = true;
    return {
      ...sh,
      fillStyle: {
        ...fs,
        patternDataUrl: url,
      },
    };
  });
  return anyChanged ? next : shapes;
}

export function resizeImageFileToPatternDataUrl(file: File, maxDimPx = 512): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Desen dosyası okunamadı."));
    reader.onload = () => {
      const rawUrl = typeof reader.result === "string" ? reader.result : "";
      if (!rawUrl) {
        reject(new Error("Geçersiz görsel verisi."));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("Görsel çözümlenemedi."));
      img.onload = () => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (w <= maxDimPx && h <= maxDimPx) {
          resolve(rawUrl);
          return;
        }
        const s = maxDimPx / Math.max(w, h);
        const tw = Math.max(1, Math.round(w * s));
        const th = Math.max(1, Math.round(h * s));
        const c = document.createElement("canvas");
        c.width = tw;
        c.height = th;
        const ctx = c.getContext("2d");
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, tw, th);
        resolve(c.toDataURL("image/png"));
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}
