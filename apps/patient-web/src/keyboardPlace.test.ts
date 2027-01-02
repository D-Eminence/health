import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLent, keepKeyboardPlace } from './keyboardPlace'
import { focusLost, waitingHere } from './pageFocus'

/** jsdom lays nothing out: here everything is shown that is in the page, and stands on the screen unless a test says otherwise. */
const at = (id: string) => document.getElementById(id)!
const has = () => document.activeElement === document.body ? 'nothing' : document.activeElement!.id || document.activeElement!.textContent
const settled = () => vi.advanceTimersByTimeAsync(100)
/** As a person does: the focus, then Enter or the space bar, which clicks. */
const press = (id: string) => { at(id).focus(); document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); at(id).click() }
const key = (name: string, repeat = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, repeat, bubbles: true, cancelable: true }))
/** As a browser does it: a button is clicked by Enter only where nothing kept the key back. */
const enter = (repeat = false) => { const on = document.activeElement as HTMLElement; if (key('Enter', repeat)) on.click() }
const touch = (id: string) => { const event = new Event('pointerdown', { bubbles: true }); Object.assign(event, { pointerType: 'touch' }); at(id).dispatchEvent(event); at(id).focus() }
/** Later than an Enter pressed twice by mistake. */
const later = (ms: number) => { const now = performance.now(); return vi.spyOn(performance, 'now').mockReturnValue(now + ms) }

let stop: () => void
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 100, 20))
  document.body.innerHTML = '<main id="page"></main>'
  stop = keepKeyboardPlace(window)
})
afterEach(() => { stop(); vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = '' })
const page = (html: string) => { at('page').innerHTML = html }

