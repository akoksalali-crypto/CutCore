use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::plotter_catalog::builtin_plotter_catalog;
use super::silhouette_ble::{discover_ble_cutters, BleSilhouetteTransport};

const ETX: u8 = 0x03;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCutter {
    pub id: String,
    pub name: String,
    /// `"usbprint" | "ble" | "serial" | "mock"`
    pub transport_kind: String,
    pub endpoint: String,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub matched_model_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteDeviceStatus {
    pub endpoint: String,
    pub firmware: String,
    pub status_code: String,
    pub status_label: String,
    pub holder1_code: Option<u8>,
    pub holder1_label: String,
    pub holder2_code: Option<u8>,
    pub holder2_label: String,
}

pub trait SilhouetteTransport {
    fn write_all(&mut self, data: &[u8]) -> Result<(), String>;
    fn read_until_etx(&mut self, timeout_ms: u64) -> Result<Vec<u8>, String>;
    /// Clears stalled USB bulk pipes without unplugging the cable (no-op for mock/serial).
    fn soft_reset(&mut self) {}
}

/// Donanım yokken tüm akışı ve protokolü test etmek için sanal taşıma katmanı.
pub struct MockSilhouetteTransport {
    pub firmware: String,
    pub status_code: String,
    pub tool_reply: String,
    pub sent_bytes: Vec<u8>,
    pending_reply: Vec<u8>,
}

impl MockSilhouetteTransport {
    pub fn cameo5_alpha_ready() -> Self {
        Self {
            firmware: "CAMEO 5 ALPHA V1.02".to_string(),
            status_code: "0".to_string(),
            tool_reply: "2,7".to_string(),
            sent_bytes: Vec::new(),
            pending_reply: Vec::new(),
        }
    }
}

impl SilhouetteTransport for MockSilhouetteTransport {
    fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        self.sent_bytes.extend_from_slice(data);
        if data == b"\x1b\x05" {
            self.pending_reply = format!("    {}\x03", self.status_code).into_bytes();
        } else if data == b"FG\x03" {
            self.pending_reply = format!("{}\x03", self.firmware).into_bytes();
        } else if data == b"\x1b\x15" {
            self.pending_reply = format!("{}\x03", self.tool_reply).into_bytes();
        } else if data == b"\x1b\x04" {
            self.pending_reply.clear();
        }
        Ok(())
    }

    fn read_until_etx(&mut self, _timeout_ms: u64) -> Result<Vec<u8>, String> {
        if self.pending_reply.is_empty() {
            return Err("Simülatör yanıtı yok.".to_string());
        }
        Ok(std::mem::take(&mut self.pending_reply))
    }
}

pub struct SerialSilhouetteTransport {
    port: Box<dyn serialport::SerialPort>,
}

impl SerialSilhouetteTransport {
    pub fn open(port_name: &str, baud: u32) -> Result<Self, String> {
        let port = serialport::new(port_name, baud)
            .timeout(Duration::from_millis(500))
            .open()
            .map_err(|e| format!("Seri port açılamadı ({port_name}): {e}"))?;
        Ok(Self { port })
    }
}

impl SilhouetteTransport for SerialSilhouetteTransport {
    fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        self.port
            .write_all(data)
            .map_err(|e| format!("Seri port yazma hatası: {e}"))?;
        let _ = self.port.flush();
        Ok(())
    }

    fn read_until_etx(&mut self, timeout_ms: u64) -> Result<Vec<u8>, String> {
        let start = Instant::now();
        let limit = Duration::from_millis(timeout_ms.max(200));
        let mut buf = Vec::with_capacity(64);
        let mut byte = [0_u8; 1];
        while start.elapsed() < limit {
            match self.port.read(&mut byte) {
                Ok(1) => {
                    buf.push(byte[0]);
                    if byte[0] == ETX {
                        return Ok(buf);
                    }
                }
                Ok(_) => {}
                Err(ref e)
                    if e.kind() == std::io::ErrorKind::TimedOut
                        || e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(e) => return Err(format!("Seri port okuma hatası: {e}")),
            }
        }
        if buf.is_empty() {
            Err("Cihazdan yanıt süresi doldu.".to_string())
        } else {
            Ok(buf)
        }
    }
}

/// Windows USBPRINT arayüz yolu içinden `vid_xxxx&pid_yyyy` çıkarır.
pub fn parse_usb_vid_pid_from_path(path: &str) -> Option<(u16, u16)> {
    let lower = path.to_ascii_lowercase();
    let vid_idx = lower.find("vid_")?;
    let pid_idx = lower.find("pid_")?;
    let vid_hex = lower.get(vid_idx + 4..vid_idx + 8)?;
    let pid_hex = lower.get(pid_idx + 4..pid_idx + 8)?;
    let vid = u16::from_str_radix(vid_hex, 16).ok()?;
    let pid = u16::from_str_radix(pid_hex, 16).ok()?;
    Some((vid, pid))
}

