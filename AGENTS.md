# CutCore Studio — Proje Kuralları

## 1. Önemli Değişikliklerde Sektör Lideri Brifingi
- Önemli mimari, UX/UI, dosya formatı, CAM/kesim motoru, Print & Cut veya iş akışı değişikliği yapacak **her istek ve soruda**, uygulamaya veya nihai karara geçmeden önce kısa bir brifing ver:
  1. **Sektör Lideri Yaklaşımı:** Konunun ilgili alandaki lider programlarda (örn. Silhouette Studio, CorelDRAW, Adobe Illustrator, LightBurn, Cricut Design Space, SignMaster/FlexiSIGN) nasıl ele alındığını özetle.
  2. **CutCore Studio Bağlamı & Öneri:** Bu yaklaşımların artı/eksi yönlerini CutCore'un Tauri + Rust + Konva mimarisine göre değerlendir ve net, somut öneri(ler)ini sun.
- Küçük/rutin işlerde (yazım düzeltmesi, tekil bugfix, basit git/port kontrolü vb.) gereksiz brifing uzatması yapma; bu kural karar gerektiren veya ürün/mimari etkisi olan önemli değişiklik ve sorular içindir.

## 2. Proje Sabitleri ve Sınırlar
- **Geliştirme Portu:** Vite ve Tauri `devUrl` portu `1430` olarak korunur (`vite.config.ts`, `src-tauri/tauri.conf.json`).
- **Mod & Görsel Hattı:** `machineMode` koşulsuz `"vinyl_plotter"` kalır; bitmap görseller lazer dithering olmadan orijinal renkli yüklenir.
- **Kapsam Sınırı:** Kullanıcı açıkça istemedikçe kardeş `LightCore` dizinine dokunma.
