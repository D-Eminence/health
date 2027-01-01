import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { House } from 'lucide-react'
import { AppShell } from '../../kasuwa/AppShell'
import { Drawer, Modal } from '../../kasuwa/interactive'
import { ConfirmSheet } from '../../kasuwa/parts'
import { ScreenLayers } from '../../kasuwa/screenLayer'
import { ToastProvider } from '../../kasuwa/toast'

/**
 * Where a page's dialogs and drawers stand in the document: on the screen in every browser, so outside every style
 * container of the page (older browsers lay what is fixed in one over the page instead), and still inside the shell, so
 * they hide with it. Fictional people only.
 */
const SRC = join(import.meta.dirname, '../..')

/** What is a style container: Tailwind's @container, and our own classes that set container-type. */
const CONTAINER_CLASSES = ['@container', 'staff-main', 'hid-ehr-drawer', 'hid-ehr-dialog', 'admin-table-scroll']
function styleContainerOver(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (CONTAINER_CLASSES.some(name => at.classList.contains(name)) || [...at.classList].some(name => name.startsWith('@container/'))) return at
  }
  return null
}
/** The outermost box of the dialog's layer: what is fixed over the screen. */
const layerOf = (name: string) => screen.getByRole('dialog', { name, hidden: true }).parentElement!

function Shell({ children, mainAs }: { children: React.ReactNode; mainAs?: 'main' | 'div' }) {
  return <MemoryRouter><ToastProvider><AppShell brand="Health ID" mainAs={mainAs} switcher={{ name: 'Demo Pharmacy', subtitle: 'Pharmacy' }}
    nav={[{ items: [{ to: '/', label: 'Home', icon: House, end: true }] }]} tabs={[{ to: '/', label: 'Home', icon: House, end: true }]}
    person={{ name: 'Staff One', detail: 'staff.one@example.test' }} onSignOut={() => undefined}>{children}</AppShell></ToastProvider></MemoryRouter>
}

/** A page with a button that opens a dialog, or a drawer with a question of its own. */
function Counter({ kind, onPay = () => undefined, onBehind = () => undefined }: { kind: 'modal' | 'drawer'; onPay?: () => void; onBehind?: () => void }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const body = <><label>Amount<input name="amount" /></label><button type="button" onClick={() => setAsking(true)}>Cancel this bill</button>
    <ConfirmSheet open={asking} onClose={() => setAsking(false)} title="Cancel this bill?" effect="The bill is closed." confirmLabel="Cancel the bill" onConfirm={onPay} /></>
  return <section>
    <h1>Bills</h1>
    <form onSubmit={event => { event.preventDefault(); onBehind() }}>
      <button type="button" onClick={() => setOpen(true)}>Take payment</button>
      {kind === 'modal' ? <Modal open={open} onClose={() => setOpen(false)} title="Payment" footer={<button type="button" onClick={onPay}>Save payment</button>}>{body}</Modal>
        : <Drawer open={open} onClose={() => setOpen(false)} title="Payment" footer={<button type="button" onClick={onPay}>Save payment</button>}>{body}</Drawer>}
    </form>
  </section>
}
const openPayment = () => { const opener = screen.getByRole('button', { name: 'Take payment' }); opener.focus(); fireEvent.click(opener); return opener }

afterEach(cleanup)

describe.each(['modal', 'drawer'] as const)('a %s of a page in the shell', kind => {
  it('stands outside every style container of the page, and inside the shell', () => {
    const { container } = render(<Shell><Counter kind={kind} /></Shell>)
    openPayment()
    expect(styleContainerOver(layerOf('Payment'))).toBeNull()
    expect(container.contains(layerOf('Payment'))).toBe(true)
    expect(screen.getByRole('main').contains(layerOf('Payment'))).toBe(false)
  })

  it('stands outside them in a shell whose page names its own main landmark, as the staff workspace', () => {
    render(<Shell mainAs="div"><Counter kind={kind} /></Shell>)
    openPayment()
    expect(styleContainerOver(layerOf('Payment'))).toBeNull()
  })

  it('draws a question over it outside its own style container too, and over it', () => {
    render(<Shell><Counter kind={kind} /></Shell>)
    openPayment()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this bill' }))
    const question = layerOf('Cancel this bill?')
    expect(styleContainerOver(question)).toBeNull()
    expect(layerOf('Payment').contains(question)).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Payment' }).compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('breaks a long word, as an email address, inside its box: it takes this from no rule of the page around it', () => {
    render(<Shell><Counter kind={kind} /></Shell>)
    openPayment()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this bill' }))
    for (const name of ['Payment', 'Cancel this bill?']) expect(screen.getByRole('dialog', { name }).classList.contains('break-words')).toBe(true)
  })

  it('takes focus as it opens, keeps Tab inside, and gives focus back as it closes', () => {
    render(<Shell><Counter kind={kind} /></Shell>)
    const opener = openPayment()
    const payment = screen.getByRole('dialog', { name: 'Payment' })
    expect(payment.contains(document.activeElement)).toBe(true)
    const save = within(payment).getByRole('button', { name: 'Save payment' })
    save.focus()
    fireEvent.keyDown(save, { key: 'Tab' })
    expect(document.activeElement).toBe(within(payment).getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('takes focus in its first box that can be typed in, never on one that is switched off', () => {
    render(<Modal open title="Demo" onClose={() => undefined}><input aria-label="Counted in" disabled /><select aria-label="Unit" disabled /><input aria-label="How many" /></Modal>)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'How many' }))
  })

  it('closes one at a time with Escape: the question first, with focus back on what asked it', () => {
    render(<Shell><Counter kind={kind} /></Shell>)
    openPayment()
    const ask = screen.getByRole('button', { name: 'Cancel this bill' })
    ask.focus()
    fireEvent.click(ask)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Cancel this bill?' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Payment' })).toBeTruthy()
    expect(document.activeElement).toBe(ask)
  })

  it('sends nothing behind it: a box in it belongs to no form of the page', () => {
    const behind = vi.fn()
    render(<Shell><Counter kind={kind} onBehind={behind} /></Shell>)
    openPayment()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Amount' }).form).toBeNull()
    fireEvent.click(layerOf('Payment').firstElementChild!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(behind).not.toHaveBeenCalled()
  })
})

