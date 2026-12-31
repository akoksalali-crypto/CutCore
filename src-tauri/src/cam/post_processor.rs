use super::gcode_engine::{DrawbotConfig, VinylPlotterConfig};

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum ToolpathOp {
    RapidXY { x: f64, y: f64 },
    RapidZ { z: f64 },
    LinearMove { x: f64, y: f64, z: Option<f64>, feed: f64 },
    SpindleOn { rpm: u32 },
    SpindleOff,
    PenDown,
    PenUp,
    Dwell { sec: f64 },
    Pause { reason: String },
    Comment(String),
}

fn push_custom_lines(out: &mut Vec<String>, text: &str) {
    for raw in text.lines() {
        let t = raw.trim();
        if !t.is_empty() {
            out.push(t.to_string());
        }
    }
}

/// GRBL 1.1 / grblHAL 2.5D CNC Post-Processor.
pub fn emit_grbl_cnc_gcode(
    ops: &[ToolpathOp],
    wcs: &str,
    safe_z: f64,
    custom_start: &str,
    custom_end: &str,
) -> Vec<String> {
    let mut out = Vec::with_capacity(ops.len() + 16);
    out.push("G21".to_string());
    out.push("G90".to_string());
    out.push("G17".to_string());
    out.push(wcs.to_string());
    out.push(format!("G0 Z{safe_z:.3}"));
    push_custom_lines(&mut out, custom_start);

    let mut last_feed = -1.0_f64;

    for op in ops {
        match op {
            ToolpathOp::RapidXY { x, y } => out.push(format!("G0 X{x:.3} Y{y:.3}")),
            ToolpathOp::RapidZ { z } => out.push(format!("G0 Z{z:.3}")),
            ToolpathOp::LinearMove { x, y, z, feed } => {
                let mut line = if let Some(zv) = z {
                    format!("G1 X{x:.3} Y{y:.3} Z{zv:.3}")
                } else {
                    format!("G1 X{x:.3} Y{y:.3}")
                };
                if *feed > 0.0 && (*feed - last_feed).abs() > 0.5 {
                    line.push_str(&format!(" F{feed:.0}"));
                    last_feed = *feed;
                }
                out.push(line);
            }
            ToolpathOp::SpindleOn { rpm } => {
                out.push(format!("M3 S{rpm}"));
                out.push("G4 P0.5".to_string());
            }
            ToolpathOp::SpindleOff => out.push("M5".to_string()),
            ToolpathOp::Dwell { sec } if *sec > 0.01 => out.push(format!("G4 P{sec:.2}")),
            ToolpathOp::Pause { reason } => {
                out.push(format!("; PAUSE: {reason}"));
                out.push("M0".to_string());
            }
            ToolpathOp::Comment(c) => out.push(format!("; {c}")),
            _ => {}
        }
    }

    push_custom_lines(&mut out, custom_end);
    out.push(format!("G0 Z{safe_z:.3}"));
    out.push("M5".to_string());
    out.push("G0 X0.000 Y0.000".to_string());
    out
}

