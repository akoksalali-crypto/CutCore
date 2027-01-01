use std::collections::HashMap;
use std::io::Write;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use tiny_skia::{
    Color, FillRule, FilterQuality, GradientStop, IntSize, LinearGradient, Paint, PathBuilder,
    Pattern, Pixmap, Point, RadialGradient, Rect, SpreadMode, Stroke, Transform,
};

use super::gcode_engine::{
    shape_layer_id, shape_to_polylines_with_flags, CanvasShape, ImageCropRect, LayerConfig,
    ShapeFillStyle, VectorSubpath,
};
use super::vector_ops::offset_vector_paths;
use crate::image_proc::sticker::load_rgba_image;

const REGISTRATION_SQUARE_MM: f64 = 5.0;
const ART_GAP_MM: f64 = 2.0;
const MAX_PNG_PIXELS: u64 = 40_000_000;
const MAX_PREVIEW_IMG_DIM: u32 = 960;

fn shape_id(shape: &CanvasShape) -> &str {
    match shape {
        CanvasShape::Rect { id, .. }
        | CanvasShape::Circle { id, .. }
        | CanvasShape::Line { id, .. }
        | CanvasShape::Vector { id, .. }
        | CanvasShape::Image { id, .. } => id,
    }
}

fn shape_group_id(shape: &CanvasShape) -> Option<String> {
    match shape {
        CanvasShape::Rect { group_id, .. }
        | CanvasShape::Circle { group_id, .. }
        | CanvasShape::Line { group_id, .. }
        | CanvasShape::Vector { group_id, .. }
        | CanvasShape::Image { group_id, .. } => group_id.clone(),
    }
}

