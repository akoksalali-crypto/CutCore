use std::fs;
use std::io::Read;

use flate2::read::ZlibDecoder;
use lyon_geom::{point, CubicBezierSegment};

use super::{normalize_paths_to_origin, ImportResult, ImportedVectorPath};

const PT_TO_MM: f64 = 25.4 / 72.0;
const FLATTEN_TOLERANCE_MM: f64 = 0.1;

#[derive(Clone, Copy)]
struct Ctm {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
}

impl Ctm {
    fn identity() -> Self {
        Self { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 }
    }

    fn concat(self, m: Self) -> Self {
        Self {
            a: m.a * self.a + m.b * self.c,
            b: m.a * self.b + m.b * self.d,
            c: m.c * self.a + m.d * self.c,
            d: m.c * self.b + m.d * self.d,
            e: m.e * self.a + m.f * self.c + self.e,
            f: m.e * self.b + m.f * self.d + self.f,
        }
    }

    fn apply(self, x: f64, y: f64) -> [f64; 2] {
        [
            (self.a * x + self.c * y + self.e) * PT_TO_MM,
            (self.b * x + self.d * y + self.f) * PT_TO_MM,
        ]
    }
}

#[derive(Clone)]
struct GState {
    ctm: Ctm,
    stroke_hex: String,
    fill_hex: String,
}

fn rgb_to_hex(r: f64, g: f64, b: f64) -> String {
    let to_u8 = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02X}{:02X}{:02X}", to_u8(r), to_u8(g), to_u8(b))
}

fn cmyk_to_hex(c: f64, m: f64, y: f64, k: f64) -> String {
    rgb_to_hex((1.0 - c) * (1.0 - k), (1.0 - m) * (1.0 - k), (1.0 - y) * (1.0 - k))
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|pos| from + pos)
}

fn extract_streams(data: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut pos = 0_usize;
    while let Some(s_idx) = find_bytes(data, b"stream", pos) {
        let dict_start = s_idx.saturating_sub(256);
        let dict_slice = &data[dict_start..s_idx];
        let dict_str = String::from_utf8_lossy(dict_slice);
        let is_flate = dict_str.contains("/FlateDecode");

        let mut content_start = s_idx + 6;
        if data.get(content_start) == Some(&b'\r') {
            content_start += 1;
        }
        if data.get(content_start) == Some(&b'\n') {
            content_start += 1;
        }

        let Some(end_idx) = find_bytes(data, b"endstream", content_start) else {
            break;
        };
        let mut raw = &data[content_start..end_idx];
        while matches!(raw.last(), Some(b'\n' | b'\r')) {
            raw = &raw[..raw.len() - 1];
        }

        let decoded = if is_flate {
            let mut buf = Vec::new();
            let mut dec = ZlibDecoder::new(raw);
            if dec.read_to_end(&mut buf).is_ok() {
                buf
            } else {
                pos = end_idx + 9;
                continue;
            }
        } else {
            raw.to_vec()
        };

        if let Ok(txt) = String::from_utf8(decoded) {
            out.push(txt);
        }
        pos = end_idx + 9;
    }
    out
}

fn tokenize_content(s: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if b == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if b == b'(' {
            let mut depth = 1_usize;
            i += 1;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'(' {
                    depth += 1;
                } else if bytes[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if b == b'[' || b == b']' || b == b'<' || b == b'>' || b == b'/' {
            let start = i;
            i += 1;
            if b == b'/' {
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'/' | b'[' | b']' | b'(' | b')' | b'<' | b'>') {
                    i += 1;
                }
            }
            tokens.push(s[start..i].to_string());
            continue;
        }
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'/' | b'[' | b']' | b'(' | b')' | b'<' | b'>' | b'%') {
            i += 1;
        }
        if i > start {
            tokens.push(s[start..i].to_string());
        } else {
            i += 1;
        }
    }
    tokens
}

