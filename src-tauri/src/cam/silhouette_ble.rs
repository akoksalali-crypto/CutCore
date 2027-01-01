use std::collections::HashSet;
use std::pin::Pin;
use std::time::{Duration, Instant};

use btleplug::api::{
    Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter,
    ValueNotification, WriteType,
};
use btleplug::platform::{Manager, Peripheral};
use futures::stream::Stream;
use futures::StreamExt;

use super::silhouette_transport::{DiscoveredCutter, SilhouetteTransport};

const ETX: u8 = 0x03;
const SILHOUETTE_BLE_SERVICE: &str = "e2088282-4fde-42f9-bb22-6ec3c7ed8f91";
const SILHOUETTE_BLE_WRITE_CHAR: &str = "6d92661d-f429-4d67-929b-28e7a9780912";
const SILHOUETTE_BLE_INDICATE_CHAR: &str = "8dcf199a-30e7-4bd4-beb6-beb57dca866c";

/// BLE reklam adının bir Silhouette kesiciye ait olup olmadığını kontrol eder.
pub fn is_silhouette_ble_name(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    ["cameo", "portrait", "curio", "silhouette", "alta"]
        .iter()
        .any(|kw| low.contains(kw))
}

/// BLE reklam adından CutCore katalog model kimliğini tahmin eder.
pub fn infer_model_id_from_ble_name(name: &str) -> Option<String> {
    let low = name.trim().to_lowercase();
    if low.contains("cameo") {
        if low.contains("5a")
            || low.contains("5α")
            || low.contains("5 alpha")
            || low.contains("5-alpha")
        {
            return Some("silhouette-cameo-5-alpha".to_string());
        }
        if low.contains("5") && low.contains("plus") {
            return Some("silhouette-cameo-5-plus".to_string());
        }
        if low.contains("5") {
            return Some("silhouette-cameo-5".to_string());
        }
        if low.contains("4") && low.contains("pro") {
            return Some("silhouette-cameo-4-pro".to_string());
        }
        if low.contains("4") && low.contains("plus") {
            return Some("silhouette-cameo-4-plus".to_string());
        }
        if low.contains("4") {
            return Some("silhouette-cameo-4".to_string());
        }
        if low.contains("3") {
            return Some("silhouette-cameo-3".to_string());
        }
    } else if low.contains("portrait") {
        if low.contains("4") {
            return Some("silhouette-portrait-4".to_string());
        }
        if low.contains("3") {
            return Some("silhouette-portrait-3".to_string());
        }
    } else if low.contains("curio") && low.contains("2") {
        return Some("silhouette-curio-2".to_string());
    }
    None
}

fn is_standard_sig_service(uuid_str: &str) -> bool {
    let s = uuid_str.to_ascii_lowercase();
    s.starts_with("00001800-")
        || s.starts_with("00001801-")
        || s.starts_with("0000180a-")
        || s.starts_with("0000180f-")
}

