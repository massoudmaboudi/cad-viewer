import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'

import { expect, type Page, test } from '@playwright/test'

import {
  ACEX_HTML_HOST_BRIDGE_CHANNEL,
  ACEX_HTML_HOST_BRIDGE_VERSION,
  ACEX_SNAPSHOT_VERSION,
  acexHtmlBuildAccessManifest,
  acexHtmlBuildPackage,
  acexHtmlEncodeSnapshot,
  type AcExHtmlHostCameraReport,
  type AcExHtmlHostCommand,
  type AcExHtmlHostCursor,
  type AcExHtmlHostLifecycleState,
  type AcExHtmlHostResponse,
  type AcExHtmlHostState,
  acexHtmlPackHtml,
  acexHtmlPackHtmlEmbeddedPackage,
  acexHtmlProtectEncodedSnapshot,
  type AcExHtmlSnapshot
} from '../../../cad-html-core/lib/index.js'
import { dispatchTouchGesture } from '../helpers/touchGestures'

declare global {
  interface Window {
    bridgeMessages: AcExHtmlHostResponse[]
    hostFrameCounter: number
    lastCameraCommandFrame: number | null
    cameraReportFrameObservations: { frame: number; hostFrame: number }[]
    pendingTestTexture?: boolean
    releaseTestTexture?: () => void
  }
}

test.use({ actionTimeout: 8000 })

type ServedFile = {
  contentType: string
  body: string | Uint8Array
}

let hostServer: Server
let viewerServer: Server
let otherHostServer: Server
let hostOrigin: string
let viewerOrigin: string
let otherHostOrigin: string
let paperChunkPath: string
let modelChunkPath: string
let delayedOsnapPath: string
let failedOsnapPath: string
let failedPaperOsnapPath: string
let delayedInitialChunkPath: string
let failedInitialChunkPath: string
let delayedViewportModelPath: string
let releaseDelayedChunk: (() => void) | null = null
let releaseFailedChunk: (() => void) | null = null
let releaseFailedOsnap: (() => void) | null = null
let releaseViewportModel: (() => void) | null = null
let viewerRuntime: string
let failPaperChunk = false
let failModelChunk = false
let serial = 0
const files = new Map<string, ServedFile>()

const runtimePath = new URL(
  '../../../cad-html-plugin/dist/viewer-runtime.iife.js',
  import.meta.url
)

function snapshot(
  viewerMode: 'view' | 'measure' = 'measure',
  exportLayouts = true
): AcExHtmlSnapshot {
  const model = {
    btrId: 'model',
    name: 'Model',
    isModelSpace: true,
    lineBatches: [
      {
        layer: '0',
        color: 0xffffff,
        offset: [0, 0, 0] as [number, number, number],
        positions: Float32Array.from([0, 0, 0, 100, 100, 0])
      },
      {
        layer: 'Walls',
        color: 0xff0000,
        offset: [0, 0, 0] as [number, number, number],
        positions: Float32Array.from([0, 100, 0, 100, 0, 0])
      }
    ],
    meshBatches: []
  }
  const paper = {
    btrId: 'paper',
    name: 'Layout 1',
    isModelSpace: false,
    lineBatches: [
      {
        layer: '0',
        color: 0xffffff,
        offset: [0, 0, 0] as [number, number, number],
        positions: Float32Array.from([0, 0, 0, 50, 50, 0])
      }
    ],
    meshBatches: []
  }
  return {
    version: ACEX_SNAPSHOT_VERSION,
    meta: {
      title: 'Bridge test',
      createdAt: '2026-01-01T00:00:00.000Z',
      extents: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      viewExtents: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      units: {
        insunits: 4,
        lunits: 2,
        luprec: 2,
        aunits: 0,
        auprec: 0,
        measurement: 1,
        ltscale: 1,
        angbase: 0,
        angdir: 0
      },
      background: 0,
      viewerMode,
      exportLayouts
    },
    layers: [
      { name: '0', color: 0xffffff, visible: true },
      { name: 'Walls', color: 0xff0000, visible: true }
    ],
    layouts: exportLayouts ? [model, paper] : [model],
    activeLayoutBtrId: 'model'
  }
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('HTTP server did not start')
  }
  return `http://127.0.0.1:${address.port}`
}

function hostPage(url: string): string {
  const params = new URL(url, hostOrigin).searchParams
  const viewer = params.get('viewer') ?? 'measure.html'
  const toolbar = params.get('toolbar') === 'native' ? '' : '?toolbar=host'
  return `<!doctype html>
<iframe id="viewer" src="${viewerOrigin}/${viewer}${toolbar}" style="width:800px;height:600px"></iframe>
<script>
window.bridgeMessages = []
window.hostFrameCounter = 0
window.lastCameraCommandFrame = null
window.cameraReportFrameObservations = []
const advanceHostFrame = () => {
  window.hostFrameCounter += 1
  requestAnimationFrame(advanceHostFrame)
}
requestAnimationFrame(advanceHostFrame)
window.addEventListener('message', event => {
  const frame = document.getElementById('viewer')
  if (event.source === frame.contentWindow && event.origin === ${JSON.stringify(viewerOrigin)}) {
    window.bridgeMessages.push(event.data)
    if (event.data?.type === 'camera') {
      window.cameraReportFrameObservations.push({
        frame: event.data.camera.frame,
        hostFrame: window.hostFrameCounter
      })
    }
  }
})
</script>`
}

test.beforeAll(async () => {
  hostServer = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(hostPage(request.url ?? '/'))
  })
  otherHostServer = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(hostPage(request.url ?? '/'))
  })
  viewerServer = createServer((request, response) => {
    const path = new URL(request.url ?? '/', viewerOrigin).pathname
    const file = files.get(path)
    if (!file) {
      response.writeHead(404).end()
      return
    }
    response.setHeader('content-type', file.contentType)
    if (path === paperChunkPath && failPaperChunk) {
      response.writeHead(503).end('Unavailable')
    } else if (path === modelChunkPath && failModelChunk) {
      response.writeHead(503).end('Unavailable')
    } else if (path === failedPaperOsnapPath) {
      response.writeHead(503).end('Unavailable')
    } else if (path === delayedViewportModelPath) {
      releaseViewportModel = () => {
        response.end(file.body)
        releaseViewportModel = null
      }
    } else if (path === failedOsnapPath) {
      releaseFailedOsnap = () => {
        response.writeHead(503).end('Unavailable')
        releaseFailedOsnap = null
      }
    } else if (path === failedInitialChunkPath) {
      releaseFailedChunk = () => {
        response.writeHead(503).end('Unavailable')
        releaseFailedChunk = null
      }
    } else if (path === delayedInitialChunkPath) {
      releaseDelayedChunk = () => {
        response.end(file.body)
        releaseDelayedChunk = null
      }
    } else if (path === delayedOsnapPath) {
      setTimeout(() => response.end(file.body), 3000)
    } else if (path === paperChunkPath) {
      setTimeout(() => response.end(file.body), 800)
    } else {
      response.end(file.body)
    }
  })
  hostOrigin = await listen(hostServer)
  viewerOrigin = await listen(viewerServer)
  otherHostOrigin = await listen(otherHostServer)

  viewerRuntime = readFileSync(runtimePath, 'utf8')
  const hostBridge = { parentOrigin: hostOrigin }
  const html = (path: string, body: string) => {
    files.set(path, { contentType: 'text/html', body })
  }
  html(
    '/measure.html',
    acexHtmlPackHtml(snapshot(), { viewerRuntime, hostBridge })
  )
  const spaceSnapshot = snapshot()
  spaceSnapshot.meta.backgroundMode = 'space'
  spaceSnapshot.layouts[1]!.lineBatches[0]!.color = 0x000000
  html(
    '/space.html',
    acexHtmlPackHtml(spaceSnapshot, { viewerRuntime, hostBridge })
  )
  const orbitSnapshot = snapshot()
  orbitSnapshot.meta.enable3DNavigation = true
  orbitSnapshot.layouts[0]!.lineBatches[0]!.positions = Float32Array.from([
    0, 0, 0, 10, 10, 50
  ])
  orbitSnapshot.layouts[0]!.lineBatches[1]!.positions = Float32Array.from([
    80, 80, 0, 100, 100, 50
  ])
  html(
    '/orbit.html',
    acexHtmlPackHtml(orbitSnapshot, { viewerRuntime, hostBridge })
  )
  html(
    '/view.html',
    acexHtmlPackHtml(snapshot('view', false), { viewerRuntime, hostBridge })
  )
  html('/standalone.html', acexHtmlPackHtml(snapshot(), { viewerRuntime }))
  html(
    '/embedded.html',
    await acexHtmlPackHtmlEmbeddedPackage(snapshot(), {
      viewerRuntime,
      hostBridge
    })
  )
  const protectedSnapshot = await acexHtmlProtectEncodedSnapshot(
    acexHtmlEncodeSnapshot(snapshot()),
    { expiresAt: null, password: 'bridge-test-password' }
  )
  html(
    '/protected.html',
    acexHtmlPackHtml(snapshot(), {
      viewerRuntime,
      hostBridge,
      encoded: protectedSnapshot.encoded,
      accessManifest: protectedSnapshot.manifest
    })
  )
  const noLayout = snapshot('view', false)
  noLayout.layouts = []
  html(
    '/no-layout.html',
    acexHtmlPackHtml(noLayout, { viewerRuntime, hostBridge })
  )
  const empty = snapshot('view', false)
  empty.layouts[0]!.lineBatches = []
  html('/empty.html', acexHtmlPackHtml(empty, { viewerRuntime, hostBridge }))
  const emptyPackage = acexHtmlBuildPackage(empty, {
    viewerRuntime,
    hostBridge
  })
  for (const file of emptyPackage.files) {
    files.set(`/empty-package/${file.path}`, {
      contentType: file.path.endsWith('.html')
        ? 'text/html'
        : file.path.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream',
      body: file.bytes
    })
  }
  html(
    '/expired.html',
    acexHtmlPackHtml(snapshot(), {
      viewerRuntime,
      hostBridge,
      accessManifest: acexHtmlBuildAccessManifest({
        expiresAt: Date.now() - 10_000
      })
    })
  )
  const textured = snapshot('view', false)
  textured.layouts[0]!.meshBatches.push({
    layer: '0',
    color: 0xffffff,
    offset: [0, 0, 0],
    positions: Float32Array.from([0, 0, 0, 100, 0, 0, 0, 100, 0]),
    indices: Uint32Array.from([0, 1, 2]),
    uvs: Float32Array.from([0, 0, 1, 0, 0, 1]),
    texture: {
      mimeType: 'image/png',
      bytes: Uint8Array.from(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==',
          'base64'
        )
      )
    }
  })
  html(
    '/textured.html',
    acexHtmlPackHtml(textured, { viewerRuntime, hostBridge })
  )
  const pkg = acexHtmlBuildPackage(snapshot('view'), {
    viewerRuntime,
    hostBridge
  })
  for (const file of pkg.files) {
    files.set(`/multi/${file.path}`, {
      contentType: file.path.endsWith('.html')
        ? 'text/html'
        : file.path.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream',
      body: file.bytes
    })
    if (file.path === 'viewer.html') {
      files.set('/missing/viewer.html', {
        contentType: 'text/html',
        body: file.bytes
      })
    }
  }
  const paperChunk = pkg.manifest.chunks.find(
    chunk => chunk.layoutBtrId === 'paper'
  )
  if (!paperChunk) throw new Error('Missing paper-space chunk')
  paperChunkPath = `/multi/${paperChunk.href}`
  const modelChunk = pkg.manifest.chunks.find(
    chunk => chunk.layoutBtrId === 'model'
  )
  if (!modelChunk) throw new Error('Missing model-space chunk')
  modelChunkPath = `/multi/${modelChunk.href}`
  for (const prefix of ['bad-ref', 'bad-layout', 'bad-content']) {
    for (const file of pkg.files) {
      files.set(`/${prefix}/${file.path}`, {
        contentType: file.path.endsWith('.html')
          ? 'text/html'
          : file.path.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream',
        body: file.bytes
      })
    }
  }
  const missingReferenceManifest = structuredClone(pkg.manifest)
  missingReferenceManifest.layouts
    .find(item => item.btrId === 'model')!
    .chunkIds.push('missing-chunk')
  files.set('/bad-ref/drawing.acex.json', {
    contentType: 'application/json',
    body: JSON.stringify(missingReferenceManifest)
  })
  const mismatchedReferenceManifest = structuredClone(pkg.manifest)
  mismatchedReferenceManifest.layouts
    .find(item => item.btrId === 'model')!
    .chunkIds.push(paperChunk.id)
  files.set('/bad-layout/drawing.acex.json', {
    contentType: 'application/json',
    body: JSON.stringify(mismatchedReferenceManifest)
  })
  const mismatchedContentManifest = structuredClone(pkg.manifest)
  mismatchedContentManifest.chunks.find(
    chunk => chunk.layoutBtrId === 'model'
  )!.href = paperChunk.href
  files.set('/bad-content/drawing.acex.json', {
    contentType: 'application/json',
    body: JSON.stringify(mismatchedContentManifest)
  })

  const slowSnapshot = snapshot()
  slowSnapshot.layouts[0]!.osnap = {
    primitives: [
      { kind: 'circle', layer: '0', cx: 50, cy: 50, r: 10, normalSign: 1 }
    ]
  }
  slowSnapshot.layouts[1]!.osnap = {
    primitives: [
      { kind: 'circle', layer: '0', cx: 25, cy: 25, r: 5, normalSign: 1 }
    ]
  }
  const slowPackage = acexHtmlBuildPackage(slowSnapshot, {
    viewerRuntime,
    hostBridge
  })
  for (const prefix of [
    'slow',
    'osnap-failure',
    'layout-osnap-failure',
    'bad-osnap-ref',
    'bad-osnap-layout'
  ]) {
    for (const file of slowPackage.files) {
      files.set(`/${prefix}/${file.path}`, {
        contentType: file.path.endsWith('.html')
          ? 'text/html'
          : file.path.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream',
        body: file.bytes
      })
    }
  }
  const osnapChunk = slowPackage.manifest.osnapChunks?.find(
    chunk => chunk.layoutBtrId === 'model'
  )
  if (!osnapChunk) throw new Error('Missing model-space OSNAP chunk')
  delayedOsnapPath = `/slow/${osnapChunk.href}`
  failedOsnapPath = `/osnap-failure/${osnapChunk.href}`
  const paperOsnapChunk = slowPackage.manifest.osnapChunks?.find(
    chunk => chunk.layoutBtrId === 'paper'
  )
  if (!paperOsnapChunk) throw new Error('Missing paper-space OSNAP chunk')
  failedPaperOsnapPath = `/layout-osnap-failure/${paperOsnapChunk.href}`
  const missingOsnapManifest = structuredClone(slowPackage.manifest)
  missingOsnapManifest.layouts
    .find(item => item.btrId === 'model')!
    .osnapChunkIds!.push('missing-osnap')
  files.set('/bad-osnap-ref/drawing.acex.json', {
    contentType: 'application/json',
    body: JSON.stringify(missingOsnapManifest)
  })
  const mismatchedOsnapManifest = structuredClone(slowPackage.manifest)
  mismatchedOsnapManifest.layouts
    .find(item => item.btrId === 'model')!
    .osnapChunkIds!.push(paperOsnapChunk.id)
  files.set('/bad-osnap-layout/drawing.acex.json', {
    contentType: 'application/json',
    body: JSON.stringify(mismatchedOsnapManifest)
  })

  const progressivePackage = acexHtmlBuildPackage(snapshot('view', false), {
    viewerRuntime,
    hostBridge,
    maxChunkBytes: 120
  })
  for (const prefix of ['progress', 'failure']) {
    for (const file of progressivePackage.files) {
      files.set(`/${prefix}/${file.path}`, {
        contentType: file.path.endsWith('.html')
          ? 'text/html'
          : file.path.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream',
        body: file.bytes
      })
    }
  }
  const modelChunks = progressivePackage.manifest.chunks.filter(
    chunk => chunk.layoutBtrId === 'model'
  )
  if (modelChunks.length < 2) throw new Error('Expected progressive chunks')
  delayedInitialChunkPath = `/progress/${modelChunks[1]!.href}`
  failedInitialChunkPath = `/failure/${modelChunks[1]!.href}`

  const paperSnapshot = snapshot('view')
  paperSnapshot.activeLayoutBtrId = 'paper'
  paperSnapshot.layouts[1]!.viewports = [
    {
      paper: { minX: 0, minY: 0, maxX: 50, maxY: 50 },
      model: { minX: 0, minY: 0, maxX: 100, maxY: 100 }
    }
  ]
  const paperPackage = acexHtmlBuildPackage(paperSnapshot, {
    viewerRuntime,
    hostBridge
  })
  for (const file of paperPackage.files) {
    files.set(`/viewport/${file.path}`, {
      contentType: file.path.endsWith('.html')
        ? 'text/html'
        : file.path.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream',
      body: file.bytes
    })
  }
  const viewportModelChunk = paperPackage.manifest.chunks.find(
    chunk => chunk.layoutBtrId === 'model'
  )
  if (!viewportModelChunk) throw new Error('Missing viewport model chunk')
  delayedViewportModelPath = `/viewport/${viewportModelChunk.href}`
})