pub fn decode_status_reply(raw: &[u8]) -> (String, String) {
    let text = String::from_utf8_lossy(raw)
        .replace('\x03', "")
        .trim()
        .to_string();
    let label = match text.as_str() {
        "0" => "Hazır",
        "1" => "Hareket Halinde",
        "2" => "Medya Yüklü Değil",
        _ => "Bilinmeyen Durum",
    };
    (text, label.to_string())
}

pub fn decode_tool_code(code: u8) -> &'static str {
    match code {
        0 => "Boş",
        1 => "Ratchet Bıçak",
        2 => "AutoBlade",
        3 => "Deep-Cut Bıçak",
        4 => "Kraft Bıçak",
        5 => "Rotary Bıçak",
        7 => "Kalem / Sketch",
        _ => "Özel Takım",
    }
}

pub fn parse_tool_reply(raw: &[u8]) -> (Option<u8>, Option<u8>) {
    let clean = String::from_utf8_lossy(raw)
        .replace('\x03', "")
        .trim()
        .to_string();
    let mut parts = clean.split(',').map(|s| s.trim().parse::<u8>().ok());
    (parts.next().flatten(), parts.next().flatten())
}

#[cfg(target_os = "windows")]
mod win_usbprint {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // GUID_DEVINTERFACE_USBPRINT: {28D78FAD-5A12-11D1-AE5B-0000F803A8C2}
    const GUID_DEVINTERFACE_USBPRINT: Guid = Guid {
        data1: 0x28D7_8FAD,
        data2: 0x5A12,
        data3: 0x11D1,
        data4: [0xAE, 0x5B, 0x00, 0x00, 0xF8, 0x03, 0xA8, 0xC2],
    };

