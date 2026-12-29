import { createContext, useContext } from 'react'
import type { StaffContextValue } from './App'

/**
 * The staff workspace's session and patient, as StaffProvider (App.tsx) gives them to the pages inside it.
 *
 * Apart from App.tsx, whose built file names the pages' files and so changes with every one of them: were this in it, each
 * page that uses it would change too, and a phone would load them all again for one word (vite.config.ts).
 */
export const StaffContext = createContext<StaffContextValue | null>(null)

export function useStaff() {
  const context = useContext(StaffContext)
  if (!context) throw new Error('Staff workspace context is unavailable')
  return context
}