fn default_page_w() -> f64 {
    210.0
}
fn default_page_h() -> f64 {
    297.0
}
fn default_inset() -> f64 {
    12.0
}
fn default_mark_len() -> f64 {
    15.0
}
fn default_mark_thick() -> f64 {
    0.6
}
fn default_bleed() -> f64 {
    0.5
}
fn default_mark_style() -> String {
    "silhouette_3".to_string()
}
fn default_placement() -> String {
    "center".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintSheetRequest {
    #[serde(default = "default_page_w")]
    pub page_width_mm: f64,
    #[serde(default = "default_page_h")]
    pub page_height_mm: f64,
    #[serde(default = "default_inset")]
    pub mark_inset_mm: f64,
    #[serde(default)]
    pub mark_bottom_inset_mm: Option<f64>,
    #[serde(default = "default_mark_len")]
    pub mark_length_mm: f64,
    #[serde(default = "default_mark_thick")]
    pub mark_thickness_mm: f64,
    #[serde(default)]
    pub compact_marks: bool,
    #[serde(default = "default_mark_style")]
    pub mark_style: String,
    #[serde(default = "default_bleed")]
    pub bleed_mm: f64,
    #[serde(default = "default_placement")]
    pub placement_mode: String,
    #[serde(default)]
    pub offset_x_mm: f64,
    #[serde(default)]
    pub offset_y_mm: f64,
    #[serde(default)]
    pub shape_offsets: HashMap<String, [f64; 2]>,
    #[serde(default)]
    pub sheet_origin_x_mm: Option<f64>,
    #[serde(default)]
    pub sheet_origin_top_y_mm: Option<f64>,
    #[serde(default)]
    pub hide_cut_lines_on_print: bool,
    #[serde(default)]
    pub pixel_bleed_enabled: bool,
    pub shapes: Vec<CanvasShape>,
    pub layers: Vec<LayerConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedPrintShape {
    pub shape_id: String,
    pub layer_id: String,
    pub group_id: Option<String>,
    pub color: String,
    pub bounds_mm: [f64; 4],
    pub paths: Vec<VectorSubpath>,
    pub bleed_paths: Vec<VectorSubpath>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedPrintImage {
    pub shape_id: String,
    pub layer_id: String,
    pub group_id: Option<String>,
    pub bounds_mm: [f64; 4],
    pub rotation_deg: f64,
    pub data_url: String,
    pub bleed_mm: f64,
    #[serde(default)]
    pub crop: Option<ImageCropRect>,
    #[serde(skip)]
    file_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintSheetOutput {
    pub svg_content: String,
    pub page_width_mm: f64,
    pub page_height_mm: f64,
    pub art_bounds_mm: [f64; 4],
    pub safe_area_mm: [f64; 4],
    pub fit_scale: f64,
    pub regmark_box_mm: [f64; 4],
    pub marks: Vec<[f64; 4]>,
    pub forbidden_zones_mm: Vec<[f64; 4]>,
    pub zone_warnings: Vec<String>,
    pub placed_shapes: Vec<PlacedPrintShape>,
    pub placed_images: Vec<PlacedPrintImage>,
    pub mark_count: usize,
    pub bleed_path_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterCalibrationSheet {
    pub svg_content: String,
    pub page_width_mm: f64,
    pub page_height_mm: f64,
    pub regmark_box_mm: [f64; 4],
    pub marks: Vec<[f64; 4]>,
    pub cut_shapes: Vec<CanvasShape>,
}

struct ArtShapeItem {
    id: String,
    color: String,
    subpaths: Vec<(Vec<[f64; 2]>, bool)>,
    bounds_mm: [f64; 4],
    fill_style: Option<ShapeFillStyle>,
}

struct PreparedSheet {
    page_w: f64,
    page_h: f64,
    art_bounds: [f64; 4],
    safe_area_mm: [f64; 4],
    fit_scale: f64,
    bleed_items: Vec<(String, Vec<[f64; 2]>)>,
    art_items: Vec<ArtShapeItem>,
    marks: Vec<[f64; 4]>,
    forbidden_zones_mm: Vec<[f64; 4]>,
    zone_warnings: Vec<String>,
    regmark_box_mm: [f64; 4],
    placed_shapes: Vec<PlacedPrintShape>,
    placed_images: Vec<PlacedPrintImage>,
}

fn shape_fill_style(shape: &CanvasShape) -> Option<ShapeFillStyle> {
    match shape {
        CanvasShape::Rect { fill_style, .. }
        | CanvasShape::Circle { fill_style, .. }
        | CanvasShape::Vector { fill_style, .. } => fill_style.clone(),
        _ => None,
    }
}

fn has_active_fill(fill: &Option<ShapeFillStyle>) -> bool {
    matches!(fill, Some(fs) if !fs.kind.is_empty() && fs.kind != "none")
}

fn resolve_fill_opacity(fill: &ShapeFillStyle) -> f32 {
    let tr = if fill.transparency_pct.is_finite() {
        fill.transparency_pct
    } else {
        0.0
    };
    (1.0 - tr / 100.0).clamp(0.0, 1.0) as f32
}

fn parse_hex_color_with_alpha(hex: &str, opacity: f32) -> Color {
    let base = parse_hex_color(hex);
    let a = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
    Color::from_rgba8(
        (base.red() * 255.0).round() as u8,
        (base.green() * 255.0).round() as u8,
        (base.blue() * 255.0).round() as u8,
        a,
    )
}

fn normalize_print_stroke_color(hex: &str) -> String {
    let c = parse_hex_color(hex);
    let lum = 0.2126 * c.red() + 0.7152 * c.green() + 0.0722 * c.blue();
    if lum > 0.78 {
        "#111827".to_string()
    } else {
        hex.to_string()
    }
}

fn rgba_to_premul_pixmap(img: &RgbaImage, mirror_x: bool, mirror_y: bool) -> Option<Pixmap> {
    let sw = img.width();
    let sh = img.height();
    if sw == 0 || sh == 0 {
        return None;
    }
    let tw = if mirror_x { sw * 2 } else { sw };
    let th = if mirror_y { sh * 2 } else { sh };
    let size = IntSize::from_wh(tw, th)?;
    let mut buf = vec![0u8; (tw * th * 4) as usize];
    for y in 0..th {
        let sy = if y < sh { y } else { sh - 1 - (y - sh) };
        for x in 0..tw {
            let sx = if x < sw { x } else { sw - 1 - (x - sw) };
            let p = img.get_pixel(sx, sy);
            let a = p[3] as f32 / 255.0;
            let idx = ((y * tw + x) * 4) as usize;
            buf[idx] = (p[0] as f32 * a).round() as u8;
            buf[idx + 1] = (p[1] as f32 * a).round() as u8;
            buf[idx + 2] = (p[2] as f32 * a).round() as u8;
            buf[idx + 3] = p[3];
        }
    }
    Pixmap::from_vec(buf, size)
}

fn decode_pattern_pixmap(data_url: &str, mirror_x: bool, mirror_y: bool) -> Option<Pixmap> {
    let b64 = data_url.split_once(',').map(|(_, d)| d).unwrap_or(data_url);
    let bytes = BASE64_STD.decode(b64.trim()).ok()?;
    let img = image::load_from_memory(&bytes).ok()?.to_rgba8();
    rgba_to_premul_pixmap(&img, mirror_x, mirror_y)
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn parse_hex_color(hex: &str) -> Color {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return Color::from_rgba8(r, g, b, 255);
        }
    }
    Color::from_rgba8(17, 24, 39, 255)
}

fn rect_overlaps(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] < b[0] + b[2] - 0.05
        && a[0] + a[2] > b[0] + 0.05
        && a[1] < b[1] + b[3] - 0.05
        && a[1] + a[3] > b[1] + 0.05
}

/// Şeffaf PNG'lerde kenar piksellerini dairesel (Öklid uzaklığı + 8SSEDT) olarak
/// en yakın opak piksel rengiyle `radius_px` kadar dışa genişletir (Print Bleed).
/// Kare 3×3 artefaktlarını ve yakın harfler arası bloklaşmayı önler; kenar
/// anti-aliasing piksellerini Porter-Duff source-over ile korur.
fn apply_pixel_bleed(src: &RgbaImage, radius_px: u32) -> RgbaImage {
    let r = radius_px.min(24) as i32;
    if r <= 0 {
        return src.clone();
    }
    let w = src.width() as usize;
    let h = src.height() as usize;
    if w == 0 || h == 0 {
        return src.clone();
    }
    let has_alpha = src.pixels().any(|p| p[3] < 200);
    if !has_alpha {
        return src.clone();
    }

    let inf = (w.max(h) as i32) + r + 8;
    let total = w * h;
    let mut grid: Vec<(i32, i32)> = Vec::with_capacity(total);
    for p in src.pixels() {
        if p[3] >= 200 {
            grid.push((0, 0));
        } else {
            grid.push((inf, inf));
        }
    }

    let dist_sq = |dx: i32, dy: i32| -> i64 { (dx as i64) * (dx as i64) + (dy as i64) * (dy as i64) };
    let compare = |cur: &mut (i32, i32), grid: &[(i32, i32)], nx: i32, ny: i32, ox: i32, oy: i32| {
        if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
            return;
        }
        let np = grid[(ny as usize) * w + (nx as usize)];
        let cand = (np.0 + ox, np.1 + oy);
        if dist_sq(cand.0, cand.1) < dist_sq(cur.0, cur.1) {
            *cur = cand;
        }
    };

    // 8SSEDT ileri geçiş
    for y in 0..h {
        let yi = y as i32;
        for x in 0..w {
            let xi = x as i32;
            let idx = y * w + x;
            let mut cur = grid[idx];
            if cur == (0, 0) {
                continue;
            }
            compare(&mut cur, &grid, xi - 1, yi, -1, 0);
            compare(&mut cur, &grid, xi - 1, yi - 1, -1, -1);
            compare(&mut cur, &grid, xi, yi - 1, 0, -1);
            compare(&mut cur, &grid, xi + 1, yi - 1, 1, -1);
            grid[idx] = cur;
        }
    }

    // 8SSEDT geri geçiş
    for y in (0..h).rev() {
        let yi = y as i32;
        for x in (0..w).rev() {
            let xi = x as i32;
            let idx = y * w + x;
            let mut cur = grid[idx];
            if cur == (0, 0) {
                continue;
            }
            compare(&mut cur, &grid, xi + 1, yi, 1, 0);
            compare(&mut cur, &grid, xi + 1, yi + 1, 1, 1);
            compare(&mut cur, &grid, xi, yi + 1, 0, 1);
            compare(&mut cur, &grid, xi - 1, yi + 1, -1, 1);
            grid[idx] = cur;
        }
    }

    let r_f = r as f64;
    let mut out = src.clone();
    for y in 0..h {
        for x in 0..w {
            let p = *src.get_pixel(x as u32, y as u32);
            if p[3] >= 200 {
                continue;
            }
            let (dx, dy) = grid[y * w + x];
            if dx.abs() >= inf / 2 || dy.abs() >= inf / 2 {
                continue;
            }
            let dist = (dist_sq(dx, dy) as f64).sqrt();
            if dist <= r_f + 0.5 {
                let nx = (x as i32 + dx).clamp(0, w as i32 - 1) as u32;
                let ny = (y as i32 + dy).clamp(0, h as i32 - 1) as u32;
                let np = *src.get_pixel(nx, ny);
                let bleed_a = if dist <= r_f - 0.5 {
                    1.0
                } else {
                    (r_f + 0.5 - dist).clamp(0.0, 1.0)
                };
                let sa = p[3] as f64 / 255.0;
                let out_a = sa + bleed_a * (1.0 - sa);
                if out_a > 1e-6 {
                    let blend = |sc: u8, bc: u8| -> u8 {
                        let v = (sc as f64 * sa + bc as f64 * bleed_a * (1.0 - sa)) / out_a;
                        v.round().clamp(0.0, 255.0) as u8
                    };
                    out.put_pixel(
                        x as u32,
                        y as u32,
                        Rgba([
                            blend(p[0], np[0]),
                            blend(p[1], np[1]),
                            blend(p[2], np[2]),
                            (out_a * 255.0).round().clamp(0.0, 255.0) as u8,
                        ]),
                    );
                }
            }
        }
    }
    out
}

fn prepare_image_data_url(
    file_path: &str,
    crop: Option<ImageCropRect>,
    bleed_mm: f64,
    width_mm: f64,
    pixel_bleed: bool,
    cache: &mut HashMap<String, String>,
) -> String {
    let crop_key = ImageCropRect::cache_key(crop);
    let key = format!("{file_path}|{crop_key}|{pixel_bleed}|{:.1}", bleed_mm);
    if let Some(url) = cache.get(&key) {
        return url.clone();
    }
    let Ok(raw_full) = load_rgba_image(file_path) else {
        return String::new();
    };
    let raw = crate::image_proc::apply_crop_rgba(&raw_full, crop);
    let longest = raw.width().max(raw.height());
    let mut work = if longest > MAX_PREVIEW_IMG_DIM {
        let s = MAX_PREVIEW_IMG_DIM as f64 / longest as f64;
        let nw = (raw.width() as f64 * s).round().max(16.0) as u32;
        let nh = (raw.height() as f64 * s).round().max(16.0) as u32;
        DynamicImage::ImageRgba8(raw)
            .resize_exact(nw, nh, FilterType::Triangle)
            .to_rgba8()
    } else {
        raw
    };
    if pixel_bleed && bleed_mm > 0.05 && width_mm > 0.5 {
        let px_per_mm = work.width() as f64 / width_mm;
        let rad = (bleed_mm * px_per_mm).round().clamp(1.0, 14.0) as u32;
        work = apply_pixel_bleed(&work, rad);
    }
    let mut buf = std::io::Cursor::new(Vec::new());
    if DynamicImage::ImageRgba8(work)
        .write_to(&mut buf, ImageFormat::Png)
        .is_err()
    {
        return String::new();
    }
    let url = format!("data:image/png;base64,{}", BASE64_STD.encode(buf.into_inner()));
    cache.insert(key, url.clone());
    url
}

fn rotated_rect_corners(x: f64, y: f64, w: f64, h: f64, rot_deg: f64) -> [[f64; 2]; 4] {
    let cx = x + w * 0.5;
    let cy = y + h * 0.5;
    let rad = rot_deg.to_radians();
    let (s, c) = rad.sin_cos();
    let local = [
        [-w * 0.5, -h * 0.5],
        [w * 0.5, -h * 0.5],
        [w * 0.5, h * 0.5],
        [-w * 0.5, h * 0.5],
    ];
    local.map(|[lx, ly]| [cx + lx * c - ly * s, cy + lx * s + ly * c])
}

fn prepare_sheet(req: &PrintSheetRequest, build_data_urls: bool) -> Result<PreparedSheet, String> {
    let page_w = req.page_width_mm;
    let page_h = req.page_height_mm;
    if !page_w.is_finite()
        || !page_h.is_finite()
        || !(50.0..=1500.0).contains(&page_w)
        || !(50.0..=1500.0).contains(&page_h)
    {
        return Err("Sayfa boyutları 50–1500 mm arasında olmalıdır.".to_string());
    }
    let min_side = page_w.min(page_h);
    let inset = req.mark_inset_mm.clamp(2.0, min_side / 3.0);
    let bottom_inset = req
        .mark_bottom_inset_mm
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(2.0, 120.0))
        .unwrap_or(inset);
    let thick = req.mark_thickness_mm.clamp(0.2, 5.0);
    let max_arm = (min_side - 2.0 * inset) * 0.45;
    let arm = req.mark_length_mm.clamp(3.0, max_arm.max(3.0));
    let bleed = req.bleed_mm.clamp(0.0, 10.0);

    struct RawShapeGroup {
        id: String,
        layer_id: String,
        group_id: Option<String>,
        color: String,
        fill_style: Option<ShapeFillStyle>,
        polys: Vec<(Vec<[f64; 2]>, bool)>,
    }
    struct RawImageItem {
        id: String,
        layer_id: String,
        group_id: Option<String>,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation: f64,
        file_path: String,
        crop: Option<ImageCropRect>,
    }

    let mut raw_groups: Vec<RawShapeGroup> = Vec::new();
    let mut raw_images: Vec<RawImageItem> = Vec::new();
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for shape in &req.shapes {
        let lid = shape_layer_id(shape);
        let layer = req.layers.iter().find(|l| l.id == lid);
        if let Some(l) = layer {
            if !l.visible || l.is_tool_layer {
                continue;
            }
        }
        if let CanvasShape::Image {
            id,
            layer_id,
            group_id,
            x,
            y,
            width,
            height,
            rotation,
            file_path,
            crop,
            ..
        } = shape
        {
            for [cx, cy] in rotated_rect_corners(*x, *y, *width, *height, *rotation) {
                if cx.is_finite() && cy.is_finite() {
                    min_x = min_x.min(cx);
                    min_y = min_y.min(cy);
                    max_x = max_x.max(cx);
                    max_y = max_y.max(cy);
                }
            }
            raw_images.push(RawImageItem {
                id: id.clone(),
                layer_id: layer_id.clone(),
                group_id: group_id.clone(),
                x: *x,
                y: *y,
                width: *width,
                height: *height,
                rotation: *rotation,
                file_path: file_path.clone(),
                crop: *crop,
            });
            continue;
        }
        let color = normalize_print_stroke_color(
            layer
                .map(|l| l.color.as_str())
                .unwrap_or("#111827"),
        );
        let mut polys = Vec::new();
        for (pts, closed, _) in shape_to_polylines_with_flags(shape) {
            if pts.len() < 2 {
                continue;
            }
            for &[x, y] in &pts {
                if x.is_finite() && y.is_finite() {
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                }
            }
            polys.push((pts, closed));
        }
        if !polys.is_empty() {
            raw_groups.push(RawShapeGroup {
                id: shape_id(shape).to_string(),
                layer_id: lid.to_string(),
                group_id: shape_group_id(shape),
                color,
                fill_style: shape_fill_style(shape),
                polys,
            });
        }
    }

    if !min_x.is_finite() || (raw_groups.is_empty() && raw_images.is_empty()) {
        return Err("Baskı sayfası için tuvalde en az bir görünür şekil veya görsel olmalıdır.".to_string());
    }

    let art_w = (max_x - min_x).max(0.1);
    let art_h = (max_y - min_y).max(0.1);
    let sq = REGISTRATION_SQUARE_MM.min(arm);
    let pad = sq.max(thick) + ART_GAP_MM + bleed;
    let avail_x0 = inset + pad;
    let avail_y0 = inset + pad;
    let avail_x1 = (page_w - inset - thick - ART_GAP_MM - bleed).max(avail_x0 + 1.0);
    let avail_y1 = (page_h - bottom_inset - thick - ART_GAP_MM - bleed).max(avail_y0 + 1.0);
    let avail_w = avail_x1 - avail_x0;
    let avail_h = avail_y1 - avail_y0;

    let preserve_canvas = req.placement_mode == "preserve";
    let fit_scale = if preserve_canvas {
        1.0
    } else {
        (avail_w / art_w).min(avail_h / art_h).min(1.0)
    };
    let drawn_w = art_w * fit_scale;
    let drawn_h = art_h * fit_scale;

    let (ref_min_x, ref_max_y, off_x, off_y, clamp_x0, clamp_y0, clamp_x1, clamp_y1) =
        if preserve_canvas {
            let rx = req.sheet_origin_x_mm.filter(|v| v.is_finite()).unwrap_or(0.0);
            let ry = req.sheet_origin_top_y_mm.filter(|v| v.is_finite()).unwrap_or(page_h);
            let ox = if req.offset_x_mm.is_finite() { req.offset_x_mm } else { 0.0 };
            let oy = if req.offset_y_mm.is_finite() { req.offset_y_mm } else { 0.0 };
            (rx, ry, ox, oy, 0.0, 0.0, page_w, page_h)
        } else {
            let (base_x, base_y) = if req.placement_mode == "top_left" {
                (avail_x0, avail_y0)
            } else {
                (
                    avail_x0 + (avail_w - drawn_w) * 0.5,
                    avail_y0 + (avail_h - drawn_h) * 0.5,
                )
            };
            let max_global_x = (avail_x1 - drawn_w).max(avail_x0);
            let max_global_y = (avail_y1 - drawn_h).max(avail_y0);
            let ox = (base_x + if req.offset_x_mm.is_finite() { req.offset_x_mm } else { 0.0 })
                .clamp(avail_x0, max_global_x);
            let oy = (base_y + if req.offset_y_mm.is_finite() { req.offset_y_mm } else { 0.0 })
                .clamp(avail_y0, max_global_y);
            (min_x, max_y, ox, oy, avail_x0, avail_y0, avail_x1, avail_y1)
        };

    let mut final_x0 = f64::INFINITY;
    let mut final_y0 = f64::INFINITY;
    let mut final_x1 = f64::NEG_INFINITY;
    let mut final_y1 = f64::NEG_INFINITY;

    let mut placed_images: Vec<PlacedPrintImage> = Vec::with_capacity(raw_images.len());
    let mut url_cache: HashMap<String, String> = HashMap::new();
    for im in raw_images {
        let mut bx = off_x + (im.x - ref_min_x) * fit_scale;
        let mut by = off_y + (ref_max_y - (im.y + im.height)) * fit_scale;
        let bw = (im.width * fit_scale).max(0.5);
        let bh = (im.height * fit_scale).max(0.5);
        if let Some(&[raw_dx, raw_dy]) = req.shape_offsets.get(&im.id) {
            let dx = if raw_dx.is_finite() { raw_dx } else { 0.0 };
            let dy = if raw_dy.is_finite() { raw_dy } else { 0.0 };
            bx = (bx + dx).clamp(clamp_x0, (clamp_x1 - bw).max(clamp_x0));
            by = (by + dy).clamp(clamp_y0, (clamp_y1 - bh).max(clamp_y0));
        }
        final_x0 = final_x0.min(bx);
        final_y0 = final_y0.min(by);
        final_x1 = final_x1.max(bx + bw);
        final_y1 = final_y1.max(by + bh);
        let data_url = if build_data_urls {
            prepare_image_data_url(
                &im.file_path,
                im.crop,
                bleed,
                bw,
                req.pixel_bleed_enabled,
                &mut url_cache,
            )
        } else {
            String::new()
        };
        placed_images.push(PlacedPrintImage {
            shape_id: im.id,
            layer_id: im.layer_id,
            group_id: im.group_id,
            bounds_mm: [bx, by, bw, bh],
            rotation_deg: im.rotation,
            data_url,
            bleed_mm: if req.pixel_bleed_enabled { bleed } else { 0.0 },
            crop: im.crop,
            file_path: im.file_path,
        });
    }

    let mut art_items: Vec<ArtShapeItem> = Vec::new();
    let mut bleed_items: Vec<(String, Vec<[f64; 2]>)> = Vec::new();
    let mut placed_shapes: Vec<PlacedPrintShape> = Vec::with_capacity(raw_groups.len());

    for group in raw_groups {
        let mut s_min_x = f64::INFINITY;
        let mut s_min_y = f64::INFINITY;
        let mut s_max_x = f64::NEG_INFINITY;
        let mut s_max_y = f64::NEG_INFINITY;

        let mut page_polys: Vec<(Vec<[f64; 2]>, bool)> = group
            .polys
            .into_iter()
            .map(|(pts, closed)| {
                let mapped: Vec<[f64; 2]> = pts
                    .into_iter()
                    .map(|[x, y]| {
                        let px = off_x + (x - ref_min_x) * fit_scale;
                        let py = off_y + (ref_max_y - y) * fit_scale;
                        s_min_x = s_min_x.min(px);
                        s_min_y = s_min_y.min(py);
                        s_max_x = s_max_x.max(px);
                        s_max_y = s_max_y.max(py);
                        [px, py]
                    })
                    .collect();
                (mapped, closed)
            })
            .collect();

        if let Some(&[raw_dx, raw_dy]) = req.shape_offsets.get(&group.id) {
            let dx = if raw_dx.is_finite() { raw_dx } else { 0.0 };
            let dy = if raw_dy.is_finite() { raw_dy } else { 0.0 };
            let clamped_dx = dx.clamp(clamp_x0 - s_min_x, clamp_x1 - s_max_x);
            let clamped_dy = dy.clamp(clamp_y0 - s_min_y, clamp_y1 - s_max_y);
            if clamped_dx.abs() > 1e-6 || clamped_dy.abs() > 1e-6 {
                for (pts, _) in &mut page_polys {
                    for pt in pts.iter_mut() {
                        pt[0] += clamped_dx;
                        pt[1] += clamped_dy;
                    }
                }
                s_min_x += clamped_dx;
                s_max_x += clamped_dx;
                s_min_y += clamped_dy;
                s_max_y += clamped_dy;
            }
        }

        final_x0 = final_x0.min(s_min_x);
        final_y0 = final_y0.min(s_min_y);
        final_x1 = final_x1.max(s_max_x);
        final_y1 = final_y1.max(s_max_y);

        let emit_vec_bleed = bleed > 0.05 && req.pixel_bleed_enabled && has_active_fill(&group.fill_style);
        let bleed_color = group
            .fill_style
            .as_ref()
            .and_then(|fs| fs.color_hex.clone())
            .unwrap_or_else(|| group.color.clone());
        let mut shape_paths = Vec::with_capacity(page_polys.len());
        let mut shape_bleeds = Vec::new();
        let mut item_subpaths = Vec::with_capacity(page_polys.len());
        for (pts, closed) in page_polys {
            if emit_vec_bleed && closed && pts.len() >= 3 {
                let sp = VectorSubpath {
                    points: pts.clone(),
                    closed: true,
                    custom_start: false,
                };
                if let Ok(expanded) = offset_vector_paths(&[sp], bleed, "round", true, false) {
                    for ep in expanded {
                        if ep.points.len() >= 3 {
                            bleed_items.push((bleed_color.clone(), ep.points.clone()));
                            shape_bleeds.push(ep);
                        }
                    }
                }
            }
            item_subpaths.push((pts.clone(), closed));
            shape_paths.push(VectorSubpath {
                points: pts,
                closed,
                custom_start: false,
            });
        }

        let bounds_mm = [
            s_min_x,
            s_min_y,
            (s_max_x - s_min_x).max(0.1),
            (s_max_y - s_min_y).max(0.1),
        ];

        art_items.push(ArtShapeItem {
            id: group.id.clone(),
            color: group.color.clone(),
            subpaths: item_subpaths,
            bounds_mm,
            fill_style: group.fill_style,
        });

        placed_shapes.push(PlacedPrintShape {
            shape_id: group.id,
            layer_id: group.layer_id,
            group_id: group.group_id,
            color: group.color,
            bounds_mm,
            paths: shape_paths,
            bleed_paths: shape_bleeds,
        });
    }

    let box_x0 = inset;
    let box_y0 = inset;
    let mut box_x1 = page_w - inset;
    let mut box_y1 = page_h - bottom_inset;

    if req.compact_marks {
        // L-mark arms extend inward by `arm` (e.g. 15 mm) from `box_x1` and `box_y1`,
        // so compact bounds must clear `arm + ART_GAP_MM + bleed` beyond artwork edges.
        let clear = arm + ART_GAP_MM + bleed;
        let min_span = (arm * 3.0).max(40.0);
        box_x1 = (final_x1 + clear).max(box_x0 + min_span).min(box_x1);
        box_y1 = (final_y1 + clear).max(box_y0 + min_span).min(box_y1);
    }

    let is_quad = req.mark_style == "four_corner";
    let marks = if is_quad {
        vec![
            [box_x0, box_y0, sq, sq],
            [box_x1 - arm, box_y0, arm, thick],
            [box_x1 - thick, box_y0, thick, arm],
            [box_x0, box_y1 - thick, arm, thick],
            [box_x0, box_y1 - arm, thick, arm],
            [box_x1 - arm, box_y1 - thick, arm, thick],
            [box_x1 - thick, box_y1 - arm, thick, arm],
        ]
    } else {
        vec![
            [box_x0, box_y0, sq, sq],
            [box_x1 - arm, box_y0, arm, thick],
            [box_x1 - thick, box_y0, thick, arm],
            [box_x0, box_y1 - thick, arm, thick],
            [box_x0, box_y1 - arm, thick, arm],
        ]
    };

    // Optik sensörün tarama yaptığı yasak bölgeler (Crosshatch)
    let kz = arm + 2.0;
    let mut forbidden_zones_mm = vec![
        [box_x0, box_y0, kz, kz],
        [box_x1 - kz, box_y0, kz, kz],
        [box_x0, box_y1 - kz, kz, kz],
    ];
    if is_quad {
        forbidden_zones_mm.push([box_x1 - kz, box_y1 - kz, kz, kz]);
    }

    let mut zone_warnings = Vec::new();
    for im in &placed_images {
        if forbidden_zones_mm.iter().any(|&z| rect_overlaps(im.bounds_mm, z)) {
            zone_warnings.push(
                "Bir görsel taralı kayıt işareti yasak bölgesine taşıyor; sensör hatasını önlemek için içeri kaydırın.".to_string(),
            );
            break;
        }
    }

    Ok(PreparedSheet {
        page_w,
        page_h,
        art_bounds: [final_x0, final_y0, final_x1, final_y1],
        safe_area_mm: [avail_x0, avail_y0, avail_w, avail_h],
        fit_scale,
        bleed_items,
        art_items,
        marks,
        forbidden_zones_mm,
        zone_warnings,
        regmark_box_mm: [box_x0, box_y0, box_x1 - box_x0, box_y1 - box_y0],
        placed_shapes,
        placed_images,
    })
}

pub fn generate_print_cut_sheet(req: &PrintSheetRequest) -> Result<PrintSheetOutput, String> {
    let sheet = prepare_sheet(req, true)?;
    let mut svg = String::with_capacity(4096);
    svg.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    svg.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{:.2}mm\" height=\"{:.2}mm\" viewBox=\"0 0 {:.2} {:.2}\">\n",
        sheet.page_w, sheet.page_h, sheet.page_w, sheet.page_h
    ));
    svg.push_str(&format!(
        "  <rect x=\"0\" y=\"0\" width=\"{:.2}\" height=\"{:.2}\" fill=\"#FFFFFF\"/>\n",
        sheet.page_w, sheet.page_h
    ));

    if !sheet.placed_images.is_empty() {
        svg.push_str("  <g id=\"print-images\">\n");
        for im in &sheet.placed_images {
            if im.data_url.is_empty() {
                continue;
            }
            let [bx, by, bw, bh] = im.bounds_mm;
            let tf = if im.rotation_deg.abs() > 1e-4 {
                let cx = bx + bw * 0.5;
                let cy = by + bh * 0.5;
                format!(" transform=\"rotate({:.3} {:.3} {:.3})\"", -im.rotation_deg, cx, cy)
            } else {
                String::new()
            };
            svg.push_str(&format!(
                "    <image href=\"{}\" x=\"{bx:.3}\" y=\"{by:.3}\" width=\"{bw:.3}\" height=\"{bh:.3}\" preserveAspectRatio=\"none\"{tf}/>\n",
                im.data_url
            ));
        }
        svg.push_str("  </g>\n");
    }

    if !sheet.bleed_items.is_empty() {
        svg.push_str("  <g id=\"bleed\" opacity=\"0.85\">\n");
        for (color, pts) in &sheet.bleed_items {
            svg.push_str(&format!("    <path fill=\"{}\" stroke=\"none\" d=\"", escape_xml(color)));
            for (i, &[x, y]) in pts.iter().enumerate() {
                let cmd = if i == 0 { 'M' } else { 'L' };
                svg.push_str(&format!("{cmd}{x:.3},{y:.3} "));
            }
            svg.push_str("Z\"/>\n");
        }
        svg.push_str("  </g>\n");
    }

    let any_visual_fill = sheet.art_items.iter().any(|it| has_active_fill(&it.fill_style));
    if any_visual_fill {
        svg.push_str("  <defs>\n");
        for item in &sheet.art_items {
            if let Some(fs) = &item.fill_style {
                let sid = escape_xml(&item.id);
                let op = resolve_fill_opacity(fs);
                if fs.kind == "gradient" {
                    let c1 = escape_xml(fs.gradient_color1.as_deref().unwrap_or("#7C3AED"));
                    let c2 = escape_xml(fs.gradient_color2.as_deref().unwrap_or("#10B981"));
                    if fs.gradient_type.as_deref() == Some("radial") {
                        svg.push_str(&format!(
                            "    <radialGradient id=\"grad-{sid}\" cx=\"50%\" cy=\"50%\" r=\"65%\"><stop offset=\"0%\" stop-color=\"{c1}\" stop-opacity=\"{op:.3}\"/><stop offset=\"100%\" stop-color=\"{c2}\" stop-opacity=\"{op:.3}\"/></radialGradient>\n"
                        ));
                    } else {
                        let rad = fs.gradient_angle_deg.to_radians();
                        let x1 = 50.0 - rad.cos() * 50.0;
                        let y1 = 50.0 - rad.sin() * 50.0;
                        let x2 = 50.0 + rad.cos() * 50.0;
                        let y2 = 50.0 + rad.sin() * 50.0;
                        svg.push_str(&format!(
                            "    <linearGradient id=\"grad-{sid}\" x1=\"{x1:.1}%\" y1=\"{y1:.1}%\" x2=\"{x2:.1}%\" y2=\"{y2:.1}%\"><stop offset=\"0%\" stop-color=\"{c1}\" stop-opacity=\"{op:.3}\"/><stop offset=\"100%\" stop-color=\"{c2}\" stop-opacity=\"{op:.3}\"/></linearGradient>\n"
                        ));
                    }
                } else if fs.kind == "pattern" {
                    if let Some(url) = fs.pattern_data_url.as_deref() {
                        let tile_mm = 28.0 * (fs.pattern_scale_pct.unwrap_or(100.0).clamp(10.0, 800.0) / 100.0) * sheet.fit_scale;
                        let cx = item.bounds_mm[0] + item.bounds_mm[2] * 0.5 + fs.pattern_offset_x_mm * sheet.fit_scale;
                        let cy = item.bounds_mm[1] + item.bounds_mm[3] * 0.5 - fs.pattern_offset_y_mm * sheet.fit_scale;
                        let pat_tf = format!(
                            "translate({cx:.2} {cy:.2}) rotate({:.2}) translate({:.2} {:.2})",
                            fs.pattern_angle_deg,
                            -tile_mm * 0.5,
                            -tile_mm * 0.5
                        );
                        svg.push_str(&format!(
                            "    <pattern id=\"pat-{sid}\" patternUnits=\"userSpaceOnUse\" width=\"{tile_mm:.2}\" height=\"{tile_mm:.2}\" patternTransform=\"{pat_tf}\"><image href=\"{}\" width=\"{tile_mm:.2}\" height=\"{tile_mm:.2}\" preserveAspectRatio=\"none\" opacity=\"{op:.3}\"/></pattern>\n",
                            escape_xml(url)
                        ));
                    }
                }
            }
        }
        svg.push_str("  </defs>\n");
    }

    let show_cut_lines = !req.hide_cut_lines_on_print || sheet.placed_images.is_empty();
    if !sheet.art_items.is_empty() && (show_cut_lines || any_visual_fill) {
        svg.push_str("  <g id=\"artwork\">\n");
        for item in &sheet.art_items {
            let esc = escape_xml(&item.color);
            let mut closed_d = String::new();
            let mut open_d = String::new();
            for (pts, closed) in &item.subpaths {
                let target = if *closed { &mut closed_d } else { &mut open_d };
                for (i, &[x, y]) in pts.iter().enumerate() {
                    let cmd = if i == 0 { 'M' } else { 'L' };
                    target.push_str(&format!("{cmd}{x:.3},{y:.3} "));
                }
                if *closed {
                    target.push_str("Z ");
                }
            }
            if !closed_d.is_empty() {
                if has_active_fill(&item.fill_style) {
                    let fs = item.fill_style.as_ref().unwrap();
                    let sid = escape_xml(&item.id);
                    let fill_attr = match fs.kind.as_str() {
                        "solid" => format!(
                            "fill=\"{}\" fill-opacity=\"{:.3}\"",
                            escape_xml(fs.color_hex.as_deref().unwrap_or("#7C3AED")),
                            resolve_fill_opacity(fs)
                        ),
                        "gradient" => format!("fill=\"url(#grad-{sid})\""),
                        "pattern" if fs.pattern_data_url.is_some() => format!("fill=\"url(#pat-{sid})\""),
                        _ => "fill=\"none\"".to_string(),
                    };
                    let stroke_attr = if show_cut_lines {
                        "stroke=\"#111827\" stroke-width=\"0.12\""
                    } else {
                        "stroke=\"none\""
                    };
                    svg.push_str(&format!(
                        "    <path {fill_attr} fill-rule=\"evenodd\" {stroke_attr} d=\"{closed_d}\"/>\n"
                    ));
                } else if !req.hide_cut_lines_on_print {
                    svg.push_str(&format!(
                        "    <path fill=\"none\" stroke=\"{esc}\" stroke-width=\"0.25\" d=\"{closed_d}\"/>\n"
                    ));
                }
            }
            if !req.hide_cut_lines_on_print && !open_d.is_empty() {
                svg.push_str(&format!(
                    "    <path fill=\"none\" stroke=\"{esc}\" stroke-width=\"0.3\" d=\"{open_d}\"/>\n"
                ));
            }
        }
        svg.push_str("  </g>\n");
    }

    svg.push_str("  <g id=\"registration-marks\" fill=\"#000000\">\n");
    for &[x, y, w, h] in &sheet.marks {
        svg.push_str(&format!(
            "    <rect x=\"{x:.3}\" y=\"{y:.3}\" width=\"{w:.3}\" height=\"{h:.3}\"/>\n"
        ));
    }
    svg.push_str("  </g>\n");
    svg.push_str("</svg>\n");

    let mark_count = sheet.marks.len();
    let bleed_path_count = sheet.bleed_items.len();
    Ok(PrintSheetOutput {
        svg_content: svg,
        page_width_mm: sheet.page_w,
        page_height_mm: sheet.page_h,
        art_bounds_mm: sheet.art_bounds,
        safe_area_mm: sheet.safe_area_mm,
        fit_scale: sheet.fit_scale,
        regmark_box_mm: sheet.regmark_box_mm,
        marks: sheet.marks,
        forbidden_zones_mm: sheet.forbidden_zones_mm,
        zone_warnings: sheet.zone_warnings,
        placed_shapes: sheet.placed_shapes,
        placed_images: sheet.placed_images,
        mark_count,
        bleed_path_count,
    })
}

