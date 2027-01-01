import '@hid/ui/ehr.css'
import '../../frame/frame.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CloudOff, LogOut, UserPlus } from 'lucide-react'
import { BrandLogo } from '../../../BrandLogo'
import { ScreenLayers } from '../../../kasuwa/screenLayer'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { offlineShellSite } from '../../../productHostname'
import { DeptPage } from '../parts/DeptPage'
import { claimSend, healthIdUnavailable, noConnection, noConnectionAtAll, useOutreachQueue } from './offlineQueue'
import { offlineCampaigns, type OutreachSnapshot } from './offlineStart'
import { NO_SIGNAL_DEVICE_TEXT, NoSignalBanner } from './noSignal'
import { ContinueRegistration, OutreachNew, type CaseAttempt, type OutreachGroupForm } from './OutreachNew'
import { checksMovedText, KeptHealthChecksPage, PendingHealthChecksPage } from './HealthChecks'
import type { SavedPerson } from './nextPerson'
import { knownEndedCampaign } from './outreachServed'
import type { PendingRegistration } from './offlineQueue'
import { showKeptResults } from './SensitiveTests'
import { keptChecksProps, OutreachQueuePanel, queuedText } from './outreachGroup'
import { OutreachClearedNote } from './OutreachClearedNote'
import { campaignOpenNow } from './outreachParts'

/** How often the page asks whether there is signal again, while it is shown. */
export const SIGNAL_CHECK_MS = 15_000

/** Said in the banner's place once Health ID answers while a registration is half typed. */
export const SIGNAL_BACK = 'Signal is back. Save or cancel this registration to go online.'

/** What needs Health ID itself, said plainly while there is no signal. */
export const NEEDS_SIGNAL = 'Needs signal: the registrations list from Health ID, Create Health ID and export.'

/**
 * The same, on the hospital EHR's site: Outreach alone opens with no signal there, and everything else in the EHR
 * (departments, patient records) waits for signal.
 */
export const NEEDS_SIGNAL_EHR = 'Needs signal: everything else in the EHR, including departments and patient records, and in Outreach the registrations list from Health ID, Create Health ID and export.'

/** Said beside "Sign out of this device" on the hospital EHR's site, where computers are often shared. */
export const SIGN_OUT_DEVICE_TEXT = 'On a shared computer, sign out before you leave. Your Outreach then no longer opens here with no signal, and your session ends the next time the EHR opens here with signal.'

/**
 * Outreach in "No signal" mode (owner, 13 November 2026): opened with no connection on Health ID Outreach's own site,
 * and on the hospital EHR's for a hospital outreach team member (owner, 14 December 2026), from the last confirmed
 * session's few facts (offlineStart.ts), when the session itself can't be read. On the EHR's site this is all that
 * opens: every department and patient record says it needs signal (NEEDS_SIGNAL_EHR). The volunteer
 * registers people, who are kept on this device ("Saved on this device"), records their health checks (kept on this
 * device too, and sent after the registration), and sees those waiting. Nothing is sent from here: every request needs
 * the session. Registrations already on Health ID can't be opened here: their list needs signal, and no list of people
 * is kept on the device.
 *
 * It asks every SIGNAL_CHECK_MS, and as the browser says it is back online, whether Health ID answers. Once it does,
 * and no registration is half typed, `onSignal` reads the session again as usual: the registrations then go to Health
 * ID by themselves, for this same account, after a sign-in if the session has ended.
 *
 * On the hospital EHR's site it also offers "Sign out of this device" (`onSignOut`, staff/App.tsx signOutOffline), so a
 * member can leave a shared computer while there is no signal: it asks first, as any sign-out does, while something
 * waits on this device, then deletes the facts and goes back to the start-up.
 */