test.afterAll(async () => {
  await Promise.all(
    [hostServer, viewerServer, otherHostServer].map(
      server => new Promise<void>(resolve => server.close(() => resolve()))
    )
  )
})

async function hello(page: Page) {
  await page.evaluate(
    ({ channel, version, origin }) => {
      const frame = document.querySelector<HTMLIFrameElement>('#viewer')
      if (!frame?.contentWindow) throw new Error('Missing viewer iframe')
      frame.contentWindow.postMessage(
        { channel, version, type: 'hello' },
        origin
      )
    },
    {
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      origin: viewerOrigin
    }
  )
}

async function lifecycle(
  page: Page
): Promise<AcExHtmlHostLifecycleState | null> {
  return page.evaluate(() => {
    const message = window.bridgeMessages
      .slice()
      .reverse()
      .find(item => item.type === 'lifecycle')
    return message?.type === 'lifecycle' ? message.state : null
  })
}

async function command(
  page: Page,
  operation: AcExHtmlHostCommand,
  requestId = `test-${++serial}`
): Promise<AcExHtmlHostResponse> {
  return page.evaluate(
    ({ channel, version, origin, operation, requestId }) =>
      new Promise<AcExHtmlHostResponse>((resolve, reject) => {
        const frame = document.querySelector<HTMLIFrameElement>('#viewer')
        if (!frame?.contentWindow) {
          reject(new Error('Missing viewer iframe'))
          return
        }
        const timeout = window.setTimeout(() => {
          window.removeEventListener('message', receive)
          reject(new Error(`Timed out waiting for ${requestId}`))
        }, 12_000)
        const receive = (event: MessageEvent<AcExHtmlHostResponse>) => {
          if (
            event.source !== frame.contentWindow ||
            event.origin !== origin ||
            event.data?.channel !== channel ||
            event.data.type !== 'result' ||
            event.data.requestId !== requestId
          ) {
            return
          }
          clearTimeout(timeout)
          window.removeEventListener('message', receive)
          resolve(event.data)
        }
        window.addEventListener('message', receive)
        if (operation.type === 'set-camera') {
          window.lastCameraCommandFrame = window.hostFrameCounter
        }
        frame.contentWindow.postMessage(
          { channel, version, type: 'command', requestId, command: operation },
          origin
        )
      }),
    {
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      origin: viewerOrigin,
      operation,
      requestId
    }
  )
}

function success(response: AcExHtmlHostResponse): AcExHtmlHostState {
  if (response.type !== 'result' || !response.ok) {
    throw new Error(`Unexpected host response: ${JSON.stringify(response)}`)
  }
  return response.state
}

async function openHost(
  page: Page,
  viewer = 'measure.html',
  nativeToolbar = false
) {
  const toolbar = nativeToolbar ? '&toolbar=native' : ''
  await page.goto(`${hostOrigin}/?viewer=${viewer}${toolbar}`)
  await expect(
    page.frameLocator('#viewer').locator('#mlcad-canvas-host canvas')
  ).toBeVisible()
  await hello(page)
  await expect
    .poll(async () => {
      const response = await command(page, { type: 'get-state' })
      return success(response).readiness
    })
    .toEqual({ geometry: true, osnap: true })
}

test('host manages mouse bindings, gestures, dialog changes and persistence', async ({
  page
}) => {
  await openHost(page, 'orbit.html')
  const viewer = page.frameLocator('#viewer')
  const bindings = {
    '2d': { select: 'right', pan: 'left', confirm: 'middle' },
    '3d': {
      select: 'left',
      pan: 'right',
      confirm: 'right',
      orbit: 'middle'
    }
  } as const
  let state = success(
    await command(page, { type: 'set-mouse-bindings', bindings })
  )
  expect(state.settings.mouseBindings).toEqual(bindings)
  await command(page, { type: 'set-navigation', mode: 'select' })

  const canvas = viewer.locator('#mlcad-canvas-host canvas')
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Canvas bounds unavailable')
  const before = success(await command(page, { type: 'get-state' })).camera
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.down({ button: 'left' })
  await page.mouse.move(
    bounds.x + bounds.width / 2 + 80,
    bounds.y + bounds.height / 2 + 30,
    { steps: 8 }
  )
  await page.mouse.up({ button: 'left' })
  state = success(await command(page, { type: 'get-state' }))
  expect(state.camera.centerX).not.toBeCloseTo(before.centerX)

  const opened = await command(page, { type: 'mouse-settings' })
  expect(opened).toMatchObject({
    type: 'result',
    ok: true,
    outcome: 'awaiting-user'
  })
  const dialog = viewer.getByRole('dialog', { name: 'Mouse bindings' })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.locator('[data-mode="3d"][data-action="orbit"] select')
  ).toHaveValue('middle')
  expect(await command(page, { type: 'mouse-settings' })).toMatchObject({
    type: 'result',
    ok: false,
    error: { code: 'busy' }
  })
  expect(
    await command(page, { type: 'set-mouse-bindings', bindings })
  ).toMatchObject({
    type: 'result',
    ok: false,
    error: { code: 'busy' }
  })
  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  await dialog
    .locator('[data-mode="2d"][data-action="pan"] select')
    .selectOption('middle')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'state-changed' &&
            message.state.settings.mouseBindings['2d'].pan === 'middle'
        )
      )
    )
    .toBe(true)

  await page.reload()
  await hello(page)
  state = success(await command(page, { type: 'get-state' }))
  expect(state.settings.mouseBindings['2d'].pan).toBe('middle')

  await command(page, { type: 'set-mouse-bindings', bindings, persist: true })
  await page.reload()
  await hello(page)
  state = success(await command(page, { type: 'get-state' }))
  expect(state.settings.mouseBindings).toEqual(bindings)

  const temporary = {
    ...bindings,
    '2d': { ...bindings['2d'], pan: 'middle' as const }
  }
  await command(page, { type: 'set-mouse-bindings', bindings: temporary })
  await page.reload()
  await hello(page)
  state = success(await command(page, { type: 'get-state' }))
  expect(state.settings.mouseBindings).toEqual(bindings)
})

