---
title: 'HTML ビューア ホスト ブリッジ'
---

# ホスト ブリッジでオフライン HTML ビューアを埋め込む

エクスポートされたオフライン HTML ビューア（`chtml` / `@mlightcad/cad-html-plugin`）は自己完結型のページです。独自の Web アプリに埋め込む場合、図面操作やファイル ダイアログは iframe 内に残しつつ、**親ページ**からナビゲーション、画層、計測、マークアップ、設定を操作したいことがよくあります。

そのための**HTML ビューア ホスト ブリッジ**は、オプトインでオリジン検証付きの `postMessage` チャネルです。スタンドアロン エクスポートは従来どおりです。このオプションを省略すればブリッジは起動しません。

このガイドはホスト アプリの開発者向けです。複数ファイルの ACEX パッケージのパッケージ化と静的ホスティングについては [クラウド DWG Web ビューアの構築](./cloud-dwg-web-viewer) を参照してください。プロトコル型は `@mlightcad/cad-html-core`（`AcExHtmlHostBridge.ts`）にあります。

## オンライン デモ

ホスト側クローム付きの親ページで、ブリッジ有効の食堂サンプル HTML を操作できます。

👉 [**HTML ビューア ホスト ブリッジ デモ**](https://mlightcad.com/mlightcad/host-bridge-demo/)

デモではカメラ制御、クローム切替、測定/マークアップ、設定、オプトインのカメラ/カーソル報告とライブイベントログを扱います（ズームと画層だけではありません）。

ギャラリーは CI で `hostBridge.parentOrigin=https://mlightcad.com` により `canteen-bridge.html` を生成します（GitHub Pages は github.io からリダイレクトするため、ブラウザーの origin はこちらになります）。ローカルでは `packages/cad-demo-gallery` で `HOST_BRIDGE_PARENT_ORIGIN=http://localhost:3000 pnpm export:demo-html` を実行してください。

---

## 利用する場面

ホスト ブリッジは次のような場合に使います。

- 製品のシェルが UI クローム（リボン、サイド パネル、モバイル バー）を所有し、ビューアは iframe 内のキャンバスとドロワーのみである
- テーマ、ロケール、画層、レイアウト選択を周辺アプリと同期する必要がある
- オフライン ビューアを再実装せず、ホスト UI から計測 / マークアップ モードを起動したい

ユーザーがダブルクリックやメールでファイルを開く場合、またはプログラムからの制御が不要な場合は、通常のスタンドアロン HTML（またはブリッジなしの iframe）を選んでください。

---

## アーキテクチャ

```mermaid
sequenceDiagram
  participant Host as 親ページ
  participant IFrame as オフライン HTML ビューア
  Note over Host,IFrame: hostBridge.parentOrigin = ホストのオリジンでエクスポート
  IFrame-->>Host: lifecycle (started / access-gate / …)
  IFrame-->>Host: ready (state) コマンド ブリッジが開いたとき
  Host->>IFrame: hello
  IFrame-->>Host: lifecycle（現在）+ ready (state)
  Host->>IFrame: command + requestId
  IFrame-->>Host: result (ok / error) + state
  Note over IFrame: ユーザーが iframe 内でパン / UI 切り替え
  IFrame-->>Host: state-changed
```

重要な性質:

- **オプトイン。** `hostBridge: { parentOrigin }` を渡したエクスポートのみが `#mlcad-host-bridge` JSON 設定を埋め込みます。それ以外ではリスナーは登録されません。
- **完全一致のオリジン。** `parentOrigin` は `http:` / `https:` のオリジン（スキーム + ホスト + 非デフォルト ポート）と完全一致する必要があります。パス、ワイルドカード、認証情報、不透明な `null` オリジンはエクスポート時および実行時に拒否されます。
- **直接の親のみ。** ビューアは、そのオリジンの `window.parent` からのメッセージのみを受け付けます。兄弟フレームはブリッジを操作できません。
- **許可リストのコマンド。** 不明または不正なコマンドは `invalid-command` を返します。図面 / ファイル ピッカーは iframe 内に留まります。インポート / エクスポート コマンドは `awaiting-user` を返し、ユーザーがビューア内で確認します。

---

## 1. エクスポート時にブリッジを有効にする

エクスポート時に親ページのオリジンを渡します。単一ファイル HTML と複数ファイル パッケージのどちらでも同じオプションが使えます。

### ブラウザ プラグイン（`chtml` / `AcApHtmlConvertor`）

```ts
import type { AcApHtmlExportOptions } from '@mlightcad/cad-html-plugin'

const options: AcApHtmlExportOptions = {
  exportFormat: 'single', // または 'multi'
  viewerMode: 'measure',
  hostBridge: {
    // iframe をホストするページの完全一致オリジン
    parentOrigin: 'https://app.example.com'
  }
}
```

### ヘッドレス エクスポーター（`@mlightcad/cad-html-exporter`）

```ts
await exportFileToHtml(inputPath, outputPath, {
  hostBridge: { parentOrigin: 'https://app.example.com' }
})
```

ホストをローカルで配信する場合は非デフォルト ポートを含めます（例: `http://127.0.0.1:5173`）。`https://app.example.com/`（末尾スラッシュのみ）は `https://app.example.com` に正規化されます。パスにそれ以外が含まれる場合はエラーです。

パッケージャは安全な JSON スクリプトを HTML に書き込みます:

```html
<script id="mlcad-host-bridge" type="application/json">
  { "parentOrigin": "https://app.example.com" }
</script>
```

---

## 2. ビューアを埋め込みチャネルを開く

可能であればエクスポートした `viewer.html`（または単一の `.html` ファイル）を別オリジンでホストしてください。cookie / CSP の境界が明確になります。信頼できる親から埋め込みます:

```html
<iframe
  id="viewer"
  src="https://cdn.example.com/drawings/demo/viewer.html?toolbar=host"
  style="width:100%;height:100%;border:0"
></iframe>
```

`?toolbar=host` は任意です。親ページが `hello` を正常に送信した後（または最初に受理されたコマンドの後）、ビューアは組み込みのオフライン ツールバーとショートカット UI を除去し、シェルがそれらのコントロールを所有できるようにします。起動時の `ready` だけを待つのは不十分です — iframe の読み込みが完了したら `hello` を送ってください。ドロワー（画層、計測、マークアップ）は、ホストがパネル コマンドを送ったときに引き続き iframe 内で開きます。クエリを省略する（または `?toolbar=native` を使う）と、ブリッジを使いながらオフライン ツールバーを残せます。

最小限のホスト側の接続コード:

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
        // stage / gate / failure から読み込みオーバーレイを駆動する。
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

// iframe の描画後の任意のハンドシェイク。ビューアはスクリプト開始直後にも
// `lifecycle` を送り、アクセス ゲートが開いてコマンド ブリッジが開くと
// `ready` を送ります。`hello` は両方を再送します。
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
  // シリアライズ可能な state スナップショットからリボン / ステータス バーを駆動する。
}
```

`postMessage` では常に `viewerOrigin` を指定してください（`'*'` は使わない）。返信では常に `event.source` と `event.origin` を検証してください。

---

## 3. メッセージ プロトコル

| 方向              | `type`          | 意味                                                                                                                                |
| ----------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| ホスト → ビューア | `hello`         | 現在の `lifecycle` スナップショットと新しい `ready` を要求（親の接続をマーク）                                                      |
| ホスト → ビューア | `command`       | 許可リストの操作を 1 つ実行。`requestId` が必要（1〜128 文字）                                                                      |
| ビューア → ホスト | `lifecycle`     | 起動 / アクセス / 失敗の進行（`AcExHtmlHostLifecycleState`）。`hello` でも再送                                                      |
| ビューア → ホスト | `ready`         | コマンド ブリッジが起動（または hello に応答）。`state` を含む                                                                      |
| ビューア → ホスト | `result`        | コマンド完了: `ok: true` で `outcome` + `state`、または `ok: false` で `error`                                                      |
| ビューア → ホスト | `state-changed` | 接続後にユーザーまたは UI が変更。`state` を含む                                                                                    |
| ビューア → ホスト | `cursor`        | 作図単位のカーソル位置、または `null`。`set-cursor-reporting` で有効にした場合のみ送信（[カーソル座標](#cursor-coordinates)を参照） |
| ビューア → ホスト | `camera`        | カメラとビューポート変換。`set-camera-reporting` を有効にした場合のみ送信（[カメラ報告](#camera-reporting)を参照）                  |
| ビューア → ホスト | `error`         | リクエストに紐づかないプロトコル / アクセスの問題                                                                                   |

### ライフサイクル段階 {#lifecycle-stages}

`lifecycle.state` は判別共用体（`AcExHtmlHostLifecycleState`）です。

| `stage`               | 意味                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`             | ビューア スクリプト実行中。アクセスはまだ保留のことがある                                                                                         |
| `access-gate`         | パスワード / ロック / 期限切れ / パッケージ ソースのゲート表示中（`gate` は `password` \| `locked` \| `expired` \| `package-source`）             |
| `command-ready`       | コマンド ブリッジが要求を受け付ける（ジオメトリ / OSNAP はまだ読み込み中のことがある）                                                            |
| `initial-scene-ready` | 初期レイアウトのジオメトリを読み込み、描画が 1 回実行された（空の図面を含む）。他のレイアウト、OSNAP インデックス、非同期テクスチャは**待たない** |
| `failed`              | 終端の読み込み失敗（`failure`: `startup` \| `geometry` \| `osnap`）                                                                               |

