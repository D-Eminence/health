import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appliesAt, parse } from '../cssRules'
import { buttonClass } from '../../kasuwa/ui'

/**
 * jsdom lays nothing out, so these guard the shared rules measured in Chromium (docs/LOG.md, 2026-11-03): the six code
 * boxes are drawn wherever they appear and shrink to a 320px screen, a text button and a disclosure are at least 24px
 * tall, and the bottom menu on phones never covers the control that has focus.
 */
const here = dirname(fileURLToPath(import.meta.url))
const portalCss = readFileSync(resolve(here, '../../index.css'), 'utf8')
const authCss = readFileSync(resolve(here, '../../authLayout.css'), 'utf8')
const chatCss = readFileSync(resolve(here, '../../routes/chat.css'), 'utf8')

/** The value that wins at `width` for `selector`, reading a rule's `:not(…)` filters as part of what it matches. */
function declared(css: string, selector: string, property: string, width: number): string | undefined {
  const bare = (text: string) => text.replace(/:not\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()
  return parse(css)
    .filter(rule => rule.selectors.some(candidate => bare(candidate) === selector) && appliesAt(rule.context, width))
    .flatMap(rule => [...rule.body.matchAll(new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+)`, 'g'))].map(match => match[1]!.trim()))
    .at(-1)
}

describe('the six code boxes', () => {
  it.each([320, 360, 1366])('let their row shrink to the screen at %ipx, so the card is never pushed wider', width => {
    // The field is a grid: an auto track took the row's full width (6 × 52px + gaps = 352px) and widened the card.
    expect(declared(portalCss, '.patient-code-field', 'grid-template-columns', width)).toBe('minmax(0, 1fr)')
    expect(declared(portalCss, '.patient-code-boxes', 'min-width', width)).toBe('0')
    expect(declared(portalCss, '.patient-code-boxes', 'width', width)).toBe('100%')
  })

  it('draws each box in the portal (profile, emergency contacts), not only inside a sign-in form', () => {
    expect(declared(portalCss, '.patient-code-boxes input', 'border', 320)).toBe('1px solid var(--color-line-control)')
    expect(declared(portalCss, '.patient-code-boxes input', 'background', 320)).toBe('var(--color-surface)')
    expect(declared(portalCss, '.patient-code-boxes input:focus', 'border-color', 320)).toBe('var(--color-brand)')
    expect(declared(portalCss, ".patient-code-boxes input[aria-invalid='true']", 'border-color', 320)).toBe('var(--color-danger)')
  })

  it('draws each box on the sign-up, password reset and NIN code steps, whatever their form is called', () => {
    // Those forms have no .patient-form class: the boxes' only edge was scoped to it, so they showed as blank space.
    expect(declared(authCss, '.auth-panel .patient-code-boxes input', 'max-width', 320)).toBe('56px')
    expect(declared(authCss, '.auth-skin .auth-panel .patient-code-boxes input', 'box-shadow', 320)).toBe('inset 0 0 0 1px var(--color-line-strong)')
    expect(declared(authCss, '.auth-skin .auth-panel .patient-code-boxes input', 'background', 320)).toBe('var(--color-hero)')
    expect(declared(authCss, '.auth-skin .auth-panel .patient-code-boxes input:focus', 'box-shadow', 320)).toContain('#175cd3')
    expect(declared(authCss, ".auth-skin .auth-panel .patient-code-boxes input[aria-invalid='true']", 'box-shadow', 320)).toContain('var(--color-danger)')
  })
})

describe('the sign-in and sign-up pages on a narrow screen and with large text', () => {
  it.each([320, 390, 1023])('never let a long line make the card wider than the screen, at %ipx', width => {
    // An auto track took the longest line's width, and the card's right side stood outside the screen, where nothing scrolls to.
    expect(declared(authCss, '.auth-columns', 'grid-template-columns', width)).toBe('minmax(0, 1fr)')
  })

  it('let the words of a text button go on to the next line', () => {
    const classes = buttonClass({ variant: 'link' }).split(' ')
    expect(classes).toEqual(expect.arrayContaining(['!whitespace-normal', 'text-left']))
  })

  it('let the words of any other button go on to the next line only where the page is under 15rem wide, in the person\'s own text size', () => {
    for (const size of ['sm', 'md', 'lg'] as const) {
      const classes = buttonClass({ size }).split(' ')
      expect(classes).toEqual(expect.arrayContaining(['whitespace-nowrap', '@max-[15rem]:whitespace-normal', '@max-[15rem]:h-auto']))
      // As tall as it is on one line.
      expect(classes).toContain(`@max-[15rem]:min-h-${{ sm: '9', md: '11', lg: '12' }[size]}`)
    }
  })
})

describe('a whole-page state\'s action (the session check\'s Try again, Reload after an error)', () => {
  it.each([320, 1366])('is a full-size button, 44px tall, at %ipx', width => {
    // The redesign's buttons are 40px; the one way on from a state screen is thumb-sized, as the shell's buttons are.
    expect(declared(portalCss, '.patient-state-actions .patient-primary-button', 'min-height', width)).toBe('44px')
    expect(declared(portalCss, '.patient-state-actions .patient-secondary-button', 'min-height', width)).toBe('44px')
  })
})

describe('small controls', () => {
  it('makes a text button (the link look) at least 24px tall, as "Send a new code" and "Use a different NIN"', () => {
    expect(buttonClass({ variant: 'link' }).split(' ')).toContain('min-h-6')
  })

  it.each([320, 1366])('makes every disclosure toggle at least 24px tall at %ipx', width => {
    // "Which records can I ask about?" was 19px, "Previous versions" 22px.
    expect(declared(portalCss, 'summary', 'min-height', width)).toBe('24px')
  })
})

describe('text sizes answer the browser’s text setting', () => {
  // A size in pixels ignores the setting; beside it, a line box in pixels crowds the words that do grow. The screen's own
  // stylesheets hold neither (paper is different: it is measured in real millimetres).
  // None of the three carries a paper (@media print) rule: the papers have their own stylesheets, measured in millimetres.
  // A floor inside max() is allowed and wanted: a box an iPhone would zoom must not fall under 16px, and the room kept
  // below the page must not fall under what the Support chat launcher needs, which is a fixed height.
  it.each([['the patient app', portalCss], ['the sign-in pages', authCss], ['the record chat', chatCss]])('writes no text size or line box of %s in pixels', (_name, css) => {
    const screen = css.replace(/max\([^)]*\)/g, 'max()')
    expect(css).not.toMatch(/@media[^{]*\bprint\b/)
    expect(screen.match(/font-size:[^;}]*\d(?:\.\d+)?px/g)).toBeNull()
    expect(screen.match(/line-height:\s*\d(?:\.\d+)?px/g)).toBeNull()
  })
})