test('host partial mouse-binding updates preserve unspecified assignments', async ({
  page
}) => {
  await openHost(page)
  success(
    await command(page, {
      type: 'set-mouse-bindings',
      bindings: {
        '2d': { select: 'right', pan: 'left', confirm: 'middle' }
      }
    })
  )
  const updated = success(
    await command(page, {
      type: 'set-mouse-bindings',
      bindings: { '2d': { confirm: 'left' } }
    })
  )
  expect(updated.settings.mouseBindings['2d']).toEqual({
    select: 'right',
    pan: 'left',
    confirm: 'left'
  })
  expect(updated.settings.mouseBindings['3d']).toEqual({
    select: 'left',
    pan: 'middle',
    confirm: 'right',
    orbit: 'right'
  })
  expect(
    await command(page, {
      type: 'set-mouse-bindings',
      bindings: { '2d': { select: 'left' } }
    })
  ).toMatchObject({
    ok: false,
    error: { code: 'invalid-command' }
  })
  expect(
    success(await command(page, { type: 'get-state' })).settings.mouseBindings
  ).toEqual(updated.settings.mouseBindings)
})

test('host reports storage failure without applying mouse bindings', async ({
  page
}) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'mlcad-html-mouse-bindings') {
        throw new DOMException('Storage blocked', 'SecurityError')
      }
      return original.call(this, key, value)
    }
  })
  await openHost(page)
  const before = success(await command(page, { type: 'get-state' })).settings
    .mouseBindings
  const bindings = {
    ...before,
    '2d': { select: 'right', pan: 'left', confirm: 'middle' }
  } as const
  expect(
    await command(page, { type: 'set-mouse-bindings', bindings, persist: true })
  ).toMatchObject({
    type: 'result',
    ok: false,
    error: { code: 'operation-failed' }
  })
  const after = success(await command(page, { type: 'get-state' })).settings
    .mouseBindings
  expect(after).toEqual(before)
})

test('host-applied 3D bindings control orbit and pan', async ({ page }) => {
  await openHost(page, 'orbit.html', true)
  const viewer = page.frameLocator('#viewer')
  await viewer.locator('[data-toolbar-item-id="orbit-3d"]').click()
  await command(page, {
    type: 'set-mouse-bindings',
    bindings: { '3d': { pan: 'right', orbit: 'middle' } }
  })
  expect(
    success(await command(page, { type: 'get-state' })).settings.mouseBindings[
      '3d'
    ]
  ).toEqual({
    select: 'left',
    pan: 'right',
    confirm: 'right',
    orbit: 'middle'
  })
  const cube = viewer.locator('.ml-viewcube-compass__cube')
  const projection = () =>
    cube.evaluate(element =>
      [...element.querySelectorAll('[data-part]')]
        .map(part => part.getAttribute('points'))
        .join('|')
    )
  const beforeOrbit = await projection()
  const canvas = viewer.locator('#mlcad-canvas-host canvas')
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Canvas bounds unavailable')
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 90, y + 40, { steps: 8 })
  await page.mouse.up({ button: 'middle' })
  await expect.poll(projection).not.toBe(beforeOrbit)

  const beforePan = success(await command(page, { type: 'get-state' })).camera
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 80, y + 30, { steps: 8 })
  await page.mouse.up({ button: 'right' })
  const afterPan = success(await command(page, { type: 'get-state' })).camera
  expect(afterPan.centerX).not.toBeCloseTo(beforePan.centerX)
})

test('keeps hosted exports 2D-only unless 3D navigation is enabled', async ({
  page
}) => {
  await openHost(page, 'measure.html', true)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('[data-toolbar-item-id="orbit-3d"]')).toHaveCount(
    0
  )
  await expect(viewer.locator('.ml-viewcube-compass')).toHaveCount(0)
})

test('host camera commands set, pan and fit the active 2D view', async ({
  page
}) => {
  await openHost(page)
  const canvas = page
    .frameLocator('#viewer')
    .locator('#mlcad-canvas-host canvas')
  const rect = await canvas.boundingBox()
  if (!rect) throw new Error('Canvas bounds unavailable')
  const initial = success(await command(page, { type: 'get-state' }))
  expect(initial.features).toEqual(
    expect.arrayContaining([
      'set-camera',
      'pan',
      'fit-bounds',
      'zoom-at',
      'camera-reporting',
      'orbit-camera'
    ])
  )

  const positioned = success(
    await command(page, {
      type: 'set-camera',
      centerX: 12,
      centerY: -8,
      zoom: 2
    })
  )
  expect(positioned.camera).toMatchObject({
    centerX: 12,
    centerY: -8,
    zoom: 2
  })

  const point = { x: 22, y: 3 }
  const screenPosition = (state: AcExHtmlHostState) => {
    const pixelsPerUnit = (state.camera.zoom * rect.height) / 800
    return {
      x: (point.x - state.camera.centerX) * pixelsPerUnit + rect.width / 2,
      y: (state.camera.centerY - point.y) * pixelsPerUnit + rect.height / 2
    }
  }
  const beforePan = screenPosition(positioned)
  const panned = success(await command(page, { type: 'pan', dx: 40, dy: 20 }))
  const afterPan = screenPosition(panned)
  expect(afterPan.x - beforePan.x).toBeCloseTo(40)
  expect(afterPan.y - beforePan.y).toBeCloseTo(20)

  const bounds = { minX: -100, minY: -50, maxX: 100, maxY: 50 }
  const margin = 0.75
  const fitted = success(
    await command(page, {
      type: 'fit-bounds',
      ...bounds,
      margin
    })
  )
  expect(fitted.camera.centerX).toBeCloseTo(0)
  expect(fitted.camera.centerY).toBeCloseTo(0)
  // Offline HTML frustum half-height is 400, so visible world height is
  // 800 / zoom. Fit zoom must include that conversion for margin to mean
  // viewport fill fraction.
  const expectedZoom =
    Math.min(
      rect.width / (bounds.maxX - bounds.minX),
      rect.height / (bounds.maxY - bounds.minY)
    ) *
    margin *
    (800 / rect.height)
  expect(fitted.camera.zoom).toBeCloseTo(expectedZoom)
  const pixelsPerUnit = (fitted.camera.zoom * rect.height) / 800
  expect((bounds.maxX - bounds.minX) * pixelsPerUnit).toBeLessThanOrEqual(
    rect.width * margin + 1e-6
  )
  expect((bounds.maxY - bounds.minY) * pixelsPerUnit).toBeLessThanOrEqual(
    rect.height * margin + 1e-6
  )
  expect(
    Math.max(
      ((bounds.maxX - bounds.minX) * pixelsPerUnit) / rect.width,
      ((bounds.maxY - bounds.minY) * pixelsPerUnit) / rect.height
    )
  ).toBeCloseTo(margin)
  expect(
    await command(page, {
      type: 'set-camera',
      centerX: 0,
      centerY: 0,
      zoom: 0
    })
  ).toMatchObject({
    ok: false,
    error: { code: 'invalid-command' }
  })
})

test('rejects 2D camera commands during 3D orbit', async ({ page }) => {
  await openHost(page, 'orbit.html')
  expect(
    await command(page, {
      type: 'set-camera',
      position: { x: 10, y: 20, z: 30 },
      target: { x: 0, y: 0, z: 0 },
      zoom: 1
    })
  ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
  success(await command(page, { type: 'set-orbit', enabled: true }))
  const camera = success(await command(page, { type: 'get-state' })).camera
  const commands: AcExHtmlHostCommand[] = [
    { type: 'set-camera', centerX: 1, centerY: 2, zoom: 3 },
    { type: 'pan', dx: 10, dy: 10 },
    { type: 'fit-bounds', minX: 0, minY: 0, maxX: 10, maxY: 10 },
    { type: 'zoom-at', factor: 2, cssX: 10, cssY: 10 }
  ]
  for (const hostCommand of commands) {
    expect(await command(page, hostCommand)).toMatchObject({
      ok: false,
      error: { code: 'unsupported' }
    })
  }
  expect(success(await command(page, { type: 'get-state' })).camera).toEqual(
    camera
  )
})

test('host zoom-at preserves the drawing point under its CSS anchor', async ({
  page
}) => {
  await openHost(page)
  const bounds = await canvasBounds(page)
  const before = success(await command(page, { type: 'get-state' }))
  const cssX = bounds.width * 0.3
  const cssY = bounds.height * 0.65
  const drawingPoint = (state: AcExHtmlHostState) => {
    const pixelsPerUnit = (state.camera.zoom * bounds.height) / 800
    return {
      x: state.camera.centerX + (cssX - bounds.width / 2) / pixelsPerUnit,
      y: state.camera.centerY - (cssY - bounds.height / 2) / pixelsPerUnit
    }
  }
  const beforePoint = drawingPoint(before)
  const zoomed = success(
    await command(page, {
      type: 'zoom-at',
      factor: 1.75,
      cssX,
      cssY
    })
  )
  expect(zoomed.camera.zoom).toBeCloseTo(before.camera.zoom * 1.75)
  const afterPoint = drawingPoint(zoomed)
  expect(afterPoint.x).toBeCloseTo(beforePoint.x, 8)
  expect(afterPoint.y).toBeCloseTo(beforePoint.y, 8)
  expect(
    await command(page, {
      type: 'zoom-at',
      factor: 2,
      cssX: -1,
      cssY: 0
    })
  ).toMatchObject({
    ok: false,
    error: { code: 'invalid-command' }
  })
})

test('sets and reports the 3D orbit camera through the host bridge', async ({
  page
}) => {
  await openHost(page, 'orbit.html')
  success(await command(page, { type: 'set-camera-reporting', enabled: true }))
  success(await command(page, { type: 'set-orbit', enabled: true }))
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.mode)
    .toBe('orbit')
  const initialMatrix = (await cameraMessages(page)).at(-1)?.worldToClip
  expect(initialMatrix).toHaveLength(16)

  const position = { x: 50, y: -40, z: 120 }
  const target = { x: 2, y: 3, z: 4 }
  const updated = success(
    await command(page, {
      type: 'set-camera',
      position,
      target,
      zoom: 1.75
    })
  )
  expect(updated.camera.centerX).toBeCloseTo(target.x)
  expect(updated.camera.centerY).toBeCloseTo(target.y)
  expect(updated.camera.zoom).toBeCloseTo(1.75)

  await expect
    .poll(async () =>
      JSON.stringify((await cameraMessages(page)).at(-1)?.worldToClip)
    )
    .not.toBe(JSON.stringify(initialMatrix))
  const report = (await cameraMessages(page)).at(-1)!
  expect(report).toMatchObject({
    mode: 'orbit',
    pixelsPerUnit: null,
    worldToCss: null
  })
  const matrix = report.worldToClip!
  expect(matrix).toHaveLength(16)
  const project = (point: { x: number; y: number; z: number }) => {
    const clipX =
      matrix[0]! * point.x +
      matrix[4]! * point.y +
      matrix[8]! * point.z +
      matrix[12]!
    const clipY =
      matrix[1]! * point.x +
      matrix[5]! * point.y +
      matrix[9]! * point.z +
      matrix[13]!
    const clipZ =
      matrix[2]! * point.x +
      matrix[6]! * point.y +
      matrix[10]! * point.z +
      matrix[14]!
    const clipW =
      matrix[3]! * point.x +
      matrix[7]! * point.y +
      matrix[11]! * point.z +
      matrix[15]!
    return {
      x: clipX / clipW,
      y: clipY / clipW,
      z: clipZ / clipW
    }
  }
  const targetNdc = project(target)
  const positionNdc = project(position)
  expect(targetNdc.x).toBeCloseTo(0)
  expect(targetNdc.y).toBeCloseTo(0)
  expect(positionNdc.x).toBeCloseTo(0)
  expect(positionNdc.y).toBeCloseTo(0)
  // Eye and target share the view axis; their clip depths must still differ.
  expect(positionNdc.z).not.toBeCloseTo(targetNdc.z)

  const eyeAxis = {
    x: position.x - target.x,
    y: position.y - target.y,
    z: position.z - target.z
  }
  const eyeLength = Math.hypot(eyeAxis.x, eyeAxis.y, eyeAxis.z)
  const up = { x: 0, y: 0, z: 1 }
  const right = {
    x: up.y * eyeAxis.z - up.z * eyeAxis.y,
    y: up.z * eyeAxis.x - up.x * eyeAxis.z,
    z: up.x * eyeAxis.y - up.y * eyeAxis.x
  }
  const rightLength = Math.hypot(right.x, right.y, right.z)
  expect(rightLength / eyeLength).toBeGreaterThan(0.1)
  const offset = {
    x: target.x + (right.x / rightLength) * 20,
    y: target.y + (right.y / rightLength) * 20,
    z: target.z + (right.z / rightLength) * 20
  }
  const offsetNdc = project(offset)
  expect(Math.abs(offsetNdc.x)).toBeGreaterThan(0.01)
  expect(offsetNdc.y).toBeCloseTo(0, 1)

  expect(
    await command(page, {
      type: 'set-camera',
      position: target,
      target,
      zoom: 2
    })
  ).toMatchObject({ ok: false, error: { code: 'invalid-command' } })
  expect(success(await command(page, { type: 'get-state' })).camera).toEqual(
    updated.camera
  )
})