fn format_char_list(chars: &[Characteristic]) -> String {
    chars
        .iter()
        .map(|c| format!("{} [{:?}]", c.uuid, c.properties))
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_services_summary(peripheral: &Peripheral) -> String {
    peripheral
        .services()
        .into_iter()
        .map(|svc| {
            let chars: Vec<Characteristic> = svc.characteristics.into_iter().collect();
            format!("{} => [{}]", svc.uuid, format_char_list(&chars))
        })
        .collect::<Vec<_>>()
        .join(" | ")
}

fn pick_gatt_pair(peripheral: &Peripheral) -> Option<(Characteristic, Characteristic)> {
    let services: Vec<_> = peripheral.services().into_iter().collect();

    // 1. Bilinen Silhouette BLE servisi (e2088282-...): yalnızca RX (8dcf199a-...) dinlenir.
    if let Some(svc) = services
        .iter()
        .find(|s| s.uuid.to_string().eq_ignore_ascii_case(SILHOUETTE_BLE_SERVICE))
    {
        let write_char = svc
            .characteristics
            .iter()
            .find(|c| c.uuid.to_string().eq_ignore_ascii_case(SILHOUETTE_BLE_WRITE_CHAR))
            .cloned()
            .or_else(|| {
                svc.characteristics
                    .iter()
                    .find(|c| {
                        let p = c.properties;
                        (p.contains(CharPropFlags::WRITE)
                            || p.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE))
                            && !p.contains(CharPropFlags::NOTIFY)
                            && !p.contains(CharPropFlags::INDICATE)
                    })
                    .cloned()
            });

        let notify_char = svc
            .characteristics
            .iter()
            .find(|c| {
                c.uuid
                    .to_string()
                    .eq_ignore_ascii_case(SILHOUETTE_BLE_INDICATE_CHAR)
            })
            .cloned()
            .or_else(|| {
                svc.characteristics
                    .iter()
                    .find(|c| {
                        c.properties.contains(CharPropFlags::NOTIFY)
                            || c.properties.contains(CharPropFlags::INDICATE)
                    })
                    .cloned()
            });

        if let (Some(w), Some(n)) = (write_char, notify_char) {
            return Some((w, n));
        }
    }

    // 2. Genel özel (vendor) servis yedeği: önce WRITE-only karakteristiği tercih et.
    for svc in &services {
        if is_standard_sig_service(&svc.uuid.to_string()) {
            continue;
        }
        let mut write_only: Option<Characteristic> = None;
        let mut write_any: Option<Characteristic> = None;
        let mut notify_char: Option<Characteristic> = None;
        for ch in &svc.characteristics {
            let p = ch.properties;
            let is_writable = p.contains(CharPropFlags::WRITE)
                || p.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE);
            let is_subscribable =
                p.contains(CharPropFlags::NOTIFY) || p.contains(CharPropFlags::INDICATE);
            if is_writable && !is_subscribable && write_only.is_none() {
                write_only = Some(ch.clone());
            }
            if is_writable && write_any.is_none() {
                write_any = Some(ch.clone());
            }
            if is_subscribable && notify_char.is_none() {
                notify_char = Some(ch.clone());
            }
        }
        if let (Some(w), Some(n)) = (write_only.or(write_any), notify_char) {
            return Some((w, n));
        }
    }

    // 3. Yedek: farklı özel servisler arasında yazma + bildirim çifti ara.
    let mut fallback_w: Option<Characteristic> = None;
    let mut fallback_n: Option<Characteristic> = None;
    for svc in &services {
        if is_standard_sig_service(&svc.uuid.to_string()) {
            continue;
        }
        for ch in &svc.characteristics {
            let p = ch.properties;
            if fallback_w.is_none()
                && (p.contains(CharPropFlags::WRITE)
                    || p.contains(CharPropFlags::WRITE_WITHOUT_RESPONSE))
            {
                fallback_w = Some(ch.clone());
            }
            if fallback_n.is_none()
                && (p.contains(CharPropFlags::NOTIFY) || p.contains(CharPropFlags::INDICATE))
            {
                fallback_n = Some(ch.clone());
            }
        }
    }
    match (fallback_w, fallback_n) {
        (Some(w), Some(n)) => Some((w, n)),
        _ => None,
    }
}