describe('a control that went away', () => {
  it('leaves the keyboard on the heading it stood under', async () => {
    page('<h1 id="h1">Waiting list</h1><h2 id="h2">Waiting</h2><div id="form"><button id="cancel">Cancel</button></div><h2 id="next">Finished</h2>')
    press('cancel'); at('form').remove()
    expect(has()).toBe('nothing')
    await settled(); expect(has()).toBe('h2')
  })

  it('goes on to a heading that is still there', async () => {
    page('<h1 id="h1">Waiting list</h1><section id="card"><h2 id="h2">Add</h2><button id="cancel">Cancel</button></section>')
    press('cancel'); at('card').remove(); await settled()
    expect(has()).toBe('h1')
  })

  it('never lands on the next patient, nor on their heading', async () => {
    page('<h1 id="h1">Waiting list</h1><ul><li id="a"><h2 id="ha">Patient One</h2><button>Start</button></li><li id="b"><h2 id="hb">Patient Two</h2><button id="two">Start</button></li><li id="c"><h2 id="hc">Patient Three</h2><button id="three">Start</button></li></ul>')
    press('two'); at('b').remove(); await settled()
    expect(has()).toBe('h1')
  })

  it('goes to one drawn just like it only where it wasn’t pressed: the page was read again around it', async () => {
    const list = (id: string) => `<h1 id="h1">Requests</h1><ul><li>Patient One <button id="${id}1">Open</button></li><li>Patient Two <button id="${id}2">Open</button></li></ul>`
    page(list('a')); at('a2').focus(); page(list('b').replaceAll(/ id="b(\d)"/g, ' data-new="$1"')); await settled()
    // An id of its own tells it from the others.
    expect(has()).toBe('h1')
    const plain = '<h1 id="h1">Requests</h1><ul><li>Patient One <button>Open</button></li><li>Patient Two <button>Open</button></li></ul>'
    page(plain); document.querySelectorAll('button')[1]!.focus(); page(plain); await settled()
    expect(document.activeElement).toBe(document.querySelectorAll('button')[1])
    const pressed = document.querySelectorAll('button')[1]!
    pressed.focus(); pressed.click(); page(plain); await settled()
    expect(has()).toBe('h1')
  })

  it('goes to none that only a dialog has', async () => {
    page('<h1 id="h1">Orders</h1><button>Close</button>'); document.querySelector('button')!.focus()
    page('<h1 id="h1">Orders</h1><div role="dialog"><button>Close</button></div>'); await settled()
    expect(has()).toBe('h1')
  })

  it('goes to none where two are alike', async () => {
    const plain = '<h1 id="h1">Orders</h1><button>Open</button><button>Open</button>'
    page(plain); document.querySelectorAll('button')[1]!.focus(); page(plain); await settled()
    expect(has()).toBe('h1')
  })

  it('waits for a page that is still coming', async () => {
    page('<a id="link" href="#x">Forgot password?</a>'); press('link'); page('<p>Loading…</p>'); await settled()
    expect(has()).toBe('nothing')
    page('<h1 id="h1">Reset your password</h1>'); await settled()
    expect(has()).toBe('h1')
  })

  it('at the end of a long list leaves it on the last row, where the heading is off the screen', async () => {
    page('<h2 id="h2">Orders</h2><ul id="list"><li id="r1">One</li><li id="r2">Two</li></ul><button id="more">Show more</button>')
    at('h2').getBoundingClientRect = () => new DOMRect(0, -4000, 100, 20)
    press('more'); at('more').remove(); at('list').insertAdjacentHTML('beforeend', '<li id="r3">Three</li>'); await settled()
    expect(has()).toBe('r2')
  })

  it('and on the heading, where that is on the screen, or the list was over before', async () => {
    page('<h2 id="h2">Orders</h2><ul><li id="r1">One</li></ul><button id="more">Show more</button>')
    press('more'); at('more').remove(); await settled()
    expect(has()).toBe('h2')
    page('<ul><li id="r1">One</li></ul><h2 id="h2">Notes</h2><button id="more">Add a note</button>')
    at('h2').getBoundingClientRect = () => new DOMRect(0, -4000, 100, 20)
    press('more'); at('more').remove(); await settled()
    expect(has()).toBe('h2')
  })

  it('and in a long list on the row it stood in', async () => {
    page('<h2 id="h2">Waiting</h2><ul><li id="r1">Patient One</li><li id="r2">Patient Two <button id="cancel">Cancel</button></li></ul>')
    at('h2').getBoundingClientRect = () => new DOMRect(0, -4000, 100, 20)
    press('cancel'); at('cancel').remove(); await settled()
    expect(has()).toBe('r2')
  })

  it('goes to the row after the one that went, or else before it, where the heading is off the screen', async () => {
    const list = '<h2 id="h2">Medicines</h2><ul><li id="r1">One</li><li id="r2">Two <button id="x2">Remove</button></li><li id="r3">Three <button id="x3">Remove</button></li></ul>'
    page(list); at('h2').getBoundingClientRect = () => new DOMRect(0, -4000, 100, 20)
    press('x2'); at('r2').remove(); await settled(); expect(has()).toBe('r3')
    press('x3'); at('r3').remove(); await settled(); expect(has()).toBe('r1')
    page(list); press('x2'); at('r2').remove(); await settled(); expect(has()).toBe('h2')
  })

  it('leaves the screen where somebody went on reading, and moves it for somebody who only pressed', async () => {
    const list = '<h2 id="h2" tabindex="-1">Waiting</h2><ul><li id="r1">One <button id="x1">Change</button></li></ul>'
    for (const reads of [() => key('PageDown'), () => document.body.dispatchEvent(new Event('wheel', { bubbles: true })), () => document.body.dispatchEvent(new Event('touchmove', { bubbles: true }))]) {
      page(list); at('x1').focus(); reads()
      const focus = vi.spyOn(at('h2'), 'focus'); at('r1').remove(); await settled()
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
    }
    for (const acts of [() => { key('PageDown'); at('x1').focus() }, () => { at('x1').focus(); key('PageDown'); at('x1').click() }]) {
      page(list); acts(); const focus = vi.spyOn(at('h2'), 'focus'); at('r1').remove(); await settled()
      expect(focus.mock.calls).toEqual([[{ preventScroll: false }]])
    }
  })

  it('the space bar reads on too, where it presses nothing', async () => {
    const row = (id: string, tag: string) => `<h2 id="h2" tabindex="-1">Waiting</h2><ul><li id="r1">One <${tag} id="${id}" href="/one">Open</${tag}></li></ul>`
    for (const [tag, scrolls] of [['a', false], ['button', true]] as const) {
      page(row('x1', tag)); at('x1').focus(); key(' ')
      const focus = vi.spyOn(at('h2'), 'focus'); at('r1').remove(); await settled()
      expect(focus.mock.calls, tag).toEqual([[{ preventScroll: !scrolls }]])
    }
  })

  it('leaves the screen there also where the same one is drawn anew, at once or later', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus'), last = () => focus.mock.calls.at(-1)
    const list = '<h1 id="h1">Orders</h1><a href="/orders/1">Paracetamol</a>', link = () => document.querySelector('a')!
    page(list); link().focus(); key('PageDown'); page(list); await settled()
    expect([document.activeElement, last()]).toEqual([link(), [{ preventScroll: true }]])
    page(list); link().focus(); key('PageDown'); link().remove(); await settled(); expect(has()).toBe('h1')
    at('page').insertAdjacentHTML('beforeend', '<a href="/orders/1">Paracetamol</a>'); await vi.advanceTimersByTimeAsync(300)
    expect([document.activeElement, last()]).toEqual([link(), [{ preventScroll: true }]])
  })

  it('goes to the dialog it is in, and not to the row that dialog was opened from', async () => {
    page('<ul><li id="r1">One <div id="d" role="dialog"><p><button id="x">Again</button></p></div></li></ul>')
    at('d').getBoundingClientRect = () => new DOMRect(0, -4000, 100, 20)
    press('x'); at('x').remove(); await settled()
    expect(has()).toBe('d')
  })

  it('doesn’t take another box for it, nor one that nothing tells from it', async () => {
    const box = (label: string) => `<label>${label} <input type="text"></label>`, plain = '<input type="text">'
    const input = (nth: number) => document.querySelectorAll('input')[nth]
    page(`<h1 id="h1">Sell</h1>${box('Quantity')}${box('Price')}`); input(0)!.focus(); page(`<h1 id="h1">Sell</h1>${box('Price')}`); await settled()
    expect(has()).toBe('h1')
    page(`<h1 id="h1">Sell</h1>${box('Quantity')}${box('Price')}`); input(0)!.focus(); page(`<h1 id="h1">Sell</h1>${box('Quantity')}${box('Price')}`); await settled()
    expect(document.activeElement).toBe(input(0))
    page(`<h1 id="h1">Sell</h1><p id="of">Dose</p><input type="text" aria-labelledby="of">${plain}`); input(0)!.focus(); page(`<h1 id="h1">Sell</h1><p id="of">Dose</p>${plain}<input type="text" aria-labelledby="of">`); await settled()
    expect(document.activeElement).toBe(input(1))
    page(`<h1 id="h1">Sell</h1>${plain}`); input(0)!.focus(); page(`<h1 id="h1">Sell</h1>${plain}`); await settled()
    expect(has()).toBe('h1')
  })

  it('not on the title of a dialog that is beside it', async () => {
    page('<h1 id="h1">Orders</h1><div role="dialog"><h2 id="title">Help</h2></div><button id="x">Cancel</button>')
    press('x'); at('x').remove(); await settled()
    expect(has()).toBe('h1')
  })

  it('hidden is gone too', async () => {
    page('<h2 id="h2">More</h2><div id="panel"><button id="x">Use it</button></div>')
    press('x'); at('panel').hidden = true; (document.activeElement as HTMLElement).blur(); await settled()
    expect(has()).toBe('h2')
  })

  it('is found again before the browser’s own Tab starts from the top', async () => {
    page('<h2 id="h2">Orders</h2><div id="form"><button id="cancel">Cancel</button></div>')
    press('cancel'); at('form').remove(); await vi.advanceTimersByTimeAsync(1)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(has()).toBe('h2')
  })
})

