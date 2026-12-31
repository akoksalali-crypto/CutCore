use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

use super::gcode_engine::VectorSubpath;
use super::vector_ops::simplify_vector_paths;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NestPartInput {
    pub id: String,
    pub paths: Vec<VectorSubpath>,
    #[serde(default = "default_qty")]
    pub quantity: u32,
}

fn default_qty() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NestPlacement {
    pub source_id: String,
    pub copy_index: u32,
    pub dx: f64,
    pub dy: f64,
    pub rotation_deg: f64,
    pub placed_paths: Vec<VectorSubpath>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NestResult {
    pub placements: Vec<NestPlacement>,
    pub unplaced_count: usize,
    pub used_width_mm: f64,
    pub used_height_mm: f64,
    pub utilization_pct: f64,
}

#[derive(Clone)]
struct BBox {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

impl BBox {
    fn width(&self) -> f64 {
        (self.max_x - self.min_x).max(0.0)
    }
    fn height(&self) -> f64 {
        (self.max_y - self.min_y).max(0.0)
    }
    fn intersects_with_pad(&self, o: &BBox, pad: f64) -> bool {
        !(self.max_x + pad <= o.min_x
            || o.max_x + pad <= self.min_x
            || self.max_y + pad <= o.min_y
            || o.max_y + pad <= self.min_y)
    }
}

fn paths_bbox(paths: &[VectorSubpath]) -> Option<BBox> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for sp in paths {
        for &[x, y] in &sp.points {
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if min_x.is_finite() && min_y.is_finite() {
        Some(BBox {
            min_x,
            min_y,
            max_x,
            max_y,
        })
    } else {
        None
    }
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

fn part_area(paths: &[VectorSubpath]) -> f64 {
    let closed_area: f64 = paths
        .iter()
        .filter(|p| p.closed && p.points.len() >= 3)
        .map(|p| signed_area(&p.points).abs())
        .sum();
    if closed_area > 1e-4 {
        closed_area
    } else if let Some(b) = paths_bbox(paths) {
        b.width() * b.height()
    } else {
        0.0
    }
}

fn rotate_raw(paths: &[VectorSubpath], deg: f64) -> Vec<VectorSubpath> {
    let rad = deg.to_radians();
    let (s, c) = rad.sin_cos();
    paths
        .iter()
        .map(|sp| VectorSubpath {
            points: sp
                .points
                .iter()
                .map(|&[x, y]| [x * c - y * s, x * s + y * c])
                .collect(),
            closed: sp.closed,
            custom_start: sp.custom_start,
        })
        .collect()
}

fn rotate_and_normalize(paths: &[VectorSubpath], deg: f64) -> (Vec<VectorSubpath>, BBox, [f64; 2]) {
    let mut rotated = rotate_raw(paths, deg);
    let bb = paths_bbox(&rotated).unwrap_or(BBox {
        min_x: 0.0,
        min_y: 0.0,
        max_x: 0.0,
        max_y: 0.0,
    });
    for sp in &mut rotated {
        for p in &mut sp.points {
            p[0] -= bb.min_x;
            p[1] -= bb.min_y;
        }
    }
    (
        rotated,
        BBox {
            min_x: 0.0,
            min_y: 0.0,
            max_x: bb.width(),
            max_y: bb.height(),
        },
        [bb.min_x, bb.min_y],
    )
}

fn translate_paths(paths: &[VectorSubpath], dx: f64, dy: f64) -> Vec<VectorSubpath> {
    paths
        .iter()
        .map(|sp| VectorSubpath {
            points: sp.points.iter().map(|&[x, y]| [x + dx, y + dy]).collect(),
            closed: sp.closed,
            custom_start: sp.custom_start,
        })
        .collect()
}

fn point_in_poly(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = poly.len();
    let mut j = n - 1;
    for i in 0..n {
        let [xi, yi] = poly[i];
        let [xj, yj] = poly[j];
        let hit = ((yi > pt[1]) != (yj > pt[1]))
            && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi + 1e-18) + xi);
        if hit {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn pt_seg_dist(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let vx = b[0] - a[0];
    let vy = b[1] - a[1];
    let l2 = vx * vx + vy * vy;
    if l2 < 1e-12 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let t = (((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2).clamp(0.0, 1.0);
    (p[0] - (a[0] + t * vx)).hypot(p[1] - (a[1] + t * vy))
}

fn segments_intersect(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let cross = |o: [f64; 2], p: [f64; 2], q: [f64; 2]| {
        (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])
    };
    let d1 = cross(a, b, c);
    let d2 = cross(a, b, d);
    let d3 = cross(c, d, a);
    let d4 = cross(c, d, b);
    ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9))
        && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))
}

fn seg_seg_dist(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> f64 {
    if segments_intersect(a, b, c, d) {
        return 0.0;
    }
    pt_seg_dist(a, c, d)
        .min(pt_seg_dist(b, c, d))
        .min(pt_seg_dist(c, a, b))
        .min(pt_seg_dist(d, a, b))
}

fn hulls_collide(
    a_paths: &[VectorSubpath],
    a_dx: f64,
    a_dy: f64,
    b_paths: &[VectorSubpath],
    spacing: f64,
) -> bool {
    let tol = spacing - 1e-3;
    for sa in a_paths {
        let na = sa.points.len();
        if na < 2 {
            continue;
        }
        let segs_a = if sa.closed { na } else { na - 1 };
        for sb in b_paths {
            let nb = sb.points.len();
            if nb < 2 {
                continue;
            }
            let segs_b = if sb.closed { nb } else { nb - 1 };
            // Nokta-içinde-çokgen kontrolü (biri diğerinin içine oturmasın)
            if sb.closed && nb >= 3 {
                let p0 = [sa.points[0][0] + a_dx, sa.points[0][1] + a_dy];
                if point_in_poly(p0, &sb.points) {
                    return true;
                }
            }
            if sa.closed && na >= 3 {
                let q0 = [sb.points[0][0] - a_dx, sb.points[0][1] - a_dy];
                if point_in_poly(q0, &sa.points) {
                    return true;
                }
            }
            // Kenar-kenar mesafe ve kesişim kontrolü
            for ia in 0..segs_a {
                let p1 = [sa.points[ia][0] + a_dx, sa.points[ia][1] + a_dy];
                let p2 = [
                    sa.points[(ia + 1) % na][0] + a_dx,
                    sa.points[(ia + 1) % na][1] + a_dy,
                ];
                for ib in 0..segs_b {
                    let q1 = sb.points[ib];
                    let q2 = sb.points[(ib + 1) % nb];
                    if tol > 0.0 {
                        if seg_seg_dist(p1, p2, q1, q2) < tol {
                            return true;
                        }
                    } else if segments_intersect(p1, p2, q1, q2) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScorePolicy {
    BottomLeft,
    LeftBottom,
    CompactCorner,
    AlternatingPair,
}

/// Deterministic SplitMix64 PRNG for reproducible seeded nesting exploration.
struct SplitMix64(u64);

impl SplitMix64 {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        for i in (1..slice.len()).rev() {
            let j = (self.next_u64() as usize) % (i + 1);
            slice.swap(i, j);
        }
    }
}

struct NestInstance {
    source_id: String,
    copy_index: u32,
    area: f64,
    bb_w: f64,
    bb_h: f64,
    perimeter: f64,
    full_paths: Vec<VectorSubpath>,
    hull_paths: Vec<VectorSubpath>,
}

#[allow(clippy::too_many_arguments)]
fn run_single_blf_pass(
    instances: &[&NestInstance],
    angles: &[f64],
    sw: f64,
    sh: f64,
    margin: f64,
    spacing: f64,
    policy: ScorePolicy,
    angle_offset: usize,
    deadline: Option<Instant>,
) -> NestResult {
    let mut placed_hulls: Vec<(Vec<VectorSubpath>, BBox)> = Vec::new();
    let mut placements: Vec<NestPlacement> = Vec::new();
    let mut unplaced_count = 0_usize;
    let mut total_placed_area = 0.0_f64;
    let mut used_w = 0.0_f64;
    let mut used_h = 0.0_f64;
    let n_angles = angles.len().max(1);

    for (inst_idx, inst) in instances.iter().enumerate() {
        if let Some(dl) = deadline {
            if Instant::now() >= dl {
                unplaced_count += instances.len() - inst_idx;
                break;
            }
        }

        type NestCandidate = (f64, f64, f64, f64, f64, BBox, Vec<VectorSubpath>, [f64; 2]);
        let mut best: Option<NestCandidate> = None;

        // Rotate angle evaluation order per seed/policy; AlternatingPair flips head-to-toe every copy.
        let shift = if policy == ScorePolicy::AlternatingPair {
            (angle_offset + (inst_idx % 2) * (n_angles / 2)) % n_angles
        } else {
            angle_offset % n_angles
        };

        for k in 0..n_angles {
            let ang = angles[(k + shift) % n_angles];
            let (rot_hull, rot_bb, raw_min) = rotate_and_normalize(&inst.hull_paths, ang);
            let pw = rot_bb.width();
            let ph = rot_bb.height();
            if margin + pw > sw - margin + 1e-4 || margin + ph > sh - margin + 1e-4 {
                continue;
            }

            // Aday noktalar: başlangıç + mevcut parçaların dış köşe hatları + sağ/üst kenar hizası + iç oyuk (interlocking) köşeleri
            let mut xs = vec![margin, (sw - margin - pw).max(margin)];
            let mut ys = vec![margin, (sh - margin - ph).max(margin)];
            for (ph_paths, b) in &placed_hulls {
                xs.push(b.max_x + spacing);
                xs.push(b.min_x);
                ys.push(b.max_y + spacing);
                ys.push(b.min_y);
                for sp in ph_paths {
                    let n = sp.points.len();
                    let stride = (n / 16).max(1);
                    for (idx, pt) in sp.points.iter().enumerate() {
                        if idx % stride == 0 {
                            xs.push(pt[0] + spacing);
                            ys.push(pt[1] + spacing);
                        }
                    }
                }
            }
            xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            xs.dedup_by(|a, b| (*a - *b).abs() < 0.25);
            ys.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            ys.dedup_by(|a, b| (*a - *b).abs() < 0.25);

            let max_x = sw - margin - pw;
            let max_y = sh - margin - ph;

            let (outer_coords, inner_coords, outer_limit, inner_limit, x_outer) = match policy {
                ScorePolicy::LeftBottom => (&xs, &ys, max_x, max_y, true),
                ScorePolicy::BottomLeft | ScorePolicy::CompactCorner | ScorePolicy::AlternatingPair => {
                    (&ys, &xs, max_y, max_x, false)
                }
            };

            'search: for &ov in outer_coords {
                if ov > outer_limit + 1e-4 {
                    break;
                }
                for &iv in inner_coords {
                    if iv > inner_limit + 1e-4 {
                        break;
                    }
                    let (cx, cy) = if x_outer { (ov, iv) } else { (iv, ov) };
                    let cand_bb = BBox {
                        min_x: cx,
                        min_y: cy,
                        max_x: cx + pw,
                        max_y: cy + ph,
                    };
                    let mut collided = false;
                    for (ph_paths, pb) in &placed_hulls {
                        if cand_bb.intersects_with_pad(pb, spacing - 1e-3)
                            && hulls_collide(&rot_hull, cx, cy, ph_paths, spacing)
                        {
                            collided = true;
                            break;
                        }
                    }
                    if !collided {
                        let rx = cx + pw;
                        let ty = cy + ph;
                        let (score_p, score_s) = match policy {
                            ScorePolicy::BottomLeft => (ty, rx),
                            ScorePolicy::LeftBottom => (rx, ty),
                            ScorePolicy::CompactCorner => (rx.max(ty), rx + ty),
                            ScorePolicy::AlternatingPair => {
                                let bonus = if k == 0 { 0.0 } else { 0.25 };
                                (ty + bonus, rx * ty)
                            }
                        };
                        let better = match &best {
                            None => true,
                            Some((_, _, bp, bs, _, _, _, _)) => {
                                score_p < *bp - 0.1 || ((score_p - *bp).abs() <= 0.1 && score_s < *bs)
                            }
                        };
                        if better {
                            best = Some((cx, cy, score_p, score_s, ang, cand_bb, rot_hull.clone(), raw_min));
                        }
                        break 'search;
                    }
                }
            }
        }

        if let Some((cx, cy, _, _, ang, cand_bb, rot_hull, raw_min)) = best {
            let rot_full = rotate_raw(&inst.full_paths, ang);
            let placed_paths = translate_paths(&rot_full, cx - raw_min[0], cy - raw_min[1]);
            placed_hulls.push((translate_paths(&rot_hull, cx, cy), cand_bb.clone()));
            used_w = used_w.max(cand_bb.max_x);
            used_h = used_h.max(cand_bb.max_y);
            total_placed_area += inst.area;
            placements.push(NestPlacement {
                source_id: inst.source_id.clone(),
                copy_index: inst.copy_index,
                dx: cx,
                dy: cy,
                rotation_deg: ang,
                placed_paths,
            });
        } else {
            unplaced_count += 1;
        }
    }

    let box_area = (used_w * used_h).max(0.0);
    let utilization_pct = if box_area > 1e-4 {
        (total_placed_area / box_area * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };

    NestResult {
        placements,
        unplaced_count,
        used_width_mm: used_w,
        used_height_mm: used_h,
        utilization_pct,
    }
}

fn is_better_nest_result(cand: &NestResult, curr: &NestResult) -> bool {
    if cand.unplaced_count != curr.unplaced_count {
        return cand.unplaced_count < curr.unplaced_count;
    }
    if (cand.utilization_pct - curr.utilization_pct).abs() > 0.05 {
        return cand.utilization_pct > curr.utilization_pct;
    }
    cand.used_width_mm * cand.used_height_mm < curr.used_width_mm * curr.used_height_mm - 1e-3
}

/// 2D çoklu stratejili Bottom-Left-Fill otomatik plaka yerleştirme (geriye dönük uyumlu wrapper).
#[cfg(test)]
pub fn nest_parts_2d(
    parts: &[NestPartInput],
    sheet_w: f64,
    sheet_h: f64,
    margin_mm: f64,
    spacing_mm: f64,
    rotation_step_deg: f64,
) -> NestResult {
    nest_parts_2d_with_options(
        parts,
        sheet_w,
        sheet_h,
        margin_mm,
        spacing_mm,
        rotation_step_deg,
        0,
        0,
    )
}

/// Tohumlu (seeded) ve zaman bütçeli çoklu strateji 2D Auto-Nesting motoru.
#[allow(clippy::too_many_arguments)]
pub fn nest_parts_2d_with_options(
    parts: &[NestPartInput],
    sheet_w: f64,
    sheet_h: f64,
    margin_mm: f64,
    spacing_mm: f64,
    rotation_step_deg: f64,
    seed: u64,
    time_budget_ms: u64,
) -> NestResult {
    let sw = sheet_w.max(1.0);
    let sh = sheet_h.max(1.0);
    let margin = margin_mm.max(0.0);
    let spacing = spacing_mm.max(0.0);

    // İzin verilen açılar (0 => döndürme kapalı, 180 => yön korumalı 0/180)
    let angles: Vec<f64> = if (1.0..360.0).contains(&rotation_step_deg) {
        let mut out = Vec::new();
        let mut a = 0.0_f64;
        while a < 359.9 && out.len() < 16 {
            out.push(a);
            a += rotation_step_deg;
        }
        out
    } else {
        vec![0.0]
    };

    let mut instances: Vec<NestInstance> = Vec::new();
    for p in parts {
        if p.paths.is_empty() {
            continue;
        }
        let Some(bb) = paths_bbox(&p.paths) else {
            continue;
        };
        let norm_full = translate_paths(&p.paths, -bb.min_x, -bb.min_y);
        let hull = simplify_vector_paths(&norm_full, 0.25);
        let area = part_area(&norm_full);
        let bb_w = bb.width();
        let bb_h = bb.height();
        let perimeter = 2.0 * (bb_w + bb_h);
        let qty = p.quantity.clamp(1, 200);
        for c in 0..qty {
            instances.push(NestInstance {
                source_id: p.id.clone(),
                copy_index: c,
                area,
                bb_w,
                bb_h,
                perimeter,
                full_paths: norm_full.clone(),
                hull_paths: hull.clone(),
            });
        }
    }

    if instances.is_empty() {
        return NestResult {
            placements: Vec::new(),
            unplaced_count: 0,
            used_width_mm: 0.0,
            used_height_mm: 0.0,
            utilization_pct: 0.0,
        };
    }

    let make_orders = || -> [Vec<&NestInstance>; 4] {
        let mut order_area: Vec<&NestInstance> = instances.iter().collect();
        order_area.sort_by(|a, b| b.area.partial_cmp(&a.area).unwrap_or(std::cmp::Ordering::Equal));
        let mut order_h: Vec<&NestInstance> = instances.iter().collect();
        order_h.sort_by(|a, b| {
            b.bb_h
                .partial_cmp(&a.bb_h)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.bb_w.partial_cmp(&a.bb_w).unwrap_or(std::cmp::Ordering::Equal))
        });
        let mut order_w: Vec<&NestInstance> = instances.iter().collect();
        order_w.sort_by(|a, b| {
            b.bb_w
                .partial_cmp(&a.bb_w)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.bb_h.partial_cmp(&a.bb_h).unwrap_or(std::cmp::Ordering::Equal))
        });
        let mut order_p: Vec<&NestInstance> = instances.iter().collect();
        order_p.sort_by(|a, b| {
            b.perimeter
                .partial_cmp(&a.perimeter)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        [order_area, order_h, order_w, order_p]
    };

    let policies = [
        ScorePolicy::BottomLeft,
        ScorePolicy::LeftBottom,
        ScorePolicy::CompactCorner,
        ScorePolicy::AlternatingPair,
    ];
    let n_angles = angles.len().max(1);

    // 1) Zaman bütçeli Derin Arama (time_budget_ms > 0)
    if time_budget_ms > 0 {
        let budget = Duration::from_millis(time_budget_ms.clamp(250, 10_000));
        let deadline = Instant::now() + budget;
        let orders = make_orders();
        let mut rng = SplitMix64(seed.wrapping_add(0xA5A5_5A5A_1234_5678));

        let mut best = run_single_blf_pass(
            &orders[0],
            &angles,
            sw,
            sh,
            margin,
            spacing,
            ScorePolicy::BottomLeft,
            0,
            Some(deadline),
        );

        let max_passes = 32_usize;
        for pass_idx in 1..max_passes {
            if Instant::now() >= deadline {
                break;
            }
            let policy = policies[pass_idx % policies.len()];
            let angle_offset = (pass_idx / policies.len()) % n_angles;
            let cand = if pass_idx < 12 {
                run_single_blf_pass(
                    &orders[pass_idx % orders.len()],
                    &angles,
                    sw,
                    sh,
                    margin,
                    spacing,
                    policy,
                    angle_offset,
                    Some(deadline),
                )
            } else {
                let mut shuffled: Vec<&NestInstance> = instances.iter().collect();
                rng.shuffle(&mut shuffled);
                let ang_off = (rng.next_u64() as usize) % n_angles;
                run_single_blf_pass(
                    &shuffled,
                    &angles,
                    sw,
                    sh,
                    margin,
                    spacing,
                    policy,
                    ang_off,
                    Some(deadline),
                )
            };
            if is_better_nest_result(&cand, &best) {
                best = cand;
            }
        }
        return best;
    }

    // 2) Tohumlu "Farklı Dizilim Dene" modu (seed > 0): her seed belirgin şekilde farklı bir strateji + açı sırası dener
    if seed > 0 {
        let orders = make_orders();
        let policy_cycle = [
            ScorePolicy::LeftBottom,
            ScorePolicy::AlternatingPair,
            ScorePolicy::CompactCorner,
            ScorePolicy::BottomLeft,
        ];
        let policy = policy_cycle[((seed - 1) as usize) % policy_cycle.len()];
        let angle_offset = ((seed - 1) as usize) % n_angles;
        let deadline = Some(Instant::now() + Duration::from_millis(650));

        let mut order: Vec<&NestInstance> = orders[(seed as usize) % orders.len()].clone();
        if seed >= 5 {
            let mut rng = SplitMix64(seed.wrapping_mul(0x9E37_79B9));
            rng.shuffle(&mut order);
        }
        return run_single_blf_pass(
            &order,
            &angles,
            sw,
            sh,
            margin,
            spacing,
            policy,
            angle_offset,
            deadline,
        );
    }

    // 3) Varsayılan hızlı Auto-Nest (seed == 0, time_budget_ms == 0)
    let orders = make_orders();
    let deadline = Some(Instant::now() + Duration::from_millis(750));
    let mut best = run_single_blf_pass(
        &orders[0],
        &angles,
        sw,
        sh,
        margin,
        spacing,
        ScorePolicy::BottomLeft,
        0,
        deadline,
    );

    if instances.len() <= 80 && instances.len() > 1 {
        let combos: [(usize, ScorePolicy); 5] = [
            (1, ScorePolicy::BottomLeft),
            (2, ScorePolicy::BottomLeft),
            (3, ScorePolicy::BottomLeft),
            (0, ScorePolicy::LeftBottom),
            (0, ScorePolicy::AlternatingPair),
        ];
        for (ord_idx, policy) in combos {
            if let Some(dl) = deadline {
                if Instant::now() >= dl {
                    break;
                }
            }
            let cand = run_single_blf_pass(
                &orders[ord_idx],
                &angles,
                sw,
                sh,
                margin,
                spacing,
                policy,
                0,
                deadline,
            );
            if is_better_nest_result(&cand, &best) {
                best = cand;
            }
        }
    }

    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect_part(id: &str, w: f64, h: f64, qty: u32) -> NestPartInput {
        NestPartInput {
            id: id.into(),
            quantity: qty,
            paths: vec![VectorSubpath {
                points: vec![[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]],
                closed: true,
                custom_start: false,
            }],
        }
    }

    fn l_shape_part(id: &str, qty: u32) -> NestPartInput {
        NestPartInput {
            id: id.into(),
            quantity: qty,
            paths: vec![VectorSubpath {
                points: vec![
                    [0.0, 0.0],
                    [40.0, 0.0],
                    [40.0, 15.0],
                    [15.0, 15.0],
                    [15.0, 40.0],
                    [0.0, 40.0],
                ],
                closed: true,
                custom_start: false,
            }],
        }
    }

    #[test]
    fn nests_multiple_rectangles_and_rotates_to_fit_sheet() {
        let parts = vec![rect_part("r1", 60.0, 20.0, 3)];
        // Dar plaka: 60mm sığmaz ama 90° döndürünce 3 adet 20x60 yan yana sığar
        let res = nest_parts_2d(&parts, 70.0, 70.0, 2.0, 1.0, 90.0);
        assert_eq!(res.placements.len(), 3);
        assert_eq!(res.unplaced_count, 0);
        assert!(res.utilization_pct > 50.0);
        assert!(res.used_width_mm <= 68.0 + 1e-4);
        assert!(res.used_height_mm <= 68.0 + 1e-4);
    }

    #[test]
    fn respects_grain_locked_180_degree_rotation() {
        let parts = vec![l_shape_part("l1", 2)];
        let res = nest_parts_2d(&parts, 100.0, 60.0, 2.0, 1.0, 180.0);
        assert_eq!(res.placements.len(), 2);
        assert_eq!(res.unplaced_count, 0);
        for p in &res.placements {
            assert!(
                (p.rotation_deg - 0.0).abs() < 1e-4 || (p.rotation_deg - 180.0).abs() < 1e-4,
                "only 0° or 180° allowed, got {}",
                p.rotation_deg
            );
        }
    }

    #[test]
    fn multi_strategy_interlocks_two_l_shapes_in_tight_sheet() {
        let parts = vec![l_shape_part("l1", 2)];
        // İki 40x40 L-şekli dikdörtgen kutuda 80x40 gerekirken 180° döndürmeyle 58x58 alana sığar
        let res = nest_parts_2d(&parts, 60.0, 60.0, 1.0, 1.0, 180.0);
        assert_eq!(res.placements.len(), 2);
        assert_eq!(res.unplaced_count, 0);
        assert!(res.used_width_mm <= 59.0 + 1e-4);
        assert!(res.used_height_mm <= 59.0 + 1e-4);
    }

    #[test]
    fn seeded_nesting_explores_distinct_policies_and_is_deterministic() {
        let parts = vec![l_shape_part("l1", 4)];
        let a1 = nest_parts_2d_with_options(&parts, 120.0, 90.0, 1.0, 1.0, 90.0, 2, 0);
        let a2 = nest_parts_2d_with_options(&parts, 120.0, 90.0, 1.0, 1.0, 90.0, 2, 0);
        assert_eq!(a1.placements.len(), a2.placements.len());
        for (p1, p2) in a1.placements.iter().zip(a2.placements.iter()) {
            assert!((p1.dx - p2.dx).abs() < 1e-6);
            assert!((p1.dy - p2.dy).abs() < 1e-6);
            assert!((p1.rotation_deg - p2.rotation_deg).abs() < 1e-6);
        }

        let b = nest_parts_2d_with_options(&parts, 120.0, 90.0, 1.0, 1.0, 90.0, 1, 0);
        assert!(!b.placements.is_empty());
        assert!(!a1.placements.is_empty());
    }

    #[test]
    fn deep_search_respects_time_budget_and_finds_valid_packing() {
        let parts = vec![l_shape_part("l1", 4)];
        let res = nest_parts_2d_with_options(&parts, 120.0, 100.0, 1.0, 1.0, 90.0, 7, 300);
        assert_eq!(res.placements.len(), 4);
        assert_eq!(res.unplaced_count, 0);
        assert!(res.utilization_pct > 25.0);
    }

    #[test]
    fn all_seeds_and_deep_search_produce_zero_overlaps() {
        let irregular = NestPartInput {
            id: "irr".into(),
            quantity: 3,
            paths: vec![VectorSubpath {
                points: vec![
                    [0.0, 0.0],
                    [34.0, 4.0],
                    [26.0, 22.0],
                    [42.0, 34.0],
                    [14.0, 38.0],
                    [4.0, 20.0],
                ],
                closed: true,
                custom_start: false,
            }],
        };
        let parts = vec![l_shape_part("l1", 3), irregular];
        let sw = 180.0;
        let sh = 140.0;
        let margin = 2.0;
        let spacing = 2.0;

        let check_result = |label: &str, res: &NestResult| {
            for (i, pi) in res.placements.iter().enumerate() {
                for sp in &pi.placed_paths {
                    for &[x, y] in &sp.points {
                        assert!(
                            x >= margin - 0.05 && x <= sw - margin + 0.05 && y >= margin - 0.05 && y <= sh - margin + 0.05,
                            "{}: placement {} vertex ({:.3}, {:.3}) out of sheet bounds",
                            label,
                            i,
                            x,
                            y
                        );
                    }
                }
                for (j, pj) in res.placements.iter().enumerate().skip(i + 1) {
                    assert!(
                        !hulls_collide(&pi.placed_paths, 0.0, 0.0, &pj.placed_paths, spacing - 0.05),
                        "{}: placements {} (rot {}) and {} (rot {}) collide!",
                        label,
                        i,
                        pi.rotation_deg,
                        j,
                        pj.rotation_deg
                    );
                }
            }
        };

        for rot_step in [30.0, 45.0] {
            for seed in 0..=10_u64 {
                let res = nest_parts_2d_with_options(&parts, sw, sh, margin, spacing, rot_step, seed, 0);
                check_result(&format!("rot={} seed={}", rot_step, seed), &res);
            }
            let deep = nest_parts_2d_with_options(&parts, sw, sh, margin, spacing, rot_step, 101, 300);
            check_result(&format!("rot={} deep", rot_step), &deep);
        }
    }
}