ホストの読み込みオーバーレイの下で、iframe は描画でき、サイズも付いた状態にしてください。シーンの準備完了は、ビューアが描画できるようになってから初めて報告されます。`initial-scene-ready` のあと、遅れて `access-gate`（期限切れ）や `failed`（初回描画後の OSNAP）が続くことがあります。オーバーレイでは `readiness` のポーリングより `lifecycle` を優先し、どのツールが安全かは `readiness` とコマンド エラーで判断してください。

すべてのメッセージに含まれるもの:

```ts
{
  channel: 'mlightcad-html-viewer', // ACEX_HTML_HOST_BRIDGE_CHANNEL
  version: 1                       // ACEX_HTML_HOST_BRIDGE_VERSION
}
```

サポートされていないバージョンは `invalid-message` で拒否されます。

### 成功時の `outcome` 値

| 値              | 意味                                                                  |
| --------------- | --------------------------------------------------------------------- |
| `done`          | コマンドがビューア内で完了した                                        |
| `awaiting-user` | ファイル / 色 / テキスト ダイアログが iframe で開いた。そこで完了する |

ダイアログが開いている間、さらにファイル操作を行うと通常 `busy` で失敗します。

### エラー コード

| コード             | 典型的な原因                                     |
| ------------------ | ------------------------------------------------ |
| `invalid-message`  | バージョン不一致、`requestId` 欠落、など         |
| `invalid-command`  | 不明なコマンド形状または不正な引数               |
| `unsupported`      | このエクスポートで利用不可（例: 表示専用モード） |
| `not-ready`        | ジオメトリ / OSNAP / 選択がまだ準備できていない  |
| `busy`             | 別のモーダル操作が既に開いている                 |
| `access-blocked`   | パスワード / 有効期限ゲートがまだ閉じている      |
| `operation-failed` | 予期しない実行時エラー                           |

