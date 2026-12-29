import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HID_ENDPOINTS, assertEndpointAllowed, type HidApp } from '@hid/contracts'

/**
 * The client refuses a call its app isn't granted (packages/contracts/src/boundaries.ts) before it is sent, and a page may
 * take that for "not served yet": the chart summary was missing on the patient page that way, while the page's own tests,
 * which replace the client, passed. So every address a client's file names is looked up here as the client does it.
 */
const source = (file: string) => readFileSync(join(process.cwd(), 'apps/patient-web/src', file), 'utf8')
const VALUE = /\$\{(?:[^{}]|\{[^{}]*\})*\}/g
/**
 * The addresses in the file, a value in one as "*". The patient client writes them without "/api/v1/" and adds that itself.
 * One that ends in "/" is only the start of an address.
 */
const addresses = (text: string) => [...new Set(
  [...text.matchAll(/(['"`])((?:\/api\/v1\/|(?:auth|identity|access|ehr|notifications)\/)(?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^'"`\s])*)\1/g)]
    .map(found => found[2]!.replace(VALUE, '*').replace(/\?.*$/, '')).filter(path => !path.endsWith('/'))
    .map(path => path.startsWith('/') ? path : `/api/v1/${path}`))]
const fits = (address: string, path: string) => {
  const [asked, known] = [address.split('/'), path.split('/')]
  return asked.length === known.length && known.every((part, at) => part === asked[at] || part.startsWith(':') || asked[at] === '*')
}
/** Refused on purpose, as boundaries.ts says. */
const HELD_BACK = ['/api/v1/ehr/patients/*/chart-summary']
const allowed = (app: HidApp, name: string) => { try { assertEndpointAllowed(app, name); return true } catch { return false } }

describe.each([['staff-web', 'staff/api.ts'], ['patient-web', 'api.ts']] as const)('%s', (app, file) => {
  it(`may call every address ${file} names`, () => {
    const named = addresses(source(file)).filter(address => HID_ENDPOINTS.some(({ path }) => fits(address, path)))
    expect(named.length).toBeGreaterThan(50)
    expect(named.filter(address => !HID_ENDPOINTS.some(({ name, path }) => fits(address, path) && allowed(app, name)))).toEqual(app === 'staff-web' ? HELD_BACK : [])
  })
})
