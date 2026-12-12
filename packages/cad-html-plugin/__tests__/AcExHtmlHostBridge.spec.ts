/** @jest-environment jsdom */

import {
  ACEX_HTML_HOST_BRIDGE_CHANNEL,
  ACEX_HTML_HOST_BRIDGE_VERSION,
  type AcExHtmlHostCameraReport,
  type AcExHtmlHostCursor,
  type AcExHtmlHostMouseBindings,
  type AcExHtmlHostState
} from '@mlightcad/cad-html-core'

import {
  acexHtmlResolveHostMouseBindings,
  setupAcExHtmlHostBridge,
  setupAcExHtmlHostLifecycleBridge
} from '../src/AcExHtmlHostBridge'

jest.mock('../src/AcExHtmlSimpleViewerUi', () =>
  jest.requireActual('../../cad-simple-viewer/src/app/AcApMouseBindings')
)

function state(): AcExHtmlHostState {
  return {
    features: [
      'set-camera',
      'pan',
      'fit-bounds',
      'zoom-at',
      'camera-reporting',
      'orbit-camera'
    ],
    viewerMode: 'view',
    readiness: { geometry: true, osnap: true },
    exportLayouts: true,
    activeLayoutId: 'model',
    layouts: [{ id: 'model', name: 'Model', isModelSpace: true }],
    layers: [{ name: '0', visible: true }],
    layerPanelOpen: false,
    navigation: 'pan',
    orbit: { available: false, active: false },
    chrome: {
      mainToolbar: true,
      shortcutToolbar: true,
      viewCube: { requested: true, effective: false }
    },
    camera: { centerX: 0, centerY: 0, zoom: 1 },
    measurement: null,
    markup: null,
    history: { canUndo: false, canRedo: false, canErase: false },
    settings: {
      touchNavigation3d: { oneFinger: 'rotate', twoFinger: 'dolly-pan' },
      touchNavigation3d: { oneFinger: 'rotate', twoFinger: 'dolly-pan' },
      theme: 'dark',
      locale: 'en',
      simulatedMouse: true,
      backgroundSwapped: false,
      backgroundColor: '#000000',
      backgroundOverride: null,
      ortho: false,
      polar: false,
      polarAngle: 90,
      polarPanelOpen: false,
      mouseBindings: {
        '2d': { select: 'left', pan: 'middle', confirm: 'right' },
        '3d': {
          select: 'left',
          pan: 'middle',
          confirm: 'right',
          orbit: 'right'
        }
      }
    }
  }
}

