use std::collections::{HashMap, HashSet};

use crate::cam::gcode_engine::VectorSubpath;
use crate::cam::vector_ops::{
    auto_join_paths, boolean_vector_ops, break_targets_against_cutters, offset_vector_paths,
    subpath_bbox, subpaths_are_coincident,
};

const MAX_SMART_FILL_SEGMENTS: usize = 4000;

#[inline]
fn dist_pt_to_seg(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let l2 = dx * dx + dy * dy;
    if l2 < 1e-12 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0);
    (p[0] - (a[0] + t * dx)).hypot(p[1] - (a[1] + t * dy))
}

/// İki doğru parçasının kesişim parametrelerini `(t, u)` döndürür (her ikisi `[0, 1]` aralığında).
fn seg_intersect_params(
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    d: [f64; 2],
) -> Option<(f64, f64)> {
    let rx = b[0] - a[0];
    let ry = b[1] - a[1];
    let sx = d[0] - c[0];
    let sy = d[1] - c[1];
    let denom = rx * sy - ry * sx;
    if denom.abs() < 1e-10 {
        return None;
    }
    let qpx = c[0] - a[0];
    let qpy = c[1] - a[1];
    let t = (qpx * sy - qpy * sx) / denom;
    let u = (qpx * ry - qpy * rx) / denom;
    let eps = 1e-6;
    if (-eps..=1.0 + eps).contains(&t) && (-eps..=1.0 + eps).contains(&u) {
        Some((t.clamp(0.0, 1.0), u.clamp(0.0, 1.0)))
    } else {
        None
    }
}

