import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { NavLink, Navigate, Outlet, Route, Routes, useHref, useLinkClickHandler, useLocation, useNavigate } from 'react-router-dom'
import { BrandLogo } from '../BrandLogo'
import { Badge, Button, ButtonLink, Card, EmptyState, Select } from '@hid/ui'
import { isHidApiError, PLAIN, PlainError, plainErrorText, sessionMark } from '@hid/http'
import { staffApi, type Facility, type PatientLookup, type StaffEnrollmentCodeSent, type StaffLoginResult, type StaffMfaActivation, type StaffMfaEnrollment, type StaffSession } from './api'
import { facilityChoiceNeeded, type FacilityChoiceReason } from './facilitySelection'
import { opensAccountOnly } from './accountOnly'
import { OUTREACH_ACCESS_ENDED, useOutreachAccessEnded } from './outreachAccess'
import {
  announceStaffSessionChange, endsStaffSession, onOtherTabSessionChange, onStaffSessionEnded, onStaffSessionRead, setStaffSessionActor,
  setStaffSessionFacilities, setStaffSessionReady, staffReturnPath, staffSessionEndReason, staffSessionGeneration, staffSignInPath, startStaffSessionGeneration,
  type StaffSessionEndReason,
} from './session'
import { SignIn, STAFF_MFA_NOTICE } from './routes/SignIn'
import { Dashboard } from './routes/Dashboard'
import { Patients } from './routes/Patients'
import { Registration } from './routes/Registration'
import { InPersonCheck } from './routes/InPersonCheck'
import { PROVIDER_NAVIGATION as navigation, visibleNavigation } from './navigation'
import { AccessRequests } from './routes/AccessRequests'
import { FacilityAudit } from './routes/Audit'
import { Clinical } from './routes/Clinical'
import { Laboratory, Pharmacy, Ocr, Outreach, MigrateGap } from './routes/Operations'
import { Billing, BillingBanner } from './routes/Billing'
import { ReviewBanner } from './routes/ReviewBanner'
import { StaffPage } from './routes/Staff'
import { StaffJoin } from './routes/StaffJoin'
import { captureStaffInvitationFragment } from './invitationCapture'
import { roleLabels } from './staffAccess'
import { testFacilitySuffix } from './testFacility'
import { usesNovuBackend } from '../backendContract'
import { offlineShellSite, resolveStaffProductHostname, STAFF_JOIN_PATH, STAFF_PRODUCT_ROUTES } from '../productHostname'
import { revealFocusedLink } from '../navStrip'
import { useDocumentTitle } from '../authSteps'
import { focusPageHeading, useFocusOnPageChange } from '../pageFocus'
import { blueForAll, demoFacilitySiteFrom, resetClassicEhr, showsBlueEhr, useClassicEhrChosen } from '../ehr-blue/blueFacilities'
import {
  checksEntriesLeftFor, checksSendable, healthIdUnavailable, noConnection, noConnectionAtAll, outreachEntriesLeftFor, removeOutreachChecksEntries, sensitiveSendable,
  clearEndedOutreach, removeOutreachQueueEntries, sendWaitingOutreachEntriesFor, sweepOutreachQueue, type PendingHealthChecks, type PendingRegistration,
} from '../ehr-blue/departments/outreach/offlineQueue'
import { clearSentSensitive, removeSensitiveEntriesFor, sensitiveEntriesLeftFor, type PendingSensitiveTests } from '../ehr-blue/departments/outreach/sensitiveQueue'
import { keepNextPersonFor } from '../ehr-blue/departments/outreach/nextPerson'
import { isOutreachGroup } from '../ehr-blue/departments/outreach/outreachRoles'
import { accessEndedFor, clearedFor, dropExpiredClaimCodes, forgetCleared, forgetOutreachTab, giveUpWork, halfTypedRegistrationFor, noteAccessAnswer, rememberTabFacility, tabFacilityToRestore, unsavedHealthChecksFor, unsavedTestResults, type ClearedCounts } from '../ehr-blue/departments/outreach/tabMemory'
import { clearedText } from '../ehr-blue/departments/outreach/clearedText'
import { NoSignalBanner } from '../ehr-blue/departments/outreach/noSignal'
import {
  clearOutreachSnapshot, clearOutreachSnapshotUnlessFor, forgetOfflineSignOut, OFFLINE_SIGN_OUT_KEY, offlineSignOutPending, offlineStartFacilityIds,
  OUTREACH_SNAPSHOT_KEY, readOutreachSnapshot, rememberOfflineSignOut, touchOutreachSnapshot, type OutreachSnapshot,
} from '../ehr-blue/departments/outreach/offlineStart'
import { ScreenLayers } from '../kasuwa/screenLayer'
import { offeredHere, otherStaffSites, siteElsewhere, siteHref, siteOf, sitesThisLoginOpens, SITE_NAMES, SITE_PRODUCT_NAMES, type Site } from '../productSites'
import { closePrintTabs } from '../print/printPaper'
import './style.css'

// The blue Hospital EHR (ehr-blue/blueFacilities.ts says for whom): loaded on demand, so no other facility downloads
// it.
const EhrBlueApp = lazy(() => import('../ehr-blue/EhrBlueApp'))
// The blue EHR's sign-in, once the clinic switch is on (blueForAll): today's steps and words, in the design's look.
const BlueSignIn = lazy(async () => ({ default: (await import('../ehr-blue/frame/auth/BlueSignIn')).BlueSignIn }))
// Outreach with no signal, on Health ID Outreach's own site and, for a hospital's outreach team, the hospital EHR's:
// loaded (and so kept by the offline app shell) while there is signal, by the Outreach page itself (Outreach.tsx), and
// opened from here when the session can't be read.
const OfflineOutreach = lazy(() => import('../ehr-blue/departments/outreach/OfflineOutreach'))
// A staff login with no facility yet, on outreach.: "Start an outreach group" alone (owner's answer to Q88).
const AccountOnlyOutreach = lazy(() => import('../ehr-blue/departments/outreach/AccountOnlyOutreach'))

/** `reason`: why Identity ended the session, when it said (see StaffSessionEndReason). */
type SessionState =
  | { status: 'loading'; session: null }
  /**
   * `signedOutHere`: no session could be read, and the account was signed out on this device: "Sign out of this device"
   * in "No signal" mode (in this tab or another), or another tab's sign-out that closed this tab's "No signal" mode.
   * Said plainly (SignedOutHere), with `error` the line that says what happens next.
   */
  | { status: 'error'; session: null; error: string; signedOutHere?: true }
  | { status: 'signed-out'; session: null; reason?: StaffSessionEndReason }
  /** The server stopped accepting the session while it was in use (expired, revoked or ended elsewhere). */
  | { status: 'ended'; session: null; reason?: StaffSessionEndReason; accountId: string }
  /**
   * `facilityLost`: a refresh or check found the facility this tab worked at gone
   * from the actor's facilities; the session is the one it read, and the facility
   * must be chosen again before any page opens.
   */
  | { status: 'ready'; session: StaffSession; facilityLost?: boolean }
  /**
   * Outreach with no signal, on Health ID Outreach's own site and on the hospital EHR's, for a hospital outreach team
   * member (ehr-blue/departments/outreach/offlineStart.ts): the session could not be read for want of a connection, and
   * the last confirmed one's facts, under 24 hours old, open Outreach in "No signal" mode, and nothing else of the EHR.
   * No session is in use: nothing protected is sent.
   */
  | { status: 'offline'; session: null; snapshot: OutreachSnapshot }

export interface ActivePatient {
  /**
   * The Health ID the patient was opened with. Empty for a patient opened from an emergency search card (break-glass by
   * matchRef, hid-system 0132 ID-5), whose full Health ID the screen never holds: `healthIdLast4` is shown instead.
   */
  hid: string
  lookup: Extract<PatientLookup, { patient: object }>
  purpose: 'direct-care' | 'emergency'
  /** The last characters of the Health ID, from a search card, when `hid` is empty. */
  healthIdLast4?: string | null
  /** 'own-facility': opened as this facility's own patient (hid-system 0131), shown as "Opened as this facility’s patient". */
  basis?: 'own-facility'
}

/**
 * Why the workspace is locked while the session is ready: the page is away
 * (hidden, or in the back/forward cache), the server is being asked whether the
 * session still holds, or it could not say. Locked, the workspace is hidden and
 * inert, and protected requests wait (see `staffSessionReadyFor`).
 */
type SessionLock = 'away' | 'checking' | 'unconfirmed' | null

/** A tab back in view after this long asks the server before it shows the workspace again. */
const RECHECK_AFTER_HIDDEN_MS = 60_000

/** How often an outreach workspace with no signal asks again whether the session holds, while the page is shown. */
export const NO_SIGNAL_RECHECK_MS = 30_000

/**
 * With the last session's facts kept on the outreach. site, a session read still unanswered after this opens "No signal"
 * mode. Not on the hospital EHR's site: there "No signal" mode opens only for a lack of connection (refresh).
 */
export const OFFLINE_START_AFTER_MS = 6_000
/** Handing back from "No signal" mode: a longer wait, as Health ID has just answered, but never an unbounded one. */
export const OFFLINE_HANDBACK_AFTER_MS = 20_000

// The provider page shown, as the router has it (Gate keeps it): the session check reads it as it asks.
let shownPathname = ''

/**
 * Whether this is Health ID Outreach's own site (outreach.). Only there does a session check that gets no answer keep
 * the workspace open (NoSignalBanner): volunteers register people on phones with patchy signal. The EHR's, Lab's and
 * Pharmacy's sites, their Outreach department pages included, lock as before. `pathname` is kept for callers and tests.
 */
export function outreachWorkspaceShown(hostname = window.location.hostname, _pathname = shownPathname): boolean {
  void _pathname
  return resolveStaffProductHostname(hostname)?.key === 'outreach'
}

/** Whether the browser knows it is offline: it says so only when it knows. */
function knownOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** What the "Signed out of this device" screen says next, while a sign-out made in "No signal" mode waits for signal. */
const SIGNED_OUT_ENDS_WITH_SIGNAL = 'Your session ends with Health ID the next time the EHR opens here with signal.'
/** What it says when the kept facts went (another tab's sign-out, the session's end, 24 hours, a membership change) and closed this tab's "No signal" mode. */
const SIGNED_OUT_ELSEWHERE = 'This device no longer keeps your Outreach details. Sign in again once there is signal.'

/** The "Signed out of this device" screen's state (SignedOutHere). */
function signedOutHereState(): SessionState {
  return { status: 'error', session: null, signedOutHere: true,
    error: offlineSignOutPending() !== null ? SIGNED_OUT_ENDS_WITH_SIGNAL : SIGNED_OUT_ELSEWHERE }
}

/**
 * The sign-out question, asked while signing out would delete something of this account's on this device: how many
 * registrations still wait to be sent, the ones Health ID refused (by name, with what it said), whether health checks
 * typed in this tab are not saved, and what "Send now" last found. `sent` counts the rounds of "Send now" finished
 * while the question shows: after one, focus moves to "Stay signed in", and what is left is said.
 */
