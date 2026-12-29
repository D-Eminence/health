import type { ReactNode } from 'react'
import { Alert } from '../../../kasuwa/ui'

/**
 * Said over a save that failed. A refusal saved nothing, so `title` says so. After a lost answer (`lost`, isLostAnswer)
 * nobody knows, so it never does: it says that we don't know yet (`unknown`), and how to go on safely (`again`).
 */
export function NotSaved({ lost, title = 'Not saved', unknown = 'We don’t know yet if this was saved', again, size, children }: {
  readonly lost: boolean; readonly title?: string; readonly unknown?: string; readonly again?: string
  readonly size?: 'sm'; readonly children: ReactNode
}) {
  return lost ? <Alert intent="warning" size={size} title={unknown}>{children}{again ? ` ${again}` : ''}</Alert>
    : <Alert intent="error" size={size} title={title}>{children}</Alert>
}
