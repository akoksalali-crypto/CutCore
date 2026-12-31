pub mod sticker;
pub mod trace;

use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::path::Path;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, ImageFormat, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};
use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Transform};

use crate::cam::gcode_engine::{ImageCropRect, VectorSubpath};

const MAX_PIXELS: u64 = 20_000_000;
const MAX_PREVIEW_WIDTH_PX: u32 = 1600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessedImageResult {
    pub id: String,
    pub preview_data_url: String,
    pub width_px: u32,
    pub height_px: u32,
    pub target_width_mm: f64,
    pub target_height_mm: f64,
    pub natural_width: u32,
    pub natural_height: u32,
}

#[derive(Debug, Clone)]
pub struct CachedRasterImage {
    pub width_px: u32,
    pub height_px: u32,
    pub dpi: f64,
    pub mode: String,
    /// Satır-major, üstten alta (row 0 = görselin üst kenarı).
    /// 0 = beyaz (lazer kapalı), 255 = siyah (maksimum lazer gücü).
    pub intensity_map: Vec<u8>,
}

#[derive(Debug, Default)]
pub struct ImageCache {
    inner: Mutex<HashMap<String, CachedRasterImage>>,
}

impl ImageCache {
    pub fn insert(&self, id: String, img: CachedRasterImage) {
        if let Ok(mut map) = self.inner.lock() {
            map.insert(id, img);
        }
    }

    pub fn get(&self, id: &str) -> Option<CachedRasterImage> {
        self.inner.lock().ok().and_then(|map| map.get(id).cloned())
    }

    pub fn remove(&self, id: &str) {
        if let Ok(mut map) = self.inner.lock() {
            map.remove(id);
        }
    }
}

fn adjust_pixel(lum: f32, brightness: i32, contrast: f32, gamma: f32, invert: bool) -> f32 {
    let b = brightness.clamp(-100, 100) as f32 * 2.55;
    let c = contrast.clamp(-100.0, 100.0) * 2.55;
    let factor = (259.0 * (c + 255.0)) / (255.0 * (259.0 - c));
    let mut v = factor * (lum + b - 128.0) + 128.0;
    v = v.clamp(0.0, 255.0);
    let safe_gamma = if gamma.is_finite() { gamma.clamp(0.2, 3.0) } else { 1.0 };
    if (safe_gamma - 1.0).abs() > 0.005 {
        v = 255.0 * (v / 255.0).powf(1.0 / safe_gamma);
    }
    if invert {
        v = 255.0 - v;
    }
    v.clamp(0.0, 255.0)
}

fn apply_unsharp_mask(buf: &mut [f32], w: usize, h: usize, enhance_amount: f32) {
    let amt = enhance_amount.clamp(0.0, 100.0) / 100.0;
    if amt < 0.005 || w < 3 || h < 3 {
        return;
    }
    let src = buf.to_vec();
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let idx = y * w + x;
            let avg = (src[idx - w - 1]
                + src[idx - w]
                + src[idx - w + 1]
                + src[idx - 1]
                + src[idx]
                + src[idx + 1]
                + src[idx + w - 1]
                + src[idx + w]
                + src[idx + w + 1])
                / 9.0;
            buf[idx] = (src[idx] + amt * (src[idx] - avg)).clamp(0.0, 255.0);
        }
    }
}

/// 4x4 Bayer sıralı dithering matrisi (0..15 -> 0..255).
const BAYER_4X4: [[f32; 4]; 4] = [
    [0.0, 8.0, 2.0, 10.0],
    [12.0, 4.0, 14.0, 6.0],
    [3.0, 11.0, 1.0, 9.0],
    [15.0, 7.0, 13.0, 5.0],
];

/// 4x4 kümelenmiş nokta (Halftone / Newsprint) matrisi.
const HALFTONE_4X4: [[f32; 4]; 4] = [
    [12.0, 5.0, 6.0, 13.0],
    [4.0, 0.0, 1.0, 7.0],
    [11.0, 3.0, 2.0, 8.0],
    [15.0, 10.0, 9.0, 14.0],
];

