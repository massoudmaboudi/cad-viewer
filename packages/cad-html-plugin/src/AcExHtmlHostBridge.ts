import {
  ACEX_HTML_HOST_BRIDGE_CHANNEL,
  ACEX_HTML_HOST_BRIDGE_VERSION,
  ACEX_HTML_LOCALES,
  ACEX_POLAR_ANGLE_INCREMENTS,
  type AcExHtmlHostCameraReport,
  type AcExHtmlHostCommand,
  type AcExHtmlHostCursor,
  type AcExHtmlHostErrorCode,
  type AcExHtmlHostLifecycleState,
  type AcExHtmlHostMouseBindingsUpdate,
  type AcExHtmlHostResponse,
  type AcExHtmlHostState,
  acexHtmlNormalizeHostBridgeConfig
} from '@mlightcad/cad-html-core'

import {
  AcApMouseBindingError,
  type AcApMouseBindings,
  acapResolveMouseBindings
} from './AcExHtmlSimpleViewerUi.js'

const MAX_HOST_PAN_CSS_PIXELS = 1_000_000

/** Expected failure of a host command. */
export class AcExHtmlHostBridgeError extends Error {
  constructor(
    readonly code: AcExHtmlHostErrorCode,
    message: string
  ) {
    super(message)
  }
}

interface AcExHtmlHostBridgeOptions {
  window: Window
  parentOrigin: string
  getState: () => AcExHtmlHostState
  execute: (
    command: AcExHtmlHostCommand
  ) => void | 'awaiting-user' | Promise<void | 'awaiting-user'>
  isAccessible: () => boolean
  onConnect?: () => void
}

/** Listener and state notifications for an authorized parent window. */
export interface AcExHtmlHostBridgeController {
  notifyState: () => void
  /** Sends a cursor update once the parent has connected. */
  notifyCursor: (cursor: AcExHtmlHostCursor) => void
  /** Sends a camera update once the parent has connected. */
  notifyCamera: (camera: AcExHtmlHostCameraReport) => void
  dispose: () => void
}

/** Early lifecycle notifications for an authorized parent window. */
export interface AcExHtmlHostLifecycleBridgeController {
  getState: () => AcExHtmlHostLifecycleState
  update: (state: AcExHtmlHostLifecycleState) => void
  dispose: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getTrustedParentOrigin(win: Window, origin: string): string {
  const { parentOrigin } = acexHtmlNormalizeHostBridgeConfig({
    parentOrigin: origin
  })
  if (win.parent === win || win.origin === 'null') {
    throw new Error('Host bridge requires a non-opaque embedded viewer')
  }
  return parentOrigin
}

/**
 * Sends lifecycle changes before command setup and answers late parent hellos.
 */
export function setupAcExHtmlHostLifecycleBridge(options: {
  window: Window
  parentOrigin: string
}): AcExHtmlHostLifecycleBridgeController {
  const win = options.window
  const parentOrigin = getTrustedParentOrigin(win, options.parentOrigin)
  let state: AcExHtmlHostLifecycleState = {
    stage: 'started',
    gate: null,
    failure: null
  }
  let disposed = false
  const send = () => {
    if (disposed) return
    win.parent.postMessage(
      {
        channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
        version: ACEX_HTML_HOST_BRIDGE_VERSION,
        type: 'lifecycle',
        state
      } satisfies AcExHtmlHostResponse,
      parentOrigin
    )
  }
  const onMessage = (event: MessageEvent) => {
    if (event.source !== win.parent || event.origin !== parentOrigin) return
    const data: unknown = event.data
    if (
      isRecord(data) &&
      data.channel === ACEX_HTML_HOST_BRIDGE_CHANNEL &&
      data.version === ACEX_HTML_HOST_BRIDGE_VERSION &&
      data.type === 'hello'
    ) {
      send()
    }
  }
  win.addEventListener('message', onMessage)
  send()
  return {
    getState: () => state,
    update: next => {
      state = next
      send()
    },
    dispose: () => {
      disposed = true
      win.removeEventListener('message', onMessage)
    }
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Normalizes host mouse bindings for the offline HTML viewer.
 *
 * `zoom: null` clears drag-zoom. A zoom button is accepted when it does not
 * conflict with select or orbit (sharing pan is allowed).
 *
 * @param value - Host `set-mouse-bindings` payload.
 * @param current - Bindings merged under omitted actions; defaults apply when omitted.
 * @returns Resolved 2D/3D bindings, or undefined when the payload is invalid.
 */
export function acexHtmlResolveHostMouseBindings(
  value: unknown,
  current: AcApMouseBindings = acapResolveMouseBindings({})
): AcApMouseBindings | undefined {
  const update = acexHtmlNormalizeHostMouseBindingsUpdate(value)
  if (!update) return undefined
  const merged = {
    '2d': { ...current['2d'], ...update['2d'] },
    '3d': { ...current['3d'], ...update['3d'] }
  }
  try {
    return acapResolveMouseBindings(merged)
  } catch (error) {
    if (error instanceof AcApMouseBindingError) return undefined
    throw error
  }
}

function isCameraPoint(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).every(key => ['x', 'y', 'z'].includes(key)) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.z)
  )
}

