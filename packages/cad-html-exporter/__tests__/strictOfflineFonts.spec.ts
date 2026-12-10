import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AcDbDatabase } from '@mlightcad/data-model'
import { FontManager } from '@mlightcad/mtext-renderer'

import { AcExHtmlFontError } from '../src/AcExHtmlFontError'
import {
  preloadDrawingFonts,
  setupExportTextRendering,
  validateExportFontsOptions
} from '../src/nodeFontLoader'
import { nodeFetchBytes } from '../src/nodeProxy'
import {
  blockNetwork,
  fakeShx,
  type NetworkBlock,
  REQUIRED_FACES
} from './helpers/strictFonts'

jest.mock('../src/nodeProxy', () => ({
  nodeFetchBytes: jest.fn()
}))

async function writeFaces(dir: string, faces: readonly string[]) {
  await mkdir(dir, { recursive: true })
  for (const face of faces) {
    await writeFile(join(dir, `${face}.shx`), fakeShx())
  }
}

function databaseWithStyleFonts(...fonts: string[]): AcDbDatabase {
  return {
    tables: { textStyleTable: { fonts } }
  } as unknown as AcDbDatabase
}

describe('fontsMode strict-offline', () => {
  const tempDirs: string[] = []
  let network: NetworkBlock

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'acex-strict-fonts-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    network = blockNetwork()
    FontManager.instance.release()
  })

  afterEach(async () => {
    network.restore()
    jest.restoreAllMocks()
    await Promise.all(
      tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
    )
  })

  const expectNoNetwork = () => network.expectNoRequests()

  async function fontError(
    promise: Promise<unknown>
  ): Promise<AcExHtmlFontError> {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(AcExHtmlFontError)
    return error as AcExHtmlFontError
  }

  describe('local library layouts', () => {
    const layouts: Array<[string, (root: string) => Promise<string>]> = [
      [
        'a plain folder of faces',
        async root => {
          await writeFaces(root, [...REQUIRED_FACES, 'romans'])
          return root
        }
      ],
      [
        'a folder with fonts.json aliases',
        async root => {
          await writeFaces(root, [...REQUIRED_FACES, 'face-one'])
          await writeFile(
            join(root, 'fonts.json'),
            JSON.stringify([
              { name: ['romans'], file: 'face-one.shx', type: 'shx' }
            ])
          )
          return root
        }
      ],
      [
        'a cad-data checkout with faces in fonts/',
        async root => {
          const fonts = join(root, 'fonts')
          await writeFaces(fonts, [...REQUIRED_FACES, 'romans'])
          await writeFile(join(fonts, 'fonts.json'), '[]')
          return root
        }
      ]
    ]

    it.each(layouts)(
      'loads every needed font from %s without any network access',
      async (_name, build) => {
        const fontsDir = await build(await makeDir())
        const session = await setupExportTextRendering({
          fontsDir,
          fontsMode: 'strict-offline'
        })
        await preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
        expect(session.strict).toBe(true)
        expect(() => session.assertFontsAvailable()).not.toThrow()
        for (const face of [...REQUIRED_FACES, 'romans']) {
          expect(FontManager.instance.isFontLoaded(face)).toBe(true)
        }
        expectNoNetwork()
      }
    )

    it('ignores fontsUrl and never contacts it', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      await setupExportTextRendering({
        fontsDir,
        fontsUrl: 'https://fonts.invalid/',
        fontsMode: 'strict-offline'
      })
      expectNoNetwork()
    })

    it('does not let faces from an earlier export satisfy a later one', async () => {
      const first = await makeDir()
      await writeFaces(first, [...REQUIRED_FACES, 'romans'])
      await setupExportTextRendering({
        fontsDir: first,
        fontsMode: 'strict-offline'
      })
      const second = await makeDir()
      await writeFaces(second, REQUIRED_FACES)
      const session = await setupExportTextRendering({
        fontsDir: second,
        fontsMode: 'strict-offline'
      })
      const error = await fontError(
        preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
      )
      expect(error.missingFonts).toEqual(['romans'])
    })

    it('registers a catalog alias after its file stem is already loaded', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, [...REQUIRED_FACES, 'face-one'])
      await writeFile(
        join(fontsDir, 'fonts.json'),
        JSON.stringify([
          { name: ['romans'], file: 'face-one.shx', type: 'shx' }
        ])
      )
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      // Load the file stem first so the alias path cannot rely on cacheFont's
      // initial registration of entry.info.name.
      await preloadDrawingFonts(
        databaseWithStyleFonts('face-one.shx'),
        session
      )
      await preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
      expect(FontManager.instance.isFontLoaded('romans')).toBe(true)
      expect(() => session.assertFontsAvailable()).not.toThrow()
      expectNoNetwork()
    })
  })

  describe('failures', () => {
    it('requires fontsDir and does not fall back to the remote library', async () => {
      const error = await fontError(
        setupExportTextRendering({ fontsMode: 'strict-offline' })
      )
      expect(error.code).toBe('fonts-dir-required')
      expect(error.message).toContain('fontsDir')
      await fontError(
        validateExportFontsOptions({
          fontsMode: 'strict-offline',
          fontsUrl: 'https://fonts.invalid/'
        })
      )
      await fontError(
        validateExportFontsOptions({
          fontsMode: 'strict-offline',
          fontsDir: ' '
        })
      )
      expectNoNetwork()
    })

    it('rejects a fontsDir that cannot be read', async () => {
      const fontsDir = join(await makeDir(), 'does-not-exist')
      const error = await fontError(
        setupExportTextRendering({ fontsDir, fontsMode: 'strict-offline' })
      )
      expect(error.code).toBe('fonts-dir-unreadable')
      expect(error.fontsDir).toBe(fontsDir)
      expect(error.message).toContain(fontsDir)
      expectNoNetwork()
    })

    it('rejects an unknown fontsMode', async () => {
      const error = await fontError(
        validateExportFontsOptions({
          fontsMode: 'offline' as unknown as 'strict-offline'
        })
      )
      expect(error.code).toBe('invalid-fonts-mode')
    })

    it('lists default faces the library does not provide', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, ['simsun', 'simplex'])
      const error = await fontError(
        setupExportTextRendering({ fontsDir, fontsMode: 'strict-offline' })
      )
      expect(error.code).toBe('fonts-unavailable')
      expect(error.missingFonts).toEqual(['amgdt', 'hztxt'])
      expect(error.unreadableFonts).toEqual([])
      expect(error.message).toContain(fontsDir)
      expect(error.message).toContain('amgdt, hztxt')
      expectNoNetwork()
    })

    it('lists a drawing font that is missing from fontsDir', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      const error = await fontError(
        preloadDrawingFonts(
          databaseWithStyleFonts('romans.shx', 'Arial.ttf'),
          session
        )
      )
      expect(error.code).toBe('fonts-unavailable')
      expect(error.missingFonts).toEqual(['arial', 'romans'])
      expect(error.message).toContain('Missing fonts: arial, romans')
      expectNoNetwork()
    })

    it('treats a catalog face whose file is absent as missing', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      await writeFile(
        join(fontsDir, 'fonts.json'),
        JSON.stringify([{ name: ['romans'], file: 'romans.shx', type: 'shx' }])
      )
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      const error = await fontError(
        preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
      )
      expect(error.missingFonts).toEqual(['romans'])
      expect(error.unreadableFonts).toEqual([])
    })

    it('lists a font file that cannot be read', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      // A directory with a face name: listed, but readFile fails (EISDIR).
      await mkdir(join(fontsDir, 'romans.shx'))
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      const error = await fontError(
        preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
      )
      expect(error.code).toBe('fonts-unavailable')
      expect(error.unreadableFonts).toEqual(['romans'])
      expect(error.missingFonts).toEqual([])
      expect(error.message).toContain('Unreadable fonts: romans')
      expect(error.message).toContain(join(fontsDir, 'romans.shx'))
      expectNoNetwork()
    })

    it('lists a font file that is not a valid font', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      await writeFile(join(fontsDir, 'romans.shx'), 'not a font')
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      const error = await fontError(
        preloadDrawingFonts(databaseWithStyleFonts('romans.shx'), session)
      )
      expect(error.unreadableFonts).toEqual(['romans'])
    })

    it('reports faces requested on demand while drawing', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, REQUIRED_FACES)
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'strict-offline'
      })
      await preloadDrawingFonts(databaseWithStyleFonts(), session)
      expect(() => session.assertFontsAvailable()).not.toThrow()

      await FontManager.instance.requestFont('inline-only.ttf')
      const error = await fontError(
        Promise.resolve().then(() => session.assertFontsAvailable())
      )
      expect(error.missingFonts).toEqual(['inline-only'])
      expectNoNetwork()
    })
  })

  describe('default mode', () => {
    it('keeps using the remote library when fontsDir is omitted', async () => {
      ;(nodeFetchBytes as jest.Mock).mockResolvedValue({
        status: 200,
        bytes: new TextEncoder().encode('[]')
      })
      const session = await setupExportTextRendering({})
      expect(session.strict).toBe(false)
      expect(nodeFetchBytes).toHaveBeenCalledWith(
        'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main/fonts/fonts.json',
        undefined
      )
    })

    it('does not fail the export when a local font is missing or unreadable', async () => {
      const fontsDir = await makeDir()
      await writeFaces(fontsDir, ['simsun'])
      await mkdir(join(fontsDir, 'romans.shx'))
      const session = await setupExportTextRendering({ fontsDir })
      await expect(
        preloadDrawingFonts(
          databaseWithStyleFonts('romans.shx', 'Arial.ttf'),
          session
        )
      ).resolves.toBeUndefined()
      expect(() => session.assertFontsAvailable()).not.toThrow()
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('failed to load fonts')
      )
      expectNoNetwork()
    })

    it('treats fontsMode "default" like an omitted fontsMode', async () => {
      const fontsDir = await makeDir()
      const session = await setupExportTextRendering({
        fontsDir,
        fontsMode: 'default'
      })
      expect(session.strict).toBe(false)
    })
  })
})
