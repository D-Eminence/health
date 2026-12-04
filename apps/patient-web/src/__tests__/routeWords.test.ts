import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PORTAL_ROUTE_WORDS } from '../routeWords'

/**
 * The route words an error report keeps (routeWords.ts) cover every lowercase segment of the portal's own route paths,
 * so a report names the page; anything else in an address is sent as :id.
 */

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WORD = /^[a-z][a-z-]{0,39}$/

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('the portal route words', () => {
  it('hold every word of every <Route path> and every page path constant', () => {
    const missing = new Set<string>()
    for (const file of sources(SOURCE)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/\bpath(?:=|: )["'`]([A-Za-z0-9/:_-]+)["'`]/g)) {
        const path = match[1] ?? ''
        // An API request's path (path: '/api/v1/...') is not a page.
        if (path.startsWith('/api/')) continue
        for (const segment of path.split('/')) {
          if (WORD.test(segment) && !PORTAL_ROUTE_WORDS.includes(segment)) missing.add(segment)
        }
      }
    }
    expect([...missing]).toEqual([])
  })

  it('are plain lowercase words, listed once', () => {
    for (const word of PORTAL_ROUTE_WORDS) expect(word).toMatch(WORD)
    expect(new Set(PORTAL_ROUTE_WORDS).size).toBe(PORTAL_ROUTE_WORDS.length)
  })
})