describe('HTML host bridge', () => {
  let child: Window
  let parent: Window
  let post: jest.SpyInstance
  let execute: jest.Mock
  let connected: jest.Mock
  let accessible: boolean
  let dispose: () => void
  let notifyCursor: (cursor: AcExHtmlHostCursor) => void
  let notifyCamera: (camera: AcExHtmlHostCameraReport) => void

  beforeEach(() => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    child = frame.contentWindow!
    parent = child.parent
    post = jest.spyOn(parent, 'postMessage').mockImplementation(() => {})
    execute = jest.fn()
    connected = jest.fn()
    accessible = true
    const bridge = setupAcExHtmlHostBridge({
      window: child,
      parentOrigin: 'https://trusted.example',
      getState: state,
      execute,
      isAccessible: () => accessible,
      onConnect: connected
    })

    dispose = bridge.dispose
    notifyCursor = bridge.notifyCursor
    notifyCamera = bridge.notifyCamera
    post.mockClear()
  })

  afterEach(() => {
    dispose()
    post.mockRestore()
    jest.useRealTimers()
    document.body.replaceChildren()
  })

  function send(
    data: unknown,
    origin = 'https://trusted.example',
    source: Window = parent
  ) {
    child.dispatchEvent(new MessageEvent('message', { data, origin, source }))
  }

  const command = (value: unknown) => ({
    channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
    version: ACEX_HTML_HOST_BRIDGE_VERSION,
    type: 'command',
    requestId: 'request-1',
    command: value
  })

  it('accepts a request to open mouse settings', async () => {
    send(command({ type: 'mouse-settings' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith({ type: 'mouse-settings' })
  })

  it('accepts valid host mouse bindings', async () => {
    const operation = {
      type: 'set-mouse-bindings',
      bindings: {
        '2d': { select: 'right', pan: 'left', confirm: 'middle' },
        '3d': {
          select: 'left',
          pan: 'right',
          confirm: 'right',
          orbit: 'middle'
        }
      },
      persist: true
    }
    send(command(operation))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith(operation)
  })

  it('accepts partial host mouse-binding updates', async () => {
    const operation = {
      type: 'set-mouse-bindings',
      bindings: { '2d': { pan: 'left' } }
    }
    send(command(operation))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith(operation)
  })

  it.each([
    {
      '2d': { select: 'invalid', pan: 'left', confirm: 'right' },
      '3d': { select: 'left', pan: 'middle', confirm: 'right', orbit: 'right' }
    },
    {
      '2d': { select: 'left', pan: 'middle', confirm: 'right' },
      '3d': { select: 'left', pan: 'middle', confirm: 'right', orbit: 'other' }
    },
    { '2d': { zoom: null } },
    { '2d': { pan: 'left', extra: true } }
  ])('rejects invalid host mouse bindings %#', async bindings => {
    send(command({ type: 'set-mouse-bindings', bindings }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  it('accepts an unassigned zoom binding and drops it', async () => {
    const bindings: AcExHtmlHostMouseBindings = {
      '2d': { select: 'left', pan: 'middle', confirm: 'right', zoom: null },
      '3d': {
        select: 'left',
        pan: 'middle',
        confirm: 'right',
        orbit: 'right',
        zoom: null
      }
    }
    expect(acexHtmlResolveHostMouseBindings(bindings)).toEqual({
      '2d': { select: 'left', pan: 'middle', confirm: 'right' },
      '3d': {
        select: 'left',
        pan: 'middle',
        confirm: 'right',
        orbit: 'right'
      }
    })
    send(command({ type: 'set-mouse-bindings', bindings }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith({
      type: 'set-mouse-bindings',
      bindings
    })
  })

  it('merges partial updates with the current bindings before validating', () => {
    const current = {
      '2d': { select: 'right', pan: 'middle', confirm: 'left' },
      '3d': {
        select: 'right',
        pan: 'middle',
        confirm: 'middle',
        orbit: 'left'
      }
    } as const
    expect(
      acexHtmlResolveHostMouseBindings({ '2d': { confirm: 'left' } }, current)
    ).toEqual({
      '2d': { select: 'right', pan: 'middle', confirm: 'left' },
      '3d': {
        select: 'right',
        pan: 'middle',
        confirm: 'middle',
        orbit: 'left'
      }
    })
    expect(
      acexHtmlResolveHostMouseBindings({ '2d': { select: 'middle' } }, current)
    ).toBeUndefined()
  })

  it('rejects a drag-zoom button this viewer cannot apply', async () => {
    send(
      command({
        type: 'set-mouse-bindings',
        bindings: {
          '2d': {
            select: 'left',
            pan: 'middle',
            confirm: 'right',
            zoom: 'middle'
          },
          '3d': {
            select: 'left',
            pan: 'middle',
            confirm: 'right',
            orbit: 'right'
          }
        }
      })
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  it('rejects an invalid mouse-binding persistence option', async () => {
    const bindings: AcExHtmlHostMouseBindings = {
      '2d': { select: 'left', pan: 'middle', confirm: 'right' },
      '3d': {
        select: 'left',
        pan: 'middle',
        confirm: 'right',
        orbit: 'right'
      }
    }
    send(
      command({
        type: 'set-mouse-bindings',
        bindings,
        persist: 'yes'
      })
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  it('fails pending set-camera requests when the bridge is disposed', () => {
    const callbacks: FrameRequestCallback[] = []
    Object.defineProperty(child, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        callbacks.push(callback)
        return callbacks.length
      }
    })
    send({
      ...command({ type: 'set-camera', centerX: 1, centerY: 2, zoom: 3 }),
      requestId: 'camera-dispose'
    })
    expect(callbacks).toHaveLength(1)
    dispose()
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        requestId: 'camera-dispose',
        ok: false,
        error: expect.objectContaining({ code: 'operation-failed' })
      }),
      'https://trusted.example'
    )
  })

  it('coalesces host set-camera requests to the latest command per frame', async () => {
    const callbacks: FrameRequestCallback[] = []
    const previous = Object.getOwnPropertyDescriptor(
      child,
      'requestAnimationFrame'
    )
    Object.defineProperty(child, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        callbacks.push(callback)
        return callbacks.length
      }
    })
    try {
      send({
        ...command({ type: 'set-camera', centerX: 1, centerY: 2, zoom: 3 }),
        requestId: 'camera-1'
      })
      send({
        ...command({ type: 'set-camera', centerX: 4, centerY: 5, zoom: 6 }),
        requestId: 'camera-2'
      })
      expect(execute).not.toHaveBeenCalled()
      expect(callbacks).toHaveLength(1)

      callbacks[0]!(16)
      await Promise.resolve()
      await Promise.resolve()

      expect(execute).toHaveBeenCalledTimes(1)
      expect(execute).toHaveBeenCalledWith({
        type: 'set-camera',
        centerX: 4,
        centerY: 5,
        zoom: 6
      })
      for (const requestId of ['camera-1', 'camera-2']) {
        expect(post).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'result',
            requestId,
            ok: true
          }),
          'https://trusted.example'
        )
      }
    } finally {
      if (previous) {
        Object.defineProperty(child, 'requestAnimationFrame', previous)
      } else {
        Reflect.deleteProperty(child, 'requestAnimationFrame')
      }
    }
  })

  it('advertises the camera controls supported by this viewer', () => {
    send({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      type: 'hello'
    })
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ready',
        state: expect.objectContaining({
          features: [
            'set-camera',
            'pan',
            'fit-bounds',
            'zoom-at',
            'camera-reporting',
            'orbit-camera'
          ]
        })
      }),
      'https://trusted.example'
    )
  })

  it.each([
    { type: 'set-camera', centerX: Number.NaN, centerY: 0, zoom: 1 },
    { type: 'set-camera', centerX: 0, centerY: 0, zoom: 0 },
    {
      type: 'set-camera',
      position: { x: 0, y: Number.NaN, z: 1 },
      target: { x: 0, y: 0, z: 0 },
      zoom: 1
    },
    {
      type: 'set-camera',
      position: { x: 0, y: 0, z: 1 },
      target: { x: 0, y: 0, z: 0 },
      centerX: 0,
      zoom: 1
    },
    { type: 'pan', dx: Number.POSITIVE_INFINITY, dy: 0 },
    { type: 'pan', dx: 1_000_001, dy: 0 },
    { type: 'zoom-at', factor: 0, cssX: 0, cssY: 0 },
    { type: 'zoom-at', factor: 2, cssX: Number.NaN, cssY: 0 },
    { type: 'set-camera-reporting', enabled: 'true' },
    { type: 'fit-bounds', minX: 1, minY: 0, maxX: 0, maxY: 1 },
    {
      type: 'fit-bounds',
      minX: 0,
      minY: 0,
      maxX: 1,
      maxY: 1,
      margin: 1.1
    }
  ])('rejects malformed camera commands %#', async cameraCommand => {
    send(command(cameraCommand))
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  it('accepts the orbit camera command shape', async () => {
    const callbacks: FrameRequestCallback[] = []
    const previous = Object.getOwnPropertyDescriptor(
      child,
      'requestAnimationFrame'
    )
    Object.defineProperty(child, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        callbacks.push(callback)
        return callbacks.length
      }
    })

    const orbitCamera = {
      type: 'set-camera',
      position: { x: 12, y: -24, z: 36 },
      target: { x: 2, y: 3, z: 4 },
      zoom: 1.5
    }
    try {
      send(command(orbitCamera))
      expect(callbacks).toHaveLength(1)
      callbacks[0]!(16)
      await Promise.resolve()
      await Promise.resolve()
      expect(execute).toHaveBeenCalledWith(orbitCamera)
    } finally {
      if (previous) {
        Object.defineProperty(child, 'requestAnimationFrame', previous)
      } else {
        Reflect.deleteProperty(child, 'requestAnimationFrame')
      }
    }
  })

  it('accepts supported 3D touch mappings and rejects invalid gestures', async () => {
    send(
      command({
        type: 'set-touch-navigation-3d',
        oneFinger: 'swipe',
        twoFinger: 'dolly-pan'
      })
    )
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
    post.mockClear()
    const valid = {
      type: 'set-touch-navigation-3d',
      oneFinger: 'pan',
      twoFinger: 'dolly-rotate'
    }
    send(command(valid))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith(valid)
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'result', ok: true }),
      'https://trusted.example'
    )
  })

  it('flushes pending set-camera when 2D and orbit shapes mix in one frame', async () => {
    const callbacks: FrameRequestCallback[] = []
    const canceled: number[] = []
    const previousRaf = Object.getOwnPropertyDescriptor(
      child,
      'requestAnimationFrame'
    )
    const previousCancel = Object.getOwnPropertyDescriptor(
      child,
      'cancelAnimationFrame'
    )
    Object.defineProperty(child, 'requestAnimationFrame', {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        callbacks.push(callback)
        return callbacks.length
      }
    })
    Object.defineProperty(child, 'cancelAnimationFrame', {
      configurable: true,
      value: (frame: number) => canceled.push(frame)
    })
    const orbitCamera = {
      type: 'set-camera',
      position: { x: 12, y: -24, z: 36 },
      target: { x: 2, y: 3, z: 4 },
      zoom: 1.5
    }
    try {
      send({
        ...command({ type: 'set-camera', centerX: 1, centerY: 2, zoom: 3 }),
        requestId: 'camera-2d'
      })
      send({
        ...command(orbitCamera),
        requestId: 'camera-orbit'
      })
      // Shape change flushes the 2D command immediately and reschedules orbit.
      expect(canceled).toEqual([1])
      expect(callbacks).toHaveLength(2)
      const flushQueue = async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      }
      await flushQueue()
      expect(execute).toHaveBeenCalledTimes(1)
      expect(execute).toHaveBeenNthCalledWith(1, {
        type: 'set-camera',
        centerX: 1,
        centerY: 2,
        zoom: 3
      })
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'result',
          requestId: 'camera-2d',
          ok: true
        }),
        'https://trusted.example'
      )

      callbacks[1]!(16)
      await flushQueue()

      expect(execute).toHaveBeenCalledTimes(2)
      expect(execute).toHaveBeenNthCalledWith(2, orbitCamera)
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'result',
          requestId: 'camera-orbit',
          ok: true
        }),
        'https://trusted.example'
      )
    } finally {
      if (previousRaf) {
        Object.defineProperty(child, 'requestAnimationFrame', previousRaf)
      } else {
        Reflect.deleteProperty(child, 'requestAnimationFrame')
      }
      if (previousCancel) {
        Object.defineProperty(child, 'cancelAnimationFrame', previousCancel)
      } else {
        Reflect.deleteProperty(child, 'cancelAnimationFrame')
      }
    }
  })

  it('ignores a wrong origin, wrong source, and wrong channel', async () => {
    send(command({ type: 'get-state' }), 'https://other.example')
    send(command({ type: 'get-state' }), 'https://trusted.example', child)
    send({ ...command({ type: 'get-state' }), channel: 'other' })
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    expect(connected).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('reports invalid commands instead of dispatching arbitrary methods', async () => {
    send(command({ type: 'constructor', name: 'anything' }))
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        requestId: 'request-1',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  it('sends camera reports only to the connected trusted parent', () => {
    send({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      type: 'hello'
    })
    const camera: AcExHtmlHostCameraReport = {
      mode: '2d',
      layoutId: 'model',
      frame: 1,
      sentAt: 12,
      centerX: 0,
      centerY: 0,
      zoom: 1,
      pixelsPerUnit: 0.75,
      viewport: { width: 800, height: 600, devicePixelRatio: 1 },
      worldToCss: [0.75, 0, 0, -0.75, 400, 300],
      worldToClip: null
    }
    notifyCamera(camera)
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'camera', camera }),
      'https://trusted.example'
    )
  })

  it('waits for an asynchronous command before reporting success', async () => {
    let finish!: () => void
    execute.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        })
    )
    send(command({ type: 'set-layout', id: 'paper' }))
    await Promise.resolve()
    expect(execute).toHaveBeenCalledWith({ type: 'set-layout', id: 'paper' })
    expect(post).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'result', ok: true }),
      expect.anything()
    )
    finish()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'result', ok: true }),
      'https://trusted.example'
    )
  })

  it('rejects commands when the access gate is closed', async () => {
    accessible = false
    send(command({ type: 'get-state' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'access-blocked' })
      }),
      'https://trusted.example'
    )
  })

  it('answers hello with ready and marks the parent connected', async () => {
    send({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      type: 'hello'
    })
    expect(connected).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ready',
        state: expect.objectContaining({ activeLayoutId: 'model' })
      }),
      'https://trusted.example'
    )
  })

  it('rejects unsupported message types and bridge versions', async () => {
    send({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      type: 'ping'
    })
    send({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION + 1,
      type: 'hello'
    })
    await Promise.resolve()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({
          code: 'invalid-message',
          message: 'Unsupported host bridge message type'
        })
      }),
      'https://trusted.example'
    )
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({
          code: 'invalid-message',
          message: 'Unsupported host bridge version'
        })
      }),
      'https://trusted.example'
    )
  })

  it('hides unexpected exception details from the parent', async () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    execute.mockImplementation(() => {
      throw new Error('/secret/path failed while loading chunks')
    })
    send(command({ type: 'get-state' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        requestId: 'request-1',
        ok: false,
        error: {
          code: 'operation-failed',
          message: 'The host command failed inside the viewer'
        }
      }),
      'https://trusted.example'
    )
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('stops accepting commands after dispose', async () => {
    dispose()
    send(command({ type: 'get-state' }))
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    { type: 'set-orbit', enabled: true },
    { type: 'set-chrome', target: 'viewcube', visible: false },
    { type: 'set-chrome', target: 'main-toolbar', visible: true },
    { type: 'set-chrome', target: 'shortcut-toolbar', visible: true },
    { type: 'set-background', color: '#808080' },
    { type: 'set-background', color: null },
    { type: 'zoom', mode: 'in', step: 1.25 },
    { type: 'set-cursor-reporting', enabled: true },
    { type: 'set-cursor-reporting', enabled: false }
  ])('accepts host control %#', async operation => {
    send(command(operation))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledWith(operation)
  })

  it.each([
    { type: 'set-orbit', enabled: 'true' },
    { type: 'set-chrome', target: 'other', visible: true },
    { type: 'set-chrome', target: 'viewcube', visible: 'false' },
    { type: 'set-background', color: '#123' },
    { type: 'set-background', color: '#12345z' },
    { type: 'zoom', mode: 'in', step: 1 },
    { type: 'zoom', mode: 'out', step: Infinity },
    { type: 'zoom', mode: 'in', step: NaN },
    { type: 'zoom', mode: 'saved', step: 1.25 },
    { type: 'set-cursor-reporting' },
    { type: 'set-cursor-reporting', enabled: 1 },
    { type: 'set-cursor-reporting', enabled: 'true' }
  ])('rejects malformed host control %#', async operation => {
    send(command(operation))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'result',
        ok: false,
        error: expect.objectContaining({ code: 'invalid-command' })
      }),
      'https://trusted.example'
    )
  })

  describe('cursor updates', () => {
    const cursorMessage = (cursor: AcExHtmlHostCursor) => ({
      channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
      version: ACEX_HTML_HOST_BRIDGE_VERSION,
      type: 'cursor',
      cursor
    })

    it('stays silent until the parent connects', () => {
      notifyCursor({ x: 1, y: 2, z: 0 })
      expect(post).not.toHaveBeenCalled()
    })

    it('posts cursor updates only to the trusted parent origin', async () => {
      send(command({ type: 'set-cursor-reporting', enabled: true }))
      await new Promise(resolve => setTimeout(resolve, 0))
      post.mockClear()
      notifyCursor({ x: 1.5, y: -2, z: null })
      notifyCursor(null)
      expect(post.mock.calls).toEqual([
        [cursorMessage({ x: 1.5, y: -2, z: null }), 'https://trusted.example'],
        [cursorMessage(null), 'https://trusted.example']
      ])
    })

    it('does not replay the cursor on hello', () => {
      send({
        channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
        version: ACEX_HTML_HOST_BRIDGE_VERSION,
        type: 'hello'
      })
      expect(post).toHaveBeenCalledTimes(1)
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ready' }),
        'https://trusted.example'
      )
    })

    it('stops when the access gate closes or the bridge is disposed', async () => {
      send(command({ type: 'get-state' }))
      await new Promise(resolve => setTimeout(resolve, 0))
      post.mockClear()
      accessible = false
      notifyCursor({ x: 0, y: 0, z: 0 })
      accessible = true
      dispose()
      notifyCursor({ x: 0, y: 0, z: 0 })
      expect(post).not.toHaveBeenCalled()
    })
  })
})

