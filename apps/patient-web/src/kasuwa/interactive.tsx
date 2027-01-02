/**
 * paytrail's interactive pieces (components/ui-client.js): Modal (a bottom sheet on phones), Switch, Segmented and the
 * theme toggle. The theme follows the device (prefers-color-scheme); a change made with the toggle holds for the visit
 * only, since this repository persists nothing in browser storage.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref } from 'react'
import { Moon, Sun, X } from 'lucide-react'
import { ScreenLayer, useScreenReady } from './screenLayer'
import { cx } from './ui'

/*
 * Open dialogs and drawers, newest last: Escape closes only the top one (a confirm opened over a drawer closes alone).
 */
const openLayers: symbol[] = []
function useLayer(open: boolean) {
  const id = useRef(Symbol('layer'))
  useLayoutEffect(() => {
    if (!open) return
    const me = id.current
    openLayers.push(me)
    return () => { const i = openLayers.lastIndexOf(me); if (i >= 0) openLayers.splice(i, 1) }
  }, [open])
  return () => openLayers[openLayers.length - 1] === id.current
}

/** Whether a dialog or drawer of this kit is open: a page-wide key shortcut stands down under one. */
export function layerOpen(): boolean {
  return openLayers.length > 0
}

const CONTROLS = 'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable="true"]'

/**
 * The places Tab stops at inside `box`, in page order: enabled controls, links and anything given a tab index, that are
 * shown. Of a group of radios only the one Tab stops at counts (the chosen one, or the first while none is), and inside
 * a closed <details> only its summary.
 */
function tabStops(box: HTMLElement): HTMLElement[] {
  const all = [...box.querySelectorAll<HTMLElement>(CONTROLS)]
  const radioStop = new Map<string, HTMLInputElement>()
  for (const element of all) {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || !element.name) continue
    const chosen = radioStop.get(element.name)
    if (!chosen || (!chosen.checked && element.checked)) radioStop.set(element.name, element)
  }
  return all.filter(element => {
    if (element.tabIndex < 0 || element.matches(':disabled') || element.closest('[inert], [hidden]')) return false
    if (element instanceof HTMLInputElement && element.type === 'hidden') return false
    if (element instanceof HTMLInputElement && element.type === 'radio' && element.name && radioStop.get(element.name) !== element) return false
    const details = element.closest('details')
    if (details && !details.open && !(element.tagName === 'SUMMARY' && element.parentElement === details)) return false
    // A browser that can tell (Chromium, Safari, Firefox) leaves out what is not shown; jsdom shows everything.
    const visible = (element as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility
    return typeof visible === 'function' ? visible.call(element) : true
  })
}

/**
 * A modal layer keeps keyboard focus inside it (WCAG 2.4.3; the page behind is under the backdrop): Tab from its last
 * stop goes to its first, Shift+Tab from its first (or from its title, where focus lands as a drawer opens) goes to its
 * last, and focus found outside it comes back in. Tab between its own stops is the browser's. For a keydown on the
 * document while the layer is on top; a layer made inert or hidden under a lock screen stands down.
 */
