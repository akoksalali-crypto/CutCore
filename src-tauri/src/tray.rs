use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::AppState;

pub const TRAY_ID: &str = "cutcore-main-tray";
const RUN_REG_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_REG_NAME: &str = "CutCoreStudio";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CliFlags {
    pub no_tray: bool,
    pub tray_only: bool,
}

pub fn parse_cli_flags_from<I, S>(args: I) -> CliFlags
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut flags = CliFlags::default();
    for a in args {
        match a.as_ref() {
            "--no-tray" => flags.no_tray = true,
            "--tray-only" => flags.tray_only = true,
            _ => {}
        }
    }
    flags
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayInfo {
    pub enabled: bool,
    pub close_to_tray: bool,
    pub autostart_enabled: bool,
    pub data_dir: String,
}

pub fn format_autostart_command(exe_path: &str) -> String {
    format!("\"{exe_path}\" --tray-only")
}

/// Win32 Named Mutex tek-örnek (single-instance) kilidi.
/// İkinci açılışta mevcut pencereyi öne getirip `None` döndürür.
pub struct SingleInstanceGuard {
    #[cfg(target_os = "windows")]
    handle: isize,
}

#[cfg(target_os = "windows")]
mod win32 {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    pub const ERROR_ALREADY_EXISTS: u32 = 183;
    pub const SW_RESTORE: i32 = 9;

    extern "system" {
        pub fn CreateMutexW(
            lp_mutex_attributes: *mut core::ffi::c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> isize;
        pub fn GetLastError() -> u32;
        pub fn CloseHandle(h_object: isize) -> i32;
        pub fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        pub fn ShowWindow(h_wnd: isize, n_cmd_show: i32) -> i32;
        pub fn SetForegroundWindow(h_wnd: isize) -> i32;
    }

    pub fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }
}

impl SingleInstanceGuard {
    pub fn acquire() -> Option<Self> {
        #[cfg(target_os = "windows")]
        unsafe {
            let name = win32::to_wide_null("Local\\CutCoreStudio_SingleInstance");
            let handle = win32::CreateMutexW(core::ptr::null_mut(), 0, name.as_ptr());
            if handle == 0 {
                return Some(Self { handle: 0 });
            }
            if win32::GetLastError() == win32::ERROR_ALREADY_EXISTS {
                let _ = win32::CloseHandle(handle);
                let title = win32::to_wide_null("CutCore Studio");
                let hwnd = win32::FindWindowW(core::ptr::null(), title.as_ptr());
                if hwnd != 0 {
                    let _ = win32::ShowWindow(hwnd, win32::SW_RESTORE);
                    let _ = win32::SetForegroundWindow(hwnd);
                }
                return None;
            }
            Some(Self { handle })
        }
        #[cfg(not(target_os = "windows"))]
        {
            Some(Self {})
        }
    }
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        unsafe {
            if self.handle != 0 {
                let _ = win32::CloseHandle(self.handle);
                self.handle = 0;
            }
        }
    }
}

pub fn resolve_data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("CutCoreStudio");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn open_data_folder() -> Result<String, String> {
    let dir = resolve_data_dir();
    let dir_str = dir.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .arg(&dir_str)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Klasör açılamadı ({dir_str}): {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&dir_str).spawn();
    }
    Ok(dir_str)
}

pub fn is_autostart_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("reg.exe")
            .args(["query", RUN_REG_KEY, "/v", RUN_REG_NAME])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        matches!(out, Ok(o) if o.status.success())
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Uygulama yolu alınamadı: {e}"))?;
            let cmd = format_autostart_command(&exe.to_string_lossy());
            let status = std::process::Command::new("reg.exe")
                .args([
                    "add",
                    RUN_REG_KEY,
                    "/v",
                    RUN_REG_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &cmd,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Kayıt defteri yazılamadı: {e}"))?;
            if !status.success() {
                return Err("Otomatik başlatma kaydı eklenemedi.".to_string());
            }
            Ok(true)
        } else {
            let _ = std::process::Command::new("reg.exe")
                .args(["delete", RUN_REG_KEY, "/v", RUN_REG_NAME, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            Ok(false)
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(false)
    }
}

pub struct TrayManager {
    enabled: bool,
    close_to_tray: AtomicBool,
    status_item: Mutex<Option<MenuItem<Wry>>>,
    autostart_item: Mutex<Option<CheckMenuItem<Wry>>>,
}

impl TrayManager {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            close_to_tray: AtomicBool::new(enabled),
            status_item: Mutex::new(None),
            autostart_item: Mutex::new(None),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn close_to_tray(&self) -> bool {
        self.close_to_tray.load(Ordering::SeqCst)
    }

    pub fn set_close_to_tray(&self, val: bool) {
        self.close_to_tray.store(val, Ordering::SeqCst);
    }

    pub fn info(&self) -> TrayInfo {
        TrayInfo {
            enabled: self.enabled,
            close_to_tray: self.close_to_tray(),
            autostart_enabled: is_autostart_enabled(),
            data_dir: resolve_data_dir().to_string_lossy().to_string(),
        }
    }

    pub fn set_autostart_checked(&self, checked: bool) {
        if let Ok(guard) = self.autostart_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_checked(checked);
            }
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit("app-tray-visibility", true);
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    let _ = app.emit("app-tray-visibility", false);
}

pub fn update_status_and_tooltip(
    app: &AppHandle,
    manager: &TrayManager,
    status_text: &str,
    tooltip_text: &str,
) {
    if !manager.is_enabled() {
        return;
    }
    if let Ok(guard) = manager.status_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(status_text);
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip_text));
    }
}