fn seg_distance(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> f64 {
    if seg_intersect_params(a, b, c, d).is_some() {
        return 0.0;
    }
    dist_pt_to_seg(a, c, d)
        .min(dist_pt_to_seg(b, c, d))
        .min(dist_pt_to_seg(c, a, b))
        .min(dist_pt_to_seg(d, a, b))
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

fn point_in_polygon(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = poly[i][0];
        let yi = poly[i][1];
        let xj = poly[j][0];
        let yj = poly[j][1];
        let intersect = ((yi > pt[1]) != (yj > pt[1]))
            && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi + 1e-18) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn split_subpath_at_sharp_corners(sub: &VectorSubpath, min_turn_deg: f64) -> Vec<VectorSubpath> {
    let pts = &sub.points;
    let n = pts.len();
    if n < 3 {
        return vec![sub.clone()];
    }
    let min_turn_rad = min_turn_deg.to_radians();
    let mut corners = Vec::new();

    let indices: Box<dyn Iterator<Item = usize>> = if sub.closed {
        Box::new(0..n)
    } else {
        Box::new(1..n - 1)
    };

    for i in indices {
        let prev = if i == 0 { pts[n - 1] } else { pts[i - 1] };
        let curr = pts[i];
        let next = if i + 1 == n { pts[0] } else { pts[i + 1] };
        let v1x = curr[0] - prev[0];
        let v1y = curr[1] - prev[1];
        let v2x = next[0] - curr[0];
        let v2y = next[1] - curr[1];
        let l1 = v1x.hypot(v1y);
        let l2 = v2x.hypot(v2y);
        if l1 < 1e-6 || l2 < 1e-6 {
            continue;
        }
        let cos_angle = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
        if cos_angle.acos() >= min_turn_rad {
            corners.push(i);
        }
    }

    if corners.is_empty() {
        return vec![sub.clone()];
    }

    let mut out = Vec::new();
    if sub.closed {
        if corners.len() == 1 {
            let c0 = corners[0];
            let mut ring = Vec::with_capacity(n + 1);
            ring.extend_from_slice(&pts[c0..n]);
            ring.extend_from_slice(&pts[0..=c0]);
            out.push(VectorSubpath {
                points: ring,
                closed: false,
                ..Default::default()
            });
        } else {
            for k in 0..corners.len() {
                let c_a = corners[k];
                let c_b = corners[(k + 1) % corners.len()];
                let mut seg_pts = Vec::new();
                let mut idx = c_a;
                seg_pts.push(pts[idx]);
                loop {
                    idx = (idx + 1) % n;
                    seg_pts.push(pts[idx]);
                    if idx == c_b || seg_pts.len() > n + 1 {
                        break;
                    }
                }
                if seg_pts.len() >= 2 {
                    out.push(VectorSubpath {
                        points: seg_pts,
                        closed: false,
                        ..Default::default()
                    });
                }
            }
        }
    } else {
        let mut stops = Vec::with_capacity(corners.len() + 2);
        stops.push(0);
        stops.extend(corners);
        stops.push(n - 1);
        for w in stops.windows(2) {
            let seg_pts = pts[w[0]..=w[1]].to_vec();
            if seg_pts.len() >= 2 {
                out.push(VectorSubpath {
                    points: seg_pts,
                    closed: false,
                    ..Default::default()
                });
            }
        }
    }
    if out.is_empty() {
        vec![sub.clone()]
    } else {
        out
    }
}

#[inline]
fn bboxes_intersect(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64), pad: f64) -> bool {
    a.0 <= b.2 + pad && a.2 + pad >= b.0 && a.1 <= b.3 + pad && a.3 + pad >= b.1
}

fn subpath_hits_stroke(
    sub: &VectorSubpath,
    stroke_a: [f64; 2],
    stroke_b: [f64; 2],
    tol: f64,
) -> bool {
    let n = sub.points.len();
    if n < 2 {
        return false;
    }
    let Some(bb) = subpath_bbox(sub) else {
        return false;
    };
    let sbb = (
        stroke_a[0].min(stroke_b[0]),
        stroke_a[1].min(stroke_b[1]),
        stroke_a[0].max(stroke_b[0]),
        stroke_a[1].max(stroke_b[1]),
    );
    if !bboxes_intersect(bb, sbb, tol) {
        return false;
    }
    let seg_count = if sub.closed { n } else { n - 1 };
    for si in 0..seg_count {
        let a = sub.points[si];
        let b = sub.points[(si + 1) % n];
        if seg_distance(a, b, stroke_a, stroke_b) <= tol {
            return true;
        }
    }
    false
}

/// CorelDRAW Sanal Segment Silme (Virtual Segment Delete):
/// Yalnızca `(stroke_a, stroke_b)` hattının dokunduğu alt yolları kendi aralarında ve bbox'ı kesişen
/// komşu/dokunulmayan alt yollarla (`cutters`) böler. `context_paths` kendi içinde kesiştirilmez,
/// değiştirilmez ve çıktıya eklenmez; dokunulmayan kapalı alt yollar bozulmadan korunur.
pub fn virtual_segment_delete(
    target_paths: &[VectorSubpath],
    context_paths: &[VectorSubpath],
    stroke_a: [f64; 2],
    stroke_b: [f64; 2],
    hit_tol_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    if target_paths.is_empty() {
        return Err("Silinecek yol bulunamadı.".to_string());
    }
    let tol = hit_tol_mm.max(0.25);

    let mut hit_targets = Vec::new();
    let mut untouched_targets = Vec::new();
    let mut hit_union: Option<(f64, f64, f64, f64)> = None;

    for sp in target_paths {
        if subpath_hits_stroke(sp, stroke_a, stroke_b, tol) {
            if let Some(bb) = subpath_bbox(sp) {
                hit_union = Some(match hit_union {
                    None => bb,
                    Some(u) => (u.0.min(bb.0), u.1.min(bb.1), u.2.max(bb.2), u.3.max(bb.3)),
                });
            }
            hit_targets.push(sp.clone());
        } else {
            untouched_targets.push(sp.clone());
        }
    }

    if hit_targets.is_empty() {
        return Err("Silinecek kesişim segmenti bulunamadı.".to_string());
    }

    let mut cutters = Vec::new();
    if let Some(hb) = hit_union {
        for sp in untouched_targets.iter().chain(context_paths.iter()) {
            if let Some(bb) = subpath_bbox(sp) {
                if bboxes_intersect(bb, hb, 0.2) {
                    cutters.push(sp.clone());
                }
            }
        }
    }

    let tagged = break_targets_against_cutters(&hit_targets, &cutters, 0.05);
    let mut target_pieces: Vec<(bool, VectorSubpath)> = Vec::with_capacity(tagged.len());
    for (_, was_cut, sp) in tagged {
        let exists = target_pieces
            .iter()
            .any(|(_, other)| subpaths_are_coincident(other, &sp, 0.1));
        if !exists {
            target_pieces.push((was_cut, sp));
        }
    }

    let mut atomic = Vec::with_capacity(target_pieces.len());
    for (was_cut, sp) in target_pieces {
        if !was_cut {
            atomic.extend(split_subpath_at_sharp_corners(&sp, 35.0));
        } else {
            atomic.push(sp);
        }
    }

    let mut kept_hit = Vec::new();
    let mut removed = 0_usize;

    for sub in atomic {
        if subpath_hits_stroke(&sub, stroke_a, stroke_b, tol) {
            removed += 1;
        } else {
            kept_hit.push(sub);
        }
    }

    if removed == 0 {
        return Err("Silinecek kesişim segmenti bulunamadı.".to_string());
    }

    let mut out = untouched_targets;
    if !kept_hit.is_empty() {
        out.extend(auto_join_paths(&kept_hit, 0.05));
    }
    Ok(out)
}

/// CorelDRAW Bıçak Aracı (Knife Tool):
/// Çizgi boyunca kapalı şekilleri iki kapalı parçaya (i_overlay difference), açık yolları ise ayrı parçalara böler.
pub fn knife_cut_paths(
    paths: &[VectorSubpath],
    cut_start: [f64; 2],
    cut_end: [f64; 2],
    gap_mm: f64,
    auto_close: bool,
) -> Result<Vec<VectorSubpath>, String> {
    let dx = cut_end[0] - cut_start[0];
    let dy = cut_end[1] - cut_start[1];
    let len = dx.hypot(dy);
    if len < 0.2 {
        return Err("Kesim hattı en az 0.2 mm uzunluğunda olmalıdır.".to_string());
    }
    let ux = dx / len;
    let uy = dy / len;
    let nx = -uy;
    let ny = ux;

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
        if auto_close {
            let half_gap = gap_mm.max(0.06) * 0.5;
            let ext = 1000.0;
            let p0 = [cut_start[0] - ux * ext, cut_start[1] - uy * ext];
            let p1 = [cut_end[0] + ux * ext, cut_end[1] + uy * ext];
            let blade = VectorSubpath {
                points: vec![
                    [p0[0] + nx * half_gap, p0[1] + ny * half_gap],
                    [p1[0] + nx * half_gap, p1[1] + ny * half_gap],
                    [p1[0] - nx * half_gap, p1[1] - ny * half_gap],
                    [p0[0] - nx * half_gap, p0[1] - ny * half_gap],
                ],
                closed: true,
                ..Default::default()
            };
            let cut = boolean_vector_ops(&closed_paths, &[blade], "subtract")?;
            out.extend(cut);
        } else {
            // Açık çizgi olarak kes
            for p in &closed_paths {
                let mut ring = p.points.clone();
                ring.push(p.points[0]);
                open_paths.push(VectorSubpath {
                    points: ring,
                    closed: false,
                    ..Default::default()
                });
            }
        }
    }

    if !open_paths.is_empty() {
        let half_gap = (gap_mm.max(0.0)) * 0.5;
        for p in &open_paths {
            let mut cur_pts: Vec<[f64; 2]> = vec![p.points[0]];
            for win in p.points.windows(2) {
                let a = win[0];
                let b = win[1];
                if let Some((t, _)) = seg_intersect_params(a, b, cut_start, cut_end) {
                    let sdx = b[0] - a[0];
                    let sdy = b[1] - a[1];
                    let slen = sdx.hypot(sdy).max(1e-9);
                    let dt = if half_gap > 0.01 {
                        (half_gap / slen).min(0.45)
                    } else {
                        0.0
                    };
                    let t_before = (t - dt).max(0.0);
                    let t_after = (t + dt).min(1.0);
                    let hit_a = [a[0] + sdx * t_before, a[1] + sdy * t_before];
                    let hit_b = [a[0] + sdx * t_after, a[1] + sdy * t_after];
                    if (hit_a[0] - cur_pts[cur_pts.len() - 1][0])
                        .hypot(hit_a[1] - cur_pts[cur_pts.len() - 1][1])
                        > 1e-4
                    {
                        cur_pts.push(hit_a);
                    }
                    if cur_pts.len() >= 2 {
                        out.push(VectorSubpath {
                            points: cur_pts,
                            closed: false,
                            ..Default::default()
                        });
                    }
                    cur_pts = vec![hit_b, b];
                } else {
                    cur_pts.push(b);
                }
            }
            if cur_pts.len() >= 2 {
                out.push(VectorSubpath {
                    points: cur_pts,
                    closed: false,
                    ..Default::default()
                });
            }
        }
    }

    if out.is_empty() {
        return Err("Kesim hattı hiçbir şekli bölmedi.".to_string());
    }
    Ok(out)
}

