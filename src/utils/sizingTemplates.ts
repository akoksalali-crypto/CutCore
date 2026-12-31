import type { VectorShape, VectorSubpath } from "../types";
import { buildVectorShapeFromPolylines } from "./cadGeometry";

export interface SizingTemplateDef {
  id: string;
  label: string;
  category: "Tişört" | "Kupa" | "Çanta" | "Kart";
  widthMm: number;
  heightMm: number;
}

export const SIZING_TEMPLATES: SizingTemplateDef[] = [
  { id: "tshirt_s", label: "Tişört S (46×68 cm)", category: "Tişört", widthMm: 460, heightMm: 680 },
  { id: "tshirt_m", label: "Tişört M (51×71 cm)", category: "Tişört", widthMm: 510, heightMm: 710 },
  { id: "tshirt_l", label: "Tişört L (56×74 cm)", category: "Tişört", widthMm: 560, heightMm: 740 },
  { id: "tshirt_xl", label: "Tişört XL (61×77 cm)", category: "Tişört", widthMm: 610, heightMm: 770 },
  { id: "mug_11oz", label: "Kupa 11 oz (200×85 mm)", category: "Kupa", widthMm: 200, heightMm: 85 },
  { id: "mug_15oz", label: "Kupa 15 oz (210×100 mm)", category: "Kupa", widthMm: 210, heightMm: 100 },
  { id: "tote_bag", label: "Bez Çanta (35×38 cm)", category: "Çanta", widthMm: 350, heightMm: 380 },
  { id: "card_a6", label: "Kart A6 Açık (210×148 mm)", category: "Kart", widthMm: 210, heightMm: 148 },
  { id: "card_a5", label: "Kart A5 Açık (297×210 mm)", category: "Kart", widthMm: 297, heightMm: 210 },
];

function rectPath(x: number, y: number, w: number, h: number): VectorSubpath {
  return {
    points: [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    closed: true,
    customStart: false,
  };
}

export function buildSizingTemplatePolylines(
  templateId: string,
  centerXMm: number,
  centerYMm: number,
): VectorSubpath[] {
  const def = SIZING_TEMPLATES.find((t) => t.id === templateId);
  if (!def) return [];
  const w = def.widthMm;
  const h = def.heightMm;
  const x0 = centerXMm - w * 0.5;
  const y0 = centerYMm - h * 0.5;

  if (def.category === "Tişört") {
    const bodyW = w * 0.68;
    const bx0 = centerXMm - bodyW * 0.5;
    const bx1 = centerXMm + bodyW * 0.5;
    const sleeveDrop = h * 0.28;
    const armpitY = y0 + h - sleeveDrop;
    const neckHalf = bodyW * 0.22;
    const neckDepth = h * 0.085;
    const shoulderY = y0 + h * 0.94;
    const outline: VectorSubpath = {
      points: [
        [bx0, y0],
        [bx1, y0],
        [bx1, armpitY],
        [x0 + w, armpitY + h * 0.04],
        [x0 + w * 0.92, shoulderY],
        [centerXMm + neckHalf, y0 + h],
        [centerXMm + neckHalf * 0.55, y0 + h - neckDepth],
        [centerXMm - neckHalf * 0.55, y0 + h - neckDepth],
        [centerXMm - neckHalf, y0 + h],
        [x0 + w * 0.08, shoulderY],
        [x0, armpitY + h * 0.04],
        [bx0, armpitY],
      ],
      closed: true,
      customStart: false,
    };
    // Baskı alanı kılavuzu (göğüs bölgesi ~%60 genişlik, %40 yükseklik)
    const printW = bodyW * 0.72;
    const printH = h * 0.42;
    const printBox = rectPath(
      centerXMm - printW * 0.5,
      y0 + h * 0.42,
      printW,
      printH,
    );
    return [outline, printBox];
  }

  if (def.category === "Çanta") {
    const body = rectPath(x0, y0, w, h);
    const strapW = w * 0.42;
    const strapH = h * 0.34;
    const strapOuter = rectPath(centerXMm - strapW * 0.5, y0 + h, strapW, strapH);
    const printW = w * 0.72;
    const printH = h * 0.62;
    const printBox = rectPath(
      centerXMm - printW * 0.5,
      y0 + (h - printH) * 0.5,
      printW,
      printH,
    );
    return [body, strapOuter, printBox];
  }

  if (def.category === "Kupa") {
    const outer = rectPath(x0, y0, w, h);
    const pad = 8;
    const safe = rectPath(x0 + pad, y0 + pad, w - pad * 2, h - pad * 2);
    return [outer, safe];
  }

  // Kart (A6 / A5 açık form + orta kırım çizgisi)
  const outer = rectPath(x0, y0, w, h);
  const foldLine: VectorSubpath = {
    points: [
      [centerXMm, y0],
      [centerXMm, y0 + h],
    ],
    closed: false,
    customStart: false,
  };
  return [outer, foldLine];
}

export function createSizingTemplateShape(
  id: string,
  templateId: string,
  workWidthMm: number,
  workHeightMm: number,
): VectorShape | null {
  const polys = buildSizingTemplatePolylines(
    templateId,
    workWidthMm * 0.5,
    workHeightMm * 0.5,
  );
  if (polys.length === 0) return null;
  const shape = buildVectorShapeFromPolylines(id, "layer-tool-1", polys);
  if (!shape) return null;
  return {
    ...shape,
    locked: false,
  };
}