export function keepTabInside(event: KeyboardEvent, box: HTMLElement | null) {
  // With Option too: that is how Safari's Tab stops at buttons and links, unless its settings say so for every Tab.
  if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || !box) return
  // A layer under something that took the page over (the provider workspace's session check makes it hidden and inert)
  // is not the one in use: the browser's Tab goes on to what is.
  if (box.closest('[inert], [hidden]')) return
  const stops = tabStops(box)
  const active = document.activeElement
  if (stops.length === 0) { event.preventDefault(); return }
  const first = stops[0]!
  const last = stops[stops.length - 1]!
  if (!(active instanceof HTMLElement) || !box.contains(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); return }
  const onward = event.shiftKey
    ? stops.some(stop => stop !== active && (stop.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    : stops.some(stop => stop !== active && (active.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
  if (onward) return
  event.preventDefault()
  ;(event.shiftKey ? last : first).focus()
}

/**
 * A dialog's or drawer's buttons, given as [secondary…, primary]: a right-aligned row with the primary rightmost from
 * 640px; on phones full-width and stacked, the primary last (bottom, in thumb reach). One surface, a hairline above.
 */
const FOOTER = 'flex shrink-0 flex-col gap-2 border-t border-line bg-surface px-4 py-3.5 sm:px-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end [&>*]:w-full sm:[&>*]:w-auto'

export function Modal({ open: asked, onClose, title, description, describedBy, children, footer, size = 'md' }: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg'
  /** The ids of what a screen reader says after the title as it opens: what is about to happen, before the first button. */
  describedBy?: string
}) {
  const open = useScreenReady() && asked
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  const closeRef = useRef(onClose)
  const onTop = useLayer(open)
  const topRef = useRef(onTop)
  // Before the browser shows it: a key pressed at once does what is on the screen.
  useLayoutEffect(() => { closeRef.current = onClose; topRef.current = onTop })
  // Focus moves as the dialog is shown (a layout effect), so a key pressed at once lands inside it.
  useLayoutEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      // Under the lock screen, or with the part of the page it belongs to hidden, its keys stand down: Escape loses nothing.
      if (!topRef.current() || ref.current?.closest('[inert], [hidden]')) return
      if (e.key === 'Escape') closeRef.current()
      else keepTabInside(e, ref.current)
    }
    document.addEventListener('keydown', onKey)
    const previous = document.activeElement as HTMLElement | null
    const box = ref.current
    ;(box?.querySelector<HTMLElement>('[autofocus],input:not([type=hidden]):not(:disabled),select:not(:disabled),textarea:not(:disabled)') ?? box?.querySelector<HTMLElement>('button'))?.focus()
    return () => { document.removeEventListener('keydown', onKey); previous?.focus?.() }
  }, [open])
  if (!open) return null
  const widths = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl' }
  return <ScreenLayer className="fixed inset-0 z-[var(--z-dialog)] flex items-end justify-center p-0 sm:items-center sm:p-4">
    <div className="absolute inset-0 animate-fade-in bg-[#101828]/45 backdrop-blur-[2px]" onClick={onClose} />
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={describedBy ?? (description ? `${id}-about` : undefined)}
      className={cx('hid-dialog relative flex max-h-[92dvh] w-full min-w-0 animate-rise flex-col break-words overflow-hidden rounded-t-2xl bg-surface shadow-[var(--shadow-dialog)] ring-1 ring-line sm:rounded-2xl', widths[size])}>
      <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
        <div className="min-w-0"><h2 id={`${id}-title`} className="m-0 text-title-2 break-words text-ink">{title}</h2>{description && <p id={`${id}-about`} className="m-0 mt-1 text-[13px] text-ink-3">{description}</p>}</div>
        <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-3 hover:bg-hover hover:text-ink sm:size-9"><X className="size-4" /></button>
      </div>
      <div className="@container min-w-0 overflow-y-auto px-4 py-5 sm:px-5">{children}</div>
      {footer && <div className={FOOTER}>{footer}</div>}
    </div>
  </ScreenLayer>
}

/**
 * A drawer: the detail of one thing and what to do with it, without leaving the list (paytrail's Modal, side-docked).
 * From the right on a computer, a sheet from the bottom within thumb reach on a phone. Focus moves in as it opens, stays
 * inside while it is open (Tab and Shift+Tab go round its own controls), and goes back to what opened it as it closes;
 * Escape and the backdrop close it. Each drawer names itself by its own title (its own id), so a drawer opened over
 * another is not named by the one under it.
 */