describe('a control that is switched off while an answer is awaited', () => {
  beforeEach(() => { page('<h1 id="h1">Sign in</h1><label>Email <input id="email"></label><button id="go">Sign in</button><p id="said" tabindex="-1"></p>') })
  const go = () => at('go') as HTMLButtonElement
  /** As browsers do a moment later; jsdom leaves the focus on it. */
  const off = async (control: HTMLButtonElement | HTMLInputElement, busy = true) => { control.blur(); control.disabled = true; if (busy) control.setAttribute('aria-busy', 'true'); await settled() }
  const on = async (control: HTMLButtonElement | HTMLInputElement) => { control.disabled = false; control.removeAttribute('aria-busy'); await settled() }

  it('has the keyboard again once it is on, without moving the screen from the answer', async () => {
    press('go'); await off(go()); expect(has()).toBe('nothing')
    const focus = vi.spyOn(go(), 'focus'); await on(go())
    expect([has(), focus.mock.calls]).toEqual(['go', [[{ preventScroll: true }]]])
  })

  it('comes after the page’s own handing on', async () => {
    press('go'); await off(go()); go().disabled = false; at('said').focus(); await settled()
    expect(has()).toBe('said')
  })

  it('still counts as lost for a page that hands it on later, until the person does something', async () => {
    press('go'); await off(go()); await on(go())
    expect([focusLost(), isLent(go())]).toEqual([true, true])
    key('ArrowDown')
    expect([focusLost(), isLent(go())]).toEqual([false, false])
  })

  it('leaves it where the person went meanwhile', async () => {
    press('go'); await off(go()); at('email').focus(); await on(go())
    expect(has()).toBe('email')
    press('go'); await off(go()); document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); await on(go())
    expect(has()).toBe('nothing')
  })

  it('goes on to the heading where it stays off when its work is done', async () => {
    press('go'); await off(go()); go().removeAttribute('aria-busy'); await settled()
    expect(has()).toBe('h1')
  })

  it('waits where nothing says that its work is done', async () => {
    press('go'); await off(go(), false); at('said').textContent = 'Still checking'; await settled()
    expect(has()).toBe('nothing')
    await on(go()); expect(has()).toBe('go')
  })

  it('holds for a box that Enter was pressed in, but doesn’t bring a phone’s keyboard back', async () => {
    const email = at('email') as HTMLInputElement
    email.focus(); key('Enter'); await off(email, false); await on(email)
    expect(has()).toBe('email')
    email.blur(); touch('email'); await off(email, false); await on(email)
    expect(has()).toBe('nothing')
    // "Go" on the phone's own keyboard is no sign of somebody who moves by keyboard; the Tab key is.
    touch('email'); key('Enter'); await off(email, false); await on(email)
    expect(has()).toBe('nothing')
    touch('email'); key('Tab'); await off(email, false); await on(email)
    expect(has()).toBe('email')
  })

  it('doesn’t bring a phone’s keyboard back when a notice is closed either', async () => {
    touch('email'); document.body.insertAdjacentHTML('beforeend', '<div id="notice" data-notice><button id="dismiss">Dismiss</button></div>')
    touch('dismiss'); at('dismiss').click(); at('notice').remove(); await settled()
    expect(has()).toBe('nothing')
  })

  it('moves no screen from what somebody reads beside a notice, but does where a dialog was over it', async () => {
    for (const [kind, kept] of [['data-notice', true], ['role="dialog"', false]] as const) {
      at('go').focus(); document.body.insertAdjacentHTML('beforeend', `<div id="over" ${kind}><button id="shut">Close</button></div>`)
      at('shut').focus(); key('PageDown')
      const focus = vi.spyOn(at('go'), 'focus'); at('over').remove(); await settled()
      expect(focus.mock.calls).toEqual([[{ preventScroll: kept }]]); focus.mockRestore()
    }
  })
})