fn composite_image_on_pixmap(pixmap: &mut Pixmap, img: &RgbaImage, dst_x: f64, dst_y: f64, dst_w: f64, dst_h: f64) {
    let tw = dst_w.round().max(1.0) as u32;
    let th = dst_h.round().max(1.0) as u32;
    let resized = image::imageops::resize(img, tw, th, FilterType::Triangle);
    let pw = pixmap.width() as i32;
    let ph = pixmap.height() as i32;
    let ox = dst_x.round() as i32;
    let oy = dst_y.round() as i32;
    let data = pixmap.data_mut();
    for sy in 0..th as i32 {
        let py = oy + sy;
        if py < 0 || py >= ph {
            continue;
        }
        for sx in 0..tw as i32 {
            let px = ox + sx;
            if px < 0 || px >= pw {
                continue;
            }
            let src_p = resized.get_pixel(sx as u32, sy as u32);
            let sa = src_p[3] as f32 / 255.0;
            if sa <= 0.001 {
                continue;
            }
            let idx = ((py * pw + px) * 4) as usize;
            let inv = 1.0 - sa;
            data[idx] = (src_p[0] as f32 * sa + data[idx] as f32 * inv).round().min(255.0) as u8;
            data[idx + 1] = (src_p[1] as f32 * sa + data[idx + 1] as f32 * inv).round().min(255.0) as u8;
            data[idx + 2] = (src_p[2] as f32 * sa + data[idx + 2] as f32 * inv).round().min(255.0) as u8;
            data[idx + 3] = 255;
        }
    }
}