export function Drawer({ open: asked, onClose, title, description, icon, children, footer, size = 'md', titleRef }: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; icon?: ReactNode; children?: ReactNode; footer?: ReactNode
  /** 'lg' for a whole form or record (frame/routeDrawer.tsx): wider, and almost the full height on a phone. */
  size?: 'md' | 'lg'
  /** This drawer's own title (its h2), for a page that moves focus to it. */
  titleRef?: Ref<HTMLHeadingElement>
}) {
  const open = useScreenReady() && asked
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const closeRef = useRef(onClose)
  const onTop = useLayer(open)
  const topRef = useRef(onTop)
  // Before the browser shows it: a key pressed at once does what is on the screen.
  useLayoutEffect(() => { closeRef.current = onClose; topRef.current = onTop })
  useLayoutEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (!topRef.current() || ref.current?.closest('[inert], [hidden]')) return
      if (e.key === 'Escape') closeRef.current()
      else keepTabInside(e, ref.current)
    }
    document.addEventListener('keydown', onKey)
    const previous = document.activeElement as HTMLElement | null
    const box = ref.current
    ;(box?.querySelector<HTMLElement>('[autofocus],[data-autofocus]') ?? box?.querySelector<HTMLElement>('h2'))?.focus()
    const scroll = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = scroll; if (previous?.isConnected) previous.focus() }
  }, [open])
  if (!open) return null
  return <ScreenLayer className="fixed inset-0 z-[var(--z-drawer)] flex items-end justify-center sm:items-stretch sm:justify-end">
    <div className="absolute inset-0 animate-fade-in bg-[#101828]/45 backdrop-blur-[2px]" onClick={onClose} />
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className={cx('hid-drawer relative flex w-full flex-col break-words overflow-hidden rounded-t-2xl bg-surface shadow-[var(--shadow-dialog)] ring-1 ring-line sm:max-h-none sm:rounded-none sm:rounded-l-2xl',
        size === 'lg' ? 'max-h-[96vh] sm:w-[min(760px,100vw_-_2rem)]' : 'max-h-[90vh] sm:w-[min(440px,100vw_-_2rem)]')}>
      <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line-strong sm:hidden" aria-hidden="true" />
      {/* With large text Close goes above the title, and the picture goes: the title keeps room for its words. */}
      <div className="@container shrink-0 border-b border-line"><div className="flex flex-wrap-reverse items-end gap-3 px-5 py-4 @max-[19rem]:px-3">
        {icon ? <div className="contents @max-[19rem]:hidden">{icon}</div> : null}
        <div className="min-w-0 flex-[1_1_8rem]"><h2 ref={titleRef} id={titleId} tabIndex={-1} className="m-0 text-title-2 [overflow-wrap:anywhere] text-ink outline-none">{title}</h2>
          {description && <p className="m-0 mt-1 text-[13px] text-ink-3">{description}</p>}</div>
        <button type="button" onClick={onClose} aria-label="Close" className="ml-auto inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-3 hover:bg-hover hover:text-ink sm:size-9"><X className="size-4" /></button>
      </div></div>
      <div className="@container min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5">{children}</div>
      {footer && <div className={cx(FOOTER, 'pb-[max(14px,env(safe-area-inset-bottom))]')}>{footer}</div>}
    </div>
  </ScreenLayer>
}

export function Switch({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
    className="flex w-full cursor-pointer items-start justify-between gap-4 border-0 bg-transparent p-0 text-left disabled:cursor-not-allowed disabled:opacity-50">
    <span className="min-w-0"><span className="block text-sm font-medium text-ink">{label}</span>{description && <span className="mt-0.5 block text-[13px] text-ink-3">{description}</span>}</span>
    <span className={cx('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors', checked ? 'bg-brand-fill' : 'bg-line-strong')}>
      <span className={cx('inline-block size-5 rounded-full bg-white shadow-[var(--shadow-xs)] transition-transform', checked ? 'translate-x-[22px]' : 'translate-x-0.5')} />
    </span>
  </button>
}

/** The keys that move a one-of choice, and where each goes from `at` of `count`. */
const SEGMENT_KEYS: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowRight: (at, count) => (at + 1) % count, ArrowDown: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count, ArrowUp: (at, count) => (at - 1 + count) % count,
  Home: () => 0, End: (_, count) => count - 1,
}

/**
 * A choice of one, as a row of segments (role radiogroup). It is one Tab stop, the chosen option; the arrow keys, Home
 * and End move the choice and focus with it, as the ARIA radio group pattern says.
 */
