use std::f64::consts::PI;

use super::gcode_engine::VectorSubpath;

#[inline]
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Gelişmiş sürüklemeli bıçak (Drag-Knife) telafisi:
/// - `lead_in_align`: Başlangıçta bıçak ucunu ilk kenar doğrultusuna oturtan hizalama hareketi.
/// - Uyarlanabilir swivel yay adım sayısı (`3..=12`).
/// - `overcut_mm`: Kapalı konturlarda başlangıç köşesine dönüldükten sonra temiz ayrılma için taşma kesimi.
pub fn apply_drag_knife_compensation_ext(
    pts: &[[f64; 2]],
    closed: bool,
    blade_offset_mm: f64,
    swivel_min_angle_deg: f64,
    overcut_mm: f64,
    lead_in_align: bool,
) -> Vec<[f64; 2]> {
    let off = blade_offset_mm.clamp(0.0, 5.0);
    if off <= 0.01 || pts.len() < 2 {
        return pts.to_vec();
    }

    let mut ring: Vec<[f64; 2]> = pts.to_vec();
    if closed && dist(ring[0], ring[ring.len() - 1]) > 1e-4 {
        ring.push(pts[0]);
    }
    if ring.len() < 2 {
        return ring;
    }

    let min_rad = swivel_min_angle_deg.clamp(5.0, 90.0).to_radians();
    let mut out: Vec<[f64; 2]> = Vec::with_capacity(ring.len() * 4);

    let p0 = ring[0];
    let p1 = ring[1];
    let l0 = dist(p0, p1);
    let u0 = if l0 > 1e-5 {
        Some([(p1[0] - p0[0]) / l0, (p1[1] - p0[1]) / l0])
    } else {
        None
    };

    if let Some(u) = u0 {
        if lead_in_align {
            // Bıçak taşıyıcısını giriş yönüne hizalamak için kısa oturma adımı
            out.push(p0);
        }
        out.push([p0[0] + u[0] * off, p0[1] + u[1] * off]);
    } else {
        out.push(p0);
    }

    let seg_count = ring.len() - 1;
    for i in 0..seg_count {
        let a = ring[i];
        let b = ring[i + 1];
        let l1 = dist(a, b);
        if l1 < 1e-5 {
            continue;
        }
        let u1 = [(b[0] - a[0]) / l1, (b[1] - a[1]) / l1];

        // Overcut: bıçak ucunun köşeye tam ulaşması için köşe doğrultusunda +off ileri git
        let overcut_pt = [b[0] + u1[0] * off, b[1] + u1[1] * off];
        out.push(overcut_pt);

        let next_idx = if i + 1 < seg_count {
            Some(i + 1)
        } else if closed && seg_count >= 2 {
            Some(0)
        } else {
            None
        };

        if let Some(ni) = next_idx {
            let c = ring[ni + 1];
            let l2 = dist(b, c);
            if l2 > 1e-5 {
                let u2 = [(c[0] - b[0]) / l2, (c[1] - b[1]) / l2];
                let a1 = u1[1].atan2(u1[0]);
                let a2 = u2[1].atan2(u2[0]);
                let mut delta = a2 - a1;
                while delta > PI {
                    delta -= 2.0 * PI;
                }
                while delta < -PI {
                    delta += 2.0 * PI;
                }
                if delta.abs() >= min_rad {
                    let steps = ((delta.abs() / 0.25).ceil() as usize).clamp(3, 12);
                    for s in 1..=steps {
                        let ang = a1 + delta * (s as f64 / steps as f64);
                        out.push([b[0] + off * ang.cos(), b[1] + off * ang.sin()]);
                    }
                }
            }
        }
    }

    // Kapalı konturlarda temiz ayrılma için kapanma taşma kesimi (closing overcut)
    if closed && overcut_mm > 0.01 {
        if let Some(u) = u0 {
            let extra = overcut_mm.clamp(0.0, 5.0).min(l0 * 0.5);
            if extra > 0.01 {
                out.push([p0[0] + u[0] * (off + extra), p0[1] + u[1] * (off + extra)]);
            }
        }
    }

    out
}

fn point_in_polygons(pt: [f64; 2], polys: &[&[[f64; 2]]]) -> bool {
    let [px, py] = pt;
    let mut inside = false;
    for poly in polys {
        let n = poly.len();
        if n < 3 {
            continue;
        }
        let mut j = n - 1;
        for i in 0..n {
            let [xi, yi] = poly[i];
            let [xj, yj] = poly[j];
            if ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
            j = i;
        }
    }
    inside
}