export interface SignOutQuestion {
  waiting: number
  refused: ReadonlyArray<{ localCommandId: string; name: string; refusal: string }>
  /** People whose health checks kept on this device still wait to be sent. */
  healthChecksWaiting: number
  /** People whose health checks kept on this device couldn't be sent (someone else's first, refused, or their registration's). */
  healthChecksNeedChecking: ReadonlyArray<{ entryId: string; name: string }>
  /**
   * Registrations with sensitive results kept on this device (Health ID Outreach's own site), not sent yet: a count only,
   * never who or which results.
   */
  sensitiveWaiting?: number
  /** The same, whose results aren't sent by themselves: someone else recorded another result, or Health ID refused them. */
  sensitiveNeedChecking?: number
  healthChecks: boolean
  /** Test results typed on screen, not saved yet. */
  testResults: boolean
  /** A New registration half typed in this tab, not saved yet. */
  typing: boolean
  sending: boolean
  stillWaiting: boolean
  sent: number
  /** Asked in "No signal" mode (signOutOffline): nothing can be sent, so "Send now" is not offered. */
  noSignal?: boolean
}

interface StaffContextValue {
  state: SessionState
  lock: SessionLock
  /** Asks the server again whether the session holds, locking the workspace meanwhile. */
  checkSession(): void
  /**
   * Outreach only: the last session check got no answer for want of a signal. The workspace stays open, and the
   * check is made again by itself (NoSignalBanner).
   */
  noSignal: boolean
  /**
   * Set while signing out asks first, because signing out would delete something on this device: registrations not
   * sent yet, registrations Health ID refused, or health checks not saved.
   */
  signOutQuestion: SignOutQuestion | null
  /**
   * The answer to that question: send what waits first (then sign out by itself only once nothing at all is left),
   * stay signed in, or sign out and delete what the question listed.
   */
  answerSignOut(answer: 'send' | 'delete' | 'stay'): void
  activePatient: ActivePatient | null
  /**
   * The password step. It changes nothing here: since hid-system #71 Identity
   * answers with the second step it asks for, and an Identity before #71 with
   * the session, which the page opens with `completeSignIn`.
   */
  login(email: string, password: string, turnstileToken?: string): Promise<StaffLoginResult>
  /** The second step by authenticator or recovery code; answers with the session for `completeSignIn`. */
  verifyMfa(proof: { code: string } | { recoveryCode: string }): Promise<StaffSession>
  /** A first enrolment's proof: a code emailed to the account's address. Sets no cookie. */
  sendEnrollmentCode(): Promise<StaffEnrollmentCodeSent>
  /** The new authenticator's secret, with the emailed code (none once the proof is verified). Sets no cookie. */
  startEnrollment(emailCode?: string): Promise<StaffMfaEnrollment>
  /**
   * The first code of a new authenticator; answers with the session and its
   * recovery codes. The page shows the codes, then opens the session.
   */
  activateEnrollment(code: string): Promise<StaffMfaActivation>
  /** Opens the workspace with the session a sign-in step answered with. Throws, opening nothing, for a patient's. */
  completeSignIn(session: StaffSession): void
  /**
   * Reads the session again. `afterSignal`: "No signal" mode's own check (OutreachNoSignal onSignal) has just reached
   * Health ID, with no registration half typed, so the read is not cut short into "No signal" mode again.
   */
  refresh(options?: { readonly afterSignal?: boolean }): Promise<void>
  /** Resolves false, changing nothing, when the session ended while the switch was answered. */
  selectFacility(id: string): Promise<boolean>
  signOut(): Promise<void>
  /**
   * "Sign out of this device" in "No signal" mode on the hospital EHR's site (OfflineOutreach.tsx), for the account
   * whose facts opened it. Asks first, as signOut does, while something of that account's waits on this device ("Send
   * now" is not offered: there is no signal). Then the facts go at once, and the start-up runs again (with no connection
   * it ends on "Signed out of this device"); Health ID ends the session itself once a session read finds it with signal
   * (offlineSignOutPending). The browser's other tabs close their "No signal" mode, or that account's workspace, too.
   */
  signOutOffline(accountId: string): Promise<void>
  /**
   * Sets the patient open in this session. Returns false, changing nothing, when
   * the session or facility the caller's page belonged to has since ended, so a
   * late answer can neither reopen a patient nor move to their record.
   */
  setActivePatient(patient: ActivePatient | null): boolean
  period: StaffPeriod
}

/**
 * One stretch of work: a new one starts at every sign-in, sign-out, session end and change of facility. What a page keeps
 * in memory for the person at work (never for the next one) is kept by it. `patient` is the patient open now, also for
 * an answer that arrives after its page was left; null once the period is over.
 */
export interface StaffPeriod { readonly patient: ActivePatient | null }

const StaffContext = createContext<StaffContextValue | null>(null)

export function useStaff() {
  const context = useContext(StaffContext)
  if (!context) throw new Error('Staff workspace context is unavailable')
  return context
}

