use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use image::imageops::FilterType;
use image::{DynamicImage, Rgb, RgbImage};
use lyon_geom::{point, CubicBezierSegment};
use serde::{Deserialize, Serialize};

use crate::cam::gcode_engine::{ImageCropRect, VectorSubpath};
use super::apply_crop_dynamic;

const PREVIEW_MAX_WIDTH_PX: u32 = 720;
const HIGH_QUALITY_MAX_WIDTH_PX: u32 = 1600;
const MAX_CONTOURS: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TraceMode {
    #[default]
    Contour,
    ColorLayers,
    Centerline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ColorStackMode {
    #[default]
    Cutout,
    Stacked,
}

fn default_true() -> bool {
    true
}
fn default_denoise() -> u8 {
    1
}
fn default_corner_angle() -> f64 {
    55.0
}
fn default_color_count() -> u8 {
    4
}
fn default_spur_prune() -> u32 {
    6
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceImageRequest {
    pub path: String,
    pub target_width_mm: f64,
    /// 0..=255 üst luminance eşiği
    pub threshold: u8,
    pub invert: bool,
    /// Douglas-Peucker / Bézier sadeleştirme toleransı (mm)
    pub smooth_mm: f64,
    pub min_area_px: f64,
    pub remove_speckles: bool,
    #[serde(default)]
    pub mode: TraceMode,
    #[serde(default)]
    pub auto_threshold: bool,
    #[serde(default)]
    pub threshold_low: u8,
    #[serde(default = "default_denoise")]
    pub denoise_level: u8,
    #[serde(default = "default_true")]
    pub fit_bezier: bool,
    #[serde(default = "default_corner_angle")]
    pub corner_angle_deg: f64,
    #[serde(default = "default_color_count")]
    pub color_count: u8,
    #[serde(default = "default_true")]
    pub ignore_background: bool,
    #[serde(default)]
    pub color_stack_mode: ColorStackMode,
    #[serde(default = "default_spur_prune")]
    pub spur_prune_px: u32,
    #[serde(default)]
    pub high_quality: bool,
    #[serde(default)]
    pub crop: Option<ImageCropRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceLayerOutput {
    pub id: String,
    pub name: String,
    pub color_hex: String,
    pub svg_path_d: String,
    pub paths: Vec<VectorSubpath>,
    pub contour_count: usize,
    pub point_count: usize,
    pub area_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceImageResult {
    pub paths: Vec<VectorSubpath>,
    pub width_mm: f64,
    pub height_mm: f64,
    pub contour_count: usize,
    pub point_count: usize,
    pub effective_threshold: u8,
    pub layers: Vec<TraceLayerOutput>,
    pub svg_document: String,
}

struct CachedSource {
    path: String,
    file_len: u64,
    mtime_secs: u64,
    image: Arc<DynamicImage>,
}

static SOURCE_CACHE: OnceLock<Mutex<Option<CachedSource>>> = OnceLock::new();

pub(crate) fn load_cached_image(path: &str) -> Result<Arc<DynamicImage>, String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Görsel dosyası okunamadı ({path}): {e}"))?;
    let file_len = meta.len();
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let cache = SOURCE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.as_ref() {
            if entry.path == path && entry.file_len == file_len && entry.mtime_secs == mtime_secs {
                return Ok(Arc::clone(&entry.image));
            }
        }
    }

    let decoded = Arc::new(
        image::open(path).map_err(|e| format!("Görsel açılamadı ({path}): {e}"))?,
    );
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedSource {
            path: path.to_string(),
            file_len,
            mtime_secs,
            image: Arc::clone(&decoded),
        });
    }
    Ok(decoded)
}

#[inline]
fn rgb_luminance(px: &Rgb<u8>) -> f32 {
    0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32
}

/// Alpha-to-white kompozisyon + opsiyonel ölçekleme
fn prepare_rgb(src: &DynamicImage, max_width: u32) -> RgbImage {
    let nw = src.width();
    let nh = src.height();
    let rgba = src.to_rgba8();
    let mut rgb = RgbImage::new(nw, nh);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as f32 / 255.0;
        let ia = 1.0 - a;
        let r = (px[0] as f32 * a + 255.0 * ia).round() as u8;
        let g = (px[1] as f32 * a + 255.0 * ia).round() as u8;
        let b = (px[2] as f32 * a + 255.0 * ia).round() as u8;
        rgb.put_pixel(x, y, Rgb([r, g, b]));
    }
    if nw > max_width {
        let s = max_width as f64 / nw as f64;
        let th = ((nh as f64) * s).round().max(1.0) as u32;
        image::imageops::resize(&rgb, max_width, th, FilterType::Triangle)
    } else {
        rgb
    }
}

/// 3×3 kanal bazlı medyan filtre — JPEG halo/tuz-biber gürültüsünü kenarları koruyarak temizler.
fn median_filter_3x3(img: &RgbImage) -> RgbImage {
    let (w, h) = img.dimensions();
    if w < 3 || h < 3 {
        return img.clone();
    }
    let mut out = img.clone();
    let mut r_buf = [0u8; 9];
    let mut g_buf = [0u8; 9];
    let mut b_buf = [0u8; 9];
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let mut k = 0;
            for dy in -1_i32..=1 {
                for dx in -1_i32..=1 {
                    let p = img.get_pixel((x as i32 + dx) as u32, (y as i32 + dy) as u32);
                    r_buf[k] = p[0];
                    g_buf[k] = p[1];
                    b_buf[k] = p[2];
                    k += 1;
                }
            }
            r_buf.sort_unstable();
            g_buf.sort_unstable();
            b_buf.sort_unstable();
            out.put_pixel(x, y, Rgb([r_buf[4], g_buf[4], b_buf[4]]));
        }
    }
    out
}

/// 3×3 kenar-duyarlı bilateral filtre — ağır JPEG blok izlerini yumuşatır.
fn bilateral_filter_3x3(img: &RgbImage, sigma_color: f32) -> RgbImage {
    let (w, h) = img.dimensions();
    if w < 3 || h < 3 {
        return img.clone();
    }
    let inv_2s2 = 1.0 / (2.0 * sigma_color * sigma_color);
    let mut out = img.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let c = img.get_pixel(x, y);
            let cr = c[0] as f32;
            let cg = c[1] as f32;
            let cb = c[2] as f32;
            let mut sum_w = 0.0_f32;
            let mut sr = 0.0_f32;
            let mut sg = 0.0_f32;
            let mut sb = 0.0_f32;
            for dy in -1_i32..=1 {
                for dx in -1_i32..=1 {
                    let p = img.get_pixel((x as i32 + dx) as u32, (y as i32 + dy) as u32);
                    let pr = p[0] as f32;
                    let pg = p[1] as f32;
                    let pb = p[2] as f32;
                    let dr = pr - cr;
                    let dg = pg - cg;
                    let db = pb - cb;
                    let dc2 = dr * dr + dg * dg + db * db;
                    let spatial = if dx == 0 && dy == 0 {
                        1.0
                    } else if dx == 0 || dy == 0 {
                        0.75
                    } else {
                        0.5
                    };
                    let weight = spatial * (-dc2 * inv_2s2).exp();
                    sum_w += weight;
                    sr += pr * weight;
                    sg += pg * weight;
                    sb += pb * weight;
                }
            }
            if sum_w > 1e-6 {
                out.put_pixel(
                    x,
                    y,
                    Rgb([
                        (sr / sum_w).round().clamp(0.0, 255.0) as u8,
                        (sg / sum_w).round().clamp(0.0, 255.0) as u8,
                        (sb / sum_w).round().clamp(0.0, 255.0) as u8,
                    ]),
                );
            }
        }
    }
    out
}

fn denoise_rgb(img: &RgbImage, level: u8) -> RgbImage {
    match level {
        0 => img.clone(),
        1 => median_filter_3x3(img),
        _ => {
            let m = median_filter_3x3(img);
            bilateral_filter_3x3(&m, 28.0)
        }
    }
}

/// Otsu sınıflar-arası varyans maksimizasyonu ile otomatik luminance eşiği.
pub fn compute_otsu_threshold(img: &RgbImage) -> u8 {
    let mut hist = [0_u64; 256];
    for px in img.pixels() {
        let bin = rgb_luminance(px).round().clamp(0.0, 255.0) as usize;
        hist[bin] += 1;
    }
    let total = (img.width() as u64) * (img.height() as u64);
    if total == 0 {
        return 128;
    }
    let mut sum_all = 0.0_f64;
    for (i, &c) in hist.iter().enumerate() {
        sum_all += (i as f64) * (c as f64);
    }

    let mut sum_bg = 0.0_f64;
    let mut w_bg = 0_u64;
    let mut max_var = -1.0_f64;
    let mut best_sum = 0_u64;
    let mut best_count = 0_u64;
    for (t, &c) in hist.iter().enumerate() {
        w_bg += c;
        if w_bg == 0 {
            continue;
        }
        let w_fg = total - w_bg;
        if w_fg == 0 {
            break;
        }
        sum_bg += (t as f64) * (c as f64);
        let m_bg = sum_bg / (w_bg as f64);
        let m_fg = (sum_all - sum_bg) / (w_fg as f64);
        let diff = m_bg - m_fg;
        let between = (w_bg as f64) * (w_fg as f64) * diff * diff;
        if between > max_var + 1e-6 {
            max_var = between;
            best_sum = t as u64;
            best_count = 1;
        } else if (between - max_var).abs() <= 1e-6 {
            best_sum += t as u64;
            best_count += 1;
        }
    }
    let best = if best_count > 0 {
        ((best_sum as f64 / best_count as f64).round()) as u8
    } else {
        128
    };
    best.clamp(16, 240)
}

fn clean_binary_speckles(mask: &mut [bool], w: usize, h: usize) {
    if w <= 2 || h <= 2 {
        return;
    }
    let orig = mask.to_vec();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let mut count = 0_u8;
            for dy in -1_isize..=1 {
                for dx in -1_isize..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    if orig[(y as isize + dy) as usize * w + (x as isize + dx) as usize] {
                        count += 1;
                    }
                }
            }
            let idx = y * w + x;
            if orig[idx] && count <= 1 {
                mask[idx] = false;
            } else if !orig[idx] && count >= 7 {
                mask[idx] = true;
            }
        }
    }
}

