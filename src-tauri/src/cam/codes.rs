use qrcode::{EcLevel, QrCode};

use super::gcode_engine::VectorSubpath;

fn rect_subpath(x0: f64, y0: f64, x1: f64, y1: f64) -> VectorSubpath {
    VectorSubpath {
        points: vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        closed: true,
        custom_start: false,
    }
}

/// ISO/IEC 18004 QR Kod vektör üreticisi (yatay run-merging + kerf daraltma ile optimize).
pub fn generate_qr_code_paths(
    content: &str,
    size_mm: f64,
    ec_level: &str,
    kerf_shrink_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    if content.trim().is_empty() {
        return Err("QR kod içeriği boş olamaz.".to_string());
    }
    let level = match ec_level.to_ascii_uppercase().as_str() {
        "L" => EcLevel::L,
        "Q" => EcLevel::Q,
        "H" => EcLevel::H,
        _ => EcLevel::M,
    };
    let code = QrCode::with_error_correction_level(content.as_bytes(), level)
        .map_err(|e| format!("QR kod üretilemedi: {e}"))?;

    let w = code.width();
    let total_size = size_mm.max(10.0);
    let cell = total_size / w as f64;
    let shrink = kerf_shrink_mm.clamp(0.0, cell * 0.35);

    let mut out = Vec::new();
    for row in 0..w {
        let mut col = 0_usize;
        while col < w {
            let is_dark = code[(col, row)] == qrcode::Color::Dark;
            if !is_dark {
                col += 1;
                continue;
            }
            let start = col;
            while col < w && code[(col, row)] == qrcode::Color::Dark {
                col += 1;
            }
            let end = col;
            // Yatay bitişik siyah modülleri tek dikdörtgende birleştir (run-merging)
            let x0 = start as f64 * cell + shrink;
            let x1 = end as f64 * cell - shrink;
            let y1 = total_size - row as f64 * cell - shrink;
            let y0 = total_size - (row + 1) as f64 * cell + shrink;
            if x1 > x0 + 1e-4 && y1 > y0 + 1e-4 {
                out.push(rect_subpath(x0, y0, x1, y1));
            }
        }
    }

    Ok(out)
}

/// ISO/IEC 15417 Code 128 desen tablosu (0..=106): [bar, space, bar, space, bar, space] genişlikleri.
const CODE128_PATTERNS: [[u8; 6]; 106] = [
    [2,1,2,2,2,2],[2,2,2,1,2,2],[2,2,2,2,2,1],[1,2,1,2,2,3],[1,2,1,3,2,2],[1,3,1,2,2,2],
    [1,2,2,2,1,3],[1,2,2,3,1,2],[1,3,2,2,1,2],[2,2,1,2,1,3],[2,2,1,3,1,2],[2,3,1,2,1,2],
    [1,1,2,2,3,2],[1,2,2,1,3,2],[1,2,2,2,3,1],[1,1,3,2,2,2],[1,2,3,1,2,2],[1,2,3,2,2,1],
    [2,2,3,2,1,1],[2,2,1,1,3,2],[2,2,1,2,3,1],[2,1,3,2,1,2],[2,2,3,1,1,2],[3,1,2,1,3,1],
    [3,1,1,2,2,2],[3,2,1,1,2,2],[3,2,1,2,2,1],[3,1,2,2,1,2],[3,2,2,1,1,2],[3,2,2,2,1,1],
    [2,1,2,1,2,3],[2,1,2,3,2,1],[2,3,2,1,2,1],[1,1,1,3,2,3],[1,3,1,1,2,3],[1,3,1,3,2,1],
    [1,1,2,3,1,3],[1,3,2,1,1,3],[1,3,2,3,1,1],[2,1,1,3,1,3],[2,3,1,1,1,3],[2,3,1,3,1,1],
    [1,1,2,1,3,3],[1,1,2,3,3,1],[1,3,2,1,3,1],[1,1,3,1,2,3],[1,1,3,3,2,1],[1,3,3,1,2,1],
    [3,1,3,1,2,1],[2,1,1,3,3,1],[2,3,1,1,3,1],[2,1,3,1,1,3],[2,1,3,3,1,1],[2,1,3,1,3,1],
    [3,1,1,1,2,3],[3,1,1,3,2,1],[3,3,1,1,2,1],[3,1,2,1,1,3],[3,1,2,3,1,1],[3,3,2,1,1,1],
    [3,1,4,1,1,1],[2,2,1,4,1,1],[4,3,1,1,1,1],[1,1,1,2,2,4],[1,1,1,4,2,2],[1,2,1,1,2,4],
    [1,2,1,4,2,1],[1,4,1,1,2,2],[1,4,1,2,2,1],[1,1,2,2,1,4],[1,1,2,4,1,2],[1,2,2,1,1,4],
    [1,2,2,4,1,1],[1,4,2,1,1,2],[1,4,2,2,1,1],[2,4,1,2,1,1],[2,2,1,1,1,4],[4,1,3,1,1,1],
    [2,4,1,1,1,2],[1,3,4,1,1,1],[1,1,1,2,4,2],[1,2,1,1,4,2],[1,2,1,2,4,1],[1,1,4,2,1,2],
    [1,2,4,1,1,2],[1,2,4,2,1,1],[4,1,1,2,1,2],[4,2,1,1,1,2],[4,2,1,2,1,1],[2,1,2,1,4,1],
    [2,1,4,1,2,1],[4,1,2,1,2,1],[1,1,1,1,4,3],[1,1,1,3,4,1],[1,3,1,1,4,1],[1,1,4,1,1,3],
    [1,1,4,3,1,1],[4,1,1,1,1,3],[4,1,1,3,1,1],[1,1,3,1,4,1],[1,1,4,1,3,1],[3,1,1,1,4,1],
    [4,1,1,1,3,1],[2,1,1,4,1,2],[2,1,1,2,1,4],[2,1,1,2,3,2],
];
const CODE128_STOP: [u8; 7] = [2, 3, 3, 1, 1, 1, 2];