describe('HTML host lifecycle bridge', () => {
  it('reports the current lifecycle only to the configured parent', () => {
    const frame = document.createElement('iframe')
    document.body.appendChild(frame)
    const child = frame.contentWindow!
    const parent = child.parent
    const post = jest.spyOn(parent, 'postMessage').mockImplementation(() => {})
    const bridge = setupAcExHtmlHostLifecycleBridge({
      window: child,
      parentOrigin: 'https://trusted.example'
    })
    try {
      expect(post).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'lifecycle',
          state: { stage: 'started', gate: null, failure: null }
        }),
        'https://trusted.example'
      )
      bridge.update({
        stage: 'access-gate',
        gate: 'password',
        failure: null
      })
      post.mockClear()
      const hello = {
        channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
        version: ACEX_HTML_HOST_BRIDGE_VERSION,
        type: 'hello'
      }
      for (const [origin, source, data] of [
        ['https://other.example', parent, hello],
        ['https://trusted.example', child, hello],
        ['https://trusted.example', parent, { ...hello, channel: 'other' }],
        ['https://trusted.example', parent, { ...hello, version: 2 }]
      ] as const) {
        child.dispatchEvent(
          new MessageEvent('message', { data, origin, source })
        )
      }
      expect(post).not.toHaveBeenCalled()
      child.dispatchEvent(
        new MessageEvent('message', {
          data: hello,
          origin: 'https://trusted.example',
          source: parent
        })
      )
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'lifecycle',
          state: { stage: 'access-gate', gate: 'password', failure: null }
        }),
        'https://trusted.example'
      )
      bridge.update({ stage: 'failed', gate: null, failure: 'geometry' })
      expect(bridge.getState()).toEqual({
        stage: 'failed',
        gate: null,
        failure: 'geometry'
      })
      post.mockClear()
      bridge.dispose()
      child.dispatchEvent(
        new MessageEvent('message', {
          data: hello,
          origin: 'https://trusted.example',
          source: parent
        })
      )
      bridge.update({ stage: 'started', gate: null, failure: null })
      expect(post).not.toHaveBeenCalled()
    } finally {
      bridge.dispose()
      post.mockRestore()
      frame.remove()
    }
  })
})