test('applies host-configured 3D touch gestures without changing 2D touch pan', async ({
  page
}) => {
  await openHost(page, 'orbit.html', true)
  const viewer = page.frameLocator('#viewer')
  const canvas = viewer.locator('#mlcad-canvas-host canvas')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounds unavailable')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const cube = viewer.locator('.ml-viewcube-compass__cube')
  const projection = () =>
    cube.evaluate(element =>
      [...element.querySelectorAll('[data-part]')]
        .map(part => part.getAttribute('points'))
        .join('|')
    )
  const state = async () => success(await command(page, { type: 'get-state' }))
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 2
    })
    await viewer.locator('[data-toolbar-item-id="orbit-3d"]').click()
    const defaultProjection = await projection()
    await dispatchTouchGesture(
      cdp,
      [{ x, y, id: 1 }],
      [{ x: x + 80, y: y + 30, id: 1 }]
    )
    await expect.poll(projection).not.toBe(defaultProjection)

    const configured = success(
      await command(page, {
        type: 'set-touch-navigation-3d',
        oneFinger: 'pan',
        twoFinger: 'dolly-rotate'
      })
    )
    expect(configured.settings.touchNavigation3d).toEqual({
      oneFinger: 'pan',
      twoFinger: 'dolly-rotate'
    })
    const beforePan = await state()
    const beforePanProjection = await projection()
    await dispatchTouchGesture(
      cdp,
      [{ x, y, id: 1 }],
      [{ x: x + 60, y: y + 25, id: 1 }]
    )
    await expect
      .poll(async () => (await state()).camera.centerX)
      .not.toBe(beforePan.camera.centerX)
    expect(await projection()).toBe(beforePanProjection)

    const beforeTwo = await state()
    const beforeTwoProjection = await projection()
    await dispatchTouchGesture(
      cdp,
      [
        { x: x - 40, y, id: 1 },
        { x: x + 40, y, id: 2 }
      ],
      [
        { x: x - 75, y: y + 45, id: 1 },
        { x: x + 75, y: y + 45, id: 2 }
      ]
    )
    await expect.poll(projection).not.toBe(beforeTwoProjection)
    await expect
      .poll(async () => (await state()).camera.zoom)
      .not.toBe(beforeTwo.camera.zoom)

    await viewer.locator('[data-toolbar-item-id="orbit-3d"]').click()
    const before2d = await state()
    await dispatchTouchGesture(
      cdp,
      [{ x, y, id: 1 }],
      [{ x: x + 60, y: y + 25, id: 1 }]
    )
    await expect
      .poll(async () => (await state()).camera.centerX)
      .not.toBe(before2d.camera.centerX)
  } finally {
    await cdp.detach()
  }
})

test('combines host controls with opt-in 3D navigation', async ({ page }) => {
  await openHost(page, 'orbit.html', true)
  const viewer = page.frameLocator('#viewer')
  const orbitButton = viewer.locator('[data-toolbar-item-id="orbit-3d"]')
  const cube = viewer.locator('.ml-viewcube-compass')
  const canvas = viewer.locator('#mlcad-canvas-host canvas')

  await expect(cube).toBeVisible()
  await orbitButton.click()
  await expect(orbitButton).toHaveAttribute('aria-label', '2D View')

  let state = success(await command(page, { type: 'get-state' }))
  const beforeWheel = state.camera.zoom
  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Canvas bounds unavailable')
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.wheel(0, -100)
  await expect
    .poll(() =>
      page.evaluate(
        previous =>
          window.bridgeMessages.some(
            message =>
              message.type === 'state-changed' &&
              message.state.camera.zoom !== previous
          ),
        beforeWheel
      )
    )
    .toBe(true)
  state = success(await command(page, { type: 'get-state' }))
  expect(state.camera.zoom).not.toBe(beforeWheel)

  const beforeZoom = state.camera.zoom
  const beforeZoomImage = await canvas.screenshot()
  state = success(await command(page, { type: 'zoom', mode: 'in' }))
  expect(state.camera.zoom).toBeGreaterThan(beforeZoom)
  expect((await canvas.screenshot()).equals(beforeZoomImage)).toBe(false)

  const beforeLayerZoom = state.camera.zoom
  state = success(await command(page, { type: 'zoom-layer', name: '0' }))
  expect(state.camera.zoom).toBeGreaterThan(beforeLayerZoom)
  expect(state.camera.centerX).toBeCloseTo(5)
  expect(state.camera.centerY).toBeCloseTo(5)

  await command(page, { type: 'set-navigation', mode: 'pan' })
  await expect(orbitButton).toHaveAttribute('aria-label', '2D View')
  state = success(
    await command(page, { type: 'set-navigation', mode: 'select' })
  )
  expect(state.navigation).toBe('select')
  await expect(orbitButton).toHaveAttribute('aria-label', '3D Orbit')

  await orbitButton.click()
  await command(page, { type: 'measure-mode', mode: 'distance' })
  await expect(viewer.locator('#mlcad-measure-overlays')).not.toBeHidden()
  await viewer.getByRole('button', { name: 'Got it' }).click()
  await command(page, { type: 'cancel' })
  await expect(orbitButton).toHaveAttribute('aria-label', '3D Orbit')

  await orbitButton.click()
  await command(page, { type: 'markup-mode', mode: 'arrow' })
  await expect(viewer.locator('#mlcad-markup-overlays')).not.toBeHidden()
  await command(page, { type: 'cancel' })
  await expect(orbitButton).toHaveAttribute('aria-label', '3D Orbit')

  await orbitButton.click()
  state = success(await command(page, { type: 'set-layout', id: 'paper' }))
  expect(state.activeLayoutId).toBe('paper')
  await expect(cube).toBeHidden()
  await expect(orbitButton).toBeDisabled()
  state = success(await command(page, { type: 'set-layout', id: 'model' }))
  expect(state.activeLayoutId).toBe('model')
  await expect(cube).toBeVisible()
  await expect(orbitButton).toHaveAttribute('aria-label', '3D Orbit')
})

test('host controls reuse viewer actions and leave drawing and file dialogs in the iframe', async ({
  page
}) => {
  await openHost(page)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('#mlcad-toolbar')).toBeHidden()
  await expect(viewer.locator('.ml-ui-shortcut-toolbar-shell')).toHaveCount(0)

  let state = success(
    await command(page, { type: 'set-layer', name: 'Walls', visible: false })
  )
  expect(state.layers.find(layer => layer.name === 'Walls')?.visible).toBe(
    false
  )
  await command(page, { type: 'layer-panel', open: true })
  await expect(viewer.locator('#mlcad-layer-drawer')).toBeVisible()
  await expect(
    viewer
      .locator('.mlcad-layer-item')
      .filter({ hasText: 'Walls' })
      .locator('input')
  ).not.toBeChecked()
  await command(page, { type: 'set-all-layers', visible: true })
  await expect(
    viewer
      .locator('.mlcad-layer-item')
      .filter({ hasText: 'Walls' })
      .locator('input')
  ).toBeChecked()

  await command(page, { type: 'measure-panel', open: true })
  const distanceFilter = viewer.locator('[data-measure-filter="distance"]')
  await distanceFilter.click()
  await expect(distanceFilter).toHaveAttribute('aria-pressed', 'true')
  await command(page, { type: 'measure-panel', open: false })

  for (const mode of [
    'distance',
    'continuous',
    'angle',
    'arc',
    'radius',
    'area',
    'coordinate'
  ] as const) {
    state = success(await command(page, { type: 'measure-mode', mode }))
    expect(state.measurement?.mode).toBe(mode)
    if (mode === 'distance') {
      await viewer.getByRole('button', { name: 'Got it' }).click()
    }
  }
  for (const mode of [
    'cloud',
    'rect',
    'circle',
    'callout',
    'arrow',
    'text',
    'stamp'
  ] as const) {
    state = success(await command(page, { type: 'markup-mode', mode }))
    expect(state.markup?.mode).toBe(mode)
    expect(state.measurement?.mode).toBeNull()
  }
  await command(page, { type: 'cancel' })
  state = success(
    await command(page, { type: 'set-navigation', mode: 'select' })
  )
  expect(state.navigation).toBe('select')
  const zoomBefore = state.camera.zoom
  state = success(await command(page, { type: 'zoom', mode: 'in' }))
  expect(state.camera.zoom).toBeGreaterThan(zoomBefore)

  state = success(await command(page, { type: 'set-theme', theme: 'light' }))
  expect(state.settings.theme).toBe('light')
  state = success(await command(page, { type: 'set-locale', locale: 'ja' }))
  expect(state.settings.locale).toBe('ja')
  state = success(await command(page, { type: 'polar-panel', open: true }))
  expect(state.settings.polarPanelOpen).toBe(true)
  await viewer.locator('#mlcad-polar-angles [data-polar-ang="45"]').click()
  await expect
    .poll(
      async () =>
        success(await command(page, { type: 'get-state' })).settings.polarAngle
    )
    .toBe(45)
  await command(page, { type: 'polar-panel', open: false })
  state = success(await command(page, { type: 'set-polar', angle: 45 }))
  expect(state.settings.polar).toBe(true)
  expect(state.settings.polarAngle).toBe(45)
  state = success(await command(page, { type: 'set-ortho', enabled: true }))
  expect(state.settings.ortho).toBe(true)
  expect(state.settings.polar).toBe(false)
  state = success(
    await command(page, { type: 'set-simulated-mouse', enabled: false })
  )
  expect(state.settings.simulatedMouse).toBe(false)
  const background = state.settings.backgroundSwapped
  state = success(await command(page, { type: 'toggle-background' }))
  expect(state.settings.backgroundSwapped).toBe(!background)

  const fileResponse = await command(page, { type: 'measure-import' })
  expect(fileResponse).toMatchObject({ ok: true, outcome: 'awaiting-user' })
  const dialog = viewer.locator('dialog[open]')
  await expect(dialog).toBeVisible()
  expect(await command(page, { type: 'markup-export' })).toMatchObject({
    ok: false,
    error: { code: 'busy' }
  })
  const chooser = page.waitForEvent('filechooser')
  await dialog.locator('button').first().click()
  await (await chooser).setFiles([])
  await expect(dialog).toHaveCount(0)
})

