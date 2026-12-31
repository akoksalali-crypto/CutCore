use std::f64::consts::TAU;

use serde::{Deserialize, Serialize};

use super::gcode_engine::VectorSubpath;
use super::vector_ops::offset_vector_paths;

const MAX_STIPPLES: usize = 6000;
const MAX_STONES: usize = 4000;
const STONE_CIRCLE_SEGS: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchFillRequest {
    pub paths: Vec<VectorSubpath>,
    /// `"lines" | "cross_hatch" | "grid" | "concentric" | "spiral" | "stipple_grid"`
    pub pattern: String,
    pub spacing_mm: f64,
    #[serde(default)]
    pub angle_deg: f64,
    #[serde(default)]
    pub inset_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchFillResult {
    pub paths: Vec<VectorSubpath>,
    pub line_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RhinestoneRequest {
    pub paths: Vec<VectorSubpath>,
    /// `"ss6" | "ss8" | "ss10" | "ss12" | "ss16" | "ss20" | "ss30" | "custom"`
    pub stone_size: String,
    #[serde(default)]
    pub custom_stone_mm: Option<f64>,
    pub spacing_mm: f64,
    /// `"outline" | "fill" | "outline_fill"`
    pub layout: String,
    /// `"hex" | "grid"`
    pub pattern: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RhinestoneResult {
    pub paths: Vec<VectorSubpath>,
    pub stone_count: usize,
    pub stone_diameter_mm: f64,
}

fn bounds_of(paths: &[VectorSubpath]) -> Option<(f64, f64, f64, f64)> {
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
    if min_x.is_finite() {
        Some((min_x, min_y, max_x, max_y))
    } else {
        None
    }
}

fn rotate_pt(p: [f64; 2], c: [f64; 2], cos_a: f64, sin_a: f64) -> [f64; 2] {
    let dx = p[0] - c[0];
    let dy = p[1] - c[1];
    [c[0] + dx * cos_a - dy * sin_a, c[1] + dx * sin_a + dy * cos_a]
}

fn point_in_polys(pt: [f64; 2], polys: &[VectorSubpath]) -> bool {
    let [px, py] = pt;
    let mut inside = false;
    for sp in polys {
        let pts = &sp.points;
        let n = pts.len();
        if n < 3 {
            continue;
        }
        let mut j = n - 1;
        for i in 0..n {
            let [xi, yi] = pts[i];
            let [xj, yj] = pts[j];
            if ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
            j = i;
        }
    }
    inside
}

fn dist_to_segment(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let vx = b[0] - a[0];
    let vy = b[1] - a[1];
    let l2 = vx * vx + vy * vy;
    if l2 < 1e-12 {
        return (p[0] - a[0]).hypot(p[1] - a[1]);
    }
    let t = (((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2).clamp(0.0, 1.0);
    let proj = [a[0] + t * vx, a[1] + t * vy];
    (p[0] - proj[0]).hypot(p[1] - proj[1])
}

fn min_dist_to_edges(p: [f64; 2], polys: &[VectorSubpath]) -> f64 {
    let mut best = f64::INFINITY;
    for sp in polys {
        let n = sp.points.len();
        for i in 0..n {
            let d = dist_to_segment(p, sp.points[i], sp.points[(i + 1) % n]);
            if d < best {
                best = d;
            }
        }
    }
    best
}

fn emit_hatch_family(
    polys: &[VectorSubpath],
    center: [f64; 2],
    spacing: f64,
    angle_deg: f64,
) -> Vec<VectorSubpath> {
    let rad = angle_deg.to_radians();
    let cos_neg = (-rad).cos();
    let sin_neg = (-rad).sin();
    let cos_pos = rad.cos();
    let sin_pos = rad.sin();

    let rotated: Vec<VectorSubpath> = polys
        .iter()
        .map(|sp| VectorSubpath {
            points: sp
                .points
                .iter()
                .map(|&p| rotate_pt(p, center, cos_neg, sin_neg))
                .collect(),
            closed: true,
            custom_start: false,
        })
        .collect();

    let Some((_, min_y, _, max_y)) = bounds_of(&rotated) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut y = min_y + spacing * 0.5;
    let mut toggle = false;
    while y < max_y {
        let mut xs = Vec::new();
        for sp in &rotated {
            let n = sp.points.len();
            for i in 0..n {
                let a = sp.points[i];
                let b = sp.points[(i + 1) % n];
                if (a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y) {
                    let t = (y - a[1]) / (b[1] - a[1]);
                    xs.push(a[0] + t * (b[0] - a[0]));
                }
            }
        }
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
        for &[x0, x1] in xs.as_chunks::<2>().0 {
            if x1 - x0 > 0.05 {
                let p0 = rotate_pt([x0, y], center, cos_pos, sin_pos);
                let p1 = rotate_pt([x1, y], center, cos_pos, sin_pos);
                segs.push((p0, p1));
            }
        }
        if toggle {
            segs.reverse();
            for (p0, p1) in segs {
                out.push(VectorSubpath {
                    points: vec![p1, p0],
                    closed: false,
                    custom_start: false,
                });
            }
        } else {
            for (p0, p1) in segs {
                out.push(VectorSubpath {
                    points: vec![p0, p1],
                    closed: false,
                    custom_start: false,
                });
            }
        }
        toggle = !toggle;
        y += spacing;
        if out.len() >= 12_000 {
            break;
        }
    }
    out
}

pub fn generate_sketch_fill(req: &SketchFillRequest) -> Result<SketchFillResult, String> {
    let spacing = req.spacing_mm.clamp(0.2, 50.0);
    let inset = req.inset_mm.clamp(0.0, 20.0);
    let closed_polys: Vec<VectorSubpath> = req
        .paths
        .iter()
        .filter(|sp| sp.closed && sp.points.len() >= 3)
        .cloned()
        .collect();
    if closed_polys.is_empty() {
        return Err("Dolgu üretimi için en az bir kapalı vektör şekil seçilmelidir.".to_string());
    }

    let work_polys = if inset > 0.05 {
        offset_vector_paths(&closed_polys, -inset, "round", false, false)
            .unwrap_or_else(|_| closed_polys.clone())
    } else {
        closed_polys
    };
    let Some((min_x, min_y, max_x, max_y)) = bounds_of(&work_polys) else {
        return Err("Geçerli kapalı kontur sınırı bulunamadı.".to_string());
    };
    let center = [(min_x + max_x) * 0.5, (min_y + max_y) * 0.5];

    let paths = match req.pattern.trim().to_ascii_lowercase().as_str() {
        "lines" => emit_hatch_family(&work_polys, center, spacing, req.angle_deg),
        "cross_hatch" => {
            let mut v = emit_hatch_family(&work_polys, center, spacing, req.angle_deg - 45.0);
            v.extend(emit_hatch_family(&work_polys, center, spacing, req.angle_deg + 45.0));
            v
        }
        "grid" => {
            let mut v = emit_hatch_family(&work_polys, center, spacing, req.angle_deg);
            v.extend(emit_hatch_family(&work_polys, center, spacing, req.angle_deg + 90.0));
            v
        }
        "concentric" => {
            let mut out = Vec::new();
            for ring in 1..=120 {
                let d = -(ring as f64) * spacing;
                match offset_vector_paths(&work_polys, d, "round", false, false) {
                    Ok(res) if !res.is_empty() => out.extend(res),
                    _ => break,
                }
            }
            out
        }
        "spiral" => {
            let max_r = (max_x - min_x).hypot(max_y - min_y) * 0.55;
            let k = spacing / TAU;
            let mut theta = 0.0_f64;
            let mut out = Vec::new();
            let mut cur: Vec<[f64; 2]> = Vec::new();
            let mut steps = 0_usize;
            while steps < 25_000 {
                let r = k * theta;
                if r > max_r {
                    break;
                }
                let pt = [center[0] + r * theta.cos(), center[1] + r * theta.sin()];
                if point_in_polys(pt, &work_polys) {
                    cur.push(pt);
                } else if cur.len() >= 2 {
                    out.push(VectorSubpath {
                        points: std::mem::take(&mut cur),
                        closed: false,
                        custom_start: false,
                    });
                } else {
                    cur.clear();
                }
                let dtheta = (spacing * 0.35 / r.max(spacing)).clamp(0.04, 0.35);
                theta += dtheta;
                steps += 1;
            }
            if cur.len() >= 2 {
                out.push(VectorSubpath {
                    points: cur,
                    closed: false,
                    custom_start: false,
                });
            }
            out
        }
        "stipple_grid" => {
            let rad = req.angle_deg.to_radians();
            let cos_a = rad.cos();
            let sin_a = rad.sin();
            let half = (max_x - min_x).hypot(max_y - min_y) * 0.55;
            let arm = (spacing * 0.14).clamp(0.15, 0.35);
            let mut out = Vec::new();
            let mut count = 0_usize;
            let mut gy = -half;
            while gy <= half && count < MAX_STIPPLES {
                let mut gx = -half;
                while gx <= half && count < MAX_STIPPLES {
                    let pt = rotate_pt([center[0] + gx, center[1] + gy], center, cos_a, sin_a);
                    if point_in_polys(pt, &work_polys) {
                        out.push(VectorSubpath {
                            points: vec![[pt[0] - arm, pt[1]], [pt[0] + arm, pt[1]]],
                            closed: false,
                            custom_start: false,
                        });
                        out.push(VectorSubpath {
                            points: vec![[pt[0], pt[1] - arm], [pt[0], pt[1] + arm]],
                            closed: false,
                            custom_start: false,
                        });
                        count += 1;
                    }
                    gx += spacing;
                }
                gy += spacing;
            }
            out
        }
        other => {
            return Err(format!("Bilinmeyen dolgu deseni: '{other}'."));
        }
    };

    let line_count = paths.len();
    Ok(SketchFillResult { paths, line_count })
}

fn resolve_stone_diameter(size: &str, custom: Option<f64>) -> Result<f64, String> {
    let d = match size.trim().to_ascii_lowercase().as_str() {
        "ss6" => 2.0,
        "ss8" => 2.4,
        "ss10" => 2.8,
        "ss12" => 3.1,
        "ss16" => 3.9,
        "ss20" => 4.7,
        "ss30" => 6.4,
        "custom" => custom.unwrap_or(2.8),
        other => {
            return Err(format!(
                "Bilinmeyen taş boyutu: '{other}' (ss6..ss30 veya custom)."
            ));
        }
    };
    if !d.is_finite() || !(0.5..=20.0).contains(&d) {
        return Err("Taş çapı 0.5–20 mm arasında olmalıdır.".to_string());
    }
    Ok(d)
}

fn circle_subpath(c: [f64; 2], radius: f64) -> VectorSubpath {
    let mut pts = Vec::with_capacity(STONE_CIRCLE_SEGS);
    for i in 0..STONE_CIRCLE_SEGS {
        let a = TAU * (i as f64) / (STONE_CIRCLE_SEGS as f64);
        pts.push([c[0] + radius * a.cos(), c[1] + radius * a.sin()]);
    }
    VectorSubpath {
        points: pts,
        closed: true,
        custom_start: false,
    }
}

pub fn generate_rhinestone_template(req: &RhinestoneRequest) -> Result<RhinestoneResult, String> {
    let diam = resolve_stone_diameter(&req.stone_size, req.custom_stone_mm)?;
    let radius = diam * 0.5;
    let spacing = req.spacing_mm.clamp(0.2, 25.0);
    let pitch = diam + spacing;

    let polys: Vec<VectorSubpath> = req
        .paths
        .iter()
        .filter(|sp| sp.points.len() >= 2)
        .cloned()
        .collect();
    let closed_polys: Vec<VectorSubpath> = polys
        .iter()
        .filter(|sp| sp.closed && sp.points.len() >= 3)
        .cloned()
        .collect();
    if polys.is_empty() {
        return Err("Taş şablonu için en az bir vektör şekil seçilmelidir.".to_string());
    }

    let layout = req.layout.trim().to_ascii_lowercase();
    let do_outline = layout == "outline" || layout == "outline_fill";
    let do_fill = layout == "fill" || layout == "outline_fill";
    if !do_outline && !do_fill {
        return Err(format!("Bilinmeyen yerleşim modu: '{layout}'."));
    }

    let mut centers: Vec<[f64; 2]> = Vec::new();
    let mut outline_centers: Vec<[f64; 2]> = Vec::new();

    if do_outline {
        for sp in &polys {
            let n = sp.points.len();
            let seg_count = if sp.closed { n } else { n - 1 };
            let mut acc = 0.0_f64;
            let mut last_placed: Option<[f64; 2]> = None;
            for i in 0..seg_count {
                if centers.len() >= MAX_STONES {
                    break;
                }
                let a = sp.points[i];
                let b = sp.points[(i + 1) % n];
                let len = (b[0] - a[0]).hypot(b[1] - a[1]);
                if len < 1e-6 {
                    continue;
                }
                let mut d = if last_placed.is_none() {
                    0.0
                } else {
                    (pitch - acc).max(0.0)
                };
                while d <= len && centers.len() < MAX_STONES {
                    let t = d / len;
                    let pt = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
                    let ok = match last_placed {
                        None => true,
                        Some(prev) => (pt[0] - prev[0]).hypot(pt[1] - prev[1]) >= pitch * 0.88,
                    };
                    let ok_first = if sp.closed && !outline_centers.is_empty() {
                        (pt[0] - outline_centers[0][0]).hypot(pt[1] - outline_centers[0][1]) >= pitch * 0.88
                    } else {
                        true
                    };
                    if ok && ok_first {
                        centers.push(pt);
                        outline_centers.push(pt);
                        last_placed = Some(pt);
                    }
                    d += pitch;
                }
                acc = (acc + len) % pitch;
            }
        }
    }

    if do_fill && !closed_polys.is_empty() {
        if let Some((min_x, min_y, max_x, max_y)) = bounds_of(&closed_polys) {
            let is_hex = req.pattern.trim().eq_ignore_ascii_case("hex");
            let row_dy = if is_hex {
                pitch * (3.0_f64.sqrt() * 0.5)
            } else {
                pitch
            };
            let mut y = min_y + radius;
            let mut row_idx = 0_usize;
            while y <= max_y - radius && centers.len() < MAX_STONES {
                let x_off = if is_hex && row_idx % 2 == 1 {
                    pitch * 0.5
                } else {
                    0.0
                };
                let mut x = min_x + radius + x_off;
                while x <= max_x - radius && centers.len() < MAX_STONES {
                    let pt = [x, y];
                    if point_in_polys(pt, &closed_polys)
                        && min_dist_to_edges(pt, &closed_polys) >= radius * 0.85
                    {
                        let clear_outline = outline_centers
                            .iter()
                            .all(|oc| (pt[0] - oc[0]).hypot(pt[1] - oc[1]) >= pitch * 0.92);
                        if clear_outline {
                            centers.push(pt);
                        }
                    }
                    x += pitch;
                }
                y += row_dy;
                row_idx += 1;
            }
        }
    }

    let paths: Vec<VectorSubpath> = centers
        .iter()
        .map(|&c| circle_subpath(c, radius))
        .collect();
    let stone_count = paths.len();
    Ok(RhinestoneResult {
        paths,
        stone_count,
        stone_diameter_mm: diam,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_square() -> Vec<VectorSubpath> {
        vec![VectorSubpath {
            points: vec![[0.0, 0.0], [40.0, 0.0], [40.0, 40.0], [0.0, 40.0]],
            closed: true,
            custom_start: false,
        }]
    }

    #[test]
    fn sketch_fill_generates_lines_concentric_spiral_and_stipple() {
        let sq = sample_square();
        for pat in ["lines", "cross_hatch", "grid", "concentric", "spiral", "stipple_grid"] {
            let res = generate_sketch_fill(&SketchFillRequest {
                paths: sq.clone(),
                pattern: pat.into(),
                spacing_mm: 4.0,
                angle_deg: 30.0,
                inset_mm: 1.0,
            })
            .expect(pat);
            assert!(res.line_count > 0, "pattern={pat} boş döndü");
        }
    }

    #[test]
    fn rhinestone_template_places_outline_and_hex_fill_stones() {
        let sq = sample_square();
        let res = generate_rhinestone_template(&RhinestoneRequest {
            paths: sq,
            stone_size: "ss10".into(),
            custom_stone_mm: None,
            spacing_mm: 1.0,
            layout: "outline_fill".into(),
            pattern: "hex".into(),
        })
        .expect("rhinestone");
        assert!((res.stone_diameter_mm - 2.8).abs() < 1e-6);
        assert!(res.stone_count > 20, "stone_count={}", res.stone_count);
        assert!(res.paths.iter().all(|p| p.closed && p.points.len() == STONE_CIRCLE_SEGS));
    }
}
