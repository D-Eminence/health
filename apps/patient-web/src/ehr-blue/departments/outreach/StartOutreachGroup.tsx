import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { EhrInput, EhrSelect } from '@hid/ui/ehr'
import { FormActions, FormPage, Step } from '../../../kasuwa/parts'
import { Alert, Button, buttonClass } from '../../../kasuwa/ui'
import { staffApi, type OutreachGroupDetails } from '../../../staff/api'
import { useStaff } from '../../../staff/App'
import { OUTREACH_TERMS_PATH, PRODUCT_SITE_NAMES, startOutreachGroupHere, startOutreachGroupHref } from '../../../productHostname'
import { ORGANISER_TERMS_SUMMARY, ORGANISER_TERMS_VERSION, organiserTermsAheadOfPage } from '../../../outreachTerms'
import { GROUP_DETAILS_INVALID, isOutreachProblem, outreachProblemText, SIGNUP_CLOSED, signupClosed, TERMS_CHANGED } from '../../../outreachProblems'
import { OUTREACH_ACCESS_ENDED } from '../../../staff/outreachAccess'
import { GROUP_NAME_HINT, groupDetailsProblems } from '../../../outreachGroupDetails'
import { loginOpensSite, siteElsewhere, siteHref, startOutreachGroupRunsHere } from '../../../productSites'
import { outreachWorkKept } from './offlineQueue'
import { OutreachClearedNote } from './OutreachClearedNote'
import { clearedFor, forgetCleared, type ClearedCounts } from './tabMemory'
import { controlProps, ErrorBox, OutreachField } from './outreachParts'

type Field = 'groupName' | 'phone' | 'registrationNumber' | 'terms'
const FAILED = 'Your outreach group could not be started. Please try again.'
/** To a login in no facility and no group: a new one, or a helper whose group ended their access (the session tells no more). */
const NOT_IN_A_GROUP = 'If you were helping a group, its organiser may have ended your access. Ask them to invite you again.'
const OWN_GROUP_ONLY = 'You only need this page to start a group of your own.'

/**
 * "Start an outreach group" (owner decision 5 of 11 November 2026): someone who already has a Health ID staff login,
 * such as a hospital worker, starts their own outreach group with the same login. They become its organiser, at the
 * group's own new facility, and keep every role they have at their hospital; Switch facility moves between them. As
 * with any new group, Health ID does not check it first (decision Q38): its campaigns can open at once. Identity decides
 * it all; closed while the switch is off.
 */