function isHostMouseButton(
  value: unknown
): value is 'left' | 'middle' | 'right' {
  return value === 'left' || value === 'middle' || value === 'right'
}

function acexHtmlNormalizeHostMouseBindingsUpdate(
  value: unknown
): AcExHtmlHostMouseBindingsUpdate | undefined {
  if (!isRecord(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length === 0 || keys.some(key => key !== '2d' && key !== '3d')) {
    return undefined
  }
  const normalized: AcExHtmlHostMouseBindingsUpdate = {}
  let hasAction = false
  for (const mode of ['2d', '3d'] as const) {
    const bindings = value[mode]
    if (bindings === undefined) continue
    if (!isRecord(bindings)) return undefined
    const actions: readonly string[] =
      mode === '2d'
        ? ['select', 'pan', 'confirm', 'zoom']
        : ['select', 'pan', 'confirm', 'orbit', 'zoom']
    if (Object.keys(bindings).some(key => !actions.includes(key))) {
      return undefined
    }
    if (mode === '2d') {
      const partial: NonNullable<AcExHtmlHostMouseBindingsUpdate['2d']> = {}
      for (const action of ['select', 'pan', 'confirm'] as const) {
        if (!Object.prototype.hasOwnProperty.call(bindings, action)) continue
        if (!isHostMouseButton(bindings[action])) return undefined
        partial[action] = bindings[action]
        hasAction = true
      }
      if (Object.prototype.hasOwnProperty.call(bindings, 'zoom')) {
        if (bindings.zoom !== null && !isHostMouseButton(bindings.zoom)) {
          return undefined
        }
        partial.zoom = bindings.zoom as 'left' | 'middle' | 'right' | null
        hasAction = true
      }
      if (Object.keys(partial).length > 0) normalized['2d'] = partial
    } else {
      const partial: NonNullable<AcExHtmlHostMouseBindingsUpdate['3d']> = {}
      for (const action of ['select', 'pan', 'confirm', 'orbit'] as const) {
        if (!Object.prototype.hasOwnProperty.call(bindings, action)) continue
        if (!isHostMouseButton(bindings[action])) return undefined
        partial[action] = bindings[action]
        hasAction = true
      }
      if (Object.prototype.hasOwnProperty.call(bindings, 'zoom')) {
        if (bindings.zoom !== null && !isHostMouseButton(bindings.zoom)) {
          return undefined
        }
        partial.zoom = bindings.zoom as 'left' | 'middle' | 'right' | null
        hasAction = true
      }
      if (Object.keys(partial).length > 0) normalized['3d'] = partial
    }
  }
  return hasAction ? normalized : undefined
}

function isCommand(value: unknown): value is AcExHtmlHostCommand {
  if (!isRecord(value)) return false
  switch (value.type) {
    case 'get-state':
    case 'cancel':
    case 'mouse-settings':
    case 'measure-clear':
    case 'measure-import':
    case 'measure-export':
    case 'markup-clear':
    case 'markup-import':
    case 'markup-export':
    case 'undo':
    case 'redo':
    case 'erase':
    case 'selection-color':
    case 'selection-text-height':
    case 'toggle-background':
      return true
    case 'set-navigation':
      return ['select', 'pan', 'zoom-window'].some(mode => mode === value.mode)
    case 'set-mouse-bindings':
      return (
        (value.persist === undefined || typeof value.persist === 'boolean') &&
        acexHtmlNormalizeHostMouseBindingsUpdate(value.bindings) !== undefined
      )
    case 'set-orbit':
      return typeof value.enabled === 'boolean'
    case 'set-chrome':
      return (
        ['main-toolbar', 'shortcut-toolbar', 'viewcube'].some(
          target => target === value.target
        ) && typeof value.visible === 'boolean'
      )
    case 'set-camera': {
      if (!isFiniteNumber(value.zoom) || value.zoom <= 0) return false
      if ('position' in value || 'target' in value) {
        return (
          Object.keys(value).every(key =>
            ['type', 'position', 'target', 'zoom'].includes(key)
          ) &&
          isCameraPoint(value.position) &&
          isCameraPoint(value.target)
        )
      }
      return (
        Object.keys(value).every(key =>
          ['type', 'centerX', 'centerY', 'zoom'].includes(key)
        ) &&
        isFiniteNumber(value.centerX) &&
        isFiniteNumber(value.centerY)
      )
    }
    case 'pan':
      return (
        isFiniteNumber(value.dx) &&
        isFiniteNumber(value.dy) &&
        Math.abs(value.dx) <= MAX_HOST_PAN_CSS_PIXELS &&
        Math.abs(value.dy) <= MAX_HOST_PAN_CSS_PIXELS
      )
    case 'fit-bounds': {
      if (
        !isFiniteNumber(value.minX) ||
        !isFiniteNumber(value.minY) ||
        !isFiniteNumber(value.maxX) ||
        !isFiniteNumber(value.maxY)
      ) {
        return false
      }
      const spanX = value.maxX - value.minX
      const spanY = value.maxY - value.minY
      return (
        value.minX < value.maxX &&
        value.minY < value.maxY &&
        Number.isFinite(spanX) &&
        Number.isFinite(spanY) &&
        (value.margin === undefined ||
          (isFiniteNumber(value.margin) &&
            value.margin >= 0.1 &&
            value.margin <= 1))
      )
    }
    case 'zoom-at':
      return (
        isFiniteNumber(value.factor) &&
        value.factor > 0 &&
        isFiniteNumber(value.cssX) &&
        isFiniteNumber(value.cssY)
      )
    case 'zoom':
      return (
        (['saved', 'extents', 'smart'].some(mode => mode === value.mode) &&
          value.step === undefined) ||
        (['in', 'out'].some(mode => mode === value.mode) &&
          (value.step === undefined ||
            (typeof value.step === 'number' &&
              Number.isFinite(value.step) &&
              value.step > 1)))
      )
    case 'layer-panel':
    case 'measure-panel':
    case 'markup-panel':
    case 'polar-panel':
      return typeof value.open === 'boolean'
    case 'set-layer':
      return isText(value.name) && typeof value.visible === 'boolean'
    case 'set-all-layers':
    case 'measure-visible':
    case 'markup-visible':
      return typeof value.visible === 'boolean'
    case 'zoom-layer':
      return isText(value.name)
    case 'set-layout':
      return isText(value.id)
    case 'set-touch-navigation-3d':
      return (
        (value.oneFinger === 'rotate' || value.oneFinger === 'pan') &&
        (value.twoFinger === 'dolly-pan' || value.twoFinger === 'dolly-rotate')
      )
    case 'measure-mode':
      return [
        'distance',
        'continuous',
        'angle',
        'arc',
        'radius',
        'area',
        'coordinate'
      ].some(mode => mode === value.mode)
    case 'markup-mode':
      return [
        'cloud',
        'rect',
        'circle',
        'callout',
        'arrow',
        'text',
        'stamp'
      ].some(mode => mode === value.mode)
    case 'set-theme':
      return value.theme === 'dark' || value.theme === 'light'
    case 'set-background':
      return (
        value.color === null ||
        (typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color))
      )
    case 'set-locale':
      return ACEX_HTML_LOCALES.some(locale => locale === value.locale)
    case 'set-simulated-mouse':
    case 'set-ortho':
    case 'set-cursor-reporting':
    case 'set-camera-reporting':
      return typeof value.enabled === 'boolean'
    case 'set-polar':
      return (
        value.angle === null ||
        ACEX_POLAR_ANGLE_INCREMENTS.some(angle => angle === value.angle)
      )
    default:
      return false
  }
}