コマンドはビューア側で直列化されます。レイアウト切り替えが終わってから次のコマンドが実行されます。

`AcExHtmlHostState.features` は、このビューアーが対応するカメラ コマンド（`set-camera`、`pan`、`fit-bounds`、`zoom-at`、`camera-reporting`、`orbit-camera`）を列挙します。`state.orbit.available` は、現在の書き出しとアクティブ レイアウトで 3D オービットを利用できるかを示します。`state.camera.centerX` / `centerY` はアクティブ レイアウトの作図単位、`zoom` は表示倍率です。2D の `set-camera`、`pan`、`fit-bounds` は 2D で動作し、オービット中の `set-camera` は `position`、`target`、`zoom` を受け取ります。絶対指定の `set-camera` はアニメーション フレーム内で最新値にまとめられます（まとめられた各 `requestId` も最終カメラに対する成功を受け取ります）。相対の `pan` はまとめられません。

---

## 4. コマンド一覧

| コマンド                                                  | 備考                                                                                                                                                                                         |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'get-state' }`                                   | 現在の `AcExHtmlHostState` を返す。`camera` はアクティブ レイアウトの作図単位、`zoom` は表示倍率です。`features` は `set-camera`、`pan`、`fit-bounds`、`orbit-camera` を示し、`orbit.available` は現在の書き出し / レイアウトで 3D オービットを使えるかを示します |
| `{ type: 'set-navigation', mode }`                        | `'select' \| 'pan' \| 'zoom-window'`                                                                                                                                                         |
| `{ type: 'set-orbit', enabled }`                          | モデル空間の 3D オービットを有効 / 無効（3D 書き出し / レイアウト不可時は `unsupported`）                                                                                                    |
| `{ type: 'set-touch-navigation-3d', oneFinger, twoFinger }` | 実行時のみの 3D フリーオービット タッチ割り当て。`oneFinger` は `'rotate' \| 'pan'`、`twoFinger` は `'dolly-pan' \| 'dolly-rotate'`。既定は 3D ビューアと同じ（`rotate` + `dolly-pan`）。AutoCAD Mobile に近い編集（選択 / 精密ピック中も 1 本指パン）には `oneFinger: 'pan'`。タッチでもオービットが必要なら `twoFinger: 'dolly-rotate'`。2D タッチは不変。3D 操作が書き出されていない場合は `unsupported` |
| `{ type: 'set-chrome', target, visible }`                 | `'main-toolbar' \| 'shortcut-toolbar' \| 'viewcube'` — 各 UI の表示を独立制御                                                                                                                |
| `{ type: 'set-camera', centerX, centerY, zoom }`          | アクティブな 2D ビューをレイアウト単位で設定。`zoom` はカメラ操作範囲に収められます（オービット中は `unsupported`）。オービット中は `{ type: 'set-camera', position: { x, y, z }, target: { x, y, z }, zoom }` を使用します |
| `{ type: 'pan', dx, dy }`                                 | CSS ピクセルでパン。正の `dx` / `dy` は図面を右 / 下へ移動します。各値は ±1,000,000 以内（オービット中は `unsupported`）                                                                     |
| `{ type: 'fit-bounds', minX, minY, maxX, maxY, margin? }` | アクティブ レイアウトの空でない矩形にフィット。`margin` はビューポートを埋める割合（既定 `0.9`、範囲 `0.1–1`、オービット中は `unsupported`）                                                 |
| `{ type: 'zoom-at', factor, cssX, cssY }`                 | キャンバス左上基準の CSS ピクセル位置を中心に 2D ズームし、その位置の作図点を固定します（オービット中は `unsupported`）                                                                      |
| `{ type: 'zoom', mode, step? }`                           | `'saved' \| 'extents' \| 'smart'`、または任意の `step` 倍率付き `'in' \| 'out'`（`> 1`、既定 `1.2`）                                                                                         |
| `{ type: 'cancel' }`                                      | アクティブなツールをキャンセル                                                                                                                                                               |
| `{ type: 'layer-panel', open }`                           | 画層ドロワーを開く / 閉じる                                                                                                                                                                  |
| `{ type: 'set-layer', name, visible }`                    | 1 つの画層の表示を切り替え                                                                                                                                                                   |
| `{ type: 'set-all-layers', visible }`                     | すべての画層を表示 / 非表示                                                                                                                                                                  |
| `{ type: 'zoom-layer', name }`                            | 画層の範囲にズーム                                                                                                                                                                           |
| `{ type: 'set-layout', id }`                              | ブロック テーブル レコード id でレイアウトを切り替え                                                                                                                                         |
| `{ type: 'measure-mode', mode }`                          | `'distance' \| 'continuous' \| 'angle' \| 'arc' \| 'radius' \| 'area' \| 'coordinate'`                                                                                                       |
| `{ type: 'measure-panel', open }`                         | 計測ドロワー                                                                                                                                                                                 |
| `{ type: 'measure-visible', visible }`                    | 計測グラフィックの表示 / 非表示                                                                                                                                                              |
| `{ type: 'measure-clear' }`                               | 計測をクリア                                                                                                                                                                                 |
| `{ type: 'measure-import' }` / `'measure-export'`         | iframe 内のファイル ダイアログ → `awaiting-user`                                                                                                                                             |
| `{ type: 'markup-mode', mode }`                           | `'cloud' \| 'rect' \| 'circle' \| 'callout' \| 'arrow' \| 'text' \| 'stamp'`                                                                                                                 |
| `{ type: 'markup-panel', open }`                          | マークアップ / レビュー ドロワー                                                                                                                                                             |
| `{ type: 'markup-visible', visible }`                     | マークアップの表示 / 非表示                                                                                                                                                                  |
| `{ type: 'markup-clear' }`                                | マークアップをクリア                                                                                                                                                                         |
| `{ type: 'markup-import' }` / `'markup-export'`           | iframe 内のファイル ダイアログ → `awaiting-user`                                                                                                                                             |
| `{ type: 'undo' }` / `'redo'` / `'erase'`                 | 履歴 / 選択の消去                                                                                                                                                                            |
| `{ type: 'selection-color' }` / `'selection-text-height'` | iframe 内エディタを開く → `awaiting-user`                                                                                                                                                    |
| `{ type: 'set-theme', theme }`                            | `'dark' \| 'light'`                                                                                                                                                                          |
| `{ type: 'toggle-background' }`                           | キャンバスのインク / 背景を入れ替え。RGB 上書きがある場合はその色をその場で反転（可逆）                                                                                                      |
| `{ type: 'set-background', color }`                       | RGB 上書きは `#RRGGBB`、`null` でレイアウト本来の背景に戻す                                                                                                                                  |
| `{ type: 'set-locale', locale }`                          | オフライン ビューアのロケール（`en`、`zh`、など）                                                                                                                                            |
| `{ type: 'set-simulated-mouse', enabled }`                | タッチの模擬マウス モード                                                                                                                                                                    |
| `{ type: 'set-ortho', enabled }`                          | 直交モード                                                                                                                                                                                   |
| `{ type: 'polar-panel', open }`                           | 極座標角度パネル                                                                                                                                                                             |
| `{ type: 'set-polar', angle }`                            | 極座標増分リストの `number`、またはクリアするには `null`                                                                                                                                     |
| `{ type: 'mouse-settings' }` | iframe 内のマウスボタン設定ダイアログを開く → `awaiting-user`。既に開いているときの再オープンは `busy` |
| `{ type: 'set-mouse-bindings', bindings, persist? }` | 2D/3D のボタン割り当てを現在の設定にマージし、省略した操作は変更しません。`persist: true` のときだけ結果の全割り当てを後続セッションへ保存（既定は `false`）。`zoom: null` または `zoom` の省略はドラッグズームなし。このビューアにドラッグズーム操作はないため、ズームへボタンを割り当てると `invalid-command`。マウス設定ダイアログが開いている間は `busy` |
| `{ type: 'set-cursor-reporting', enabled }`               | `cursor` メッセージの購読を開始 / 停止（既定はオフ）                                                                                                                                         |
| `{ type: 'set-camera-reporting', enabled }`               | `camera` メッセージの購読を開始 / 停止（既定はオフ）                                                                                                                                         |