/// CorelDRAW Akıllı Dolgu (Smart Fill):
/// Tüm görünür yolların düzlemsel grafındaki en küçük kapalı yüzü bularak `seed_pt`'yi içeren bölgeyi döndürür.
pub fn smart_fill_region(
    all_paths: &[VectorSubpath],
    seed_pt: [f64; 2],
    snap_gap_mm: f64,
) -> Result<VectorSubpath, String> {
    let mut raw_segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
    for p in all_paths {
        let n = p.points.len();
        if n < 2 {
            continue;
        }
        let seg_count = if p.closed { n } else { n - 1 };
        for si in 0..seg_count {
            let a = p.points[si];
            let b = p.points[(si + 1) % n];
            if (b[0] - a[0]).hypot(b[1] - a[1]) > 1e-4 {
                raw_segs.push((a, b));
            }
        }
    }
    if raw_segs.is_empty() {
        return Err("Akıllı dolgu için tuvalde en az bir kapalı bölge olmalıdır.".to_string());
    }
    if raw_segs.len() > MAX_SMART_FILL_SEGMENTS {
        return Err(
            "Çok fazla segment var (maks. 4000); gereksiz katmanları gizleyip tekrar deneyin."
                .to_string(),
        );
    }

    // 1. Tüm ikili kesişim parametrelerini topla
    let m = raw_segs.len();
    let mut splits: Vec<Vec<f64>> = vec![vec![0.0, 1.0]; m];
    for i in 0..m {
        let (a, b) = raw_segs[i];
        let amin_x = a[0].min(b[0]) - 1e-4;
        let amax_x = a[0].max(b[0]) + 1e-4;
        let amin_y = a[1].min(b[1]) - 1e-4;
        let amax_y = a[1].max(b[1]) + 1e-4;
        for j in (i + 1)..m {
            let (c, d) = raw_segs[j];
            if c[0].max(d[0]) < amin_x
                || c[0].min(d[0]) > amax_x
                || c[1].max(d[1]) < amin_y
                || c[1].min(d[1]) > amax_y
            {
                continue;
            }
            if let Some((t, u)) = seg_intersect_params(a, b, c, d) {
                splits[i].push(t);
                splits[j].push(u);
            }
        }
    }

    // 2. Düğüm birleştirme (snap quantization) & kenar tekilleştirme
    let snap = snap_gap_mm.clamp(0.02, 1.0);
    let mut key_to_id: HashMap<(i64, i64), usize> = HashMap::new();
    let mut verts: Vec<[f64; 2]> = Vec::new();
    let mut vert_counts: Vec<usize> = Vec::new();
    let mut get_vid = |pt: [f64; 2]| -> usize {
        let key = ((pt[0] / snap).round() as i64, (pt[1] / snap).round() as i64);
        if let Some(&id) = key_to_id.get(&key) {
            let c = vert_counts[id] as f64;
            verts[id] = [
                (verts[id][0] * c + pt[0]) / (c + 1.0),
                (verts[id][1] * c + pt[1]) / (c + 1.0),
            ];
            vert_counts[id] += 1;
            id
        } else {
            let id = verts.len();
            key_to_id.insert(key, id);
            verts.push(pt);
            vert_counts.push(1);
            id
        }
    };

    let mut edges: HashSet<(usize, usize)> = HashSet::new();
    for (i, &(a, b)) in raw_segs.iter().enumerate() {
        let ts = &mut splits[i];
        ts.sort_by(|x, y| x.total_cmp(y));
        for pair in ts.windows(2) {
            let t0 = pair[0];
            let t1 = pair[1];
            if (t1 - t0) < 1e-6 {
                continue;
            }
            let p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
            let p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
            let u = get_vid(p0);
            let v = get_vid(p1);
            if u != v {
                let e = if u < v { (u, v) } else { (v, u) };
                edges.insert(e);
            }
        }
    }

    // 3. Sarkık (deg == 1) uçları yinelemeli buda
    loop {
        let mut deg: HashMap<usize, usize> = HashMap::new();
        for &(u, v) in &edges {
            *deg.entry(u).or_default() += 1;
            *deg.entry(v).or_default() += 1;
        }
        let before = edges.len();
        edges.retain(|&(u, v)| deg.get(&u).copied().unwrap_or(0) >= 2 && deg.get(&v).copied().unwrap_or(0) >= 2);
        if edges.len() == before {
            break;
        }
    }
    if edges.len() < 3 {
        return Err("Tıklanan noktada kapalı bir bölge bulunamadı.".to_string());
    }

    // 4. Yönlü yarı-kenar (half-edge) komşuluk listesini açıya göre sırala
    let mut adj: HashMap<usize, Vec<(usize, f64)>> = HashMap::new();
    for &(u, v) in &edges {
        let pu = verts[u];
        let pv = verts[v];
        let ang_uv = (pv[1] - pu[1]).atan2(pv[0] - pu[0]);
        let ang_vu = (pu[1] - pv[1]).atan2(pu[0] - pv[0]);
        adj.entry(u).or_default().push((v, ang_uv));
        adj.entry(v).or_default().push((u, ang_vu));
    }
    for list in adj.values_mut() {
        list.sort_by(|a, b| a.1.total_cmp(&b.1));
    }

    // 5. En küçük kapalı yüzleri (CCW, pozitif alan) dolaş ve seed_pt'yi içeren en küçük yüzü seç
    let mut visited_he: HashSet<(usize, usize)> = HashSet::new();
    let mut best_face: Option<(f64, Vec<[f64; 2]>)> = None;

    for (&u_start, list) in &adj {
        for &(v_start, _) in list {
            if visited_he.contains(&(u_start, v_start)) {
                continue;
            }
            let mut face_verts = Vec::new();
            let mut cur_u = u_start;
            let mut cur_v = v_start;
            let mut ok = false;
            for _ in 0..=edges.len() * 2 + 2 {
                if !visited_he.insert((cur_u, cur_v)) {
                    ok = cur_u == u_start && cur_v == v_start;
                    break;
                }
                face_verts.push(verts[cur_u]);
                let Some(nbs) = adj.get(&cur_v) else {
                    break;
                };
                let Some(pos) = nbs.iter().position(|&(nb, _)| nb == cur_u) else {
                    break;
                };
                let next_pos = (pos + nbs.len() - 1) % nbs.len();
                let next_v = nbs[next_pos].0;
                cur_u = cur_v;
                cur_v = next_v;
                if cur_u == u_start && cur_v == v_start {
                    ok = true;
                    break;
                }
            }
            if !ok || face_verts.len() < 3 {
                continue;
            }
            let area = signed_area(&face_verts);
            if area > 0.05 && point_in_polygon(seed_pt, &face_verts) {
                match &best_face {
                    Some((best_area, _)) if area >= *best_area => {}
                    _ => best_face = Some((area, face_verts)),
                }
            }
        }
    }

    let Some((_, pts)) = best_face else {
        return Err("Tıklanan noktada kapalı bir bölge bulunamadı.".to_string());
    };
    Ok(VectorSubpath {
        points: pts,
        closed: true,
        ..Default::default()
    })
}

