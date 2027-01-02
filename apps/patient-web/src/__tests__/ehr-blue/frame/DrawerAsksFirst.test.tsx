import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { BrowserRouter, Link, useNavigate } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { leaveFor, listenForBack } from '../../../browserBack'
import { Button } from '../../../kasuwa/ui'
import { AtLocation, RouteDrawerPanel, useRouteDrawer } from '../../../ehr-blue/frame/routeDrawer'
import { formSent, Holds } from '../../../ehr-blue/frame/typedIn'

/* A drawer with something typed in it asks before it closes, whichever way out is taken. */

beforeAll(() => listenForBack(window))
beforeEach(() => window.history.replaceState(null, '', '/provider/clinical/enc-1'))

let go: ReturnType<typeof useNavigate>
let arrived = () => {}
function FormInDrawer() {
  const [note, setNote] = useState('')
  const [filled, setFilled] = useState('From the last one')
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState('')
  const [chosen, setChosen] = useState('')
  if (saved) return <><h1>New consultation</h1><p>Saved here</p></>
  return <><h1>New consultation</h1>
    <label>Clinical note<textarea value={note} onChange={event => setNote(event.target.value)} /></label>
    <label>Weight<input value={filled} onChange={event => setFilled(event.target.value)} /></label>
    <label>Reviewed<input type="checkbox" /></label>
    <label>Seen on<input type="date" /></label>
    <label>Find in the list<input type="search" /></label>
    <button type="button" onFocus={() => setFilled('Filled in by the page')}>Loaded</button>
    <button type="button" onClick={() => setNote('Fever')}>Fever</button>
    <button type="button" onClick={() => setSaved(true)}>Save</button>
    <Holds what={chosen} /><button type="button" onClick={() => setChosen('item-1')}>Choose an item</button>
    <button type="button" onClick={() => { arrived = formSent(document.querySelector('.hid-route-drawer')!) }}>Send, and it stays</button>
    <Button type="submit" loading={saving === 'save'} onFocus={() => setSaving('save')}>Slow save</Button>
    <Button variant="primary" size="lg" loading={saving === 'main'} onFocus={() => setSaving('main')}>Slow main button</Button>
    <button type="button" onClick={() => setSaving('')}>It failed</button>
    <Link to="/provider/patients">Change patient</Link></>
}
function Site() {
  go = useNavigate()
  const { drawer, location } = useRouteDrawer()
  return <><p>{`page ${(drawer?.background ?? location).pathname}`}</p>
    {drawer ? <AtLocation location={drawer.drawn}><RouteDrawerPanel drawer={drawer} fallbackTitle="New consultation">
      <FormInDrawer key={drawer.drawn.pathname} /></RouteDrawerPanel></AtLocation> : null}</>
}
const open = (path = '/provider/clinical/new') => {
  render(<BrowserRouter><Site /></BrowserRouter>)
  act(() => { void go(path) })
  return screen.getByRole('dialog', { name: 'New consultation' })
}
const note = () => screen.getByLabelText<HTMLTextAreaElement>('Clinical note')
const write = (text = 'Looks unwell') => { fireEvent.input(note(), { target: { value: text } }); return settled() }
const settled = () => act(async () => { await new Promise(done => setTimeout(done, 5)) })
const question = () => screen.queryByRole('dialog', { name: 'Close without saving?' })
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