test('keeps host-controlled drawers usable at phone widths', async ({
  page
}) => {
  await openHost(page)
  await page.locator('#viewer').evaluate(frame => {
    frame.style.width = '390px'
  })
  const viewer = page.frameLocator('#viewer')
  await expect
    .poll(() => viewer.locator('#mlcad-root').evaluate(() => window.innerWidth))
    .toBe(390)

  await command(page, { type: 'layer-panel', open: true })
  const wallVisibility = viewer
    .locator('.mlcad-layer-item')
    .filter({ hasText: 'Walls' })
    .locator('input')
  await wallVisibility.uncheck()
  expect(
    success(await command(page, { type: 'get-state' })).layers.find(
      layer => layer.name === 'Walls'
    )?.visible
  ).toBe(false)

  await command(page, { type: 'markup-panel', open: true })
  const search = viewer.locator('.mlcad-review-search')
  await search.fill('note')
  await expect(search).toHaveValue('note')

  await command(page, { type: 'measure-panel', open: true })
  const distanceFilter = viewer.locator('[data-measure-filter="distance"]')
  await distanceFilter.click()
  await expect(distanceFilter).toHaveAttribute('aria-pressed', 'true')
})

test('lets users draw and hosts undo, redo, and erase the resulting markup', async ({
  page
}) => {
  await openHost(page)
  const viewer = page.frameLocator('#viewer')
  const canvas = viewer.locator('#mlcad-canvas-host canvas')
  await command(page, { type: 'markup-mode', mode: 'arrow' })
  await viewer.getByRole('button', { name: 'Got it' }).click()
  await canvas.click({ position: { x: 200, y: 200 }, timeout: 5000 })
  await canvas.click({ position: { x: 350, y: 300 }, timeout: 5000 })
  await command(page, { type: 'markup-panel', open: true })
  const rows = viewer.locator('#mlcad-review-drawer tr[data-markup-id]')
  await expect(rows).toHaveCount(1)
  expect(success(await command(page, { type: 'undo' })).history.canRedo).toBe(
    true
  )
  await expect(rows).toHaveCount(0)
  await command(page, { type: 'redo' })
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  expect(
    success(await command(page, { type: 'get-state' })).history.canErase
  ).toBe(true)
  const colorResponse = await command(page, { type: 'selection-color' })
  expect(colorResponse).toMatchObject({ ok: true, outcome: 'awaiting-user' })
  const colorDialog = viewer.locator('.ml-ui-aci-color-dialog')
  await expect(colorDialog).toBeVisible()
  await colorDialog.locator('.ml-ui-dialog-btn-secondary').click()
  await command(page, { type: 'erase' })
  await expect(rows).toHaveCount(0)

  await command(page, { type: 'markup-panel', open: false })
  await command(page, { type: 'measure-mode', mode: 'distance' })
  await canvas.click({ position: { x: 200, y: 200 }, timeout: 5000 })
  await canvas.click({ position: { x: 350, y: 300 }, timeout: 5000 })
  await command(page, { type: 'measure-panel', open: true })
  const measurements = viewer.locator(
    '#mlcad-measure-drawer tr[data-measure-id]'
  )
  await expect(measurements).toHaveCount(1)
  await command(page, { type: 'measure-clear' })
  await expect(measurements).toHaveCount(0)
})

test('rejects unauthorized origins and sibling windows without hiding viewer controls', async ({
  page
}) => {
  await page.goto(`${otherHostOrigin}/?viewer=measure.html`)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('#mlcad-toolbar .ml-ex-ui-toolbar')).toBeVisible()
  await hello(page)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.bridgeMessages)).toEqual([])
  await expect(viewer.locator('#mlcad-toolbar .ml-ex-ui-toolbar')).toBeVisible()

  await page.goto(`${hostOrigin}/?viewer=measure.html&toolbar=native`)
  await expect(viewer.locator('#mlcad-toolbar .ml-ex-ui-toolbar')).toBeVisible()
  await page.evaluate(
    ({ channel, version, origin }) =>
      new Promise<void>(resolve => {
        const sibling = document.createElement('iframe')
        sibling.id = 'sibling'
        const message = {
          channel,
          version,
          type: 'command',
          requestId: 'sibling',
          command: { type: 'set-layer', name: 'Walls', visible: false }
        }
        sibling.srcdoc = `<script>parent.frames[0].postMessage(${JSON.stringify(message)}, ${JSON.stringify(origin)})</script>`
        sibling.addEventListener('load', () => resolve(), { once: true })
        document.body.appendChild(sibling)
      }),
    {
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      origin: viewerOrigin
    }
  )
  await page.waitForTimeout(300)
  await hello(page)
  const state = success(await command(page, { type: 'get-state' }))
  expect(state.layers.find(layer => layer.name === 'Walls')?.visible).toBe(true)
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.some(
        message => message.type === 'result' && message.requestId === 'sibling'
      )
    )
  ).toBe(false)
})

test('reports changes made in native overlay controls to the host', async ({
  page
}) => {
  await page.goto(`${hostOrigin}/?viewer=measure.html&toolbar=native`)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('#mlcad-canvas-host canvas')).toBeVisible()
  await hello(page)
  await expect
    .poll(
      async () =>
        success(await command(page, { type: 'get-state' })).readiness.osnap
    )
    .toBe(true)
  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  await viewer.locator('#mlcad-settings-btn').click()
  await viewer.locator('[data-toolbar-item-id="theme"]').click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'state-changed' &&
            message.state.settings.theme === 'light'
        )
      )
    )
    .toBe(true)
})

test('reports canvas zoom changes to the host', async ({ page }) => {
  await openHost(page)
  const initial = success(await command(page, { type: 'get-state' })).camera
    .zoom
  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  await page
    .frameLocator('#viewer')
    .locator('#mlcad-canvas-host canvas')
    .hover()
  await page.mouse.wheel(0, -120)
  await expect
    .poll(() =>
      page.evaluate(
        initialZoom =>
          window.bridgeMessages.some(
            message =>
              message.type === 'state-changed' &&
              message.state.camera.zoom !== initialZoom
          ),
        initial
      )
    )
    .toBe(true)
})

test('honors view-only capability and keeps standalone exports unchanged', async ({
  page
}) => {
  await openHost(page, 'view.html')
  expect(
    await command(page, { type: 'measure-mode', mode: 'distance' })
  ).toMatchObject({
    ok: false,
    error: { code: 'unsupported' }
  })
  expect(
    await command(page, { type: 'set-layout', id: 'model' })
  ).toMatchObject({
    ok: false,
    error: { code: 'unsupported' }
  })

  await page.goto(`${viewerOrigin}/standalone.html?toolbar=host`)
  await expect(page.locator('#mlcad-toolbar .ml-ex-ui-toolbar')).toBeVisible()
  await expect(page.locator('.ml-ui-shortcut-toolbar-shell')).toBeVisible()
  await page.goto(`${viewerOrigin}/measure.html?toolbar=host`)
  await expect(page.locator('#mlcad-toolbar .ml-ex-ui-toolbar')).toBeVisible()
})

test('supports embedded packages and waits for multi-file layout loading', async ({
  page
}) => {
  await openHost(page, 'embedded.html')
  expect(
    success(await command(page, { type: 'get-state' })).activeLayoutId
  ).toBe('model')

  await openHost(page, 'multi/viewer.html')
  const request = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === paperChunkPath
  )
  const result = command(
    page,
    { type: 'set-layout', id: 'paper' },
    'slow-layout'
  )
  await request
  await page.waitForTimeout(150)
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.some(
        message =>
          message.type === 'result' && message.requestId === 'slow-layout'
      )
    )
  ).toBe(false)
  expect(success(await result).activeLayoutId).toBe('paper')
})

test('restores the previous layout after a failed package load', async ({
  page
}) => {
  await openHost(page, 'multi/viewer.html')
  failPaperChunk = true
  try {
    expect(
      await command(page, { type: 'set-layout', id: 'paper' })
    ).toMatchObject({
      ok: false,
      error: { code: 'operation-failed' }
    })
  } finally {
    failPaperChunk = false
  }
  let state = success(await command(page, { type: 'get-state' }))
  expect(state.activeLayoutId).toBe('model')
  expect(state.readiness.geometry).toBe(true)
  state = success(await command(page, { type: 'set-layout', id: 'paper' }))
  expect(state.activeLayoutId).toBe('paper')
})

test('reports failed geometry when layout rollback also fails', async ({
  page
}) => {
  await openHost(page, 'multi/viewer.html')
  expect(
    success(await command(page, { type: 'set-layout', id: 'paper' }))
      .activeLayoutId
  ).toBe('paper')
  failModelChunk = true
  failPaperChunk = true
  try {
    const failedRecovery = page.waitForResponse(
      response =>
        new URL(response.url()).pathname === paperChunkPath &&
        response.status() === 503,
      { timeout: 5000 }
    )
    expect(
      await command(page, { type: 'set-layout', id: 'model' })
    ).toMatchObject({ ok: false, error: { code: 'operation-failed' } })
    await failedRecovery
    expect(
      success(await command(page, { type: 'get-state' })).readiness.geometry
    ).toBe(false)
    expect(
      await command(page, {
        type: 'set-camera',
        centerX: 0,
        centerY: 0,
        zoom: 1
      })
    ).toMatchObject({
      ok: false,
      error: { code: 'not-ready' }
    })
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'failed',
        failure: 'geometry'
      })
  } finally {
    failModelChunk = false
    failPaperChunk = false
  }
})

test('does not report OSNAP readiness when a switched layout fails to load it', async ({
  page
}) => {
  await openHost(page, 'layout-osnap-failure/viewer.html')
  expect(
    await command(page, { type: 'set-layout', id: 'paper' })
  ).toMatchObject({ ok: false, error: { code: 'operation-failed' } })
  const state = success(await command(page, { type: 'get-state' }))
  expect(state.activeLayoutId).toBe('paper')
  expect(state.readiness).toEqual({ geometry: true, osnap: false })
})

test('does not switch layouts while initial OSNAP indexing is running', async ({
  page
}) => {
  const osnapRequest = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === delayedOsnapPath
  )
  await page.goto(`${hostOrigin}/?viewer=slow/viewer.html`)
  await osnapRequest
  await hello(page)
  const state = success(await command(page, { type: 'get-state' }))
  expect(state.readiness).toEqual({ geometry: true, osnap: false })
  expect(
    await command(page, { type: 'set-layout', id: 'paper' })
  ).toMatchObject({
    ok: false,
    error: { code: 'not-ready' }
  })
  await expect
    .poll(
      async () =>
        success(await command(page, { type: 'get-state' })).readiness.osnap
    )
    .toBe(true)
  expect(
    success(await command(page, { type: 'set-layout', id: 'paper' }))
      .activeLayoutId
  ).toBe('paper')
})

