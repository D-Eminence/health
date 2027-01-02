import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useRadioKeys } from '../../kasuwa/useRadioKeys'

/** A one-of choice that draws its own buttons (the ways to pay, the tills), with the keys every such choice has. */
function Tills({ chosen, tills = ['Front', 'Back', 'Lab'] }: { chosen: string | null; tills?: string[] }) {
  const [value, setValue] = useState(chosen)
  const radio = useRadioKeys(tills, value, setValue)
  return <div role="radiogroup" aria-label="Till">{tills.map((till, index) =>
    <button key={till} {...radio(index)} type="button" role="radio" aria-checked={till === value} onClick={() => setValue(till)}>{till}</button>)}</div>
}
const till = (name: string) => screen.getByRole('radio', { name })
const stops = () => screen.getAllByRole('radio').filter(one => one.tabIndex === 0).map(one => one.textContent)

describe('the keys of a one-of choice', () => {
  it('start at the first while nothing is chosen, or what was chosen is no longer there', () => {
    const { unmount } = render(<Tills chosen={null} />)
    expect(stops()).toEqual(['Front'])
    unmount()
    render(<Tills chosen="Closed till" />)
    expect(stops()).toEqual(['Front'])
  })

  it('choose as they move, round the ends, and leave the other keys to the browser', () => {
    render(<Tills chosen="Back" />)
    till('Back').focus()
    expect(fireEvent.keyDown(till('Back'), { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(till('Lab'))
    fireEvent.keyDown(till('Lab'), { key: 'ArrowRight' })
    expect(till('Front').getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(till('Front'), { key: 'End' })
    expect(stops()).toEqual(['Lab'])
    expect(fireEvent.keyDown(till('Lab'), { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(till('Lab'), { key: ' ' })).toBe(true)
  })
})
