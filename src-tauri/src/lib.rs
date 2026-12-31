mod cam;
mod image_proc;
mod importers;
mod tray;

use std::collections::HashMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{Manager, State};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use cam::codes::{
    generate_code128_paths as cam_code128, generate_qr_code_paths as cam_qr_code,
};
use cam::drag_knife::{
    generate_vinyl_registration_marks as cam_vinyl_reg_marks,
    generate_vinyl_test_cut as cam_vinyl_test_cut,
    generate_weeding_box_and_lines_smart as cam_weeding_paths_smart,
};
use cam::gcode_engine::{
    generate_gcode_with_cache, CanvasShape, ImageCropRect, LayerConfig, MachineConfig,
    VectorSubpath,
};
use cam::nesting::{
    nest_parts_2d_with_options as cam_nest_parts_2d_with_options, NestPartInput, NestResult,
};
use cam::plotter_catalog::{
    builtin_plotter_catalog as cam_plotter_catalog,
    builtin_vinyl_media_presets as cam_vinyl_presets, PlotterProfile, VinylMediaPreset,
};
use cam::post_processor::send_hpgl_payload as pp_send_hpgl;
use cam::print_sheet::{
    generate_print_cut_sheet as cam_print_cut_sheet,
    generate_printer_calibration_sheet as cam_printer_cal_sheet,
    render_print_sheet_pdf as cam_render_print_pdf,
    render_print_sheet_png as cam_render_print_png,
    render_printer_calibration_pdf as cam_render_cal_pdf, PrintSheetOutput, PrintSheetRequest,
};
use cam::silhouette_gpgl::{
    build_safe_calibration_test_job as cam_sil_cal_test,
    build_silhouette_job as cam_sil_build, SilhouetteBuildResult, SilhouetteJobRequest,
};
use cam::silhouette_transport::{
    discover_silhouette_cutters as cam_sil_discover,
    query_silhouette_endpoint as cam_sil_query,
    send_silhouette_to_endpoint as cam_sil_send,
    send_silhouette_to_endpoint_with_progress as cam_sil_send_progress, DiscoveredCutter,
    SilhouetteDeviceStatus,
};
use cam::text_engine::{
    list_system_fonts as te_list_fonts, text_to_vector_paths as te_text_to_paths,
    TextToVectorRequest, TextVectorResult,
};
use cam::tiling::{
    plan_vinyl_tiling as cam_plan_tiling, tile_sheet_to_svg as cam_tile_svg, TilePlanRequest,
    TilePlanResult,
};
use cam::vector_ops::{
    add_corner_overcuts as vec_add_overcuts, auto_join_paths as vec_auto_join,
    boolean_assistant_preview as vec_bool_assistant, boolean_vector_ops as vec_bool_ops,
    break_at_intersections as vec_break_intersections, clean_vector_paths as vec_clean_paths,
    compute_geometry_metrics as vec_metrics, cut_shapes_with_cutter as vec_cut_shapes,
    join_paths_smart as vec_join_smart, offset_vector_paths as vec_offset,
    remove_duplicate_paths as vec_remove_duplicates, sample_points_on_paths as vec_sample_points,
    simplify_vector_paths as vec_simplify_paths, trim_or_extend_segment as vec_trim_extend,
    BooleanAssistantResult, CleanPathsResult, CutShapesResult, GeometryMetrics, SampledPathPoint,
};
use cam::vinyl_generators::{
    generate_rhinestone_template as cam_rhinestone, generate_sketch_fill as cam_sketch_fill,
    RhinestoneRequest, RhinestoneResult, SketchFillRequest, SketchFillResult,
};
use image_proc::sticker::{
    extract_sticker_contours as img_sticker_contours, StickerContourRequest, StickerContourResult,
};
use image_proc::trace::{
    trace_image_to_vectors as img_trace, TraceImageRequest, TraceImageResult,
};
use image_proc::{
    apply_mask_to_cached_image as img_apply_mask,
    compute_auto_trim_crop as img_auto_trim_crop,
    erase_image_color_to_file as img_erase_color_to_file,
    mask_image_rgba_to_file as img_mask_rgba_to_file,
    process_image_for_laser as proc_image_for_laser,
    save_edited_image_png_to_file as img_save_edited_png,
    EditedImageResult, EraseColorOp, EraseColorResult, ImageCache, MaskedImageResult,
    ProcessedImageResult,
};
use importers::dxf_importer::import_dxf_file;
use importers::lbrn_importer::import_lbrn_file;
use importers::pdf_importer::import_pdf_file;
use importers::plt_importer::import_plt_file;
use importers::svg_importer::import_svg_file;
use importers::ImportResult;