test('exposes only the lifecycle gate before a protected viewer is unlocked', async ({
  page
}) => {
  await page.goto(`${hostOrigin}/?viewer=protected.html`)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('#mlcad-access-password')).toBeVisible()
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'password'
    })
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.some(
        message => message.type === 'ready' || message.type === 'result'
      )
    )
  ).toBe(false)
  await viewer.locator('#mlcad-access-password').fill('incorrect')
  await viewer
    .locator('#mlcad-access-form')
    .locator('button[type="submit"]')
    .click()
  await expect(viewer.locator('#mlcad-access-error')).toBeVisible()
  expect(await lifecycle(page)).toMatchObject({
    stage: 'access-gate',
    gate: 'password'
  })
  await viewer.locator('#mlcad-access-password').fill('bridge-test-password')
  await viewer
    .locator('#mlcad-access-form')
    .locator('button[type="submit"]')
    .click()
  await expect(viewer.locator('#mlcad-canvas-host canvas')).toBeVisible()
  await hello(page)
  await expect
    .poll(
      async () =>
        success(await command(page, { type: 'get-state' })).readiness.geometry
    )
    .toBe(true)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'initial-scene-ready',
      gate: null,
      failure: null
    })
})

test('reports initial scene readiness only after progressive geometry is rendered', async ({
  page
}) => {
  const request = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === delayedInitialChunkPath
  )
  try {
    await page.goto(`${hostOrigin}/?viewer=progress/viewer.html`)
    await request
    await expect.poll(() => releaseDelayedChunk !== null).toBe(true)
    await hello(page)
    await expect
      .poll(() => lifecycle(page), { timeout: 5000 })
      .toMatchObject({
        stage: 'command-ready',
        gate: null,
        failure: null
      })
    expect(
      success(await command(page, { type: 'get-state' })).readiness.geometry
    ).toBe(false)
    expect(
      await page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'lifecycle' &&
            message.state.stage === 'initial-scene-ready'
        )
      )
    ).toBe(false)

    releaseDelayedChunk?.()
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'initial-scene-ready'
      })
    const screenshot = await page
      .frameLocator('#viewer')
      .locator('#mlcad-canvas-host canvas')
      .screenshot()
    const litPixels = await page.evaluate(
      async dataUrl => {
        const image = new Image()
        image.src = dataUrl
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Cannot inspect the rendered canvas')
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(
          0,
          0,
          image.width,
          image.height
        ).data
        let count = 0
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index]! + pixels[index + 1]! + pixels[index + 2]! > 100) {
            count++
          }
        }
        return count
      },
      `data:image/png;base64,${screenshot.toString('base64')}`
    )
    expect(litPixels).toBeGreaterThan(20)

    await page.evaluate(() => {
      window.bridgeMessages.length = 0
    })
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'initial-scene-ready'
      })
  } finally {
    releaseDelayedChunk?.()
  }
})

test('reports an empty drawing as ready after rendering its empty scene', async ({
  page
}) => {
  for (const viewer of ['empty.html', 'empty-package/viewer.html']) {
    await page.goto(`${hostOrigin}/?viewer=${viewer}`)
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'initial-scene-ready',
        gate: null,
        failure: null
      })
    await expect(
      page.frameLocator('#viewer').locator('#mlcad-canvas-host canvas')
    ).toBeVisible()
  }
})

test('waits for model geometry required by the initial paper viewport', async ({
  page
}) => {
  const request = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === delayedViewportModelPath
  )
  try {
    await page.goto(`${hostOrigin}/?viewer=viewport/viewer.html`)
    await request
    await expect.poll(() => releaseViewportModel !== null).toBe(true)
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'command-ready'
      })
    const state = success(await command(page, { type: 'get-state' }))
    expect(state.activeLayoutId).toBe('paper')
    expect(state.readiness.geometry).toBe(false)
    releaseViewportModel?.()
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'initial-scene-ready'
      })
  } finally {
    releaseViewportModel?.()
  }
})

test('reports startup and partial geometry failures without a success signal', async ({
  page
}) => {
  await page.goto(`${hostOrigin}/?viewer=no-layout.html`)
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'failed',
      failure: 'startup'
    })
  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'failed',
      failure: 'startup'
    })

  const request = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === failedInitialChunkPath
  )
  try {
    await page.goto(`${hostOrigin}/?viewer=failure/viewer.html`)
    await request
    await expect.poll(() => releaseFailedChunk !== null).toBe(true)
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'command-ready'
      })
    releaseFailedChunk?.()
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'failed',
        failure: 'geometry'
      })
    expect(
      await page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'lifecycle' &&
            message.state.stage === 'initial-scene-ready'
        )
      )
    ).toBe(false)
    await page.evaluate(() => {
      window.bridgeMessages.length = 0
    })
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'failed',
        failure: 'geometry'
      })
  } finally {
    releaseFailedChunk?.()
  }

  await page.goto(`${hostOrigin}/?viewer=multi/viewer.html`)
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'initial-scene-ready'
    })
})

test('rejects missing geometry references and mismatched layout payloads', async ({
  page
}) => {
  for (const viewer of [
    'bad-ref/viewer.html',
    'bad-layout/viewer.html',
    'bad-content/viewer.html'
  ]) {
    await page.goto(`${hostOrigin}/?viewer=${viewer}`)
    await hello(page)
    await expect
      .poll(() => lifecycle(page), { timeout: 5000 })
      .toMatchObject({
        stage: 'failed',
        failure: 'geometry'
      })
    expect(
      await page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'lifecycle' &&
            message.state.stage === 'initial-scene-ready'
        )
      )
    ).toBe(false)
  }
})

test('reports expiry before opening', async ({ page }) => {
  await page.goto(`${hostOrigin}/?viewer=expired.html`)
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'expired'
    })
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.some(
        message =>
          message.type === 'lifecycle' &&
          message.state.stage === 'initial-scene-ready'
      )
    )
  ).toBe(false)
})

test('reports the package source gate and a successful retry', async ({
  page
}) => {
  await page.goto(`${hostOrigin}/?viewer=missing/viewer.html`)
  const viewer = page.frameLocator('#viewer')
  await expect(viewer.locator('#mlcad-package-url')).toBeVisible()
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'package-source'
    })
  await viewer
    .locator('#mlcad-package-url')
    .fill(`${viewerOrigin}/missing.json`)
  await viewer.locator('#mlcad-package-url-form button[type="submit"]').click()
  await expect(viewer.locator('#mlcad-package-url')).toBeVisible()
  expect(await lifecycle(page)).toMatchObject({
    stage: 'access-gate',
    gate: 'package-source'
  })
  await viewer
    .locator('#mlcad-package-url')
    .fill(`${viewerOrigin}/multi/drawing.acex.json`)
  await viewer.locator('#mlcad-package-url-form button[type="submit"]').click()
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'initial-scene-ready',
      gate: null,
      failure: null
    })
})

test('reports a password lock and allows retry after reload', async ({
  page
}) => {
  await page.goto(`${hostOrigin}/?viewer=protected.html`)
  const viewer = page.frameLocator('#viewer')
  for (let attempt = 0; attempt < 3; attempt++) {
    await viewer.locator('#mlcad-access-password').fill('incorrect')
    await viewer.locator('#mlcad-access-form button[type="submit"]').click()
    if (attempt < 2) {
      await expect(viewer.locator('#mlcad-access-error')).toBeVisible()
    }
  }
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'locked'
    })
  await page.reload()
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'password'
    })
})

test('reports expiry while the password gate is open', async ({ page }) => {
  const protectedSnapshot = await acexHtmlProtectEncodedSnapshot(
    acexHtmlEncodeSnapshot(snapshot()),
    { expiresAt: Date.now() + 10_000, password: 'bridge-test-password' }
  )
  files.set('/password-expiry.html', {
    contentType: 'text/html',
    body: acexHtmlPackHtml(snapshot(), {
      viewerRuntime,
      hostBridge: { parentOrigin: hostOrigin },
      encoded: protectedSnapshot.encoded,
      accessManifest: protectedSnapshot.manifest
    })
  })
  await page.goto(`${hostOrigin}/?viewer=password-expiry.html`)
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'password'
    })
  await expect
    .poll(() => lifecycle(page), { timeout: 15_000 })
    .toMatchObject({ stage: 'access-gate', gate: 'expired' })
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.some(
        message =>
          message.type === 'lifecycle' &&
          message.state.stage === 'initial-scene-ready'
      )
    )
  ).toBe(false)
})

test('reports an OSNAP failure separately after the initial scene', async ({
  page
}) => {
  const request = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === failedOsnapPath
  )
  try {
    await page.goto(`${hostOrigin}/?viewer=osnap-failure/viewer.html`)
    await request
    await expect.poll(() => releaseFailedOsnap !== null).toBe(true)
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'initial-scene-ready'
      })
    expect(
      success(await command(page, { type: 'get-state' })).readiness
    ).toEqual({ geometry: true, osnap: false })
    releaseFailedOsnap?.()
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'failed',
        failure: 'osnap'
      })
    await page.evaluate(() => {
      window.bridgeMessages.length = 0
    })
    await hello(page)
    await expect
      .poll(() => lifecycle(page))
      .toMatchObject({
        stage: 'failed',
        failure: 'osnap'
      })
  } finally {
    releaseFailedOsnap?.()
  }
})

test('reports invalid OSNAP chunk references instead of snap readiness', async ({
  page
}) => {
  for (const viewer of [
    'bad-osnap-ref/viewer.html',
    'bad-osnap-layout/viewer.html'
  ]) {
    await page.goto(`${hostOrigin}/?viewer=${viewer}`)
    await hello(page)
    await expect
      .poll(() => lifecycle(page), { timeout: 5000 })
      .toMatchObject({
        stage: 'failed',
        failure: 'osnap'
      })
  }
})

test('initial scene readiness does not wait for OSNAP or texture decoding', async ({
  page
}) => {
  const osnapRequest = page.waitForRequest(
    candidate => new URL(candidate.url()).pathname === delayedOsnapPath
  )
  await page.goto(`${hostOrigin}/?viewer=slow/viewer.html`)
  await osnapRequest
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'initial-scene-ready'
    })
  expect(success(await command(page, { type: 'get-state' })).readiness).toEqual(
    {
      geometry: true,
      osnap: false
    }
  )

  await page.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'src'
    )
    if (!descriptor?.set) throw new Error('Missing image src setter')
    const setSrc = descriptor.set
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...descriptor,
      set(value: string) {
        if (!value.startsWith('blob:')) {
          setSrc.call(this, value)
          return
        }
        window.pendingTestTexture = true
        window.releaseTestTexture = () => {
          setSrc.call(this, value)
          window.pendingTestTexture = false
        }
      }
    })
  })
  await page.goto(`${hostOrigin}/?viewer=textured.html`)
  const viewer = page.frameLocator('#viewer')
  await expect
    .poll(() =>
      viewer.locator('body').evaluate(() => window.pendingTestTexture)
    )
    .toBe(true)
  await hello(page)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'initial-scene-ready'
    })
  expect(
    await viewer.locator('body').evaluate(() => window.pendingTestTexture)
  ).toBe(true)
  await viewer.locator('body').evaluate(() => window.releaseTestTexture?.())
})

