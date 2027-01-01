import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { Drawer, Modal } from '../../kasuwa/interactive'

/** Escape pressed the moment a layer shows something new reaches the close of what is on the screen, not of what was there before. */
describe.each([['drawer', Drawer], ['dialog', Modal]])('Escape in a %s as soon as it shows something new', (_name, Layer) => {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  let box: HTMLElement, root: Root, before: boolean | undefined
  beforeEach(() => {
    // As in a browser: React does its work when it comes to it, not all of it before the next line.
    before = environment.IS_REACT_ACT_ENVIRONMENT
    environment.IS_REACT_ACT_ENVIRONMENT = false
    box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
  })
  afterEach(() => { root.unmount(); box.remove(); environment.IS_REACT_ACT_ENVIRONMENT = before })

  it('closes what is shown', async () => {
    const first = vi.fn(), second = vi.fn()
    root.render(<Layer open onClose={first} title="Payment">Saving…</Layer>)
    await vi.waitFor(() => expect(box.textContent).toContain('Saving…'))
    const pressed = new Promise<void>(resolve => {
      new MutationObserver((_changes, observer) => {
        if (!box.textContent?.includes('Paid')) return
        observer.disconnect()
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        resolve()
      }).observe(box, { childList: true, subtree: true, characterData: true })
    })
    root.render(<Layer open onClose={second} title="Payment">Paid</Layer>)
    await pressed
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })
})
