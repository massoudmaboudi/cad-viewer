import type { AcExHtmlHostCursor } from '@mlightcad/cad-html-core'
import * as THREE from 'three'

/** Pointer movement source and sink for {@link setupAcExHtmlHostCursor}. */
export interface AcExHtmlHostCursorOptions {
  /** Element whose mouse and pen pointer events drive the cursor. */
  target: HTMLElement
  /** Maps a client point to the cursor value, or `null` when off the canvas. */
  resolve: (clientX: number, clientY: number) => AcExHtmlHostCursor
  /** Receives each changed cursor value. */
  emit: (cursor: AcExHtmlHostCursor) => void
}

/** Opt-in cursor reporter; listens to the pointer only while enabled. */
export interface AcExHtmlHostCursorController {
  /** Starts or stops reporting. Stopping sends `null` if needed. */
  setEnabled: (enabled: boolean) => void
  /**
   * Re-resolves the last pointer position after the view changed under a
   * stationary pointer (wheel zoom, layout or camera change).
   */
  refresh: () => void
  dispose: () => void
}

function sameCursor(a: AcExHtmlHostCursor, b: AcExHtmlHostCursor): boolean {
  if (a === null || b === null) return a === b
  return a.x === b.x && a.y === b.y && a.z === b.z && a.source === b.source
}

/**
 * Throttles cursor updates to one per animation frame and drops repeats.
 * The reported stream starts from an implicit `null`. Touch pointers are
 * ignored because they have no hover position.
 */
export function setupAcExHtmlHostCursor(
  options: AcExHtmlHostCursorOptions
): AcExHtmlHostCursorController {
  const { target, resolve, emit } = options
  let disposed = false
  let enabled = false
  let lastSent: AcExHtmlHostCursor = null
  let client: { x: number; y: number } | null = null
  let frame = 0

  const send = (cursor: AcExHtmlHostCursor) => {
    if (sameCursor(cursor, lastSent)) return
    lastSent = cursor
    emit(cursor)
  }
  const cancelFrame = () => {
    if (frame === 0) return
    cancelAnimationFrame(frame)
    frame = 0
  }
  const flush = () => {
    frame = 0
    send(client ? resolve(client.x, client.y) : null)
  }
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(flush)
  }
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    client = { x: event.clientX, y: event.clientY }
    schedule()
  }
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    // OrbitControls / pan keeps capture while the pointer leaves the canvas;
    // pointermove still arrives and resolve() reports null when off-rect.
    if (
      typeof target.hasPointerCapture === 'function' &&
      target.hasPointerCapture(event.pointerId)
    ) {
      return
    }
    client = null
    cancelFrame()
    send(null)
  }
  const detach = () => {
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerleave', onLeave)
    target.removeEventListener('pointercancel', onLeave)
  }

  return {
    setEnabled: next => {
      if (disposed || next === enabled) return
      enabled = next
      if (next) {
        lastSent = null
        client = null
        target.addEventListener('pointermove', onMove)
        target.addEventListener('pointerleave', onLeave)
        target.addEventListener('pointercancel', onLeave)
        return
      }
      detach()
      client = null
      cancelFrame()
      send(null)
    },
    refresh: () => {
      if (enabled && client) schedule()
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      enabled = false
      detach()
      client = null
      cancelFrame()
      send(null)
    }
  }
}

/** Inputs for {@link acexHtmlResolveHostCursor}. */
export interface AcExHtmlResolveHostCursorOptions {
  /** Canvas bounds in client coordinates. */
  rect: { left: number; top: number; width: number; height: number }
  clientX: number
  clientY: number
  /** Orbit camera while 3D orbit is active, otherwise `null` for the 2D view. */
  orbitCamera: THREE.OrthographicCamera | null
  /** 2D view conversion from client pixels to active-layout XY. */
  screenToWcs: (clientX: number, clientY: number) => { x: number; y: number }
}

/**
 * Resolves the host cursor for a client point; see
 * {@link AcExHtmlHostCursor} for the coordinate space and Z rules.
 */
export function acexHtmlResolveHostCursor(
  options: AcExHtmlResolveHostCursorOptions
): AcExHtmlHostCursor {
  const { rect, clientX, clientY, orbitCamera } = options
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    clientX < rect.left ||
    clientX > rect.left + rect.width ||
    clientY < rect.top ||
    clientY > rect.top + rect.height
  ) {
    return null
  }
  if (!orbitCamera) {
    const point = options.screenToWcs(clientX, clientY)
    return { x: point.x, y: point.y, z: 0 }
  }
  const point = acexHtmlIntersectCameraRayWithPlane(
    orbitCamera,
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -(((clientY - rect.top) / rect.height) * 2 - 1)
  )
  return point && { x: point.x, y: point.y, z: null }
}

/**
 * Intersects the pointer ray of an orthographic camera with the WCS `z = 0`
 * plane.
 *
 * @param camera - Orthographic camera with an up-to-date world matrix.
 * @param ndcX - Pointer X in normalized device coordinates.
 * @param ndcY - Pointer Y in normalized device coordinates.
 * @returns The plane point, or `null` when the view direction is parallel to
 * the plane.
 */
export function acexHtmlIntersectCameraRayWithPlane(
  camera: THREE.OrthographicCamera,
  ndcX: number,
  ndcY: number
): { x: number; y: number } | null {
  camera.updateMatrixWorld(true)
  const direction = camera.getWorldDirection(new THREE.Vector3())
  if (Math.abs(direction.z) < 1e-6) return null
  const origin = new THREE.Vector3(ndcX, ndcY, 0).unproject(camera)
  const distance = -origin.z / direction.z
  return {
    x: origin.x + direction.x * distance,
    y: origin.y + direction.y * distance
  }
}