    const DIGCF_PRESENT: u32 = 0x0000_0002;
    const DIGCF_DEVICEINTERFACE: u32 = 0x0000_0010;
    const INVALID_HANDLE_VALUE: isize = -1;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const OPEN_EXISTING: u32 = 3;
    const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
    const ERROR_IO_PENDING: u32 = 997;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    // CTL_CODE(FILE_DEVICE_UNKNOWN, 16, METHOD_BUFFERED, FILE_ANY_ACCESS)
    const IOCTL_USBPRINT_SOFT_RESET: u32 = 0x0022_0040;

    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        h_event: isize,
    }

    struct EventGuard(isize);

    impl Drop for EventGuard {
        fn drop(&mut self) {
            if self.0 != 0 && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    #[cfg(target_pointer_width = "64")]
    const DETAIL_CB_SIZE: u32 = 8;
    #[cfg(target_pointer_width = "32")]
    const DETAIL_CB_SIZE: u32 = 6;

    #[repr(C)]
    struct SpDeviceInterfaceData {
        cb_size: u32,
        interface_class_guid: Guid,
        flags: u32,
        reserved: usize,
    }

    #[link(name = "setupapi")]
    extern "system" {
        fn SetupDiGetClassDevsW(
            class_guid: *const Guid,
            enumerator: *const u16,
            hwnd_parent: isize,
            flags: u32,
        ) -> isize;
        fn SetupDiEnumDeviceInterfaces(
            device_info_set: isize,
            device_info_data: *const u8,
            interface_class_guid: *const Guid,
            member_index: u32,
            device_interface_data: *mut SpDeviceInterfaceData,
        ) -> i32;
        fn SetupDiGetDeviceInterfaceDetailW(
            device_info_set: isize,
            device_interface_data: *mut SpDeviceInterfaceData,
            device_interface_detail_data: *mut u8,
            device_interface_detail_data_size: u32,
            required_size: *mut u32,
            device_info_data: *mut u8,
        ) -> i32;
        fn SetupDiDestroyDeviceInfoList(device_info_set: isize) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *const u8,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: isize,
        ) -> isize;
        fn WriteFile(
            h_file: isize,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: *mut Overlapped,
        ) -> i32;
        fn ReadFile(
            h_file: isize,
            lp_buffer: *mut u8,
            n_number_of_bytes_to_read: u32,
            lp_number_of_bytes_read: *mut u32,
            lp_overlapped: *mut Overlapped,
        ) -> i32;
        fn CreateEventW(
            lp_event_attributes: *const u8,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> isize;
        fn WaitForSingleObject(h_handle: isize, dw_milliseconds: u32) -> u32;
        fn GetOverlappedResult(
            h_file: isize,
            lp_overlapped: *mut Overlapped,
            lp_number_of_bytes_transferred: *mut u32,
            b_wait: i32,
        ) -> i32;
        fn CancelIoEx(h_file: isize, lp_overlapped: *mut Overlapped) -> i32;
        fn DeviceIoControl(
            h_device: isize,
            dw_io_control_code: u32,
            lp_in_buffer: *const u8,
            n_in_buffer_size: u32,
            lp_out_buffer: *mut u8,
            n_out_buffer_size: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut Overlapped,
        ) -> i32;
        fn GetLastError() -> u32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    pub fn enumerate_silhouette_paths() -> Vec<String> {
        let mut out = Vec::new();
        unsafe {
            let dev_info = SetupDiGetClassDevsW(
                &GUID_DEVINTERFACE_USBPRINT,
                std::ptr::null(),
                0,
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            );
            if dev_info == INVALID_HANDLE_VALUE || dev_info == 0 {
                return out;
            }
            let mut idx = 0_u32;
            loop {
                let mut if_data = SpDeviceInterfaceData {
                    cb_size: std::mem::size_of::<SpDeviceInterfaceData>() as u32,
                    interface_class_guid: GUID_DEVINTERFACE_USBPRINT,
                    flags: 0,
                    reserved: 0,
                };
                if SetupDiEnumDeviceInterfaces(
                    dev_info,
                    std::ptr::null(),
                    &GUID_DEVINTERFACE_USBPRINT,
                    idx,
                    &mut if_data,
                ) == 0
                {
                    break;
                }
                idx += 1;

                let mut req_size = 0_u32;
                SetupDiGetDeviceInterfaceDetailW(
                    dev_info,
                    &mut if_data,
                    std::ptr::null_mut(),
                    0,
                    &mut req_size,
                    std::ptr::null_mut(),
                );
                if !(8..=4096).contains(&req_size) {
                    continue;
                }
                let mut buf = vec![0_u8; req_size as usize];
                let cb_bytes = DETAIL_CB_SIZE.to_ne_bytes();
                buf[0..4].copy_from_slice(&cb_bytes);

                if SetupDiGetDeviceInterfaceDetailW(
                    dev_info,
                    &mut if_data,
                    buf.as_mut_ptr(),
                    req_size,
                    &mut req_size,
                    std::ptr::null_mut(),
                ) != 0
                {
                    let wide_bytes = &buf[4..];
                    let u16_len = wide_bytes.len() / 2;
                    let mut wide = Vec::with_capacity(u16_len);
                    for chunk in wide_bytes.as_chunks::<2>().0 {
                        let v = u16::from_ne_bytes(*chunk);
                        if v == 0 {
                            break;
                        }
                        wide.push(v);
                    }
                    let path = std::ffi::OsString::from_wide(&wide)
                        .to_string_lossy()
                        .to_string();
                    if let Some((vid, _)) = parse_usb_vid_pid_from_path(&path) {
                        if vid == 0x3844 || vid == 0x0B4D {
                            out.push(path);
                        }
                    }
                }
            }
            SetupDiDestroyDeviceInfoList(dev_info);
        }
        out
    }

    pub struct WinUsbPrintTransport {
        handle: isize,
    }

    fn new_overlapped() -> Result<(Overlapped, EventGuard), String> {
        let ev = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if ev == 0 || ev == INVALID_HANDLE_VALUE {
            return Err("USBPRINT overlapped olayı oluşturulamadı.".to_string());
        }
        Ok((
            Overlapped {
                internal: 0,
                internal_high: 0,
                offset: 0,
                offset_high: 0,
                h_event: ev,
            },
            EventGuard(ev),
        ))
    }

    fn wait_overlapped(handle: isize, ov: &mut Overlapped, timeout_ms: u32) -> Result<u32, String> {
        let wait_res = unsafe { WaitForSingleObject(ov.h_event, timeout_ms) };
        let mut transferred = 0_u32;
        if wait_res == WAIT_OBJECT_0 {
            let ok = unsafe { GetOverlappedResult(handle, ov, &mut transferred, 0) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err(format!("USBPRINT I/O tamamlanamadı (Win32 hata: {err})."));
            }
            return Ok(transferred);
        }
        if wait_res == WAIT_TIMEOUT {
            unsafe {
                let _ = CancelIoEx(handle, ov);
                let _ = GetOverlappedResult(handle, ov, &mut transferred, 1);
            }
            return Err("TIMEOUT".to_string());
        }
        unsafe {
            let _ = CancelIoEx(handle, ov);
            let _ = GetOverlappedResult(handle, ov, &mut transferred, 1);
        }
        Err(format!("USBPRINT bekleme hatası (kod: {wait_res})."))
    }

    impl WinUsbPrintTransport {
        pub fn open(device_path: &str) -> Result<Self, String> {
            let wide: Vec<u16> = OsStr::new(device_path)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    0,
                )
            };
            if handle == INVALID_HANDLE_VALUE || handle == 0 {
                return Err(format!(
                    "Windows USBPRINT cihazı açılamadı ({device_path}). Cihazın açık ve başka yazılımda (Silhouette Studio) meşgul olmadığını kontrol edin."
                ));
            }
            Ok(Self { handle })
        }
    }

    impl Drop for WinUsbPrintTransport {
        fn drop(&mut self) {
            if self.handle != INVALID_HANDLE_VALUE && self.handle != 0 {
                unsafe {
                    CloseHandle(self.handle);
                }
            }
        }
    }

    impl SilhouetteTransport for WinUsbPrintTransport {
        fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
            let mut offset = 0_usize;
            while offset < data.len() {
                let slice = &data[offset..];
                let (mut ov, _guard) = new_overlapped()?;
                let mut written = 0_u32;
                let ok = unsafe {
                    WriteFile(
                        self.handle,
                        slice.as_ptr(),
                        slice.len().min(u32::MAX as usize) as u32,
                        &mut written,
                        &mut ov,
                    )
                };
                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    if err != ERROR_IO_PENDING {
                        return Err(format!(
                            "USBPRINT yazma işlemi başarısız oldu (Win32 hata: {err})."
                        ));
                    }
                    match wait_overlapped(self.handle, &mut ov, 30_000) {
                        Ok(n) => written = n,
                        Err(e) if e == "TIMEOUT" => {
                            return Err(
                                "USBPRINT yazma zaman aşımına uğradı. Cihazın hazır olduğunu ve USB kablosunu kontrol edin."
                                    .to_string(),
                            );
                        }
                        Err(e) => return Err(e),
                    }
                }
                if written == 0 {
                    return Err("USBPRINT yazma işlemi 0 bayt yazdı.".to_string());
                }
                offset += written as usize;
            }
            Ok(())
        }

        fn read_until_etx(&mut self, timeout_ms: u64) -> Result<Vec<u8>, String> {
            let start = Instant::now();
            let limit = Duration::from_millis(timeout_ms.max(200));
            let mut out = Vec::with_capacity(64);
            let mut chunk = [0_u8; 64];
            while start.elapsed() < limit {
                let remaining_ms = limit
                    .saturating_sub(start.elapsed())
                    .as_millis()
                    .clamp(50, u32::MAX as u128) as u32;
                let (mut ov, _guard) = new_overlapped()?;
                let mut read = 0_u32;
                let ok = unsafe {
                    ReadFile(
                        self.handle,
                        chunk.as_mut_ptr(),
                        chunk.len() as u32,
                        &mut read,
                        &mut ov,
                    )
                };
                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    if err != ERROR_IO_PENDING {
                        if out.is_empty() {
                            return Err(format!(
                                "USBPRINT okuma hatası (Win32 hata: {err})."
                            ));
                        }
                        break;
                    }
                    match wait_overlapped(self.handle, &mut ov, remaining_ms) {
                        Ok(n) => read = n,
                        Err(e) if e == "TIMEOUT" => break,
                        Err(e) => {
                            if out.is_empty() {
                                return Err(e);
                            }
                            break;
                        }
                    }
                }
                if read > 0 {
                    out.extend_from_slice(&chunk[..read as usize]);
                    if out.contains(&ETX) {
                        return Ok(out);
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            if out.is_empty() {
                Err("USBPRINT cihazı yanıt vermedi (zaman aşımı). Cihazı kapatıp açın veya USB kablosunu çıkarıp takın.".to_string())
            } else {
                Ok(out)
            }
        }

        fn soft_reset(&mut self) {
            if let Ok((mut ov, _guard)) = new_overlapped() {
                let mut returned = 0_u32;
                let ok = unsafe {
                    DeviceIoControl(
                        self.handle,
                        IOCTL_USBPRINT_SOFT_RESET,
                        std::ptr::null(),
                        0,
                        std::ptr::null_mut(),
                        0,
                        &mut returned,
                        &mut ov,
                    )
                };
                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    if err == ERROR_IO_PENDING {
                        let _ = wait_overlapped(self.handle, &mut ov, 1500);
                    }
                }
            }
        }
    }
}

