import { readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PUBLIC_ROUTE_WORDS } from '@/lib/route-words'
import { routeName } from '@hid/observability'

/** The public site's route words (lib/route-words.ts) cover every page directory of its app, and nothing else is kept. */

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '../app')
const WORD = /^[a-z][a-z-]{0,39}$/

function pageDirectories(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    if (!statSync(path).isDirectory() || name === 'fonts') return []
    return [name, ...pageDirectories(path)]
  })
}

describe('the public site route words', () => {
  it('hold every page directory of the app', () => {
    const missing = pageDirectories(APP).filter(name => WORD.test(name) && !PUBLIC_ROUTE_WORDS.includes(name))
    expect(missing).toEqual([])
  })

  it('make a blog post or a product slug :id', () => {
    const words = new Set(PUBLIC_ROUTE_WORDS)
    expect(routeName('/blog/setting-up-your-facility', words)).toBe('/blog/:id')
    expect(routeName('/products/ehr', words)).toBe('/products/ehr')
    expect(routeName('/provider/enroll', words)).toBe('/provider/enroll')
  })
})