/// Saf Rust ISO/IEC 15417 Code 128B barkod vektör üreticisi.
pub fn generate_code128_paths(
    content: &str,
    width_mm: f64,
    height_mm: f64,
    kerf_shrink_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    if content.is_empty() {
        return Err("Barkod metni boş olamaz.".to_string());
    }
    let mut values: Vec<usize> = Vec::with_capacity(content.len() + 2);
    values.push(104); // Start Code B
    for ch in content.chars() {
        let code = ch as u32;
        if !(32..=126).contains(&code) {
            return Err(format!(
                "Code 128B yalnızca yazdırılabilir ASCII karakterleri (32–126) destekler: '{ch}'"
            ));
        }
        values.push((code - 32) as usize);
    }

    let mut checksum = values[0];
    for (idx, &v) in values.iter().enumerate().skip(1) {
        checksum += idx * v;
    }
    values.push(checksum % 103);

    // Toplam modül genişliği: her karakter 11 modül + stop 13 modül
    let total_modules = values.len() * 11 + 13;
    let w_mm = width_mm.max(15.0);
    let h_mm = height_mm.max(4.0);
    let module_mm = w_mm / total_modules as f64;
    let shrink = kerf_shrink_mm.clamp(0.0, module_mm * 0.35);

    let mut out = Vec::new();
    let mut cur_x = 0.0_f64;

    for val in values {
        let pat = CODE128_PATTERNS[val];
        for (i, &units) in pat.iter().enumerate() {
            let bw = units as f64 * module_mm;
            if i % 2 == 0 {
                let x0 = cur_x + shrink;
                let x1 = cur_x + bw - shrink;
                if x1 > x0 + 1e-4 {
                    out.push(rect_subpath(x0, 0.0, x1, h_mm));
                }
            }
            cur_x += bw;
        }
    }
    for (i, &units) in CODE128_STOP.iter().enumerate() {
        let bw = units as f64 * module_mm;
        if i % 2 == 0 {
            let x0 = cur_x + shrink;
            let x1 = cur_x + bw - shrink;
            if x1 > x0 + 1e-4 {
                out.push(rect_subpath(x0, 0.0, x1, h_mm));
            }
        }
        cur_x += bw;
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_run_merged_qr_code_paths() {
        let paths = generate_qr_code_paths("https://lightcore.studio", 30.0, "M", 0.02).expect("qr");
        assert!(paths.len() > 20, "QR kodu birden fazla birleşik dikdörtgen üretmeli");
        assert!(paths.iter().all(|p| p.closed && p.points.len() == 4));
    }

    #[test]
    fn generates_valid_code128_bars() {
        let paths = generate_code128_paths("LC-2026", 50.0, 12.0, 0.01).expect("code128");
        // (Start + 7 char + checksum) * 3 bar + stop 4 bar = 31 bar
        assert_eq!(paths.len(), 31);
        assert!(paths.iter().all(|p| p.closed && p.points.len() == 4));
    }
}
