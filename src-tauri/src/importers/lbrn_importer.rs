use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
use lyon_geom::{point, CubicBezierSegment};
use roxmltree::{Document, Node};

use crate::cam::text_engine::{
    text_to_vector_paths, TextToVectorRequest, SINGLE_LINE_FONT_NAME,
};

use super::{ImportResult, ImportedBitmapMeta, ImportedLayerMeta, ImportedVectorPath};

const FLATTEN_TOLERANCE_MM: f64 = 0.1;

/// LightBurn standart CutIndex renk paleti (`0..=29`).
fn lightburn_palette_hex(cut_index: i32) -> &'static str {
    const PALETTE: [&str; 30] = [
        "#000000", "#0000FF", "#FF0000", "#00E000", "#D0D000", "#FF8000",
        "#00E0E0", "#FF00FF", "#B4B4B4", "#0000A0", "#A00000", "#00A000",
        "#A0A000", "#C08000", "#00A0FF", "#A000A0", "#808080", "#7D87B9",
        "#BB7784", "#4A6FE3", "#D33F6A", "#8CD78C", "#F0B98D", "#F6C4E1",
        "#FA9ED4", "#500A78", "#B45A00", "#004754", "#86FA88", "#FFDB66",
    ];
    if (0..30).contains(&cut_index) {
        PALETTE[cut_index as usize]
    } else if cut_index == 30 {
        "#F97316"
    } else if cut_index == 31 {
        "#38BDF8"
    } else {
        "#3B82F6"
    }
}

/// 2D afin matris: `[a, b, c, d, tx, ty]` (`x' = a*x + c*y + tx`, `y' = b*x + d*y + ty`).
#[derive(Clone, Copy)]
struct Affine {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
}

impl Affine {
    fn identity() -> Self {
        Self { a: 1.0, b: 0.0, c: 0.0, d: 1.0, tx: 0.0, ty: 0.0 }
    }

    fn multiply(self, child: Self) -> Self {
        Self {
            a: self.a * child.a + self.c * child.b,
            b: self.b * child.a + self.d * child.b,
            c: self.a * child.c + self.c * child.d,
            d: self.b * child.c + self.d * child.d,
            tx: self.a * child.tx + self.c * child.ty + self.tx,
            ty: self.b * child.tx + self.d * child.ty + self.ty,
        }
    }

    fn apply(self, x: f64, y: f64) -> [f64; 2] {
        [
            self.a * x + self.c * y + self.tx,
            self.b * x + self.d * y + self.ty,
        ]
    }
}

fn parse_xform(node: Node<'_, '_>) -> Affine {
    for child in node.children() {
        if child.has_tag_name("XForm") {
            if let Some(txt) = child.text() {
                let vals: Vec<f64> = txt
                    .split_whitespace()
                    .filter_map(|s| s.parse::<f64>().ok())
                    .collect();
                if vals.len() == 6 {
                    return Affine {
                        a: vals[0],
                        b: vals[1],
                        c: vals[2],
                        d: vals[3],
                        tx: vals[4],
                        ty: vals[5],
                    };
                }
            }
        }
    }
    Affine::identity()
}

fn attr_f64(node: Node<'_, '_>, name: &str, default: f64) -> f64 {
    node.attribute(name)
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .unwrap_or(default)
}

fn attr_i32(node: Node<'_, '_>, name: &str, default: i32) -> i32 {
    node.attribute(name)
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(default)
}

fn parse_bool_attr(val: &str, default: bool) -> bool {
    match val.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => true,
        "0" | "false" | "no" | "off" => false,
        _ => default,
    }
}