pub fn discover_silhouette_cutters() -> Vec<DiscoveredCutter> {
    let catalog = builtin_plotter_catalog();
    let mut found = Vec::new();

    #[cfg(target_os = "windows")]
    {
        for path in win_usbprint::enumerate_silhouette_paths() {
            let vid_pid = parse_usb_vid_pid_from_path(&path);
            let matched = vid_pid.and_then(|(v, p)| {
                catalog
                    .iter()
                    .find(|c| c.usb_vid == Some(v) && c.usb_pid == Some(p))
            });
            let label = matched
                .map(|m| m.name.clone())
                .unwrap_or_else(|| "Silhouette USB Kesici".to_string());
            found.push(DiscoveredCutter {
                id: format!("usb-{:x}-{:x}", vid_pid.map_or(0, |x| x.0), vid_pid.map_or(0, |x| x.1)),
                name: label,
                transport_kind: "usbprint".to_string(),
                endpoint: format!("usbprint://{path}"),
                vid: vid_pid.map(|x| x.0),
                pid: vid_pid.map(|x| x.1),
                matched_model_id: matched.map(|m| m.id.clone()),
            });
        }
    }

    found.extend(discover_ble_cutters(2200));

    if let Ok(ports) = serialport::available_ports() {
        for p in ports {
            let low = p.port_name.to_ascii_lowercase();
            if low.starts_with("com") || low.contains("tty") || low.contains("rfcomm") {
                found.push(DiscoveredCutter {
                    id: format!("ser-{}", p.port_name),
                    name: format!("Seri / Bluetooth ({})", p.port_name),
                    transport_kind: "serial".to_string(),
                    endpoint: p.port_name,
                    vid: None,
                    pid: None,
                    matched_model_id: None,
                });
            }
        }
    }

    // Donanımsız uçtan uca doğrulama için yerleşik sanal CAMEO 5 Alpha
    found.push(DiscoveredCutter {
        id: "mock-cameo-5-alpha".to_string(),
        name: "Sanal CAMEO 5 Alpha (Simülatör)".to_string(),
        transport_kind: "mock".to_string(),
        endpoint: "mock://cameo-5-alpha".to_string(),
        vid: Some(0x3844),
        pid: Some(0x0001),
        matched_model_id: Some("silhouette-cameo-5-alpha".to_string()),
    });

    found
}