describe('an Enter that was meant for what was there before', () => {
  const pressed = vi.fn()
  beforeEach(() => { pressed.mockClear(); page('<h1 id="h1">Bill</h1><button id="pay">Take payment</button><input id="name" type="text">'); at('pay').addEventListener('click', pressed) })
  const dismissed = async () => {
    at('pay').focus(); document.body.insertAdjacentHTML('beforeend', '<div id="notice" data-notice><button id="dismiss">Dismiss</button></div>')
    press('dismiss'); at('notice').remove(); await settled(); expect(has()).toBe('pay')
  }

  it('does nothing, however often; a moment later it does', async () => {
    const heard = vi.fn(); at('pay').addEventListener('keydown', heard)
    await dismissed(); enter(); enter(); expect([pressed.mock.calls, heard.mock.calls]).toEqual([[], []])
    later(600); enter(); expect([pressed.mock.calls.length, heard.mock.calls.length]).toEqual([1, 1])
  })

  it('does nothing as long as the key is held, also where the button was only off for a moment', async () => {
    const pay = at('pay') as HTMLButtonElement
    press('pay'); pay.blur(); pay.disabled = true; await settled(); pay.disabled = false; await settled(); expect(has()).toBe('pay')
    pressed.mockClear(); later(600); enter(true); enter(true); expect(pressed).not.toHaveBeenCalled()
    enter(); expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('nor the space bar, as it goes down or comes up', async () => {
    await dismissed(); expect(key(' ')).toBe(false)
    const up = () => at('pay').dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }))
    expect([up(), up()]).toEqual([false, true])
  })

  it('but other keys go on as they are, and a box takes what is typed: in a large one Enter too', async () => {
    await dismissed(); expect(key('Tab')).toBe(true)
    const again = async (name: HTMLInputElement | HTMLTextAreaElement) => { name.focus(); name.blur(); name.disabled = true; await settled(); name.disabled = false; await settled() }
    await again(at('name') as HTMLInputElement)
    expect([has(), key(' '), key('a')]).toEqual(['name', true, true])
    at('page').insertAdjacentHTML('beforeend', '<textarea id="note"></textarea>'); await again(at('note') as HTMLTextAreaElement)
    expect([has(), key('Enter')]).toEqual(['note', true])
  })

  // Safari leaves it on a button that is off.
  it('nor is a press lost on a button that the browser never took the keyboard from', async () => {
    const pay = at('pay') as HTMLButtonElement
    pay.focus(); enter(); pay.disabled = true; await settled(); pay.disabled = false; await settled()
    expect([has(), isLent(pay)]).toEqual(['pay', false])
    pressed.mockClear(); enter(); expect(pressed).toHaveBeenCalledTimes(1)
  })
})

