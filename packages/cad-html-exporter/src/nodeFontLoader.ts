import { readdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import type { AcDbDatabase } from '@mlightcad/data-model'
import {
  type FontInfo,
  type FontLoader,
  type FontLoadStatus,
  FontManager,
  MTextLayoutCache
} from '@mlightcad/mtext-renderer'
import { AcTrMTextRenderer } from '@mlightcad/three-renderer'

import { AcExHtmlFontError } from './AcExHtmlFontError.js'
import type { AcExHtmlFontsMode } from './exportOptions.js'
import { nodeFetchBytes } from './nodeProxy.js'

/** Same CDN root the viewer uses (`…/cad-data/fonts/`). */
export const DEFAULT_EXPORT_FONTS_URL =
  'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main/fonts/'

const DEFAULT_FONTS_PRESET = 'modern' as const

const FONT_EXTS = new Set(['.shx', '.ttf', '.otf', '.woff', '.woff2'])

/** Font-related export options read by this module. */
export interface ExportFontsOptions {
  fontsDir?: string
  fontsUrl?: string
  fontsMode?: AcExHtmlFontsMode
}

/**
 * Export-scoped font state returned by {@link setupExportTextRendering}.
 * @internal
 */
export interface ExportFontsSession {
  /** `true` for `fontsMode: 'strict-offline'`. */
  readonly strict: boolean
  /**
   * Throws {@link AcExHtmlFontError} when strict mode saw a font that is
   * missing or unreadable. No-op in the default mode.
   */
  assertFontsAvailable(): void
}

const DEFAULT_FONTS_SESSION: ExportFontsSession = {
  strict: false,
  assertFontsAvailable() {}
}

/**
 * Validates the font options before any expensive work. Only
 * `fontsMode: 'strict-offline'` adds requirements: `fontsDir` must be set and
 * name a readable directory.
 *
 * @throws {AcExHtmlFontError}
 */
export async function validateExportFontsOptions(
  options: ExportFontsOptions
): Promise<void> {
  const mode: unknown = options.fontsMode
  if (mode === undefined || mode === 'default') return
  if (mode !== 'strict-offline') {
    throw new AcExHtmlFontError({
      code: 'invalid-fonts-mode',
      message: `Unsupported fontsMode ${JSON.stringify(mode)}. Use 'default' or 'strict-offline'.`
    })
  }
  const { fontsDir } = options
  if (!fontsDir?.trim()) {
    throw new AcExHtmlFontError({
      code: 'fonts-dir-required',
      message:
        'fontsMode strict-offline requires fontsDir: a local font library (a folder of SHX/TTF/WOFF files, that folder with fonts.json, or a cad-data checkout). The exporter never downloads fonts in this mode.'
    })
  }
  await readStrictFontDirectory(fontsDir)
}

async function readStrictFontDirectory(
  fontsDir: string
): Promise<{ root: string; files: string[] }> {
  try {
    const root = await resolveLocalFontRoot(fontsDir)
    return { root, files: await readdir(root) }
  } catch (cause) {
    throw new AcExHtmlFontError({
      code: 'fonts-dir-unreadable',
      fontsDir,
      message: `fontsDir "${fontsDir}" cannot be read (${errorMessage(cause)}). Point fontsDir at an existing, readable font library folder.`,
      cause
    })
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Collects fonts that strict offline mode could not provide, across the
 * preload and on-demand loads, so one error can list all of them.
 */
class StrictFontTracker {
  private readonly missing = new Set<string>()
  private readonly unreadable = new Map<string, string>()

  constructor(private readonly fontsDir: string) {}

  reportMissing(name: string): void {
    this.missing.add(name)
  }

  reportUnreadable(name: string, detail: string): void {
    this.unreadable.set(name, detail)
  }

  assertNoFailures(): void {
    // A face that loaded since it was reported (for example through an alias)
    // is not a failure.
    const isFailed = (name: string) => !FontManager.instance.isFontLoaded(name)
    const missingFonts = [...this.missing].filter(isFailed).sort()
    const unreadable = [...this.unreadable].filter(([name]) => isFailed(name))
    if (missingFonts.length === 0 && unreadable.length === 0) return
    const lines = [
      `Strict offline fonts: the drawing needs fonts that are not usable from fontsDir "${this.fontsDir}".`
    ]
    if (missingFonts.length > 0) {
      lines.push(`Missing fonts: ${missingFonts.join(', ')}.`)
    }
    if (unreadable.length > 0) {
      lines.push(
        `Unreadable fonts: ${unreadable
          .map(([name, detail]) => `${name} (${detail})`)
          .join(', ')}.`
      )
    }
    lines.push(
      'Add the missing font files to fontsDir (or list them in its fonts.json), repair or replace unreadable files, or omit fontsMode strict-offline to export without them.'
    )
    throw new AcExHtmlFontError({
      code: 'fonts-unavailable',
      fontsDir: this.fontsDir,
      message: lines.join(' '),
      missingFonts,
      unreadableFonts: unreadable.map(([name]) => name).sort()
    })
  }
}

/**
 * Initializes main-thread MText rendering and a Node-capable font loader.
 *
 * Headless export previously never called {@link AcTrMTextRenderer.initialize},
 * so every TEXT/MTEXT `asyncDraw` failed with "not initialized" and produced
 * empty geometry. THREE.FileLoader (XHR) also does not work in Node, so the
 * default CDN loader is replaced with `fetch` + {@link FontManager.cacheFont}.
 *
 * With `fontsMode: 'strict-offline'` only the local loader is installed (before
 * any font work), no remote URL is configured, and any default, symbol, or
 * drawing font that is missing or unreadable is reported through the returned
 * session instead of being logged.
 */
export async function setupExportTextRendering(
  options: ExportFontsOptions
): Promise<ExportFontsSession> {
  await validateExportFontsOptions(options)
  const fontManager = FontManager.instance
  let session = DEFAULT_FONTS_SESSION
  if (options.fontsMode === 'strict-offline') {
    const fontsDir = options.fontsDir as string
    const tracker = new StrictFontTracker(fontsDir)
    // Build the local loader before release() so a failure leaves the previous
    // loader and in-memory cache intact for a later retry or default export.
    const loader = await createLocalFontLoader(fontsDir, tracker)
    // Faces cached by an earlier export in this process would otherwise
    // satisfy lookups without ever touching fontsDir.
    fontManager.release()
    fontManager.setFontLoader(loader)
    session = {
      strict: true,
      assertFontsAvailable: () => tracker.assertNoFailures()
    }
  }
  // IndexedDB is unavailable in Node; skip cache lookups/writes.
  fontManager.enableFontCache = false
  fontManager.setDefaultFonts(DEFAULT_FONTS_PRESET)
  fontManager.lazyFontLoading = true
  fontManager.awaitFontsBeforeDraw = true

  const mtext = AcTrMTextRenderer.getInstance()
  mtext.setRenderMode('main')
  // Main mode does not need a worker URL.
  mtext.initialize()
  // Headless export builds per-layer AcTrBatchedGroup trees and never runs the
  // viewer's mesh-glyph InstancedMesh flush. Keep merge mode so TrueType glyphs
  // remain as Mesh children on each entity.
  mtext.setMeshGlyphInstancing(false)
  // Repeated labels reuse one cached layout. Export only reads glyph
  // geometry (batches copy it, unbatched clones alias it) and never hands
  // buffers to a worker, so cache hits can share geometry instead of
  // copying it.
  MTextLayoutCache.configure({ enabled: true, shareGeometry: true })
  await mtext.setDefaultFonts(DEFAULT_FONTS_PRESET)
  await mtext.setLazyFontLoading(true)
  await mtext.setAwaitFontsBeforeDraw(true)

  if (!session.strict) {
    if (options.fontsDir) {
      const loader = await createLocalFontLoader(options.fontsDir)
      fontManager.setFontLoader(loader)
    } else {
      const baseUrl = normalizeFontsBaseUrl(
        options.fontsUrl ?? DEFAULT_EXPORT_FONTS_URL
      )
      const loader = createFetchFontLoader(baseUrl)
      fontManager.setFontLoader(loader)
      fontManager.baseUrl = baseUrl
    }
  }

  // Warm default / symbol faces so the first text entities do not race CDN I/O.
  try {
    const statuses = await fontManager.loadFontsByNames([
      ...fontManager.getFontsToLoad()
    ])
    if (!session.strict) warnFailedFonts(statuses)
  } catch (error) {
    if (session.strict) throw error
    warnFontPreloadFailure('default', error)
  }
  session.assertFontsAvailable()
  return session
}

/**
 * Preloads faces referenced by the drawing text style table (plus defaults).
 * Mirrors the viewer's open-time style preload so glyph `asyncDraw` does not
 * serialize on per-entity CDN fetches.
 *
 * In strict offline mode (`session.strict`), faces that are missing or
 * unreadable make this throw {@link AcExHtmlFontError} instead of logging.
 */
export async function preloadDrawingFonts(
  database: AcDbDatabase,
  session: ExportFontsSession = DEFAULT_FONTS_SESSION
): Promise<void> {
  const fontManager = FontManager.instance
  const names = new Set<string>([...fontManager.getFontsToLoad()])
  try {
    const table = database.tables.textStyleTable
    for (const file of table?.fonts ?? []) {
      if (file) names.add(file)
    }
    if (table?.newIterator) {
      for (const record of table.newIterator()) {
        const style = (
          record as {
            textStyle?: {
              font?: string
              bigFont?: string
              extendedFont?: string
            }
          }
        ).textStyle
        if (style?.font) names.add(style.font)
        if (style?.bigFont) names.add(style.bigFont)
        if (style?.extendedFont) names.add(style.extendedFont)
      }
    }
  } catch {
    // Style table may be incomplete; on-demand loads still work.
  }
  if (names.size === 0) return
  try {
    const statuses = await fontManager.loadFontsByNames([...names])
    if (!session.strict) warnFailedFonts(statuses)
  } catch (error) {
    if (session.strict) throw error
    warnFontPreloadFailure('drawing', error)
  }
  session.assertFontsAvailable()
}

function warnFailedFonts(statuses: FontLoadStatus[]): void {
  const failed = statuses.filter(status => status.status === 'FailedToLoad')
  if (failed.length === 0) return
  console.warn(
    `[cad-html-exporter] failed to load fonts: ${failed
      .map(status => status.fontName)
      .join(', ')}. Mesh text will be missing from the export.`
  )
}

function warnFontPreloadFailure(kind: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  console.warn(
    `[cad-html-exporter] ${kind} font preload failed (${message}). Set HTTPS_PROXY or a Windows system proxy so the font CDN is reachable; otherwise mesh text is omitted.`
  )
}

function normalizeFontsBaseUrl(url: string): string {
  return url.endsWith('/') ? url : `${url}/`
}

/**
 * Maps a jsDelivr GitHub fonts base URL to raw `fonts.json` on the repo
 * default branch (same fallback as `@mlightcad/mtext-renderer`).
 */
function gitHubRawFontsJsonUrl(baseUrl: string): string | null {
  const match = baseUrl.match(
    /^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)(?:@[^/]+)?\/(.*)$/i
  )
  if (!match) return null
  const owner = match[1]
  const repo = match[2]
  const path = match[3].endsWith('/') ? match[3] : `${match[3]}/`
  return `https://raw.githubusercontent.com/${owner}/${repo}/main/${path}fonts.json`
}

function fontTypeForFile(file: string): 'mesh' | 'shx' {
  const ext = extname(file).toLowerCase()
  return ext === '.shx' ? 'shx' : 'mesh'
}

function stemOf(file: string): string {
  const ext = extname(file)
  return (ext ? file.slice(0, -ext.length) : file).toLowerCase()
}

/**
 * Resolves a local font library.
 *
 * Accepts a folder of face files, that folder when it also contains
 * `fonts.json`, or a cad-data checkout whose faces live in `fonts/`.
 */
export async function resolveLocalFontRoot(fontsDir: string): Promise<string> {
  if (await readFontCatalog(fontsDir)) return fontsDir
  const nested = join(fontsDir, 'fonts')
  if (await readFontCatalog(nested)) return nested
  return fontsDir
}

async function readFontCatalog(root: string): Promise<FontInfo[] | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(join(root, 'fonts.json'), 'utf8')
    ) as unknown
    return Array.isArray(parsed) ? (parsed as FontInfo[]) : undefined
  } catch {
    return undefined
  }
}

