use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use lyon_geom::{point, CubicBezierSegment, QuadraticBezierSegment};
use usvg::tiny_skia_path::PathSegment;
use usvg::{Group, ImageKind, Node, Options, Paint, Path, Transform, Tree};

use crate::cam::text_engine::shared_font_db;

use super::{ImportResult, ImportedBitmapMeta, ImportedVectorPath};

const PX_TO_MM: f64 = 25.4 / 96.0;
const FLATTEN_TOLERANCE_MM: f64 = 0.1;

#[inline]
fn transform_pt_mm(tf: Transform, x: f32, y: f32) -> [f64; 2] {
    let xf = x as f64;
    let yf = y as f64;
    let mx = (tf.sx as f64) * xf + (tf.kx as f64) * yf + (tf.tx as f64);
    let my = (tf.ky as f64) * xf + (tf.sy as f64) * yf + (tf.ty as f64);
    [mx * PX_TO_MM, my * PX_TO_MM]
}

fn color_to_hex(color: usvg::Color) -> String {
    format!("#{:02X}{:02X}{:02X}", color.red, color.green, color.blue)
}

fn extract_path_color(path: &Path) -> Option<String> {
    if let Some(stroke) = path.stroke() {
        if let Paint::Color(c) = stroke.paint() {
            return Some(color_to_hex(*c));
        }
    }
    if let Some(fill) = path.fill() {
        if let Paint::Color(c) = fill.paint() {
            return Some(color_to_hex(*c));
        }
    }
    None
}

fn flatten_svg_path(
    path: &Path,
    layer_name: &str,
    next_id: &mut usize,
    out: &mut Vec<ImportedVectorPath>,
) {
    if !path.is_visible() {
        return;
    }

    let tf = path.abs_transform();
    let color_hex = extract_path_color(path);
    let effective_layer = if !path.id().is_empty() && layer_name == "SVG" {
        path.id().to_string()
    } else {
        layer_name.to_string()
    };

    let mut current_pts: Vec<[f64; 2]> = Vec::new();
    let mut current_closed = false;
    let mut cur_pt = [0.0_f64, 0.0_f64];

    let flush = |pts: &mut Vec<[f64; 2]>,
                 closed: &mut bool,
                 next_id: &mut usize,
                 out: &mut Vec<ImportedVectorPath>| {
        if pts.len() >= 2 {
            // Kapalı yolun son noktası başlangıçla çakışıyorsa tekilleştir
            if *closed && pts.len() > 2 {
                let first = pts[0];
                let last = pts[pts.len() - 1];
                if (first[0] - last[0]).hypot(first[1] - last[1]) < 1e-4 {
                    pts.pop();
                }
            }
            if pts.len() >= 2 {
                let id = format!("svg-{}", *next_id);
                *next_id += 1;
                out.push(ImportedVectorPath {
                    id,
                    points: std::mem::take(pts),
                    closed: *closed,
                    color_hex: color_hex.clone(),
                    layer_name: effective_layer.clone(),
                });
            }
        }
        pts.clear();
        *closed = false;
    };

    for seg in path.data().segments() {
        match seg {
            PathSegment::MoveTo(p) => {
                flush(&mut current_pts, &mut current_closed, next_id, out);
                let mp = transform_pt_mm(tf, p.x, p.y);
                current_pts.push(mp);
                cur_pt = mp;
            }
            PathSegment::LineTo(p) => {
                let lp = transform_pt_mm(tf, p.x, p.y);
                if (lp[0] - cur_pt[0]).hypot(lp[1] - cur_pt[1]) > 1e-5 {
                    current_pts.push(lp);
                    cur_pt = lp;
                }
            }
            PathSegment::QuadTo(p1, p2) => {
                let c1 = transform_pt_mm(tf, p1.x, p1.y);
                let to = transform_pt_mm(tf, p2.x, p2.y);
                let quad = QuadraticBezierSegment {
                    from: point(cur_pt[0], cur_pt[1]),
                    ctrl: point(c1[0], c1[1]),
                    to: point(to[0], to[1]),
                };
                for pt in quad.flattened(FLATTEN_TOLERANCE_MM) {
                    let next = [pt.x, pt.y];
                    if (next[0] - cur_pt[0]).hypot(next[1] - cur_pt[1]) > 1e-5 {
                        current_pts.push(next);
                        cur_pt = next;
                    }
                }
            }
            PathSegment::CubicTo(p1, p2, p3) => {
                let c1 = transform_pt_mm(tf, p1.x, p1.y);
                let c2 = transform_pt_mm(tf, p2.x, p2.y);
                let to = transform_pt_mm(tf, p3.x, p3.y);
                let cubic = CubicBezierSegment {
                    from: point(cur_pt[0], cur_pt[1]),
                    ctrl1: point(c1[0], c1[1]),
                    ctrl2: point(c2[0], c2[1]),
                    to: point(to[0], to[1]),
                };
                for pt in cubic.flattened(FLATTEN_TOLERANCE_MM) {
                    let next = [pt.x, pt.y];
                    if (next[0] - cur_pt[0]).hypot(next[1] - cur_pt[1]) > 1e-5 {
                        current_pts.push(next);
                        cur_pt = next;
                    }
                }
            }
            PathSegment::Close => {
                current_closed = true;
                flush(&mut current_pts, &mut current_closed, next_id, out);
            }
        }
    }

    flush(&mut current_pts, &mut current_closed, next_id, out);
}

