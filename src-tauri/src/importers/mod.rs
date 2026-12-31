pub mod dxf_importer;
pub mod lbrn_importer;
pub mod pdf_importer;
pub mod plt_importer;
pub mod svg_importer;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedVectorPath {
    pub id: String,
    pub points: Vec<[f64; 2]>,
    pub closed: bool,
    pub color_hex: Option<String>,
    pub layer_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedLayerMeta {
    pub name: String,
    pub color_hex: String,
    pub mode: String,
    pub speed_mm_min: f64,
    pub power_percent: f64,
    pub min_power_percent: f64,
    pub passes: u32,
    pub line_interval_mm: f64,
    pub kerf_offset_mm: f64,
    pub air_assist: bool,
    pub output: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedBitmapMeta {
    pub id: String,
    pub file_path: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub layer_name: String,
    pub color_hex: Option<String>,
    pub dpi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub paths: Vec<ImportedVectorPath>,
    pub width_mm: f64,
    pub height_mm: f64,
    pub skipped_entities: usize,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub imported_layers: Vec<ImportedLayerMeta>,
    #[serde(default)]
    pub imported_images: Vec<ImportedBitmapMeta>,
}

/// Tüm yolları sol-alt köşesi (0, 0) olacak şekilde öteler ve (width_mm, height_mm) döndürür.
pub fn normalize_paths_to_origin(paths: &mut [ImportedVectorPath]) -> (f64, f64) {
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

    if !min_x.is_finite() || !min_y.is_finite() {
        return (0.0, 0.0);
    }

    for path in paths.iter_mut() {
        for pt in &mut path.points {
            pt[0] -= min_x;
            pt[1] -= min_y;
        }
    }

    ((max_x - min_x).max(0.0), (max_y - min_y).max(0.0))
}
