use serde::{Deserialize, Serialize};

use super::gcode_engine::{
    shape_layer_id, shape_to_polylines_with_flags, CanvasShape, LayerConfig, VectorSubpath,
};
use super::plotter_catalog::find_plotter_profile;
use super::vector_ops::{simplify_vector_paths, weld_shape_groups};

const SU_PER_MM: f64 = 20.0; // Silhouette native resolution: 1 SU = 0.05 mm
const REGMARK_Y_ORIGIN_OFFSET_MM: f64 = 0.0; // CAMEO 5 Alpha matlı (TG1) canlı kesimde doğrulanan TB123 Y orijin ofseti
const MATLESS_REGMARK_TOP_SEARCH_OFFSET_MM: f64 = 5.0; // TG0 (matsız) beslemede sensörün 5 mm aşağıda arama sapması
const MATLESS_REGMARK_Y_CUT_OFFSET_MM: f64 = 8.0; // TG0 (matsız) kesimde +8 mm aşağı Y telafisi (canlı kesimde doğrulandı)
const ETX: u8 = 0x03;
const MAX_GREEDY_PATHS: usize = 5000;
const ROLLER_STRIP_MM: f64 = 35.0;
const UNLOCKED_PARENT_BONUS_MM: f64 = 10.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteRegMarks {
    pub width_mm: f64,
    pub length_mm: f64,
    pub left_mm: f64,
    pub top_mm: f64,
    #[serde(default = "default_true")]
    pub auto_search: bool,
    /// `true`: Type 2 (4 köşe L-braket, `TB124` — CAMEO 5 Alpha / Pro MK II).
    #[serde(default)]
    pub quad: bool,
    #[serde(default)]
    pub mark_length_mm: Option<f64>,
    #[serde(default)]
    pub mark_thickness_mm: Option<f64>,
}