/// Görseli beyaz arka plan üzerine alpha harmanlayarak lazer kazıma yoğunluk haritasına dönüştürür.
#[allow(clippy::too_many_arguments)]
pub fn process_dynamic_image(
    id: String,
    src: &DynamicImage,
    target_width_mm: f64,
    dpi: f64,
    mode: &str,
    brightness: i32,
    contrast: f32,
    invert: bool,
    gamma: f32,
    enhance_amount: f32,
) -> Result<(ProcessedImageResult, CachedRasterImage), String> {
    let natural_width = src.width();
    let natural_height = src.height();
    if natural_width == 0 || natural_height == 0 {
        return Err("Görsel boyutları geçersiz (0x0).".to_string());
    }

    let safe_dpi = dpi.clamp(25.0, 600.0);
    let safe_width_mm = target_width_mm.max(1.0);
    let target_height_mm = safe_width_mm * (natural_height as f64 / natural_width as f64);

    let mut width_px = ((safe_width_mm / 25.4) * safe_dpi).round().max(1.0) as u32;
    let mut height_px = ((target_height_mm / 25.4) * safe_dpi).round().max(1.0) as u32;

    let total_px = (width_px as u64) * (height_px as u64);
    if total_px > MAX_PIXELS {
        let scale = (MAX_PIXELS as f64 / total_px as f64).sqrt();
        width_px = ((width_px as f64) * scale).floor().max(1.0) as u32;
        height_px = ((height_px as f64) * scale).floor().max(1.0) as u32;
    }

    // Şeffaf (alpha) pikselleri beyaz arka plan (lazer kapalı) üzerine harmanla
    let rgba = src.to_rgba8();
    let mut rgb = RgbImage::new(natural_width, natural_height);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as f32 / 255.0;
        let inv_a = 1.0 - a;
        let r = (px[0] as f32 * a + 255.0 * inv_a).round().clamp(0.0, 255.0) as u8;
        let g = (px[1] as f32 * a + 255.0 * inv_a).round().clamp(0.0, 255.0) as u8;
        let b = (px[2] as f32 * a + 255.0 * inv_a).round().clamp(0.0, 255.0) as u8;
        rgb.put_pixel(x, y, image::Rgb([r, g, b]));
    }

    let normalized_mode = match mode {
        "threshold"
        | "grayscale"
        | "floyd_steinberg"
        | "jarvis"
        | "stucki"
        | "atkinson"
        | "ordered"
        | "halftone"
        | "pass_through" => mode,
        _ => "floyd_steinberg",
    };

    let resized = if normalized_mode == "pass_through"
        && natural_width == width_px
        && natural_height == height_px
    {
        rgb
    } else if natural_width != width_px || natural_height != height_px {
        image::imageops::resize(
            &rgb,
            width_px,
            height_px,
            if normalized_mode == "pass_through" {
                FilterType::Nearest
            } else {
                FilterType::Lanczos3
            },
        )
    } else {
        rgb
    };

    let count = (width_px as usize) * (height_px as usize);
    let mut lum_buf = Vec::with_capacity(count);
    for px in resized.pixels() {
        let lum = 0.299 * (px[0] as f32) + 0.587 * (px[1] as f32) + 0.114 * (px[2] as f32);
        if normalized_mode == "pass_through" {
            lum_buf.push(if invert { 255.0 - lum } else { lum });
        } else {
            lum_buf.push(adjust_pixel(lum, brightness, contrast, gamma, invert));
        }
    }

    let w = width_px as usize;
    let h = height_px as usize;
    if normalized_mode != "pass_through" && enhance_amount > 0.5 {
        apply_unsharp_mask(&mut lum_buf, w, h, enhance_amount);
    }

    let mut intensity_map = vec![0_u8; count];

    let diffuse = |work: &mut [f32],
                   intensity_map: &mut [u8],
                   w: usize,
                   h: usize,
                   kernel: &[(isize, isize, f32)],
                   denom: f32| {
        for y in 0..h {
            for x in 0..w {
                let idx = y * w + x;
                let old_val = work[idx];
                let new_val = if old_val < 128.0 { 0.0 } else { 255.0 };
                let err = (old_val - new_val) / denom;
                intensity_map[idx] = if new_val == 0.0 { 255 } else { 0 };
                for &(dx, dy, weight) in kernel {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx >= 0 && nx < w as isize && ny >= 0 && ny < h as isize {
                        work[(ny as usize) * w + (nx as usize)] += err * weight;
                    }
                }
            }
        }
    };

    match normalized_mode {
        "threshold" | "pass_through" => {
            for (i, &val) in lum_buf.iter().enumerate() {
                intensity_map[i] = if val < 128.0 { 255 } else { 0 };
            }
        }
        "grayscale" => {
            for (i, &val) in lum_buf.iter().enumerate() {
                intensity_map[i] = (255.0 - val).round().clamp(0.0, 255.0) as u8;
            }
        }
        "ordered" => {
            for y in 0..h {
                for x in 0..w {
                    let idx = y * w + x;
                    let thr = ((BAYER_4X4[y % 4][x % 4] + 0.5) / 16.0) * 255.0;
                    intensity_map[idx] = if lum_buf[idx] < thr { 255 } else { 0 };
                }
            }
        }
        "halftone" => {
            for y in 0..h {
                for x in 0..w {
                    let idx = y * w + x;
                    let thr = ((HALFTONE_4X4[y % 4][x % 4] + 0.5) / 16.0) * 255.0;
                    intensity_map[idx] = if lum_buf[idx] < thr { 255 } else { 0 };
                }
            }
        }
        "jarvis" => {
            const K: [(isize, isize, f32); 12] = [
                (1, 0, 7.0), (2, 0, 5.0),
                (-2, 1, 3.0), (-1, 1, 5.0), (0, 1, 7.0), (1, 1, 5.0), (2, 1, 3.0),
                (-2, 2, 1.0), (-1, 2, 3.0), (0, 2, 5.0), (1, 2, 3.0), (2, 2, 1.0),
            ];
            let mut work = lum_buf;
            diffuse(&mut work, &mut intensity_map, w, h, &K, 48.0);
        }
        "stucki" => {
            const K: [(isize, isize, f32); 12] = [
                (1, 0, 8.0), (2, 0, 4.0),
                (-2, 1, 2.0), (-1, 1, 4.0), (0, 1, 8.0), (1, 1, 4.0), (2, 1, 2.0),
                (-2, 2, 1.0), (-1, 2, 2.0), (0, 2, 4.0), (1, 2, 2.0), (2, 2, 1.0),
            ];
            let mut work = lum_buf;
            diffuse(&mut work, &mut intensity_map, w, h, &K, 42.0);
        }
        "atkinson" => {
            const K: [(isize, isize, f32); 6] = [
                (1, 0, 1.0), (2, 0, 1.0),
                (-1, 1, 1.0), (0, 1, 1.0), (1, 1, 1.0),
                (0, 2, 1.0),
            ];
            let mut work = lum_buf;
            diffuse(&mut work, &mut intensity_map, w, h, &K, 8.0);
        }
        _ => {
            // Floyd-Steinberg hata yayılımı (1-bit siyah/beyaz)
            const K: [(isize, isize, f32); 4] = [
                (1, 0, 7.0),
                (-1, 1, 3.0), (0, 1, 5.0), (1, 1, 1.0),
            ];
            let mut work = lum_buf;
            diffuse(&mut work, &mut intensity_map, w, h, &K, 16.0);
        }
    }

    // Önizleme PNG oluştur (geniş görsellerde yalnızca önizleme küçültülür, önbellek tam çözünürlükte kalır)
    let mut gray_preview = GrayImage::new(width_px, height_px);
    for (i, px) in gray_preview.pixels_mut().enumerate() {
        px[0] = 255 - intensity_map[i];
    }

    let preview_gray = if width_px > MAX_PREVIEW_WIDTH_PX {
        let ph = ((height_px as f64) * (MAX_PREVIEW_WIDTH_PX as f64 / width_px as f64))
            .round()
            .max(1.0) as u32;
        image::imageops::resize(&gray_preview, MAX_PREVIEW_WIDTH_PX, ph, FilterType::Nearest)
    } else {
        gray_preview
    };

    let mut png_bytes: Vec<u8> = Vec::new();
    DynamicImage::ImageLuma8(preview_gray)
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| format!("Önizleme PNG kodlanamadı: {e}"))?;

    let preview_data_url = format!("data:image/png;base64,{}", BASE64_STD.encode(&png_bytes));

    let cached = CachedRasterImage {
        width_px,
        height_px,
        dpi: safe_dpi,
        mode: normalized_mode.to_string(),
        intensity_map,
    };

    let result = ProcessedImageResult {
        id,
        preview_data_url,
        width_px,
        height_px,
        target_width_mm: safe_width_mm,
        target_height_mm,
        natural_width,
        natural_height,
    };

    Ok((result, cached))
}

