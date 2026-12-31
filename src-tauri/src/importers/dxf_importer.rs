use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fs;
use std::io::Cursor;

use dxf::entities::{Entity, EntityType};
use dxf::enums::Units;
use dxf::{Block, Drawing};

use super::{normalize_paths_to_origin, ImportResult, ImportedVectorPath};

const CHORD_TOLERANCE_MM: f64 = 0.1;
const MAX_INSERT_DEPTH: usize = 8;

/// 2D afin matris: `x' = a*x + c*y + tx`, `y' = b*x + d*y + ty`.
#[derive(Clone, Copy)]
struct DxfAffine {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
}

impl DxfAffine {
    fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            tx: 0.0,
            ty: 0.0,
        }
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

    fn apply(self, pt: [f64; 2]) -> [f64; 2] {
        [
            self.a * pt[0] + self.c * pt[1] + self.tx,
            self.b * pt[0] + self.d * pt[1] + self.ty,
        ]
    }
}

fn build_insert_affine(
    base_pt: [f64; 2],
    location: [f64; 2],
    scale_x: f64,
    scale_y: f64,
    rot_rad: f64,
    col_offset: [f64; 2],
) -> DxfAffine {
    let cos = rot_rad.cos();
    let sin = rot_rad.sin();
    let a = cos * scale_x;
    let b = sin * scale_x;
    let c = -sin * scale_y;
    let d = cos * scale_y;
    let tx = location[0] + col_offset[0] - (a * base_pt[0] + c * base_pt[1]);
    let ty = location[1] + col_offset[1] - (b * base_pt[0] + d * base_pt[1]);
    DxfAffine { a, b, c, d, tx, ty }
}

fn units_to_mm_scale(units: Units, warnings: &mut Vec<String>) -> f64 {
    match units {
        Units::Unitless | Units::Millimeters => 1.0,
        Units::Inches => 25.4,
        Units::Feet => 304.8,
        Units::Centimeters => 10.0,
        Units::Decimeters => 100.0,
        Units::Meters => 1000.0,
        Units::Microns => 0.001,
        other => {
            warnings.push(format!(
                "DXF birim kodu ({other:?}) doğrudan desteklenmiyor; milimetre (mm) varsayıldı."
            ));
            1.0
        }
    }
}

fn aci_to_hex(index: u8) -> Option<String> {
    let hex = match index {
        1 => "#EF4444", // Kırmızı
        2 => "#EAB308", // Sarı
        3 => "#22C55E", // Yeşil
        4 => "#06B6D4", // Camgöbeği
        5 => "#3B82F6", // Mavi
        6 => "#D946EF", // Macenta
        7 => "#111827", // Siyah/Beyaz
        8 => "#6B7280",
        9 => "#9CA3AF",
        _ => return None,
    };
    Some(hex.to_string())
}

fn arc_segments(radius: f64, sweep_rad: f64, min_segs: usize, max_segs: usize) -> usize {
    if radius <= 1e-6 {
        return min_segs;
    }
    let ratio = (1.0 - CHORD_TOLERANCE_MM / radius).clamp(-1.0, 1.0);
    let max_step = (2.0 * ratio.acos()).max(1e-3);
    let count = (sweep_rad.abs() / max_step).ceil() as usize;
    count.clamp(min_segs, max_segs)
}