/// GRBL Vinil Kesim / Kalem Plotter Post-Processor (Servo/Solenoid veya Z-Ekseni Drag-Knife).
pub fn emit_grbl_plotter_gcode(
    ops: &[ToolpathOp],
    wcs: &str,
    cfg: &VinylPlotterConfig,
    custom_start: &str,
    custom_end: &str,
) -> Vec<String> {
    let mut out = Vec::with_capacity(ops.len() + 16);
    let is_z = cfg.mechanism == "z_axis";
    out.push("G21".to_string());
    out.push("G90".to_string());
    out.push(wcs.to_string());

    if is_z {
        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
    } else {
        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
    }
    push_custom_lines(&mut out, custom_start);

    let mut last_feed = -1.0_f64;

    for op in ops {
        match op {
            ToolpathOp::RapidXY { x, y } => out.push(format!("G0 X{x:.3} Y{y:.3}")),
            ToolpathOp::LinearMove { x, y, feed, .. } => {
                let mut line = format!("G1 X{x:.3} Y{y:.3}");
                if *feed > 0.0 && (*feed - last_feed).abs() > 0.5 {
                    line.push_str(&format!(" F{feed:.0}"));
                    last_feed = *feed;
                }
                out.push(line);
            }
            ToolpathOp::PenUp => {
                if is_z {
                    out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
                } else {
                    out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
                }
                if cfg.pen_dwell_sec > 0.01 {
                    out.push(format!("G4 P{:.2}", cfg.pen_dwell_sec));
                }
            }
            ToolpathOp::PenDown => {
                if is_z {
                    out.push(format!("G1 Z{:.3} F300", cfg.pen_down_val));
                } else {
                    out.push(format!("M3 S{:.0}", cfg.pen_down_val.max(0.0)));
                }
                if cfg.pen_dwell_sec > 0.01 {
                    out.push(format!("G4 P{:.2}", cfg.pen_dwell_sec));
                }
            }
            ToolpathOp::Dwell { sec } if *sec > 0.01 => out.push(format!("G4 P{sec:.2}")),
            ToolpathOp::Pause { reason } => {
                out.push(format!("; PEN SWAP: {reason}"));
                out.push("M0".to_string());
            }
            ToolpathOp::Comment(c) => out.push(format!("; {c}")),
            _ => {}
        }
    }

    push_custom_lines(&mut out, custom_end);
    if is_z {
        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
    } else {
        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
    }
    out.push("G0 X0.000 Y0.000".to_string());
    out
}

/// GRBL Drawbot / Kalem Plotter Post-Processor (ayrı Pen-Up/Pen-Down bekleme + çoklu kalem park/M0).
pub fn emit_grbl_drawbot_gcode(
    ops: &[ToolpathOp],
    wcs: &str,
    cfg: &DrawbotConfig,
    custom_start: &str,
    custom_end: &str,
) -> Vec<String> {
    let mut out = Vec::with_capacity(ops.len() + 20);
    let is_z = cfg.mechanism == "z_axis";
    let up_sec = cfg.pen_up_delay_ms as f64 / 1000.0;
    let down_sec = cfg.pen_down_delay_ms as f64 / 1000.0;
    let down_feed = cfg.pen_down_feed_mm_min.clamp(50.0, 10_000.0);

    out.push("G21".to_string());
    out.push("G90".to_string());
    out.push(wcs.to_string());

    if is_z {
        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
    } else {
        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
    }
    push_custom_lines(&mut out, custom_start);

    let mut last_feed = -1.0_f64;
    let mut pen_is_up = true;

    for op in ops {
        match op {
            ToolpathOp::RapidXY { x, y } => out.push(format!("G0 X{x:.3} Y{y:.3}")),
            ToolpathOp::LinearMove { x, y, feed, .. } => {
                let mut line = format!("G1 X{x:.3} Y{y:.3}");
                if *feed > 0.0 && (*feed - last_feed).abs() > 0.5 {
                    line.push_str(&format!(" F{feed:.0}"));
                    last_feed = *feed;
                }
                out.push(line);
            }
            ToolpathOp::PenUp => {
                if !pen_is_up {
                    if is_z {
                        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
                    } else {
                        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
                    }
                    if up_sec > 0.005 {
                        out.push(format!("G4 P{up_sec:.2}"));
                    }
                    pen_is_up = true;
                }
            }
            ToolpathOp::PenDown => {
                if is_z {
                    out.push(format!("G1 Z{:.3} F{down_feed:.0}", cfg.pen_down_val));
                    last_feed = down_feed;
                } else {
                    out.push(format!("M3 S{:.0}", cfg.pen_down_val.max(0.0)));
                }
                if down_sec > 0.005 {
                    out.push(format!("G4 P{down_sec:.2}"));
                }
                pen_is_up = false;
            }
            ToolpathOp::Dwell { sec } if *sec > 0.01 => out.push(format!("G4 P{sec:.2}")),
            ToolpathOp::Pause { reason } => {
                if !pen_is_up {
                    if is_z {
                        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
                    } else {
                        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
                    }
                    pen_is_up = true;
                }
                out.push(format!(
                    "G0 X{:.3} Y{:.3}",
                    cfg.pen_change_park_mm[0], cfg.pen_change_park_mm[1]
                ));
                out.push(format!("; PEN CHANGE: {reason}"));
                out.push("M0".to_string());
            }
            ToolpathOp::Comment(c) => out.push(format!("; {c}")),
            _ => {}
        }
    }

    push_custom_lines(&mut out, custom_end);
    if is_z {
        out.push(format!("G0 Z{:.3}", cfg.pen_up_val));
    } else {
        out.push(format!("M3 S{:.0}", cfg.pen_up_val.max(0.0)));
    }
    out.push("G0 X0.000 Y0.000".to_string());
    out
}