fn crop_rect_to_pixels(w: u32, h: u32, crop: Option<ImageCropRect>) -> Option<(u32, u32, u32, u32)> {
    let c = crop.and_then(|r| r.sanitize())?;
    if w == 0 || h == 0 {
        return None;
    }
    let px = (c.x * w as f64).round().clamp(0.0, w.saturating_sub(1) as f64) as u32;
    let py = (c.y * h as f64).round().clamp(0.0, h.saturating_sub(1) as f64) as u32;
    let pw = (c.width * w as f64).round().clamp(1.0, (w - px) as f64) as u32;
    let ph = (c.height * h as f64).round().clamp(1.0, (h - py) as f64) as u32;
    Some((px, py, pw, ph))
}

/// Normalize edilmiş kırpma dikdörtgenini `DynamicImage` üzerine tahribatsız uygular.
pub fn apply_crop_dynamic(img: &DynamicImage, crop: Option<ImageCropRect>) -> DynamicImage {
    if let Some((px, py, pw, ph)) = crop_rect_to_pixels(img.width(), img.height(), crop) {
        img.crop_imm(px, py, pw, ph)
    } else {
        img.clone()
    }
}

/// Normalize edilmiş kırpma dikdörtgenini `RgbaImage` üzerine tahribatsız uygular.
pub fn apply_crop_rgba(img: &RgbaImage, crop: Option<ImageCropRect>) -> RgbaImage {
    if let Some((px, py, pw, ph)) = crop_rect_to_pixels(img.width(), img.height(), crop) {
        image::imageops::crop_imm(img, px, py, pw, ph).to_image()
    } else {
        img.clone()
    }
}

