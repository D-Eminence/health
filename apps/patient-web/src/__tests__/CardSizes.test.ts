import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/** A hundredth of a container's side, in any of its forms. */
const UNIT = /\dcq(w|h|i|b|min|max)\b/
const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8')

it.each(['routes/HealthIdCard.tsx', 'routes/SharedCard.tsx', 'ehr-blue/clinical/patients/PatientPage.tsx'])(
  'the card’s sizes are numbers of --cq, which every browser has: %s', file => {
    expect(src(file)).toContain('calc(var(--cq)*')
    expect(src(file)).not.toMatch(UNIT)
  })

it('--cq is set where the card’s width is measured, on the front and the back, and has a stand-in', () => {
  const card = src('routes/HealthIdCard.tsx')
  expect(card.match(/@container/g)).toHaveLength(2)
  expect(card.match(/hid-card-sizes @container/g)).toHaveLength(2)
  const css = src('index.css')
  const rules = ['.hid-card-sizes { --cq: 1cqw; }', '@supports not (width: 1cqw) { .hid-card-sizes { --cq: min(4.6px, calc((100vw - 2rem) / 100)); } }']
  // The stand-in comes second, and is one size for every screen: without the unit, the card stands in one column everywhere.
  expect(css.replace(/\s+/g, ' ')).toContain(rules.join(' '))
  // And nowhere else in the styles is a size a number of the unit itself.
  expect(rules.reduce((left, rule) => left.replace(rule, ''), css)).not.toMatch(UNIT)
})
