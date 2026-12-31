use std::collections::VecDeque;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use image::imageops::FilterType;
use image::{DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::cam::gcode_engine::{ImageCropRect, VectorSubpath};
use crate::cam::vector_ops::offset_vector_paths;

use super::apply_crop_rgba;
use super::trace::load_cached_image;

const MAX_TRACE_DIM: u32 = 640;

fn default_bg_thresh() -> u8 {
    235
}
fn default_true() -> bool {
    true
}
fn default_border_mm() -> f64 {
    2.0
}
fn default_die_extra_mm() -> f64 {
    2.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerContourRequest {
    pub file_path: String,
    pub target_x_mm: f64,
    pub target_y_mm: f64,
    pub target_width_mm: f64,
    pub target_height_mm: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default = "default_bg_thresh")]
    pub bg_threshold: u8,
    #[serde(default = "default_border_mm")]
    pub border_offset_mm: f64,
    #[serde(default)]
    pub die_cut_enabled: bool,
    #[serde(default = "default_die_extra_mm")]
    pub die_cut_extra_mm: f64,
    #[serde(default = "default_true")]
    pub remove_holes: bool,
    #[serde(default)]
    pub crop: Option<ImageCropRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerContourResult {
    pub kiss_cut_paths: Vec<VectorSubpath>,
    pub die_cut_paths: Vec<VectorSubpath>,
    pub used_alpha: bool,
    pub contour_count: usize,
}

/// Disk yolundan veya `data:image/...;base64,...` URI'sinden RGBA görsel yükler.
pub fn load_rgba_image(source: &str) -> Result<RgbaImage, String> {
    let trimmed = source.trim();
    if let Some(rest) = trimmed.strip_prefix("data:") {
        let comma = rest
            .find(',')
            .ok_or_else(|| "Geçersiz veri URI formatı.".to_string())?;
        let b64 = &rest[comma + 1..];
        let bytes = BASE64_STD
            .decode(b64.trim())
            .map_err(|e| format!("Görsel Base64 çözümlenemedi: {e}"))?;
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("Bellekteki görsel açılamadı: {e}"))?;
        return Ok(img.to_rgba8());
    }
    let cached = load_cached_image(trimmed)?;
    Ok(cached.to_rgba8())
}

fn build_foreground_mask(rgba: &RgbaImage, bg_threshold: u8) -> (Vec<u8>, bool) {
    let w = rgba.width() as usize;
    let h = rgba.height() as usize;
    let total = w * h;
    if total == 0 {
        return (Vec::new(), false);
    }

    let mut transparent_count = 0_usize;
    for px in rgba.pixels() {
        if px[3] < 128 {
            transparent_count += 1;
        }
    }
    let use_alpha = (transparent_count as f64) / (total as f64) >= 0.005;
    if use_alpha {
        let mask: Vec<u8> = rgba
            .pixels()
            .map(|px| if px[3] >= 128 { 1 } else { 0 })
            .collect();
        return (mask, true);
    }

    // Opak görsellerde 4 köşenin ortalama arka plan renginden kenar BFS flood-fill yap
    let corners = [
        rgba.get_pixel(0, 0),
        rgba.get_pixel(rgba.width().saturating_sub(1), 0),
        rgba.get_pixel(0, rgba.height().saturating_sub(1)),
        rgba.get_pixel(rgba.width().saturating_sub(1), rgba.height().saturating_sub(1)),
    ];
    let bg_r = corners.iter().map(|p| p[0] as f32).sum::<f32>() * 0.25;
    let bg_g = corners.iter().map(|p| p[1] as f32).sum::<f32>() * 0.25;
    let bg_b = corners.iter().map(|p| p[2] as f32).sum::<f32>() * 0.25;
    let tol = ((255_i32 - bg_threshold as i32) * 2).clamp(12, 120) as f32;
    let tol_sq = tol * tol * 3.0;

    let is_bg = |x: usize, y: usize| -> bool {
        let p = rgba.get_pixel(x as u32, y as u32);
        if p[3] < 128 {
            return true;
        }
        let dr = p[0] as f32 - bg_r;
        let dg = p[1] as f32 - bg_g;
        let db = p[2] as f32 - bg_b;
        dr * dr + dg * dg + db * db <= tol_sq
    };

    let mut visited = vec![false; total];
    let mut queue: VecDeque<(usize, usize)> = VecDeque::new();
    for x in 0..w {
        if is_bg(x, 0) {
            visited[x] = true;
            queue.push_back((x, 0));
        }
        let by = h - 1;
        if !visited[by * w + x] && is_bg(x, by) {
            visited[by * w + x] = true;
            queue.push_back((x, by));
        }
    }
    for y in 1..h.saturating_sub(1) {
        if !visited[y * w] && is_bg(0, y) {
            visited[y * w] = true;
            queue.push_back((0, y));
        }
        let rx = w - 1;
        if !visited[y * w + rx] && is_bg(rx, y) {
            visited[y * w + rx] = true;
            queue.push_back((rx, y));
        }
    }

    while let Some((cx, cy)) = queue.pop_front() {
        for (nx, ny) in [
            (cx.wrapping_sub(1), cy),
            (cx + 1, cy),
            (cx, cy.wrapping_sub(1)),
            (cx, cy + 1),
        ] {
            if nx >= w || ny >= h {
                continue;
            }
            let idx = ny * w + nx;
            if !visited[idx] && is_bg(nx, ny) {
                visited[idx] = true;
                queue.push_back((nx, ny));
            }
        }
    }

    let mask: Vec<u8> = visited.into_iter().map(|bg| if bg { 0 } else { 1 }).collect();
    (mask, false)
}

