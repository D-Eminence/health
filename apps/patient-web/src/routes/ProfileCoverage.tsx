import { useRef, useState, type FormEvent } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { useSession } from '../session'
import { describedBy } from '../authSteps'
import { ADDRESS_LIMIT, COVERAGE_TEXT_LIMIT, NHIA_NUMBER_LIMIT, NHIA_NUMBER_PATTERN, oneLine, sentText, type ProfileDetails } from '../profileParity'
import { HospitalPicker } from './enrollment/HospitalPicker'
import { useActionFocus, useRetryFocus } from './actionFocus'
import { ItemName } from '../ItemName'
import { ProfileSection } from './ProfileSection'
import { Button, Field, Input, Textarea } from '../kasuwa/ui'
import { LoadingRows } from '../kasuwa/parts'
import { WORDS } from '../copy'
import { LoadProblem, Problem, Saved } from './profileParts'

const CHECK_DETAILS = 'Check the details you entered and try again.'

/** A profile resource as usePatientResource gives it: null data is "not served" (404) once it has loaded. */
export interface ProfileResource<T> {
  data: T | null
  loading: boolean
  error: string | null
  reload: () => Promise<void>
  replace: (value: T) => void
}

const CONFLICT = 'These details were changed somewhere else, so yours weren’t saved. '
  + 'The latest is shown now. Make your change again.'

/**
 * "Insurance & hospital" (once "Coverage") on the profile (hid-1.0 parity B3): the hospital the patient uses now, with the sign-up's hospital
 * suggestions, and their HMO's name as free text, as hid-1.0 had them. Saved against the version read. Not shown where
 * Identity does not serve them (404). Where the profile says they are served (`expected`: it sends the 0094 fields, as
 * the completion's check reads them), the section holds its place while it is first read, saying it is loading
 * (PPS-06), so the sections under it do not jump down when it comes; a 404 then removes it.
 */
export function CoverageCard({ resource, expected = false }: { resource: ProfileResource<ProfileDetails | null>; expected?: boolean }) {
  const shown = useShownOnceServed(resource)
  const firstRead = resource.loading && resource.data === null && resource.error === null
  return shown || (expected && firstRead) ? <CoverageForm resource={resource} /> : null
}

/**
 * Whether a profile section is shown: once its read answered or failed, and while it reads again after that ('Try
 * again' among them, so the section and its focus stay); not while it is first read, nor where it is not served.
 */
export function useShownOnceServed(resource: Pick<ProfileResource<unknown>, 'data' | 'error' | 'loading'>): boolean {
  const answered = resource.data !== null || resource.error !== null
  const [seen, setSeen] = useState(answered)
  if (answered && !seen) setSeen(true)
  return answered || (seen && resource.loading)
}