describe('a list that one key changes', () => {
  beforeEach(() => { page('<h1 id="h1">Blood sugar</h1><label>Value <input id="value"></label><label>Unit <select id="unit"><option>mmol/L</option><option>mg/dL</option></select></label><fieldset><legend>Taken</legend><label><input type="radio" id="fasting" name="when"> Fasting</label></fieldset><button id="send">Send</button>')
  })
  const off = async (control: HTMLSelectElement | HTMLInputElement) => { control.blur(); control.disabled = true; control.setAttribute('aria-busy', 'true'); await settled() }
  const on = async (control: HTMLSelectElement | HTMLInputElement) => { control.disabled = false; control.removeAttribute('aria-busy'); await settled() }

  it.each(['unit', 'fasting'])('isn’t given the keyboard back where a key was pressed while it was off: %s', async id => {
    const control = at(id) as HTMLSelectElement
    control.focus(); await off(control)
    expect(has()).toBe('nothing')
    key('m')
    await on(control)
    expect(has()).toBe('h1')
  })

  it('has it back as before where nothing was typed meanwhile', async () => {
    const unit = at('unit') as HTMLSelectElement
    unit.focus(); await off(unit); await on(unit)
    expect(has()).toBe('unit')
  })

  it('takes no key so soon after it has it back, and takes them a moment later', async () => {
    const unit = at('unit') as HTMLSelectElement
    unit.focus(); await off(unit); await on(unit)
    expect([has(), key('m'), key('ArrowDown')]).toEqual(['unit', false, false])
    later(600)
    expect([key('m'), key('ArrowDown')]).toEqual([true, true])
  })

  it('has it back where the key came before it went off, and every time after a key took it to the heading', async () => {
    const unit = at('unit') as HTMLSelectElement
    unit.focus(); key('m'); await off(unit); await on(unit)
    expect(has()).toBe('unit')
    // The page takes the keyboard away first and switches the list off a moment later.
    unit.blur(); key('m'); await off(unit); await on(unit)
    expect(has()).toBe('h1')
    // And the next time, with nothing typed, it is back on the list: the rule doesn't stay on.
    unit.focus(); await off(unit); await on(unit)
    expect(has()).toBe('unit')
  })

  it('takes a held key on a list it has just been put back on, and keys that change nothing never cost it its place', async () => {
    const unit = at('unit') as HTMLSelectElement
    unit.focus(); await off(unit); await on(unit)
    later(600)
    expect([has(), key('ArrowDown', true), key('m', true)]).toEqual(['unit', true, true])
    for (const name of ['Escape', 'F5', 'Backspace', 'ContextMenu']) {
      unit.focus(); await off(unit); key(name); await on(unit)
      expect([name, has()]).toEqual([name, 'unit'])
    }
  })

  it('holds for a list by role too: nothing it hears so soon chooses another answer', async () => {
    page('<h1 id="h1">Blood sugar</h1><div id="units" role="listbox" tabindex="0"><div role="option">mmol/L</div></div><div id="amount" role="spinbutton" tabindex="0">5</div><input id="free" type="text">')
    for (const [id, typed] of [['units', false], ['amount', false], ['free', true]] as const) {
      at(id).focus()
      // A notice closes over it and the keyboard comes back by itself.
      document.body.insertAdjacentHTML('beforeend', '<div id="notice" data-notice><button id="dismiss">Dismiss</button></div>')
      press('dismiss'); at('notice').remove(); await settled()
      expect([id, has()]).toEqual([id, id])
      expect([id, key('m'), key('ArrowDown')]).toEqual([id, typed, typed])
      later(600)
      expect([id, key('m')]).toEqual([id, true])
      vi.spyOn(performance, 'now').mockRestore()
    }
  })

  it('leaves a button and a box as they were: what is typed there is seen', async () => {
    const send = at('send') as HTMLButtonElement
    press('send'); send.blur(); send.disabled = true; send.setAttribute('aria-busy', 'true'); await settled()
    key('m'); send.disabled = false; send.removeAttribute('aria-busy'); await settled()
    expect(has()).toBe('send')
    const value = at('value') as HTMLInputElement
    value.focus(); await off(value); key('9'); await on(value)
    expect([has(), key('9')]).toEqual(['value', true])
  })

  it('keeps the page’s own handing on, and what the person does themselves', async () => {
    const unit = at('unit') as HTMLSelectElement
    unit.focus(); await off(unit); key('m'); at('value').focus(); await on(unit)
    expect(has()).toBe('value')
    unit.focus(); await off(unit); key('m'); await on(unit)
    expect(has()).toBe('h1')
    unit.focus()
    expect([has(), key('m')]).toEqual(['unit', true])
  })
})