fn default_true() -> bool {
    true
}
fn default_model() -> String {
    "silhouette-cameo-5-alpha".to_string()
}
fn default_mat() -> String {
    "none".to_string()
}
fn default_cut_order() -> String {
    "roller".to_string()
}
fn default_force() -> u16 {
    10
}
fn default_speed() -> u16 {
    5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintCutCalibration {
    #[serde(default)]
    pub offset_x_mm: f64,
    #[serde(default)]
    pub offset_y_mm: f64,
    #[serde(default = "default_scale_pct")]
    pub scale_x_pct: f64,
    #[serde(default = "default_scale_pct")]
    pub scale_y_pct: f64,
}

fn default_scale_pct() -> f64 {
    100.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteJobRequest {
    #[serde(default = "default_model")]
    pub model_id: String,
    #[serde(default = "default_mat")]
    pub mat_id: String,
    pub media_width_mm: f64,
    pub media_height_mm: f64,
    #[serde(default = "default_force")]
    pub default_force: u16,
    #[serde(default = "default_speed")]
    pub default_speed: u16,
    #[serde(default = "default_cut_order")]
    pub cut_order: String, // "roller" | "speed" | "none"
    #[serde(default = "default_true")]
    pub interior_first: bool,
    #[serde(default)]
    pub mirror_horizontal: bool,
    #[serde(default)]
    pub weld_on_cut: bool,
    #[serde(default)]
    pub closed_overcut_mm: f64,
    #[serde(default)]
    pub line_overcut_mm: f64,
    #[serde(default)]
    pub track_enhancing: bool,
    #[serde(default)]
    pub regmarks: Option<SilhouetteRegMarks>,
    #[serde(default)]
    pub print_cal: Option<PrintCutCalibration>,
    pub shapes: Vec<CanvasShape>,
    pub layers: Vec<LayerConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteOperationPlan {
    pub layer_id: String,
    pub layer_name: String,
    pub tool_holder: u8,
    pub tool_kind: String,
    #[serde(default)]
    pub cut_action: String,
    pub autoblade_depth: i8,
    pub force: u16,
    pub speed: u16,
    pub passes: u32,
    pub path_count: usize,
    pub cut_length_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouettePreviewSegment {
    pub x1_mm: f64,
    pub y1_mm: f64,
    pub x2_mm: f64,
    pub y2_mm: f64,
    pub is_travel: bool,
    pub tool_holder: u8,
    pub layer_id: String,
    pub layer_name: String,
    pub color: String,
    pub pass_index: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteBuildResult {
    pub model_id: String,
    pub model_name: String,
    pub command_count: usize,
    pub byte_count: usize,
    pub path_count: usize,
    pub total_cut_length_mm: f64,
    pub total_travel_length_mm: f64,
    pub estimated_duration_sec: f64,
    pub media_width_mm: f64,
    pub media_height_mm: f64,
    pub regmark_points_mm: Vec<[f64; 2]>,
    pub preview_segments: Vec<SilhouettePreviewSegment>,
    pub operations: Vec<SilhouetteOperationPlan>,
    pub warnings: Vec<String>,
    pub preview_commands: Vec<String>,
    pub wait_regmark: bool,
    #[serde(skip_serializing)]
    pub raw_bytes: Vec<u8>,
}

fn mat_tg_code(mat_id: &str) -> &'static str {
    match mat_id {
        "12x12" => "TG1",
        "12x24" => "TG2",
        "8x12" | "8.5x12" => "TG3",
        "15x15" => "TG6",
        "24x24" => "TG9",
        _ => "TG0",
    }
}

fn is_non_blade_tool(tool_kind: &str) -> bool {
    matches!(tool_kind, "pen" | "heat-pen" | "emboss")
}

fn split_polyline_for_pop_out(
    pts: &[[f64; 2]],
    closed: bool,
    cut_mm: f64,
    skip_mm: f64,
) -> Vec<Vec<[f64; 2]>> {
    let cut_mm = cut_mm.clamp(1.0, 200.0);
    let skip_mm = skip_mm.clamp(0.2, 20.0);
    let mut src: Vec<[f64; 2]> = pts.to_vec();
    if closed && pts.len() >= 2 {
        let first = pts[0];
        let last = *pts.last().unwrap();
        if (last[0] - first[0]).hypot(last[1] - first[1]) > 1e-4 {
            src.push(first);
        }
    }
    if src.len() < 2 {
        return Vec::new();
    }

    let mut out: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut cutting = true;
    let mut remaining = cut_mm;
    let mut current: Vec<[f64; 2]> = vec![src[0]];

    for win in src.windows(2) {
        let mut p0 = win[0];
        let p1 = win[1];
        let mut dx = p1[0] - p0[0];
        let mut dy = p1[1] - p0[1];
        let mut seg_len = dx.hypot(dy);
        while seg_len > 1e-6 {
            if seg_len < remaining {
                remaining -= seg_len;
                if cutting {
                    current.push(p1);
                }
                break;
            } else {
                let t = (remaining / seg_len).min(1.0);
                let mid = [p0[0] + dx * t, p0[1] + dy * t];
                if cutting {
                    current.push(mid);
                    if current.len() >= 2 {
                        out.push(std::mem::take(&mut current));
                    } else {
                        current.clear();
                    }
                    cutting = false;
                    remaining = skip_mm;
                } else {
                    cutting = true;
                    remaining = cut_mm;
                    current.push(mid);
                }
                p0 = mid;
                dx = p1[0] - p0[0];
                dy = p1[1] - p0[1];
                seg_len = dx.hypot(dy);
            }
        }
    }

    if cutting && current.len() >= 2 {
        out.push(current);
    }
    if out.is_empty() && src.len() >= 2 {
        return vec![src];
    }
    out
}

fn sample_polyline_for_stipple(
    pts: &[[f64; 2]],
    closed: bool,
    spacing_mm: f64,
) -> Vec<Vec<[f64; 2]>> {
    let spacing_mm = spacing_mm.clamp(0.5, 25.0);
    let mut src: Vec<[f64; 2]> = pts.to_vec();
    if closed && pts.len() >= 2 {
        let first = pts[0];
        let last = *pts.last().unwrap();
        if (last[0] - first[0]).hypot(last[1] - first[1]) > 1e-4 {
            src.push(first);
        }
    }
    if src.is_empty() {
        return Vec::new();
    }

    let mut out: Vec<Vec<[f64; 2]>> = Vec::new();
    out.push(vec![src[0], [src[0][0] + 0.1, src[0][1]]]);
    let mut dist_to_next = spacing_mm;

    for win in src.windows(2) {
        let mut p0 = win[0];
        let p1 = win[1];
        let mut dx = p1[0] - p0[0];
        let mut dy = p1[1] - p0[1];
        let mut seg_len = dx.hypot(dy);
        while seg_len > 1e-6 && seg_len + 1e-6 >= dist_to_next {
            let t = (dist_to_next / seg_len).min(1.0);
            let p = [p0[0] + dx * t, p0[1] + dy * t];
            out.push(vec![p, [p[0] + 0.1, p[1]]]);
            p0 = p;
            dx = p1[0] - p0[0];
            dy = p1[1] - p0[1];
            seg_len = dx.hypot(dy);
            dist_to_next = spacing_mm;
        }
        dist_to_next = (dist_to_next - seg_len).max(0.0);
    }

    out
}

fn push_cmd(cmds: &mut Vec<String>, raw: &mut Vec<u8>, cmd: String) {
    raw.extend_from_slice(cmd.as_bytes());
    raw.push(ETX);
    cmds.push(cmd);
}

fn path_bbox(pts: &[[f64; 2]]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in pts {
        if p[0] < min_x {
            min_x = p[0];
        }
        if p[0] > max_x {
            max_x = p[0];
        }
        if p[1] < min_y {
            min_y = p[1];
        }
        if p[1] > max_y {
            max_y = p[1];
        }
    }
    (min_x, min_y, max_x, max_y)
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
        let hit = ((yi > pt[1]) != (yj > pt[1]))
            && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi + 1e-18) + xi);
        if hit {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn closest_path_entry(pts: &[[f64; 2]], closed: bool, cur: [f64; 2]) -> (f64, bool) {
    if pts.is_empty() {
        return (0.0, false);
    }
    let d_start = (pts[0][0] - cur[0]).hypot(pts[0][1] - cur[1]);
    if closed || pts.len() < 2 {
        return (d_start, false);
    }
    let last = pts[pts.len() - 1];
    let d_end = (last[0] - cur[0]).hypot(last[1] - cur[1]);
    if d_end + 1e-6 < d_start {
        (d_end, true)
    } else {
        (d_start, false)
    }
}

fn order_paths(
    paths: Vec<(Vec<[f64; 2]>, bool)>,
    media_height_mm: f64,
    cut_order: &str,
    interior_first: bool,
) -> Vec<(Vec<[f64; 2]>, bool)> {
    let n = paths.len();
    if n <= 1 {
        return paths;
    }

    if cut_order == "none" && !interior_first {
        return paths;
    }

    let bboxes: Vec<(f64, f64, f64, f64)> = paths.iter().map(|(pts, _)| path_bbox(pts)).collect();
    // feed_top: GP-GL'de üstten aşağı besleme ekseni (yüksek Y önce kesilir)
    let feed_top: Vec<f64> = bboxes
        .iter()
        .map(|b| (media_height_mm - b.3).max(0.0))
        .collect();
    let strip_idx: Vec<i64> = feed_top
        .iter()
        .map(|&ft| (ft / ROLLER_STRIP_MM).floor() as i64)
        .collect();

    // Çok yoğun dosyalarda (O(n log n)) yılan-şerit sıralaması kullan
    if n > MAX_GREEDY_PATHS && (cut_order == "roller" || cut_order == "speed") {
        let mut idxs: Vec<usize> = (0..n).collect();
        idxs.sort_by(|&a, &b| {
            strip_idx[a].cmp(&strip_idx[b]).then_with(|| {
                let ka = if strip_idx[a] % 2 == 0 {
                    bboxes[a].0
                } else {
                    -bboxes[a].2
                };
                let kb = if strip_idx[b] % 2 == 0 {
                    bboxes[b].0
                } else {
                    -bboxes[b].2
                };
                ka.partial_cmp(&kb).unwrap_or(std::cmp::Ordering::Equal)
            })
        });
        return idxs
            .into_iter()
            .map(|i| {
                let (mut pts, closed) = paths[i].clone();
                if !closed && pts.len() >= 2 {
                    let s = strip_idx[i];
                    let first_x = pts[0][0];
                    let last_x = pts[pts.len() - 1][0];
                    if (s % 2 == 0 && first_x > last_x) || (s % 2 != 0 && first_x < last_x) {
                        pts.reverse();
                    }
                }
                (pts, closed)
            })
            .collect();
    }

    let eff_order = if n > MAX_GREEDY_PATHS && cut_order == "speed" {
        "roller"
    } else {
        cut_order
    };

    // İç konturlar dış çerçeveden önce kesilir (Kahn bağımlılık sıralaması)
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut in_deg = vec![0_usize; n];

    if interior_first && n <= 2000 {
        for outer in 0..n {
            if !paths[outer].1 || paths[outer].0.len() < 3 {
                continue;
            }
            let ob = bboxes[outer];
            for inner in 0..n {
                if inner == outer || paths[inner].0.is_empty() {
                    continue;
                }
                let ib = bboxes[inner];
                let strict_box =
                    ib.0 > ob.0 + 1e-4 && ib.2 < ob.2 - 1e-4 && ib.1 > ob.1 + 1e-4 && ib.3 < ob.3 - 1e-4;
                if strict_box && point_in_poly(paths[inner].0[0], &paths[outer].0) {
                    children[inner].push(outer);
                    in_deg[outer] += 1;
                }
            }
        }
    }

    let mut placed = vec![false; n];
    let mut just_unlocked = vec![false; n];
    let mut out = Vec::with_capacity(n);
    let mut cur = [0.0, media_height_mm];

    while out.len() < n {
        let mut best: Option<(usize, bool)> = None;

        if eff_order == "none" {
            for i in 0..n {
                if !placed[i] && in_deg[i] == 0 {
                    best = Some((i, false));
                    break;
                }
            }
        } else if eff_order == "speed" {
            let mut best_score = f64::INFINITY;
            for i in 0..n {
                if placed[i] || in_deg[i] > 0 {
                    continue;
                }
                let (dist, rev) = closest_path_entry(&paths[i].0, paths[i].1, cur);
                let eff_dist = if just_unlocked[i] {
                    (dist - UNLOCKED_PARENT_BONUS_MM).max(0.0)
                } else {
                    dist
                };
                if eff_dist < best_score {
                    best_score = eff_dist;
                    best = Some((i, rev));
                }
            }
        } else {
            // "roller": Şeritli rulo optimizasyonu (yatay şeritte en yakın komşu)
            let mut min_strip = i64::MAX;
            for i in 0..n {
                if !placed[i] && in_deg[i] == 0 && strip_idx[i] < min_strip {
                    min_strip = strip_idx[i];
                }
            }
            let mut best_score = f64::INFINITY;
            for i in 0..n {
                if placed[i] || in_deg[i] > 0 || strip_idx[i] != min_strip {
                    continue;
                }
                let (dist, rev) = closest_path_entry(&paths[i].0, paths[i].1, cur);
                let eff_dist = if just_unlocked[i] {
                    (dist - UNLOCKED_PARENT_BONUS_MM).max(0.0)
                } else {
                    dist
                };
                if eff_dist < best_score {
                    best_score = eff_dist;
                    best = Some((i, rev));
                }
            }
        }

        // Döngü emniyeti
        let (idx, should_reverse) = best.unwrap_or_else(|| {
            let fallback = (0..n).find(|&i| !placed[i]).unwrap_or(0);
            (fallback, false)
        });
        placed[idx] = true;
        just_unlocked.fill(false);
        for &parent in &children[idx] {
            in_deg[parent] = in_deg[parent].saturating_sub(1);
            if in_deg[parent] == 0 && !placed[parent] {
                just_unlocked[parent] = true;
            }
        }

        let (mut pts, closed) = paths[idx].clone();
        if should_reverse && !closed && pts.len() >= 2 {
            pts.reverse();
        }
        if !pts.is_empty() {
            cur = if closed { pts[0] } else { pts[pts.len() - 1] };
        }
        out.push((pts, closed));
    }
    out
}

fn apply_closed_overcut(pts: &[ [f64; 2] ], overcut_mm: f64) -> Vec<[f64; 2]> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let mut out = pts.to_vec();
    out.push(pts[0]);
    if overcut_mm <= 1e-4 {
        return out;
    }
    let mut rem = overcut_mm;
    let n = pts.len();
    for i in 0..n {
        if rem <= 1e-4 {
            break;
        }
        let a = pts[i];
        let b = pts[(i + 1) % n];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = dx.hypot(dy);
        if len < 1e-6 {
            continue;
        }
        if len >= rem {
            let t = rem / len;
            out.push([a[0] + dx * t, a[1] + dy * t]);
            break;
        } else {
            out.push(b);
            rem -= len;
        }
    }
    out
}

fn apply_line_corner_overcut(pts: &[[f64; 2]], overcut_mm: f64) -> Vec<[f64; 2]> {
    if overcut_mm <= 1e-4 || pts.len() < 3 {
        return pts.to_vec();
    }
    let mut out = Vec::with_capacity(pts.len() + 4);
    out.push(pts[0]);
    for i in 1..pts.len() - 1 {
        let prev = pts[i - 1];
        let curr = pts[i];
        let next = pts[i + 1];
        out.push(curr);
        let v1x = curr[0] - prev[0];
        let v1y = curr[1] - prev[1];
        let v2x = next[0] - curr[0];
        let v2y = next[1] - curr[1];
        let l1 = v1x.hypot(v1y);
        let l2 = v2x.hypot(v2y);
        if l1 > 0.2 && l2 > 0.2 {
            let cos_a = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
            if cos_a.acos().to_degrees() >= 30.0 {
                let ux = v1x / l1;
                let uy = v1y / l1;
                out.push([curr[0] + ux * overcut_mm, curr[1] + uy * overcut_mm]);
                out.push(curr);
            }
        }
    }
    if let Some(&last) = pts.last() {
        out.push(last);
    }
    out
}

fn polyline_length_mm(pts: &[[f64; 2]]) -> f64 {
    pts.windows(2)
        .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
        .sum()
}

/// Silhouette CAMEO 3/4/5/Alpha ve Portrait 3/4 serisi için tam ETX-sonlandırmalı GP-GL akışı üretir.
pub fn build_silhouette_job(req: &SilhouetteJobRequest) -> Result<SilhouetteBuildResult, String> {
    let profile = find_plotter_profile(&req.model_id)
        .ok_or_else(|| format!("Bilinmeyen plotter modeli: '{}'", req.model_id))?;

    if !req.media_width_mm.is_finite()
        || !req.media_height_mm.is_finite()
        || req.media_width_mm < 20.0
        || req.media_height_mm < 20.0
    {
        return Err("Medya boyutları en az 20×20 mm olmalıdır.".to_string());
    }
    if req.media_width_mm > profile.cut_width_mm + 0.5 {
        return Err(format!(
            "Medya genişliği ({:.1} mm) {} sınırını ({:.1} mm) aşıyor.",
            req.media_width_mm, profile.name, profile.cut_width_mm
        ));
    }
    if req.media_height_mm > profile.cut_length_mm + 0.5 {
        return Err(format!(
            "Medya uzunluğu ({:.1} mm) {} sınırını ({:.1} mm) aşıyor.",
            req.media_height_mm, profile.name, profile.cut_length_mm
        ));
    }
    if req.mirror_horizontal && req.regmarks.is_some() {
        return Err(
            "Optik kayıt işaretleri (Print & Cut) etkinken kesimde yatay aynalama kullanılamaz."
                .to_string(),
        );
    }
    if let Some(rm) = &req.regmarks {
        if rm.quad && !profile.quad_regmarks {
            return Err(format!(
                "4-noktalı optik kayıt (TB124) {} tarafından desteklenmiyor (CAMEO 5 Alpha / Alpha Plus gerektirir).",
                profile.name
            ));
        }
    }

    let mut warnings = Vec::new();
    if req.mat_id == "es_mat" {
        warnings.push(
            "Elektrostatik Mat (ES Mat) seçildi: statik tutma anahtarını cihaz panelinden açtığınızdan emin olun (0.5 mm kalınlığa kadar).".to_string(),
        );
    }
    if req.mat_id == "none" {
        if let Some(rm) = &req.regmarks {
            let bottom_clearance = req.media_height_mm - (rm.top_mm + rm.length_mm);
            if bottom_clearance < 50.0 {
                warnings.push(format!(
                    "Matsız beslemede alt kayıt işareti kağıt alt kenarına {:.1} mm uzaklıkta (< 50 mm): tarama sırasında kağıt silindirlerden kaçabilir. Kesim matı kullanın veya alt işaret payını ≥ 55 mm / Kompakt İşaretler yapın.",
                    bottom_clearance.max(0.0)
                ));
            }
        }
    }

    let closed_overcut = req.closed_overcut_mm.clamp(0.0, 5.0);
    let line_overcut = req.line_overcut_mm.clamp(0.0, 2.0);
    let max_feed_su = (req.media_height_mm * SU_PER_MM).round() as i64;
    let max_right_su = (req.media_width_mm * SU_PER_MM).round() as i64;

    let mut cmds: Vec<String> = Vec::with_capacity(256);
    let mut raw: Vec<u8> = Vec::with_capacity(2048);

    // Silhouette CAMEO 4 / 5 / Alpha başlık dizisi (preamble)
    push_cmd(&mut cmds, &mut raw, mat_tg_code(&req.mat_id).to_string());
    push_cmd(&mut cmds, &mut raw, "FN0".to_string());
    push_cmd(&mut cmds, &mut raw, "TB50,0".to_string());
    push_cmd(&mut cmds, &mut raw, "\\0,0".to_string());
    push_cmd(&mut cmds, &mut raw, format!("Z{max_feed_su},{max_right_su}"));

    // Optik kayıt işaretleri (Print & Cut)
    let mut wait_regmark = false;
    if let Some(rm) = &req.regmarks {
        let w_su = (rm.width_mm.max(10.0) * SU_PER_MM).round() as i64;
        let l_su = (rm.length_mm.max(10.0) * SU_PER_MM).round() as i64;
        let left_su = (rm.left_mm.max(0.0) * SU_PER_MM).round() as i64;
        let search_top_mm = if req.mat_id == "none" {
            (rm.top_mm - MATLESS_REGMARK_TOP_SEARCH_OFFSET_MM).max(0.0)
        } else {
            rm.top_mm.max(0.0)
        };
        let top_su = (search_top_mm * SU_PER_MM).round() as i64;
        let arm_su = (rm.mark_length_mm.unwrap_or(15.0).clamp(5.0, 40.0) * SU_PER_MM).round() as i64;
        let thick_su = (rm.mark_thickness_mm.unwrap_or(0.6).clamp(0.3, 2.0) * SU_PER_MM).round() as i64;
        push_cmd(&mut cmds, &mut raw, "TB50,0".to_string());
        push_cmd(&mut cmds, &mut raw, "TB99".to_string());
        push_cmd(&mut cmds, &mut raw, "TB52,2".to_string());
        push_cmd(&mut cmds, &mut raw, format!("TB51,{arm_su}"));
        push_cmd(&mut cmds, &mut raw, format!("TB53,{thick_su}"));
        push_cmd(&mut cmds, &mut raw, "TB55,1".to_string());
        if rm.quad {
            push_cmd(
                &mut cmds,
                &mut raw,
                format!("TB124,{l_su},{w_su},{top_su},{left_su}"),
            );
            wait_regmark = true;
        } else if rm.auto_search {
            push_cmd(
                &mut cmds,
                &mut raw,
                format!("TB123,{l_su},{w_su},{top_su},{left_su}"),
            );
            wait_regmark = true;
        } else {
            push_cmd(&mut cmds, &mut raw, format!("TB23,{l_su},{w_su}"));
        }
    }

    let mut operations = Vec::new();
    let mut total_paths = 0_usize;
    let mut total_cut_len = 0.0_f64;
    let mut total_travel_len = 0.0_f64;
    let mut estimated_duration_sec = if wait_regmark { 6.0_f64 } else { 1.5_f64 };
    let mut cur_pos = [0.0_f64, 0.0_f64];
    let mut preview_segments: Vec<SilhouettePreviewSegment> = Vec::new();
    let regmark_points_mm: Vec<[f64; 2]> = if let Some(rm) = &req.regmarks {
        let mut pts = vec![
            [rm.left_mm, rm.top_mm],
            [rm.left_mm + rm.width_mm, rm.top_mm],
            [rm.left_mm, rm.top_mm + rm.length_mm],
        ];
        if rm.quad && profile.quad_regmarks {
            pts.push([rm.left_mm + rm.width_mm, rm.top_mm + rm.length_mm]);
        }
        pts
    } else {
        Vec::new()
    };

    for layer in &req.layers {
        if !layer.visible || !layer.output || layer.is_tool_layer {
            continue;
        }
        let mut raw_paths: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
        let mut shape_closed_groups: Vec<Vec<VectorSubpath>> = Vec::new();
        let mut open_items: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
        for shape in &req.shapes {
            if matches!(shape, CanvasShape::Image { .. }) || shape_layer_id(shape) != layer.id {
                continue;
            }
            let mut this_closed: Vec<VectorSubpath> = Vec::new();
            for (pts, closed, _is_ext) in shape_to_polylines_with_flags(shape) {
                if pts.len() >= 2 {
                    if req.weld_on_cut {
                        if closed && pts.len() >= 3 {
                            this_closed.push(VectorSubpath {
                                points: pts.clone(),
                                closed: true,
                                ..Default::default()
                            });
                        } else {
                            open_items.push((pts.clone(), false));
                        }
                    }
                    raw_paths.push((pts, closed));
                }
            }
            if req.weld_on_cut && !this_closed.is_empty() {
                shape_closed_groups.push(this_closed);
            }
        }
        if raw_paths.is_empty() {
            continue;
        }

        // Kesimde otomatik kaynaklama (Weld on Cut)
        if req.weld_on_cut {
            let total_closed: usize = shape_closed_groups.iter().map(|g| g.len()).sum();
            if (2..=MAX_GREEDY_PATHS).contains(&total_closed) {
                if let Ok(welded) = weld_shape_groups(&shape_closed_groups) {
                    if !welded.is_empty() {
                        raw_paths = welded
                            .into_iter()
                            .map(|sp| (sp.points, sp.closed))
                            .chain(open_items)
                            .collect();
                    }
                }
            }
        }

        // Yoğun taranmış sticker konturlarını 0.08 mm toleransla sadeleştir (118 KB -> ~10 KB)
        raw_paths = raw_paths
            .into_iter()
            .map(|(pts, closed)| {
                if pts.len() <= 4 {
                    (pts, closed)
                } else {
                    let sp = VectorSubpath {
                        points: pts,
                        closed,
                        ..Default::default()
                    };
                    let mut simp = simplify_vector_paths(&[sp], 0.08);
                    if let Some(s) = simp.pop() {
                        (s.points, s.closed)
                    } else {
                        (Vec::new(), closed)
                    }
                }
            })
            .filter(|(pts, _)| pts.len() >= 2)
            .collect();

        let ordered = order_paths(raw_paths, req.media_height_mm, &req.cut_order, req.interior_first);

        let holder = layer.vinyl_tool_holder.clamp(1, profile.tool_holders.max(1));
        let tool_kind = if layer.vinyl_tool_kind.trim().is_empty() {
            "autoblade".to_string()
        } else {
            layer.vinyl_tool_kind.clone()
        };
        let force_raw = if layer.vinyl_force > 0 {
            layer.vinyl_force
        } else {
            req.default_force
        };
        let speed_raw = if layer.vinyl_speed > 0 {
            layer.vinyl_speed
        } else {
            req.default_speed
        };
        let force = force_raw.clamp(profile.force_min.max(1), profile.force_max.max(1));
        let speed = speed_raw.clamp(1, profile.speed_steps_max.max(1));
        let passes = layer.passes.clamp(1, 10);
        let cut_action = match layer.vinyl_cut_action.trim().to_ascii_lowercase().as_str() {
            "pop_out" | "pop-out" | "popout" => "pop_out",
            "score" => "score",
            "sketch" => "sketch",
            "stipple" => "stipple",
            _ => "cut",
        };
        let non_blade = is_non_blade_tool(&tool_kind) || cut_action == "sketch";
        let disable_overcut = non_blade || matches!(cut_action, "pop_out" | "score" | "stipple");
        let fc_mode = if non_blade { 0 } else { 18 };
        let depth = layer.vinyl_autoblade_depth;

        if profile.tool_holders >= 2 {
            push_cmd(&mut cmds, &mut raw, format!("J{holder}"));
        }
        push_cmd(&mut cmds, &mut raw, format!("FX{force},{holder}"));
        push_cmd(&mut cmds, &mut raw, "TJ0".to_string());
        push_cmd(&mut cmds, &mut raw, format!("!{speed},{holder}"));
        push_cmd(&mut cmds, &mut raw, format!("FC0,1,{holder}"));
        push_cmd(&mut cmds, &mut raw, format!("FE0,{holder}"));
        push_cmd(&mut cmds, &mut raw, format!("FF1,0,{holder}"));
        push_cmd(&mut cmds, &mut raw, format!("FF1,1,{holder}"));
        push_cmd(&mut cmds, &mut raw, format!("FX{force},{holder}"));
        push_cmd(&mut cmds, &mut raw, "TJ3".to_string());
        push_cmd(&mut cmds, &mut raw, format!("FC{fc_mode},1,{holder}"));

        if holder == 1 && tool_kind == "autoblade" && depth >= 0 && cut_action != "sketch" {
            let clamped_depth = depth.clamp(0, 10);
            push_cmd(&mut cmds, &mut raw, format!("TF{clamped_depth},1"));
        }
        if req.track_enhancing && force >= 19 {
            push_cmd(&mut cmds, &mut raw, "FY0".to_string());
        }

        let mut expanded_paths: Vec<Vec<[f64; 2]>> = Vec::new();
        for (pts, closed) in &ordered {
            match cut_action {
                "pop_out" => {
                    let cut_mm = if layer.perforation_cut_mm > 0.0 {
                        layer.perforation_cut_mm
                    } else {
                        6.0
                    };
                    let skip_mm = if layer.perforation_skip_mm > 0.0 {
                        layer.perforation_skip_mm
                    } else {
                        0.8
                    };
                    expanded_paths.extend(split_polyline_for_pop_out(pts, *closed, cut_mm, skip_mm));
                }
                "stipple" => {
                    let spacing_mm = if layer.perforation_cut_mm > 0.0 {
                        layer.perforation_cut_mm
                    } else {
                        2.0
                    };
                    expanded_paths.extend(sample_polyline_for_stipple(pts, *closed, spacing_mm));
                }
                _ => {
                    let mut work = if *closed {
                        apply_closed_overcut(pts, if disable_overcut { 0.0 } else { closed_overcut })
                    } else {
                        pts.clone()
                    };
                    if !disable_overcut && line_overcut > 1e-4 {
                        work = apply_line_corner_overcut(&work, line_overcut);
                    }
                    if work.len() >= 2 {
                        expanded_paths.push(work);
                    }
                }
            }
        }

        let mut layer_cut_len = 0.0_f64;
        for raw_work in &expanded_paths {
            let mut work = raw_work.clone();
            if req.mirror_horizontal {
                for p in &mut work {
                    p[0] = req.media_width_mm - p[0];
                }
            }
            if req.regmarks.is_some() {
                if let Some(cal) = &req.print_cal {
                    let sx = if cal.scale_x_pct.is_finite() { cal.scale_x_pct / 100.0 } else { 1.0 };
                    let sy = if cal.scale_y_pct.is_finite() { cal.scale_y_pct / 100.0 } else { 1.0 };
                    let ox = if cal.offset_x_mm.is_finite() { cal.offset_x_mm } else { 0.0 };
                    let oy = if cal.offset_y_mm.is_finite() { cal.offset_y_mm } else { 0.0 };
                    let cx = req.media_width_mm * 0.5;
                    let cy = req.media_height_mm * 0.5;
                    for p in &mut work {
                        p[0] = cx + (p[0] - cx) * sx + ox;
                        p[1] = cy + (p[1] - cy) * sy - oy;
                    }
                }
            }

            let seg_len = polyline_length_mm(&work);
            layer_cut_len += seg_len * (passes as f64);

            let layer_color = if layer.color.trim().is_empty() {
                "#a855f7".to_string()
            } else {
                layer.color.clone()
            };
            let cut_speed_mm_s = 25.0 + (speed as f64) * 22.0;
            for pass_idx in 0..passes {
                for (pi, &[x_mm, y_mm]) in work.iter().enumerate() {
                    let page_y_mm = req.media_height_mm - y_mm;
                    let page_x_mm = x_mm;
                    let page_feed_su = (page_y_mm * SU_PER_MM).round() as i64;
                    let page_right_su = (page_x_mm * SU_PER_MM).round() as i64;
                    if page_feed_su < -10
                        || page_right_su < -10
                        || page_feed_su > max_feed_su + 10
                        || page_right_su > max_right_su + 10
                    {
                        return Err(format!(
                            "Tasarım medya/mat sınırlarını aşıyor ({:.1}, {:.1} mm). Medya boyutu: {:.1}×{:.1} mm.",
                            x_mm, y_mm, req.media_width_mm, req.media_height_mm
                        ));
                    }
                    let (cmd_feed_mm, cmd_right_mm) = if let Some(rm) = &req.regmarks {
                        // CAMEO 5 Alpha TB52,2 + TB123 sonrası Y orijin kaydırması (canlı kesimde doğrulandı)
                        let matless_y_comp = if req.mat_id == "none" {
                            MATLESS_REGMARK_Y_CUT_OFFSET_MM
                        } else {
                            0.0
                        };
                        (
                            page_y_mm - (rm.top_mm + REGMARK_Y_ORIGIN_OFFSET_MM) + matless_y_comp,
                            page_x_mm - rm.left_mm,
                        )
                    } else {
                        (page_y_mm, page_x_mm)
                    };
                    let f_clamped = (cmd_feed_mm * SU_PER_MM).round().clamp(0.0, max_feed_su as f64) as i64;
                    let r_clamped = (cmd_right_mm * SU_PER_MM).round().clamp(0.0, max_right_su as f64) as i64;
                    let verb = if pi == 0 { 'M' } else { 'D' };
                    push_cmd(&mut cmds, &mut raw, format!("{verb}{f_clamped},{r_clamped}"));

                    let nx = (page_right_su.clamp(0, max_right_su)) as f64 / SU_PER_MM;
                    let ny = (page_feed_su.clamp(0, max_feed_su)) as f64 / SU_PER_MM;
                    let dist = (nx - cur_pos[0]).hypot(ny - cur_pos[1]);
                    if dist > 1e-3 {
                        let is_travel = pi == 0;
                        if is_travel {
                            total_travel_len += dist;
                            estimated_duration_sec += dist / 220.0;
                        } else {
                            estimated_duration_sec += dist / cut_speed_mm_s;
                        }
                        preview_segments.push(SilhouettePreviewSegment {
                            x1_mm: (cur_pos[0] * 100.0).round() / 100.0,
                            y1_mm: (cur_pos[1] * 100.0).round() / 100.0,
                            x2_mm: (nx * 100.0).round() / 100.0,
                            y2_mm: (ny * 100.0).round() / 100.0,
                            is_travel,
                            tool_holder: holder,
                            layer_id: layer.id.clone(),
                            layer_name: layer.name.clone(),
                            color: layer_color.clone(),
                            pass_index: pass_idx,
                        });
                    }
                    cur_pos = [nx, ny];
                }
            }
        }

        total_paths += expanded_paths.len();
        total_cut_len += layer_cut_len;
        operations.push(SilhouetteOperationPlan {
            layer_id: layer.id.clone(),
            layer_name: layer.name.clone(),
            tool_holder: holder,
            tool_kind,
            cut_action: cut_action.to_string(),
            autoblade_depth: depth,
            force,
            speed,
            passes,
            path_count: expanded_paths.len(),
            cut_length_mm: (layer_cut_len * 100.0).round() / 100.0,
        });
    }

    if total_paths == 0 {
        return Err("Gönderilecek görünür ve çıktıya açık vektör şekil bulunamadı.".to_string());
    }

    // İş sonunda başlığı medya başına/önüne (origin) park et
    push_cmd(&mut cmds, &mut raw, "M0,0".to_string());
    push_cmd(&mut cmds, &mut raw, "SO0".to_string());

    let preview_limit = 80;
    let preview_commands = cmds.iter().take(preview_limit).cloned().collect();

    Ok(SilhouetteBuildResult {
        model_id: profile.id,
        model_name: profile.name,
        command_count: cmds.len(),
        byte_count: raw.len(),
        path_count: total_paths,
        total_cut_length_mm: (total_cut_len * 100.0).round() / 100.0,
        total_travel_length_mm: (total_travel_len * 100.0).round() / 100.0,
        estimated_duration_sec: (estimated_duration_sec * 100.0).round() / 100.0,
        media_width_mm: req.media_width_mm,
        media_height_mm: req.media_height_mm,
        regmark_points_mm,
        preview_segments,
        operations,
        warnings,
        preview_commands,
        wait_regmark,
        raw_bytes: raw,
    })
}

/// İlk donanım doğrulaması için güvenli kalem / bıçaksız 20×20 mm L-köşesi + 10×10 mm kare testi.
/// `FC0` (kalem modu), `FX1` (en düşük basınç), `Depth 0` kullanır.
pub fn build_safe_calibration_test_job(
    model_id: &str,
    mat_id: &str,
    media_width_mm: f64,
    media_height_mm: f64,
) -> Result<SilhouetteBuildResult, String> {
    let layer = LayerConfig {
        id: "layer-cal-test".to_string(),
        name: "Güvenli Kalibrasyon (Kalem)".to_string(),
        vinyl_tool_holder: 1,
        vinyl_tool_kind: "pen".to_string(),
        vinyl_autoblade_depth: 0,
        vinyl_force: 1,
        vinyl_speed: 4,
        passes: 1,
        ..Default::default()
    };

    // GP-GL'de feed=0 medya önü/üstü olduğundan testi ön-sol kenarın 25–45 mm içine yerleştir
    let base_y = (media_height_mm - 45.0).max(5.0);
    let shapes = vec![
        // Asimetrik L işareti (eksen yönünü ve aynalanmayı net gösterir)
        CanvasShape::Vector {
            id: "cal-l".to_string(),
            layer_id: "layer-cal-test".to_string(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 20.0,
            y: base_y,
            width: 20.0,
            height: 20.0,
            orig_width: 20.0,
            orig_height: 20.0,
            rotation: 0.0,
            paths: vec![VectorSubpath {
                points: vec![[0.0, 20.0], [0.0, 0.0], [20.0, 0.0]],
                closed: false,
                custom_start: false,
            }],
            fill_style: None,
        },
        // 10×10 mm ölçek doğrulama karesi
        CanvasShape::Rect {
            id: "cal-sq".to_string(),
            layer_id: "layer-cal-test".to_string(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 25.0,
            y: base_y + 5.0,
            width: 10.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        },
    ];

    build_silhouette_job(&SilhouetteJobRequest {
        model_id: model_id.to_string(),
        mat_id: mat_id.to_string(),
        media_width_mm,
        media_height_mm,
        default_force: 1,
        default_speed: 4,
        cut_order: "none".to_string(),
        interior_first: true,
        mirror_horizontal: false,
        weld_on_cut: false,
        closed_overcut_mm: 0.0,
        line_overcut_mm: 0.0,
        track_enhancing: false,
        regmarks: None,
        print_cal: None,
        shapes,
        layers: vec![layer],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect_shape(id: &str, layer_id: &str, x: f64, y: f64, w: f64, h: f64) -> CanvasShape {
        CanvasShape::Rect {
            id: id.into(),
            layer_id: layer_id.into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x,
            y,
            width: w,
            height: h,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        }
    }

    #[test]
    fn cameo5_alpha_emits_force40_autoblade_dual_tool_and_etx_framing() {
        let l1 = LayerConfig {
            id: "l1".into(),
            vinyl_tool_holder: 1,
            vinyl_tool_kind: "autoblade".into(),
            vinyl_autoblade_depth: 3,
            vinyl_force: 40,
            vinyl_speed: 12,
            ..Default::default()
        };

        let l2 = LayerConfig {
            id: "l2".into(),
            vinyl_tool_holder: 2,
            vinyl_tool_kind: "pen".into(),
            vinyl_force: 8,
            vinyl_speed: 20,
            ..Default::default()
        };

        let res = build_silhouette_job(&SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 304.8,
            media_height_mm: 304.8,
            default_force: 10,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: true,
            regmarks: None,
            print_cal: None,
            shapes: vec![
                rect_shape("s1", "l1", 10.0, 10.0, 20.0, 20.0),
                rect_shape("s2", "l2", 40.0, 10.0, 20.0, 20.0),
            ],
            layers: vec![l1, l2],
        })
        .expect("cameo5 alpha build");

        assert!(res.raw_bytes.ends_with(&[ETX]));
        assert!(res.preview_commands.iter().any(|c| c == "TG1"));
        assert!(res.preview_commands.iter().any(|c| c == "J1"));
        assert!(res.preview_commands.iter().any(|c| c == "J2"));
        assert!(res.preview_commands.iter().any(|c| c == "FX40,1"));
        assert!(res.preview_commands.iter().any(|c| c == "TF3,1"));
        assert!(res.preview_commands.iter().any(|c| c == "FY0"));
        assert!(res.preview_commands.iter().any(|c| c == "FC18,1,1"));
        assert!(res.preview_commands.iter().any(|c| c == "FC0,1,2"));
    }

    #[test]
    fn quad_regmarks_allowed_only_on_cameo5_alpha() {
        let rm = Some(SilhouetteRegMarks {
            width_mm: 180.0,
            length_mm: 240.0,
            left_mm: 12.0,
            top_mm: 12.0,
            auto_search: true,
            quad: true,
            mark_length_mm: None,
            mark_thickness_mm: None,
        });
        let req_alpha = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: rm.clone(),
            print_cal: None,
            shapes: vec![rect_shape("s1", "layer-cut", 20.0, 20.0, 30.0, 30.0)],
            layers: vec![LayerConfig::default()],
        };
        let ok = build_silhouette_job(&req_alpha).expect("alpha quad");
        assert!(ok.wait_regmark);
        assert!(ok.preview_commands.iter().any(|c| c.starts_with("TB124,")));

        let mut req_c5 = req_alpha;
        req_c5.model_id = "silhouette-cameo-5".into();
        let err = build_silhouette_job(&req_c5).expect_err("cameo5 must reject quad");
        assert!(err.contains("TB124"));
    }

    #[test]
    fn matless_regmark_applies_top_search_offset() {
        let base_rm = Some(SilhouetteRegMarks {
            left_mm: 12.0,
            top_mm: 12.0,
            width_mm: 186.0,
            length_mm: 120.0,
            auto_search: true,
            quad: false,
            mark_length_mm: None,
            mark_thickness_mm: None,
        });
        let mat_job = build_silhouette_job(&SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: base_rm.clone(),
            print_cal: None,
            shapes: vec![rect_shape("s1", "layer-cut", 20.0, 200.0, 30.0, 30.0)],
            layers: vec![LayerConfig::default()],
        })
        .expect("mat job");
        assert!(mat_job.preview_commands.iter().any(|c| c == "TB123,2400,3720,240,240"));

        let matless_job = build_silhouette_job(&SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "none".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: base_rm,
            print_cal: None,
            shapes: vec![rect_shape("s1", "layer-cut", 20.0, 200.0, 30.0, 30.0)],
            layers: vec![LayerConfig::default()],
        })
        .expect("matless job");
        assert!(matless_job.preview_commands.iter().any(|c| c == "TB123,2400,3720,140,240"));
        let parse_first_move_feed = |cmds: &[String]| -> i64 {
            cmds.iter()
                .find(|c| c.starts_with('M') && *c != "M0,0")
                .and_then(|c| c[1..].split(',').next())
                .and_then(|s| s.parse::<i64>().ok())
                .expect("first M move")
        };
        assert_eq!(
            parse_first_move_feed(&matless_job.preview_commands),
            parse_first_move_feed(&mat_job.preview_commands) + 160
        );
    }

    #[test]
    fn mirror_is_refused_when_regmarks_are_active() {
        let res = build_silhouette_job(&SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "none".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: true,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: Some(SilhouetteRegMarks {
                width_mm: 180.0,
                length_mm: 250.0,
                left_mm: 10.0,
                top_mm: 10.0,
                auto_search: true,
                quad: false,
                mark_length_mm: None,
                mark_thickness_mm: None,
            }),
            print_cal: None,
            shapes: vec![rect_shape("s1", "layer-cut", 20.0, 20.0, 20.0, 20.0)],
            layers: vec![LayerConfig::default()],
        });
        assert!(res.is_err());
    }

    #[test]
    fn interior_contours_are_cut_before_outer_enclosing_square() {
        let outer = vec![[0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0]];
        let inner = vec![[10.0, 10.0], [30.0, 10.0], [30.0, 30.0], [10.0, 30.0]];
        let ordered = order_paths(vec![(outer, true), (inner, true)], 100.0, "roller", true);
        assert_eq!(ordered[0].0[0], [10.0, 10.0]);
    }

    #[test]
    fn roller_order_avoids_left_right_zigzag_within_horizontal_band() {
        let mk_sq = |x: f64, y: f64| {
            (
                vec![[x, y], [x + 10.0, y], [x + 10.0, y + 10.0], [x, y + 10.0]],
                true,
            )
        };
        let ordered = order_paths(
            vec![
                mk_sq(10.0, 80.0),
                mk_sq(190.0, 79.7),
                mk_sq(50.0, 79.9),
                mk_sq(140.0, 79.8),
            ],
            100.0,
            "roller",
            true,
        );
        let xs: Vec<i32> = ordered.iter().map(|(pts, _)| pts[0][0].round() as i32).collect();
        assert_eq!(xs, vec![10, 50, 140, 190]);
    }

    #[test]
    fn open_paths_reverse_bidirectionally_to_reduce_travel() {
        let p1 = (vec![[10.0, 80.0], [90.0, 80.0]], false);
        let p2 = (vec![[10.0, 76.0], [90.0, 76.0]], false);
        let ordered = order_paths(vec![p1, p2], 100.0, "speed", false);
        assert_eq!(ordered[0].0, vec![[10.0, 80.0], [90.0, 80.0]]);
        assert_eq!(ordered[1].0, vec![[90.0, 76.0], [10.0, 76.0]]);
    }

    #[test]
    fn roller_order_snakes_between_strips_without_jumping_back() {
        let mk_sq = |x: f64, y: f64| {
            (
                vec![[x, y], [x + 10.0, y], [x + 10.0, y + 10.0], [x, y + 10.0]],
                true,
            )
        };
        let ordered = order_paths(
            vec![
                mk_sq(10.0, 90.0),
                mk_sq(150.0, 90.0),
                mk_sq(10.0, 30.0),
                mk_sq(150.0, 30.0),
            ],
            110.0,
            "roller",
            true,
        );
        let visits: Vec<(i32, i32)> = ordered
            .iter()
            .map(|(pts, _)| (pts[0][0].round() as i32, pts[0][1].round() as i32))
            .collect();
        assert_eq!(visits, vec![(10, 90), (150, 90), (150, 30), (10, 30)]);
    }

    #[test]
    fn closed_overcut_extends_contour_past_start() {
        let sq = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let plain = apply_closed_overcut(&sq, 0.0);
        let over = apply_closed_overcut(&sq, 1.5);
        assert!(polyline_length_mm(&over) > polyline_length_mm(&plain) + 1.4);
    }

    #[test]
    fn weld_on_cut_merges_two_overlapping_rects_into_single_path() {
        let layer = LayerConfig {
            id: "l1".into(),
            name: "Kesim".into(),
            color: "#EF4444".into(),
            mode: "line".into(),
            visible: true,
            output: true,
            passes: 1,
            vinyl_tool_holder: 1,
            vinyl_tool_kind: "autoblade".into(),
            vinyl_force: 12,
            vinyl_speed: 5,
            ..Default::default()
        };
        let req = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 304.8,
            media_height_mm: 304.8,
            default_force: 12,
            default_speed: 5,
            cut_order: "roller".into(),
            interior_first: true,
            mirror_horizontal: false,
            weld_on_cut: true,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: None,
            print_cal: None,
            shapes: vec![
                rect_shape("r1", "l1", 10.0, 10.0, 20.0, 20.0),
                rect_shape("r2", "l1", 20.0, 10.0, 20.0, 20.0),
            ],
            layers: vec![layer],
        };
        let res = build_silhouette_job(&req).expect("weld on cut");
        assert_eq!(res.path_count, 1, "expected single welded path, got {}", res.path_count);
        assert!(
            (res.total_cut_length_mm - 100.0).abs() < 0.5,
            "expected 30x20 perimeter 100mm, got {}",
            res.total_cut_length_mm
        );
    }

    #[test]
    fn safe_calibration_test_uses_pen_mode_and_force_one() {
        let res = build_safe_calibration_test_job("silhouette-cameo-5-alpha", "12x12", 304.8, 304.8)
            .expect("cal test");
        assert!(res.preview_commands.iter().any(|c| c == "FC0,1,1"));
        assert!(res.preview_commands.iter().any(|c| c == "FX1,1"));
        let raw_str = String::from_utf8_lossy(&res.raw_bytes);
        assert!(
            raw_str.ends_with("M0,0\u{3}SO0\u{3}"),
            "expected job to return to M0,0 before SO0, got tail: {:?}",
            &raw_str[raw_str.len().saturating_sub(24)..]
        );
        for seg in &res.preview_segments {
            assert!(
                seg.y1_mm <= 55.0 && seg.y2_mm <= 55.0,
                "calibration test segment exceeded 55mm from front edge: ({}, {}) -> ({}, {})",
                seg.x1_mm,
                seg.y1_mm,
                seg.x2_mm,
                seg.y2_mm
            );
        }
    }

    #[test]
    fn print_cut_calibration_shifts_gpgl_coordinates_precisely() {
        let base_req = |cal| SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "none".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: Some(SilhouetteRegMarks {
                width_mm: 186.0,
                length_mm: 273.0,
                left_mm: 12.0,
                top_mm: 12.0,
                auto_search: true,
                quad: true,
                mark_length_mm: None,
                mark_thickness_mm: None,
            }),
            print_cal: cal,
            shapes: vec![rect_shape("s1", "layer-cut", 50.0, 50.0, 20.0, 20.0)],
            layers: vec![LayerConfig::default()],
        };
        let b = build_silhouette_job(&base_req(None)).expect("base");
        let s = build_silhouette_job(&base_req(Some(PrintCutCalibration {
            offset_x_mm: 1.5,
            offset_y_mm: 2.0,
            scale_x_pct: 100.0,
            scale_y_pct: 100.0,
        })))
        .expect("shifted");
        let first_m = |cmds: &[String]| cmds.iter().find(|c| c.starts_with('M')).unwrap().clone();
        // Shape at (50, 50) on 210x297 -> page (50, 247); shifted by regmark origin (12, 12) + matless +8 mm -> (38, 243) mm = (4860, 760) SU
        assert_eq!(first_m(&b.preview_commands), "M4860,760");
        assert_ne!(first_m(&b.preview_commands), first_m(&s.preview_commands));
        assert!(b.preview_commands.iter().any(|c| c == "TB51,300"));
        assert!(b.preview_commands.iter().any(|c| c == "TB53,12"));
        assert_eq!(b.regmark_points_mm.len(), 4);
        assert!(b.preview_segments.iter().any(|sg| sg.is_travel));
        assert!(b.preview_segments.iter().any(|sg| !sg.is_travel));
        assert!(b.estimated_duration_sec > 0.0);
    }

    #[test]
    fn simplifies_dense_sticker_contours_while_keeping_accuracy() {
        let n = 360_usize;
        let pts: Vec<[f64; 2]> = (0..n)
            .map(|i| {
                let a = (i as f64) * std::f64::consts::TAU / (n as f64);
                [50.0 + 20.0 * a.cos(), 50.0 + 20.0 * a.sin()]
            })
            .collect();
        let req = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: None,
            print_cal: None,
            shapes: vec![CanvasShape::Vector {
                id: "dense-circle".into(),
                layer_id: "layer-cut".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: Vec::new(),
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 100.0,
                orig_width: 100.0,
                orig_height: 100.0,
                rotation: 0.0,
                paths: vec![VectorSubpath {
                    points: pts,
                    closed: true,
                    custom_start: false,
                }],
                fill_style: None,
            }],
            layers: vec![LayerConfig::default()],
        };
        let res = build_silhouette_job(&req).expect("dense contour build");
        assert!(
            res.command_count < 120,
            "expected simplified command count < 120, got {}",
            res.command_count
        );
        assert!(res.preview_segments.len() >= 16);
    }

    #[test]
    fn pop_out_splits_polyline_into_bridged_segments() {
        let layer = LayerConfig {
            id: "layer-pop".into(),
            vinyl_cut_action: "pop_out".into(),
            perforation_cut_mm: 6.0,
            perforation_skip_mm: 2.0,
            ..Default::default()
        };
        let req = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "none".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 1.0,
            line_overcut_mm: 1.0,
            track_enhancing: false,
            regmarks: None,
            print_cal: None,
            shapes: vec![CanvasShape::Vector {
                id: "line40".into(),
                layer_id: "layer-pop".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: Vec::new(),
                x: 10.0,
                y: 10.0,
                width: 40.0,
                height: 0.0,
                orig_width: 40.0,
                orig_height: 0.0,
                rotation: 0.0,
                paths: vec![VectorSubpath {
                    points: vec![[0.0, 0.0], [40.0, 0.0]],
                    closed: false,
                    custom_start: false,
                }],
                fill_style: None,
            }],
            layers: vec![layer],
        };
        let res = build_silhouette_job(&req).expect("pop_out build");
        assert_eq!(res.path_count, 5);
        assert_eq!(res.operations[0].cut_action, "pop_out");
        assert!(
            res.total_cut_length_mm < 35.0,
            "expected bridged cut length < 35.0 mm, got {}",
            res.total_cut_length_mm
        );
        let travel_count = res.preview_segments.iter().filter(|s| s.is_travel).count();
        assert!(travel_count >= 5, "expected travel jumps between bridges, got {travel_count}");
    }

    #[test]
    fn stipple_emits_dot_segments() {
        let layer = LayerConfig {
            id: "layer-stip".into(),
            vinyl_cut_action: "stipple".into(),
            perforation_cut_mm: 5.0,
            ..Default::default()
        };
        let req = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "none".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: None,
            print_cal: None,
            shapes: vec![CanvasShape::Vector {
                id: "line20".into(),
                layer_id: "layer-stip".into(),
                group_id: None,
                cut_priority: 0,
                power_scale: 100.0,
                manual_tabs: Vec::new(),
                x: 10.0,
                y: 10.0,
                width: 20.0,
                height: 0.0,
                orig_width: 20.0,
                orig_height: 0.0,
                rotation: 0.0,
                paths: vec![VectorSubpath {
                    points: vec![[0.0, 0.0], [20.0, 0.0]],
                    closed: false,
                    custom_start: false,
                }],
                fill_style: None,
            }],
            layers: vec![layer],
        };
        let res = build_silhouette_job(&req).expect("stipple build");
        assert_eq!(res.path_count, 5);
        assert_eq!(res.operations[0].cut_action, "stipple");
    }

    #[test]
    fn sketch_action_forces_fc0_and_skips_autoblade_tf() {
        let layer = LayerConfig {
            id: "layer-sketch".into(),
            vinyl_tool_holder: 1,
            vinyl_tool_kind: "autoblade".into(),
            vinyl_cut_action: "sketch".into(),
            vinyl_autoblade_depth: 3,
            vinyl_force: 10,
            vinyl_speed: 5,
            ..Default::default()
        };
        let req = SilhouetteJobRequest {
            model_id: "silhouette-cameo-5-alpha".into(),
            mat_id: "12x12".into(),
            media_width_mm: 210.0,
            media_height_mm: 297.0,
            default_force: 10,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: None,
            print_cal: None,
            shapes: vec![rect_shape("s1", "layer-sketch", 20.0, 20.0, 20.0, 20.0)],
            layers: vec![layer],
        };
        let res = build_silhouette_job(&req).expect("sketch build");
        assert!(res.preview_commands.iter().any(|c| c == "FC0,1,1"));
        assert!(!res.preview_commands.iter().any(|c| c.starts_with("TF")));
        assert_eq!(res.operations[0].cut_action, "sketch");
    }
}