describe('a drawer with something typed in it', () => {
  it.each([
    ['Escape', () => { escape() }],
    ['Close', () => { fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Close' }).at(-1)!) }],
    ['a link in it', () => { fireEvent.click(screen.getByRole('link', { name: 'Change patient' })) }],
    ['the top bar', () => { leaveFor(() => { void go('/provider/help') }) }],
    ['the browser’s Back', () => { window.history.back() }],
  ])('asks first on %s, and keeps what was typed', async (_way, leave) => {
    open(); await write()
    act(leave)
    await waitFor(() => expect(question()).toBeTruthy())
    expect(question()!.textContent).toContain('What you typed here will be lost.')
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }))
    expect(question()).toBeNull()
    expect(note().value).toBe('Looks unwell')
    expect(window.location.pathname).toBe('/provider/clinical/new')
  })

  it.each([
    ['Escape', () => { escape() }, '/provider/clinical/enc-1'],
    ['the browser’s Back', () => { window.history.back() }, '/provider/clinical/enc-1'],
    ['the top bar', () => { leaveFor(() => { void go('/provider/help') }) }, '/provider/help'],
  ])('goes on after the answer: %s', async (_way, leave, to) => {
    open(); await write()
    act(leave)
    await waitFor(() => expect(question()).toBeTruthy())
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    await gone()
    expect(window.location.pathname).toBe(to)
    expect(screen.getByText(`page ${to}`)).toBeTruthy()
  })

  it('goes on to another form in the same drawer after the answer, and asks again there', async () => {
    open(); await write()
    fireEvent.click(screen.getByRole('link', { name: 'Change patient' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(window.location.pathname).toBe('/provider/patients'))
    act(() => { void go('/provider/triage/new') })
    await settled(); await write('Again')
    escape()
    expect(question()).toBeTruthy()
  })

  // The answer is for that time alone.
  it('asks again on Back, after an earlier Back was let go', async () => {
    open('/provider/patients'); act(() => { void go('/provider/clinical/new') }); await write()
    act(() => { window.history.back() })
    await waitFor(() => expect(question()).toBeTruthy()); await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(window.location.pathname).toBe('/provider/patients'))
    act(() => { void go('/provider/requests/new') }); await settled(); await write('A second one')
    act(() => { window.history.back() })
    await waitFor(() => expect(question()).toBeTruthy()); await settled()
    expect([window.location.pathname, note().value]).toEqual(['/provider/requests/new', 'A second one'])
  })

  it('asks again of somebody who comes back to the form they left, and writes again', async () => {
    open(); await write()
    fireEvent.click(screen.getByRole('link', { name: 'Change patient' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(window.location.pathname).toBe('/provider/patients'))
    act(() => { window.history.back() })
    await waitFor(() => expect(window.location.pathname).toBe('/provider/clinical/new')); await settled(); await write('A second one')
    fireEvent.click(screen.getByRole('link', { name: 'Change patient' }))
    expect(question()).toBeTruthy()
    await settled()
    expect([window.location.pathname, note().value]).toEqual(['/provider/clinical/new', 'A second one'])
  })

  it('asks where Escape comes in the same moment as what was put in', () => {
    open()
    fireEvent.input(note(), { target: { value: 'Dictated' } }); escape()
    expect(question()).toBeTruthy()
  })

  it('counts an item chosen from a list, which stands in no box', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Choose an item' })); await settled()
    escape()
    expect(question()).toBeTruthy()
  })

  it.each(['Slow save', 'Slow main button'])('says what is so while it is being saved, and after: %s', async button => {
    open(); await write(); screen.getByRole('button', { name: button }).focus(); await settled()
    escape()
    const words = () => screen.getAllByRole('dialog').at(-1)!.textContent
    expect(words()).toContain('Close before it’s finished?This is being saved or sent now. It may still go through if you close. If it doesn’t, what you typed is lost. Check before you do it again.')
    // It wasn't saved after all.
    fireEvent.click(screen.getByRole('button', { name: 'It failed' })); await settled()
    expect(words()).toContain('Close without saving?What you typed here will be lost.')
  })

  it.each([
    ['Escape', '/provider/clinical/new', () => { escape() }],
    ['Escape in a form that came after another in the drawer', '/provider/patients', () => { escape() }],
    ['the browser’s Back', '/provider/clinical/new', () => { window.history.back() }],
  ])('asks on %s while something is being sent, also where nothing was typed', async (_way, first, leave) => {
    open(first); if (first === '/provider/patients') act(() => { void go('/provider/clinical/new') })
    await settled(); screen.getByRole('button', { name: 'Slow save' }).focus(); await settled()
    act(leave)
    const asked = await screen.findByRole('dialog', { name: 'Close before it’s finished?' })
    expect(asked.textContent).toContain('This is being saved or sent now. It may still go through if you close. Check before you do it again.')
    await settled()
    // The answer has come: nothing is left to ask.
    fireEvent.click(screen.getByRole('button', { name: 'It failed' })); await settled()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    escape()
    await gone()
  })

  it.each([['was saved', 'Save'], ['was sent and stays as it is', 'Send, and it stays']])('goes by itself where the form %s meanwhile, and doesn’t come back with the next word', async (_how, press) => {
    open(); await write(); escape()
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: press })); await settled()
    if (press !== 'Save') { expect(question()).toBeTruthy(); act(arrived) }
    expect(question()).toBeNull()
    if (press === 'Save') return
    await write('For somebody else')
    expect(question()).toBeNull()
    escape()
    expect(question()).toBeTruthy()
  })

  it('still counts what was typed while the form was being sent', async () => {
    open(); await write('For the first')
    fireEvent.click(screen.getByRole('button', { name: 'Send, and it stays' })); await write('For the next')
    act(arrived)
    escape()
    expect(question()).toBeTruthy()
  })

  it('counts a date typed in part, where the browser says so', async () => {
    open()
    const date = screen.getByLabelText('Seen on')
    Object.defineProperty(date, 'validity', { value: { badInput: true } })
    fireEvent.input(date); await settled()
    escape()
    expect(question()).toBeTruthy()
  })

  it('counts a word that a button added', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Fever' })); await settled()
    escape()
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }))
    await write(''); escape()
    await gone()
  })

  it('counts a tick', async () => {
    open()
    fireEvent.click(screen.getByLabelText('Reviewed')); await settled()
    escape()
    expect(question()).toBeTruthy()
  })
})

describe('a drawer with nothing to lose closes at once', () => {
  it('when nothing was typed', async () => {
    open(); await settled()
    escape()
    await gone()
  })

  it('when only the page filled something in, before the person did anything', async () => {
    open()
    fireEvent.focus(screen.getByRole('button', { name: 'Loaded' })); await settled()
    expect(screen.getByLabelText<HTMLInputElement>('Weight').value).toBe('Filled in by the page')
    escape()
    await gone()
  })

  it('when what was typed was taken out again', async () => {
    open(); await write(); await write('')
    escape()
    await gone()
  })

  it('when the form was saved in the drawer', async () => {
    open(); await write()
    fireEvent.click(screen.getByRole('button', { name: 'Save' })); await settled()
    escape()
    await gone()
  })

  it('when it was sent, and stays as it was filled in', async () => {
    open(); await write()
    fireEvent.click(screen.getByRole('button', { name: 'Send, and it stays' })); act(arrived); await settled()
    escape()
    await gone()
  })

  it('when only a search box holds something', async () => {
    open()
    fireEvent.input(screen.getByLabelText('Find in the list'), { target: { value: 'malaria' } }); await settled()
    escape()
    await gone()
  })

  it('when it only finds a patient', async () => {
    open('/provider/patients'); await write('0803')
    escape()
    await gone()
  })
})