fn morph_close_3x3(mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut dil = vec![0_u8; w * h];
    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w - 1);
            let mut hit = 0_u8;
            'outer: for yy in y0..=y1 {
                for xx in x0..=x1 {
                    if mask[yy * w + xx] != 0 {
                        hit = 1;
                        break 'outer;
                    }
                }
            }
            dil[y * w + x] = hit;
        }
    }
    let mut ero = vec![0_u8; w * h];
    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w - 1);
            let mut all = 1_u8;
            'outer: for yy in y0..=y1 {
                for xx in x0..=x1 {
                    if dil[yy * w + xx] == 0 {
                        all = 0;
                        break 'outer;
                    }
                }
            }
            ero[y * w + x] = all;
        }
    }
    ero
}

/// 1 piksellik boş çerçeve ile sarılı maskeden kapalı Marching Squares konturlarını çıkarır.
fn extract_binary_contours(mask: &[u8], w: usize, h: usize) -> Vec<Vec<[f64; 2]>> {
    let pw = w + 2;
    let ph = h + 2;
    let sample = |x: usize, y: usize| -> u8 {
        if x == 0 || y == 0 || x == pw - 1 || y == ph - 1 {
            0
        } else {
            mask[(y - 1) * w + (x - 1)]
        }
    };

    // Her hücreden (cx, cy) kenar orta noktalarına yönlü segmentler (saat yönü/içeri sol kuralı)
    let mut segs: Vec<([i32; 2], [i32; 2])> = Vec::new();
    // Çift koordinatlı tam sayı anahtar: 2*x (0..2*pw)
    for y in 0..ph - 1 {
        for x in 0..pw - 1 {
            let tl = sample(x, y);
            let tr = sample(x + 1, y);
            let br = sample(x + 1, y + 1);
            let bl = sample(x, y + 1);
            let code = (tl << 3) | (tr << 2) | (br << 1) | bl;
            if code == 0 || code == 15 {
                continue;
            }
            let cx = (x * 2) as i32;
            let cy = (y * 2) as i32;
            let top = [cx + 1, cy];
            let right = [cx + 2, cy + 1];
            let bottom = [cx + 1, cy + 2];
            let left = [cx, cy + 1];
            match code {
                1 => segs.push((left, bottom)),
                2 => segs.push((bottom, right)),
                3 => segs.push((left, right)),
                4 => segs.push((right, top)),
                5 => {
                    segs.push((left, top));
                    segs.push((right, bottom));
                }
                6 => segs.push((bottom, top)),
                7 => segs.push((left, top)),
                8 => segs.push((top, left)),
                9 => segs.push((top, bottom)),
                10 => {
                    segs.push((top, right));
                    segs.push((bottom, left));
                }
                11 => segs.push((top, right)),
                12 => segs.push((right, left)),
                13 => segs.push((right, bottom)),
                14 => segs.push((bottom, left)),
                _ => {}
            }
        }
    }

    use std::collections::HashMap;
    let mut adj: HashMap<[i32; 2], Vec<usize>> = HashMap::new();
    for (idx, &(a, _)) in segs.iter().enumerate() {
        adj.entry(a).or_default().push(idx);
    }

    let mut used = vec![false; segs.len()];
    let mut loops = Vec::new();
    for start in 0..segs.len() {
        if used[start] {
            continue;
        }
        let mut pts = Vec::new();
        let mut cur = start;
        let first_pt = segs[start].0;
        loop {
            used[cur] = true;
            let (a, b) = segs[cur];
            // 1 piksellik boş çerçeveyi geri al: (-0.5) ofseti piksel merkezine hizalar
            pts.push([a[0] as f64 * 0.5 - 0.5, a[1] as f64 * 0.5 - 0.5]);
            if b == first_pt {
                break;
            }
            let next_opt = adj
                .get(&b)
                .and_then(|list| list.iter().copied().find(|&ni| !used[ni]));
            let Some(ni) = next_opt else { break };
            cur = ni;
        }
        if pts.len() >= 4 {
            loops.push(pts);
        }
    }
    loops
}