/// DXF bulge değerini p1 -> p2 yay segmentlerine dönüştürerek `pts` sonuna ekler (p1 zaten eklenmiş olmalıdır).
fn append_bulge_segment(pts: &mut Vec<[f64; 2]>, p1: [f64; 2], p2: [f64; 2], bulge: f64) {
    let dx = p2[0] - p1[0];
    let dy = p2[1] - p1[1];
    let chord = dx.hypot(dy);
    if chord < 1e-9 {
        return;
    }

    if bulge.abs() < 1e-9 {
        pts.push(p2);
        return;
    }

    let theta = 4.0 * bulge.atan(); // pozitif -> CCW, negatif -> CW
    let half_theta_sin = (theta / 2.0).sin().abs();
    if half_theta_sin < 1e-9 {
        pts.push(p2);
        return;
    }

    let radius = (chord / 2.0) / half_theta_sin;
    let mid_x = (p1[0] + p2[0]) / 2.0;
    let mid_y = (p1[1] + p2[1]) / 2.0;

    let nx = -dy / chord;
    let ny = dx / chord;

    let d = (chord / 2.0) * (1.0 - bulge * bulge) / (2.0 * bulge);
    let cx = mid_x + nx * d;
    let cy = mid_y + ny * d;

    let start_angle = (p1[1] - cy).atan2(p1[0] - cx);
    let segs = arc_segments(radius, theta, 4, 180);

    for i in 1..segs {
        let angle = start_angle + theta * (i as f64) / (segs as f64);
        pts.push([cx + radius * angle.cos(), cy + radius * angle.sin()]);
    }
    pts.push(p2);
}

fn polyline_vertices_to_points(verts: &[([f64; 2], f64)], closed: bool) -> Vec<[f64; 2]> {
    if verts.is_empty() {
        return Vec::new();
    }
    if verts.len() == 1 {
        return vec![verts[0].0];
    }

    let mut pts = Vec::with_capacity(verts.len() * 2);
    pts.push(verts[0].0);

    for i in 0..verts.len() - 1 {
        append_bulge_segment(&mut pts, verts[i].0, verts[i + 1].0, verts[i].1);
    }

    if closed {
        let last = verts[verts.len() - 1];
        let first = verts[0];
        let close_dist = (last.0[0] - first.0[0]).hypot(last.0[1] - first.0[1]);
        if close_dist > 1e-6 || last.1.abs() >= 1e-9 {
            append_bulge_segment(&mut pts, last.0, first.0, last.1);
            if pts.len() > 2 {
                pts.pop();
            }
        }
    }

    pts
}

fn cox_de_boor(i: usize, p: usize, t: f64, knots: &[f64]) -> f64 {
    if p == 0 {
        let lo = knots[i];
        let hi = knots[i + 1];
        let last_span = (i + 1 == knots.len() - 1) || (hi == *knots.last().unwrap_or(&hi));
        return if (t >= lo && t < hi) || (last_span && (t - hi).abs() < 1e-12) {
            1.0
        } else {
            0.0
        };
    }
    let mut val = 0.0;
    let d1 = knots[i + p] - knots[i];
    if d1.abs() > 1e-12 {
        val += ((t - knots[i]) / d1) * cox_de_boor(i, p - 1, t, knots);
    }
    let d2 = knots[i + p + 1] - knots[i + 1];
    if d2.abs() > 1e-12 {
        val += ((knots[i + p + 1] - t) / d2) * cox_de_boor(i + 1, p - 1, t, knots);
    }
    val
}

fn clamped_uniform_knots(n_ctrl: usize, degree: usize) -> Vec<f64> {
    let m = n_ctrl + degree + 1;
    let mut knots = Vec::with_capacity(m);
    let max_span = (n_ctrl - degree) as f64;
    for i in 0..m {
        if i <= degree {
            knots.push(0.0);
        } else if i >= n_ctrl {
            knots.push(max_span);
        } else {
            knots.push((i - degree) as f64);
        }
    }
    knots
}

