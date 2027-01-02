use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::stroke::offset::StrokeOffset;
use i_overlay::mesh::float::style::{LineCap, LineJoin, OutlineStyle, StrokeStyle};
use serde::{Deserialize, Serialize};

use super::gcode_engine::VectorSubpath;

type Pt = [f64; 2];
type Contour = Vec<Pt>;
type Shape2D = Vec<Contour>;
type Shapes2D = Vec<Shape2D>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BooleanAssistantResult {
    pub union: Vec<VectorSubpath>,
    pub subtract: Vec<VectorSubpath>,
    pub subtract_ba: Vec<VectorSubpath>,
    pub intersect: Vec<VectorSubpath>,
    pub xor: Vec<VectorSubpath>,
}

fn signed_area(pts: &[Pt]) -> f64 {
    let mut sum = 0.0;
    let n = pts.len();
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

fn clean_closed_contour(mut pts: Contour) -> Option<Contour> {
    if pts.len() > 2 {
        let first = pts[0];
        let last = pts[pts.len() - 1];
        if (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-6 {
            pts.pop();
        }
    }
    if pts.len() < 3 || signed_area(&pts).abs() < 1e-6 {
        return None;
    }
    Some(pts)
}

fn subpaths_to_shapes(paths: &[VectorSubpath]) -> Shapes2D {
    let mut shapes = Vec::new();
    for sub in paths {
        if sub.points.len() >= 3 {
            if let Some(c) = clean_closed_contour(sub.points.clone()) {
                shapes.push(vec![c]);
            }
        }
    }
    shapes
}

fn contour_bbox(pts: &[Pt]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[x, y] in pts {
        if x < min_x { min_x = x; }
        if y < min_y { min_y = y; }
        if x > max_x { max_x = x; }
        if y > max_y { max_y = y; }
    }
    (min_x, min_y, max_x, max_y)
}

fn point_in_contour(p: Pt, poly: &[Pt]) -> bool {
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let yi = poly[i][1];
        let yj = poly[j][1];
        if (yi > p[1]) != (yj > p[1]) {
            let x_int = (poly[j][0] - poly[i][0]) * (p[1] - yi) / (yj - yi) + poly[i][0];
            if p[0] < x_int {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

fn contour_strictly_inside(
    inner: &[Pt],
    ib: (f64, f64, f64, f64),
    inner_abs_area: f64,
    outer: &[Pt],
    ob: (f64, f64, f64, f64),
    outer_abs_area: f64,
) -> bool {
    if inner_abs_area + 1e-4 >= outer_abs_area {
        return false;
    }
    if !(ib.0 > ob.0 + 1e-6 && ib.2 < ob.2 - 1e-6 && ib.1 > ob.1 + 1e-6 && ib.3 < ob.3 - 1e-6) {
        return false;
    }
    inner.iter().all(|&pt| point_in_contour(pt, outer))
}

fn subpaths_to_oriented_shapes(paths: &[VectorSubpath]) -> Shapes2D {
    let cleaned: Vec<Contour> = paths
        .iter()
        .filter(|sub| sub.points.len() >= 3)
        .filter_map(|sub| clean_closed_contour(sub.points.clone()))
        .collect();
    let n = cleaned.len();
    if n == 0 {
        return Vec::new();
    }
    let meta: Vec<((f64, f64, f64, f64), f64)> = cleaned
        .iter()
        .map(|c| (contour_bbox(c), signed_area(c)))
        .collect();

    let depths: Vec<usize> = if n <= 2000 {
        (0..n)
            .map(|i| {
                let (ib, i_area) = meta[i];
                let i_abs = i_area.abs();
                let mut depth = 0_usize;
                for j in 0..n {
                    if i == j {
                        continue;
                    }
                    let (ob, o_area) = meta[j];
                    if contour_strictly_inside(&cleaned[i], ib, i_abs, &cleaned[j], ob, o_area.abs()) {
                        depth += 1;
                    }
                }
                depth
            })
            .collect()
    } else {
        vec![0; n]
    };

    let mut shapes = Vec::with_capacity(n);
    for (i, mut c) in cleaned.into_iter().enumerate() {
        let area = meta[i].1;
        let should_be_ccw = depths[i].is_multiple_of(2);
        if (should_be_ccw && area < 0.0) || (!should_be_ccw && area > 0.0) {
            c.reverse();
        }
        shapes.push(vec![c]);
    }
    shapes
}

pub fn weld_shape_groups(groups: &[Vec<VectorSubpath>]) -> Result<Vec<VectorSubpath>, String> {
    let mut all_shapes: Shapes2D = Vec::new();
    for group in groups {
        all_shapes.extend(subpaths_to_oriented_shapes(group));
    }
    if all_shapes.is_empty() {
        return Ok(Vec::new());
    }
    let empty: Shapes2D = Vec::new();
    let result = all_shapes.overlay(&empty, OverlayRule::Union, FillRule::NonZero);
    Ok(shapes_to_subpaths(result, false))
}

fn shapes_to_subpaths(shapes: Shapes2D, outer_only: bool) -> Vec<VectorSubpath> {
    let mut out = Vec::new();
    for shape in shapes {
        if outer_only {
            if let Some(outer) = shape.into_iter().next() {
                if outer.len() >= 3 {
                    out.push(VectorSubpath {
                        points: outer,
                        closed: true,
                        ..Default::default()
                    });
                }
            }
        } else {
            for contour in shape {
                if contour.len() >= 3 {
                    out.push(VectorSubpath {
                        points: contour,
                        closed: true,
                        ..Default::default()
                    });
                }
            }
        }
    }
    out
}

pub fn boolean_vector_ops(
    subject: &[VectorSubpath],
    clip: &[VectorSubpath],
    op: &str,
) -> Result<Vec<VectorSubpath>, String> {
    let subj_shapes = subpaths_to_shapes(subject);
    let clip_shapes = subpaths_to_shapes(clip);

    if subj_shapes.is_empty() && clip_shapes.is_empty() {
        return Err("Boolean işlemi için en az 2 kapalı şekil seçilmelidir.".to_string());
    }

    let result = match op {
        "weld" | "union" => {
            let subj_oriented = subpaths_to_oriented_shapes(subject);
            let clip_oriented = subpaths_to_oriented_shapes(clip);
            if clip_oriented.is_empty() {
                let empty: Shapes2D = Vec::new();
                subj_oriented.overlay(&empty, OverlayRule::Union, FillRule::NonZero)
            } else {
                subj_oriented.overlay(&clip_oriented, OverlayRule::Union, FillRule::NonZero)
            }
        }
        "subtract" | "difference" => {
            if subj_shapes.is_empty() || clip_shapes.is_empty() {
                return Err("Çıkarma (Subtract) için 2 kapalı şekil gereklidir.".to_string());
            }
            subj_shapes.overlay(&clip_shapes, OverlayRule::Difference, FillRule::EvenOdd)
        }
        "subtract_ba" | "difference_ba" => {
            if subj_shapes.is_empty() || clip_shapes.is_empty() {
                return Err("Ters Çıkarma (B − A) için 2 kapalı şekil gereklidir.".to_string());
            }
            clip_shapes.overlay(&subj_shapes, OverlayRule::Difference, FillRule::EvenOdd)
        }
        "intersect" => {
            if subj_shapes.is_empty() || clip_shapes.is_empty() {
                return Err("Kesişim (Intersect) için 2 kapalı şekil gereklidir.".to_string());
            }
            subj_shapes.overlay(&clip_shapes, OverlayRule::Intersect, FillRule::EvenOdd)
        }
        "xor" => {
            if subj_shapes.is_empty() || clip_shapes.is_empty() {
                return Err("XOR işlemi için 2 kapalı şekil gereklidir.".to_string());
            }
            subj_shapes.overlay(&clip_shapes, OverlayRule::Xor, FillRule::EvenOdd)
        }
        other => return Err(format!("Bilinmeyen Boolean işlemi: {other}")),
    };

    Ok(shapes_to_subpaths(result, false))
}

pub fn boolean_assistant_preview(
    subject: &[VectorSubpath],
    clip: &[VectorSubpath],
) -> Result<BooleanAssistantResult, String> {
    let subj_shapes = subpaths_to_shapes(subject);
    let clip_shapes = subpaths_to_shapes(clip);
    if subj_shapes.is_empty() || clip_shapes.is_empty() {
        return Err("Boolean Assistant için en az 2 kapalı vektör/şekil seçilmelidir.".to_string());
    }
    let subj_oriented = subpaths_to_oriented_shapes(subject);
    let clip_oriented = subpaths_to_oriented_shapes(clip);
    Ok(BooleanAssistantResult {
        union: shapes_to_subpaths(
            subj_oriented.overlay(&clip_oriented, OverlayRule::Union, FillRule::NonZero),
            false,
        ),
        subtract: shapes_to_subpaths(
            subj_shapes.overlay(&clip_shapes, OverlayRule::Difference, FillRule::EvenOdd),
            false,
        ),
        subtract_ba: shapes_to_subpaths(
            clip_shapes.overlay(&subj_shapes, OverlayRule::Difference, FillRule::EvenOdd),
            false,
        ),
        intersect: shapes_to_subpaths(
            subj_shapes.overlay(&clip_shapes, OverlayRule::Intersect, FillRule::EvenOdd),
            false,
        ),
        xor: shapes_to_subpaths(
            subj_shapes.overlay(&clip_shapes, OverlayRule::Xor, FillRule::EvenOdd),
            false,
        ),
    })
}

fn parse_line_join(join: &str) -> LineJoin<f64> {
    match join {
        "miter" => LineJoin::Miter(0.12),
        "bevel" => LineJoin::Bevel,
        _ => LineJoin::Round(0.15),
    }
}

pub fn offset_vector_paths(
    paths: &[VectorSubpath],
    distance_mm: f64,
    join: &str,
    outer_only: bool,
    both_sides: bool,
) -> Result<Vec<VectorSubpath>, String> {
    if !distance_mm.is_finite() || distance_mm.abs() < 1e-4 {
        return Err("Ofset mesafesi 0'dan farklı olmalıdır.".to_string());
    }

    let line_join = parse_line_join(join);
    let mut closed_paths = Vec::new();
    let mut open_paths = Vec::new();

    for p in paths {
        if p.closed && p.points.len() >= 3 {
            closed_paths.push(p.clone());
        } else if p.points.len() >= 2 {
            open_paths.push(p.clone());
        }
    }

    let mut out = Vec::new();

    if !closed_paths.is_empty() {
        let base_raw = subpaths_to_shapes(&closed_paths);
        let empty: Shapes2D = Vec::new();
        let base = base_raw.overlay(&empty, OverlayRule::Union, FillRule::NonZero);

        if both_sides {
            let d = distance_mm.abs();
            let pos = base.outline(&OutlineStyle::new(d).line_join(line_join.clone()));
            let neg = base.outline(&OutlineStyle::new(-d).line_join(line_join.clone()));
            out.extend(shapes_to_subpaths(pos, outer_only));
            out.extend(shapes_to_subpaths(neg, outer_only));
        } else {
            let style = OutlineStyle::new(distance_mm).line_join(line_join.clone());
            let offset_shapes = base.outline(&style);
            out.extend(shapes_to_subpaths(offset_shapes, outer_only));
        }
    }

    if !open_paths.is_empty() {
        let stroke_w = distance_mm.abs() * 2.0;
        let style = StrokeStyle::new(stroke_w)
            .start_cap(LineCap::Round(0.2))
            .end_cap(LineCap::Round(0.2))
            .line_join(line_join);
        let mut stroked_all: Shapes2D = Vec::new();
        for op in &open_paths {
            let s = op.points.stroke(style.clone(), false);
            if stroked_all.is_empty() {
                stroked_all = s;
            } else {
                stroked_all = stroked_all.overlay(&s, OverlayRule::Union, FillRule::NonZero);
            }
        }
        out.extend(shapes_to_subpaths(stroked_all, outer_only));
    }

    if out.is_empty() {
        return Err("İstenen ofset mesafesi şekli tamamen yok etti.".to_string());
    }
    Ok(out)
}

#[inline]
fn pt_dist(a: Pt, b: Pt) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Açık yolların uçlarını `tolerance_mm` içinde zincirleyerek birleştirir ve kapananları `closed = true` yapar.
pub fn auto_join_paths(paths: &[VectorSubpath], tolerance_mm: f64) -> Vec<VectorSubpath> {
    let tol = tolerance_mm.max(0.01);
    let mut out = Vec::new();
    let mut open_pool: Vec<Vec<Pt>> = Vec::new();

    for p in paths {
        if p.closed {
            out.push(p.clone());
        } else if p.points.len() >= 2 {
            open_pool.push(p.points.clone());
        }
    }

    while !open_pool.is_empty() {
        let mut chain = open_pool.swap_remove(0);

        loop {
            let head = chain[0];
            let tail = chain[chain.len() - 1];
            let mut matched: Option<(usize, bool, bool)> = None; // (idx, attach_to_tail, reverse)

            for (idx, cand) in open_pool.iter().enumerate() {
                let c_head = cand[0];
                let c_tail = cand[cand.len() - 1];
                if pt_dist(tail, c_head) <= tol {
                    matched = Some((idx, true, false));
                    break;
                }
                if pt_dist(tail, c_tail) <= tol {
                    matched = Some((idx, true, true));
                    break;
                }
                if pt_dist(head, c_tail) <= tol {
                    matched = Some((idx, false, false));
                    break;
                }
                if pt_dist(head, c_head) <= tol {
                    matched = Some((idx, false, true));
                    break;
                }
            }

            let Some((idx, attach_to_tail, reverse)) = matched else {
                break;
            };

            let mut seg = open_pool.swap_remove(idx);
            if reverse {
                seg.reverse();
            }
            if attach_to_tail {
                chain.extend(seg.into_iter().skip(1));
            } else {
                let tail_chain = chain.split_off(1);
                seg.pop();
                seg.push(head);
                seg.extend(tail_chain);
                chain = seg;
            }
        }

        let mut closed = false;
        if chain.len() >= 3 && pt_dist(chain[0], chain[chain.len() - 1]) <= tol {
            chain.pop();
            closed = true;
        }
        out.push(VectorSubpath {
            points: chain,
            closed,
            ..Default::default()
        });
    }

    out
}

fn segment_intersection(a1: Pt, a2: Pt, b1: Pt, b2: Pt) -> Option<(f64, f64, Pt)> {
    let dax = a2[0] - a1[0];
    let day = a2[1] - a1[1];
    let dbx = b2[0] - b1[0];
    let dby = b2[1] - b1[1];
    let denom = dax * dby - day * dbx;
    if denom.abs() < 1e-10 {
        return None;
    }
    let qpx = b1[0] - a1[0];
    let qpy = b1[1] - a1[1];
    let t = (qpx * dby - qpy * dbx) / denom;
    let u = (qpx * day - qpy * dax) / denom;
    Some((t, u, [a1[0] + t * dax, a1[1] + t * day]))
}

pub fn trim_or_extend_segment(
    all_paths: &[VectorSubpath],
    target_path_idx: usize,
    target_seg_idx: usize,
    click_pt: Pt,
    mode: &str,
) -> Result<Vec<VectorSubpath>, String> {
    let target = all_paths
        .get(target_path_idx)
        .ok_or_else(|| "Hedef yol bulunamadı.".to_string())?;
    let n = target.points.len();
    let seg_count = if target.closed { n } else { n.saturating_sub(1) };
    if target_seg_idx >= seg_count {
        return Err("Hedef segment bulunamadı.".to_string());
    }

    let a1 = target.points[target_seg_idx];
    let a2 = target.points[(target_seg_idx + 1) % n];
    let seg_dx = a2[0] - a1[0];
    let seg_dy = a2[1] - a1[1];
    let seg_len_sq = seg_dx * seg_dx + seg_dy * seg_dy;
    if seg_len_sq < 1e-9 {
        return Err("Sıfır uzunluklu segment işlenemez.".to_string());
    }
    let t_click = (((click_pt[0] - a1[0]) * seg_dx + (click_pt[1] - a1[1]) * seg_dy) / seg_len_sq)
        .clamp(0.0, 1.0);

    let mut out = all_paths.to_vec();

    if mode == "extend" {
        if target.closed {
            return Err("Uzatma (Extend) yalnızca açık yollarda kullanılabilir.".to_string());
        }
        let extend_end = target_seg_idx == seg_count - 1 && t_click >= 0.5;
        let extend_start = target_seg_idx == 0 && t_click <= 0.5;
        if !extend_end && !extend_start {
            return Err("Uzatmak için açık bir yolun uç segmentine tıklayın.".to_string());
        }

        let (ray_o, ray_p) = if extend_end { (a1, a2) } else { (a2, a1) };
        let mut best_t = f64::INFINITY;
        let mut best_pt: Option<Pt> = None;

        for (pi, path) in all_paths.iter().enumerate() {
            let pn = path.points.len();
            let p_segs = if path.closed { pn } else { pn.saturating_sub(1) };
            for si in 0..p_segs {
                if pi == target_path_idx && si == target_seg_idx {
                    continue;
                }
                let b1 = path.points[si];
                let b2 = path.points[(si + 1) % pn];
                if let Some((t, u, hit)) = segment_intersection(ray_o, ray_p, b1, b2) {
                    if t > 1.0001 && (-1e-5..=1.00001).contains(&u) && t < best_t {
                        best_t = t;
                        best_pt = Some(hit);
                    }
                }
            }
        }

        let Some(hit) = best_pt else {
            return Err("Uzatma yönünde kesişen başka bir yol bulunamadı.".to_string());
        };
        if extend_end {
            out[target_path_idx].points[n - 1] = hit;
        } else {
            out[target_path_idx].points[0] = hit;
        }
        return Ok(out);
    }

    // mode == "trim": Segment üzerindeki kesişim noktalarını bul
    let mut ts: Vec<f64> = vec![0.0, 1.0];
    for (pi, path) in all_paths.iter().enumerate() {
        let pn = path.points.len();
        let p_segs = if path.closed { pn } else { pn.saturating_sub(1) };
        for si in 0..p_segs {
            if pi == target_path_idx && si == target_seg_idx {
                continue;
            }
            if pi == target_path_idx
                && (si + 1 == target_seg_idx
                    || target_seg_idx + 1 == si
                    || (target.closed
                        && ((si == 0 && target_seg_idx == p_segs - 1)
                            || (target_seg_idx == 0 && si == p_segs - 1))))
            {
                continue;
            }
            let b1 = path.points[si];
            let b2 = path.points[(si + 1) % pn];
            if let Some((t, u, _)) = segment_intersection(a1, a2, b1, b2) {
                if t > 1e-4 && t < 1.0 - 1e-4 && (-1e-4..=1.0 + 1e-4).contains(&u) {
                    ts.push(t);
                }
            }
        }
    }
    ts.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    ts.dedup_by(|x, y| (*x - *y).abs() < 1e-4);

    if ts.len() == 2 {
        // Kesişim yok: tüm segmenti kaldır
        let mut replacement = Vec::new();
        if target.closed {
            let mut rotated = Vec::with_capacity(n);
            for k in 0..n {
                rotated.push(target.points[(target_seg_idx + 1 + k) % n]);
            }
            replacement.push(VectorSubpath {
                points: rotated,
                closed: false,
                ..Default::default()
            });
        } else {
            let left = target.points[..=target_seg_idx].to_vec();
            let right = target.points[target_seg_idx + 1..].to_vec();
            if left.len() >= 2 {
                replacement.push(VectorSubpath {
                    points: left,
                    closed: false,
                    ..Default::default()
                });
            }
            if right.len() >= 2 {
                replacement.push(VectorSubpath {
                    points: right,
                    closed: false,
                    ..Default::default()
                });
            }
        }
        out.splice(target_path_idx..=target_path_idx, replacement);
        return Ok(out);
    }

    // Click noktasını çevreleyen [t_lo, t_hi] aralığını çıkar
    let mut t_lo = 0.0;
    let mut t_hi = 1.0;
    for w in ts.windows(2) {
        if t_click >= w[0] && t_click <= w[1] {
            t_lo = w[0];
            t_hi = w[1];
            break;
        }
    }
    let p_lo = [a1[0] + t_lo * seg_dx, a1[1] + t_lo * seg_dy];
    let p_hi = [a1[0] + t_hi * seg_dx, a1[1] + t_hi * seg_dy];

    let mut replacement = Vec::new();
    if target.closed {
        let mut pts = Vec::new();
        if t_hi < 1.0 - 1e-4 {
            pts.push(p_hi);
        }
        for k in 1..n {
            pts.push(target.points[(target_seg_idx + k) % n]);
        }
        pts.push(a1);
        if t_lo > 1e-4 {
            pts.push(p_lo);
        }
        if pts.len() >= 2 {
            replacement.push(VectorSubpath {
                points: pts,
                closed: false,
                ..Default::default()
            });
        }
    } else {
        let mut left = target.points[..=target_seg_idx].to_vec();
        if t_lo > 1e-4 {
            left.push(p_lo);
        }
        let mut right = Vec::new();
        if t_hi < 1.0 - 1e-4 {
            right.push(p_hi);
        }
        right.extend_from_slice(&target.points[target_seg_idx + 1..]);

        if left.len() >= 2 {
            replacement.push(VectorSubpath {
                points: left,
                closed: false,
                ..Default::default()
            });
        }
        if right.len() >= 2 {
            replacement.push(VectorSubpath {
                points: right,
                closed: false,
                ..Default::default()
            });
        }
    }

    out.splice(target_path_idx..=target_path_idx, replacement);
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutShapesResult {
    pub inside: Vec<VectorSubpath>,
    pub outside: Vec<VectorSubpath>,
}

fn point_in_poly_even_odd(pt: Pt, polys: &[VectorSubpath]) -> bool {
    let mut inside = false;
    for poly in polys {
        let n = poly.points.len();
        if n < 3 {
            continue;
        }
        for i in 0..n {
            let a = poly.points[i];
            let b = poly.points[(i + 1) % n];
            let cond = (a[1] > pt[1]) != (b[1] > pt[1]);
            if cond {
                let x_hit = a[0] + (pt[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
                if pt[0] < x_hit {
                    inside = !inside;
                }
            }
        }
    }
    inside
}

/// Kapalı bir kesici vektörle hedef yolları iç/dış olarak böler (LightBurn `Cut Shapes`).
pub fn cut_shapes_with_cutter(
    targets: &[VectorSubpath],
    cutter: &[VectorSubpath],
) -> Result<CutShapesResult, String> {
    let cutter_shapes = subpaths_to_shapes(cutter);
    if cutter_shapes.is_empty() {
        return Err("Kesici şekil (son seçili nesne) kapalı bir vektör olmalıdır.".to_string());
    }

    let mut closed_targets = Vec::new();
    let mut open_targets = Vec::new();
    for t in targets {
        if t.closed && t.points.len() >= 3 {
            closed_targets.push(t.clone());
        } else if t.points.len() >= 2 {
            open_targets.push(t.clone());
        }
    }

    let mut inside = Vec::new();
    let mut outside = Vec::new();

    if !closed_targets.is_empty() {
        let subj = subpaths_to_shapes(&closed_targets);
        inside.extend(shapes_to_subpaths(
            subj.overlay(&cutter_shapes, OverlayRule::Intersect, FillRule::EvenOdd),
            false,
        ));
        outside.extend(shapes_to_subpaths(
            subj.overlay(&cutter_shapes, OverlayRule::Difference, FillRule::EvenOdd),
            false,
        ));
    }

    for open in open_targets {
        let n = open.points.len();
        for si in 0..n - 1 {
            let a1 = open.points[si];
            let a2 = open.points[si + 1];
            let mut ts = vec![0.0_f64, 1.0_f64];
            for cp in cutter {
                let cn = cp.points.len();
                for ci in 0..cn {
                    let b1 = cp.points[ci];
                    let b2 = cp.points[(ci + 1) % cn];
                    if let Some((t, u, _)) = segment_intersection(a1, a2, b1, b2) {
                        if t > 1e-4 && t < 1.0 - 1e-4 && (-1e-4..=1.0 + 1e-4).contains(&u) {
                            ts.push(t);
                        }
                    }
                }
            }
            ts.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
            ts.dedup_by(|x, y| (*x - *y).abs() < 1e-4);

            for w in ts.windows(2) {
                let p1 = [a1[0] + w[0] * (a2[0] - a1[0]), a1[1] + w[0] * (a2[1] - a1[1])];
                let p2 = [a1[0] + w[1] * (a2[0] - a1[0]), a1[1] + w[1] * (a2[1] - a1[1])];
                let mid = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
                let seg = VectorSubpath {
                    points: vec![p1, p2],
                    closed: false,
                    ..Default::default()
                };
                if point_in_poly_even_odd(mid, cutter) {
                    inside.push(seg);
                } else {
                    outside.push(seg);
                }
            }
        }
    }

    Ok(CutShapesResult { inside, outside })
}

struct IndexedSeg {
    path_idx: usize,
    seg_idx: usize,
    a: Pt,
    b: Pt,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
    is_cutter: bool,
}

#[inline]
pub(crate) fn subpath_bbox(p: &VectorSubpath) -> Option<(f64, f64, f64, f64)> {
    let first = *p.points.first()?;
    let mut min_x = first[0];
    let mut min_y = first[1];
    let mut max_x = first[0];
    let mut max_y = first[1];
    for pt in &p.points[1..] {
        if pt[0] < min_x {
            min_x = pt[0];
        }
        if pt[0] > max_x {
            max_x = pt[0];
        }
        if pt[1] < min_y {
            min_y = pt[1];
        }
        if pt[1] > max_y {
            max_y = pt[1];
        }
    }
    Some((min_x, min_y, max_x, max_y))
}

#[inline]
fn bboxes_overlap(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64), pad: f64) -> bool {
    a.0 <= b.2 + pad && a.2 + pad >= b.0 && a.1 <= b.3 + pad && a.3 + pad >= b.1
}

fn are_adjacent_segs(s1: usize, s2: usize, seg_count: usize, closed: bool) -> bool {
    if seg_count <= 1 {
        return false;
    }
    if s1 + 1 == s2 || s2 + 1 == s1 {
        return true;
    }
    closed && ((s1 == 0 && s2 + 1 == seg_count) || (s2 == 0 && s1 + 1 == seg_count))
}

fn point_to_line_dist_and_proj(p: Pt, a: Pt, b: Pt) -> (f64, f64) {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-12 {
        return (pt_dist(p, a), 0.0);
    }
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len_sq;
    let proj = [a[0] + t * dx, a[1] + t * dy];
    (pt_dist(p, proj), t)
}

fn subpath_length_and_mid(pts: &[Pt]) -> (f64, Pt) {
    if pts.len() < 2 {
        return (0.0, pts.first().copied().unwrap_or([0.0, 0.0]));
    }
    let mut total = 0.0;
    for w in pts.windows(2) {
        total += pt_dist(w[0], w[1]);
    }
    let half = total * 0.5;
    let mut acc = 0.0;
    for w in pts.windows(2) {
        let len = pt_dist(w[0], w[1]);
        if acc + len >= half && len > 1e-9 {
            let t = (half - acc) / len;
            return (total, [w[0][0] + t * (w[1][0] - w[0][0]), w[0][1] + t * (w[1][1] - w[0][1])]);
        }
        acc += len;
    }
    (total, pts[pts.len() / 2])
}

pub(crate) fn subpaths_are_coincident(a: &VectorSubpath, b: &VectorSubpath, tol: f64) -> bool {
    if a.closed != b.closed || a.points.len() < 2 || b.points.len() < 2 {
        return false;
    }
    if a.closed {
        return false;
    }
    let a0 = a.points[0];
    let a1 = a.points[a.points.len() - 1];
    let b0 = b.points[0];
    let b1 = b.points[b.points.len() - 1];
    let same_ends = pt_dist(a0, b0) <= tol && pt_dist(a1, b1) <= tol;
    let rev_ends = pt_dist(a0, b1) <= tol && pt_dist(a1, b0) <= tol;
    if !same_ends && !rev_ends {
        return false;
    }
    let (len_a, mid_a) = subpath_length_and_mid(&a.points);
    let (len_b, mid_b) = subpath_length_and_mid(&b.points);
    (len_a - len_b).abs() <= tol * 2.0 && pt_dist(mid_a, mid_b) <= tol * 2.0
}

fn lerp_pt(a: Pt, b: Pt, t: f64) -> Pt {
    [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
}

fn push_dedup(out: &mut Vec<Pt>, pt: Pt) {
    if let Some(&last) = out.last() {
        if pt_dist(last, pt) < 1e-4 {
            return;
        }
    }
    out.push(pt);
}

fn extract_path_span(
    pts: &[Pt],
    closed: bool,
    start: (usize, f64),
    end: (usize, f64),
    wrap: bool,
) -> Vec<Pt> {
    let n = pts.len();
    let seg_count = if closed { n } else { n.saturating_sub(1) };
    if seg_count == 0 {
        return Vec::new();
    }
    let (s_seg, s_t) = start;
    let (e_seg, e_t) = end;
    let start_pt = lerp_pt(pts[s_seg % n], pts[(s_seg + 1) % n], s_t);
    let end_pt = lerp_pt(pts[e_seg % n], pts[(e_seg + 1) % n], e_t);

    let mut out = Vec::new();
    push_dedup(&mut out, start_pt);

    if s_seg == e_seg && (!wrap || e_t > s_t) {
        push_dedup(&mut out, end_pt);
        return out;
    }

    let mut cur_seg = s_seg;
    let mut guard = 0_usize;
    loop {
        let next_v = (cur_seg + 1) % n;
        push_dedup(&mut out, pts[next_v]);
        cur_seg = (cur_seg + 1) % seg_count;
        guard += 1;
        if cur_seg == e_seg || guard > seg_count + 1 {
            break;
        }
    }
    push_dedup(&mut out, end_pt);
    out
}

fn simplify_collinear_points(mut pts: Vec<Pt>, closed: bool, tol: f64) -> Vec<Pt> {
    if pts.len() < 3 {
        return pts;
    }
    let mut changed = true;
    while changed && pts.len() >= 3 {
        changed = false;
        let n = pts.len();
        let mut next = Vec::with_capacity(n);
        for i in 0..n {
            if !closed && (i == 0 || i == n - 1) {
                next.push(pts[i]);
                continue;
            }
            let prev = pts[(i + n - 1) % n];
            let curr = pts[i];
            let nxt = pts[(i + 1) % n];
            let (d, t) = point_to_line_dist_and_proj(curr, prev, nxt);
            if d <= tol && (0.0..=1.0).contains(&t) {
                changed = true;
            } else {
                next.push(curr);
            }
        }
        if next.len() >= if closed { 3 } else { 2 } {
            pts = next;
        } else {
            break;
        }
    }
    pts
}

/// CamBam tarzı **Break at Intersections**:
/// Sweep-and-Prune ile X-kesişim, T-birleşim ve doğrusal örtüşmeleri bulur;
/// tüm yolları kesişim noktalarından ayrı açık parçalara böler ve birebir örtüşen çift çizgileri temizler.
pub(crate) fn break_at_intersections_tagged(
    paths: &[VectorSubpath],
    tolerance_mm: f64,
) -> Vec<(usize, bool, VectorSubpath)> {
    let tol = tolerance_mm.clamp(1e-4, 5.0);
    if paths.is_empty() {
        return Vec::new();
    }

    let mut segs: Vec<IndexedSeg> = Vec::new();
    for (pi, p) in paths.iter().enumerate() {
        let n = p.points.len();
        if n < 2 {
            continue;
        }
        let seg_count = if p.closed { n } else { n - 1 };
        for si in 0..seg_count {
            let a = p.points[si];
            let b = p.points[(si + 1) % n];
            if pt_dist(a, b) < 1e-6 {
                continue;
            }
            segs.push(IndexedSeg {
                path_idx: pi,
                seg_idx: si,
                a,
                b,
                min_x: a[0].min(b[0]) - tol,
                max_x: a[0].max(b[0]) + tol,
                min_y: a[1].min(b[1]) - tol,
                max_y: a[1].max(b[1]) + tol,
                is_cutter: false,
            });
        }
    }

    segs.sort_by(|x, y| x.min_x.partial_cmp(&y.min_x).unwrap_or(std::cmp::Ordering::Equal));
    let mut cuts: Vec<Vec<(usize, f64)>> = vec![Vec::new(); paths.len()];

    for i in 0..segs.len() {
        let si = &segs[i];
        let len_i = pt_dist(si.a, si.b).max(1e-9);
        let t_tol_i = (tol / len_i).min(0.25);

        for sj in segs.iter().skip(i + 1) {
            if sj.min_x > si.max_x {
                break; // Sweep-and-Prune erken çıkış
            }
            if sj.min_y > si.max_y || sj.max_y < si.min_y {
                continue;
            }
            if si.path_idx == sj.path_idx {
                let p = &paths[si.path_idx];
                let seg_count = if p.closed { p.points.len() } else { p.points.len() - 1 };
                if are_adjacent_segs(si.seg_idx, sj.seg_idx, seg_count, p.closed) {
                    continue;
                }
            }

            let len_j = pt_dist(sj.a, sj.b).max(1e-9);
            let t_tol_j = (tol / len_j).min(0.25);

            if let Some((t, u, _)) = segment_intersection(si.a, si.b, sj.a, sj.b) {
                if t >= -t_tol_i && t <= 1.0 + t_tol_i && u >= -t_tol_j && u <= 1.0 + t_tol_j {
                    cuts[si.path_idx].push((si.seg_idx, t.clamp(0.0, 1.0)));
                    cuts[sj.path_idx].push((sj.seg_idx, u.clamp(0.0, 1.0)));
                }
            } else {
                // Paralel / doğrusal (collinear) örtüşme kontrolü
                let (d_b1, t_b1) = point_to_line_dist_and_proj(sj.a, si.a, si.b);
                let (d_b2, t_b2) = point_to_line_dist_and_proj(sj.b, si.a, si.b);
                if d_b1 <= tol && d_b2 <= tol {
                    let lo = t_b1.min(t_b2);
                    let hi = t_b1.max(t_b2);
                    if hi >= -t_tol_i && lo <= 1.0 + t_tol_i {
                        if t_b1 >= -t_tol_i && t_b1 <= 1.0 + t_tol_i {
                            cuts[si.path_idx].push((si.seg_idx, t_b1.clamp(0.0, 1.0)));
                        }
                        if t_b2 >= -t_tol_i && t_b2 <= 1.0 + t_tol_i {
                            cuts[si.path_idx].push((si.seg_idx, t_b2.clamp(0.0, 1.0)));
                        }
                        let (_, u_a1) = point_to_line_dist_and_proj(si.a, sj.a, sj.b);
                        let (_, u_a2) = point_to_line_dist_and_proj(si.b, sj.a, sj.b);
                        if u_a1 >= -t_tol_j && u_a1 <= 1.0 + t_tol_j {
                            cuts[sj.path_idx].push((sj.seg_idx, u_a1.clamp(0.0, 1.0)));
                        }
                        if u_a2 >= -t_tol_j && u_a2 <= 1.0 + t_tol_j {
                            cuts[sj.path_idx].push((sj.seg_idx, u_a2.clamp(0.0, 1.0)));
                        }
                    }
                }
            }
        }
    }

    let mut result: Vec<(usize, bool, VectorSubpath)> = Vec::new();
    let dedup_tol = tol.max(1e-3);

    for (pi, p) in paths.iter().enumerate() {
        let n = p.points.len();
        if n < 2 {
            continue;
        }
        let seg_count = if p.closed { n } else { n - 1 };
        let mut path_cuts = std::mem::take(&mut cuts[pi]);
        if path_cuts.is_empty() {
            result.push((pi, false, p.clone()));
            continue;
        }

        // Kesimleri sırala ve fiziksel olarak aynı noktaya düşenleri tekilleştir
        path_cuts.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
        });

        let mut unique_cuts: Vec<(usize, f64)> = Vec::with_capacity(path_cuts.len());
        for c in path_cuts {
            let cpt = lerp_pt(p.points[c.0 % n], p.points[(c.0 + 1) % n], c.1);
            let dup = unique_cuts.last().is_some_and(|&ex| {
                let ept = lerp_pt(p.points[ex.0 % n], p.points[(ex.0 + 1) % n], ex.1);
                pt_dist(cpt, ept) <= dedup_tol
            });
            if !dup {
                unique_cuts.push(c);
            }
        }
        if p.closed && unique_cuts.len() >= 2 {
            let first = unique_cuts[0];
            let last = unique_cuts[unique_cuts.len() - 1];
            let fpt = lerp_pt(p.points[first.0 % n], p.points[(first.0 + 1) % n], first.1);
            let lpt = lerp_pt(p.points[last.0 % n], p.points[(last.0 + 1) % n], last.1);
            if pt_dist(fpt, lpt) <= dedup_tol {
                unique_cuts.pop();
            }
        }

        if p.closed {
            if unique_cuts.is_empty() {
                result.push((pi, false, p.clone()));
            } else if unique_cuts.len() == 1 {
                let c = unique_cuts[0];
                let pts = extract_path_span(&p.points, true, c, c, true);
                if pts.len() >= 2 {
                    result.push((
                        pi,
                        true,
                        VectorSubpath {
                            points: pts,
                            closed: false,
                            ..Default::default()
                        },
                    ));
                }
            } else {
                for idx in 0..unique_cuts.len() {
                    let s = unique_cuts[idx];
                    let e = unique_cuts[(idx + 1) % unique_cuts.len()];
                    let pts = extract_path_span(&p.points, true, s, e, idx + 1 == unique_cuts.len());
                    if pts.len() >= 2 {
                        result.push((
                            pi,
                            true,
                            VectorSubpath {
                                points: pts,
                                closed: false,
                                ..Default::default()
                            },
                        ));
                    }
                }
            }
        } else {
            // Açık yolda uç noktaların kendisi kesim sayılmaz; ara noktaları koru
            let mut stops: Vec<(usize, f64)> = vec![(0, 0.0)];
            for c in unique_cuts {
                let cpt = lerp_pt(p.points[c.0 % n], p.points[(c.0 + 1) % n], c.1);
                if pt_dist(cpt, p.points[0]) > dedup_tol
                    && pt_dist(cpt, p.points[n - 1]) > dedup_tol
                {
                    stops.push(c);
                }
            }
            stops.push((seg_count - 1, 1.0));
            if stops.len() == 2 {
                result.push((pi, false, p.clone()));
            } else {
                for w in stops.windows(2) {
                    let pts = extract_path_span(&p.points, false, w[0], w[1], false);
                    if pts.len() >= 2 {
                        result.push((
                            pi,
                            true,
                            VectorSubpath {
                                points: pts,
                                closed: false,
                                ..Default::default()
                            },
                        ));
                    }
                }
            }
        }
    }

    result
        .into_iter()
        .filter(|(_, _, sp)| {
            if sp.points.len() < 2 {
                return false;
            }
            if !sp.closed {
                let (len, _) = subpath_length_and_mid(&sp.points);
                if len < 1e-3 {
                    return false;
                }
            }
            true
        })
        .collect()
}

/// Yalnızca `targets` alt yollarını kendi aralarında ve `cutters` ile kesişim noktalarında böler.
/// `cutters` kendi içinde asla kesiştirilmez (`O(C²)` gereksiz işi önler) ve çıktıya eklenmez.
pub(crate) fn break_targets_against_cutters(
    targets: &[VectorSubpath],
    cutters: &[VectorSubpath],
    tolerance_mm: f64,
) -> Vec<(usize, bool, VectorSubpath)> {
    let tol = tolerance_mm.clamp(1e-4, 5.0);
    if targets.is_empty() {
        return Vec::new();
    }

    let mut target_bboxes: Vec<Option<(f64, f64, f64, f64)>> = Vec::with_capacity(targets.len());
    let mut union_bbox: Option<(f64, f64, f64, f64)> = None;
    for p in targets {
        let bb = subpath_bbox(p);
        if let Some(b) = bb {
            union_bbox = Some(match union_bbox {
                None => b,
                Some(u) => (u.0.min(b.0), u.1.min(b.1), u.2.max(b.2), u.3.max(b.3)),
            });
        }
        target_bboxes.push(bb);
    }

    let mut segs: Vec<IndexedSeg> = Vec::new();
    for (pi, p) in targets.iter().enumerate() {
        let n = p.points.len();
        if n < 2 {
            continue;
        }
        let seg_count = if p.closed { n } else { n - 1 };
        for si in 0..seg_count {
            let a = p.points[si];
            let b = p.points[(si + 1) % n];
            if pt_dist(a, b) < 1e-6 {
                continue;
            }
            segs.push(IndexedSeg {
                path_idx: pi,
                seg_idx: si,
                a,
                b,
                min_x: a[0].min(b[0]) - tol,
                max_x: a[0].max(b[0]) + tol,
                min_y: a[1].min(b[1]) - tol,
                max_y: a[1].max(b[1]) + tol,
                is_cutter: false,
            });
        }
    }

    if let Some(ub) = union_bbox {
        let target_len = targets.len();
        for (ci, p) in cutters.iter().enumerate() {
            let n = p.points.len();
            if n < 2 {
                continue;
            }
            let Some(cbb) = subpath_bbox(p) else {
                continue;
            };
            if !bboxes_overlap(cbb, ub, tol) {
                continue;
            }
            let seg_count = if p.closed { n } else { n - 1 };
            for si in 0..seg_count {
                let a = p.points[si];
                let b = p.points[(si + 1) % n];
                if pt_dist(a, b) < 1e-6 {
                    continue;
                }
                let sbb = (a[0].min(b[0]), a[1].min(b[1]), a[0].max(b[0]), a[1].max(b[1]));
                if !target_bboxes
                    .iter()
                    .flatten()
                    .any(|&tb| bboxes_overlap(sbb, tb, tol))
                {
                    continue;
                }
                segs.push(IndexedSeg {
                    path_idx: target_len + ci,
                    seg_idx: si,
                    a,
                    b,
                    min_x: sbb.0 - tol,
                    max_x: sbb.2 + tol,
                    min_y: sbb.1 - tol,
                    max_y: sbb.3 + tol,
                    is_cutter: true,
                });
            }
        }
    }

    segs.sort_by(|x, y| x.min_x.partial_cmp(&y.min_x).unwrap_or(std::cmp::Ordering::Equal));
    let mut cuts: Vec<Vec<(usize, f64)>> = vec![Vec::new(); targets.len()];

    for i in 0..segs.len() {
        let si = &segs[i];
        let len_i = pt_dist(si.a, si.b).max(1e-9);
        let t_tol_i = (tol / len_i).min(0.25);

        for sj in segs.iter().skip(i + 1) {
            if sj.min_x > si.max_x {
                break;
            }
            if si.is_cutter && sj.is_cutter {
                continue;
            }
            if sj.min_y > si.max_y || sj.max_y < si.min_y {
                continue;
            }
            if !si.is_cutter && !sj.is_cutter && si.path_idx == sj.path_idx {
                let p = &targets[si.path_idx];
                let seg_count = if p.closed { p.points.len() } else { p.points.len() - 1 };
                if are_adjacent_segs(si.seg_idx, sj.seg_idx, seg_count, p.closed) {
                    continue;
                }
            }

            let len_j = pt_dist(sj.a, sj.b).max(1e-9);
            let t_tol_j = (tol / len_j).min(0.25);

            if let Some((t, u, _)) = segment_intersection(si.a, si.b, sj.a, sj.b) {
                if t >= -t_tol_i && t <= 1.0 + t_tol_i && u >= -t_tol_j && u <= 1.0 + t_tol_j {
                    if !si.is_cutter {
                        cuts[si.path_idx].push((si.seg_idx, t.clamp(0.0, 1.0)));
                    }
                    if !sj.is_cutter {
                        cuts[sj.path_idx].push((sj.seg_idx, u.clamp(0.0, 1.0)));
                    }
                }
            } else {
                let (d_b1, t_b1) = point_to_line_dist_and_proj(sj.a, si.a, si.b);
                let (d_b2, t_b2) = point_to_line_dist_and_proj(sj.b, si.a, si.b);
                if d_b1 <= tol && d_b2 <= tol {
                    let lo = t_b1.min(t_b2);
                    let hi = t_b1.max(t_b2);
                    if hi >= -t_tol_i && lo <= 1.0 + t_tol_i {
                        if !si.is_cutter {
                            if t_b1 >= -t_tol_i && t_b1 <= 1.0 + t_tol_i {
                                cuts[si.path_idx].push((si.seg_idx, t_b1.clamp(0.0, 1.0)));
                            }
                            if t_b2 >= -t_tol_i && t_b2 <= 1.0 + t_tol_i {
                                cuts[si.path_idx].push((si.seg_idx, t_b2.clamp(0.0, 1.0)));
                            }
                        }
                        if !sj.is_cutter {
                            let (_, u_a1) = point_to_line_dist_and_proj(si.a, sj.a, sj.b);
                            let (_, u_a2) = point_to_line_dist_and_proj(si.b, sj.a, sj.b);
                            if u_a1 >= -t_tol_j && u_a1 <= 1.0 + t_tol_j {
                                cuts[sj.path_idx].push((sj.seg_idx, u_a1.clamp(0.0, 1.0)));
                            }
                            if u_a2 >= -t_tol_j && u_a2 <= 1.0 + t_tol_j {
                                cuts[sj.path_idx].push((sj.seg_idx, u_a2.clamp(0.0, 1.0)));
                            }
                        }
                    }
                }
            }
        }
    }

    let mut result: Vec<(usize, bool, VectorSubpath)> = Vec::new();
    let dedup_tol = tol.max(1e-3);

    for (pi, p) in targets.iter().enumerate() {
        let n = p.points.len();
        if n < 2 {
            continue;
        }
        let seg_count = if p.closed { n } else { n - 1 };
        let mut path_cuts = std::mem::take(&mut cuts[pi]);
        if path_cuts.is_empty() {
            result.push((pi, false, p.clone()));
            continue;
        }

        path_cuts.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
        });

        let mut unique_cuts: Vec<(usize, f64)> = Vec::with_capacity(path_cuts.len());
        for c in path_cuts {
            let cpt = lerp_pt(p.points[c.0 % n], p.points[(c.0 + 1) % n], c.1);
            let dup = unique_cuts.last().is_some_and(|&ex| {
                let ept = lerp_pt(p.points[ex.0 % n], p.points[(ex.0 + 1) % n], ex.1);
                pt_dist(cpt, ept) <= dedup_tol
            });
            if !dup {
                unique_cuts.push(c);
            }
        }
        if p.closed && unique_cuts.len() >= 2 {
            let first = unique_cuts[0];
            let last = unique_cuts[unique_cuts.len() - 1];
            let fpt = lerp_pt(p.points[first.0 % n], p.points[(first.0 + 1) % n], first.1);
            let lpt = lerp_pt(p.points[last.0 % n], p.points[(last.0 + 1) % n], last.1);
            if pt_dist(fpt, lpt) <= dedup_tol {
                unique_cuts.pop();
            }
        }

        if p.closed {
            if unique_cuts.is_empty() {
                result.push((pi, false, p.clone()));
            } else if unique_cuts.len() == 1 {
                let c = unique_cuts[0];
                let pts = extract_path_span(&p.points, true, c, c, true);
                if pts.len() >= 2 {
                    result.push((
                        pi,
                        true,
                        VectorSubpath {
                            points: pts,
                            closed: false,
                            ..Default::default()
                        },
                    ));
                }
            } else {
                for idx in 0..unique_cuts.len() {
                    let s = unique_cuts[idx];
                    let e = unique_cuts[(idx + 1) % unique_cuts.len()];
                    let pts = extract_path_span(&p.points, true, s, e, idx + 1 == unique_cuts.len());
                    if pts.len() >= 2 {
                        result.push((
                            pi,
                            true,
                            VectorSubpath {
                                points: pts,
                                closed: false,
                                ..Default::default()
                            },
                        ));
                    }
                }
            }
        } else {
            let mut stops: Vec<(usize, f64)> = vec![(0, 0.0)];
            for c in unique_cuts {
                let cpt = lerp_pt(p.points[c.0 % n], p.points[(c.0 + 1) % n], c.1);
                if pt_dist(cpt, p.points[0]) > dedup_tol
                    && pt_dist(cpt, p.points[n - 1]) > dedup_tol
                {
                    stops.push(c);
                }
            }
            stops.push((seg_count - 1, 1.0));
            if stops.len() == 2 {
                result.push((pi, false, p.clone()));
            } else {
                for w in stops.windows(2) {
                    let pts = extract_path_span(&p.points, false, w[0], w[1], false);
                    if pts.len() >= 2 {
                        result.push((
                            pi,
                            true,
                            VectorSubpath {
                                points: pts,
                                closed: false,
                                ..Default::default()
                            },
                        ));
                    }
                }
            }
        }
    }

    result
        .into_iter()
        .filter(|(_, _, sp)| {
            if sp.points.len() < 2 {
                return false;
            }
            if !sp.closed {
                let (len, _) = subpath_length_and_mid(&sp.points);
                if len < 1e-3 {
                    return false;
                }
            }
            true
        })
        .collect()
}

pub fn break_at_intersections(paths: &[VectorSubpath], tolerance_mm: f64) -> Vec<VectorSubpath> {
    let tol = tolerance_mm.clamp(1e-4, 5.0);
    let dedup_tol = tol.max(1e-3);
    let tagged = break_at_intersections_tagged(paths, tol);

    // Üst üste binen birebir çift parçaları tekilleştir
    let mut deduped: Vec<VectorSubpath> = Vec::with_capacity(tagged.len());
    for (_, _, sp) in tagged {
        let exists = deduped
            .iter()
            .any(|other| subpaths_are_coincident(other, &sp, dedup_tol * 2.0));
        if !exists {
            deduped.push(sp);
        }
    }

    deduped
}

/// Akıllı **Join** (Üst Üste Binen / Kesişen Noktalardan Birleştirme):
/// - Tümü kapalı şekillerde `i_overlay` Union ile temiz dış kontur üretir.
/// - Açık veya karma şekillerde önce kesişimlerden bölüp çift kenarları temizler, ardından `auto_join_paths` ile zincirler.
pub fn join_paths_smart(paths: &[VectorSubpath], tolerance_mm: f64) -> Vec<VectorSubpath> {
    let tol = tolerance_mm.max(0.01);
    if paths.len() >= 2 && paths.iter().all(|p| p.closed) {
        if let Ok(unioned) = boolean_vector_ops(&paths[..1], &paths[1..], "union") {
            if !unioned.is_empty() {
                return unioned;
            }
        }
    }

    let broken = break_at_intersections(paths, tol.min(0.25));
    let joined = auto_join_paths(&broken, tol);
    joined
        .into_iter()
        .map(|sp| VectorSubpath {
            points: simplify_collinear_points(sp.points, sp.closed, 1e-3),
            closed: sp.closed,
            custom_start: sp.custom_start,
        })
        .collect()
}

fn rdp_simplify(pts: &[[f64; 2]], tol: f64, out: &mut Vec<[f64; 2]>) {
    if pts.len() < 2 {
        return;
    }
    if pts.len() == 2 {
        out.push(pts[0]);
        return;
    }
    let a = pts[0];
    let b = pts[pts.len() - 1];
    let mut max_d = -1.0_f64;
    let mut max_idx = 0_usize;
    for (i, &p) in pts.iter().enumerate().take(pts.len() - 1).skip(1) {
        let (d, _) = point_to_line_dist_and_proj(p, a, b);
        if d > max_d {
            max_d = d;
            max_idx = i;
        }
    }
    if max_d > tol {
        rdp_simplify(&pts[..=max_idx], tol, out);
        rdp_simplify(&pts[max_idx..], tol, out);
    } else {
        out.push(a);
    }
}

/// Ramer-Douglas-Peucker yol sadeleştirme (kapalı şekillerde en az 3 köşe korunur).
pub fn simplify_vector_paths(paths: &[VectorSubpath], tolerance_mm: f64) -> Vec<VectorSubpath> {
    let tol = tolerance_mm.clamp(0.005, 5.0);
    let mut out = Vec::with_capacity(paths.len());
    for sp in paths {
        if sp.points.len() <= if sp.closed { 3 } else { 2 } {
            out.push(sp.clone());
            continue;
        }
        let mut work = sp.points.clone();
        if sp.closed {
            work.push(sp.points[0]);
        }
        let mut simp = Vec::with_capacity(work.len());
        rdp_simplify(&work, tol, &mut simp);
        if !sp.closed {
            if let Some(&last) = work.last() {
                simp.push(last);
            }
        }
        if sp.closed && simp.len() < 3 || !sp.closed && simp.len() < 2 {
            out.push(sp.clone());
        } else {
            out.push(VectorSubpath {
                points: simp,
                closed: sp.closed,
                custom_start: sp.custom_start,
            });
        }
    }
    out
}

fn paths_are_duplicates(a: &VectorSubpath, b: &VectorSubpath, tol: f64) -> bool {
    if a.closed != b.closed || a.points.len() != b.points.len() || a.points.len() < 2 {
        return false;
    }
    let n = a.points.len();
    let match_forward = (0..n).all(|i| pt_dist(a.points[i], b.points[i]) <= tol);
    if match_forward {
        return true;
    }
    let match_reverse = (0..n).all(|i| pt_dist(a.points[i], b.points[n - 1 - i]) <= tol);
    if match_reverse {
        return true;
    }
    if a.closed {
        for shift in 1..n {
            let fwd = (0..n).all(|i| pt_dist(a.points[i], b.points[(i + shift) % n]) <= tol);
            if fwd {
                return true;
            }
            let rev =
                (0..n).all(|i| pt_dist(a.points[i], b.points[(shift + n - i) % n]) <= tol);
            if rev {
                return true;
            }
        }
    }
    false
}

/// Birebir aynı veya ters/döndürülmüş yinelenen alt-yolları toleransla kaldırır.
pub fn remove_duplicate_paths(
    paths: &[VectorSubpath],
    tolerance_mm: f64,
) -> (Vec<VectorSubpath>, usize) {
    let tol = tolerance_mm.clamp(0.005, 2.0);
    let mut kept: Vec<VectorSubpath> = Vec::with_capacity(paths.len());
    let mut removed = 0_usize;

    for sp in paths {
        if kept.iter().any(|ex| paths_are_duplicates(ex, sp, tol)) {
            removed += 1;
        } else {
            kept.push(sp.clone());
        }
    }
    (kept, removed)
}

#[inline]
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanPathsResult {
    pub paths: Vec<VectorSubpath>,
    pub removed_nodes: usize,
}

/// CamBam tarzı Polyline Clean: sıfır uzunluklu segmentleri, ardışık eşdoğrusal düğümleri
/// ve kendi üzerine geri katlanan (hairpin/backtrack) çıkıntıları temizler.
pub fn clean_vector_paths(paths: &[VectorSubpath], tolerance_mm: f64) -> CleanPathsResult {
    let tol = tolerance_mm.clamp(0.001, 2.0);
    let mut out = Vec::new();
    let mut removed_nodes = 0_usize;

    for sp in paths {
        if sp.points.len() < 2 {
            removed_nodes += sp.points.len();
            continue;
        }
        let orig_len = sp.points.len();
        let mut pts: Vec<[f64; 2]> = Vec::with_capacity(orig_len);
        for &p in &sp.points {
            if let Some(&prev) = pts.last() {
                if dist(prev, p) < tol {
                    continue;
                }
            }
            pts.push(p);
        }
        if sp.closed && pts.len() >= 2 && dist(pts[0], pts[pts.len() - 1]) < tol {
            pts.pop();
        }

        // Eşdoğrusal & geri katlanan (hairpin) noktaları yinelemeli temizle
        let mut changed = true;
        let mut guard = 0_usize;
        while changed && pts.len() >= 3 && guard < 8 {
            changed = false;
            guard += 1;
            let mut next_pts: Vec<[f64; 2]> = Vec::with_capacity(pts.len());
            let n = pts.len();
            for i in 0..n {
                if !sp.closed && (i == 0 || i == n - 1) {
                    next_pts.push(pts[i]);
                    continue;
                }
                let prev = pts[(i + n - 1) % n];
                let cur = pts[i];
                let next = pts[(i + 1) % n];
                let l1 = dist(prev, cur);
                let l2 = dist(cur, next);
                if l1 < tol || l2 < tol {
                    changed = true;
                    continue;
                }
                let u1 = [(cur[0] - prev[0]) / l1, (cur[1] - prev[1]) / l1];
                let u2 = [(next[0] - cur[0]) / l2, (next[1] - cur[1]) / l2];
                let dot = u1[0] * u2[0] + u1[1] * u2[1];
                // Neredeyse 180° geri katlanma (hairpin) veya tam doğrusal ara düğüm
                let cross = ((cur[0] - prev[0]) * (next[1] - prev[1])
                    - (cur[1] - prev[1]) * (next[0] - prev[0]))
                    .abs();
                let chord = dist(prev, next);
                let perp_err = if chord > 1e-6 { cross / chord } else { 0.0 };
                if dot < -0.9985 || (dot > 0.998 && perp_err < tol) {
                    changed = true;
                    continue;
                }
                next_pts.push(cur);
            }
            pts = next_pts;
        }

        if pts.len() >= if sp.closed { 3 } else { 2 } {
            removed_nodes += orig_len.saturating_sub(pts.len());
            out.push(VectorSubpath {
                points: pts,
                closed: sp.closed,
                custom_start: sp.custom_start,
            });
        } else {
            removed_nodes += orig_len;
        }
    }

    CleanPathsResult {
        paths: out,
        removed_nodes,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampledPathPoint {
    pub x: f64,
    pub y: f64,
    pub angle_deg: f64,
}

/// CamBam `Divide Geometry` / `Step Around Geometry`: eğriler boyunca eşit sayıda veya sabit adımda nokta+teğet üretir.
pub fn sample_points_on_paths(
    paths: &[VectorSubpath],
    mode: &str,
    value: f64,
    include_endpoints: bool,
) -> Vec<SampledPathPoint> {
    let mut out = Vec::new();

    for sp in paths {
        if sp.points.len() < 2 {
            continue;
        }
        let mut ring = sp.points.clone();
        if sp.closed {
            ring.push(sp.points[0]);
        }
        let mut total = 0.0_f64;
        let mut segs: Vec<([f64; 2], [f64; 2], f64, f64)> = Vec::new();
        for w in ring.windows(2) {
            let l = dist(w[0], w[1]);
            if l > 1e-6 {
                segs.push((w[0], w[1], total, l));
                total += l;
            }
        }
        if total < 1e-5 {
            continue;
        }

        let target_dists: Vec<f64> = if mode == "step" {
            let step = value.max(0.2);
            let mut ds = Vec::new();
            let mut d = if include_endpoints { 0.0 } else { step };
            while d < total - 1e-4 && ds.len() < 2000 {
                ds.push(d);
                d += step;
            }
            if include_endpoints && !sp.closed {
                ds.push(total);
            }
            ds
        } else {
            // "divide"
            let count = (value.round() as usize).clamp(1, 2000);
            if sp.closed {
                (0..count).map(|i| (i as f64 / count as f64) * total).collect()
            } else if include_endpoints {
                if count == 1 {
                    vec![total * 0.5]
                } else {
                    (0..count)
                        .map(|i| (i as f64 / (count - 1) as f64) * total)
                        .collect()
                }
            } else {
                (1..=count)
                    .map(|i| (i as f64 / (count + 1) as f64) * total)
                    .collect()
            }
        };

        for td in target_dists {
            let Some(seg) = segs
                .iter()
                .find(|(_, _, start_d, len)| td <= start_d + len + 1e-6)
                .or_else(|| segs.last())
            else {
                continue;
            };
            let t = ((td - seg.2) / seg.3).clamp(0.0, 1.0);
            let x = seg.0[0] + t * (seg.1[0] - seg.0[0]);
            let y = seg.0[1] + t * (seg.1[1] - seg.0[1]);
            let angle_deg = (seg.1[1] - seg.0[1]).atan2(seg.1[0] - seg.0[0]).to_degrees();
            out.push(SampledPathPoint { x, y, angle_deg });
        }
    }

    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeometryMetrics {
    pub path_count: usize,
    pub closed_count: usize,
    pub open_count: usize,
    pub node_count: usize,
    pub total_length_mm: f64,
    pub total_area_mm2: f64,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    pub width_mm: f64,
    pub height_mm: f64,
}

/// CamBam `Get Object Extremas` + alan / çevre ölçümü.
pub fn compute_geometry_metrics(paths: &[VectorSubpath]) -> GeometryMetrics {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut closed_count = 0_usize;
    let mut open_count = 0_usize;
    let mut node_count = 0_usize;
    let mut total_length_mm = 0.0_f64;
    let mut total_area_mm2 = 0.0_f64;

    for sp in paths {
        node_count += sp.points.len();
        if sp.closed {
            closed_count += 1;
        } else {
            open_count += 1;
        }
        for &[x, y] in &sp.points {
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
        if sp.points.len() >= 2 {
            let n = sp.points.len();
            let segs = if sp.closed { n } else { n - 1 };
            for i in 0..segs {
                total_length_mm += dist(sp.points[i], sp.points[(i + 1) % n]);
            }
        }
        if sp.closed && sp.points.len() >= 3 {
            total_area_mm2 += signed_area(&sp.points).abs();
        }
    }

    if !min_x.is_finite() {
        min_x = 0.0;
        min_y = 0.0;
        max_x = 0.0;
        max_y = 0.0;
    }

    GeometryMetrics {
        path_count: paths.len(),
        closed_count,
        open_count,
        node_count,
        total_length_mm,
        total_area_mm2,
        min_x,
        min_y,
        max_x,
        max_y,
        width_mm: (max_x - min_x).max(0.0),
        height_mm: (max_y - min_y).max(0.0),
    }
}

/// CamBam Dogbone / T-Bone iç köşe boşaltması ve Lazer Köşe Döngüsü (Corner Loop).
pub fn add_corner_overcuts(
    paths: &[VectorSubpath],
    tool_diameter_mm: f64,
    style: &str,
) -> Vec<VectorSubpath> {
    let r = (tool_diameter_mm * 0.5).clamp(0.2, 20.0);
    let mut out = Vec::with_capacity(paths.len());

    for sp in paths {
        if !sp.closed || sp.points.len() < 3 {
            out.push(sp.clone());
            continue;
        }
        let n = sp.points.len();
        let area = signed_area(&sp.points);
        let ccw = area >= 0.0;
        let mut pts: Vec<[f64; 2]> = Vec::with_capacity(n * 2);

        for i in 0..n {
            let prev = sp.points[(i + n - 1) % n];
            let cur = sp.points[i];
            let next = sp.points[(i + 1) % n];
            let l1 = dist(prev, cur);
            let l2 = dist(cur, next);
            if l1 < 1e-5 || l2 < 1e-5 {
                pts.push(cur);
                continue;
            }
            let u1 = [(cur[0] - prev[0]) / l1, (cur[1] - prev[1]) / l1];
            let u2 = [(next[0] - cur[0]) / l2, (next[1] - cur[1]) / l2];
            let cross = u1[0] * u2[1] - u1[1] * u2[0];
            let dot = (u1[0] * u2[0] + u1[1] * u2[1]).clamp(-1.0, 1.0);
            let turn_deg = dot.acos().to_degrees();

            // CCW çokgende sağa dönüş (cross < 0) içbükey köşedir
            let is_concave = if ccw { cross < -1e-4 } else { cross > 1e-4 };

            if style == "corner_loop" {
                if !is_concave && turn_deg > 50.0 {
                    let lr = r.clamp(0.3, 3.0);
                    let loop_dir = if ccw { [u1[1], -u1[0]] } else { [-u1[1], u1[0]] };
                    let center = [cur[0] + loop_dir[0] * lr, cur[1] + loop_dir[1] * lr];
                    let start_a = (cur[1] - center[1]).atan2(cur[0] - center[0]);
                    let sweep = if ccw {
                        std::f64::consts::TAU
                    } else {
                        -std::f64::consts::TAU
                    };
                    let segs = 10_usize;
                    for s in 0..=segs {
                        let a = start_a + sweep * (s as f64 / segs as f64);
                        pts.push([center[0] + lr * a.cos(), center[1] + lr * a.sin()]);
                    }
                } else {
                    pts.push(cur);
                }
            } else if is_concave && (35.0..=155.0).contains(&turn_deg) {
                // Dogbone (açıortay) veya T-Bone (uzun kenar doğrultusu)
                let push_dir = if style == "tbone" {
                    if l1 >= l2 {
                        u1
                    } else {
                        [-u2[0], -u2[1]]
                    }
                } else {
                    let bx = u1[0] - u2[0];
                    let by = u1[1] - u2[1];
                    let bl = bx.hypot(by);
                    if bl > 1e-6 {
                        [bx / bl, by / bl]
                    } else {
                        u1
                    }
                };
                let pocket_center = [cur[0] + push_dir[0] * r, cur[1] + push_dir[1] * r];
                let a_base = (cur[1] - pocket_center[1]).atan2(cur[0] - pocket_center[0]);
                // İçe oyulmuş yarım/üç-çeyrek cep yayını izle ve köşeye geri dön
                pts.push(cur);
                let segs = 8_usize;
                for s in 1..segs {
                    let a = a_base + (s as f64 / segs as f64) * std::f64::consts::TAU;
                    pts.push([pocket_center[0] + r * a.cos(), pocket_center[1] + r * a.sin()]);
                }
                pts.push(cur);
            } else {
                pts.push(cur);
            }
        }

        out.push(VectorSubpath {
            points: pts,
            closed: true,
            custom_start: false,
        });
    }

    out
}

#[allow(dead_code, clippy::too_many_arguments)]
fn append_finger_edge(
    pts: &mut Vec<[f64; 2]>,
    p0: [f64; 2],
    p1: [f64; 2],
    t: f64,
    finger_w: f64,
    kerf: f64,
    outward_tabs: bool,
    invert_parity: bool,
) {
    let dx = p1[0] - p0[0];
    let dy = p1[1] - p0[1];
    let len = dx.hypot(dy);
    if len < t * 3.0 {
        pts.push(p1);
        return;
    }
    let ux = dx / len;
    let uy = dy / len;
    // CCW dış normal = sağa dönüş [uy, -ux]
    let nx = uy;
    let ny = -ux;

    let mut count = (len / finger_w.max(3.0)).round() as usize;
    if count < 3 {
        count = 3;
    }
    if count.is_multiple_of(2) {
        count += 1;
    }
    let step = len / count as f64;
    let hk = kerf * 0.5;

    for i in 0..count {
        let is_tab = if invert_parity { i % 2 == 1 } else { i % 2 == 0 };
        let protrude = if outward_tabs { is_tab } else { !is_tab };
        let mut s0 = i as f64 * step;
        let mut s1 = (i + 1) as f64 * step;
        if protrude && i > 0 {
            s0 -= hk;
        } else if !protrude && i > 0 {
            s0 += hk;
        }
        if protrude && i + 1 < count {
            s1 += hk;
        } else if !protrude && i + 1 < count {
            s1 -= hk;
        }
        let off = if protrude { t } else { 0.0 };
        if i == 0 {
            let a = [p0[0] + ux * s0 + nx * off, p0[1] + uy * s0 + ny * off];
            pts.push(a);
        } else {
            pts.push([p0[0] + ux * s0 + nx * off, p0[1] + uy * s0 + ny * off]);
        }
        pts.push([p0[0] + ux * s1 + nx * off, p0[1] + uy * s1 + ny * off]);
    }
}

#[allow(dead_code, clippy::too_many_arguments)]
fn build_finger_panel(
    ox: f64,
    oy: f64,
    w: f64,
    h: f64,
    t: f64,
    fw: f64,
    kerf: f64,
    edges_out: [bool; 4], // alt, sağ, üst, sol
    edges_inv: [bool; 4],
) -> VectorSubpath {
    let mut pts = Vec::new();
    let corners = [
        [ox, oy],
        [ox + w, oy],
        [ox + w, oy + h],
        [ox, oy + h],
    ];
    for e in 0..4 {
        append_finger_edge(
            &mut pts,
            corners[e],
            corners[(e + 1) % 4],
            t,
            fw,
            kerf,
            edges_out[e],
            edges_inv[e],
        );
    }
    VectorSubpath {
        points: pts,
        closed: true,
        custom_start: false,
    }
}

/// Parametrik parmak-geçmeli lazer kesim kutusu üreticisi (5 veya 6 yüzey).
#[allow(dead_code)]
pub fn generate_finger_box(
    width_mm: f64,
    depth_mm: f64,
    height_mm: f64,
    thickness_mm: f64,
    finger_width_mm: f64,
    kerf_mm: f64,
    open_top: bool,
) -> Vec<VectorSubpath> {
    let w = width_mm.max(20.0);
    let d = depth_mm.max(20.0);
    let h = height_mm.max(15.0);
    let t = thickness_mm.clamp(1.0, 20.0);
    let fw = finger_width_mm.clamp(4.0, 40.0);
    let k = kerf_mm.clamp(0.0, 1.0);
    let gap = t + 6.0;

    let mut panels = Vec::with_capacity(6);
    // Alt kapak (tüm kenarlar dışarı tablı)
    panels.push(build_finger_panel(
        0.0, 0.0, w, d, t, fw, k, [true, true, true, true], [false, false, false, false],
    ));
    // Ön yüz (alt: içe geçme, yanlar: dışa tab, üst: açıksa düz / kapalıysa dışa)
    panels.push(build_finger_panel(
        w + gap,
        0.0,
        w,
        h,
        t,
        fw,
        k,
        [false, true, !open_top, true],
        [true, false, false, false],
    ));
    // Arka yüz
    panels.push(build_finger_panel(
        (w + gap) * 2.0,
        0.0,
        w,
        h,
        t,
        fw,
        k,
        [false, true, !open_top, true],
        [true, false, false, false],
    ));
    // Sol yüz
    panels.push(build_finger_panel(
        0.0,
        d.max(h) + gap,
        d,
        h,
        t,
        fw,
        k,
        [false, false, !open_top, false],
        [true, true, false, true],
    ));
    // Sağ yüz
    panels.push(build_finger_panel(
        d + gap,
        d.max(h) + gap,
        d,
        h,
        t,
        fw,
        k,
        [false, false, !open_top, false],
        [true, true, false, true],
    ));
    if !open_top {
        panels.push(build_finger_panel(
            (d + gap) * 2.0,
            d.max(h) + gap,
            w,
            d,
            t,
            fw,
            k,
            [true, true, true, true],
            [true, true, true, true],
        ));
    }

    panels
}

/// Esnek bükülür kesim deseni (Living Hinge) üreticisi: `"straight"` | `"wave"` | `"diamond"`.
#[allow(dead_code)]
pub fn generate_living_hinge(
    width_mm: f64,
    height_mm: f64,
    pitch_mm: f64,
    cut_len_mm: f64,
    bridge_mm: f64,
    pattern: &str,
) -> Vec<VectorSubpath> {
    let w = width_mm.max(10.0);
    let h = height_mm.max(10.0);
    let pitch = pitch_mm.clamp(1.0, 20.0);
    let bridge = bridge_mm.clamp(1.0, h * 0.45);
    let seg_len = cut_len_mm.clamp(4.0, h);
    let step_y = seg_len + bridge;

    let mut out = Vec::new();
    let cols = ((w - pitch) / pitch).floor().max(1.0) as usize;
    let start_x = (w - cols as f64 * pitch) * 0.5;

    for c in 0..=cols {
        let x = start_x + c as f64 * pitch;
        if x < 0.2 || x > w - 0.2 {
            continue;
        }
        let staggered = c % 2 == 1;
        let mut y = if staggered { -(step_y * 0.5) } else { 0.0 };

        while y < h {
            let y0 = y.max(0.0);
            let y1 = (y + seg_len).min(h);
            if y1 - y0 >= 1.5 {
                let pts: Vec<[f64; 2]> = match pattern {
                    "wave" => {
                        let amp = (pitch * 0.28).min(2.0);
                        let dir = if staggered { -1.0 } else { 1.0 };
                        let steps = 8_usize;
                        (0..=steps)
                            .map(|k| {
                                let t = k as f64 / steps as f64;
                                [
                                    x + dir * amp * (t * std::f64::consts::TAU).sin(),
                                    y0 + t * (y1 - y0),
                                ]
                            })
                            .collect()
                    }
                    "diamond" => {
                        let amp = (pitch * 0.35).min(2.5);
                        let dir = if staggered { -1.0 } else { 1.0 };
                        let ym = (y0 + y1) * 0.5;
                        vec![[x, y0], [x + dir * amp, ym], [x, y1]]
                    }
                    _ => vec![[x, y0], [x, y1]],
                };
                out.push(VectorSubpath {
                    points: pts,
                    closed: false,
                    custom_start: false,
                });
            }
            y += step_y;
        }
    }

    out
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JigResult {
    pub outer_frame: VectorSubpath,
    pub cutouts: Vec<VectorSubpath>,
    pub reg_holes: Vec<VectorSubpath>,
}

/// Seçili kapalı parçalardan seri üretim kalıbı (Jig) + köşe hizalama delikleri üretir.
#[allow(dead_code)]
pub fn generate_jig_frame(
    paths: &[VectorSubpath],
    margin_mm: f64,
    clearance_mm: f64,
) -> Result<JigResult, String> {
    if paths.is_empty() {
        return Err("Jig kalıbı oluşturmak için en az bir vektör nesnesi seçin.".to_string());
    }
    let clr = clearance_mm.clamp(0.0, 5.0);
    let cutouts = if clr > 0.01 {
        let off = offset_vector_paths(paths, clr, "round", true, false)?;
        if off.is_empty() {
            paths.to_vec()
        } else {
            off
        }
    } else {
        paths.to_vec()
    };

    let m = compute_geometry_metrics(&cutouts);
    let pad = margin_mm.clamp(5.0, 80.0);
    let x0 = m.min_x - pad;
    let y0 = m.min_y - pad;
    let x1 = m.max_x + pad;
    let y1 = m.max_y + pad;

    let outer_frame = VectorSubpath {
        points: vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        closed: true,
        custom_start: false,
    };

    let circle_at = |cx: f64, cy: f64, r: f64| -> VectorSubpath {
        VectorSubpath {
            points: (0..24)
                .map(|i| {
                    let a = (i as f64 / 24.0) * std::f64::consts::TAU;
                    [cx + r * a.cos(), cy + r * a.sin()]
                })
                .collect(),
            closed: true,
            custom_start: false,
        }
    };
    let hole_off = (pad * 0.45).max(3.0);
    let reg_holes = vec![
        circle_at(x0 + hole_off, y0 + hole_off, 2.0),
        circle_at(x1 - hole_off, y1 - hole_off, 2.0),
    ];

    Ok(JigResult {
        outer_frame,
        cutouts,
        reg_holes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, y: f64, size: f64) -> VectorSubpath {
        VectorSubpath {
            points: vec![
                [x, y],
                [x + size, y],
                [x + size, y + size],
                [x, y + size],
            ],
            closed: true,
            ..Default::default()
        }
    }

    fn total_area(paths: &[VectorSubpath]) -> f64 {
        paths.iter().map(|p| signed_area(&p.points).abs()).sum()
    }

    #[test]
    fn boolean_union_subtract_intersect_xor_areas() {
        let a = vec![square(0.0, 0.0, 10.0)];
        let b = vec![square(5.0, 0.0, 10.0)];
        let prev = boolean_assistant_preview(&a, &b).expect("boolean assistant");

        assert!((total_area(&prev.union) - 150.0).abs() < 0.1);
        assert!((total_area(&prev.subtract) - 50.0).abs() < 0.1);
        assert!((total_area(&prev.subtract_ba) - 50.0).abs() < 0.1);
        assert!((total_area(&prev.intersect) - 50.0).abs() < 0.1);
        assert!((total_area(&prev.xor) - 100.0).abs() < 0.1);
    }

    #[test]
    fn weld_overlapping_rects_and_circle_in_subject_produces_single_outline() {
        let r1 = VectorSubpath {
            points: vec![[0.0, 0.0], [40.0, 0.0], [40.0, 20.0], [0.0, 20.0]],
            closed: true,
            ..Default::default()
        };
        let r2 = VectorSubpath {
            points: vec![[20.0, 10.0], [60.0, 10.0], [60.0, 30.0], [20.0, 30.0]],
            closed: true,
            ..Default::default()
        };
        let mut circ_pts = Vec::with_capacity(48);
        for i in 0..48 {
            let a = std::f64::consts::TAU * (i as f64) / 48.0;
            circ_pts.push([30.0 + 12.0 * a.cos(), 15.0 + 12.0 * a.sin()]);
        }
        let c = VectorSubpath {
            points: circ_pts,
            closed: true,
            ..Default::default()
        };
        let welded = boolean_vector_ops(&[r1, r2, c], &[], "weld").expect("weld");
        assert_eq!(welded.len(), 1, "expected 1 fused contour, got {}", welded.len());
        let area = total_area(&welded);
        // r1=800 + r2=800 - overlap(20x10=200) = 1400, plus circle lobes exceeding box (~1400 + small area)
        assert!(area > 1400.0 && area < 1650.0, "unexpected union area={area}");
    }

    #[test]
    fn weld_preserves_compound_letter_hole_while_fusing_overlap() {
        let outer = VectorSubpath {
            points: vec![[0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0]],
            closed: true,
            ..Default::default()
        };
        let hole = VectorSubpath {
            points: vec![[10.0, 10.0], [30.0, 10.0], [30.0, 30.0], [10.0, 30.0]],
            closed: true,
            ..Default::default()
        };
        let overlap = VectorSubpath {
            points: vec![[32.0, 0.0], [60.0, 0.0], [60.0, 40.0], [32.0, 40.0]],
            closed: true,
            ..Default::default()
        };
        let welded = boolean_vector_ops(&[outer, hole, overlap], &[], "weld").expect("weld");
        assert_eq!(welded.len(), 2, "expected outer + preserved hole, got {}", welded.len());
        let mut areas: Vec<f64> = welded.iter().map(|p| signed_area(&p.points).abs()).collect();
        areas.sort_by(|a, b| a.partial_cmp(b).unwrap());
        assert!((areas[0] - 400.0).abs() < 1.0, "unexpected hole area={}", areas[0]);
        assert!((areas[1] - 2400.0).abs() < 1.0, "unexpected outer area={}", areas[1]);
    }

    #[test]
    fn weld_shape_groups_absorbs_inner_solid_shape_without_punching_hole() {
        let big = VectorSubpath {
            points: vec![[0.0, 0.0], [50.0, 0.0], [50.0, 50.0], [0.0, 50.0]],
            closed: true,
            ..Default::default()
        };
        let small = VectorSubpath {
            points: vec![[15.0, 15.0], [35.0, 15.0], [35.0, 35.0], [15.0, 35.0]],
            closed: true,
            ..Default::default()
        };
        let welded = weld_shape_groups(&[vec![big], vec![small]]).expect("weld groups");
        assert_eq!(welded.len(), 1, "expected inner solid absorbed, got {}", welded.len());
        let area = total_area(&welded);
        assert!((area - 2500.0).abs() < 1.0, "unexpected area={area}");
    }

    #[test]
    fn boolean_assistant_returns_both_subtract_directions() {
        let a = vec![square(0.0, 0.0, 10.0)]; // alan 100
        let b = vec![square(5.0, 0.0, 20.0)]; // alan 400 (x:5..25, y:0..20) -> kesişim 5x10=50
        let prev = boolean_assistant_preview(&a, &b).expect("boolean assistant");
        let area_ab = total_area(&prev.subtract);
        let area_ba = total_area(&prev.subtract_ba);
        assert!((area_ab - 50.0).abs() < 0.2, "A-B={area_ab}");
        assert!((area_ba - 350.0).abs() < 0.2, "B-A={area_ba}");
        assert!((area_ab - area_ba).abs() > 100.0);
    }

    #[test]
    fn offset_expands_and_shrinks_square() {
        let s = vec![square(0.0, 0.0, 20.0)];
        let expanded = offset_vector_paths(&s, 2.0, "miter", true, false).expect("expand");
        let shrunk = offset_vector_paths(&s, -2.0, "miter", true, false).expect("shrink");

        assert!((total_area(&expanded) - 576.0).abs() < 2.0, "area={}", total_area(&expanded));
        assert!((total_area(&shrunk) - 256.0).abs() < 2.0, "area={}", total_area(&shrunk));
    }

    #[test]
    fn auto_join_closes_four_lines_into_square() {
        let lines = vec![
            VectorSubpath { points: vec![[0.0, 0.0], [10.0, 0.0]], closed: false, ..Default::default() },
            VectorSubpath { points: vec![[10.0, 10.0], [10.0, 0.0]], closed: false, ..Default::default() }, // ters yön
            VectorSubpath { points: vec![[10.0, 10.0], [0.0, 10.0]], closed: false, ..Default::default() },
            VectorSubpath { points: vec![[0.0, 10.0], [0.0, 0.0]], closed: false, ..Default::default() },
        ];
        let joined = auto_join_paths(&lines, 0.1);
        assert_eq!(joined.len(), 1);
        assert!(joined[0].closed);
        assert_eq!(joined[0].points.len(), 4);
    }

    #[test]
    fn trim_and_extend_crossing_segments() {
        // Trim: (0,5)->(10,5) yatay çizgisini x=5'teki dikey çizgi keser; sağa (x=8) tıkla -> (0,5)->(5,5) kalmalı
        let paths = vec![
            VectorSubpath { points: vec![[0.0, 5.0], [10.0, 5.0]], closed: false, ..Default::default() },
            VectorSubpath { points: vec![[5.0, 0.0], [5.0, 10.0]], closed: false, ..Default::default() },
        ];
        let trimmed = trim_or_extend_segment(&paths, 0, 0, [8.0, 5.0], "trim").expect("trim");
        assert_eq!(trimmed.len(), 2);
        assert!((trimmed[0].points[1][0] - 5.0).abs() < 1e-3);

        // Extend: (0,5)->(3,5) yatay çizgisini sağa uzat -> x=10 dikey çizgiye değmeli
        let ext_paths = vec![
            VectorSubpath { points: vec![[0.0, 5.0], [3.0, 5.0]], closed: false, ..Default::default() },
            VectorSubpath { points: vec![[10.0, 0.0], [10.0, 10.0]], closed: false, ..Default::default() },
        ];
        let extended = trim_or_extend_segment(&ext_paths, 0, 0, [2.5, 5.0], "extend").expect("extend");
        assert!((extended[0].points[1][0] - 10.0).abs() < 1e-3);
    }

    #[test]
    fn cut_shapes_splits_closed_and_open_paths() {
        let cutter = vec![square(5.0, 0.0, 10.0)];
        let targets = vec![
            square(0.0, 0.0, 10.0),
            VectorSubpath {
                points: vec![[0.0, 5.0], [12.0, 5.0]],
                closed: false,
                ..Default::default()
            },
        ];
        let res = cut_shapes_with_cutter(&targets, &cutter).expect("cut shapes");
        assert!(!res.inside.is_empty());
        assert!(!res.outside.is_empty());
    }

    #[test]
    fn break_at_intersections_splits_crossing_line_and_square() {
        let sq = square(0.0, 0.0, 10.0);
        let line = VectorSubpath {
            points: vec![[-5.0, 5.0], [15.0, 5.0]],
            closed: false,
            ..Default::default()
        };
        let parts = break_at_intersections(&[sq, line], 0.05);
        // Kare 2 yarım kontura, çizgi 3 parçaya bölünür = 5 parça
        assert_eq!(parts.len(), 5, "parts={}", parts.len());
        assert!(parts.iter().all(|p| !p.closed));
    }

    #[test]
    fn break_at_intersections_splits_two_overlapping_squares_into_four_pieces() {
        let a = square(0.0, 0.0, 10.0);
        let b = square(5.0, 5.0, 10.0);
        let parts = break_at_intersections(&[a, b], 0.05);
        assert_eq!(parts.len(), 4, "parts={}", parts.len());
    }

    #[test]
    fn break_at_intersections_deduplicates_collinear_overlap_and_join_merges() {
        let l1 = VectorSubpath {
            points: vec![[0.0, 0.0], [20.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let l2 = VectorSubpath {
            points: vec![[10.0, 0.0], [30.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let broken = break_at_intersections(&[l1.clone(), l2.clone()], 0.05);
        assert_eq!(broken.len(), 3, "broken={:?}", broken);

        let joined = join_paths_smart(&[l1, l2], 0.2);
        assert_eq!(joined.len(), 1, "joined={:?}", joined);
        assert!(!joined[0].closed);
        assert_eq!(joined[0].points.len(), 2, "pts={:?}", joined[0].points);
        let xs: Vec<f64> = joined[0].points.iter().map(|p| p[0]).collect();
        assert!((xs.iter().cloned().fold(f64::INFINITY, f64::min) - 0.0).abs() < 1e-3);
        assert!((xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max) - 30.0).abs() < 1e-3);
    }

    #[test]
    fn join_paths_smart_unions_overlapping_closed_squares() {
        let a = square(0.0, 0.0, 10.0);
        let b = square(5.0, 0.0, 10.0);
        let joined = join_paths_smart(&[a, b], 0.1);
        assert_eq!(joined.len(), 1, "joined={}", joined.len());
        assert!(joined[0].closed);
        let area = signed_area(&joined[0].points).abs();
        assert!((area - 150.0).abs() < 1e-2, "area={area}");
    }

    #[test]
    fn simplify_and_remove_duplicate_paths_work_cleanly() {
        let dense = VectorSubpath {
            points: vec![[0.0, 0.0], [2.5, 0.01], [5.0, 0.0], [7.5, -0.01], [10.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let simp = simplify_vector_paths(&[dense], 0.05);
        assert_eq!(simp.len(), 1);
        assert_eq!(simp[0].points.len(), 2, "doğrusal ara noktalar sadeleşmeli: {:?}", simp[0].points);

        let sq1 = square(0.0, 0.0, 10.0);
        let mut sq2 = square(0.0, 0.0, 10.0);
        sq2.points.reverse();
        sq2.points.rotate_left(1);
        let (dedup, removed) = remove_duplicate_paths(&[sq1, sq2], 0.05);
        assert_eq!(removed, 1);
        assert_eq!(dedup.len(), 1);
    }

    #[test]
    fn clean_sample_metrics_overcuts_and_finger_box_work() {
        // Polyline Clean: eşdoğrusal + mikro + geri katlanma
        let dirty = VectorSubpath {
            points: vec![
                [0.0, 0.0],
                [5.0, 0.0],
                [5.002, 0.0],
                [10.0, 0.0],
                [10.0, 10.0],
            ],
            closed: false,
            ..Default::default()
        };
        let cleaned = clean_vector_paths(&[dirty], 0.05);
        assert_eq!(cleaned.paths[0].points.len(), 3);
        assert!(cleaned.removed_nodes >= 2);

        // Divide & Step sampling
        let line = VectorSubpath {
            points: vec![[0.0, 0.0], [20.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let div = sample_points_on_paths(std::slice::from_ref(&line), "divide", 5.0, true);
        assert_eq!(div.len(), 5);
        assert!((div[2].x - 10.0).abs() < 1e-6);
        let stp = sample_points_on_paths(&[line], "step", 5.0, true);
        assert_eq!(stp.len(), 5);

        // Metrics
        let sq = square(0.0, 0.0, 10.0);
        let m = compute_geometry_metrics(&[sq]);
        assert!((m.total_area_mm2 - 100.0).abs() < 1e-6);
        assert!((m.total_length_mm - 40.0).abs() < 1e-6);

        // Dogbone içbükey köşeyi (L-şekli) oyar
        let l_shape = VectorSubpath {
            points: vec![
                [0.0, 0.0],
                [20.0, 0.0],
                [20.0, 10.0],
                [10.0, 10.0],
                [10.0, 20.0],
                [0.0, 20.0],
            ],
            closed: true,
            ..Default::default()
        };
        let db = add_corner_overcuts(&[l_shape], 3.0, "dogbone");
        assert!(db[0].points.len() > 6, "dogbone iç köşe cebi eklemeli");

        // Finger-joint box: 5 (açık) vs 6 (kapalı)
        let open_box = generate_finger_box(60.0, 40.0, 30.0, 3.0, 10.0, 0.1, true);
        assert_eq!(open_box.len(), 5);
        let closed_box = generate_finger_box(60.0, 40.0, 30.0, 3.0, 10.0, 0.1, false);
        assert_eq!(closed_box.len(), 6);
    }

    #[test]
    fn living_hinge_and_jig_frame_generate_expected_geometry() {
        for pat in ["straight", "wave", "diamond"] {
            let h = generate_living_hinge(40.0, 30.0, 3.0, 12.0, 2.0, pat);
            assert!(h.len() > 10, "pattern={pat} lines={}", h.len());
        }
        let jig = generate_jig_frame(&[square(10.0, 10.0, 20.0)], 10.0, 0.5).expect("jig");
        assert!(jig.outer_frame.closed);
        assert_eq!(jig.reg_holes.len(), 2);
        assert!(!jig.cutouts.is_empty());
    }
}