/// Eşleştirme veya PIN sormadan yakındaki Silhouette BLE kesicileri tarar.
pub fn discover_ble_cutters(scan_ms: u64) -> Vec<DiscoveredCutter> {
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(_) => return Vec::new(),
    };

    rt.block_on(async move {
        let manager = match Manager::new().await {
            Ok(m) => m,
            Err(_) => return Vec::new(),
        };
        let adapters = match manager.adapters().await {
            Ok(a) => a,
            Err(_) => return Vec::new(),
        };
        let Some(adapter) = adapters.into_iter().next() else {
            return Vec::new();
        };
        if adapter.start_scan(ScanFilter::default()).await.is_err() {
            return Vec::new();
        }
        tokio::time::sleep(Duration::from_millis(scan_ms.clamp(800, 8000))).await;
        let _ = adapter.stop_scan().await;

        let peripherals = match adapter.peripherals().await {
            Ok(p) => p,
            Err(_) => return Vec::new(),
        };

        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for p in peripherals {
            let Ok(Some(props)) = p.properties().await else {
                continue;
            };
            let Some(local_name) = props.local_name else {
                continue;
            };
            if !is_silhouette_ble_name(&local_name) {
                continue;
            }
            let addr = props.address.to_string();
            let addr_upper = addr.to_ascii_uppercase();
            if !seen.insert(addr_upper.clone()) {
                continue;
            }
            let addr_clean = addr_upper.replace([':', '-'], "");
            let matched_model_id = infer_model_id_from_ble_name(&local_name);
            out.push(DiscoveredCutter {
                id: format!("ble-{addr_clean}"),
                name: local_name,
                transport_kind: "ble".to_string(),
                endpoint: format!("ble://{addr}"),
                vid: None,
                pid: None,
                matched_model_id,
            });
        }
        out
    })
}

pub struct BleSilhouetteTransport {
    rt: tokio::runtime::Runtime,
    peripheral: Peripheral,
    write_char: Characteristic,
    write_type: WriteType,
    chunk_size: usize,
    notifications: Pin<Box<dyn Stream<Item = ValueNotification> + Send>>,
    rx_buf: Vec<u8>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub service_summary: String,
    #[cfg_attr(not(test), allow(dead_code))]
    pub selected_write_uuid: String,
    pub selected_notify_uuid: String,
}

impl BleSilhouetteTransport {
    pub fn open(target_addr: &str) -> Result<Self, String> {
        let addr_norm = target_addr
            .trim()
            .strip_prefix("ble://")
            .unwrap_or(target_addr.trim())
            .to_ascii_lowercase();
        if addr_norm.is_empty() {
            return Err("Geçersiz BLE cihaz adresi.".to_string());
        }

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("BLE çalışma zamanı başlatılamadı: {e}"))?;

        let (peripheral, write_char, write_type, chunk_size, notifications, service_summary, w_uuid, n_uuid) =
            rt.block_on(async {
                let manager = Manager::new()
                    .await
                    .map_err(|e| format!("BLE yöneticisi başlatılamadı: {e}"))?;
                let adapters = manager
                    .adapters()
                    .await
                    .map_err(|e| format!("BLE adaptörleri okunamadı: {e}"))?;
                let adapter = adapters
                    .into_iter()
                    .next()
                    .ok_or_else(|| "Bu bilgisayarda etkin Bluetooth LE adaptörü bulunamadı.".to_string())?;

                let find_match = |list: Vec<Peripheral>| async {
                    for p in list {
                        if let Ok(Some(props)) = p.properties().await {
                            if props.address.to_string().to_ascii_lowercase() == addr_norm {
                                return Some(p);
                            }
                        }
                    }
                    None
                };

                let existing = adapter.peripherals().await.unwrap_or_default();
                let mut found = find_match(existing).await;
                if found.is_none() {
                    adapter
                        .start_scan(ScanFilter::default())
                        .await
                        .map_err(|e| format!("BLE taraması başlatılamadı: {e}"))?;
                    tokio::time::sleep(Duration::from_millis(2500)).await;
                    let _ = adapter.stop_scan().await;
                    let scanned = adapter.peripherals().await.unwrap_or_default();
                    found = find_match(scanned).await;
                }

                let peripheral = found.ok_or_else(|| {
                    format!(
                        "BLE kesici bulunamadı ({target_addr}). Cihazın açık ve kapsama alanında olduğundan emin olun."
                    )
                })?;

                let is_connected = peripheral.is_connected().await.unwrap_or(false);
                if !is_connected {
                    peripheral
                        .connect()
                        .await
                        .map_err(|e| format!("BLE bağlantısı kurulamadı ({target_addr}): {e}"))?;
                }

                peripheral
                    .discover_services()
                    .await
                    .map_err(|e| format!("BLE GATT servisleri keşfedilemedi: {e}"))?;

                let service_summary = format_services_summary(&peripheral);
                let (write_char, notify_char) = pick_gatt_pair(&peripheral).ok_or_else(|| {
                    format!(
                        "Uygun BLE GATT yazma/bildirim karakteristiği bulunamadı. Bulunan servisler: {service_summary}"
                    )
                })?;

                let write_type = if write_char.properties.contains(CharPropFlags::WRITE) {
                    WriteType::WithResponse
                } else {
                    WriteType::WithoutResponse
                };
                // Standart BLE ATT yük boyutu: Silhouette BLE-UART köprüsünde sessiz kesilmeyi önler
                let chunk_size = 20_usize;

                peripheral
                    .subscribe(&notify_char)
                    .await
                    .map_err(|e| {
                        format!(
                            "BLE bildirim aboneliği başarısız ({}): {e}",
                            notify_char.uuid
                        )
                    })?;

                let notifications = peripheral
                    .notifications()
                    .await
                    .map_err(|e| format!("BLE bildirim akışı açılamadı: {e}"))?;

                let w_uuid = write_char.uuid.to_string();
                let n_uuid = notify_char.uuid.to_string();

                Ok::<_, String>((
                    peripheral,
                    write_char,
                    write_type,
                    chunk_size,
                    notifications,
                    service_summary,
                    w_uuid,
                    n_uuid,
                ))
            })?;

