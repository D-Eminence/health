import { expect, it, vi } from 'vitest'
import { startPrint } from '../../print/printPaper'

/*
 * The tests' shared setup (vitest.setup.ts) ends a print that a test began. Left going, its check three seconds later ran
 * after the file's last test, with no page left, and failed the run though every test had passed. These two run in this order.
 */
it('a test begins a print, and no dialog ever closes', () => {
  document.title = 'Patient One · Health ID EHR'
  vi.spyOn(window, 'print').mockImplementation(() => undefined)
  startPrint({ size: 'A4', kind: 'Receipt' }).run(null, () => undefined)
  expect(document.title).toContain('Receipt')
})

it('nothing of that print is left for the next test, or for after the last', () => {
  expect(document.title).toBe('Patient One · Health ID EHR')
})