describe('a slow answer', () => {
  const said = () => document.querySelector('[role="status"]')!.textContent
  const works = (id: string, text: string) => { const control = at(id) as HTMLButtonElement; control.textContent = text; control.disabled = true; control.setAttribute('aria-busy', 'true') }
  beforeEach(() => { page('<h1>Sign in</h1><input id="email"><button id="cancel">Cancel</button><button id="go">Sign in</button>') })

  it('is said once it takes long, in the button’s own words by then, and not the other button’s', async () => {
    press('go'); (at('cancel') as HTMLButtonElement).disabled = true; works('go', 'Signing in…')
    await vi.advanceTimersByTimeAsync(1400); expect(said()).toBe('')
    await vi.advanceTimersByTimeAsync(200); expect(said()).toBe('Signing in…')
  })

  // Its own words again would sound like the answer: "Cancel arrival".
  it('is “Please wait” where the button goes on saying what it said', async () => {
    press('go'); works('go', 'Sign in')
    await vi.advanceTimersByTimeAsync(1600); expect(said()).toBe('Please wait')
  })

  it('is said where Enter was pressed in a box', async () => {
    at('email').focus(); at('go').click(); works('go', 'Signing in…')
    await vi.advanceTimersByTimeAsync(1600); expect([has(), said()]).toEqual(['email', 'Signing in…'])
  })

  it('is said of a button that only goes off', async () => {
    press('go'); at('go').textContent = 'Checking…'; (at('go') as HTMLButtonElement).disabled = true; (at('cancel') as HTMLButtonElement).disabled = true
    await vi.advanceTimersByTimeAsync(1600); expect(said()).toBe('Checking…')
  })

  it('is not said where the answer was quick, nor of what works by itself', async () => {
    press('go'); works('go', 'Signing in…'); await vi.advanceTimersByTimeAsync(700)
    ;(at('go') as HTMLButtonElement).disabled = false; await vi.advanceTimersByTimeAsync(2000); expect(said()).toBe('')
    const now = performance.now(); vi.spyOn(performance, 'now').mockReturnValue(now + 5000)
    works('go', 'Refreshing…'); await vi.advanceTimersByTimeAsync(2000); expect(said()).toBe('')
  })

  it('is no longer said once it is there', async () => {
    for (const arrives of [() => { (at('go') as HTMLButtonElement).disabled = false }, () => at('go').remove(), () => { at('page').inert = true; at('page').setAttribute('inert', '') }]) {
      page('<h1>Sign in</h1><button id="go">Sign in</button>'); press('go'); works('go', 'Signing in…')
      await vi.advanceTimersByTimeAsync(1600); expect(said()).toBe('Signing in…')
      arrives(); await vi.advanceTimersByTimeAsync(1); expect(said()).toBe('')
    }
  })

  it('is said of a button that stays on and says that it is at work', async () => {
    press('go'); const go = at('go'); go.textContent = 'Saving…'; go.setAttribute('aria-disabled', 'true'); go.setAttribute('aria-busy', 'true')
    await vi.advanceTimersByTimeAsync(1600); expect(said()).toBe('Saving…')
  })
})