fn open_transport(endpoint: &str) -> Result<Box<dyn SilhouetteTransport>, String> {
    let ep = endpoint.trim();
    if ep.starts_with("mock://") {
        return Ok(Box::new(MockSilhouetteTransport::cameo5_alpha_ready()));
    }
    if let Some(addr) = ep.strip_prefix("ble://") {
        return Ok(Box::new(BleSilhouetteTransport::open(addr)?));
    }
    if let Some(rest) = ep.strip_prefix("usbprint://") {
        #[cfg(target_os = "windows")]
        {
            return Ok(Box::new(win_usbprint::WinUsbPrintTransport::open(rest)?));
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = rest;
            return Err("USBPRINT yalnızca Windows üzerinde desteklenir.".to_string());
        }
    }
    #[cfg(target_os = "windows")]
    if ep.starts_with(r"\\?\") {
        return Ok(Box::new(win_usbprint::WinUsbPrintTransport::open(ep)?));
    }
    Ok(Box::new(SerialSilhouetteTransport::open(ep, 9600)?))
}

fn query_status_with_retry(tx: &mut dyn SilhouetteTransport) -> Result<Vec<u8>, String> {
    if tx.write_all(b"\x1b\x05").is_ok() {
        if let Ok(reply) = tx.read_until_etx(1500) {
            return Ok(reply);
        }
    }
    tx.soft_reset();
    std::thread::sleep(Duration::from_millis(150));
    tx.write_all(b"\x1b\x05")?;
    tx.read_until_etx(2500)
}

pub fn query_with_transport(
    endpoint: &str,
    tx: &mut dyn SilhouetteTransport,
) -> Result<SilhouetteDeviceStatus, String> {
    let st_raw = query_status_with_retry(tx)?;
    let (status_code, status_label) = decode_status_reply(&st_raw);

    let firmware = if tx.write_all(b"FG\x03").is_ok() {
        tx.read_until_etx(1500)
            .map(|b| String::from_utf8_lossy(&b).replace('\x03', "").trim().to_string())
            .unwrap_or_else(|_| "Bilinmiyor".to_string())
    } else {
        "Bilinmiyor".to_string()
    };

    let (holder1_code, holder2_code) = if tx.write_all(b"\x1b\x15").is_ok() {
        tx.read_until_etx(1500)
            .map(|b| parse_tool_reply(&b))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };

    Ok(SilhouetteDeviceStatus {
        endpoint: endpoint.to_string(),
        firmware,
        status_code,
        status_label,
        holder1_code,
        holder1_label: holder1_code
            .map(|c| decode_tool_code(c).to_string())
            .unwrap_or_else(|| "Algılanamadı".to_string()),
        holder2_code,
        holder2_label: holder2_code
            .map(|c| decode_tool_code(c).to_string())
            .unwrap_or_else(|| "Algılanamadı".to_string()),
    })
}