        Ok(Self {
            rt,
            peripheral,
            write_char,
            write_type,
            chunk_size,
            notifications,
            rx_buf: Vec::new(),
            service_summary,
            selected_write_uuid: w_uuid,
            selected_notify_uuid: n_uuid,
        })
    }

    fn drain_until_etx(&mut self) -> Option<Vec<u8>> {
        let pos = self.rx_buf.iter().position(|&b| b == ETX)?;
        let msg: Vec<u8> = self.rx_buf.drain(..=pos).collect();
        Some(msg)
    }
}

impl SilhouetteTransport for BleSilhouetteTransport {
    fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        let mut offset = 0_usize;
        while offset < data.len() {
            let end = (offset + self.chunk_size).min(data.len());
            let chunk = &data[offset..end];
            let res = self.rt.block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(10),
                    self.peripheral
                        .write(&self.write_char, chunk, self.write_type),
                )
                .await
            });
            match res {
                Ok(Ok(())) => {
                    offset = end;
                    if offset < data.len() {
                        std::thread::sleep(Duration::from_millis(6));
                    }
                }
                Ok(Err(e)) => return Err(format!("BLE yazma hatası: {e}")),
                Err(_) => {
                    return Err(
                        "BLE yazma zaman aşımına uğradı (10 sn). Cihazın bağlantısını ve medya durumunu kontrol edin."
                            .to_string(),
                    );
                }
            }
        }
        Ok(())
    }

    fn read_until_etx(&mut self, timeout_ms: u64) -> Result<Vec<u8>, String> {
        if let Some(msg) = self.drain_until_etx() {
            return Ok(msg);
        }
        let start = Instant::now();
        let limit = Duration::from_millis(timeout_ms.max(200));
        while start.elapsed() < limit {
            let remaining = limit.saturating_sub(start.elapsed());
            if remaining.is_zero() {
                break;
            }
            let next_item = self
                .rt
                .block_on(async { tokio::time::timeout(remaining, self.notifications.next()).await });
            match next_item {
                Ok(Some(notif)) => {
                    if !notif
                        .uuid
                        .to_string()
                        .eq_ignore_ascii_case(&self.selected_notify_uuid)
                    {
                        continue;
                    }
                    self.rx_buf.extend_from_slice(&notif.value);
                    if let Some(msg) = self.drain_until_etx() {
                        return Ok(msg);
                    }
                }
                Ok(None) => {
                    return Err("BLE bildirim akışı kapandı.".to_string());
                }
                Err(_) => break,
            }
        }
        if self.rx_buf.is_empty() {
            Err("BLE cihazından yanıt süresi doldu.".to_string())
        } else {
            Ok(std::mem::take(&mut self.rx_buf))
        }
    }
}

