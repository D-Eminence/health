/**
 * Where a dialog, a drawer and every other layer over the whole screen stand in the document.
 *
 * Our pages stand in a style container (@container). Until 2024 (Chrome 128, Safari 18.1) such a container held what is
 * fixed in it, so a layer drawn inside one covered the page, not the screen. A page's layers are therefore drawn in a
 * place of their own at the end of the page's shell (`ScreenLayers`): outside every style container, and still inside
 * the shell. So a layer hides, and can't be used, with the workspace it belongs to when the session is checked or
 * someone is asked about signing out, and it keeps the shell's colours and sizes. A page without a shell draws its layer
 * where it stands, as before.
 *
 * React sees no difference: context, and the events of a tap or a key, go through the layer's own place in the page.
 */
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** The place for layers: undefined without a shell, null until the shell has drawn it. */
const PlaceContext = createContext<HTMLElement | null | undefined>(undefined)

/** A shell, with the place for its layers at its end. Nothing between the two may be a style container. */
export function ScreenLayers({ children }: { readonly children: ReactNode }) {
  const [place, setPlace] = useState<HTMLElement | null>(null)
  return <PlaceContext.Provider value={place}>{children}<div ref={setPlace} data-hid-screen-layers="" /></PlaceContext.Provider>
}

/** Whether a layer can be drawn now: not in the moment before its shell has drawn the place for it. */
export function useScreenReady(): boolean {
  return useContext(PlaceContext) !== null
}

/**
 * The outermost box of one open layer. What opens from inside it (a question over a drawer) is drawn in this box, over
 * it, and outside the style containers the drawer itself has.
 *
 * Not for a dialog opened from inside an EHR drawer or dialog (packages/ui EhrDrawer, EhrDialog): that one stands over
 * the whole workspace, this place for layers included, and the workspace can't be used under it. Ask there with EhrDialog.
 *
 * A part of the page that hides (a list under the record opened from it) hides its open layer too, as when the layer
 * stood in that part. `mark` stays there to tell.
 */
export function ScreenLayer({ className, children }: { readonly className: string; readonly children: ReactNode }) {
  const place = useContext(PlaceContext)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const mark = useRef<HTMLSpanElement>(null)
  const drawn = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Hidden as it is drawn, not a drawing later: a dialog asks for the focus right after this.
    const box = drawn.current
    setBox(box)
    if (!place || !box) return
    const follow = () => {
      let hidden = false
      let inert = false
      // Only the page's own parts: what hides the place itself hides the layer without this.
      for (let part = mark.current?.parentElement; part && !part.contains(place); part = part.parentElement) {
        hidden ||= part.hasAttribute('hidden')
        inert ||= part.hasAttribute('inert')
      }
      if (box.hasAttribute('hidden') !== hidden) box.toggleAttribute('hidden', hidden)
      if (box.hasAttribute('inert') !== inert) box.toggleAttribute('inert', inert)
    }
    follow()
    const watch = new MutationObserver(follow)
    watch.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] })
    return () => watch.disconnect()
  }, [place])
  const layer = <div ref={drawn} className={className}><PlaceContext.Provider value={box}>{children}</PlaceContext.Provider></div>
  if (place === undefined) return layer
  return <><span ref={mark} hidden />{place && createPortal(layer, place)}</>
}