fn sample_dxf_spline(sp: &dxf::entities::Spline, unit_scale: f64) -> Option<(Vec<[f64; 2]>, bool)> {
    let ctrl: Vec<[f64; 2]> = sp
        .control_points
        .iter()
        .map(|p| [p.x * unit_scale, p.y * unit_scale])
        .collect();

    if ctrl.len() >= 2 {
        let n = ctrl.len();
        let degree = (sp.degree_of_curve.max(1) as usize).min(n - 1);
        let knots = if sp.knot_values.len() == n + degree + 1 {
            sp.knot_values.clone()
        } else {
            clamped_uniform_knots(n, degree)
        };
        let weights: Vec<f64> = if sp.weight_values.len() == n {
            sp.weight_values.clone()
        } else {
            vec![1.0; n]
        };

        let t_min = knots[degree];
        let t_max = knots[n];
        if (t_max - t_min).abs() < 1e-12 {
            return None;
        }

        let poly_len: f64 = ctrl
            .windows(2)
            .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
            .sum();
        let steps = ((poly_len / 0.5).ceil() as usize).clamp(16, 512);

        let mut pts = Vec::with_capacity(steps + 1);
        for s in 0..=steps {
            let t = t_min + (t_max - t_min) * (s as f64) / (steps as f64);
            let mut sx = 0.0;
            let mut sy = 0.0;
            let mut sw = 0.0;
            for i in 0..n {
                let basis = cox_de_boor(i, degree, t, &knots) * weights[i];
                sx += basis * ctrl[i][0];
                sy += basis * ctrl[i][1];
                sw += basis;
            }
            if sw.abs() > 1e-12 {
                pts.push([sx / sw, sy / sw]);
            }
        }
        if pts.len() < 2 {
            return None;
        }
        let closed_flag = (sp.flags & 1) != 0;
        let first = pts[0];
        let last = pts[pts.len() - 1];
        let near_closed = (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-3;
        let closed = closed_flag || near_closed;
        if closed && near_closed && pts.len() > 2 {
            pts.pop();
        }
        return Some((pts, closed));
    }

    if sp.fit_points.len() >= 2 {
        let mut pts: Vec<[f64; 2]> = sp
            .fit_points
            .iter()
            .map(|p| [p.x * unit_scale, p.y * unit_scale])
            .collect();
        let closed_flag = (sp.flags & 1) != 0;
        let first = pts[0];
        let last = pts[pts.len() - 1];
        let near_closed = (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-3;
        let closed = closed_flag || near_closed;
        if closed && near_closed && pts.len() > 2 {
            pts.pop();
        }
        return Some((pts, closed));
    }

    None
}

fn entity_type_label(et: &EntityType) -> &'static str {
    match et {
        EntityType::Insert(_) => "INSERT",
        EntityType::Spline(_) => "SPLINE",
        EntityType::Text(_) => "TEXT",
        EntityType::MText(_) => "MTEXT",
        EntityType::Ellipse(_) => "ELLIPSE",
        EntityType::Solid(_) => "SOLID",
        EntityType::ModelPoint(_) => "POINT",
        _ => "DİĞER",
    }
}

struct DxfCollectCtx<'a> {
    blocks: &'a HashMap<String, &'a Block>,
    layer_colors: &'a HashMap<String, Option<String>>,
    unit_scale: f64,
    paths: Vec<ImportedVectorPath>,
    skipped_by_type: HashMap<&'static str, usize>,
    skipped_entities: usize,
    warnings: Vec<String>,
    next_id: usize,
}

impl<'a> DxfCollectCtx<'a> {
    fn push_path(
        &mut self,
        points: Vec<[f64; 2]>,
        closed: bool,
        layer_name: &str,
        color_hex: Option<String>,
        tf: DxfAffine,
    ) {
        if points.len() >= 2 {
            let transformed: Vec<[f64; 2]> = points.into_iter().map(|p| tf.apply(p)).collect();
            let id = format!("dxf-{}", self.next_id);
            self.next_id += 1;
            self.paths.push(ImportedVectorPath {
                id,
                points: transformed,
                closed,
                color_hex,
                layer_name: if layer_name.is_empty() {
                    "0".to_string()
                } else {
                    layer_name.to_string()
                },
            });
        }
    }