export function StaffProvider({ children }: { children: ReactNode }) {
  const [state, setSessionState] = useState<SessionState>({ status: 'loading', session: null })
  // The state as of the last change, read synchronously by the session-end listener.
  const status = useRef<SessionState['status']>('loading')
  const currentSession = useRef<StaffSession | null>(null)
  // The facts "No signal" mode shows, while it shows: another tab's sign-out that deletes them closes it (below).
  const shownSnapshot = useRef<OutreachSnapshot | null>(null)
  const facilityLost = useRef(false)
  const [lock, setLockState] = useState<SessionLock>(null)
  const lockRef = useRef<SessionLock>(null)
  // Outreach only: no answer came for want of a signal, so the workspace stays open and the check is made again.
  const [noSignal, setNoSignal] = useState(false)
  const tabAccount = useRef<string | null>(null)
  // Where focus was when the workspace locked, given back when it opens again.
  const focusBeforeLock = useRef<HTMLElement | null>(null)
  const setLock = useCallback((next: SessionLock) => {
    if (next !== null && lockRef.current === null && document.activeElement instanceof HTMLElement) focusBeforeLock.current = document.activeElement
    lockRef.current = next
    setLockState(next)
    setStaffSessionReady(status.current === 'ready' && next === null)
  }, [])
  // Since when, in which session, and whether into the back/forward cache, the page is away.
  const away = useRef<{ since: number; sentIn: number; cached: boolean } | null>(null)
  // The sign-out question waiting for an answer, and the account it was asked for (askBeforeSignOut below).
  const signOutAnswer = useRef<((answer: 'send' | 'delete' | 'stay') => void) | null>(null)
  const signOutAccount = useRef<string | null>(null)
  // Readiness for protected requests follows the state and the lock at once, not after a render.
  const setState = useCallback((next: SessionState) => {
    if (next.status !== 'ready') setNoSignal(false)
    // The session the sign-out question was asked in is no longer the one here (it ended, or another account signed
    // in): the question goes, as "Stay signed in", so it never shows another person's registrations or acts on them.
    if (signOutAnswer.current && (next.status !== 'ready' || next.session.actor.id !== signOutAccount.current)) signOutAnswer.current('stay')
    // Another account confirmed in this tab: what the last one kept in the tab (drafts, claim codes, its group) goes.
    if (next.status === 'ready') {
      if (tabAccount.current !== null && tabAccount.current !== next.session.actor.id) forgetOutreachTab()
      // Another facility too: what Outreach carries from one person registered to the next belongs to one facility.
      keepNextPersonFor(next.session.actor.id, next.session.actor.facility?.id)
      tabAccount.current = next.session.actor.id
    }
    status.current = next.status; currentSession.current = next.session
    shownSnapshot.current = next.status === 'offline' ? next.snapshot : null
    facilityLost.current = next.status === 'ready' && next.facilityLost === true
    setSessionState(next)
    setStaffSessionActor(next.status === 'ready' ? next.session.actor.id : null)
    // Outreach's offline facts belong to one account: another account's session confirmed here deletes them.
    // So do the facts of a group this session no longer includes, or, on the hospital EHR's site, of a hospital where it
    // no longer may register people (offlineStartFacilityIds); a confirmed session starts their 24 hours again.
    if (next.status === 'ready') {
      clearOutreachSnapshotUnlessFor(next.session.actor.id, offlineStartFacilityIds(next.session.actor.facilities))
      touchOutreachSnapshot(next.session.actor.id)
      // A sign-out made in "No signal" mode for another account: that account's session is no longer this browser's.
      forgetOfflineSignOut(next.session.actor.id)
    }
    // Claim codes kept for a reload go after 15 minutes, whatever else happens in this tab.
    dropExpiredClaimCodes()
    // Health ID answered that the session ended: nothing opens "No signal" mode for it again, and a sign-out made in
    // "No signal" mode has nothing left to end.
    if (next.status === 'ended' || next.status === 'signed-out') { clearOutreachSnapshot(); forgetOfflineSignOut() }
    setStaffSessionFacilities(next.status === 'ready' ? next.session.actor.facilities.map(facility => facility.id) : null)
    // A session that becomes ready while the page is hidden (opened in the
    // background, or signed in or restored while away) is away from the start:
    // locked, and judged as it comes back like any other absence.
    if (next.status === 'ready' && document.visibilityState === 'hidden') {
      away.current ??= { since: Date.now(), sentIn: staffSessionGeneration(), cached: false }
      if (lockRef.current === null) setLock('away')
    }
    setStaffSessionReady(next.status === 'ready' && lockRef.current === null)
  }, [setLock])
  // What Outreach keeps on this device (an outreach group's or a hospital outreach team's) never waits longer than 14 days,
  // whatever page is open: as a session starts, what is past them is sent, and what still can't be is cleared
  // (ehr-blue/departments/outreach/offlineQueue.ts).
  const sessionActorId = state.status === 'ready' ? state.session.actor.id : null
  const sessionFacilities = state.status === 'ready' ? state.session.actor.facilities.map(facility => facility.id).join(' ') : ''
  useEffect(() => {
    // Signed out, only of someone removed from their group: they may never sign in here again. Not while the session is being read.
    if (state.status === 'signed-out' || state.status === 'ended') void clearEndedOutreach()
    else void sweepOutreachQueue(sessionActorId, sessionFacilities ? sessionFacilities.split(' ') : [])
  }, [state.status, sessionActorId, sessionFacilities])
  // In the commit that opens the workspace, not an effect a task later: a check made as soon as it opens finds the focus given back.
  useLayoutEffect(() => {
    if (lock !== null) return
    const focused = focusBeforeLock.current
    focusBeforeLock.current = null
    if (focused?.isConnected) focused.focus()
  }, [lock])
  // Leaving the provider portal (for the patient portal, in the same page) leaves no session in use.
  useEffect(() => () => { setStaffSessionActor(null); setStaffSessionFacilities(null); setStaffSessionReady(false) }, [])
  // Each session, sign-out and facility starts a new period. A patient set by a page
  // from an earlier period is ignored, whenever its answer arrives.
  const [currentPeriod, setCurrentPeriod] = useState<{ patient: ActivePatient | null }>(() => ({ patient: null }))
  const period = useRef(currentPeriod)
  const [activePatient, setActivePatientValue] = useState<ActivePatient | null>(null)
  const startPeriod = useCallback(() => {
    period.current.patient = null
    period.current = { patient: null }
    setCurrentPeriod(period.current)
    setActivePatientValue(null)
  }, [])
  const setActivePatient = useMemo(() => {
    const owner = currentPeriod
    return (patient: ActivePatient | null) => {
      if (period.current !== owner || status.current !== 'ready') return false
      period.current.patient = patient
      setActivePatientValue(patient)
      return true
    }
  }, [currentPeriod])

  // A sign-out made in "No signal" mode (signOutOffline) could not reach Health ID: once a session read finds that
  // account's session in this browser with signal, it is ended on Health ID before anything opens. What waits on the
  // device stays, for that account only (offlineQueue.ts), and nothing is asked: the person here now may be someone else.
  const endOfflineSignOut = useCallback(async (sentIn: number) => {
    await staffApi.logout()
    if (staffSessionGeneration() !== sentIn) return
    forgetOfflineSignOut()
    forgetOutreachTab()
    closePrintTabs()
    startStaffSessionGeneration()
    startPeriod()
    away.current = null
    setState({ status: 'signed-out', session: null })
    setLock(null)
    resetClassicEhr()
    announceStaffSessionChange()
  }, [setState, setLock, startPeriod])

  // Signed out on this device, with no signal to tell Health ID (or no answer from it): whatever this tab showed goes, as
  // at a sign-out, and it says so. The account stays kept (offlineSignOutPending) until a session read with signal ends it.
  const closeSignedOutHere = useCallback(() => {
    forgetOutreachTab()
    closePrintTabs()
    startStaffSessionGeneration()
    startPeriod()
    away.current = null
    setState(signedOutHereState())
    setLock(null)
    resetClassicEhr()
  }, [setState, setLock, startPeriod])

  // A workspace open for an account signed out in "No signal" mode (in another tab, say): with signal its session is
  // ended on Health ID now; with none, or no answer, the workspace closes as signed out on this device. Never left open.
  const endingOffline = useRef<number | null>(null)
  const endSignedOutHere = useCallback((sentIn: number) => {
    if (knownOffline()) { closeSignedOutHere(); return }
    if (endingOffline.current === sentIn) return
    endingOffline.current = sentIn
    setLock('checking')
    void endOfflineSignOut(sentIn)
      .catch(() => { if (status.current === 'ready' && sentIn === staffSessionGeneration()) closeSignedOutHere() })
      .finally(() => { if (endingOffline.current === sentIn) endingOffline.current = null })
  }, [setLock, endOfflineSignOut, closeSignedOutHere])

  // A protected request in the current session was refused with 401. That alone
  // does not prove the session ended, so the server is asked; but the refusal is
  // reason enough to lock the workspace at once, hiding every patient it shows,
  // until the server answers. A session it still accepts gets the workspace back
  // as it was; one it cannot vouch for stays locked. Reports from the same session
  // that arrive while it answers are asked about once more afterwards, since its
  // answer may predate them. Reports from an earlier session, or while none is in
  // use (loading, signed out, already ended), change nothing.
  const asking = useRef<{ sentIn: number; again: boolean } | null>(null)
  // A change another tab announced while this tab's session was still being read
  // or signed in: that answer may predate it, so the session is asked about once
  // it is ready.
  const heardWhileOpening = useRef(false)
  // `quiet`: a check an outreach workspace with no signal makes by itself; it never hides the workspace, and an answer
  // it cannot read changes nothing.
  const ask = useCallback((sentIn: number, quiet = false) => {
    const actor = currentSession.current?.actor
    if (status.current !== 'ready' || !actor || sentIn !== staffSessionGeneration()) return
    // This account signed out in "No signal" mode (another tab's): nothing is asked, and nothing stays open for it.
    if (offlineSignOutPending() === actor.id) { endSignedOutHere(sentIn); return }
    const outreach = outreachWorkspaceShown()
    // Outreach, and the browser knows it has no signal: nothing can answer, so nothing is asked and nothing is hidden.
    // The check is made again when the browser says it is back online.
    if (outreach && knownOffline()) {
      setNoSignal(true)
      if (lockRef.current !== null) setLock(away.current?.sentIn === sentIn ? 'away' : null)
      return
    }
    if (quiet && asking.current?.sentIn === sentIn) return
    // On Outreach the check never hides the work: the workspace shows at once and the answer is awaited behind it
    // (a volunteer waking the phone on weak signal is not kept waiting). Elsewhere it locks as before.
    if (outreach && lockRef.current !== null) setLock(document.visibilityState === 'hidden' ? 'away' : null)
    if (!quiet && !outreach) setLock('checking')
    if (asking.current?.sentIn === sentIn) { asking.current.again = true; return }
    const question = { sentIn, again: false }
    asking.current = question
    const check = outreach ? staffApi.checkSessionReach(actor.id, sentIn) : staffApi.checkSession(actor.id, sentIn)
    void check.catch(() => 'unknown' as const).then(answer => {
      if (asking.current === question) asking.current = null
      if (status.current !== 'ready' || sentIn !== staffSessionGeneration()) return
      if (answer === 'ended') {
        startStaffSessionGeneration()
        startPeriod()
        away.current = null
        // A patient's paper left open in its own PDF tab goes with the session.
        closePrintTabs()
        setState({ status: 'ended', session: null, reason: staffSessionEndReason(sentIn), accountId: actor.id })
        setLock(null)
        announceStaffSessionChange()
      } else if (answer === 'offline' || (outreach && answer === 'unknown')) {
        // No signal (outreach only): the workspace stays open with the banner, and is checked again by itself.
        setNoSignal(true)
        if (lockRef.current !== null) setLock(away.current?.sentIn === sentIn ? 'away' : null)
      } else if (question.again) ask(sentIn)
      // The session of an account signed out in "No signal" mode (another tab's, say): it ends now, and stays hidden.
      else if (answer === 'alive' && offlineSignOutPending() === actor.id) endSignedOutHere(sentIn)
      // An answer that arrives while the page is away, or still hidden, opens
      // nothing: the page is judged again as it comes back.
      else if (answer === 'alive') {
        setNoSignal(false)
        touchOutreachSnapshot(actor.id)
        if (document.visibilityState === 'hidden' && !away.current) away.current = { since: Date.now(), sentIn, cached: false }
        setLock(away.current?.sentIn === sentIn ? 'away' : null)
      }
      else if (!(quiet && lockRef.current === null)) setLock('unconfirmed')
    })
  }, [setState, setLock, startPeriod, endSignedOutHere])
  useEffect(() => onStaffSessionEnded(ask), [ask])

  // Outreach with no signal: the session is checked again when the browser says it is back online, when the page is
  // shown again, and every 30 seconds while the page is shown, unless the browser knows it is offline. None of these
  // hides the workspace.
  useEffect(() => {
    if (!noSignal) return
    const again = () => { if (document.visibilityState !== 'hidden') ask(staffSessionGeneration(), true) }
    const shown = () => { if (document.visibilityState === 'visible' && lockRef.current === null) again() }
    const timer = window.setInterval(() => { if (!knownOffline()) again() }, NO_SIGNAL_RECHECK_MS)
    window.addEventListener('online', again)
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', again)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [noSignal, ask])

  // A refresh or check of this session that finds the facility this tab works at no
  // longer among the actor's (its membership ended). The tab never moves to the
  // facility the answer reports, which may be another tab's choice; it cannot stay
  // where it is either. Its patient closes and it asks where the person is working,
  // and requests still on their way for the facility that is gone are not sent
  // (setStaffSessionFacilities). This applies before a check's answer opens the
  // workspace, and before a refreshed request is repeated.
  useEffect(() => onStaffSessionRead((read, sentIn) => {
    // Outreach's offline facts follow every full read of this browser's session, not only a reload's: a periodic or
    // visibility check that finds another account, the facility gone, or (on the hospital EHR's site) the membership no
    // longer allowed to register people deletes them before its 'alive' answer starts their 24 hours again.
    if (sentIn === staffSessionGeneration() && Array.isArray(read.actor.facilities)) {
      clearOutreachSnapshotUnlessFor(read.actor.id, offlineStartFacilityIds(read.actor.facilities))
      noteAccessAnswer(read.actor.id, read.actor.facilities.map(facility => facility.id))
    }
    const current = currentSession.current
    const working = current?.actor.facility?.id
    if (status.current !== 'ready' || sentIn !== staffSessionGeneration() || !current || !working) return
    // A tab still asking has no facility of its own to lose: the facility it holds is only
    // the one Identity reported. Its question stays; a facility gone meanwhile is refused
    // when chosen, and the refusal says so.
    if (facilityLost.current || facilityChoiceNeeded(current) !== null) return
    if (read.actor.id !== current.actor.id || read.actor.facilities.some(facility => facility.id === working)) return
    startPeriod()
    // The question replaces the page and takes focus (FacilityChoice): focus held before a check is not given back.
    focusBeforeLock.current = null
    setState({ status: 'ready', session: read, facilityLost: true })
  }), [setState, startPeriod])
  const askIfHeardWhileOpening = useCallback(() => {
    if (!heardWhileOpening.current) return
    heardWhileOpening.current = false
    ask(staffSessionGeneration())
  }, [ask])

  // Nothing else reveals a session that ended while this tab sent no request: a
  // sign-in, sign-out or end in another tab (staff or patient), or time away. The
  // workspace is locked as soon as the page is hidden or put in the back/forward
  // cache, so it is not what shows when the page is seen again, and as soon as
  // another tab says its session changed; the server is then asked before it opens.
  useEffect(() => {
    const recheck = () => ask(staffSessionGeneration())
    // Idempotent: a page already away stays away from when it first left, and a
    // stronger lock (checking, unconfirmed) is kept.
    const leave = (cached: boolean) => {
      if (status.current !== 'ready') return
      const left = away.current
      away.current = { since: left?.since ?? Date.now(), sentIn: left?.sentIn ?? staffSessionGeneration(), cached: (left?.cached ?? false) || cached }
      if (lockRef.current === null) setLock('away')
    }
    // Back in view. A brief absence of the same session, with nothing heard
    // meanwhile, opens the workspace again without asking; a return after a minute
    // or more, a page restored from the back/forward cache and one whose session
    // changed while it was away are asked about first.
    const back = (restored: boolean) => {
      // A restore reported while the page is still hidden is not a return: the
      // page stays away until it is seen.
      if (document.visibilityState === 'hidden') return
      const left = away.current
      away.current = null
      if (status.current !== 'ready') return
      // A restore whose visibility change already asked has nothing more to ask.
      if (!left) { if (restored && lockRef.current === null) recheck(); return }
      const brief = !restored && !left.cached && left.sentIn === staffSessionGeneration()
        && Date.now() - left.since < RECHECK_AFTER_HIDDEN_MS
      if (!brief) recheck()
      else if (lockRef.current === 'away') setLock(null)
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') leave(false); else back(false) }
    const onPageHide = (event: PageTransitionEvent) => leave(event.persisted)
    const onPageShow = (event: PageTransitionEvent) => back(event.persisted)
    // A page left away without the event that brings it back opens on the next focus, as on a return.
    const onFocus = () => { if (away.current && document.visibilityState === 'visible') back(false) }
    const stopListening = onOtherTabSessionChange(() => {
      if (status.current === 'ready') recheck()
      else heardWhileOpening.current = true
    })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('focus', onFocus)
    return () => {
      stopListening()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('focus', onFocus)
    }
  }, [ask, setLock])

  const refresh = useCallback(async (options?: { readonly afterSignal?: boolean; readonly signedOutElsewhere?: boolean }) => {
    startStaffSessionGeneration()
    heardWhileOpening.current = false
    const sentIn = staffSessionGeneration()
    startPeriod()
    away.current = null
    // On Health ID Outreach's own site, or the hospital EHR's for a hospital outreach team member, a phone that knows it
    // has no connection opens "No signal" mode at once.
    const offline = navigator.onLine === false ? readOutreachSnapshot() : null
    // On the hospital EHR's site "No signal" mode opens only for no connection at all (the browser offline, or no
    // network: a fetch that failed), never because the read is slow, timed out, or Health ID is unavailable just now:
    // there the EHR with signal behaves as before (a slow read waits, a read that timed out or a 5xx says "Session
    // unavailable" with Try again), and the clinician who opened a department is never sent to Outreach while there is
    // signal.
    const ehr = offlineShellSite(window.location.hostname) === 'ehr'
    if (offline) {
      setState({ status: 'offline', session: null, snapshot: offline })
      setLock(null)
      return
    }
    setState({ status: 'loading', session: null })
    setLock(null)
    // Weak signal (the phone says online, nothing gets through): with the last session's facts kept, "No signal" mode
    // opens after a few seconds while the session read carries on. Once it has opened, a late answer to this read does
    // not take over: the volunteer may already be typing a registration in "No signal" mode, and swapping the page
    // would throw that typing away. "No signal" mode goes back online by itself, through its own signal check
    // (OfflineOutreach.tsx onSignal), which waits until no registration is half typed and then reads the session again.
    // Handing back from "No signal" mode, its own check has just reached Health ID: a longer wait (OFFLINE_HANDBACK_AFTER_MS),
    // so a link that is slow but works goes online, and never an unbounded one on a link that keeps dropping.
    const kept = ehr ? null : readOutreachSnapshot()
    let openedNoSignal = false
    const slow = kept ? window.setTimeout(() => {
      if (staffSessionGeneration() !== sentIn || status.current !== 'loading') return
      // Read the facts again: a sign-out in another tab while this one was loading removed them, and its
      // announcement isn't acted on while loading, so the copy read when the start began may be stale.
      const still = readOutreachSnapshot()
      if (!still || still.actorId !== kept.actorId) return
      openedNoSignal = true
      setState({ status: 'offline', session: null, snapshot: still })
    }, options?.afterSignal ? OFFLINE_HANDBACK_AFTER_MS : OFFLINE_START_AFTER_MS) : undefined
    // A sign-in or sign-out made while the session is read owns the state by the
    // time a late answer arrives: that answer is about the browser's earlier session.
    // So does "No signal" mode once the slow start opened it (above): the answer is left to its own check.
    const current = () => staffSessionGeneration() === sentIn && !openedNoSignal
    try {
      let session: StaffSession
      const asked = sessionMark()
      try { session = await staffApi.session() }
      catch (error) {
        // A 401, or a sign-in made without an authenticator (403 STAFF_MFA_REQUIRED), which the refresh ends.
        if (!endsStaffSession(error) || !current()) throw error
        // Another window may have renewed it since: then the server is asked again first.
        session = await staffApi.refresh({ askFirst: sessionMark() !== asked })
      }
      window.clearTimeout(slow)
      if (!current()) return
      if (session.actor.kind === 'patient') throw new PlainError('This account isn’t a staff account. Patients sign in to the Health ID app instead.')
      // This account signed out in "No signal" mode: its session ends on Health ID now, before anything opens.
      if (offlineSignOutPending() === session.actor.id) {
        setStaffSessionActor(session.actor.id)
        await endOfflineSignOut(sentIn)
        return
      }
      // A login that works at a hospital and at an outreach group lands back on the group this tab chose, after a reload,
      // while it is still one of the account's (tabMemory.ts). Anything else opens as before.
      const restore = tabFacilityToRestore(session)
      if (restore) {
        try {
          const chosen = await staffApi.selectFacility(restore)
          if (!current()) return
          if (chosen.actor.id === session.actor.id && chosen.actor.facility?.id === restore) session = { ...chosen, facilitySelection: 'selected' }
        } catch { if (!current()) return }
      }
      setState({ status: 'ready', session })
      askIfHeardWhileOpening()
    } catch (error) {
      window.clearTimeout(slow)
      if (!current()) return
      // No connection to read it (or one too weak to answer in time), or Health ID unavailable just now (408, 429, 5xx),
      // with the last session's facts: "No signal" mode on Health ID Outreach's own site. On the hospital EHR's site, for
      // a hospital outreach team member, only no connection at all does (above): a read that timed out, like a 5xx, says
      // "Session unavailable" with Try again.
      const lacksConnection = ehr ? knownOffline() || noConnectionAtAll(error) : noConnection(error) || healthIdUnavailable(error)
      const snapshot = !endsStaffSession(error) && lacksConnection ? readOutreachSnapshot() : null
      if (endsStaffSession(error)) {
        closePrintTabs()
        setState({ status: 'signed-out', session: null, reason: staffSessionEndReason(sentIn) })
      } else if (snapshot) {
        setState({ status: 'offline', session: null, snapshot })
      } else if (offlineSignOutPending() !== null || (options?.signedOutElsewhere === true && lacksConnection)) {
        // Signed out on this device, in this tab or another, and Health ID can't be asked now: said plainly, never
        // "Session unavailable".
        setState(signedOutHereState())
      } else {
        setState({ status: 'error', session: null, error: plainErrorText(error, 'We couldn’t check that you’re signed in. Please try again.', { audience: 'facility' }) })
      }
    }
  }, [setState, setLock, startPeriod, askIfHeardWhileOpening, endOfflineSignOut])

  useEffect(() => { void refresh() }, [refresh])

  // "No signal" mode shows one account's facts, which every tab of this browser shares. A sign-out in another tab (in
  // "No signal" mode or with signal), the session's end, or another account confirmed there deletes them: this tab's
  // "No signal" mode then closes at once, rather than leave that account's waiting registrations to whoever comes next,
  // and the start-up runs again (with no connection it ends on "Signed out of this device"). Heard on the channel between
  // tabs, and from the storage change itself where a browser has no channel. A workspace open for an account signed out
  // in "No signal" mode elsewhere is closed by its session check (ask above).
  useEffect(() => {
    const closeIfFactsGone = () => {
      const shown = shownSnapshot.current
      if (status.current !== 'offline' || !shown || readOutreachSnapshot()?.actorId === shown.actorId) return
      void refresh({ signedOutElsewhere: true })
    }
    const stopListening = onOtherTabSessionChange(closeIfFactsGone)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== OUTREACH_SNAPSHOT_KEY && event.key !== OFFLINE_SIGN_OUT_KEY) return
      if (status.current === 'offline') closeIfFactsGone()
      else if (status.current === 'ready' && event.key !== OUTREACH_SNAPSHOT_KEY) {
        const actor = currentSession.current?.actor.id
        if (actor !== undefined && offlineSignOutPending() === actor) ask(staffSessionGeneration())
      }
    }
    window.addEventListener('storage', onStorage)
    return () => {
      stopListening()
      window.removeEventListener('storage', onStorage)
    }
  }, [refresh, ask])

  // Each step that can set the session cookies forgets what other tabs announced before it was sent:
  // the cookies it sets come after that. A change heard from here on is asked about once the session opens.
  async function login(email: string, password: string, turnstileToken?: string) {
    heardWhileOpening.current = false
    return staffApi.login(email, password, turnstileToken)
  }

  async function verifyMfa(proof: { code: string } | { recoveryCode: string }) {
    heardWhileOpening.current = false
    return staffApi.verifyMfa(proof)
  }

  async function activateEnrollment(code: string) {
    heardWhileOpening.current = false
    const activated = await staffApi.activateEnrollment(code)
    // The browser holds the new session while its recovery codes are shown: the other tabs are told now.
    announceStaffSessionChange()
    return activated
  }

  function completeSignIn(session: StaffSession) {
    if (session.actor.kind === 'patient') throw new PlainError('This account isn’t a staff account. Patients sign in to the Health ID app instead.')
    startStaffSessionGeneration()
    startPeriod()
    away.current = null
    setLock(null)
    // The next person starts on the blue EHR (the old classic-EHR flag, which nothing sets now, is cleared).
    resetClassicEhr()
    // A sign-in made here: a sign-out made earlier in "No signal" mode has nothing left to end.
    forgetOfflineSignOut()
    setState({ status: 'ready', session })
    announceStaffSessionChange()
    askIfHeardWhileOpening()
  }

  async function selectFacility(id: string) {
    const owner = period.current
    const session = await staffApi.selectFacility(id)
    // A switch answered after its session ended, or after another change, applies to nothing now.
    if (period.current !== owner || status.current !== 'ready') return false
    startPeriod()
    // Identity accepted this tab's own choice: an answer for the facility sent is that choice, whatever
    // selection it reports. Asking again straight away would leave the person no way on.
    setState({ status: 'ready', session: session.actor.facility?.id === id ? { ...session, facilitySelection: 'selected' } : session })
    // This tab's own choice: an outreach group is chosen again after a reload.
    if (session.actor.facility?.id === id) rememberTabFacility(session)
    return true
  }

  // Signing out asks first (SignOutPrompt) while it would delete something of this account's on this device:
  // registrations not sent yet, registrations Health ID refused, or health checks typed and not saved. The sign-out
  // waits for the answer. "Send now" sends what waits, and signs out by itself only once nothing at all is left; if
  // anything was refused or still waits, the question shows again with what is left, and the volunteer chooses.
  // "Stay signed in" keeps everything. "Sign out and delete …" (what it deletes, counted) signs out and deletes exactly what the question listed.
  const [signOutQuestion, setSignOutQuestion] = useState<SignOutQuestion | null>(null)
  const answerSignOut = useCallback((answer: 'send' | 'delete' | 'stay') => { signOutAnswer.current?.(answer) }, [])

  /**
   * Resolves to the registrations (by command id) the volunteer agreed to delete, to go on signing out (none when
   * nothing needed asking, or "Send now" left nothing), or null to stay signed in.
   */
  async function askBeforeSignOut(accountId: string, noSignal = false): Promise<{ registrations: readonly string[]; checks: readonly string[]; sensitive: readonly string[]; since?: number } | null> {
    const question = (left: readonly PendingRegistration[], checks: readonly PendingHealthChecks[], sensitive: readonly PendingSensitiveTests[]) => ({
      waiting: left.filter(entry => entry.state === 'waiting').length,
      refused: left.filter(entry => entry.state === 'refused')
        .map(entry => ({ localCommandId: entry.localCommandId, name: entry.input.fullName, refusal: entry.refusal ?? '' })),
      healthChecksWaiting: checks.filter(entry => checksSendable(entry, left)).length,
      healthChecksNeedChecking: checks.filter(entry => !checksSendable(entry, left)).map(entry => ({ entryId: entry.entryId, name: entry.personName })),
      ...(sensitive.length ? { sensitiveWaiting: sensitive.filter(entry => sensitiveSendable(entry, left)).length,
        sensitiveNeedChecking: sensitive.filter(entry => !sensitiveSendable(entry, left)).length } : {}),
      healthChecks: unsavedHealthChecksFor(accountId),
      testResults: unsavedTestResults(),
      typing: halfTypedRegistrationFor(accountId),
      ...(noSignal ? { noSignal } : {}),
    })
    let since = Date.now()
    // The registrations are read before their health checks (as the Outreach page reads them).
    let left = await outreachEntriesLeftFor(accountId)
    let checks = await checksEntriesLeftFor(accountId)
    let sensitive = await sensitiveEntriesLeftFor(accountId)
    let asked = question(left, checks, sensitive)
    const nothing = () => left.length === 0 && checks.length === 0 && sensitive.length === 0 && !asked.healthChecks && !asked.testResults && !asked.typing
    if (nothing()) return { registrations: [], checks: [], sensitive: [] }
    let stillWaiting = false
    let sent = 0
    try {
      for (;;) {
        setSignOutQuestion({ ...asked, sending: false, stillWaiting, sent })
        signOutAccount.current = accountId
        const answer = await new Promise<'send' | 'delete' | 'stay'>(resolve => { signOutAnswer.current = resolve })
        // Only what the volunteer was shown, and agreed to delete: one saved after the question was asked stays, unless it is
        // what was named as not saved on the page on screen (`since`).
        if (answer === 'delete') {
          // What of that is still on its way is neither kept nor sent after this.
          void giveUpWork()
          return { registrations: left.map(entry => entry.localCommandId), checks: checks.map(entry => entry.entryId), sensitive: sensitive.map(entry => entry.entryId), since }
        }
        if (answer === 'stay') return null
        // Nothing can be sent in "No signal" mode ("Send now" is not offered there).
        if (noSignal) continue
        // "Send now" with nothing waiting (a second press as a round ends) has nothing to send.
        if (asked.waiting > 0 || asked.healthChecksWaiting > 0 || (asked.sensitiveWaiting ?? 0) > 0) {
          // Only this account's own registrations, sent with its own session: the registrations, then their health checks.
          if (currentSession.current?.actor.id !== accountId) return null
          setSignOutQuestion({ ...asked, sending: true, stillWaiting, sent })
          await sendWaitingOutreachEntriesFor(accountId)
          if (currentSession.current?.actor.id !== accountId) return null
          sent += 1
        }
        since = Date.now()
        left = await outreachEntriesLeftFor(accountId)
        checks = await checksEntriesLeftFor(accountId)
        sensitive = await sensitiveEntriesLeftFor(accountId)
        asked = question(left, checks, sensitive)
        // Everything went, and nothing else was waiting to be saved: signs out as asked, deleting nothing.
        if (nothing()) return { registrations: [], checks: [], sensitive: [] }
        stillWaiting = asked.waiting > 0 || asked.healthChecksWaiting > 0 || (asked.sensitiveWaiting ?? 0) > 0
      }
    } finally {
      signOutAnswer.current = null
      signOutAccount.current = null
      setSignOutQuestion(null)
    }
  }

  async function signOut() {
    // A second sign-out while the question shows waits for the same answer.
    if (signOutAnswer.current) return
    const asked = currentSession.current?.actor.id ?? null
    const toDelete: Awaited<ReturnType<typeof askBeforeSignOut>> = asked ? await askBeforeSignOut(asked) : { registrations: [], checks: [], sensitive: [] }
    if (toDelete === null) return
    // Outreach's offline facts (offlineStart.ts) go as soon as the sign-out is decided, before Health ID is asked: a
    // sign-out that can't reach it (no connection, or a locked workspace whose session can't be confirmed) fails and
    // says so, but leaves nothing that opens "No signal" mode for this account on a shared computer.
    clearOutreachSnapshot()
    // No next session can start meanwhile: signing in waits for a sign-out in progress.
    // So a sign-out answered while the session-ended screen shows also completes, as asked.
    // From a workspace locked for a check, the server is asked first whose session the browser holds.
    const signedOut = currentSession.current?.actor.id ?? null
    await staffApi.logout(lockRef.current === 'checking' || lockRef.current === 'unconfirmed')
    // The registrations the question listed, and the volunteer agreed to delete, go with this login; nothing else does.
    if (asked && signedOut === asked) {
      await removeOutreachQueueEntries(asked, toDelete.registrations)
      await removeOutreachChecksEntries(asked, toDelete.checks)
      await removeSensitiveListed(asked, toDelete.sensitive)
      if (toDelete.since !== undefined) await giveUpWork(toDelete.since)
    }
    // And what outreach kept for this tab: health checks not saved, a registration half typed, a Health ID code step, the
    // group chosen.
    forgetOutreachTab()
    // And any paper left open in its own PDF tab (Safari, an iPhone or iPad: printPaper.ts).
    closePrintTabs()
    startStaffSessionGeneration()
    startPeriod()
    away.current = null
    setState({ status: 'signed-out', session: null })
    setLock(null)
    // The next person starts on the blue EHR (the old classic-EHR flag, which nothing sets now, is cleared).
    resetClassicEhr()
    announceStaffSessionChange()
  }

  async function signOutOffline(accountId: string) {
    // A second press while the question shows waits for the same answer.
    if (signOutAnswer.current || status.current !== 'offline') return
    const toDelete = await askBeforeSignOut(accountId, true)
    // "Stay signed in" (or the question gone with "No signal" mode, which answers so): nothing is signed out. A sign-out
    // asked for always goes ahead, even when signal came back while this device was read and the session opened
    // meanwhile: the refresh below then ends it on Health ID.
    if (toDelete === null) return
    // Nothing opens "No signal" mode for this account again; the account is kept only until Health ID can be told.
    clearOutreachSnapshot()
    rememberOfflineSignOut(accountId)
    // The registrations and health checks the question listed, and the person agreed to delete; nothing else does.
    await removeOutreachQueueEntries(accountId, toDelete.registrations)
    await removeOutreachChecksEntries(accountId, toDelete.checks)
    await removeSensitiveListed(accountId, toDelete.sensitive)
    if (toDelete.since !== undefined) await giveUpWork(toDelete.since)
    // And what outreach kept for this tab, and any paper left open, as at any sign-out.
    forgetOutreachTab()
    closePrintTabs()
    resetClassicEhr()
    announceStaffSessionChange()
    await refresh()
  }

  const checkSession = useCallback(() => ask(staffSessionGeneration()), [ask])
  const value = useMemo<StaffContextValue>(() => ({ state, lock, checkSession, noSignal, signOutQuestion, answerSignOut, activePatient, login, verifyMfa,
    sendEnrollmentCode: staffApi.sendEnrollmentCode, startEnrollment: staffApi.startEnrollment, activateEnrollment,
    completeSignIn, refresh, selectFacility, signOut, signOutOffline, setActivePatient, period: currentPeriod }), [state, lock, checkSession, noSignal, signOutQuestion, answerSignOut, activePatient, refresh, setActivePatient, currentPeriod])
  return <StaffContext.Provider value={value}>{children}</StaffContext.Provider>
}

/**
 * Shown in place of the whole workspace once the server stops accepting the
 * session. The workspace and every page under it are gone, with whatever
 * patient information they held. The wording is fixed: it carries no server
 * detail. The backend gives staff clients no reason to name, except for a
 * sign-in made without an authenticator, which is said. It is announced once,
 * as focus moves to its heading; it is not also a live region. What Outreach
 * keeps on this phone is said apart, once it is read (28 Dec 2026): what was
 * cleared is only what the page showed, and a volunteer took it for a loss.
 */
function SessionEnded({ reason, accountId }: { reason?: StaffSessionEndReason; accountId: string }) {
  const location = useLocation()
  const signIn = staffSignInPath(location.pathname)
  const href = useHref(signIn)
  const follow = useLinkClickHandler(signIn)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  // What Outreach still keeps on this phone for the account whose session ended, to be sent once it signs in again: never who or what.
  const [unsent, setUnsent] = useState('')
  useEffect(() => {
    let open = true
    void Promise.all([outreachEntriesLeftFor(accountId), checksEntriesLeftFor(accountId), sensitiveEntriesLeftFor(accountId)]).then(([left, checks, sensitive]) => {
      // Signing in sends nothing for a group they are not in any more.
      const theirs = (entry: { readonly facilityId: string }) => !accessEndedFor(accountId, entry.facilityId)
      const kept = [left.some(entry => theirs(entry) && entry.state === 'waiting') ? 'registrations' : '',
        checks.some(entry => theirs(entry) && checksSendable(entry, left)) || sensitive.some(entry => theirs(entry) && sensitiveSendable(entry, left)) ? 'results' : ''].filter(Boolean).join(' and ')
      if (open && kept) setUnsent(`${kept[0]!.toUpperCase()}${kept.slice(1)} saved on this phone aren’t sent yet. Sign in with the same account to send them.`)
    })
    return () => { open = false }
  }, [accountId])
  return <main className="staff-centered"><BrandLogo className="staff-state-logo" />
    <section className="staff-session-ended" aria-labelledby="staff-session-ended-title">
      <h1 id="staff-session-ended-title" ref={heading} tabIndex={-1}>Your session has ended</h1>
      <p>For your security, the provider workspace was closed and the patient information it showed was cleared. {reason === 'mfa-required' ? STAFF_MFA_NOTICE : 'Sign in again to continue.'}</p>
      <p role="status" className="staff-session-unsent">{unsent}</p>
      <ButtonLink href={href} onClick={follow}>Sign in again</ButtonLink>
    </section>
  </main>
}

/**
 * Shown once the account was signed out on this device with no signal to tell Health ID: after "Sign out of this
 * device" in "No signal" mode, and in every other tab of this browser whose "No signal" mode or workspace that sign-out
 * (or a sign-out with signal) closed. `next` says what happens next. "Sign in again" runs the start-up: with signal it
 * ends a session still kept for that account and opens the sign-in; with none it comes back here. Announced, like the
 * ended screen, by the focus moving to its heading.
 */
function SignedOutHere({ next }: { next: string }) {
  const { refresh } = useStaff()
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [])
  return <main className="staff-centered"><BrandLogo className="staff-state-logo" />
    <section className="staff-session-ended" aria-labelledby="staff-signed-out-here-title">
      <h1 id="staff-signed-out-here-title" ref={heading} tabIndex={-1}>Signed out of this device</h1>
      <p>{next}</p>
      <Button onClick={() => void refresh()}>Sign in again</Button>
    </section>
  </main>
}

