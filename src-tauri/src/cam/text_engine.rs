use std::collections::BTreeSet;
use std::sync::{Arc, OnceLock};

use fontdb::{Database, Query, Style, Weight};
use lyon_geom::{point, CubicBezierSegment, QuadraticBezierSegment};
use serde::{Deserialize, Serialize};
use ttf_parser::{Face, GlyphId, OutlineBuilder};

use super::gcode_engine::VectorSubpath;
use super::vector_ops::boolean_vector_ops;

pub const SINGLE_LINE_FONT_NAME: &str = "Single-Line Laser (SHX)";
const FLATTEN_TOL_MM: f64 = 0.05;

static FONT_DB: OnceLock<Arc<Database>> = OnceLock::new();

pub fn shared_font_db() -> Arc<Database> {
    Arc::clone(FONT_DB.get_or_init(|| {
        let mut db = Database::new();
        db.load_system_fonts();
        Arc::new(db)
    }))
}

fn font_db() -> &'static Database {
    FONT_DB
        .get_or_init(|| {
            let mut db = Database::new();
            db.load_system_fonts();
            Arc::new(db)
        })
        .as_ref()
}

pub fn list_system_fonts() -> Vec<String> {
    let db = font_db();
    let mut set = BTreeSet::new();
    for face in db.faces() {
        for (name, _) in &face.families {
            if !name.trim().is_empty() {
                set.insert(name.trim().to_string());
            }
        }
    }
    let mut list = Vec::with_capacity(set.len() + 1);
    list.push(SINGLE_LINE_FONT_NAME.to_string());
    list.extend(set);
    list
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextToVectorRequest {
    pub text: String,
    pub font_family: String,
    pub height_mm: f64,
    pub bold: bool,
    pub italic: bool,
    pub letter_spacing_mm: f64,
    pub line_spacing: f64,
    /// "left" | "center" | "right"
    pub align: String,
    pub weld: bool,
    pub curve_path: Option<VectorSubpath>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextVectorResult {
    pub paths: Vec<VectorSubpath>,
    pub width_mm: f64,
    pub height_mm: f64,
}

// ---------------------------------------------------------------------------
// Single-Line Laser (SHX) Stroke Font — Türkçe karakterler dahil
// ---------------------------------------------------------------------------

fn stroke_glyph(ch: char) -> (Vec<Vec<[f64; 2]>>, f64) {
    // Normalleştirilmiş glif alanı: X ∈ [0..0.6], Y ∈ [0..1.0] (taban çizgisi y=0, üst y=1)
    let p = |x: f64, y: f64| [x, y];
    let upper = match ch {
        'ı' => 'I',
        'i' | 'İ' => 'İ',
        'ç' | 'Ç' => 'Ç',
        'ğ' | 'Ğ' => 'Ğ',
        'ö' | 'Ö' => 'Ö',
        'ş' | 'Ş' => 'Ş',
        'ü' | 'Ü' => 'Ü',
        other => other.to_ascii_uppercase(),
    };
    let lower_scale: f64 = if ch.is_lowercase() && !matches!(ch, 'b' | 'd' | 'f' | 'h' | 'k' | 'l' | 't') {
        0.78
    } else {
        1.0
    };

    let (mut strokes, adv) = match upper {
        'A' => (vec![vec![p(0.0, 0.0), p(0.3, 1.0), p(0.6, 0.0)], vec![p(0.12, 0.35), p(0.48, 0.35)]], 0.65),
        'B' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.42, 1.0), p(0.55, 0.88), p(0.55, 0.62), p(0.42, 0.52), p(0.0, 0.52)], vec![p(0.42, 0.52), p(0.58, 0.4), p(0.58, 0.12), p(0.42, 0.0), p(0.0, 0.0)]], 0.65),
        'C' => (vec![vec![p(0.58, 0.85), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.15)]], 0.65),
        'Ç' => (vec![vec![p(0.58, 0.85), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.15)], vec![p(0.3, 0.0), p(0.24, -0.18), p(0.38, -0.18)]], 0.65),
        'D' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.38, 1.0), p(0.58, 0.78), p(0.58, 0.22), p(0.38, 0.0), p(0.0, 0.0)]], 0.65),
        'E' => (vec![vec![p(0.55, 1.0), p(0.0, 1.0), p(0.0, 0.0), p(0.55, 0.0)], vec![p(0.0, 0.52), p(0.42, 0.52)]], 0.62),
        'F' => (vec![vec![p(0.55, 1.0), p(0.0, 1.0), p(0.0, 0.0)], vec![p(0.0, 0.52), p(0.42, 0.52)]], 0.60),
        'G' => (vec![vec![p(0.58, 0.85), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0), p(0.45, 0.0), p(0.58, 0.18), p(0.58, 0.48), p(0.34, 0.48)]], 0.66),
        'Ğ' => (vec![vec![p(0.58, 0.85), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0), p(0.45, 0.0), p(0.58, 0.18), p(0.58, 0.48), p(0.34, 0.48)], vec![p(0.16, 1.18), p(0.3, 1.08), p(0.44, 1.18)]], 0.66),
        'H' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0)], vec![p(0.56, 0.0), p(0.56, 1.0)], vec![p(0.0, 0.52), p(0.56, 0.52)]], 0.64),
        'I' => (vec![vec![p(0.15, 0.0), p(0.15, 1.0)]], 0.30),
        'İ' => (vec![vec![p(0.15, 0.0), p(0.15, 1.0)], vec![p(0.15, 1.14), p(0.15, 1.24)]], 0.30),
        'J' => (vec![vec![p(0.52, 1.0), p(0.52, 0.2), p(0.36, 0.0), p(0.16, 0.0), p(0.02, 0.18)]], 0.60),
        'K' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0)], vec![p(0.56, 1.0), p(0.0, 0.48), p(0.58, 0.0)]], 0.64),
        'L' => (vec![vec![p(0.0, 1.0), p(0.0, 0.0), p(0.52, 0.0)]], 0.58),
        'M' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.32, 0.38), p(0.64, 1.0), p(0.64, 0.0)]], 0.72),
        'N' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.56, 0.0), p(0.56, 1.0)]], 0.64),
        'O' => (vec![vec![p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.2), p(0.58, 0.8), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0)]], 0.66),
        'Ö' => (vec![vec![p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.2), p(0.58, 0.8), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0)], vec![p(0.2, 1.12), p(0.2, 1.22)], vec![p(0.4, 1.12), p(0.4, 1.22)]], 0.66),
        'P' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.42, 1.0), p(0.58, 0.85), p(0.58, 0.62), p(0.42, 0.48), p(0.0, 0.48)]], 0.64),
        'Q' => (vec![vec![p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.2), p(0.58, 0.8), p(0.42, 1.0), p(0.18, 1.0), p(0.02, 0.8), p(0.02, 0.2), p(0.18, 0.0)], vec![p(0.36, 0.22), p(0.62, -0.06)]], 0.68),
        'R' => (vec![vec![p(0.0, 0.0), p(0.0, 1.0), p(0.42, 1.0), p(0.56, 0.86), p(0.56, 0.62), p(0.42, 0.48), p(0.0, 0.48)], vec![p(0.34, 0.48), p(0.58, 0.0)]], 0.64),
        'S' => (vec![vec![p(0.56, 0.86), p(0.42, 1.0), p(0.16, 1.0), p(0.02, 0.86), p(0.02, 0.68), p(0.16, 0.54), p(0.42, 0.48), p(0.58, 0.34), p(0.58, 0.14), p(0.42, 0.0), p(0.16, 0.0), p(0.02, 0.14)]], 0.64),
        'Ş' => (vec![vec![p(0.56, 0.86), p(0.42, 1.0), p(0.16, 1.0), p(0.02, 0.86), p(0.02, 0.68), p(0.16, 0.54), p(0.42, 0.48), p(0.58, 0.34), p(0.58, 0.14), p(0.42, 0.0), p(0.16, 0.0), p(0.02, 0.14)], vec![p(0.3, 0.0), p(0.24, -0.18), p(0.38, -0.18)]], 0.64),
        'T' => (vec![vec![p(0.0, 1.0), p(0.6, 1.0)], vec![p(0.3, 1.0), p(0.3, 0.0)]], 0.64),
        'U' => (vec![vec![p(0.0, 1.0), p(0.0, 0.2), p(0.18, 0.0), p(0.4, 0.0), p(0.58, 0.2), p(0.58, 1.0)]], 0.64),
        'Ü' => (vec![vec![p(0.0, 1.0), p(0.0, 0.2), p(0.18, 0.0), p(0.4, 0.0), p(0.58, 0.2), p(0.58, 1.0)], vec![p(0.2, 1.12), p(0.2, 1.22)], vec![p(0.4, 1.12), p(0.4, 1.22)]], 0.64),
        'V' => (vec![vec![p(0.0, 1.0), p(0.3, 0.0), p(0.6, 1.0)]], 0.64),
        'W' => (vec![vec![p(0.0, 1.0), p(0.16, 0.0), p(0.35, 0.65), p(0.54, 0.0), p(0.7, 1.0)]], 0.76),
        'X' => (vec![vec![p(0.0, 0.0), p(0.58, 1.0)], vec![p(0.0, 1.0), p(0.58, 0.0)]], 0.64),
        'Y' => (vec![vec![p(0.0, 1.0), p(0.3, 0.48), p(0.6, 1.0)], vec![p(0.3, 0.48), p(0.3, 0.0)]], 0.64),
        'Z' => (vec![vec![p(0.0, 1.0), p(0.58, 1.0), p(0.0, 0.0), p(0.58, 0.0)]], 0.64),
        '0' => (vec![vec![p(0.18, 0.0), p(0.42, 0.0), p(0.56, 0.2), p(0.56, 0.8), p(0.42, 1.0), p(0.18, 1.0), p(0.04, 0.8), p(0.04, 0.2), p(0.18, 0.0)], vec![p(0.08, 0.16), p(0.52, 0.84)]], 0.64),
        '1' => (vec![vec![p(0.1, 0.8), p(0.3, 1.0), p(0.3, 0.0)], vec![p(0.1, 0.0), p(0.5, 0.0)]], 0.56),
        '2' => (vec![vec![p(0.04, 0.82), p(0.18, 1.0), p(0.42, 1.0), p(0.56, 0.84), p(0.56, 0.62), p(0.04, 0.0), p(0.58, 0.0)]], 0.64),
        '3' => (vec![vec![p(0.04, 0.86), p(0.18, 1.0), p(0.42, 1.0), p(0.56, 0.84), p(0.56, 0.64), p(0.34, 0.52), p(0.24, 0.52)], vec![p(0.34, 0.52), p(0.58, 0.36), p(0.58, 0.14), p(0.42, 0.0), p(0.18, 0.0), p(0.04, 0.14)]], 0.64),
        '4' => (vec![vec![p(0.44, 0.0), p(0.44, 1.0), p(0.0, 0.32), p(0.58, 0.32)]], 0.64),
        '5' => (vec![vec![p(0.56, 1.0), p(0.06, 1.0), p(0.06, 0.56), p(0.42, 0.56), p(0.58, 0.4), p(0.58, 0.14), p(0.42, 0.0), p(0.16, 0.0), p(0.04, 0.14)]], 0.64),
        '6' => (vec![vec![p(0.52, 0.88), p(0.38, 1.0), p(0.18, 1.0), p(0.04, 0.8), p(0.04, 0.16), p(0.18, 0.0), p(0.44, 0.0), p(0.58, 0.16), p(0.58, 0.38), p(0.44, 0.54), p(0.04, 0.54)]], 0.64),
        '7' => (vec![vec![p(0.02, 1.0), p(0.58, 1.0), p(0.18, 0.0)]], 0.62),
        '8' => (vec![vec![p(0.18, 0.52), p(0.04, 0.68), p(0.04, 0.86), p(0.18, 1.0), p(0.42, 1.0), p(0.56, 0.86), p(0.56, 0.68), p(0.42, 0.52), p(0.18, 0.52), p(0.02, 0.36), p(0.02, 0.14), p(0.18, 0.0), p(0.42, 0.0), p(0.58, 0.14), p(0.58, 0.36), p(0.42, 0.52)]], 0.64),
        '9' => (vec![vec![p(0.06, 0.12), p(0.2, 0.0), p(0.42, 0.0), p(0.56, 0.2), p(0.56, 0.84), p(0.42, 1.0), p(0.16, 1.0), p(0.02, 0.84), p(0.02, 0.62), p(0.16, 0.46), p(0.56, 0.46)]], 0.64),
        '-' => (vec![vec![p(0.08, 0.48), p(0.46, 0.48)]], 0.54),
        '_' => (vec![vec![p(0.0, 0.0), p(0.54, 0.0)]], 0.58),
        '.' => (vec![vec![p(0.12, 0.0), p(0.12, 0.12)]], 0.26),
        ',' => (vec![vec![p(0.14, 0.12), p(0.06, -0.14)]], 0.26),
        ':' => (vec![vec![p(0.12, 0.15), p(0.12, 0.27)], vec![p(0.12, 0.68), p(0.12, 0.8)]], 0.26),
        '/' => (vec![vec![p(0.06, 0.0), p(0.46, 1.0)]], 0.52),
        ' ' | '\t' => (Vec::new(), 0.42),
        _ => (vec![vec![p(0.05, 0.0), p(0.45, 0.0), p(0.45, 0.9), p(0.05, 0.9), p(0.05, 0.0)]], 0.54),
    };

    if (lower_scale - 1.0).abs() > 1e-3 {
        for s in &mut strokes {
            for pt in s {
                pt[0] *= lower_scale;
                pt[1] *= lower_scale;
            }
        }
        return (strokes, adv * lower_scale);
    }
    (strokes, adv)
}