/// Ticari Vinil Kesiciler / Kalem Plotterlar için HPGL çıktısı (`40 birim = 1 mm`).
/// `force_gf > 0` ise `FS<force>;` bıçak basıncı komutu eklenir (`0` = panelden kontrol).
pub fn emit_hpgl_commands(ops: &[ToolpathOp], speed_mm_s: f64, force_gf: u16) -> Vec<String> {
    const UNITS_PER_MM: f64 = 40.0;
    let vs = (speed_mm_s * 0.1).round().clamp(1.0, 40.0) as u32;
    let mut out = Vec::with_capacity(ops.len() + 10);
    out.push("IN;".to_string());
    out.push(format!("VS{vs};"));
    if force_gf > 0 {
        out.push(format!("FS{};", force_gf.clamp(1, 500)));
    }
    out.push("SP1;".to_string());

    let mut pen_idx = 1_u32;

    for op in ops {
        match op {
            ToolpathOp::PenUp => {
                out.push("PU;".to_string());
            }
            ToolpathOp::PenDown => {
                out.push("PD;".to_string());
            }
            ToolpathOp::RapidXY { x, y } => {
                let ux = (x * UNITS_PER_MM).round() as i64;
                let uy = (y * UNITS_PER_MM).round() as i64;
                out.push(format!("PU{ux},{uy};"));
            }
            ToolpathOp::LinearMove { x, y, .. } => {
                let ux = (x * UNITS_PER_MM).round() as i64;
                let uy = (y * UNITS_PER_MM).round() as i64;
                out.push(format!("PD{ux},{uy};"));
            }
            ToolpathOp::Pause { .. } => {
                pen_idx = (pen_idx % 8) + 1;
                out.push(format!("PU;SP{pen_idx};"));
            }
            _ => {}
        }
    }

    out.push("PU0,0;".to_string());
    out.push("SP0;".to_string());
    out
}

/// Graphtec CE6000/CE7000 ve Silhouette için GP-GL çıktısı (`20 adım = 1 mm`).
pub fn emit_gpgl_commands(ops: &[ToolpathOp], speed_mm_s: f64, force: u16) -> Vec<String> {
    const STEPS_PER_MM: f64 = 20.0;
    let vs = (speed_mm_s * 0.1).round().clamp(1.0, 30.0) as u32;
    let mut out = Vec::with_capacity(ops.len() + 8);
    out.push(format!("!{vs}"));
    if force > 0 {
        out.push(format!("FX{}", force.clamp(1, 33)));
    }
    out.push("J1".to_string());

    let mut pen_idx = 1_u32;
    for op in ops {
        match op {
            ToolpathOp::RapidXY { x, y } => {
                let ux = (x * STEPS_PER_MM).round() as i64;
                let uy = (y * STEPS_PER_MM).round() as i64;
                out.push(format!("M{ux},{uy}"));
            }
            ToolpathOp::LinearMove { x, y, .. } => {
                let ux = (x * STEPS_PER_MM).round() as i64;
                let uy = (y * STEPS_PER_MM).round() as i64;
                out.push(format!("D{ux},{uy}"));
            }
            ToolpathOp::Pause { .. } => {
                pen_idx = (pen_idx % 8) + 1;
                out.push(format!("J{pen_idx}"));
            }
            _ => {}
        }
    }

    out.push("H".to_string());
    out
}

