// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * scripts/check-asset-names.mjs: no file changes under the name it had in another release, as phones, browsers and the
 * offline worker keep a file by its name alone. buildFiles.test.ts holds the same for the builds themselves.
 */
const script = fileURLToPath(new URL('../../../../scripts/check-asset-names.mjs', import.meta.url))
const folder = mkdtempSync(join(tmpdir(), 'asset-names-'))
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })

function site(name: string, files: Record<string, string>) {
  mkdirSync(join(folder, name, 'assets'), { recursive: true })
  for (const [path, content] of Object.entries(files)) writeFileSync(join(folder, name, path), content)
  return join(folder, name)
}
function manifest(name: string, sites: Record<string, Record<string, string>>) {
  writeFileSync(join(folder, name), JSON.stringify({ schema_version: 1, entries: Object.entries(sites).map(([app, files]) => ({ app, files })) }))
  return join(folder, name)
}
function check(...releases: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...releases], { encoding: 'utf8' })
  return { status, said: `${stdout}${stderr}` }
}

describe('files kept by their names', () => {
  it('a file that changed under a new name, and a page that changed, are as they should be', () => {
    const one = site('one', { 'index.html': 'one', 'assets/a-AAAAAAAA.js': 'a', 'assets/b-BBBBBBBB.js': 'b' })
    const two = site('two', { 'index.html': 'two', 'assets/a-CCCCCCCC.js': 'other', 'assets/b-BBBBBBBB.js': 'b' })
    expect(check(one, two)).toEqual({ status: 0, said: 'Asset names: 1 files in more than one release, 0 with other content.\n' })
  })

  it('a file that changed under its name is refused, also where a release between did not have it', () => {
    const one = site('first', { 'assets/a-AAAAAAAA.js': 'a' })
    const between = site('between', { 'assets/b-BBBBBBBB.js': 'b' })
    const last = site('last', { 'assets/a-AAAAAAAA.js': 'other', 'assets/b-BBBBBBBB.js': 'b' })
    const { status, said } = check(one, between, last)
    expect(status).toBe(1)
    expect(said).toContain('assets/a-AAAAAAAA.js has the same name and other content')
    expect(said).not.toContain('assets/b-')
  })

  it('each site of a release\'s manifest is compared with the same site: two sites may have a name in common', () => {
    const release = (name: string, lab: string) => manifest(name, { ehr: { 'assets/a-AAAAAAAA.js': '1' }, lab: { 'assets/a-AAAAAAAA.js': lab } })
    const one = release('one.json', '2')
    expect(check(one, release('same.json', '2')).status).toBe(0)
    const other = check(one, release('other.json', '3'))
    expect(other.status).toBe(1)
    expect(other.said).toContain('lab: assets/a-AAAAAAAA.js has the same name and other content')
    expect(other.said).not.toContain('ehr:')
  })

  it('what is no release, or can have nothing in common, is refused: with nothing to compare it would pass', () => {
    const one = site('good', { 'assets/a-AAAAAAAA.js': 'a' })
    const wrong = [[one], [one, join(folder, 'none')], [one, site('empty', { 'index.html': 'x' })], [one, manifest('no.json', {})], [one, manifest('site.json', { ehr: { 'assets/a-AAAAAAAA.js': '1' } })]]
    for (const releases of wrong) expect(check(...releases).status, releases.join()).toBe(2)
  })
})