test('blocks commands after an open viewer expires', async ({ page }) => {
  const expiresAt = Date.now() + 8000
  files.set('/expiring.html', {
    contentType: 'text/html',
    body: acexHtmlPackHtml(snapshot(), {
      viewerRuntime,
      hostBridge: { parentOrigin: hostOrigin },
      accessManifest: acexHtmlBuildAccessManifest({ expiresAt })
    })
  })
  await openHost(page, 'expiring.html')
  expect(await command(page, { type: 'markup-export' })).toMatchObject({
    ok: true,
    outcome: 'awaiting-user'
  })
  const dialog = page.frameLocator('#viewer').locator('dialog[open]')
  await expect(dialog).toBeVisible()
  await page.waitForTimeout(Math.max(0, expiresAt - Date.now() + 100))
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({
      stage: 'access-gate',
      gate: 'expired'
    })
  expect(await command(page, { type: 'get-state' })).toMatchObject({
    ok: false,
    error: { code: 'access-blocked' }
  })
})

test('host controls orbit and each toolbar without resetting the view', async ({
  page
}) => {
  await openHost(page, 'orbit.html')
  const viewer = page.frameLocator('#viewer')
  const cube = viewer.locator('.ml-viewcube-compass')
  const main = viewer.locator('#mlcad-toolbar')
  const shortcut = viewer.locator('.ml-ui-shortcut-toolbar-shell')
  let state = success(await command(page, { type: 'get-state' }))
  expect(state.orbit).toEqual({ available: true, active: false })
  expect(state.chrome).toEqual({
    mainToolbar: false,
    shortcutToolbar: false,
    viewCube: { requested: true, effective: true }
  })

  state = success(await command(page, { type: 'set-orbit', enabled: true }))
  expect(state.orbit.active).toBe(true)
  const orbitCamera = state.camera
  state = success(await command(page, { type: 'set-orbit', enabled: true }))
  expect(state.camera).toEqual(orbitCamera)
  state = success(
    await command(page, {
      type: 'set-chrome',
      target: 'viewcube',
      visible: false
    })
  )
  expect(state.orbit.active).toBe(true)
  expect(state.camera).toEqual(orbitCamera)
  expect(state.chrome.viewCube).toEqual({ requested: false, effective: false })
  await expect(cube).toBeHidden()

  const canvas = viewer.locator('#mlcad-canvas-host canvas')
  const beforeOrbit = await canvas.screenshot()
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('Canvas bounds unavailable')
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 80, y - 40, { steps: 8 })
  await page.mouse.up({ button: 'right' })
  expect((await canvas.screenshot()).equals(beforeOrbit)).toBe(false)

  state = success(
    await command(page, {
      type: 'set-chrome',
      target: 'shortcut-toolbar',
      visible: true
    })
  )
  expect(state.chrome.mainToolbar).toBe(false)
  await expect(main).toBeHidden()
  await expect(shortcut).toBeVisible()
  state = success(
    await command(page, {
      type: 'set-chrome',
      target: 'main-toolbar',
      visible: true
    })
  )
  expect(state.chrome.shortcutToolbar).toBe(true)
  await expect(main).toBeVisible()
  await expect(shortcut).toBeVisible()
  await command(page, {
    type: 'set-chrome',
    target: 'shortcut-toolbar',
    visible: false
  })
  await expect(shortcut).toHaveCount(0)
  await expect(main).toBeVisible()

  await page.evaluate(() => {
    window.bridgeMessages.length = 0
  })
  await viewer.locator('[data-toolbar-item-id="settings"]').click()
  const cubeToggle = viewer.locator('[data-toolbar-item-id="viewcube-compass"]')
  await expect(cubeToggle).toHaveAttribute('aria-pressed', 'false')
  await cubeToggle.focus()
  await page.keyboard.press('Enter')
  await expect(cube).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.bridgeMessages.some(
          message =>
            message.type === 'state-changed' &&
            message.state.chrome.viewCube.requested
        )
      )
    )
    .toBe(true)

  state = success(await command(page, { type: 'set-layout', id: 'paper' }))
  expect(state.orbit).toEqual({ available: false, active: false })
  expect(state.chrome.viewCube).toEqual({ requested: true, effective: false })
  expect(
    await command(page, { type: 'set-orbit', enabled: true })
  ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
  state = success(await command(page, { type: 'set-layout', id: 'model' }))
  expect(state.chrome.viewCube).toEqual({ requested: true, effective: true })
})

test('rejects 3D controls for 2D-only exports', async ({ page }) => {
  await openHost(page, 'measure.html')
  const state = success(await command(page, { type: 'get-state' }))
  expect(state.orbit).toEqual({ available: false, active: false })
  expect(
    await command(page, { type: 'set-orbit', enabled: true })
  ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
  expect(
    await command(page, {
      type: 'set-chrome',
      target: 'viewcube',
      visible: true
    })
  ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
})

test('applies reciprocal zoom steps in 2D and 3D', async ({ page }) => {
  await openHost(page, 'orbit.html')
  let state = success(await command(page, { type: 'get-state' }))
  const initial2D = state.camera.zoom
  state = success(await command(page, { type: 'zoom', mode: 'in', step: 1.25 }))
  expect(state.camera.zoom).toBeCloseTo(initial2D * 1.25)
  state = success(
    await command(page, { type: 'zoom', mode: 'out', step: 1.25 })
  )
  expect(state.camera.zoom).toBeCloseTo(initial2D)
  state = success(await command(page, { type: 'zoom', mode: 'in' }))
  expect(state.camera.zoom).toBeCloseTo(initial2D * 1.2)

  state = success(await command(page, { type: 'set-orbit', enabled: true }))
  const initial3D = state.camera.zoom
  state = success(await command(page, { type: 'zoom', mode: 'in', step: 1.25 }))
  expect(state.camera.zoom).toBeCloseTo(initial3D * 1.25)
  state = success(
    await command(page, { type: 'zoom', mode: 'out', step: 1.25 })
  )
  expect(state.camera.zoom).toBeCloseTo(initial3D)
})

async function cursorMessages(page: Page): Promise<AcExHtmlHostCursor[]> {
  return page.evaluate(() =>
    window.bridgeMessages.flatMap(message =>
      message.type === 'cursor' ? [message.cursor] : []
    )
  )
}

async function cameraMessages(page: Page): Promise<AcExHtmlHostCameraReport[]> {
  return page.evaluate(() =>
    window.bridgeMessages.flatMap(message =>
      message.type === 'camera' ? [message.camera] : []
    )
  )
}

async function canvasBounds(page: Page) {
  const bounds = await page
    .frameLocator('#viewer')
    .locator('#mlcad-canvas-host canvas')
    .boundingBox()
  if (!bounds) throw new Error('Canvas bounds unavailable')
  return bounds
}

// The 2D camera frustum is 800 units tall (ACEX_CAMERA_FRUSTUM = 400 either
// side of the center), so one drawing unit spans `zoom * height / 800` CSS
// pixels around the camera center.
function expectedCursor(
  state: AcExHtmlHostState,
  bounds: { x: number; y: number; width: number; height: number },
  pageX: number,
  pageY: number
) {
  const { centerX, centerY, zoom } = state.camera
  const pixelsPerUnit = (zoom * bounds.height) / 800
  return {
    x: centerX + (pageX - bounds.x - bounds.width / 2) / pixelsPerUnit,
    y: centerY - (pageY - bounds.y - bounds.height / 2) / pixelsPerUnit
  }
}

async function expectLatestCursor(
  page: Page,
  expected: { x: number; y: number }
) {
  await expect
    .poll(async () => (await cursorMessages(page)).at(-1)?.x ?? NaN, {
      message: 'latest cursor x'
    })
    .toBeCloseTo(expected.x, 0)
  const latest = (await cursorMessages(page)).at(-1)
  expect(latest?.y).toBeCloseTo(expected.y, 0)
  return latest
}

test('reports cursor coordinates only while enabled and clears off the canvas', async ({
  page
}) => {
  await openHost(page)
  const bounds = await canvasBounds(page)
  const inside = {
    x: bounds.x + bounds.width * 0.7,
    y: bounds.y + bounds.height * 0.4
  }

  await page.mouse.move(inside.x - 20, inside.y - 20)
  await page.mouse.move(inside.x, inside.y)
  await page.waitForTimeout(200)
  expect(await cursorMessages(page)).toEqual([])

  const enabled = await command(page, {
    type: 'set-cursor-reporting',
    enabled: true
  })
  success(enabled)
  expect(await cursorMessages(page)).toEqual([])

  await page.mouse.move(inside.x - 30, inside.y - 10)
  await page.mouse.move(inside.x, inside.y, { steps: 25 })
  // Read the camera after the pointer settles: the initial fit may still move it.
  const state = success(await command(page, { type: 'get-state' }))
  const reported = await expectLatestCursor(
    page,
    expectedCursor(state, bounds, inside.x, inside.y)
  )
  expect(reported?.z).toBe(0)
  const stream = await cursorMessages(page)
  expect(stream.length).toBeLessThanOrEqual(27)
  for (let i = 1; i < stream.length; i++) {
    expect(stream[i]).not.toEqual(stream[i - 1])
  }

  await page.mouse.move(2, 2)
  await expect.poll(async () => (await cursorMessages(page)).at(-1)).toBeNull()

  await page.mouse.move(inside.x, inside.y)
  await expectLatestCursor(
    page,
    expectedCursor(state, bounds, inside.x, inside.y)
  )
  success(await command(page, { type: 'set-cursor-reporting', enabled: false }))
  await expect.poll(async () => (await cursorMessages(page)).at(-1)).toBeNull()
  const afterDisable = (await cursorMessages(page)).length
  await page.mouse.move(inside.x - 40, inside.y + 30, { steps: 5 })
  await page.waitForTimeout(200)
  expect((await cursorMessages(page)).length).toBe(afterDisable)
})

test('follows the view when it changes under a stationary pointer', async ({
  page
}) => {
  await openHost(page)
  const bounds = await canvasBounds(page)
  const x = bounds.x + bounds.width * 0.3
  const y = bounds.y + bounds.height * 0.6
  success(await command(page, { type: 'set-cursor-reporting', enabled: true }))
  await page.mouse.move(x, y)
  let state = success(await command(page, { type: 'get-state' }))
  const before = await expectLatestCursor(
    page,
    expectedCursor(state, bounds, x, y)
  )
  state = success(await command(page, { type: 'zoom', mode: 'in', step: 2 }))
  const after = await expectLatestCursor(
    page,
    expectedCursor(state, bounds, x, y)
  )
  expect(after).not.toEqual(before)
})

test('reports the 2D camera transform on change and stops when disabled', async ({
  page
}) => {
  await openHost(page)
  expect(await cameraMessages(page)).toEqual([])
  const bounds = await canvasBounds(page)
  const enabled = success(
    await command(page, { type: 'set-camera-reporting', enabled: true })
  )
  expect(enabled.features).toContain('camera-reporting')
  await expect.poll(async () => (await cameraMessages(page)).length).toBe(1)

  const initialReport = (await cameraMessages(page)).at(-1)!
  expect(initialReport.mode).toBe('2d')
  expect(initialReport.layoutId).toBe('model')
  expect(initialReport.frame).toBe(1)
  expect(initialReport.worldToClip).toBeNull()
  expect(initialReport.viewport.width).toBeCloseTo(bounds.width)
  expect(initialReport.viewport.height).toBeCloseTo(bounds.height)
  expect(initialReport.viewport.devicePixelRatio).toBe(
    await page
      .frameLocator('#viewer')
      .locator('body')
      .evaluate(() => window.devicePixelRatio)
  )
  expect(Number.isFinite(initialReport.sentAt)).toBe(true)
  const state = success(await command(page, { type: 'get-state' }))
  expect(initialReport.centerX).toBe(state.camera.centerX)
  expect(initialReport.centerY).toBe(state.camera.centerY)
  expect(initialReport.zoom).toBe(state.camera.zoom)

  const [a, b, c, d, e, f] = initialReport.worldToCss!
  const pixelsPerUnit = initialReport.pixelsPerUnit!
  const drawingPoint = { x: 25, y: 75 }
  expect(a * drawingPoint.x + c * drawingPoint.y + e).toBeCloseTo(
    (drawingPoint.x - state.camera.centerX) * pixelsPerUnit + bounds.width / 2
  )
  expect(b * drawingPoint.x + d * drawingPoint.y + f).toBeCloseTo(
    (state.camera.centerY - drawingPoint.y) * pixelsPerUnit + bounds.height / 2
  )

  const beforeDrag = (await cameraMessages(page)).at(-1)!
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.down({ button: 'left' })
  await page.mouse.move(
    bounds.x + bounds.width / 2 + 40,
    bounds.y + bounds.height / 2 + 20,
    { steps: 5 }
  )
  await page.mouse.up({ button: 'left' })
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.centerX)
    .not.toBe(beforeDrag.centerX)
  const afterDrag = (await cameraMessages(page)).at(-1)!

  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.wheel(0, -100)
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.zoom)
    .not.toBe(afterDrag.zoom)

  const changed = success(
    await command(page, {
      type: 'set-camera',
      centerX: 15,
      centerY: -10,
      zoom: 2
    })
  )
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.centerX)
    .toBe(changed.camera.centerX)
  const changedReport = (await cameraMessages(page)).at(-1)!
  expect(changedReport.frame).toBeGreaterThan(initialReport.frame)
  await expect
    .poll(() =>
      page.evaluate(
        frame =>
          window.cameraReportFrameObservations.some(
            observation => observation.frame === frame
          ),
        changedReport.frame
      )
    )
    .toBe(true)
  const reportFrame = await page.evaluate(
    frame =>
      window.cameraReportFrameObservations.find(
        observation => observation.frame === frame
      )?.hostFrame ?? -1,
    changedReport.frame
  )
  const commandFrame = await page.evaluate(
    () => window.lastCameraCommandFrame ?? -1
  )
  const observedLag = reportFrame - commandFrame
  expect(observedLag).toBeLessThanOrEqual(3)

  await command(page, { type: 'set-layout', id: 'paper' })
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.layoutId)
    .toBe('paper')

  const iframe = page.locator('#viewer')
  const previousWidth = (await cameraMessages(page)).at(-1)!.viewport.width
  await iframe.evaluate(element => {
    const frame = element as HTMLIFrameElement
    frame.style.width = '640px'
  })
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.viewport.width)
    .not.toBe(previousWidth)

  const count = (await cameraMessages(page)).length
  success(await command(page, { type: 'set-camera-reporting', enabled: false }))
  await command(page, {
    type: 'set-camera',
    centerX: 20,
    centerY: -10,
    zoom: 2
  })
  await page.waitForTimeout(100)
  expect(await cameraMessages(page)).toHaveLength(count)
})

