import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../App', () => ({ App: () => null }))
const shell = vi.hoisted(() => ({ startOutreachShell: vi.fn(async () => true) }))
vi.mock('../outreachShell', () => shell)
const here = vi.hoisted(() => ({ site: null as string | null }))
vi.mock('../productHostname', async original => ({ ...await original<object>(), offlineShellSite: () => here.site, offlineShellAtStart: () => here.site === 'outreach' }))

/**
 * As the app starts (main.tsx), where Outreach opens with no signal: the browser's list of what this page loaded, which
 * tells the worker what to keep (outreachShell.ts), is long enough for a page open all day, before anything else fills it.
 */
describe('the browser\'s list of loaded files, as the app starts', () => {
  const longer = vi.fn()
  afterEach(() => { longer.mockClear(); shell.startOutreachShell.mockClear(); vi.resetModules(); document.body.replaceChildren(); Reflect.deleteProperty(performance, 'setResourceTimingBufferSize') })

  async function started(site: string | null) {
    here.site = site
    document.body.innerHTML = '<div id="root"></div>'
    await import('../main')
  }

  it.each([['Outreach\'s own site', 'outreach', 1], ['the hospital EHR\'s', 'ehr', 1], ['any other', null, 0]])('is made longer on %s', async (_, site, times) => {
    Object.defineProperty(performance, 'setResourceTimingBufferSize', { configurable: true, value: longer })
    await started(site)
    expect(longer.mock.calls).toEqual(Array(times).fill([2000]))
  })

  it('starts all the same where the browser can\'t', async () => {
    Object.defineProperty(performance, 'setResourceTimingBufferSize', { configurable: true, value: undefined })
    await started('outreach')
    await vi.waitFor(() => expect(shell.startOutreachShell).toHaveBeenCalledTimes(1))
  })
})
