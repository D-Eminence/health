// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, normalizePath, type Plugin, type Rolldown } from 'vite'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * What a release makes a phone load again (vite.config.ts, fileOfModule): the portal is built as a release builds it, then
 * again with another build number and one thing changed, and the files are compared.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))
const OUTREACH = 'src/ehr-blue/departments/outreach'
/** What the offline worker takes for a file of the build, as it says itself. */
const KEPT_OFFLINE = new RegExp(/^const HASHED_ASSET = \/(.+)\/$/m.exec(readFileSync(join(root, 'public/sw-outreach.js'), 'utf8'))![1]!)

interface Built {
  readonly files: ReadonlyMap<string, string>
  readonly chunks: ReadonlyMap<string, Rolldown.OutputChunk>
  /** What each source file imports, not counting import(). */
  readonly sources: ReadonlyMap<string, readonly string[]>
}

/** The portal's files, with `word` in one source file (its path ends with `file`) written differently. */
async function built(number: string, change?: { file: string; word: string; to: string }): Promise<Built> {
  const sources = new Map<string, readonly string[]>()
  let changed = 0
  const output = await outputOf('vite.config.ts', { VITE_HID_BUILD: number }, { name: 'one-word', enforce: 'pre', transform(code, id) {
    if (!change || !normalizePath(id).endsWith(change.file) || !code.includes(change.word)) return null
    changed += 1
    return { code: code.replace(change.word, change.to), map: null }
  }, buildEnd() {
    for (const id of this.getModuleIds()) sources.set(id, this.getModuleInfo(id)?.importedIds ?? [])
  } })
  if (change && changed !== 1) throw new Error(`${change.file} was not changed: it no longer says ${change.word}`)
  return { sources, files: new Map(output.map(file => [file.fileName, text(file)])),
    chunks: new Map(output.flatMap(file => file.type === 'chunk' ? [[file.fileName, file] as const] : [])) }
}

