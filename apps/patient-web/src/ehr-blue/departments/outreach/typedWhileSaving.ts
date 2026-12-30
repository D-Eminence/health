import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { focusLost } from '../../../pageFocus'

/** Beside a box typed in while it was read only for a save. */
export const TYPE_AGAIN = 'What you typed here while it was saving wasn’t taken. Type it again.'

type Box = HTMLInputElement | HTMLTextAreaElement
const FIELDS = 'input, textarea, select'
const EDITS = new Set(['Backspace', 'Delete', 'Unidentified', 'Process'])
/** The buttons that save or go on, and the way back: a tap there is the same press again, not going on with the page. */
const PRESSED_AGAIN = '[data-form-actions], .hid-ehr-page-heading'
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'Fn'])
/** Not going on: a modifier by itself, or the page made larger. The keys that scroll are: in a list that takes the focus the next one would choose. */
const lookingOn = (event: KeyboardEvent) => MODIFIERS.has(event.key) || ((event.ctrlKey || event.metaKey) && /^[-+=0]$/.test(event.key))

/** What the volunteer does while one save is under way. Two can be: the health checks and the test results are also saved apart. */
export interface Meanwhile {
  /** What had the focus as it was pressed. */
  readonly from: Element | null
  /** The part of the page it is about: what is done in there isn't going on with the page. */
  readonly within?: Element | null
  /** Tapped or typed anywhere since, but for the same press again. */
  wentOn: boolean
  /** Typed in a box that was read only for a save: none of it was taken. */
  keysLost: boolean
}

const underWay = new Set<Meanwhile>()

function noteHands(event: Event): void {
  const target = event.target instanceof Element ? event.target : null
  const again = Boolean(target?.closest(PRESSED_AGAIN))
  for (const save of underWay) {
    if (target && save.within?.contains(target)) continue
    if (event instanceof KeyboardEvent ? lookingOn(event) || ((event.key === 'Enter' || event.key === ' ') && (again || target === save.from)) : again) continue
    save.wentOn = true
  }
}
// "pointerup" too: a control that is disabled gets no "click". Scrolling a phone's page gives neither.
const HANDS = ['pointerup', 'click', 'keydown'] as const

/** As a save is pressed, or another answer is asked for (`within`), before anything is sent. Ended with `saveEnds`, whatever it came to. */
export function saveBegins(within?: Element | null): Meanwhile {
  const save: Meanwhile = { from: document.activeElement, within, wentOn: false, keysLost: false }
  if (!underWay.size) for (const kind of HANDS) document.addEventListener(kind, noteHands, true)
  underWay.add(save)
  return save
}

export function saveEnds(save: Meanwhile): void {
  underWay.delete(save)
  if (!underWay.size) for (const kind of HANDS) document.removeEventListener(kind, noteHands, true)
}

/** Whether the volunteer is in another box or list than where the save was pressed. */
export function inAnotherField({ from, within }: Meanwhile): boolean {
  const at = document.activeElement
  return at !== from && at instanceof HTMLElement && at.matches(FIELDS) && !within?.contains(at)
}

/**
 * Whether the volunteer went on with the page since the save was pressed. Nothing takes the focus then, not a field to put
 * right nor the reason of a refusal: the next key would go into it, and in a list a letter chooses ("m" the unit mmol/L).
 */
export const goneOn = (save: Meanwhile): boolean => save.wentOn || inAnotherField(save)

/** Whether the focus is still where the save was pressed, or nowhere: what has to be put right can take it. */
export const focusFree = (save: Meanwhile): boolean => !goneOn(save) && (focusLost() || document.activeElement === save.from)

/** A name goes on being typed, and a space would scroll the page, away from the note beside its box: not until the page is used again. */
function holdSpaces(): void {
  const hold = (event: KeyboardEvent) => { if (event.key === ' ' && event.target === document.body) event.preventDefault() }
  const stop = () => {
    document.removeEventListener('keydown', hold)
    document.removeEventListener('focusin', stop)
    document.removeEventListener('pointerdown', stop)
  }
  document.addEventListener('keydown', hold)
  document.addEventListener('focusin', stop)
  document.addEventListener('pointerdown', stop)
}

/**
 * Keys pressed in a box while it is read only for a save go nowhere. Opened again in the middle of a number, the box would
 * take only the rest of it (18.5 as 8.5), so once the save ends that box gives up the focus, and `onLost` says to type it
 * again. Any other box keeps the focus: it takes all that is typed in it. Returns the form's `onKeyDownCapture`.
 */
export function useTypedWhileSaving(readOnly: boolean, onLost: (names: readonly string[]) => void) {
  const boxes = useRef(new Set<Box>())
  useLayoutEffect(() => {
    if (readOnly || !boxes.current.size) return
    const lost = [...boxes.current]
    boxes.current.clear()
    const here = lost.find(box => box === document.activeElement)
    if (here) {
      here.blur()
      holdSpaces()
    }
    // Not one that is locked for good now, as the campaign has ended: there is nothing to type again.
    onLost(lost.filter(box => !box.isConnected || !box.readOnly).map(box => box.name).filter(Boolean))
  })
  return (event: ReactKeyboardEvent<HTMLElement>) => {
    const box = event.target
    if (!readOnly || !(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) || !box.readOnly) return
    // Copying what is in it is no loss.
    if ((event.ctrlKey || event.metaKey) && !/^([vx]|Backspace|Delete)$/i.test(event.key)) return
    if (event.key.length !== 1 && !EDITS.has(event.key)) return
    boxes.current.add(box)
    for (const save of underWay) save.keysLost = save.wentOn = true
  }
}
