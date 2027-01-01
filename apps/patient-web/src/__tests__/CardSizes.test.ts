import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8')

it.each(['routes/HealthIdCard.tsx', 'routes/SharedCard.tsx', 'ehr-blue/clinical/patients/PatientPage.tsx'])(
  'the card’s sizes are numbers of --cq, which every browser has: %s', file => {
    expect(src(file)).toContain('calc(var(--cq)*')
    expect(src(file)).not.toMatch(/\dcq[wib]/)
  })

it('--cq is set where the card’s width is measured, on the front and the back, and has a stand-in', () => {
  const card = src('routes/HealthIdCard.tsx')
  expect(card.match(/@container/g)).toHaveLength(2)
  expect(card.match(/hid-card-sizes @container/g)).toHaveLength(2)
  expect(src('index.css')).toMatch(/@supports not \(width: 1cqw\) \{\s+\.hid-card-sizes \{ --cq: min\(/)
})
