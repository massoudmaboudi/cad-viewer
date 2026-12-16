---
title: 'HTML Viewer Host Bridge'
---

# Embedding the Offline HTML Viewer with the Host Bridge

Exported offline HTML viewers (`chtml` / `@mlightcad/cad-html-plugin`) are self-contained pages. When you embed one in your own web app, you often want the **parent page** to drive navigation, layers, measurement, markup, and settings — while keeping drawing and file dialogs inside the iframe.

The **HTML viewer host bridge** is an opt-in, origin-validated `postMessage` channel for that. Standalone exports are unchanged: omit the option and the bridge never starts.

This guide is for host-app developers. For packaging and static hosting of multi-file ACEX packages, see [Build a Cloud DWG Web Viewer](./cloud-dwg-web-viewer). Protocol types live in `@mlightcad/cad-html-core` (`AcExHtmlHostBridge.ts`).

## Online demo

Try a parent page with host-owned chrome against a bridge-enabled canteen HTML export:

👉 [**HTML viewer host bridge demo**](https://mlightcad.com/mlightcad/host-bridge-demo/)

The demo covers camera control, chrome toggles, measure/markup, settings, and opt-in camera/cursor reporting with a live event log — not only zoom and layers.

The gallery builds `canteen-bridge.html` in CI with `hostBridge.parentOrigin` set to `https://mlightcad.com` (GitHub Pages redirects `*.github.io` there, so that is the browser origin). Locally, regenerate with `HOST_BRIDGE_PARENT_ORIGIN=http://localhost:3000 pnpm export:demo-html` from `packages/cad-demo-gallery`.

---

## When to use it

Use the host bridge when:

- Your product shell owns the chrome (ribbon, side panels, mobile bars) and the viewer is only the canvas + drawers inside an iframe
- You need to sync theme, locale, layers, or layout selection with the surrounding app
- You want to trigger measure / markup modes from host UI without reimplementing the offline viewer

Prefer a plain standalone HTML (or an iframe without the bridge) when users open the file by double-click / email, or when you do not need programmatic control.

---

## Architecture

```mermaid
sequenceDiagram
  participant Host as Parent page
  participant IFrame as Offline HTML viewer
  Note over Host,IFrame: Export with hostBridge.parentOrigin = Host origin
  IFrame-->>Host: lifecycle (started / access-gate / …)
  IFrame-->>Host: ready (state) when the command bridge opens
  Host->>IFrame: hello
  IFrame-->>Host: lifecycle (current) + ready (state)
  Host->>IFrame: command + requestId
  IFrame-->>Host: result (ok / error) + state
  Note over IFrame: User pans / toggles UI inside iframe
  IFrame-->>Host: state-changed
```

Important properties:

- **Opt-in.** Only exports that pass `hostBridge: { parentOrigin }` embed a `#mlcad-host-bridge` JSON config. Without it, no listener is registered.
- **Exact origin.** `parentOrigin` must be an exact `http:` / `https:` origin (scheme + host + non-default port). Paths, wildcards, credentials, and opaque `null` origins are rejected at export and at runtime.
- **Immediate parent only.** The viewer accepts messages only from `window.parent` with that origin. Sibling frames cannot drive the bridge.
- **Allow-listed commands.** Unknown or malformed commands return `invalid-command`. Drawing / file pickers stay in the iframe; import/export commands return `awaiting-user` so the user confirms inside the viewer.

---

## 1. Enable the bridge at export time

Pass the parent page’s origin when exporting. The same option works for single-file HTML and multi-file packages.

### Browser plugin (`chtml` / `AcApHtmlConvertor`)

```ts
import type { AcApHtmlExportOptions } from '@mlightcad/cad-html-plugin'

const options: AcApHtmlExportOptions = {
  exportFormat: 'single', // or 'multi'
  viewerMode: 'measure',
  hostBridge: {
    // Exact origin of the page that will host the iframe
    parentOrigin: 'https://app.example.com'
  }
}
```

### Headless exporter (`@mlightcad/cad-html-exporter`)

```ts
await exportFileToHtml(inputPath, outputPath, {
  hostBridge: { parentOrigin: 'https://app.example.com' }
})
```

Include the non-default port when the host is served locally, for example `http://127.0.0.1:5173`. `https://app.example.com/` (trailing slash only) is normalized to `https://app.example.com`; anything else in the path is an error.

The packager writes a safe JSON script into the HTML:

```html
<script id="mlcad-host-bridge" type="application/json">
  { "parentOrigin": "https://app.example.com" }
</script>
```

---

## 2. Embed the viewer and open the channel

Host the exported `viewer.html` (or single `.html` file) on its own origin if you can — that keeps cookie / CSP boundaries clear. Embed it from the trusted parent:

```html
<iframe
  id="viewer"
  src="https://cdn.example.com/drawings/demo/viewer.html?toolbar=host"
  style="width:100%;height:100%;border:0"
></iframe>
```

`?toolbar=host` is optional. After the parent sends a successful `hello` (or the first accepted command), the viewer removes the built-in offline toolbar and shortcut chrome so your shell can own those controls. Listening for the initial `ready` alone is not enough — send `hello` once the iframe has loaded. Drawers (layers, measure, markup) still open inside the iframe when the host sends panel commands. Omit the query (or use `?toolbar=native`) to keep the offline toolbar while still using the bridge.

Minimal host glue:

```ts
import {
  ACEX_HTML_HOST_BRIDGE_CHANNEL,
  ACEX_HTML_HOST_BRIDGE_VERSION,
  type AcExHtmlHostCommand,
  type AcExHtmlHostCameraReport,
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
        // Drive loading overlays from stage / gate / failure.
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

// Optional handshake after the iframe has painted; the viewer also sends
// `lifecycle` as soon as the script starts, and `ready` once the command
// bridge opens when the access gate is open. `hello` replays both.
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
  // Drive your ribbon / status bar from the serializable state snapshot.
}
```

Always target `viewerOrigin` in `postMessage` (never `'*'`). Always verify `event.source` and `event.origin` on the way back.

---

## 3. Message protocol

| Direction     | `type`          | Meaning                                                                                                                                        |
| ------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Host → viewer | `hello`         | Ask for the current `lifecycle` snapshot and a fresh `ready` (and mark the parent connected)                                                   |
| Host → viewer | `command`       | Run one allow-listed operation; requires `requestId` (1–128 chars)                                                                             |
| Viewer → host | `lifecycle`     | Startup / access / failure progress (`AcExHtmlHostLifecycleState`); also replayed on `hello`                                                   |
| Viewer → host | `ready`         | Command bridge is up (or hello answered); includes `state`                                                                                     |
| Viewer → host | `result`        | Command finished: `ok: true` with `outcome` + `state`, or `ok: false` with `error`                                                             |
| Viewer → host | `state-changed` | User or UI changed something after connect; includes `state`                                                                                   |
| Viewer → host | `cursor`        | Cursor position in drawing units, or `null`; sent only after `set-cursor-reporting` enabled it (see [Cursor coordinates](#cursor-coordinates)) |
| Viewer → host | `camera`        | Camera and viewport transform; sent only after `set-camera-reporting` enables it (see [Camera reporting](#camera-reporting))                   |
| Viewer → host | `error`         | Protocol / access problem not tied to a request                                                                                                |

### Lifecycle stages

`lifecycle.state` is a discriminated union (`AcExHtmlHostLifecycleState`):

| `stage`               | Meaning                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`             | Viewer script is running; access may still be pending                                                                                             |
| `access-gate`         | Password / locked / expired / package-source gate is up (`gate` is set)                                                                           |
| `command-ready`       | Command bridge accepts requests (geometry / OSNAP may still be loading)                                                                           |
| `initial-scene-ready` | Initial layout geometry loaded and a render ran (including empty drawings). Does **not** wait for other layouts, OSNAP indexes, or async textures |
| `failed`              | Terminal load failure (`failure`: `startup` \| `geometry` \| `osnap`)                                                                             |

Keep the iframe renderable and sized under your host loading overlay — scene readiness is reported only after the viewer can paint. A later `access-gate` (expiry) or `failed` (OSNAP after the first paint) can follow `initial-scene-ready`. Prefer `lifecycle` over polling `readiness` for overlay UX; use `readiness` / command errors for which tools are safe.

Every message carries:

```ts
{
  channel: 'mlightcad-html-viewer', // ACEX_HTML_HOST_BRIDGE_CHANNEL
  version: 1                       // ACEX_HTML_HOST_BRIDGE_VERSION
}
```

Unsupported versions are rejected with `invalid-message`.

### Successful `outcome` values

| Value           | Meaning                                                         |
| --------------- | --------------------------------------------------------------- |
| `done`          | Command finished inside the viewer                              |
| `awaiting-user` | A file / color / text dialog opened in the iframe; finish there |

While a dialog is open, further file actions typically fail with `busy`.

### Error codes

| Code               | Typical cause                                              |
| ------------------ | ---------------------------------------------------------- |
| `invalid-message`  | Wrong version, missing `requestId`, …                      |
| `invalid-command`  | Unknown command shape or bad argument                      |
| `unsupported`      | Feature not available in this export (e.g. view-only mode) |
| `not-ready`        | Geometry / OSNAP / selection not ready yet                 |
| `busy`             | Another modal action is already open                       |
| `access-blocked`   | Password / expiry gate still closed                        |
| `operation-failed` | Unexpected runtime failure                                 |

Commands are serialized on the viewer side: a layout switch finishes before the next command runs.

`AcExHtmlHostState.features` lists the camera commands supported by this viewer:
`set-camera`, `pan`, `fit-bounds`, `zoom-at`, `camera-reporting`, and
`orbit-camera`. `state.orbit.available` tells whether 3D orbit is enabled in the
export and active layout.
`state.camera.centerX` / `centerY` use the active layout's drawing units; `zoom`
is a view scale, not pixels per unit. These commands operate on the active layout
in 2D. In orbit mode, `set-camera` instead accepts `position`, `target`, and
`zoom`. Absolute `set-camera` requests coalesce to the latest value within an
animation frame (every coalesced `requestId` still receives success for that
final camera); relative `pan` does not coalesce.

---

## 4. Command catalog

| Command                                                   | Notes                                                                                                                                                             |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'get-state' }`                                   | Return current `AcExHtmlHostState`; `camera` uses active-layout units and `zoom` is a view scale, not pixels per unit. `features` lists supported camera commands |
| `{ type: 'set-navigation', mode }`                        | `'select' \| 'pan' \| 'zoom-window'`                                                                                                                              |
| `{ type: 'set-orbit', enabled }`                          | Enable / disable model-space 3D orbit (`unsupported` when 3D export / layout is unavailable)                                                                      |
| `{ type: 'set-touch-navigation-3d', oneFinger, twoFinger }` | Runtime-only 3D free-orbit touch mapping: `oneFinger` is `'rotate' \| 'pan'`, `twoFinger` is `'dolly-pan' \| 'dolly-rotate'`. Defaults match the 3D viewer (`rotate` + `dolly-pan`). For AutoCAD Mobile–like editing (one-finger pan while picking), use `oneFinger: 'pan'` and optionally `twoFinger: 'dolly-rotate'` when touch must still orbit. 2D touch is unchanged. `unsupported` when 3D navigation was not exported |
| `{ type: 'set-chrome', target, visible }`                 | `'main-toolbar' \| 'shortcut-toolbar' \| 'viewcube'` — independent chrome visibility                                                                              |
| `{ type: 'set-camera', centerX, centerY, zoom }`          | Set the active 2D view in layout units; `zoom` is clamped to the camera controls' range (`unsupported` in orbit). In orbit, use `{ type: 'set-camera', position: { x, y, z }, target: { x, y, z }, zoom }` while orbit is active |
| `{ type: 'pan', dx, dy }`                                 | Pan by CSS pixels; positive `dx` / `dy` moves drawing content right / down. Each delta must be within ±1,000,000 (`unsupported` in orbit)                         |
| `{ type: 'fit-bounds', minX, minY, maxX, maxY, margin? }` | Fit a non-empty active-layout rectangle; `margin` is the viewport fraction to fill (default `0.9`, range `0.1–1`; `unsupported` in orbit)                         |
| `{ type: 'zoom-at', factor, cssX, cssY }`                 | Multiply the 2D zoom around a CSS-pixel point relative to the canvas; the drawing point under the anchor stays fixed (`unsupported` in orbit)                     |
| `{ type: 'zoom', mode, step? }`                           | `'saved' \| 'extents' \| 'smart'`, or `'in' \| 'out'` with optional `step` multiplier (`> 1`, default `1.2`)                                                      |
| `{ type: 'cancel' }`                                      | Cancel the active tool                                                                                                                                            |
| `{ type: 'layer-panel', open }`                           | Open / close the layer drawer                                                                                                                                     |
| `{ type: 'set-layer', name, visible }`                    | Toggle one layer                                                                                                                                                  |
| `{ type: 'set-all-layers', visible }`                     | Show / hide every layer                                                                                                                                           |
| `{ type: 'zoom-layer', name }`                            | Zoom to a layer’s extents                                                                                                                                         |
| `{ type: 'set-layout', id }`                              | Switch layout by block-table record id                                                                                                                            |
| `{ type: 'measure-mode', mode }`                          | `'distance' \| 'continuous' \| 'angle' \| 'arc' \| 'radius' \| 'area' \| 'coordinate'`                                                                            |
| `{ type: 'measure-panel', open }`                         | Measure drawer                                                                                                                                                    |
| `{ type: 'measure-visible', visible }`                    | Show / hide measure graphics                                                                                                                                      |
| `{ type: 'measure-clear' }`                               | Clear measurements                                                                                                                                                |
| `{ type: 'measure-import' }` / `'measure-export'`         | File dialog in the iframe → `awaiting-user`                                                                                                                       |
| `{ type: 'markup-mode', mode }`                           | `'cloud' \| 'rect' \| 'circle' \| 'callout' \| 'arrow' \| 'text' \| 'stamp'`                                                                                      |
| `{ type: 'markup-panel', open }`                          | Markup / review drawer                                                                                                                                            |
| `{ type: 'markup-visible', visible }`                     | Show / hide markups                                                                                                                                               |
| `{ type: 'markup-clear' }`                                | Clear markups                                                                                                                                                     |
| `{ type: 'markup-import' }` / `'markup-export'`           | File dialog in the iframe → `awaiting-user`                                                                                                                       |
| `{ type: 'undo' }` / `'redo'` / `'erase'`                 | History / erase selection                                                                                                                                         |
| `{ type: 'selection-color' }` / `'selection-text-height'` | Opens in-iframe editors → `awaiting-user`                                                                                                                         |
| `{ type: 'set-theme', theme }`                            | `'dark' \| 'light'`                                                                                                                                               |
| `{ type: 'toggle-background' }`                           | Swap canvas ink / background. With an RGB override, inverts that color in place (reversible)                                                                      |
| `{ type: 'set-background', color }`                       | RGB override as `#RRGGBB`, or `null` to restore the natural layout background                                                                                     |
| `{ type: 'set-locale', locale }`                          | Offline viewer locale (`en`, `zh`, …)                                                                                                                             |
| `{ type: 'set-simulated-mouse', enabled }`                | Touch simulated-mouse mode                                                                                                                                        |
| `{ type: 'set-ortho', enabled }`                          | Ortho mode                                                                                                                                                        |
| `{ type: 'polar-panel', open }`                           | Polar angle panel                                                                                                                                                 |
| `{ type: 'set-polar', angle }`                            | `number` from the polar increment list, or `null` to clear                                                                                                        |
| `{ type: 'mouse-settings' }` | Opens the in-iframe mouse-bindings dialog → `awaiting-user`. A second open while it is open returns `busy` |
| `{ type: 'set-mouse-bindings', bindings, persist? }` | Merge partial 2D/3D button assignments with the current settings; omitted actions stay unchanged. `persist: true` stores the resulting full mapping for later sessions (default `false`). `zoom: null` or omitting `zoom` means no drag-zoom button; a zoom button is `invalid-command` because this viewer has no drag-to-zoom gesture. `busy` while the mouse-settings dialog is open |
| `{ type: 'set-cursor-reporting', enabled }`               | Opt in to / out of `cursor` messages (off by default)                                                                                                             |
| `{ type: 'set-camera-reporting', enabled }`               | Opt in to / out of `camera` messages (off by default)                                                                                                             |

Measure and markup commands require `viewerMode: 'measure'` (the default). View-only exports reject them with `unsupported`.

---

## 5. State snapshot

`AcExHtmlHostState` is a JSON-serializable summary suitable for binding host UI:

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
    /** Actual displayed RGB color, formatted as `#RRGGBB`. */
    backgroundColor: string
    /** Explicit RGB override, or null when following the layout background. */
    backgroundOverride: string | null
    ortho: boolean
    polar: boolean
    polarAngle: number | null
    polarPanelOpen: boolean
    mouseBindings: {
      '2d': { select, pan, confirm }
      '3d': { select, pan, confirm, orbit }
    }
    /** Runtime-only; ignored when orbit export / layout is unavailable. */
    touchNavigation3d: {
      oneFinger: 'rotate' | 'pan'
      twoFinger: 'dolly-pan' | 'dolly-rotate'
    }
  }
}
```

Prefer waiting for `lifecycle` `initial-scene-ready` before dismissing a host loading overlay. Wait until `readiness.geometry` (and `readiness.osnap` when measuring) is `true` before issuing interactive tools. Layout switches may temporarily clear readiness while chunks load.

### Cursor coordinates {#cursor-coordinates}

`AcExHtmlHostState.camera` describes the view, not the pointer. To show an X / Y / Z readout in your own shell, opt in to cursor updates:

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

| Aspect          | Behavior                                                                                                                                                                                                                                                                                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default         | Off. While off, the viewer tracks no pointer movement and sends nothing                                                                                                                                                                                                                                                                                                          |
| Message         | `{ channel, version, type: 'cursor', cursor }` with `cursor: { x: number; y: number; z: number \| null } \| null`                                                                                                                                                                                                                                                                |
| `x`, `y`        | Drawing units of the **active layout**: WCS model coordinates in model space, paper-space coordinates in a paper layout. The model drawing seen through a paper viewport is **not** mapped back to model coordinates. Use `activeLayoutId` / `layouts[].isModelSpace` from the state to label the readout. Exported viewers have no live UCS, so these are never UCS coordinates |
| `z` in 2D       | Always `0`: the 2D view is drawn on the construction plane, and elevated geometry is not sampled                                                                                                                                                                                                                                                                                 |
| `z` in 3D orbit | `null`. The viewer does not raycast the scene for a picked depth, so the depth under the cursor is unknown. `x` / `y` are then where the cursor ray crosses the WCS `z = 0` plane; the whole `cursor` is `null` when the view direction is parallel to that plane                                                                                                                |
| `null`          | Pointer is off the canvas or was cancelled, reporting was just turned off, or no position is available                                                                                                                                                                                                                                                                           |
| Rate            | At most one message per animation frame; unchanged values are not repeated. A stationary pointer is re-reported after the view changes (wheel zoom, layout switch, orbit)                                                                                                                                                                                                        |
| Pointers        | Mouse and pen only. Touch pointers have no hover position and are ignored                                                                                                                                                                                                                                                                                                        |
| Lifecycle       | A new stream starts from an implicit `null`; `null` is sent once when the pointer leaves the canvas and once when reporting is disabled. The latest cursor is **not** replayed on `hello`, and reporting is not part of `AcExHtmlHostState`; a reloaded viewer starts disabled. Messages are sent only to the configured parent origin and only while the access gate is open    |

### Camera reporting {#camera-reporting}

`AcExHtmlHostState.camera` is a view center and scale, not a screen transform.
Enable the camera stream when a host overlay needs to follow the rendered view:

```ts
sendCommand({ type: 'set-camera-reporting', enabled: true })

window.addEventListener('message', event => {
  if (event.source !== iframe.contentWindow || event.origin !== viewerOrigin)
    return
  if (event.data?.channel === CHANNEL && event.data.type === 'camera') {
    const camera = event.data.camera
    // In 2D: xCss = a*x + c*y + e; yCss = b*x + d*y + f.
  }
})
```

| Field                        | Meaning                                                                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`, `layoutId`           | `'2d'` or `'orbit'`; the active layout ID                                                                                                                      |
| `centerX`, `centerY`, `zoom` | Same active-layout center and view scale as `state.camera`; `zoom` is not pixels per unit                                                                      |
| `viewport`                   | Canvas CSS-pixel `width` / `height` and the viewer's `devicePixelRatio`                                                                                        |
| `pixelsPerUnit`              | CSS pixels per drawing unit in 2D; `null` in orbit                                                                                                             |
| `worldToCss`                 | 2D affine tuple `[a,b,c,d,e,f]` mapping active-layout drawing coordinates to CSS pixels relative to the canvas top-left, including the Y flip. `null` in orbit |
| `worldToClip`                | 16-element column-major 3D view-projection matrix; `null` in 2D. Multiply `[x,y,z,1]` by the matrix and divide by `w` to get normalized device coordinates    |
| `frame`, `sentAt`            | Monotonic report sequence and the viewer's `performance.now()` timestamp; clocks are local to the iframe                                                       |

Size a host overlay to `viewport.width` / `height` in CSS pixels, with its backing
store scaled by `devicePixelRatio`. Use the reported affine transform to draw a
marker from active-layout coordinates:

```ts
function drawMarker(
  context: CanvasRenderingContext2D,
  camera: AcExHtmlHostCameraReport,
  x: number,
  y: number
) {
  if (camera.mode !== '2d' || camera.worldToCss === null) return
  const [a, b, c, d, e, f] = camera.worldToCss
  const cssX = a * x + c * y + e
  const cssY = b * x + d * y + f
  context.setTransform(
    camera.viewport.devicePixelRatio,
    0,
    0,
    camera.viewport.devicePixelRatio,
    0,
    0
  )
  context.clearRect(0, 0, camera.viewport.width, camera.viewport.height)
  context.fillRect(cssX - 4, cssY - 4, 8, 8)
}
```

Reporting is off by default and does no camera-transform work while disabled.
Enabling sends one report immediately. Afterwards, reports are sent only when
the camera, active layout, or viewport changes, at most once per animation
frame and after the render. Identical camera reports are suppressed. Layout
switches and resizes are included; the existing `state-changed` stream remains
available while camera reporting is off. In orbit, `pixelsPerUnit` and
`worldToCss` are `null`; `worldToClip` contains the current 3D camera's
column-major view-projection matrix. In 2D, `worldToClip` is `null`.

Invalid payloads (for example a non-boolean `enabled`) are rejected with `invalid-command` like any other command.

---

## 6. Security checklist

- Export with the **production** parent origin — not `*` and not a staging origin you later forget to rotate
- Host and viewer origins may differ; the bridge pins the **parent** origin into the HTML at export time. That embedded `#mlcad-host-bridge` value is a **client-side trust anchor**: anyone who can rewrite the static HTML (CDN compromise, bad deploy, MITM) can retarget `parentOrigin`. Protect the artifact (private storage, signed URLs, integrity checks) the same way you protect other published drawing packages
- Re-export (or rebuild packages) when the parent origin changes
- Do not forward untrusted third-party messages into the iframe
- Password-protected / expired viewers report `access-blocked` until the gate opens; treat that as a hard stop for host automation
- Drawing and file selection never leave the iframe — that keeps file pickers under the viewer’s origin and user gesture
- Commands are serialized: a slow `set-layout` blocks later commands including `get-state`. Prefer waiting on each `result` instead of polling during layout loads

Unauthorized parents receive **no** bridge traffic. The offline toolbar stays visible so the drawing remains usable when opened outside your shell.

---

## 7. End-to-end example

```ts
// 1) Export once (CI / server)
await exportFileToHtml('plan.dwg', 'out/viewer.html', {
  exportFormat: 'single',
  viewerMode: 'measure',
  hostBridge: { parentOrigin: 'https://app.example.com' }
})

// 2) Parent page at https://app.example.com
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

Browser coverage for the protocol lives in `packages/cad-editor-demo/e2e/tests/html-host-bridge.spec.ts`.

---

## Related pages

- [Build a Cloud DWG Web Viewer](./cloud-dwg-web-viewer) — multi-file ACEX packaging and static hosting
- [Built-in Plugins](./built-in-plugins) — `cad-html-plugin` overview
- [Plugin System](./plugin-system) — how export plugins register
- Package types: [`AcExHtmlHostBridge.ts`](https://github.com/mlightcad/mlightcad/blob/main/packages/cad-html-core/src/AcExHtmlHostBridge.ts) in `@mlightcad/cad-html-core`