fn shutdown_services(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.silhouette_cancel.store(true, Ordering::SeqCst);
}

pub fn confirm_and_quit(app: &AppHandle) {
    let app_handle = app.clone();
    let msg = "CutCore Studio tamamen kapatılsın mı?";
    let kind = MessageDialogKind::Info;

    app.dialog()
        .message(msg)
        .title("CutCore Studio — Çıkış Onayı")
        .kind(kind)
        .buttons(MessageDialogButtons::OkCancelCustom("Çıkış Yap".into(), "İptal".into()))
        .show(move |confirmed| {
            if confirmed {
                shutdown_services(&app_handle);
                let _ = app_handle.remove_tray_by_id(TRAY_ID);
                app_handle.exit(0);
            }
        });
}

pub fn setup_tray(app: &AppHandle, manager: &TrayManager) -> Result<(), String> {
    let status_item = MenuItem::with_id(
        app,
        "tray_status",
        "Durum: Bağlı Değil — Lazer",
        false,
        None::<&str>,
    )
    .map_err(|e| format!("Tepsi durum öğesi oluşturulamadı: {e}"))?;
    let sep1 = PredefinedMenuItem::separator(app)
        .map_err(|e| format!("Tepsi ayırıcısı oluşturulamadı: {e}"))?;
    let show_item = MenuItem::with_id(
        app,
        "tray_show",
        "Uygulamayı Aç / Göster",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Tepsi aç öğesi oluşturulamadı: {e}"))?;
    let data_item = MenuItem::with_id(
        app,
        "tray_data_dir",
        "Veri / Çıktı Klasörünü Aç",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Tepsi klasör öğesi oluşturulamadı: {e}"))?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        "tray_autostart",
        "Windows Açılışında Başlat",
        true,
        is_autostart_enabled(),
        None::<&str>,
    )
    .map_err(|e| format!("Tepsi otomatik başlatma öğesi oluşturulamadı: {e}"))?;
    let sep2 = PredefinedMenuItem::separator(app)
        .map_err(|e| format!("Tepsi ayırıcısı oluşturulamadı: {e}"))?;
    let restart_item = MenuItem::with_id(app, "tray_restart", "Yeniden Başlat", true, None::<&str>)
        .map_err(|e| format!("Tepsi yeniden başlat öğesi oluşturulamadı: {e}"))?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Çıkış...", true, None::<&str>)
        .map_err(|e| format!("Tepsi çıkış öğesi oluşturulamadı: {e}"))?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &sep1,
            &show_item,
            &data_item,
            &autostart_item,
            &sep2,
            &restart_item,
            &quit_item,
        ],
    )
    .map_err(|e| format!("Tepsi menüsü oluşturulamadı: {e}"))?;

    if let Ok(mut guard) = manager.status_item.lock() {
        *guard = Some(status_item);
    }
    if let Ok(mut guard) = manager.autostart_item.lock() {
        *guard = Some(autostart_item);
    }

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("CutCore Studio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_show" => show_main_window(app),
            "tray_data_dir" => {
                let _ = open_data_folder();
            }
            "tray_autostart" => {
                let next = !is_autostart_enabled();
                if let Ok(applied) = set_autostart_enabled(next) {
                    app.state::<AppState>().tray.set_autostart_checked(applied);
                }
            }
            "tray_restart" => {
                shutdown_services(app);
                let _ = app.remove_tray_by_id(TRAY_ID);
                app.restart();
            }
            "tray_quit" => confirm_and_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .build(app)
        .map_err(|e| format!("Sistem tepsisi ikonu oluşturulamadı: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_no_tray_and_tray_only_flags() {
        let f1 = parse_cli_flags_from(["app.exe"]);
        assert!(!f1.no_tray && !f1.tray_only);

        let f2 = parse_cli_flags_from(["app.exe", "--tray-only"]);
        assert!(!f2.no_tray && f2.tray_only);

        let f3 = parse_cli_flags_from(["app.exe", "--no-tray"]);
        assert!(f3.no_tray && !f3.tray_only);
    }

    #[test]
    fn formats_quoted_autostart_command_with_tray_only() {
        let cmd = format_autostart_command(r"C:\Program Files\CutCore Studio\cutcore-studio.exe");
        assert_eq!(
            cmd,
            r#""C:\Program Files\CutCore Studio\cutcore-studio.exe" --tray-only"#
        );
    }
}