function CoverageForm({ resource }: { resource: ProfileResource<ProfileDetails | null> }) {
  const { api } = useSession()
  const saved = resource.data
  const [hospital, setHospital] = useState(saved?.hospitalCurrentlyUsing ?? '')
  const [hmo, setHmo] = useState(saved?.hmoName ?? '')
  // Shown and sent only once Identity serves them (BACKEND-NEEDS.md §4).
  const nhiaServed = saved?.nhiaNumber !== undefined, addressServed = saved?.residentialAddress !== undefined
  const [nhia, setNhia] = useState(saved?.nhiaNumber ?? '')
  const [address, setAddress] = useState(saved?.residentialAddress ?? '')
  const nhiaWrong = nhia.trim() !== '' && !NHIA_NUMBER_PATTERN.test(nhia.trim())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useActionFocus()
  const retryFocus = useRetryFocus(heading)
  const differs = (row: ProfileDetails | null) => row !== null && (sentText(hospital) !== row.hospitalCurrentlyUsing || sentText(hmo) !== row.hmoName
    || (row.nhiaNumber !== undefined && sentText(nhia) !== row.nhiaNumber)
    || (row.residentialAddress !== undefined && sentText(address) !== row.residentialAddress))
  const changed = differs(saved)
  // A new reading starts the fields again from what is saved: after a save, after a refused one (another version), or
  // as the page reads again; changes typed meanwhile are kept unless the details were saved somewhere else.
  const [basis, setBasis] = useState(saved)
  if (saved !== basis) {
    setBasis(saved)
    if (!differs(basis) || saved?.rowVersion !== basis?.rowVersion) {
      setHospital(saved?.hospitalCurrentlyUsing ?? ''); setHmo(saved?.hmoName ?? '')
      setNhia(saved?.nhiaNumber ?? ''); setAddress(saved?.residentialAddress ?? '')
    }
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!saved || busy || !changed) return
    if (nhiaServed && nhiaWrong) { document.getElementById('coverage-nhia')?.focus(); return }
    setBusy(true); setError(null); setNotice(null)
    try {
      const answer = await api.saveProfileDetails({
        hospitalCurrentlyUsing: sentText(hospital), hmoName: sentText(hmo),
        ...(nhiaServed ? { nhiaNumber: sentText(nhia) } : {}),
        ...(addressServed ? { residentialAddress: sentText(address) } : {}),
        expectedVersion: saved.rowVersion,
      })
      resource.replace(answer)
      setNotice('Saved.')
      focusAfter(() => document.getElementById('coverage-heading'))
    } catch (cause) {
      if (isHidApiError(cause) && cause.code === 'VERSION_CONFLICT') {
        setError(CONFLICT)
        await resource.reload()
        focusAfter(() => document.getElementById('coverage-heading'))
        return
      }
      setError(plainErrorText(cause, 'Couldn’t save. Try again.', { statuses: { 400: CHECK_DETAILS, 422: CHECK_DETAILS } }))
      focusAfter(() => document.getElementById('coverage-hospital'))
    } finally { setBusy(false) }
  }

  // A read that failed, or one still out, is said in the heading too: the card is not seen while it is closed. Only what
  // is already on screen is busy as it is read again: a first read's status is not inside a busy region.
  const reading = resource.loading && !saved && !resource.error
  return <ProfileSection id="coverage" title={saved?.residentialAddress !== undefined ? 'Address, insurance & hospital' : WORDS.insurance} state={resource.error ? 'Could not load' : reading ? 'Loading…' : null}
    busy={resource.loading && saved !== null} headingRef={heading} headingId="coverage-heading">
    {resource.error && <LoadProblem what="these details" error={resource.error} buttonRef={retryFocus.button}
      onRetry={() => retryFocus.retry(resource.reload)} name={<ItemName>loading your insurance and hospital</ItemName>} />}
    {reading && <div className="-mx-5"><LoadingRows rows={1} label="Loading your insurance and hospital" /></div>}
    <Saved>{notice}</Saved>
    {saved && <form className="flex flex-col gap-4" onSubmit={event => void save(event)}>
      <Field label="Hospital you use now" htmlFor="coverage-hospital" hintId="coverage-hospital-hint" hint="Start typing, then pick it from the list.">
        <HospitalPicker id="coverage-hospital" value={hospital} maxLength={COVERAGE_TEXT_LIMIT}
          onChange={value => { setHospital(oneLine(value).slice(0, COVERAGE_TEXT_LIMIT)); setNotice(null) }}
          describedBy={describedBy('coverage-hospital-hint', error && 'coverage-error')} />
      </Field>
      <Field label="HMO (health insurance)" htmlFor="coverage-hmo" optional hintId="coverage-hmo-hint" hint="Leave empty if you have none.">
        <Input id="coverage-hmo" autoComplete="off" maxLength={COVERAGE_TEXT_LIMIT} value={hmo}
          onChange={event => { setHmo(oneLine(event.target.value).slice(0, COVERAGE_TEXT_LIMIT)); setNotice(null) }}
          aria-describedby={describedBy('coverage-hmo-hint', error && 'coverage-error')} />
      </Field>
      {nhiaServed && <Field label="NHIA number" htmlFor="coverage-nhia" optional hintId="coverage-nhia-hint"
        hint="Your National Health Insurance Authority number, if you have one." errorId="coverage-nhia-error"
        error={nhiaWrong ? 'Check your NHIA number. Use letters, numbers, spaces, “/” or “-”.' : undefined}>
        <Input id="coverage-nhia" autoComplete="off" maxLength={NHIA_NUMBER_LIMIT} value={nhia} aria-invalid={nhiaWrong || undefined}
          onChange={event => { setNhia(oneLine(event.target.value).slice(0, NHIA_NUMBER_LIMIT)); setNotice(null) }}
          aria-describedby={describedBy('coverage-nhia-hint', nhiaWrong && 'coverage-nhia-error', error && 'coverage-error')} />
      </Field>}
      {addressServed && <Field label="Home address" htmlFor="coverage-address" optional hintId="coverage-address-hint"
        hint="Kept private. Shown only to a healthcare facility you approve, or one that opens your records in an emergency.">
        <Textarea id="coverage-address" rows={2} autoComplete="street-address" maxLength={ADDRESS_LIMIT} value={address}
          onChange={event => { setAddress(event.target.value.slice(0, ADDRESS_LIMIT)); setNotice(null) }}
          aria-describedby={describedBy('coverage-address-hint', error && 'coverage-error')} />
      </Field>}
      {error && <Problem id="coverage-error">{error}</Problem>}
      <Button type="submit" variant="primary" className="self-start" loading={busy} disabled={busy || !changed}>{busy ? 'Saving…' : 'Save'}</Button>
    </form>}
  </ProfileSection>
}
