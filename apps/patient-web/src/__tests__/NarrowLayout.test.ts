import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse, valueAt } from './cssRules'

/**
 * jsdom lays nothing out, so these guard the stylesheet rules that keep the
 * launch screens inside a phone's width and keyboard focus clear of the sticky
 * headers. They were measured in headless Chromium at 320 to 1280px; docs/LOG.md
 * records the measurements. Each check reads the value that wins at a width: the
 * last declaration, in source order, among the rules that apply there.
 */

// A path, not a URL: jsdom replaces the global URL class, which Node's file API refuses.
/**
 * The room a rule keeps, in pixels at the browser's usual text size. These lengths are written in rem so that they grow
 * with that setting, as the menu and the buttons they clear do; the numbers below are what they are at the usual one.
 */
function roomInPixels(value: string): number {
  const rem = /(\d+(?:\.\d+)?)rem/.exec(value)
  return rem ? Number(rem[1]) * 16 : Number.parseFloat(/(\d+(?:\.\d+)?)px/.exec(value)?.[1] ?? '0')
}

const here = dirname(fileURLToPath(import.meta.url))
const portalCss = readFileSync(resolve(here, '../index.css'), 'utf8')
const staffCss = readFileSync(resolve(here, '../staff/style.css'), 'utf8')
const departmentsCss = readFileSync(resolve(here, '../ehr-blue/departments/departments.css'), 'utf8')
const tokensCss = readFileSync(resolve(here, '../../../../packages/ui/src/tokens.css'), 'utf8')
const PHONE = 320
const DESKTOP = 1280

describe('narrow screens', () => {
  it.each([PHONE, 768, DESKTOP])('lets long record values in the patient list wrap at %ipx', width => {
    // A document file name or facility name without spaces is common (hid-system allows 255 characters).
    expect(valueAt(portalCss, '.patient-list li > div:first-child :is(strong, span, p)', 'overflow-wrap', width)).toBe('anywhere')
  })

  it('lets a list item\'s trailing note wrap anywhere on a phone, where the item is one column', () => {
    expect(valueAt(portalCss, '.patient-list li > p', 'overflow-wrap', PHONE)).toBe('anywhere')
  })

  it.each([768, DESKTOP])('wraps a trailing note only between words at %ipx, beside the title column', width => {
    // Wrapping anywhere there split one-word notes ("Uncontrolle" / "d") once a long title shared the row.
    expect(valueAt(portalCss, '.patient-list li > p', 'overflow-wrap', width)).toBe('break-word')
  })

  it('lets an action of a record longer than a phone is wide wrap inside its button', () => {
    // "No phone or app? Create their account · optional" on a finished registration made the page 382px wide at 360px.
    const action = '.hid-ehr .hid-ehr-dept-action-stack > .hid-ehr-button'
    expect(valueAt(departmentsCss, action, 'white-space', PHONE)).toBe('normal')
    expect(valueAt(departmentsCss, action, 'flex', PHONE)).toBe('0 1 auto')
    expect(valueAt(departmentsCss, action, 'height', PHONE)).toBe('auto')
    expect(valueAt(departmentsCss, action, 'min-height', PHONE)).toBe('44px')
  })

  it('lets a long contact in an enrollment hint wrap', () => {
    // The code step repeats the email or phone as typed; a long address widened the page at 320 and 360px.
    expect(valueAt(portalCss, '.patient-field-hint', 'overflow-wrap', PHONE)).toBe('anywhere')
  })

  it('lets the text of an enrollment route option wrap on a phone', () => {
    // The routes to prove a NIN are full sentences beside their actions; a facility name or address may be long.
    expect(valueAt(portalCss, '.patient-enroll-option :is(p, li)', 'overflow-wrap', PHONE)).toBe('anywhere')
  })

  it('keeps the desk code on one line within a phone\'s width', () => {
    // 10 characters and a space in a fixed-width face: 7vw keeps them inside the card at 320px, 28px at most.
    expect(valueAt(portalCss, '.patient-enroll-option .patient-desk-code', 'white-space', PHONE)).toBe('nowrap')
    expect(valueAt(portalCss, '.patient-enroll-option .patient-desk-code', 'font-size', PHONE)).toBe('clamp(1.375rem, 7vw, 1.75rem)')
  })

  it.each([PHONE, 390])('lets the six code boxes shrink inside a narrow card at %ipx', width => {
    // Review R2: a plain grid track took the boxes' 352px min-content, wider than an emergency contact row at 320 to 390px.
    expect(valueAt(portalCss, '.patient-code-field', 'grid-template-columns', width)).toBe('minmax(0, 1fr)')
    expect(valueAt(portalCss, '.patient-code-boxes', 'min-width', width)).toBe('0')
  })

  it('lets long document names in the provider lists wrap', () => {
    expect(valueAt(staffCss, '.staff-list-item strong', 'overflow-wrap', PHONE)).toBe('anywhere')
  })

  it.each([PHONE, 390, 900])('keeps the provider workspace column within the screen at %ipx', width => {
    // A plain 1fr track grows to the navigation strip's width (614px measured at 320px).
    expect(valueAt(staffCss, '.staff-layout', 'grid-template-columns', width)).toBe('minmax(0, 1fr)')
  })

  it.each(['.staff-two-col', '.staff-form-row'])('keeps %s within the screen on a phone', selector => {
    expect(valueAt(staffCss, selector, 'grid-template-columns', PHONE)).toBe('minmax(0, 1fr)')
  })
})