export function StartOutreachGroup() {
  const { state, selectFacility, refresh } = useStaff()
  const navigate = useNavigate()
  const [open, setOpen] = useState<boolean | null>(null)
  // Identity accepts newer terms than the ones this page shows: nothing is sent until the page is reloaded.
  const [termsChanged, setTermsChanged] = useState(false)
  const [details, setDetails] = useState<OutreachGroupDetails>({ groupName: '', kind: 'group', registrationNumber: '', phone: '' })
  const [accepted, setAccepted] = useState(false)
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState<string | null>(null)
  // Health ID Outreach runs this page (Q88): elsewhere a new group could never be opened, so this page points there.
  // Except on Health ID EHR for a login Health ID Outreach refuses (Q97: a doctor, clinician, nurse or receptionist): the
  // form runs here, so the same login can still start its own group (decision 5), and the group then opens there.
  const outreachHere = startOutreachGroupHere(window.location.hostname)
  const here = startOutreachGroupRunsHere(window.location.hostname, state.status === 'ready' ? state.session.actor.products : undefined)
  const outreachSite = outreachHere ? null : siteElsewhere('outreach')

  // Work of theirs still waits on this phone, for a group they are not in any more: that is said, and what becomes of it.
  const helper = state.status === 'ready' && state.session.actor.facilities.length === 0 ? state.session.actor.id : null
  const [workWaits, setWorkWaits] = useState(false)
  // What went from this phone past its 14 days, until it is read: nowhere else would tell them.
  const [cleared, setCleared] = useState<ClearedCounts | null>(null)
  useEffect(() => {
    if (!helper) return
    let active = true
    const look = () => void outreachWorkKept(helper).then(kept => { if (active) { setWorkWaits(kept === true); setCleared(clearedFor(helper)) } })
    look()
    // One being saved as the access ended may be kept a moment after.
    const timer = window.setInterval(look, 5_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [helper])

  // Fails safe: the form shows only once Identity says it is open.
  useEffect(() => {
    if (!here) return
    let active = true
    staffApi.outreachGroupAvailability().then(answer => {
      if (!active) return
      if (answer?.open === true && typeof answer.termsVersion === 'string' && answer.termsVersion
        && organiserTermsAheadOfPage(answer.termsVersion)) setTermsChanged(true)
      setOpen(answer?.open === true)
    }, () => { if (active) setOpen(false) })
    return () => { active = false }
  }, [here])

  if (state.status !== 'ready') return null
  // Started (or starting) on Health ID EHR: the session read again now lists Health ID Outreach (the new group's site), so
  // the page that ran the form stays on it, and says what was done.
  const runsHere = here || busy || started !== null
  if (!runsHere && !loginOpensSite('outreach', state.session.actor.products)) {
    // Each staff site for its own job (Q97): this login is refused on Health ID Outreach, so no link goes there. Only on a
    // single product's site (Lab, Pharmacy, Migrate), which opens this page in no menu: on Health ID EHR the form runs.
    return <FormPage title="Start an outreach group" description={`Outreach groups are run on ${PRODUCT_SITE_NAMES.outreach}, `
      + `and this login isn’t set up for ${PRODUCT_SITE_NAMES.outreach}. Your work here stays exactly as it is.`}>{null}</FormPage>
  }
  if (!runsHere) {
    return <FormPage title="Start an outreach group" description={`Outreach groups are run on ${PRODUCT_SITE_NAMES.outreach}. `
      + 'Sign in there with the same login to start yours. Your work here stays exactly as it is.'}>
      <FormActions sticky={false} align="start">
        <a className={buttonClass({ variant: 'primary' })} href={startOutreachGroupHref(window.location.hostname)}>
          Go to {PRODUCT_SITE_NAMES.outreach}</a>
      </FormActions>
    </FormPage>
  }
  // No facility or outreach group yet (owner's answer to Q88): this is the only page the login opens, on outreach.
  const accountOnly = state.session.actor.facilities.length === 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    const found: Partial<Record<Field, string>> = { ...groupDetailsProblems(details) }
    if (!accepted) found.terms = 'Tick the box to accept the organiser terms.'
    setProblems(found)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      const registration = details.registrationNumber?.replace(/\s+/g, '').toUpperCase()
      const answer = await staffApi.startOutreachGroup({ groupName: details.groupName.trim(), kind: details.kind, phone: details.phone.trim(),
        ...(registration ? { registrationNumber: registration } : {}), termsVersion: ORGANISER_TERMS_VERSION, acceptTerms: true })
      // Open the new group: its membership is new, so the session is read again first. A login with no facility before
      // (account only) chooses the group straight away: that answer carries the new membership, and reading the session
      // first would open the workspace around this page before the group is chosen.
      let switched = false
      try {
        if (!accountOnly) await refresh()
        // Chosen here only on Health ID Outreach (and hosts with no product). On Health ID EHR (Q97) the group's
        // membership fits Health ID Outreach only, so it opens there, not here.
        if (outreachHere) switched = await selectFacility(answer.facilityId)
      } catch { /* said below: the group exists, and Switch facility opens it */ }
      if (switched) navigate('/provider/outreach')
      else setStarted(details.groupName.trim())
    } catch (caught) {
      if (signupClosed(caught)) setOpen(false)
      else if (isOutreachProblem(caught, 'OUTREACH_ORGANISER_TERMS_REQUIRED')) { setAccepted(false); setTermsChanged(true) }
      else if (isOutreachProblem(caught, 'OUTREACH_ORGANISER_SIGNUP_INVALID')) setError(GROUP_DETAILS_INVALID)
      else setError(outreachProblemText(caught, FAILED))
    } finally {
      setBusy(false)
    }
  }

  const description = accountOnly
    ? 'Run outreach events with your own volunteer group, using the login you already have. You become its organiser.'
    : !outreachHere
      ? 'Run outreach events with your own volunteer group, using the login you already have. You become its organiser, and '
        + `the group runs on ${PRODUCT_SITE_NAMES.outreach}. Your hospital work here stays exactly as it is.`
      : 'Run outreach events with your own volunteer group, using the login you already have. Your hospital '
        + 'work stays exactly as it is: use Switch facility to move between them.'
  // The same page opens for a helper whose group ended their access: said, or they would take it for the way back in.
  const noGroup = accountOnly ? <><Alert intent={workWaits ? 'warning' : 'info'} title="You aren’t in an outreach group"
    live={false}>{workWaits ? OUTREACH_ACCESS_ENDED : NOT_IN_A_GROUP} {OWN_GROUP_ONLY}</Alert>
    <OutreachClearedNote cleared={cleared} onRead={() => { forgetCleared(state.session.actor.id); setCleared(null) }} /></> : null
  if (open === null) return <FormPage title="Start an outreach group" description={description}>{noGroup}<p role="status">Checking that this is open…</p></FormPage>
  if (!open) {
    return <FormPage title="Start an outreach group" description={description}>
      {noGroup}
      <Alert intent="info" title="Not open yet">{SIGNUP_CLOSED}</Alert>
    </FormPage>
  }
  if (termsChanged) {
    return <FormPage title="Start an outreach group" description={description}>
      {noGroup}
      <Alert intent="info" title="The terms have changed">{TERMS_CHANGED}</Alert>
      <FormActions sticky={false} align="start"><Button variant="primary" onClick={() => window.location.reload()}>Reload the page</Button></FormActions>
    </FormPage>
  }
  if (started) {
    // With no facility before, the session is read again to open the group (the workspace then opens around it).
    if (accountOnly) {
      return <FormPage title="Your outreach group is ready" description={`You are the organiser of ${started}.`}>
        <Alert intent="success" title="Group started">Open {started}, then create its first campaign and invite your team.</Alert>
        <FormActions sticky={false} align="start"><Button variant="primary"
          onClick={() => { void refresh().then(() => navigate('/provider/outreach'), () => undefined) }}>Open my outreach group</Button></FormActions>
      </FormPage>
    }
    if (!outreachHere) {
      // Started on Health ID EHR (Q97): the group opens on Health ID Outreach, where this login now signs in with it.
      return <FormPage title="Your outreach group is ready" description={`You are the organiser of ${started}.`}>
        <Alert intent="success" title="Group started">Your group runs on {PRODUCT_SITE_NAMES.outreach}. Sign in there with this
          same login to open {started}, then create its first campaign and invite your team. Your work here stays exactly as
          it is.</Alert>
        {outreachSite ? <FormActions sticky={false} align="start">
          <a className={buttonClass({ variant: 'primary' })} href={siteHref(outreachSite)}>Go to {PRODUCT_SITE_NAMES.outreach}</a>
        </FormActions> : null}
      </FormPage>
    }
    return <FormPage title="Your outreach group is ready" description={`You are the organiser of ${started}.`}>
      <Alert intent="success" title="Group started">Use Switch facility to open {started}, then create its first campaign and
        invite your team.</Alert>
      <FormActions sticky={false} align="start"><Button variant="primary" onClick={() => navigate('/provider/institutions')}>Switch facility</Button></FormActions>
    </FormPage>
  }

  return (
    <FormPage title="Start an outreach group" description={description}>
      {noGroup}
      <form className="flex flex-col gap-4" noValidate onSubmit={event => void submit(event)}>
        <p className="m-0 text-caption text-ink-3">Fields marked * are required.</p>
        <Step n={1} title="Your group">
          <OutreachField id="start-group-name" label="Group name" required error={problems.groupName}
            hint={GROUP_NAME_HINT}>
            <EhrInput maxLength={120} autoComplete="organization" value={details.groupName}
              onChange={event => setDetails(previous => ({ ...previous, groupName: event.target.value }))}
              {...controlProps('start-group-name', problems.groupName, true)} />
          </OutreachField>
          <OutreachField id="start-group-kind" label="Who is running it" required>
            <EhrSelect value={details.kind} onChange={event => setDetails(previous => ({ ...previous, kind: event.target.value as 'individual' | 'group' }))}
              {...controlProps('start-group-kind', undefined)}>
              <option value="group">A group, NGO or community organisation</option>
              <option value="individual">Just me, as a volunteer</option>
            </EhrSelect>
          </OutreachField>
          <OutreachField id="start-group-phone" label="Phone number" required error={problems.phone}
            hint="Health ID may call this number if there is a problem with your group.">
            <EhrInput type="tel" inputMode="tel" maxLength={32} autoComplete="tel" value={details.phone}
              onChange={event => setDetails(previous => ({ ...previous, phone: event.target.value }))}
              {...controlProps('start-group-phone', problems.phone, true)} />
          </OutreachField>
          <OutreachField id="start-group-registration" label="CAC or IT number" error={problems.registrationNumber}
            hint="If your group is registered. You can leave this empty.">
            <EhrInput maxLength={22} autoComplete="off" spellCheck={false} value={details.registrationNumber ?? ''}
              onChange={event => setDetails(previous => ({ ...previous, registrationNumber: event.target.value }))}
              {...controlProps('start-group-registration', problems.registrationNumber, true)} />
          </OutreachField>
        </Step>
        <Step n={2} title="Organiser terms">
          <ul className="m-0 pl-5 text-body text-ink-2">{ORGANISER_TERMS_SUMMARY.map(point => <li key={point}>{point}</li>)}</ul>
          <p className="m-0 text-body"><Link to={OUTREACH_TERMS_PATH} target="_blank" rel="noopener">Read the full organiser terms</Link> (opens in a new tab).</p>
          <label className="flex items-start gap-2" htmlFor="start-group-terms">
            <input id="start-group-terms" type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}
              aria-invalid={problems.terms ? true : undefined} aria-describedby={problems.terms ? 'start-group-terms-error' : undefined} />
            <span>I have read and accept the organiser terms for my group.</span>
          </label>
          {problems.terms ? <p id="start-group-terms-error" className="hid-ehr-error">{problems.terms}</p> : null}
        </Step>
        <ErrorBox message={error} />
        <FormActions>
          <Button type="submit" variant="primary" size="lg" className="hid-ehr-dept-outreach-unavailable" aria-busy={busy || undefined}
            aria-disabled={busy || undefined}>{busy ? 'Starting…' : 'Start my outreach group'}</Button>
        </FormActions>
      </form>
    </FormPage>
  )
}
