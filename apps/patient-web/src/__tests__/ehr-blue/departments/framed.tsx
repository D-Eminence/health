import { useRef, type ReactNode } from 'react'
import { onTestFinished, vi } from 'vitest'
import { useFocusOnPageChange } from '../../../pageFocus'

/** As the workspace's frame does: a page that comes takes the focus to its heading, where the one before took it away. */
export function Frame({ children }: { readonly children: ReactNode }) {
  const main = useRef<HTMLElement>(null)
  useFocusOnPageChange(main)
  return <main ref={main} tabIndex={-1}>{children}</main>
}

/** A browser puts no focus on what is hidden; jsdom does. */
export function asBrowsersFocus() {
  const put = HTMLElement.prototype.focus
  const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
    if (!this.closest('[hidden]')) put.call(this, options)
  })
  onTestFinished(() => { spy.mockRestore() })
}
