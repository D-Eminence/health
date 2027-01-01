import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BILLING_WORDS } from '../../../../ehr-blue/departments/commerce/api'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { notOnItYet } from '../../../../ehr-blue/departments/pharmacy/newHealthId'
import { SALE_UNDER_NAME } from '../../../../ehr-blue/departments/pharmacy/saleAfter'
import { PAGE_GUIDES } from '../../../../ehr-blue/frame/pageGuides'
import { billOf } from './billingFixtures'

/**
 * A counter sale is the pharmacy's own bill, with or without the customer's name on it: it isn't in anyone's Health ID. No
 * sentence about a sale, on the page or on paper, says that it is. Every person and amount here is fictional.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
afterEach(cleanup)

const ON_IT = /(recorded|saved|added|put|is) (on|to|in) (a |their |the person’s )?Health ID/i

describe('a sale is never said to be on someone’s Health ID', () => {
  it('on a receipt, with a name on it or not', () => {
    for (const patient of [billOf().patient, null]) {
      const { container, unmount } = render(<Receipt bill={billOf({ patient })} facilityName="Demo Pharmacy" />)
      expect(container.textContent).toContain('Made with Health ID')
      expect(container.textContent).not.toMatch(ON_IT)
      unmount()
    }
  })

  it('in what is said once it is put under their name, before it is, and where it can’t be', () => {
    expect(SALE_UNDER_NAME).toBe('This sale is under their name at this pharmacy. It doesn’t show in their Health ID yet.')
    for (const words of [SALE_UNDER_NAME, notOnItYet('sale', 'refused'), notOnItYet('sale', 'unknown'), notOnItYet('sale', 'waiting'), BILLING_WORDS.BILL_NOT_A_COUNTER_SALE!]) expect(words).not.toMatch(ON_IT)
    // A request is on the record.
    expect(notOnItYet('request', 'refused')).toContain('isn’t on their Health ID yet')
  })

  it('in the pharmacy’s page guides', () => {
    const pages = Object.entries(PAGE_GUIDES).filter(([page]) => page.startsWith('pharmacy'))
    expect(pages.length).toBeGreaterThan(3)
    for (const [page, guide] of pages) expect(JSON.stringify(guide), page).not.toMatch(ON_IT)
  })
})