fn parse_cut_settings(root: Node<'_, '_>) -> (HashMap<i32, String>, Vec<ImportedLayerMeta>) {
    let mut names = HashMap::new();
    let mut layers = Vec::new();
    for node in root.descendants() {
        if node.has_tag_name("CutSetting") || node.has_tag_name("CutSetting_Img") {
            let mut idx: Option<i32> = None;
            let mut name: Option<String> = None;
            let mut speed_mm_s = 20.0_f64;
            let mut max_power = 50.0_f64;
            let mut min_power = 0.0_f64;
            let mut passes = 1_u32;
            let mut interval = 0.1_f64;
            let mut kerf = 0.0_f64;
            let mut output = true;
            let mut air_assist = false;
            let mut dpi_val: Option<f64> = None;

            for c in node.children() {
                let v = c.attribute("Value").unwrap_or("");
                match c.tag_name().name() {
                    "index" => idx = v.parse::<i32>().ok(),
                    "name" => name = Some(v.to_string()),
                    "speed" => {
                        if let Ok(s) = v.parse::<f64>() {
                            if s.is_finite() && s > 0.0 {
                                speed_mm_s = s;
                            }
                        }
                    }
                    "maxPower" => {
                        if let Ok(p) = v.parse::<f64>() {
                            if p.is_finite() {
                                max_power = p.clamp(0.0, 100.0);
                            }
                        }
                    }
                    "minPower" => {
                        if let Ok(p) = v.parse::<f64>() {
                            if p.is_finite() {
                                min_power = p.clamp(0.0, 100.0);
                            }
                        }
                    }
                    "numPasses" => {
                        if let Ok(n) = v.parse::<u32>() {
                            passes = n.max(1);
                        }
                    }
                    "interval" => {
                        if let Ok(iv) = v.parse::<f64>() {
                            if iv.is_finite() && iv > 0.001 {
                                interval = iv;
                            }
                        }
                    }
                    "kerf" => {
                        if let Ok(k) = v.parse::<f64>() {
                            if k.is_finite() {
                                kerf = k;
                            }
                        }
                    }
                    "doOutput" => output = parse_bool_attr(v, true),
                    "airAssist" => air_assist = parse_bool_attr(v, false),
                    "DPI" => {
                        if let Ok(d) = v.parse::<f64>() {
                            if d.is_finite() && d > 10.0 {
                                dpi_val = Some(d);
                            }
                        }
                    }
                    _ => {}
                }
            }

            if let Some(i) = idx {
                let raw_name = name
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| {
                        if i == 30 {
                            "T1".to_string()
                        } else if i == 31 {
                            "T2".to_string()
                        } else {
                            format!("C{:02}", i.max(0))
                        }
                    });
                names.insert(i, raw_name.clone());

                let mode = if node.has_tag_name("CutSetting_Img") {
                    "fill".to_string()
                } else {
                    match node.attribute("type").unwrap_or("Cut") {
                        "Scan" | "Image" => "fill".to_string(),
                        "Scan+Cut" => "fill_line".to_string(),
                        "Offset" => "offset_fill".to_string(),
                        _ => "line".to_string(),
                    }
                };
                if let Some(d) = dpi_val {
                    interval = (25.4 / d).clamp(0.02, 2.0);
                }

                layers.push(ImportedLayerMeta {
                    name: raw_name,
                    color_hex: lightburn_palette_hex(i).to_string(),
                    mode,
                    speed_mm_min: (speed_mm_s * 60.0).clamp(1.0, 30_000.0),
                    power_percent: max_power,
                    min_power_percent: min_power.min(max_power),
                    passes,
                    line_interval_mm: interval,
                    kerf_offset_mm: kerf,
                    air_assist,
                    output,
                });
            }
        }
    }
    (names, layers)
}