pub fn send_with_transport(
    tx: &mut dyn SilhouetteTransport,
    raw_bytes: &[u8],
    wait_regmark: bool,
) -> Result<usize, String> {
    if raw_bytes.is_empty() {
        return Err("Gönderilecek GP-GL verisi boş.".to_string());
    }
    let st_raw = query_status_with_retry(tx)?;
    let (code, label) = decode_status_reply(&st_raw);
    if code != "0" {
        return Err(format!("Kesici hazır değil: {label} (kod: {code})."));
    }

    if wait_regmark {
        // TB123/TB124 in raw_bytes initiates the optical scan directly on Cameo 4/5/Alpha
    }

    for chunk in raw_bytes.chunks(1024) {
        tx.write_all(chunk)?;
    }
    Ok(raw_bytes.len())
}

pub fn query_silhouette_endpoint(endpoint: &str) -> Result<SilhouetteDeviceStatus, String> {
    let mut tx = open_transport(endpoint)?;
    query_with_transport(endpoint, tx.as_mut())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilhouetteJobProgress {
    /// `"checking" | "regmarks" | "sending" | "done" | "cancelled" | "error"`
    pub phase: String,
    pub sent_bytes: usize,
    pub total_bytes: usize,
    pub percent: f64,
    pub simulated: bool,
    pub done: bool,
    pub message: String,
}

pub fn send_silhouette_to_endpoint_with_progress<F>(
    endpoint: &str,
    raw_bytes: &[u8],
    wait_regmark: bool,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<usize, String>
where
    F: FnMut(SilhouetteJobProgress),
{
    if raw_bytes.is_empty() {
        return Err("Gönderilecek GP-GL verisi boş.".to_string());
    }
    let total = raw_bytes.len();
    let simulated = endpoint.trim().starts_with("mock://");

    on_progress(SilhouetteJobProgress {
        phase: "checking".to_string(),
        sent_bytes: 0,
        total_bytes: total,
        percent: 0.0,
        simulated,
        done: false,
        message: "Cihaz durumu kontrol ediliyor...".to_string(),
    });

    let mut tx = open_transport(endpoint)?;
    let st_raw = query_status_with_retry(tx.as_mut())?;
    let (code, label) = decode_status_reply(&st_raw);
    if code != "0" {
        let msg = format!("Kesici hazır değil: {label} (kod: {code}).");
        on_progress(SilhouetteJobProgress {
            phase: "error".to_string(),
            sent_bytes: 0,
            total_bytes: total,
            percent: 0.0,
            simulated,
            done: true,
            message: msg.clone(),
        });
        return Err(msg);
    }

    if wait_regmark {
        on_progress(SilhouetteJobProgress {
            phase: "regmarks".to_string(),
            sent_bytes: 0,
            total_bytes: total,
            percent: 4.0,
            simulated,
            done: false,
            message: "Optik kayıt işaretleri taranıyor...".to_string(),
        });
        if simulated {
            for _ in 0..7 {
                if cancel.load(Ordering::Relaxed) {
                    on_progress(SilhouetteJobProgress {
                        phase: "cancelled".to_string(),
                        sent_bytes: 0,
                        total_bytes: total,
                        percent: 0.0,
                        simulated,
                        done: true,
                        message: "Kesim gönderimi iptal edildi.".to_string(),
                    });
                    return Err("Kesim gönderimi kullanıcı tarafından iptal edildi.".to_string());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    let is_ble = endpoint.trim().starts_with("ble://");
    let mut sent = 0_usize;
    if is_ble {
        let batches = split_gpgl_move_batches(raw_bytes, 1536);
        for batch in batches {
            if cancel.load(Ordering::Relaxed) {
                on_progress(SilhouetteJobProgress {
                    phase: "cancelled".to_string(),
                    sent_bytes: sent,
                    total_bytes: total,
                    percent: ((sent as f64 / total as f64) * 100.0).clamp(0.0, 99.0),
                    simulated,
                    done: true,
                    message: "Kesim gönderimi iptal edildi.".to_string(),
                });
                return Err("Kesim gönderimi kullanıcı tarafından iptal edildi.".to_string());
            }
            tx.write_all(batch)?;
            sent += batch.len();
            let pct = ((sent as f64 / total as f64) * 100.0).clamp(0.0, 100.0);
            on_progress(SilhouetteJobProgress {
                phase: "sending".to_string(),
                sent_bytes: sent,
                total_bytes: total,
                percent: (pct * 10.0).round() / 10.0,
                simulated,
                done: false,
                message: format!("Bluetooth gönderiliyor: {sent}/{total} B"),
            });
            if sent < total {
                on_progress(SilhouetteJobProgress {
                    phase: "sending".to_string(),
                    sent_bytes: sent,
                    total_bytes: total,
                    percent: (pct * 10.0).round() / 10.0,
                    simulated,
                    done: false,
                    message: format!("Bluetooth: kesici hazır bekleniyor ({sent}/{total} B)..."),
                });
                wait_ble_ready_between_batches(tx.as_mut(), cancel, 30_000)?;
            }
        }
        let _ = wait_ble_ready_between_batches(tx.as_mut(), cancel, 15_000);
    } else {
        let chunk_size = if simulated {
            (total / 24).clamp(48, 512)
        } else {
            1024
        };
        for chunk in raw_bytes.chunks(chunk_size) {
            if cancel.load(Ordering::Relaxed) {
                on_progress(SilhouetteJobProgress {
                    phase: "cancelled".to_string(),
                    sent_bytes: sent,
                    total_bytes: total,
                    percent: ((sent as f64 / total as f64) * 100.0).clamp(0.0, 99.0),
                    simulated,
                    done: true,
                    message: "Kesim gönderimi iptal edildi.".to_string(),
                });
                return Err("Kesim gönderimi kullanıcı tarafından iptal edildi.".to_string());
            }
            tx.write_all(chunk)?;
            sent += chunk.len();
            let pct = ((sent as f64 / total as f64) * 100.0).clamp(0.0, 100.0);
            on_progress(SilhouetteJobProgress {
                phase: "sending".to_string(),
                sent_bytes: sent,
                total_bytes: total,
                percent: (pct * 10.0).round() / 10.0,
                simulated,
                done: false,
                message: if simulated {
                    format!("Simüle ediliyor: {sent}/{total} B")
                } else {
                    format!("Gönderiliyor: {sent}/{total} B")
                },
            });
            if simulated && sent < total {
                std::thread::sleep(Duration::from_millis(70));
            }
        }
    }

    on_progress(SilhouetteJobProgress {
        phase: "done".to_string(),
        sent_bytes: total,
        total_bytes: total,
        percent: 100.0,
        simulated,
        done: true,
        message: if simulated {
            format!("Simülasyon tamamlandı ({total} B).")
        } else {
            format!("Kesiciye gönderim tamamlandı ({total} B).")
        },
    });
    Ok(total)
}

/// GP-GL akışını bıçak kalkmış `M` komutları öncesinde ve `ETX (0x03)` sınırlarında bloklara ayırır.
/// `D` (bıçak yerde) komutları asla önceki `M` komutundan koparılmaz.
pub fn split_gpgl_move_batches(raw: &[u8], max_batch_bytes: usize) -> Vec<&[u8]> {
    if raw.is_empty() {
        return Vec::new();
    }
    let limit = max_batch_bytes.max(1);
    let mut out = Vec::new();
    let mut batch_start = 0_usize;
    let mut cmd_start = 0_usize;
    let mut i = 0_usize;

    while i < raw.len() {
        if raw[i] == ETX {
            let cmd_end = i + 1;
            let cmd = &raw[cmd_start..cmd_end];
            if cmd.first() == Some(&b'M')
                && cmd_start > batch_start
                && cmd_end - batch_start > limit
            {
                out.push(&raw[batch_start..cmd_start]);
                batch_start = cmd_start;
            }
            cmd_start = cmd_end;
        }
        i += 1;
    }

    if batch_start < raw.len() {
        out.push(&raw[batch_start..]);
    }
    out
}

fn wait_ble_ready_between_batches(
    tx: &mut dyn SilhouetteTransport,
    cancel: &AtomicBool,
    max_wait_ms: u64,
) -> Result<(), String> {
    let sleep_cancelable = |ms: u64| -> Result<(), String> {
        let mut waited = 0_u64;
        while waited < ms {
            if cancel.load(Ordering::Relaxed) {
                return Err("Kesim gönderimi kullanıcı tarafından iptal edildi.".to_string());
            }
            let step = (ms - waited).min(100);
            std::thread::sleep(Duration::from_millis(step));
            waited += step;
        }
        Ok(())
    };

    sleep_cancelable(60)?;

    let start = Instant::now();
    let limit = Duration::from_millis(max_wait_ms.max(200));
    while start.elapsed() < limit {
        if cancel.load(Ordering::Relaxed) {
            return Err("Kesim gönderimi kullanıcı tarafından iptal edildi.".to_string());
        }
        if tx.write_all(b"\x1b\x05").is_ok() {
            if let Ok(reply) = tx.read_until_etx(2000) {
                let (code, _) = decode_status_reply(&reply);
                if code == "0" {
                    return Ok(());
                }
                if code == "2" {
                    return Err("Kesici medya yüklü değil bildirimi verdi (kod: 2).".to_string());
                }
            }
        }
        sleep_cancelable(250)?;
    }
    Ok(())
}

pub fn send_silhouette_to_endpoint(
    endpoint: &str,
    raw_bytes: &[u8],
    wait_regmark: bool,
) -> Result<usize, String> {
    let mut tx = open_transport(endpoint)?;
    send_with_transport(tx.as_mut(), raw_bytes, wait_regmark)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cameo5_alpha_vid_pid_from_usbprint_path() {
        let p = r"\\?\usb#vid_3844&pid_0001#6&1234567&0&1#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}";
        assert_eq!(parse_usb_vid_pid_from_path(p), Some((0x3844, 0x0001)));
    }

    #[test]
    fn decodes_status_and_tool_replies() {
        assert_eq!(decode_status_reply(b"    0\x03"), ("0".into(), "Hazır".into()));
        assert_eq!(decode_status_reply(b"2\x03"), ("2".into(), "Medya Yüklü Değil".into()));
        assert_eq!(parse_tool_reply(b"2,7\x03"), (Some(2), Some(7)));
        assert_eq!(decode_tool_code(2), "AutoBlade");
        assert_eq!(decode_tool_code(7), "Kalem / Sketch");
    }

    #[test]
    fn mock_transport_queries_and_streams_when_ready() {
        let mut mock = MockSilhouetteTransport::cameo5_alpha_ready();
        let st = query_with_transport("mock://cameo-5-alpha", &mut mock).expect("query");
        assert_eq!(st.firmware, "CAMEO 5 ALPHA V1.02");
        assert_eq!(st.status_code, "0");
        assert_eq!(st.holder1_label, "AutoBlade");
        assert_eq!(st.holder2_label, "Kalem / Sketch");

        let n = send_with_transport(&mut mock, b"TG1\x03SO0\x03", false).expect("send");
        assert_eq!(n, 8);
    }

    #[test]
    fn send_aborts_when_cutter_reports_unloaded_media() {
        let mut mock = MockSilhouetteTransport::cameo5_alpha_ready();
        mock.status_code = "2".into();
        let err = send_with_transport(&mut mock, b"TG1\x03SO0\x03", false).expect_err("must abort");
        assert!(err.contains("Medya Yüklü Değil"));
    }

    #[test]
    fn query_status_recovers_after_soft_reset() {
        struct FlakyTransport {
            reads: usize,
            resets: usize,
        }
        impl SilhouetteTransport for FlakyTransport {
            fn write_all(&mut self, _data: &[u8]) -> Result<(), String> {
                Ok(())
            }
            fn read_until_etx(&mut self, _timeout_ms: u64) -> Result<Vec<u8>, String> {
                self.reads += 1;
                if self.reads == 1 {
                    Err("TIMEOUT".to_string())
                } else {
                    Ok(b"0\x03".to_vec())
                }
            }
            fn soft_reset(&mut self) {
                self.resets += 1;
            }
        }
        let mut tx = FlakyTransport { reads: 0, resets: 0 };
        let reply = query_status_with_retry(&mut tx).expect("should recover after soft_reset");
        assert_eq!(reply, b"0\x03");
        assert_eq!(tx.resets, 1);
        assert_eq!(tx.reads, 2);
    }

    #[test]
    fn split_gpgl_move_batches_splits_only_before_move_commands() {
        let raw = b"TG1\x03M100,200\x03D300,400\x03D500,600\x03M700,800\x03D900,100\x03SO0\x03";
        let batches = split_gpgl_move_batches(raw, 20);
        assert_eq!(batches.len(), 2);
        assert_eq!(batches[0], b"TG1\x03M100,200\x03D300,400\x03D500,600\x03");
        assert_eq!(batches[1], b"M700,800\x03D900,100\x03SO0\x03");
        assert!(batches[1].starts_with(b"M"));
    }

    #[test]
    fn ble_flow_control_waits_for_ready_status() {
        let cancel = AtomicBool::new(false);
        let mut ready_mock = MockSilhouetteTransport::cameo5_alpha_ready();
        ready_mock.status_code = "0".into();
        wait_ble_ready_between_batches(&mut ready_mock, &cancel, 1000).expect("ready must succeed");

        let mut unloaded_mock = MockSilhouetteTransport::cameo5_alpha_ready();
        unloaded_mock.status_code = "2".into();
        let err = wait_ble_ready_between_batches(&mut unloaded_mock, &cancel, 1000)
            .expect_err("unloaded must error");
        assert!(err.contains("kod: 2"));
    }
}