fn layout_single_line(req: &TextToVectorRequest) -> Vec<VectorSubpath> {
    let h = req.height_mm.max(1.0);
    let line_step = h * req.line_spacing.max(0.8);
    let lines: Vec<&str> = req.text.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let mut line_widths = Vec::with_capacity(lines.len());
    let mut line_paths_all = Vec::with_capacity(lines.len());

    for line in &lines {
        let mut cursor_x = 0.0_f64;
        let mut paths = Vec::new();
        for ch in line.chars() {
            let (strokes, adv) = stroke_glyph(ch);
            for s in strokes {
                if s.len() >= 2 {
                    paths.push(VectorSubpath {
                        points: s.into_iter().map(|[x, y]| [cursor_x + x * h, y * h]).collect(),
                        closed: false,
                        ..Default::default()
                    });
                }
            }
            cursor_x += adv * h + req.letter_spacing_mm;
        }
        line_widths.push(cursor_x);
        line_paths_all.push(paths);
    }

    let max_w = line_widths.iter().copied().fold(0.0_f64, f64::max);
    let total_lines = lines.len();
    let mut out = Vec::new();

    for (li, paths) in line_paths_all.into_iter().enumerate() {
        let lw = line_widths[li];
        let x_off = match req.align.as_str() {
            "center" => (max_w - lw) * 0.5,
            "right" => max_w - lw,
            _ => 0.0,
        };
        let y_off = ((total_lines - 1 - li) as f64) * line_step;
        for mut p in paths {
            for pt in &mut p.points {
                pt[0] += x_off;
                pt[1] += y_off;
            }
            out.push(p);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// TrueType / OpenType Vector Outline Engine (fontdb + rustybuzz + ttf-parser)
// ---------------------------------------------------------------------------

struct GlyphFlattener {
    paths: Vec<VectorSubpath>,
    cur_pts: Vec<[f64; 2]>,
    cur_pos: [f64; 2],
    scale: f64,
    offset_x: f64,
    offset_y: f64,
    italic_skew: f64,
}

impl GlyphFlattener {
    fn map(&self, x: f32, y: f32) -> [f64; 2] {
        let lx = x as f64 * self.scale;
        let ly = y as f64 * self.scale;
        [self.offset_x + lx + ly * self.italic_skew, self.offset_y + ly]
    }

    fn flush(&mut self, closed: bool) {
        if self.cur_pts.len() >= 2 {
            if closed && self.cur_pts.len() > 2 {
                let f = self.cur_pts[0];
                let l = self.cur_pts[self.cur_pts.len() - 1];
                if (f[0] - l[0]).hypot(f[1] - l[1]) < 1e-4 {
                    self.cur_pts.pop();
                }
            }
            if self.cur_pts.len() >= 2 {
                self.paths.push(VectorSubpath {
                    points: std::mem::take(&mut self.cur_pts),
                    closed,
                    ..Default::default()
                });
            }
        }
        self.cur_pts.clear();
    }
}

impl OutlineBuilder for GlyphFlattener {
    fn move_to(&mut self, x: f32, y: f32) {
        self.flush(false);
        let p = self.map(x, y);
        self.cur_pts.push(p);
        self.cur_pos = p;
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.map(x, y);
        if (p[0] - self.cur_pos[0]).hypot(p[1] - self.cur_pos[1]) > 1e-4 {
            self.cur_pts.push(p);
            self.cur_pos = p;
        }
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let c1 = self.map(x1, y1);
        let to = self.map(x, y);
        let seg = QuadraticBezierSegment {
            from: point(self.cur_pos[0], self.cur_pos[1]),
            ctrl: point(c1[0], c1[1]),
            to: point(to[0], to[1]),
        };
        for pt in seg.flattened(FLATTEN_TOL_MM) {
            let np = [pt.x, pt.y];
            if (np[0] - self.cur_pos[0]).hypot(np[1] - self.cur_pos[1]) > 1e-4 {
                self.cur_pts.push(np);
                self.cur_pos = np;
            }
        }
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let c1 = self.map(x1, y1);
        let c2 = self.map(x2, y2);
        let to = self.map(x, y);
        let seg = CubicBezierSegment {
            from: point(self.cur_pos[0], self.cur_pos[1]),
            ctrl1: point(c1[0], c1[1]),
            ctrl2: point(c2[0], c2[1]),
            to: point(to[0], to[1]),
        };
        for pt in seg.flattened(FLATTEN_TOL_MM) {
            let np = [pt.x, pt.y];
            if (np[0] - self.cur_pos[0]).hypot(np[1] - self.cur_pos[1]) > 1e-4 {
                self.cur_pts.push(np);
                self.cur_pos = np;
            }
        }
    }

    fn close(&mut self) {
        self.flush(true);
    }
}

fn layout_system_font(req: &TextToVectorRequest) -> Result<Vec<VectorSubpath>, String> {
    let db = font_db();
    let weight = if req.bold { Weight::BOLD } else { Weight::NORMAL };
    let style = if req.italic { Style::Italic } else { Style::Normal };

    let families = [
        fontdb::Family::Name(&req.font_family),
        fontdb::Family::SansSerif,
    ];
    let query = Query {
        families: &families,
        weight,
        stretch: fontdb::Stretch::Normal,
        style,
    };

    let face_id = db
        .query(&query)
        .ok_or_else(|| format!("Sistemde '{}' fontu bulunamadı.", req.font_family))?;
    let face_info = db.face(face_id).ok_or_else(|| "Font bilgisi okunamadı.".to_string())?;
    let is_synthetic_italic = req.italic && face_info.style == Style::Normal;
    let italic_skew = if is_synthetic_italic { 0.18 } else { 0.0 };

    let mut result_paths = Vec::new();
    let mut err_msg: Option<String> = None;

    db.with_face_data(face_id, |data, face_index| {
        let ttf_face = match Face::parse(data, face_index) {
            Ok(f) => f,
            Err(e) => {
                err_msg = Some(format!("Font ayrıştırılamadı: {e}"));
                return;
            }
        };
        let hb_face = match rustybuzz::Face::from_slice(data, face_index) {
            Some(f) => f,
            None => {
                err_msg = Some("Shaping font yüzeyi oluşturulamadı.".to_string());
                return;
            }
        };

        let units_per_em = ttf_face.units_per_em() as f64;
        let cap_h = ttf_face
            .capital_height()
            .unwrap_or((units_per_em * 0.72) as i16)
            .max(1) as f64;
        let scale = req.height_mm.max(1.0) / cap_h;
        let line_step = req.height_mm.max(1.0) * req.line_spacing.max(0.8);

        let lines: Vec<&str> = req.text.lines().collect();
        let mut shaped_lines = Vec::with_capacity(lines.len());
        let mut line_widths = Vec::with_capacity(lines.len());

        for line in &lines {
            let mut buffer = rustybuzz::UnicodeBuffer::new();
            buffer.push_str(line);
            let output = rustybuzz::shape(&hb_face, &[], buffer);
            let infos = output.glyph_infos();
            let positions = output.glyph_positions();

            let mut total_w = 0.0_f64;
            let mut glyphs = Vec::with_capacity(infos.len());
            for (info, pos) in infos.iter().zip(positions.iter()) {
                let x_adv = pos.x_advance as f64 * scale + req.letter_spacing_mm;
                let x_off = pos.x_offset as f64 * scale;
                let y_off = pos.y_offset as f64 * scale;
                glyphs.push((info.glyph_id, total_w + x_off, y_off));
                total_w += x_adv;
            }
            line_widths.push(total_w);
            shaped_lines.push(glyphs);
        }

        let max_w = line_widths.iter().copied().fold(0.0_f64, f64::max);
        let n_lines = lines.len();

        for (li, glyphs) in shaped_lines.into_iter().enumerate() {
            let lw = line_widths[li];
            let align_x = match req.align.as_str() {
                "center" => (max_w - lw) * 0.5,
                "right" => max_w - lw,
                _ => 0.0,
            };
            let base_y = ((n_lines - 1 - li) as f64) * line_step;

            for (gid, gx, gy) in glyphs {
                let mut builder = GlyphFlattener {
                    paths: Vec::new(),
                    cur_pts: Vec::new(),
                    cur_pos: [0.0, 0.0],
                    scale,
                    offset_x: align_x + gx,
                    offset_y: base_y + gy,
                    italic_skew,
                };
                if ttf_face.outline_glyph(GlyphId(gid as u16), &mut builder).is_some() {
                    builder.flush(false);
                    result_paths.extend(builder.paths);
                }
            }
        }
    });

    if let Some(e) = err_msg {
        return Err(e);
    }
    Ok(result_paths)
}

fn sample_curve_with_normal(
    pts: &[[f64; 2]],
    closed: bool,
    dist: f64,
) -> ([f64; 2], [f64; 2]) {
    let n = pts.len();
    let seg_count = if closed { n } else { n - 1 };
    let mut acc = 0.0;
    for i in 0..seg_count {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = dx.hypot(dy);
        if acc + len >= dist || i == seg_count - 1 {
            let t = if len > 1e-6 { (dist - acc) / len } else { 0.0 };
            let px = a[0] + t * dx;
            let py = a[1] + t * dy;
            let inv = if len > 1e-6 { 1.0 / len } else { 1.0 };
            // Sol normal (-dy, dx)
            return ([px, py], [-dy * inv, dx * inv]);
        }
        acc += len;
    }
    (pts[0], [0.0, 1.0])
}

fn apply_text_to_curve(paths: &mut [VectorSubpath], curve: &VectorSubpath) {
    if curve.points.len() < 2 {
        return;
    }
    for p in paths.iter_mut() {
        for pt in &mut p.points {
            let s = pt[0];
            let n_off = pt[1];
            let (base, normal) = sample_curve_with_normal(&curve.points, curve.closed, s);
            pt[0] = base[0] + normal[0] * n_off;
            pt[1] = base[1] + normal[1] * n_off;
        }
    }
}

fn normalize_subpaths(paths: &mut [VectorSubpath]) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in paths.iter() {
        for &[x, y] in &p.points {
            if x.is_finite() && y.is_finite() {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if !min_x.is_finite() {
        return (0.0, 0.0);
    }
    for p in paths.iter_mut() {
        for pt in &mut p.points {
            pt[0] -= min_x;
            pt[1] -= min_y;
        }
    }
    ((max_x - min_x).max(0.0), (max_y - min_y).max(0.0))
}

pub fn text_to_vector_paths(req: &TextToVectorRequest) -> Result<TextVectorResult, String> {
    if req.text.trim().is_empty() {
        return Err("Metin boş olamaz.".to_string());
    }

    let is_single_line = req.font_family == SINGLE_LINE_FONT_NAME;
    let mut paths = if is_single_line {
        layout_single_line(req)
    } else {
        layout_system_font(req)?
    };

    if paths.is_empty() {
        return Err("Girilen metin için vektör yolu üretilemedi.".to_string());
    }

    // Normalizasyon (eğriye uygulamadan önce x=0 sol kenar)
    let _ = normalize_subpaths(&mut paths);

    // Opsiyonel otomatik Weld (el yazısı fontlarda üst üste binen harfleri birleştirir)
    if req.weld && !is_single_line {
        if let Ok(welded) = boolean_vector_ops(&paths, &[], "weld") {
            if !welded.is_empty() {
                paths = welded;
            }
        }
    }

    // Opsiyonel Apply Path to Text
    if let Some(curve) = &req.curve_path {
        apply_text_to_curve(&mut paths, curve);
    }

    let (width_mm, height_mm) = normalize_subpaths(&mut paths);
    Ok(TextVectorResult {
        paths,
        width_mm,
        height_mm,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_line_turkish_text_generates_paths() {
        let req = TextToVectorRequest {
            text: "LightCore\nÇĞİÖŞÜ".into(),
            font_family: SINGLE_LINE_FONT_NAME.into(),
            height_mm: 10.0,
            bold: false,
            italic: false,
            letter_spacing_mm: 0.5,
            line_spacing: 1.3,
            align: "center".into(),
            weld: false,
            curve_path: None,
        };
        let res = text_to_vector_paths(&req).expect("SHX metin");
        assert!(res.paths.len() > 15);
        assert!(res.width_mm > 30.0);
        assert!(res.height_mm > 20.0);
    }

    #[test]
    fn system_font_with_weld_and_curve_path() {
        let fonts = list_system_fonts();
        assert!(fonts.len() >= 2, "Sistem fontları bulunmalı");
        let curve = VectorSubpath {
            points: vec![[0.0, 0.0], [40.0, 15.0], [80.0, 0.0]],
            closed: false,
            ..Default::default()
        };
        let req = TextToVectorRequest {
            text: "ABC".into(),
            font_family: fonts[1].clone(),
            height_mm: 12.0,
            bold: true,
            italic: false,
            letter_spacing_mm: 0.2,
            line_spacing: 1.2,
            align: "left".into(),
            weld: true,
            curve_path: Some(curve),
        };
        let res = text_to_vector_paths(&req).expect("system font");
        assert!(!res.paths.is_empty());
        assert!(res.width_mm > 10.0);
    }
}