test('reports orbit mode with a 3D world-to-clip matrix', async ({ page }) => {
  await openHost(page, 'orbit.html')
  success(await command(page, { type: 'set-camera-reporting', enabled: true }))
  success(await command(page, { type: 'set-orbit', enabled: true }))
  await expect
    .poll(async () => (await cameraMessages(page)).at(-1)?.mode)
    .toBe('orbit')
  expect((await cameraMessages(page)).at(-1)).toMatchObject({
    pixelsPerUnit: null,
    worldToCss: null
  })
  expect((await cameraMessages(page)).at(-1)?.worldToClip).toHaveLength(16)
})

test('reports paper-layout coordinates in the active layout space', async ({
  page
}) => {
  await openHost(page)
  const bounds = await canvasBounds(page)
  // Off center, so the layout's own scale is part of the expected position.
  const x = bounds.x + bounds.width * 0.8
  const y = bounds.y + bounds.height * 0.3
  success(await command(page, { type: 'set-cursor-reporting', enabled: true }))
  await page.mouse.move(x - 5, y - 5)
  await page.mouse.move(x, y)
  const model = await expectLatestCursor(
    page,
    expectedCursor(
      success(await command(page, { type: 'get-state' })),
      bounds,
      x,
      y
    )
  )

  const state = success(
    await command(page, { type: 'set-layout', id: 'paper' })
  )
  expect(state.layouts.find(l => l.id === state.activeLayoutId)).toMatchObject({
    isModelSpace: false
  })
  await page.mouse.move(x + 1, y + 1)
  await page.mouse.move(x, y)
  const paper = await expectLatestCursor(
    page,
    expectedCursor(state, bounds, x, y)
  )
  expect(paper?.z).toBe(0)
  expect(model?.z).toBe(0)
})

test('reports no depth in 3D orbit and recovers in 2D', async ({ page }) => {
  await openHost(page, 'orbit.html')
  const bounds = await canvasBounds(page)
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  success(await command(page, { type: 'set-cursor-reporting', enabled: true }))
  success(await command(page, { type: 'set-orbit', enabled: true }))
  await page.mouse.move(x - 10, y - 10)
  await page.mouse.move(x, y)
  await expect
    .poll(async () => (await cursorMessages(page)).at(-1)?.z)
    .toBeNull()
  const first = (await cursorMessages(page)).at(-1)
  expect(Number.isFinite(first?.x)).toBe(true)
  expect(Number.isFinite(first?.y)).toBe(true)

  await page.mouse.move(x + 60, y)
  await expect
    .poll(async () => (await cursorMessages(page)).at(-1)?.x)
    .not.toBe(first?.x)
  expect((await cursorMessages(page)).at(-1)?.z).toBeNull()

  const state = success(
    await command(page, { type: 'set-orbit', enabled: false })
  )
  await page.mouse.move(x + 1, y + 1)
  await page.mouse.move(x, y)
  const latest = await expectLatestCursor(
    page,
    expectedCursor(state, bounds, x, y)
  )
  expect(latest?.z).toBe(0)
})

test('rejects a malformed cursor reporting command', async ({ page }) => {
  await openHost(page)
  const response = await command(page, {
    type: 'set-cursor-reporting',
    enabled: 'yes'
  } as unknown as AcExHtmlHostCommand)
  expect(response).toMatchObject({
    ok: false,
    error: { code: 'invalid-command' }
  })
  await page.mouse.move(100, 100)
  await page.waitForTimeout(200)
  expect(await cursorMessages(page)).toEqual([])
})

async function checkRgbBackgrounds(page: Page) {
  await openHost(page, 'space.html')
  const canvas = page
    .frameLocator('#viewer')
    .locator('#mlcad-canvas-host canvas')
  const pixels = async () => {
    const image = (await canvas.screenshot({ scale: 'css' })).toString('base64')
    return page.evaluate(async source => {
      const picture = new Image()
      picture.src = `data:image/png;base64,${source}`
      await picture.decode()
      const probe = document.createElement('canvas')
      probe.width = picture.width
      probe.height = picture.height
      const context = probe.getContext('2d')
      if (!context) throw new Error('Canvas context unavailable')
      context.drawImage(picture, 0, 0)
      const data = context.getImageData(0, 0, probe.width, probe.height).data
      let black = 0
      let white = 0
      const corner = [data[0]!, data[1]!, data[2]!]
      // Resampling thin lines can blend their colors with the background.
      for (let i = 0; i < data.length; i += 4) {
        if (
          data[i]! < corner[0]! - 40 &&
          data[i + 1]! < corner[1]! - 40 &&
          data[i + 2]! < corner[2]! - 40
        )
          black++
        if (
          data[i]! > corner[0]! + 40 &&
          data[i + 1]! > corner[1]! + 40 &&
          data[i + 2]! > corner[2]! + 40
        )
          white++
      }
      return { black, white, corner }
    }, image)
  }
  const expectInk = async (background: number[], ink: 'black' | 'white') => {
    await expect
      .poll(async () => {
        const result = await pixels()
        return result.corner.every((value, i) => value === background[i])
          ? result[ink]
          : 0
      })
      .toBeGreaterThan(10)
  }
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({ stage: 'initial-scene-ready', failure: null })
  let state = success(
    await command(page, { type: 'set-background', color: '#000000' })
  )
  expect(state.settings.backgroundColor).toBe('#000000')
  await expectInk([0, 0, 0], 'white')
  success(await command(page, { type: 'set-layer', name: '0', visible: false }))
  await expect.poll(async () => (await pixels()).white).toBe(0)
  success(await command(page, { type: 'set-layer', name: '0', visible: true }))
  await expectInk([0, 0, 0], 'white')

  state = success(
    await command(page, { type: 'set-background', color: '#FFFFFF' })
  )
  expect(state.settings.backgroundColor).toBe('#FFFFFF')
  await expectInk([255, 255, 255], 'black')

  state = success(
    await command(page, { type: 'set-background', color: '#808080' })
  )
  expect(state.settings.backgroundColor).toBe('#808080')
  await expectInk([128, 128, 128], 'black')

  state = success(await command(page, { type: 'set-layout', id: 'paper' }))
  expect(state.settings.backgroundColor).toBe('#808080')
  await expectInk([128, 128, 128], 'black')
  state = success(await command(page, { type: 'set-background', color: null }))
  expect(state.settings.backgroundOverride).toBeNull()
  expect(state.settings.backgroundColor).toBe('#FFFFFF')
  state = success(await command(page, { type: 'toggle-background' }))
  expect(state.settings.backgroundColor).toBe('#000000')
  state = success(
    await command(page, { type: 'set-background', color: '#193F7A' })
  )
  expect(state.settings.backgroundColor).toBe('#193F7A')
  expect(state.settings.backgroundOverride).toBe('#193F7A')
  await expectInk([25, 63, 122], 'white')
  state = success(await command(page, { type: 'toggle-background' }))
  expect(state.settings.backgroundOverride).toBe('#E6C085')
  expect(state.settings.backgroundColor).toBe('#E6C085')
  await expectInk([230, 192, 133], 'black')
  state = success(await command(page, { type: 'toggle-background' }))
  expect(state.settings.backgroundOverride).toBe('#193F7A')
  expect(state.settings.backgroundColor).toBe('#193F7A')
  await expectInk([25, 63, 122], 'white')

  await openHost(page, 'multi/viewer.html')
  await expect
    .poll(() => lifecycle(page))
    .toMatchObject({ stage: 'initial-scene-ready', failure: null })
  await command(page, { type: 'set-background', color: '#808080' })
  state = success(await command(page, { type: 'set-layout', id: 'paper' }))
  expect(state.settings.backgroundColor).toBe('#808080')
  await expectInk([128, 128, 128], 'black')
}

test('RGB backgrounds preserve contrasting ink across layouts and chunks', async ({
  page
}) => {
  await checkRgbBackgrounds(page)
})

test.describe('high-DPI', () => {
  test.use({ deviceScaleFactor: 2 })
  test('RGB backgrounds preserve contrasting ink across layouts and chunks', async ({
    page
  }) => {
    await checkRgbBackgrounds(page)
  })
})