fn render_print_sheet_pixmap(req: &PrintSheetRequest, dpi: u32) -> Result<(Pixmap, f64, f64), String> {
    let sheet = prepare_sheet(req, false)?;
    let d = dpi.clamp(72, 600) as f64;
    let px_per_mm = d / 25.4;
    let w_px = (sheet.page_w * px_per_mm).round().max(64.0) as u32;
    let h_px = (sheet.page_h * px_per_mm).round().max(64.0) as u32;
    if (w_px as u64).saturating_mul(h_px as u64) > MAX_PNG_PIXELS {
        return Err("PNG/PDF çözünürlüğü bellek sınırını (40 MP) aşıyor; DPI değerini düşürün.".to_string());
    }

    let mut pixmap = Pixmap::new(w_px, h_px)
        .ok_or_else(|| "Baskı tamponu oluşturulamadı.".to_string())?;
    pixmap.fill(Color::WHITE);
    let tf = Transform::from_scale(px_per_mm as f32, px_per_mm as f32);

    // 1. Raster sticker görselleri (piksel bleed dahil)
    let mut loaded_cache: HashMap<String, RgbaImage> = HashMap::new();
    for im in &sheet.placed_images {
        let [bx, by, bw, bh] = im.bounds_mm;
        let cache_key = format!("{}|{}", im.file_path, ImageCropRect::cache_key(im.crop));
        if let Some(rgba) = loaded_cache
            .entry(cache_key)
            .or_insert_with(|| {
                load_rgba_image(&im.file_path)
                    .map(|raw| crate::image_proc::apply_crop_rgba(&raw, im.crop))
                    .unwrap_or_else(|_| RgbaImage::new(1, 1))
            })
            .clone()
            .into()
        {
            if rgba.width() <= 1 && rgba.height() <= 1 {
                continue;
            }
            let drawn = if im.bleed_mm > 0.05 {
                let rad = (im.bleed_mm * (rgba.width() as f64 / bw.max(1.0)))
                    .round()
                    .clamp(1.0, 20.0) as u32;
                apply_pixel_bleed(&rgba, rad)
            } else {
                rgba
            };
            composite_image_on_pixmap(&mut pixmap, &drawn, bx * px_per_mm, by * px_per_mm, bw * px_per_mm, bh * px_per_mm);
        }
    }

    // 2. Vektör bleed (yalnızca görsel olmayan işlerde)
    for (color, pts) in &sheet.bleed_items {
        let mut pb = PathBuilder::new();
        for (i, &[x, y]) in pts.iter().enumerate() {
            if i == 0 {
                pb.move_to(x as f32, y as f32);
            } else {
                pb.line_to(x as f32, y as f32);
            }
        }
        pb.close();
        if let Some(path) = pb.finish() {
            let mut paint = Paint::default();
            paint.set_color(parse_hex_color(color));
            paint.anti_alias = true;
            pixmap.fill_path(&path, &paint, FillRule::Winding, tf, None);
        }
    }

    // 3. Şekil içi görsel dolgular (her zaman basılır) + içi boş şekillerde yalnızca kontur (hide_cut_lines_on_print kapalıysa)
    let mut pattern_cache: HashMap<String, Pixmap> = HashMap::new();

    for item in &sheet.art_items {
        let mut closed_pb = PathBuilder::new();
        let mut has_closed = false;
        for (pts, closed) in &item.subpaths {
            if !*closed || pts.len() < 3 {
                continue;
            }
            for (i, &[x, y]) in pts.iter().enumerate() {
                if i == 0 {
                    closed_pb.move_to(x as f32, y as f32);
                } else {
                    closed_pb.line_to(x as f32, y as f32);
                }
            }
            closed_pb.close();
            has_closed = true;
        }
        let closed_path = if has_closed { closed_pb.finish() } else { None };

        if let (Some(fs), Some(path)) = (&item.fill_style, &closed_path) {
            if has_active_fill(&item.fill_style) {
                let opacity = resolve_fill_opacity(fs);
                let [bx, by, bw, bh] = item.bounds_mm;
                let cx = (bx + bw * 0.5) as f32;
                let cy = (by + bh * 0.5) as f32;
                let mut paint = Paint {
                    anti_alias: true,
                    ..Paint::default()
                };
                match fs.kind.as_str() {
                    "solid" => {
                        let col = parse_hex_color_with_alpha(
                            fs.color_hex.as_deref().unwrap_or("#7C3AED"),
                            opacity,
                        );
                        paint.set_color(col);
                        pixmap.fill_path(path, &paint, FillRule::EvenOdd, tf, None);
                    }
                    "gradient" => {
                        let c1 = parse_hex_color_with_alpha(
                            fs.gradient_color1.as_deref().unwrap_or("#7C3AED"),
                            opacity,
                        );
                        let c2 = parse_hex_color_with_alpha(
                            fs.gradient_color2.as_deref().unwrap_or("#10B981"),
                            opacity,
                        );
                        let stops = vec![GradientStop::new(0.0, c1), GradientStop::new(1.0, c2)];
                        let shader = if fs.gradient_type.as_deref() == Some("radial") {
                            let r = (bw.hypot(bh) * 0.5).max(1.0) as f32;
                            RadialGradient::new(
                                Point::from_xy(cx, cy),
                                Point::from_xy(cx, cy),
                                r,
                                stops,
                                SpreadMode::Pad,
                                Transform::identity(),
                            )
                        } else {
                            let rad = fs.gradient_angle_deg.to_radians();
                            let dx = rad.cos();
                            let dy = rad.sin();
                            let half = ((bw * dx).abs() + (bh * dy).abs()) * 0.5;
                            LinearGradient::new(
                                Point::from_xy(cx - (dx * half) as f32, cy - (dy * half) as f32),
                                Point::from_xy(cx + (dx * half) as f32, cy + (dy * half) as f32),
                                stops,
                                SpreadMode::Pad,
                                Transform::identity(),
                            )
                        };
                        if let Some(sh) = shader {
                            paint.shader = sh;
                            pixmap.fill_path(path, &paint, FillRule::EvenOdd, tf, None);
                        }
                    }
                    "pattern" => {
                        if let Some(url) = fs.pattern_data_url.as_deref() {
                            let cache_key = format!(
                                "{}|{}|{}|{}",
                                url.len(),
                                &url[..url.len().min(32)],
                                fs.pattern_mirror_x as u8,
                                fs.pattern_mirror_y as u8
                            );
                            if !pattern_cache.contains_key(&cache_key) {
                                if let Some(pm) = decode_pattern_pixmap(
                                    url,
                                    fs.pattern_mirror_x,
                                    fs.pattern_mirror_y,
                                ) {
                                    pattern_cache.insert(cache_key.clone(), pm);
                                }
                            }
                            if let Some(pm) = pattern_cache.get(&cache_key) {
                                let tile_w = pm.width() as f32;
                                let tile_h = pm.height() as f32;
                                let ox = (fs.pattern_offset_x_mm * sheet.fit_scale) as f32;
                                let oy = (-fs.pattern_offset_y_mm * sheet.fit_scale) as f32;
                                let (sx, sy, spread) = if fs.pattern_preserve_aspect == Some(false) {
                                    (bw as f32 / tile_w, bh as f32 / tile_h, SpreadMode::Pad)
                                } else {
                                    let base_span = if fs.pattern_mirror_x {
                                        tile_w * 0.5
                                    } else {
                                        tile_w
                                    };
                                    let scale_pct = fs.pattern_scale_pct.unwrap_or(100.0).clamp(10.0, 800.0) as f32;
                                    let s = ((scale_pct / 100.0) * 28.0 * sheet.fit_scale as f32) / base_span;
                                    (s, s, SpreadMode::Repeat)
                                };
                                let pat_tf = Transform::from_translate(-tile_w * 0.5, -tile_h * 0.5)
                                    .post_scale(sx, sy)
                                    .post_rotate(fs.pattern_angle_deg as f32)
                                    .post_translate(cx + ox, cy + oy);
                                paint.shader = Pattern::new(
                                    pm.as_ref(),
                                    spread,
                                    FilterQuality::Bilinear,
                                    opacity,
                                    pat_tf,
                                );
                                pixmap.fill_path(path, &paint, FillRule::EvenOdd, tf, None);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        if !req.hide_cut_lines_on_print && !has_active_fill(&item.fill_style) {
            for (pts, closed) in &item.subpaths {
                let mut pb = PathBuilder::new();
                for (i, &[x, y]) in pts.iter().enumerate() {
                    if i == 0 {
                        pb.move_to(x as f32, y as f32);
                    } else {
                        pb.line_to(x as f32, y as f32);
                    }
                }
                if *closed {
                    pb.close();
                }
                if let Some(path) = pb.finish() {
                    let mut paint = Paint::default();
                    paint.set_color(parse_hex_color(&item.color));
                    paint.anti_alias = true;
                    let stroke = Stroke {
                        width: 0.25,
                        ..Stroke::default()
                    };
                    pixmap.stroke_path(&path, &paint, &stroke, tf, None);
                }
            }
        }
    }

    // 4. Optik kayıt işaretleri
    let mut black = Paint::default();
    black.set_color(Color::BLACK);
    for &[x, y, w, h] in &sheet.marks {
        if let Some(r) = Rect::from_xywh(x as f32, y as f32, w as f32, h as f32) {
            pixmap.fill_rect(r, &black, tf, None);
        }
    }

    Ok((pixmap, sheet.page_w, sheet.page_h))
}

fn encode_pixmap_to_pdf(pixmap: &Pixmap, page_w_mm: f64, page_h_mm: f64) -> Result<Vec<u8>, String> {
    let w_px = pixmap.width();
    let h_px = pixmap.height();
    let mut rgb = Vec::with_capacity((w_px * h_px * 3) as usize);
    for px in pixmap.data().as_chunks::<4>().0 {
        rgb.push(px[0]);
        rgb.push(px[1]);
        rgb.push(px[2]);
    }
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    enc.write_all(&rgb).map_err(|e| format!("PDF sıkıştırma hatası: {e}"))?;
    let compressed = enc.finish().map_err(|e| format!("PDF sıkıştırma hatası: {e}"))?;

    let w_pt = page_w_mm * 72.0 / 25.4;
    let h_pt = page_h_mm * 72.0 / 25.4;
    let content = format!("q\n{w_pt:.2} 0 0 {h_pt:.2} 0 0 cm\n/Im0 Do\nQ\n");

    let mut pdf = Vec::with_capacity(compressed.len() + 1024);
    let mut offsets = Vec::with_capacity(6);
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    fn push_obj(pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, body: &[u8]) {
        offsets.push(pdf.len());
        let id = offsets.len();
        pdf.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }

    push_obj(&mut pdf, &mut offsets, b"<< /Type /Catalog /Pages 2 0 R >>");
    push_obj(&mut pdf, &mut offsets, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    push_obj(
        &mut pdf,
        &mut offsets,
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.2} {h_pt:.2}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>"
        )
        .as_bytes(),
    );

    offsets.push(pdf.len());
    pdf.extend_from_slice(
        format!(
            "4 0 obj\n<< /Type /XObject /Subtype /Image /Width {w_px} /Height {h_px} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {} >>\nstream\n",
            compressed.len()
        )
        .as_bytes(),
    );
    pdf.extend_from_slice(&compressed);
    pdf.extend_from_slice(b"\nendstream\nendobj\n");

    push_obj(
        &mut pdf,
        &mut offsets,
        format!("<< /Length {} >>\nstream\n{content}endstream", content.len()).as_bytes(),
    );

    let xref_pos = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len() + 1).as_bytes());
    for off in &offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
            offsets.len() + 1
        )
        .as_bytes(),
    );
    Ok(pdf)
}

pub fn render_print_sheet_png(req: &PrintSheetRequest, dpi: u32) -> Result<Vec<u8>, String> {
    let (pixmap, _, _) = render_print_sheet_pixmap(req, dpi)?;
    pixmap
        .encode_png()
        .map_err(|e| format!("Baskı PNG kodlama hatası: {e}"))
}

pub fn render_print_sheet_pdf(req: &PrintSheetRequest, dpi: u32) -> Result<Vec<u8>, String> {
    let (pixmap, w_mm, h_mm) = render_print_sheet_pixmap(req, dpi)?;
    encode_pixmap_to_pdf(&pixmap, w_mm, h_mm)
}

/// Yazıcı baskı ölçü testi (100×100 mm cetvel karesi + 5 artı kesim hedefi).
pub fn generate_printer_calibration_sheet(
    page_w: f64,
    page_h: f64,
    mark_style: &str,
) -> Result<PrinterCalibrationSheet, String> {
    if !(120.0..=1500.0).contains(&page_w) || !(120.0..=1500.0).contains(&page_h) {
        return Err("Kalibrasyon sayfası en az 120×120 mm olmalıdır.".to_string());
    }
    let inset = 12.0;
    let arm = 15.0;
    let thick = 0.6;
    let box_x0 = inset;
    let box_y0 = inset;
    let box_x1 = page_w - inset;
    let box_y1 = page_h - inset;

    let marks = if mark_style == "four_corner" {
        vec![
            [box_x0, box_y0, 5.0, 5.0],
            [box_x1 - arm, box_y0, arm, thick],
            [box_x1 - thick, box_y0, thick, arm],
            [box_x0, box_y1 - thick, arm, thick],
            [box_x0, box_y1 - arm, thick, arm],
            [box_x1 - arm, box_y1 - thick, arm, thick],
            [box_x1 - thick, box_y1 - arm, thick, arm],
        ]
    } else {
        vec![
            [box_x0, box_y0, 5.0, 5.0],
            [box_x1 - arm, box_y0, arm, thick],
            [box_x1 - thick, box_y0, thick, arm],
            [box_x0, box_y1 - thick, arm, thick],
            [box_x0, box_y1 - arm, thick, arm],
        ]
    };

    // 5 hedef artı (+) noktası (sayfa Y-aşağı koordinatlarında)
    let cx = page_w * 0.5;
    let cy = page_h * 0.5;
    let targets = [
        [cx, cy],
        [cx - 50.0, cy - 50.0],
        [cx + 50.0, cy - 50.0],
        [cx - 50.0, cy + 50.0],
        [cx + 50.0, cy + 50.0],
    ];

    let mut cut_shapes = Vec::with_capacity(targets.len() * 2);
    for (i, &[tx, ty]) in targets.iter().enumerate() {
        let ly = page_h - ty;
        cut_shapes.push(CanvasShape::Line {
            id: format!("cal-h-{i}"),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x1: tx - 6.0,
            y1: ly,
            x2: tx + 6.0,
            y2: ly,
        });
        cut_shapes.push(CanvasShape::Line {
            id: format!("cal-v-{i}"),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x1: tx,
            y1: ly - 6.0,
            x2: tx,
            y2: ly + 6.0,
        });
    }

    let mut svg = String::with_capacity(2048);
    svg.push_str(&format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{page_w:.2}mm\" height=\"{page_h:.2}mm\" viewBox=\"0 0 {page_w:.2} {page_h:.2}\">\n"
    ));
    svg.push_str(&format!("  <rect width=\"{page_w:.2}\" height=\"{page_h:.2}\" fill=\"#FFFFFF\"/>\n"));
    // 100×100 mm doğrulama cetvel karesi
    svg.push_str(&format!(
        "  <rect x=\"{:.2}\" y=\"{:.2}\" width=\"100\" height=\"100\" fill=\"none\" stroke=\"#0EA5E9\" stroke-width=\"0.4\"/>\n",
        cx - 50.0,
        cy - 50.0
    ));
    for &[tx, ty] in &targets {
        svg.push_str(&format!(
            "  <line x1=\"{:.2}\" y1=\"{ty:.2}\" x2=\"{:.2}\" y2=\"{ty:.2}\" stroke=\"#EF4444\" stroke-width=\"0.35\"/>\n",
            tx - 8.0,
            tx + 8.0
        ));
        svg.push_str(&format!(
            "  <line x1=\"{tx:.2}\" y1=\"{:.2}\" x2=\"{tx:.2}\" y2=\"{:.2}\" stroke=\"#EF4444\" stroke-width=\"0.35\"/>\n",
            ty - 8.0,
            ty + 8.0
        ));
    }
    svg.push_str("  <g fill=\"#000000\">\n");
    for &[x, y, w, h] in &marks {
        svg.push_str(&format!("    <rect x=\"{x:.3}\" y=\"{y:.3}\" width=\"{w:.3}\" height=\"{h:.3}\"/>\n"));
    }
    svg.push_str("  </g>\n</svg>\n");

    Ok(PrinterCalibrationSheet {
        svg_content: svg,
        page_width_mm: page_w,
        page_height_mm: page_h,
        regmark_box_mm: [box_x0, box_y0, box_x1 - box_x0, box_y1 - box_y0],
        marks,
        cut_shapes,
    })
}