describe('a dialog, drawer or notice that closes', () => {
  const layer = (html: string, kind = 'role="dialog"') => { document.body.insertAdjacentHTML('beforeend', `<div id="layer" ${kind}>${html}</div>`) }
  const PAGE = '<h1 id="h1">Consultation</h1><a href="/orders/1">Paracetamol</a><a href="/orders/2">Amoxicillin</a>'
  const second = () => document.querySelectorAll('a')[1]!
  async function opened() { page(PAGE); second().focus(); second().click(); layer('<h2 id="title" tabindex="-1">Amoxicillin</h2><button id="close">Close</button>'); at('title').focus(); await settled(); press('close') }

  it('leaves the keyboard on what opened it', async () => {
    await opened(); at('layer').remove(); await settled()
    expect(document.activeElement).toBe(second())
  })

  it('that one, and not another that looks the same', async () => {
    page('<h1 id="h1">Orders</h1><button>Open</button><button>Open</button>'); const b = document.querySelectorAll('button')[1]!
    b.focus(); b.click(); layer('<button id="close">Close</button>'); press('close'); at('layer').remove(); await settled()
    expect(document.activeElement).toBe(b)
  })

  it('tells two links with the same words by where they go', async () => {
    const links = '<h1 id="h1">Orders</h1><a href="/orders/1">Open</a><a href="/orders/2">Open</a>'
    page(links); second().focus(); layer('<button id="close">Close</button>'); press('close'); at('layer').remove(); page(links); await settled()
    expect(document.activeElement).toBe(second())
  })

  it('also where the page under it is drawn anew', async () => {
    await opened(); at('layer').remove(); second().focus(); page(PAGE); await settled()
    expect(document.activeElement).toBe(second())
  })

  it('also where the page reads its data again first: on its heading until then', async () => {
    await opened(); at('layer').remove(); page('<h1 id="h1">Consultation</h1><p>Loading…</p>'); await settled()
    expect(has()).toBe('h1')
    await vi.advanceTimersByTimeAsync(3000); page(PAGE); await settled()
    expect(document.activeElement).toBe(second())
  })

  it('but not once the person has gone on, nor after a long time', async () => {
    await opened(); at('layer').remove(); page('<h1 id="h1">Consultation</h1>'); await settled(); key('ArrowDown')
    at('page').insertAdjacentHTML('beforeend', '<a href="/orders/1">Paracetamol</a><a href="/orders/2">Amoxicillin</a>'); await settled()
    expect(has()).toBe('h1')
    await opened(); at('layer').remove(); page('<h1 id="h1">Consultation</h1>'); await settled()
    const now = performance.now(); vi.spyOn(performance, 'now').mockReturnValue(now + 8001)
    at('page').insertAdjacentHTML('beforeend', '<a href="/orders/1">Paracetamol</a><a href="/orders/2">Amoxicillin</a>'); await settled()
    expect(has()).toBe('h1')
  })

  it('leaves it in the dialog where only a button of it goes', async () => {
    page(PAGE); second().focus(); layer('<h2 id="title">Source</h2><p><button id="again">Try again</button></p>')
    press('again'); at('again').remove(); await settled()
    expect(has()).toBe('title')
  })

  it('leaves it on the dialog itself where that has no heading', async () => {
    page(PAGE); layer('<p><button id="again">Try again</button></p>'); press('again'); at('again').remove(); await settled()
    expect(has()).toBe('layer')
  })

  it('leaves it in the dialog below, however many stops the upper one had, and never behind that', async () => {
    page(PAGE); press('h1')
    document.body.insertAdjacentHTML('beforeend', '<div id="bill" role="dialog" aria-modal="true"><h2 id="billTitle">Bill</h2><button id="cancel">Cancel or refund</button></div>')
    const upper = () => { layer(`<button id="b0">0</button>${Array.from({ length: 15 }, (_, at) => `<button id="b${at + 1}">${at + 1}</button>`).join('')}`, 'role="dialog" aria-modal="true"') }
    press('cancel'); upper(); for (let stop = 0; stop < 16; stop++) at(`b${stop}`).focus()
    press('b15'); at('layer').remove(); await settled()
    expect(has()).toBe('cancel')
    press('cancel'); upper(); press('b3'); at('layer').remove(); at('cancel').remove(); await settled()
    expect(has()).toBe('billTitle')
    // The dialog came without the keyboard: what was used last is behind it.
    at('bill').remove(); await settled(); at('h1').focus(); upper(); press('b1')
    document.body.insertAdjacentHTML('beforeend', '<div id="bill" role="dialog" aria-modal="true"><p>Wait</p></div>'); at('layer').remove(); await settled()
    expect(has()).toBe('bill')
  })

  it('leaves it where it was before a notice was closed', async () => {
    page('<h1 id="h1">Notifications</h1><button id="read">Mark as read</button>'); press('read')
    layer('<button id="dismiss">Dismiss</button>', 'data-notice'); press('dismiss'); at('layer').remove(); await settled()
    expect(has()).toBe('read')
  })
})