fn perp_dist(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let len = dx.hypot(dy);
    if len < 1e-9 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    ((dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]).abs()) / len
}

fn rdp(pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    if pts.len() <= 2 || eps <= 1e-6 {
        return pts.to_vec();
    }
    let mut max_d = 0.0;
    let mut idx = 0;
    let first = pts[0];
    let last = pts[pts.len() - 1];
    for (i, &p) in pts.iter().enumerate().take(pts.len() - 1).skip(1) {
        let d = perp_dist(p, first, last);
        if d > max_d {
            max_d = d;
            idx = i;
        }
    }
    if max_d > eps {
        let mut left = rdp(&pts[..=idx], eps);
        let right = rdp(&pts[idx..], eps);
        left.pop();
        left.extend(right);
        left
    } else {
        vec![first, last]
    }
}

fn rdp_closed(pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    if pts.len() <= 3 || eps <= 1e-6 {
        return pts.to_vec();
    }
    let mut closed = Vec::with_capacity(pts.len() + 1);
    closed.extend_from_slice(pts);
    closed.push(pts[0]);
    let mut simplified = rdp(&closed, eps);
    if simplified.len() >= 2 {
        simplified.pop();
    }
    simplified
}

fn chaikin_smooth(pts: &[[f64; 2]], closed: bool) -> Vec<[f64; 2]> {
    let n = pts.len();
    if n < 3 {
        return pts.to_vec();
    }
    let mut out = Vec::with_capacity(n * 2);
    let segs = if closed { n } else { n - 1 };
    for i in 0..segs {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    out
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    let mut sum = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

fn quantize_pt(x: f64, y: f64) -> (i64, i64) {
    ((x * 2.0).round() as i64, (y * 2.0).round() as i64)
}

fn quantize_subpixel(x: f64, y: f64) -> (i64, i64) {
    ((x * 100.0).round() as i64, (y * 100.0).round() as i64)
}

/// 3×3 Gauss yumuşatma (sürekli gri tonlama alanı için — merdiven etkisini kırar).
fn smooth_scalar_field_3x3(field: &[f32], w: usize, h: usize) -> Vec<f32> {
    if w < 3 || h < 3 {
        return field.to_vec();
    }
    let mut out = field.to_vec();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let sum = field[(y - 1) * w + (x - 1)]
                + 2.0 * field[(y - 1) * w + x]
                + field[(y - 1) * w + (x + 1)]
                + 2.0 * field[y * w + (x - 1)]
                + 4.0 * field[y * w + x]
                + 2.0 * field[y * w + (x + 1)]
                + field[(y + 1) * w + (x - 1)]
                + 2.0 * field[(y + 1) * w + x]
                + field[(y + 1) * w + (x + 1)];
            out[y * w + x] = sum / 16.0;
        }
    }
    out
}

/// Sürekli skaler alanda alt-piksel (lineer enterpolasyonlu) Marching Squares konturları.
fn marching_squares_subpixel(field: &[f32], w: usize, h: usize, iso: f32) -> Vec<Vec<[f64; 2]>> {
    let pw = w + 2;
    let ph = h + 2;
    let out_val = iso - 128.0;
    let val_at = |x: usize, y: usize| -> f32 {
        if x == 0 || y == 0 || x == pw - 1 || y == ph - 1 {
            out_val
        } else {
            field[(y - 1) * w + (x - 1)]
        }
    };
    let interp = |v0: f32, v1: f32| -> f64 {
        let denom = v1 - v0;
        if denom.abs() < 1e-5 {
            0.5
        } else {
            ((iso - v0) / denom).clamp(0.05, 0.95) as f64
        }
    };

    type ContourEdge = ([f64; 2], [f64; 2]);
    let mut adj: HashMap<(i64, i64), Vec<ContourEdge>> = HashMap::new();
    let mut all_edges: Vec<ContourEdge> = Vec::new();

    for y in 0..ph - 1 {
        for x in 0..pw - 1 {
            let v_tl = val_at(x, y);
            let v_tr = val_at(x + 1, y);
            let v_br = val_at(x + 1, y + 1);
            let v_bl = val_at(x, y + 1);

            let tl = (v_tl >= iso) as u8;
            let tr = (v_tr >= iso) as u8;
            let br = (v_br >= iso) as u8;
            let bl = (v_bl >= iso) as u8;
            let case = (tl << 3) | (tr << 2) | (br << 1) | bl;
            if case == 0 || case == 15 {
                continue;
            }
            let xf = x as f64;
            let yf = y as f64;
            let top = [xf + interp(v_tl, v_tr), yf];
            let right = [xf + 1.0, yf + interp(v_tr, v_br)];
            let bot = [xf + interp(v_bl, v_br), yf + 1.0];
            let left = [xf, yf + interp(v_tl, v_bl)];

            let segs: &[[[f64; 2]; 2]] = match case {
                1 => &[[left, bot]],
                2 => &[[bot, right]],
                3 => &[[left, right]],
                4 => &[[right, top]],
                5 => &[[left, top], [bot, right]],
                6 => &[[bot, top]],
                7 => &[[left, top]],
                8 => &[[top, left]],
                9 => &[[top, bot]],
                10 => &[[top, left], [right, bot]],
                11 => &[[top, right]],
                12 => &[[right, left]],
                13 => &[[right, bot]],
                14 => &[[bot, left]],
                _ => &[],
            };

            for &[a, b] in segs {
                all_edges.push((a, b));
                adj.entry(quantize_subpixel(a[0], a[1]))
                    .or_default()
                    .push((a, b));
            }
        }
    }

    let mut used_map: HashMap<(i64, i64), Vec<bool>> = adj
        .iter()
        .map(|(k, v)| (*k, vec![false; v.len()]))
        .collect();
    let mut contours = Vec::new();

    for (start_a, start_b) in all_edges {
        let ka = quantize_subpixel(start_a[0], start_a[1]);
        let mut found = false;
        if let (Some(list), Some(used)) = (adj.get(&ka), used_map.get_mut(&ka)) {
            for (i, &(_, eb)) in list.iter().enumerate() {
                if !used[i]
                    && quantize_subpixel(eb[0], eb[1]) == quantize_subpixel(start_b[0], start_b[1])
                {
                    used[i] = true;
                    found = true;
                    break;
                }
            }
        }
        if !found {
            continue;
        }

        let mut poly = vec![start_a, start_b];
        let mut cur = start_b;

        loop {
            let kc = quantize_subpixel(cur[0], cur[1]);
            if kc == ka {
                poly.pop();
                break;
            }
            let mut next_pt = None;
            if let (Some(list), Some(used)) = (adj.get(&kc), used_map.get_mut(&kc)) {
                for (i, &(_, nb)) in list.iter().enumerate() {
                    if !used[i] {
                        used[i] = true;
                        next_pt = Some(nb);
                        break;
                    }
                }
            }
            let Some(np) = next_pt else {
                break;
            };
            poly.push(np);
            cur = np;
            if poly.len() > 200_000 {
                break;
            }
        }

        if poly.len() >= 3 {
            contours.push(poly);
            if contours.len() >= MAX_CONTOURS {
                break;
            }
        }
    }

    contours
}

/// Marching Squares ile ikili matristen kapalı konturları çıkarır.
fn marching_squares_contours(mask: &[bool], w: usize, h: usize) -> Vec<Vec<[f64; 2]>> {
    let pw = w + 2;
    let ph = h + 2;
    let at = |x: usize, y: usize| -> bool {
        if x == 0 || y == 0 || x == pw - 1 || y == ph - 1 {
            false
        } else {
            mask[(y - 1) * w + (x - 1)]
        }
    };

    type ContourEdge = ([f64; 2], [f64; 2]);
    let mut adj: HashMap<(i64, i64), Vec<ContourEdge>> = HashMap::new();
    let mut all_edges: Vec<ContourEdge> = Vec::new();

    for y in 0..ph - 1 {
        for x in 0..pw - 1 {
            let tl = at(x, y) as u8;
            let tr = at(x + 1, y) as u8;
            let br = at(x + 1, y + 1) as u8;
            let bl = at(x, y + 1) as u8;
            let case = (tl << 3) | (tr << 2) | (br << 1) | bl;
            if case == 0 || case == 15 {
                continue;
            }
            let xf = x as f64;
            let yf = y as f64;
            let top = [xf + 0.5, yf];
            let right = [xf + 1.0, yf + 0.5];
            let bot = [xf + 0.5, yf + 1.0];
            let left = [xf, yf + 0.5];

            let segs: &[[[f64; 2]; 2]] = match case {
                1 => &[[left, bot]],
                2 => &[[bot, right]],
                3 => &[[left, right]],
                4 => &[[right, top]],
                5 => &[[left, top], [bot, right]],
                6 => &[[bot, top]],
                7 => &[[left, top]],
                8 => &[[top, left]],
                9 => &[[top, bot]],
                10 => &[[top, left], [right, bot]],
                11 => &[[top, right]],
                12 => &[[right, left]],
                13 => &[[right, bot]],
                14 => &[[bot, left]],
                _ => &[],
            };

            for &[a, b] in segs {
                all_edges.push((a, b));
                adj.entry(quantize_pt(a[0], a[1])).or_default().push((a, b));
            }
        }
    }

    let mut used_map: HashMap<(i64, i64), Vec<bool>> = adj
        .iter()
        .map(|(k, v)| (*k, vec![false; v.len()]))
        .collect();
    let mut contours = Vec::new();

    for (start_a, start_b) in all_edges {
        let ka = quantize_pt(start_a[0], start_a[1]);
        let mut found = false;
        if let (Some(list), Some(used)) = (adj.get(&ka), used_map.get_mut(&ka)) {
            for (i, &(_, eb)) in list.iter().enumerate() {
                if !used[i] && quantize_pt(eb[0], eb[1]) == quantize_pt(start_b[0], start_b[1]) {
                    used[i] = true;
                    found = true;
                    break;
                }
            }
        }
        if !found {
            continue;
        }

        let mut poly = vec![start_a, start_b];
        let mut cur = start_b;

        loop {
            let kc = quantize_pt(cur[0], cur[1]);
            if kc == ka {
                poly.pop();
                break;
            }
            let mut next_pt = None;
            if let (Some(list), Some(used)) = (adj.get(&kc), used_map.get_mut(&kc)) {
                for (i, &(_, nb)) in list.iter().enumerate() {
                    if !used[i] {
                        used[i] = true;
                        next_pt = Some(nb);
                        break;
                    }
                }
            }
            let Some(np) = next_pt else {
                break;
            };
            poly.push(np);
            cur = np;
            if poly.len() > 200_000 {
                break;
            }
        }

        if poly.len() >= 3 {
            contours.push(poly);
            if contours.len() >= MAX_CONTOURS {
                break;
            }
        }
    }

    contours
}