impl Drop for BleSilhouetteTransport {
    fn drop(&mut self) {
        std::thread::sleep(Duration::from_millis(250));
        let _ = self.rt.block_on(self.peripheral.disconnect());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_silhouette_ble_names_and_models() {
        assert!(is_silhouette_ble_name("CAMEO 5α (8CF3CE41)"));
        assert!(is_silhouette_ble_name("CAMEO 5 Alpha"));
        assert!(is_silhouette_ble_name("Portrait 4"));
        assert!(is_silhouette_ble_name("CURIO 2"));
        assert!(!is_silhouette_ble_name("Unknown BT Speaker"));

        assert_eq!(
            infer_model_id_from_ble_name("CAMEO 5α (8CF3CE41)").as_deref(),
            Some("silhouette-cameo-5-alpha")
        );
        assert_eq!(
            infer_model_id_from_ble_name("CAMEO 5 Alpha").as_deref(),
            Some("silhouette-cameo-5-alpha")
        );
        assert_eq!(
            infer_model_id_from_ble_name("CAMEO 5 Plus").as_deref(),
            Some("silhouette-cameo-5-plus")
        );
        assert_eq!(
            infer_model_id_from_ble_name("Portrait 4").as_deref(),
            Some("silhouette-portrait-4")
        );
        assert_eq!(infer_model_id_from_ble_name("Unknown BT Speaker"), None);
    }

    #[test]
    #[ignore]
    fn ble_live_probe_cameo() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("rt");
        rt.block_on(async {
            let manager = Manager::new().await.expect("manager");
            let adapters = manager.adapters().await.expect("adapters");
            eprintln!("BLE ADAPTERS: {}", adapters.len());
            let Some(adapter) = adapters.into_iter().next() else {
                return;
            };
            adapter
                .start_scan(ScanFilter::default())
                .await
                .expect("start_scan");
            tokio::time::sleep(Duration::from_millis(4000)).await;
            let _ = adapter.stop_scan().await;
            let all = adapter.peripherals().await.expect("peripherals");
            eprintln!("TOTAL BLE PERIPHERALS SEEN: {}", all.len());
            for p in &all {
                if let Ok(Some(props)) = p.properties().await {
                    eprintln!(
                        "  addr={} rssi={:?} name={:?} services={:?} mfg={:?}",
                        props.address,
                        props.rssi,
                        props.local_name,
                        props.services,
                        props.manufacturer_data.keys().collect::<Vec<_>>()
                    );
                }
            }
        });

        let cutters = discover_ble_cutters(2000);
        eprintln!("DISCOVERED BLE CUTTERS ({}): {:?}", cutters.len(), cutters);
        let Some(first) = cutters.first() else {
            eprintln!("No Silhouette BLE cutter found during scan.");
            return;
        };
        let mut tx = BleSilhouetteTransport::open(&first.endpoint).expect("open BLE");
        eprintln!("GATT SERVICES: {}", tx.service_summary);
        eprintln!(
            "SELECTED WRITE={} NOTIFY={}",
            tx.selected_write_uuid, tx.selected_notify_uuid
        );
        tx.write_all(b"\x1b\x05").expect("write ENQ");
        let st = tx.read_until_etx(3000);
        eprintln!(
            "STATUS REPLY: {:?}",
            st.as_ref().map(|b| String::from_utf8_lossy(b).into_owned())
        );
        tx.write_all(b"FG\x03").expect("write FG");
        let fg = tx.read_until_etx(3000);
        eprintln!(
            "FG REPLY: {:?}",
            fg.as_ref().map(|b| String::from_utf8_lossy(b).into_owned())
        );
        tx.write_all(b"\x1b\x15").expect("write tools");
        let tools = tx.read_until_etx(3000);
        eprintln!(
            "TOOLS REPLY: {:?}",
            tools.as_ref().map(|b| String::from_utf8_lossy(b).into_owned())
        );
    }
}