struct WalkStats {
    skipped_images: usize,
    skipped_texts: usize,
    next_id: usize,
    next_img_id: usize,
}

fn save_embedded_raster(
    bytes: &[u8],
    ext: &str,
    img_id: usize,
) -> Result<String, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join("lightcore_svg_assets");
    fs::create_dir_all(&dir)
        .map_err(|e| format!("SVG gömülü görsel dizini oluşturulamadı: {e}"))?;
    let file_path = dir.join(format!("svg_{stamp}_{img_id}.{ext}"));
    fs::write(&file_path, bytes)
        .map_err(|e| format!("SVG gömülü görseli yazılamadı: {e}"))?;
    Ok(file_path.to_string_lossy().to_string())
}

fn walk_group(
    group: &Group,
    current_layer: &str,
    stats: &mut WalkStats,
    out: &mut Vec<ImportedVectorPath>,
    out_images: &mut Vec<ImportedBitmapMeta>,
    warnings: &mut Vec<String>,
) {
    let layer = if !group.id().is_empty() {
        group.id()
    } else {
        current_layer
    };

    for node in group.children() {
        match node {
            Node::Group(g) => walk_group(g, layer, stats, out, out_images, warnings),
            Node::Path(p) => flatten_svg_path(p, layer, &mut stats.next_id, out),
            Node::Image(img) => {
                if !img.is_visible() {
                    continue;
                }
                match img.kind() {
                    ImageKind::SVG(sub_tree) => {
                        walk_group(sub_tree.root(), layer, stats, out, out_images, warnings);
                    }
                    ImageKind::PNG(data)
                    | ImageKind::JPEG(data)
                    | ImageKind::GIF(data)
                    | ImageKind::WEBP(data) => {
                        let ext = match img.kind() {
                            ImageKind::PNG(_) => "png",
                            ImageKind::JPEG(_) => "jpg",
                            ImageKind::GIF(_) => "gif",
                            ImageKind::WEBP(_) => "webp",
                            ImageKind::SVG(_) => unreachable!(),
                        };
                        stats.next_img_id += 1;
                        let img_id = stats.next_img_id;
                        match save_embedded_raster(data, ext, img_id) {
                            Ok(file_path) => {
                                let tf = img.abs_transform();
                                let sz = img.size();
                                let p00 = transform_pt_mm(tf, 0.0, 0.0);
                                let p10 = transform_pt_mm(tf, sz.width(), 0.0);
                                let p01 = transform_pt_mm(tf, 0.0, sz.height());
                                let p11 = transform_pt_mm(tf, sz.width(), sz.height());
                                let min_x = p00[0].min(p10[0]).min(p01[0]).min(p11[0]);
                                let max_x = p00[0].max(p10[0]).max(p01[0]).max(p11[0]);
                                let min_y = p00[1].min(p10[1]).min(p01[1]).min(p11[1]);
                                let max_y = p00[1].max(p10[1]).max(p01[1]).max(p11[1]);
                                let w_mm = (max_x - min_x).max(0.5);
                                let h_mm = (max_y - min_y).max(0.5);
                                let rot_deg = -(tf.ky as f64).atan2(tf.sx as f64).to_degrees();
                                out_images.push(ImportedBitmapMeta {
                                    id: format!("svg-img-{img_id}"),
                                    file_path,
                                    x: min_x,
                                    y: max_y, // Geçici olarak SVG aşağı-Y alt kenarı; aşağıda ters çevrilir
                                    width: w_mm,
                                    height: h_mm,
                                    rotation: rot_deg,
                                    layer_name: if !img.id().is_empty() && layer == "SVG" {
                                        img.id().to_string()
                                    } else {
                                        layer.to_string()
                                    },
                                    color_hex: None,
                                    dpi: 254.0,
                                });
                            }
                            Err(err) => {
                                stats.skipped_images += 1;
                                warnings.push(err);
                            }
                        }
                    }
                }
            }
            Node::Text(t) => {
                let flat = t.flattened();
                if flat.children().is_empty() {
                    stats.skipped_texts += 1;
                } else {
                    walk_group(flat, layer, stats, out, out_images, warnings);
                }
            }
        }
    }
}