/**
 * Shown over the locked workspace while the server is asked whether the session
 * holds, or once it could not say. The workspace stays hidden throughout; the
 * clinician can ask again or sign out. Announced, like the ended screen, by the
 * focus moving to its heading.
 */
function SessionCheck({ unconfirmed }: { unconfirmed: boolean }) {
  const { checkSession, signOut } = useStaff()
  const [signingOut, setSigningOut] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [unconfirmed])

  async function leave() {
    if (signingOut) return
    setError('')
    setSigningOut(true)
    try { await signOut() }
    catch (caught) { setError(plainErrorText(caught, PLAIN.signOutFailed)) }
    finally { setSigningOut(false) }
  }

  return <main className="staff-centered"><BrandLogo className="staff-state-logo" />
    <section className="staff-session-ended" aria-labelledby="staff-session-check-title">
      <h1 id="staff-session-check-title" ref={heading} tabIndex={-1}>{unconfirmed ? 'We could not confirm your session' : 'Checking your session…'}</h1>
      <p>{unconfirmed
        ? 'For your security, the provider workspace stays hidden until Health ID confirms your session. Try again, or sign out.'
        : 'For your security, the provider workspace is hidden while Health ID confirms your session.'}</p>
      {unconfirmed && <Button onClick={checkSession}>Try again</Button>}
      <Button tone="quiet" onClick={() => void leave()} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</Button>
      {error && <p role="alert" className="staff-error">{error}</p>}
    </section>
  </main>
}