function indexLocalFont(
  entries: Map<string, { info: FontInfo; path: string }>,
  info: FontInfo,
  path: string
): void {
  const keys = new Set<string>([stemOf(info.file)])
  for (const alias of info.name) {
    const key = stemOf(alias)
    if (key) keys.add(key)
  }
  for (const key of keys) {
    if (!entries.has(key)) entries.set(key, { info, path })
  }
}

async function createLocalFontLoader(
  fontsDir: string,
  tracker?: StrictFontTracker
): Promise<FontLoader> {
  const listing = tracker ? await readStrictFontDirectory(fontsDir) : undefined
  const root = listing?.root ?? (await resolveLocalFontRoot(fontsDir))
  const entries = new Map<string, { info: FontInfo; path: string }>()
  const fonts: FontInfo[] = []
  const catalog = await readFontCatalog(root)

  if (catalog) {
    for (const item of catalog) {
      if (!item?.file) continue
      const info: FontInfo = {
        name: item.name?.length ? item.name : [stemOf(item.file)],
        file: item.file,
        type: item.type ?? fontTypeForFile(item.file),
        url: '',
        source: 'cache',
        encoding: item.encoding
      }
      fonts.push(info)
      indexLocalFont(entries, info, join(root, item.file))
    }
  }

  const files = listing?.files ?? (await readdir(root))
  for (const file of files) {
    const ext = extname(file).toLowerCase()
    if (!FONT_EXTS.has(ext)) continue
    const stem = stemOf(file)
    if (entries.has(stem)) continue
    const info: FontInfo = {
      name: [stem],
      file,
      type: fontTypeForFile(file),
      url: '',
      source: 'cache'
    }
    fonts.push(info)
    indexLocalFont(entries, info, join(root, file))
  }

  return {
    get baseUrl() {
      return fontsDir
    },
    set baseUrl(_value: string) {
      // Local catalog is fixed at construction time.
    },
    async getAvailableFonts() {
      return fonts
    },
    async load(fontNames: readonly string[]): Promise<FontLoadStatus[]> {
      const statuses: FontLoadStatus[] = []
      for (const name of fontNames) {
        const key = stemOf(name)
        if (!key) continue
        if (FontManager.instance.isFontLoaded(key)) {
          statuses.push({ fontName: key, url: '', status: 'Success' })
          continue
        }
        const entry = entries.get(key)
        if (!entry) {
          tracker?.reportMissing(key)
          statuses.push({ fontName: key, url: '', status: 'NotFound' })
          continue
        }
        const fileStem = stemOf(entry.info.file)
        // FontManager.cacheFont early-returns when the file stem is already
        // loaded and does not apply new aliases. Re-register under the
        // requested key so catalog aliases (romans → face-one.shx) resolve.
        if (
          FontManager.instance.isFontLoaded(fileStem) &&
          FontManager.instance.isFontLoaded(key)
        ) {
          statuses.push({ fontName: key, url: '', status: 'Success' })
          continue
        }
        try {
          const buf = await readFile(entry.path)
          const ab = new ArrayBuffer(buf.byteLength)
          new Uint8Array(ab).set(buf)
          // When only the file stem is loaded, cache under the alias name so
          // isFontLoaded(key) becomes true (cacheFont skips alias fan-out for
          // an already-loaded primary file name).
          const cacheFile =
            FontManager.instance.isFontLoaded(fileStem) &&
            !FontManager.instance.isFontLoaded(key)
              ? `${key}${extname(entry.info.file)}`
              : entry.info.file
          const status = await FontManager.instance.cacheFont(
            ab,
            cacheFile,
            entry.info.name,
            entry.info.encoding
          )
          if (status.status !== 'Success') {
            tracker?.reportUnreadable(key, `${entry.path}: not a valid font`)
          }
          statuses.push(status)
        } catch (error) {
          // A catalog entry whose file is absent counts as missing.
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            tracker?.reportMissing(key)
          } else {
            tracker?.reportUnreadable(
              key,
              `${entry.path}: ${errorMessage(error)}`
            )
          }
          statuses.push({ fontName: key, url: '', status: 'FailedToLoad' })
        }
      }
      return statuses
    }
  }
}