pub fn parse_svg_bytes(data: &[u8]) -> Result<ImportResult, String> {
    let opt = Options {
        dpi: 96.0,
        fontdb: shared_font_db(),
        ..Options::default()
    };
    let tree = Tree::from_data(data, &opt)
        .map_err(|e| format!("SVG dosyası ayrıştırılamadı: {e}"))?;

    let svg_height_mm = (tree.size().height() as f64) * PX_TO_MM;

    let mut paths: Vec<ImportedVectorPath> = Vec::new();
    let mut images: Vec<ImportedBitmapMeta> = Vec::new();
    let mut warnings = Vec::new();
    let mut stats = WalkStats {
        skipped_images: 0,
        skipped_texts: 0,
        next_id: 1,
        next_img_id: 0,
    };

    walk_group(tree.root(), "SVG", &mut stats, &mut paths, &mut images, &mut warnings);

    if stats.skipped_images > 0 {
        warnings.push(format!(
            "{} adet gömülü görsel (<image>) SVG içinden atlandı.",
            stats.skipped_images
        ));
    }
    if stats.skipped_texts > 0 {
        warnings.push(format!(
            "{} adet metin öğesi (<text>) sistem fontu/eğri verisi bulunmadığı için atlandı. Tasarım yazılımında 'Path'e dönüştür' uygulayabilirsiniz.",
            stats.skipped_texts
        ));
    }

    if paths.is_empty() && images.is_empty() {
        return Err(
            "SVG dosyasında içe aktarılabilir geçerli vektör yolu veya görsel bulunamadı."
                .to_string(),
        );
    }

    // Sol-alt köşe (0,0) olacak şekilde Y eksenini ters çevir
    for path in &mut paths {
        for pt in &mut path.points {
            pt[1] = svg_height_mm - pt[1];
        }
    }
    for img in &mut images {
        img.y = svg_height_mm - img.y;
    }

    // Ortak sınır kutusu ile hem yolları hem gömülü görselleri (0,0) orijinine hizala
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for path in &paths {
        for &[x, y] in &path.points {
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    for img in &images {
        if img.x.is_finite() && img.y.is_finite() {
            min_x = min_x.min(img.x);
            min_y = min_y.min(img.y);
            max_x = max_x.max(img.x + img.width);
            max_y = max_y.max(img.y + img.height);
        }
    }

    let (width_mm, height_mm) = if min_x.is_finite() && min_y.is_finite() {
        for path in &mut paths {
            for pt in &mut path.points {
                pt[0] -= min_x;
                pt[1] -= min_y;
            }
        }
        for img in &mut images {
            img.x -= min_x;
            img.y -= min_y;
        }
        ((max_x - min_x).max(0.0), (max_y - min_y).max(0.0))
    } else {
        (0.0, 0.0)
    };

    Ok(ImportResult {
        paths,
        width_mm,
        height_mm,
        skipped_entities: stats.skipped_images + stats.skipped_texts,
        warnings,
        imported_layers: Vec::new(),
        imported_images: images,
    })
}

pub fn import_svg_file(path: &str) -> Result<ImportResult, String> {
    let data = fs::read(path).map_err(|e| format!("SVG dosyası okunamadı ({path}): {e}"))?;
    parse_svg_bytes(&data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_mm_units_and_flips_y_axis() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
            <rect id="top-rect" x="10" y="5" width="40" height="10" stroke="#ff0000" fill="none"/>
            <line id="bot-line" x1="0" y1="45" x2="20" y2="45" stroke="#0000ff"/>
        </svg>"##;
        let res = parse_svg_bytes(svg.as_bytes()).expect("SVG ayrıştırılmalı");
        assert_eq!(res.paths.len(), 2);
        assert!((res.width_mm - 50.0).abs() < 0.05);
        assert!((res.height_mm - 40.0).abs() < 0.05);

        let rect_path = res.paths.iter().find(|p| p.closed).expect("kapalı rect");
        assert_eq!(rect_path.color_hex.as_deref(), Some("#FF0000"));
        let rect_min_y = rect_path
            .points
            .iter()
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min);
        let line_path = res.paths.iter().find(|p| !p.closed).expect("açık çizgi");
        let line_y = line_path.points[0][1];
        assert!(rect_min_y > line_y);
        assert!((line_y - 0.0).abs() < 1e-3);
    }

    #[test]
    fn converts_px_and_inches_correctly() {
        let svg_px = r##"<svg xmlns="http://www.w3.org/2000/svg" width="96px" height="96px">
            <rect x="0" y="0" width="96" height="48" stroke="#000"/>
        </svg>"##;
        let res_px = parse_svg_bytes(svg_px.as_bytes()).expect("px SVG");
        assert!((res_px.width_mm - 25.4).abs() < 0.05);
        assert!((res_px.height_mm - 12.7).abs() < 0.05);

        let svg_in = r##"<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 2 1">
            <rect x="0" y="0" width="2" height="1" stroke="#000"/>
        </svg>"##;
        let res_in = parse_svg_bytes(svg_in.as_bytes()).expect("in SVG");
        assert!((res_in.width_mm - 50.8).abs() < 0.05);
        assert!((res_in.height_mm - 25.4).abs() < 0.05);
    }

    #[test]
    fn flattens_cubic_bezier_and_applies_group_transform() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
            <g id="katman1" transform="translate(10, 20) scale(2)">
                <path d="M 0 0 C 0 10, 20 10, 20 0" stroke="#00ff00" fill="none"/>
            </g>
        </svg>"##;
        let res = parse_svg_bytes(svg.as_bytes()).expect("bezier SVG");
        assert_eq!(res.paths.len(), 1);
        let p = &res.paths[0];
        assert_eq!(p.layer_name, "katman1");
        assert_eq!(p.color_hex.as_deref(), Some("#00FF00"));
        assert!(!p.closed);
        assert!(p.points.len() > 8, "Bezier yeterince düzleştirilmeli");
        assert!((res.width_mm - 40.0).abs() < 0.1);
    }

    #[test]
    fn extracts_embedded_png_image() {
        // 1x1 red PNG
        let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
        let svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
                <image id="logo" x="10" y="20" width="30" height="15" preserveAspectRatio="none" href="data:image/png;base64,{png_b64}"/>
            </svg>"##
        );
        let res = parse_svg_bytes(svg.as_bytes()).expect("image SVG");
        assert_eq!(res.imported_images.len(), 1);
        let img = &res.imported_images[0];
        assert!((img.width - 30.0).abs() < 0.2);
        assert!((img.height - 15.0).abs() < 0.2);
        assert!(std::path::Path::new(&img.file_path).exists());
        let _ = fs::remove_file(&img.file_path);
    }

    #[test]
    fn flattens_svg_text_using_system_fonts() {
        let has_fonts = !shared_font_db().is_empty();
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="40mm" viewBox="0 0 120 40">
            <text x="10" y="25" font-family="Arial, sans-serif" font-size="16" fill="#111827">AB</text>
        </svg>"##;
        if has_fonts {
            let res = parse_svg_bytes(svg.as_bytes()).expect("text SVG");
            assert!(!res.paths.is_empty(), "Sistem fontu mevcutken <text> vektöre çevrilmeli");
        }
    }
}