    fn collect_entity(
        &mut self,
        entity: &Entity,
        parent_tf: DxfAffine,
        parent_layer: &str,
        parent_color: Option<&str>,
        depth: usize,
    ) {
        let raw_layer = entity.common.layer.as_str();
        let layer_name = if raw_layer == "0" && !parent_layer.is_empty() && depth > 0 {
            parent_layer
        } else {
            raw_layer
        };

        let color_hex = if entity.common.color.is_by_block() {
            parent_color.map(str::to_string)
        } else if entity.common.color.is_by_layer() {
            self.layer_colors.get(layer_name).cloned().flatten()
        } else {
            entity.common.color.index().and_then(aci_to_hex)
        };

        match &entity.specific {
            EntityType::Line(line) => {
                let p1 = [line.p1.x * self.unit_scale, line.p1.y * self.unit_scale];
                let p2 = [line.p2.x * self.unit_scale, line.p2.y * self.unit_scale];
                if (p1[0] - p2[0]).hypot(p1[1] - p2[1]) > 1e-6 {
                    self.push_path(vec![p1, p2], false, layer_name, color_hex, parent_tf);
                }
            }
            EntityType::Circle(circle) => {
                let cx = circle.center.x * self.unit_scale;
                let cy = circle.center.y * self.unit_scale;
                let r = (circle.radius * self.unit_scale).abs();
                if r > 1e-6 {
                    let segs = arc_segments(r, TAU, 36, 360);
                    let mut pts = Vec::with_capacity(segs);
                    for i in 0..segs {
                        let a = TAU * (i as f64) / (segs as f64);
                        pts.push([cx + r * a.cos(), cy + r * a.sin()]);
                    }
                    self.push_path(pts, true, layer_name, color_hex, parent_tf);
                }
            }
            EntityType::Arc(arc) => {
                let cx = arc.center.x * self.unit_scale;
                let cy = arc.center.y * self.unit_scale;
                let r = (arc.radius * self.unit_scale).abs();
                if r > 1e-6 {
                    let mut sweep_deg = arc.end_angle - arc.start_angle;
                    while sweep_deg <= 0.0 {
                        sweep_deg += 360.0;
                    }
                    let start_rad = arc.start_angle.to_radians();
                    let sweep_rad = sweep_deg.to_radians();
                    let segs = arc_segments(r, sweep_rad, 8, 360);
                    let mut pts = Vec::with_capacity(segs + 1);
                    for i in 0..=segs {
                        let a = start_rad + sweep_rad * (i as f64) / (segs as f64);
                        pts.push([cx + r * a.cos(), cy + r * a.sin()]);
                    }
                    self.push_path(pts, false, layer_name, color_hex, parent_tf);
                }
            }
            EntityType::Ellipse(el) => {
                let cx = el.center.x * self.unit_scale;
                let cy = el.center.y * self.unit_scale;
                let major = [el.major_axis.x * self.unit_scale, el.major_axis.y * self.unit_scale];
                let major_len = major[0].hypot(major[1]);
                if major_len > 1e-6 {
                    let ratio = el.minor_axis_ratio.abs();
                    let sign = if el.normal.z < 0.0 { -1.0 } else { 1.0 };
                    let minor = [-major[1] * ratio * sign, major[0] * ratio * sign];

                    let mut sweep = el.end_parameter - el.start_parameter;
                    while sweep <= 0.0 {
                        sweep += TAU;
                    }
                    let closed = sweep >= TAU - 1e-4;
                    let segs = arc_segments(major_len, sweep, 12, 360);
                    let mut pts = Vec::with_capacity(segs + 1);
                    let count = if closed { segs } else { segs + 1 };
                    for i in 0..count {
                        let t = el.start_parameter + sweep * (i as f64) / (segs as f64);
                        let ct = t.cos();
                        let st = t.sin();
                        pts.push([cx + major[0] * ct + minor[0] * st, cy + major[1] * ct + minor[1] * st]);
                    }
                    self.push_path(pts, closed, layer_name, color_hex, parent_tf);
                }
            }
            EntityType::Spline(sp) => {
                if let Some((pts, closed)) = sample_dxf_spline(sp, self.unit_scale) {
                    self.push_path(pts, closed, layer_name, color_hex, parent_tf);
                }
            }
            EntityType::LwPolyline(lw) => {
                let verts: Vec<([f64; 2], f64)> = lw
                    .vertices
                    .iter()
                    .map(|v| ([v.x * self.unit_scale, v.y * self.unit_scale], v.bulge))
                    .collect();
                let closed = lw.is_closed();
                let pts = polyline_vertices_to_points(&verts, closed);
                self.push_path(pts, closed, layer_name, color_hex, parent_tf);
            }
            EntityType::Polyline(pl) => {
                let verts: Vec<([f64; 2], f64)> = pl
                    .vertices()
                    .map(|v| {
                        (
                            [v.location.x * self.unit_scale, v.location.y * self.unit_scale],
                            v.bulge,
                        )
                    })
                    .collect();
                let closed = pl.is_closed();
                let pts = polyline_vertices_to_points(&verts, closed);
                self.push_path(pts, closed, layer_name, color_hex, parent_tf);
            }
            EntityType::Insert(ins) => {
                if depth >= MAX_INSERT_DEPTH {
                    *self.skipped_by_type.entry("INSERT").or_insert(0) += 1;
                    self.skipped_entities += 1;
                    return;
                }
                let Some(block) = self.blocks.get(&ins.name).copied() else {
                    *self.skipped_by_type.entry("INSERT").or_insert(0) += 1;
                    self.skipped_entities += 1;
                    self.warnings
                        .push(format!("DXF blok tanımı bulunamadı: '{}'.", ins.name));
                    return;
                };
                let cols = ins.column_count.max(1) as usize;
                let rows = ins.row_count.max(1) as usize;
                let col_sp = ins.column_spacing * self.unit_scale;
                let row_sp = ins.row_spacing * self.unit_scale;
                let base_pt = [
                    block.base_point.x * self.unit_scale,
                    block.base_point.y * self.unit_scale,
                ];
                let loc = [
                    ins.location.x * self.unit_scale,
                    ins.location.y * self.unit_scale,
                ];
                let rot_rad = ins.rotation.to_radians();
                let cos_r = rot_rad.cos();
                let sin_r = rot_rad.sin();

                for r in 0..rows {
                    for c in 0..cols {
                        let ox = (c as f64) * col_sp;
                        let oy = (r as f64) * row_sp;
                        let rot_off = [ox * cos_r - oy * sin_r, ox * sin_r + oy * cos_r];
                        let local_tf = build_insert_affine(
                            base_pt,
                            loc,
                            ins.x_scale_factor,
                            ins.y_scale_factor,
                            rot_rad,
                            rot_off,
                        );
                        let combined = parent_tf.multiply(local_tf);
                        for sub in &block.entities {
                            self.collect_entity(
                                sub,
                                combined,
                                layer_name,
                                color_hex.as_deref(),
                                depth + 1,
                            );
                        }
                    }
                }
            }
            other => {
                let label = entity_type_label(other);
                *self.skipped_by_type.entry(label).or_insert(0) += 1;
                self.skipped_entities += 1;
            }
        }
    }
}

