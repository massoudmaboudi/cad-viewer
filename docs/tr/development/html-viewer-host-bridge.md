---
title: 'HTML Görüntüleyici Ana Bilgisayar Köprüsü'
---

# Ana bilgisayar köprüsüyle çevrimdışı HTML görüntüleyiciyi gömme

Dışa aktarılan çevrimdışı HTML görüntüleyiciler (`chtml` / `@mlightcad/cad-html-plugin`) kendi kendine yeten sayfalardır. Kendi web uygulamanıza gömdüğünüzde, çizim ve dosya iletişim kutularını iframe içinde tutarken **üst sayfanın** gezinti, katmanlar, ölçüm, işaretleme ve ayarları yönetmesini sık sık istersiniz.

**HTML görüntüleyici ana bilgisayar köprüsü** bunun için isteğe bağlı, köken doğrulamalı bir `postMessage` kanalıdır. Bağımsız dışa aktarmalar değişmez: seçeneği atlayın, köprü hiç başlamaz.

Bu kılavuz ana uygulama geliştiricileri içindir. Çok dosyalı ACEX paketleme ve statik barındırma için [Bulut DWG Web Görüntüleyici Oluşturma](./cloud-dwg-web-viewer) sayfasına bakın. Protokol türleri `@mlightcad/cad-html-core` içinde (`AcExHtmlHostBridge.ts`).

## Çevrimiçi demo

Köprü etkin kantin HTML dışa aktarımına karşı ana bilgisayar kromlu bir üst sayfayı deneyin:

