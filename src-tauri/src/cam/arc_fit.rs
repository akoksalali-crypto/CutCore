use std::f64::consts::PI;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathPrimitive {
    Line {
        to: [f64; 2],
    },
    Arc {
        to: [f64; 2],
        center: [f64; 2],
        radius: f64,
        cw: bool,
    },
}

const MIN_ARC_RADIUS_MM: f64 = 0.5;
const MAX_ARC_RADIUS_MM: f64 = 2500.0;
const MIN_ARC_CHORD_MM: f64 = 0.05;
const MAX_ARC_SWEEP_RAD: f64 = 175.0 * PI / 180.0;

#[inline]
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// 3×3 lineer sistemi kısmi pivotlu Gauss-Jordan ile çözer.
fn solve_3x3(mut m: [[f64; 4]; 3]) -> Option<[f64; 3]> {
    for col in 0..3 {
        let mut piv_row = col;
        let mut max_abs = m[col][col].abs();
        for (row, r) in m.iter().enumerate().take(3).skip(col + 1) {
            let v = r[col].abs();
            if v > max_abs {
                max_abs = v;
                piv_row = row;
            }
        }
        if max_abs < 1e-12 {
            return None;
        }
        if piv_row != col {
            m.swap(col, piv_row);
        }
        let piv = m[col][col];
        for val in &mut m[col][col..4] {
            *val /= piv;
        }
        for row in 0..3 {
            if row == col {
                continue;
            }
            let f = m[row][col];
            if f.abs() > 1e-15 {
                let piv_row = m[col];
                for (dst, src) in m[row][col..4].iter_mut().zip(&piv_row[col..4]) {
                    *dst -= f * src;
                }
            }
        }
    }
    let out = [m[0][3], m[1][3], m[2][3]];
    if out.iter().all(|v| v.is_finite()) {
        Some(out)
    } else {
        None
    }
}

/// Kåsa cebirsel en küçük kareler çember uydurma (ortalama merkezli sayısal kararlı).
fn fit_circle_kasa(pts: &[[f64; 2]]) -> Option<([f64; 2], f64)> {
    let n = pts.len();
    if n < 3 {
        return None;
    }
    let mut mx = 0.0_f64;
    let mut my = 0.0_f64;
    for &[x, y] in pts {
        mx += x;
        my += y;
    }
    mx /= n as f64;
    my /= n as f64;

    // x^2 + y^2 = A*x + B*y + C  -> center = (A/2, B/2), r = sqrt(C + cx^2 + cy^2)
    let mut s_xx = 0.0_f64;
    let mut s_xy = 0.0_f64;
    let mut s_yy = 0.0_f64;
    let mut s_x = 0.0_f64;
    let mut s_y = 0.0_f64;
    let mut s_xz = 0.0_f64;
    let mut s_yz = 0.0_f64;
    let mut s_z = 0.0_f64;

    for &[px, py] in pts {
        let x = px - mx;
        let y = py - my;
        let z = x * x + y * y;
        s_xx += x * x;
        s_xy += x * y;
        s_yy += y * y;
        s_x += x;
        s_y += y;
        s_xz += x * z;
        s_yz += y * z;
        s_z += z;
    }

    let [a, b, c] = solve_3x3([
        [s_xx, s_xy, s_x, s_xz],
        [s_xy, s_yy, s_y, s_yz],
        [s_x, s_y, n as f64, s_z],
    ])?;

    let cx = a * 0.5;
    let cy = b * 0.5;
    let r2 = c + cx * cx + cy * cy;
    if !r2.is_finite() || r2 <= 0.0 {
        return None;
    }
    let r = r2.sqrt();
    if !(MIN_ARC_RADIUS_MM..=MAX_ARC_RADIUS_MM).contains(&r) {
        return None;
    }
    Some(([cx + mx, cy + my], r))
}

fn signed_angle_delta(from: f64, to: f64) -> f64 {
    let mut d = to - from;
    if !d.is_finite() {
        return 0.0;
    }
    let mut g = 0_usize;
    while d > PI && g < 16 {
        d -= 2.0 * PI;
        g += 1;
    }
    while d < -PI && g < 32 {
        d += 2.0 * PI;
        g += 1;
    }
    d
}

fn validate_arc_span(
    span: &[[f64; 2]],
    center: [f64; 2],
    radius: f64,
    tol: f64,
) -> Option<bool> {
    if span.len() < 3 {
        return None;
    }
    if dist(span[0], span[span.len() - 1]) < MIN_ARC_CHORD_MM {
        return None;
    }

    // Tüm köşeler tolerans içinde olmalı
    for &p in span {
        if (dist(p, center) - radius).abs() > tol {
            return None;
        }
    }

    // Tüm segment orta noktaları da yay üstünde olmalı (uzun kiriş sapmasını önler)
    let mut total_sweep = 0.0_f64;
    let mut sign = 0_i8;
    for w in span.windows(2) {
        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
        if (dist(mid, center) - radius).abs() > tol * 1.2 {
            return None;
        }
        let a0 = (w[0][1] - center[1]).atan2(w[0][0] - center[0]);
        let a1 = (w[1][1] - center[1]).atan2(w[1][0] - center[0]);
        let d = signed_angle_delta(a0, a1);
        if d.abs() < 1e-6 || d.abs() > PI * 0.75 {
            return None;
        }
        let cur_sign = if d > 0.0 { 1 } else { -1 };
        if sign == 0 {
            sign = cur_sign;
        } else if sign != cur_sign {
            return None;
        }
        total_sweep += d.abs();
        if total_sweep > MAX_ARC_SWEEP_RAD {
            return None;
        }
    }

    // En az 6 derece toplam açı: neredeyse düz segmentleri G1 olarak bırak
    if total_sweep < 6.0 * PI / 180.0 {
        return None;
    }

    // Yön: CCW = pozitif açı (G3), CW = negatif açı (G2)
    Some(sign < 0)
}