describe('reading order', () => {
  // A denial or revocation reason's rule comes after its field in the page, and
  // before Confirm and Cancel; it is shown in that order too, at every width.
  it.each([PHONE, 768, DESKTOP])('shows a reason\'s rule where it is read, between the field and the buttons, at %ipx', width => {
    expect(valueAt(portalCss, '.patient-deny-form .patient-field-hint', 'order', width) ?? '0').toBe('0')
    expect(valueAt(portalCss, '.patient-deny-form button', 'order', width) ?? '0').toBe('0')
  })
})

describe('keyboard focus under the sticky headers', () => {
  it('scrolls a focused control clear of the tallest sticky header', () => {
    const padding = Number.parseFloat(valueAt(portalCss, 'html', 'scroll-padding-top', PHONE) ?? '0')
    // Patient header: 66px plus its 1px border. Provider top bar: 62px, border included. Admin mobile header: 56px.
    const patientHeader = Number.parseFloat(valueAt(portalCss, '.patient-app-header-inner', 'min-height', PHONE)!) + 1
    const staffTopbar = Number.parseFloat(valueAt(staffCss, '.staff-topbar', 'height', PHONE)!)
    expect(padding).toBeGreaterThan(Math.max(patientHeader, staffTopbar, 56))
    expect(valueAt(portalCss, 'html', 'scroll-padding-top', DESKTOP)).toBe(valueAt(portalCss, 'html', 'scroll-padding-top', PHONE))
  })

  it.each([PHONE, 390, 768])('scrolls a focused control clear of the bottom menu at %ipx', width => {
    // The shell's bottom menu on phones (kasuwa AppShell, below 1024px): 64px measured at 360px, with the raised ➕
    // above it. A focused "Save contact" 10px from the bottom edge sat wholly under it (WCAG 2.4.11).
    const padding = valueAt(portalCss, 'html', 'scroll-padding-bottom', width) ?? ''
    expect(roomInPixels(padding)).toBeGreaterThanOrEqual(72)
    expect(padding).toContain('env(safe-area-inset-bottom)')
  })

  it.each([PHONE, 390, 768])('scrolls a focused control clear of the Support chat launcher above the bottom menu at %ipx', width => {
    // Since the Support chat launcher sits above the bottom menu on phones (packages/ui tokens.css: 76px up, 48px
    // tall, so its top is 124px from the bottom), a focused button at the right of the page scrolled to 88px from the
    // bottom ended under it; the launcher steps aside only for a field being typed in.
    const padding = valueAt(portalCss, 'html', 'scroll-padding-bottom', width) ?? ''
    expect(roomInPixels(padding)).toBeGreaterThanOrEqual(124 + 8)
  })

  it('scrolls a focused control clear of the two buttons Share your records holds above the bottom menu', () => {
    // Measured at 320 to 390px: 133px for the buttons, one above the other, on the menu's 64px.
    const padding = valueAt(portalCss, ':root:has([data-held-over-menu])', 'scroll-padding-bottom', 390) ?? ''
    expect(roomInPixels(padding)).toBeGreaterThanOrEqual(133 + 64 + 8)
    expect(padding).toContain('env(safe-area-inset-bottom)')
    expect(valueAt(portalCss, ':root:has([data-held-over-menu])', 'scroll-padding-bottom', DESKTOP)).toBeUndefined()
  })

  it('keeps no space for a bottom menu on a computer, where there is none', () => {
    expect(valueAt(portalCss, 'html', 'scroll-padding-bottom', 1024)).toBeUndefined()
    expect(valueAt(portalCss, 'html', 'scroll-padding-bottom', DESKTOP)).toBeUndefined()
  })
})