function createFetchFontLoader(baseUrl: string): FontLoader {
  let available: FontInfo[] = []
  let availablePromise: Promise<FontInfo[]> | null = null
  let catalogRefreshPromise: Promise<void> | null = null
  let catalogRefreshAttempted = false
  let gitHubRawCatalogPromise: Promise<boolean> | null = null
  let gitHubRawCatalogAttempted = false
  const byName = new Map<string, FontInfo>()
  let currentBase = baseUrl

  function applyCatalog(fonts: FontInfo[], fileBaseUrl: string): void {
    byName.clear()
    for (const font of fonts) {
      font.url = `${fileBaseUrl}${font.file}`
      for (const alias of font.name) {
        byName.set(alias.toLowerCase(), font)
      }
      byName.set(stemOf(font.file), font)
    }
    available = fonts
  }

  async function fetchCatalogJson(
    url: string,
    bypassHttpCache?: boolean
  ): Promise<FontInfo[]> {
    const response = await nodeFetchBytes(
      url,
      bypassHttpCache ? { bypassHttpCache: true } : undefined
    )
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `Failed to fetch font catalog: ${url} (${response.status})`
      )
    }
    return JSON.parse(new TextDecoder().decode(response.bytes)) as FontInfo[]
  }

  async function ensureCatalog(): Promise<FontInfo[]> {
    if (available.length > 0) return available
    if (availablePromise) return availablePromise
    const url = `${currentBase}fonts.json`
    const baseAtStart = currentBase
    availablePromise = (async () => {
      const fonts = await fetchCatalogJson(url)
      if (currentBase !== baseAtStart) return ensureCatalog()
      applyCatalog(fonts, currentBase)
      return fonts
    })().finally(() => {
      availablePromise = null
    })
    return availablePromise
  }

  async function refreshCatalogFromCdn(): Promise<void> {
    const baseAtStart = currentBase
    const fonts = await fetchCatalogJson(`${currentBase}fonts.json`, true)
    if (currentBase !== baseAtStart) return
    applyCatalog(fonts, currentBase)
  }

  async function replaceCatalogFromGitHubRaw(): Promise<boolean> {
    const rawUrl = gitHubRawFontsJsonUrl(currentBase)
    if (!rawUrl) return false
    const baseAtStart = currentBase
    try {
      const fonts = await fetchCatalogJson(rawUrl, true)
      if (currentBase !== baseAtStart) return false
      applyCatalog(fonts, currentBase)
      return true
    } catch {
      return false
    }
  }

  /**
   * Stale jsDelivr branch `fonts.json` can omit newly published faces. Revalidate
   * once per baseUrl, then fall back once to GitHub raw (mirrors DefaultFontLoader).
   */
  async function ensureCatalogRefreshedOnce(
    neededNames: readonly string[]
  ): Promise<void> {
    if (catalogRefreshPromise) {
      await catalogRefreshPromise
    } else if (!catalogRefreshAttempted) {
      catalogRefreshAttempted = true
      const promise = refreshCatalogFromCdn()
        .catch(() => undefined)
        .finally(() => {
          if (catalogRefreshPromise === promise) catalogRefreshPromise = null
        })
      catalogRefreshPromise = promise
      await promise
    }

    const stillMissing = neededNames.some(name => {
      const key = stemOf(name)
      return key.length > 0 && !byName.has(key)
    })
    if (!stillMissing) return

    if (gitHubRawCatalogPromise) {
      await gitHubRawCatalogPromise
      return
    }
    if (gitHubRawCatalogAttempted) return
    gitHubRawCatalogAttempted = true
    const promise = replaceCatalogFromGitHubRaw().finally(() => {
      if (gitHubRawCatalogPromise === promise) gitHubRawCatalogPromise = null
    })
    gitHubRawCatalogPromise = promise
    await promise
  }

  return {
    get baseUrl() {
      return currentBase
    },
    set baseUrl(value: string) {
      const next = normalizeFontsBaseUrl(value)
      if (next === currentBase) return
      currentBase = next
      available = []
      byName.clear()
      availablePromise = null
      catalogRefreshPromise = null
      catalogRefreshAttempted = false
      gitHubRawCatalogPromise = null
      gitHubRawCatalogAttempted = false
    },
    async getAvailableFonts() {
      return ensureCatalog()
    },
    async load(fontNames: readonly string[]): Promise<FontLoadStatus[]> {
      await ensureCatalog()
      const missingFromCatalog = fontNames.some(name => {
        const key = stemOf(name)
        return key.length > 0 && !byName.has(key)
      })
      if (missingFromCatalog) {
        await ensureCatalogRefreshedOnce(fontNames)
      }
      const statuses: FontLoadStatus[] = []
      for (const name of fontNames) {
        const key = stemOf(name)
        if (!key) continue
        if (FontManager.instance.isFontLoaded(key)) {
          statuses.push({ fontName: key, url: '', status: 'Success' })
          continue
        }
        const info = byName.get(key)
        if (!info) {
          statuses.push({ fontName: key, url: '', status: 'NotFound' })
          continue
        }
        const fileStem = stemOf(info.file)
        if (FontManager.instance.isFontLoaded(fileStem)) {
          statuses.push({ fontName: key, url: info.url, status: 'Success' })
          continue
        }
        try {
          const response = await nodeFetchBytes(info.url)
          if (response.status < 200 || response.status >= 300) {
            statuses.push({
              fontName: key,
              url: info.url,
              status: 'FailedToLoad'
            })
            continue
          }
          const ab = new ArrayBuffer(response.bytes.byteLength)
          new Uint8Array(ab).set(response.bytes)
          const status = await FontManager.instance.cacheFont(
            ab,
            basename(info.file),
            info.name
          )
          statuses.push({
            fontName: key,
            url: info.url,
            status: status.status
          })
        } catch {
          statuses.push({
            fontName: key,
            url: info.url,
            status: 'FailedToLoad'
          })
        }
      }
      return statuses
    }
  }
}