fn parse_pdf_stream_paths(
    stream_text: &str,
    next_id: &mut usize,
    out: &mut Vec<ImportedVectorPath>,
) {
    let tokens = tokenize_content(stream_text);
    let mut nums: Vec<f64> = Vec::new();
    let mut stack: Vec<GState> = Vec::new();
    let mut gs = GState {
        ctm: Ctm::identity(),
        stroke_hex: "#111827".to_string(),
        fill_hex: "#111827".to_string(),
    };

    let mut subpaths: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
    let mut cur_pts: Vec<[f64; 2]> = Vec::new();
    let mut cur_closed = false;
    let mut cur_xy = [0.0_f64, 0.0_f64];

    let flush_sub = |pts: &mut Vec<[f64; 2]>, closed: &mut bool, subs: &mut Vec<(Vec<[f64; 2]>, bool)>| {
        if pts.len() >= 2 {
            subs.push((std::mem::take(pts), *closed));
        } else {
            pts.clear();
        }
        *closed = false;
    };

    let emit = |subs: &mut Vec<(Vec<[f64; 2]>, bool)>,
                hex: &str,
                next_id: &mut usize,
                out: &mut Vec<ImportedVectorPath>| {
        for (pts, closed) in subs.drain(..) {
            if pts.len() < 2 {
                continue;
            }
            *next_id += 1;
            out.push(ImportedVectorPath {
                id: format!("pdf-{next_id}"),
                points: pts,
                closed,
                color_hex: Some(hex.to_string()),
                layer_name: "PDF".to_string(),
            });
        }
    };

    for tok in tokens {
        if let Ok(n) = tok.parse::<f64>() {
            nums.push(n);
            continue;
        }
        match tok.as_str() {
            "q" => {
                stack.push(gs.clone());
                nums.clear();
            }
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
                nums.clear();
            }
            "cm" => {
                if nums.len() >= 6 {
                    let s = nums.len() - 6;
                    gs.ctm = gs.ctm.concat(Ctm {
                        a: nums[s],
                        b: nums[s + 1],
                        c: nums[s + 2],
                        d: nums[s + 3],
                        e: nums[s + 4],
                        f: nums[s + 5],
                    });
                }
                nums.clear();
            }
            "RG" => {
                if nums.len() >= 3 {
                    let s = nums.len() - 3;
                    gs.stroke_hex = rgb_to_hex(nums[s], nums[s + 1], nums[s + 2]);
                }
                nums.clear();
            }
            "rg" => {
                if nums.len() >= 3 {
                    let s = nums.len() - 3;
                    gs.fill_hex = rgb_to_hex(nums[s], nums[s + 1], nums[s + 2]);
                }
                nums.clear();
            }
            "G" => {
                if let Some(&g) = nums.last() {
                    gs.stroke_hex = rgb_to_hex(g, g, g);
                }
                nums.clear();
            }
            "g" => {
                if let Some(&g) = nums.last() {
                    gs.fill_hex = rgb_to_hex(g, g, g);
                }
                nums.clear();
            }
            "K" => {
                if nums.len() >= 4 {
                    let s = nums.len() - 4;
                    gs.stroke_hex = cmyk_to_hex(nums[s], nums[s + 1], nums[s + 2], nums[s + 3]);
                }
                nums.clear();
            }
            "k" => {
                if nums.len() >= 4 {
                    let s = nums.len() - 4;
                    gs.fill_hex = cmyk_to_hex(nums[s], nums[s + 1], nums[s + 2], nums[s + 3]);
                }
                nums.clear();
            }
            "m" => {
                if nums.len() >= 2 {
                    flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                    let x = nums[nums.len() - 2];
                    let y = nums[nums.len() - 1];
                    cur_xy = [x, y];
                    cur_pts.push(gs.ctm.apply(x, y));
                }
                nums.clear();
            }
            "l" => {
                if nums.len() >= 2 {
                    let x = nums[nums.len() - 2];
                    let y = nums[nums.len() - 1];
                    cur_xy = [x, y];
                    cur_pts.push(gs.ctm.apply(x, y));
                }
                nums.clear();
            }
            "c" => {
                if nums.len() >= 6 {
                    let s = nums.len() - 6;
                    let p0 = gs.ctm.apply(cur_xy[0], cur_xy[1]);
                    let p1 = gs.ctm.apply(nums[s], nums[s + 1]);
                    let p2 = gs.ctm.apply(nums[s + 2], nums[s + 3]);
                    let p3 = gs.ctm.apply(nums[s + 4], nums[s + 5]);
                    let seg = CubicBezierSegment {
                        from: point(p0[0], p0[1]),
                        ctrl1: point(p1[0], p1[1]),
                        ctrl2: point(p2[0], p2[1]),
                        to: point(p3[0], p3[1]),
                    };
                    for p in seg.flattened(FLATTEN_TOLERANCE_MM) {
                        cur_pts.push([p.x, p.y]);
                    }
                    cur_xy = [nums[s + 4], nums[s + 5]];
                }
                nums.clear();
            }
            "v" => {
                if nums.len() >= 4 {
                    let s = nums.len() - 4;
                    let p0 = gs.ctm.apply(cur_xy[0], cur_xy[1]);
                    let p2 = gs.ctm.apply(nums[s], nums[s + 1]);
                    let p3 = gs.ctm.apply(nums[s + 2], nums[s + 3]);
                    let seg = CubicBezierSegment {
                        from: point(p0[0], p0[1]),
                        ctrl1: point(p0[0], p0[1]),
                        ctrl2: point(p2[0], p2[1]),
                        to: point(p3[0], p3[1]),
                    };
                    for p in seg.flattened(FLATTEN_TOLERANCE_MM) {
                        cur_pts.push([p.x, p.y]);
                    }
                    cur_xy = [nums[s + 2], nums[s + 3]];
                }
                nums.clear();
            }
            "y" => {
                if nums.len() >= 4 {
                    let s = nums.len() - 4;
                    let p0 = gs.ctm.apply(cur_xy[0], cur_xy[1]);
                    let p1 = gs.ctm.apply(nums[s], nums[s + 1]);
                    let p3 = gs.ctm.apply(nums[s + 2], nums[s + 3]);
                    let seg = CubicBezierSegment {
                        from: point(p0[0], p0[1]),
                        ctrl1: point(p1[0], p1[1]),
                        ctrl2: point(p3[0], p3[1]),
                        to: point(p3[0], p3[1]),
                    };
                    for p in seg.flattened(FLATTEN_TOLERANCE_MM) {
                        cur_pts.push([p.x, p.y]);
                    }
                    cur_xy = [nums[s + 2], nums[s + 3]];
                }
                nums.clear();
            }
            "re" => {
                if nums.len() >= 4 {
                    flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                    let s = nums.len() - 4;
                    let (x, y, w, h) = (nums[s], nums[s + 1], nums[s + 2], nums[s + 3]);
                    subpaths.push((
                        vec![
                            gs.ctm.apply(x, y),
                            gs.ctm.apply(x + w, y),
                            gs.ctm.apply(x + w, y + h),
                            gs.ctm.apply(x, y + h),
                        ],
                        true,
                    ));
                }
                nums.clear();
            }
            "h" => {
                cur_closed = true;
                flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                nums.clear();
            }
            "S" | "s" => {
                if tok == "s" {
                    cur_closed = true;
                }
                flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                emit(&mut subpaths, &gs.stroke_hex, next_id, out);
                nums.clear();
            }
            "f" | "F" | "f*" => {
                flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                emit(&mut subpaths, &gs.fill_hex, next_id, out);
                nums.clear();
            }
            "B" | "B*" | "b" | "b*" => {
                if tok == "b" || tok == "b*" {
                    cur_closed = true;
                }
                flush_sub(&mut cur_pts, &mut cur_closed, &mut subpaths);
                emit(&mut subpaths, &gs.stroke_hex, next_id, out);
                nums.clear();
            }
            "n" => {
                cur_pts.clear();
                cur_closed = false;
                subpaths.clear();
                nums.clear();
            }
            _ => {
                nums.clear();
            }
        }
    }
}