/** What a build makes with that configuration, written nowhere. */
async function outputOf(configFile: string, environment: Record<string, string>, plugin?: Plugin): Promise<Rolldown.RolldownOutput['output']> {
  const variables: Record<string, string> = { NODE_ENV: 'production', VITE_HID_ENVIRONMENT: 'local', VITE_HID_API_BASE_URL: 'http://127.0.0.1:54321',
    VITE_HID_APP_ORIGIN: 'http://localhost:3200', ...environment }
  const before = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]))
  Object.assign(process.env, variables)
  try {
    return (await build({ root, configFile: join(root, configFile), logLevel: 'silent', build: { write: false, reportCompressedSize: false },
      plugins: [plugin] }) as Rolldown.RolldownOutput).output
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function text(file: Rolldown.OutputChunk | Rolldown.OutputAsset): string {
  return file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source : Buffer.from(file.source).toString('latin1')
}

/** The files a phone that has `one` loads for `other`, without their hashes. */
const loadedAgain = (one: Built, other: Built) => [...other.files].filter(([file, content]) => one.files.get(file) !== content)
  .map(([file]) => file.replace(/^assets\/(.+)[-.][\w-]{8}(\.\w+)$/, '$1$2')).sort()

/** All that is reached from `first`, itself left out unless something there leads back to it. */
function reached(first: string, next: (one: string) => readonly string[]): Set<string> {
  const found = new Set(next(first))
  for (const one of found) for (const another of next(one)) found.add(another)
  return found
}

// The files that name the pages' files: small, and changed by every change to a page.
const NAMING = ['App.js', 'EhrBlueApp.js', 'index.html', 'index.js']

describe('the files of a release', () => {
  let first: Built
  const others: Record<string, Built> = {}
  beforeAll(async () => {
    first = await built('aaaaaaaaaaaa')
    const next = (file: string, word: string, to: string) => built('bbbbbbbbbbbb', { file, word, to })
    others.page = await next(`${OUTREACH}/OutreachCampaignView.tsx`, 'title="Campaign created"', 'title="Campaign was created"')
    others.signIn = await next('src/ehr-blue/frame/auth/BlueSignIn.tsx', 'Sign in with your work account.', 'Sign in with your own work account.')
    others.styles = await next(`${OUTREACH}/outreachSlip.css`, 'slip] { display: none;', 'slip] { color: red; display: none;')
  }, 240_000)

  it("changes a page's own file and the small ones that name it, for a word on that page", () => {
    expect(loadedAgain(first, others.page!)).toEqual([...NAMING, 'outreach.js'].sort())
    expect(loadedAgain(first, others.signIn!)).toEqual(['App.js', 'BlueSignIn.js', 'index.html', 'index.js'])
  })

  it('has the build number in the page alone, so a new number changes no other file', () => {
    expect([...others.page!.files].filter(([, content]) => content.includes('bbbbbbbbbbbb')).map(([file]) => file)).toEqual(['index.html'])
  })

  // Phones, browsers and the offline worker keep a file by its name alone.
  it.each(['page', 'signIn', 'styles'])('never changes a file under the name it had (%s)', which => {
    const other = others[which]!
    expect(loadedAgain(first, other).length).toBeGreaterThan(1)
    expect([...other.files].filter(([file, content]) => file !== 'index.html' && first.files.has(file) && first.files.get(file) !== content).map(([file]) => file)).toEqual([])
  })

  it('names every file so that the offline worker keeps it', () => {
    expect([...first.files.keys()].filter(file => file.startsWith('assets/') && !KEPT_OFFLINE.test(`/${file}`))).toEqual([])
  })

  // One file that imports another in a circle can run before what it needs is there: a blank page.
  it('has no files that import each other in a circle, and none that imports one that names pages', () => {
    const imports = (file: string) => first.chunks.get(file)?.imports ?? []
    expect([...first.chunks.keys()].filter(file => reached(file, imports).has(file))).toEqual([])
    const naming = [...first.chunks.values()].filter(chunk => chunk.isEntry || /\/src\/(?:staff\/App|ehr-blue\/EhrBlueApp)\.tsx$/.test(chunk.facadeModuleId ?? '')).map(chunk => chunk.fileName)
    expect(naming).toHaveLength(3)
    for (const file of naming) expect(first.files.get(file)!.length, file).toBeLessThan(60_000)
    expect([...first.chunks.keys()].filter(file => imports(file).some(one => naming.includes(one)))).toEqual([])
  })

  it('loads nothing with a page that the page does not import', () => {
    const chunks = [...first.chunks.values()]
    const loadedWith = ({ fileName }: Rolldown.OutputChunk) => new Set([fileName, ...reached(fileName, file => first.chunks.get(file)?.imports ?? [])]
      .flatMap(file => first.chunks.get(file)?.moduleIds ?? []))
    const atStart = loadedWith(chunks.find(chunk => chunk.isEntry)!)
    const pages = chunks.filter(chunk => chunk.isEntry || chunk.isDynamicEntry)
    expect(pages.length).toBeGreaterThan(20)
    for (const page of pages) {
      const needed = reached(page.facadeModuleId!, id => first.sources.get(id) ?? []).add(page.facadeModuleId!)
      // What is there already, wherever the page is opened from, costs nothing.
      const there = page.isEntry ? [] : chunks.filter(chunk => chunk.dynamicImports.includes(page.fileName)).map(loadedWith)
      const tooSoon = [...loadedWith(page)].filter(id => !id.startsWith('\0') && !needed.has(id) && !(there.length > 0 && (atStart.has(id) || there.every(one => one.has(id)))))
      expect(tooSoon, page.fileName).toEqual([])
    }
  })
})

// dev/preview/vite.config.ts builds on this configuration, and has to undo how it divides the code.
describe('the preview in one file (PREVIEW_SINGLE)', () => {
  it('has the pages in it that the portal opens with an import()', async () => {
    const files = (await outputOf('../../dev/preview/vite.config.ts', { PREVIEW_SINGLE: '1' })).filter(file => /\.(?:html|js|css)$/.test(file.fileName))
    expect(files.map(file => file.fileName)).toEqual(['index.html'])
    const page = text(files[0]!)
    for (const words of ['Campaign created', 'Sign in with your work account.', 'Platform administrator']) expect(page.includes(words), words).toBe(true)
  }, 120_000)
})