計測とマークアップ コマンドには `viewerMode: 'measure'`（デフォルト）が必要です。表示専用エクスポートでは `unsupported` で拒否されます。

---

## 5. 状態スナップショット

`AcExHtmlHostState` はホスト UI のバインディングに適した JSON シリアライズ可能な要約です:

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
    /** 実際に表示されている RGB。形式は `#RRGGBB`。 */
    backgroundColor: string
    /** 明示的な RGB 上書き。レイアウト背景に従う場合は null。 */
    backgroundOverride: string | null
    ortho: boolean
    polar: boolean
    polarAngle: number | null
    polarPanelOpen: boolean
    mouseBindings: {
      '2d': { select, pan, confirm }
      '3d': { select, pan, confirm, orbit }
    }
    /** 実行時のみ。オービット書き出し / レイアウト不可時は無視。 */
    touchNavigation3d: {
      oneFinger: 'rotate' | 'pan'
      twoFinger: 'dolly-pan' | 'dolly-rotate'
    }
  }
}
```

ホストの読み込みオーバーレイを閉じる前は、`lifecycle` の `initial-scene-ready` を待つことを推奨します。対話ツールを発行する前に、`readiness.geometry`（計測時は `readiness.osnap` も）が `true` になるまで待ってください。レイアウト切り替え中はチャンク読み込みのため一時的に readiness がクリアされることがあります。

### カーソル座標 {#cursor-coordinates}

`AcExHtmlHostState.camera` はビューを表すもので、ポインターではありません。ホスト独自のシェルに X / Y / Z の表示を出すには、カーソル更新を有効にします。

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

| 項目                  | 動作                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 既定                  | オフ。オフの間、ビューアーはポインターの移動を追跡せず、何も送信しません                                                                                                                                                                                                                                                                                                              |
| メッセージ            | `{ channel, version, type: 'cursor', cursor }`。`cursor: { x: number; y: number; z: number \| null } \| null`                                                                                                                                                                                                                                                                         |
| `x`、`y`              | **アクティブなレイアウト**の作図単位です。モデル空間では WCS のモデル座標、ペーパー レイアウトではペーパー空間座標です。ペーパー ビューポート越しに見えるモデル図形は、モデル座標に**変換されません**。状態の `activeLayoutId` / `layouts[].isModelSpace` で表示のラベルを切り替えてください。エクスポートされたビューアーにはライブの UCS がないため、UCS 座標になることはありません |
| 2D での `z`           | 常に `0`。2D ビューは作図平面に描画され、持ち上がったジオメトリはサンプリングしません                                                                                                                                                                                                                                                                                                 |
| 3D オービットでの `z` | `null`。ビューアーは選択深度を得るためのシーンのレイキャストを行わないため、カーソル下の深度は不明です。この場合 `x` / `y` はカーソル レイと WCS の `z = 0` 平面との交点で、視線方向がその平面と平行なときは `cursor` 全体が `null` になります                                                                                                                                        |
| `null`                | ポインターがキャンバス外にある、またはキャンセルされた、報告がオフにされた直後、または位置を取得できない                                                                                                                                                                                                                                                                              |
| 頻度                  | アニメーション フレームごとに最大 1 件。変化のない値は再送しません。ビューが変わった後（ホイール ズーム、レイアウト切り替え、オービット）は、静止したポインターも再報告されます                                                                                                                                                                                                       |
| ポインター            | マウスとペンのみ。タッチ ポインターにはホバー位置がないため無視されます                                                                                                                                                                                                                                                                                                               |
| ライフサイクル        | 新しいストリームは暗黙の `null` から始まります。ポインターがキャンバスを離れたとき、および報告を無効にしたときに `null` を 1 回ずつ送信します。最新のカーソルは `hello` で再送**されず**、報告の有無は `AcExHtmlHostState` に含まれません。再読み込みしたビューアーはオフで始まります。メッセージは設定済みの親オリジンにのみ、アクセス ゲートが開いている間だけ送られます            |

### カメラ報告 {#camera-reporting}

`AcExHtmlHostState.camera` はビューの中心と倍率を示し、画面変換は含みません。
ホストのオーバーレイを表示に追従させるには、カメラ報告を有効にします。

```ts
sendCommand({ type: 'set-camera-reporting', enabled: true })
```

`camera` メッセージには、モード（`2d` または `orbit`）、アクティブな
レイアウト ID、カメラの中心と倍率、キャンバスの CSS ピクセル寸法と
`devicePixelRatio`、増加する `frame` 番号、iframe 内の `performance.now()`
による `sentAt` が含まれます。2D の `pixelsPerUnit` は作図単位あたりの
CSS ピクセル数です。`worldToCss: [a,b,c,d,e,f]` はレイアウト座標を
キャンバス左上基準の CSS ピクセルに変換し、Y 軸反転も含みます:
`xCss = a*x + c*y + e`、`yCss = b*x + d*y + f`。3D オービットでは
`pixelsPerUnit` と `worldToCss` は `null` で、`worldToClip` は 16 要素の列優先
ビュー・プロジェクション行列です。行列を `[x,y,z,1]` に適用し、`w` で割ると
正規化デバイス座標になります。2D では `worldToClip` が `null` です。

既定では無効で、無効中は変換計算を行いません。有効化時に 1 件を即時
送信し、その後はカメラ、レイアウト、ビューポートの変更を描画した後、
アニメーション フレームごとに最大 1 件送信します。同じ値は再送せず、
サイズとピクセル密度の変更も報告します。既存の `state-changed` は変わり
ません。

不正なペイロード（たとえば真偽値でない `enabled`）は、他のコマンドと同様に `invalid-command` で拒否されます。

---

## 6. セキュリティ チェックリスト

- **本番**の親オリジンでエクスポートする — `*` でも、後でローテーションを忘れがちなステージング オリジンでもないこと
- ホストとビューアのオリジンは異なってよい。ブリッジはエクスポート時に**親**オリジンを HTML に固定する。埋め込まれた `#mlcad-host-bridge` の値は**クライアント側の信頼アンカー**です。静的 HTML を書き換えられる者（CDN の侵害、誤ったデプロイ、MITM）は `parentOrigin` を差し替えられます。他の公開図面パッケージと同様に、成果物を保護してください（非公開ストレージ、署名付き URL、整合性チェック）
- 親オリジンが変わったら再エクスポート（またはパッケージの再ビルド）する
- 信頼できない第三者のメッセージを iframe に転送しない
- パスワード保護 / 期限切れビューアはゲートが開くまで `access-blocked` を報告する。ホストの自動化はここで硬く停止する
- 図面とファイル選択は決して iframe を出ない — ファイル ピッカーをビューアのオリジンとユーザー ジェスチャの下に保つ
- コマンドは直列化されます。遅い `set-layout` は `get-state` を含む後続のコマンドをブロックします。レイアウト読み込み中はポーリングではなく、各 `result` を待つことを推奨します

権限のない親にはブリッジ トラフィックは**一切**届きません。シェル外で開いた場合でも図面が使えるよう、オフライン ツールバーは表示されたままです。

---

## 7. エンドツーエンドの例

```ts
// 1) 一度エクスポート（CI / サーバー）
await exportFileToHtml('plan.dwg', 'out/viewer.html', {
  exportFormat: 'single',
  viewerMode: 'measure',
  hostBridge: { parentOrigin: 'https://app.example.com' }
})

// 2) https://app.example.com の親ページ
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

プロトコルのブラウザ カバレッジは `packages/cad-editor-demo/e2e/tests/html-host-bridge.spec.ts` にあります。

---

## 関連ページ

- [クラウド DWG Web ビューアの構築](./cloud-dwg-web-viewer) — 複数ファイル ACEX パッケージと静的ホスティング
- [組み込みプラグイン](./built-in-plugins) — `cad-html-plugin` の概要
- [プラグイン システム](./plugin-system) — エクスポート プラグインの登録方法
- パッケージ型: `@mlightcad/cad-html-core` の [`AcExHtmlHostBridge.ts`](https://github.com/mlightcad/mlightcad/blob/main/packages/cad-html-core/src/AcExHtmlHostBridge.ts)