fn taubin_closed(pts: &mut [[f64; 2]], iters: usize) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    let mut buf = vec![[0.0, 0.0]; n];
    for _ in 0..iters {
        for &factor in &[0.38_f64, -0.40_f64] {
            for i in 0..n {
                let p = pts[(i + n - 1) % n];
                let c = pts[i];
                let q = pts[(i + 1) % n];
                let avg_x = 0.5 * (p[0] + q[0]);
                let avg_y = 0.5 * (p[1] + q[1]);
                buf[i] = [c[0] + factor * (avg_x - c[0]), c[1] + factor * (avg_y - c[1])];
            }
            pts.copy_from_slice(&buf);
        }
    }
}

fn rdp_closed(pts: &[[f64; 2]], eps: f64) -> Vec<[f64; 2]> {
    if pts.len() <= 6 {
        return pts.to_vec();
    }
    fn rec(slice: &[[f64; 2]], eps: f64, out: &mut Vec<[f64; 2]>) {
        if slice.len() <= 2 {
            out.push(slice[0]);
            return;
        }
        let a = slice[0];
        let b = slice[slice.len() - 1];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let l2 = dx * dx + dy * dy;
        let mut max_d = -1.0_f64;
        let mut max_i = 0_usize;
        for (i, &p) in slice.iter().enumerate().take(slice.len() - 1).skip(1) {
            let d = if l2 < 1e-12 {
                (p[0] - a[0]).hypot(p[1] - a[1])
            } else {
                let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0);
                (p[0] - (a[0] + t * dx)).hypot(p[1] - (a[1] + t * dy))
            };
            if d > max_d {
                max_d = d;
                max_i = i;
            }
        }
        if max_d > eps {
            rec(&slice[..=max_i], eps, out);
            rec(&slice[max_i..], eps, out);
        } else {
            out.push(a);
        }
    }
    let mut ring = pts.to_vec();
    ring.push(pts[0]);
    let mut out = Vec::new();
    rec(&ring, eps, &mut out);
    if out.len() >= 3 {
        out
    } else {
        pts.to_vec()
    }
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut s = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        s += a[0] * b[1] - b[0] * a[1];
    }
    s * 0.5
}

