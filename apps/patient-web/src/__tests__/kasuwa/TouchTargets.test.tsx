import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { buttonClass, FilterTabs, Input } from '../../kasuwa/ui'
import { FormActions } from '../../kasuwa/parts'

/**
 * The kasuwa parts on a touch screen (outreach phone review, 17 Dec 2026, measured in Chromium at 360x740 with touch):
 * buttons, filter tabs and typing boxes are at least 48px tall where the pointer is a finger, and a text button keeps
 * its line. A form's pinned buttons say so (data-form-actions="sticky"), which index.css places on a phone.
 */
describe('touch targets', () => {
  it.each(['primary', 'secondary', 'ghost', 'danger', 'soft'] as const)('a %s button is at least 48px tall on a touch screen', variant => {
    for (const size of ['sm', 'md'] as const) expect(buttonClass({ variant, size }).split(' ')).toContain('pointer-coarse:min-h-12')
  })

  it('a text button keeps the height of its line', () => {
    expect(buttonClass({ variant: 'link' }).split(' ')).not.toContain('pointer-coarse:min-h-12')
  })

  it('filter tabs and typing boxes are 48px on a touch screen', () => {
    render(<>
      <FilterTabs label="Show" value="all" onChange={() => undefined} options={[{ value: 'all', label: 'All' }]} />
      <Input aria-label="Search" />
    </>)
    expect(screen.getByRole('button', { name: 'All' }).className.split(' ')).toContain('pointer-coarse:h-12')
    expect(screen.getByRole('textbox', { name: 'Search' }).className.split(' ')).toContain('pointer-coarse:h-12')
  })
})

describe('a form\'s buttons', () => {
  it('say when they are pinned on a phone, and not when they sit in the page', () => {
    const { container } = render(<><FormActions><button type="button">Save</button></FormActions>
      <FormActions sticky={false}><button type="button">Send</button></FormActions></>)
    expect([...container.querySelectorAll('[data-form-actions]')].map(bar => bar.getAttribute('data-form-actions'))).toEqual(['sticky', ''])
  })
})