fn clip_axis_line(
    fixed_coord: f64,
    lo: f64,
    hi: f64,
    is_horizontal: bool,
    polys: &[&[[f64; 2]]],
    clearance: f64,
) -> Vec<VectorSubpath> {
    let mut cuts = vec![lo, hi];
    for poly in polys {
        let n = poly.len();
        if n < 3 {
            continue;
        }
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            let (ac, bc, ao, bo) = if is_horizontal {
                (a[1], b[1], a[0], b[0])
            } else {
                (a[0], b[0], a[1], b[1])
            };
            if (ac <= fixed_coord && bc > fixed_coord) || (bc <= fixed_coord && ac > fixed_coord) {
                let t = (fixed_coord - ac) / (bc - ac);
                let hit = ao + t * (bo - ao);
                if hit > lo + 1e-6 && hit < hi - 1e-6 {
                    cuts.push(hit);
                }
            }
        }
    }
    cuts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-5);

    let mut out = Vec::new();
    for win in cuts.windows(2) {
        let a = win[0];
        let b = win[1];
        if b - a <= 1e-4 {
            continue;
        }
        let mid = (a + b) * 0.5;
        let mid_pt = if is_horizontal {
            [mid, fixed_coord]
        } else {
            [fixed_coord, mid]
        };
        if point_in_polygons(mid_pt, polys) {
            continue;
        }
        let on_lo = (a - lo).abs() < 1e-4;
        let on_hi = (b - hi).abs() < 1e-4;
        let s0 = if on_lo { 0.0 } else { clearance };
        let s1 = if on_hi { 0.0 } else { clearance };
        let eff_len = (b - a) - s0 - s1;
        let min_keep = if !on_lo && !on_hi { 1.5 } else { 0.5 };
        if eff_len < min_keep {
            continue;
        }
        let c0 = a + s0;
        let c1 = b - s1;
        let pts = if is_horizontal {
            vec![[c0, fixed_coord], [c1, fixed_coord]]
        } else {
            vec![[fixed_coord, c0], [fixed_coord, c1]]
        };
        out.push(VectorSubpath {
            points: pts,
            closed: false,
            custom_start: false,
        });
    }
    out
}

/// Tasarım konturlarını (`clearance_mm` geri çekilme payıyla) koruyarak ayıklama çizgilerini kırpar.
pub fn generate_weeding_box_and_lines_smart(
    paths: &[VectorSubpath],
    margin_mm: f64,
    h_lines: usize,
    v_lines: usize,
    clearance_mm: f64,
) -> Vec<VectorSubpath> {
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
    if !min_x.is_finite() {
        return Vec::new();
    }

    let pad = margin_mm.clamp(1.0, 50.0);
    let clearance = clearance_mm.clamp(0.0, 20.0);
    let x0 = min_x - pad;
    let y0 = min_y - pad;
    let x1 = max_x + pad;
    let y1 = max_y + pad;

    let polys: Vec<&[[f64; 2]]> = paths
        .iter()
        .filter(|sp| sp.closed && sp.points.len() >= 3)
        .map(|sp| sp.points.as_slice())
        .collect();

    let hl = h_lines.min(20);
    let vl = v_lines.min(20);
    let mut out = Vec::with_capacity(1 + (hl + vl) * 2);
    out.push(VectorSubpath {
        points: vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        closed: true,
        custom_start: false,
    });

    for i in 1..=hl {
        let t = i as f64 / (hl + 1) as f64;
        let y = y0 + t * (y1 - y0);
        out.extend(clip_axis_line(y, x0, x1, true, &polys, clearance));
    }
    for i in 1..=vl {
        let t = i as f64 / (vl + 1) as f64;
        let x = x0 + t * (x1 - x0);
        out.extend(clip_axis_line(x, y0, y1, false, &polys, clearance));
    }

    out
}

/// Bıçak basıncı/derinliği testi için klasik kare içinde üçgen kesim deseni (`10×10 mm`).
pub fn generate_vinyl_test_cut(size_mm: f64) -> Vec<VectorSubpath> {
    let s = size_mm.clamp(6.0, 50.0);
    let m = s * 0.16;
    vec![
        VectorSubpath {
            points: vec![[0.0, 0.0], [s, 0.0], [s, s], [0.0, s]],
            closed: true,
            custom_start: false,
        },
        VectorSubpath {
            points: vec![[m, m], [s - m, m], [s * 0.5, s - m]],
            closed: true,
            custom_start: false,
        },
    ]
}