describe('a layer hides with what it belongs to', () => {
  it('is hidden, and can’t be used, while the workspace is', () => {
    const view = render(<div data-testid="gate"><Shell><Counter kind="drawer" /></Shell></div>)
    openPayment()
    view.rerender(<div data-testid="gate" hidden inert><Shell><Counter kind="drawer" /></Shell></div>)
    expect(layerOf('Payment').closest('[hidden]')).toBe(screen.getByTestId('gate'))
    expect(layerOf('Payment').closest('[inert]')).toBe(screen.getByTestId('gate'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is hidden while the part of the page it was opened from is, and shows again with it', async () => {
    const page = (hidden: boolean) => <Shell><div hidden={hidden}><Counter kind="drawer" /></div><h2>The record</h2></Shell>
    const view = render(page(false))
    openPayment()
    expect(layerOf('Payment').closest('[hidden]')).toBeNull()
    view.rerender(page(true))
    await waitFor(() => expect(layerOf('Payment').hasAttribute('hidden')).toBe(true))
    view.rerender(page(false))
    await waitFor(() => expect(layerOf('Payment').hasAttribute('hidden')).toBe(false))
  })

  it('is hidden from its first moment when it opens in a hidden part of the page', () => {
    const page = (open: boolean) => <Shell><input aria-label="Search" /><div hidden>
      <Modal open={open} onClose={() => undefined} title="Payment"><label>Amount<input /></label></Modal></div></Shell>
    const view = render(page(false))
    // Whether the dialog was hidden when it asked for the focus: a browser refuses it then, jsdom doesn't.
    const asked: boolean[] = []
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) { asked.push(this.closest('[hidden]') !== null) })
    view.rerender(page(true))
    focus.mockRestore()
    expect(asked).toEqual([true])
  })

  it('closes nothing with Escape while it is hidden, and does again once it shows', () => {
    const gate = (hidden: boolean) => <div hidden={hidden} inert={hidden}><Shell><Counter kind="drawer" /></Shell></div>
    const view = render(gate(false))
    openPayment()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this bill' }))
    view.rerender(gate(true))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    view.rerender(gate(false))
    expect(screen.getByRole('dialog', { name: 'Payment' })).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Cancel this bill?' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Cancel this bill?' })).toBeNull()
  })

  it('goes with the page it belongs to', () => {
    const view = render(<Shell><Counter kind="modal" /></Shell>)
    openPayment()
    view.rerender(<Shell><h1>Another page</h1></Shell>)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })
})

describe('without a shell', () => {
  it('a layer stands where it is, as before', () => {
    const { container } = render(<div><Counter kind="modal" /></div>)
    openPayment()
    expect(container.querySelector('section')!.contains(layerOf('Payment'))).toBe(true)
  })

  it('a page open from its first moment shows its dialog once the shell has drawn the place for it', () => {
    act(() => { render(<ScreenLayers><div className="@container"><Modal open onClose={() => undefined} title="Welcome"><button type="button">Start</button></Modal></div></ScreenLayers>) })
    expect(styleContainerOver(layerOf('Welcome'))).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Welcome' }).contains(document.activeElement)).toBe(true)
  })
})

describe('the source', () => {
  const files = globSync('**/*.tsx', { cwd: SRC }).filter(file => !file.includes('__tests__') && !file.endsWith('.test.tsx'))
  const text = (file: string) => readFileSync(join(SRC, file), 'utf8')

  it('draws what covers the whole screen only through ScreenLayer, or in the shell itself', () => {
    const found = files.filter(file => /<(?!ScreenLayer\b)[a-z]+\b[^>]*className="[^"]*\bfixed\b[^"]*\binset-0\b/i.test(text(file)))
    expect(found).toEqual(['kasuwa/AppShell.tsx'])
    expect(files.filter(file => text(file).includes('record-chat-drawer-layer') && !text(file).includes('<ScreenLayer className="record-chat-drawer-layer"'))).toEqual([])
  })

  it('the question before signing out stands over every dialog', () => {
    const css = (file: string) => readFileSync(join(SRC, file), 'utf8')
    expect(css('staff/style.css')).toMatch(/\.staff-sign-out-prompt-backdrop \{[^}]*z-index: calc\(var\(--z-dialog\) \+ 1\)/)
    const order = (name: string) => Number(new RegExp(`--z-${name}: (\\d+);`).exec(css('../../../packages/ui/src/tokens.css'))?.[1])
    expect(order('drawer')).toBeLessThan(order('dialog'))
    expect(order('dialog') + 1).toBeLessThan(order('toast'))
  })

  it('has the place for layers in every page frame that is a style container', () => {
    // A <main> that is one, or holds one: its frame draws the place for layers beside it.
    const frames = files.filter(file => /<main\b[^>]*(@container|staff-main)/.test(text(file)) || /<main\b[^>]*hid-ehr-host/.test(text(file)))
    expect(frames.sort()).toEqual(['ehr-blue/departments/outreach/OfflineOutreach.tsx', 'kasuwa/AppShell.tsx', 'staff/App.tsx'])
    expect(frames.filter(file => !text(file).includes('<ScreenLayers>'))).toEqual([])
  })
})