👉 [**HTML görüntüleyici ana bilgisayar köprüsü demosu**](https://mlightcad.com/mlightcad/host-bridge-demo/)

Demo; kamera denetimi, krom anahtarları, ölçüm/işaretleme, ayarlar ve isteğe bağlı kamera/imleç raporlama ile canlı olay günlüğünü kapsar — yalnızca yakınlaştırma ve katmanlar değil.

Galeri CI’da `hostBridge.parentOrigin=https://mlightcad.com` ile `canteen-bridge.html` üretir (GitHub Pages github.io’dan yönlendirdiği için tarayıcı origin’i bu alan adıdır). Yerelde `packages/cad-demo-gallery` içinde `HOST_BRIDGE_PARENT_ORIGIN=http://localhost:3000 pnpm export:demo-html` çalıştırın.

---

## Ne zaman kullanılır

Ana bilgisayar köprüsünü şu durumlarda kullanın:

- Ürün kabuğunuz arayüz kromuna (şerit, yan paneller, mobil çubuklar) sahip ve görüntüleyici yalnızca iframe içindeki tuval + çekmeceler
- Temayı, yerel ayarı, katmanları veya düzen seçimini çevreleyen uygulamayla eşitlemeniz gerekir
- Çevrimdışı görüntüleyiciyi yeniden uygulamadan ana UI’dan ölçüm / işaretleme modlarını tetiklemek istersiniz

Kullanıcılar dosyayı çift tıklama / e-posta ile açtığında veya programatik denetime ihtiyaç yoksa düz bağımsız HTML’i (veya köprüsüz iframe) tercih edin.

---

## Mimari

```mermaid
sequenceDiagram
  participant Host as Üst sayfa
  participant IFrame as Çevrimdışı HTML görüntüleyici
  Note over Host,IFrame: hostBridge.parentOrigin = Ana bilgisayar kökeni ile dışa aktar
  IFrame-->>Host: lifecycle (started / access-gate / …)
  IFrame-->>Host: ready (state) komut köprüsü açıldığında
  Host->>IFrame: hello
  IFrame-->>Host: lifecycle (geçerli) + ready (state)
  Host->>IFrame: command + requestId
  IFrame-->>Host: result (ok / error) + state
  Note over IFrame: Kullanıcı iframe içinde kaydırır / UI değiştirir
  IFrame-->>Host: state-changed
```

Önemli özellikler:

- **İsteğe bağlı.** Yalnızca `hostBridge: { parentOrigin }` geçiren dışa aktarmalar `#mlcad-host-bridge` JSON yapılandırmasını gömer. Olmadan dinleyici kaydedilmez.
- **Tam köken.** `parentOrigin` tam bir `http:` / `https:` kökeni olmalıdır (şema + ana bilgisayar + varsayılan olmayan port). Yollar, joker karakterler, kimlik bilgileri ve opak `null` kökenleri dışa aktarmada ve çalışma zamanında reddedilir.
- **Yalnızca doğrudan üst.** Görüntüleyici yalnızca bu kökenden gelen `window.parent` mesajlarını kabul eder. Kardeş çerçeveler köprüyü yönetemez.
- **İzin listesindeki komutlar.** Bilinmeyen veya hatalı komutlar `invalid-command` döndürür. Çizim / dosya seçicileri iframe’de kalır; içe / dışa aktarma komutları `awaiting-user` döndürür, kullanıcı görüntüleyicide onaylar.

---

## 1. Dışa aktarmada köprüyü etkinleştirme

Dışa aktarırken üst sayfanın kökenini geçirin. Aynı seçenek tek dosyalı HTML ve çok dosyalı paketler için geçerlidir.

### Tarayıcı eklentisi (`chtml` / `AcApHtmlConvertor`)

```ts
import type { AcApHtmlExportOptions } from '@mlightcad/cad-html-plugin'

const options: AcApHtmlExportOptions = {
  exportFormat: 'single', // veya 'multi'
  viewerMode: 'measure',
  hostBridge: {
    // iframe’i barındıracak sayfanın tam kökeni
    parentOrigin: 'https://app.example.com'
  }
}
```

### Headless dışa aktarıcı (`@mlightcad/cad-html-exporter`)

```ts
await exportFileToHtml(inputPath, outputPath, {
  hostBridge: { parentOrigin: 'https://app.example.com' }
})
```

Ana bilgisayar yerel sunulduğunda varsayılan olmayan portu ekleyin, örneğin `http://127.0.0.1:5173`. `https://app.example.com/` (yalnızca sondaki eğik çizgi) `https://app.example.com` olarak normalize edilir; yolda başka bir şey hata oluşturur.

Paketleyici HTML’e güvenli bir JSON betiği yazar:

```html
<script id="mlcad-host-bridge" type="application/json">
  { "parentOrigin": "https://app.example.com" }
</script>
```

---

## 2. Görüntüleyiciyi gömme ve kanalı açma

Mümkünse dışa aktarılan `viewer.html`’i (veya tek `.html` dosyasını) kendi kökeninde barındırın — cookie / CSP sınırları net kalır. Güvenilen üstten gömün:

```html
<iframe
  id="viewer"
  src="https://cdn.example.com/drawings/demo/viewer.html?toolbar=host"
  style="width:100%;height:100%;border:0"
></iframe>
```

`?toolbar=host` isteğe bağlıdır. Üst sayfa başarılı bir `hello` gönderdikten sonra (veya kabul edilen ilk komuttan sonra) görüntüleyici yerleşik çevrimdışı araç çubuğunu ve kısayol arayüzünü kaldırır; böylece kabuğunuz bu denetimlere sahip olur. Yalnızca başlangıçtaki `ready` dinlemek yeterli değildir — iframe yüklendikten sonra bir kez `hello` gönderin. Çekmeceler (katmanlar, ölçüm, işaretleme) ana bilgisayar panel komutları gönderdiğinde hâlâ iframe içinde açılır. Sorguyu atlayın (veya `?toolbar=native` kullanın), köprüyü kullanırken çevrimdışı araç çubuğunu tutmak için.

Minimal ana bilgisayar bağlantı kodu:

```ts
import {
  ACEX_HTML_HOST_BRIDGE_CHANNEL,
  ACEX_HTML_HOST_BRIDGE_VERSION,
  type AcExHtmlHostCommand,
  type AcExHtmlHostResponse,
  type AcExHtmlHostState
} from '@mlightcad/cad-html-core'

const CHANNEL = ACEX_HTML_HOST_BRIDGE_CHANNEL
const VERSION = ACEX_HTML_HOST_BRIDGE_VERSION

const iframe = document.querySelector<HTMLIFrameElement>('#viewer')!
const viewerOrigin = new URL(iframe.src).origin

function post(message: object) {
  iframe.contentWindow!.postMessage(message, viewerOrigin)
}

window.addEventListener(
  'message',
  (event: MessageEvent<AcExHtmlHostResponse>) => {
    if (event.source !== iframe.contentWindow) return
    if (event.origin !== viewerOrigin) return
    if (event.data?.channel !== CHANNEL) return

    switch (event.data.type) {
      case 'lifecycle':
        // Yükleme kaplamasını stage / gate / failure ile yönetin.
        break
      case 'ready':
      case 'state-changed':
        renderHostUi(event.data.state)
        break
      case 'result':
        if (event.data.ok) renderHostUi(event.data.state)
        else console.warn(event.data.error)
        break
      case 'error':
        console.warn(event.data.error)
        break
    }
  }
)

// iframe çizildikten sonra isteğe bağlı el sıkışma. Görüntüleyici betik
// başlar başlamaz `lifecycle` gönderir; erişim kapısı açıkken komut
// köprüsü açılınca `ready` gönderir. `hello` ikisini de yeniden oynatır.
post({ channel: CHANNEL, version: VERSION, type: 'hello' })

function sendCommand(
  command: AcExHtmlHostCommand,
  requestId = crypto.randomUUID()
) {
  post({
    channel: CHANNEL,
    version: VERSION,
    type: 'command',
    requestId,
    command
  })
}

function renderHostUi(_state: AcExHtmlHostState) {
  // Serileştirilebilir state anlık görüntüsünden şerit / durum çubuğunu yönetin.
}
```

`postMessage` içinde her zaman `viewerOrigin` hedefleyin (`'*'` asla). Dönüşte her zaman `event.source` ve `event.origin` doğrulayın.

---

## 3. Mesaj protokolü

| Yön                 | `type`          | Anlam                                                                                                                                                                             |
| ------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ana → görüntüleyici | `hello`         | Geçerli `lifecycle` anlık görüntüsünü ve yeni bir `ready` iste (ve üstü bağlı işaretle)                                                                                           |
| Ana → görüntüleyici | `command`       | İzin listesinden bir işlem çalıştır; `requestId` gerekir (1–128 karakter)                                                                                                         |
| Görüntüleyici → ana | `lifecycle`     | Başlangıç / erişim / başarısızlık ilerlemesi (`AcExHtmlHostLifecycleState`); `hello` ile de yeniden oynatılır                                                                     |
| Görüntüleyici → ana | `ready`         | Komut köprüsü ayakta (veya hello yanıtlandı); `state` içerir                                                                                                                      |
| Görüntüleyici → ana | `result`        | Komut bitti: `ok: true` ve `outcome` + `state`, veya `ok: false` ve `error`                                                                                                       |
| Görüntüleyici → ana | `state-changed` | Bağlandıktan sonra kullanıcı veya UI değiştirdi; `state` içerir                                                                                                                   |
| Görüntüleyici → ana | `cursor`        | Çizim birimlerinde imleç konumu veya `null`; yalnızca `set-cursor-reporting` ile etkinleştirildikten sonra gönderilir ([İmleç koordinatları](#cursor-coordinates) bölümüne bakın) |
| Görüntüleyici → ana | `camera`        | Kamera ve görünüm alanı dönüşümü; yalnızca `set-camera-reporting` açıldığında gönderilir ([Kamera raporlama](#camera-reporting) bölümüne bakın)                                   |
| Görüntüleyici → ana | `error`         | İsteğe bağlı olmayan protokol / erişim sorunu                                                                                                                                     |

### Yaşam döngüsü aşamaları {#lifecycle-stages}

`lifecycle.state` ayrımlı bir birleşimdir (`AcExHtmlHostLifecycleState`):

| `stage`               | Anlam                                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`             | Görüntüleyici betiği çalışıyor; erişim hâlâ bekliyor olabilir                                                                                      |
| `access-gate`         | Parola / kilit / süre dolumu / paket kaynağı kapısı açık (`gate`: `password` \| `locked` \| `expired` \| `package-source`)                         |
| `command-ready`       | Komut köprüsü istek kabul eder (geometri / OSNAP hâlâ yükleniyor olabilir)                                                                         |
| `initial-scene-ready` | İlk düzen geometrisi yüklendi ve bir kez boyandı (boş çizimler dahil). Diğer düzenleri, OSNAP dizinlerini veya zaman uyumsuz dokuları **beklemez** |
| `failed`              | Son yükleme hatası (`failure`: `startup` \| `geometry` \| `osnap`)                                                                                 |

iframe’i ana bilgisayar yükleme kaplamasının altında çizilebilir ve boyutlanmış tutun. Sahne hazırlığı ancak görüntüleyici çizebildikten sonra bildirilir. `initial-scene-ready` ardından geç bir `access-gate` (süre dolumu) veya `failed` (ilk boyamadan sonraki OSNAP) gelebilir. Kaplama için `readiness` yoklaması yerine `lifecycle` kullanın; hangi araçların güvenli olduğunu `readiness` ve komut hatalarından anlayın.

Her mesaj taşır:

```ts
{
  channel: 'mlightcad-html-viewer', // ACEX_HTML_HOST_BRIDGE_CHANNEL
  version: 1                       // ACEX_HTML_HOST_BRIDGE_VERSION
}
```

Desteklenmeyen sürümler `invalid-message` ile reddedilir.

### Başarılı `outcome` değerleri

| Değer           | Anlam                                                                |
| --------------- | -------------------------------------------------------------------- |
| `done`          | Komut görüntüleyici içinde tamamlandı                                |
| `awaiting-user` | iframe’de dosya / renk / metin iletişim kutusu açıldı; orada bitirin |

İletişim kutusu açıkken ek dosya eylemleri genelde `busy` ile başarısız olur.

### Hata kodları

| Kod                | Tipik neden                                              |
| ------------------ | -------------------------------------------------------- |
| `invalid-message`  | Yanlış sürüm, eksik `requestId`, …                       |
| `invalid-command`  | Bilinmeyen komut biçimi veya hatalı argüman              |
| `unsupported`      | Bu dışa aktarmada özellik yok (ör. yalnızca görüntüleme) |
| `not-ready`        | Geometri / OSNAP / seçim henüz hazır değil               |
| `busy`             | Başka bir modal eylem zaten açık                         |
| `access-blocked`   | Parola / süre dolumu kapısı hâlâ kapalı                  |
| `operation-failed` | Beklenmeyen çalışma zamanı hatası                        |

Komutlar görüntüleyici tarafında sıralanır: düzen değişimi bitmeden sonraki komut çalışmaz.

`AcExHtmlHostState.features`, bu görüntüleyicinin desteklediği kamera komutlarını listeler: `set-camera`, `pan`, `fit-bounds`, `zoom-at`, `camera-reporting` ve `orbit-camera`. `state.orbit.available`, geçerli dışa aktarma ve etkin yerleşimde 3B yörüngenin kullanılabilirliğini gösterir. `state.camera.centerX` / `centerY` etkin yerleşim çizim birimlerini kullanır; `zoom` görünüm ölçeğidir, birim başına piksel değildir. `set-camera` komutunun 2B biçimi ile `pan` ve `fit-bounds` yalnızca 2B'de çalışır; yörüngede `set-camera`, `position`, `target` ve `zoom` kullanır. Mutlak `set-camera` istekleri bir animasyon karesi içinde en son değerde birleştirilir (birleştirilen her `requestId` yine o son kamera için başarı alır); göreli `pan` birleştirilmez.

---

## 4. Komut kataloğu

| Komut                                                     | Notlar                                                                                                                                                                                                            |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'get-state' }`                                   | Geçerli `AcExHtmlHostState` değerini döndürür; `camera` etkin yerleşim çizim birimlerini, `zoom` görünüm ölçeğini belirtir. `features` desteklenen kamera komutlarını listeler; `orbit.available` geçerli dışa aktarma ve yerleşimde 3B yörüngenin kullanılabilirliğini gösterir |
| `{ type: 'set-navigation', mode }`                        | `'select' \| 'pan' \| 'zoom-window'`                                                                                                                                                                              |
| `{ type: 'set-orbit', enabled }`                          | Model alanı 3B yörüngeyi açar / kapatır (3B dışa aktarma / düzen kullanılamıyorsa `unsupported`)                                                                                                                  |
| `{ type: 'set-touch-navigation-3d', oneFinger, twoFinger }` | Yalnızca çalışma zamanı 3B serbest yörünge dokunma eşlemesi: `oneFinger` `'rotate' \| 'pan'`, `twoFinger` `'dolly-pan' \| 'dolly-rotate'`. Varsayılanlar 3B görüntüleyiciyle aynıdır (`rotate` + `dolly-pan`). AutoCAD Mobile benzeri düzenleme (seçim / hassas nokta sırasında tek parmak kaydırma) için `oneFinger: 'pan'`; dokunmayla hâlâ yörünge gerekiyorsa `twoFinger: 'dolly-rotate'`. 2B dokunma değişmez. 3B gezinme dışa aktarılmadıysa `unsupported` |
| `{ type: 'set-chrome', target, visible }`                 | `'main-toolbar' \| 'shortcut-toolbar' \| 'viewcube'` — bağımsız arayüz görünürlüğü                                                                                                                                |
| `{ type: 'set-camera', centerX, centerY, zoom }`          | Etkin 2B görünümü yerleşim birimleriyle ayarlar; `zoom` kamera denetim aralığına kısıtlanır (yörüngede `unsupported`). Yörünge etkin olduğunda `{ type: 'set-camera', position: { x, y, z }, target: { x, y, z }, zoom }` biçimini kullanın |
| `{ type: 'pan', dx, dy }`                                 | CSS pikseliyle kaydırır; pozitif `dx` / `dy` çizim içeriğini sağa / aşağı taşır. Her değer ±1.000.000 içinde olmalıdır (yörüngede `unsupported`)                                                                  |
| `{ type: 'fit-bounds', minX, minY, maxX, maxY, margin? }` | Etkin yerleşimde boş olmayan bir dikdörtgene sığdırır; `margin` görünüm alanının doldurulacak oranıdır (varsayılan `0.9`, aralık `0.1–1`; yörüngede `unsupported`)                                                |
| `{ type: 'zoom-at', factor, cssX, cssY }`                 | Tuvalin sol üstüne göre CSS piksel noktasının çevresinde 2B yakınlaştırır ve o noktadaki çizim konumunu sabit tutar (yörüngede `unsupported`)                                                                     |
| `{ type: 'zoom', mode, step? }`                           | `'saved' \| 'extents' \| 'smart'`, veya isteğe bağlı `step` çarpanıyla `'in' \| 'out'` (`> 1`, varsayılan `1.2`)                                                                                                  |
| `{ type: 'cancel' }`                                      | Etkin aracı iptal eder                                                                                                                                                                                            |
| `{ type: 'layer-panel', open }`                           | Katman çekmecesini açar / kapatır                                                                                                                                                                                 |
| `{ type: 'set-layer', name, visible }`                    | Tek katmanı değiştirir                                                                                                                                                                                            |
| `{ type: 'set-all-layers', visible }`                     | Tüm katmanları gösterir / gizler                                                                                                                                                                                  |
| `{ type: 'zoom-layer', name }`                            | Katman sınırlarına yakınlaştırır                                                                                                                                                                                  |
| `{ type: 'set-layout', id }`                              | Blok tablosu kayıt id’si ile düzen değiştirir                                                                                                                                                                     |
| `{ type: 'measure-mode', mode }`                          | `'distance' \| 'continuous' \| 'angle' \| 'arc' \| 'radius' \| 'area' \| 'coordinate'`                                                                                                                            |
| `{ type: 'measure-panel', open }`                         | Ölçüm çekmecesi                                                                                                                                                                                                   |
| `{ type: 'measure-visible', visible }`                    | Ölçüm grafiklerini gösterir / gizler                                                                                                                                                                              |
| `{ type: 'measure-clear' }`                               | Ölçümleri temizler                                                                                                                                                                                                |
| `{ type: 'measure-import' }` / `'measure-export'`         | iframe’de dosya iletişim kutusu → `awaiting-user`                                                                                                                                                                 |
| `{ type: 'markup-mode', mode }`                           | `'cloud' \| 'rect' \| 'circle' \| 'callout' \| 'arrow' \| 'text' \| 'stamp'`                                                                                                                                      |
| `{ type: 'markup-panel', open }`                          | İşaretleme / inceleme çekmecesi                                                                                                                                                                                   |
| `{ type: 'markup-visible', visible }`                     | İşaretlemeleri gösterir / gizler                                                                                                                                                                                  |
| `{ type: 'markup-clear' }`                                | İşaretlemeleri temizler                                                                                                                                                                                           |
| `{ type: 'markup-import' }` / `'markup-export'`           | iframe’de dosya iletişim kutusu → `awaiting-user`                                                                                                                                                                 |
| `{ type: 'undo' }` / `'redo'` / `'erase'`                 | Geçmiş / seçimi sil                                                                                                                                                                                               |
| `{ type: 'selection-color' }` / `'selection-text-height'` | iframe içi düzenleyicileri açar → `awaiting-user`                                                                                                                                                                 |
| `{ type: 'set-theme', theme }`                            | `'dark' \| 'light'`                                                                                                                                                                                               |
| `{ type: 'toggle-background' }`                           | Tuval mürekkebi / arka planı değiştirir. RGB geçersiz kılma varken rengi yerinde tersine çevirir (geri alınabilir)                                                                                                |
| `{ type: 'set-background', color }`                       | RGB geçersiz kılma `#RRGGBB`, veya doğal düzen arka planına dönmek için `null`                                                                                                                                    |
| `{ type: 'set-locale', locale }`                          | Çevrimdışı görüntüleyici yerel ayarı (`en`, `zh`, …)                                                                                                                                                              |
| `{ type: 'set-simulated-mouse', enabled }`                | Dokunma için simüle fare modu                                                                                                                                                                                     |
| `{ type: 'set-ortho', enabled }`                          | Ortho modu                                                                                                                                                                                                        |
| `{ type: 'polar-panel', open }`                           | Kutupsal açı paneli                                                                                                                                                                                               |
| `{ type: 'set-polar', angle }`                            | Kutupsal artış listesinden `number`, veya temizlemek için `null`                                                                                                                                                  |
| `{ type: 'mouse-settings' }` | iframe içindeki fare düğmesi iletişim kutusunu açar → `awaiting-user`. Zaten açıkken yeniden açmak `busy` döner |
| `{ type: 'set-mouse-bindings', bindings, persist? }` | Kısmi 2B/3B düğme atamalarını geçerli ayarlarla birleştirir; belirtilmeyen eylemler değişmeden kalır. Ortaya çıkan tam eşleme sonraki oturumlara yalnızca `persist: true` iken kaydedilir (varsayılan `false`). `zoom: null` veya `zoom` atlamak, sürükleyerek yakınlaştırma düğmesi olmadığı anlamına gelir. Bu görüntüleyicide sürükleyerek yakınlaştırma hareketi yoktur; yakınlaştırmaya bir düğme vermek `invalid-command` döner. Fare ayarları iletişim kutusu açıkken `busy` |
| `{ type: 'set-cursor-reporting', enabled }`               | `cursor` mesajlarına abone ol / aboneliği bırak (varsayılan olarak kapalı)                                                                                                                                        |
| `{ type: 'set-camera-reporting', enabled }`               | `camera` mesajlarını aç / kapat (varsayılan olarak kapalı)                                                                                                                                                        |

Ölçüm ve işaretleme komutları `viewerMode: 'measure'` (varsayılan) gerektirir. Yalnızca görüntüleme dışa aktarmaları bunları `unsupported` ile reddeder.

---

## 5. Durum anlık görüntüsü

`AcExHtmlHostState`, ana UI bağlaması için uygun JSON serileştirilebilir özet:

```ts
{
  features: readonly string[] // e.g. 'set-camera' | 'pan' | 'fit-bounds' | 'zoom-at' | 'camera-reporting' | 'orbit-camera'
  viewerMode: 'view' | 'measure'
  readiness: { geometry: boolean; osnap: boolean }
  exportLayouts: boolean
  activeLayoutId: string
  layouts: { id: string; name: string; isModelSpace: boolean }[]
  layers: { name: string; visible: boolean }[]
  layerPanelOpen: boolean
  navigation: 'select' | 'pan' | 'zoom-window'
  orbit: { available: boolean; active: boolean }
  chrome: {
    mainToolbar: boolean
    shortcutToolbar: boolean
    viewCube: { requested: boolean; effective: boolean }
  }
  camera: { centerX: number; centerY: number; zoom: number }
  measurement: { mode; visible; panelOpen } | null
  markup: { mode; visible; panelOpen } | null
  history: { canUndo: boolean; canRedo: boolean; canErase: boolean }
  settings: {
    theme: 'dark' | 'light'
    locale: string
    simulatedMouse: boolean
    backgroundSwapped: boolean
    /** Görüntülenen gerçek RGB; biçim `#RRGGBB`. */
    backgroundColor: string
    /** Açık RGB geçersiz kılma; düzen arka planını izlerken null. */
    backgroundOverride: string | null
    ortho: boolean
    polar: boolean
    polarAngle: number | null
    polarPanelOpen: boolean
    mouseBindings: {
      '2d': { select, pan, confirm }
      '3d': { select, pan, confirm, orbit }
    }
    /** Yalnızca çalışma zamanı; yörünge dışa aktarma / düzen yoksa yok sayılır. */
    touchNavigation3d: {
      oneFinger: 'rotate' | 'pan'
      twoFinger: 'dolly-pan' | 'dolly-rotate'
    }
  }
}
```

Ana bilgisayar yükleme kaplamasını kapatmadan önce `lifecycle` `initial-scene-ready` beklemeyi tercih edin. Etkileşimli araçlar göndermeden önce `readiness.geometry` (ölçümde `readiness.osnap` de) `true` olana kadar bekleyin. Düzen değişimleri parça yüklenirken geçici olarak hazırlığı temizleyebilir.

### İmleç koordinatları {#cursor-coordinates}

`AcExHtmlHostState.camera` işaretçiyi değil görünümü tanımlar. Kendi kabuğunuzda X / Y / Z göstergesi sunmak için imleç güncellemelerine abone olun:

```ts
sendCommand({ type: 'set-cursor-reporting', enabled: true })

window.addEventListener('message', event => {
  if (event.source !== iframe.contentWindow || event.origin !== viewerOrigin)
    return
  if (event.data?.channel === CHANNEL && event.data.type === 'cursor') {
    const cursor: AcExHtmlHostCursor = event.data.cursor // { x, y, z } | null
  }
})
```

| Konu             | Davranış                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Varsayılan       | Kapalı. Kapalıyken görüntüleyici işaretçi hareketini izlemez ve hiçbir şey göndermez                                                                                                                                                                                                                                                                                                                                                       |
| Mesaj            | `{ channel, version, type: 'cursor', cursor }`; `cursor: { x: number; y: number; z: number \| null } \| null`                                                                                                                                                                                                                                                                                                                              |
| `x`, `y`         | **Etkin yerleşimin** çizim birimleri: model uzayında WCS model koordinatları, kâğıt yerleşiminde kâğıt uzayı koordinatları. Kâğıt görünüm penceresinden görünen model çizimi model koordinatlarına **geri dönüştürülmez**. Göstergeyi etiketlemek için durumdaki `activeLayoutId` / `layouts[].isModelSpace` değerlerini kullanın. Dışa aktarılan görüntüleyicide canlı UCS yoktur, bu nedenle bunlar hiçbir zaman UCS koordinatı değildir |
| 2D'de `z`        | Her zaman `0`: 2D görünüm yapı düzlemine çizilir ve yükseltilmiş geometri örneklenmez                                                                                                                                                                                                                                                                                                                                                      |
| 3D yörüngede `z` | `null`. Görüntüleyici derinlik seçmek için sahnede ışın izleme yapmaz, bu yüzden imlecin altındaki derinlik bilinmez. Bu durumda `x` / `y`, imleç ışınının WCS `z = 0` düzlemini kestiği noktadır; bakış yönü bu düzleme paralelse `cursor` tamamen `null` olur                                                                                                                                                                            |
| `null`           | İşaretçi tuvalin dışında veya iptal edildi, raporlama az önce kapatıldı ya da konum yok                                                                                                                                                                                                                                                                                                                                                    |
| Hız              | Animasyon karesi başına en fazla bir mesaj; değişmeyen değerler tekrarlanmaz. Görünüm değiştikten sonra (tekerlek yakınlaştırma, yerleşim değiştirme, yörünge) hareketsiz işaretçi yeniden raporlanır                                                                                                                                                                                                                                      |
| İşaretçiler      | Yalnızca fare ve kalem. Dokunmatik işaretçilerin üzerine gelme konumu olmadığı için yok sayılır                                                                                                                                                                                                                                                                                                                                            |
| Yaşam döngüsü    | Yeni akış örtük bir `null` ile başlar; işaretçi tuvalden çıktığında ve raporlama kapatıldığında birer kez `null` gönderilir. Son imleç `hello` sırasında **yeniden gönderilmez** ve raporlama `AcExHtmlHostState` içinde yer almaz; yeniden yüklenen görüntüleyici kapalı başlar. Mesajlar yalnızca yapılandırılmış üst köken'e ve yalnızca erişim kapısı açıkken gönderilir                                                               |

### Kamera raporlama {#camera-reporting}

`AcExHtmlHostState.camera` görünüm merkezini ve ölçeğini açıklar; ekran dönüşümünü
vermez. Ana bilgisayar katmanını çizime hizalamak için kamera raporlamayı açın:

```ts
sendCommand({ type: 'set-camera-reporting', enabled: true })
```

`camera` mesajı mod (`2d` veya `orbit`), etkin yerleşim kimliği, kamera merkezi ve
ölçeği, tuvalin CSS pikseli `width` / `height` değerleri ve `devicePixelRatio`,
artan `frame` numarası ve iframe'in yerel `performance.now()` saatinden `sentAt`
taşır. 2B `pixelsPerUnit`, çizim birimi başına CSS pikselidir.
`worldToCss: [a,b,c,d,e,f]`, etkin yerleşim koordinatlarını tuvalin sol üstüne
göre CSS piksellerine dönüştürür ve Y eksenini çevirir:
`xCss = a*x + c*y + e`, `yCss = b*x + d*y + f`. 3B yörüngede `pixelsPerUnit` ve
`worldToCss` `null`, `worldToClip` ise 16 elemanlı sütun öncelikli görünüm-projeksiyon
matrisidir. Matrisi `[x,y,z,1]` vektörüyle çarpıp `w` değerine bölerek normalize cihaz
koordinatlarını elde edin. 2B'de `worldToClip` `null` olur.

Raporlama varsayılan olarak kapalıdır ve kapalıyken kamera dönüşümü hesaplanmaz.
Açıldığında bir rapor hemen gönderilir; sonra kamera, yerleşim veya görünüm alanı
değişikliği çizildikten sonra animasyon karesi başına en fazla bir rapor gönderilir.
Aynı değerler tekrarlanmaz; boyut ve piksel yoğunluğu değişiklikleri de raporlanır.
Mevcut `state-changed` akışı değişmez.

Geçersiz yükler (örneğin boolean olmayan `enabled`) diğer komutlar gibi `invalid-command` ile reddedilir.

---

## 6. Güvenlik kontrol listesi

- **Üretim** üst kökeniyle dışa aktarın — `*` değil ve sonra döndürmeyi unutacağınız staging kökeni değil
- Ana ve görüntüleyici kökenleri farklı olabilir; köprü dışa aktarmada **üst** kökeni HTML’e sabitler. Gömülü `#mlcad-host-bridge` değeri bir **istemci tarafı güven çapasıdır**: statik HTML’i yeniden yazabilen herkes (CDN ihlali, hatalı dağıtım, MITM) `parentOrigin` hedefini değiştirebilir. Diğer yayımlanmış çizim paketleri gibi çıktıyı koruyun (özel depolama, imzalı URL’ler, bütünlük denetimleri)
- Üst köken değişince yeniden dışa aktarın (veya paketleri yeniden oluşturun)
- Güvenilmeyen üçüncü taraf mesajlarını iframe’e iletmeyin
- Parola korumalı / süresi dolmuş görüntüleyiciler kapı açılana kadar `access-blocked` bildirir; ana otomasyonu için bunu kesin durak olarak değerlendirin
- Çizim ve dosya seçimi iframe’den asla çıkmaz — dosya seçicileri görüntüleyici kökeni ve kullanıcı hareketi altında kalır
- Komutlar sıraya alınır: yavaş bir `set-layout`, `get-state` dahil sonraki komutları engeller. Düzen yüklenirken yoklama yerine her `result` için beklemeyi tercih edin

Yetkisiz üstler **hiç** köprü trafiği almaz. Kabuğunuzun dışında açıldığında çizim kullanılabilir kalsın diye çevrimdışı araç çubuğu görünür kalır.

---

## 7. Uçtan uca örnek

```ts
// 1) Bir kez dışa aktar (CI / sunucu)
await exportFileToHtml('plan.dwg', 'out/viewer.html', {
  exportFormat: 'single',
  viewerMode: 'measure',
  hostBridge: { parentOrigin: 'https://app.example.com' }
})

// 2) https://app.example.com üst sayfası
const iframe = document.querySelector('iframe')!
const origin = new URL(iframe.src).origin

iframe.addEventListener('load', () => {
  iframe.contentWindow!.postMessage(
    {
      channel: 'mlightcad-html-viewer',
      version: 1,
      type: 'hello'
    },
    origin
  )
})

document.getElementById('btn-extents')!.onclick = () => {
  iframe.contentWindow!.postMessage(
    {
      channel: 'mlightcad-html-viewer',
      version: 1,
      type: 'command',
      requestId: crypto.randomUUID(),
      command: { type: 'zoom', mode: 'extents' }
    },
    origin
  )
}
```

Protokolün tarayıcı kapsamı `packages/cad-editor-demo/e2e/tests/html-host-bridge.spec.ts` içindedir.

---

## İlgili sayfalar

- [Bulut DWG Web Görüntüleyici Oluşturma](./cloud-dwg-web-viewer) — çok dosyalı ACEX paketleme ve statik barındırma
- [Yerleşik eklentiler](./built-in-plugins) — `cad-html-plugin` özeti
- [Eklenti sistemi](./plugin-system) — dışa aktarma eklentilerinin kaydı
- Paket türleri: `@mlightcad/cad-html-core` içinde [`AcExHtmlHostBridge.ts`](https://github.com/mlightcad/mlightcad/blob/main/packages/cad-html-core/src/AcExHtmlHostBridge.ts)
