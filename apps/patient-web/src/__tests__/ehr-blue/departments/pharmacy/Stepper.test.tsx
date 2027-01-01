import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Stepper } from '../../../../ehr-blue/departments/pharmacy/walkIn'
import { Button } from '../../../../kasuwa/ui'

vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

/**
 * The quantity of a counter sale's line. A browser's own number box takes "2,5" for 25; here what is typed stays as it
 * is typed and only a whole number is ever sold. With anything else the quantity from before stays, every other press on
 * the page does its work at once, and the page's main button waits until the reason has been on the screen for a moment.
 */
const sold = vi.fn()
function Line({ start = 7, max }: { readonly start?: number; readonly max?: number }) {
  const [quantity, setQuantity] = useState(start)
  const [others, setOthers] = useState(0)
  return <>
    <Button onClick={() => setOthers(count => count + 1)}>Add another drug</Button>
    <Button onClick={() => setQuantity(current => current + 1)}>Add one more</Button>
    <p>Others: {others}</p>
    <Stepper id="line-qty" label="Paracetamol 500 mg" value={quantity} max={max} onChange={setQuantity} />
    <Button variant="primary" size="lg" onClick={() => sold(quantity)}>Take payment</Button>
    <output>{quantity}</output>
  </>
}
const box = () => screen.getByLabelText('Quantity: Paracetamol 500 mg') as HTMLInputElement
const quantity = () => document.querySelector('output')!.textContent
const type = (value: string) => { act(() => box().focus()); fireEvent.change(box(), { target: { value } }) }
const reason = () => screen.queryByRole('alert')?.textContent ?? ''
/** A press by hand, as a browser sends it: the box is left as the button goes down, unless that is stopped. */
async function press(name: string, during?: () => void) {
  const button = screen.getByRole('button', { name })
  if (fireEvent.mouseDown(button, { detail: 1 })) act(() => (document.activeElement as HTMLElement | null)?.blur())
  during?.()
  fireEvent.mouseUp(button, { detail: 1 })
  fireEvent.click(button, { detail: 1 })
  await act(async () => { await new Promise(done => setTimeout(done)) })
}
/** A press by a screen reader or a voice command: the button takes focus, and the click counts no presses. */
function assistivePress(name: string) {
  const button = screen.getByRole('button', { name })
  act(() => button.focus())
  fireEvent.click(button, { detail: 0 })
}

/** Whether the reason is on the screen (jsdom has no layout), and what was scrolled to. */
let inView = true
const scrolled = vi.fn()
let later = 0
const wait = (milliseconds: number) => { later += milliseconds }
beforeEach(() => {
  inView = true; later = 0
  sold.mockClear(); scrolled.mockClear()
  const now = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => now() + later)
  document.elementFromPoint = () => inView ? document.querySelector('[role="alert"]') : document.body
  HTMLElement.prototype.scrollIntoView = function (options) { scrolled(this.contains(box()), options); inView = true }
})
afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'elementFromPoint'); Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