it('leaves the keyboard alone where the person clicked beside everything', async () => {
  page('<h1 id="h1">Home</h1><button id="a">A</button>'); at('a').focus(); at('a').blur()
  at('page').insertAdjacentHTML('beforeend', '<p>New</p>'); await settled()
  expect(has()).toBe('nothing')
})

it('tells a page whether somebody still waits where they pressed, or has gone on', async () => {
  page('<h1 id="h1">Orders</h1><button id="more">Load more</button><input id="search">')
  press('more'); const here = waitingHere(); expect(here()).toBe(true)
  at('search').focus(); expect(here()).toBe(false)
  at('search').blur(); expect(here()).toBe(true)
  press('more'); const gone = waitingHere(); at('more').remove(); await settled()
  expect([has(), gone()]).toEqual(['h1', true])
  key('Tab'); expect(gone()).toBe(false)
})

it('moves no screen for somebody with a mouse or a finger', async () => {
  page('<h1 id="h1" tabindex="-1">Home</h1><button id="a">A</button>')
  at('a').dispatchEvent(new Event('pointerdown', { bubbles: true })); at('a').focus(); at('a').click()
  const focus = vi.spyOn(at('h1'), 'focus'); at('a').remove(); await settled()
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
})

it('stops when told to', async () => {
  page('<h1 id="h1">Home</h1><button id="a">A</button>'); stop(); press('a'); at('a').remove(); await settled()
  expect(has()).toBe('nothing')
})

it('is on before the page is drawn', () => {
  const main = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'main.tsx'), 'utf8')
  expect(main.indexOf('keepKeyboardPlace(window)')).toBeGreaterThan(0)
  expect(main.indexOf('keepKeyboardPlace(window)')).toBeLessThan(main.indexOf('createRoot(container'))
})
