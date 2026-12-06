import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

jest.setTimeout(180_000)

it('preserves bundler hints on runtime plugin imports in published formats', () => {
  const packageDir = resolve(__dirname, '..')
  const outputDir = mkdtempSync(join(tmpdir(), 'cad-plugin-packaging-'))
  const viteCli = resolve(
    dirname(require.resolve('vite/package.json')),
    'bin/vite.js'
  )

  try {
    execFileSync(
      process.execPath,
      [
        viteCli,
        'build',
        '--config',
        'vite.config.ts',
        '--outDir',
        outputDir,
        '--emptyOutDir'
      ],
      { cwd: packageDir, timeout: 120_000, stdio: 'pipe' }
    )

    const snippets = readdirSync(outputDir)
      .filter(name => name.endsWith('.js'))
      .map(name => readFileSync(join(outputDir, name), 'utf8'))
      .filter(code => code.includes('loadPluginsFromFolder('))
      .map(code => {
        const start = code.indexOf('loadPluginsFromFolder(')
        return code.slice(start, start + 2500)
      })

    expect(snippets).toHaveLength(2)
    for (const snippet of snippets) {
      expect(snippet).toMatch(
        /import\(\s*\/\*\s*@vite-ignore\s*\*\/\s*\/\*\s*webpackIgnore:\s*true\s*\*\//
      )
    }
  } finally {
    rmSync(outputDir, { recursive: true, force: true })
  }
})
