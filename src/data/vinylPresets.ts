export interface VinylMaterialPreset {
  id: string;
  name: string;
  bladeOffsetMm: number;
  overcutMm: number;
  hpglForceGf: number;
  mirrorHorizontal: boolean;
  speedMmMin: number;
  passes: number;
  note: string;
}

export const VINYL_MATERIAL_PRESETS: VinylMaterialPreset[] = [
  {
    id: "oracal-651",
    name: "Oracal 651 (Kiss-Cut)",
    bladeOffsetMm: 0.25,
    overcutMm: 0.3,
    hpglForceGf: 14,
    mirrorHorizontal: false,
    speedMmMin: 1800,
    passes: 1,
    note: "Standart dış mekan yapışkanlı vinil, taşıyıcı kağıt kesilmeden.",
  },
  {
    id: "htv-standard",
    name: "HTV / Ütü Vinil (Ayna)",
    bladeOffsetMm: 0.25,
    overcutMm: 0.35,
    hpglForceGf: 16,
    mirrorHorizontal: true,
    speedMmMin: 1500,
    passes: 1,
    note: "Tekstil transfer vinili — yatay aynalama otomatik açılır.",
  },
  {
    id: "htv-flock",
    name: "Flock / Simli HTV (2 Geçiş)",
    bladeOffsetMm: 0.4,
    overcutMm: 0.5,
    hpglForceGf: 26,
    mirrorHorizontal: true,
    speedMmMin: 900,
    passes: 2,
    note: "Kalın dokulu/simli transfer vinil — 2 geçiş ve ayna açık.",
  },
  {
    id: "sticker-kiss",
    name: "Sticker Kağıdı (Kiss-Cut)",
    bladeOffsetMm: 0.25,
    overcutMm: 0.25,
    hpglForceGf: 12,
    mirrorHorizontal: false,
    speedMmMin: 2000,
    passes: 1,
    note: "Hafif basınçlı çıkartma kağıdı yarım kesim.",
  },
  {
    id: "cardstock-250",
    name: "Karton 250g (Die-Cut)",
    bladeOffsetMm: 0.45,
    overcutMm: 0.6,
    hpglForceGf: 32,
    mirrorHorizontal: false,
    speedMmMin: 800,
    passes: 2,
    note: "Kalın karton tam kesim — 60° bıçak ve mat önerilir.",
  },
  {
    id: "pen-foil",
    name: "Kalem / Folyo Çizim",
    bladeOffsetMm: 0.0,
    overcutMm: 0.0,
    hpglForceGf: 0,
    mirrorHorizontal: false,
    speedMmMin: 2400,
    passes: 1,
    note: "Drag-knife ofset kapalı, kalem veya folyo ucu için.",
  },
];
