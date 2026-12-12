import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { onPartnerSignal, partnerApi, signalOf } from './api'
import type { PartnerMe } from './types'
import { NOT_ACTIVE } from './words'

/**
 * The partner's session on earn. (contract sections 3, 4.5 and 13; it replaces the hub's lib/auth.tsx). Sign-in is
 * never held back by the Partner Hub's switch: a partner signs in as always, and the hub's first route, `GET /me`, says
 * whether it is open. Its answer sets what the person sees:
 * - 200: the hub; with `agreement.required`, the agreement first (the routes refuse everything else with 428 until
 *   it is accepted, section 13);
 * - 503 (the gateway's `UPSTREAM_UNAVAILABLE`, whatever identity-api's code) or 423: the hub's not-available state,
 *   still signed in, with Try again and Sign out;
 * - 401 `PARTNER_NOT_ACTIVE`: the sign-in page, saying the access is not active;
 * - 403: this account cannot use the hub.
 * Any later request that meets one of these (a 503, a 428 `PARTNER_AGREEMENT_REQUIRED`, a 401) moves the whole hub
 * the same way (api.ts `onPartnerSignal`).
 */

export type PartnerState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'signed-out'; readonly notice: string | null }
  | { readonly kind: 'closed' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'open'; readonly me: PartnerMe }

interface PartnerSessionValue {
  readonly state: PartnerState
  /** Reads `GET /me` again: after accepting the agreement, saving the profile, or Try again. */
  readonly reload: () => Promise<void>
  /** After a sign-in: the session is set, so the hub is read. */
  readonly signedIn: () => Promise<void>
  readonly signOut: () => Promise<void>
  readonly signingOut: boolean
}

const PartnerSessionContext = createContext<PartnerSessionValue | null>(null)

export function usePartnerSession(): PartnerSessionValue {
  const value = useContext(PartnerSessionContext)
  if (!value) throw new Error('The Partner Hub session is not set up.')
  return value
}

/** The signed-in partner, on a page only the open hub shows. */
export function usePartner(): { me: PartnerMe; can: (code: string) => boolean; isMaster: boolean; reload: () => Promise<void> } {
  const { state, reload } = usePartnerSession()
  if (state.kind !== 'open') throw new Error('The Partner Hub is not open.')
  const me = state.me
  return { me, can: code => me.permissions.includes(code), isMaster: me.member.memberType === 'master', reload }
}

/** What `GET /me` means for the hub. */
async function readHub(): Promise<PartnerState> {
  try {
    return { kind: 'open', me: await partnerApi.me() }
  } catch (error) {
    const signal = signalOf(error)
    if (signal === 'closed') return { kind: 'closed' }
    if (signal === 'not-active') return { kind: 'signed-out', notice: NOT_ACTIVE }
    if (signal === 'signed-out') return { kind: 'signed-out', notice: null }
    if (isHidApiError(error) && error.status === 403) return { kind: 'refused' }
    return { kind: 'failed' }
  }
}

/** Whether the cookies carry a session: the session read, then one refresh. */
async function readSession(): Promise<PartnerState | null> {
  try {
    await partnerApi.session()
    return null
  } catch (error) {
    if (!isHidApiError(error) || error.status !== 401) {
      return signalOf(error) === 'closed' ? { kind: 'closed' } : { kind: 'failed' }
    }
    if (error.code === 'PARTNER_NOT_ACTIVE') return { kind: 'signed-out', notice: NOT_ACTIVE }
  }
  try {
    await partnerApi.refresh()
    return null
  } catch (error) {
    if (isHidApiError(error) && error.code === 'PARTNER_NOT_ACTIVE') return { kind: 'signed-out', notice: NOT_ACTIVE }
    if (isHidApiError(error) && (error.status === 503 || error.status === 423)) return { kind: 'closed' }
    return { kind: 'signed-out', notice: null }
  }
}

export function PartnerSessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PartnerState>({ kind: 'checking' })
  const [signingOut, setSigningOut] = useState(false)
  const stateRef = useRef(state)
  useEffect(() => { stateRef.current = state })

  const reload = useCallback(async () => { setState(await readHub()) }, [])
  const signedIn = useCallback(async () => { setState(await readHub()) }, [])

  useEffect(() => {
    let active = true
    void (async () => {
      const session = await readSession()
      const next = session ?? await readHub()
      if (active) setState(next)
    })()
    return () => { active = false }
  }, [])

  // A refusal anywhere in the open hub moves the whole hub; signed out, the sign-in page is its own.
  useEffect(() => onPartnerSignal(signal => {
    const now = stateRef.current
    if (now.kind !== 'open' && now.kind !== 'closed') return
    if (signal === 'closed') setState({ kind: 'closed' })
    else if (signal === 'not-active') setState({ kind: 'signed-out', notice: NOT_ACTIVE })
    else if (signal === 'signed-out') setState(current => current.kind === 'signed-out' ? current : { kind: 'signed-out', notice: null })
    else if (signal === 'agreement') void reload()
  }), [reload])

  const signOut = useCallback(async () => {
    setSigningOut(true)
    try { await partnerApi.logout() } catch { /* the cookies go with the answer; signed out here either way */ }
    finally {
      setSigningOut(false)
      setState({ kind: 'signed-out', notice: null })
    }
  }, [])

  return <PartnerSessionContext.Provider value={{ state, reload, signedIn, signOut, signingOut }}>
    {children}
  </PartnerSessionContext.Provider>
}