export function OfflineOutreach({ snapshot, onSignal, onSignOut }: {
  readonly snapshot: OutreachSnapshot
  readonly onSignal: () => void
  readonly onSignOut?: () => void
}) {
  const [view, setView] = useState<'list' | 'new' | { readonly kept: string } | Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'>>('list')
  const [note, setNote] = useState<{ text: string; localCommandId: string; moved?: true } | null>(null)
  // Opened with "Next person": the person just saved, said on the new registration with the way back to them.
  const [saved, setSaved] = useState<(SavedPerson & { readonly back: Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'> }) | undefined>()
  const [, setTick] = useState(0)
  const attempt = useRef<CaseAttempt>(null)
  const queue = useOutreachQueue(snapshot.actorId, snapshot.facilityId, useCallback(() => undefined, []), { offline: true })
  const signal = useSignalBack()
  // On the hospital EHR's site, Outreach alone opens with no signal, and everything else in the EHR needs it.
  const hospital = offlineShellSite(window.location.hostname) === 'ehr'

  // Back online with no registration or health checks half typed: the session is read again, as at any start.
  useEffect(() => { if (signal && view === 'list') onSignal() }, [signal, view, onSignal])
  // Whether a campaign is open now is judged against the clock, at least every minute.
  useEffect(() => {
    const timer = window.setInterval(() => setTick(tick => tick + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const campaigns = offlineCampaigns(snapshot).filter(campaign => campaignOpenNow(campaign) && !knownEndedCampaign(campaign.id))
  // The campaigns could not all be read the last time Outreach was open with signal (offlineStart.ts `campaignsUnread`):
  // an empty list then says they couldn't be loaded, and what to do, never that the volunteer is in no campaign.
  const campaignsUnread = snapshot.campaignsUnread ? 'offline' : undefined
  const group: OutreachGroupForm = {
    name: snapshot.facilityName,
    queue: entry => queue.add(entry),
    // Used only when a registration is sent, which never happens here (OutreachNew's `offline`), and given as on Outreach.
    dequeue: (localCommandId, created) => queue.settle(localCommandId, created?.id),
    claim: claimSend,
    onQueued: ({ fullName, reason, localCommandId }) => {
      setNote({ text: queuedText(fullName, reason), localCommandId })
      setView('list')
    },
  }
  // Health checks, for a registration on this device, where Outreach took them the last time it was open with signal.
  const addChecks = snapshot.healthChecksServed
    ? (entry: Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'>) => setView(entry)
    : undefined
  const noted = note ? queue.entries.find(entry => entry.localCommandId === note.localCommandId) : undefined
  // Health checks that can't be sent where they are, shown read only: to write down, or move to a new registration.
  const keptEntry = typeof view === 'object' && 'kept' in view ? queue.checks.find(entry => entry.entryId === view.kept) : undefined

  return (<>
    {/* The same banner, with the same words, as the open workspace with no signal (staff/App.tsx); "this device" on the EHR's site. */}
    <NoSignalBanner>{signal ? SIGNAL_BACK : hospital ? NO_SIGNAL_DEVICE_TEXT : undefined}</NoSignalBanner>
    <main className="hid-ehr hid-ehr-host min-h-dvh bg-canvas p-4"><ScreenLayers><div className="@container">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <BrandLogo className="h-7 w-auto self-start" />
        {keptEntry ? (
          <KeptHealthChecksPage entry={keptEntry} {...keptChecksProps(keptEntry, queue.entries, queue.checks)} onBack={() => setView('list')}
            onMoved={to => { setNote({ text: checksMovedText(to.input.fullName), localCommandId: to.localCommandId, moved: true }); setView('list') }} />
        ) : typeof view === 'object' && 'localCommandId' in view ? (
          <PendingHealthChecksPage facilityId={snapshot.facilityId} accountId={snapshot.actorId} knownFields={snapshot.screeningOffers ?? []}
            knownSensitiveTests={snapshot.sensitiveTests ?? []} onBack={() => setView('list')}
            onNext={person => { setSaved({ ...person, back: view }); setNote(null); setView('new') }}
            registration={{ localCommandId: view.localCommandId, temporaryPatientId: view.temporaryPatientId, name: view.input.fullName, ageYears: view.input.ageYears,
              sex: view.input.sex, campaignId: view.input.campaignId }} />
        ) : view === 'new' ? (
          <OutreachNew facilityId={snapshot.facilityId} accountId={snapshot.actorId} showCampaign campaigns={campaigns} campaignsUnread={campaignsUnread} attempt={attempt} group={group} offline
            healthChecksServed={snapshot.healthChecksServed} saved={saved} onBackToSaved={saved && (() => setView(saved.back))} onBack={() => setView('list')} onSending={() => setNote(null)} onCreated={() => setView('list')} />
        ) : (
          <DeptPage title="Outreach" description={`${snapshot.facilityName}${snapshot.displayName ? ` · ${snapshot.displayName}` : ''}`}
            primaryAction={<Button variant="primary" icon={UserPlus} onClick={() => { setSaved(undefined); setView('new') }}>New registration</Button>}>
            <div className="flex flex-col gap-6">
              <OutreachClearedNote cleared={queue.cleared} onRead={queue.dismissCleared} />
              {/* A New registration left with "Keep it for later", or kept for a reload: the way back to it. */}
              <ContinueRegistration accountId={snapshot.actorId} facilityId={snapshot.facilityId} where="tab" onContinue={() => { setSaved(undefined); setView('new') }} />
              {note?.moved ? <Alert intent="success" title="Health checks moved">{note.text}</Alert>
                : note ? <Alert intent="warning" title="Saved on this device">{note.text}</Alert> : null}
              {note && !note.moved && noted && addChecks ? <Button className="self-start" onClick={() => addChecks(noted)}>Add health checks</Button> : null}
              <OutreachQueuePanel entries={queue.entries} durable={queue.durable && queue.checksDurable} syncing={false} offline onSync={() => undefined}
                onDiscard={id => void queue.discard(id)} checks={queue.checks} onAddChecks={addChecks} onDiscardChecks={id => void queue.discardChecks(id)}
                onShowChecks={entry => setView({ kept: entry.entryId })} sensitive={queue.sensitive} showResults={showKeptResults} />
              {queue.entries.length === 0 && queue.checks.length === 0 && queue.sensitive.length === 0 ? <p className="m-0 text-body text-ink-2">Nothing is waiting on this device.</p> : null}
              <section aria-labelledby="outreach-offline-needs-heading">
                <Card>
                  <CardHeader as="h2" icon={CloudOff} iconTone="warn" title="Needs signal" titleId="outreach-offline-needs-heading"
                    description={hospital ? NEEDS_SIGNAL_EHR : NEEDS_SIGNAL} />
                </Card>
              </section>
              {hospital && onSignOut ? (
                <div className="flex flex-col items-start gap-2">
                  <p className="m-0 text-body text-ink-2">{SIGN_OUT_DEVICE_TEXT}</p>
                  <Button icon={LogOut} onClick={onSignOut}>Sign out of this device</Button>
                </div>
              ) : null}
            </div>
          </DeptPage>
        )}
      </div>
    </div></ScreenLayers></main>
  </>)
}

/** Whether Health ID answers again: asked as the browser says it is online, and every SIGNAL_CHECK_MS while shown. */
function useSignalBack(): boolean {
  const [back, setBack] = useState(false)
  useEffect(() => {
    let stopped = false
    let asking = false
    const ask = async () => {
      if (stopped || asking || navigator.onLine === false || document.visibilityState === 'hidden') return
      asking = true
      try {
        await staffApi.session()
        if (!stopped) setBack(true)
      } catch (caught) {
        // An answer about the session (signed out, say) means there is signal. No answer at all means "No signal" mode
        // stays. On Outreach's own site so do a read that timed out and Health ID unavailable just now (408, 429, 5xx, a
        // gateway page), where the start would only open it again. On the hospital EHR's site only no connection at all
        // keeps it: a read that timed out, like a 5xx, is signal there, and the start says "Session unavailable" with
        // Try again (staff/App.tsx refresh), while what is kept stays on the device.
        const stays = offlineShellSite(window.location.hostname) === 'ehr'
          ? noConnectionAtAll(caught)
          : noConnection(caught) || healthIdUnavailable(caught)
        if (!stopped && !stays) setBack(true)
      } finally {
        asking = false
      }
    }
    const online = () => { void ask() }
    window.addEventListener('online', online)
    const timer = window.setInterval(online, SIGNAL_CHECK_MS)
    return () => {
      stopped = true
      window.removeEventListener('online', online)
      window.clearInterval(timer)
    }
  }, [])
  return back
}

export default OfflineOutreach
