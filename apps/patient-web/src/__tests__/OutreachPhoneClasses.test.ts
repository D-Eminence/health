import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The class-only fixes of the outreach phone review (17 Dec 2026, round 1), measured in Chromium at 360x740 touch. jsdom
 * lays nothing out, so these read the classes each element is given in its source: reverting one of them fails here.
 */
const here = dirname(fileURLToPath(import.meta.url))
const source = (path: string) => readFileSync(resolve(here, '..', path), 'utf8')
/** The className of the one JSX element that opens with `opening` (e.g. `<fieldset disabled={busy !== null}`). */
function classesOf(file: string, opening: string): string[] {
  const text = source(file)
  const at = text.indexOf(opening)
  expect(at, `${opening} in ${file}`).toBeGreaterThanOrEqual(0)
  expect(text.indexOf(opening, at + 1), `${opening} once in ${file}`).toBe(-1)
  const tag = text.slice(at, text.indexOf('>', text.indexOf('className=', at)))
  return /className="([^"]*)"/.exec(tag)?.[1]?.split(/\s+/) ?? []
}

describe('outreach on a phone: class-only fixes', () => {
  it('M13: Switch facility\'s list can shrink to the screen, so a long facility name does not widen the page', () => {
    // A fieldset's min-width is its content's by default: the page was 456px wide at 360.
    expect(classesOf('ehr-blue/frame/ChooseWorkspace.tsx', '<fieldset disabled={busy !== null}')).toContain('min-w-0')
    expect(classesOf('ehr-blue/frame/ChooseWorkspace.tsx', '<label key={facility.id}')).toContain('min-w-0')
  })

  it('m8: a registration card shows that it is pressed', () => {
    const card = source('ehr-blue/departments/outreach/OutreachCaseList.tsx')
    expect(card).toMatch(/className="[^"]*\bhover:bg-subtle active:bg-hover\b[^"]*"/)
  })

  it.each([
    ['ehr-blue/departments/outreach/OutreachNew.tsx'],
    ['ehr-blue/departments/outreach/OutreachCampaignNew.tsx'],
  ])('M1(a): %s has Cancel as a compact ghost button beside Save', file => {
    expect(source(file)).toMatch(/<Button variant="ghost" className="hid-ehr-dept-outreach-unavailable" aria-disabled=\{busy \|\| undefined\} onClick=\{back\}>Cancel<\/Button>/)
  })

  it('M7: the export format and consent radio rows are 48px on a touch screen', () => {
    expect(classesOf('ehr-blue/departments/outreach/OutreachExport.tsx', '<label key={option.value}')).toContain('pointer-coarse:min-h-12')
    expect(classesOf('ehr-blue/departments/outreach/OutreachNew.tsx', '<label key={option.value}')).toContain('pointer-coarse:min-h-12')
  })

  it('m6: a text link on the staff sign-in is 48px tall on a touch screen', () => {
    expect(source('ehr-blue/frame/auth/BlueAuthLayout.tsx')).toMatch(/export const LINK = '[^']*\bpointer-coarse:min-h-12\b[^']*'/)
  })
})