fn point_in_poly(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (poly[i][0], poly[i][1]);
        let (xj, yj) = (poly[j][0], poly[j][1]);
        if ((yi > pt[1]) != (yj > pt[1]))
            && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi + 1e-18) + xi)
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// PNG/JPG görselden tek tıkla Sticker dış konturu + `Kiss-Cut` (beyaz kenarlık) + `Die-Cut` üretir.
pub fn extract_sticker_contours(req: &StickerContourRequest) -> Result<StickerContourResult, String> {
    if !req.target_width_mm.is_finite()
        || !req.target_height_mm.is_finite()
        || req.target_width_mm < 1.0
        || req.target_height_mm < 1.0
    {
        return Err("Görsel fiziksel boyutları en az 1×1 mm olmalıdır.".to_string());
    }

    let raw_full = load_rgba_image(&req.file_path)?;
    let raw = apply_crop_rgba(&raw_full, req.crop);
    let longest = raw.width().max(raw.height());
    let work = if longest > MAX_TRACE_DIM {
        let scale = MAX_TRACE_DIM as f64 / longest as f64;
        let nw = (raw.width() as f64 * scale).round().max(16.0) as u32;
        let nh = (raw.height() as f64 * scale).round().max(16.0) as u32;
        DynamicImage::ImageRgba8(raw).resize_exact(nw, nh, FilterType::Triangle).to_rgba8()
    } else {
        raw
    };

    let (raw_mask, used_alpha) = build_foreground_mask(&work, req.bg_threshold);
    let w = work.width() as usize;
    let h = work.height() as usize;
    let closed_mask = morph_close_3x3(&raw_mask, w, h);
    let raw_loops = extract_binary_contours(&closed_mask, w, h);

    if raw_loops.is_empty() {
        return Err("Görselde ayıklanabilir sticker nesnesi bulunamadı.".to_string());
    }

    let cx = req.target_x_mm + req.target_width_mm * 0.5;
    let cy = req.target_y_mm + req.target_height_mm * 0.5;
    let rad = req.rotation_deg.to_radians();
    let cos_r = rad.cos();
    let sin_r = rad.sin();
    let has_rot = req.rotation_deg.abs() > 1e-4;

    let mut world_loops: Vec<VectorSubpath> = Vec::new();
    for mut pts in raw_loops {
        for p in &mut pts {
            let u = (p[0] / w as f64).clamp(0.0, 1.0);
            let v = (p[1] / h as f64).clamp(0.0, 1.0);
            let mut wx = req.target_x_mm + u * req.target_width_mm;
            let mut wy = req.target_y_mm + (1.0 - v) * req.target_height_mm;
            if has_rot {
                let dx = wx - cx;
                let dy = wy - cy;
                wx = cx + dx * cos_r - dy * sin_r;
                wy = cy + dx * sin_r + dy * cos_r;
            }
            *p = [wx, wy];
        }
        taubin_closed(&mut pts, 4);
        let simp = rdp_closed(&pts, 0.15);
        if simp.len() >= 3 && signed_area(&simp).abs() >= 1.5 {
            world_loops.push(VectorSubpath {
                points: simp,
                closed: true,
                custom_start: false,
            });
        }
    }

    if world_loops.is_empty() {
        return Err("Sticker konturu gürültü filtresinden geçemedi (nesne çok küçük).".to_string());
    }

    // Dış siluet: başka bir konturun içinde kalan iç delikleri kaldır
    let outer: Vec<VectorSubpath> = if req.remove_holes && world_loops.len() >= 2 {
        world_loops
            .iter()
            .enumerate()
            .filter(|(i, sp)| {
                let sample_pt = sp.points[0];
                !world_loops.iter().enumerate().any(|(j, other)| {
                    j != *i
                        && signed_area(&other.points).abs() > signed_area(&sp.points).abs()
                        && point_in_poly(sample_pt, &other.points)
                })
            })
            .map(|(_, sp)| sp.clone())
            .collect()
    } else {
        world_loops
    };

    let border_mm = req.border_offset_mm.clamp(0.0, 20.0);
    let kiss_cut_paths = if border_mm > 0.05 {
        offset_vector_paths(&outer, border_mm, "round", true, false).unwrap_or_else(|_| outer.clone())
    } else {
        outer.clone()
    };

    let die_cut_paths = if req.die_cut_enabled {
        let total_off = border_mm + req.die_cut_extra_mm.clamp(0.5, 20.0);
        offset_vector_paths(&outer, total_off, "round", true, false).unwrap_or_default()
    } else {
        Vec::new()
    };

    let count = kiss_cut_paths.len();
    Ok(StickerContourResult {
        kiss_cut_paths,
        die_cut_paths,
        used_alpha,
        contour_count: count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn encode_data_url(img: &RgbaImage) -> String {
        let mut buf = std::io::Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(img.clone())
            .write_to(&mut buf, image::ImageFormat::Png)
            .expect("encode png");
        format!("data:image/png;base64,{}", BASE64_STD.encode(buf.into_inner()))
    }

    #[test]
    fn transparent_png_removes_inner_hole_and_adds_border_offset() {
        let mut img = RgbaImage::from_pixel(100, 100, Rgba([0, 0, 0, 0]));
        for y in 20..80 {
            for x in 20..80 {
                // İçte delik bırak
                if (40..60).contains(&x) && (40..60).contains(&y) {
                    continue;
                }
                img.put_pixel(x, y, Rgba([220, 40, 80, 255]));
            }
        }
        let res = extract_sticker_contours(&StickerContourRequest {
            file_path: encode_data_url(&img),
            target_x_mm: 0.0,
            target_y_mm: 0.0,
            target_width_mm: 50.0,
            target_height_mm: 50.0,
            rotation_deg: 0.0,
            bg_threshold: 235,
            border_offset_mm: 2.0,
            die_cut_enabled: true,
            die_cut_extra_mm: 2.0,
            remove_holes: true,
            crop: None,
        })
        .expect("sticker contour");

        assert!(res.used_alpha);
        assert_eq!(res.kiss_cut_paths.len(), 1);
        assert_eq!(res.die_cut_paths.len(), 1);
        let kiss_area = signed_area(&res.kiss_cut_paths[0].points).abs();
        let die_area = signed_area(&res.die_cut_paths[0].points).abs();
        assert!(die_area > kiss_area);
    }

    #[test]
    fn opaque_white_bg_preserves_interior_white_details() {
        let mut img = RgbaImage::from_pixel(100, 100, Rgba([255, 255, 255, 255]));
        for y in 20..80 {
            for x in 20..80 {
                // İçerde beyaz detay
                if (42..58).contains(&x) && (42..58).contains(&y) {
                    continue;
                }
                img.put_pixel(x, y, Rgba([20, 90, 200, 255]));
            }
        }
        let res = extract_sticker_contours(&StickerContourRequest {
            file_path: encode_data_url(&img),
            target_x_mm: 10.0,
            target_y_mm: 10.0,
            target_width_mm: 40.0,
            target_height_mm: 40.0,
            rotation_deg: 0.0,
            bg_threshold: 235,
            border_offset_mm: 0.0,
            die_cut_enabled: false,
            die_cut_extra_mm: 2.0,
            remove_holes: true,
            crop: None,
        })
        .expect("opaque sticker");

        assert!(!res.used_alpha);
        assert_eq!(res.kiss_cut_paths.len(), 1);
    }

    #[test]
    fn cropped_sticker_maps_contour_into_target_bounds() {
        let mut img = RgbaImage::from_pixel(100, 100, Rgba([0, 0, 0, 0]));
        // Sağ yarıda yer alan şekil (x: 55..95, y: 15..85)
        for y in 15..85 {
            for x in 55..95 {
                img.put_pixel(x, y, Rgba([30, 160, 80, 255]));
            }
        }
        let res = extract_sticker_contours(&StickerContourRequest {
            file_path: encode_data_url(&img),
            target_x_mm: 10.0,
            target_y_mm: 20.0,
            target_width_mm: 40.0,
            target_height_mm: 60.0,
            rotation_deg: 0.0,
            bg_threshold: 235,
            border_offset_mm: 0.0,
            die_cut_enabled: false,
            die_cut_extra_mm: 2.0,
            remove_holes: true,
            crop: Some(ImageCropRect {
                x: 0.5,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            }),
        })
        .expect("cropped sticker");

        assert!(res.used_alpha);
        assert_eq!(res.kiss_cut_paths.len(), 1);
        let pts = &res.kiss_cut_paths[0].points;
        let min_x = pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
        let max_x = pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
        assert!((10.0..=20.0).contains(&min_x), "min_x={min_x}");
        assert!((40.0..=50.5).contains(&max_x), "max_x={max_x}");
    }
}
