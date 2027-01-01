import { useLayoutEffect, useRef } from 'react'
import { Alert } from '../../../kasuwa/ui'

/**
 * What a press was refused with, or that its answer never came. The button pressed can be pinned at the foot of a phone's
 * screen, far from these words: they are brought into view, clear of what is pinned. `focused` where the button lost the focus
 * while it was busy; 'later' in a sheet that opens with them: the sheet takes the focus first, to give it back as it closes, and then whoever opened it moves it here.
 */
export function Refused({ text, focused = false, id }: { readonly text: string; readonly focused?: boolean | 'later'; readonly id?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (focused === true) box.current?.focus({ preventScroll: true })
    box.current?.scrollIntoView?.({ block: 'nearest' })
  }, [text, focused])
  return <div ref={box} id={id} tabIndex={focused ? -1 : undefined} className="scroll-mb-48 scroll-mt-24 outline-none"><Alert intent="error" size={focused ? 'sm' : 'md'}>{text}</Alert></div>
}