/// CorelDRAW Çok Adımlı Kontur (Interactive Multi-Step Contour):
/// Verilen şekillerden `1..=steps` aralığında eşmerkezli ofset halkaları üretir.
pub fn multi_step_contour(
    paths: &[VectorSubpath],
    distance_mm: f64,
    steps: u32,
    join: &str,
    outer_only: bool,
    both_sides: bool,
) -> Result<Vec<Vec<VectorSubpath>>, String> {
    if !distance_mm.is_finite() || distance_mm.abs() < 1e-4 {
        return Err("Kontur adımı 0'dan farklı olmalıdır.".to_string());
    }
    let count = steps.clamp(1, 20);
    let mut rings = Vec::with_capacity(count as usize);
    for step in 1..=count {
        let d = distance_mm * (step as f64);
        if let Ok(res) = offset_vector_paths(paths, d, join, outer_only, both_sides) {
            if !res.is_empty() {
                rings.push(res);
            }
        }
    }
    if rings.is_empty() {
        return Err("Bu ayarlarla geçerli çoklu kontur üretilemedi.".to_string());
    }
    Ok(rings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect_poly(x: f64, y: f64, w: f64, h: f64) -> VectorSubpath {
        VectorSubpath {
            points: vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
            closed: true,
            ..Default::default()
        }
    }

    #[test]
    fn virtual_delete_removes_crossed_segment() {
        let h_line = VectorSubpath {
            points: vec![[0.0, 10.0], [20.0, 10.0]],
            closed: false,
            ..Default::default()
        };
        let v_line = VectorSubpath {
            points: vec![[10.0, 0.0], [10.0, 20.0]],
            closed: false,
            ..Default::default()
        };
        let res = virtual_segment_delete(&[h_line, v_line], &[], [14.0, 9.0], [16.0, 11.0], 0.5)
            .expect("virtual delete");
        assert!(!res.is_empty());
        // Sağdaki [10,10]-[20,10] parçası silinmiş olmalı
        assert!(res
            .iter()
            .all(|p| p.points.iter().all(|pt| pt[0] <= 10.1 || pt[1] != 10.0)));
    }

    #[test]
    fn virtual_delete_removes_single_side_of_uncrossed_square() {
        let sq = rect_poly(0.0, 0.0, 20.0, 20.0);
        let res = virtual_segment_delete(&[sq], &[], [10.0, 0.0], [10.0, 0.0], 0.5)
            .expect("virtual delete single edge");
        assert_eq!(res.len(), 1);
        assert!(!res[0].closed);
        assert_eq!(res[0].points.len(), 4);
    }

    #[test]
    fn virtual_delete_splits_against_context_shape_without_modifying_context() {
        let sq_a = rect_poly(0.0, 0.0, 20.0, 20.0);
        let sq_b = rect_poly(10.0, -5.0, 20.0, 30.0);
        let res = virtual_segment_delete(&[sq_a], &[sq_b], [20.0, 10.0], [20.0, 10.0], 0.5)
            .expect("virtual delete with context");
        assert!(!res.is_empty());
        // A'nın B içinde kalan sağ parçası silinmeli; B'ye ait kenarlar (x > 20.1) çıktıya girmemeli
        assert!(res
            .iter()
            .all(|p| p.points.iter().all(|pt| pt[0] <= 10.1)));
    }

    #[test]
    fn virtual_delete_preserves_untouched_closed_subpaths_without_boolean_union() {
        let outer = rect_poly(0.0, 0.0, 40.0, 40.0);
        let inner = rect_poly(10.0, 10.0, 20.0, 20.0);
        let extra = VectorSubpath {
            points: vec![[50.0, 0.0], [70.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let res = virtual_segment_delete(&[outer, inner, extra], &[], [60.0, 0.0], [60.0, 0.0], 0.5)
            .expect("virtual delete extra line");
        assert_eq!(res.len(), 2);
        assert!(res.iter().all(|p| p.closed));
    }

    #[test]
    fn virtual_delete_fast_with_dense_multi_subpath_context() {
        let target = rect_poly(0.0, 0.0, 20.0, 20.0);
        let mut context = Vec::with_capacity(120);
        for i in 0..120 {
            let cx = 5.0 + (i % 12) as f64 * 15.0;
            let cy = 5.0 + (i / 12) as f64 * 15.0;
            let mut pts = Vec::with_capacity(32);
            for k in 0..32 {
                let ang = std::f64::consts::TAU * (k as f64) / 32.0;
                pts.push([cx + ang.cos() * 4.0, cy + ang.sin() * 4.0]);
            }
            context.push(VectorSubpath {
                points: pts,
                closed: true,
                ..Default::default()
            });
        }
        let res = virtual_segment_delete(&[target], &context, [10.0, 20.0], [10.0, 20.0], 0.5)
            .expect("virtual delete dense context");
        assert!(!res.is_empty());
    }

    #[test]
    fn knife_cut_splits_square_into_two_closed_pieces() {
        let sq = rect_poly(0.0, 0.0, 40.0, 20.0);
        let res = knife_cut_paths(&[sq], [20.0, -5.0], [20.0, 25.0], 0.2, true)
            .expect("knife cut");
        assert_eq!(res.len(), 2);
        assert!(res.iter().all(|p| p.closed));
    }

    #[test]
    fn smart_fill_extracts_overlap_region_of_two_squares() {
        let a = rect_poly(0.0, 0.0, 20.0, 20.0);
        let b = rect_poly(10.0, 0.0, 20.0, 20.0);
        let filled = smart_fill_region(&[a, b], [15.0, 10.0], 0.1).expect("smart fill");
        assert!(filled.closed);
        let area = signed_area(&filled.points).abs();
        assert!((area - 200.0).abs() < 2.0, "expected overlap area ~200, got {area}");
    }

    #[test]
    fn multi_step_contour_produces_multiple_concentric_steps() {
        let sq = rect_poly(10.0, 10.0, 20.0, 20.0);
        let rings = multi_step_contour(&[sq], 2.0, 4, "round", false, false)
            .expect("multi contour");
        assert_eq!(rings.len(), 4);
    }
}
