#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::style::{LineJoin, OutlineStyle};

use crate::image_proc::{process_image_for_laser, CachedRasterImage, ImageCache};

use super::arc_fit::{fit_arcs_to_polyline, sample_arc_points, PathPrimitive};
use super::drag_knife::apply_drag_knife_compensation_ext;
use super::post_processor::{
    emit_dmpl_commands, emit_gpgl_commands, emit_grbl_cnc_gcode, emit_grbl_drawbot_gcode,
    emit_grbl_plotter_gcode, emit_hpgl_commands, ToolpathOp,
};
use super::vector_ops::offset_vector_paths;

const CIRCLE_SEGMENTS: usize = 72;
const DEFAULT_RAPID_FEED_MM_MIN: f64 = 6000.0;
const DEFAULT_ACCEL_X_MM_S2: f64 = 1500.0;
const DEFAULT_ACCEL_Y_MM_S2: f64 = 1000.0;
const MAX_PREVIEW_SEGMENTS: usize = 60_000;

fn default_rapid_feed() -> f64 {
    DEFAULT_RAPID_FEED_MM_MIN
}
fn default_accel_x() -> f64 {
    DEFAULT_ACCEL_X_MM_S2
}
fn default_accel_y() -> f64 {
    DEFAULT_ACCEL_Y_MM_S2
}
fn default_fast_whitespace_speed() -> f64 {
    6000.0
}
fn default_air_assist_cmd() -> String {
    "M8".to_string()
}

const MAX_JOB_GEN_DURATION: Duration = Duration::from_secs(25);

#[inline]
fn check_job_cancel(cancel: Option<&AtomicBool>, started: Instant) -> Result<(), String> {
    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Err("İşlem yeni istek nedeniyle iptal edildi.".to_string());
        }
    }
    if started.elapsed() > MAX_JOB_GEN_DURATION {
        return Err(
            "G-code üretimi zaman aşımına uğradı (25 sn). Katman satır aralığını veya karmaşık vektörleri kontrol edin."
                .to_string(),
        );
    }
    Ok(())
}

fn decimate_closed_ring(pts: &[[f64; 2]], min_step: f64) -> Vec<[f64; 2]> {
    if pts.len() <= 4 {
        return pts.to_vec();
    }
    let min_sq = min_step * min_step;
    let mut out = Vec::with_capacity(pts.len());
    out.push(pts[0]);
    let mut last = pts[0];
    for &p in pts.iter().skip(1) {
        let dx = p[0] - last[0];
        let dy = p[1] - last[1];
        if dx * dx + dy * dy >= min_sq {
            out.push(p);
            last = p;
        }
    }
    if out.len() >= 3 {
        let dx = out[0][0] - out[out.len() - 1][0];
        let dy = out[0][1] - out[out.len() - 1][1];
        if dx * dx + dy * dy < min_sq {
            out.pop();
        }
    }
    if out.len() >= 3 {
        out
    } else {
        pts.to_vec()
    }
}