/// Çok renkli vinil / HTV katmanlarını üst üste hizalamak için köşe hizalama işaretleri üretir.
pub fn generate_vinyl_registration_marks(
    paths: &[VectorSubpath],
    margin_mm: f64,
    size_mm: f64,
    shape_kind: &str,
    four_corners: bool,
) -> Vec<VectorSubpath> {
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
    if !min_x.is_finite() {
        return Vec::new();
    }

    let s = size_mm.clamp(2.0, 30.0);
    let half = s * 0.5;
    let m = margin_mm.clamp(0.0, 50.0);

    let left_cx = min_x + half;
    let right_cx = if max_x - min_x < s * 2.5 {
        min_x + s * 2.5 - half
    } else {
        max_x - half
    };
    let top_cy = max_y + m + half;
    let bot_cy = min_y - m - half;

    let mut centers = vec![[left_cx, top_cy], [right_cx, top_cy]];
    if four_corners {
        centers.push([left_cx, bot_cy]);
        centers.push([right_cx, bot_cy]);
    }

    let mut out = Vec::with_capacity(centers.len() * 3);
    for [cx, cy] in centers {
        match shape_kind {
            "diamond" => {
                out.push(VectorSubpath {
                    points: vec![
                        [cx, cy + half],
                        [cx + half, cy],
                        [cx, cy - half],
                        [cx - half, cy],
                    ],
                    closed: true,
                    custom_start: false,
                });
            }
            "cross_box" => {
                out.push(VectorSubpath {
                    points: vec![
                        [cx - half, cy - half],
                        [cx + half, cy - half],
                        [cx + half, cy + half],
                        [cx - half, cy + half],
                    ],
                    closed: true,
                    custom_start: false,
                });
                let arm = half * 0.72;
                out.push(VectorSubpath {
                    points: vec![[cx - arm, cy], [cx + arm, cy]],
                    closed: false,
                    custom_start: false,
                });
                out.push(VectorSubpath {
                    points: vec![[cx, cy - arm], [cx, cy + arm]],
                    closed: false,
                    custom_start: false,
                });
            }
            _ => {
                out.push(VectorSubpath {
                    points: vec![
                        [cx - half, cy - half],
                        [cx + half, cy - half],
                        [cx + half, cy + half],
                        [cx - half, cy + half],
                    ],
                    closed: true,
                    custom_start: false,
                });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_knife_adds_swivel_arcs_at_90_deg_corners() {
        let sq = [[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]];
        let comp = apply_drag_knife_compensation_ext(&sq, true, 0.35, 20.0, 0.0, false);
        assert!(comp.len() > 24, "4 köşe için uyarlanabilir swivel yayı üretilmeli: len={}", comp.len());

        let comp_ext = apply_drag_knife_compensation_ext(&sq, true, 0.35, 20.0, 0.5, true);
        assert!(comp_ext.len() == comp.len() + 2, "lead-in ve closing overcut eklenmeli");
        let last = comp_ext[comp_ext.len() - 1];
        assert!((last[0] - 0.85).abs() < 1e-4 && last[1].abs() < 1e-4);
    }

    #[test]
    fn smart_weeding_clips_lines_around_closed_design_with_clearance() {
        let sq = vec![VectorSubpath {
            points: vec![[10.0, 10.0], [50.0, 10.0], [50.0, 30.0], [10.0, 30.0]],
            closed: true,
            custom_start: false,
        }];
        let weed = generate_weeding_box_and_lines_smart(&sq, 5.0, 1, 0, 1.0);
        // 1 dış kutu + 1 yatay çizgi kare tarafından sol ve sağ 2 parçaya bölünmeli
        assert_eq!(weed.len(), 3, "weed={weed:?}");
        assert!(weed[0].closed);
        let left_seg = &weed[1];
        let right_seg = &weed[2];
        assert!((left_seg.points[0][0] - 5.0).abs() < 1e-3);
        assert!((left_seg.points[1][0] - 9.0).abs() < 1e-3, "1 mm geri çekilmeli");
        assert!((right_seg.points[0][0] - 51.0).abs() < 1e-3, "1 mm geri çekilmeli");
        assert!((right_seg.points[1][0] - 55.0).abs() < 1e-3);
    }

    #[test]
    fn test_cut_generates_valid_closed_paths() {
        let tc = generate_vinyl_test_cut(10.0);
        assert_eq!(tc.len(), 2);
        assert!(tc.iter().all(|p| p.closed));
    }

    #[test]
    fn registration_marks_support_shapes_and_four_corners() {
        let sq = vec![VectorSubpath {
            points: vec![[10.0, 20.0], [90.0, 20.0], [90.0, 60.0], [10.0, 60.0]],
            closed: true,
            custom_start: false,
        }];
        let top_sq = generate_vinyl_registration_marks(&sq, 4.0, 6.0, "square", false);
        assert_eq!(top_sq.len(), 2);
        assert!(top_sq.iter().all(|p| p.closed && p.points.len() == 4));
        // Üst işaretler tasarımın max_y + 4 = 64 mm hizasından başlamalı
        assert!((top_sq[0].points[0][1] - 64.0).abs() < 1e-4);

        let four_diamond = generate_vinyl_registration_marks(&sq, 4.0, 6.0, "diamond", true);
        assert_eq!(four_diamond.len(), 4);
        assert!((four_diamond[2].points[0][1] - 16.0).abs() < 1e-4);

        let cross_box = generate_vinyl_registration_marks(&sq, 3.0, 6.0, "cross_box", false);
        assert_eq!(cross_box.len(), 6);
        assert_eq!(cross_box.iter().filter(|p| p.closed).count(), 2);
        assert_eq!(cross_box.iter().filter(|p| !p.closed).count(), 4);
    }
}