pub fn parse_dxf_bytes(data: &[u8]) -> Result<ImportResult, String> {
    let mut cursor = Cursor::new(data);
    let drawing = Drawing::load(&mut cursor)
        .map_err(|e| format!("DXF dosyası ayrıştırılamadı: {e}"))?;

    let mut warnings: Vec<String> = Vec::new();
    let unit_scale = units_to_mm_scale(drawing.header.default_drawing_units, &mut warnings);

    let mut layer_colors: HashMap<String, Option<String>> = HashMap::new();
    for layer in drawing.layers() {
        let hex = layer.color.index().and_then(aci_to_hex);
        layer_colors.insert(layer.name.clone(), hex);
    }

    let mut blocks: HashMap<String, &Block> = HashMap::new();
    for blk in drawing.blocks() {
        blocks.insert(blk.name.clone(), blk);
    }

    let mut ctx = DxfCollectCtx {
        blocks: &blocks,
        layer_colors: &layer_colors,
        unit_scale,
        paths: Vec::new(),
        skipped_by_type: HashMap::new(),
        skipped_entities: 0,
        warnings,
        next_id: 1,
    };

    for entity in drawing.entities() {
        ctx.collect_entity(entity, DxfAffine::identity(), "0", None, 0);
    }

    if ctx.skipped_entities > 0 {
        let mut details: Vec<(&&str, &usize)> = ctx.skipped_by_type.iter().collect();
        details.sort_by_key(|(k, _)| **k);
        let summary = details
            .iter()
            .map(|(k, v)| format!("{k}: {v}"))
            .collect::<Vec<_>>()
            .join(", ");
        ctx.warnings.push(format!(
            "Desteklenmeyen {} DXF varlığı atlandı ({summary}).",
            ctx.skipped_entities
        ));
    }

    if ctx.paths.is_empty() {
        return Err(
            "DXF dosyasında içe aktarılabilir desteklenen varlık (LINE, LWPOLYLINE, POLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE, INSERT) bulunamadı."
                .to_string(),
        );
    }

    // DXF zaten +Y yukarıdır; Y ters çevirme UYGULANMAZ. Yalnızca sol-alt (0,0) normalize edilir.
    let (width_mm, height_mm) = normalize_paths_to_origin(&mut ctx.paths);

    Ok(ImportResult {
        paths: ctx.paths,
        width_mm,
        height_mm,
        skipped_entities: ctx.skipped_entities,
        warnings: ctx.warnings,
        imported_layers: Vec::new(),
        imported_images: Vec::new(),
    })
}

