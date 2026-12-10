import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AcDbDatabase, AcDbFileType } from '@mlightcad/data-model'
import { FontManager } from '@mlightcad/mtext-renderer'

import { AcExHtmlFontError } from '../src/AcExHtmlFontError'
import { convertDatabaseToSnapshot } from '../src/convertDatabase'
import { withWorkingDatabase } from '../src/withWorkingDatabase'
import {
  blockNetwork,
  fakeShx,
  type NetworkBlock,
  REQUIRED_FACES
} from './helpers/strictFonts'

jest.mock('../src/nodeProxy', () => ({
  nodeFetchBytes: jest.fn()
}))

function dxfWithTextStyleFont(font: string): string {
  const pairs: Array<[number, string | number]> = [
    [0, 'SECTION'],
    [2, 'TABLES'],
    [0, 'TABLE'],
    [2, 'STYLE'],
    [70, 1],
    [0, 'STYLE'],
    [2, 'Standard'],
    [70, 0],
    [40, 0],
    [41, 1],
    [50, 0],
    [71, 0],
    [42, 2.5],
    [3, font],
    [4, ''],
    [0, 'ENDTAB'],
    [0, 'TABLE'],
    [2, 'LAYER'],
    [70, 1],
    [0, 'LAYER'],
    [2, '0'],
    [70, 0],
    [62, 7],
    [6, 'CONTINUOUS'],
    [0, 'ENDTAB'],
    [0, 'ENDSEC'],
    [0, 'SECTION'],
    [2, 'ENTITIES'],
    [0, 'LINE'],
    [8, '0'],
    [10, 0],
    [20, 0],
    [30, 0],
    [11, 100],
    [21, 0],
    [31, 0],
    [0, 'TEXT'],
    [8, '0'],
    [10, 10],
    [20, 10],
    [30, 0],
    [40, 10],
    [1, 'Hello'],
    [7, 'Standard'],
    [0, 'ENDSEC'],
    [0, 'EOF']
  ]
  return pairs.map(([code, value]) => `${code}\n${value}`).join('\n') + '\n'
}

/** MTEXT whose body asks for an inline face that is not the style font. */
function dxfWithInlineMtextFont(styleFont: string, inlineFont: string): string {
  const pairs: Array<[number, string | number]> = [
    [0, 'SECTION'],
    [2, 'TABLES'],
    [0, 'TABLE'],
    [2, 'STYLE'],
    [70, 1],
    [0, 'STYLE'],
    [2, 'Standard'],
    [70, 0],
    [40, 0],
    [41, 1],
    [50, 0],
    [71, 0],
    [42, 2.5],
    [3, styleFont],
    [4, ''],
    [0, 'ENDTAB'],
    [0, 'TABLE'],
    [2, 'LAYER'],
    [70, 1],
    [0, 'LAYER'],
    [2, '0'],
    [70, 0],
    [62, 7],
    [6, 'CONTINUOUS'],
    [0, 'ENDTAB'],
    [0, 'ENDSEC'],
    [0, 'SECTION'],
    [2, 'ENTITIES'],
    [0, 'MTEXT'],
    [8, '0'],
    [10, 10],
    [20, 10],
    [30, 0],
    [40, 10],
    [41, 100],
    [71, 1],
    [72, 5],
    [1, `{\\f${inlineFont}|c0;Inline}`],
    [7, 'Standard'],
    [0, 'ENDSEC'],
    [0, 'EOF']
  ]
  return pairs.map(([code, value]) => `${code}\n${value}`).join('\n') + '\n'
}

async function readDxf(dxf: string): Promise<AcDbDatabase> {
  const bytes = Buffer.from(dxf)
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  )
  const database = new AcDbDatabase()
  await withWorkingDatabase(database, () =>
    database.read(buffer, { fileName: 'strict.dxf' }, AcDbFileType.DXF)
  )
  return database
}

describe('strict-offline font export of a drawing', () => {
  let fontsDir: string
  let network: NetworkBlock

  beforeEach(async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    network = blockNetwork()
    FontManager.instance.release()
    fontsDir = await mkdtemp(join(tmpdir(), 'acex-strict-export-'))
    await mkdir(fontsDir, { recursive: true })
    for (const face of [...REQUIRED_FACES, 'romans']) {
      await writeFile(join(fontsDir, `${face}.shx`), fakeShx())
    }
  })

  afterEach(async () => {
    network.restore()
    jest.restoreAllMocks()
    await rm(fontsDir, { recursive: true, force: true })
  })

  const expectNoNetwork = () => network.expectNoRequests()

  it('exports with every font local and the network blocked', async () => {
    const database = await readDxf(dxfWithTextStyleFont('romans.shx'))
    const snapshot = await convertDatabaseToSnapshot(database, {
      fontsDir,
      fontsMode: 'strict-offline'
    })
    expect(snapshot).toBeDefined()
    expect(FontManager.instance.isFontLoaded('romans')).toBe(true)
    expectNoNetwork()
  })

  it('fails with the missing font instead of exporting without it', async () => {
    const database = await readDxf(dxfWithTextStyleFont('arial.ttf'))
    const error = await convertDatabaseToSnapshot(database, {
      fontsDir,
      fontsMode: 'strict-offline'
    }).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(AcExHtmlFontError)
    expect((error as AcExHtmlFontError).missingFonts).toContain('arial')
    expect((error as AcExHtmlFontError).message).toContain(fontsDir)
    expectNoNetwork()
  })

  it('fails when an inline MText face is missing after drawing', async () => {
    const database = await readDxf(
      dxfWithInlineMtextFont('romans.shx', 'Arial.ttf')
    )
    const error = await convertDatabaseToSnapshot(database, {
      fontsDir,
      fontsMode: 'strict-offline'
    }).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(AcExHtmlFontError)
    expect((error as AcExHtmlFontError).missingFonts).toContain('arial')
    expectNoNetwork()
  })

  it('without fontsMode a missing font is not fatal', async () => {
    const database = await readDxf(dxfWithTextStyleFont('arial.ttf'))
    await expect(
      convertDatabaseToSnapshot(database, { fontsDir })
    ).resolves.toBeDefined()
    expectNoNetwork()
  })
})