fn normalize_paths_and_bitmaps(
    paths: &mut [ImportedVectorPath],
    bitmaps: &mut [ImportedBitmapMeta],
) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for path in paths.iter() {
        for &[x, y] in &path.points {
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    for bmp in bitmaps.iter() {
        if bmp.x.is_finite() && bmp.y.is_finite() {
            min_x = min_x.min(bmp.x);
            min_y = min_y.min(bmp.y);
            max_x = max_x.max(bmp.x + bmp.width);
            max_y = max_y.max(bmp.y + bmp.height);
        }
    }

    if !min_x.is_finite() || !min_y.is_finite() {
        return (0.0, 0.0);
    }

    for path in paths.iter_mut() {
        for pt in &mut path.points {
            pt[0] -= min_x;
            pt[1] -= min_y;
        }
    }
    for bmp in bitmaps.iter_mut() {
        bmp.x -= min_x;
        bmp.y -= min_y;
    }

    ((max_x - min_x).max(0.0), (max_y - min_y).max(0.0))
}

#[derive(Clone, Copy)]
struct LbVert {
    x: f64,
    y: f64,
    c0: Option<[f64; 2]>,
    c1: Option<[f64; 2]>,
}

fn parse_vert_list(text: &str) -> Vec<LbVert> {
    let mut out = Vec::new();
    for chunk in text.split('V') {
        let trimmed = chunk.trim();
        if trimmed.is_empty() {
            continue;
        }
        let nums: Vec<f64> = trimmed
            .split(|ch: char| ch.is_whitespace() || ch == ',')
            .filter(|s| !s.is_empty())
            .filter_map(|s| {
                let s = s.trim_start_matches(['c', 'C', 'x', 'y']);
                s.parse::<f64>().ok()
            })
            .collect();
        if nums.len() >= 2 {
            let (x, y) = (nums[0], nums[1]);
            // LightBurn V formatı: V x y [c0x c0y] [c1x c1y] veya V x y c0x c0y c1x c1y
            let (c0, c1) = if nums.len() >= 6 {
                (Some([nums[2], nums[3]]), Some([nums[4], nums[5]]))
            } else {
                (None, None)
            };
            out.push(LbVert { x, y, c0, c1 });
        }
    }
    out
}

/// `.lbrn2` kompakt `V...` tokenlarını (c0x/c0y/c1x/c1y opsiyonel) ayrıştırır.
fn parse_vert_list_v2(text: &str) -> Vec<LbVert> {
    let mut out = Vec::new();
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let mut i = 0;
    while i < tokens.len() {
        if tokens[i].starts_with('V') {
            let x_str = tokens[i].trim_start_matches('V');
            let (x, y, next_i) = if !x_str.is_empty() {
                let x = x_str.parse::<f64>().unwrap_or(0.0);
                let y = tokens.get(i + 1).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                (x, y, i + 2)
            } else {
                let x = tokens.get(i + 1).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                let y = tokens.get(i + 2).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
                (x, y, i + 3)
            };
            i = next_i;
            let mut c0x: Option<f64> = None;
            let mut c0y: Option<f64> = None;
            let mut c1x: Option<f64> = None;
            let mut c1y: Option<f64> = None;
            while i < tokens.len() && !tokens[i].starts_with('V') {
                let tok = tokens[i];
                if let Some(rest) = tok.strip_prefix("c0x") {
                    c0x = rest.parse::<f64>().ok();
                } else if let Some(rest) = tok.strip_prefix("c0y") {
                    c0y = rest.parse::<f64>().ok();
                } else if let Some(rest) = tok.strip_prefix("c1x") {
                    c1x = rest.parse::<f64>().ok();
                } else if let Some(rest) = tok.strip_prefix("c1y") {
                    c1y = rest.parse::<f64>().ok();
                }
                i += 1;
            }
            let c0 = match (c0x, c0y) {
                (Some(ax), Some(ay)) => Some([ax, ay]),
                _ => None,
            };
            let c1 = match (c1x, c1y) {
                (Some(bx), Some(by)) => Some([bx, by]),
                _ => None,
            };
            out.push(LbVert { x, y, c0, c1 });
        } else {
            i += 1;
        }
    }
    if out.is_empty() {
        parse_vert_list(text)
    } else {
        out
    }
}

fn parse_prim_list(text: &str) -> Vec<(char, usize, usize)> {
    let mut prims = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch == 'L' || ch == 'B' {
            i += 1;
            let start = i;
            while i < bytes.len() && bytes[i] != b'L' && bytes[i] != b'B' {
                i += 1;
            }
            let seg = &text[start..i];
            let nums: Vec<usize> = seg
                .split_whitespace()
                .filter_map(|s| s.parse::<usize>().ok())
                .collect();
            if nums.len() >= 2 {
                prims.push((ch, nums[0], nums[1]));
            }
        } else {
            i += 1;
        }
    }
    prims
}