export function Segmented<T extends string>({ value, onChange, options, size = 'md', className, ariaLabel, id, errorId }: {
  value: T; onChange: (v: T) => void; options: ReadonlyArray<{ value: T; label: ReactNode }>; size?: 'sm' | 'md'; className?: string; ariaLabel: string
  /** Of the group itself, which can then take the focus: where a form goes to a question without an answer. `errorId`: the words of what is wrong. */
  id?: string; errorId?: string
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const chosen = options.findIndex(o => o.value === value)
  const stop = chosen >= 0 ? chosen : 0
  const move = (at: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const to = SEGMENT_KEYS[event.key]
    if (!to || options.length === 0) return
    event.preventDefault()
    const next = to(at, options.length)
    onChange(options[next]!.value)
    buttons.current[next]?.focus()
  }
  return <div id={id} tabIndex={id ? -1 : undefined} role="radiogroup" aria-label={ariaLabel} aria-invalid={errorId ? true : undefined} aria-describedby={errorId}
    className={cx('inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-tray p-1', id && 'outline-none focus-visible:shadow-[var(--shadow-focus)]', className)}>
    {options.map((o, index) => <button key={o.value} ref={element => { buttons.current[index] = element }} type="button" role="radio"
      aria-checked={value === o.value} tabIndex={index === stop ? 0 : -1} onClick={() => onChange(o.value)} onKeyDown={event => move(index, event)}
      className={cx('inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border-0 px-3 font-medium whitespace-nowrap', size === 'sm' ? 'h-9 sm:h-7 text-[12px]' : 'h-10 sm:h-8 text-[13px]',
        value === o.value ? 'bg-surface text-ink shadow-[var(--shadow-xs)] ring-1 ring-line' : 'bg-transparent text-ink-3 hover:text-ink')}>{o.label}</button>)}
  </div>
}

type Theme = 'light' | 'dark'

function readTheme(): Theme {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Applies the saved (or system) theme once, as the app starts. */
export function applySavedTheme() {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = readTheme()
}

/**
 * Light or dark as a two-way switch (sun | moon), the way people know it from their phones: both choices visible, the
 * current one raised. `vertical` for the collapsed sidebar rail. In memory only, like ThemeToggle.
 */
export function ThemeSwitch({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  const [theme, setTheme] = useState<Theme>(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  const pick = (next: Theme) => { document.documentElement.dataset.theme = next; setTheme(next) }
  const option = (value: Theme, I: typeof Sun, label: string) => <button type="button" aria-pressed={theme === value} aria-label={label} title={label} onClick={() => pick(value)}
    className={cx('inline-flex flex-1 cursor-pointer items-center justify-center rounded-full border-0 transition-colors', vertical ? 'size-9' : 'h-9',
      theme === value ? 'bg-surface text-ink shadow-[var(--shadow-xs)] ring-1 ring-line' : 'bg-transparent text-ink-3 hover:text-ink')}><I className="size-[18px]" aria-hidden /></button>
  return <div role="group" aria-label="Appearance" className={cx('flex gap-1 rounded-full bg-tray p-1', vertical ? 'flex-col items-center' : 'w-full', className)}>
    {option('light', Sun, 'Light mode')}{option('dark', Moon, 'Dark mode')}
  </div>
}

export function ThemeToggle({ row = false, className }: { row?: boolean; className?: string }) {
  const [theme, setTheme] = useState<Theme>(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  const next: Theme = theme === 'dark' ? 'light' : 'dark'
  const toggle = () => {
    document.documentElement.dataset.theme = next
    setTheme(next)
  }
  const I = theme === 'dark' ? Sun : Moon
  if (row) return <button type="button" onClick={toggle} className={cx('flex h-11 w-full cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-2 text-left text-[14px] font-medium text-ink hover:bg-hover', className)}>
    <span className="inline-flex size-8 items-center justify-center rounded-lg bg-hover"><I className="size-[18px] text-ink-2" /></span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}
  </button>
  return <button type="button" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
    className={cx('inline-flex size-10 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-2 ring-1 ring-line-strong ring-inset hover:bg-hover hover:text-ink', className)}>
    <I className="size-[18px]" />
  </button>
}