// ──────────────────── Köşe Korumalı Kübik Bézier Uydurma (Schneider) ────────────────────

#[derive(Debug, Clone)]
enum FitSeg {
    Line([f64; 2]),
    Cubic([f64; 2], [f64; 2], [f64; 2]),
}

#[derive(Debug, Clone)]
struct FittedPath {
    start: [f64; 2],
    segments: Vec<FitSeg>,
    closed: bool,
}

#[inline]
fn v_add(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] + b[0], a[1] + b[1]]
}
#[inline]
fn v_sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}
#[inline]
fn v_mul(a: [f64; 2], s: f64) -> [f64; 2] {
    [a[0] * s, a[1] * s]
}
#[inline]
fn v_dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
#[inline]
fn v_len(a: [f64; 2]) -> f64 {
    a[0].hypot(a[1])
}
#[inline]
fn v_norm(a: [f64; 2]) -> [f64; 2] {
    let l = v_len(a);
    if l < 1e-12 {
        [1.0, 0.0]
    } else {
        [a[0] / l, a[1] / l]
    }
}

fn eval_cubic(p0: [f64; 2], p1: [f64; 2], p2: [f64; 2], p3: [f64; 2], t: f64) -> [f64; 2] {
    let u = 1.0 - t;
    let b0 = u * u * u;
    let b1 = 3.0 * u * u * t;
    let b2 = 3.0 * u * t * t;
    let b3 = t * t * t;
    [
        b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
        b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
    ]
}

fn eval_cubic_d1(p0: [f64; 2], p1: [f64; 2], p2: [f64; 2], p3: [f64; 2], t: f64) -> [f64; 2] {
    let u = 1.0 - t;
    [
        3.0 * (u * u * (p1[0] - p0[0]) + 2.0 * u * t * (p2[0] - p1[0]) + t * t * (p3[0] - p2[0])),
        3.0 * (u * u * (p1[1] - p0[1]) + 2.0 * u * t * (p2[1] - p1[1]) + t * t * (p3[1] - p2[1])),
    ]
}

fn eval_cubic_d2(p0: [f64; 2], p1: [f64; 2], p2: [f64; 2], p3: [f64; 2], t: f64) -> [f64; 2] {
    let u = 1.0 - t;
    [
        6.0 * (u * (p2[0] - 2.0 * p1[0] + p0[0]) + t * (p3[0] - 2.0 * p2[0] + p1[0])),
        6.0 * (u * (p2[1] - 2.0 * p1[1] + p0[1]) + t * (p3[1] - 2.0 * p2[1] + p1[1])),
    ]
}

fn chord_params(pts: &[[f64; 2]]) -> Vec<f64> {
    let mut u = vec![0.0; pts.len()];
    for i in 1..pts.len() {
        u[i] = u[i - 1] + v_len(v_sub(pts[i], pts[i - 1]));
    }
    let total = u[pts.len() - 1];
    if total > 1e-9 {
        for v in &mut u {
            *v /= total;
        }
    }
    u
}

fn generate_bezier(
    pts: &[[f64; 2]],
    u: &[f64],
    t_hat1: [f64; 2],
    t_hat2: [f64; 2],
) -> ([f64; 2], [f64; 2]) {
    let p0 = pts[0];
    let p3 = pts[pts.len() - 1];
    let mut c00 = 0.0;
    let mut c01 = 0.0;
    let mut c11 = 0.0;
    let mut x0 = 0.0;
    let mut x1 = 0.0;

    for (i, &p) in pts.iter().enumerate() {
        let t = u[i];
        let omt = 1.0 - t;
        let b0 = omt * omt * omt;
        let b1 = 3.0 * omt * omt * t;
        let b2 = 3.0 * omt * t * t;
        let b3 = t * t * t;
        let a1 = v_mul(t_hat1, b1);
        let a2 = v_mul(t_hat2, b2);
        c00 += v_dot(a1, a1);
        c01 += v_dot(a1, a2);
        c11 += v_dot(a2, a2);
        let tmp = [
            p[0] - (p0[0] * (b0 + b1) + p3[0] * (b2 + b3)),
            p[1] - (p0[1] * (b0 + b1) + p3[1] * (b2 + b3)),
        ];
        x0 += v_dot(a1, tmp);
        x1 += v_dot(a2, tmp);
    }

    let det = c00 * c11 - c01 * c01;
    let dist = v_len(v_sub(p3, p0));
    let mut alpha_l = if det.abs() > 1e-12 {
        (x0 * c11 - x1 * c01) / det
    } else {
        dist / 3.0
    };
    let mut alpha_r = if det.abs() > 1e-12 {
        (c00 * x1 - c01 * x0) / det
    } else {
        dist / 3.0
    };

    let seg_eps = 1e-6 * dist.max(1e-6);
    if alpha_l < seg_eps || alpha_r < seg_eps || alpha_l > dist * 0.85 || alpha_r > dist * 0.85 {
        alpha_l = dist / 3.0;
        alpha_r = dist / 3.0;
    }

    (v_add(p0, v_mul(t_hat1, alpha_l)), v_add(p3, v_mul(t_hat2, alpha_r)))
}

fn reparameterize(
    pts: &[[f64; 2]],
    u: &[f64],
    p0: [f64; 2],
    p1: [f64; 2],
    p2: [f64; 2],
    p3: [f64; 2],
) -> Vec<f64> {
    let mut out = Vec::with_capacity(u.len());
    for (i, &p) in pts.iter().enumerate() {
        let t = u[i];
        if i == 0 || i == pts.len() - 1 {
            out.push(t);
            continue;
        }
        let q = eval_cubic(p0, p1, p2, p3, t);
        let q1 = eval_cubic_d1(p0, p1, p2, p3, t);
        let q2 = eval_cubic_d2(p0, p1, p2, p3, t);
        let diff = v_sub(q, p);
        let num = v_dot(diff, q1);
        let den = v_dot(q1, q1) + v_dot(diff, q2);
        let next_t = if den.abs() > 1e-12 { t - num / den } else { t };
        out.push(next_t.clamp(0.0, 1.0));
    }
    out
}

fn compute_max_error(
    pts: &[[f64; 2]],
    u: &[f64],
    p0: [f64; 2],
    p1: [f64; 2],
    p2: [f64; 2],
    p3: [f64; 2],
) -> (f64, usize) {
    let mut max_d = 0.0_f64;
    let mut split = pts.len() / 2;
    for (i, &p) in pts.iter().enumerate().take(pts.len() - 1).skip(1) {
        let q = eval_cubic(p0, p1, p2, p3, u[i]);
        let d = v_len(v_sub(q, p));
        if d > max_d {
            max_d = d;
            split = i;
        }
    }
    (max_d, split.max(1).min(pts.len() - 2))
}

fn fit_cubic_span(
    pts: &[[f64; 2]],
    t_hat1: [f64; 2],
    t_hat2: [f64; 2],
    tol: f64,
    depth: u8,
    out: &mut Vec<FitSeg>,
) {
    let n = pts.len();
    if n < 2 {
        return;
    }
    if n == 2 {
        out.push(FitSeg::Line(pts[1]));
        return;
    }
    // Düz çizgi kontrolü (LightBurn benzeri temiz düz kenarlar için biraz daha cömert eşik)
    let mut line_err = 0.0_f64;
    for &p in &pts[1..n - 1] {
        line_err = line_err.max(perp_dist(p, pts[0], pts[n - 1]));
    }
    if line_err <= tol * 0.95 {
        out.push(FitSeg::Line(pts[n - 1]));
        return;
    }

    let p0 = pts[0];
    let p3 = pts[n - 1];
    let mut u = chord_params(pts);
    let (mut p1, mut p2) = generate_bezier(pts, &u, t_hat1, t_hat2);
    let (mut err, mut split) = compute_max_error(pts, &u, p0, p1, p2, p3);
    if err <= tol || depth >= 8 {
        out.push(FitSeg::Cubic(p1, p2, p3));
        return;
    }
    for _ in 0..2 {
        let u_prime = reparameterize(pts, &u, p0, p1, p2, p3);
        let (np1, np2) = generate_bezier(pts, &u_prime, t_hat1, t_hat2);
        let (nerr, nsplit) = compute_max_error(pts, &u_prime, p0, np1, np2, p3);
        if nerr < err {
            u = u_prime;
            p1 = np1;
            p2 = np2;
            err = nerr;
            split = nsplit;
        } else {
            break;
        }
        if err <= tol {
            out.push(FitSeg::Cubic(p1, p2, p3));
            return;
        }
    }

    let lo = split.saturating_sub(2);
    let hi = (split + 2).min(n - 1);
    let t_center = v_norm(v_sub(pts[hi], pts[lo]));
    fit_cubic_span(&pts[..=split], t_hat1, v_mul(t_center, -1.0), tol, depth + 1, out);
    fit_cubic_span(&pts[split..], t_center, t_hat2, tol, depth + 1, out);
}

