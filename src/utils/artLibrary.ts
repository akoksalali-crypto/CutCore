import type { VectorSubpath } from "../types";

export interface ArtLibraryItem {
  id: string;
  name: string;
  widthMm: number;
  heightMm: number;
  paths: VectorSubpath[];
  createdAt: number;
}

export interface ArtLibraryCollection {
  id: string;
  name: string;
  builtIn?: boolean;
  items: ArtLibraryItem[];
}

export const ART_LIBRARY_KEY = "lightcore-art-library-v1";

function starPoints(outerR: number, innerR: number, spikes = 5): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI / 2 + (i * Math.PI) / spikes;
    pts.push([outerR + r * Math.cos(ang), outerR + r * Math.sin(ang)]);
  }
  return pts;
}

function heartPoints(size: number): [number, number][] {
  const pts: [number, number][] = [];
  const n = 48;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([((x + 16) / 32) * size, ((y + 17) / 30) * size]);
  }
  return pts;
}

export function buildStarterLibrary(): ArtLibraryCollection {
  return {
    id: "lib-starter",
    name: "Temel Şekiller",
    builtIn: true,
    items: [
      {
        id: "art-star",
        name: "Yıldız (5 Köşe)",
        widthMm: 40,
        heightMm: 40,
        paths: [{ closed: true, points: starPoints(20, 8.5, 5) }],
        createdAt: 0,
      },
      {
        id: "art-heart",
        name: "Kalp",
        widthMm: 40,
        heightMm: 37.5,
        paths: [{ closed: true, points: heartPoints(40) }],
        createdAt: 0,
      },
      {
        id: "art-arrow",
        name: "Sağ Ok",
        widthMm: 44,
        heightMm: 26,
        paths: [
          {
            closed: true,
            points: [
              [0, 8],
              [26, 8],
              [26, 0],
              [44, 13],
              [26, 26],
              [26, 18],
              [0, 18],
            ],
          },
        ],
        createdAt: 0,
      },
      {
        id: "art-frame",
        name: "Çerçeve (İç Boşluklu)",
        widthMm: 50,
        heightMm: 35,
        paths: [
          {
            closed: true,
            points: [
              [0, 0],
              [50, 0],
              [50, 35],
              [0, 35],
            ],
          },
          {
            closed: true,
            points: [
              [5, 5],
              [45, 5],
              [45, 30],
              [5, 30],
            ],
          },
        ],
        createdAt: 0,
      },
    ],
  };
}

export function loadArtLibraries(): ArtLibraryCollection[] {
  if (typeof window === "undefined") return [buildStarterLibrary()];
  try {
    const raw = window.localStorage.getItem(ART_LIBRARY_KEY);
    if (!raw) return [buildStarterLibrary()];
    const parsed = JSON.parse(raw) as ArtLibraryCollection[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [buildStarterLibrary()];
    return parsed;
  } catch {
    return [buildStarterLibrary()];
  }
}

export function saveArtLibraries(libs: ArtLibraryCollection[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ART_LIBRARY_KEY, JSON.stringify(libs));
  } catch {
    // ignore storage quota errors
  }
}

export function artItemToSvgPath(item: ArtLibraryItem): string {
  const h = Math.max(1, item.heightMm);
  return item.paths
    .filter((sp) => sp.points.length >= 2)
    .map((sp) => {
      const cmd = sp.points
        .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)},${(h - y).toFixed(2)}`)
        .join(" ");
      return sp.closed ? `${cmd} Z` : cmd;
    })
    .join(" ");
}