pub fn import_pdf_bytes(data: &[u8]) -> Result<ImportResult, String> {
    let streams = extract_streams(data);
    let mut paths = Vec::new();
    let mut next_id = 0_usize;

    for st in &streams {
        parse_pdf_stream_paths(st, &mut next_id, &mut paths);
    }

    let mut warnings = Vec::new();
    if paths.is_empty() {
        warnings.push(
            "PDF/AI dosyasında vektör yolu bulunamadı (yalnızca taranmış görsel veya desteklenmeyen sıkıştırma olabilir).".to_string(),
        );
    }

    let (width_mm, height_mm) = normalize_paths_to_origin(&mut paths);
    Ok(ImportResult {
        paths,
        width_mm,
        height_mm,
        skipped_entities: 0,
        warnings,
        imported_layers: Vec::new(),
        imported_images: Vec::new(),
    })
}

pub fn import_pdf_file(path: &str) -> Result<ImportResult, String> {
    let data = fs::read(path).map_err(|e| format!("PDF/AI dosyası okunamadı ({path}): {e}"))?;
    import_pdf_bytes(&data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    #[test]
    fn imports_flate_compressed_pdf_rect_and_bezier() {
        let content = "1 0 0 RG 10 20 72 36 re S 0 0 1 RG 0 0 m 20 40 50 40 72 0 c S";
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(content.as_bytes()).expect("zlib write");
        let compressed = enc.finish().expect("zlib finish");

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n");
        pdf.extend_from_slice(&compressed);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");

        let res = import_pdf_bytes(&pdf).expect("pdf parse");
        assert_eq!(res.paths.len(), 2);
        assert!(res.paths[0].closed);
        assert_eq!(res.paths[0].color_hex.as_deref(), Some("#FF0000"));
        assert_eq!(res.paths[1].color_hex.as_deref(), Some("#0000FF"));
        assert!(res.paths[1].points.len() > 4, "bezier düzleştirilmiş olmalı");
        assert!(res.width_mm > 24.0 && res.width_mm < 32.0, "width_mm={}", res.width_mm);
    }
}
