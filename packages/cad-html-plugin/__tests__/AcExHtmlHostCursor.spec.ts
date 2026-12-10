/** @jest-environment jsdom */

import type { AcExHtmlHostCursor } from '@mlightcad/cad-html-core'
import * as THREE from 'three'

import {
  acexHtmlIntersectCameraRayWithPlane,
  acexHtmlResolveHostCursor,
  setupAcExHtmlHostCursor
} from '../src/AcExHtmlHostCursor'

describe('HTML host cursor reporter', () => {
  let target: HTMLElement
  let emit: jest.Mock<void, [AcExHtmlHostCursor]>
  let resolve: jest.Mock<AcExHtmlHostCursor, [number, number]>

  beforeEach(() => {
    jest.useFakeTimers()
    target = document.createElement('div')
    document.body.appendChild(target)
    emit = jest.fn()
    resolve = jest.fn((x, y) => ({ x: x * 2, y: y * 2, z: 0 }))
  })

  afterEach(() => {
    jest.useRealTimers()
    document.body.replaceChildren()
  })

  const move = (x: number, y: number, pointerType = 'mouse') => {
    const event = new MouseEvent('pointermove', { clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    target.dispatchEvent(event)
  }
  const fire = (type: string, pointerType = 'mouse', pointerId = 1) => {
    const event = new Event(type)
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    target.dispatchEvent(event)
  }
  const frame = () => jest.advanceTimersByTime(16)

  it('does nothing until enabled and tracks nothing afterwards', () => {
    const reporter = setupAcExHtmlHostCursor({ target, resolve, emit })
    move(1, 1)
    frame()
    expect(resolve).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()

    reporter.setEnabled(true)
    reporter.setEnabled(false)
    move(2, 2)
    frame()
    expect(resolve).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it('reports at most one resolved position per animation frame', () => {
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(1, 1)
    move(2, 2)
    move(3, 3)
    expect(emit).not.toHaveBeenCalled()
    frame()
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenLastCalledWith({ x: 6, y: 6, z: 0 })
    expect(resolve).toHaveBeenCalledTimes(1)

    move(4, 4)
    frame()
    expect(emit).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenLastCalledWith({ x: 8, y: 8, z: 0 })
  })

  it('does not repeat an unchanged value', () => {
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(1, 1)
    frame()
    move(1, 1)
    frame()
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('sends null once when the pointer leaves or is cancelled', () => {
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(1, 1)
    frame()
    move(2, 2)
    fire('pointerleave')
    expect(emit).toHaveBeenLastCalledWith(null)
    frame()
    fire('pointerleave')
    fire('pointercancel')
    expect(emit.mock.calls.map(([cursor]) => cursor)).toEqual([
      { x: 2, y: 2, z: 0 },
      null
    ])
  })

  it('reports null when the position resolves off the canvas', () => {
    resolve.mockReturnValue(null)
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(500, 500)
    frame()
    expect(emit).not.toHaveBeenCalled()
    resolve.mockReturnValue({ x: 1, y: 1, z: 0 })
    move(1, 1)
    frame()
    resolve.mockReturnValue(null)
    move(500, 500)
    frame()
    expect(emit).toHaveBeenLastCalledWith(null)
    expect(emit).toHaveBeenCalledTimes(2)
  })

  it('ignores touch pointers', () => {
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(1, 1)
    frame()
    move(9, 9, 'touch')
    fire('pointerleave', 'touch')
    frame()
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('sends null once and stops listening when disabled', () => {
    const reporter = setupAcExHtmlHostCursor({ target, resolve, emit })
    reporter.setEnabled(true)
    move(1, 1)
    frame()
    move(2, 2)
    reporter.setEnabled(false)
    expect(emit).toHaveBeenLastCalledWith(null)
    expect(emit).toHaveBeenCalledTimes(2)
    frame()
    move(3, 3)
    frame()
    reporter.setEnabled(false)
    expect(emit).toHaveBeenCalledTimes(2)
    expect(resolve).toHaveBeenCalledTimes(1)
  })

  it('does not send null on disable when nothing was reported', () => {
    const reporter = setupAcExHtmlHostCursor({ target, resolve, emit })
    reporter.setEnabled(true)
    reporter.setEnabled(false)
    expect(emit).not.toHaveBeenCalled()
  })

  it('re-resolves the last pointer after a view change', () => {
    const reporter = setupAcExHtmlHostCursor({ target, resolve, emit })
    reporter.setEnabled(true)
    reporter.refresh()
    frame()
    expect(resolve).not.toHaveBeenCalled()
    move(1, 1)
    frame()
    resolve.mockImplementation(() => ({ x: 100, y: 100, z: 0 }))
    reporter.refresh()
    frame()
    expect(emit).toHaveBeenLastCalledWith({ x: 100, y: 100, z: 0 })
  })

  it('stops after dispose', () => {
    const reporter = setupAcExHtmlHostCursor({ target, resolve, emit })
    reporter.setEnabled(true)
    move(1, 1)
    frame()
    reporter.dispose()
    expect(emit).toHaveBeenLastCalledWith(null)
    move(2, 2)
    frame()
    reporter.setEnabled(true)
    move(3, 3)
    frame()
    expect(emit).toHaveBeenCalledTimes(2)
  })

  it('keeps tracking during pointer capture after leave', () => {
    setupAcExHtmlHostCursor({ target, resolve, emit }).setEnabled(true)
    move(1, 1)
    frame()
    Object.defineProperty(target, 'hasPointerCapture', {
      configurable: true,
      value: jest.fn(() => true)
    })
    fire('pointerleave')
    expect(emit).toHaveBeenCalledTimes(1)
    move(4, 4)
    frame()
    expect(emit).toHaveBeenLastCalledWith({ x: 8, y: 8, z: 0 })
  })
})

describe('HTML host cursor resolution', () => {
  const rect = { left: 10, top: 20, width: 200, height: 100 }

  // Same client-to-world mapping as the viewer's 2D screenToWcs.
  const screenToWcs = (camera: THREE.OrthographicCamera) => {
    camera.updateMatrixWorld(true)
    return (clientX: number, clientY: number) => {
      const wcs = new THREE.Vector3(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -(((clientY - rect.top) / rect.height) * 2 - 1),
        0
      ).unproject(camera)
      return { x: wcs.x, y: wcs.y }
    }
  }
  const view2d = (centerX: number, centerY: number, zoom: number) => {
    const camera = new THREE.OrthographicCamera(-100, 100, 50, -50, 0.1, 100)
    camera.position.set(centerX, centerY, 10)
    camera.zoom = zoom
    camera.updateProjectionMatrix()
    return screenToWcs(camera)
  }

  it('returns null outside the canvas and the point on its edge', () => {
    const base = { rect, orbitCamera: null, screenToWcs: view2d(0, 0, 1) }
    expect(
      acexHtmlResolveHostCursor({ ...base, clientX: 9, clientY: 50 })
    ).toBe(null)
    expect(
      acexHtmlResolveHostCursor({ ...base, clientX: 50, clientY: 121 })
    ).toBe(null)
    const edge = acexHtmlResolveHostCursor({
      ...base,
      clientX: 10,
      clientY: 20
    })
    expect(edge?.x).toBeCloseTo(-100)
    expect(edge?.y).toBeCloseTo(50)
    expect(edge?.z).toBe(0)
    expect(
      acexHtmlResolveHostCursor({
        ...base,
        rect: { ...rect, width: 0 },
        clientX: 10,
        clientY: 50
      })
    ).toBe(null)
  })

  it('reports each layout in its own coordinates with z = 0', () => {
    const modelView = view2d(500, 500, 1)
    const paperView = view2d(25, 25, 4)
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    expect(
      acexHtmlResolveHostCursor({
        rect,
        clientX: centerX,
        clientY: centerY,
        orbitCamera: null,
        screenToWcs: modelView
      })
    ).toEqual({ x: 500, y: 500, z: 0 })
    expect(
      acexHtmlResolveHostCursor({
        rect,
        clientX: centerX + 100,
        clientY: centerY - 50,
        orbitCamera: null,
        screenToWcs: paperView
      })
    ).toEqual({ x: 50, y: 37.5, z: 0 })
  })

  describe('orbit', () => {
    const orbit = (position: THREE.Vector3) => {
      const camera = new THREE.OrthographicCamera(-100, 100, 50, -50, 0.1, 1000)
      camera.up.set(0, 0, 1)
      camera.position.copy(position)
      camera.lookAt(0, 0, 0)
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld(true)
      return camera
    }

    it('projects the pointer ray onto z = 0 with an unknown depth', () => {
      const camera = orbit(new THREE.Vector3(0, 0, 100))
      camera.up.set(0, 1, 0)
      camera.lookAt(0, 0, 0)
      camera.updateMatrixWorld(true)
      const cursor = acexHtmlResolveHostCursor({
        rect,
        clientX: rect.left + rect.width * 0.75,
        clientY: rect.top + rect.height / 2,
        orbitCamera: camera,
        screenToWcs: () => ({ x: NaN, y: NaN })
      })
      expect(cursor?.z).toBeNull()
      expect(cursor?.x).toBeCloseTo(50)
      expect(cursor?.y).toBeCloseTo(0)
    })

    it('accounts for an oblique view direction', () => {
      const camera = orbit(new THREE.Vector3(100, -100, 100))
      const point = acexHtmlIntersectCameraRayWithPlane(camera, 0, 0)
      expect(point?.x).toBeCloseTo(0)
      expect(point?.y).toBeCloseTo(0)
      const shifted = acexHtmlIntersectCameraRayWithPlane(camera, 0, 1)
      // 50 units up the screen is 50 / sin(elevation) along the ground.
      const reach = 50 * Math.sqrt(1.5)
      expect(shifted?.x).toBeCloseTo(-reach)
      expect(shifted?.y).toBeCloseTo(reach)
    })

    it('has no cursor when looking parallel to the plane', () => {
      const camera = orbit(new THREE.Vector3(100, 0, 0))
      expect(acexHtmlIntersectCameraRayWithPlane(camera, 0, 0)).toBeNull()
      expect(
        acexHtmlResolveHostCursor({
          rect,
          clientX: 50,
          clientY: 50,
          orbitCamera: camera,
          screenToWcs: () => ({ x: 0, y: 0 })
        })
      ).toBeNull()
    })
  })
})