/// Köşe korumalı Taubin (küçülmeyen) yumuşatma: piksel dalgasını silerken şekli küçültmez ve keskin köşeleri korur.
fn taubin_smooth_pinned(
    pts: &[[f64; 2]],
    closed: bool,
    pinned: &[bool],
    passes: usize,
) -> Vec<[f64; 2]> {
    let n = pts.len();
    if n < 3 || passes == 0 {
        return pts.to_vec();
    }
    let mut cur = pts.to_vec();
    let mut tmp = pts.to_vec();
    for _ in 0..passes {
        for &factor in &[0.45_f64, -0.48_f64] {
            for i in 0..n {
                if pinned.get(i).copied().unwrap_or(false) || (!closed && (i == 0 || i == n - 1)) {
                    tmp[i] = cur[i];
                    continue;
                }
                let prev = cur[(i + n - 1) % n];
                let next = cur[(i + 1) % n];
                let avg_x = (prev[0] + next[0]) * 0.5;
                let avg_y = (prev[1] + next[1]) * 0.5;
                tmp[i] = [
                    cur[i][0] + factor * (avg_x - cur[i][0]),
                    cur[i][1] + factor * (avg_y - cur[i][1]),
                ];
            }
            std::mem::swap(&mut cur, &mut tmp);
        }
    }
    cur
}

/// Tek bir piksel adımı yerine `min_len` mesafesine kadar pencereleyerek kararlı uç teğeti tahmin eder.
fn estimate_end_tangent(span: &[[f64; 2]], from_start: bool, min_len: f64) -> [f64; 2] {
    let n = span.len();
    if n < 2 {
        return [1.0, 0.0];
    }
    if from_start {
        let p0 = span[0];
        let mut target = span[1];
        for p in span.iter().skip(1).take(4) {
            target = *p;
            if v_len(v_sub(target, p0)) >= min_len {
                break;
            }
        }
        v_norm(v_sub(target, p0))
    } else {
        let p0 = span[n - 1];
        let mut target = span[n - 2];
        for p in span.iter().rev().skip(1).take(4) {
            target = *p;
            if v_len(v_sub(target, p0)) >= min_len {
                break;
            }
        }
        v_norm(v_sub(target, p0))
    }
}

fn find_corner_indices(
    pts: &[[f64; 2]],
    closed: bool,
    corner_angle_deg: f64,
    px_mm: f64,
) -> Vec<usize> {
    let n = pts.len();
    if n < 3 {
        return Vec::new();
    }
    let min_chord = (px_mm * 3.0).max(0.8);
    let cos_thresh = (corner_angle_deg.clamp(15.0, 150.0) * std::f64::consts::PI / 180.0).cos();
    let mut corners = Vec::new();

    for i in 0..n {
        if !closed && (i == 0 || i == n - 1) {
            continue;
        }
        let mut back = if i > 0 { i - 1 } else { n - 1 };
        let mut steps = 0;
        while steps < 12 && v_len(v_sub(pts[i], pts[back])) < min_chord {
            if !closed && back == 0 {
                break;
            }
            back = if back > 0 { back - 1 } else { n - 1 };
            steps += 1;
        }
        let mut fwd = if i + 1 < n { i + 1 } else { 0 };
        steps = 0;
        while steps < 12 && v_len(v_sub(pts[fwd], pts[i])) < min_chord {
            if !closed && fwd == n - 1 {
                break;
            }
            fwd = if fwd + 1 < n { fwd + 1 } else { 0 };
            steps += 1;
        }
        let v1 = v_sub(pts[i], pts[back]);
        let v2 = v_sub(pts[fwd], pts[i]);
        if v_len(v1) < 1e-6 || v_len(v2) < 1e-6 {
            continue;
        }
        let dot = v_dot(v_norm(v1), v_norm(v2)).clamp(-1.0, 1.0);
        if dot < cos_thresh {
            corners.push(i);
        }
    }
    corners
}

fn fit_polyline_to_path(
    raw_mm: &[[f64; 2]],
    closed: bool,
    smooth_mm: f64,
    fit_bezier: bool,
    corner_angle_deg: f64,
    px_mm: f64,
) -> FittedPath {
    if !fit_bezier || raw_mm.len() < 3 {
        let mut segments = Vec::with_capacity(raw_mm.len().saturating_sub(1));
        for &p in &raw_mm[1..] {
            segments.push(FitSeg::Line(p));
        }
        return FittedPath {
            start: raw_mm[0],
            segments,
            closed,
        };
    }

    let tol = smooth_mm.max(0.08);
    // 1. Keskin köşeleri sabitle, ara noktalardaki piksel dalgasını Taubin ile erit
    let raw_corners = find_corner_indices(raw_mm, closed, corner_angle_deg, px_mm);
    let mut pinned = vec![false; raw_mm.len()];
    for &ci in &raw_corners {
        pinned[ci] = true;
    }
    let smoothed = taubin_smooth_pinned(raw_mm, closed, &pinned, 3);

    // 2. Ölçek-duyarlı ön sadeleştirme (merdiven artıklarını temizler)
    let pre_eps = (tol * 0.55).max(px_mm * 0.55).max(0.06);
    let pre = if closed {
        rdp_closed(&smoothed, pre_eps)
    } else {
        rdp(&smoothed, pre_eps)
    };
    if pre.len() < 3 {
        let mut segments = Vec::with_capacity(pre.len().saturating_sub(1));
        for &p in &pre[1..] {
            segments.push(FitSeg::Line(p));
        }
        return FittedPath {
            start: pre[0],
            segments,
            closed,
        };
    }

    let corners = find_corner_indices(&pre, closed, corner_angle_deg, px_mm);
    let tangent_min_len = (px_mm * 1.5).max(0.3);
    let mut segments = Vec::new();

    if closed {
        let n = pre.len();
        let breaks: Vec<usize> = if corners.is_empty() {
            vec![0, n / 2]
        } else if corners.len() == 1 {
            let c0 = corners[0];
            vec![c0, (c0 + n / 2) % n]
        } else {
            corners
        };
        let start = pre[breaks[0]];
        for b_idx in 0..breaks.len() {
            let a = breaks[b_idx];
            let b = breaks[(b_idx + 1) % breaks.len()];
            let mut span = Vec::new();
            let mut k = a;
            loop {
                span.push(pre[k]);
                if k == b {
                    break;
                }
                k = (k + 1) % n;
                if span.len() > n + 1 {
                    break;
                }
            }
            if span.len() >= 2 {
                let t1 = estimate_end_tangent(&span, true, tangent_min_len);
                let t2 = estimate_end_tangent(&span, false, tangent_min_len);
                fit_cubic_span(&span, t1, t2, tol, 0, &mut segments);
            }
        }
        FittedPath {
            start,
            segments,
            closed: true,
        }
    } else {
        let mut breaks = Vec::with_capacity(corners.len() + 2);
        breaks.push(0);
        breaks.extend(corners);
        breaks.push(pre.len() - 1);
        for pair in breaks.windows(2) {
            let span = &pre[pair[0]..=pair[1]];
            if span.len() >= 2 {
                let t1 = estimate_end_tangent(span, true, tangent_min_len);
                let t2 = estimate_end_tangent(span, false, tangent_min_len);
                fit_cubic_span(span, t1, t2, tol, 0, &mut segments);
            }
        }
        FittedPath {
            start: pre[0],
            segments,
            closed: false,
        }
    }
}

fn fitted_to_svg_d(fitted: &FittedPath, height_mm: f64) -> String {
    use std::fmt::Write;
    let mut d = String::new();
    let fy = |y: f64| height_mm - y;
    let _ = write!(d, "M{:.3},{:.3}", fitted.start[0], fy(fitted.start[1]));
    for seg in &fitted.segments {
        match *seg {
            FitSeg::Line(p) => {
                let _ = write!(d, " L{:.3},{:.3}", p[0], fy(p[1]));
            }
            FitSeg::Cubic(c1, c2, p) => {
                let _ = write!(
                    d,
                    " C{:.3},{:.3} {:.3},{:.3} {:.3},{:.3}",
                    c1[0],
                    fy(c1[1]),
                    c2[0],
                    fy(c2[1]),
                    p[0],
                    fy(p[1])
                );
            }
        }
    }
    if fitted.closed {
        d.push_str(" Z");
    }
    d
}