pub fn render_printer_calibration_pdf(
    page_w: f64,
    page_h: f64,
    mark_style: &str,
    dpi: u32,
) -> Result<Vec<u8>, String> {
    let sheet = generate_printer_calibration_sheet(page_w, page_h, mark_style)?;
    let d = dpi.clamp(72, 300) as f64;
    let ppm = d / 25.4;
    let w_px = (page_w * ppm).round().max(64.0) as u32;
    let h_px = (page_h * ppm).round().max(64.0) as u32;
    let mut pixmap = Pixmap::new(w_px, h_px).ok_or_else(|| "Kalibrasyon PDF tampon hatası.".to_string())?;
    pixmap.fill(Color::WHITE);
    let tf = Transform::from_scale(ppm as f32, ppm as f32);

    // 100×100 mm cetvel karesi
    let cx = page_w * 0.5;
    let cy = page_h * 0.5;
    let mut blue = Paint::default();
    blue.set_color(Color::from_rgba8(14, 165, 233, 255));
    let stroke_thin = Stroke { width: 0.4, ..Stroke::default() };
    if let Some(r) = Rect::from_xywh((cx - 50.0) as f32, (cy - 50.0) as f32, 100.0, 100.0) {
        let p = PathBuilder::from_rect(r);
        pixmap.stroke_path(&p, &blue, &stroke_thin, tf, None);
    }

    // 5 hedef artı (+)
    let mut red = Paint::default();
    red.set_color(Color::from_rgba8(239, 68, 68, 255));
    for &[tx, ty] in &[
        [cx, cy],
        [cx - 50.0, cy - 50.0],
        [cx + 50.0, cy - 50.0],
        [cx - 50.0, cy + 50.0],
        [cx + 50.0, cy + 50.0],
    ] {
        let mut pb = PathBuilder::new();
        pb.move_to((tx - 8.0) as f32, ty as f32);
        pb.line_to((tx + 8.0) as f32, ty as f32);
        pb.move_to(tx as f32, (ty - 8.0) as f32);
        pb.line_to(tx as f32, (ty + 8.0) as f32);
        if let Some(p) = pb.finish() {
            pixmap.stroke_path(&p, &red, &stroke_thin, tf, None);
        }
    }

    let mut black = Paint::default();
    black.set_color(Color::BLACK);
    for &[x, y, w, h] in &sheet.marks {
        if let Some(r) = Rect::from_xywh(x as f32, y as f32, w as f32, h as f32) {
            pixmap.fill_rect(r, &black, tf, None);
        }
    }

    encode_pixmap_to_pdf(&pixmap, page_w, page_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req(compact: bool, bleed: f64) -> PrintSheetRequest {
        PrintSheetRequest {
            page_width_mm: 210.0,
            page_height_mm: 297.0,
            mark_inset_mm: 12.0,
            mark_bottom_inset_mm: None,
            mark_length_mm: 15.0,
            mark_thickness_mm: 0.6,
            compact_marks: compact,
            mark_style: "silhouette_3".into(),
            bleed_mm: bleed,
            placement_mode: "center".into(),
            offset_x_mm: 0.0,
            offset_y_mm: 0.0,
            shape_offsets: HashMap::new(),
            sheet_origin_x_mm: None,
            sheet_origin_top_y_mm: None,
            hide_cut_lines_on_print: false,
            pixel_bleed_enabled: true,
            shapes: vec![CanvasShape::Rect {
                id: "s1".into(),
                layer_id: "layer-cut".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: Vec::new(),
                x: 0.0,
                y: 0.0,
                width: 40.0,
                height: 30.0,
                rotation: 0.0,
                corner_radius: 0.0,
                corner_radii: None,
                fill_style: None,
            }],
            layers: vec![LayerConfig::default()],
        }
    }

    #[test]
    fn emits_a4_print_cut_svg_with_bleed_and_three_corner_marks() {
        let mut req = sample_req(false, 1.5);
        if let CanvasShape::Rect { fill_style, .. } = &mut req.shapes[0] {
            *fill_style = Some(ShapeFillStyle {
                kind: "solid".into(),
                color_hex: Some("#7C3AED".into()),
                ..Default::default()
            });
        }
        let out = generate_print_cut_sheet(&req).expect("print sheet");
        assert_eq!(out.mark_count, 5);
        assert!(out.bleed_path_count >= 1);
        assert!(out.svg_content.contains("width=\"210.00mm\" height=\"297.00mm\""));
        assert!(out.svg_content.contains("<g id=\"registration-marks\""));
        assert!(out.svg_content.contains("<g id=\"bleed\""));
    }

    #[test]
    fn hollow_shape_stays_unfilled_on_print_sheet() {
        for hide_cut in [false, true] {
            let mut req = sample_req(false, 1.5);
            req.hide_cut_lines_on_print = hide_cut;
            let out = generate_print_cut_sheet(&req).expect("hollow svg");
            assert_eq!(out.bleed_path_count, 0, "hollow shape must not emit vector bleed");
            if hide_cut {
                assert!(!out.svg_content.contains("<path "));
            } else {
                assert!(out.svg_content.contains("fill=\"none\""));
            }

            let (pixmap, _, _) = render_print_sheet_pixmap(&req, 96).expect("hollow pixmap");
            let cx = pixmap.width() / 2;
            let cy = pixmap.height() / 2;
            let idx = ((cy * pixmap.width() + cx) * 4) as usize;
            assert_eq!(
                &pixmap.data()[idx..idx + 4],
                &[255, 255, 255, 255],
                "center of hollow rect must stay pure white (hide_cut={hide_cut})"
            );
        }
    }

    #[test]
    fn compact_marks_tighten_right_and_bottom_bounds() {
        let full = prepare_sheet(&sample_req(false, 1.0), false).expect("full");
        let compact = prepare_sheet(&sample_req(true, 1.0), false).expect("compact");
        assert!(compact.marks[2][0] <= full.marks[2][0]);
        assert!(compact.marks[3][1] <= full.marks[3][1]);
    }

    #[test]
    fn renders_valid_png_print_sheet() {
        let png = render_print_sheet_png(&sample_req(false, 1.0), 150).expect("png");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
    }

    #[test]
    fn emits_four_corner_type2_marks_for_cameo5_alpha() {
        let mut req = sample_req(false, 1.0);
        req.mark_style = "four_corner".into();
        let out = generate_print_cut_sheet(&req).expect("type2 print sheet");
        assert_eq!(out.mark_count, 7);
        assert!((out.marks[0][2] - 5.0).abs() < 0.01);
        assert!((out.marks[0][3] - 5.0).abs() < 0.01);
        assert!((out.regmark_box_mm[2] - 186.0).abs() < 0.01);
        assert!((out.regmark_box_mm[3] - 273.0).abs() < 0.01);
    }

    #[test]
    fn top_left_placement_with_compact_marks_minimizes_mark_box() {
        let full = generate_print_cut_sheet(&sample_req(false, 1.0)).expect("full");
        let mut req = sample_req(true, 1.0);
        req.placement_mode = "top_left".into();
        let tight = generate_print_cut_sheet(&req).expect("tight");
        assert!(tight.regmark_box_mm[2] < full.regmark_box_mm[2]);
        assert!(tight.regmark_box_mm[3] < full.regmark_box_mm[3]);
    }

    #[test]
    fn per_shape_offsets_move_individual_shapes_and_clamp_to_safe_area() {
        let base = generate_print_cut_sheet(&sample_req(false, 1.0)).expect("base");
        let mut req = sample_req(false, 1.0);
        req.shape_offsets.insert("s1".into(), [12.0, -10.0]);
        let moved = generate_print_cut_sheet(&req).expect("moved");
        assert!((moved.placed_shapes[0].bounds_mm[0] - (base.placed_shapes[0].bounds_mm[0] + 12.0)).abs() < 0.01);
        assert!((moved.placed_shapes[0].bounds_mm[1] - (base.placed_shapes[0].bounds_mm[1] - 10.0)).abs() < 0.01);

        let mut clamped_req = sample_req(false, 1.0);
        clamped_req.shape_offsets.insert("s1".into(), [999.0, 999.0]);
        let clamped = generate_print_cut_sheet(&clamped_req).expect("clamped");
        let [sx, sy, sw, sh] = clamped.safe_area_mm;
        let [bx, by, bw, bh] = clamped.placed_shapes[0].bounds_mm;
        assert!(bx + bw <= sx + sw + 0.01);
        assert!(by + bh <= sy + sh + 0.01);
    }

    #[test]
    fn preserve_mode_keeps_exact_canvas_coordinates() {
        let mut req = sample_req(false, 0.0);
        req.placement_mode = "preserve".into();
        req.sheet_origin_x_mm = Some(0.0);
        req.sheet_origin_top_y_mm = Some(297.0);
        req.shapes = vec![CanvasShape::Rect {
            id: "cell5".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 6.25,
            y: 235.0,
            width: 40.0,
            height: 25.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        }];
        let out = generate_print_cut_sheet(&req).expect("preserve");
        assert!((out.fit_scale - 1.0).abs() < 1e-6);
        let [bx, by, bw, bh] = out.placed_shapes[0].bounds_mm;
        assert!((bx - 6.25).abs() < 0.01, "expected bx=6.25 got {bx}");
        assert!((by - 37.0).abs() < 0.01, "expected by=37.0 got {by}");
        assert!((bw - 40.0).abs() < 0.01);
        assert!((bh - 25.0).abs() < 0.01);
    }

    #[test]
    fn bottom_inset_raises_lower_regmark_for_matless_a4() {
        let mut req = sample_req(false, 0.0);
        req.mark_inset_mm = 12.0;
        req.mark_bottom_inset_mm = Some(35.0);
        let out = generate_print_cut_sheet(&req).expect("bottom inset");
        assert!((out.regmark_box_mm[1] - 12.0).abs() < 0.01);
        assert!((out.regmark_box_mm[3] - 250.0).abs() < 0.01);
    }

    #[test]
    fn compact_marks_clear_bottom_and_right_mark_arms_from_artwork() {
        let mut req = sample_req(true, 0.5);
        req.placement_mode = "top_left".into();
        let out = generate_print_cut_sheet(&req).expect("compact marks");
        let box_x1 = out.regmark_box_mm[0] + out.regmark_box_mm[2];
        let box_y1 = out.regmark_box_mm[1] + out.regmark_box_mm[3];
        let art_x1 = out.art_bounds_mm[2];
        let art_y1 = out.art_bounds_mm[3];
        let arm = req.mark_length_mm;
        assert!(
            box_x1 - arm >= art_x1 + ART_GAP_MM + req.bleed_mm - 0.01,
            "right mark arm overlaps artwork: box_x1={box_x1}, arm={arm}, art_x1={art_x1}"
        );
        assert!(
            box_y1 - arm >= art_y1 + ART_GAP_MM + req.bleed_mm - 0.01,
            "bottom mark arm overlaps artwork: box_y1={box_y1}, arm={arm}, art_y1={art_y1}"
        );
        assert!(out.zone_warnings.is_empty());
    }

    #[test]
    fn places_image_with_pixel_bleed_and_hides_cut_lines_on_print() {
        let mut img = RgbaImage::from_pixel(24, 24, Rgba([0, 0, 0, 0]));
        for y in 6..18 {
            for x in 6..18 {
                img.put_pixel(x, y, Rgba([255, 0, 128, 255]));
            }
        }
        let mut buf = std::io::Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(img).write_to(&mut buf, ImageFormat::Png).unwrap();
        let data_url = format!("data:image/png;base64,{}", BASE64_STD.encode(buf.into_inner()));

        let mut req = sample_req(false, 1.5);
        req.hide_cut_lines_on_print = true;
        req.shapes.push(CanvasShape::Image {
            id: "im1".into(),
            layer_id: "layer-cut".into(),
            group_id: Some("stk1".into()),
            cut_priority: 0,
            x: 0.0,
            y: 0.0,
            width: 30.0,
            height: 30.0,
            rotation: 0.0,
            file_path: data_url,
            dpi: 300.0,
            mode: "grayscale".into(),
            brightness: 0,
            contrast: 0.0,
            invert: false,
            gamma: 1.0,
            enhance_amount: 0.0,
            min_power: 0.0,
            max_power: 100.0,
            overscan_mm: 0.0,
            crop: Some(ImageCropRect {
                x: 0.1,
                y: 0.1,
                width: 0.8,
                height: 0.8,
            }),
        });
        let out = generate_print_cut_sheet(&req).expect("image print sheet");
        assert_eq!(out.placed_images.len(), 1);
        assert!(out.placed_images[0].crop.is_some());
        assert!(out.svg_content.contains("<g id=\"print-images\">"));
        assert!(!out.svg_content.contains("<g id=\"artwork\">"));
    }

    #[test]
    fn renders_valid_pdf_with_exact_a4_mediabox() {
        let pdf = render_print_sheet_pdf(&sample_req(false, 1.0), 96).expect("pdf");
        let text = String::from_utf8_lossy(&pdf[..pdf.len().min(600)]);
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("/MediaBox [0 0 595.28 841.89]"));
    }

    #[test]
    fn pixel_bleed_uses_circular_radius_and_preserves_colors() {
        let mut img = RgbaImage::from_pixel(31, 31, Rgba([0, 0, 0, 0]));
        for y in 13..=17 {
            for x in 13..=17 {
                img.put_pixel(x, y, Rgba([255, 0, 0, 255]));
            }
        }
        let bled = apply_pixel_bleed(&img, 4);
        // Yarıçap içi (dist=3, (15, 20)) tam opak kırmızı olmalı
        let inner = bled.get_pixel(15, 20);
        assert_eq!(inner[3], 255);
        assert_eq!(inner[0], 255);
        assert_eq!(inner[1], 0);
        // Tam sınırda (dist=4, (15, 21)) yumuşatılmış alfa (~128) kırmızı olmalı
        let cardinal = bled.get_pixel(15, 21);
        assert!(cardinal[3] >= 120 && cardinal[3] <= 135, "cardinal alpha={}", cardinal[3]);
        assert_eq!(cardinal[0], 255);
        assert_eq!(cardinal[1], 0);
        // Köşegen (21, 21) mesafe sqrt(32) ≈ 5.66 > 4.5 şeffaf kalmalı (kare yayılma olmamalı)
        assert_eq!(bled.get_pixel(21, 21)[3], 0);
    }

    #[test]
    fn generates_printer_calibration_sheet_with_five_cut_crosses() {
        let cal = generate_printer_calibration_sheet(210.0, 297.0, "four_corner").expect("cal");
        assert_eq!(cal.marks.len(), 7);
        assert!((cal.marks[0][2] - 5.0).abs() < 0.01);
        assert!((cal.marks[0][3] - 5.0).abs() < 0.01);
        assert_eq!(cal.cut_shapes.len(), 10);
        assert!(cal.svg_content.contains("width=\"100\" height=\"100\""));
    }

    #[test]
    fn print_sheet_renders_solid_and_pattern_fills_even_when_cut_lines_hidden() {
        let mut pat_img = RgbaImage::from_pixel(4, 4, Rgba([16, 185, 129, 255]));
        pat_img.put_pixel(0, 0, Rgba([124, 58, 237, 255]));
        let mut png_bytes = Vec::new();
        DynamicImage::ImageRgba8(pat_img)
            .write_to(&mut std::io::Cursor::new(&mut png_bytes), ImageFormat::Png)
            .expect("encode pat");
        let data_url = format!("data:image/png;base64,{}", BASE64_STD.encode(&png_bytes));

        let mut req = sample_req(true, 0.0);
        req.shapes = vec![
            CanvasShape::Circle {
                id: "c-fill".into(),
                layer_id: "layer-cut".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: vec![],
                x: 40.0,
                y: 80.0,
                width: 40.0,
                height: 40.0,
                rotation: 0.0,
                fill_style: Some(ShapeFillStyle {
                    kind: "solid".into(),
                    color_hex: Some("#EF4444".into()),
                    ..Default::default()
                }),
            },
            CanvasShape::Rect {
                id: "r-pat".into(),
                layer_id: "layer-cut".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: vec![],
                x: 100.0,
                y: 80.0,
                width: 40.0,
                height: 40.0,
                rotation: 0.0,
                corner_radius: 0.0,
                corner_radii: None,
                fill_style: Some(ShapeFillStyle {
                    kind: "pattern".into(),
                    pattern_data_url: Some(data_url),
                    pattern_scale_pct: Some(100.0),
                    ..Default::default()
                }),
            },
        ];

        let (pixmap, _, _) = render_print_sheet_pixmap(&req, 150).expect("render");
        let mut saw_red = false;
        let mut saw_emerald = false;
        for px in pixmap.data().as_chunks::<4>().0 {
            if px[0] > 200 && px[1] < 100 && px[2] < 100 {
                saw_red = true;
            }
            if px[0] < 60 && px[1] > 150 && px[2] > 100 {
                saw_emerald = true;
            }
        }
        assert!(saw_red, "Solid red fill must be rendered on print sheet");
        assert!(saw_emerald, "Pattern emerald fill must be rendered on print sheet");
    }
}