/**
 * Asked before signing out while signing out would delete something on this device: registrations not sent yet,
 * registrations Health ID refused (each named, with what Health ID said), or health checks not saved. "Send now" sends
 * what waits, and signs out by itself only once nothing is left; "Stay signed in" keeps everything; "Sign out and delete
 * …", last and in red, names what it deletes ("2 registrations and the one you were typing") and signs out and deletes
 * what is listed here. Escape is "Stay signed in" too, but a phone has no Escape key, so it
 * is a button. Focus starts on "Send now" while anything waits, else on "Stay signed in"; once a "Send now" leaves
 * something behind, it moves to "Stay signed in", the choice that loses nothing.
 */
/** Deletes the sensitive results the sign-out question counted (by entry id), and nothing kept after it was asked. */
function removeSensitiveListed(accountId: string, entryIds: readonly string[]): Promise<number> {
  // None listed: only what was sent, where this phone's storage couldn't take it off, is.
  if (entryIds.length === 0) return clearSentSensitive().then(() => 0)
  const named = new Set(entryIds)
  return removeSensitiveEntriesFor(accountId, entry => named.has(entry.entryId))
}

function SignOutPrompt({ question }: { question: SignOutQuestion }) {
  const { answerSignOut } = useStaff()
  const prompt = useRef<HTMLElement>(null)
  const { waiting, refused, healthChecksWaiting, healthChecksNeedChecking, healthChecks, testResults, typing, sending, stillWaiting, sent, noSignal } = question
  const sensitiveWaiting = question.sensitiveWaiting ?? 0
  const sensitiveNeedChecking = question.sensitiveNeedChecking ?? 0
  const startsOnSend = useRef((waiting > 0 || healthChecksWaiting > 0 || sensitiveWaiting > 0) && !noSignal)
  useLayoutEffect(() => {
    const focusOn = sent === 0 && startsOnSend.current ? 'send' : 'stay'
    prompt.current?.querySelector<HTMLButtonElement>(`button[data-answer="${focusOn}"]`)?.focus()
  }, [sent])
  // In "No signal" mode nothing can be sent: what waits is said, and that signing out deletes it.
  const these = noSignal
    ? (waiting === 1 ? '1 registration is saved on this device and not sent yet. It needs signal to be sent, and will be deleted when you sign out.'
      : `${waiting} registrations are saved on this device and not sent yet. They need signal to be sent, and will be deleted when you sign out.`)
    : waiting === 1 ? '1 registration is saved on this device and not sent yet. Send it now, or it will be deleted when you sign out.'
      : `${waiting} registrations are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.`
  const notAccepted = refused.length === 1
    ? 'Health ID did not accept 1 registration. It will be deleted when you sign out. Write the details on paper or register the person again first:'
    : `Health ID did not accept ${refused.length} registrations. They will be deleted when you sign out. Write the details on paper or register the people again first:`
  const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`
  const checksWaiting = noSignal
    ? `Health checks for ${people(healthChecksWaiting)} are saved on this device and not sent yet. They need signal to be sent, and will be deleted when you sign out.`
    : `Health checks for ${people(healthChecksWaiting)} are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.`
  const sensitiveText = noSignal
    ? `Sensitive results for ${people(sensitiveWaiting)} are saved on this device and not sent yet. They need signal to be sent, and will be deleted when you sign out.`
    : `Sensitive results for ${people(sensitiveWaiting)} are saved on this device and not sent yet. Send them now, or they will be deleted when you sign out.`
  const sensitiveNotSent = `Sensitive results for ${people(sensitiveNeedChecking)} couldn’t be sent. They will be deleted when you sign out. Stay signed in, and open each person’s registration with signal to check them first.`
  const checksNotSent = `Health checks for ${people(healthChecksNeedChecking.length)} couldn’t be sent. They will be deleted when you sign out. Write the readings on paper first:`
  // Everything signing out deletes, as the question above lists it: the registrations, health checks and sensitive
  // results on this device, counted, then a registration being typed and health checks not saved ("them" only if nothing is listed at all).
  const registrationsLost = waiting + refused.length
  const checksLost = healthChecksWaiting + healthChecksNeedChecking.length
  const sensitiveLost = sensitiveWaiting + sensitiveNeedChecking
  const unsaved = [healthChecks ? 'health checks' : '', testResults ? 'test results' : ''].filter(Boolean).join(' and ')
  const lost = [registrationsLost > 0 ? `${registrationsLost} ${registrationsLost === 1 ? 'registration' : 'registrations'}` : '',
    checksLost > 0 ? `health checks for ${people(checksLost)}` : '',
    sensitiveLost > 0 ? `sensitive results for ${people(sensitiveLost)}` : '',
    typing ? (registrationsLost > 0 ? 'the one you were typing' : 'the registration you were typing') : '',
    unsaved ? `your unsaved ${unsaved}` : ''].filter(Boolean)
  const listed = lost.length > 1 ? `${lost.slice(0, -1).join(', ')} and ${lost.at(-1)}` : lost[0]
  const deleteLabel = `Sign out and delete ${listed ?? 'them'}`
  return <div className="staff-sign-out-prompt-backdrop">
    <section ref={prompt} role="alertdialog" aria-modal="true" aria-labelledby="staff-sign-out-prompt-title" aria-describedby="staff-sign-out-prompt-text" className="staff-sign-out-prompt"
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        // The dialog under this question never hears it: it would close too, with what was typed in it.
        event.stopPropagation()
        if (!sending) answerSignOut('stay')
      }}>
      <h2 id="staff-sign-out-prompt-title">Sign out?</h2>
      <div id="staff-sign-out-prompt-text" className="staff-sign-out-prompt-text">
        {waiting > 0 && <p>{these}</p>}
        {refused.length > 0 && <>
          <p>{notAccepted}</p>
          <ul>{refused.map(entry => <li key={entry.localCommandId}><strong>{entry.name}</strong>{entry.refusal ? `: ${entry.refusal}` : ''}</li>)}</ul>
        </>}
        {healthChecksWaiting > 0 && <p>{checksWaiting}</p>}
        {healthChecksNeedChecking.length > 0 && <>
          <p>{checksNotSent}</p>
          <ul>{healthChecksNeedChecking.map(entry => <li key={entry.entryId}><strong>{entry.name || 'Someone registered'}</strong></li>)}</ul>
        </>}
        {sensitiveWaiting > 0 && <p>{sensitiveText}</p>}
        {sensitiveNeedChecking > 0 && <p>{sensitiveNotSent}</p>}
        {typing && <p>You were typing a registration that isn’t saved. It will be deleted when you sign out. Stay signed in to finish it first.</p>}
        {unsaved && <p>You have {unsaved} that aren’t saved. They will be deleted when you sign out. Stay signed in to save them first.</p>}
        {noSignal && (waiting > 0 || healthChecksWaiting > 0 || sensitiveWaiting > 0) && <p>Stay signed in to send them once there is signal.</p>}
      </div>
      {sent > 0 && !sending && <p role="status">{stillWaiting ? 'Could not send everything yet. Stay signed in, and it will be tried again.' : 'Nothing is waiting to be sent now.'}</p>}
      {/* Send now (where offered), then Stay signed in; the one answer that loses work comes last, apart and in red, and
          says what it deletes (outreach phone review, 17 Dec 2026: it looked exactly like Stay signed in). On a phone, one
          full-width 48px button under the other (staff/style.css). */}
      <div className="staff-row staff-sign-out-answers">
        {!noSignal && (waiting > 0 || healthChecksWaiting > 0 || sensitiveWaiting > 0 || sending) && <Button data-answer="send" onClick={() => answerSignOut('send')} aria-disabled={sending || undefined}>{sending ? 'Sending…' : 'Send now'}</Button>}
        <Button data-answer="stay" tone="secondary" onClick={() => answerSignOut('stay')} disabled={sending}>Stay signed in</Button>
        <Button data-answer="delete" tone="secondary" className="staff-sign-out-delete" onClick={() => answerSignOut('delete')} disabled={sending}>{deleteLabel}</Button>
      </div>
    </section>
  </div>
}

function Gate({ children }: { children: ReactNode }) {
  const { state, lock, refresh, noSignal, signOutQuestion, signOutOffline } = useStaff()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  // The "No signal" page whose hand-back has started: it hands back once (onSignal below waits for the device's queue).
  const handingBack = useRef<OutreachSnapshot | null>(null)
  // The session check reads the page shown as it asks (outreachWorkspaceShown).
  useLayoutEffect(() => { shownPathname = pathname }, [pathname])
  if (state.status === 'ended') return <SessionEnded reason={state.reason} accountId={state.accountId} />
  // Outreach with no signal: its own page, from the last session's facts, until Health ID answers again. On the hospital
  // EHR's site it goes back online on its Outreach page when this account kept something on the device there (what was
  // kept is sent from that page, once the session is read again); otherwise on the page that was opened.
  if (state.status === 'offline') {
    const snapshot = state.snapshot
    const onSignal = () => {
      if (handingBack.current === snapshot) return
      handingBack.current = snapshot
      void (async () => {
        const opened = pathname.replace(/\/+$/, '').toLowerCase()
        if (offlineShellSite(window.location.hostname) === 'ehr' && opened !== STAFF_PRODUCT_ROUTES.outreach) {
          const here = (entry: { readonly facilityId: string }) => entry.facilityId === snapshot.facilityId
          const [registrations, checks] = await Promise.all([outreachEntriesLeftFor(snapshot.actorId), checksEntriesLeftFor(snapshot.actorId)])
          if (registrations.some(here) || checks.some(here)) navigate(STAFF_PRODUCT_ROUTES.outreach, { replace: true })
        }
        await refresh({ afterSignal: true })
      })()
    }
    // "Sign out of this device" (the hospital EHR's site only: OfflineOutreach.tsx) asks first, as any sign-out does.
    return <>{signOutQuestion && <SignOutPrompt question={signOutQuestion} />}
      <div inert={signOutQuestion !== null}><Suspense fallback={<main className="staff-centered"><p role="status">Opening Outreach…</p></main>}>
        <OfflineOutreach snapshot={state.snapshot} onSignal={onSignal} onSignOut={() => void signOutOffline(snapshot.actorId)} />
      </Suspense></div></>
  }
  // Each state screen is the page: a main landmark, and an h1 where it has a title.
  if (state.status === 'loading') return <main className="staff-centered staff-centered-quiet"><BrandLogo className="staff-state-logo" /><div role="status"><h1>Checking your secure session…</h1></div></main>
  if (state.status === 'error' && state.signedOutHere) return <SignedOutHere next={state.error} />
  if (state.status === 'error') return <main className="staff-centered"><BrandLogo className="staff-state-logo" /><EmptyState titleAs="h1" title="Session unavailable" description={state.error} action={<Button onClick={() => void refresh()}>Try again</Button>} /></main>
  if (state.status === 'signed-out') {
    // Signed out on the join page (an invitation's link, Novu, P4b), the sign-in comes back to it; the link itself
    // waits in this page's memory (invitationCapture.ts), never in the return address.
    const asked = pathname.replace(/\/+$/, '').toLowerCase()
    const joining = usesNovuBackend() && asked === STAFF_JOIN_PATH
    // On a product site, the sign-in comes back to the page asked for when it may (each site signs in on its own, so a
    // link from another product lands here), else to the site's own page.
    const product = resolveStaffProductHostname(window.location.hostname)?.route
    const productRoute = joining ? STAFF_JOIN_PATH : product && (staffReturnPath(asked) ?? product)
    const signInPath = productRoute ? `/provider/sign-in?returnTo=${encodeURIComponent(productRoute)}` : '/provider/sign-in'
    return <Navigate to={signInPath} replace />
  }
  // A staff login with no facility yet: on outreach. it opens "Start an outreach group" and nothing else; anywhere else
  // identity-api refuses its sign-in, and a session that still arrives (a platform administrator's) is told so here.
  const accountOnly = opensAccountOnly(state.session)
  const facilityIds = state.session.actor.facilities.map(facility => facility.id)
  if (facilityIds.length === 0 && !accountOnly) return <main className="staff-centered"><BrandLogo className="staff-state-logo" /><EmptyState titleAs="h1" title="No facility assignment" description="Your account has no active facility membership. Ask your organization administrator for access." />
    <OutreachAccessEnded accountId={state.session.actor.id} facilityIds={facilityIds} /></main>
  // Locked, the workspace is hidden and inert but stays mounted: nothing reloads,
  // and a session the server still accepts gets it back as it was.
  return <>{lock && <SessionCheck unconfirmed={lock === 'unconfirmed'} />}{noSignal && lock === null && <NoSignalBanner />}
    {/* Start an outreach group says it itself (StartOutreachGroup.tsx). */}
    {lock === null && !accountOnly && <OutreachAccessEnded accountId={state.session.actor.id} facilityIds={facilityIds} facility={state.session.actor.facility} />}
    {signOutQuestion && <SignOutPrompt question={signOutQuestion} />}
    <div hidden={lock !== null} inert={lock !== null || signOutQuestion !== null}>{accountOnly
      ? <Suspense fallback={<main className="staff-centered"><p role="status">Opening Start an outreach group…</p></main>}><AccountOnlyOutreach /></Suspense>
      : children}</div></>
}

/**
 * Whatever shows once this person's access to an outreach group has ended (their other facilities, or none): why what they
 * saved on this phone isn't sent, and what to do. Only where something of theirs for that group is still kept here; never
 * who or what.
 */
function OutreachAccessEnded({ accountId, facilityIds, facility }: { readonly accountId: string; readonly facilityIds: readonly string[]; readonly facility?: Facility | null }) {
  const gone = useOutreachAccessEnded(facilityIds).join(' ')
  const [kept, setKept] = useState('')
  // What went from this phone past its 14 days, until it is read. Outreach says it on its own page where it keeps work on the phone (OutreachClearedNote).
  const [cleared, setCleared] = useState<ClearedCounts | null>(null)
  const ownNote = /^\/provider\/outreach(\/|$)/.test(useLocation().pathname) && Boolean(facility && (isOutreachGroup(facility) || facility.permissions.includes('outreach.registration.write')))
  useEffect(() => {
    const look = () => setCleared(clearedFor(accountId))
    look()
    const timer = window.setInterval(look, 5_000)
    return () => window.clearInterval(timer)
  }, [accountId])
  useEffect(() => {
    if (!gone) return undefined
    let open = true
    const look = () => void Promise.all([outreachEntriesLeftFor(accountId), checksEntriesLeftFor(accountId), sensitiveEntriesLeftFor(accountId)]).then(all => {
      if (open) setKept(all.flat().some(entry => gone.split(' ').includes(entry.facilityId)) ? gone : '')
    })
    look()
    // One being saved as the access ended may be kept a moment after.
    const timer = window.setInterval(look, 5_000)
    return () => { open = false; window.clearInterval(timer) }
  }, [gone, accountId])
  return <>
    {gone && kept === gone ? <p role="alert" className="staff-no-signal">{OUTREACH_ACCESS_ENDED}</p> : null}
    {cleared && !ownNote ? <div role="note" aria-label="Removed from this device" className="staff-no-signal staff-cleared-note">{clearedText(cleared)}{' '}
      <Button onClick={() => { forgetCleared(accountId); setCleared(null) }}>OK, I’ve read this</Button></div> : null}
  </>
}

/**
 * A choice or switch of facility that Identity refused, in words the person can act
 * on, never Identity's own text. Its detail for 403 FACILITY_ACCESS_DENIED speaks of "the actor"; the
 * facility is no longer one of theirs (the membership ended since the list was read).
 */
function facilityRefusal(caught: unknown, facility: string): string {
  if (isHidApiError(caught) && caught.code === 'FACILITY_ACCESS_DENIED') return `You are no longer active at ${facility}. Choose another facility.`
  return plainErrorText(caught, 'We couldn’t open that facility. Please try again.', { audience: 'facility' })
}

/** Why the facility question is asked: as Identity reports the selection, or 'lost' (see SessionState). */
type FacilityQuestion = FacilityChoiceReason | 'lost'

/** Why the question is asked, as the page says it. */
const FACILITY_CHOICE_WHY: Record<FacilityQuestion, string> = {
  reselect: 'The facility you chose for this sign-in is no longer available to you.',
  unchosen: 'You work at more than one facility.',
  unconfirmed: 'The facility for this sign-in is not confirmed.',
  // The page and any patient record close with the facility, and a save waiting to go is cancelled
  // (setStaffSessionFacilities): said, so no one believes it was kept.
  lost: 'The facility you were working at is no longer available to you. The page you had open was closed, along with any patient record, and anything not yet saved there was not sent.',
}

/**
 * Asks where the person is working before any page opens, so that no facility is
 * used that they did not choose (hid-system ADR-046): when the facility chosen for
 * this sign-in is no longer available ('reselect'), when none was chosen and
 * they work at more than one ('unchosen'), or when Identity reports a selection
 * this portal does not know ('unconfirmed'); and when the facility this tab was
 * working at is found gone mid-session ('lost'). Nothing is preselected. Choosing sends
 * the same POST /auth/facility as a switch, and Identity keeps it for the sign-in,
 * so a reload or a refresh reports it ('selected').
 */
function FacilityChoice({ reason, onChosen }: { reason: FacilityQuestion; onChosen: () => void }) {
  const { state, lock, selectFacility } = useStaff()
  const [picked, setPicked] = useState('')
  // Continue with nothing picked is reported at the options, which take focus, and their description
  // announces it. Sent with Enter on an option, focus does not move into them, so the message is an alert
  // instead, new for each refusal; as both it would be spoken twice. `missing` counts the refusals.
  const [missing, setMissing] = useState(0)
  const [missingAlert, setMissingAlert] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  // The question is the page: it takes focus when it appears, unless the person is already somewhere on it.
  // One that appears while the workspace is locked (hidden at load, or a sign-in being checked) takes it
  // once the workspace opens, once. Asked because the facility was found gone, it takes focus wherever
  // it was (Sign out, say): the page and patient closed under the person, and its heading says so.
  const focused = useRef(false)
  useLayoutEffect(() => {
    if (focused.current || lock !== null) return
    focused.current = true
    const active = document.activeElement
    if (reason === 'lost' || !(active instanceof HTMLElement) || active === document.body || !active.isConnected) heading.current?.focus()
  }, [lock, reason])
  if (state.status !== 'ready') return null
  const { facilities } = state.session.actor

  async function choose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!picked) {
      const options = event.currentTarget.querySelector('fieldset')
      setMissingAlert(options?.contains(document.activeElement) ?? false)
      setMissing(count => count + 1)
      options?.querySelector<HTMLInputElement>('input[name="staff-facility-choice"]')?.focus()
      return
    }
    // The options are disabled while the choice is saved, so the one checked is the one
    // sent. A choice sent with Enter on an option moves focus to Continue, which stays
    // enabled, rather than leave it on a disabled option and so on the page.
    const form = event.currentTarget
    if (document.activeElement instanceof HTMLInputElement && form.contains(document.activeElement)) {
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus()
    }
    const name = facilities.find(facility => facility.id === picked)?.name ?? 'this facility'
    setBusy(true)
    try { if (await selectFacility(picked)) onChosen() }
    catch (caught) { setError(facilityRefusal(caught, name)) }
    finally { setBusy(false) }
  }

  return <section className="staff-facility-choice" aria-labelledby="staff-facility-choice-title">
    <div className="staff-page-head">
      <h1 id="staff-facility-choice-title" ref={heading} tabIndex={-1} aria-describedby="staff-facility-choice-why">Where are you working?</h1>
      <p id="staff-facility-choice-why">{FACILITY_CHOICE_WHY[reason]} Choose where you are working before you continue. Patient access, records and requests use the facility you choose, and you can switch later from “Working at”.</p>
    </div>
    <Card className="staff-card"><form className="staff-form" noValidate onSubmit={event => void choose(event)}>
      <fieldset disabled={busy} aria-describedby={['staff-facility-choice-why', missing > 0 && 'staff-facility-choice-missing', error && 'staff-facility-choice-error'].filter(Boolean).join(' ')}>
        <legend>Facility</legend>
        {facilities.map(facility => <label key={facility.id} className="staff-choice">
          <input type="radio" name="staff-facility-choice" value={facility.id} checked={picked === facility.id}
            onChange={() => { setPicked(facility.id); setMissing(0); setError('') }} /> {facility.name}{testFacilitySuffix(facility)}
        </label>)}
      </fieldset>
      {missing > 0 && <p key={missing} id="staff-facility-choice-missing" role={missingAlert ? 'alert' : undefined} className="staff-error">Choose a facility to continue.</p>}
      {error && <p id="staff-facility-choice-error" role="alert" className="staff-error">{error}</p>}
      {/* Kept enabled while it runs, so focus stays on it; a second press does nothing. */}
      <Button type="submit" aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Continue'}</Button>
    </form></Card>
  </section>
}

// The pages the browser tab can name, by path. A title never carries a patient's
// name or Health ID: it ends up in browser history, tab previews and shared screens.
const PAGE_TITLES: Readonly<Record<string, string>> = Object.fromEntries([
  ...navigation.map(item => [item.to, item.label]),
  ['/provider/migrate', 'Migration workspace'],
  [STAFF_JOIN_PATH, 'Join a facility'],
])
/** Pages only Novu serves (P4b): on main their paths are not routed, so the tab says so. */
const NOVU_ONLY_PAGES: ReadonlySet<string> = new Set(['/provider/staff', STAFF_JOIN_PATH])

/**
 * Names the browser tab after the provider page shown (PEHR-05): index.html
 * names it for patients only. A gate screen shown in place of the page names
 * itself instead. Rendered inside the provider, whose session state it reads.
 */
function ProviderTitle() {
  const { state, lock } = useStaff()
  // The router matches a path in any case: /provider/Clinical shows the clinical record.
  const path = useLocation().pathname.replace(/\/+$/, '').toLowerCase()
  const page = path === '/provider/sign-in' ? 'Sign in'
    : state.status === 'ended' ? 'Session ended'
      : state.status === 'loading' || lock === 'checking' ? 'Checking your session'
        : state.status === 'error' ? (state.signedOutHere ? 'Signed out' : 'Session unavailable')
          : state.status === 'offline' ? 'Outreach (no signal)'
          : lock === 'unconfirmed' ? 'Session not confirmed'
            : state.status === 'ready' && opensAccountOnly(state.session) ? 'Start an outreach group'
            : state.status === 'ready' && state.session.actor.facilities.length === 0 ? 'No facility assignment'
              // The question holds the page back (Shell shows it in the page's place), so it names the tab.
              : state.status === 'ready' && (state.facilityLost || facilityChoiceNeeded(state.session)) ? 'Where are you working?'
                : (!usesNovuBackend() && NOVU_ONLY_PAGES.has(path) ? undefined : PAGE_TITLES[path]) ?? 'Page not found'
  useDocumentTitle(`${page} · Health ID Provider`)
  return null
}

/**
 * A demo facility opened on another staff site than its own: it works on its own site, where the person signs in
 * again (each site keeps its own sign-in). Nothing opens here; another facility can be chosen under “Working at”.
 */
function FacilityOnAnotherSite({ facility, site }: { facility: string; site: Site }) {
  return <EmptyState titleAs="h1" title={`${facility} works on ${SITE_NAMES[site.key]}`}
    description={`${facility} is on ${SITE_PRODUCT_NAMES[site.key]}, where you sign in separately. To work at another facility here, choose it under “Working at”.`}
    action={<a className="staff-text-link" href={siteHref(site)}>Open {SITE_NAMES[site.key]} →</a>} />
}

function Shell() {
  const { state, selectFacility, signOut, activePatient, lock } = useStaff()
  const [facilityError, setFacilityError] = useState('')
  const [signOutError, setSignOutError] = useState('')
  const [switching, setSwitching] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const navigate = useNavigate()
  const main = useRef<HTMLElement>(null)
  useFocusOnPageChange(main, lock !== null)
  // A facility chosen in the list is not switched to until the switch is confirmed: on a
  // closed list one arrow key changes the value (WCAG 3.2.2). The choice belongs to the
  // account and facility it was made in, so a refresh, a switch from another tab, a lock
  // or the next session that changes either discards it. It also belongs to the page:
  // moving to another page discards it, as Cancel does, so the list never goes on showing
  // an unconfirmed facility while work continues at the one in use.
  const [choice, setChoice] = useState<{ from: string; to: string } | null>(null)
  // Set by a switch made on the overview, or by the first choice of facility, after
  // which the page's heading takes focus once the workspace is open, unless the
  // user has put focus somewhere since. From any other
  // page the change of page moves focus (useFocusOnPageChange) once the overview shows;
  // focusing now would reach the old page's heading while the router's transition is
  // pending.
  const [focusHeading, setFocusHeading] = useState(false)
  useLayoutEffect(() => {
    if (!focusHeading || lock !== null) return
    setFocusHeading(false)
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body || !active.isConnected) focusPageHeading(main.current)
  }, [focusHeading, lock])
  const { pathname } = useLocation()
  const shownPath = useRef(pathname)
  useEffect(() => {
    // Only a change of page discards the proposal, not the shell's first render.
    if (shownPath.current !== pathname) setChoice(null)
    shownPath.current = pathname
  }, [pathname])
  const choiceNeeded = state.status !== 'ready' ? null : state.facilityLost ? 'lost' : facilityChoiceNeeded(state.session)
  // The sidebar goes while the facility is chosen, and with it the proposal and refusal of a switch made
  // before: they were about a facility left behind, and are not shown, or announced, again when it is back.
  useEffect(() => {
    if (!choiceNeeded) return
    setChoice(null)
    setFacilityError('')
  }, [choiceNeeded])
  const classic = useClassicEhrChosen()
  if (state.status !== 'ready') return null
  if (!classic && showsBlueEhr(state.session.actor, choiceNeeded !== null)) {
    return <Suspense fallback={<main className="staff-centered"><p role="status">Opening Health ID EHR…</p></main>}><EhrBlueApp /></Suspense>
  }
  // Each product works on its own (owner, 2026-11-02): on a product site, a page of the sidebar's that its product does
  // not open (one of the hospital EHR's, typed or a sign-in's return address) opens this site's Overview instead, as the
  // blue frame opens the product's Home. The page never mounts, so it reads nothing. Any other address is left to the
  // routes below (Page not found).
  const asked = pathname.replace(/\/+$/, '').toLowerCase()
  if (navigation.some(item => item.to === asked) && !offeredHere(pathname)) return <Navigate to="/provider" replace />
  const { actor } = state.session
  const currentFacility = actor.facility
  // Each product on its own site (productSites.ts): the sidebar lists what this site's product opens, and links to the
  // other products' sites for their own pages the facility may open, those this login can open (actor.products, Q97).
  // A demo facility works on its own site.
  const permitted = visibleNavigation(currentFacility)
  const visible = permitted.filter(item => offeredHere(item.to))
  const otherSites = sitesThisLoginOpens(otherStaffSites(permitted.map(item => item.to)), actor.products)
  const demoSite = demoFacilitySiteFrom(currentFacility?.id, siteOf(window.location.hostname)?.key)
  const facilitySite = demoSite ? siteElsewhere(demoSite) : null
  const choosingFrom = `${actor.id}|${currentFacility?.id ?? ''}`
  const chosenId = choice?.from === choosingFrom ? choice.to : currentFacility?.id ?? ''
  const chosen = chosenId !== (currentFacility?.id ?? '') ? actor.facilities.find(facility => facility.id === chosenId) : undefined

  async function switchFacility() {
    if (switching || !chosen) return
    setFacilityError('')
    setSwitching(true)
    try {
      if (await selectFacility(chosen.id)) {
        const onOverview = shownPath.current === '/provider'
        setChoice(null)
        navigate('/provider')
        if (onOverview) setFocusHeading(true)
      }
    }
    catch (error) { setFacilityError(facilityRefusal(error, chosen.name)) }
    finally { setSwitching(false) }
  }

  function keepFacility() {
    setChoice(null)
    setFacilityError('')
    document.getElementById('staff-facility-select')?.focus()
  }

  async function leave() {
    if (signingOut) return
    setSignOutError('')
    setSigningOut(true)
    try { await signOut() }
    catch (error) { setSignOutError(plainErrorText(error, PLAIN.signOutFailed)) }
    finally { setSigningOut(false) }
  }

  // .staff-main is a style container: the page's dialogs are drawn beside it, at the end of the shell.
  return <div className="staff-app"><ScreenLayers>
    <header className="staff-topbar">
      {/* While the facility is being chosen the brand is not a link: no page opens before the choice. */}
      {choiceNeeded
        ? <span className="staff-brand"><BrandLogo /><small>Provider</small></span>
        : <NavLink to="/provider" className="staff-brand" aria-label="Health ID provider home"><BrandLogo /><small>Provider</small></NavLink>}
      <div className="staff-topbar-actions">
        <span className="staff-user">{actor.displayName ?? actor.email ?? 'Staff member'}</span>
        <Button tone="quiet" size="sm" onClick={() => void leave()} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Sign out'}</Button>
      </div>
    </header>
    {/* While the facility is being chosen there is no sidebar: its list, links and role badge would all
        come from the facility Identity reported, which no one chose. Sign out stays in the header. */}
    <div className={choiceNeeded ? 'staff-layout staff-layout-single' : 'staff-layout'}>
      {!choiceNeeded && <aside className="staff-sidebar" aria-label="Provider navigation">
        <div className="staff-facility">
          <label htmlFor="staff-facility-select">Working at</label>
          <Select id="staff-facility-select" value={chosenId} disabled={switching} aria-describedby={chosen ? 'staff-facility-question' : undefined}
            onChange={event => { setFacilityError(''); setChoice({ from: choosingFrom, to: event.target.value }) }}>
            {!currentFacility && <option value="">Select a facility</option>}
            {actor.facilities.map(facility => <option key={facility.id} value={facility.id}>{`${facility.name}${testFacilitySuffix(facility)}`}</option>)}
          </Select>
          {chosen && <div className="staff-facility-confirm" role="group" aria-labelledby="staff-facility-question">
            <p id="staff-facility-question">{currentFacility ? `You are working at ${currentFacility.name}. Switch to ${chosen.name}?` : `Work at ${chosen.name}?`}{activePatient ? ' The open patient record will close.' : ''}</p>
            {/* Kept enabled while it runs, so focus stays on it; a second press does nothing. */}
            <div className="staff-row"><Button size="sm" onClick={() => void switchFacility()} aria-disabled={switching || undefined}>{switching ? 'Switching…' : 'Switch facility'}</Button><Button size="sm" tone="quiet" onClick={keepFacility} disabled={switching}>Cancel</Button></div>
          </div>}
          {facilityError && <p role="alert" className="staff-error">{facilityError}</p>}
        </div>
        <nav className="staff-nav" onFocus={revealFocusedLink}>{visible.map(item => <NavLink key={item.to} to={item.to} end={item.to === '/provider'} className={({ isActive }) => `staff-nav-link${isActive ? ' active' : ''}`}>{item.label}{item.to === '/provider/clinical' && !activePatient && <span className="staff-nav-meta">Select patient</span>}</NavLink>)}</nav>
        {otherSites.length > 0 && <nav className="staff-nav staff-nav-sites" aria-labelledby="staff-nav-sites-title" onFocus={revealFocusedLink}>
          <p id="staff-nav-sites-title" className="staff-nav-sites-title">Other Health ID sites</p>
          {otherSites.map(site => <a key={site.key} className="staff-nav-link" href={siteHref(site)}>{SITE_NAMES[site.key]}<span className="staff-nav-meta">{SITE_PRODUCT_NAMES[site.key]}</span></a>)}
        </nav>}
        <div className="staff-sidebar-footer"><Badge tone="information">{(usesNovuBackend() ? roleLabels(actor.roles) : actor.roles.join(', ')) || 'Staff'}</Badge><p>Access is limited to your active facility and server permissions.</p></div>
      </aside>}
      {/* Hidden itself while the workspace is locked: only the session check's main is exposed then. */}
      <main ref={main} className="staff-main" hidden={lock !== null}>{signOutError && <p role="alert" className="staff-error">{signOutError}</p>}
        {/* Asked again for another reason (an answer to the choice that reports another facility), it starts afresh. */}
        {choiceNeeded ? <FacilityChoice key={choiceNeeded} reason={choiceNeeded} onChosen={() => setFocusHeading(true)} />
          : facilitySite ? <FacilityOnAnotherSite facility={currentFacility?.name ?? 'This facility'} site={facilitySite} />
            : <><ReviewBanner /><BillingBanner /><Outlet /></>}</main>
    </div>
  </ScreenLayers></div>
}

export function App() {
  // An invitation link (Novu, P4b) leaves the address on the first render, before the sign-in gate decides anything.
  useState(() => usesNovuBackend() && captureStaffInvitationFragment())
  const novu = usesNovuBackend()
  return <StaffProvider><ProviderTitle /><Routes>
    <Route path="sign-in" element={blueForAll()
      ? <Suspense fallback={<main className="staff-centered"><p role="status">Opening sign-in…</p></main>}><BlueSignIn /></Suspense>
      : <SignIn />} />
    <Route element={<Gate><Shell /></Gate>}>
      <Route index element={<Dashboard />} />
      <Route path="patients" element={<Patients />} />
      <Route path="registration" element={<Registration />} />
      <Route path="in-person-check" element={<InPersonCheck />} />
      <Route path="requests" element={<AccessRequests />} />
      <Route path="audit" element={<FacilityAudit />} />
      <Route path="clinical" element={<Clinical />} />
      <Route path="laboratory" element={<Laboratory />} />
      <Route path="pharmacy" element={<Pharmacy />} />
      <Route path="ocr" element={<Ocr />} />
      <Route path="outreach" element={<Outreach />} />
      <Route path="migrate" element={<MigrateGap />} />
      <Route path="billing" element={<Billing />} />
      {/* A self-signed-up facility's staff, and joining a facility signed in (Novu, P4b). */}
      {novu && <Route path="staff" element={<StaffPage />} />}
      {novu && <Route path="staff/join" element={<StaffJoin />} />}
      <Route path="*" element={<EmptyState titleAs="h1" title="Page not found" description="This provider page is unavailable." action={<NavLink className="staff-text-link" to="/provider">Go to provider overview →</NavLink>} />} />
    </Route>
  </Routes></StaffProvider>
}