describe('a quantity typed in the plus and minus box', () => {
  it.each([['12', '12'], [' 7 ', '7'], ['012', '12'], ['\u200e9\u200e', '9']])('takes %j', (typed, taken) => {
    render(<Line start={3} />)
    type(typed)
    expect(quantity()).toBe(taken)
    fireEvent.blur(box())
    expect(box().value).toBe(taken)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['2,5', '2.5', '1,250', '1,250.00', '1.250,00', '1 250', '12,50', '1,25', ',5', '5,', '0,5', '1,2,3', '２５', '1e3', '-1', '+5', '7 tablets', '½'])(
    'never sells another number for %j: it stays as typed, and the page says what to type', typed => {
      render(<Line />)
      type(typed)
      expect(box().value).toBe(typed)
      expect(quantity()).toBe('7')
      expect(screen.getByRole('alert')).toHaveProperty('textContent', 'Type a whole number, like 12, with no comma, point or space.')
      expect(box().getAttribute('aria-invalid')).toBe('true')
      expect(box().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
      fireEvent.blur(box())
      expect(box().value).toBe('7')
      expect(screen.getByRole('alert')).toHaveProperty('textContent', `“${typed}” is not a whole number, so this is still 7.`)
      expect(box().getAttribute('aria-invalid')).toBeNull()
    })

  it('says the most there is, and never sells that instead of what was typed', () => {
    render(<Line max={20} />)
    type('50')
    expect(screen.getByRole('alert')).toHaveProperty('textContent', 'The most is 20.')
    expect(quantity()).toBe('7')
    fireEvent.blur(box())
    expect(screen.getByRole('alert')).toHaveProperty('textContent', '“50” is more than 20, so this is still 7.')
    type('0')
    expect(screen.getByRole('alert')).toHaveProperty('textContent', 'The least is 1.')
    fireEvent.blur(box())
    expect(screen.getByRole('alert')).toHaveProperty('textContent', '“0” is less than 1, so this is still 7.')
  })

  it('says nothing while the box is emptied to type another, and shows the quantity again if none is typed', () => {
    render(<Line />)
    type('')
    expect(box().value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
    type('30')
    expect(quantity()).toBe('30')
    type('')
    fireEvent.blur(box())
    expect(box().value).toBe('7')
    expect(quantity()).toBe('7')
    expect(screen.getByRole('alert')).toHaveProperty('textContent', 'No quantity was typed, so this is still 7.')
  })

  it.each(['2,5', ''])('every other press does its work at once with %j in the box, and the page says what the quantity is', async typed => {
    render(<Line />)
    type(typed)
    const before = reason()
    await press('Add another drug', () => {
      // Words put on the page now would move the button from under the finger.
      expect(reason()).toBe(before)
    })
    expect(screen.getByText('Others: 1')).toBeTruthy()
    expect(box().value).toBe('7')
    expect(reason()).toContain('so this is still 7.')
    expect(document.activeElement).not.toBe(box())
  })

  it.each(['2,5', ''])('does not sell with the press that leaves %j in the box: back to the box first, and the next press sells', async typed => {
    render(<Line />)
    type(typed)
    await press('Take payment')
    expect(sold).not.toHaveBeenCalled()
    expect(box().value).toBe('7')
    expect(reason()).toContain('so this is still 7.')
    expect(document.activeElement).toBe(box())
    // What is typed next takes the place of the 7: "25" is not 725.
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, 1])
    // A double tap: nobody has read it yet.
    await press('Take payment')
    expect(sold).not.toHaveBeenCalled()
    wait(1000)
    await press('Take payment')
    expect(sold.mock.calls).toEqual([[7]])
  })

  it('never sells while the reason has not been on the screen: the press goes to it, however long ago the box was left', async () => {
    render(<Line />)
    type('2,5')
    inView = false
    await press('Add another drug')
    wait(60_000)
    await press('Take payment')
    expect(sold).not.toHaveBeenCalled()
    expect(scrolled.mock.calls).toEqual([[true, { block: 'center' }]])
    expect(document.activeElement).toBe(box())
    wait(1000)
    // Once is enough, wherever the page is scrolled to.
    inView = false
    await press('Take payment')
    expect(sold.mock.calls).toEqual([[7]])
  })

  it('sells with the first press once the reason has been on the screen for a moment', async () => {
    render(<Line />)
    type('2,5')
    fireEvent.blur(box())
    wait(1000)
    await press('Take payment')
    expect(sold.mock.calls).toEqual([[7]])
    expect(scrolled).not.toHaveBeenCalled()
  })

  it.each(['2,5', ''])('holds back a screen reader’s or a voice command’s press with %j in the box, as it does a tap', typed => {
    render(<Line />)
    type(typed)
    assistivePress('Take payment')
    expect(sold).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(box())
    expect(document.getElementById(box().getAttribute('aria-describedby')!)!.textContent).toContain('so this is still 7.')
    wait(1000)
    assistivePress('Take payment')
    expect(sold.mock.calls).toEqual([[7]])
  })

  it('says what the quantity is now where the drug is added once more before anyone read why', async () => {
    render(<Line />)
    type('2,5')
    inView = false
    await press('Add one more')
    expect(box().value).toBe('8')
    expect(reason()).toBe('“2,5” is not a whole number, so this is now 8.')
    wait(1000)
    await press('Take payment')
    expect(sold).not.toHaveBeenCalled()
    wait(1000)
    await press('Take payment')
    expect(sold.mock.calls).toEqual([[8]])
  })

  it('shows the quantity there is when it changes while the box still has the focus', () => {
    render(<Line />)
    type('25')
    fireEvent.click(screen.getByRole('button', { name: 'Add one more' }), { detail: 0 })
    expect(quantity()).toBe('26')
    expect(box().value).toBe('26')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says one reason after the other where two quantities are wrong', async () => {
    const pay = vi.fn()
    render(<>
      <Stepper id="one" label="One" value={1} onChange={() => undefined} /><Stepper id="two" label="Two" value={2} onChange={() => undefined} />
      <Button variant="primary" size="lg" onClick={pay}>Take payment</Button></>)
    document.elementFromPoint = () => document.body
    for (const name of ['One', 'Two']) { act(() => screen.getByLabelText(`Quantity: ${name}`).focus()); fireEvent.change(screen.getByLabelText(`Quantity: ${name}`), { target: { value: '2,5' } }); act(() => (document.activeElement as HTMLElement).blur()) }
    HTMLElement.prototype.scrollIntoView = () => undefined
    const seen: (string | null)[] = []
    for (let n = 0; n < 2; n++) { wait(1000); await press('Take payment'); expect(pay).not.toHaveBeenCalled(); seen.push(document.activeElement!.id) }
    expect(seen.sort()).toEqual(['one', 'two'])
    wait(1000)
    await press('Take payment')
    expect(pay).toHaveBeenCalledTimes(1)
  })

  it('sells with the first press where the box holds a whole number', async () => {
    render(<Line />)
    type('25')
    await press('Take payment')
    expect(sold.mock.calls).toEqual([[25]])
  })

  it('goes on from the quantity there was with plus and minus, and the words go', async () => {
    render(<Line max={8} />)
    type('2,5')
    await press('One more: Paracetamol 500 mg')
    expect(box().value).toBe('8')
    expect(screen.queryByRole('alert')).toBeNull()
    await press('One more: Paracetamol 500 mg')
    expect(quantity()).toBe('8')
    await press('One less: Paracetamol 500 mg')
    expect(quantity()).toBe('7')
  })
})