/// Şeffaf PNG veya tek renk/beyaz arka planlı görselde sıkı ön-plan kutusunu hesaplar (Auto-Trim).
pub fn compute_auto_trim_crop_rgba(
    rgba: &RgbaImage,
    bg_threshold: u8,
    padding_px: u32,
) -> Option<ImageCropRect> {
    let w = rgba.width();
    let h = rgba.height();
    let total = (w as usize).saturating_mul(h as usize);
    if w < 2 || h < 2 || total == 0 {
        return None;
    }

    let transparent_count = rgba.pixels().filter(|p| p[3] < 128).count();
    let use_alpha = (transparent_count as f64) / (total as f64) >= 0.005;

    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0_u32;
    let mut max_y = 0_u32;
    let mut found = false;

    if use_alpha {
        for (x, y, p) in rgba.enumerate_pixels() {
            if p[3] >= 16 {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
                found = true;
            }
        }
    } else {
        let corners = [
            rgba.get_pixel(0, 0),
            rgba.get_pixel(w - 1, 0),
            rgba.get_pixel(0, h - 1),
            rgba.get_pixel(w - 1, h - 1),
        ];
        let bg_r = corners.iter().map(|p| p[0] as f32).sum::<f32>() * 0.25;
        let bg_g = corners.iter().map(|p| p[1] as f32).sum::<f32>() * 0.25;
        let bg_b = corners.iter().map(|p| p[2] as f32).sum::<f32>() * 0.25;
        let tol = ((255_i32 - bg_threshold as i32) * 2).clamp(12, 120) as f32;
        let tol_sq = tol * tol * 3.0;

        for (x, y, p) in rgba.enumerate_pixels() {
            if p[3] < 16 {
                continue;
            }
            let dr = p[0] as f32 - bg_r;
            let dg = p[1] as f32 - bg_g;
            let db = p[2] as f32 - bg_b;
            if dr * dr + dg * dg + db * db > tol_sq {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
                found = true;
            }
        }
    }

    if !found {
        return None;
    }

    let x0 = min_x.saturating_sub(padding_px);
    let y0 = min_y.saturating_sub(padding_px);
    let x1 = max_x.saturating_add(padding_px).min(w - 1);
    let y1 = max_y.saturating_add(padding_px).min(h - 1);

    let rect = ImageCropRect {
        x: x0 as f64 / w as f64,
        y: y0 as f64 / h as f64,
        width: (x1 - x0 + 1) as f64 / w as f64,
        height: (y1 - y0 + 1) as f64 / h as f64,
    };
    rect.sanitize()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EraseColorOp {
    /// [0..1] normalize edilmiş tıklama X koordinatı (tam görsel)
    pub x_norm: f64,
    /// [0..1] normalize edilmiş tıklama Y koordinatı (tam görsel)
    pub y_norm: f64,
    /// [0.5..80] maksimum Öklid RGB uzaklığının yüzdesi
    pub tolerance_pct: f64,
    /// `true`: 4-bağlı BFS flood fill (sihirli değnek); `false`: tüm görselde eşleşen renkler
    pub contiguous: bool,
    /// 0..=2 px kenar yumuşatma / halo (de-fringe) temizleme
    #[serde(default)]
    pub feather_px: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EraseColorResult {
    pub saved_path: String,
    pub preview_data_url: String,
    pub width: u32,
    pub height: u32,
    pub erased_pixels: usize,
}

/// RGBA tamponu üzerinde sıralı arka plan renk silme işlemlerini uygular ve silinen piksel sayısını döner.
pub fn apply_erase_color_ops_rgba(img: &mut RgbaImage, ops: &[EraseColorOp]) -> usize {
    let w = img.width();
    let h = img.height();
    let total = (w as usize).saturating_mul(h as usize);
    if w == 0 || h == 0 || ops.is_empty() {
        return 0;
    }

    let max_dist = (255.0_f64 * 255.0 * 3.0).sqrt();
    let mut total_erased = 0usize;
    let raw = img.as_mut();

    for op in ops {
        if !op.x_norm.is_finite() || !op.y_norm.is_finite() || !op.tolerance_pct.is_finite() {
            continue;
        }
        let sx = (op.x_norm.clamp(0.0, 1.0) * (w.saturating_sub(1)) as f64).round() as u32;
        let sy = (op.y_norm.clamp(0.0, 1.0) * (h.saturating_sub(1)) as f64).round() as u32;
        let seed_idx = ((sy as usize) * (w as usize) + (sx as usize)) * 4;
        let sr = raw[seed_idx] as f64;
        let sg = raw[seed_idx + 1] as f64;
        let sb = raw[seed_idx + 2] as f64;
        let sa = raw[seed_idx + 3];
        if sa == 0 {
            continue;
        }

        let thresh = (op.tolerance_pct.clamp(0.5, 80.0) / 100.0) * max_dist;
        let thresh_sq = thresh * thresh;
        let mut erased_mask = vec![false; total];
        let mut erased_list = Vec::<(u32, u32)>::new();

        let matches = |p_idx: usize, buf: &[u8]| -> bool {
            let base = p_idx * 4;
            if buf[base + 3] == 0 {
                return false;
            }
            let dr = buf[base] as f64 - sr;
            let dg = buf[base + 1] as f64 - sg;
            let db = buf[base + 2] as f64 - sb;
            dr * dr + dg * dg + db * db <= thresh_sq
        };

        if op.contiguous {
            let mut visited = vec![false; total];
            let mut queue = VecDeque::<(u32, u32)>::new();
            let start_p = (sy as usize) * (w as usize) + (sx as usize);
            visited[start_p] = true;
            queue.push_back((sx, sy));

            while let Some((cx, cy)) = queue.pop_front() {
                let p_idx = (cy as usize) * (w as usize) + (cx as usize);
                if !matches(p_idx, raw) {
                    continue;
                }
                raw[p_idx * 4 + 3] = 0;
                erased_mask[p_idx] = true;
                total_erased += 1;
                if op.feather_px > 0 {
                    erased_list.push((cx, cy));
                }

                if cx > 0 {
                    let np = p_idx - 1;
                    if !visited[np] {
                        visited[np] = true;
                        queue.push_back((cx - 1, cy));
                    }
                }
                if cx + 1 < w {
                    let np = p_idx + 1;
                    if !visited[np] {
                        visited[np] = true;
                        queue.push_back((cx + 1, cy));
                    }
                }
                if cy > 0 {
                    let np = p_idx - (w as usize);
                    if !visited[np] {
                        visited[np] = true;
                        queue.push_back((cx, cy - 1));
                    }
                }
                if cy + 1 < h {
                    let np = p_idx + (w as usize);
                    if !visited[np] {
                        visited[np] = true;
                        queue.push_back((cx, cy + 1));
                    }
                }
            }
        } else {
            for y in 0..h {
                for x in 0..w {
                    let p_idx = (y as usize) * (w as usize) + (x as usize);
                    if matches(p_idx, raw) {
                        raw[p_idx * 4 + 3] = 0;
                        erased_mask[p_idx] = true;
                        total_erased += 1;
                        if op.feather_px > 0 {
                            erased_list.push((x, y));
                        }
                    }
                }
            }
        }

        let feather = op.feather_px.min(2) as i32;
        if feather > 0 && !erased_list.is_empty() {
            let halo_outer = (thresh * 1.45).max(thresh + 1.0);
            let halo_outer_sq = halo_outer * halo_outer;
            let mut touched = vec![false; total];
            let wi = w as i32;
            let hi = h as i32;

            for (ex, ey) in erased_list {
                let exi = ex as i32;
                let eyi = ey as i32;
                for dy in -feather..=feather {
                    let ny = eyi + dy;
                    if ny < 0 || ny >= hi {
                        continue;
                    }
                    for dx in -feather..=feather {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = exi + dx;
                        if nx < 0 || nx >= wi {
                            continue;
                        }
                        let np = (ny as usize) * (w as usize) + (nx as usize);
                        if erased_mask[np] || touched[np] {
                            continue;
                        }
                        let base = np * 4;
                        let alpha = raw[base + 3];
                        if alpha == 0 {
                            continue;
                        }
                        let dr = raw[base] as f64 - sr;
                        let dg = raw[base + 1] as f64 - sg;
                        let db = raw[base + 2] as f64 - sb;
                        let d_sq = dr * dr + dg * dg + db * db;
                        if d_sq <= halo_outer_sq {
                            touched[np] = true;
                            let d = d_sq.sqrt();
                            let ratio = ((d - thresh) / (halo_outer - thresh)).clamp(0.0, 1.0);
                            let next_alpha = (alpha as f64 * ratio).round().clamp(0.0, 255.0) as u8;
                            raw[base + 3] = next_alpha;
                        }
                    }
                }
            }
        }
    }

    total_erased
}

/// Görsel dosyasından seçilen renkleri şeffaflaştırıp kayıpsız PNG olarak `out_path` konumuna kaydeder.
pub fn erase_image_color_to_file(
    source_path: &str,
    out_path: &Path,
    ops: &[EraseColorOp],
) -> Result<EraseColorResult, String> {
    let mut rgba = sticker::load_rgba_image(source_path)?;
    let w = rgba.width();
    let h = rgba.height();
    let erased_pixels = apply_erase_color_ops_rgba(&mut rgba, ops);

    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Önbellek dizini oluşturulamadı: {e}"))?;
    }
    rgba.save_with_format(out_path, ImageFormat::Png)
        .map_err(|e| format!("Şeffaf PNG kaydedilemedi: {e}"))?;

    let preview_dyn = if w > MAX_PREVIEW_WIDTH_PX || h > MAX_PREVIEW_WIDTH_PX {
        let scale = (MAX_PREVIEW_WIDTH_PX as f64 / w.max(h) as f64).min(1.0);
        let pw = ((w as f64) * scale).round().max(1.0) as u32;
        let ph = ((h as f64) * scale).round().max(1.0) as u32;
        DynamicImage::ImageRgba8(image::imageops::resize(&rgba, pw, ph, FilterType::Triangle))
    } else {
        DynamicImage::ImageRgba8(rgba)
    };
    let mut png_bytes = Vec::new();
    preview_dyn
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| format!("Önizleme PNG kodlanamadı: {e}"))?;

    Ok(EraseColorResult {
        saved_path: out_path.to_string_lossy().to_string(),
        preview_data_url: format!("data:image/png;base64,{}", BASE64_STD.encode(&png_bytes)),
        width: w,
        height: h,
        erased_pixels,
    })
}

