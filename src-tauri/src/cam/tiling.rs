use serde::{Deserialize, Serialize};

use super::gcode_engine::VectorSubpath;

pub const MAX_TILES: usize = 4096;
pub const MARK_MARGIN_MM: f64 = 4.0;
pub const MARK_ARM_MM: f64 = 8.0;
pub const MARK_STROKE_MM: f64 = 0.6;
pub const GUIDE_LENGTH_MM: f64 = 5.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TilePlanRequest {
    pub paths: Vec<VectorSubpath>,
    pub sheet_width_mm: f64,
    pub sheet_height_mm: f64,
    #[serde(default)]
    pub overlap_mm: f64,
    #[serde(default = "default_true")]
    pub add_reg_marks: bool,
    #[serde(default = "default_true")]
    pub skip_empty: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileSheetOutput {
    pub col: usize,
    pub row: usize,
    pub origin_x_mm: f64,
    pub origin_y_mm: f64,
    pub width_mm: f64,
    pub height_mm: f64,
    pub paths: Vec<VectorSubpath>,
    pub mark_paths: Vec<VectorSubpath>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TilePlanResult {
    pub cols: usize,
    pub rows: usize,
    pub total_sheets: usize,
    pub non_empty_sheets: usize,
    pub board_width_mm: f64,
    pub board_height_mm: f64,
    pub sheets: Vec<TileSheetOutput>,
}

fn axis_tiles(span: f64, sheet: f64, advance: f64) -> usize {
    if span <= sheet || sheet <= 0.0 || advance <= 0.0 {
        return 1;
    }
    let extra = ((span - sheet) / advance).ceil();
    if !extra.is_finite() || extra <= 0.0 {
        return 1;
    }
    (extra as usize).saturating_add(1)
}

/// Liang–Barsky çizgi segmenti dikdörtgen kırpma.
fn clip_segment_liang_barsky(
    p0: [f64; 2],
    p1: [f64; 2],
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> Option<([f64; 2], [f64; 2], f64, f64)> {
    let dx = p1[0] - p0[0];
    let dy = p1[1] - p0[1];
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;

    let checks = [
        (-dx, p0[0] - x0),
        (dx, x1 - p0[0]),
        (-dy, p0[1] - y0),
        (dy, y1 - p0[1]),
    ];

    for (p, q) in checks {
        if p.abs() < 1e-12 {
            if q < 0.0 {
                return None;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 {
                    return None;
                }
                if r > t0 {
                    t0 = r;
                }
            } else {
                if r < t0 {
                    return None;
                }
                if r < t1 {
                    t1 = r;
                }
            }
        }
    }

    if t1 - t0 < 1e-9 {
        return None;
    }
    let a = [p0[0] + t0 * dx, p0[1] + t0 * dy];
    let b = [p0[0] + t1 * dx, p0[1] + t1 * dy];
    Some((a, b, t0, t1))
}

fn clip_open_polyline(
    pts: &[[f64; 2]],
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> Vec<VectorSubpath> {
    let mut out = Vec::new();
    let mut current: Vec<[f64; 2]> = Vec::new();

    for win in pts.windows(2) {
        if let Some((a, b, t0, t1)) = clip_segment_liang_barsky(win[0], win[1], x0, y0, x1, y1) {
            let la = [a[0] - x0, a[1] - y0];
            let lb = [b[0] - x0, b[1] - y0];
            if current.is_empty() {
                current.push(la);
                current.push(lb);
            } else if t0 <= 1e-6 {
                let last = *current.last().unwrap_or(&la);
                if (last[0] - lb[0]).hypot(last[1] - lb[1]) > 1e-5 {
                    current.push(lb);
                }
            } else {
                if current.len() >= 2 {
                    out.push(VectorSubpath {
                        points: std::mem::take(&mut current),
                        closed: false,
                        custom_start: false,
                    });
                } else {
                    current.clear();
                }
                current.push(la);
                current.push(lb);
            }
            if t1 < 1.0 - 1e-6 && current.len() >= 2 {
                out.push(VectorSubpath {
                    points: std::mem::take(&mut current),
                    closed: false,
                    custom_start: false,
                });
            }
        } else if current.len() >= 2 {
            out.push(VectorSubpath {
                points: std::mem::take(&mut current),
                closed: false,
                custom_start: false,
            });
        } else {
            current.clear();
        }
    }

    if current.len() >= 2 {
        out.push(VectorSubpath {
            points: current,
            closed: false,
            custom_start: false,
        });
    }
    out
}

/// Sutherland–Hodgman tek kenar kırpma yardımcı fonksiyonu.
fn clip_poly_edge<F, I>(input: Vec<[f64; 2]>, inside: F, intersect: I) -> Vec<[f64; 2]>
where
    F: Fn([f64; 2]) -> bool,
    I: Fn([f64; 2], [f64; 2]) -> [f64; 2],
{
    if input.is_empty() {
        return Vec::new();
    }
    let mut output = Vec::with_capacity(input.len() + 2);
    let mut prev = input[input.len() - 1];
    let mut prev_in = inside(prev);

    for curr in input {
        let curr_in = inside(curr);
        if curr_in {
            if !prev_in {
                output.push(intersect(prev, curr));
            }
            output.push(curr);
        } else if prev_in {
            output.push(intersect(prev, curr));
        }
        prev = curr;
        prev_in = curr_in;
    }
    output
}

fn clip_closed_polygon(
    pts: &[[f64; 2]],
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> Option<VectorSubpath> {
    if pts.len() < 3 {
        return None;
    }
    let mut poly = pts.to_vec();
    // Sol kenar: x >= x0
    poly = clip_poly_edge(
        poly,
        |p| p[0] >= x0 - 1e-9,
        |a, b| {
            let t = if (b[0] - a[0]).abs() > 1e-12 {
                (x0 - a[0]) / (b[0] - a[0])
            } else {
                0.0
            };
            [x0, a[1] + t * (b[1] - a[1])]
        },
    );
    // Sağ kenar: x <= x1
    poly = clip_poly_edge(
        poly,
        |p| p[0] <= x1 + 1e-9,
        |a, b| {
            let t = if (b[0] - a[0]).abs() > 1e-12 {
                (x1 - a[0]) / (b[0] - a[0])
            } else {
                0.0
            };
            [x1, a[1] + t * (b[1] - a[1])]
        },
    );
    // Alt kenar: y >= y0
    poly = clip_poly_edge(
        poly,
        |p| p[1] >= y0 - 1e-9,
        |a, b| {
            let t = if (b[1] - a[1]).abs() > 1e-12 {
                (y0 - a[1]) / (b[1] - a[1])
            } else {
                0.0
            };
            [a[0] + t * (b[0] - a[0]), y0]
        },
    );
    // Üst kenar: y <= y1
    poly = clip_poly_edge(
        poly,
        |p| p[1] <= y1 + 1e-9,
        |a, b| {
            let t = if (b[1] - a[1]).abs() > 1e-12 {
                (y1 - a[1]) / (b[1] - a[1])
            } else {
                0.0
            };
            [a[0] + t * (b[0] - a[0]), y1]
        },
    );

    // Ardışık çakışan noktaları temizle
    poly.dedup_by(|a, b| (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-5);
    if poly.len() > 2 {
        let f = poly[0];
        let l = poly[poly.len() - 1];
        if (f[0] - l[0]).hypot(f[1] - l[1]) < 1e-5 {
            poly.pop();
        }
    }
    if poly.len() < 3 {
        return None;
    }

    // Alan sıfıra yakınsa (yalnızca kenara teğet) atla
    let mut area2 = 0.0_f64;
    for i in 0..poly.len() {
        let a = poly[i];
        let b = poly[(i + 1) % poly.len()];
        area2 += a[0] * b[1] - b[0] * a[1];
    }
    if area2.abs() < 1e-4 {
        return None;
    }

    let local: Vec<[f64; 2]> = poly.into_iter().map(|p| [p[0] - x0, p[1] - y0]).collect();
    Some(VectorSubpath {
        points: local,
        closed: true,
        custom_start: false,
    })
}

/// 3 köşe L-braket kayıt işaretleri + komşu bindirme çentikleri (LightCore +Y yukarı koordinatları).
fn build_tile_reg_marks(
    w: f64,
    h: f64,
    col: usize,
    row: usize,
    overlap_mm: f64,
) -> Vec<VectorSubpath> {
    let span = 2.0 * MARK_MARGIN_MM + MARK_ARM_MM;
    if w < span || h < span {
        return Vec::new();
    }
    let m = MARK_MARGIN_MM;
    let a = MARK_ARM_MM;
    let t = MARK_STROKE_MM;
    let mut out = Vec::with_capacity(7);

    // Sol-Üst L-braket
    out.push(VectorSubpath {
        points: vec![
            [m, h - m],
            [m + a, h - m],
            [m + a, h - m - t],
            [m + t, h - m - t],
            [m + t, h - m - a],
            [m, h - m - a],
        ],
        closed: true,
        custom_start: false,
    });
    // Sağ-Üst L-braket
    out.push(VectorSubpath {
        points: vec![
            [w - m, h - m],
            [w - m - a, h - m],
            [w - m - a, h - m - t],
            [w - m - t, h - m - t],
            [w - m - t, h - m - a],
            [w - m, h - m - a],
        ],
        closed: true,
        custom_start: false,
    });
    // Sol-Alt L-braket
    out.push(VectorSubpath {
        points: vec![
            [m, m],
            [m + a, m],
            [m + a, m + t],
            [m + t, m + t],
            [m + t, m + a],
            [m, m + a],
        ],
        closed: true,
        custom_start: false,
    });

    // Bindirme kılavuz çentikleri (komşu paftanın bittiği çizgi)
    if overlap_mm > 0.0 {
        if col > 0 && overlap_mm + t < w {
            out.push(VectorSubpath {
                points: vec![[overlap_mm, 0.0], [overlap_mm, GUIDE_LENGTH_MM]],
                closed: false,
                custom_start: false,
            });
            out.push(VectorSubpath {
                points: vec![[overlap_mm, h], [overlap_mm, (h - GUIDE_LENGTH_MM).max(0.0)]],
                closed: false,
                custom_start: false,
            });
        }
        if row > 0 && overlap_mm + t < h {
            out.push(VectorSubpath {
                points: vec![[0.0, overlap_mm], [GUIDE_LENGTH_MM, overlap_mm]],
                closed: false,
                custom_start: false,
            });
            out.push(VectorSubpath {
                points: vec![[w, overlap_mm], [(w - GUIDE_LENGTH_MM).max(0.0), overlap_mm]],
                closed: false,
                custom_start: false,
            });
        }
    }

    out
}

pub fn plan_vinyl_tiling(req: &TilePlanRequest) -> Result<TilePlanResult, String> {
    let sheet_w = req.sheet_width_mm;
    let sheet_h = req.sheet_height_mm;
    let overlap = req.overlap_mm;

    if !sheet_w.is_finite() || !sheet_h.is_finite() || sheet_w <= 0.0 || sheet_h <= 0.0 {
        return Err("Pafta genişlik ve yüksekliği 0'dan büyük olmalıdır.".to_string());
    }
    if !overlap.is_finite() || overlap < 0.0 || overlap >= sheet_w.min(sheet_h) {
        return Err("Bindirme (overlap) değeri 0 ile en küçük pafta kenarı arasında olmalıdır.".to_string());
    }

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for sp in &req.paths {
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
        return Err("Paftalanacak geçerli vektör yolu bulunamadı.".to_string());
    }

    let board_w = (max_x - min_x).max(0.1);
    let board_h = (max_y - min_y).max(0.1);

    let normalized: Vec<VectorSubpath> = req
        .paths
        .iter()
        .map(|sp| VectorSubpath {
            points: sp.points.iter().map(|p| [p[0] - min_x, p[1] - min_y]).collect(),
            closed: sp.closed,
            custom_start: false,
        })
        .collect();

    let adv_x = sheet_w - overlap;
    let adv_y = sheet_h - overlap;
    let cols = axis_tiles(board_w, sheet_w, adv_x);
    let rows = axis_tiles(board_h, sheet_h, adv_y);
    let total_sheets = cols.saturating_mul(rows);
    if total_sheets > MAX_TILES {
        return Err(format!(
            "Pafta sayısı ({total_sheets}) sınırı ({MAX_TILES}) aşıyor. Daha büyük pafta veya daha küçük bindirme seçin."
        ));
    }

    let mut sheets = Vec::new();
    let mut non_empty_sheets = 0_usize;

    for row in 0..rows {
        for col in 0..cols {
            let x0 = col as f64 * adv_x;
            let y0 = row as f64 * adv_y;
            let x1 = (x0 + sheet_w).min(board_w);
            let y1 = (y0 + sheet_h).min(board_h);
            let tile_w = (x1 - x0).max(0.0);
            let tile_h = (y1 - y0).max(0.0);

            let mut clipped = Vec::new();
            for sp in &normalized {
                if sp.closed {
                    if let Some(c) = clip_closed_polygon(&sp.points, x0, y0, x1, y1) {
                        clipped.push(c);
                    }
                } else {
                    clipped.extend(clip_open_polyline(&sp.points, x0, y0, x1, y1));
                }
            }

            if !clipped.is_empty() {
                non_empty_sheets += 1;
            } else if req.skip_empty {
                continue;
            }

            let mark_paths = if req.add_reg_marks {
                build_tile_reg_marks(tile_w, tile_h, col, row, overlap)
            } else {
                Vec::new()
            };

            sheets.push(TileSheetOutput {
                col,
                row,
                origin_x_mm: x0,
                origin_y_mm: y0,
                width_mm: tile_w,
                height_mm: tile_h,
                paths: clipped,
                mark_paths,
            });
        }
    }

    Ok(TilePlanResult {
        cols,
        rows,
        total_sheets,
        non_empty_sheets,
        board_width_mm: board_w,
        board_height_mm: board_h,
        sheets,
    })
}

pub fn tile_sheet_to_svg(sheet: &TileSheetOutput) -> String {
    let w = sheet.width_mm.max(1.0);
    let h = sheet.height_mm.max(1.0);
    let mut out = String::with_capacity(1024);
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w:.2}mm\" height=\"{h:.2}mm\" viewBox=\"0 0 {w:.2} {h:.2}\">\n"
    ));

    out.push_str("  <g id=\"cut\" fill=\"none\" stroke=\"#EF4444\" stroke-width=\"0.25\">\n");
    for sp in &sheet.paths {
        if sp.points.len() < 2 {
            continue;
        }
        out.push_str("    <path d=\"");
        for (i, &[x, y]) in sp.points.iter().enumerate() {
            let cmd = if i == 0 { 'M' } else { 'L' };
            out.push_str(&format!("{cmd}{x:.3},{:.3} ", h - y));
        }
        if sp.closed {
            out.push('Z');
        }
        out.push_str("\"/>\n");
    }
    out.push_str("  </g>\n");

    if !sheet.mark_paths.is_empty() {
        out.push_str("  <g id=\"registration\" fill=\"none\" stroke=\"#111827\" stroke-width=\"0.3\">\n");
        for sp in &sheet.mark_paths {
            if sp.points.len() < 2 {
                continue;
            }
            out.push_str("    <path d=\"");
            for (i, &[x, y]) in sp.points.iter().enumerate() {
                let cmd = if i == 0 { 'M' } else { 'L' };
                out.push_str(&format!("{cmd}{x:.3},{:.3} ", h - y));
            }
            if sp.closed {
                out.push('Z');
            }
            out.push_str("\"/>\n");
        }
        out.push_str("  </g>\n");
    }

    out.push_str("</svg>\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_oversized_rect_with_overlap_and_marks() {
        let req = TilePlanRequest {
            paths: vec![VectorSubpath {
                points: vec![[0.0, 0.0], [600.0, 0.0], [600.0, 200.0], [0.0, 200.0]],
                closed: true,
                custom_start: false,
            }],
            sheet_width_mm: 300.0,
            sheet_height_mm: 300.0,
            overlap_mm: 15.0,
            add_reg_marks: true,
            skip_empty: true,
        };
        let res = plan_vinyl_tiling(&req).expect("tiling ok");
        assert_eq!(res.cols, 3);
        assert_eq!(res.rows, 1);
        assert_eq!(res.non_empty_sheets, 3);
        // Col 0: 3 L-brackets; Col 1 & 2: 3 L-brackets + 2 overlap ticks
        assert_eq!(res.sheets[0].mark_paths.len(), 3);
        assert_eq!(res.sheets[1].mark_paths.len(), 5);
        assert_eq!(res.sheets[2].mark_paths.len(), 5);
        let svg = tile_sheet_to_svg(&res.sheets[0]);
        assert!(svg.contains("<g id=\"registration\""));
    }

    #[test]
    fn skips_empty_tiles_and_validates_limits() {
        // Diagonal corners leave off-diagonal tiles empty
        let req = TilePlanRequest {
            paths: vec![
                VectorSubpath {
                    points: vec![[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]],
                    closed: true,
                    custom_start: false,
                },
                VectorSubpath {
                    points: vec![[400.0, 400.0], [420.0, 400.0], [420.0, 420.0], [400.0, 420.0]],
                    closed: true,
                    custom_start: false,
                },
            ],
            sheet_width_mm: 200.0,
            sheet_height_mm: 200.0,
            overlap_mm: 0.0,
            add_reg_marks: true,
            skip_empty: true,
        };
        let res = plan_vinyl_tiling(&req).expect("sparse tiling");
        assert_eq!(res.total_sheets, 9);
        assert_eq!(res.non_empty_sheets, 2);

        let bad_ov = TilePlanRequest {
            overlap_mm: 250.0,
            ..req.clone()
        };
        assert!(plan_vinyl_tiling(&bad_ov).is_err());

        let too_many = TilePlanRequest {
            sheet_width_mm: 2.0,
            sheet_height_mm: 2.0,
            overlap_mm: 0.0,
            ..req
        };
        assert!(plan_vinyl_tiling(&too_many).is_err());
    }
}