fn fitted_to_subpath(fitted: &FittedPath, flatten_tol: f64) -> VectorSubpath {
    let mut pts = Vec::new();
    pts.push(fitted.start);
    let mut cur = fitted.start;
    let tol = flatten_tol.clamp(0.04, 0.25);
    for seg in &fitted.segments {
        match *seg {
            FitSeg::Line(p) => {
                pts.push(p);
                cur = p;
            }
            FitSeg::Cubic(c1, c2, p) => {
                let bez = CubicBezierSegment {
                    from: point(cur[0] as f32, cur[1] as f32),
                    ctrl1: point(c1[0] as f32, c1[1] as f32),
                    ctrl2: point(c2[0] as f32, c2[1] as f32),
                    to: point(p[0] as f32, p[1] as f32),
                };
                for pt in bez.flattened(tol as f32) {
                    pts.push([pt.x as f64, pt.y as f64]);
                }
                cur = p;
            }
        }
    }
    if fitted.closed && pts.len() >= 2 {
        let first = pts[0];
        let last = pts[pts.len() - 1];
        if (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-3 {
            pts.pop();
        }
    }
    VectorSubpath {
        points: pts,
        closed: fitted.closed,
        ..Default::default()
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn build_svg_document(
    layers: &[TraceLayerOutput],
    width_mm: f64,
    height_mm: f64,
    mode: TraceMode,
) -> String {
    use std::fmt::Write;
    let mut svg = String::new();
    let _ = write!(
        svg,
        r#"<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="{width_mm:.2}mm" height="{height_mm:.2}mm" viewBox="0 0 {width_mm:.2} {height_mm:.2}">
"#
    );
    for layer in layers {
        if layer.svg_path_d.is_empty() {
            continue;
        }
        let id = xml_escape(&layer.id);
        let name = xml_escape(&layer.name);
        let color = xml_escape(&layer.color_hex);
        if mode == TraceMode::Centerline {
            let _ = writeln!(
                svg,
                r#"  <g id="{id}" data-name="{name}"><path d="{}" fill="none" stroke="{color}" stroke-width="0.25" stroke-linecap="round" stroke-linejoin="round"/></g>"#,
                layer.svg_path_d
            );
        } else {
            let _ = writeln!(
                svg,
                r#"  <g id="{id}" data-name="{name}"><path d="{}" fill="{color}" fill-rule="evenodd" stroke="none"/></g>"#,
                layer.svg_path_d
            );
        }
    }
    svg.push_str("</svg>\n");
    svg
}

// ──────────────────── CIE Lab Renk Dönüşümü & K-Means++ (Faz 2) ────────────────────

#[inline]
fn srgb_to_linear(c: u8) -> f32 {
    let v = c as f32 / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn rgb_to_lab(r: u8, g: u8, b: u8) -> [f32; 3] {
    let lr = srgb_to_linear(r);
    let lg = srgb_to_linear(g);
    let lb = srgb_to_linear(b);
    let x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
    let y = 0.2126729 * lr + 0.7151522 * lg + 0.0721750 * lb;
    let z = (0.0193339 * lr + 0.119_192 * lg + 0.9503041 * lb) / 1.08883;
    let f = |t: f32| {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let fx = f(x);
    let fy = f(y);
    let fz = f(z);
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

#[inline]
fn lab_dist2(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dl = a[0] - b[0];
    let da = a[1] - b[1];
    let db = a[2] - b[2];
    dl * dl + da * da + db * db
}

fn rgb_to_hex(rgb: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2])
}

#[derive(Clone)]
struct ColorCluster {
    lab: [f32; 3],
    rgb: [u8; 3],
    count: usize,
}

fn kmeans_color_labels(img: &RgbImage, k_req: u8) -> (Vec<usize>, Vec<ColorCluster>) {
    let (w, h) = img.dimensions();
    let n = (w as usize) * (h as usize);
    let k = (k_req.clamp(2, 12)) as usize;

    let mut labs = Vec::with_capacity(n);
    let mut rgbs = Vec::with_capacity(n);
    let mut buckets: HashMap<u16, (usize, [f64; 3], [f64; 3])> = HashMap::new();
    for px in img.pixels() {
        let lab = rgb_to_lab(px[0], px[1], px[2]);
        labs.push(lab);
        rgbs.push([px[0], px[1], px[2]]);
        let key = (((px[0] as u16) >> 3) << 10)
            | (((px[1] as u16) >> 3) << 5)
            | ((px[2] as u16) >> 3);
        let e = buckets.entry(key).or_insert((0, [0.0; 3], [0.0; 3]));
        e.0 += 1;
        e.1[0] += lab[0] as f64;
        e.1[1] += lab[1] as f64;
        e.1[2] += lab[2] as f64;
        e.2[0] += px[0] as f64;
        e.2[1] += px[1] as f64;
        e.2[2] += px[2] as f64;
    }

    // Deterministik K-Means++ başlangıç merkezleri (en yaygın renk kovalarından)
    let mut sorted_buckets: Vec<(usize, [f32; 3])> = buckets
        .into_values()
        .map(|(cnt, lsum, _)| {
            (
                cnt,
                [
                    (lsum[0] / cnt as f64) as f32,
                    (lsum[1] / cnt as f64) as f32,
                    (lsum[2] / cnt as f64) as f32,
                ],
            )
        })
        .collect();
    sorted_buckets.sort_by_key(|a| std::cmp::Reverse(a.0));

    let mut centroids: Vec<[f32; 3]> = Vec::with_capacity(k);
    if let Some(&(_, first)) = sorted_buckets.first() {
        centroids.push(first);
    } else {
        centroids.push([50.0, 0.0, 0.0]);
    }
    let sample_limit = sorted_buckets.len().min(512);
    while centroids.len() < k && centroids.len() < sorted_buckets.len() {
        let mut best_score = -1.0_f64;
        let mut best_lab = sorted_buckets[0].1;
        for &(cnt, lab) in &sorted_buckets[..sample_limit] {
            let min_d2 = centroids
                .iter()
                .map(|&c| lab_dist2(lab, c))
                .fold(f32::MAX, f32::min);
            // Frekans ağırlıklı uzaklık (gürültü piksellerin merkez çalmasını önler)
            let score = (min_d2 as f64) * ((cnt as f64).sqrt());
            if score > best_score {
                best_score = score;
                best_lab = lab;
            }
        }
        if best_score <= 1e-4 {
            break;
        }
        centroids.push(best_lab);
    }

    let c_len = centroids.len();
    let mut labels = vec![0_usize; n];
    for _iter in 0..18 {
        let mut sum_lab = vec![[0.0_f64; 3]; c_len];
        let mut counts = vec![0_usize; c_len];
        for (i, &lab) in labs.iter().enumerate() {
            let mut best_c = 0;
            let mut best_d = f32::MAX;
            for (ci, &c) in centroids.iter().enumerate() {
                let d = lab_dist2(lab, c);
                if d < best_d {
                    best_d = d;
                    best_c = ci;
                }
            }
            labels[i] = best_c;
            sum_lab[best_c][0] += lab[0] as f64;
            sum_lab[best_c][1] += lab[1] as f64;
            sum_lab[best_c][2] += lab[2] as f64;
            counts[best_c] += 1;
        }
        let mut max_shift = 0.0_f32;
        for ci in 0..c_len {
            if counts[ci] == 0 {
                continue;
            }
            let inv = 1.0 / counts[ci] as f64;
            let next = [
                (sum_lab[ci][0] * inv) as f32,
                (sum_lab[ci][1] * inv) as f32,
                (sum_lab[ci][2] * inv) as f32,
            ];
            max_shift = max_shift.max(lab_dist2(next, centroids[ci]).sqrt());
            centroids[ci] = next;
        }
        if max_shift < 0.25 {
            break;
        }
    }

    // Son RGB ve ağırlık hesabı
    let mut sum_rgb = vec![[0.0_f64; 3]; c_len];
    let mut sum_lab = vec![[0.0_f64; 3]; c_len];
    let mut counts = vec![0_usize; c_len];
    for (i, &lbl) in labels.iter().enumerate() {
        sum_rgb[lbl][0] += rgbs[i][0] as f64;
        sum_rgb[lbl][1] += rgbs[i][1] as f64;
        sum_rgb[lbl][2] += rgbs[i][2] as f64;
        sum_lab[lbl][0] += labs[i][0] as f64;
        sum_lab[lbl][1] += labs[i][1] as f64;
        sum_lab[lbl][2] += labs[i][2] as f64;
        counts[lbl] += 1;
    }

    let mut clusters: Vec<ColorCluster> = Vec::new();
    let mut remap = vec![0_usize; c_len];
    for ci in 0..c_len {
        if counts[ci] == 0 {
            continue;
        }
        let inv = 1.0 / counts[ci] as f64;
        let cand_lab = [
            (sum_lab[ci][0] * inv) as f32,
            (sum_lab[ci][1] * inv) as f32,
            (sum_lab[ci][2] * inv) as f32,
        ];
        let cand_rgb = [
            (sum_rgb[ci][0] * inv).round().clamp(0.0, 255.0) as u8,
            (sum_rgb[ci][1] * inv).round().clamp(0.0, 255.0) as u8,
            (sum_rgb[ci][2] * inv).round().clamp(0.0, 255.0) as u8,
        ];
        // ΔE < 10.0 olan benzer kümeleri birleştir
        if let Some(m_idx) = clusters
            .iter()
            .position(|cl| lab_dist2(cl.lab, cand_lab).sqrt() < 10.0)
        {
            let prev = &mut clusters[m_idx];
            let total = (prev.count + counts[ci]) as f64;
            let wa = prev.count as f64 / total;
            let wb = counts[ci] as f64 / total;
            prev.lab = [
                (prev.lab[0] as f64 * wa + cand_lab[0] as f64 * wb) as f32,
                (prev.lab[1] as f64 * wa + cand_lab[1] as f64 * wb) as f32,
                (prev.lab[2] as f64 * wa + cand_lab[2] as f64 * wb) as f32,
            ];
            prev.rgb = [
                (prev.rgb[0] as f64 * wa + cand_rgb[0] as f64 * wb)
                    .round()
                    .clamp(0.0, 255.0) as u8,
                (prev.rgb[1] as f64 * wa + cand_rgb[1] as f64 * wb)
                    .round()
                    .clamp(0.0, 255.0) as u8,
                (prev.rgb[2] as f64 * wa + cand_rgb[2] as f64 * wb)
                    .round()
                    .clamp(0.0, 255.0) as u8,
            ];
            prev.count += counts[ci];
            remap[ci] = m_idx;
        } else {
            remap[ci] = clusters.len();
            clusters.push(ColorCluster {
                lab: cand_lab,
                rgb: cand_rgb,
                count: counts[ci],
            });
        }
    }

    for lbl in &mut labels {
        *lbl = remap[*lbl];
    }
    (labels, clusters)
}

/// 3×3 çoğunluk filtresi — renk sınırlarındaki 1-px JPEG halo lekelerini temizler.
fn label_majority_filter(labels: &mut [usize], w: usize, h: usize, cluster_count: usize) {
    if w < 3 || h < 3 || cluster_count == 0 {
        return;
    }
    let orig = labels.to_vec();
    let mut votes = vec![0_u8; cluster_count];
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            votes.fill(0);
            for dy in -1_isize..=1 {
                for dx in -1_isize..=1 {
                    let lbl = orig[(y as isize + dy) as usize * w + (x as isize + dx) as usize];
                    if lbl < cluster_count {
                        votes[lbl] += 1;
                    }
                }
            }
            let cur = orig[y * w + x];
            let mut best = cur;
            let mut best_v = votes.get(cur).copied().unwrap_or(0);
            for (ci, &v) in votes.iter().enumerate() {
                if v > best_v {
                    best_v = v;
                    best = ci;
                }
            }
            if best_v >= 5 {
                labels[y * w + x] = best;
            }
        }
    }
}

/// `Stacked` mod için: rank <= r olan pikselleri korur ve dış sınıra ulaşamayan (kapalı kalan)
/// daha üst katman boşluklarını doldurarak vinil katmanlarının boşluksuz üst üste binmesini sağlar.
fn build_stacked_mask(rank_map: &[usize], w: usize, h: usize, target_rank: usize) -> Vec<bool> {
    let n = w * h;
    let mut exterior = vec![false; n];
    let mut q = VecDeque::new();
    let try_push = |x: usize, y: usize, ext: &mut [bool], queue: &mut VecDeque<(usize, usize)>| {
        let idx = y * w + x;
        if !ext[idx] && rank_map[idx] > target_rank {
            ext[idx] = true;
            queue.push_back((x, y));
        }
    };
    for x in 0..w {
        try_push(x, 0, &mut exterior, &mut q);
        if h > 1 {
            try_push(x, h - 1, &mut exterior, &mut q);
        }
    }
    for y in 0..h {
        try_push(0, y, &mut exterior, &mut q);
        if w > 1 {
            try_push(w - 1, y, &mut exterior, &mut q);
        }
    }
    while let Some((cx, cy)) = q.pop_front() {
        if cx > 0 {
            try_push(cx - 1, cy, &mut exterior, &mut q);
        }
        if cx + 1 < w {
            try_push(cx + 1, cy, &mut exterior, &mut q);
        }
        if cy > 0 {
            try_push(cx, cy - 1, &mut exterior, &mut q);
        }
        if cy + 1 < h {
            try_push(cx, cy + 1, &mut exterior, &mut q);
        }
    }
    let mut mask = vec![false; n];
    for i in 0..n {
        mask[i] = rank_map[i] == target_rank || (rank_map[i] > target_rank && !exterior[i]);
    }
    mask
}

// ──────────────────── Merkez Çizgisi / Zhang-Suen İnceltme (Faz 3) ────────────────────

fn zhang_suen_thin(mask: &[bool], w: usize, h: usize) -> Vec<bool> {
    let mut skel = mask.to_vec();
    if w < 3 || h < 3 {
        return skel;
    }
    let mut to_clear = Vec::new();

    for _iter in 0..256 {
        let mut changed = false;
        for step in 0..2 {
            to_clear.clear();
            for y in 1..h - 1 {
                for x in 1..w - 1 {
                    let idx = y * w + x;
                    if !skel[idx] {
                        continue;
                    }
                    let p2 = skel[(y - 1) * w + x] as u8;
                    let p3 = skel[(y - 1) * w + (x + 1)] as u8;
                    let p4 = skel[y * w + (x + 1)] as u8;
                    let p5 = skel[(y + 1) * w + (x + 1)] as u8;
                    let p6 = skel[(y + 1) * w + x] as u8;
                    let p7 = skel[(y + 1) * w + (x - 1)] as u8;
                    let p8 = skel[y * w + (x - 1)] as u8;
                    let p9 = skel[(y - 1) * w + (x - 1)] as u8;

                    let b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
                    if !(2..=6).contains(&b) {
                        continue;
                    }
                    let seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
                    let mut a = 0_u8;
                    for pair in seq.windows(2) {
                        if pair[0] == 0 && pair[1] == 1 {
                            a += 1;
                        }
                    }
                    if a != 1 {
                        continue;
                    }
                    let ok = if step == 0 {
                        (p2 * p4 * p6 == 0) && (p4 * p6 * p8 == 0)
                    } else {
                        (p2 * p4 * p8 == 0) && (p2 * p6 * p8 == 0)
                    };
                    if ok {
                        to_clear.push(idx);
                    }
                }
            }
            if !to_clear.is_empty() {
                changed = true;
                for &idx in &to_clear {
                    skel[idx] = false;
                }
            }
        }
        if !changed {
            break;
        }
    }
    skel
}

const NB8: [(isize, isize); 8] = [
    (0, -1),
    (1, -1),
    (1, 0),
    (1, 1),
    (0, 1),
    (-1, 1),
    (-1, 0),
    (-1, -1),
];

fn neighbors8(skel: &[bool], w: usize, h: usize, idx: usize) -> Vec<usize> {
    let x = (idx % w) as isize;
    let y = (idx / w) as isize;
    let mut out = Vec::with_capacity(8);
    for (dx, dy) in NB8 {
        let nx = x + dx;
        let ny = y + dy;
        if nx >= 0 && ny >= 0 && nx < w as isize && ny < h as isize {
            let nidx = (ny as usize) * w + (nx as usize);
            if skel[nidx] {
                out.push(nidx);
            }
        }
    }
    out
}

fn prune_skeleton_spurs(skel: &mut [bool], w: usize, h: usize, spur_len: u32) {
    if spur_len == 0 {
        return;
    }
    let max_spur = spur_len as usize;
    let min_iso = (max_spur / 2).max(2);
    for _pass in 0..4 {
        let mut removed_any = false;
        let endpoints: Vec<usize> = (0..w * h)
            .filter(|&i| skel[i] && neighbors8(skel, w, h, i).len() == 1)
            .collect();
        for ep in endpoints {
            if !skel[ep] {
                continue;
            }
            let mut branch = vec![ep];
            let mut prev = ep;
            let mut cur_nbs = neighbors8(skel, w, h, ep);
            if cur_nbs.is_empty() {
                skel[ep] = false;
                removed_any = true;
                continue;
            }
            let mut cur = cur_nbs.remove(0);
            let mut hit_junction = false;
            for _ in 0..=max_spur {
                let nbs = neighbors8(skel, w, h, cur);
                if nbs.len() >= 3 {
                    hit_junction = true;
                    break;
                }
                branch.push(cur);
                if nbs.len() <= 1 {
                    break;
                }
                let next = nbs.into_iter().find(|&p| p != prev);
                let Some(np) = next else {
                    break;
                };
                prev = cur;
                cur = np;
            }
            let should_prune = if hit_junction {
                branch.len() <= max_spur
            } else {
                branch.len() < min_iso
            };
            if should_prune {
                for &p in &branch {
                    skel[p] = false;
                }
                removed_any = true;
            }
        }
        if !removed_any {
            break;
        }
    }
}

fn edge_key(a: usize, b: usize) -> (usize, usize) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

fn trace_skeleton_chains(skel: &[bool], w: usize, h: usize) -> Vec<(Vec<[f64; 2]>, bool)> {
    let mut visited_edges: std::collections::HashSet<(usize, usize)> =
        std::collections::HashSet::new();
    let mut deg = vec![0_usize; w * h];
    for (i, &on) in skel.iter().enumerate() {
        if on {
            deg[i] = neighbors8(skel, w, h, i).len();
        }
    }

    let mut chains: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
    let to_xy = |i: usize| -> [f64; 2] { [(i % w) as f64 + 0.5, (i / w) as f64 + 0.5] };

    // 1. Uç ve kavşak düğümlerinden (deg != 2) başlayan açık/bağlı zincirler
    for start in 0..w * h {
        if !skel[start] || deg[start] == 0 || deg[start] == 2 {
            continue;
        }
        for nb in neighbors8(skel, w, h, start) {
            let ek = edge_key(start, nb);
            if !visited_edges.insert(ek) {
                continue;
            }
            let mut chain = vec![to_xy(start), to_xy(nb)];
            let mut cur = nb;
            while deg[cur] == 2 {
                let next_opt = neighbors8(skel, w, h, cur)
                    .into_iter()
                    .find(|&n| visited_edges.insert(edge_key(cur, n)));
                let Some(next) = next_opt else {
                    break;
                };
                chain.push(to_xy(next));
                cur = next;
                if chain.len() > 20_000 {
                    break;
                }
            }
            chains.push((chain, false));
        }
    }

    // 2. Kalan saf kapalı döngüler (deg == 2)
    for start in 0..w * h {
        if !skel[start] || deg[start] != 2 {
            continue;
        }
        let nbs = neighbors8(skel, w, h, start);
        let first_opt = nbs
            .into_iter()
            .find(|&n| visited_edges.insert(edge_key(start, n)));
        let Some(first) = first_opt else {
            continue;
        };
        let mut chain = vec![to_xy(start), to_xy(first)];
        let mut cur = first;
        let mut closed = false;
        while deg[cur] == 2 {
            let next_opt = neighbors8(skel, w, h, cur)
                .into_iter()
                .find(|&n| !visited_edges.contains(&edge_key(cur, n)));
            let Some(next) = next_opt else {
                break;
            };
            visited_edges.insert(edge_key(cur, next));
            if next == start {
                closed = true;
                break;
            }
            chain.push(to_xy(next));
            cur = next;
            if chain.len() > 20_000 {
                break;
            }
        }
        if chain.len() >= 3 {
            chains.push((chain, closed));
        }
    }

    chains
}

// ──────────────────── Ana Vektörleştirme İş Hattı ────────────────────

struct LayerFitCtx {
    w: usize,
    h: usize,
    width_mm: f64,
    height_mm: f64,
    smooth_mm: f64,
    min_area_px: f64,
    fit_bezier: bool,
    corner_angle_deg: f64,
}

fn fit_contours_to_layer(
    raw_contours: Vec<Vec<[f64; 2]>>,
    ctx: &LayerFitCtx,
) -> (Vec<VectorSubpath>, String, usize) {
    let px_to_mm_x = ctx.width_mm / ctx.w as f64;
    let px_to_mm_y = ctx.height_mm / ctx.h as f64;
    let eps = ctx.smooth_mm.max(0.0);

    let mut paths = Vec::new();
    let mut svg_parts = Vec::new();
    let mut point_count = 0_usize;

    for contour in raw_contours {
        let area_px = signed_area(&contour).abs();
        if area_px < ctx.min_area_px.max(1.0) {
            continue;
        }
        let mut mm_pts: Vec<[f64; 2]> = contour
            .into_iter()
            .map(|[px, py]| {
                [
                    (px - 1.0).max(0.0) * px_to_mm_x,
                    ctx.height_mm - (py - 1.0).max(0.0) * px_to_mm_y,
                ]
            })
            .collect();

        if !ctx.fit_bezier && eps > 0.02 {
            mm_pts = rdp_closed(&mm_pts, eps);
            if mm_pts.len() >= 3 && eps >= 0.1 {
                mm_pts = chaikin_smooth(&mm_pts, true);
                mm_pts = rdp_closed(&mm_pts, eps * 0.5);
            }
        }
        if mm_pts.len() < 3 {
            continue;
        }

        let fitted = fit_polyline_to_path(
            &mm_pts,
            true,
            eps,
            ctx.fit_bezier,
            ctx.corner_angle_deg,
            px_to_mm_x.max(px_to_mm_y),
        );
        svg_parts.push(fitted_to_svg_d(&fitted, ctx.height_mm));
        let sub = fitted_to_subpath(&fitted, eps.clamp(0.04, 0.25));
        if sub.points.len() >= 3 {
            point_count += sub.points.len();
            paths.push(sub);
        }
    }

    (paths, svg_parts.join(" "), point_count)
}

pub fn trace_dynamic_image_with_options(
    src: &DynamicImage,
    req: &TraceImageRequest,
) -> Result<TraceImageResult, String> {
    let nw = src.width();
    let nh = src.height();
    if nw == 0 || nh == 0 {
        return Err("Görsel boyutları geçersiz.".to_string());
    }
    let safe_w_mm = req.target_width_mm.max(1.0);
    let target_h_mm = safe_w_mm * (nh as f64 / nw as f64);
    let max_w = if req.high_quality {
        HIGH_QUALITY_MAX_WIDTH_PX
    } else {
        PREVIEW_MAX_WIDTH_PX
    };

    let scaled = prepare_rgb(src, max_w);
    let denoised = denoise_rgb(&scaled, req.denoise_level);
    let w = denoised.width() as usize;
    let h = denoised.height() as usize;

    let eff_thr = if req.auto_threshold {
        compute_otsu_threshold(&denoised)
    } else {
        req.threshold
    };
    let low_thr = req.threshold_low.min(eff_thr.saturating_sub(1));

    let mut layers: Vec<TraceLayerOutput> = Vec::new();
    let mut all_paths: Vec<VectorSubpath> = Vec::new();
    let mut total_points = 0_usize;

    let fit_ctx = LayerFitCtx {
        w,
        h,
        width_mm: safe_w_mm,
        height_mm: target_h_mm,
        smooth_mm: req.smooth_mm,
        min_area_px: req.min_area_px,
        fit_bezier: req.fit_bezier,
        corner_angle_deg: req.corner_angle_deg,
    };

    match req.mode {
        TraceMode::Contour => {
            // Sürekli skaler alan ile alt-piksel (LightBurn tarzı pürüzsüz) Marching Squares
            let (mut field, iso) = if low_thr == 0 {
                let f: Vec<f32> = denoised
                    .pixels()
                    .map(|px| {
                        let lum = rgb_luminance(px);
                        if req.invert { lum } else { 255.0 - lum }
                    })
                    .collect();
                let level = if req.invert {
                    eff_thr as f32
                } else {
                    255.0 - eff_thr as f32
                };
                (f, level)
            } else {
                let lo = low_thr as f32;
                let hi = eff_thr as f32;
                let f: Vec<f32> = denoised
                    .pixels()
                    .map(|px| {
                        let lum = rgb_luminance(px);
                        let margin = (hi - lum).min(lum - lo);
                        if req.invert { -margin } else { margin }
                    })
                    .collect();
                (f, 0.0_f32)
            };
            if req.denoise_level >= 1 {
                field = smooth_scalar_field_3x3(&field, w, h);
            }
            if req.remove_speckles {
                let mut mask: Vec<bool> = field.iter().map(|&v| v >= iso).collect();
                clean_binary_speckles(&mut mask, w, h);
                for (i, &on) in mask.iter().enumerate() {
                    if !on && field[i] >= iso {
                        field[i] = iso - 12.0;
                    }
                }
            }
            let fg_ratio = field.iter().filter(|&&v| v >= iso).count() as f64 / (w * h).max(1) as f64;
            let raw = marching_squares_subpixel(&field, w, h, iso);
            let (paths, svg_d, pts) = fit_contours_to_layer(raw, &fit_ctx);
            if paths.is_empty() {
                return Err(
                    "Verilen eşik (threshold) değeriyle vektör konturu bulunamadı.".to_string(),
                );
            }
            let cnt = paths.len();
            total_points = pts;
            all_paths.extend(paths.iter().cloned());
            layers.push(TraceLayerOutput {
                id: "trace-layer-0".to_string(),
                name: "Kontur (S/B)".to_string(),
                color_hex: "#111827".to_string(),
                svg_path_d: svg_d,
                paths,
                contour_count: cnt,
                point_count: pts,
                area_ratio: fg_ratio,
            });
        }
        TraceMode::ColorLayers => {
            let (mut labels, clusters) = kmeans_color_labels(&denoised, req.color_count);
            if req.remove_speckles {
                label_majority_filter(&mut labels, w, h, clusters.len());
            }

            // Kenar piksellerine bakarak arka plan rengini belirle
            let mut bg_cluster: Option<usize> = None;
            if req.ignore_background && clusters.len() >= 2 && w >= 2 && h >= 2 {
                let mut border_votes = vec![0_usize; clusters.len()];
                let mut border_total = 0_usize;
                for x in 0..w {
                    border_votes[labels[x]] += 1;
                    border_votes[labels[(h - 1) * w + x]] += 1;
                    border_total += 2;
                }
                for y in 1..h - 1 {
                    border_votes[labels[y * w]] += 1;
                    border_votes[labels[y * w + (w - 1)]] += 1;
                    border_total += 2;
                }
                if let Some((dom_idx, &dom_cnt)) =
                    border_votes.iter().enumerate().max_by_key(|&(_, v)| v)
                {
                    let ratio = dom_cnt as f64 / border_total.max(1) as f64;
                    if ratio >= 0.4 || (clusters[dom_idx].lab[0] > 93.0 && ratio >= 0.15) {
                        bg_cluster = Some(dom_idx);
                    }
                }
            }

            // Küme sayısını (önplan) yeniden hesapla ve büyükten küçüğe sırala
            let mut fg_counts = vec![0_usize; clusters.len()];
            for &lbl in &labels {
                fg_counts[lbl] += 1;
            }
            let mut order: Vec<usize> = (0..clusters.len())
                .filter(|&ci| Some(ci) != bg_cluster && fg_counts[ci] > 0)
                .collect();
            order.sort_by(|&a, &b| fg_counts[b].cmp(&fg_counts[a]));

            // Stacked modu için sıralama haritası (bg => usize::MAX)
            let mut rank_map = vec![usize::MAX; w * h];
            if req.color_stack_mode == ColorStackMode::Stacked {
                let mut c_to_rank = vec![usize::MAX; clusters.len()];
                for (r, &ci) in order.iter().enumerate() {
                    c_to_rank[ci] = r;
                }
                for (i, &lbl) in labels.iter().enumerate() {
                    rank_map[i] = c_to_rank[lbl];
                }
            }

            let total_px = (w * h).max(1) as f64;
            for (rank, &ci) in order.iter().enumerate() {
                let mut mask = if req.color_stack_mode == ColorStackMode::Stacked {
                    build_stacked_mask(&rank_map, w, h, rank)
                } else {
                    labels.iter().map(|&lbl| lbl == ci).collect()
                };
                if req.remove_speckles {
                    clean_binary_speckles(&mut mask, w, h);
                }
                let raw = marching_squares_contours(&mask, w, h);
                let (paths, svg_d, pts) = fit_contours_to_layer(raw, &fit_ctx);
                if paths.is_empty() {
                    continue;
                }
                let hex = rgb_to_hex(clusters[ci].rgb);
                let cnt = paths.len();
                total_points += pts;
                all_paths.extend(paths.iter().cloned());
                layers.push(TraceLayerOutput {
                    id: format!("trace-color-{rank}"),
                    name: format!("Renk {} ({hex})", rank + 1),
                    color_hex: hex,
                    svg_path_d: svg_d,
                    paths,
                    contour_count: cnt,
                    point_count: pts,
                    area_ratio: fg_counts[ci] as f64 / total_px,
                });
            }
            if layers.is_empty() {
                return Err(
                    "Renk katmanlarında yeterli büyüklükte vektör konturu bulunamadı.".to_string(),
                );
            }
        }
        TraceMode::Centerline => {
            let mut mask = vec![false; w * h];
            for (i, px) in denoised.pixels().enumerate() {
                let lum = rgb_luminance(px);
                let inside = lum >= low_thr as f32 && lum < eff_thr as f32;
                mask[i] = if req.invert { !inside } else { inside };
            }
            if req.remove_speckles {
                clean_binary_speckles(&mut mask, w, h);
            }
            let fg_ratio = mask.iter().filter(|&&b| b).count() as f64 / (w * h).max(1) as f64;
            let mut skel = zhang_suen_thin(&mask, w, h);
            prune_skeleton_spurs(&mut skel, w, h, req.spur_prune_px);
            let chains = trace_skeleton_chains(&skel, w, h);
            let min_len_px = req.min_area_px.sqrt().max(2.0);
            let px_to_mm_x = safe_w_mm / w as f64;
            let px_to_mm_y = target_h_mm / h as f64;
            let eps = req.smooth_mm.max(0.0);

            let mut paths = Vec::new();
            let mut svg_parts = Vec::new();
            let mut pts_total = 0_usize;

            for (chain, closed) in chains {
                if chain.len() < 2 {
                    continue;
                }
                let mut len_px = 0.0_f64;
                for pair in chain.windows(2) {
                    len_px += (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1]);
                }
                if len_px < min_len_px {
                    continue;
                }
                let mut mm_pts: Vec<[f64; 2]> = chain
                    .into_iter()
                    .map(|[px, py]| [px * px_to_mm_x, target_h_mm - py * px_to_mm_y])
                    .collect();
                if !req.fit_bezier && eps > 0.02 {
                    mm_pts = if closed {
                        rdp_closed(&mm_pts, eps)
                    } else {
                        rdp(&mm_pts, eps)
                    };
                }
                let fitted = fit_polyline_to_path(
                    &mm_pts,
                    closed,
                    eps,
                    req.fit_bezier,
                    req.corner_angle_deg,
                    px_to_mm_x.max(px_to_mm_y),
                );
                svg_parts.push(fitted_to_svg_d(&fitted, target_h_mm));
                let sub = fitted_to_subpath(&fitted, eps.clamp(0.04, 0.25));
                if sub.points.len() >= 2 {
                    pts_total += sub.points.len();
                    paths.push(sub);
                }
            }
            if paths.is_empty() {
                return Err(
                    "Merkez çizgisi çıkarılamadı; eşik değerini veya minimum filtreyi ayarlayın."
                        .to_string(),
                );
            }
            let cnt = paths.len();
            total_points = pts_total;
            all_paths.extend(paths.iter().cloned());
            layers.push(TraceLayerOutput {
                id: "trace-centerline-0".to_string(),
                name: "Merkez Çizgisi".to_string(),
                color_hex: "#111827".to_string(),
                svg_path_d: svg_parts.join(" "),
                paths,
                contour_count: cnt,
                point_count: pts_total,
                area_ratio: fg_ratio,
            });
        }
    }

    let svg_document = build_svg_document(&layers, safe_w_mm, target_h_mm, req.mode);
    let contour_count = all_paths.len();
    Ok(TraceImageResult {
        paths: all_paths,
        width_mm: safe_w_mm,
        height_mm: target_h_mm,
        contour_count,
        point_count: total_points,
        effective_threshold: eff_thr,
        layers,
        svg_document,
    })
}

/// Geriye dönük uyumluluk sarmalayıcısı.
#[allow(dead_code)]
pub fn trace_dynamic_image(
    src: &DynamicImage,
    target_width_mm: f64,
    threshold: u8,
    invert: bool,
    smooth_mm: f64,
    min_area_px: f64,
    remove_speckles: bool,
) -> Result<TraceImageResult, String> {
    let req = TraceImageRequest {
        path: String::new(),
        target_width_mm,
        threshold,
        invert,
        smooth_mm,
        min_area_px,
        remove_speckles,
        mode: TraceMode::Contour,
        auto_threshold: false,
        threshold_low: 0,
        denoise_level: 0,
        fit_bezier: false,
        corner_angle_deg: 55.0,
        color_count: 4,
        ignore_background: true,
        color_stack_mode: ColorStackMode::Cutout,
        spur_prune_px: 6,
        high_quality: false,
        crop: None,
    };
    trace_dynamic_image_with_options(src, &req)
}

pub fn trace_image_to_vectors(req: &TraceImageRequest) -> Result<TraceImageResult, String> {
    let raw = load_cached_image(&req.path)?;
    let img = apply_crop_dynamic(&raw, req.crop);
    trace_dynamic_image_with_options(&img, req)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    fn base_req(mode: TraceMode) -> TraceImageRequest {
        TraceImageRequest {
            path: String::new(),
            target_width_mm: 40.0,
            threshold: 128,
            invert: false,
            smooth_mm: 0.25,
            min_area_px: 10.0,
            remove_speckles: true,
            mode,
            auto_threshold: false,
            threshold_low: 0,
            denoise_level: 1,
            fit_bezier: true,
            corner_angle_deg: 55.0,
            color_count: 4,
            ignore_background: true,
            color_stack_mode: ColorStackMode::Cutout,
            spur_prune_px: 6,
            high_quality: false,
            crop: None,
        }
    }

    #[test]
    fn traces_square_image_into_single_clean_contour() {
        let mut rgba = RgbaImage::new(40, 40);
        for y in 0..40 {
            for x in 0..40 {
                let inside = (10..30).contains(&x) && (10..30).contains(&y);
                rgba.put_pixel(
                    x,
                    y,
                    if inside {
                        Rgba([10, 10, 10, 255])
                    } else {
                        Rgba([255, 255, 255, 0])
                    },
                );
            }
        }
        let dyn_img = DynamicImage::ImageRgba8(rgba);
        let res = trace_dynamic_image(&dyn_img, 40.0, 128, false, 0.25, 10.0, true).expect("trace");
        assert_eq!(res.contour_count, 1);
        assert!(res.paths[0].closed);
        assert!(res.paths[0].points.len() >= 4 && res.paths[0].points.len() <= 40);
    }

    #[test]
    fn otsu_finds_separator_between_bimodal_regions() {
        let mut rgb = RgbImage::new(40, 40);
        for y in 0..40 {
            for x in 0..40 {
                let v = if x < 20 { 40 } else { 220 };
                rgb.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let t = compute_otsu_threshold(&rgb);
        assert!((41..=220).contains(&t), "unexpected otsu threshold {t}");
    }

    #[test]
    fn bezier_fit_emits_cubic_curves_for_circle_and_valid_svg() {
        let mut rgb = RgbImage::new(100, 100);
        for y in 0..100 {
            for x in 0..100 {
                let d = ((x as f64 - 50.0).powi(2) + (y as f64 - 50.0).powi(2)).sqrt();
                let v = if d <= 32.0 { 15 } else { 250 };
                rgb.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let mut req = base_req(TraceMode::Contour);
        req.auto_threshold = true;
        req.target_width_mm = 50.0;
        let res = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(rgb), &req)
            .expect("circle bezier");
        assert_eq!(res.layers.len(), 1);
        assert!(
            res.layers[0].svg_path_d.contains('C'),
            "expected cubic Bezier C command in {}",
            res.layers[0].svg_path_d
        );
        assert!(res.svg_document.starts_with("<?xml version=\"1.0\""));
        assert!(res.svg_document.contains("fill-rule=\"evenodd\""));
    }

    #[test]
    fn color_layers_splits_red_and_blue_ignoring_white_background() {
        let mut rgb = RgbImage::new(80, 60);
        for y in 0..60 {
            for x in 0..80 {
                let px = if (8..32).contains(&x) && (12..48).contains(&y) {
                    Rgb([220, 30, 30])
                } else if (48..72).contains(&x) && (12..48).contains(&y) {
                    Rgb([30, 70, 220])
                } else {
                    Rgb([252, 252, 252])
                };
                rgb.put_pixel(x, y, px);
            }
        }
        let mut req = base_req(TraceMode::ColorLayers);
        req.color_count = 3;
        req.ignore_background = true;
        req.color_stack_mode = ColorStackMode::Cutout;
        let res = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(rgb), &req)
            .expect("color cutout");
        assert_eq!(res.layers.len(), 2, "expected 2 foreground color layers");

        // Nested red square inside blue square -> Stacked mode fills base blue layer
        let mut nested = RgbImage::new(80, 80);
        for y in 0..80 {
            for x in 0..80 {
                let px = if (28..52).contains(&x) && (28..52).contains(&y) {
                    Rgb([220, 30, 30])
                } else if (12..68).contains(&x) && (12..68).contains(&y) {
                    Rgb([30, 70, 220])
                } else {
                    Rgb([255, 255, 255])
                };
                nested.put_pixel(x, y, px);
            }
        }
        req.color_stack_mode = ColorStackMode::Stacked;
        let stacked = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(nested), &req)
            .expect("color stacked");
        assert_eq!(stacked.layers.len(), 2);
        // En büyük (mavi alt) katman deliksiz tek dış kontur olmalı
        assert_eq!(stacked.layers[0].contour_count, 1);
    }

    #[test]
    fn centerline_thins_cross_into_open_strokes_svg() {
        let mut rgb = RgbImage::new(80, 80);
        for y in 0..80 {
            for x in 0..80 {
                let bar_h = (36..44).contains(&y) && (10..70).contains(&x);
                let bar_v = (36..44).contains(&x) && (10..70).contains(&y);
                let v = if bar_h || bar_v { 10 } else { 250 };
                rgb.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let mut req = base_req(TraceMode::Centerline);
        req.min_area_px = 4.0;
        req.spur_prune_px = 3;
        let res = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(rgb), &req)
            .expect("centerline");
        assert!(!res.paths.is_empty());
        assert!(res.paths.iter().any(|p| !p.closed));
        assert!(res.svg_document.contains("fill=\"none\""));
    }

    #[test]
    fn denoise_removes_isolated_jpeg_noise_speckles() {
        let mut rgb = RgbImage::new(40, 40);
        for y in 0..40 {
            for x in 0..40 {
                let inside = (12..28).contains(&x) && (12..28).contains(&y);
                let v = if inside { 20 } else { 245 };
                rgb.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        // Tek piksellik koyu gürültüler ekle
        rgb.put_pixel(3, 3, Rgb([0, 0, 0]));
        rgb.put_pixel(35, 6, Rgb([5, 5, 5]));
        rgb.put_pixel(5, 34, Rgb([0, 0, 0]));

        let mut req = base_req(TraceMode::Contour);
        req.denoise_level = 2;
        req.min_area_px = 1.0;
        req.remove_speckles = true;
        let res = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(rgb), &req)
            .expect("denoised trace");
        assert_eq!(res.contour_count, 1);
    }

    #[test]
    fn rotated_bar_traces_straight_without_staircase_waves() {
        let mut rgb = RgbImage::new(120, 120);
        let ang = 30.0_f64.to_radians();
        let (ca, sa) = (ang.cos(), ang.sin());
        for y in 0..120 {
            for x in 0..120 {
                let dx = x as f64 - 60.0;
                let dy = y as f64 - 60.0;
                let lx = dx * ca + dy * sa;
                let ly = -dx * sa + dy * ca;
                let inside = lx.abs() <= 38.0 && ly.abs() <= 14.0;
                let v = if inside { 15 } else { 248 };
                rgb.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let mut req = base_req(TraceMode::Contour);
        req.auto_threshold = true;
        req.target_width_mm = 60.0;
        req.smooth_mm = 0.35;
        let res = trace_dynamic_image_with_options(&DynamicImage::ImageRgb8(rgb), &req)
            .expect("rotated bar trace");
        assert_eq!(res.contour_count, 1);
        let cmd_count = res.layers[0]
            .svg_path_d
            .chars()
            .filter(|&c| c == 'L' || c == 'C')
            .count();
        assert!(
            cmd_count <= 16,
            "expected smooth low-command contour (<=16), got {cmd_count} in {}",
            res.layers[0].svg_path_d
        );
    }
}