/// Kısa doğru parçalarından oluşan polylinedan GRBL uyumlu `Line` + `Arc (G2/G3)` dizisi üretir.
pub fn fit_arcs_to_polyline(pts: &[[f64; 2]], tolerance_mm: f64) -> Vec<PathPrimitive> {
    let n = pts.len();
    if n < 2 {
        return Vec::new();
    }
    let tol = tolerance_mm.clamp(0.005, 0.5);
    let mut out = Vec::with_capacity(n / 2);
    let mut i = 0_usize;

    while i < n - 1 {
        let mut best: Option<(usize, [f64; 2], f64, bool)> = None;
        let max_k = (n - 1).min(i + 48);

        if i + 2 <= max_k {
            // İlk olarak 3 noktadan yay uydurulabiliyor mu kontrol et
            let mut k = i + 2;
            let mut consecutive_fail = 0_usize;
            while k <= max_k {
                let span = &pts[i..=k];
                if let Some((center, radius)) = fit_circle_kasa(span) {
                    if let Some(cw) = validate_arc_span(span, center, radius, tol) {
                        best = Some((k, center, radius, cw));
                        consecutive_fail = 0;
                    } else {
                        consecutive_fail += 1;
                        if consecutive_fail >= 2 {
                            break;
                        }
                    }
                } else {
                    consecutive_fail += 1;
                    if consecutive_fail >= 2 {
                        break;
                    }
                }
                k += 1;
            }
        }

        if let Some((best_k, center, radius, cw)) = best {
            out.push(PathPrimitive::Arc {
                to: pts[best_k],
                center,
                radius,
                cw,
            });
            i = best_k;
        } else {
            out.push(PathPrimitive::Line { to: pts[i + 1] });
            i += 1;
        }
    }

    out
}

/// Önizleme / süre hesabı için yayı `max_err_mm` kiriş hata sınırıyla örneklendirir (bitiş noktası dahil, başlangıç hariç).
pub fn sample_arc_points(
    start: [f64; 2],
    end: [f64; 2],
    center: [f64; 2],
    radius: f64,
    cw: bool,
    max_err_mm: f64,
) -> Vec<[f64; 2]> {
    let a0 = (start[1] - center[1]).atan2(start[0] - center[0]);
    let a1 = (end[1] - center[1]).atan2(end[0] - center[0]);
    let mut sweep = if cw { a0 - a1 } else { a1 - a0 };
    if !sweep.is_finite() {
        return vec![end];
    }
    let mut sg = 0_usize;
    while sweep <= 0.0 && sg < 16 {
        sweep += 2.0 * PI;
        sg += 1;
    }
    let err = max_err_mm.clamp(0.02, 0.5);
    let r = radius.max(0.1);
    let step_ang = if err < r {
        2.0 * (1.0 - err / r).clamp(-1.0, 1.0).acos()
    } else {
        PI / 8.0
    }
    .max(PI / 180.0);
    let steps = (sweep / step_ang).ceil().clamp(2.0, 64.0) as usize;
    let dir = if cw { -1.0 } else { 1.0 };

    let mut out = Vec::with_capacity(steps);
    for s in 1..steps {
        let ang = a0 + dir * sweep * (s as f64 / steps as f64);
        out.push([center[0] + r * ang.cos(), center[1] + r * ang.sin()]);
    }
    out.push(end);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    #[test]
    fn fits_72_segment_circle_into_few_g2_g3_arcs() {
        let r = 25.0;
        let mut pts: Vec<[f64; 2]> = (0..72)
            .map(|i| {
                let a = (i as f64 / 72.0) * TAU;
                [50.0 + r * a.cos(), 50.0 + r * a.sin()]
            })
            .collect();
        pts.push(pts[0]);

        let prims = fit_arcs_to_polyline(&pts, 0.05);
        let arc_count = prims
            .iter()
            .filter(|p| matches!(p, PathPrimitive::Arc { .. }))
            .count();
        assert!(
            arc_count >= 2 && prims.len() <= 8,
            "72 segmentlik daire en fazla 8 yay/çizgiye sıkışmalı (bulunan: {}, yay: {})",
            prims.len(),
            arc_count
        );
    }

    #[test]
    fn keeps_square_corners_as_lines() {
        let pts = [
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 20.0],
            [0.0, 20.0],
            [0.0, 0.0],
        ];
        let prims = fit_arcs_to_polyline(&pts, 0.05);
        assert_eq!(prims.len(), 4);
        assert!(prims.iter().all(|p| matches!(p, PathPrimitive::Line { .. })));
    }

    #[test]
    fn rejects_huge_radius_near_straight_line() {
        let pts: Vec<[f64; 2]> = (0..10)
            .map(|i| {
                let x = i as f64 * 5.0;
                [x, 0.0005 * (x - 22.5).powi(2) * 0.01]
            })
            .collect();
        let prims = fit_arcs_to_polyline(&pts, 0.05);
        assert!(prims.iter().all(|p| matches!(p, PathPrimitive::Line { .. })));
    }
}