fn default_line_interval() -> f64 {
    0.15
}
fn default_tab_spacing() -> f64 {
    40.0
}
fn default_tab_size() -> f64 {
    0.6
}
fn default_lead_angle() -> f64 {
    45.0
}
fn default_cut_dir() -> String {
    "auto".to_string()
}
fn default_rotary_diameter() -> f64 {
    70.0
}
fn default_rotary_mm_per_rot() -> f64 {
    360.0
}
fn default_machine_origin() -> String {
    "bottom_left".to_string()
}
fn default_start_from() -> String {
    "absolute".to_string()
}
fn default_job_origin() -> String {
    "bl".to_string()
}
fn default_finish_mode() -> String {
    "return_origin".to_string()
}
fn default_wcs() -> String {
    "G54".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerConfig {
    pub id: String,
    pub name: String,
    pub color: String,
    /// "line" | "fill" | "offset_fill" | "fill_line"
    pub mode: String,
    pub speed_mm_min: f64,
    pub power_percent: f64,
    pub passes: u32,
    pub visible: bool,
    pub output: bool,
    #[serde(default = "default_line_interval")]
    pub line_interval_mm: f64,
    #[serde(default)]
    pub fill_angle_deg: f64,
    #[serde(default)]
    pub cross_hatch: bool,
    #[serde(default)]
    pub kerf_offset_mm: f64,
    #[serde(default)]
    pub tabs_enabled: bool,
    #[serde(default = "default_tab_spacing")]
    pub tab_spacing_mm: f64,
    #[serde(default = "default_tab_size")]
    pub tab_size_mm: f64,
    #[serde(default)]
    pub lead_in_mm: f64,
    #[serde(default)]
    pub lead_out_mm: f64,
    #[serde(default = "default_lead_angle")]
    pub lead_angle_deg: f64,
    #[serde(default)]
    pub overcut_mm: f64,
    #[serde(default = "default_cut_dir")]
    pub cut_direction: String,
    /// Katman başında `M8` (Hava Desteği Aç), sonunda `M9` (Kapat).
    #[serde(default)]
    pub air_assist: bool,
    /// `true`: Sabit güç (`M3`), `false`: Dinamik lazer güç modu (`M4`).
    #[serde(default)]
    pub constant_power: bool,
    /// Çoklu geçişte her geçiş sonunda Z ekseni odak indirme adımı (mm). Pozitif = aşağı (`-Z`).
    #[serde(default)]
    pub z_step_per_pass_mm: f64,
    /// `T1` / `T2` Araç Katmanı: G-code üretimine asla girmez, yalnızca hizalama ve çerçeveleme için kullanılır.
    #[serde(default)]
    pub is_tool_layer: bool,
    /// Vektör Fill taramasında satır başı/sonu lazer kapalı hızlanma payı (mm).
    #[serde(default)]
    pub fill_overscan_mm: f64,
    /// Perforasyon (kesikli kesim / katlama çizgisi) modu.
    #[serde(default)]
    pub perforation_enabled: bool,
    #[serde(default = "default_perf_cut")]
    pub perforation_cut_mm: f64,
    #[serde(default = "default_perf_skip")]
    pub perforation_skip_mm: f64,
    /// `"all"` | `"group"` | `"individual"`
    #[serde(default = "default_fill_group_mode")]
    pub fill_group_mode: String,
    /// Tek katmana bağlı ek alt-katman geçişleri (ör. önce Fill, sonra temizleme Line).
    #[serde(default)]
    pub sub_layers: Vec<SubLayerConfig>,
    /// Rampa modu (kauçuk mühür / damga kenar eğimi).
    #[serde(default)]
    pub ramp_enabled: bool,
    #[serde(default = "default_ramp_length")]
    pub ramp_length_mm: f64,
    #[serde(default = "default_ramp_outer_power")]
    pub ramp_outer_power_pct: f64,
    /// `"line"` | `"arc"` (teğetsel yay giriş/çıkış)
    #[serde(default = "default_lead_in_type")]
    pub lead_in_type: String,
    /// Otomatik sekmeleri keskin köşelerden uzak tut.
    #[serde(default = "default_true")]
    pub tab_exclude_corners: bool,
    /// Sekme (köprü) bölgesinde lazer gücü (%0–100). `0` = tam kapalı boşluk.
    #[serde(default)]
    pub tab_power_percent: f64,
    // --- Vinil / Plotter ---
    #[serde(default = "default_neg_one")]
    pub blade_offset_override_mm: f64,
    #[serde(default)]
    pub pen_swap_pause: bool,
    #[serde(default = "default_one_u8")]
    pub vinyl_tool_holder: u8,
    #[serde(default = "default_vinyl_tool_kind")]
    pub vinyl_tool_kind: String,
    #[serde(default = "default_vinyl_cut_action")]
    pub vinyl_cut_action: String,
    #[serde(default = "default_neg_one_i8")]
    pub vinyl_autoblade_depth: i8,
    #[serde(default)]
    pub vinyl_force: u16,
    #[serde(default)]
    pub vinyl_speed: u16,
    // --- 2.5D CNC ---
    #[serde(default = "default_cnc_op")]
    pub cnc_op: String,
    #[serde(default = "default_cnc_tool_d")]
    pub cnc_tool_diameter_mm: f64,
    #[serde(default = "default_cnc_depth")]
    pub cnc_cut_depth_mm: f64,
    #[serde(default = "default_cnc_stepdown")]
    pub cnc_stepdown_mm: f64,
    #[serde(default = "default_cnc_plunge")]
    pub cnc_plunge_feed_mm_min: f64,
    #[serde(default = "default_cnc_rpm")]
    pub cnc_spindle_rpm: u32,
    #[serde(default = "default_true")]
    pub cnc_ramp_plunge: bool,
    #[serde(default = "default_cnc_tab_h")]
    pub cnc_tab_height_mm: f64,
    #[serde(default)]
    pub cnc_finishing_allowance_mm: f64,
    #[serde(default = "default_cnc_vbit")]
    pub cnc_vbit_angle_deg: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubLayerConfig {
    pub mode: String,
    pub speed_mm_min: f64,
    pub power_percent: f64,
    pub passes: u32,
    #[serde(default = "default_line_interval")]
    pub line_interval_mm: f64,
    #[serde(default)]
    pub fill_angle_deg: f64,
    #[serde(default)]
    pub cross_hatch: bool,
    #[serde(default)]
    pub fill_overscan_mm: f64,
    #[serde(default)]
    pub kerf_offset_mm: f64,
    #[serde(default)]
    pub air_assist: bool,
    #[serde(default)]
    pub constant_power: bool,
    #[serde(default)]
    pub z_step_per_pass_mm: f64,
    #[serde(default)]
    pub perforation_enabled: bool,
    #[serde(default = "default_perf_cut")]
    pub perforation_cut_mm: f64,
    #[serde(default = "default_perf_skip")]
    pub perforation_skip_mm: f64,
}

fn default_perf_cut() -> f64 {
    3.0
}
fn default_perf_skip() -> f64 {
    1.5
}
fn default_gamma() -> f32 {
    1.0
}
fn default_fill_group_mode() -> String {
    "all".to_string()
}
fn default_ramp_length() -> f64 {
    2.0
}
fn default_ramp_outer_power() -> f64 {
    15.0
}
fn default_power_scale() -> f64 {
    100.0
}
fn default_lead_in_type() -> String {
    "line".to_string()
}
fn default_arc_tol() -> f64 {
    0.05
}
fn default_neg_one() -> f64 {
    -1.0
}
fn default_one_u8() -> u8 {
    1
}
fn default_neg_one_i8() -> i8 {
    -1
}
fn default_vinyl_tool_kind() -> String {
    "autoblade".to_string()
}
fn default_vinyl_cut_action() -> String {
    "cut".to_string()
}
fn default_cnc_op() -> String {
    "profile_outside".to_string()
}
fn default_cnc_tool_d() -> f64 {
    3.175
}
fn default_cnc_depth() -> f64 {
    6.0
}
fn default_cnc_stepdown() -> f64 {
    2.0
}
fn default_cnc_plunge() -> f64 {
    200.0
}
fn default_cnc_rpm() -> u32 {
    12000
}
fn default_cnc_tab_h() -> f64 {
    1.5
}
fn default_cnc_vbit() -> f64 {
    60.0
}
fn default_machine_mode() -> String {
    "laser".to_string()
}
fn default_vinyl_mech() -> String {
    "servo".to_string()
}
fn default_pen_up() -> f64 {
    90.0
}
fn default_pen_down() -> f64 {
    25.0
}
fn default_pen_dwell() -> f64 {
    0.08
}
fn default_blade_off() -> f64 {
    0.25
}
fn default_swivel_min() -> f64 {
    20.0
}
fn default_overcut_mm() -> f64 {
    0.3
}
fn default_safe_z() -> f64 {
    5.0
}
fn default_max_rpm() -> u32 {
    24000
}
fn default_probe_plate() -> f64 {
    1.5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VinylPlotterConfig {
    #[serde(default = "default_vinyl_mech")]
    pub mechanism: String,
    #[serde(default = "default_pen_up")]
    pub pen_up_val: f64,
    #[serde(default = "default_pen_down")]
    pub pen_down_val: f64,
    #[serde(default = "default_pen_dwell")]
    pub pen_dwell_sec: f64,
    #[serde(default = "default_blade_off")]
    pub blade_offset_mm: f64,
    #[serde(default = "default_swivel_min")]
    pub swivel_min_angle_deg: f64,
    #[serde(default)]
    pub output_hpgl: bool,
    #[serde(default = "default_overcut_mm")]
    pub overcut_mm: f64,
    #[serde(default)]
    pub hpgl_force_gf: u16,
    #[serde(default)]
    pub mirror_horizontal: bool,
    #[serde(default)]
    pub hpgl_endpoint: String,
    #[serde(default)]
    pub print_cal_offset_x_mm: f64,
    #[serde(default)]
    pub print_cal_offset_y_mm: f64,
    #[serde(default = "default_power_scale")]
    pub print_cal_scale_x_pct: f64,
    #[serde(default = "default_power_scale")]
    pub print_cal_scale_y_pct: f64,
}

fn default_drawbot_mech() -> String {
    "servo".to_string()
}
fn default_drawbot_up_ms() -> u32 {
    120
}
fn default_drawbot_down_ms() -> u32 {
    180
}
fn default_drawbot_down_feed() -> f64 {
    400.0
}
fn default_drawbot_merge_tol() -> f64 {
    0.25
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawbotConfig {
    #[serde(default = "default_drawbot_mech")]
    pub mechanism: String,
    #[serde(default = "default_pen_up")]
    pub pen_up_val: f64,
    #[serde(default = "default_pen_down")]
    pub pen_down_val: f64,
    #[serde(default = "default_drawbot_up_ms")]
    pub pen_up_delay_ms: u32,
    #[serde(default = "default_drawbot_down_ms")]
    pub pen_down_delay_ms: u32,
    #[serde(default = "default_drawbot_down_feed")]
    pub pen_down_feed_mm_min: f64,
    #[serde(default = "default_true")]
    pub multi_pen_pause: bool,
    #[serde(default)]
    pub pen_change_park_mm: [f64; 2],
    #[serde(default = "default_drawbot_merge_tol")]
    pub line_merge_tol_mm: f64,
}

impl Default for DrawbotConfig {
    fn default() -> Self {
        Self {
            mechanism: default_drawbot_mech(),
            pen_up_val: default_pen_up(),
            pen_down_val: default_pen_down(),
            pen_up_delay_ms: default_drawbot_up_ms(),
            pen_down_delay_ms: default_drawbot_down_ms(),
            pen_down_feed_mm_min: default_drawbot_down_feed(),
            multi_pen_pause: true,
            pen_change_park_mm: [0.0, 0.0],
            line_merge_tol_mm: default_drawbot_merge_tol(),
        }
    }
}

impl Default for VinylPlotterConfig {
    fn default() -> Self {
        Self {
            mechanism: default_vinyl_mech(),
            pen_up_val: default_pen_up(),
            pen_down_val: default_pen_down(),
            pen_dwell_sec: default_pen_dwell(),
            blade_offset_mm: default_blade_off(),
            swivel_min_angle_deg: default_swivel_min(),
            output_hpgl: false,
            overcut_mm: default_overcut_mm(),
            hpgl_force_gf: 0,
            mirror_horizontal: false,
            hpgl_endpoint: String::new(),
            print_cal_offset_x_mm: 0.0,
            print_cal_offset_y_mm: 0.0,
            print_cal_scale_x_pct: 100.0,
            print_cal_scale_y_pct: 100.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CncGlobalConfig {
    #[serde(default = "default_safe_z")]
    pub safe_z_mm: f64,
    #[serde(default = "default_max_rpm")]
    pub max_rpm: u32,
    #[serde(default = "default_probe_plate")]
    pub probe_plate_mm: f64,
}

impl Default for CncGlobalConfig {
    fn default() -> Self {
        Self {
            safe_z_mm: default_safe_z(),
            max_rpm: default_max_rpm(),
            probe_plate_mm: default_probe_plate(),
        }
    }
}

impl Default for LayerConfig {
    fn default() -> Self {
        Self {
            id: "layer-cut".to_string(),
            name: "Kesim".to_string(),
            color: "#EF4444".to_string(),
            mode: "line".to_string(),
            speed_mm_min: 600.0,
            power_percent: 50.0,
            passes: 1,
            visible: true,
            output: true,
            line_interval_mm: default_line_interval(),
            fill_angle_deg: 0.0,
            cross_hatch: false,
            kerf_offset_mm: 0.0,
            tabs_enabled: false,
            tab_spacing_mm: default_tab_spacing(),
            tab_size_mm: default_tab_size(),
            lead_in_mm: 0.0,
            lead_out_mm: 0.0,
            lead_angle_deg: default_lead_angle(),
            overcut_mm: 0.0,
            cut_direction: default_cut_dir(),
            air_assist: false,
            constant_power: false,
            z_step_per_pass_mm: 0.0,
            is_tool_layer: false,
            fill_overscan_mm: 0.0,
            perforation_enabled: false,
            perforation_cut_mm: default_perf_cut(),
            perforation_skip_mm: default_perf_skip(),
            fill_group_mode: default_fill_group_mode(),
            sub_layers: Vec::new(),
            ramp_enabled: false,
            ramp_length_mm: default_ramp_length(),
            ramp_outer_power_pct: default_ramp_outer_power(),
            lead_in_type: default_lead_in_type(),
            tab_exclude_corners: true,
            tab_power_percent: 0.0,
            blade_offset_override_mm: -1.0,
            pen_swap_pause: false,
            vinyl_tool_holder: 1,
            vinyl_tool_kind: default_vinyl_tool_kind(),
            vinyl_cut_action: default_vinyl_cut_action(),
            vinyl_autoblade_depth: -1,
            vinyl_force: 0,
            vinyl_speed: 0,
            cnc_op: default_cnc_op(),
            cnc_tool_diameter_mm: default_cnc_tool_d(),
            cnc_cut_depth_mm: default_cnc_depth(),
            cnc_stepdown_mm: default_cnc_stepdown(),
            cnc_plunge_feed_mm_min: default_cnc_plunge(),
            cnc_spindle_rpm: default_cnc_rpm(),
            cnc_ramp_plunge: true,
            cnc_tab_height_mm: default_cnc_tab_h(),
            cnc_finishing_allowance_mm: 0.0,
            cnc_vbit_angle_deg: default_cnc_vbit(),
        }
    }
}

fn default_true() -> bool {
    true
}
fn default_overlap_tol() -> f64 {
    0.05
}
fn default_order_by() -> String {
    "layer".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanningOffsetEntry {
    pub speed_mm_min: f64,
    pub line_shift_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizationConfig {
    #[serde(default = "default_true")]
    pub cut_inner_first: bool,
    #[serde(default)]
    pub remove_overlapping_lines: bool,
    #[serde(default = "default_overlap_tol")]
    pub overlap_tolerance_mm: f64,
    /// "layer" | "group" | "priority"
    #[serde(default = "default_order_by")]
    pub order_by: String,
    #[serde(default = "default_true")]
    pub reduce_travel: bool,
    #[serde(default)]
    pub hide_backlash: bool,
}

impl Default for OptimizationConfig {
    fn default() -> Self {
        Self {
            cut_inner_first: true,
            remove_overlapping_lines: false,
            overlap_tolerance_mm: default_overlap_tol(),
            order_by: default_order_by(),
            reduce_travel: true,
            hide_backlash: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineConfig {
    pub work_width_mm: f64,
    pub work_height_mm: f64,
    pub s_max: f64,
    #[serde(default)]
    pub rotary_enabled: bool,
    #[serde(default = "default_rotary_diameter")]
    pub rotary_diameter_mm: f64,
    #[serde(default = "default_rotary_mm_per_rot")]
    pub rotary_mm_per_rotation: f64,
    #[serde(default)]
    pub print_cut_enabled: bool,
    #[serde(default)]
    pub print_cut_design_p1: [f64; 2],
    #[serde(default)]
    pub print_cut_design_p2: [f64; 2],
    #[serde(default)]
    pub print_cut_machine_p1: [f64; 2],
    #[serde(default)]
    pub print_cut_machine_p2: [f64; 2],
    #[serde(default)]
    pub print_cut_scale: bool,
    #[serde(default = "default_machine_origin")]
    pub machine_origin: String,
    #[serde(default = "default_start_from")]
    pub start_from: String,
    #[serde(default = "default_job_origin")]
    pub job_origin: String,
    #[serde(default)]
    pub user_origin_mm: [f64; 2],
    #[serde(default)]
    pub current_pos_mm: [f64; 2],
    #[serde(default = "default_finish_mode")]
    pub finish_mode: String,
    #[serde(default)]
    pub finish_pos_mm: [f64; 2],
    #[serde(default = "default_wcs")]
    pub wcs: String,
    #[serde(default)]
    pub optimization: OptimizationConfig,
    #[serde(default)]
    pub scanning_offsets: Vec<ScanningOffsetEntry>,
    #[serde(default)]
    pub custom_start_gcode: String,
    #[serde(default)]
    pub custom_end_gcode: String,
    /// `true`: Kısa `G1` dizilerini Kåsa çember uydurma ile gerçek `G2`/`G3` yaylarına dönüştür.
    #[serde(default)]
    pub enable_arc_fitting: bool,
    #[serde(default = "default_arc_tol")]
    pub arc_tolerance_mm: f64,
    #[serde(default)]
    pub auto_z_focus_enabled: bool,
    #[serde(default)]
    pub material_thickness_mm: f64,
    #[serde(default)]
    pub focus_z_offset_mm: f64,
    /// `"laser"` | `"cnc"` | `"vinyl_plotter"`
    #[serde(default = "default_machine_mode")]
    pub machine_mode: String,
    #[serde(default = "default_rapid_feed")]
    pub rapid_feed_mm_min: f64,
    #[serde(default = "default_accel_x")]
    pub accel_x_mm_s2: f64,
    #[serde(default = "default_accel_y")]
    pub accel_y_mm_s2: f64,
    #[serde(default)]
    pub pointer_offset_enabled: bool,
    #[serde(default)]
    pub pointer_offset_x_mm: f64,
    #[serde(default)]
    pub pointer_offset_y_mm: f64,
    #[serde(default)]
    pub fast_whitespace_enabled: bool,
    #[serde(default = "default_fast_whitespace_speed")]
    pub fast_whitespace_speed_mm_min: f64,
    #[serde(default = "default_air_assist_cmd")]
    pub air_assist_cmd: String,
    #[serde(default)]
    pub relative_z_only: bool,
    #[serde(default)]
    pub vinyl: VinylPlotterConfig,
    #[serde(default)]
    pub drawbot: DrawbotConfig,
    #[serde(default)]
    pub cnc: CncGlobalConfig,
}

impl Default for MachineConfig {
    fn default() -> Self {
        Self {
            work_width_mm: 300.0,
            work_height_mm: 300.0,
            s_max: 1000.0,
            rotary_enabled: false,
            rotary_diameter_mm: default_rotary_diameter(),
            rotary_mm_per_rotation: default_rotary_mm_per_rot(),
            print_cut_enabled: false,
            print_cut_design_p1: [0.0, 0.0],
            print_cut_design_p2: [100.0, 0.0],
            print_cut_machine_p1: [0.0, 0.0],
            print_cut_machine_p2: [100.0, 0.0],
            print_cut_scale: false,
            machine_origin: default_machine_origin(),
            start_from: default_start_from(),
            job_origin: default_job_origin(),
            user_origin_mm: [0.0, 0.0],
            current_pos_mm: [0.0, 0.0],
            finish_mode: default_finish_mode(),
            finish_pos_mm: [0.0, 0.0],
            wcs: default_wcs(),
            optimization: OptimizationConfig::default(),
            scanning_offsets: Vec::new(),
            custom_start_gcode: String::new(),
            custom_end_gcode: String::new(),
            enable_arc_fitting: false,
            arc_tolerance_mm: default_arc_tol(),
            auto_z_focus_enabled: false,
            material_thickness_mm: 0.0,
            focus_z_offset_mm: 0.0,
            machine_mode: default_machine_mode(),
            rapid_feed_mm_min: DEFAULT_RAPID_FEED_MM_MIN,
            accel_x_mm_s2: DEFAULT_ACCEL_X_MM_S2,
            accel_y_mm_s2: DEFAULT_ACCEL_Y_MM_S2,
            pointer_offset_enabled: false,
            pointer_offset_x_mm: 0.0,
            pointer_offset_y_mm: 0.0,
            fast_whitespace_enabled: false,
            fast_whitespace_speed_mm_min: default_fast_whitespace_speed(),
            air_assist_cmd: default_air_assist_cmd(),
            relative_z_only: false,
            vinyl: VinylPlotterConfig::default(),
            drawbot: DrawbotConfig::default(),
            cnc: CncGlobalConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorSubpath {
    pub points: Vec<[f64; 2]>,
    pub closed: bool,
    #[serde(default)]
    pub custom_start: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeFillStyle {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub transparency_pct: f64,
    #[serde(default)]
    pub color_hex: Option<String>,
    #[serde(default)]
    pub gradient_type: Option<String>,
    #[serde(default)]
    pub gradient_color1: Option<String>,
    #[serde(default)]
    pub gradient_color2: Option<String>,
    #[serde(default)]
    pub gradient_angle_deg: f64,
    #[serde(default)]
    pub pattern_id: Option<String>,
    #[serde(default)]
    pub pattern_data_url: Option<String>,
    #[serde(default)]
    pub pattern_scale_pct: Option<f64>,
    #[serde(default)]
    pub pattern_angle_deg: f64,
    #[serde(default)]
    pub pattern_offset_x_mm: f64,
    #[serde(default)]
    pub pattern_offset_y_mm: f64,
    #[serde(default)]
    pub pattern_preserve_aspect: Option<bool>,
    #[serde(default)]
    pub pattern_mirror_x: bool,
    #[serde(default)]
    pub pattern_mirror_y: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum CanvasShape {
    #[serde(rename_all = "camelCase")]
    Rect {
        id: String,
        layer_id: String,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        cut_priority: i32,
        #[serde(default = "default_power_scale")]
        power_scale: f64,
        #[serde(default)]
        manual_tabs: Vec<[f64; 2]>,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation: f64,
        #[serde(default)]
        corner_radius: f64,
        /// Bağımsız 4 köşe yarıçapı (ekran görünümü sırası: `[top_left, top_right, bottom_right, bottom_left]`).
        #[serde(default)]
        corner_radii: Option<[f64; 4]>,
        #[serde(default)]
        fill_style: Option<ShapeFillStyle>,
    },
    #[serde(rename_all = "camelCase")]
    Circle {
        id: String,
        layer_id: String,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        cut_priority: i32,
        #[serde(default = "default_power_scale")]
        power_scale: f64,
        #[serde(default)]
        manual_tabs: Vec<[f64; 2]>,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation: f64,
        #[serde(default)]
        fill_style: Option<ShapeFillStyle>,
    },
    #[serde(rename_all = "camelCase")]
    Line {
        id: String,
        layer_id: String,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        cut_priority: i32,
        #[serde(default = "default_power_scale")]
        power_scale: f64,
        #[serde(default)]
        manual_tabs: Vec<[f64; 2]>,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    #[serde(rename_all = "camelCase")]
    Vector {
        id: String,
        layer_id: String,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        cut_priority: i32,
        #[serde(default = "default_power_scale")]
        power_scale: f64,
        #[serde(default)]
        manual_tabs: Vec<[f64; 2]>,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation: f64,
        orig_width: f64,
        orig_height: f64,
        paths: Vec<VectorSubpath>,
        #[serde(default)]
        fill_style: Option<ShapeFillStyle>,
    },
    #[serde(rename_all = "camelCase")]
    Image {
        id: String,
        layer_id: String,
        #[serde(default)]
        group_id: Option<String>,
        #[serde(default)]
        cut_priority: i32,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation: f64,
        file_path: String,
        dpi: f64,
        mode: String,
        brightness: i32,
        contrast: f32,
        invert: bool,
        #[serde(default = "default_gamma")]
        gamma: f32,
        #[serde(default)]
        enhance_amount: f32,
        min_power: f64,
        max_power: f64,
        overscan_mm: f64,
        #[serde(default)]
        crop: Option<ImageCropRect>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageCropRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl ImageCropRect {
    /// Normalize edilmiş kırpma dikdörtgenini güvenli `[0..1]` aralığına kırpar.
    /// Geçersizse veya neredeyse tam görsel ise `None` döner.
    pub fn sanitize(self) -> Option<Self> {
        if !self.x.is_finite()
            || !self.y.is_finite()
            || !self.width.is_finite()
            || !self.height.is_finite()
        {
            return None;
        }
        let x = self.x.clamp(0.0, 0.99);
        let y = self.y.clamp(0.0, 0.99);
        let width = self.width.clamp(0.01, 1.0 - x);
        let height = self.height.clamp(0.01, 1.0 - y);
        if x <= 1e-4 && y <= 1e-4 && width >= 0.9999 && height >= 0.9999 {
            return None;
        }
        Some(Self { x, y, width, height })
    }

    pub fn cache_key(opt: Option<Self>) -> String {
        match opt.and_then(|c| c.sanitize()) {
            Some(c) => format!("{:.4},{:.4},{:.4},{:.4}", c.x, c.y, c.width, c.height),
            None => "full".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BoundsMm {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSummary {
    pub line_count: usize,
    pub shape_count: usize,
    pub cut_distance_mm: f64,
    pub travel_distance_mm: f64,
    pub estimated_duration_sec: f64,
    #[serde(default)]
    pub cut_duration_sec: f64,
    #[serde(default)]
    pub travel_duration_sec: f64,
    #[serde(default)]
    pub accel_duration_sec: f64,
    pub bounds: BoundsMm,
    pub s_max_used: f64,
    pub sample_head: Vec<String>,
    pub sample_tail: Vec<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct GeneratedJob {
    pub lines: Vec<String>,
    pub summary: JobSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSegment {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub power: u8,
    pub end_time_sec: f32,
    #[serde(default)]
    pub z_depth: f32,
    #[serde(default)]
    pub gcode_line: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobPreviewPayload {
    pub summary: JobSummary,
    pub segments: Vec<PreviewSegment>,
    pub work_width_mm: f64,
    pub work_height_mm: f64,
    pub downsampled: bool,
    #[serde(default = "default_machine_origin")]
    pub machine_origin: String,
    #[serde(default)]
    pub job_offset_mm: [f64; 2],
}

fn rotate_point_ccw(px: f64, py: f64, cx: f64, cy: f64, deg: f64) -> [f64; 2] {
    let rad = deg.to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let dx = px - cx;
    let dy = py - cy;
    [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

fn origin_flips(origin: &str) -> (bool, bool) {
    match origin.trim() {
        "top_left" => (false, true),
        "bottom_right" => (true, false),
        "top_right" => (true, true),
        _ => (false, false),
    }
}

fn machine_to_canvas_pt(pt: [f64; 2], machine: &MachineConfig) -> [f64; 2] {
    let (flip_x, flip_y) = origin_flips(&machine.machine_origin);
    let x = if flip_x {
        machine.work_width_mm - pt[0]
    } else {
        pt[0]
    };
    let y = if flip_y {
        machine.work_height_mm - pt[1]
    } else {
        pt[1]
    };
    [x, y]
}

fn compute_anchor_point(bounds: &BoundsMm, job_origin: &str) -> [f64; 2] {
    let cx = (bounds.min_x + bounds.max_x) / 2.0;
    let cy = (bounds.min_y + bounds.max_y) / 2.0;
    match job_origin.trim() {
        "bc" => [cx, bounds.min_y],
        "br" => [bounds.max_x, bounds.min_y],
        "ml" => [bounds.min_x, cy],
        "mc" => [cx, cy],
        "mr" => [bounds.max_x, cy],
        "tl" => [bounds.min_x, bounds.max_y],
        "tc" => [cx, bounds.max_y],
        "tr" => [bounds.max_x, bounds.max_y],
        _ => [bounds.min_x, bounds.min_y],
    }
}

fn resolve_start_offset_ext(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    apply_pointer_job_offset: bool,
) -> [f64; 2] {
    let mode = machine.start_from.trim();
    if mode == "absolute" || machine.print_cut_enabled {
        return [0.0, 0.0];
    }

    let mut all_pts: Vec<[f64; 2]> = Vec::new();
    for layer in layers {
        if !layer.output {
            continue;
        }
        for shape in shapes {
            if shape_layer_id(shape) != layer.id {
                continue;
            }
            match shape {
                CanvasShape::Image {
                    x,
                    y,
                    width,
                    height,
                    rotation,
                    ..
                } => {
                    all_pts.extend(rect_corners_rotated(*x, *y, *width, *height, *rotation));
                }
                _ => {
                    for (pts, _) in shape_to_polylines(shape) {
                        all_pts.extend(pts);
                    }
                }
            }
        }
    }

    let Some(bounds) = compute_bounds(&all_pts) else {
        return [0.0, 0.0];
    };
    let anchor = compute_anchor_point(&bounds, &machine.job_origin);
    let mut target_machine = if mode == "user_origin" {
        machine.user_origin_mm
    } else if mode == "current_position" {
        machine.current_pos_mm
    } else {
        return [0.0, 0.0];
    };
    if apply_pointer_job_offset && machine.pointer_offset_enabled {
        if machine.pointer_offset_x_mm.is_finite() {
            target_machine[0] += machine.pointer_offset_x_mm;
        }
        if machine.pointer_offset_y_mm.is_finite() {
            target_machine[1] += machine.pointer_offset_y_mm;
        }
    }
    let target_canvas = machine_to_canvas_pt(target_machine, machine);
    [target_canvas[0] - anchor[0], target_canvas[1] - anchor[1]]
}

fn resolve_start_offset(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
) -> [f64; 2] {
    resolve_start_offset_ext(shapes, layers, machine, true)
}

fn transform_machine_pt_with_offset(
    pt: [f64; 2],
    machine: &MachineConfig,
    offset: [f64; 2],
) -> [f64; 2] {
    let [mut x, mut y] = pt;

    // 1) Print & Cut 2-Nokta Hizalama (rijit veya benzerlik dönüşümü)
    if machine.print_cut_enabled {
        let dp1 = machine.print_cut_design_p1;
        let dp2 = machine.print_cut_design_p2;
        let mp1 = machine.print_cut_machine_p1;
        let mp2 = machine.print_cut_machine_p2;
        let dvx = dp2[0] - dp1[0];
        let dvy = dp2[1] - dp1[1];
        let mvx = mp2[0] - mp1[0];
        let mvy = mp2[1] - mp1[1];
        let d_len = dvx.hypot(dvy);
        let m_len = mvx.hypot(mvy);
        if d_len > 1e-4 && m_len > 1e-4 {
            let theta = mvy.atan2(mvx) - dvy.atan2(dvx);
            let s = if machine.print_cut_scale { m_len / d_len } else { 1.0 };
            let c = theta.cos();
            let si = theta.sin();
            let lx = x - dp1[0];
            let ly = y - dp1[1];
            x = mp1[0] + s * (lx * c - ly * si);
            y = mp1[1] + s * (lx * si + ly * c);
        }
    }

    // 2) Start From / Job Origin ofseti (tuval uzayında)
    x += offset[0];
    y += offset[1];

    // 3) Rotary Axis (Döner Eksen Y ölçekleme)
    if machine.rotary_enabled && machine.rotary_diameter_mm > 1e-3 {
        let circumference = PI * machine.rotary_diameter_mm;
        let y_scale = machine.rotary_mm_per_rotation.max(1.0) / circumference;
        y *= y_scale;
    }

    // 4) Makine Orijin Köşesi (4 köşe yansıtma)
    let (flip_x, flip_y) = origin_flips(&machine.machine_origin);
    if flip_x {
        x = machine.work_width_mm - x;
    }
    if flip_y {
        y = machine.work_height_mm - y;
    }

    [x, y]
}

#[cfg(test)]
fn transform_machine_pt(pt: [f64; 2], machine: &MachineConfig) -> [f64; 2] {
    transform_machine_pt_with_offset(pt, machine, [0.0, 0.0])
}

fn rect_corners_rotated(x: f64, y: f64, width: f64, height: f64, rotation: f64) -> Vec<[f64; 2]> {
    let cx = x + width / 2.0;
    let cy = y + height / 2.0;
    let corners = [
        [x, y],
        [x + width, y],
        [x + width, y + height],
        [x, y + height],
    ];
    corners
        .iter()
        .map(|p| rotate_point_ccw(p[0], p[1], cx, cy, rotation))
        .collect()
}

fn resolve_rect_radii(
    width: f64,
    height: f64,
    corner_radius: f64,
    corner_radii: Option<[f64; 4]>,
) -> [f64; 4] {
    let raw = corner_radii.unwrap_or([corner_radius; 4]);
    let mut r = [
        raw[0].max(0.0), // top_left
        raw[1].max(0.0), // top_right
        raw[2].max(0.0), // bottom_right
        raw[3].max(0.0), // bottom_left
    ];
    let w = width.max(0.0);
    let h = height.max(0.0);
    let mut scale = 1.0_f64;
    let pairs = [
        (r[0] + r[1], w),
        (r[3] + r[2], w),
        (r[0] + r[3], h),
        (r[1] + r[2], h),
    ];
    for (sum, limit) in pairs {
        if sum > limit && sum > 1e-6 {
            scale = scale.min(limit / sum);
        }
    }
    if scale < 1.0 {
        for v in &mut r {
            *v *= scale;
        }
    }
    r
}

fn rect_rounded_corners(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    corner_radius: f64,
    corner_radii: Option<[f64; 4]>,
    rotation: f64,
) -> Vec<[f64; 2]> {
    let [r_tl, r_tr, r_br, r_bl] = resolve_rect_radii(width, height, corner_radius, corner_radii);
    if r_tl <= 1e-4 && r_tr <= 1e-4 && r_br <= 1e-4 && r_bl <= 1e-4 {
        return rect_corners_rotated(x, y, width, height, rotation);
    }

    let cx = x + width / 2.0;
    let cy = y + height / 2.0;
    let segs_per_corner = 8_usize;
    // Makine koordinatı (+Y yukarı) için CCW köşe sırası: br -> tr -> tl -> bl
    let corners = [
        (r_br, x + width - r_br, y + r_br, -std::f64::consts::FRAC_PI_2, [x + width, y]),
        (r_tr, x + width - r_tr, y + height - r_tr, 0.0, [x + width, y + height]),
        (r_tl, x + r_tl, y + height - r_tl, std::f64::consts::FRAC_PI_2, [x, y + height]),
        (r_bl, x + r_bl, y + r_bl, PI, [x, y]),
    ];

    let mut pts = Vec::with_capacity(4 * (segs_per_corner + 1));
    for (r, acx, acy, start_a, sharp) in corners {
        if r <= 1e-4 {
            pts.push(rotate_point_ccw(sharp[0], sharp[1], cx, cy, rotation));
        } else {
            for i in 0..=segs_per_corner {
                let a =
                    start_a + std::f64::consts::FRAC_PI_2 * (i as f64) / (segs_per_corner as f64);
                let px = acx + r * a.cos();
                let py = acy + r * a.sin();
                pts.push(rotate_point_ccw(px, py, cx, cy, rotation));
            }
        }
    }
    pts
}

pub fn shape_to_polylines_with_flags(shape: &CanvasShape) -> Vec<(Vec<[f64; 2]>, bool, bool)> {
    match shape {
        CanvasShape::Rect {
            x,
            y,
            width,
            height,
            rotation,
            corner_radius,
            corner_radii,
            ..
        } => vec![(
            rect_rounded_corners(*x, *y, *width, *height, *corner_radius, *corner_radii, *rotation),
            true,
            false,
        )],
        CanvasShape::Circle {
            x,
            y,
            width,
            height,
            rotation,
            ..
        } => {
            let rx = width / 2.0;
            let ry = height / 2.0;
            let cx = x + rx;
            let cy = y + ry;
            let mut pts = Vec::with_capacity(CIRCLE_SEGMENTS);
            for i in 0..CIRCLE_SEGMENTS {
                let angle = TAU * (i as f64) / (CIRCLE_SEGMENTS as f64);
                let px = cx + rx * angle.cos();
                let py = cy + ry * angle.sin();
                pts.push(rotate_point_ccw(px, py, cx, cy, *rotation));
            }
            vec![(pts, true, false)]
        }
        CanvasShape::Line { x1, y1, x2, y2, .. } => {
            vec![(vec![[*x1, *y1], [*x2, *y2]], false, false)]
        }
        CanvasShape::Vector {
            x,
            y,
            width,
            height,
            rotation,
            orig_width,
            orig_height,
            paths,
            ..
        } => {
            let sx = if *orig_width > 1e-6 {
                width / orig_width
            } else {
                1.0
            };
            let sy = if *orig_height > 1e-6 {
                height / orig_height
            } else {
                1.0
            };
            let cx = x + width / 2.0;
            let cy = y + height / 2.0;
            let mut out = Vec::with_capacity(paths.len());
            for sub in paths {
                if sub.points.len() < 2 {
                    continue;
                }
                let transformed = sub
                    .points
                    .iter()
                    .map(|p| {
                        let tx = x + p[0] * sx;
                        let ty = y + p[1] * sy;
                        if rotation.abs() < 1e-6 {
                            [tx, ty]
                        } else {
                            rotate_point_ccw(tx, ty, cx, cy, *rotation)
                        }
                    })
                    .collect();
                out.push((transformed, sub.closed, sub.custom_start));
            }
            out
        }
        CanvasShape::Image { .. } => Vec::new(),
    }
}

pub fn shape_to_polylines(shape: &CanvasShape) -> Vec<(Vec<[f64; 2]>, bool)> {
    shape_to_polylines_with_flags(shape)
        .into_iter()
        .map(|(pts, closed, _)| (pts, closed))
        .collect()
}

#[cfg(test)]
pub fn shape_to_polyline(shape: &CanvasShape) -> (Vec<[f64; 2]>, bool) {
    shape_to_polylines(shape)
        .into_iter()
        .next()
        .unwrap_or_else(|| (Vec::new(), false))
}

pub fn shape_layer_id(shape: &CanvasShape) -> &str {
    match shape {
        CanvasShape::Rect { layer_id, .. }
        | CanvasShape::Circle { layer_id, .. }
        | CanvasShape::Line { layer_id, .. }
        | CanvasShape::Vector { layer_id, .. }
        | CanvasShape::Image { layer_id, .. } => layer_id,
    }
}

fn shape_group_and_priority(shape: &CanvasShape) -> (Option<&str>, i32) {
    match shape {
        CanvasShape::Rect { group_id, cut_priority, .. }
        | CanvasShape::Circle { group_id, cut_priority, .. }
        | CanvasShape::Line { group_id, cut_priority, .. }
        | CanvasShape::Vector { group_id, cut_priority, .. }
        | CanvasShape::Image { group_id, cut_priority, .. } => (group_id.as_deref(), *cut_priority),
    }
}

fn shape_id_power_tabs(shape: &CanvasShape) -> (&str, f64, &[[f64; 2]]) {
    match shape {
        CanvasShape::Rect { id, power_scale, manual_tabs, .. }
        | CanvasShape::Circle { id, power_scale, manual_tabs, .. }
        | CanvasShape::Line { id, power_scale, manual_tabs, .. }
        | CanvasShape::Vector { id, power_scale, manual_tabs, .. } => {
            let ps = if power_scale.is_finite() {
                power_scale.clamp(1.0, 100.0)
            } else {
                100.0
            };
            (id.as_str(), ps, manual_tabs.as_slice())
        }
        CanvasShape::Image { id, .. } => (id.as_str(), 100.0, &[]),
    }
}

#[derive(Clone)]
struct LayerPolyItem {
    pts: Vec<[f64; 2]>,
    closed: bool,
    custom_start: bool,
    shape_id: String,
    group_id: Option<String>,
    cut_priority: i32,
    power_scale: f64,
    manual_tabs: Vec<[f64; 2]>,
}

fn sub_layer_to_config(base: &LayerConfig, sub: &SubLayerConfig) -> LayerConfig {
    LayerConfig {
        mode: sub.mode.clone(),
        speed_mm_min: sub.speed_mm_min,
        power_percent: sub.power_percent,
        passes: sub.passes,
        line_interval_mm: sub.line_interval_mm,
        fill_angle_deg: sub.fill_angle_deg,
        cross_hatch: sub.cross_hatch,
        fill_overscan_mm: sub.fill_overscan_mm,
        kerf_offset_mm: sub.kerf_offset_mm,
        air_assist: sub.air_assist,
        constant_power: sub.constant_power,
        z_step_per_pass_mm: sub.z_step_per_pass_mm,
        perforation_enabled: sub.perforation_enabled,
        perforation_cut_mm: sub.perforation_cut_mm,
        perforation_skip_mm: sub.perforation_skip_mm,
        sub_layers: Vec::new(),
        ..base.clone()
    }
}

/// Segment `[a, b]` üzerindeki manuel sekme (köprü) `S0` boşluk aralıklarını `[s0, s1]` döndürür.
fn manual_tab_intervals_on_segment(
    a: [f64; 2],
    b: [f64; 2],
    manual_tabs: &[[f64; 2]],
    tab_size_mm: f64,
) -> Vec<(f64, f64)> {
    if manual_tabs.is_empty() || tab_size_mm <= 0.05 {
        return Vec::new();
    }
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let len = dx.hypot(dy);
    if len < 1e-6 {
        return Vec::new();
    }
    let ux = dx / len;
    let uy = dy / len;
    let half = tab_size_mm * 0.5;
    let hit_tol = (tab_size_mm * 0.75).max(0.8);

    let mut raw: Vec<(f64, f64)> = Vec::new();
    for &[tx, ty] in manual_tabs {
        let px = tx - a[0];
        let py = ty - a[1];
        let proj = px * ux + py * uy;
        if proj < -half || proj > len + half {
            continue;
        }
        let clamped_proj = proj.clamp(0.0, len);
        let cx = a[0] + ux * clamped_proj;
        let cy = a[1] + uy * clamped_proj;
        if (tx - cx).hypot(ty - cy) <= hit_tol {
            let s0 = (proj - half).clamp(0.0, len);
            let s1 = (proj + half).clamp(0.0, len);
            if s1 - s0 > 1e-4 {
                raw.push((s0, s1));
            }
        }
    }
    if raw.is_empty() {
        return raw;
    }
    raw.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<(f64, f64)> = Vec::with_capacity(raw.len());
    for (s0, s1) in raw {
        if let Some(last) = merged.last_mut() {
            if s0 <= last.1 + 1e-4 {
                last.1 = last.1.max(s1);
                continue;
            }
        }
        merged.push((s0, s1));
    }
    merged
}

#[inline]
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

#[inline]
fn dist_sq(a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    dx * dx + dy * dy
}

#[inline]
fn point_to_bbox_dist_sq(p: [f64; 2], bb: (f64, f64, f64, f64)) -> f64 {
    let dx = (bb.0 - p[0]).max(0.0).max(p[0] - bb.2);
    let dy = (bb.1 - p[1]).max(0.0).max(p[1] - bb.3);
    dx * dx + dy * dy
}

fn signed_area(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    let mut sum = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

pub fn scale_power_to_s(power_percent: f64, s_max: f64) -> u32 {
    let clamped_pct = power_percent.clamp(0.0, 100.0);
    let safe_max = if s_max.is_finite() && s_max > 0.0 {
        s_max
    } else {
        1000.0
    };
    ((clamped_pct / 100.0) * safe_max).round() as u32
}

pub fn compute_bounds(points: &[[f64; 2]]) -> Option<BoundsMm> {
    let first = points.first()?;
    let mut min_x = first[0];
    let mut max_x = first[0];
    let mut min_y = first[1];
    let mut max_y = first[1];
    for p in &points[1..] {
        min_x = min_x.min(p[0]);
        max_x = max_x.max(p[0]);
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    Some(BoundsMm {
        min_x,
        min_y,
        max_x,
        max_y,
    })
}

fn update_bounds(bounds: &mut Option<BoundsMm>, pt: [f64; 2]) {
    match bounds {
        Some(b) => {
            b.min_x = b.min_x.min(pt[0]);
            b.max_x = b.max_x.max(pt[0]);
            b.min_y = b.min_y.min(pt[1]);
            b.max_y = b.max_y.max(pt[1]);
        }
        None => {
            *bounds = Some(BoundsMm {
                min_x: pt[0],
                max_x: pt[0],
                min_y: pt[1],
                max_y: pt[1],
            });
        }
    }
}

fn order_polylines_nearest_neighbor(
    polylines: Vec<(Vec<[f64; 2]>, bool, bool)>,
    start_pos: [f64; 2],
    preserve_start_node: bool,
) -> Vec<(Vec<[f64; 2]>, bool)> {
    type PolylineEntry = (Vec<[f64; 2]>, bool, bool);
    type PolylineWithBBox = (PolylineEntry, (f64, f64, f64, f64));
    let mut items: Vec<PolylineWithBBox> = polylines
        .into_iter()
        .map(|entry| {
            let bb = poly_bbox(&entry.0);
            (entry, bb)
        })
        .collect();
    let mut ordered = Vec::with_capacity(items.len());
    let mut cur = start_pos;

    while !items.is_empty() {
        let mut best_idx = 0;
        let mut best_dist_sq = f64::INFINITY;
        let mut best_reverse = false;
        let mut best_rotate = 0_usize;

        for (idx, ((pts, closed, custom_start), bb)) in items.iter().enumerate() {
            if pts.is_empty() {
                continue;
            }
            if point_to_bbox_dist_sq(cur, *bb) >= best_dist_sq {
                continue;
            }
            let lock_start = preserve_start_node || *custom_start;
            if lock_start {
                let d2 = dist_sq(cur, pts[0]);
                if d2 < best_dist_sq {
                    best_dist_sq = d2;
                    best_idx = idx;
                    best_reverse = false;
                    best_rotate = 0;
                }
            } else if *closed {
                for (v_idx, &pt) in pts.iter().enumerate() {
                    let d2 = dist_sq(cur, pt);
                    if d2 < best_dist_sq {
                        best_dist_sq = d2;
                        best_idx = idx;
                        best_reverse = false;
                        best_rotate = v_idx;
                    }
                }
            } else {
                let d_start = dist_sq(cur, pts[0]);
                if d_start < best_dist_sq {
                    best_dist_sq = d_start;
                    best_idx = idx;
                    best_reverse = false;
                    best_rotate = 0;
                }
                let d_end = dist_sq(cur, pts[pts.len() - 1]);
                if d_end < best_dist_sq {
                    best_dist_sq = d_end;
                    best_idx = idx;
                    best_reverse = true;
                    best_rotate = 0;
                }
            }
        }

        let ((mut chosen_pts, closed, custom_start), _) = items.swap_remove(best_idx);
        let lock_start = preserve_start_node || custom_start;
        if !lock_start {
            if closed && best_rotate > 0 {
                chosen_pts.rotate_left(best_rotate);
            } else if !closed && best_reverse {
                chosen_pts.reverse();
            }
        }
        cur = if closed {
            chosen_pts[0]
        } else {
            chosen_pts[chosen_pts.len() - 1]
        };
        ordered.push((chosen_pts, closed));
    }

    ordered
}

/// Hız tablosundan doğrusal enterpolasyonla çift yönlü tarama satır kaymasını (mm) hesaplar.
fn interpolate_scanning_offset(offsets: &[ScanningOffsetEntry], speed_mm_min: f64) -> f64 {
    let mut valid: Vec<(f64, f64)> = offsets
        .iter()
        .filter(|e| e.speed_mm_min.is_finite() && e.speed_mm_min >= 0.0 && e.line_shift_mm.is_finite())
        .map(|e| (e.speed_mm_min, e.line_shift_mm))
        .collect();
    if valid.is_empty() {
        return 0.0;
    }
    valid.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    if speed_mm_min <= valid[0].0 {
        return valid[0].1;
    }
    if speed_mm_min >= valid[valid.len() - 1].0 {
        return valid[valid.len() - 1].1;
    }
    for w in valid.windows(2) {
        let (s0, o0) = w[0];
        let (s1, o1) = w[1];
        if speed_mm_min >= s0 && speed_mm_min <= s1 {
            let span = s1 - s0;
            if span <= 1e-6 {
                return o0;
            }
            let t = (speed_mm_min - s0) / span;
            return o0 + t * (o1 - o0);
        }
    }
    0.0
}

fn poly_bbox(pts: &[[f64; 2]]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[x, y] in pts {
        if x < min_x { min_x = x; }
        if y < min_y { min_y = y; }
        if x > max_x { max_x = x; }
        if y > max_y { max_y = y; }
    }
    (min_x, min_y, max_x, max_y)
}

fn point_in_polygon(pt: [f64; 2], poly: &[[f64; 2]]) -> bool {
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let [px, py] = pt;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let [xi, yi] = poly[i];
        let [xj, yj] = poly[j];
        let intersects = ((yi > py) != (yj > py))
            && (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-18) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn compute_nesting_depths(polylines: &[(Vec<[f64; 2]>, bool, bool)]) -> Vec<usize> {
    let n = polylines.len();
    let bboxes: Vec<(f64, f64, f64, f64)> = polylines.iter().map(|(p, _, _)| poly_bbox(p)).collect();
    let areas: Vec<f64> = polylines
        .iter()
        .map(|(p, closed, _)| if *closed && p.len() >= 3 { signed_area(p).abs() } else { 0.0 })
        .collect();
    let mut depths = vec![0_usize; n];

    for i in 0..n {
        let (pts_i, closed_i, _) = &polylines[i];
        if !*closed_i || pts_i.len() < 3 {
            continue;
        }
        let sample = pts_i[0];
        let sample_alt = if pts_i.len() >= 3 {
            [
                (pts_i[0][0] + pts_i[1][0] + pts_i[2][0]) / 3.0,
                (pts_i[0][1] + pts_i[1][1] + pts_i[2][1]) / 3.0,
            ]
        } else {
            sample
        };
        let (i_min_x, i_min_y, i_max_x, i_max_y) = bboxes[i];
        let mut depth = 0_usize;
        for j in 0..n {
            if i == j {
                continue;
            }
            let (pts_j, closed_j, _) = &polylines[j];
            if !*closed_j || pts_j.len() < 3 || areas[j] <= areas[i] + 1e-4 {
                continue;
            }
            let (j_min_x, j_min_y, j_max_x, j_max_y) = bboxes[j];
            if i_min_x < j_min_x - 1e-3
                || i_max_x > j_max_x + 1e-3
                || i_min_y < j_min_y - 1e-3
                || i_max_y > j_max_y + 1e-3
            {
                continue;
            }
            if point_in_polygon(sample, pts_j) || point_in_polygon(sample_alt, pts_j) {
                depth += 1;
            }
        }
        depths[i] = depth;
    }

    depths
}

/// Çakışan/yinelenen çizgi segmentlerini yönsüz toleransla tekilleştirir.
/// Hiç segmenti silinmeyen yollar `closed` ve `custom_start` bilgisini korur.
fn remove_overlapping_segments(
    polylines: Vec<(Vec<[f64; 2]>, bool, bool)>,
    tol: f64,
) -> Vec<(Vec<[f64; 2]>, bool, bool)> {
    let eff_tol = tol.clamp(0.005, 1.0);
    let tol_sq = eff_tol * eff_tol;
    let cell_size = (eff_tol * 4.0).max(0.5);
    let inv_cell = 1.0 / cell_size;
    let mut kept_segs: Vec<([f64; 2], [f64; 2])> = Vec::new();
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let mut out: Vec<(Vec<[f64; 2]>, bool, bool)> = Vec::with_capacity(polylines.len());

    let cell_of = |a: [f64; 2], b: [f64; 2]| -> (i64, i64) {
        let mx = (a[0] + b[0]) * 0.5;
        let my = (a[1] + b[1]) * 0.5;
        ((mx * inv_cell).floor() as i64, (my * inv_cell).floor() as i64)
    };

    let is_dup = |a: [f64; 2],
                  b: [f64; 2],
                  cell: (i64, i64),
                  existing: &[([f64; 2], [f64; 2])],
                  grid: &HashMap<(i64, i64), Vec<usize>>|
     -> bool {
        for ox in -1..=1 {
            for oy in -1..=1 {
                if let Some(bucket) = grid.get(&(cell.0 + ox, cell.1 + oy)) {
                    for &idx in bucket {
                        let (ea, eb) = existing[idx];
                        if (dist_sq(a, ea) <= tol_sq && dist_sq(b, eb) <= tol_sq)
                            || (dist_sq(a, eb) <= tol_sq && dist_sq(b, ea) <= tol_sq)
                        {
                            return true;
                        }
                    }
                }
            }
        }
        false
    };

    for (pts, closed, custom_start) in polylines {
        if pts.len() < 2 {
            continue;
        }
        let seg_count = if closed { pts.len() } else { pts.len() - 1 };
        let mut keep_flags = Vec::with_capacity(seg_count);
        let mut dropped_any = false;

        for i in 0..seg_count {
            let a = pts[i];
            let b = pts[(i + 1) % pts.len()];
            if dist_sq(a, b) < 1e-12 {
                keep_flags.push(false);
                continue;
            }
            let cell = cell_of(a, b);
            if is_dup(a, b, cell, &kept_segs, &grid) {
                keep_flags.push(false);
                dropped_any = true;
            } else {
                let idx = kept_segs.len();
                kept_segs.push((a, b));
                grid.entry(cell).or_default().push(idx);
                keep_flags.push(true);
            }
        }

        if !dropped_any {
            out.push((pts, closed, custom_start));
            continue;
        }

        // Silinen segmentlerden sonra kalan bitişik zincirleri açık yol olarak çıkar
        let mut cur_chain: Vec<[f64; 2]> = Vec::new();
        for (i, &keep) in keep_flags.iter().enumerate() {
            if keep {
                let a = pts[i];
                let b = pts[(i + 1) % pts.len()];
                if cur_chain.is_empty() {
                    cur_chain.push(a);
                }
                cur_chain.push(b);
            } else if cur_chain.len() >= 2 {
                out.push((std::mem::take(&mut cur_chain), false, false));
            } else {
                cur_chain.clear();
            }
        }
        if cur_chain.len() >= 2 {
            out.push((cur_chain, false, false));
        }
    }

    out
}

fn order_polylines_optimized(
    mut polylines: Vec<(Vec<[f64; 2]>, bool, bool)>,
    start_pos: [f64; 2],
    preserve_start_node: bool,
    opt: &OptimizationConfig,
) -> Vec<(Vec<[f64; 2]>, bool)> {
    if polylines.is_empty() {
        return Vec::new();
    }

    if opt.hide_backlash {
        for (pts, closed, custom_start) in &mut polylines {
            if *closed && !*custom_start && !preserve_start_node && pts.len() >= 3 {
                let area = signed_area(pts);
                if area < 0.0 {
                    pts.reverse();
                }
                let mut best = 0_usize;
                for i in 1..pts.len() {
                    if pts[i][1] < pts[best][1] - 1e-6
                        || ((pts[i][1] - pts[best][1]).abs() <= 1e-6 && pts[i][0] < pts[best][0])
                    {
                        best = i;
                    }
                }
                if best > 0 {
                    pts.rotate_left(best);
                }
            }
        }
    }

    if !opt.cut_inner_first {
        if opt.reduce_travel {
            return order_polylines_nearest_neighbor(polylines, start_pos, preserve_start_node);
        }
        return polylines.into_iter().map(|(pts, c, _)| (pts, c)).collect();
    }

    let depths = compute_nesting_depths(&polylines);
    let max_depth = depths.iter().copied().max().unwrap_or(0);
    if max_depth == 0 {
        if opt.reduce_travel {
            return order_polylines_nearest_neighbor(polylines, start_pos, preserve_start_node);
        }
        return polylines.into_iter().map(|(pts, c, _)| (pts, c)).collect();
    }

    type PolylineEntry = (Vec<[f64; 2]>, bool, bool);
    let mut buckets: Vec<Vec<PolylineEntry>> = vec![Vec::new(); max_depth + 1];
    for (item, depth) in polylines.into_iter().zip(depths) {
        let bucket_idx = if !item.1 && max_depth > 0 { 1.min(max_depth) } else { depth };
        buckets[bucket_idx].push(item);
    }

    let mut ordered: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
    let mut cur = start_pos;
    for d in (0..=max_depth).rev() {
        let bucket = std::mem::take(&mut buckets[d]);
        if bucket.is_empty() {
            continue;
        }
        let chunk = if opt.reduce_travel {
            order_polylines_nearest_neighbor(bucket, cur, preserve_start_node)
        } else {
            bucket.into_iter().map(|(pts, c, _)| (pts, c)).collect()
        };
        if let Some((last_pts, last_closed)) = chunk.last() {
            if !last_pts.is_empty() {
                cur = if *last_closed {
                    last_pts[0]
                } else {
                    last_pts[last_pts.len() - 1]
                };
            }
        }
        ordered.extend(chunk);
    }

    ordered
}

/// Andrew's Monotone Chain dışbükey zarf (Convex Hull) algoritması.
fn compute_convex_hull(mut pts: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if pts.len() <= 2 {
        return pts;
    }
    pts.sort_by(|a, b| {
        a[0].partial_cmp(&b[0])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a[1].partial_cmp(&b[1]).unwrap_or(std::cmp::Ordering::Equal))
    });
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-6 && (a[1] - b[1]).abs() < 1e-6);
    if pts.len() <= 2 {
        return pts;
    }

    let cross = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| -> f64 {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };

    let mut lower: Vec<[f64; 2]> = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }

    let mut upper: Vec<[f64; 2]> = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }

    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// `Fill` modu: `i_overlay` birleşimi (delikler korunur) üzerinde açılı çift yönlü scanline satırları.
/// Her iç vektör aynı tarama satırındaki (sol→sağ veya sağ→sol sıralı) segment çiftlerini içerir.
fn generate_fill_scanline_rows(
    polylines: &[(Vec<[f64; 2]>, bool)],
    interval_mm: f64,
    angle_deg: f64,
    cross_hatch: bool,
    line_shift_mm: f64,
) -> Vec<Vec<([f64; 2], [f64; 2])>> {
    let closed_shapes: Vec<Vec<Vec<[f64; 2]>>> = polylines
        .iter()
        .filter(|(pts, closed)| *closed && pts.len() >= 3)
        .map(|(pts, _)| vec![pts.clone()])
        .collect();
    if closed_shapes.is_empty() {
        return Vec::new();
    }

    let empty: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    let unified = closed_shapes.overlay(&empty, OverlayRule::Union, FillRule::EvenOdd);
    let step = interval_mm.max(0.05);
    let angles = if cross_hatch {
        vec![angle_deg, angle_deg + 90.0]
    } else {
        vec![angle_deg]
    };

    let mut rows = Vec::new();

    for ang in angles {
        let rad = (-ang).to_radians();
        let cos = rad.cos();
        let sin = rad.sin();
        let rcos = (-rad).cos();
        let rsin = (-rad).sin();

        let rot_shapes: Vec<Vec<Vec<[f64; 2]>>> = unified
            .iter()
            .map(|sh| {
                sh.iter()
                    .map(|c| {
                        c.iter()
                            .map(|&[x, y]| [x * cos - y * sin, x * sin + y * cos])
                            .collect()
                    })
                    .collect()
            })
            .collect();

        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for sh in &rot_shapes {
            for c in sh {
                for &[_x, y] in c {
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        if !min_y.is_finite() || !max_y.is_finite() || max_y <= min_y {
            continue;
        }

        #[derive(Clone, Copy)]
        struct ScanEdge {
            y_lo: f64,
            y_hi: f64,
            x_lo: f64,
            slope: f64,
        }

        let mut edges: Vec<ScanEdge> = Vec::new();
        for sh in &rot_shapes {
            for c in sh {
                let n = c.len();
                for i in 0..n {
                    let a = c[i];
                    let b = c[(i + 1) % n];
                    let dy = b[1] - a[1];
                    if dy.abs() <= 1e-9 {
                        continue;
                    }
                    if a[1] < b[1] {
                        edges.push(ScanEdge {
                            y_lo: a[1],
                            y_hi: b[1],
                            x_lo: a[0],
                            slope: (b[0] - a[0]) / dy,
                        });
                    } else {
                        edges.push(ScanEdge {
                            y_lo: b[1],
                            y_hi: a[1],
                            x_lo: b[0],
                            slope: (a[0] - b[0]) / (-dy),
                        });
                    }
                }
            }
        }
        edges.sort_unstable_by(|e1, e2| e1.y_lo.total_cmp(&e2.y_lo));

        let mut y = min_y + step * 0.5;
        let mut left_to_right = true;
        let mut xs: Vec<f64> = Vec::new();
        let mut active: Vec<ScanEdge> = Vec::new();
        let mut next_edge = 0_usize;

        while y < max_y && rows.len() < 25_000 {
            while next_edge < edges.len() && edges[next_edge].y_lo < y {
                let e = edges[next_edge];
                if e.y_hi >= y {
                    active.push(e);
                }
                next_edge += 1;
            }
            active.retain(|e| e.y_hi >= y);

            xs.clear();
            for e in &active {
                xs.push(e.x_lo + (y - e.y_lo) * e.slope);
            }
            xs.sort_unstable_by(|a, b| a.total_cmp(b));

            let mut pairs = Vec::new();
            let mut idx = 0;
            while idx + 1 < xs.len() {
                if xs[idx + 1] - xs[idx] > 0.02 {
                    pairs.push((xs[idx], xs[idx + 1]));
                }
                idx += 2;
            }
            if !left_to_right {
                pairs.reverse();
            }
            if !pairs.is_empty() {
                let mut row = Vec::with_capacity(pairs.len());
                for (x1, x2) in pairs {
                    let shift = if left_to_right { line_shift_mm } else { -line_shift_mm };
                    let p1 = if left_to_right { [x1 + shift, y] } else { [x2 + shift, y] };
                    let p2 = if left_to_right { [x2 + shift, y] } else { [x1 + shift, y] };
                    let rp1 = [p1[0] * rcos - p1[1] * rsin, p1[0] * rsin + p1[1] * rcos];
                    let rp2 = [p2[0] * rcos - p2[1] * rsin, p2[0] * rsin + p2[1] * rcos];
                    row.push((rp1, rp2));
                }
                rows.push(row);
            }

            left_to_right = !left_to_right;
            y += step;
        }
    }

    rows
}

/// `Fill` modu düzleştirilmiş segment listesi (mevcut yardımcı API ve test uyumluluğu için).
#[cfg(test)]
fn generate_fill_scanlines(
    polylines: &[(Vec<[f64; 2]>, bool)],
    interval_mm: f64,
    angle_deg: f64,
    cross_hatch: bool,
    line_shift_mm: f64,
) -> Vec<(Vec<[f64; 2]>, bool)> {
    generate_fill_scanline_rows(polylines, interval_mm, angle_deg, cross_hatch, line_shift_mm)
        .into_iter()
        .flatten()
        .map(|(rp1, rp2)| (vec![rp1, rp2], false))
        .collect()
}

type OffsetFillContours = Vec<(Vec<[f64; 2]>, bool)>;

/// `Offset Fill` modu: `i_overlay` ile içe doğru eşmerkezli halkalar.
fn generate_offset_fill_contours(
    polylines: &[(Vec<[f64; 2]>, bool)],
    interval_mm: f64,
    cancel: Option<&AtomicBool>,
    started: Instant,
) -> Result<OffsetFillContours, String> {
    type ContourRings = Vec<Vec<Vec<[f64; 2]>>>;
    let closed_shapes: ContourRings = polylines
        .iter()
        .filter(|(pts, closed)| *closed && pts.len() >= 3)
        .map(|(pts, _)| vec![decimate_closed_ring(pts, 0.04)])
        .collect();
    if closed_shapes.is_empty() {
        return Ok(Vec::new());
    }

    let step = interval_mm.max(0.05);
    let empty: ContourRings = Vec::new();
    let mut current = closed_shapes.overlay(&empty, OverlayRule::Union, FillRule::EvenOdd);
    let mut out = Vec::new();
    let mut total_pts = 0_usize;
    let offset_started = Instant::now();

    for ring in 0..120 {
        check_job_cancel(cancel, started)?;
        if current.is_empty()
            || total_pts >= 250_000
            || offset_started.elapsed() > Duration::from_secs(10)
        {
            break;
        }
        if ring > 0 {
            for sh in &current {
                for c in sh {
                    if c.len() >= 3 {
                        total_pts += c.len();
                        out.push((c.clone(), true));
                    }
                }
            }
        }
        let style = OutlineStyle::new(-step).line_join(LineJoin::Round(0.25));
        let next_raw = current.outline(&style);
        if next_raw.is_empty() {
            break;
        }
        let next: Vec<Vec<Vec<[f64; 2]>>> = next_raw
            .into_iter()
            .map(|sh| {
                sh.into_iter()
                    .filter(|c| c.len() >= 3)
                    .map(|c| decimate_closed_ring(&c, 0.04))
                    .collect()
            })
            .filter(|sh: &Vec<Vec<[f64; 2]>>| !sh.is_empty())
            .collect();
        if next.is_empty() {
            break;
        }
        if ring == 0 {
            // İlk halka da dahil et
            for sh in &next {
                for c in sh {
                    if c.len() >= 3 {
                        total_pts += c.len();
                        out.push((c.clone(), true));
                    }
                }
            }
            let style2 = OutlineStyle::new(-step).line_join(LineJoin::Round(0.25));
            let after_raw = next.outline(&style2);
            current = after_raw
                .into_iter()
                .map(|sh| {
                    sh.into_iter()
                        .filter(|c| c.len() >= 3)
                        .map(|c| decimate_closed_ring(&c, 0.04))
                        .collect()
                })
                .filter(|sh: &Vec<Vec<[f64; 2]>>| !sh.is_empty())
                .collect();
            continue;
        }
        current = next;
    }

    Ok(out)
}

/// Kapalı yol üzerinde periyodik tutma köprüleri (Tabs / Bridges) üreterek `G1 S0` / `G1 S{s_val}` yazar.
#[allow(clippy::too_many_arguments)]
fn emit_path_with_tabs_and_options(
    pts: &[[f64; 2]],
    closed: bool,
    layer: &LayerConfig,
    speed: f64,
    s_val: u32,
    preview_power: u8,
    manual_tabs: &[[f64; 2]],
    machine: &MachineConfig,
    offset: [f64; 2],
    lines: &mut Vec<String>,
    tracker: &mut MotionTracker,
) {
    if pts.len() < 2 {
        return;
    }

    let mut path_pts: Vec<[f64; 2]> = pts.to_vec();
    if closed {
        path_pts.push(pts[0]);
    }

    // Lead-In hesapla (doğrusal veya teğetsel 90° yay)
    let area_hint = if closed { signed_area(pts) } else { 0.0 };
    let ext_normal = |t: [f64; 2]| -> [f64; 2] {
        if closed && area_hint > 0.0 {
            [t[1], -t[0]] // CCW dış kontur -> sağ normal
        } else {
            [-t[1], t[0]]
        }
    };

    let lead_in_arc_pts: Vec<[f64; 2]> = if layer.lead_in_type == "arc"
        && layer.lead_in_mm > 0.05
        && path_pts.len() >= 2
    {
        let p0 = path_pts[0];
        let p1 = path_pts[1];
        let d = dist(p0, p1);
        if d > 1e-6 {
            let r = layer.lead_in_mm;
            let t = [(p1[0] - p0[0]) / d, (p1[1] - p0[1]) / d];
            let n = ext_normal(t);
            let center = [p0[0] + n[0] * r, p0[1] + n[1] * r];
            let a_end = (p0[1] - center[1]).atan2(p0[0] - center[0]);
            let a_start = (-t[1]).atan2(-t[0]);
            let mut sweep = a_end - a_start;
            if sweep.is_finite() {
                let mut sg = 0_usize;
                while sweep > PI && sg < 16 {
                    sweep -= 2.0 * PI;
                    sg += 1;
                }
                while sweep < -PI && sg < 32 {
                    sweep += 2.0 * PI;
                    sg += 1;
                }
            } else {
                sweep = 0.0;
            }
            let steps = 8_usize;
            (0..=steps)
                .map(|k| {
                    let ang = a_start + sweep * (k as f64 / steps as f64);
                    [center[0] + r * ang.cos(), center[1] + r * ang.sin()]
                })
                .collect()
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    let lead_in_pt = if !lead_in_arc_pts.is_empty() {
        Some(lead_in_arc_pts[0])
    } else if layer.lead_in_mm > 0.01 && path_pts.len() >= 2 {
        let p0 = path_pts[0];
        let p1 = path_pts[1];
        let dir_ang = (p1[1] - p0[1]).atan2(p1[0] - p0[0]);
        let in_ang = dir_ang + (PI - layer.lead_angle_deg.to_radians());
        Some([
            p0[0] + layer.lead_in_mm * in_ang.cos(),
            p0[1] + layer.lead_in_mm * in_ang.sin(),
        ])
    } else {
        None
    };

    let s_max = machine.s_max.max(1.0);
    let tab_s_val = if layer.tab_power_percent > 0.01 {
        scale_power_to_s(layer.tab_power_percent.clamp(0.0, 100.0), s_max)
    } else {
        0
    };
    let tab_prev_power = if tab_s_val == 0 {
        0
    } else {
        (((tab_s_val as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
    };

    let first_target =
        transform_machine_pt_with_offset(lead_in_pt.unwrap_or(path_pts[0]), machine, offset);
    lines.push(format!("G0 X{:.3} Y{:.3}", first_target[0], first_target[1]));
    tracker.set_gcode_line(lines.len());
    tracker.record_move(first_target, tracker.rapid_feed(), true, 0);

    let mut wrote_header = false;
    let emit_cut = |pt: [f64; 2],
                    s_use: u32,
                    pwr: u8,
                    wrote_header: &mut bool,
                    lines: &mut Vec<String>,
                    tracker: &mut MotionTracker| {
        let mp = transform_machine_pt_with_offset(pt, machine, offset);
        if !*wrote_header {
            lines.push(format!("G1 X{:.3} Y{:.3} S{s_use} F{speed:.0}", mp[0], mp[1]));
            *wrote_header = true;
        } else {
            lines.push(format!("G1 X{:.3} Y{:.3} S{s_use}", mp[0], mp[1]));
        }
        tracker.set_gcode_line(lines.len());
        tracker.record_move(mp, speed, false, pwr);
    };

    if !lead_in_arc_pts.is_empty() {
        for &lp in lead_in_arc_pts.iter().skip(1) {
            emit_cut(lp, s_val, preview_power, &mut wrote_header, lines, tracker);
        }
    } else if lead_in_pt.is_some() {
        emit_cut(path_pts[0], s_val, preview_power, &mut wrote_header, lines, tracker);
    }

    let tabs_active = layer.tabs_enabled && closed && layer.tab_spacing_mm > 1.0 && layer.tab_size_mm > 0.05;
    let has_manual_tabs = !manual_tabs.is_empty() && layer.tab_size_mm > 0.05;
    let perf_active = !tabs_active
        && !has_manual_tabs
        && layer.perforation_enabled
        && layer.perforation_cut_mm > 0.05
        && layer.perforation_skip_mm > 0.05;

    // Gerçek G2 / G3 yay uydurma yolu (sekme/perforasyon yok & doğrusal ölçek bozulması yok)
    let use_arc_fit = !tabs_active
        && !has_manual_tabs
        && !perf_active
        && machine.enable_arc_fitting
        && !machine.rotary_enabled
        && !machine.print_cut_enabled
        && path_pts.len() >= 4;

    if use_arc_fit {
        let machine_pts: Vec<[f64; 2]> = path_pts
            .iter()
            .map(|&p| transform_machine_pt_with_offset(p, machine, offset))
            .collect();
        let prims = fit_arcs_to_polyline(&machine_pts, machine.arc_tolerance_mm.clamp(0.01, 0.5));
        let mut cur = machine_pts[0];
        for prim in prims {
            match prim {
                PathPrimitive::Line { to } => {
                    if !wrote_header {
                        lines.push(format!("G1 X{:.3} Y{:.3} S{s_val} F{speed:.0}", to[0], to[1]));
                        wrote_header = true;
                    } else {
                        lines.push(format!("G1 X{:.3} Y{:.3} S{s_val}", to[0], to[1]));
                    }
                    tracker.set_gcode_line(lines.len());
                    tracker.record_move(to, speed, false, preview_power);
                    cur = to;
                }
                PathPrimitive::Arc { to, center, radius, cw } => {
                    let cmd = if cw { "G2" } else { "G3" };
                    let ii = center[0] - cur[0];
                    let jj = center[1] - cur[1];
                    if !wrote_header {
                        lines.push(format!(
                            "{cmd} X{:.3} Y{:.3} I{:.3} J{:.3} S{s_val} F{speed:.0}",
                            to[0], to[1], ii, jj
                        ));
                        wrote_header = true;
                    } else {
                        lines.push(format!(
                            "{cmd} X{:.3} Y{:.3} I{:.3} J{:.3} S{s_val}",
                            to[0], to[1], ii, jj
                        ));
                    }
                    tracker.set_gcode_line(lines.len());
                    for sp in sample_arc_points(cur, to, center, radius, cw, 0.15) {
                        tracker.record_move(sp, speed, false, preview_power);
                    }
                    cur = to;
                }
            }
        }
    } else {
        // Keskin köşe mesafelerini önceden hesapla (Smart Tabs köşe koruması için)
        let mut total_path_len = 0.0_f64;
        let mut corner_dists: Vec<f64> = Vec::new();
        if tabs_active && layer.tab_exclude_corners && path_pts.len() >= 3 {
            let cos_thresh = 35.0_f64.to_radians().cos();
            let mut cum = 0.0_f64;
            let seg_cnt = path_pts.len() - 1;
            for idx in 0..seg_cnt {
                let d_cur = dist(path_pts[idx], path_pts[idx + 1]);
                if idx > 0 {
                    let a = path_pts[idx - 1];
                    let b = path_pts[idx];
                    let c = path_pts[idx + 1];
                    let l1 = dist(a, b);
                    let l2 = dist(b, c);
                    if l1 > 1e-6 && l2 > 1e-6 {
                        let dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]))
                            / (l1 * l2);
                        if dot < cos_thresh {
                            corner_dists.push(cum);
                        }
                    }
                }
                cum += d_cur;
            }
            total_path_len = cum;
            if closed && seg_cnt >= 2 {
                let a = path_pts[seg_cnt - 1];
                let b = path_pts[0];
                let c = path_pts[1];
                let l1 = dist(a, b);
                let l2 = dist(b, c);
                if l1 > 1e-6 && l2 > 1e-6 {
                    let dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]))
                        / (l1 * l2);
                    if dot < cos_thresh {
                        corner_dists.push(0.0);
                    }
                }
            }
        }
        let corner_guard = (layer.tab_size_mm * 1.25).max(1.5);
        let near_corner = |pos: f64| -> bool {
            if corner_dists.is_empty() || total_path_len <= 1e-6 {
                return false;
            }
            corner_dists.iter().any(|&cd| {
                let raw = (pos - cd).abs();
                raw.min((total_path_len - raw).abs()) < corner_guard
            })
        };

        let mut acc_dist = 0.0_f64;

        for seg in path_pts.windows(2) {
            let a = seg[0];
            let b = seg[1];
            let seg_len = dist(a, b);
            if seg_len < 1e-6 {
                continue;
            }

            if has_manual_tabs {
                let gaps = manual_tab_intervals_on_segment(a, b, manual_tabs, layer.tab_size_mm);
                if gaps.is_empty() {
                    emit_cut(b, s_val, preview_power, &mut wrote_header, lines, tracker);
                } else {
                    let mut cursor = 0.0_f64;
                    for (g0, g1) in gaps {
                        if g0 > cursor + 1e-4 {
                            let t = g0 / seg_len;
                            emit_cut(
                                [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
                                s_val,
                                preview_power,
                                &mut wrote_header,
                                lines,
                                tracker,
                            );
                        }
                        let t_end = g1 / seg_len;
                        emit_cut(
                            [a[0] + t_end * (b[0] - a[0]), a[1] + t_end * (b[1] - a[1])],
                            tab_s_val,
                            tab_prev_power,
                            &mut wrote_header,
                            lines,
                            tracker,
                        );
                        cursor = g1;
                    }
                    if cursor < seg_len - 1e-4 {
                        emit_cut(b, s_val, preview_power, &mut wrote_header, lines, tracker);
                    }
                }
                acc_dist += seg_len;
                continue;
            }

            if !tabs_active && !perf_active {
                emit_cut(b, s_val, preview_power, &mut wrote_header, lines, tracker);
                continue;
            }
            let (cycle_len, on_len) = if tabs_active {
                (layer.tab_spacing_mm, (layer.tab_spacing_mm - layer.tab_size_mm).max(0.05))
            } else {
                (
                    layer.perforation_cut_mm + layer.perforation_skip_mm,
                    layer.perforation_cut_mm,
                )
            };
            let tab_phase = if tabs_active && layer.tab_exclude_corners {
                on_len * 0.5
            } else {
                0.0
            };
            let mut cursor = 0.0_f64;
            let mut guard = 0_usize;
            while cursor < seg_len && guard < 100_000 {
                guard += 1;
                let step_end = seg_len;
                let pos_in_cycle = (acc_dist + cursor + tab_phase) % cycle_len;

                if pos_in_cycle < on_len {
                    let to_off = (on_len - pos_in_cycle).max(1e-4);
                    let next_c = (cursor + to_off).min(step_end);
                    if next_c <= cursor + 1e-9 {
                        break;
                    }
                    let t = next_c / seg_len;
                    emit_cut(
                        [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
                        s_val,
                        preview_power,
                        &mut wrote_header,
                        lines,
                        tracker,
                    );
                    cursor = next_c;
                } else {
                    let to_on = (cycle_len - pos_in_cycle).max(1e-4);
                    let next_c = (cursor + to_on).min(step_end);
                    if next_c <= cursor + 1e-9 {
                        break;
                    }
                    let t = next_c / seg_len;
                    let mid_pos = acc_dist + (cursor + next_c) * 0.5;
                    let (use_s, use_p) = if tabs_active && layer.tab_exclude_corners && near_corner(mid_pos) {
                        (s_val, preview_power)
                    } else if tabs_active {
                        (tab_s_val, tab_prev_power)
                    } else {
                        (0, 0)
                    };
                    emit_cut(
                        [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
                        use_s,
                        use_p,
                        &mut wrote_header,
                        lines,
                        tracker,
                    );
                    cursor = next_c;
                }
            }
            acc_dist += seg_len;
        }
    }

    // Overcut (kapalı yolun başlangıcını temiz kopma için kısa bir mesafe tekrar geç)
    if closed && layer.overcut_mm > 0.01 && path_pts.len() >= 2 {
        let mut rem = layer.overcut_mm;
        for seg in path_pts.windows(2) {
            if rem <= 1e-4 {
                break;
            }
            let d = dist(seg[0], seg[1]);
            if d < 1e-6 {
                continue;
            }
            let take = rem.min(d);
            let t = take / d;
            emit_cut(
                [seg[0][0] + t * (seg[1][0] - seg[0][0]), seg[0][1] + t * (seg[1][1] - seg[0][1])],
                s_val,
                preview_power,
                &mut wrote_header,
                lines,
                tracker,
            );
            rem -= take;
        }
    }

    // Lead-Out
    if layer.lead_out_mm > 0.01 && path_pts.len() >= 2 {
        let p_end = path_pts[path_pts.len() - 1];
        let p_prev = path_pts[path_pts.len() - 2];
        let dir_ang = (p_end[1] - p_prev[1]).atan2(p_end[0] - p_prev[0]);
        let out_ang = dir_ang + layer.lead_angle_deg.to_radians();
        let out_pt = [
            p_end[0] + layer.lead_out_mm * out_ang.cos(),
            p_end[1] + layer.lead_out_mm * out_ang.sin(),
        ];
        emit_cut(out_pt, 0, 0, &mut wrote_header, lines, tracker);
    }

    lines.push("G1 S0".to_string());
}

pub(crate) struct MotionTracker {
    cur: [f64; 2],
    prev_dir: Option<[f64; 2]>,
    prev_rapid: bool,
    rapid_feed_mm_min: f64,
    accel_x: f64,
    accel_y: f64,
    cut_dist_mm: f64,
    travel_dist_mm: f64,
    duration_sec: f64,
    cut_duration_sec: f64,
    travel_duration_sec: f64,
    accel_duration_sec: f64,
    bounds: Option<BoundsMm>,
    collect_preview: bool,
    preview_segments: Vec<PreviewSegment>,
    preview_stride: usize,
    preview_seen: usize,
    current_gcode_line: u32,
}

impl MotionTracker {
    #[cfg(test)]
    pub(crate) fn new(collect_preview: bool) -> Self {
        Self::with_motion(
            collect_preview,
            DEFAULT_RAPID_FEED_MM_MIN,
            DEFAULT_ACCEL_X_MM_S2,
            DEFAULT_ACCEL_Y_MM_S2,
        )
    }

    pub(crate) fn with_motion(
        collect_preview: bool,
        rapid_feed_mm_min: f64,
        accel_x: f64,
        accel_y: f64,
    ) -> Self {
        let rf = if rapid_feed_mm_min.is_finite() {
            rapid_feed_mm_min.clamp(100.0, 60_000.0)
        } else {
            DEFAULT_RAPID_FEED_MM_MIN
        };
        let ax = if accel_x.is_finite() {
            accel_x.clamp(10.0, 50_000.0)
        } else {
            DEFAULT_ACCEL_X_MM_S2
        };
        let ay = if accel_y.is_finite() {
            accel_y.clamp(10.0, 50_000.0)
        } else {
            DEFAULT_ACCEL_Y_MM_S2
        };
        Self {
            cur: [0.0, 0.0],
            prev_dir: None,
            prev_rapid: true,
            rapid_feed_mm_min: rf,
            accel_x: ax,
            accel_y: ay,
            cut_dist_mm: 0.0,
            travel_dist_mm: 0.0,
            duration_sec: 0.0,
            cut_duration_sec: 0.0,
            travel_duration_sec: 0.0,
            accel_duration_sec: 0.0,
            bounds: None,
            collect_preview,
            preview_segments: Vec::new(),
            preview_stride: 1,
            preview_seen: 0,
            current_gcode_line: 0,
        }
    }

    pub(crate) fn set_gcode_line(&mut self, line: usize) {
        self.current_gcode_line = line.min(u32::MAX as usize) as u32;
    }

    pub(crate) fn rapid_feed(&self) -> f64 {
        self.rapid_feed_mm_min
    }

    pub(crate) fn record_move(
        &mut self,
        to: [f64; 2],
        feed_mm_min: f64,
        is_rapid: bool,
        preview_power: u8,
    ) {
        self.record_move_3d(to, 0.0, feed_mm_min, is_rapid, preview_power);
    }

    pub(crate) fn record_move_3d(
        &mut self,
        to: [f64; 2],
        z_depth: f64,
        feed_mm_min: f64,
        is_rapid: bool,
        preview_power: u8,
    ) {
        let dx = to[0] - self.cur[0];
        let dy = to[1] - self.cur[1];
        let d = dx.hypot(dy);
        if d < 1e-6 {
            return;
        }

        let dir = [dx / d, dy / d];
        let ux = dir[0].abs();
        let uy = dir[1].abs();
        let eff_accel = (if ux > 1e-6 {
            self.accel_x / ux
        } else {
            f64::INFINITY
        })
        .min(if uy > 1e-6 {
            self.accel_y / uy
        } else {
            f64::INFINITY
        })
        .clamp(10.0, 50_000.0);

        let eff_feed = if is_rapid {
            self.rapid_feed_mm_min
        } else {
            feed_mm_min
        };
        let v = (eff_feed / 60.0).max(0.1);
        let base_t = d / v;

        if is_rapid {
            let full_ramp_dist = (v * v) / eff_accel;
            let total_t = if d < full_ramp_dist {
                2.0 * (d / eff_accel).sqrt()
            } else {
                base_t + v / eff_accel
            };
            let overhead = (total_t - base_t).max(0.0);
            self.travel_duration_sec += base_t;
            self.accel_duration_sec += overhead;
            self.duration_sec += total_t;
            self.travel_dist_mm += d;
        } else {
            let accel_penalty = match (self.prev_dir, self.prev_rapid) {
                (Some(prev), false) => {
                    let dot = (prev[0] * dir[0] + prev[1] * dir[1]).clamp(-1.0, 1.0);
                    let corner_factor = (1.0 - dot) * 0.5;
                    if corner_factor > 0.02 {
                        let ramp_dist = (v * v) / (2.0 * eff_accel);
                        if d < ramp_dist {
                            ((2.0 * d / eff_accel).sqrt() - base_t).max(0.0) * corner_factor
                        } else {
                            (v / eff_accel) * corner_factor
                        }
                    } else {
                        0.0
                    }
                }
                _ => {
                    // G0 -> G1 geçişi: G0 kendi duruş rampasını zaten içerir,
                    // burada yalnızca tek bir hızlanma rampası uygulanır (çift ceza yok).
                    let one_ramp = (v * v) / (2.0 * eff_accel);
                    if d < one_ramp {
                        ((2.0 * d / eff_accel).sqrt() - base_t).max(0.0)
                    } else {
                        v / (2.0 * eff_accel)
                    }
                }
            };
            if preview_power > 0 {
                self.cut_duration_sec += base_t;
                self.cut_dist_mm += d;
            } else {
                self.travel_duration_sec += base_t;
                self.travel_dist_mm += d;
            }
            self.accel_duration_sec += accel_penalty;
            self.duration_sec += base_t + accel_penalty;
            update_bounds(&mut self.bounds, self.cur);
            update_bounds(&mut self.bounds, to);
        }

        if self.collect_preview {
            let take = self.preview_seen.is_multiple_of(self.preview_stride);
            self.preview_seen += 1;
            if take {
                self.preview_segments.push(PreviewSegment {
                    x1: self.cur[0] as f32,
                    y1: self.cur[1] as f32,
                    x2: to[0] as f32,
                    y2: to[1] as f32,
                    power: if is_rapid { 0 } else { preview_power },
                    end_time_sec: self.duration_sec as f32,
                    z_depth: z_depth as f32,
                    gcode_line: self.current_gcode_line,
                });
                if self.preview_segments.len() >= MAX_PREVIEW_SEGMENTS * 4 {
                    let mut compacted = Vec::with_capacity(MAX_PREVIEW_SEGMENTS * 2 + 1);
                    for (i, seg) in self.preview_segments.drain(..).enumerate() {
                        if i % 2 == 0 {
                            compacted.push(seg);
                        }
                    }
                    self.preview_segments = compacted;
                    self.preview_stride = self.preview_stride.saturating_mul(2).max(1);
                }
            }
        }

        self.cur = to;
        self.prev_dir = Some(dir);
        self.prev_rapid = is_rapid;
    }
}

fn downsample_segments(segments: Vec<PreviewSegment>) -> (Vec<PreviewSegment>, bool) {
    if segments.len() <= MAX_PREVIEW_SEGMENTS {
        return (segments, false);
    }
    let step = segments.len() as f64 / MAX_PREVIEW_SEGMENTS as f64;
    let mut out = Vec::with_capacity(MAX_PREVIEW_SEGMENTS);
    let mut idx = 0.0_f64;
    while (idx as usize) < segments.len() && out.len() < MAX_PREVIEW_SEGMENTS {
        out.push(segments[idx as usize].clone());
        idx += step;
    }
    if let Some(last) = segments.last() {
        if out.last().map(|s| s.end_time_sec) != Some(last.end_time_sec) {
            out.push(last.clone());
        }
    }
    (out, true)
}

#[allow(clippy::too_many_arguments)]
fn resolve_cached_raster(
    cache: Option<&ImageCache>,
    id: &str,
    file_path: &str,
    width_mm: f64,
    dpi: f64,
    mode: &str,
    brightness: i32,
    contrast: f32,
    invert: bool,
    gamma: f32,
    enhance_amount: f32,
    crop: Option<ImageCropRect>,
) -> Result<CachedRasterImage, String> {
    let expected_px = ((width_mm.max(1.0) / 25.4) * dpi.clamp(25.0, 600.0)).round() as u32;
    let expected_mode = match mode {
        "threshold"
        | "grayscale"
        | "floyd_steinberg"
        | "jarvis"
        | "stucki"
        | "atkinson"
        | "ordered"
        | "halftone"
        | "pass_through" => mode,
        _ => "floyd_steinberg",
    };

    if let Some(c) = cache {
        if file_path.is_empty() || file_path.starts_with("gerber://") {
            return c.get(id).ok_or_else(|| {
                "Gerber raster maskesi bellek önbelleğinde bulunamadı; lütfen PCB paketini yeniden içe aktarın.".to_string()
            });
        }
        if let Some(hit) = c.get(id) {
            if hit.width_px == expected_px
                && (hit.dpi - dpi.clamp(25.0, 600.0)).abs() < 0.5
                && hit.mode == expected_mode
            {
                return Ok(hit);
            }
        }
        process_image_for_laser(
            c,
            id.to_string(),
            file_path.to_string(),
            width_mm,
            dpi,
            expected_mode.to_string(),
            brightness,
            contrast,
            invert,
            gamma,
            enhance_amount,
            crop,
        )?;
        return c
            .get(id)
            .ok_or_else(|| "İşlenmiş görsel önbellekten okunamadı.".to_string());
    }

    if file_path.is_empty() || file_path.starts_with("gerber://") {
        return Err("Gerber raster maskesi önbellek olmadan kullanılamaz.".to_string());
    }

    let tmp_cache = ImageCache::default();
    process_image_for_laser(
        &tmp_cache,
        id.to_string(),
        file_path.to_string(),
        width_mm,
        dpi,
        expected_mode.to_string(),
        brightness,
        contrast,
        invert,
        gamma,
        enhance_amount,
        crop,
    )?;
    tmp_cache
        .get(id)
        .ok_or_else(|| "İşlenmiş görsel bellekte oluşturulamadı.".to_string())
}

fn resample_rotated_raster(
    raster: &CachedRasterImage,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    rotation_deg: f64,
) -> (Vec<u8>, usize, usize, f64, f64, f64, f64) {
    let px_mm_x = width / raster.width_px.max(1) as f64;
    let px_mm_y = height / raster.height_px.max(1) as f64;

    if rotation_deg.abs() < 0.01 {
        return (
            raster.intensity_map.clone(),
            raster.width_px as usize,
            raster.height_px as usize,
            x,
            y,
            width,
            height,
        );
    }

    let corners = rect_corners_rotated(x, y, width, height, rotation_deg);
    let b = compute_bounds(&corners).unwrap_or(BoundsMm {
        min_x: x,
        min_y: y,
        max_x: x + width,
        max_y: y + height,
    });
    let bw = (b.max_x - b.min_x).max(px_mm_x);
    let bh = (b.max_y - b.min_y).max(px_mm_y);
    let out_w = ((bw / px_mm_x).round().max(1.0) as usize).min(4096);
    let out_h = ((bh / px_mm_y).round().max(1.0) as usize).min(4096);

    let cx = x + width / 2.0;
    let cy = y + height / 2.0;
    let rad = (-rotation_deg).to_radians();
    let cos = rad.cos();
    let sin = rad.sin();
    let src_w = raster.width_px as usize;
    let src_h = raster.height_px as usize;

    let mut out = vec![0_u8; out_w * out_h];
    for oy in 0..out_h {
        let wy = b.max_y - (oy as f64 + 0.5) * (bh / out_h as f64);
        for ox in 0..out_w {
            let wx = b.min_x + (ox as f64 + 0.5) * (bw / out_w as f64);
            let dx = wx - cx;
            let dy = wy - cy;
            let lx = cx + dx * cos - dy * sin - x;
            let ly = cy + dx * sin + dy * cos - y;
            if lx >= 0.0 && lx < width && ly >= 0.0 && ly < height {
                let sx = ((lx / width) * src_w as f64) as usize;
                let sy = (((height - ly) / height) * src_h as f64) as usize;
                if sx < src_w && sy < src_h {
                    out[oy * out_w + ox] = raster.intensity_map[sy * src_w + sx];
                }
            }
        }
    }

    (out, out_w, out_h, b.min_x, b.min_y, bw, bh)
}

#[allow(clippy::too_many_arguments)]
fn emit_raster_gcode(
    raster: &CachedRasterImage,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    rotation: f64,
    speed: f64,
    min_power_pct: f64,
    max_power_pct: f64,
    overscan_mm: f64,
    passes: u32,
    s_max: f64,
    machine: &MachineConfig,
    offset: [f64; 2],
    lines: &mut Vec<String>,
    tracker: &mut MotionTracker,
) {
    let (data, cols, rows, origin_x, origin_y, eff_w, eff_h) =
        resample_rotated_raster(raster, x + offset[0], y + offset[1], width, height, rotation);
    if cols == 0 || rows == 0 {
        return;
    }

    let (flip_x, flip_y) = origin_flips(&machine.machine_origin);
    let work_width_mm = machine.work_width_mm;
    let work_height_mm = machine.work_height_mm;

    let step_x = eff_w / cols as f64;
    let step_y = eff_h / rows as f64;
    let min_p = min_power_pct.clamp(0.0, 100.0);
    let max_p = max_power_pct.clamp(min_p, 100.0);
    let s_min = scale_power_to_s(min_p, s_max);
    let s_max_layer = scale_power_to_s(max_p, s_max);
    let max_x_bound = if work_width_mm.is_finite() && work_width_mm > 0.0 {
        work_width_mm
    } else {
        f64::MAX
    };
    let os = overscan_mm.max(0.0);
    let scan_shift = interpolate_scanning_offset(&machine.scanning_offsets, speed);

    let intensity_to_s = |intensity: u8| -> u32 {
        if intensity == 0 {
            0
        } else {
            let ratio = intensity as f64 / 255.0;
            (s_min as f64 + ratio * (s_max_layer as f64 - s_min as f64)).round() as u32
        }
    };

    let s_to_preview = |s_val: u32| -> u8 {
        if s_val == 0 || s_max <= 0.0 {
            0
        } else {
            (((s_val as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
        }
    };

    for _ in 0..passes.max(1) {
        let mut left_to_right = true;

        for (step_idx, row_idx) in (0..rows).rev().enumerate() {
            if step_idx % 64 == 0 {
                // Bellek ve zaman aşımı için üst seviye check_job_cancel ile ayrıca kontrol edilir
                let _ = step_idx;
            }
            let row_offset = row_idx * cols;
            let row_slice = &data[row_offset..row_offset + cols];

            let Some(first_on) = row_slice.iter().position(|&v| v > 0) else {
                continue;
            };
            let last_on = row_slice.iter().rposition(|&v| v > 0).unwrap_or(first_on);

            let row_y_canvas = origin_y + ((rows - 1 - row_idx) as f64 + 0.5) * step_y;
            let row_y = if flip_y {
                work_height_mm - row_y_canvas
            } else {
                row_y_canvas
            };
            let x_left_c = origin_x + (first_on as f64) * step_x;
            let x_right_c = origin_x + ((last_on + 1) as f64) * step_x;
            let (x_left_raw, x_right_raw) = if flip_x {
                (work_width_mm - x_right_c, work_width_mm - x_left_c)
            } else {
                (x_left_c, x_right_c)
            };
            let dir_shift = if left_to_right { scan_shift } else { -scan_shift };
            let x_left = (x_left_raw + dir_shift).clamp(0.0, max_x_bound);
            let x_right = (x_right_raw + dir_shift).clamp(0.0, max_x_bound);

            let os_left = (x_left - os).clamp(0.0, max_x_bound);
            let os_right = (x_right + os).clamp(0.0, max_x_bound);

            let (start_x, lead_in, lead_out) = if left_to_right {
                (os_left, x_left - os_left, os_right - x_right)
            } else {
                (os_right, -(os_right - x_right), -(x_left - os_left))
            };

            lines.push(format!("G0 X{start_x:.3} Y{row_y:.3}"));
            tracker.set_gcode_line(lines.len());
            tracker.record_move([start_x, row_y], tracker.rapid_feed(), true, 0);

            lines.push("G91".to_string());
            let mut cur_x = start_x;
            let mut feed_written = false;
            let mut last_feed = speed;
            let fast_ws = if machine.fast_whitespace_enabled
                && machine.fast_whitespace_speed_mm_min.is_finite()
            {
                machine.fast_whitespace_speed_mm_min.clamp(100.0, 60_000.0)
            } else {
                0.0
            };

            if lead_in.abs() >= 0.001 {
                lines.push(format!("G1 X{lead_in:.3} S0 F{speed:.0}"));
                feed_written = true;
                last_feed = speed;
                cur_x += lead_in;
                tracker.set_gcode_line(lines.len());
                tracker.record_move([cur_x, row_y], speed, false, 0);
            }

            let active_len = last_on - first_on + 1;
            let ascending_col = left_to_right ^ flip_x;
            let col_at = |idx: usize| -> usize {
                if ascending_col {
                    first_on + idx
                } else {
                    last_on - idx
                }
            };
            let mut i = 0_usize;
            while i < active_len {
                let s_val = intensity_to_s(row_slice[col_at(i)]);
                let mut run = 1_usize;
                while i + run < active_len {
                    if intensity_to_s(row_slice[col_at(i + run)]) == s_val {
                        run += 1;
                    } else {
                        break;
                    }
                }
                let run_dx = if left_to_right {
                    run as f64 * step_x
                } else {
                    -(run as f64 * step_x)
                };
                let move_feed = if s_val == 0 && fast_ws > speed && run_dx.abs() >= 1.5 {
                    fast_ws
                } else {
                    speed
                };
                if !feed_written || (move_feed - last_feed).abs() > 0.5 {
                    lines.push(format!("G1 X{run_dx:.3} S{s_val} F{move_feed:.0}"));
                    feed_written = true;
                    last_feed = move_feed;
                } else {
                    lines.push(format!("G1 X{run_dx:.3} S{s_val}"));
                }
                cur_x += run_dx;
                tracker.set_gcode_line(lines.len());
                tracker.record_move([cur_x, row_y], move_feed, false, s_to_preview(s_val));
                i += run;
            }

            if lead_out.abs() >= 0.001 {
                if (last_feed - speed).abs() > 0.5 {
                    lines.push(format!("G1 X{lead_out:.3} S0 F{speed:.0}"));
                } else {
                    lines.push(format!("G1 X{lead_out:.3} S0"));
                }
                cur_x += lead_out;
                tracker.set_gcode_line(lines.len());
                tracker.record_move([cur_x, row_y], speed, false, 0);
            }

            lines.push("G90".to_string());
            left_to_right = !left_to_right;
        }
    }
}

/// Açık çizgi parçalarını tolerans dahilinde uç uca birleştirerek
/// Drawbot modunda gereksiz PenUp/PenDown hareketlerini azaltır.
pub(crate) fn merge_connected_polylines(
    polylines: Vec<(Vec<[f64; 2]>, bool)>,
    tol_mm: f64,
) -> Vec<(Vec<[f64; 2]>, bool)> {
    let mut closed_out: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
    let mut open_pool: Vec<Vec<[f64; 2]>> = Vec::new();
    for (pts, closed) in polylines {
        if pts.len() < 2 {
            continue;
        }
        if closed {
            closed_out.push((pts, true));
        } else {
            open_pool.push(pts);
        }
    }

    let tol_sq = tol_mm * tol_mm;
    let mut used = vec![false; open_pool.len()];
    let mut merged_open: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();

    for i in 0..open_pool.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut chain = open_pool[i].clone();

        loop {
            let mut joined = false;
            let chain_end = chain[chain.len() - 1];
            let chain_start = chain[0];
            for j in 0..open_pool.len() {
                if used[j] {
                    continue;
                }
                let cand = &open_pool[j];
                let cs = cand[0];
                let ce = cand[cand.len() - 1];
                let d_end_start = (chain_end[0] - cs[0]).powi(2) + (chain_end[1] - cs[1]).powi(2);
                let d_end_end = (chain_end[0] - ce[0]).powi(2) + (chain_end[1] - ce[1]).powi(2);
                let d_start_end = (chain_start[0] - ce[0]).powi(2) + (chain_start[1] - ce[1]).powi(2);
                let d_start_start = (chain_start[0] - cs[0]).powi(2) + (chain_start[1] - cs[1]).powi(2);

                if d_end_start <= tol_sq {
                    chain.extend_from_slice(&cand[1..]);
                    used[j] = true;
                    joined = true;
                    break;
                } else if d_end_end <= tol_sq {
                    let mut rev = cand.clone();
                    rev.reverse();
                    chain.extend_from_slice(&rev[1..]);
                    used[j] = true;
                    joined = true;
                    break;
                } else if d_start_end <= tol_sq {
                    let mut pref = cand.clone();
                    pref.extend_from_slice(&chain[1..]);
                    chain = pref;
                    used[j] = true;
                    joined = true;
                    break;
                } else if d_start_start <= tol_sq {
                    let mut pref = cand.clone();
                    pref.reverse();
                    pref.extend_from_slice(&chain[1..]);
                    chain = pref;
                    used[j] = true;
                    joined = true;
                    break;
                }
            }
            if !joined {
                break;
            }
        }
        let d_close =
            (chain[0][0] - chain[chain.len() - 1][0]).powi(2)
            + (chain[0][1] - chain[chain.len() - 1][1]).powi(2);
        if chain.len() >= 3 && d_close <= tol_sq {
            chain.pop();
            merged_open.push((chain, true));
        } else {
            merged_open.push((chain, false));
        }
    }

    closed_out.extend(merged_open);
    closed_out
}

fn generate_job_internal(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    image_cache: Option<&ImageCache>,
    collect_preview: bool,
    cancel: Option<&AtomicBool>,
) -> Result<(GeneratedJob, Option<JobPreviewPayload>), String> {
    let job_started = Instant::now();
    check_job_cancel(cancel, job_started)?;
    if shapes.is_empty() {
        return Err("Tuval üzerinde G-code üretilecek şekil bulunmuyor.".to_string());
    }
    let s_max = if machine.s_max.is_finite() && machine.s_max > 0.0 {
        machine.s_max
    } else {
        1000.0
    };

    let mut layer_map: HashMap<&str, &LayerConfig> = HashMap::new();
    for layer in layers {
        layer_map.insert(layer.id.as_str(), layer);
    }

    let start_offset = resolve_start_offset(shapes, layers, machine);
    let wcs_upper = machine.wcs.trim().to_uppercase();
    let wcs_str = if matches!(wcs_upper.as_str(), "G55" | "G56" | "G57" | "G58" | "G59") {
        wcs_upper.as_str()
    } else {
        "G54"
    };

    // --- DRAWBOT / VINİL KESİM / KALEM PLOTTER & 2.5D CNC MODLARI (Ortak Toolpath IR) ---
    if machine.machine_mode == "drawbot"
        || machine.machine_mode == "vinyl_plotter"
        || machine.machine_mode == "cnc"
    {
        let mut tracker = MotionTracker::with_motion(
            collect_preview,
            machine.rapid_feed_mm_min,
            machine.accel_x_mm_s2,
            machine.accel_y_mm_s2,
        );
        let mut all_ops: Vec<ToolpathOp> = Vec::new();
        let mut shape_count = 0_usize;
        let mut first_speed = 1200.0_f64;

        // HTV / Ütü vinil için yatay ayna merkezi (tüm aktif vinil nesneleri ortak X aralığında çevrilir)
        let vinyl_mirror_sum_x: Option<f64> =
            if machine.machine_mode == "vinyl_plotter" && machine.vinyl.mirror_horizontal {
                let mut mn = f64::INFINITY;
                let mut mx = f64::NEG_INFINITY;
                for layer in layers {
                    if !layer.output || layer.is_tool_layer {
                        continue;
                    }
                    for shape in shapes {
                        if shape_layer_id(shape) != layer.id
                            || matches!(shape, CanvasShape::Image { .. })
                        {
                            continue;
                        }
                        for (pts, _, _) in shape_to_polylines_with_flags(shape) {
                            for p in pts {
                                let tx = transform_machine_pt_with_offset(p, machine, start_offset);
                                if tx[0].is_finite() {
                                    mn = mn.min(tx[0]);
                                    mx = mx.max(tx[0]);
                                }
                            }
                        }
                    }
                }
                if mn.is_finite() && mx.is_finite() {
                    Some(mn + mx)
                } else {
                    None
                }
            } else {
                None
            };

        for layer in layers {
            if !layer.output || layer.is_tool_layer {
                continue;
            }
            let mut items: Vec<(Vec<[f64; 2]>, bool)> = Vec::new();
            for shape in shapes {
                if shape_layer_id(shape) != layer.id || matches!(shape, CanvasShape::Image { .. }) {
                    continue;
                }
                for (pts, closed, _) in shape_to_polylines_with_flags(shape) {
                    if pts.len() >= 2 {
                        shape_count += 1;
                        let tx_pts: Vec<[f64; 2]> = pts
                            .into_iter()
                            .map(|p| {
                                let mut t = transform_machine_pt_with_offset(p, machine, start_offset);
                                if let Some(sum_x) = vinyl_mirror_sum_x {
                                    t[0] = sum_x - t[0];
                                }
                                t
                            })
                            .collect();
                        items.push((tx_pts, closed));
                    }
                }
            }
            if items.is_empty() {
                continue;
            }
            first_speed = layer.speed_mm_min.max(1.0);

            if machine.machine_mode == "cnc" || machine.machine_mode == "drawbot" {
                return Err("CutCore Studio yalnızca vinil/plotter kesim modunu destekler.".to_string());
            } else {
                // vinyl_plotter
                if layer.pen_swap_pause && !all_ops.is_empty() {
                    all_ops.push(ToolpathOp::Pause {
                        reason: format!("Kalem / Bıçak değiştir: {}", layer.name),
                    });
                }
                let eff_off = if layer.blade_offset_override_mm >= 0.0 {
                    layer.blade_offset_override_mm
                } else {
                    machine.vinyl.blade_offset_mm
                };
                let eff_overcut = if layer.overcut_mm > 0.0 {
                    layer.overcut_mm
                } else {
                    machine.vinyl.overcut_mm
                };
                let speed = layer.speed_mm_min.max(1.0);
                let passes = layer.passes.max(1);
                for (pts, closed) in items {
                    let draw_pts = if eff_off > 0.01 {
                        apply_drag_knife_compensation_ext(
                            &pts,
                            closed,
                            eff_off,
                            machine.vinyl.swivel_min_angle_deg,
                            eff_overcut,
                            true,
                        )
                    } else if closed {
                        let mut r = pts;
                        r.push(r[0]);
                        r
                    } else {
                        pts
                    };
                    if draw_pts.len() < 2 {
                        continue;
                    }
                    for _pass in 0..passes {
                        all_ops.push(ToolpathOp::PenUp);
                        all_ops.push(ToolpathOp::RapidXY {
                            x: draw_pts[0][0],
                            y: draw_pts[0][1],
                        });
                        tracker.record_move(draw_pts[0], tracker.rapid_feed(), true, 0);
                        all_ops.push(ToolpathOp::PenDown);
                        for &p in &draw_pts[1..] {
                            all_ops.push(ToolpathOp::LinearMove {
                                x: p[0],
                                y: p[1],
                                z: None,
                                feed: speed,
                            });
                            tracker.record_move(p, speed, false, 200);
                        }
                        all_ops.push(ToolpathOp::PenUp);
                    }
                }
            }
        }

        if all_ops.is_empty() {
            return Err("Çıktı üretilecek aktif vektör şekli bulunamadı.".to_string());
        }

        let lines = if machine.machine_mode == "cnc" {
            emit_grbl_cnc_gcode(
                &all_ops,
                wcs_str,
                machine.cnc.safe_z_mm.max(1.0),
                &machine.custom_start_gcode,
                &machine.custom_end_gcode,
            )
        } else if machine.machine_mode == "drawbot" {
            emit_grbl_drawbot_gcode(
                &all_ops,
                wcs_str,
                &machine.drawbot,
                &machine.custom_start_gcode,
                &machine.custom_end_gcode,
            )
        } else if machine.vinyl.mechanism == "gpgl" {
            emit_gpgl_commands(&all_ops, first_speed / 60.0, machine.vinyl.hpgl_force_gf)
        } else if machine.vinyl.mechanism == "dmpl" {
            emit_dmpl_commands(&all_ops, first_speed / 60.0, machine.vinyl.hpgl_force_gf)
        } else if machine.vinyl.mechanism == "hpgl" || machine.vinyl.output_hpgl {
            emit_hpgl_commands(&all_ops, first_speed / 60.0, machine.vinyl.hpgl_force_gf)
        } else {
            emit_grbl_plotter_gcode(
                &all_ops,
                wcs_str,
                &machine.vinyl,
                &machine.custom_start_gcode,
                &machine.custom_end_gcode,
            )
        };

        let mut warnings = Vec::new();
        let bounds = tracker.bounds.unwrap_or(BoundsMm {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 0.0,
            max_y: 0.0,
        });
        if bounds.min_x < -0.05
            || bounds.min_y < -0.05
            || bounds.max_x > machine.work_width_mm + 0.05
            || bounds.max_y > machine.work_height_mm + 0.05
        {
            warnings.push("Uyarı: İş sınırları çalışma alanı (soft-limit) dışına taşıyor.".to_string());
        }
        let sample_head: Vec<String> = lines.iter().take(20).cloned().collect();
        let sample_tail: Vec<String> = if lines.len() > 20 {
            lines.iter().skip(lines.len().saturating_sub(15)).cloned().collect()
        } else {
            Vec::new()
        };
        let summary = JobSummary {
            line_count: lines.len(),
            shape_count,
            cut_distance_mm: tracker.cut_dist_mm,
            travel_distance_mm: tracker.travel_dist_mm,
            estimated_duration_sec: (tracker.duration_sec * 10.0).round() / 10.0,
            cut_duration_sec: (tracker.cut_duration_sec * 10.0).round() / 10.0,
            travel_duration_sec: (tracker.travel_duration_sec * 10.0).round() / 10.0,
            accel_duration_sec: (tracker.accel_duration_sec * 10.0).round() / 10.0,
            bounds,
            s_max_used: s_max,
            sample_head,
            sample_tail,
            warnings,
        };
        let preview = if collect_preview {
            let (segs, downsampled) = downsample_segments(tracker.preview_segments);
            Some(JobPreviewPayload {
                summary: summary.clone(),
                segments: segs,
                downsampled,
                work_width_mm: machine.work_width_mm,
                work_height_mm: machine.work_height_mm,
                machine_origin: machine.machine_origin.clone(),
                job_offset_mm: start_offset,
            })
        } else {
            None
        };
        return Ok((GeneratedJob { lines, summary }, preview));
    }

    let mut lines: Vec<String> = vec![
        "G21".to_string(),
        "G90".to_string(),
    ];
    if matches!(wcs_upper.as_str(), "G55" | "G56" | "G57" | "G58" | "G59") {
        lines.push(wcs_upper);
    }
    lines.push("M4 S0".to_string());
    if machine.auto_z_focus_enabled && !machine.relative_z_only {
        let z_target = machine.focus_z_offset_mm + machine.material_thickness_mm;
        if z_target.is_finite() {
            lines.push(format!("G0 Z{z_target:.3}"));
        }
    }
    let air_on_cmd = if machine.air_assist_cmd.trim().eq_ignore_ascii_case("M7") {
        "M7"
    } else {
        "M8"
    };
    for raw in machine.custom_start_gcode.lines() {
        let t = raw.trim();
        if !t.is_empty() {
            lines.push(t.to_string());
        }
    }

    let mut tracker = MotionTracker::with_motion(
        collect_preview,
        machine.rapid_feed_mm_min,
        machine.accel_x_mm_s2,
        machine.accel_y_mm_s2,
    );
    let mut shape_count = 0_usize;
    let mut low_speed_warnings: Vec<String> = Vec::new();

    for layer in layers {
        check_job_cancel(cancel, job_started)?;
        if !layer.output || layer.is_tool_layer || !layer_map.contains_key(layer.id.as_str()) {
            continue;
        }
        let speed = layer.speed_mm_min.max(1.0);
        let passes = layer.passes.max(1);

        let mut layer_items: Vec<LayerPolyItem> = Vec::new();
        let mut layer_images: Vec<&CanvasShape> = Vec::new();

        for shape in shapes {
            if shape_layer_id(shape) != layer.id {
                continue;
            }
            match shape {
                CanvasShape::Image { .. } => {
                    shape_count += 1;
                    layer_images.push(shape);
                }
                _ => {
                    let polys = shape_to_polylines_with_flags(shape);
                    if !polys.is_empty() {
                        shape_count += 1;
                        let (gid, prio) = shape_group_and_priority(shape);
                        let (sid, p_scale, m_tabs) = shape_id_power_tabs(shape);
                        for (pts, closed, custom_start) in polys {
                            layer_items.push(LayerPolyItem {
                                pts,
                                closed,
                                custom_start,
                                shape_id: sid.to_string(),
                                group_id: gid.map(str::to_string),
                                cut_priority: prio,
                                power_scale: p_scale,
                                manual_tabs: m_tabs.to_vec(),
                            });
                        }
                    }
                }
            }
        }

        if layer_images.is_empty() && layer_items.is_empty() {
            continue;
        }

        if layer.speed_mm_min < 60.0 {
            low_speed_warnings.push(format!(
                "Bilgi: '{}' katman hızı çok düşük ({:.0} mm/dk = {:.2} mm/sn). Hızı mm/sn yerine mm/dk girdiğinizden emin olun.",
                layer.name,
                layer.speed_mm_min,
                layer.speed_mm_min / 60.0
            ));
        }

        if layer.air_assist {
            lines.push(air_on_cmd.to_string());
        }
        if layer.constant_power {
            lines.push("M3 S0".to_string());
        }

        // Raster görseller
        for img_shape in layer_images {
            if let CanvasShape::Image {
                id,
                x,
                y,
                width,
                height,
                rotation,
                file_path,
                dpi,
                mode,
                brightness,
                contrast,
                invert,
                gamma,
                enhance_amount,
                min_power,
                max_power,
                overscan_mm,
                crop,
                ..
            } = img_shape
            {
                let raster = resolve_cached_raster(
                    image_cache,
                    id,
                    file_path,
                    *width,
                    *dpi,
                    mode,
                    *brightness,
                    *contrast,
                    *invert,
                    *gamma,
                    *enhance_amount,
                    *crop,
                )?;
                emit_raster_gcode(
                    &raster,
                    *x,
                    *y,
                    *width,
                    *height,
                    *rotation,
                    speed,
                    *min_power,
                    *max_power,
                    *overscan_mm,
                    passes,
                    s_max,
                    machine,
                    start_offset,
                    &mut lines,
                    &mut tracker,
                );
            }
        }

        if layer_items.is_empty() {
            if layer.constant_power {
                lines.push("M4 S0".to_string());
            }
            if layer.air_assist {
                lines.push("M9".to_string());
            }
            continue;
        }

        // Ana katman + varsa alt katman (Sub-Layers) aşamalarını sırayla çalıştır
        let mut stages: Vec<LayerConfig> = Vec::with_capacity(1 + layer.sub_layers.len());
        stages.push(layer.clone());
        for sub in &layer.sub_layers {
            stages.push(sub_layer_to_config(layer, sub));
        }

        for stage in &stages {
            let stage_speed = stage.speed_mm_min.max(1.0);
            let stage_passes = stage.passes.max(1);
            let stage_s_val = scale_power_to_s(stage.power_percent, s_max);
            let stage_preview_power = if stage_s_val == 0 {
                0
            } else {
                (((stage_s_val as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
            };

            if stage.air_assist && !layer.air_assist {
                lines.push(air_on_cmd.to_string());
            }
            if stage.constant_power && !layer.constant_power {
                lines.push("M3 S0".to_string());
            }

            let mut working_items = layer_items.clone();

            // Kerf Offset (katman/alt-katman bazlı ±tolerans telafisi)
            if stage.kerf_offset_mm.abs() > 1e-4 {
                let subpaths: Vec<VectorSubpath> = working_items
                    .iter()
                    .map(|it| VectorSubpath {
                        points: it.pts.clone(),
                        closed: it.closed,
                        custom_start: it.custom_start,
                    })
                    .collect();
                if let Ok(offsetted) = offset_vector_paths(&subpaths, stage.kerf_offset_mm, "round", false, false) {
                    if !offsetted.is_empty() {
                        working_items = offsetted
                            .into_iter()
                            .enumerate()
                            .map(|(idx, sp)| LayerPolyItem {
                                pts: sp.points,
                                closed: sp.closed,
                                custom_start: false,
                                shape_id: format!("kerf-{idx}"),
                                group_id: None,
                                cut_priority: 0,
                                power_scale: 100.0,
                                manual_tabs: Vec::new(),
                            })
                            .collect();
                    }
                }
            }

            // Kesim yönü (CW / CCW)
            if stage.cut_direction == "cw" || stage.cut_direction == "ccw" {
                for it in &mut working_items {
                    if it.closed && !it.custom_start && it.pts.len() >= 3 {
                        let area = signed_area(&it.pts);
                        if (stage.cut_direction == "cw" && area > 0.0)
                            || (stage.cut_direction == "ccw" && area < 0.0)
                        {
                            it.pts.reverse();
                        }
                    }
                }
            }

            let want_fill = stage.mode == "fill" || stage.mode == "fill_line";
            let want_offset_fill = stage.mode == "offset_fill";
            let want_line = stage.mode == "line" || stage.mode == "fill_line";

            let z_step = if stage.z_step_per_pass_mm.is_finite() {
                stage.z_step_per_pass_mm
            } else {
                0.0
            };
            let mut total_z_shift = 0.0_f64;

            for pass_idx in 0..stage_passes {
                if pass_idx > 0 && z_step.abs() > 1e-4 {
                    let dz = -z_step;
                    lines.push("G91".to_string());
                    lines.push(format!("G0 Z{dz:.3}"));
                    lines.push("G90".to_string());
                    total_z_shift += dz;
                }

                if want_fill {
                    let scan_shift = interpolate_scanning_offset(&machine.scanning_offsets, stage_speed);
                    let fill_os = stage.fill_overscan_mm.max(0.0);
                    let max_x_w = machine.work_width_mm.max(0.0);
                    let max_y_h = machine.work_height_mm.max(0.0);

                    // Dolgu gruplama: "all" | "group" | "individual" (O(N) HashMap gruplaması)
                    type PolylineList = Vec<(Vec<[f64; 2]>, bool)>;
                    type FillBucket = (PolylineList, f64);
                    let fill_buckets: Vec<FillBucket> =
                        match stage.fill_group_mode.as_str() {
                            "individual" => {
                                let mut order: Vec<String> = Vec::new();
                                let mut map: HashMap<String, FillBucket> = HashMap::new();
                                for it in &working_items {
                                    if !map.contains_key(&it.shape_id) {
                                        order.push(it.shape_id.clone());
                                        map.insert(it.shape_id.clone(), (Vec::new(), it.power_scale));
                                    }
                                    if let Some(entry) = map.get_mut(&it.shape_id) {
                                        entry.0.push((it.pts.clone(), it.closed));
                                    }
                                }
                                order.into_iter().filter_map(|k| map.remove(&k)).collect()
                            }
                            "group" => {
                                let mut order: Vec<String> = Vec::new();
                                let mut map: HashMap<String, FillBucket> = HashMap::new();
                                for it in &working_items {
                                    let k = it.group_id.clone().unwrap_or_else(|| it.shape_id.clone());
                                    if !map.contains_key(&k) {
                                        order.push(k.clone());
                                        map.insert(k.clone(), (Vec::new(), it.power_scale));
                                    }
                                    if let Some(entry) = map.get_mut(&k) {
                                        entry.0.push((it.pts.clone(), it.closed));
                                    }
                                }
                                order.into_iter().filter_map(|k| map.remove(&k)).collect()
                            }
                            _ => vec![(
                                working_items.iter().map(|i| (i.pts.clone(), i.closed)).collect(),
                                100.0,
                            )],
                        };

                    for (bucket_polys, p_scale) in &fill_buckets {
                        check_job_cancel(cancel, job_started)?;
                        let b_s_val = scale_power_to_s(stage.power_percent * (*p_scale / 100.0), s_max);
                        let b_prev = if b_s_val == 0 {
                            0
                        } else {
                            (((b_s_val as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
                        };
                        let scanline_rows = generate_fill_scanline_rows(
                            bucket_polys,
                            stage.line_interval_mm,
                            stage.fill_angle_deg,
                            stage.cross_hatch,
                            scan_shift,
                        );
                        let rapid_feed = tracker.rapid_feed();
                        for (row_idx, row) in scanline_rows.into_iter().enumerate() {
                            if row_idx % 64 == 0 {
                                check_job_cancel(cancel, job_started)?;
                            }
                            let tx_row: Vec<([f64; 2], [f64; 2])> = row
                                .into_iter()
                                .map(|(a, b)| {
                                    (
                                        transform_machine_pt_with_offset(a, machine, start_offset),
                                        transform_machine_pt_with_offset(b, machine, start_offset),
                                    )
                                })
                                .collect();
                            let Some(&(first_p1, _)) = tx_row.first() else {
                                continue;
                            };
                            let Some(&(_, last_p2)) = tx_row.last() else {
                                continue;
                            };
                            let row_dx = last_p2[0] - first_p1[0];
                            let row_dy = last_p2[1] - first_p1[1];
                            let row_len = row_dx.hypot(row_dy);
                            let use_row_os = fill_os > 0.01 && row_len > 1e-4;
                            let (ux, uy) = if use_row_os {
                                (row_dx / row_len, row_dy / row_len)
                            } else {
                                (0.0, 0.0)
                            };

                            if use_row_os {
                                let os_start = [
                                    (first_p1[0] - ux * fill_os).clamp(0.0, max_x_w),
                                    (first_p1[1] - uy * fill_os).clamp(0.0, max_y_h),
                                ];
                                lines.push(format!("G0 X{:.3} Y{:.3}", os_start[0], os_start[1]));
                                tracker.set_gcode_line(lines.len());
                                tracker.record_move(os_start, rapid_feed, true, 0);
                                lines.push(format!(
                                    "G1 X{:.3} Y{:.3} S0 F{stage_speed:.0}",
                                    first_p1[0], first_p1[1]
                                ));
                                tracker.set_gcode_line(lines.len());
                                tracker.record_move(first_p1, stage_speed, false, 0);
                            } else {
                                lines.push(format!("G0 X{:.3} Y{:.3}", first_p1[0], first_p1[1]));
                                tracker.set_gcode_line(lines.len());
                                tracker.record_move(first_p1, rapid_feed, true, 0);
                            }

                            let mut need_feed = !use_row_os;
                            let mut prev_p2 = first_p1;
                            let fast_ws = if machine.fast_whitespace_enabled
                                && machine.fast_whitespace_speed_mm_min.is_finite()
                            {
                                machine.fast_whitespace_speed_mm_min.clamp(100.0, 60_000.0)
                            } else {
                                0.0
                            };
                            for (seg_idx, (p1, p2)) in tx_row.into_iter().enumerate() {
                                if seg_idx > 0 {
                                    let gap_len = (p1[0] - prev_p2[0]).hypot(p1[1] - prev_p2[1]);
                                    if !use_row_os && gap_len > 25.0 && stage_speed < rapid_feed * 0.6 {
                                        lines.push(format!("G0 X{:.3} Y{:.3}", p1[0], p1[1]));
                                        tracker.set_gcode_line(lines.len());
                                        tracker.record_move(p1, rapid_feed, true, 0);
                                        need_feed = true;
                                    } else if gap_len >= 1.5 && fast_ws > stage_speed {
                                        lines.push(format!(
                                            "G1 X{:.3} Y{:.3} S0 F{fast_ws:.0}",
                                            p1[0], p1[1]
                                        ));
                                        tracker.set_gcode_line(lines.len());
                                        tracker.record_move(p1, fast_ws, false, 0);
                                        need_feed = true;
                                    } else {
                                        if need_feed {
                                            lines.push(format!(
                                                "G1 X{:.3} Y{:.3} S0 F{stage_speed:.0}",
                                                p1[0], p1[1]
                                            ));
                                            need_feed = false;
                                        } else {
                                            lines.push(format!(
                                                "G1 X{:.3} Y{:.3} S0",
                                                p1[0], p1[1]
                                            ));
                                        }
                                        tracker.set_gcode_line(lines.len());
                                        tracker.record_move(p1, stage_speed, false, 0);
                                    }
                                }
                                if need_feed {
                                    lines.push(format!(
                                        "G1 X{:.3} Y{:.3} S{b_s_val} F{stage_speed:.0}",
                                        p2[0], p2[1]
                                    ));
                                    need_feed = false;
                                } else {
                                    lines.push(format!(
                                        "G1 X{:.3} Y{:.3} S{b_s_val}",
                                        p2[0], p2[1]
                                    ));
                                }
                                tracker.set_gcode_line(lines.len());
                                tracker.record_move(p2, stage_speed, false, b_prev);
                                prev_p2 = p2;
                            }

                            if use_row_os {
                                let os_end = [
                                    (last_p2[0] + ux * fill_os).clamp(0.0, max_x_w),
                                    (last_p2[1] + uy * fill_os).clamp(0.0, max_y_h),
                                ];
                                lines.push(format!("G1 X{:.3} Y{:.3} S0", os_end[0], os_end[1]));
                                tracker.set_gcode_line(lines.len());
                                tracker.record_move(os_end, stage_speed, false, 0);
                            }
                        }

                        // Rampa Modu (dışa doğru azalan güçte omuz halkaları)
                        if stage.ramp_enabled && stage.ramp_length_mm > 0.1 {
                            let steps = ((stage.ramp_length_mm / stage.line_interval_mm.max(0.1))
                                .round() as usize)
                                .clamp(2, 12);
                            let dr = stage.ramp_length_mm / steps as f64;
                            let base_subpaths: Vec<VectorSubpath> = bucket_polys
                                .iter()
                                .filter(|(p, c)| *c && p.len() >= 3)
                                .map(|(p, _)| VectorSubpath {
                                    points: p.clone(),
                                    closed: true,
                                    custom_start: false,
                                })
                                .collect();
                            if !base_subpaths.is_empty() {
                                for step in 1..=steps {
                                    let t = (step - 1) as f64 / (steps - 1).max(1) as f64;
                                    let ramp_pct = (stage.power_percent
                                        + t * (stage.ramp_outer_power_pct - stage.power_percent))
                                        * (*p_scale / 100.0);
                                    let r_s = scale_power_to_s(ramp_pct, s_max);
                                    let r_prev = if r_s == 0 {
                                        0
                                    } else {
                                        (((r_s as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
                                    };
                                    if let Ok(rings) = offset_vector_paths(&base_subpaths, step as f64 * dr, "round", true, false) {
                                        for sp in rings {
                                            emit_path_with_tabs_and_options(
                                                &sp.points,
                                                sp.closed,
                                                stage,
                                                stage_speed,
                                                r_s,
                                                r_prev,
                                                &[],
                                                machine,
                                                start_offset,
                                                &mut lines,
                                                &mut tracker,
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                    lines.push("G1 S0".to_string());
                }

                if want_offset_fill {
                    let plain: Vec<(Vec<[f64; 2]>, bool)> =
                        working_items.iter().map(|i| (i.pts.clone(), i.closed)).collect();
                    let rings = generate_offset_fill_contours(
                        &plain,
                        stage.line_interval_mm,
                        cancel,
                        job_started,
                    )?;
                    for (ring_idx, (pts, closed)) in rings.into_iter().enumerate() {
                        if ring_idx % 32 == 0 {
                            check_job_cancel(cancel, job_started)?;
                        }
                        emit_path_with_tabs_and_options(
                            &pts,
                            closed,
                            stage,
                            stage_speed,
                            stage_s_val,
                            stage_preview_power,
                            &[],
                            machine,
                            start_offset,
                            &mut lines,
                            &mut tracker,
                        );
                    }
                }

                if want_line {
                    let preserve_start = stage.lead_in_mm > 0.01 || stage.cut_direction != "auto";
                    let plain_with_flags: Vec<(Vec<[f64; 2]>, bool, bool)> = working_items
                        .iter()
                        .map(|i| (i.pts.clone(), i.closed, i.custom_start))
                        .collect();

                    if machine.optimization.remove_overlapping_lines {
                        let deduped = remove_overlapping_segments(
                            plain_with_flags,
                            machine.optimization.overlap_tolerance_mm,
                        );
                        let ordered = order_polylines_optimized(
                            deduped,
                            tracker.cur,
                            preserve_start,
                            &machine.optimization,
                        );
                        for (pts, closed) in ordered {
                            emit_path_with_tabs_and_options(
                                &pts,
                                closed,
                                stage,
                                stage_speed,
                                stage_s_val,
                                stage_preview_power,
                                &[],
                                machine,
                                start_offset,
                                &mut lines,
                                &mut tracker,
                            );
                        }
                    } else {
                        let batch_indices: Vec<Vec<usize>> =
                            if stage.kerf_offset_mm.abs() <= 1e-4 && machine.optimization.order_by == "priority" {
                                let mut prios: Vec<i32> = working_items.iter().map(|i| i.cut_priority).collect();
                                prios.sort_unstable();
                                prios.dedup();
                                prios
                                    .into_iter()
                                    .map(|pr| {
                                        working_items
                                            .iter()
                                            .enumerate()
                                            .filter(|(_, i)| i.cut_priority == pr)
                                            .map(|(idx, _)| idx)
                                            .collect()
                                    })
                                    .collect()
                            } else if stage.kerf_offset_mm.abs() <= 1e-4 && machine.optimization.order_by == "group" {
                                let mut keys: Vec<Option<String>> = Vec::new();
                                for it in &working_items {
                                    if !keys.contains(&it.group_id) {
                                        keys.push(it.group_id.clone());
                                    }
                                }
                                keys.into_iter()
                                    .map(|gk| {
                                        working_items
                                            .iter()
                                            .enumerate()
                                            .filter(|(_, i)| i.group_id == gk)
                                            .map(|(idx, _)| idx)
                                            .collect()
                                    })
                                    .collect()
                            } else {
                                vec![(0..working_items.len()).collect()]
                            };

                        for idxs in batch_indices {
                            // Her öğenin power_scale ve manual_tabs bilgisini koruyarak optimize sırala
                            let mut sub_items: Vec<LayerPolyItem> =
                                idxs.into_iter().map(|idx| working_items[idx].clone()).collect();
                            if machine.optimization.hide_backlash {
                                for it in &mut sub_items {
                                    if it.closed && !it.custom_start && !preserve_start && it.pts.len() >= 3 {
                                        let area = signed_area(&it.pts);
                                        if area < 0.0 {
                                            it.pts.reverse();
                                        }
                                        let mut best = 0_usize;
                                        for i in 1..it.pts.len() {
                                            if it.pts[i][1] < it.pts[best][1] - 1e-6
                                                || ((it.pts[i][1] - it.pts[best][1]).abs() <= 1e-6
                                                    && it.pts[i][0] < it.pts[best][0])
                                            {
                                                best = i;
                                            }
                                        }
                                        if best > 0 {
                                            it.pts.rotate_left(best);
                                        }
                                    }
                                }
                            }

                            let nn_order = |bucket: Vec<LayerPolyItem>, start_pos: [f64; 2]| -> (Vec<LayerPolyItem>, [f64; 2]) {
                                let mut items: Vec<(LayerPolyItem, (f64, f64, f64, f64))> = bucket
                                    .into_iter()
                                    .map(|it| {
                                        let bb = poly_bbox(&it.pts);
                                        (it, bb)
                                    })
                                    .collect();
                                let mut out = Vec::with_capacity(items.len());
                                let mut cur = start_pos;
                                while !items.is_empty() {
                                    let mut best_idx = 0;
                                    let mut best_dist_sq = f64::INFINITY;
                                    let mut best_reverse = false;
                                    let mut best_rotate = 0_usize;
                                    for (idx, (it, bb)) in items.iter().enumerate() {
                                        if it.pts.is_empty() {
                                            continue;
                                        }
                                        if point_to_bbox_dist_sq(cur, *bb) >= best_dist_sq {
                                            continue;
                                        }
                                        let lock_start = preserve_start || it.custom_start;
                                        if lock_start {
                                            let d2 = dist_sq(cur, it.pts[0]);
                                            if d2 < best_dist_sq {
                                                best_dist_sq = d2;
                                                best_idx = idx;
                                                best_reverse = false;
                                                best_rotate = 0;
                                            }
                                        } else if it.closed {
                                            for (v_idx, &pt) in it.pts.iter().enumerate() {
                                                let d2 = dist_sq(cur, pt);
                                                if d2 < best_dist_sq {
                                                    best_dist_sq = d2;
                                                    best_idx = idx;
                                                    best_reverse = false;
                                                    best_rotate = v_idx;
                                                }
                                            }
                                        } else {
                                            let d_start = dist_sq(cur, it.pts[0]);
                                            if d_start < best_dist_sq {
                                                best_dist_sq = d_start;
                                                best_idx = idx;
                                                best_reverse = false;
                                                best_rotate = 0;
                                            }
                                            let d_end = dist_sq(cur, it.pts[it.pts.len() - 1]);
                                            if d_end < best_dist_sq {
                                                best_dist_sq = d_end;
                                                best_idx = idx;
                                                best_reverse = true;
                                                best_rotate = 0;
                                            }
                                        }
                                    }
                                    let (mut chosen, _) = items.swap_remove(best_idx);
                                    let lock_start = preserve_start || chosen.custom_start;
                                    if !lock_start && !chosen.pts.is_empty() {
                                        if chosen.closed && best_rotate > 0 {
                                            chosen.pts.rotate_left(best_rotate);
                                        } else if !chosen.closed && best_reverse {
                                            chosen.pts.reverse();
                                        }
                                    }
                                    if !chosen.pts.is_empty() {
                                        cur = if chosen.closed {
                                            chosen.pts[0]
                                        } else {
                                            chosen.pts[chosen.pts.len() - 1]
                                        };
                                    }
                                    out.push(chosen);
                                }
                                (out, cur)
                            };

                            let ordered_items: Vec<LayerPolyItem> = if machine.optimization.cut_inner_first {
                                let sub_plain: Vec<(Vec<[f64; 2]>, bool, bool)> = sub_items
                                    .iter()
                                    .map(|i| (i.pts.clone(), i.closed, i.custom_start))
                                    .collect();
                                let depths = compute_nesting_depths(&sub_plain);
                                let max_depth = depths.iter().copied().max().unwrap_or(0);
                                if max_depth == 0 {
                                    if machine.optimization.reduce_travel {
                                        nn_order(sub_items, tracker.cur).0
                                    } else {
                                        sub_items
                                    }
                                } else {
                                    let mut buckets: Vec<Vec<LayerPolyItem>> = vec![Vec::new(); max_depth + 1];
                                    for (it, depth) in sub_items.into_iter().zip(depths) {
                                        let b_idx = if !it.closed && max_depth > 0 {
                                            1.min(max_depth)
                                        } else {
                                            depth
                                        };
                                        buckets[b_idx].push(it);
                                    }
                                    let mut out = Vec::new();
                                    let mut cur = tracker.cur;
                                    for d in (0..=max_depth).rev() {
                                        let bucket = std::mem::take(&mut buckets[d]);
                                        if bucket.is_empty() {
                                            continue;
                                        }
                                        if machine.optimization.reduce_travel {
                                            let (chunk, next_cur) = nn_order(bucket, cur);
                                            cur = next_cur;
                                            out.extend(chunk);
                                        } else {
                                            if let Some(last) = bucket.last() {
                                                if !last.pts.is_empty() {
                                                    cur = if last.closed {
                                                        last.pts[0]
                                                    } else {
                                                        last.pts[last.pts.len() - 1]
                                                    };
                                                }
                                            }
                                            out.extend(bucket);
                                        }
                                    }
                                    out
                                }
                            } else if machine.optimization.reduce_travel {
                                nn_order(sub_items, tracker.cur).0
                            } else {
                                sub_items
                            };

                            for it in &ordered_items {
                                let eff_s = scale_power_to_s(
                                    stage.power_percent * (it.power_scale / 100.0),
                                    s_max,
                                );
                                let eff_prev = if eff_s == 0 {
                                    0
                                } else {
                                    (((eff_s as f64 / s_max) * 255.0).round().clamp(1.0, 255.0)) as u8
                                };
                                emit_path_with_tabs_and_options(
                                    &it.pts,
                                    it.closed,
                                    stage,
                                    stage_speed,
                                    eff_s,
                                    eff_prev,
                                    &it.manual_tabs,
                                    machine,
                                    start_offset,
                                    &mut lines,
                                    &mut tracker,
                                );
                            }
                        }
                    }
                }
            }

            if total_z_shift.abs() > 1e-4 {
                let restore_z = -total_z_shift;
                lines.push("G91".to_string());
                lines.push(format!("G0 Z{restore_z:.3}"));
                lines.push("G90".to_string());
            }
            if stage.constant_power && !layer.constant_power {
                lines.push("M4 S0".to_string());
            }
            if stage.air_assist && !layer.air_assist {
                lines.push("M9".to_string());
            }
        }

        if layer.constant_power {
            lines.push("M4 S0".to_string());
        }
        if layer.air_assist {
            lines.push("M9".to_string());
        }
    }

    if shape_count == 0 {
        return Err("Çıktısı aktif (Output açık) katmanda çizilmiş şekil bulunamadı.".to_string());
    }

    for raw in machine.custom_end_gcode.lines() {
        let t = raw.trim();
        if !t.is_empty() {
            lines.push(t.to_string());
        }
    }
    lines.push("M5".to_string());
    match machine.finish_mode.trim() {
        "stay" => {}
        "park" => {
            let px = machine.finish_pos_mm[0].clamp(0.0, machine.work_width_mm.max(0.0));
            let py = machine.finish_pos_mm[1].clamp(0.0, machine.work_height_mm.max(0.0));
            lines.push(format!("G0 X{px:.3} Y{py:.3}"));
            tracker.set_gcode_line(lines.len());
            tracker.record_move([px, py], tracker.rapid_feed(), true, 0);
        }
        _ => {
            lines.push("G0 X0.000 Y0.000".to_string());
            tracker.set_gcode_line(lines.len());
            tracker.record_move([0.0, 0.0], tracker.rapid_feed(), true, 0);
        }
    }

    let bounds = tracker
        .bounds
        .ok_or_else(|| "Sınır kutusu hesaplanamadı (çıktıda aktif hareket yok).".to_string())?;

    let mut warnings: Vec<String> = low_speed_warnings;
    let out_x = bounds.min_x < -0.05 || bounds.max_x > machine.work_width_mm + 0.05;
    let out_y = !machine.rotary_enabled
        && (bounds.min_y < -0.05 || bounds.max_y > machine.work_height_mm + 0.05);
    if out_x || out_y {
        warnings.push(format!(
            "İş sınırları (X:{:.1}..{:.1}, Y:{:.1}..{:.1} mm) çalışma alanı (0..{:.0}×0..{:.0} mm) dışına taşıyor!",
            bounds.min_x, bounds.max_x, bounds.min_y, bounds.max_y, machine.work_width_mm, machine.work_height_mm
        ));
    }

    let sample_head: Vec<String> = lines.iter().take(15).cloned().collect();
    let tail_start = lines.len().saturating_sub(10);
    let sample_tail: Vec<String> = lines.iter().skip(tail_start).cloned().collect();

    let summary = JobSummary {
        line_count: lines.len(),
        shape_count,
        cut_distance_mm: (tracker.cut_dist_mm * 100.0).round() / 100.0,
        travel_distance_mm: (tracker.travel_dist_mm * 100.0).round() / 100.0,
        estimated_duration_sec: (tracker.duration_sec * 10.0).round() / 10.0,
        cut_duration_sec: (tracker.cut_duration_sec * 10.0).round() / 10.0,
        travel_duration_sec: (tracker.travel_duration_sec * 10.0).round() / 10.0,
        accel_duration_sec: (tracker.accel_duration_sec * 10.0).round() / 10.0,
        bounds,
        s_max_used: s_max,
        sample_head,
        sample_tail,
        warnings,
    };

    let preview = if collect_preview {
        let (segments, downsampled) = downsample_segments(tracker.preview_segments);
        Some(JobPreviewPayload {
            summary: summary.clone(),
            segments,
            work_width_mm: machine.work_width_mm,
            work_height_mm: machine.work_height_mm,
            downsampled,
            machine_origin: machine.machine_origin.clone(),
            job_offset_mm: start_offset,
        })
    } else {
        None
    };

    Ok((GeneratedJob { lines, summary }, preview))
}

#[cfg(test)]
pub fn generate_gcode(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
) -> Result<GeneratedJob, String> {
    let (job, _) = generate_job_internal(shapes, layers, machine, None, false, None)?;
    Ok(job)
}

#[allow(dead_code)]
pub fn generate_gcode_with_cache(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    image_cache: &ImageCache,
) -> Result<GeneratedJob, String> {
    let (job, _) = generate_job_internal(shapes, layers, machine, Some(image_cache), false, None)?;
    Ok(job)
}

pub fn generate_gcode_with_cache_cancellable(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    image_cache: &ImageCache,
    cancel: &AtomicBool,
) -> Result<GeneratedJob, String> {
    let (job, _) =
        generate_job_internal(shapes, layers, machine, Some(image_cache), false, Some(cancel))?;
    Ok(job)
}

#[cfg(test)]
pub fn generate_preview_job(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    image_cache: &ImageCache,
) -> Result<(GeneratedJob, JobPreviewPayload), String> {
    let (job, preview) =
        generate_job_internal(shapes, layers, machine, Some(image_cache), true, None)?;
    let payload = preview.ok_or_else(|| "Önizleme verisi oluşturulamadı.".to_string())?;
    Ok((job, payload))
}

pub fn generate_preview_job_cancellable(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    image_cache: &ImageCache,
    cancel: &AtomicBool,
) -> Result<(GeneratedJob, JobPreviewPayload), String> {
    let (job, preview) =
        generate_job_internal(shapes, layers, machine, Some(image_cache), true, Some(cancel))?;
    let payload = preview.ok_or_else(|| "Önizleme verisi oluşturulamadı.".to_string())?;
    Ok((job, payload))
}

pub fn generate_frame_gcode(
    shapes: &[CanvasShape],
    layers: &[LayerConfig],
    machine: &MachineConfig,
    low_power_fire: bool,
    fire_percent: f64,
    frame_mode: &str,
) -> Result<(Vec<String>, BoundsMm), String> {
    let start_offset = resolve_start_offset_ext(shapes, layers, machine, false);
    let mut all_pts: Vec<[f64; 2]> = Vec::new();
    for layer in layers {
        let allow_for_frame = layer.output || (layer.is_tool_layer && layer.visible);
        if !allow_for_frame {
            continue;
        }
        for shape in shapes {
            if shape_layer_id(shape) == layer.id {
                match shape {
                    CanvasShape::Image {
                        x,
                        y,
                        width,
                        height,
                        rotation,
                        ..
                    } => {
                        for p in rect_corners_rotated(*x, *y, *width, *height, *rotation) {
                            all_pts.push(transform_machine_pt_with_offset(p, machine, start_offset));
                        }
                    }
                    _ => {
                        for (pts, _) in shape_to_polylines(shape) {
                            for p in pts {
                                all_pts.push(transform_machine_pt_with_offset(p, machine, start_offset));
                            }
                        }
                    }
                }
            }
        }
    }

    let bounds = compute_bounds(&all_pts)
        .ok_or_else(|| "Çerçeveleme için aktif katmanda şekil bulunamadı.".to_string())?;

    let s_max = if machine.s_max.is_finite() && machine.s_max > 0.0 {
        machine.s_max
    } else {
        1000.0
    };

    let wcs_upper = machine.wcs.trim().to_uppercase();
    let mut lines = vec!["G21".to_string(), "G90".to_string()];
    if matches!(wcs_upper.as_str(), "G55" | "G56" | "G57" | "G58" | "G59") {
        lines.push(wcs_upper);
    }
    lines.push("M5".to_string());

    let use_hull = frame_mode.trim().eq_ignore_ascii_case("hull");
    let mut frame_pts: Vec<[f64; 2]> = if use_hull {
        let hull = compute_convex_hull(all_pts);
        if hull.len() >= 3 {
            hull
        } else {
            vec![
                [bounds.min_x, bounds.min_y],
                [bounds.max_x, bounds.min_y],
                [bounds.max_x, bounds.max_y],
                [bounds.min_x, bounds.max_y],
            ]
        }
    } else {
        vec![
            [bounds.min_x, bounds.min_y],
            [bounds.max_x, bounds.min_y],
            [bounds.max_x, bounds.max_y],
            [bounds.min_x, bounds.max_y],
        ]
    };

    if machine.pointer_offset_enabled && !low_power_fire && machine.start_from.trim() == "absolute" {
        let ox = if machine.pointer_offset_x_mm.is_finite() {
            machine.pointer_offset_x_mm
        } else {
            0.0
        };
        let oy = if machine.pointer_offset_y_mm.is_finite() {
            machine.pointer_offset_y_mm
        } else {
            0.0
        };
        for pt in &mut frame_pts {
            pt[0] -= ox;
            pt[1] -= oy;
        }
    }

    lines.push(format!("G0 X{:.3} Y{:.3}", frame_pts[0][0], frame_pts[0][1]));

    if low_power_fire {
        let safe_pct = fire_percent.clamp(0.1, 2.0);
        let s_low = scale_power_to_s(safe_pct, s_max).max(1);
        lines.push(format!("M3 S{s_low}"));
        for (i, pt) in frame_pts.iter().enumerate().skip(1) {
            if i == 1 {
                lines.push(format!("G1 X{:.3} Y{:.3} F1500", pt[0], pt[1]));
            } else {
                lines.push(format!("G1 X{:.3} Y{:.3}", pt[0], pt[1]));
            }
        }
        lines.push(format!("G1 X{:.3} Y{:.3}", frame_pts[0][0], frame_pts[0][1]));
    } else {
        for pt in frame_pts.iter().skip(1) {
            lines.push(format!("G0 X{:.3} Y{:.3}", pt[0], pt[1]));
        }
        lines.push(format!("G0 X{:.3} Y{:.3}", frame_pts[0][0], frame_pts[0][1]));
    }

    lines.push("M5".to_string());
    Ok((lines, bounds))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_layers() -> Vec<LayerConfig> {
        vec![LayerConfig::default()]
    }

    #[test]
    fn rotates_rectangle_ccw_around_center() {
        let rect = CanvasShape::Rect {
            id: "r1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 10.0,
            rotation: 90.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let (pts, closed) = shape_to_polyline(&rect);
        assert!(closed);
        assert_eq!(pts.len(), 4);
        let b = compute_bounds(&pts).expect("bounds");
        assert!((b.min_x - 15.0).abs() < 1e-6);
        assert!((b.max_x - 25.0).abs() < 1e-6);
        assert!((b.min_y - 5.0).abs() < 1e-6);
        assert!((b.max_y - 25.0).abs() < 1e-6);
    }

    #[test]
    fn scales_power_using_machine_s_max_255() {
        assert_eq!(scale_power_to_s(50.0, 255.0), 128);
        assert_eq!(scale_power_to_s(100.0, 1000.0), 1000);
        assert_eq!(scale_power_to_s(0.0, 1000.0), 0);

        let machine = MachineConfig {
            s_max: 255.0,
            ..Default::default()
        };
        let shapes = vec![CanvasShape::Line {
            id: "l1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x1: 0.0,
            y1: 0.0,
            x2: 10.0,
            y2: 0.0,
        }];
        let job = generate_gcode(&shapes, &sample_layers(), &machine).expect("gcode");
        assert!(job.lines.iter().any(|l| l.contains("S128")));
        assert!((job.summary.cut_distance_mm - 10.0).abs() < 1e-2);
    }

    #[test]
    fn circle_is_closed_and_72_segments() {
        let circle = CanvasShape::Circle {
            id: "c1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            fill_style: None,
        };
        let (pts, closed) = shape_to_polyline(&circle);
        assert!(closed);
        assert_eq!(pts.len(), 72);
        let machine = MachineConfig::default();
        let job = generate_gcode(&[circle], &sample_layers(), &machine).expect("gcode");
        assert!((job.summary.cut_distance_mm - 62.8).abs() < 0.2);
    }

    #[test]
    fn frame_clamps_fire_power_to_2_percent() {
        let shapes = vec![CanvasShape::Rect {
            id: "r1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 20.0,
            y: 30.0,
            width: 40.0,
            height: 50.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        }];
        let machine = MachineConfig::default();
        let (lines, bounds) =
            generate_frame_gcode(&shapes, &sample_layers(), &machine, true, 50.0, "box").expect("frame");
        assert_eq!(bounds.min_x, 20.0);
        assert_eq!(bounds.max_x, 60.0);
        assert_eq!(bounds.min_y, 30.0);
        assert_eq!(bounds.max_y, 80.0);
        assert!(lines.iter().any(|l| l == "M3 S20"));
        assert_eq!(lines.last().map(String::as_str), Some("M5"));
    }

    #[test]
    fn transforms_vector_and_orders_nearest_neighbor() {
        let vec_shape = CanvasShape::Vector {
            id: "v1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 10.0,
            rotation: 0.0,
            orig_width: 10.0,
            orig_height: 5.0,
            paths: vec![
                VectorSubpath {
                    points: vec![[8.0, 0.0], [10.0, 0.0]],
                    closed: false,
                    ..Default::default()
                },
                VectorSubpath {
                    points: vec![[0.0, 0.0], [2.0, 0.0]],
                    closed: false,
                    ..Default::default()
                },
            ],
            fill_style: None,
        };
        let job = generate_gcode(&[vec_shape], &sample_layers(), &MachineConfig::default())
            .expect("vector gcode");
        let first_g0 = job.lines.iter().find(|l| l.starts_with("G0 ")).expect("ilk G0");
        assert!(first_g0.starts_with("G0 X10.000 Y10.000"));
    }

    #[test]
    fn emits_bidirectional_rle_raster_gcode_with_clamped_overscan() {
        let cache = ImageCache::default();
        let intensity_map = vec![
            255, 255, 0, 255,
            0, 0, 0, 0,
            255, 255, 255, 255,
        ];
        let width_mm = 4.0;
        let height_mm = 3.0;
        let dpi = (4.0 / width_mm) * 25.4;
        cache.insert(
            "img-r".into(),
            CachedRasterImage {
                width_px: 4,
                height_px: 3,
                dpi,
                mode: "threshold".into(),
                intensity_map,
            },
        );

        let shape = CanvasShape::Image {
            id: "img-r".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            x: 1.0,
            y: 0.0,
            width: width_mm,
            height: height_mm,
            rotation: 0.0,
            file_path: "unused.png".into(),
            dpi,
            mode: "threshold".into(),
            brightness: 0,
            contrast: 0.0,
            invert: false,
            gamma: 1.0,
            enhance_amount: 0.0,
            min_power: 10.0,
            max_power: 80.0,
            overscan_mm: 5.0,
            crop: None,
        };
        let machine = MachineConfig {
            work_width_mm: 8.0,
            work_height_mm: 20.0,
            s_max: 1000.0,
            ..Default::default()
        };

        let (job, preview) =
            generate_preview_job(&[shape], &sample_layers(), &machine, &cache).expect("raster");

        let g91_count = job.lines.iter().filter(|l| l.as_str() == "G91").count();
        let g90_count = job.lines.iter().filter(|l| l.as_str() == "G90").count();
        assert_eq!(g91_count, 2);
        assert_eq!(g90_count, 3);
        assert!(job.lines.iter().any(|l| l.starts_with("G0 X0.000 ")));
        assert!(job.lines.iter().any(|l| l.starts_with("G0 X8.000 ")));
        assert!(job.lines.iter().any(|l| l.contains("G1 X4.000 S800")));
        assert!(job.lines.iter().any(|l| l.contains("G1 X-")));
        assert!(!preview.segments.is_empty());
        assert!(preview
            .segments
            .iter()
            .all(|s| s.x1 >= -1e-4 && s.x1 <= 8.001 && s.x2 >= -1e-4 && s.x2 <= 8.001));
    }

    #[test]
    fn rounded_rect_perimeter_matches_formula() {
        let w = 40.0;
        let h = 20.0;
        let r = 5.0;
        let rect = CanvasShape::Rect {
            id: "rr1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: w,
            height: h,
            rotation: 0.0,
            corner_radius: r,
            corner_radii: None,
            fill_style: None,
        };
        let job = generate_gcode(&[rect], &sample_layers(), &MachineConfig::default())
            .expect("rounded rect");
        let expected = 2.0 * (w + h) - (8.0 - TAU) * r;
        assert!((job.summary.cut_distance_mm - expected).abs() < 0.2);
    }

    #[test]
    fn fill_and_cross_hatch_respects_holes() {
        let outer = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let hole = vec![[3.0, 3.0], [7.0, 3.0], [7.0, 7.0], [3.0, 7.0]];
        let lines_1 = generate_fill_scanlines(&[(outer.clone(), true), (hole.clone(), true)], 1.0, 0.0, false, 0.0);
        let lines_2 = generate_fill_scanlines(&[(outer, true), (hole, true)], 1.0, 0.0, true, 0.0);
        assert!(lines_1.len() >= 10, "delik nedeniyle orta satırlar ikiye bölünmeli: {}", lines_1.len());
        assert!(lines_2.len() >= lines_1.len() * 2 - 2);
    }

    #[test]
    fn offset_fill_produces_inward_rings() {
        let sq = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let rings = generate_offset_fill_contours(&[(sq, true)], 1.0, None, Instant::now())
            .expect("offset fill");
        assert!(rings.len() >= 4, "rings={}", rings.len());
    }

    #[test]
    fn tabs_overcut_and_lead_in_emit_expected_gcode() {
        let layer = LayerConfig {
            tabs_enabled: true,
            tab_spacing_mm: 20.0,
            tab_size_mm: 2.0,
            lead_in_mm: 2.0,
            lead_out_mm: 2.0,
            overcut_mm: 1.5,
            ..Default::default()
        };
        let rect = CanvasShape::Rect {
            id: "r-tab".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let job = generate_gcode(&[rect], &[layer], &MachineConfig::default()).expect("tabs");
        // Köprü (tab) için hareket ortasında S0 komutları olmalı
        let s0_moves = job.lines.iter().filter(|l| l.starts_with("G1 X") && l.ends_with(" S0")).count();
        assert!(s0_moves >= 4, "s0_moves={s0_moves}");
    }

    #[test]
    fn rotary_and_print_cut_transform_coordinates() {
        let m_pc = MachineConfig {
            print_cut_enabled: true,
            print_cut_design_p1: [0.0, 0.0],
            print_cut_design_p2: [10.0, 0.0],
            print_cut_machine_p1: [5.0, 5.0],
            print_cut_machine_p2: [5.0, 15.0], // +90° CCW
            print_cut_scale: false,
            ..Default::default()
        };
        let tp = transform_machine_pt([10.0, 0.0], &m_pc);
        assert!((tp[0] - 5.0).abs() < 1e-4 && (tp[1] - 15.0).abs() < 1e-4);

        let m_rot = MachineConfig {
            rotary_enabled: true,
            rotary_diameter_mm: 100.0 / PI, // çevre = 100 mm
            rotary_mm_per_rotation: 360.0,
            ..Default::default()
        };
        let rp = transform_machine_pt([10.0, 50.0], &m_rot);
        assert!((rp[0] - 10.0).abs() < 1e-4);
        assert!((rp[1] - 180.0).abs() < 1e-4);
    }

    #[test]
    fn machine_origin_corners_transform_vectors_and_raster() {
        let m_tl = MachineConfig {
            work_width_mm: 100.0,
            work_height_mm: 80.0,
            machine_origin: "top_left".into(),
            ..Default::default()
        };
        let p_tl = transform_machine_pt([10.0, 20.0], &m_tl);
        assert!((p_tl[0] - 10.0).abs() < 1e-6);
        assert!((p_tl[1] - 60.0).abs() < 1e-6);

        let m_br = MachineConfig {
            work_width_mm: 100.0,
            work_height_mm: 80.0,
            machine_origin: "bottom_right".into(),
            ..Default::default()
        };
        let p_br = transform_machine_pt([10.0, 20.0], &m_br);
        assert!((p_br[0] - 90.0).abs() < 1e-6);
        assert!((p_br[1] - 20.0).abs() < 1e-6);

        // Asimetrik 2x1 raster: sol piksel yüksek güç, sağ piksel düşük güç
        let cache = ImageCache::default();
        let raster = CachedRasterImage {
            width_px: 2,
            height_px: 1,
            dpi: 25.4,
            mode: "grayscale".into(),
            intensity_map: vec![255, 64],
        };
        cache.insert("asym".into(), raster);

        let img = CanvasShape::Image {
            id: "asym".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            x: 10.0,
            y: 10.0,
            width: 2.0,
            height: 1.0,
            rotation: 0.0,
            file_path: "asym.png".into(),
            dpi: 25.4,
            mode: "grayscale".into(),
            brightness: 0,
            contrast: 0.0,
            invert: false,
            gamma: 1.0,
            enhance_amount: 0.0,
            min_power: 0.0,
            max_power: 100.0,
            overscan_mm: 0.0,
            crop: None,
        };
        let (job, _) = generate_preview_job(&[img], &sample_layers(), &m_br, &cache).expect("raster br");
        // bottom_right'da x=10..12 → makine x=88..90; soldan sağa taramada ilk piksel x=12 (64→251), sonra x=10 (255→1000)
        assert!(job.lines.iter().any(|l| l.starts_with("G0 X88.000 Y10.500")), "{:?}", job.lines);
        let idx_low = job.lines.iter().position(|l| l.contains("S251")).expect("low");
        let idx_high = job.lines.iter().position(|l| l.contains("S1000")).expect("high");
        assert!(idx_low < idx_high, "flip_x'te önce sağdaki düşük güç, sonra soldaki yüksek güç gelmeli: {:?}", job.lines);
    }

    #[test]
    fn start_from_user_origin_and_current_pos_align_anchors() {
        let rect = CanvasShape::Rect {
            id: "r1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        // Merkez (20,15) → user_origin (100,50) => offset (+80,+35) => x:90..110, y:45..55
        let m_uo = MachineConfig {
            start_from: "user_origin".into(),
            job_origin: "mc".into(),
            user_origin_mm: [100.0, 50.0],
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let j_uo = generate_gcode(std::slice::from_ref(&rect), &sample_layers(), &m_uo).expect("uo");
        assert!((j_uo.summary.bounds.min_x - 90.0).abs() < 1e-3);
        assert!((j_uo.summary.bounds.max_x - 110.0).abs() < 1e-3);
        assert!((j_uo.summary.bounds.min_y - 45.0).abs() < 1e-3);
        assert!((j_uo.summary.bounds.max_y - 55.0).abs() < 1e-3);

        // Sağ-üst (30,20) → current_pos (50,60) => offset (+20,+40) => x:30..50, y:50..60
        let m_cp = MachineConfig {
            start_from: "current_position".into(),
            job_origin: "tr".into(),
            current_pos_mm: [50.0, 60.0],
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let j_cp = generate_gcode(&[rect], &sample_layers(), &m_cp).expect("cp");
        assert!((j_cp.summary.bounds.min_x - 30.0).abs() < 1e-3);
        assert!((j_cp.summary.bounds.max_x - 50.0).abs() < 1e-3);
        assert!((j_cp.summary.bounds.min_y - 50.0).abs() < 1e-3);
        assert!((j_cp.summary.bounds.max_y - 60.0).abs() < 1e-3);
    }

    #[test]
    fn finish_modes_wcs_and_soft_limit_warnings() {
        let rect = CanvasShape::Rect {
            id: "r1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let m_stay = MachineConfig {
            finish_mode: "stay".into(),
            wcs: "G55".into(),
            ..Default::default()
        };
        let j_stay = generate_gcode(std::slice::from_ref(&rect), &sample_layers(), &m_stay).expect("stay");
        assert!(j_stay.lines.iter().any(|l| l == "G55"));
        assert_eq!(j_stay.lines.last().map(String::as_str), Some("M5"));
        assert!(j_stay.summary.warnings.is_empty());

        let m_park = MachineConfig {
            finish_mode: "park".into(),
            finish_pos_mm: [250.0, 280.0],
            ..Default::default()
        };
        let j_park = generate_gcode(std::slice::from_ref(&rect), &sample_layers(), &m_park).expect("park");
        assert_eq!(
            j_park.lines.last().map(String::as_str),
            Some("G0 X250.000 Y280.000")
        );

        let m_over = MachineConfig {
            work_width_mm: 20.0,
            work_height_mm: 20.0,
            ..Default::default()
        };
        let j_over = generate_gcode(&[rect], &sample_layers(), &m_over).expect("over");
        assert!(!j_over.summary.warnings.is_empty(), "soft-limit uyarısı bekleniyordu");
    }

    #[test]
    fn rect_independent_corner_radii_rounds_only_selected_corners() {
        let rect = CanvasShape::Rect {
            id: "r-indep".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 40.0,
            height: 30.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: Some([10.0, 0.0, 5.0, 0.0]), // tl=10, tr=0, br=5, bl=0,
            fill_style: None,
        };
        let (pts, closed) = shape_to_polyline(&rect);
        assert!(closed);
        // br (9) + tr (1) + tl (9) + bl (1) = 20 nokta
        assert_eq!(pts.len(), 20, "pts={}", pts.len());
        // tr (50, 40) ve bl (10, 10) keskin kalmalı
        assert!(pts.iter().any(|p| (p[0] - 50.0).abs() < 1e-6 && (p[1] - 40.0).abs() < 1e-6));
        assert!(pts.iter().any(|p| (p[0] - 10.0).abs() < 1e-6 && (p[1] - 10.0).abs() < 1e-6));
        // tl (10, 40) ve br (50, 10) yuvarlatıldığı için tam köşe noktası olmamalı
        assert!(!pts.iter().any(|p| (p[0] - 10.0).abs() < 1e-6 && (p[1] - 40.0).abs() < 1e-6));
        assert!(!pts.iter().any(|p| (p[0] - 50.0).abs() < 1e-6 && (p[1] - 10.0).abs() < 1e-6));
    }

    #[test]
    fn custom_start_preserves_user_start_node_and_direction() {
        // (0,0) makineye daha yakın ama kullanıcı (20,20)'yi başlangıç seçmiş (custom_start: true)
        let vec_shape = CanvasShape::Vector {
            id: "v-start".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            orig_width: 20.0,
            orig_height: 20.0,
            paths: vec![VectorSubpath {
                points: vec![[20.0, 20.0], [0.0, 20.0], [0.0, 0.0], [20.0, 0.0]],
                closed: true,
                custom_start: true,
            }],
            fill_style: None,
        };
        let layer = LayerConfig {
            cut_direction: "cw".into(), // custom_start olduğu için ters çevrilmemeli
            ..Default::default()
        };
        let job = generate_gcode(&[vec_shape], &[layer], &MachineConfig::default()).expect("custom start");
        let first_g0 = job.lines.iter().find(|l| l.starts_with("G0 ")).expect("ilk G0");
        assert!(first_g0.starts_with("G0 X20.000 Y20.000"), "first_g0={first_g0}");
        let first_g1 = job.lines.iter().find(|l| l.starts_with("G1 X")).expect("ilk G1");
        assert!(first_g1.starts_with("G1 X0.000 Y20.000"), "first_g1={first_g1}");
    }

    #[test]
    fn layer_air_assist_constant_power_and_z_step_emit_gcode() {
        let rect = CanvasShape::Rect {
            id: "r-adv".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            passes: 3,
            air_assist: true,
            constant_power: true,
            z_step_per_pass_mm: 1.0,
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[layer], &MachineConfig::default()).expect("adv layer");
        assert!(job.lines.iter().any(|l| l == "M8"));
        assert!(job.lines.iter().any(|l| l == "M9"));
        assert!(job.lines.iter().any(|l| l == "M3 S0"));
        assert!(job.lines.iter().any(|l| l == "M4 S0"));
        let z_down = job.lines.iter().filter(|l| l.as_str() == "G0 Z-1.000").count();
        assert_eq!(z_down, 2, "3 geçişte 2 kez Z-1.000 inmeli: {:?}", job.lines);
        assert!(job.lines.iter().any(|l| l == "G0 Z2.000"), "katman sonunda Z geri kalkmalı");
    }

    #[test]
    fn cut_inner_first_orders_hole_before_outer_contour() {
        let outer = CanvasShape::Rect {
            id: "outer".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 40.0,
            height: 40.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let inner = CanvasShape::Rect {
            id: "inner".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 15.0,
            y: 15.0,
            width: 10.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let machine = MachineConfig {
            optimization: OptimizationConfig {
                cut_inner_first: true,
                reduce_travel: true,
                ..Default::default()
            },
            ..Default::default()
        };
        let job = generate_gcode(&[outer, inner], &sample_layers(), &machine).expect("inner first");
        let first_cut_g0 = job.lines.iter().find(|l| l.starts_with("G0 X")).expect("ilk G0");
        assert!(
            first_cut_g0.starts_with("G0 X15.000") || first_cut_g0.starts_with("G0 X25.000"),
            "Önce iç delik kesilmeli, ilk G0={first_cut_g0}"
        );
    }

    #[test]
    fn remove_overlapping_lines_drops_shared_wall() {
        let left = CanvasShape::Rect {
            id: "b1".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let right = CanvasShape::Rect {
            id: "b2".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let m_normal = MachineConfig::default();
        let m_dedup = MachineConfig {
            optimization: OptimizationConfig {
                remove_overlapping_lines: true,
                overlap_tolerance_mm: 0.05,
                ..Default::default()
            },
            ..Default::default()
        };
        let j_norm = generate_gcode(&[left.clone(), right.clone()], &sample_layers(), &m_normal).expect("norm");
        let j_dedup = generate_gcode(&[left, right], &sample_layers(), &m_dedup).expect("dedup");
        // Ortak 10mm duvar tekilleştirildiğinde toplam kesim mesafesi 80mm -> 70mm olmalı
        assert!((j_norm.summary.cut_distance_mm - 80.0).abs() < 0.2);
        assert!((j_dedup.summary.cut_distance_mm - 70.0).abs() < 0.2);
    }

    #[test]
    fn scanning_offset_interpolates_and_shifts_bidirectional_scanlines() {
        let table = vec![
            ScanningOffsetEntry { speed_mm_min: 1000.0, line_shift_mm: 0.1 },
            ScanningOffsetEntry { speed_mm_min: 3000.0, line_shift_mm: 0.3 },
        ];
        assert!((interpolate_scanning_offset(&table, 2000.0) - 0.2).abs() < 1e-6);
        assert!((interpolate_scanning_offset(&table, 500.0) - 0.1).abs() < 1e-6);
        assert!((interpolate_scanning_offset(&table, 5000.0) - 0.3).abs() < 1e-6);

        let sq = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 4.0], [0.0, 4.0]];
        let shifted = generate_fill_scanlines(&[(sq, true)], 1.0, 0.0, false, 0.25);
        assert!(shifted.len() >= 2);
        // İlk satır L->R: +0.25 -> 0.25..10.25, ikinci satır R->L: -0.25 -> 9.75..-0.25
        assert!((shifted[0].0[0][0] - 0.25).abs() < 1e-4);
        assert!((shifted[0].0[1][0] - 10.25).abs() < 1e-4);
        assert!((shifted[1].0[0][0] - 9.75).abs() < 1e-4);
        assert!((shifted[1].0[1][0] - (-0.25)).abs() < 1e-4);
    }

    #[test]
    fn convex_hull_frame_traces_polygon_and_tool_layer_skipped_in_gcode() {
        let cut_layer = LayerConfig::default();
        let tool_layer = LayerConfig {
            id: "layer-tool-1".into(),
            name: "T1 Kılavuz".into(),
            color: "#F97316".into(),
            output: false,
            is_tool_layer: true,
            visible: true,
            ..Default::default()
        };
        let tri = CanvasShape::Vector {
            id: "tri".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 30.0,
            height: 20.0,
            rotation: 0.0,
            orig_width: 30.0,
            orig_height: 20.0,
            paths: vec![VectorSubpath {
                points: vec![[0.0, 0.0], [30.0, 0.0], [15.0, 20.0]],
                closed: true,
                ..Default::default()
            }],
            fill_style: None,
        };
        let tool_rect = CanvasShape::Rect {
            id: "tool-guide".into(),
            layer_id: "layer-tool-1".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 50.0,
            height: 40.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layers = vec![cut_layer, tool_layer];
        let machine = MachineConfig {
            custom_start_gcode: "; START_HOOK".into(),
            custom_end_gcode: "; END_HOOK".into(),
            ..Default::default()
        };

        // G-code üretiminde tool_layer (50x40) atlanmalı, yalnızca üçgen (10..40, 10..30) kesilmeli
        let job = generate_gcode(&[tri.clone(), tool_rect.clone()], &layers, &machine).expect("gcode");
        assert!(job.lines.iter().any(|l| l == "; START_HOOK"));
        assert!(job.lines.iter().any(|l| l == "; END_HOOK"));
        assert!(job.summary.bounds.min_x >= 9.9 && job.summary.bounds.max_x <= 40.1);

        // Convex hull çerçeveleme üçgenin 3 köşesini izlemeli (kutu değil)
        let (hull_lines, _) = generate_frame_gcode(&[tri], &layers[..1], &MachineConfig::default(), false, 1.0, "hull")
            .expect("hull frame");
        let g0_moves = hull_lines.iter().filter(|l| l.starts_with("G0 X")).count();
        assert_eq!(g0_moves, 4, "3 köşeli zarf: başlangıç + 3 kenar = 4 G0 olmalı: {:?}", hull_lines);

        // Tool layer görünürken çerçevelemeye dahil olmalı
        let (_, frame_bounds) =
            generate_frame_gcode(&[tool_rect], &layers, &MachineConfig::default(), false, 1.0, "box")
                .expect("tool frame");
        assert!((frame_bounds.max_x - 50.0).abs() < 1e-4);
    }

    #[test]
    fn vector_fill_overscan_and_perforation_emit_expected_gcode() {
        let rect = CanvasShape::Rect {
            id: "r-os".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 4.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let fill_layer = LayerConfig {
            mode: "fill".into(),
            line_interval_mm: 2.0,
            fill_overscan_mm: 3.0,
            ..Default::default()
        };
        let job_fill = generate_gcode(std::slice::from_ref(&rect), &[fill_layer], &MachineConfig::default()).expect("fill os");
        assert!(
            job_fill.lines.iter().any(|l| l.starts_with("G0 X7.000")),
            "3mm overscan 10->7mm başlamalı: {:?}",
            job_fill.lines
        );
        assert!(
            job_fill.lines.iter().any(|l| l.starts_with("G1 X33.000") && l.ends_with("S0")),
            "3mm overscan 30->33mm S0 bitmeli: {:?}",
            job_fill.lines
        );

        let perf_layer = LayerConfig {
            mode: "line".into(),
            perforation_enabled: true,
            perforation_cut_mm: 4.0,
            perforation_skip_mm: 2.0,
            ..Default::default()
        };
        let job_perf = generate_gcode(&[rect], &[perf_layer], &MachineConfig::default()).expect("perf");
        let s0_segs = job_perf
            .lines
            .iter()
            .filter(|l| l.starts_with("G1 X") && l.ends_with(" S0"))
            .count();
        assert!(s0_segs >= 6, "48mm çevrede en az 6 perforasyon boşluğu olmalı: {s0_segs}");
    }

    #[test]
    fn fill_group_mode_individual_and_sub_layers_emit_expected_gcode() {
        let a = CanvasShape::Rect {
            id: "a".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 4.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let b = CanvasShape::Rect {
            id: "b".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 50.0,
            manual_tabs: Vec::new(),
            x: 100.0,
            y: 0.0,
            width: 10.0,
            height: 4.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            mode: "fill".into(),
            power_percent: 80.0,
            speed_mm_min: 1000.0,
            line_interval_mm: 2.0,
            fill_group_mode: "individual".into(),
            sub_layers: vec![SubLayerConfig {
                mode: "line".into(),
                speed_mm_min: 400.0,
                power_percent: 100.0,
                passes: 1,
                line_interval_mm: 0.15,
                fill_angle_deg: 0.0,
                cross_hatch: false,
                fill_overscan_mm: 0.0,
                kerf_offset_mm: 0.0,
                air_assist: false,
                constant_power: false,
                z_step_per_pass_mm: 0.0,
                perforation_enabled: false,
                perforation_cut_mm: 3.0,
                perforation_skip_mm: 1.5,
            }],
            ..Default::default()
        };
        let job = generate_gcode(&[a, b], &[layer], &MachineConfig::default()).expect("ind + sub");
        // a tam güç 80% -> S800, b power_scale=50% -> S400, sub-layer line -> F400 S1000
        assert!(job.lines.iter().any(|l| l.contains("S800")));
        assert!(job.lines.iter().any(|l| l.contains("S400")));
        assert!(job.lines.iter().any(|l| l.contains("F400")));
        assert!(job.lines.iter().any(|l| l.contains("S1000")));
    }

    #[test]
    fn power_scale_ramp_mode_and_manual_tabs_emit_expected_gcode() {
        let rect = CanvasShape::Rect {
            id: "r-mt".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 80.0,
            manual_tabs: vec![[20.0, 10.0]], // Alt kenarın tam ortası
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let line_layer = LayerConfig {
            mode: "line".into(),
            power_percent: 100.0,
            tab_size_mm: 2.0,
            ..Default::default()
        };
        let job_mt = generate_gcode(std::slice::from_ref(&rect), &[line_layer], &MachineConfig::default()).expect("manual tab");
        assert!(job_mt.lines.iter().any(|l| l.contains("S800")), "power_scale=%80 -> S800");
        assert!(
            job_mt.lines.iter().any(|l| l.starts_with("G1 X21.000 Y10.000 S0") || l.starts_with("G1 X19.000 Y10.000 S0")),
            "Manuel köprü S0 boşluğu bekleniyordu: {:?}",
            job_mt.lines
        );

        let ramp_layer = LayerConfig {
            mode: "fill".into(),
            power_percent: 90.0,
            line_interval_mm: 1.0,
            ramp_enabled: true,
            ramp_length_mm: 2.0,
            ramp_outer_power_pct: 20.0,
            ..Default::default()
        };
        let job_ramp = generate_gcode(&[rect], &[ramp_layer], &MachineConfig::default()).expect("ramp");
        assert!(job_ramp.lines.len() > 25, "ramp halkaları ek hareket üretmeli");
    }

    #[test]
    fn emits_g2_g3_arcs_when_arc_fitting_enabled() {
        let circle = CanvasShape::Circle {
            id: "c-arc".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 20.0,
            y: 20.0,
            width: 50.0,
            height: 50.0,
            rotation: 0.0,
            fill_style: None,
        };
        let layer = LayerConfig {
            mode: "line".into(),
            power_percent: 60.0,
            ..Default::default()
        };
        let machine = MachineConfig {
            enable_arc_fitting: true,
            arc_tolerance_mm: 0.05,
            ..Default::default()
        };
        let job = generate_gcode(&[circle], &[layer], &machine).expect("arc fit job");
        let arc_lines = job
            .lines
            .iter()
            .filter(|l| l.starts_with("G2 ") || l.starts_with("G3 "))
            .count();
        assert!(arc_lines >= 2, "G2/G3 yay satırı bekleniyordu: {:?}", job.lines);
        assert!(job.lines.len() < 30, "72 segmentlik daire sıkışmalı: {} satır", job.lines.len());
    }

    #[test]
    fn tangent_arc_lead_in_and_smart_tab_power_and_corner_exclusion() {
        let rect = CanvasShape::Rect {
            id: "r-st".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: vec![[20.0, 10.0]],
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            mode: "line".into(),
            power_percent: 100.0,
            lead_in_mm: 3.0,
            lead_in_type: "arc".into(),
            tab_size_mm: 2.0,
            tab_power_percent: 15.0,
            tab_exclude_corners: true,
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[layer], &MachineConfig::default()).expect("smart tabs");
        assert!(
            job.lines.iter().any(|l| l.contains("S150")),
            "Sekme gücü %15 -> S150 bekleniyordu: {:?}",
            job.lines
        );
        assert!(job.lines.len() > 14, "Teğetsel yay girişi ara noktalar üretmeli");
    }

    #[test]
    fn auto_z_focus_emits_initial_z_move() {
        let rect = CanvasShape::Rect {
            id: "r-zf".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let m = MachineConfig {
            auto_z_focus_enabled: true,
            material_thickness_mm: 3.0,
            focus_z_offset_mm: 5.5,
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[LayerConfig::default()], &m).expect("auto z");
        assert!(
            job.lines.iter().any(|l| l == "G0 Z8.500"),
            "Auto Z-Focus G0 Z8.500 bekleniyordu: {:?}",
            &job.lines[..job.lines.len().min(10)]
        );
    }

    #[test]
    fn vinyl_plotter_mode_emits_drag_knife_servo_and_hpgl() {
        let rect = CanvasShape::Rect {
            id: "r-vn".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let mut m = MachineConfig {
            machine_mode: "vinyl_plotter".into(),
            vinyl: VinylPlotterConfig {
                mechanism: "servo".into(),
                pen_up_val: 90.0,
                pen_down_val: 25.0,
                pen_dwell_sec: 0.1,
                blade_offset_mm: 0.35,
                swivel_min_angle_deg: 20.0,
                output_hpgl: false,
                overcut_mm: 0.3,
                hpgl_force_gf: 0,
                mirror_horizontal: false,
                hpgl_endpoint: String::new(),
                ..Default::default()
            },
            ..Default::default()
        };
        let job_servo = generate_gcode(std::slice::from_ref(&rect), &[LayerConfig::default()], &m).expect("servo");
        assert!(job_servo.lines.iter().any(|l| l == "M3 S25"));
        assert!(job_servo.lines.iter().any(|l| l == "M3 S90"));
        assert!(job_servo.lines.len() > 25, "drag-knife swivel hareketleri eklenmeli");

        m.vinyl.output_hpgl = true;
        let job_hpgl = generate_gcode(&[rect], &[LayerConfig::default()], &m).expect("hpgl");
        assert_eq!(job_hpgl.lines[0], "IN;");
        assert!(job_hpgl.lines.iter().any(|l| l.starts_with("PD")));
    }

    #[test]
    fn vinyl_plotter_htv_mirror_multipass_and_hpgl_force() {
        let line = CanvasShape::Line {
            id: "l-htv".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x1: 10.0,
            y1: 5.0,
            x2: 30.0,
            y2: 5.0,
        };
        let layer = LayerConfig {
            passes: 2,
            ..Default::default()
        };
        let m = MachineConfig {
            machine_mode: "vinyl_plotter".into(),
            vinyl: VinylPlotterConfig {
                mechanism: "hpgl".into(),
                blade_offset_mm: 0.0,
                output_hpgl: true,
                hpgl_force_gf: 15,
                mirror_horizontal: true,
                ..Default::default()
            },
            ..Default::default()
        };
        let job = generate_gcode(&[line], &[layer], &m).expect("htv hpgl");
        assert!(job.lines.iter().any(|l| l == "FS15;"));
        // 2 passes => two PU1200,200; starts (mirrored: x1=10 -> 30mm => 1200 units)
        let start_count = job.lines.iter().filter(|l| *l == "PU1200,200;").count();
        assert_eq!(start_count, 2, "2 geçiş ve X aynalama uygulanmalı: {:?}", job.lines);
    }

    #[test]
    fn vinyl_plotter_emits_gpgl_and_dmpl() {
        let line = CanvasShape::Line {
            id: "l-pl".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x1: 0.0,
            y1: 0.0,
            x2: 10.0,
            y2: 0.0,
        };
        let mut m = MachineConfig {
            machine_mode: "vinyl_plotter".into(),
            vinyl: VinylPlotterConfig {
                mechanism: "gpgl".into(),
                blade_offset_mm: 0.0,
                hpgl_force_gf: 12,
                ..Default::default()
            },
            ..Default::default()
        };
        let j_gpgl = generate_gcode(std::slice::from_ref(&line), &[LayerConfig::default()], &m)
            .expect("gpgl");
        assert!(j_gpgl.lines.iter().any(|l| l == "FX12"));
        assert!(j_gpgl.lines.iter().any(|l| l.starts_with('D')));
        assert_eq!(j_gpgl.lines.last().map(String::as_str), Some("H"));

        m.vinyl.mechanism = "dmpl".into();
        let j_dmpl = generate_gcode(&[line], &[LayerConfig::default()], &m).expect("dmpl");
        assert_eq!(j_dmpl.lines[0], ";:HA");
        assert!(j_dmpl.lines.iter().any(|l| l.starts_with('U')));
        assert_eq!(j_dmpl.lines.last().map(String::as_str), Some("@"));
    }

    #[test]
    fn cnc_mode_is_rejected_in_cutcore() {
        let rect = CanvasShape::Rect {
            id: "r-cnc".into(),
            layer_id: "layer-cut".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 20.0,
            y: 20.0,
            width: 30.0,
            height: 30.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let m = MachineConfig {
            machine_mode: "cnc".into(),
            cnc: CncGlobalConfig {
                safe_z_mm: 6.0,
                max_rpm: 24000,
                probe_plate_mm: 2.0,
            },
            ..Default::default()
        };
        let layer = LayerConfig {
            cnc_op: "profile_outside".into(),
            cnc_tool_diameter_mm: 3.175,
            cnc_cut_depth_mm: 6.0,
            cnc_stepdown_mm: 2.0,
            cnc_spindle_rpm: 12000,
            ..Default::default()
        };
        let cache = ImageCache::default();
        let err = generate_preview_job(&[rect], &[layer], &m, &cache)
            .expect_err("CutCore must reject CNC mode");
        assert!(
            err.contains("vinil/plotter"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn motion_profile_changes_duration_and_breakdown_sums() {
        let rect = CanvasShape::Rect {
            id: "r_mot".into(),
            layer_id: "l_mot".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 40.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_mot".into(),
            mode: "fill".into(),
            speed_mm_min: 3000.0,
            power_percent: 60.0,
            line_interval_mm: 1.0,
            fill_overscan_mm: 3.0,
            ..Default::default()
        };
        let slow_m = MachineConfig {
            rapid_feed_mm_min: 2000.0,
            accel_x_mm_s2: 300.0,
            accel_y_mm_s2: 300.0,
            ..Default::default()
        };
        let fast_m = MachineConfig {
            rapid_feed_mm_min: 10000.0,
            accel_x_mm_s2: 3000.0,
            accel_y_mm_s2: 2000.0,
            ..Default::default()
        };
        let slow_job = generate_gcode(std::slice::from_ref(&rect), std::slice::from_ref(&layer), &slow_m).expect("slow");
        let fast_job = generate_gcode(&[rect], &[layer], &fast_m).expect("fast");

        assert!(
            fast_job.summary.estimated_duration_sec < slow_job.summary.estimated_duration_sec,
            "hızlı profil ({}) yavaş profilden ({}) kısa olmalı",
            fast_job.summary.estimated_duration_sec,
            slow_job.summary.estimated_duration_sec
        );
        for s in [&slow_job.summary, &fast_job.summary] {
            let sum = s.cut_duration_sec + s.travel_duration_sec + s.accel_duration_sec;
            assert!(
                (sum - s.estimated_duration_sec).abs() < 0.25,
                "kırılım toplamı ({sum:.2}) tahmini süreye ({:.2}) uymalı",
                s.estimated_duration_sec
            );
        }
    }

    #[test]
    fn fill_multi_island_row_uses_single_overscan_and_continuous_scan() {
        let r1 = CanvasShape::Rect {
            id: "r1".into(),
            layer_id: "l_fill".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 20.0,
            y: 20.0,
            width: 10.0,
            height: 4.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let r2 = CanvasShape::Rect {
            id: "r2".into(),
            layer_id: "l_fill".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 40.0,
            y: 20.0,
            width: 10.0,
            height: 4.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_fill".into(),
            mode: "fill".into(),
            speed_mm_min: 2400.0,
            power_percent: 50.0,
            line_interval_mm: 1.0,
            fill_angle_deg: 0.0,
            fill_overscan_mm: 3.0,
            ..Default::default()
        };
        let m = MachineConfig {
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let job = generate_gcode(&[r1, r2], &[layer], &m).expect("multi island fill");
        // 4 mm yükseklik / 1 mm aralık = 4 satır => her satırda yalnızca 1 G0 olmalı
        let g0_count = job.lines.iter().filter(|l| l.starts_with("G0 X")).count();
        assert_eq!(g0_count, 4, "4 satır için toplam 4 G0 olmalı, bulunan: {g0_count}");
        // İki ada arasındaki boşlukta S0 ile sürekli G1 geçişi olmalı
        let gap_s0_count = job
            .lines
            .iter()
            .filter(|l| l.starts_with("G1 X") && l.contains("S0"))
            .count();
        // Satır başına: lead-in + ada boşluğu + lead-out = 3 adet G1 S0 => 4 * 3 = 12
        assert_eq!(
            gap_s0_count, 12,
            "4 satırda 12 adet G1 S0 (lead-in/gap/lead-out) bekleniyordu, bulunan: {gap_s0_count}"
        );
    }

    #[test]
    fn low_laser_speed_emits_warning() {
        let rect = CanvasShape::Rect {
            id: "r_low".into(),
            layer_id: "l_low".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_low".into(),
            name: "Yavaş Test".into(),
            mode: "line".into(),
            speed_mm_min: 20.0,
            power_percent: 50.0,
            ..Default::default()
        };
        let m = MachineConfig::default();
        let job = generate_gcode(&[rect], &[layer], &m).expect("low speed job");
        assert!(
            job.summary
                .warnings
                .iter()
                .any(|w| w.contains("Yavaş Test") && w.contains("20 mm/dk")),
            "düşük hız uyarısı bekleniyordu, bulunan: {:?}",
            job.summary.warnings
        );
    }

    #[test]
    fn pointer_offset_shifts_absolute_frame_and_current_pos_job() {
        let rect = CanvasShape::Rect {
            id: "r_ptr".into(),
            layer_id: "l_ptr".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 50.0,
            y: 50.0,
            width: 20.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_ptr".into(),
            mode: "line".into(),
            speed_mm_min: 1000.0,
            power_percent: 50.0,
            ..Default::default()
        };
        let m_abs = MachineConfig {
            start_from: "absolute".into(),
            pointer_offset_enabled: true,
            pointer_offset_x_mm: -16.0,
            pointer_offset_y_mm: 2.0,
            ..Default::default()
        };
        let (frame_lines, _) =
            generate_frame_gcode(std::slice::from_ref(&rect), std::slice::from_ref(&layer), &m_abs, false, 1.0, "box")
                .expect("frame");
        // Mutlak çerçeveleme (low_power_fire=false) işaretçiyi x+16, y-2 konumuna götürmeli: 50-(-16)=66, 50-2=48
        assert!(
            frame_lines.iter().any(|l| l.starts_with("G0 X66.000 Y48.000")),
            "beklenen çerçeve başlangıcı G0 X66.000 Y48.000, bulunan: {:?}",
            frame_lines
        );

        let m_cp = MachineConfig {
            start_from: "current_position".into(),
            job_origin: "bl".into(),
            current_pos_mm: [100.0, 100.0],
            pointer_offset_enabled: true,
            pointer_offset_x_mm: -16.0,
            pointer_offset_y_mm: 2.0,
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[layer], &m_cp).expect("cp job");
        assert!(
            (job.summary.bounds.min_x - 84.0).abs() < 0.05
                && (job.summary.bounds.min_y - 102.0).abs() < 0.05,
            "current_position iş sınırları X=84, Y=102 olmalı, bulunan: {:?}",
            job.summary.bounds
        );
    }

    #[test]
    fn fast_whitespace_speeds_up_raster_and_fill_gaps() {
        // 1) Fill adaları arası boşluk
        let r1 = CanvasShape::Rect {
            id: "fw1".into(),
            layer_id: "l_fw".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 10.0,
            height: 2.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let r2 = CanvasShape::Rect {
            id: "fw2".into(),
            layer_id: "l_fw".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 30.0,
            y: 10.0,
            width: 10.0,
            height: 2.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_fw".into(),
            mode: "fill".into(),
            speed_mm_min: 1800.0,
            power_percent: 50.0,
            line_interval_mm: 1.0,
            fill_overscan_mm: 2.0,
            ..Default::default()
        };
        let m_fast = MachineConfig {
            fast_whitespace_enabled: true,
            fast_whitespace_speed_mm_min: 9000.0,
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let fill_job = generate_gcode(&[r1, r2], &[layer], &m_fast).expect("fill fast ws");
        assert!(
            fill_job.lines.iter().any(|l| l.contains("S0 F9000")),
            "fill boşluğunda F9000 bekleniyordu"
        );

        // 2) Raster boşluk RLE
        let raster = CachedRasterImage {
            width_px: 30,
            height_px: 1,
            dpi: 25.4,
            mode: "threshold".into(),
            intensity_map: (0..30).map(|i| if !(3..27).contains(&i) { 255 } else { 0 }).collect(),
        };
        let mut lines = Vec::new();
        let mut tracker = MotionTracker::new(false);
        emit_raster_gcode(
            &raster,
            10.0,
            10.0,
            30.0,
            1.0,
            0.0,
            1800.0,
            0.0,
            80.0,
            0.0,
            1,
            1000.0,
            &m_fast,
            [0.0, 0.0],
            &mut lines,
            &mut tracker,
        );
        assert!(
            lines.iter().any(|l| l.contains("S0 F9000")),
            "raster boşluğunda F9000 bekleniyordu, satırlar: {:?}",
            lines
        );
    }

    #[test]
    fn air_assist_m7_command_emits_m7_and_m9() {
        let rect = CanvasShape::Rect {
            id: "r_m7".into(),
            layer_id: "l_m7".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 15.0,
            height: 15.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_m7".into(),
            mode: "line".into(),
            speed_mm_min: 1000.0,
            power_percent: 50.0,
            air_assist: true,
            ..Default::default()
        };
        let m = MachineConfig {
            air_assist_cmd: "M7".into(),
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[layer], &m).expect("m7 job");
        assert!(job.lines.iter().any(|l| l == "M7"));
        assert!(!job.lines.iter().any(|l| l == "M8"));
        assert!(job.lines.iter().any(|l| l == "M9"));
    }

    #[test]
    fn relative_z_only_skips_absolute_z_focus_move() {
        let rect = CanvasShape::Rect {
            id: "r_rz".into(),
            layer_id: "l_rz".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 15.0,
            height: 15.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_rz".into(),
            mode: "line".into(),
            speed_mm_min: 1000.0,
            power_percent: 50.0,
            passes: 2,
            z_step_per_pass_mm: 1.0,
            ..Default::default()
        };
        let m = MachineConfig {
            auto_z_focus_enabled: true,
            material_thickness_mm: 3.0,
            focus_z_offset_mm: 10.0,
            relative_z_only: true,
            ..Default::default()
        };
        let job = generate_gcode(&[rect], &[layer], &m).expect("relative z job");
        assert!(
            !job.lines.iter().any(|l| l == "G0 Z13.000"),
            "relative_z_only açıkken mutlak G0 Z13.000 üretilmemeli"
        );
        assert!(
            job.lines.iter().any(|l| l == "G0 Z-1.000"),
            "çoklu geçişte göreli G0 Z-1.000 korunmalı"
        );
    }

    #[test]
    fn tabs_floating_point_boundary_does_not_infinite_loop() {
        let rect = CanvasShape::Rect {
            id: "r_tab_fp".into(),
            layer_id: "l_tab_fp".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 30.0000001,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_tab_fp".into(),
            mode: "line".into(),
            speed_mm_min: 1000.0,
            power_percent: 60.0,
            tabs_enabled: true,
            tab_spacing_mm: 10.0,
            tab_size_mm: 0.6,
            tab_exclude_corners: true,
            ..Default::default()
        };
        let m = MachineConfig::default();
        let job = generate_gcode(&[rect], &[layer], &m).expect("tabs job must finish");
        assert!(job.lines.len() > 5);
    }

    #[test]
    fn cancellable_job_aborts_immediately_when_flag_set() {
        let rect = CanvasShape::Rect {
            id: "r_cancel".into(),
            layer_id: "l_cancel".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_cancel".into(),
            mode: "fill".into(),
            speed_mm_min: 2000.0,
            power_percent: 50.0,
            ..Default::default()
        };
        let m = MachineConfig::default();
        let cache = ImageCache::default();
        let cancel = AtomicBool::new(true);
        let res = generate_preview_job_cancellable(&[rect], &[layer], &m, &cache, &cancel);
        assert!(res.is_err(), "iptal bayrağı true iken hemen hata dönmeli");
    }

    #[test]
    fn preview_payload_reports_job_offset_and_monotonic_gcode_lines() {
        let rect = CanvasShape::Rect {
            id: "r_live".into(),
            layer_id: "l_live".into(),
            group_id: None,
            cut_priority: 0,
            power_scale: 100.0,
            manual_tabs: Vec::new(),
            x: 50.0,
            y: 40.0,
            width: 20.0,
            height: 10.0,
            rotation: 0.0,
            corner_radius: 0.0,
            corner_radii: None,
            fill_style: None,
        };
        let layer = LayerConfig {
            id: "l_live".into(),
            mode: "line".into(),
            speed_mm_min: 1000.0,
            power_percent: 80.0,
            ..Default::default()
        };
        let m = MachineConfig {
            start_from: "current_position".into(),
            job_origin: "bl".into(),
            current_pos_mm: [0.0, 0.0],
            finish_mode: "stay".into(),
            ..Default::default()
        };
        let cache = ImageCache::default();
        let (_job, preview) = generate_preview_job(&[rect], &[layer], &m, &cache).expect("preview");
        assert!((preview.job_offset_mm[0] + 50.0).abs() < 1e-3);
        assert!((preview.job_offset_mm[1] + 40.0).abs() < 1e-3);

        let mut prev_line = 0_u32;
        let mut saw_positive = false;
        for seg in &preview.segments {
            if seg.gcode_line > 0 {
                saw_positive = true;
                assert!(
                    seg.gcode_line >= prev_line,
                    "gcode_line monoton artmalı: {} < {}",
                    seg.gcode_line,
                    prev_line
                );
                prev_line = seg.gcode_line;
            }
        }
        assert!(saw_positive, "en az bir segment pozitif gcode_line taşımalı");
    }
}