/// Houston Instrument / USCutter MH/SC için DMPL çıktısı (`40 adım = 1 mm`).
pub fn emit_dmpl_commands(ops: &[ToolpathOp], speed_mm_s: f64, force: u16) -> Vec<String> {
    const STEPS_PER_MM: f64 = 40.0;
    let vs = (speed_mm_s * 0.1).round().clamp(1.0, 30.0) as u32;
    let mut out = Vec::with_capacity(ops.len() + 10);
    out.push(";:HA".to_string());
    out.push(format!("V{vs}"));
    if force > 0 {
        out.push(format!("BP{}", force.clamp(1, 500)));
    }
    out.push("P1".to_string());

    let mut pen_idx = 1_u32;
    for op in ops {
        match op {
            ToolpathOp::RapidXY { x, y } => {
                let ux = (x * STEPS_PER_MM).round() as i64;
                let uy = (y * STEPS_PER_MM).round() as i64;
                out.push(format!("U{ux},{uy}"));
            }
            ToolpathOp::LinearMove { x, y, .. } => {
                let ux = (x * STEPS_PER_MM).round() as i64;
                let uy = (y * STEPS_PER_MM).round() as i64;
                out.push(format!("D{ux},{uy}"));
            }
            ToolpathOp::Pause { .. } => {
                pen_idx = (pen_idx % 8) + 1;
                out.push(format!("P{pen_idx}"));
            }
            _ => {}
        }
    }

    out.push("U0,0".to_string());
    out.push("@".to_string());
    out
}

/// Protokol adına göre HP-GL / GP-GL / DMPL komut akışı üretir (fail-closed).
#[allow(dead_code)]
pub fn emit_plotter_commands(
    protocol: &str,
    ops: &[ToolpathOp],
    speed_mm_s: f64,
    force: u16,
) -> Result<Vec<String>, String> {
    match protocol.trim().to_ascii_lowercase().as_str() {
        "hpgl" => Ok(emit_hpgl_commands(ops, speed_mm_s, force)),
        "gpgl" => Ok(emit_gpgl_commands(ops, speed_mm_s, force)),
        "dmpl" => Ok(emit_dmpl_commands(ops, speed_mm_s, force)),
        other => Err(format!("Desteklenmeyen plotter protokolü: '{other}' (hpgl | gpgl | dmpl).")),
    }
}