pub fn compute_auto_trim_crop(
    source: &str,
    bg_threshold: u8,
    padding_px: u32,
) -> Result<Option<ImageCropRect>, String> {
    let rgba = sticker::load_rgba_image(source)?;
    Ok(compute_auto_trim_crop_rgba(&rgba, bg_threshold, padding_px))
}

#[allow(clippy::too_many_arguments)]
pub fn process_image_for_laser(
    cache: &ImageCache,
    id: String,
    path: String,
    target_width_mm: f64,
    dpi: f64,
    mode: String,
    brightness: i32,
    contrast: f32,
    invert: bool,
    gamma: f32,
    enhance_amount: f32,
    crop: Option<ImageCropRect>,
) -> Result<ProcessedImageResult, String> {
    let raw = image::open(&path)
        .map_err(|e| format!("Görsel dosyası açılamadı ({path}): {e}"))?;
    let img = apply_crop_dynamic(&raw, crop);
    let (result, cached) = process_dynamic_image(
        id.clone(),
        &img,
        target_width_mm,
        dpi,
        &mode,
        brightness,
        contrast,
        invert,
        gamma,
        enhance_amount,
    )?;
    cache.insert(id, cached);
    Ok(result)
}

#[allow(clippy::too_many_arguments)]
pub fn apply_mask_to_cached_image(
    cache: &ImageCache,
    id: String,
    img_x: f64,
    img_y: f64,
    img_w: f64,
    img_h: f64,
    img_rotation: f64,
    mask_paths: &[VectorSubpath],
) -> Result<ProcessedImageResult, String> {
    let mut cached = cache
        .get(&id)
        .ok_or_else(|| "Maskelenecek görsel önbellekte bulunamadı.".to_string())?;
    let w = cached.width_px;
    let h = cached.height_px;
    if w == 0 || h == 0 {
        return Err("Geçersiz görsel boyutu.".to_string());
    }
    let mut pixmap = Pixmap::new(w, h)
        .ok_or_else(|| "Maske tamponu oluşturulamadı.".to_string())?;

    let cx = img_x + img_w * 0.5;
    let cy = img_y + img_h * 0.5;
    let rad = (-img_rotation).to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let sx = w as f64 / img_w.max(1e-3);
    let sy = h as f64 / img_h.max(1e-3);

    let mut pb = PathBuilder::new();
    for sub in mask_paths {
        if sub.points.len() < 3 {
            continue;
        }
        let to_px = |pt: [f64; 2]| -> (f32, f32) {
            let dx = pt[0] - cx;
            let dy = pt[1] - cy;
            let lx = cx + dx * cos - dy * sin - img_x;
            let ly = cy + dx * sin + dy * cos - img_y;
            ((lx * sx) as f32, ((img_h - ly) * sy) as f32)
        };
        let (x0, y0) = to_px(sub.points[0]);
        pb.move_to(x0, y0);
        for &pt in &sub.points[1..] {
            let (px, py) = to_px(pt);
            pb.line_to(px, py);
        }
        pb.close();
    }

    let path = pb
        .finish()
        .ok_or_else(|| "Maske için geçerli kapalı vektör yolu bulunamadı.".to_string())?;
    let mut paint = Paint {
        anti_alias: false,
        ..Default::default()
    };
    paint.set_color(Color::from_rgba8(0, 0, 0, 255));
    pixmap.fill_path(&path, &paint, FillRule::EvenOdd, Transform::identity(), None);

    let raw = pixmap.data();
    let count = (w as usize) * (h as usize);
    for i in 0..count {
        if raw[i * 4 + 3] < 128 {
            cached.intensity_map[i] = 0;
        }
    }

    let mut gray_preview = GrayImage::new(w, h);
    for (i, px) in gray_preview.pixels_mut().enumerate() {
        px[0] = 255 - cached.intensity_map[i];
    }
    let preview_gray = if w > MAX_PREVIEW_WIDTH_PX {
        let ph = ((h as f64) * (MAX_PREVIEW_WIDTH_PX as f64 / w as f64))
            .round()
            .max(1.0) as u32;
        image::imageops::resize(&gray_preview, MAX_PREVIEW_WIDTH_PX, ph, FilterType::Nearest)
    } else {
        gray_preview
    };
    let mut png_bytes = Vec::new();
    DynamicImage::ImageLuma8(preview_gray)
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| format!("Maske önizleme PNG kodlanamadı: {e}"))?;
    let preview_data_url = format!("data:image/png;base64,{}", BASE64_STD.encode(&png_bytes));

    cache.insert(id.clone(), cached);

    Ok(ProcessedImageResult {
        id,
        preview_data_url,
        width_px: w,
        height_px: h,
        target_width_mm: img_w,
        target_height_mm: img_h,
        natural_width: w,
        natural_height: h,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    #[test]
    fn blends_transparent_pixels_onto_white_background() {
        let mut rgba = RgbaImage::new(2, 1);
        // Sol piksel tamamen şeffaf siyah (alpha=0) -> beyaz (lazer kapalı, intensity=0) olmalı
        rgba.put_pixel(0, 0, Rgba([0, 0, 0, 0]));
        // Sağ piksel tamamen opak siyah (alpha=255) -> siyah (lazer tam güç, intensity=255) olmalı
        rgba.put_pixel(1, 0, Rgba([0, 0, 0, 255]));
        let dyn_img = DynamicImage::ImageRgba8(rgba);

        // 2mm'de 25.4 DPI = tam 2x1 piksel
        let (res, cached) = process_dynamic_image(
            "img-1".into(),
            &dyn_img,
            2.0,
            25.4,
            "threshold",
            0,
            0.0,
            false,
            1.0,
            0.0,
        )
        .expect("görsel işlenmeli");

        assert!(res.preview_data_url.starts_with("data:image/png;base64,"));
        assert_eq!(cached.intensity_map.len(), 2);
        assert_eq!(cached.intensity_map[0], 0);
        assert_eq!(cached.intensity_map[1], 255);
    }

    #[test]
    fn threshold_invert_and_floyd_steinberg_outputs_expected_values() {
        let mut rgba = RgbaImage::new(16, 4);
        for y in 0..4 {
            for x in 0..16 {
                let g = ((x * 255) / 15) as u8;
                rgba.put_pixel(x, y, Rgba([g, g, g, 255]));
            }
        }
        let dyn_img = DynamicImage::ImageRgba8(rgba);

        let (_, thr_inv) = process_dynamic_image(
            "t1".into(),
            &dyn_img,
            25.4 * 16.0 / 25.0,
            25.0,
            "threshold",
            0,
            0.0,
            true,
            1.0,
            0.0,
        )
        .expect("threshold invert");
        // Sol (siyah) invert edilince beyaz (intensity=0), sağ (beyaz) invert edilince siyah (intensity=255)
        assert_eq!(thr_inv.intensity_map[0], 0);
        assert_eq!(thr_inv.intensity_map[thr_inv.width_px as usize - 1], 255);

        let (_, fs) = process_dynamic_image(
            "t2".into(),
            &dyn_img,
            25.4 * 16.0 / 25.0,
            25.0,
            "floyd_steinberg",
            0,
            0.0,
            false,
            1.0,
            0.0,
        )
        .expect("floyd_steinberg");
        assert!(fs.intensity_map.iter().all(|&v| v == 0 || v == 255));
        assert!(fs.intensity_map.contains(&0));
        assert!(fs.intensity_map.contains(&255));
    }

    #[test]
    fn caches_and_evicts_processed_image() {
        let cache = ImageCache::default();
        cache.insert(
            "k1".into(),
            CachedRasterImage {
                width_px: 2,
                height_px: 1,
                dpi: 254.0,
                mode: "threshold".into(),
                intensity_map: vec![0, 255],
            },
        );
        assert!(cache.get("k1").is_some());
        cache.remove("k1");
        assert!(cache.get("k1").is_none());
    }

    #[test]
    fn masks_cached_image_to_circular_region() {
        let cache = ImageCache::default();
        cache.insert(
            "m1".into(),
            CachedRasterImage {
                width_px: 20,
                height_px: 20,
                dpi: 25.4,
                mode: "threshold".into(),
                intensity_map: vec![255; 400],
            },
        );
        // Merkezde küçük bir kare maske: [6..14] x [6..14]
        let mask = vec![VectorSubpath {
            points: vec![[6.0, 6.0], [14.0, 6.0], [14.0, 14.0], [6.0, 14.0]],
            closed: true,
            ..Default::default()
        }];
        let _ = apply_mask_to_cached_image(&cache, "m1".into(), 0.0, 0.0, 20.0, 20.0, 0.0, &mask)
            .expect("maske");
        let after = cache.get("m1").expect("cache");
        assert_eq!(after.intensity_map[0], 0, "köşe maske dışında olmalı");
        assert_eq!(after.intensity_map[10 * 20 + 10], 255, "merkez maske içinde olmalı");
    }

    #[test]
    fn supports_jarvis_stucki_atkinson_ordered_halftone_gamma_and_sharpen() {
        let mut rgba = RgbaImage::new(16, 16);
        for y in 0..16 {
            for x in 0..16 {
                let g = ((x * 16 + y * 2) % 256) as u8;
                rgba.put_pixel(x, y, Rgba([g, g, g, 255]));
            }
        }
        let dyn_img = DynamicImage::ImageRgba8(rgba);
        for mode in ["jarvis", "stucki", "atkinson", "ordered", "halftone", "pass_through"] {
            let (_, cached) = process_dynamic_image(
                format!("m-{mode}"),
                &dyn_img,
                16.0,
                25.4,
                mode,
                0,
                0.0,
                false,
                1.4,
                40.0,
            )
            .expect(mode);
            assert_eq!(cached.mode, mode);
            assert!(cached.intensity_map.iter().all(|&v| v == 0 || v == 255));
            assert!(cached.intensity_map.contains(&255));
            assert!(cached.intensity_map.contains(&0));
        }
    }

    #[test]
    fn crop_and_auto_trim_support_alpha_and_opaque_backgrounds() {
        let mut alpha_img = RgbaImage::from_pixel(100, 100, Rgba([0, 0, 0, 0]));
        for y in 20..60 {
            for x in 30..80 {
                alpha_img.put_pixel(x, y, Rgba([220, 40, 40, 255]));
            }
        }
        let trim_alpha = compute_auto_trim_crop_rgba(&alpha_img, 235, 0).expect("alpha trim");
        assert!((trim_alpha.x - 0.30).abs() < 0.02);
        assert!((trim_alpha.y - 0.20).abs() < 0.02);
        assert!((trim_alpha.width - 0.50).abs() < 0.02);
        assert!((trim_alpha.height - 0.40).abs() < 0.02);

        let cropped = apply_crop_rgba(&alpha_img, Some(trim_alpha));
        assert_eq!(cropped.width(), 50);
        assert_eq!(cropped.height(), 40);
        assert_eq!(cropped.get_pixel(0, 0)[3], 255);

        let mut white_img = RgbaImage::from_pixel(100, 80, Rgba([255, 255, 255, 255]));
        for y in 16..64 {
            for x in 20..70 {
                white_img.put_pixel(x, y, Rgba([10, 80, 180, 255]));
            }
        }
        let trim_white = compute_auto_trim_crop_rgba(&white_img, 235, 2).expect("white trim");
        assert!((trim_white.x - 0.18).abs() < 0.02);
        assert!((trim_white.y - 0.175).abs() < 0.02);
        assert!((trim_white.width - 0.54).abs() < 0.02);
        assert!((trim_white.height - 0.65).abs() < 0.02);
    }

    #[test]
    fn erase_color_contiguous_vs_global_and_feather() {
        // 11x11 beyaz zemin, ortada 5x5 siyah halka, içinde 3x3 beyaz boşluk
        let mut img = RgbaImage::from_pixel(11, 11, Rgba([255, 255, 255, 255]));
        for y in 3..=7 {
            for x in 3..=7 {
                if x == 3 || x == 7 || y == 3 || y == 7 {
                    img.put_pixel(x, y, Rgba([0, 0, 0, 255]));
                }
            }
        }
        // Dış kenara bitişik açık gri halo pikseli (de-fringe testi: ~%5.9 uzaklık, %5..%7.25 bandında)
        img.put_pixel(2, 5, Rgba([240, 240, 240, 255]));

        let mut contig_img = img.clone();
        let erased_contig = apply_erase_color_ops_rgba(
            &mut contig_img,
            &[EraseColorOp {
                x_norm: 0.0,
                y_norm: 0.0,
                tolerance_pct: 5.0,
                contiguous: true,
                feather_px: 1,
            }],
        );
        assert!(erased_contig > 0);
        // Dış beyaz silinmeli, halka içindeki beyaz (5,5) korunmalı
        assert_eq!(contig_img.get_pixel(0, 0)[3], 0);
        assert_eq!(contig_img.get_pixel(5, 5)[3], 255);
        // Halo pikseli (2,5) tam şeffaf veya tam opak yerine yumuşatılmış olmalı
        assert!(contig_img.get_pixel(2, 5)[3] < 255);

        let mut global_img = img;
        let erased_global = apply_erase_color_ops_rgba(
            &mut global_img,
            &[EraseColorOp {
                x_norm: 0.0,
                y_norm: 0.0,
                tolerance_pct: 5.0,
                contiguous: false,
                feather_px: 0,
            }],
        );
        assert!(erased_global > erased_contig);
        // Global modda halka içindeki beyaz da silinmeli, siyah halka korunmalı
        assert_eq!(global_img.get_pixel(5, 5)[3], 0);
        assert_eq!(global_img.get_pixel(3, 3)[3], 255);
    }
}
