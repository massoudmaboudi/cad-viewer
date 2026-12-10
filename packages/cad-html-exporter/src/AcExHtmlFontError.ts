/**
 * Why a {@link AcExHtmlFontError} was raised.
 *
 * - `fonts-dir-required` — `fontsMode: 'strict-offline'` without `fontsDir`.
 * - `fonts-dir-unreadable` — `fontsDir` does not exist or cannot be listed.
 * - `fonts-unavailable` — fonts the export needs are missing from `fontsDir`
 *   or could not be read.
 * - `invalid-fonts-mode` — `fontsMode` is not a supported value.
 */
export type AcExHtmlFontErrorCode =
  | 'fonts-dir-required'
  | 'fonts-dir-unreadable'
  | 'fonts-unavailable'
  | 'invalid-fonts-mode'

/** Constructor input for {@link AcExHtmlFontError}. */
export interface AcExHtmlFontErrorInit {
  code: AcExHtmlFontErrorCode
  message: string
  fontsDir?: string
  missingFonts?: readonly string[]
  unreadableFonts?: readonly string[]
  cause?: unknown
}

/**
 * Thrown by the HTML exporter when `fontsMode: 'strict-offline'` cannot be
 * honored. The message is actionable and names `fontsDir`; the font lists are
 * available programmatically for tooling.
 */
export class AcExHtmlFontError extends Error {
  override readonly name = 'AcExHtmlFontError'
  /** Machine-readable failure category. */
  readonly code: AcExHtmlFontErrorCode
  /** The `fontsDir` the export was given, when one was given. */
  readonly fontsDir?: string
  /**
   * Face names (lower-case, no extension) the drawing needs that are not in
   * `fontsDir`, or are listed by its `fonts.json` but absent on disk.
   */
  readonly missingFonts: readonly string[]
  /**
   * Face names whose file exists in `fontsDir` but could not be read or
   * parsed as a font.
   */
  readonly unreadableFonts: readonly string[]
  /** Underlying I/O error, when there is one. */
  readonly cause?: unknown

  constructor(init: AcExHtmlFontErrorInit) {
    super(init.message)
    // The package compiles to ES5, where subclassing Error loses the prototype.
    Object.setPrototypeOf(this, AcExHtmlFontError.prototype)
    this.cause = init.cause
    this.code = init.code
    this.fontsDir = init.fontsDir
    this.missingFonts = init.missingFonts ?? []
    this.unreadableFonts = init.unreadableFonts ?? []
  }
}