/**
 * Receives only validated messages from the configured immediate parent.
 * Commands are serialized so layout changes complete before later actions.
 */
export function setupAcExHtmlHostBridge(
  options: AcExHtmlHostBridgeOptions
): AcExHtmlHostBridgeController {
  const win = options.window
  const parentOrigin = getTrustedParentOrigin(win, options.parentOrigin)

  let disposed = false
  let connected = false
  let queue = Promise.resolve()
  let pendingCameraCommand: {
    command: Extract<AcExHtmlHostCommand, { type: 'set-camera' }>
    requestIds: string[]
  } | null = null
  let cancelCameraFlush: (() => void) | null = null
  const base = {
    channel: ACEX_HTML_HOST_BRIDGE_CHANNEL,
    version: ACEX_HTML_HOST_BRIDGE_VERSION
  } as const

  const post = (message: AcExHtmlHostResponse) => {
    if (!disposed) win.parent.postMessage(message, parentOrigin)
  }

  const sendError = (
    code: AcExHtmlHostErrorCode,
    message: string,
    requestId?: string
  ) => {
    const error = { code, message }
    if (requestId !== undefined) {
      post({ ...base, type: 'result', requestId, ok: false, error })
    } else {
      post({ ...base, type: 'error', error })
    }
  }

  const sendReady = () => {
    if (!options.isAccessible()) {
      sendError('access-blocked', 'The viewer access gate is closed')
      return
    }
    post({ ...base, type: 'ready', state: options.getState() })
  }

  const connect = () => {
    if (connected) return
    options.onConnect?.()
    connected = true
  }

  const enqueueCommand = (
    command: AcExHtmlHostCommand,
    requestIds: string[]
  ) => {
    queue = queue.then(async () => {
      if (disposed) return
      try {
        if (!options.isAccessible()) {
          throw new AcExHtmlHostBridgeError(
            'access-blocked',
            'The viewer access gate is closed'
          )
        }
        connect()
        const outcome = await options.execute(command)
        if (!options.isAccessible()) {
          throw new AcExHtmlHostBridgeError(
            'access-blocked',
            'The viewer access gate is closed'
          )
        }
        const state = options.getState()
        for (const requestId of requestIds) {
          post({
            ...base,
            type: 'result',
            requestId,
            ok: true,
            outcome: outcome ?? 'done',
            state
          })
        }
      } catch (error) {
        const code: AcExHtmlHostErrorCode =
          error instanceof AcExHtmlHostBridgeError
            ? error.code
            : 'operation-failed'
        if (!(error instanceof AcExHtmlHostBridgeError)) {
          console.error('HTML host bridge command failed', error)
        }
        for (const requestId of requestIds) {
          sendError(
            code,
            error instanceof AcExHtmlHostBridgeError
              ? error.message
              : 'The host command failed inside the viewer',
            requestId
          )
        }
      }
    })
  }

  const flushCameraCommand = () => {
    cancelCameraFlush?.()
    cancelCameraFlush = null
    const pending = pendingCameraCommand
    pendingCameraCommand = null
    if (pending) enqueueCommand(pending.command, pending.requestIds)
  }

  const scheduleCameraCommandFlush = () => {
    if (cancelCameraFlush) return
    if (typeof win.requestAnimationFrame === 'function') {
      const frame = win.requestAnimationFrame(() => {
        cancelCameraFlush = null
        flushCameraCommand()
      })
      cancelCameraFlush = () => win.cancelAnimationFrame(frame)
      return
    }
    const timer = win.setTimeout(() => {
      cancelCameraFlush = null
      flushCameraCommand()
    }, 0)
    cancelCameraFlush = () => win.clearTimeout(timer)
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== win.parent || event.origin !== parentOrigin) return
    const data: unknown = event.data
    if (!isRecord(data) || data.channel !== ACEX_HTML_HOST_BRIDGE_CHANNEL) {
      return
    }
    if (data.version !== ACEX_HTML_HOST_BRIDGE_VERSION) {
      sendError('invalid-message', 'Unsupported host bridge version')
      return
    }
    if (data.type === 'hello') {
      if (options.isAccessible()) connect()
      sendReady()
      return
    }
    if (data.type !== 'command') {
      sendError('invalid-message', 'Unsupported host bridge message type')
      return
    }
    if (!isText(data.requestId) || data.requestId.length > 128) {
      sendError('invalid-message', 'A command requires a valid requestId')
      return
    }
    const requestId = data.requestId
    if (!isCommand(data.command)) {
      sendError(
        'invalid-command',
        'Unsupported or malformed command',
        requestId
      )
      return
    }
    const command = data.command
    if (command.type === 'set-camera') {
      // 2D and orbit shapes share one coalesce slot; flush when the shape
      // changes so earlier requestIds keep the result for their own command.
      if (
        pendingCameraCommand &&
        ('position' in pendingCameraCommand.command) !==
          ('position' in command)
      ) {
        flushCameraCommand()
      }
      if (!pendingCameraCommand) {
        pendingCameraCommand = { command, requestIds: [] }
      }
      pendingCameraCommand.command = command
      pendingCameraCommand.requestIds.push(requestId)
      scheduleCameraCommandFlush()
      return
    }
    flushCameraCommand()
    enqueueCommand(command, [requestId])
  }

  win.addEventListener('message', onMessage)
  sendReady()

  return {
    notifyState: () => {
      if (connected && options.isAccessible()) {
        post({ ...base, type: 'state-changed', state: options.getState() })
      }
    },
    notifyCursor: cursor => {
      if (connected && options.isAccessible()) {
        post({ ...base, type: 'cursor', cursor })
      }
    },
    notifyCamera: camera => {
      if (connected && options.isAccessible()) {
        post({ ...base, type: 'camera', camera })
      }
    },
    dispose: () => {
      cancelCameraFlush?.()
      cancelCameraFlush = null
      const pending = pendingCameraCommand
      pendingCameraCommand = null
      if (pending) {
        for (const requestId of pending.requestIds) {
          sendError(
            'operation-failed',
            'The host bridge was disposed before the camera command ran',
            requestId
          )
        }
      }
      disposed = true
      win.removeEventListener('message', onMessage)
    }
  }
}
