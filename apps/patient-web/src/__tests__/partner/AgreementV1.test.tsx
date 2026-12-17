import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { AgreementText } from '../../partner/AgreementText'
import V1_0 from './fixtures/agreement-v1.0.md?raw'
import { json, ME, meBody, openHub, PARTNER, serve } from './partnerHarness'

/**
 * Agreement v1.0 as seeded: the `$AGREEMENT$ ... $AGREEMENT$` body of the old hub's
 * supabase/migrations/202610230006_agreement.sql (D-Eminence/hid-earn), titled "Aggregator Participation Agreement"
 * (coordinator, #258 comment 7480860940, 7 Dec). The fixture is that body, byte for byte. Three edits to it wait on the
 * owner (the legal entity's name, the notice period in 12.1, "Draft for Legal Review"), so they show as written.
 * It is the owner's legal text, so its own words are shown as they are and the house word checks do not run on it.
 */
vi.mock('../../env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../Turnstile', () => ({ Turnstile: () => null }))
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const TITLE = 'Aggregator Participation Agreement'

/** The text a reader gets from the markdown: no `#`, `-` or `**` marks, white space as one space. */
function words(markdown: string): string {
  return markdown.split('\n').map(line => line.trim().replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '').replace(/\*\*/g, ''))
    .join(' ').replace(/\s+/g, ' ').trim()
}

/** The text drawn, block by block, a line break read as a space. */
function shownWords(container: HTMLElement): string {
  return [...container.querySelectorAll('h3, h4, h5, h6, p, li')].map(block => {
    const copy = block.cloneNode(true) as HTMLElement
    copy.querySelectorAll('br').forEach(br => br.replaceWith(' '))
    return copy.textContent ?? ''
  }).join(' ').replace(/\s+/g, ' ').trim()
}