/// HPGL çıktısını doğrudan TCP (`tcp://IP:9100`) veya USB/COM seri portuna akıtır.
pub fn send_hpgl_payload(endpoint: &str, baud_rate: u32, payload: &str) -> Result<usize, String> {
    use std::io::Write;
    use std::net::{TcpStream, ToSocketAddrs};
    use std::time::Duration;

    let ep = endpoint.trim();
    if ep.is_empty() {
        return Err("HPGL hedef adresi (COM port veya tcp://IP:9100) belirtilmedi.".to_string());
    }
    let bytes = payload.as_bytes();
    if bytes.is_empty() {
        return Err("Gönderilecek HPGL verisi boş.".to_string());
    }

    if let Some(rest) = ep.strip_prefix("tcp://").or_else(|| ep.strip_prefix("tcp:")) {
        let addr_str = rest.trim_end_matches('/');
        let host_port = if addr_str.contains(':') {
            addr_str.to_string()
        } else {
            format!("{addr_str}:9100")
        };
        let addr = host_port
            .to_socket_addrs()
            .map_err(|e| format!("HPGL TCP adresi çözümlenemedi ({host_port}): {e}"))?
            .next()
            .ok_or_else(|| format!("Geçerli HPGL TCP adresi bulunamadı: {host_port}"))?;
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(4))
            .map_err(|e| format!("HPGL TCP bağlantısı kurulamadı ({host_port}): {e}"))?;
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        let _ = stream.set_nodelay(true);
        for chunk in bytes.chunks(4096) {
            stream
                .write_all(chunk)
                .map_err(|e| format!("HPGL TCP yazma hatası: {e}"))?;
        }
        stream
            .flush()
            .map_err(|e| format!("HPGL TCP flush hatası: {e}"))?;
        Ok(bytes.len())
    } else {
        let mut port = serialport::new(ep, baud_rate.max(1200))
            .timeout(Duration::from_secs(5))
            .open()
            .map_err(|e| format!("HPGL seri port açılamadı ({ep}): {e}"))?;
        for chunk in bytes.chunks(1024) {
            port.write_all(chunk)
                .map_err(|e| format!("HPGL seri port yazma hatası: {e}"))?;
            port.flush()
                .map_err(|e| format!("HPGL seri port flush hatası: {e}"))?;
        }
        Ok(bytes.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    #[test]
    fn post_processors_emit_valid_cnc_plotter_and_hpgl() {
        let ops = vec![
            ToolpathOp::SpindleOn { rpm: 12000 },
            ToolpathOp::PenUp,
            ToolpathOp::RapidXY { x: 10.0, y: 20.0 },
            ToolpathOp::PenDown,
            ToolpathOp::LinearMove { x: 30.0, y: 20.0, z: Some(-2.0), feed: 800.0 },
            ToolpathOp::PenUp,
            ToolpathOp::SpindleOff,
        ];

        let cnc = emit_grbl_cnc_gcode(&ops, "G54", 5.0, "", "");
        assert!(cnc.iter().any(|l| l == "M3 S12000"));
        assert!(cnc.iter().any(|l| l.contains("Z-2.000")));

        let cfg = VinylPlotterConfig {
            mechanism: "servo".into(),
            pen_up_val: 90.0,
            pen_down_val: 25.0,
            pen_dwell_sec: 0.1,
            blade_offset_mm: 0.25,
            swivel_min_angle_deg: 20.0,
            output_hpgl: false,
            overcut_mm: 0.3,
            hpgl_force_gf: 0,
            mirror_horizontal: false,
            hpgl_endpoint: String::new(),
            ..Default::default()
        };
        let plotter = emit_grbl_plotter_gcode(&ops, "G54", &cfg, "", "");
        assert!(plotter.iter().any(|l| l == "M3 S90"));
        assert!(plotter.iter().any(|l| l == "M3 S25"));
        assert!(plotter.iter().any(|l| l == "G4 P0.10"));

        let hpgl = emit_hpgl_commands(&ops, 100.0, 15);
        assert_eq!(hpgl[0], "IN;");
        assert!(hpgl.iter().any(|l| l == "FS15;"));
        assert!(hpgl.iter().any(|l| l == "PU400,800;"));
        assert!(hpgl.iter().any(|l| l == "PD1200,800;"));

        let gpgl = emit_gpgl_commands(&ops, 100.0, 14);
        assert!(gpgl.iter().any(|l| l == "FX14"));
        assert!(gpgl.iter().any(|l| l == "M200,400"));
        assert!(gpgl.iter().any(|l| l == "D600,400"));
        assert_eq!(gpgl.last().map(String::as_str), Some("H"));

        let dmpl = emit_dmpl_commands(&ops, 100.0, 25);
        assert_eq!(dmpl[0], ";:HA");
        assert!(dmpl.iter().any(|l| l == "BP25"));
        assert!(dmpl.iter().any(|l| l == "U400,800"));
        assert!(dmpl.iter().any(|l| l == "D1200,800"));
        assert_eq!(dmpl.last().map(String::as_str), Some("@"));

        assert!(emit_plotter_commands("unknown", &ops, 50.0, 0).is_err());
    }

    #[test]
    fn sends_hpgl_payload_over_tcp_loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().expect("accept");
            let mut buf = String::new();
            sock.read_to_string(&mut buf).expect("read");
            buf
        });

        let payload = "IN;\nVS10;\nFS12;\nSP1;\nPU0,0;\nSP0;\n";
        let sent = send_hpgl_payload(&format!("tcp://127.0.0.1:{port}"), 9600, payload)
            .expect("send hpgl tcp");
        assert_eq!(sent, payload.len());
        let received = server.join().expect("join");
        assert_eq!(received, payload);
    }
}