/**
 * A form's buttons on a phone and the bars around them (outreach phone review, 17 Dec 2026, measured in Chromium at
 * 360x740, 375x367 and 360x407 with the keyboard's height taken off, and 667x206 on its side). The parser reads widths
 * only, so a rule for a short screen or a touch screen is found by its media condition (`inMedia`).
 */
const STICKY = "[data-form-actions='sticky']"
const WITH_MENU = `:root:has([data-hid-bottom-nav]) ${STICKY}`
const FORM_WITH_WAY_OUT = ":root:has(form [data-form-actions='sticky'] > :nth-child(2))"
const SHORT_WIDE = '(pointer: coarse) and (max-height: 500px) and (min-width: 560px)'
/** The value `selector` declares for `property` in a rule whose media condition includes `condition` (the last one). */
function inMedia(css: string, condition: string, selector: string, property: string): string | undefined {
  return parse(css)
    .filter(rule => rule.context.some(prelude => prelude.includes(condition)) && rule.selectors.includes(selector))
    .flatMap(rule => [...rule.body.matchAll(new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+)`, 'g'))].map(match => match[1]!.trim()))
    .at(-1)
}
const px = (value: string | undefined) => Number.parseFloat(/(\d+)px/.exec(value ?? '')?.[1] ?? 'NaN')

describe('a form\'s buttons on a phone', () => {
  // The em of a media query grows with the browser's own text size, and when the page is zoomed in.
  it('go by with the page where the text is large, and a drawer scrolls as a whole', () => {
    const LARGE = /^@media \(max-width: (\d+(?:\.\d+)?)em\)$/
    const large = parse(portalCss).flatMap(({ context, selectors }) => selectors.includes('.hid-drawer') ? context : []).find(prelude => LARGE.test(prelude)) ?? 'none'
    for (const held of [STICKY, '.hid-ehr .hid-ehr-clinical-form-footer-sticky', 'section.sticky']) expect(inMedia(portalCss, large, held, 'position'), held).toBe('static !important')
    for (const sheet of ['.hid-drawer', '.hid-dialog']) {
      expect(inMedia(portalCss, large, sheet, 'overflow-y'), sheet).toBe('auto')
      // Its parts keep their own height, and none of them scrolls by itself.
      expect(inMedia(portalCss, large, `${sheet} > *`, 'flex'), sheet).toBe('none')
      expect(inMedia(portalCss, large, `${sheet} > *`, 'overflow'), sheet).toBe('visible')
    }
    // Every phone at twice the usual text (32px), up to 412px wide at one and a half times, and none at the usual size (280px is the narrowest).
    const limit = Number(LARGE.exec(large)?.[1])
    expect(limit).toBeGreaterThanOrEqual(Math.max(430 / 32, 412 / 24))
    expect(limit).toBeLessThan(280 / 16)
  })

  it.each([PHONE, 375, 639])('are one pinned row at %ipx: Cancel at its own width, Save filling the rest', width => {
    expect(valueAt(portalCss, STICKY, 'position', width)).toBe('sticky')
    expect(valueAt(portalCss, STICKY, 'flex-direction', width)).toBe('row')
    expect(valueAt(portalCss, STICKY, 'flex-wrap', width)).toBe('wrap')
    expect(valueAt(portalCss, `${STICKY} > *`, 'flex', width)).toBe('1 0 auto')
    expect(valueAt(portalCss, `${STICKY} > :last-child`, 'flex', width)).toBe('999 1 0%')
  })

  it('leaves the buttons in the page from 640px (a row at the form\'s end), except on a phone on its side', () => {
    const pinned = parse(portalCss).filter(rule => rule.selectors.includes(STICKY) && /position\s*:\s*sticky/.test(rule.body))
    expect(pinned.map(rule => rule.context.join(' '))).toEqual(['@media (max-width: 639px)', `@media ${SHORT_WIDE}`])
    expect(valueAt(portalCss, STICKY, 'flex-direction', DESKTOP)).toBeUndefined()
  })

  it('sits on top of the bottom menu where the menu shows, and at the foot of the screen where there is none', () => {
    expect(valueAt(portalCss, STICKY, 'bottom', PHONE)).toBe('0')
    expect(valueAt(portalCss, STICKY, 'padding', PHONE)).toContain('env(safe-area-inset-bottom)')
    expect(valueAt(portalCss, WITH_MENU, 'bottom', PHONE)).toBe('calc(4rem + env(safe-area-inset-bottom))')
  })

  it('has the screen to itself in a form that offers its own way out: the bottom menu steps aside, the bar goes to the foot', () => {
    expect(valueAt(portalCss, `${FORM_WITH_WAY_OUT} [data-hid-bottom-nav]`, 'display', PHONE)).toBe('none')
    expect(valueAt(portalCss, `${FORM_WITH_WAY_OUT} ${STICKY}`, 'bottom', PHONE)).toBe('0')
    expect(valueAt(portalCss, `${FORM_WITH_WAY_OUT} .hid-chat-launcher`, 'bottom', PHONE)).toBe('max(16px, env(safe-area-inset-bottom))')
    // From 640px the bar is not pinned, and the menu is the way about.
    expect(valueAt(portalCss, `${FORM_WITH_WAY_OUT} [data-hid-bottom-nav]`, 'display', 640)).toBeUndefined()
  })

  it('on a phone on its side, reaches the screen\'s edges only as far as the page\'s own padding (no sideways scroll)', () => {
    // AppShell's page is px-4 sm:px-6; "No signal" Outreach's <main> is p-4, where -1.5rem scrolled the page 8px sideways
    // at 667x206 (scrollWidth 675).
    const WIDE = '(pointer: coarse) and (max-height: 500px) and (min-width: 640px)'
    expect(inMedia(portalCss, SHORT_WIDE, STICKY, 'margin-inline')).toBe('-1rem')
    expect(inMedia(portalCss, WIDE, STICKY, 'margin-inline')).toBeUndefined()
    expect(inMedia(portalCss, WIDE, `[data-hid-app-header] + * ${STICKY}`, 'margin-inline')).toBe('-1.5rem')
    expect(inMedia(portalCss, WIDE, `[data-hid-app-header] + * ${STICKY}`, 'padding-inline')).toBe('1.5rem')
  })

  it('on a phone on its side, lets the header and the menu scroll away and keeps only the buttons pinned', () => {
    expect(inMedia(portalCss, SHORT_WIDE, '[data-hid-app-header]', 'position')).toBe('static')
    expect(inMedia(portalCss, SHORT_WIDE, '[data-hid-bottom-nav]', 'position')).toBe('static')
    expect(inMedia(portalCss, SHORT_WIDE, STICKY, 'position')).toBe('sticky')
    expect(inMedia(portalCss, SHORT_WIDE, WITH_MENU, 'bottom')).toBe('0')
  })
})

describe('keyboard focus clear of what is pinned on a phone', () => {
  it('clears the bar and the bottom menu together where both are pinned (73px + 64px)', () => {
    expect(px(valueAt(portalCss, `:root:has(${STICKY})`, 'scroll-padding-bottom', PHONE))).toBeGreaterThanOrEqual(73 + 64 + 8)
  })

  it('clears the bar alone where the menu stepped aside, and no more, so a short screen keeps room for the field', () => {
    const padding = px(valueAt(portalCss, FORM_WITH_WAY_OUT, 'scroll-padding-bottom', PHONE))
    expect(padding).toBeGreaterThanOrEqual(73 + 8)
    expect(padding).toBeLessThan(132)
  })

  it('on a phone on its side, keeps no room for a header that is no longer pinned', () => {
    expect(inMedia(portalCss, SHORT_WIDE, ':root', 'scroll-padding-top')).toBe('8px')
    expect(px(inMedia(portalCss, SHORT_WIDE, ':root', 'scroll-padding-bottom'))).toBeGreaterThanOrEqual(65 + 8)
  })
})

describe('touch targets on a touch screen', () => {
  it.each([
    ['.hid-ehr .hid-ehr-button:not(.hid-ehr-icon-button)', 'min-height'],
    ['.hid-ehr .hid-ehr-button.hid-ehr-button-sm:not(.hid-ehr-icon-button)', 'min-height'],
    ['.hid-ehr :is(input, select).hid-ehr-control', 'min-height'],
    ['.hid-ehr .hid-ehr-blue-check', 'min-height'],
    ['[data-hid-menu-page] :is(a, button)', 'min-height'],
    ['[data-hid-menu-page] :is(a, button)', 'min-width'],
    ['.hid-ehr-blue-auth .auth-panel p a', 'min-height'],
    ['.hid-ehr-blue-auth .auth-skin .auth-bar-link', 'height'],
    ['.hid-ehr-blue-auth .auth-skin .auth-theme', 'height'],
  ])('%s: %s 48px', (selector, property) => {
    expect(inMedia(portalCss, '(pointer: coarse)', selector, property)).toBe('48px')
  })

  it('gives the header\'s 40px icon buttons a 48px hit area around them', () => {
    // The hit area is placed against the button's padding box, inside its 1px border: -5px reaches 4px past the border
    // on each side, so 40 + 4 + 4 = 48 (-4px made 46x46; measured with elementFromPoint in Chromium at 360x740).
    for (const selector of ['.hid-ehr .hid-ehr-host-actions .hid-ehr-button::before', '.hid-ehr .hid-ehr-button.hid-ehr-icon-button:not(.hid-ehr-button-sm)::before']) {
      expect(inMedia(portalCss, '(pointer: coarse)', selector, 'inset'), selector).toBe('-5px')
    }
  })

  it('keeps the staff sign-in logo in proportion while its 48px neighbours take the room', () => {
    // The theme switch grew from 32 to 48px wide; the logo (3.37:1, 26px tall) was squeezed to about 2.5:1 at 320px.
    expect(inMedia(portalCss, '(pointer: coarse)', '.hid-ehr-blue-auth .auth-skin .auth-brand-mobile', 'flex-shrink')).toBe('0')
    expect(inMedia(portalCss, '(pointer: coarse)', '.hid-ehr-blue-auth .auth-skin .auth-brand-mobile img', 'object-fit')).toBe('contain')
  })
})

describe('tap feedback on a touch screen', () => {
  it('shows no grey flash over what is tapped: links, buttons, labels and cards show their own pressed state', () => {
    expect(valueAt(portalCss, ":where(a, button, label, summary, [role='button'])", '-webkit-tap-highlight-color', PHONE)).toBe('transparent')
  })
})

describe('the page\'s viewport', () => {
  const shell = readFileSync(resolve(here, '../../index.html'), 'utf8')

  it('lets the keyboard cover the fixed bottom bars, as before (no interactive-widget=resizes-content)', () => {
    // resizes-content would lift every fixed bar above Android's keyboard on every page this shell serves (the bottom
    // menu, the patient portal's tab bar, ShareRecords' footer, a pinned Save bar above the menu), leaving about 206px of
    // form on pharmacy Receive stock at 360x407. Only New registration and New campaign hide the menu for the form.
    const viewport = /<meta name="viewport" content="([^"]+)"/.exec(shell)?.[1]
    expect(viewport).toBe('width=device-width, initial-scale=1')
  })
})

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map(channel => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (light! + 0.05) / (dark! + 0.05)
}

describe('the facility question', () => {
  it.each([PHONE, DESKTOP])('fills the workspace at %ipx, with no sidebar track beside it', width => {
    // While the facility is chosen the sidebar is gone and the question is the layout's only child; on the
    // sidebar's grid it fell into the sidebar-width first track.
    expect(valueAt(staffCss, ['.staff-layout', '.staff-layout-single'], 'grid-template-columns', width)).toBe('minmax(0, 1fr)')
  })
})

describe('the facility question while its choice is saved', () => {
  // Its options are disabled meanwhile (the fieldset). Each shows it, as a disabled field of @hid/ui does
  // (not-allowed, tinted, muted), not only its small radio, and its name stays readable in either theme.
  const disabledOption = '.staff-facility-choice fieldset:disabled .staff-choice'

  it('shows each option as unavailable, and still readable', () => {
    expect(valueAt(staffCss, disabledOption, 'cursor', DESKTOP)).toBe('not-allowed')
    expect(valueAt(staffCss, disabledOption, 'color', DESKTOP)).toBe('var(--color-muted)')
    expect(valueAt(staffCss, disabledOption, 'background', DESKTOP)).toBe('var(--color-surface-tint)')
    for (const theme of ['@theme', "[data-theme='dark']"]) {
      const text = valueAt(tokensCss, theme, '--color-muted', DESKTOP)!
      const fill = valueAt(tokensCss, theme, '--color-surface-tint', DESKTOP)!
      expect(contrast(text, fill), theme).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('the guard itself', () => {
  it('reads the value that wins, so a later rule that undoes a fix is caught', () => {
    const undone = `${staffCss}\n@media (max-width: 900px) { .staff-layout { grid-template-columns: 1fr; } }`
    expect(valueAt(undone, '.staff-layout', 'grid-template-columns', PHONE)).toBe('1fr')
    expect(valueAt(undone, '.staff-layout', 'grid-template-columns', 901)).not.toBe('1fr')
  })
})