fn rounded_rect_points(w: f64, h: f64, cr: f64) -> Vec<[f64; 2]> {
    let hw = w.abs() / 2.0;
    let hh = h.abs() / 2.0;
    let r = cr.max(0.0).min(hw.min(hh));
    if r < 1e-4 {
        return vec![[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    }
    let mut pts = Vec::new();
    let steps = 6;
    let corners = [
        (hw - r, -hh + r, -std::f64::consts::FRAC_PI_2, 0.0),
        (hw - r, hh - r, 0.0, std::f64::consts::FRAC_PI_2),
        (-hw + r, hh - r, std::f64::consts::FRAC_PI_2, std::f64::consts::PI),
        (-hw + r, -hh + r, std::f64::consts::PI, 1.5 * std::f64::consts::PI),
    ];
    for (cx, cy, a0, a1) in corners {
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let ang = a0 + (a1 - a0) * t;
            pts.push([cx + r * ang.cos(), cy + r * ang.sin()]);
        }
    }
    pts
}

#[allow(clippy::too_many_arguments)]
fn walk_shape(
    node: Node<'_, '_>,
    parent_tf: Affine,
    cut_names: &HashMap<i32, String>,
    next_id: &mut usize,
    out: &mut Vec<ImportedVectorPath>,
    out_images: &mut Vec<ImportedBitmapMeta>,
    skipped: &mut usize,
    warnings: &mut Vec<String>,
) {
    let tf = parent_tf.multiply(parse_xform(node));
    let shape_type = node.attribute("Type").unwrap_or("");
    let cut_idx = attr_i32(node, "CutIndex", 0);
    let color_hex = Some(lightburn_palette_hex(cut_idx).to_string());
    let layer_name = cut_names
        .get(&cut_idx)
        .cloned()
        .unwrap_or_else(|| {
            if cut_idx == 30 {
                "T1".to_string()
            } else if cut_idx == 31 {
                "T2".to_string()
            } else {
                format!("C{:02}", cut_idx.max(0))
            }
        });

    let push_path = |pts_local: Vec<[f64; 2]>,
                     closed: bool,
                     next_id: &mut usize,
                     out: &mut Vec<ImportedVectorPath>| {
        if pts_local.len() < 2 {
            return;
        }
        let points: Vec<[f64; 2]> = pts_local
            .into_iter()
            .map(|[x, y]| {
                let p = tf.apply(x, y);
                [p[0], -p[1]] // LightBurn Y-aşağı -> LightCore Y-yukarı
            })
            .collect();
        *next_id += 1;
        out.push(ImportedVectorPath {
            id: format!("lb-{next_id}"),
            points,
            closed,
            color_hex: color_hex.clone(),
            layer_name: layer_name.clone(),
        });
    };

    match shape_type {
        "Group" => {
            if let Some(children_node) = node.children().find(|c| c.has_tag_name("Children")) {
                for child in children_node.children().filter(|c| c.has_tag_name("Shape")) {
                    walk_shape(child, tf, cut_names, next_id, out, out_images, skipped, warnings);
                }
            }
        }
        "Rect" => {
            let w = attr_f64(node, "W", 10.0);
            let h = attr_f64(node, "H", 10.0);
            let cr = attr_f64(node, "Cr", 0.0);
            push_path(rounded_rect_points(w, h, cr), true, next_id, out);
        }
        "Ellipse" => {
            let rx = attr_f64(node, "Rx", 5.0).abs();
            let ry = attr_f64(node, "Ry", 5.0).abs();
            let segs = 64_usize;
            let pts: Vec<[f64; 2]> = (0..segs)
                .map(|i| {
                    let a = (i as f64 / segs as f64) * TAU;
                    [rx * a.cos(), ry * a.sin()]
                })
                .collect();
            push_path(pts, true, next_id, out);
        }
        "Polygon" => {
            let w = attr_f64(node, "W", 10.0).abs() / 2.0;
            let h = attr_f64(node, "H", 10.0).abs() / 2.0;
            let n = attr_i32(node, "N", 6).max(3) as usize;
            let pts: Vec<[f64; 2]> = (0..n)
                .map(|i| {
                    let a = (i as f64 / n as f64) * TAU - std::f64::consts::FRAC_PI_2;
                    [w * a.cos(), h * a.sin()]
                })
                .collect();
            push_path(pts, true, next_id, out);
        }
        "Path" => {
            let verts_text = node
                .children()
                .find(|c| c.has_tag_name("VertList"))
                .and_then(|c| c.text())
                .unwrap_or("");
            let prims_text = node
                .children()
                .find(|c| c.has_tag_name("PrimList"))
                .and_then(|c| c.text())
                .unwrap_or("");
            let verts = parse_vert_list_v2(verts_text);
            let prims = parse_prim_list(prims_text);
            if verts.len() >= 2 && !prims.is_empty() {
                let mut cur_chain: Vec<[f64; 2]> = Vec::new();
                let mut first_idx: Option<usize> = None;
                let mut last_idx: Option<usize> = None;

                for (kind, i0, i1) in prims {
                    if i0 >= verts.len() || i1 >= verts.len() {
                        continue;
                    }
                    let v0 = verts[i0];
                    let v1 = verts[i1];
                    if last_idx != Some(i0) && !cur_chain.is_empty() {
                        push_path(std::mem::take(&mut cur_chain), false, next_id, out);
                        first_idx = Some(i0);
                    }
                    if cur_chain.is_empty() {
                        cur_chain.push([v0.x, v0.y]);
                        first_idx = Some(i0);
                    }
                    if kind == 'B' && (v0.c0.is_some() || v1.c1.is_some()) {
                        let cp0 = v0.c0.unwrap_or([v0.x, v0.y]);
                        let cp1 = v1.c1.unwrap_or([v1.x, v1.y]);
                        let seg = CubicBezierSegment {
                            from: point(v0.x, v0.y),
                            ctrl1: point(cp0[0], cp0[1]),
                            ctrl2: point(cp1[0], cp1[1]),
                            to: point(v1.x, v1.y),
                        };
                        for p in seg.flattened(FLATTEN_TOLERANCE_MM) {
                            cur_chain.push([p.x, p.y]);
                        }
                    } else {
                        cur_chain.push([v1.x, v1.y]);
                    }
                    last_idx = Some(i1);
                }

                let closed = first_idx.is_some() && first_idx == last_idx && cur_chain.len() >= 3;
                if closed {
                    cur_chain.pop();
                }
                push_path(cur_chain, closed, next_id, out);
            } else {
                *skipped += 1;
            }
        }
        "Text" => {
            let text_str = node.attribute("Str").unwrap_or("");
            if text_str.trim().is_empty() {
                return;
            }
            let h_mm = attr_f64(node, "H", 12.0).max(1.0);
            let raw_font = node.attribute("Font").unwrap_or("");
            let family = raw_font
                .split(',')
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(SINGLE_LINE_FONT_NAME);

            let req = TextToVectorRequest {
                text: text_str.to_string(),
                font_family: family.to_string(),
                height_mm: h_mm,
                bold: attr_i32(node, "Bold", 0) != 0,
                italic: attr_i32(node, "Italic", 0) != 0,
                letter_spacing_mm: 0.0,
                line_spacing: 1.2,
                align: "left".to_string(),
                weld: false,
                curve_path: None,
            };
            let res = text_to_vector_paths(&req).or_else(|_| {
                text_to_vector_paths(&TextToVectorRequest {
                    font_family: SINGLE_LINE_FONT_NAME.to_string(),
                    ..req
                })
            });
            match res {
                Ok(vec_res) => {
                    let ox = vec_res.width_mm / 2.0;
                    let oy = vec_res.height_mm / 2.0;
                    for sp in vec_res.paths {
                        let local: Vec<[f64; 2]> =
                            sp.points.into_iter().map(|[px, py]| [px - ox, -(py - oy)]).collect();
                        push_path(local, sp.closed, next_id, out);
                    }
                }
                Err(_) => {
                    *skipped += 1;
                    warnings.push(format!("LightBurn metin nesnesi dönüştürülemedi: '{text_str}'."));
                }
            }
        }
        "Bitmap" => {
            let b64_opt = node
                .attribute("Data")
                .map(str::to_string)
                .or_else(|| {
                    node.children()
                        .find(|c| c.has_tag_name("Data"))
                        .and_then(|c| c.text())
                        .map(str::to_string)
                });
            let Some(b64_raw) = b64_opt else {
                *skipped += 1;
                warnings.push("LightBurn Bitmap nesnesinde gömülü Data bulunamadı.".to_string());
                return;
            };
            let cleaned: String = b64_raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            let decoded = match BASE64_STD.decode(&cleaned) {
                Ok(b) if !b.is_empty() => b,
                _ => {
                    *skipped += 1;
                    warnings.push("LightBurn Bitmap Base64 verisi çözülemedi.".to_string());
                    return;
                }
            };
            let ext = if decoded.starts_with(&[0xFF, 0xD8, 0xFF]) {
                "jpg"
            } else {
                "png"
            };
            *next_id += 1;
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let dir = std::env::temp_dir().join("lightcore_lbrn_assets");
            if fs::create_dir_all(&dir).is_err() {
                *skipped += 1;
                warnings.push("Gömülü Bitmap geçici dizini oluşturulamadı.".to_string());
                return;
            }
            let file_path = dir.join(format!("lbrn_{stamp}_{next_id}.{ext}"));
            if fs::write(&file_path, &decoded).is_err() {
                *skipped += 1;
                warnings.push("Gömülü Bitmap diske yazılamadı.".to_string());
                return;
            }

            let raw_w = attr_f64(node, "W", 20.0).abs().max(0.5);
            let raw_h = attr_f64(node, "H", 20.0).abs().max(0.5);
            let sx = tf.a.hypot(tf.b).max(1e-4);
            let sy = tf.c.hypot(tf.d).max(1e-4);
            let w_mm = (raw_w * sx).max(0.5);
            let h_mm = (raw_h * sy).max(0.5);
            let center = tf.apply(0.0, 0.0);
            let center_y_up = -center[1];
            let rot_deg = -tf.b.atan2(tf.a).to_degrees();
            let dpi = attr_f64(node, "DPI", 254.0).clamp(50.0, 600.0);

            out_images.push(ImportedBitmapMeta {
                id: format!("lb-img-{next_id}"),
                file_path: file_path.to_string_lossy().to_string(),
                x: center[0] - w_mm / 2.0,
                y: center_y_up - h_mm / 2.0,
                width: w_mm,
                height: h_mm,
                rotation: rot_deg,
                layer_name: layer_name.clone(),
                color_hex: color_hex.clone(),
                dpi,
            });
        }
        other => {
            if !other.is_empty() {
                *skipped += 1;
            }
        }
    }
}

pub fn import_lbrn_str(xml: &str) -> Result<ImportResult, String> {
    let doc = Document::parse(xml)
        .map_err(|e| format!("LightBurn (.lbrn/.lbrn2) XML ayrıştırma hatası: {e}"))?;
    let root = doc.root_element();
    if !root.has_tag_name("LightBurnProject") {
        return Err("Geçerli bir LightBurn proje dosyası değil (<LightBurnProject> bulunamadı).".to_string());
    }

    let (cut_names, imported_layers) = parse_cut_settings(root);
    let mut paths = Vec::new();
    let mut imported_images = Vec::new();
    let mut skipped_entities = 0_usize;
    let mut warnings = Vec::new();
    let mut next_id = 0_usize;

    for child in root.children().filter(|c| c.has_tag_name("Shape")) {
        walk_shape(
            child,
            Affine::identity(),
            &cut_names,
            &mut next_id,
            &mut paths,
            &mut imported_images,
            &mut skipped_entities,
            &mut warnings,
        );
    }

    if skipped_entities > 0 {
        warnings.push(format!(
            "{skipped_entities} adet desteklenmeyen LightBurn nesnesi atlandı."
        ));
    }

    let (width_mm, height_mm) = normalize_paths_and_bitmaps(&mut paths, &mut imported_images);
    Ok(ImportResult {
        paths,
        width_mm,
        height_mm,
        skipped_entities,
        warnings,
        imported_layers,
        imported_images,
    })
}

pub fn import_lbrn_file(path: &str) -> Result<ImportResult, String> {
    let content = fs::read_to_string(path)
        .map_err(|e| format!("LightBurn dosyası okunamadı ({path}): {e}"))?;
    import_lbrn_str(&content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_lbrn2_rect_group_and_bezier_path() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<LightBurnProject AppVersion="1.6.00">
  <CutSetting type="Cut">
    <index Value="2"/>
    <name Value="Dis Kesim"/>
  </CutSetting>
  <Shape Type="Group" CutIndex="0">
    <XForm>1 0 0 1 50 40</XForm>
    <Children>
      <Shape Type="Rect" CutIndex="2" W="20" H="10" Cr="2">
        <XForm>1 0 0 1 0 0</XForm>
      </Shape>
      <Shape Type="Ellipse" CutIndex="1" Rx="4" Ry="4">
        <XForm>1 0 0 1 15 0</XForm>
      </Shape>
    </Children>
  </Shape>
  <Shape Type="Path" CutIndex="0">
    <XForm>1 0 0 1 0 0</XForm>
    <VertList>V0 0 c0x5 c0y10 V20 0 c1x15 c1y10</VertList>
    <PrimList>B0 1</PrimList>
  </Shape>
</LightBurnProject>"#;

        let res = import_lbrn_str(xml).expect("lbrn2 parse");
        assert_eq!(res.paths.len(), 3);
        assert_eq!(res.paths[0].layer_name, "Dis Kesim");
        assert_eq!(res.paths[0].color_hex.as_deref(), Some("#FF0000"));
        assert!(res.paths[0].closed);
        assert!(res.paths[0].points.len() > 4, "Cr=2 köşeleri yuvarlatılmış olmalı");
        assert!(res.paths[2].points.len() > 4, "Bezier eğrisi düzleştirilmiş olmalı");
        assert!(res.width_mm > 50.0);
        assert!(res.height_mm > 30.0);
        assert_eq!(res.imported_layers.len(), 1);
        assert_eq!(res.imported_layers[0].name, "Dis Kesim");
    }

    #[test]
    fn imports_lbrn2_cut_settings_and_embedded_bitmap() {
        use image::{ImageFormat, Rgba, RgbaImage};
        use std::io::Cursor;

        let mut img = RgbaImage::from_pixel(4, 2, Rgba([0, 0, 0, 255]));
        img.put_pixel(1, 0, Rgba([255, 255, 255, 255]));
        let mut png_bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .expect("png encode");
        let b64 = BASE64_STD.encode(&png_bytes);

        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<LightBurnProject AppVersion="1.6.00">
  <CutSetting type="Scan+Cut">
    <index Value="1"/>
    <name Value="Gravur"/>
    <speed Value="35"/>
    <maxPower Value="65"/>
    <minPower Value="10"/>
    <numPasses Value="2"/>
    <interval Value="0.08"/>
    <kerf Value="0.05"/>
    <airAssist Value="1"/>
    <doOutput Value="1"/>
  </CutSetting>
  <Shape Type="Bitmap" CutIndex="1" W="40" H="20" DPI="200" Data="{b64}">
    <XForm>1 0 0 1 25 15</XForm>
  </Shape>
</LightBurnProject>"#
        );

        let res = import_lbrn_str(&xml).expect("lbrn2 bitmap parse");
        assert_eq!(res.imported_layers.len(), 1);
        let lyr = &res.imported_layers[0];
        assert_eq!(lyr.mode, "fill_line");
        assert!((lyr.speed_mm_min - 2100.0).abs() < 1e-6);
        assert!((lyr.power_percent - 65.0).abs() < 1e-6);
        assert_eq!(lyr.passes, 2);
        assert!(lyr.air_assist);
        assert!(lyr.output);

        assert_eq!(res.imported_images.len(), 1);
        let bmp = &res.imported_images[0];
        assert!((bmp.width - 40.0).abs() < 1e-6);
        assert!((bmp.height - 20.0).abs() < 1e-6);
        let decoded = image::open(&bmp.file_path).expect("saved bitmap readable");
        assert_eq!(decoded.width(), 4);
        assert_eq!(decoded.height(), 2);
        let _ = fs::remove_file(&bmp.file_path);
    }
}
