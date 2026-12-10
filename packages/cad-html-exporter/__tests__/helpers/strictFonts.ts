import http from 'node:http'
import https from 'node:https'

import * as THREE from 'three'

import { nodeFetchBytes } from '../../src/nodeProxy'

/** Faces the exporter itself requires (`modern` default + symbol presets). */
export const REQUIRED_FACES = ['simsun', 'hztxt', 'simplex', 'amgdt']

/**
 * Smallest SHAPES font the parser accepts (one glyph, no strokes). Built at
 * test time so no real font is bundled or redistributed.
 */
export function fakeShx(): Buffer {
  const body = Buffer.alloc(4 + 2 + 4 + 3)
  body.writeInt16LE(1, 4)
  body.writeUInt16LE(65, 6)
  body.writeUInt16LE(3, 8)
  body.set([0x41, 0, 0], 10)
  return Buffer.concat([
    Buffer.from('AutoCAD-86 shapes 1.0\r\n'),
    Buffer.from([0x1a]),
    body
  ])
}

export interface NetworkBlock {
  /**
   * Asserts that no font request reached `fetch`, `http(s)`, the proxy
   * helper, or THREE.FileLoader (DefaultFontLoader's CDN path).
   */
  expectNoRequests(): void
  restore(): void
}

/**
 * Makes every outbound path the exporter can use fail loudly and records
 * whether it was touched. The spec must `jest.mock('../src/nodeProxy')`.
 */
export function blockNetwork(): NetworkBlock {
  const fetchMock = jest.fn().mockRejectedValue(new Error('network blocked'))
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetchMock as unknown as typeof fetch
  ;(nodeFetchBytes as jest.Mock).mockReset()
  const spies: jest.SpyInstance[] = []
  for (const mod of [http, https]) {
    for (const method of ['get', 'request'] as const) {
      spies.push(
        jest.spyOn(mod, method).mockImplementation(() => {
          throw new Error('network blocked')
        })
      )
    }
  }
  // DefaultFontLoader uses THREE.FileLoader, not fetch/nodeFetchBytes. Spy it
  // so a regression that leaves DefaultFontLoader installed still fails tests.
  spies.push(
    jest
      .spyOn(THREE.FileLoader.prototype, 'loadAsync')
      .mockRejectedValue(new Error('network blocked'))
  )
  return {
    expectNoRequests() {
      expect(fetchMock).not.toHaveBeenCalled()
      expect(nodeFetchBytes).not.toHaveBeenCalled()
      for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    },
    restore() {
      globalThis.fetch = originalFetch
      for (const spy of spies) spy.mockRestore()
    }
  }
}
