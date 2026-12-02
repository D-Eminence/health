import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { apiRouteTemplate } from '@hid/http'

/**
 * An API failure is reported with its path as a route template (@hid/http apiRouteTemplate): the API's own words kept,
 * every other segment `:id`. Its word list (packages/http/src/apiRouteWords.ts) holds every word of every API path the
 * apps and packages call, so a report names the route.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const WORD = /^[a-z][a-z0-9_-]{0,39}$/

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    if (['node_modules', '__tests__', '.next', 'dist'].includes(name)) return []
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('the API route words', () => {
  it('hold every word of every API path the apps and packages call', () => {
    const missing = new Set<string>()
    for (const file of [...sources(join(ROOT, 'apps')), ...sources(join(ROOT, 'packages'))]) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/['"`](\/api\/v\d+\/[A-Za-z0-9/_${}.-]*)/g)) {
        const path = (match[1] ?? '').replace(/\$\{[^}]*\}/g, ':id')
        for (const segment of path.split('/')) if (WORD.test(segment) && apiRouteTemplate(`/${segment}`) !== `/${segment}`) missing.add(segment)
      }
    }
    expect([...missing]).toEqual([])
  })
})