describe('agreement v1.0 as seeded', () => {
  it('is the seeded body: its title line first and the acceptance lines last', () => {
    expect(V1_0.startsWith('# HEALTH ID AGGREGATOR PARTICIPATION AGREEMENT\n\n**Version:** 1.0')).toBe(true)
    expect(V1_0.trimEnd().endsWith('**Acceptance Status:** Accepted / Not Accepted')).toBe(true)
  })

  it('draws every word of it, in order, with nothing lost or added', () => {
    const { container } = render(<AgreementText markdown={V1_0} />)
    expect(shownWords(container)).toBe(words(V1_0))
  })

  it('draws its headings in order with no level skipped: the title an h3 and the 16 clauses h4', () => {
    const { container } = render(<AgreementText markdown={V1_0} />)
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('HEALTH ID AGGREGATOR PARTICIPATION AGREEMENT')
    const clauses = screen.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)
    expect(clauses).toHaveLength(16)
    expect(clauses.slice(0, 3)).toEqual(['1. Purpose of the Agreement', '2. Aggregator Categories', '3. Appointment and Relationship'])
    expect(clauses).toContain('7. Commissions and Earnings')
    expect(clauses).toContain('12. Suspension and Termination')
    expect(clauses.at(-1)).toBe('16. Electronic Acceptance')
    expect(container.querySelectorAll('h1, h2, h5, h6')).toHaveLength(0)
  })

  it('keeps the version lines one to a line, each label in bold', () => {
    render(<AgreementText markdown={V1_0} />)
    const lines = screen.getByText('Version:').closest('p')!
    expect(lines.querySelectorAll('br')).toHaveLength(2)
    expect([...lines.querySelectorAll('strong')].map(label => label.textContent)).toEqual(['Version:', 'Effective Date:', 'Platform:'])
    expect(lines.innerHTML.split('<br>').map(line => line.replace(/<[^>]+>/g, '').trim())).toEqual([
      'Version: 1.0 — Draft for Legal Review', 'Effective Date: Date of electronic acceptance', 'Platform: Health ID Partner Hub'])
  })

  it('keeps clause numbers as written and its lists as lists', () => {
    const { container } = render(<AgreementText markdown={V1_0} />)
    const clause = screen.getByText(/^3\.1\. Aggregators participate as independent business partners/)
    expect(clause.tagName).toBe('P')
    expect(screen.getByText(/^12\.1\. Either party may terminate participation/).tagName).toBe('P')
    // Sections 4, 5, 11 and 16 each have one list, bulleted as in the text; nothing is renumbered.
    expect([...container.querySelectorAll('ul')].map(list => list.querySelectorAll('li').length)).toEqual([10, 7, 8, 5])
    expect(container.querySelectorAll('ol')).toHaveLength(0)
    expect(screen.getByText('Represent Health ID and its services accurately and professionally.').tagName).toBe('LI')
  })

  it('shows the bracketed placeholders and the bold words as plain text', () => {
    const { container } = render(<AgreementText markdown={V1_0} />)
    expect(screen.getByText('[Full Registered Legal Name of Health ID Operating Entity]').tagName).toBe('STRONG')
    expect(screen.getByText('[notice period to be approved]').tagName).toBe('STRONG')
    expect(screen.getByText('"I Agree and Continue,"').tagName).toBe('STRONG')
    expect(screen.getByText('Master Aggregator:').tagName).toBe('STRONG')
    for (const [label, value] of [['Aggregator Name:', '[Automatically populated]'], ['Aggregator Role:', '[Automatically populated]'],
      ['Invited By:', '[Health ID or Master Aggregator]'], ['Agreement Version:', '[Version]'], ['Acceptance Date:', '[Automatically recorded]'],
      ['Acceptance Status:', 'Accepted / Not Accepted']] as const) {
      const line = screen.getByText(label).closest('p')!
      expect(line.textContent).toBe(`${label} ${value}`)
    }
    // Text only: no link, image, script or style comes from it, and no placeholder became markup.
    expect(container.querySelectorAll('a, img, script, style, iframe')).toHaveLength(0)
    expect(container.innerHTML).not.toMatch(/\*\*|<\/?(?:em|code|pre|table)\b/)
  })

  it('opens on the agreement page of the hub with its title over the text', async () => {
    serve({ [ME]: [json(meBody('master', { required: true, reason: 'NOT_ACCEPTED', acceptedVersion: null } as never))],
      [`GET ${PARTNER}/agreement`]: [json({ version: '1.0', title: TITLE, effectiveOn: '2026-12-01', bodyMarkdown: V1_0.trim(),
        bodySha256: 'b1'.repeat(32) })] })
    await openHub('/agreement')
    const title = await screen.findByRole('heading', { level: 2, name: TITLE })
    const card = title.closest('div')!.parentElement!
    expect(within(card).getByRole('heading', { level: 3 }).textContent).toBe('HEALTH ID AGGREGATOR PARTICIPATION AGREEMENT')
    expect(within(card).getAllByRole('heading', { level: 4 })).toHaveLength(16)
    expect(within(card).getByText('[Full Registered Legal Name of Health ID Operating Entity]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept the agreement' })).toBeTruthy()
  })
})

describe('the agreement text drawer', () => {
  it('keeps a numbered item’s own number, not the browser’s count', () => {
    const { container } = render(<AgreementText markdown={'Steps:\n\n3. Third step\n4. Fourth step'} />)
    expect([...container.querySelectorAll('ol > li')].map(item => [(item as HTMLLIElement).value, item.textContent]))
      .toEqual([[3, 'Third step'], [4, 'Fourth step']])
  })

  it('draws bold that runs over a line break as bold, the break kept, with no stars left', () => {
    const { container } = render(<AgreementText markdown={'Before **first line\nsecond line** after\nlast <b>line</b>'} />)
    const bold = container.querySelector('p > strong')!
    expect(bold.innerHTML).toBe('first line<br>second line')
    expect(container.querySelector('p')!.innerHTML).toBe('Before <strong>first line<br>second line</strong> after<br>last &lt;b&gt;line&lt;/b&gt;')
    expect(container.textContent).not.toContain('*')
  })
})