pub fn import_dxf_file(path: &str) -> Result<ImportResult, String> {
    let data = fs::read(path).map_err(|e| format!("DXF dosyası okunamadı ({path}): {e}"))?;
    parse_dxf_bytes(&data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use dxf::entities::{Arc, Circle, Ellipse, Entity, Insert, Line, LwPolyline, ModelPoint, Spline};
    use dxf::{LwPolylineVertex, Point, Vector};

    #[test]
    fn preserves_y_up_and_converts_inches_and_normalizes_negative_coords() {
        let mut drawing = Drawing::new();
        drawing.header.version = dxf::enums::AcadVersion::R2000;
        drawing.header.default_drawing_units = Units::Inches;

        let line = Line::new(Point::new(-1.0, -2.0, 0.0), Point::new(1.0, 0.0, 0.0));
        drawing.add_entity(Entity::new(EntityType::Line(line)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("inch DXF");
        assert_eq!(res.paths.len(), 1);
        assert!((res.width_mm - 50.8).abs() < 0.05);
        assert!((res.height_mm - 50.8).abs() < 0.05);
    }

    #[test]
    fn parses_lwpolyline_bulge_arcs() {
        let mut drawing = Drawing::new();
        drawing.header.version = dxf::enums::AcadVersion::R2000;
        drawing.header.default_drawing_units = Units::Millimeters;

        let mut lw = LwPolyline::default();
        lw.set_is_closed(false);
        lw.vertices.push(LwPolylineVertex {
            x: 0.0,
            y: 0.0,
            bulge: 1.0,
            ..Default::default()
        });
        lw.vertices.push(LwPolylineVertex {
            x: 20.0,
            y: 0.0,
            bulge: -1.0,
            ..Default::default()
        });
        lw.vertices.push(LwPolylineVertex {
            x: 40.0,
            y: 0.0,
            bulge: 0.0,
            ..Default::default()
        });
        drawing.add_entity(Entity::new(EntityType::LwPolyline(lw)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("bulge DXF");
        assert_eq!(res.paths.len(), 1);
        let first_half_min_y = res.paths[0]
            .points
            .iter()
            .filter(|p| p[0] < 20.0)
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min);
        let second_half_max_y = res.paths[0]
            .points
            .iter()
            .filter(|p| p[0] > 20.0)
            .map(|p| p[1])
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(first_half_min_y < 0.5);
        assert!(second_half_max_y > 19.5);
    }

    #[test]
    fn parses_circle_and_arc_and_skips_unsupported_with_warning() {
        let mut drawing = Drawing::new();
        drawing.header.default_drawing_units = Units::Millimeters;

        let circle = Circle {
            center: Point::new(20.0, 20.0, 0.0),
            radius: 10.0,
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Circle(circle)));

        let arc = Arc {
            center: Point::new(50.0, 20.0, 0.0),
            radius: 10.0,
            start_angle: 0.0,
            end_angle: 180.0,
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Arc(arc)));

        let pt = ModelPoint::default();
        drawing.add_entity(Entity::new(EntityType::ModelPoint(pt)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("circle+arc DXF");
        assert_eq!(res.paths.len(), 2);
        assert_eq!(res.skipped_entities, 1);
        assert!(!res.warnings.is_empty());
        assert!(res.warnings[0].contains("POINT"));
    }

    #[test]
    fn parses_dxf_ellipse_full_and_partial() {
        let mut drawing = Drawing::new();
        drawing.header.version = dxf::enums::AcadVersion::R2000;
        drawing.header.default_drawing_units = Units::Millimeters;

        let full = Ellipse {
            center: Point::new(0.0, 0.0, 0.0),
            major_axis: Vector::new(20.0, 0.0, 0.0),
            minor_axis_ratio: 0.5,
            start_parameter: 0.0,
            end_parameter: TAU,
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Ellipse(full)));

        let partial = Ellipse {
            center: Point::new(40.0, 0.0, 0.0),
            major_axis: Vector::new(10.0, 0.0, 0.0),
            minor_axis_ratio: 0.5,
            start_parameter: 0.0,
            end_parameter: std::f64::consts::PI,
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Ellipse(partial)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("ellipse DXF");
        assert_eq!(res.paths.len(), 2);
        assert!(res.paths[0].closed);
        assert!(!res.paths[1].closed);
        assert!((res.width_mm - 70.0).abs() < 0.2);
        assert!((res.height_mm - 20.0).abs() < 0.2);
    }

    #[test]
    fn parses_dxf_cubic_bspline() {
        let mut drawing = Drawing::new();
        drawing.header.version = dxf::enums::AcadVersion::R2000;
        drawing.header.default_drawing_units = Units::Millimeters;

        let sp = Spline {
            degree_of_curve: 3,
            control_points: vec![
                Point::new(0.0, 0.0, 0.0),
                Point::new(10.0, 20.0, 0.0),
                Point::new(30.0, -20.0, 0.0),
                Point::new(40.0, 0.0, 0.0),
            ],
            knot_values: vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0],
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Spline(sp)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("spline DXF");
        assert_eq!(res.paths.len(), 1);
        assert!(!res.paths[0].closed);
        assert!(res.paths[0].points.len() >= 16);
        assert!((res.width_mm - 40.0).abs() < 0.2);
    }

    #[test]
    fn parses_dxf_insert_block_with_transform() {
        let mut drawing = Drawing::new();
        drawing.header.default_drawing_units = Units::Millimeters;

        let mut blk = Block {
            name: "SLOT".to_string(),
            base_point: Point::new(0.0, 0.0, 0.0),
            ..Default::default()
        };
        blk.entities.push(Entity::new(EntityType::Line(Line::new(
            Point::new(0.0, 0.0, 0.0),
            Point::new(10.0, 0.0, 0.0),
        ))));
        drawing.add_block(blk);

        let ins = Insert {
            name: "SLOT".to_string(),
            location: Point::new(5.0, 5.0, 0.0),
            x_scale_factor: 2.0,
            y_scale_factor: 1.0,
            rotation: 90.0,
            ..Default::default()
        };
        drawing.add_entity(Entity::new(EntityType::Insert(ins)));

        let mut buf = Vec::new();
        drawing.save(&mut buf).expect("DXF kaydet");

        let res = parse_dxf_bytes(&buf).expect("insert DXF");
        assert_eq!(res.paths.len(), 1);
        assert_eq!(res.skipped_entities, 0);
        // 10mm * scale 2 rotated 90 deg -> vertical line of height 20mm
        assert!(res.width_mm < 0.1);
        assert!((res.height_mm - 20.0).abs() < 0.1);
    }
}