pub struct AppState {
    pub tray: tray::TrayManager,
    pub image_cache: Arc<ImageCache>,
    pub silhouette_cancel: Arc<AtomicBool>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DeduplicateResult {
    paths: Vec<VectorSubpath>,
    removed_count: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HpglSendResult {
    command_count: usize,
    bytes_sent: usize,
    dry_run: bool,
    target: String,
    preview_head: Vec<String>,
    preview_tail: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectImageAsset {
    id: String,
    file_path: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadedLcoreProject {
    manifest_json: String,
    extracted_assets: HashMap<String, String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RawImagePreviewResult {
    preview_data_url: String,
    natural_width: u32,
    natural_height: u32,
}

// ---------------------------------------------------------------------------
// Dosya İçe Aktarma & Proje (.ccore / .lcore)
// ---------------------------------------------------------------------------

#[tauri::command]
async fn import_vector_file(path: String) -> Result<ImportResult, String> {
    tokio::task::spawn_blocking(move || {
        let lower = path.to_ascii_lowercase();
        if lower.ends_with(".dxf") {
            import_dxf_file(&path)
        } else if lower.ends_with(".lbrn") || lower.ends_with(".lbrn2") {
            import_lbrn_file(&path)
        } else if lower.ends_with(".pdf") || lower.ends_with(".ai") {
            import_pdf_file(&path)
        } else if lower.ends_with(".plt") || lower.ends_with(".hpgl") {
            import_plt_file(&path)
        } else if lower.ends_with(".svg") {
            import_svg_file(&path)
        } else {
            Err(format!("Desteklenmeyen vektör/proje formatı: {path}"))
        }
    })
    .await
    .map_err(|e| format!("Dosya içe aktarma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn save_text_file(path: String, content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        std::fs::write(&path, content).map_err(|e| format!("Dosya kaydedilemedi ({path}): {e}"))
    })
    .await
    .map_err(|e| format!("Dosya kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn save_base64_png_file(path: String, png_data_url: String) -> Result<(), String> {
    use base64::Engine as _;
    tokio::task::spawn_blocking(move || {
        let trimmed = png_data_url.trim();
        let b64 = match trimmed.split_once(";base64,") {
            Some((_, rest)) => rest,
            None => trimmed,
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("PNG base64 çözümlenemedi: {e}"))?;
        std::fs::write(&path, bytes).map_err(|e| format!("PNG kaydedilemedi ({path}): {e}"))
    })
    .await
    .map_err(|e| format!("PNG yazma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn read_text_file(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        std::fs::read_to_string(&path).map_err(|e| format!("Dosya okunamadı ({path}): {e}"))
    })
    .await
    .map_err(|e| format!("Dosya okuma görevi başarısız: {e}"))?
}

fn save_project_sync(
    path: &str,
    manifest_json: &str,
    image_assets: &[ProjectImageAsset],
) -> Result<usize, String> {
    let file = std::fs::File::create(path)
        .map_err(|e| format!("Proje dosyası oluşturulamadı ({path}): {e}"))?;
    let mut writer = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    writer
        .start_file("manifest.json", opts)
        .map_err(|e| format!("ZIP manifest başlatılamadı: {e}"))?;
    writer
        .write_all(manifest_json.as_bytes())
        .map_err(|e| format!("ZIP manifest yazılamadı: {e}"))?;

    let mut embedded = 0_usize;
    for asset in image_assets {
        let src = Path::new(&asset.file_path);
        if !src.exists() {
            continue;
        }
        let Ok(bytes) = std::fs::read(src) else {
            continue;
        };
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .filter(|s| s == "png" || s == "jpg" || s == "jpeg" || s == "webp" || s == "bmp")
            .unwrap_or_else(|| "png".to_string());
        let safe_id: String = asset
            .id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if safe_id.is_empty() {
            continue;
        }
        let entry = format!("assets/{safe_id}.{ext}");
        writer
            .start_file(entry, opts)
            .map_err(|e| format!("ZIP varlık başlatılamadı: {e}"))?;
        writer
            .write_all(&bytes)
            .map_err(|e| format!("ZIP varlık yazılamadı: {e}"))?;
        embedded += 1;
    }

    writer
        .finish()
        .map_err(|e| format!("ZIP dosyası sonlandırılamadı: {e}"))?;
    Ok(embedded)
}

fn load_project_sync(path: &str) -> Result<LoadedLcoreProject, String> {
    let raw = std::fs::read(path).map_err(|e| format!("Proje dosyası okunamadı ({path}): {e}"))?;
    if !raw.starts_with(b"PK\x03\x04") {
        let text = String::from_utf8(raw)
            .map_err(|e| format!("JSON proje dosyası UTF-8 olarak çözülemedi: {e}"))?;
        return Ok(LoadedLcoreProject {
            manifest_json: text,
            extracted_assets: HashMap::new(),
        });
    }

    let mut archive = ZipArchive::new(Cursor::new(raw))
        .map_err(|e| format!("ZIP proje arşivi açılamadı: {e}"))?;

    let mut manifest_json = String::new();
    {
        let mut mf = archive
            .by_name("manifest.json")
            .map_err(|_| "ZIP arşivinde manifest.json bulunamadı.".to_string())?;
        mf.read_to_string(&mut manifest_json)
            .map_err(|e| format!("manifest.json okunamadı: {e}"))?;
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_dir = std::env::temp_dir()
        .join("cutcore_project_assets")
        .join(format!("proj_{stamp}"));

    let mut extracted_assets = HashMap::new();
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("ZIP girişi okunamadı: {e}"))?;
        let name = entry.name().to_string();
        if !name.starts_with("assets/") || entry.is_dir() {
            continue;
        }
        let Some(fname) = Path::new(&name).file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = Path::new(fname).file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        std::fs::create_dir_all(&out_dir)
            .map_err(|e| format!("Proje varlık dizini oluşturulamadı: {e}"))?;
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|e| format!("ZIP varlık okunamadı ({name}): {e}"))?;
        let dest = out_dir.join(fname);
        std::fs::write(&dest, &bytes)
            .map_err(|e| format!("Proje varlığı diske yazılamadı: {e}"))?;
        extracted_assets.insert(stem.to_string(), dest.to_string_lossy().to_string());
    }

    Ok(LoadedLcoreProject {
        manifest_json,
        extracted_assets,
    })
}

#[tauri::command]
async fn save_lcore_project(
    path: String,
    manifest_json: String,
    image_assets: Vec<ProjectImageAsset>,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || save_project_sync(&path, &manifest_json, &image_assets))
        .await
        .map_err(|e| format!("Proje paketleme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn load_lcore_project(path: String) -> Result<LoadedLcoreProject, String> {
    tokio::task::spawn_blocking(move || load_project_sync(&path))
        .await
        .map_err(|e| format!("Proje açma görevi başarısız: {e}"))?
}

// ---------------------------------------------------------------------------
// Görsel İşleme, Kırpma, Arka Plan Silici, Trace & Sticker Konturu
// ---------------------------------------------------------------------------

#[tauri::command]
async fn read_image_metadata_and_preview(
    path: String,
    max_dim: Option<u32>,
) -> Result<RawImagePreviewResult, String> {
    tokio::task::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
        use image::imageops::FilterType;
        use image::ImageFormat;

        let mut img = image::open(&path)
            .map_err(|e| format!("Görsel açılamadı ({path}): {e}"))?;
        let natural_width = img.width();
        let natural_height = img.height();
        let limit = max_dim.unwrap_or(1600).clamp(128, 2048);
        if img.width() > limit || img.height() > limit {
            img = img.resize(limit, limit, FilterType::Triangle);
        }
        let mut buf = Vec::new();
        img.write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .map_err(|e| format!("Görsel PNG kodlanamadı: {e}"))?;
        Ok(RawImagePreviewResult {
            preview_data_url: format!("data:image/png;base64,{}", BASE64_STD.encode(&buf)),
            natural_width,
            natural_height,
        })
    })
    .await
    .map_err(|e| format!("Görsel önizleme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn read_image_data_url(path: String, max_dim: Option<u32>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
        use image::imageops::FilterType;
        use image::ImageFormat;

        let mut img = image::open(&path)
            .map_err(|e| format!("Görsel açılamadı ({path}): {e}"))?;
        let limit = max_dim.unwrap_or(1000).clamp(128, 2048);
        if img.width() > limit || img.height() > limit {
            img = img.resize(limit, limit, FilterType::Triangle);
        }
        let mut buf = Vec::new();
        img.write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .map_err(|e| format!("Görsel kodlanamadı: {e}"))?;
        Ok(format!("data:image/png;base64,{}", BASE64_STD.encode(&buf)))
    })
    .await
    .map_err(|e| format!("Görsel okuma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn compute_image_auto_trim_crop(
    path: String,
    bg_threshold: Option<u8>,
    padding_px: Option<u32>,
) -> Result<Option<ImageCropRect>, String> {
    tokio::task::spawn_blocking(move || {
        img_auto_trim_crop(&path, bg_threshold.unwrap_or(235), padding_px.unwrap_or(4))
    })
    .await
    .map_err(|e| format!("Otomatik kırpma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn erase_image_color_save(
    app: tauri::AppHandle,
    source_path: String,
    shape_id: String,
    ops: Vec<EraseColorOp>,
) -> Result<EraseColorResult, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("cutcore_erased");
    let safe_id: String = shape_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_path = cache_dir.join(format!("{safe_id}_{ts}.png"));
    tokio::task::spawn_blocking(move || img_erase_color_to_file(&source_path, &out_path, &ops))
        .await
        .map_err(|e| format!("Renk silme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn save_edited_image_png(
    app: tauri::AppHandle,
    shape_id: String,
    png_data_url: String,
) -> Result<EditedImageResult, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("cutcore_erased");
    let safe_id: String = shape_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_path = cache_dir.join(format!("{safe_id}_{ts}.png"));
    tokio::task::spawn_blocking(move || img_save_edited_png(&png_data_url, &out_path))
        .await
        .map_err(|e| format!("Görsel kaydetme görevi başarısız: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn mask_image_rgba(
    app: tauri::AppHandle,
    id: String,
    source_path: Option<String>,
    fallback_data_url: Option<String>,
    img_x: f64,
    img_y: f64,
    img_w: f64,
    img_h: f64,
    img_rotation: f64,
    crop: Option<ImageCropRect>,
    mask_paths: Vec<VectorSubpath>,
    trim_to_mask: Option<bool>,
) -> Result<MaskedImageResult, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("cutcore_masked");
    let safe_id: String = id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_path = cache_dir.join(format!("{safe_id}_{ts}.png"));
    let trim = trim_to_mask.unwrap_or(true);
    tokio::task::spawn_blocking(move || {
        img_mask_rgba_to_file(
            source_path.as_deref(),
            fallback_data_url.as_deref(),
            &out_path,
            img_x,
            img_y,
            img_w,
            img_h,
            img_rotation,
            crop,
            &mask_paths,
            trim,
        )
    })
    .await
    .map_err(|e| format!("Görsel maskeleme görevi başarısız: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn process_image_for_laser(
    state: State<'_, AppState>,
    id: String,
    path: String,
    target_width_mm: f64,
    dpi: f64,
    mode: String,
    brightness: i32,
    contrast: f32,
    invert: bool,
    gamma: Option<f32>,
    enhance_amount: Option<f32>,
    crop: Option<ImageCropRect>,
) -> Result<ProcessedImageResult, String> {
    let cache = Arc::clone(&state.image_cache);
    tokio::task::spawn_blocking(move || {
        proc_image_for_laser(
            &cache,
            id,
            path,
            target_width_mm,
            dpi,
            mode,
            brightness,
            contrast,
            invert,
            gamma.unwrap_or(1.0),
            enhance_amount.unwrap_or(0.0),
            crop,
        )
    })
    .await
    .map_err(|e| format!("Görsel işleme görevi başarısız: {e}"))?
}

#[tauri::command]
fn evict_cached_image(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.image_cache.remove(&id);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn apply_mask_to_image(
    state: State<'_, AppState>,
    id: String,
    img_x: f64,
    img_y: f64,
    img_w: f64,
    img_h: f64,
    img_rotation: f64,
    mask_paths: Vec<VectorSubpath>,
) -> Result<ProcessedImageResult, String> {
    let cache = Arc::clone(&state.image_cache);
    tokio::task::spawn_blocking(move || {
        img_apply_mask(&cache, id, img_x, img_y, img_w, img_h, img_rotation, &mask_paths)
    })
    .await
    .map_err(|e| format!("Görsel maskeleme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn trace_image_to_vectors(request: TraceImageRequest) -> Result<TraceImageResult, String> {
    tokio::task::spawn_blocking(move || img_trace(&request))
        .await
        .map_err(|e| format!("Görsel vektörleştirme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn extract_sticker_contours(
    req: StickerContourRequest,
) -> Result<StickerContourResult, String> {
    tokio::task::spawn_blocking(move || img_sticker_contours(&req))
        .await
        .map_err(|e| format!("Sticker kontur görevi başarısız: {e}"))?
}

// ---------------------------------------------------------------------------
// 2D CAD / Corel / Vektör Araçları & Metin
// ---------------------------------------------------------------------------

#[tauri::command]
async fn list_system_fonts() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(|| Ok(te_list_fonts()))
        .await
        .map_err(|e| format!("Font listeleme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn text_to_vector_paths(request: TextToVectorRequest) -> Result<TextVectorResult, String> {
    tokio::task::spawn_blocking(move || te_text_to_paths(&request))
        .await
        .map_err(|e| format!("Metin vektör görevi başarısız: {e}"))?
}

#[tauri::command]
async fn simplify_vector_paths(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || vec_simplify_paths(&paths, tolerance_mm))
        .await
        .map_err(|e| format!("Yol sadeleştirme hatası: {e}"))
}

#[tauri::command]
async fn remove_duplicate_paths(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<DeduplicateResult, String> {
    tokio::task::spawn_blocking(move || {
        let (paths, removed_count) = vec_remove_duplicates(&paths, tolerance_mm);
        DeduplicateResult {
            paths,
            removed_count,
        }
    })
    .await
    .map_err(|e| format!("Çift yol temizleme hatası: {e}"))
}

#[tauri::command]
async fn clean_vector_paths(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<CleanPathsResult, String> {
    tokio::task::spawn_blocking(move || Ok(vec_clean_paths(&paths, tolerance_mm)))
        .await
        .map_err(|e| format!("Yol temizleme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn sample_points_on_paths(
    paths: Vec<VectorSubpath>,
    mode: String,
    value: f64,
    include_endpoints: bool,
) -> Result<Vec<SampledPathPoint>, String> {
    tokio::task::spawn_blocking(move || Ok(vec_sample_points(&paths, &mode, value, include_endpoints)))
        .await
        .map_err(|e| format!("Eğri noktalama görevi başarısız: {e}"))?
}

#[tauri::command]
async fn compute_geometry_metrics(paths: Vec<VectorSubpath>) -> Result<GeometryMetrics, String> {
    tokio::task::spawn_blocking(move || Ok(vec_metrics(&paths)))
        .await
        .map_err(|e| format!("Geometri ölçüm görevi başarısız: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn nest_parts_2d(
    parts: Vec<NestPartInput>,
    sheet_w: f64,
    sheet_h: f64,
    margin_mm: f64,
    spacing_mm: f64,
    rotation_step_deg: f64,
    seed: Option<u64>,
    time_budget_ms: Option<u64>,
) -> Result<NestResult, String> {
    tokio::task::spawn_blocking(move || {
        Ok(cam_nest_parts_2d_with_options(
            &parts,
            sheet_w,
            sheet_h,
            margin_mm,
            spacing_mm,
            rotation_step_deg,
            seed.unwrap_or(0),
            time_budget_ms.unwrap_or(0),
        ))
    })
    .await
    .map_err(|e| format!("2D Nesting görevi başarısız: {e}"))?
}

#[tauri::command]
async fn add_corner_overcuts(
    paths: Vec<VectorSubpath>,
    tool_diameter_mm: f64,
    style: String,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || Ok(vec_add_overcuts(&paths, tool_diameter_mm, &style)))
        .await
        .map_err(|e| format!("Köşe boşaltma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn boolean_vector_ops(
    subject: Vec<VectorSubpath>,
    clip: Vec<VectorSubpath>,
    op: String,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || vec_bool_ops(&subject, &clip, &op))
        .await
        .map_err(|e| format!("Boolean görevi başarısız: {e}"))?
}

#[tauri::command]
async fn boolean_assistant_preview(
    subject: Vec<VectorSubpath>,
    clip: Vec<VectorSubpath>,
) -> Result<BooleanAssistantResult, String> {
    tokio::task::spawn_blocking(move || vec_bool_assistant(&subject, &clip))
        .await
        .map_err(|e| format!("Boolean Assistant görevi başarısız: {e}"))?
}

#[tauri::command]
async fn offset_vector_paths(
    paths: Vec<VectorSubpath>,
    distance_mm: f64,
    join: String,
    outer_only: bool,
    both_sides: bool,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || vec_offset(&paths, distance_mm, &join, outer_only, both_sides))
        .await
        .map_err(|e| format!("Offset görevi başarısız: {e}"))?
}

#[tauri::command]
async fn auto_join_paths(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || Ok(vec_auto_join(&paths, tolerance_mm)))
        .await
        .map_err(|e| format!("Auto-Join görevi başarısız: {e}"))?
}

#[tauri::command]
async fn trim_or_extend_segment(
    all_paths: Vec<VectorSubpath>,
    target_path_idx: usize,
    target_seg_idx: usize,
    click_pt: [f64; 2],
    mode: String,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || {
        vec_trim_extend(&all_paths, target_path_idx, target_seg_idx, click_pt, &mode)
    })
    .await
    .map_err(|e| format!("Trim/Extend görevi başarısız: {e}"))?
}

#[tauri::command]
async fn break_at_intersections(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || Ok(vec_break_intersections(&paths, tolerance_mm)))
        .await
        .map_err(|e| format!("Kesişimlerden parçalama görevi başarısız: {e}"))?
}

#[tauri::command]
async fn join_paths_smart(
    paths: Vec<VectorSubpath>,
    tolerance_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || Ok(vec_join_smart(&paths, tolerance_mm)))
        .await
        .map_err(|e| format!("Akıllı birleştirme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn virtual_segment_delete(
    all_paths: Vec<VectorSubpath>,
    context_paths: Option<Vec<VectorSubpath>>,
    stroke_a: [f64; 2],
    stroke_b: [f64; 2],
    hit_tol_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || {
        cam::corel_ops::virtual_segment_delete(
            &all_paths,
            context_paths.as_deref().unwrap_or(&[]),
            stroke_a,
            stroke_b,
            hit_tol_mm,
        )
    })
    .await
    .map_err(|e| format!("Sanal segment silme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn knife_cut_paths(
    paths: Vec<VectorSubpath>,
    cut_start: [f64; 2],
    cut_end: [f64; 2],
    gap_mm: f64,
    auto_close: bool,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || {
        cam::corel_ops::knife_cut_paths(&paths, cut_start, cut_end, gap_mm, auto_close)
    })
    .await
    .map_err(|e| format!("Bıçak kesim görevi başarısız: {e}"))?
}

#[tauri::command]
async fn smart_fill_region(
    all_paths: Vec<VectorSubpath>,
    seed_pt: [f64; 2],
    snap_gap_mm: f64,
) -> Result<VectorSubpath, String> {
    tokio::task::spawn_blocking(move || {
        cam::corel_ops::smart_fill_region(&all_paths, seed_pt, snap_gap_mm)
    })
    .await
    .map_err(|e| format!("Akıllı dolgu görevi başarısız: {e}"))?
}

#[tauri::command]
async fn multi_step_contour(
    paths: Vec<VectorSubpath>,
    distance_mm: f64,
    steps: u32,
    join: String,
    outer_only: bool,
    both_sides: bool,
) -> Result<Vec<Vec<VectorSubpath>>, String> {
    tokio::task::spawn_blocking(move || {
        cam::corel_ops::multi_step_contour(&paths, distance_mm, steps, &join, outer_only, both_sides)
    })
    .await
    .map_err(|e| format!("Çoklu kontur görevi başarısız: {e}"))?
}

#[tauri::command]
async fn cut_shapes_with_cutter(
    targets: Vec<VectorSubpath>,
    cutter: Vec<VectorSubpath>,
) -> Result<CutShapesResult, String> {
    tokio::task::spawn_blocking(move || vec_cut_shapes(&targets, &cutter))
        .await
        .map_err(|e| format!("Şekille kesme görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_qr_code_paths(
    content: String,
    size_mm: f64,
    ec_level: String,
    kerf_shrink_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || cam_qr_code(&content, size_mm, &ec_level, kerf_shrink_mm))
        .await
        .map_err(|e| format!("QR kod görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_code128_paths(
    content: String,
    width_mm: f64,
    height_mm: f64,
    kerf_shrink_mm: f64,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || cam_code128(&content, width_mm, height_mm, kerf_shrink_mm))
        .await
        .map_err(|e| format!("Barkod görevi başarısız: {e}"))?
}

// ---------------------------------------------------------------------------
// Vinil, Print & Cut, Paftalama, Craft & Cameo 5 Alpha / Plotter
// ---------------------------------------------------------------------------

#[tauri::command]
async fn generate_weeding_paths(
    paths: Vec<VectorSubpath>,
    margin_mm: f64,
    h_lines: usize,
    v_lines: usize,
    clearance_mm: Option<f64>,
) -> Result<Vec<VectorSubpath>, String> {
    let clr = clearance_mm.unwrap_or(1.0);
    tokio::task::spawn_blocking(move || Ok(cam_weeding_paths_smart(&paths, margin_mm, h_lines, v_lines, clr)))
        .await
        .map_err(|e| format!("Ayıklama kutusu görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_vinyl_registration_marks(
    paths: Vec<VectorSubpath>,
    margin_mm: f64,
    size_mm: f64,
    shape_kind: String,
    four_corners: bool,
) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || {
        Ok(cam_vinyl_reg_marks(
            &paths,
            margin_mm,
            size_mm,
            &shape_kind,
            four_corners,
        ))
    })
    .await
    .map_err(|e| format!("Hizalama işareti görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_vinyl_test_cut(size_mm: f64) -> Result<Vec<VectorSubpath>, String> {
    tokio::task::spawn_blocking(move || Ok(cam_vinyl_test_cut(size_mm)))
        .await
        .map_err(|e| format!("Test kesimi görevi başarısız: {e}"))?
}

#[tauri::command]
async fn plan_vinyl_tiling(req: TilePlanRequest) -> Result<TilePlanResult, String> {
    tokio::task::spawn_blocking(move || cam_plan_tiling(&req))
        .await
        .map_err(|e| format!("Paftalama görevi başarısız: {e}"))?
}

#[tauri::command]
async fn export_tiled_sheets_svg(
    dir_path: String,
    base_name: String,
    req: TilePlanRequest,
) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        let plan = cam_plan_tiling(&req)?;
        let dir = Path::new(&dir_path);
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("Pafta klasörü oluşturulamadı ({dir_path}): {e}"))?;
        let stem: String = base_name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let safe_stem = if stem.is_empty() { "pafta".to_string() } else { stem };
        let mut written = Vec::with_capacity(plan.sheets.len());
        for sheet in &plan.sheets {
            let fname = format!("{safe_stem}_R{}_C{}.svg", sheet.row + 1, sheet.col + 1);
            let fpath = dir.join(&fname);
            let svg = cam_tile_svg(sheet);
            std::fs::write(&fpath, svg)
                .map_err(|e| format!("Pafta SVG yazılamadı ({fname}): {e}"))?;
            written.push(fpath.to_string_lossy().to_string());
        }
        Ok(written)
    })
    .await
    .map_err(|e| format!("Pafta SVG dışa aktarma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_print_cut_sheet(req: PrintSheetRequest) -> Result<PrintSheetOutput, String> {
    tokio::task::spawn_blocking(move || cam_print_cut_sheet(&req))
        .await
        .map_err(|e| format!("Baskı sayfası görevi başarısız: {e}"))?
}

#[tauri::command]
async fn export_print_cut_sheet(
    path: String,
    format: String,
    dpi: Option<u32>,
    req: PrintSheetRequest,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        if format.eq_ignore_ascii_case("png") {
            let bytes = cam_render_print_png(&req, dpi.unwrap_or(300))?;
            let len = bytes.len();
            std::fs::write(&path, &bytes)
                .map_err(|e| format!("Baskı PNG kaydedilemedi ({path}): {e}"))?;
            Ok(len)
        } else if format.eq_ignore_ascii_case("pdf") {
            let bytes = cam_render_print_pdf(&req, dpi.unwrap_or(300))?;
            let len = bytes.len();
            std::fs::write(&path, &bytes)
                .map_err(|e| format!("Baskı PDF kaydedilemedi ({path}): {e}"))?;
            Ok(len)
        } else {
            let out = cam_print_cut_sheet(&req)?;
            let len = out.svg_content.len();
            std::fs::write(&path, &out.svg_content)
                .map_err(|e| format!("Baskı SVG kaydedilemedi ({path}): {e}"))?;
            Ok(len)
        }
    })
    .await
    .map_err(|e| format!("Baskı dışa aktarma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn list_plotter_catalog() -> Result<Vec<PlotterProfile>, String> {
    tokio::task::spawn_blocking(|| Ok(cam_plotter_catalog()))
        .await
        .map_err(|e| format!("Plotter kataloğu görevi başarısız: {e}"))?
}

#[tauri::command]
async fn get_vinyl_media_presets() -> Result<Vec<VinylMediaPreset>, String> {
    tokio::task::spawn_blocking(|| Ok(cam_vinyl_presets()))
        .await
        .map_err(|e| format!("Vinil medya reçeteleri görevi başarısız: {e}"))?
}

#[tauri::command]
async fn discover_silhouette_cutters() -> Result<Vec<DiscoveredCutter>, String> {
    tokio::task::spawn_blocking(|| Ok(cam_sil_discover()))
        .await
        .map_err(|e| format!("Kesici tarama görevi başarısız: {e}"))?
}

#[tauri::command]
async fn query_silhouette_cutter(endpoint: String) -> Result<SilhouetteDeviceStatus, String> {
    tokio::task::spawn_blocking(move || cam_sil_query(&endpoint))
        .await
        .map_err(|e| format!("Kesici sorgu görevi başarısız: {e}"))?
}

#[tauri::command]
async fn build_silhouette_dry_run(
    request: SilhouetteJobRequest,
) -> Result<SilhouetteBuildResult, String> {
    tokio::task::spawn_blocking(move || cam_sil_build(&request))
        .await
        .map_err(|e| format!("Silhouette doğrulama görevi başarısız: {e}"))?
}

#[tauri::command]
fn cancel_silhouette_job(state: State<'_, AppState>) -> Result<(), String> {
    state.silhouette_cancel.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn send_silhouette_job(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    endpoint: String,
    request: SilhouetteJobRequest,
) -> Result<usize, String> {
    use tauri::Emitter as _;
    state.silhouette_cancel.store(false, Ordering::SeqCst);
    let cancel = Arc::clone(&state.silhouette_cancel);
    tokio::task::spawn_blocking(move || {
        let built = cam_sil_build(&request)?;
        cam_sil_send_progress(
            &endpoint,
            &built.raw_bytes,
            built.wait_regmark,
            &cancel,
            |prog| {
                let _ = app.emit("silhouette-job-progress", &prog);
            },
        )
    })
    .await
    .map_err(|e| format!("Silhouette gönderim görevi başarısız: {e}"))?
}

#[tauri::command]
async fn send_silhouette_calibration_test(
    endpoint: String,
    model_id: String,
    mat_id: String,
    media_width_mm: f64,
    media_height_mm: f64,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        let built = cam_sil_cal_test(&model_id, &mat_id, media_width_mm, media_height_mm)?;
        cam_sil_send(&endpoint, &built.raw_bytes, false)
    })
    .await
    .map_err(|e| format!("Kalibrasyon testi gönderim görevi başarısız: {e}"))?
}

#[tauri::command]
async fn export_printer_calibration_pdf(
    path: String,
    page_w: f64,
    page_h: f64,
    mark_style: String,
    dpi: Option<u32>,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        let bytes = cam_render_cal_pdf(page_w, page_h, &mark_style, dpi.unwrap_or(150))?;
        let len = bytes.len();
        std::fs::write(&path, &bytes)
            .map_err(|e| format!("Kalibrasyon PDF kaydedilemedi ({path}): {e}"))?;
        Ok(len)
    })
    .await
    .map_err(|e| format!("Kalibrasyon PDF görevi başarısız: {e}"))?
}

#[tauri::command]
async fn send_printer_calibration_cut(
    endpoint: String,
    model_id: String,
    mat_id: String,
    page_w: f64,
    page_h: f64,
    mark_style: String,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        let cal_sheet = cam_printer_cal_sheet(page_w, page_h, &mark_style)?;
        let rm = cal_sheet.regmark_box_mm;
        let built = cam_sil_build(&SilhouetteJobRequest {
            model_id,
            mat_id,
            media_width_mm: page_w,
            media_height_mm: page_h,
            default_force: 8,
            default_speed: 5,
            cut_order: "none".into(),
            interior_first: false,
            mirror_horizontal: false,
            weld_on_cut: false,
            closed_overcut_mm: 0.0,
            line_overcut_mm: 0.0,
            track_enhancing: false,
            regmarks: Some(cam::silhouette_gpgl::SilhouetteRegMarks {
                left_mm: rm[0],
                top_mm: rm[1],
                width_mm: rm[2],
                length_mm: rm[3],
                auto_search: true,
                quad: mark_style == "four_corner",
                mark_length_mm: Some(15.0),
                mark_thickness_mm: Some(0.6),
            }),
            print_cal: None,
            shapes: cal_sheet.cut_shapes,
            layers: vec![cam::gcode_engine::LayerConfig::default()],
        })?;
        cam_sil_send(&endpoint, &built.raw_bytes, built.wait_regmark)
    })
    .await
    .map_err(|e| format!("Kalibrasyon kesim görevi başarısız: {e}"))?
}

#[tauri::command]
async fn export_plotter_file(
    path: String,
    protocol: String,
    shapes: Vec<CanvasShape>,
    layers: Vec<LayerConfig>,
    mut machine: MachineConfig,
) -> Result<usize, String> {
    let proto = protocol.trim().to_ascii_lowercase();
    if !matches!(proto.as_str(), "hpgl" | "gpgl" | "dmpl") {
        return Err(format!("Desteklenmeyen plotter protokolü: '{proto}'"));
    }
    machine.machine_mode = "vinyl_plotter".to_string();
    machine.vinyl.mechanism = proto.clone();
    machine.vinyl.output_hpgl = proto == "hpgl";
    tokio::task::spawn_blocking(move || {
        let job = generate_gcode_with_cache(&shapes, &layers, &machine, &ImageCache::default())?;
        let count = job.lines.len();
        let mut content = job.lines.join("\n");
        content.push('\n');
        std::fs::write(&path, content)
            .map_err(|e| format!("Plotter dosyası yazılamadı ({path}): {e}"))?;
        Ok(count)
    })
    .await
    .map_err(|e| format!("Plotter dışa aktarma görevi başarısız: {e}"))?
}

#[tauri::command]
async fn send_plotter_direct(
    protocol: String,
    endpoint: String,
    baud_rate: u32,
    shapes: Vec<CanvasShape>,
    layers: Vec<LayerConfig>,
    mut machine: MachineConfig,
    dry_run: bool,
) -> Result<HpglSendResult, String> {
    let proto = protocol.trim().to_ascii_lowercase();
    if !matches!(proto.as_str(), "hpgl" | "gpgl" | "dmpl") {
        return Err(format!("Desteklenmeyen plotter protokolü: '{proto}'"));
    }
    machine.machine_mode = "vinyl_plotter".to_string();
    machine.vinyl.mechanism = proto.clone();
    machine.vinyl.output_hpgl = proto == "hpgl";
    tokio::task::spawn_blocking(move || {
        let job = generate_gcode_with_cache(&shapes, &layers, &machine, &ImageCache::default())?;
        let command_count = job.lines.len();
        let mut payload = job.lines.join("\n");
        payload.push('\n');
        let preview_head: Vec<String> = job.lines.iter().take(6).cloned().collect();
        let preview_tail: Vec<String> = if job.lines.len() > 6 {
            job.lines.iter().skip(job.lines.len().saturating_sub(4)).cloned().collect()
        } else {
            Vec::new()
        };
        let target = if dry_run {
            format!("DRY-RUN ({})", proto.to_uppercase())
        } else {
            endpoint.trim().to_string()
        };
        let bytes_sent = if dry_run {
            payload.len()
        } else {
            pp_send_hpgl(&endpoint, baud_rate, &payload)?
        };
        Ok(HpglSendResult {
            command_count,
            bytes_sent,
            dry_run,
            target,
            preview_head,
            preview_tail,
        })
    })
    .await
    .map_err(|e| format!("Plotter gönderim görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_sketch_fill(req: SketchFillRequest) -> Result<SketchFillResult, String> {
    tokio::task::spawn_blocking(move || cam_sketch_fill(&req))
        .await
        .map_err(|e| format!("Kalem dolgu görevi başarısız: {e}"))?
}

#[tauri::command]
async fn generate_rhinestone_template(req: RhinestoneRequest) -> Result<RhinestoneResult, String> {
    tokio::task::spawn_blocking(move || cam_rhinestone(&req))
        .await
        .map_err(|e| format!("Taş şablonu görevi başarısız: {e}"))?
}

// ---------------------------------------------------------------------------
// Sistem Tepsisi (Tray)
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_tray_info(state: State<'_, AppState>) -> Result<tray::TrayInfo, String> {
    Ok(state.tray.info())
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    state.tray.set_close_to_tray(enabled);
    Ok(())
}

#[tauri::command]
fn set_autostart_enabled(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    let applied = tray::set_autostart_enabled(enabled)?;
    state.tray.set_autostart_checked(applied);
    Ok(applied)
}

#[tauri::command]
fn sync_tray_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    status_text: String,
    tooltip_text: String,
) -> Result<(), String> {
    tray::update_status_and_tooltip(&app, &state.tray, &status_text, &tooltip_text);
    Ok(())
}

#[tauri::command]
fn open_data_folder() -> Result<String, String> {
    tray::open_data_folder()
}

#[tauri::command]
fn open_file_in_system(path: String) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    if !target.is_file() {
        return Err(format!("Dosya bulunamadı: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer.exe")
            .arg(&path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Dosya açılamadı ({path}): {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Dosya açılamadı ({path}): {e}"))?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Dosya açılamadı ({path}): {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn quit_app_confirmed(app: tauri::AppHandle) {
    tray::confirm_and_quit(&app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let flags = tray::parse_cli_flags_from(std::env::args().skip(1));
    let _single_instance = match tray::SingleInstanceGuard::acquire() {
        Some(g) => g,
        None => return,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            tray: tray::TrayManager::new(!flags.no_tray),
            image_cache: Arc::new(ImageCache::default()),
            silhouette_cancel: Arc::new(AtomicBool::new(false)),
        })
        .setup(move |app| {
            if !flags.no_tray {
                tray::setup_tray(app.handle(), &app.state::<AppState>().tray)
                    .map_err(std::io::Error::other)?;
                if flags.tray_only {
                    tray::hide_main_window(app.handle());
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = window.app_handle();
                let hide = {
                    let state = app.state::<AppState>();
                    state.tray.is_enabled() && state.tray.close_to_tray()
                };
                if hide {
                    tray::hide_main_window(app);
                } else {
                    tray::confirm_and_quit(app);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            import_vector_file,
            save_text_file,
            save_base64_png_file,
            read_text_file,
            save_lcore_project,
            load_lcore_project,
            read_image_metadata_and_preview,
            read_image_data_url,
            compute_image_auto_trim_crop,
            erase_image_color_save,
            save_edited_image_png,
            mask_image_rgba,
            process_image_for_laser,
            evict_cached_image,
            apply_mask_to_image,
            trace_image_to_vectors,
            extract_sticker_contours,
            list_system_fonts,
            text_to_vector_paths,
            simplify_vector_paths,
            remove_duplicate_paths,
            clean_vector_paths,
            sample_points_on_paths,
            compute_geometry_metrics,
            nest_parts_2d,
            add_corner_overcuts,
            boolean_vector_ops,
            boolean_assistant_preview,
            offset_vector_paths,
            auto_join_paths,
            trim_or_extend_segment,
            break_at_intersections,
            join_paths_smart,
            virtual_segment_delete,
            knife_cut_paths,
            smart_fill_region,
            multi_step_contour,
            cut_shapes_with_cutter,
            generate_qr_code_paths,
            generate_code128_paths,
            generate_weeding_paths,
            generate_vinyl_registration_marks,
            generate_vinyl_test_cut,
            plan_vinyl_tiling,
            export_tiled_sheets_svg,
            generate_print_cut_sheet,
            export_print_cut_sheet,
            list_plotter_catalog,
            get_vinyl_media_presets,
            discover_silhouette_cutters,
            query_silhouette_cutter,
            build_silhouette_dry_run,
            send_silhouette_job,
            cancel_silhouette_job,
            send_silhouette_calibration_test,
            export_printer_calibration_pdf,
            send_printer_calibration_cut,
            export_plotter_file,
            send_plotter_direct,
            generate_sketch_fill,
            generate_rhinestone_template,
            get_tray_info,
            set_close_to_tray,
            set_autostart_enabled,
            sync_tray_status,
            open_data_folder,
            open_file_in_system,
            quit_app_confirmed,
        ])
        .run(tauri::generate_context!())
        .expect("CutCore Studio başlatılırken hata oluştu");
}
