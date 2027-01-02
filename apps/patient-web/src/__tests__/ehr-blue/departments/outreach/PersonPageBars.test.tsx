import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderDept } from '../harness'
import { FormActions } from '../../../../kasuwa/parts'
import { AtFoot, PersonPage } from '../../../../ehr-blue/departments/outreach/PersonPage'

/*
 * The two bars of a person's page at an outreach: with several warnings in the bar at the foot, the name and some of the
 * boxes stay in sight, or the bar stays at the end of the page. jsdom lays nothing out, so each part says how tall it is
 * here; what is drawn from it is departments.css, looked at in a browser. Fictional data only.
 */

/** How tall the window and each part is, in px. The name's bar is 65 as drawn at 360px; the bar at the foot without warnings 129. */
const tall = { window: 640, name: 65, foot: 129, warnings: [] as number[], shorterInPage: 0 }
const GAP = 8
const spies: { mockRestore: () => void }[] = []
const scrolled = vi.fn()

function heightOf(element: HTMLElement): number {
  if (element.matches('.hid-ehr-page-heading')) return tall.name
  if (element.matches('[data-warning-words]')) return tall.warnings[Number(element.dataset.warningWords)]!
  const words = tall.warnings.reduce((sum, height, index) => sum + height + (index ? GAP : 0), 0)
  const room = parseFloat(element.closest<HTMLElement>('.hid-ehr-dept-outreach-person')?.style.getPropertyValue('--outreach-warnings') || '0')
  const held = element.closest('[data-foot-in-page]') ? words : Math.min(words, room)
  return element.matches('[data-before-next]') ? held : element.matches('[data-form-actions]') ? tall.foot + (tall.warnings.length ? held : 0) - (element.closest('[data-foot-in-page]') ? tall.shorterInPage : 0) : 0
}

beforeEach(() => {
  Object.assign(tall, { window: 640, name: 65, foot: 129, warnings: [], shorterInPage: 0 })
  scrolled.mockClear()
  Element.prototype.scrollIntoView = scrolled
  spies.push(vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return heightOf(this) }),
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return tall.warnings.slice(0, Number(this.dataset.warningWords ?? 0)).reduce((sum, height) => sum + height + GAP, 0)
    }),
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockImplementation(() => tall.window))
})
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function draw() {
  renderDept(
    <PersonPage name="Bola Adewale" about="46 years · Female" onBack={() => {}} onNext={() => {}}>
      <label>Pulse <input /></label>
      <AtFoot atFoot>
        <FormActions>
          <div data-foot-bar>
            {tall.warnings.length ? <div data-before-next tabIndex={-1} role="group" aria-label="Before the next person">
              {tall.warnings.map((_, index) => <p key={index} data-warning-words={index}>Warning {index + 1}</p>)}
            </div> : null}
            <button type="button">Save</button>
          </div>
        </FormActions>
      </AtFoot>
    </PersonPage>)
  // The bar at the foot is drawn once the page is: a browser says the page's height changed.
  resize()
}
const resize = () => act(() => { fireEvent(window, new Event('resize')) })
const page = () => document.querySelector<HTMLElement>('.hid-ehr-dept-outreach-person')!
const room = () => parseFloat(page().style.getPropertyValue('--outreach-warnings'))

describe('the bars of a person’s page', () => {
  it('leave the name and 120px of the boxes in sight, however many warnings there are, and say when there are more', () => {
    tall.warnings = [131, 114, 130, 90]
    draw()
    expect(room()).toBe(640 - 65 - 129 - 120)
    expect(page().hasAttribute('data-foot-in-page')).toBe(false)
    expect(page().hasAttribute('data-more-warnings')).toBe(true)
  })

  it('say nothing of more where every warning fits, or there is none', () => {
    tall.warnings = [131, 114]
    draw()
    expect(page().hasAttribute('data-foot-in-page')).toBe(false)
    expect(page().hasAttribute('data-more-warnings')).toBe(false)
  })

  it('stay as they were on a page without warnings', () => {
    draw()
    expect(page().hasAttribute('data-foot-in-page')).toBe(false)
    expect(page().hasAttribute('data-more-warnings')).toBe(false)
    expect(page().style.getPropertyValue('--outreach-foot')).toBe('129px')
  })

  it('leave the one at the foot at the end of the page while a keyboard shortens it, and pin it again after', () => {
    draw()
    tall.window = 400
    resize()
    expect(page().hasAttribute('data-foot-in-page')).toBe(true)
    tall.window = 640
    resize()
    expect(page().hasAttribute('data-foot-in-page')).toBe(false)
  })

  it('leave the one at the foot at the end of the page where not even the first warning fits', () => {
    // Text at twice its size.
    Object.assign(tall, { name: 154, foot: 200, warnings: [360, 250] })
    draw()
    expect(page().hasAttribute('data-foot-in-page')).toBe(true)
    expect(page().hasAttribute('data-more-warnings')).toBe(true)
  })

  it('stay where they are when the one at the foot measures a pixel less at the end of the page (320x568), and pin it again once there is clear room', () => {
    Object.assign(tall, { warnings: [327], shorterInPage: 1 })
    draw()
    const places = Array.from({ length: 6 }, () => { resize(); return page().hasAttribute('data-foot-in-page') })
    expect(new Set(places)).toEqual(new Set([true]))
    tall.window = 660
    resize()
    expect(page().hasAttribute('data-foot-in-page')).toBe(false)
  })

  it('bring what was just said into view as the bar goes to the end of the page, and nothing while a box is typed in', () => {
    tall.warnings = [131, 114, 130, 90]
    draw()
    screen.getByRole('textbox', { name: 'Pulse' }).focus()
    tall.window = 400
    resize()
    expect(scrolled).not.toHaveBeenCalled()
    tall.window = 640
    resize()
    const said = screen.getByRole('group', { name: 'Before the next person' })
    said.focus()
    tall.window = 400
    resize()
    expect(scrolled.mock.contexts).toEqual([said])
    expect(scrolled).toHaveBeenCalledWith({ block: 'start' })
  })
})
