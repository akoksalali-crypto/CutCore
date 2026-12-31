use std::f64::consts::TAU;
use std::fs;

use super::{normalize_paths_to_origin, ImportResult, ImportedVectorPath};

/// Standart HPGL ölçeği: 40plotter birimi = 1 mm.
const HPGL_UNIT_TO_MM: f64 = 0.025;

fn pen_color_hex(pen: usize) -> &'static str {
    const COLORS: [&str; 8] = [
        "#111827", "#EF4444", "#3B82F6", "#10B981", "#F59E0B", "#A855F7", "#06B6D4", "#EC4899",
    ];
    COLORS[pen.saturating_sub(1) % COLORS.len()]
}

fn parse_coords(args: &str) -> Vec<f64> {
    args.split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<f64>().ok())
        .collect()
}

pub fn import_plt_str(content: &str) -> Result<ImportResult, String> {
    let mut paths = Vec::new();
    let mut skipped = 0_usize;
    let mut next_id = 0_usize;

    let mut absolute = true;
    let mut pen_down = false;
    let mut cur = [0.0_f64, 0.0_f64];
    let mut cur_pen = 1_usize;
    let mut active_chain: Vec<[f64; 2]> = Vec::new();

    let flush = |chain: &mut Vec<[f64; 2]>,
                 pen: usize,
                 next_id: &mut usize,
                 out: &mut Vec<ImportedVectorPath>| {
        if chain.len() >= 2 {
            *next_id += 1;
            out.push(ImportedVectorPath {
                id: format!("plt-{next_id}"),
                points: std::mem::take(chain),
                closed: false,
                color_hex: Some(pen_color_hex(pen).to_string()),
                layer_name: format!("Kalem {pen}"),
            });
        } else {
            chain.clear();
        }
    };

    for raw_cmd in content.split(';') {
        let cmd = raw_cmd.trim();
        if cmd.len() < 2 {
            continue;
        }
        let op = &cmd[..2].to_ascii_uppercase();
        let args = &cmd[2..];

        match op.as_str() {
            "IN" => {
                flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                absolute = true;
                pen_down = false;
                cur = [0.0, 0.0];
            }
            "PA" => {
                absolute = true;
                let nums = parse_coords(args);
                for pair in nums.as_chunks::<2>().0 {
                    let pt = [pair[0] * HPGL_UNIT_TO_MM, pair[1] * HPGL_UNIT_TO_MM];
                    if pen_down {
                        if active_chain.is_empty() {
                            active_chain.push(cur);
                        }
                        active_chain.push(pt);
                    } else {
                        flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                    }
                    cur = pt;
                }
            }
            "PR" => {
                absolute = false;
                let nums = parse_coords(args);
                for pair in nums.as_chunks::<2>().0 {
                    let pt = [
                        cur[0] + pair[0] * HPGL_UNIT_TO_MM,
                        cur[1] + pair[1] * HPGL_UNIT_TO_MM,
                    ];
                    if pen_down {
                        if active_chain.is_empty() {
                            active_chain.push(cur);
                        }
                        active_chain.push(pt);
                    } else {
                        flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                    }
                    cur = pt;
                }
            }
            "PU" => {
                pen_down = false;
                flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                let nums = parse_coords(args);
                for pair in nums.as_chunks::<2>().0 {
                    cur = if absolute {
                        [pair[0] * HPGL_UNIT_TO_MM, pair[1] * HPGL_UNIT_TO_MM]
                    } else {
                        [
                            cur[0] + pair[0] * HPGL_UNIT_TO_MM,
                            cur[1] + pair[1] * HPGL_UNIT_TO_MM,
                        ]
                    };
                }
            }
            "PD" => {
                pen_down = true;
                let nums = parse_coords(args);
                for pair in nums.as_chunks::<2>().0 {
                    let pt = if absolute {
                        [pair[0] * HPGL_UNIT_TO_MM, pair[1] * HPGL_UNIT_TO_MM]
                    } else {
                        [
                            cur[0] + pair[0] * HPGL_UNIT_TO_MM,
                            cur[1] + pair[1] * HPGL_UNIT_TO_MM,
                        ]
                    };
                    if active_chain.is_empty() {
                        active_chain.push(cur);
                    }
                    active_chain.push(pt);
                    cur = pt;
                }
            }
            "SP" => {
                flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                let nums = parse_coords(args);
                if let Some(&p) = nums.first() {
                    if p >= 1.0 {
                        cur_pen = p.round() as usize;
                    }
                }
            }
            "CI" => {
                flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                let nums = parse_coords(args);
                if let Some(&r_units) = nums.first() {
                    let r = r_units.abs() * HPGL_UNIT_TO_MM;
                    if r > 1e-4 {
                        let segs = 64_usize;
                        let pts: Vec<[f64; 2]> = (0..segs)
                            .map(|i| {
                                let a = (i as f64 / segs as f64) * TAU;
                                [cur[0] + r * a.cos(), cur[1] + r * a.sin()]
                            })
                            .collect();
                        next_id += 1;
                        paths.push(ImportedVectorPath {
                            id: format!("plt-{next_id}"),
                            points: pts,
                            closed: true,
                            color_hex: Some(pen_color_hex(cur_pen).to_string()),
                            layer_name: format!("Kalem {cur_pen}"),
                        });
                    }
                }
            }
            "AA" | "AR" => {
                let nums = parse_coords(args);
                if nums.len() >= 3 {
                    let center = if op == "AA" {
                        [nums[0] * HPGL_UNIT_TO_MM, nums[1] * HPGL_UNIT_TO_MM]
                    } else {
                        [
                            cur[0] + nums[0] * HPGL_UNIT_TO_MM,
                            cur[1] + nums[1] * HPGL_UNIT_TO_MM,
                        ]
                    };
                    let sweep_deg = nums[2];
                    let r = (cur[0] - center[0]).hypot(cur[1] - center[1]);
                    let start_rad = (cur[1] - center[1]).atan2(cur[0] - center[0]);
                    let steps = ((sweep_deg.abs() / 5.0).ceil() as usize).max(4);
                    let mut pts = Vec::with_capacity(steps + 1);
                    for s in 0..=steps {
                        let t = s as f64 / steps as f64;
                        let ang = start_rad + (sweep_deg * t).to_radians();
                        pts.push([center[0] + r * ang.cos(), center[1] + r * ang.sin()]);
                    }
                    if let Some(&last) = pts.last() {
                        cur = last;
                    }
                    if pen_down {
                        if active_chain.is_empty() {
                            active_chain.extend(pts);
                        } else {
                            active_chain.extend(pts.into_iter().skip(1));
                        }
                    } else {
                        next_id += 1;
                        paths.push(ImportedVectorPath {
                            id: format!("plt-{next_id}"),
                            points: pts,
                            closed: false,
                            color_hex: Some(pen_color_hex(cur_pen).to_string()),
                            layer_name: format!("Kalem {cur_pen}"),
                        });
                    }
                }
            }
            "EA" | "RA" => {
                flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);
                let nums = parse_coords(args);
                if nums.len() >= 2 {
                    let other = [nums[0] * HPGL_UNIT_TO_MM, nums[1] * HPGL_UNIT_TO_MM];
                    let pts = vec![cur, [other[0], cur[1]], other, [cur[0], other[1]]];
                    next_id += 1;
                    paths.push(ImportedVectorPath {
                        id: format!("plt-{next_id}"),
                        points: pts,
                        closed: true,
                        color_hex: Some(pen_color_hex(cur_pen).to_string()),
                        layer_name: format!("Kalem {cur_pen}"),
                    });
                }
            }
            "VS" | "LT" | "IP" | "SC" | "PG" | "DF" | "EC" => {}
            _ => {
                skipped += 1;
            }
        }
    }

    flush(&mut active_chain, cur_pen, &mut next_id, &mut paths);

    let mut warnings = Vec::new();
    if skipped > 0 {
        warnings.push(format!("{skipped} adet desteklenmeyen HPGL/PLT komutu atlandı."));
    }

    let (width_mm, height_mm) = normalize_paths_to_origin(&mut paths);
    Ok(ImportResult {
        paths,
        width_mm,
        height_mm,
        skipped_entities: skipped,
        warnings,
        imported_layers: Vec::new(),
        imported_images: Vec::new(),
    })
}

pub fn import_plt_file(path: &str) -> Result<ImportResult, String> {
    let content = fs::read_to_string(path)
        .map_err(|e| format!("PLT/HPGL dosyası okunamadı ({path}): {e}"))?;
    import_plt_str(&content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_hpgl_pen_moves_and_circle() {
        let hpgl = "IN;SP1;PU0,0;PD400,0,400,400,0,400,0,0;PU800,200;SP2;CI200;";
        let res = import_plt_str(hpgl).expect("plt parse");
        assert_eq!(res.paths.len(), 2);
        assert_eq!(res.paths[0].layer_name, "Kalem 1");
        assert_eq!(res.paths[1].layer_name, "Kalem 2");
        assert!(res.paths[1].closed);
        assert!((res.width_mm - 25.0).abs() < 0.2, "width_mm={}", res.width_mm);
        assert!((res.height_mm - 10.0).abs() < 0.2, "height_mm={}", res.height_mm);
    }
}
