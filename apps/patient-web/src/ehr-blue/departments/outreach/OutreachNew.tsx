import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MutableRefObject } from 'react'
import { isHidApiError, isStoppedRequest } from '@hid/http'
import { EhrInput, EhrSelect, EhrTextarea } from '@hid/ui/ehr'
import { FormActions, FormPage, Step } from '../../../kasuwa/parts'
import { Alert, Button } from '../../../kasuwa/ui'
import { Modal } from '../../../kasuwa/interactive'
import { staffApi, type OutreachCampaign, type OutreachCase, type OutreachCaseInput, type OutreachConsentLanguage, type OutreachConsentMethod } from '../../../staff/api'
import { CONSENT_LANGUAGES, CONSENT_METHODS, OUTREACH_NOTES_LIMIT, REGISTRATION_NOTICE_VERSION, registrationNotice } from '../../../outreachTerms'
import { isOutreachProblem, outreachProblemText } from '../../../outreachProblems'
import { sessionWait, waitReason, waitsForNetwork, waitsForSignIn, type PendingRegistration, type SessionWait, type WaitReason } from './offlineQueue'
import { useFocusById } from '../../../staff/focus'
import { SAME_AS_LAST } from './CheckRow'
import { NEXT_TAP_AFTER_MS } from './HealthChecks'
import { carriedRegistration, carriedRegistrationUntil, forgetCarriedRegistration, personRegistered, type CarriedRegistration, type SavedPerson } from './nextPerson'
import { keepNewRegistration, newRegistrationToContinue, type NewRegistrationDraft, type NewRegistrationPlace } from './tabMemory'
import { useLeaveGuard, type LeaveGuard } from './outreachHistory'
import { errorText } from '../parts/errors'
import { SENSITIVE_NOT_HERE } from './screening'
import {
  AGE_RANGE, AT_LEAST_THREE, campaignRefusedText, COMPLETE_FIELD, controlProps, CREATE_FAILED, ErrorBox, OutreachField, outreachPhoneAccepted,
  PHONE_FORMAT, PHONE_HINT, RETRY_NOTE, type CampaignsUnread, type FieldErrors,
} from './outreachParts'

/**
 * Outreach's refusals of the campaign a case names (outreach.service.ts assertCampaignAcceptsRegistration and the
 * campaign routes), by status and code. A 500 is never one of them: since backend 0110 (hid-system#181), live in production,
 * a 500 is a real fault (the case may have been saved and only its answer lost), so it is said as any other failure and
 * retried as the same command; saving again without the campaign would send a new command and could register the
 * same person twice.
 */
const CAMPAIGN_REFUSALS: ReadonlyArray<readonly [number, string]> = [
  [403, 'OUTREACH_CAMPAIGN_ACCESS_DENIED'],
  [409, 'OUTREACH_CAMPAIGN_NOT_ACCEPTING_REGISTRATIONS'],
  [409, 'OUTREACH_CAMPAIGN_CLOSED'],
  [409, 'OUTREACH_CAMPAIGN_NOT_STARTED'],
  [404, 'OUTREACH_CAMPAIGN_NOT_FOUND'],
]
function campaignRefused(caught: unknown): boolean {
  if (!isHidApiError(caught)) return false
  return CAMPAIGN_REFUSALS.some(([status, code]) => caught.status === status && caught.code === code)
}

/** "No signal" mode, when this device could not keep the registration. */
const KEEP_FAILED = 'This registration couldn’t be saved on this device. Try again.'

const CAMPAIGN_FIELD = 'outreach-case-campaign'
const CAMPAIGN_REFUSED_ID = 'outreach-case-campaign-refused'
const SAVE_ID = 'outreach-case-save'
const TOOK_OFF_ID = 'outreach-case-took-off'
/** The hour, or the day, of what came from the last person passed with the form open. */
export const CARRIED_TAKEN_OFF = 'What came from the last person was too long ago, so it was taken off. Check this form, then save.'

/**
 * The case last sent, with its command: its localCommandId (also its Idempotency-Key) and
 * temporary patient ID. Sending the same case again, after a lost answer or a refusal, sends
 * the same command, which Outreach answers with the case it made; a different case, or the
 * next one once this one is created, gets a new command. In memory only, kept by the page
 * so it outlives this form.
 */
export type CaseAttempt = { signature: string; command: { localCommandId: string; temporaryPatientId: string } } | null

/** Where the person lives ("Area, town or LGA"), as Outreach takes it (0118): up to 100 characters. */
const AREA_LIMIT = 100
/** A parent or guardian's name, as Outreach and the database take it: 2 to 120 characters. */
const GUARDIAN_NAME_LIMIT = 120
const UNDER_18_METHOD = 'This person is under 18. “How they agreed” must be “Their parent or guardian agreed for them”.'
const GUARDIAN_NAME_WITHOUT_GUARDIAN = 'You entered a parent or guardian’s name. “How they agreed” must then be “Their parent or guardian agreed for them”. If not, clear the name.'
/** An age entered as a whole number under 18. */
const isMinorAge = (age: string) => age !== '' && Number.isInteger(Number(age)) && Number(age) >= 0 && Number(age) < 18
/**
 * How the person agreed, for the age typed (Q76): a parent or guardian under 18, else what is shown, or the volunteer's
 * own choice when what is shown is nothing or the guardian the age chose before it was corrected.
 */
function consentMethodFor(ageText: string, current: OutreachConsentMethod | '', chosen: OutreachConsentMethod): OutreachConsentMethod | '' {
  if (isMinorAge(ageText)) return 'guardian'
  return current === '' || current === 'guardian' ? chosen : current
}

/**
 * Said at the top of the form when the registration this tab kept (tabMemory.ts) is put back after a reload: the person
 * may have gone meanwhile, so the volunteer checks it is them before saving.
 */
export const NEW_REGISTRATION_KEPT = 'The registration you were typing is back. Check it is still the same person, then save. To start again, press Cancel, then Discard.'
export const NOT_ACCEPTED = 'Health ID didn’t accept something saved on this device. See who and why under “Saved on this device” in the list.'
/** On the form "Next person" opened: the person before is saved, and where while their work waits for signal. */
export function savedPersonText({ name, where, medicines, noChecks, stuck }: SavedPerson): string {
  if (stuck) return `Not everything recorded for ${name} is in Health ID. Go back to see why.`
  return [`${name} is saved${where ? ` ${where}` : ''}.`, medicines ? `Medicines saved: ${medicines}.` : '', noChecks ? 'No health checks or medicines were saved for them.' : ''].filter(Boolean).join(' ')
}
/** Said in "Discard this registration?" about where a registration kept for later waits, by where it is kept. */
const KEPT_FOR_LATER: Readonly<Record<NewRegistrationPlace, string>> = {
  tab: 'Keep it for later to finish it from the list. It is kept in this tab for up to an hour.',
  memory: 'Keep it for later to finish it from the list. It is kept until this page is closed or reloaded, for up to an hour.',
}
/** Said too in "Discard this registration?" at a hospital when keeping this one for later puts aside one kept before. */
export const KEPT_REPLACES = 'Only one is kept: keeping this one deletes the registration you kept before.'
/** The form's fields kept for a reload, by their names. The language and how the person agreed are kept beside them. */
const KEPT_FIELDS = ['guardianName', 'fullName', 'sex', 'ageYears', 'phone', 'area', 'campaignId', 'operationalNotes'] as const
/** The fields only a volunteer types: with none of these, and nothing else changed, nothing is kept. */
const TYPED_FIELDS = ['guardianName', 'fullName', 'ageYears', 'phone', 'area', 'operationalNotes'] as const

/** The form's controls that are not boxes to type in or choose from: "Next" passes over them. */
const NOT_A_BOX = ['hidden', 'radio', 'checkbox', 'submit', 'button', 'reset', 'image', 'file']

/**
 * "Next" on a phone's keyboard (a one-line box with enterKeyHint="next") goes to the form's next box that can take focus,
 * as its name says: one not disabled (by itself or its fieldset) and shown. Without this, iPhone Safari sends it as
 * Enter, which would send a half-typed registration and stop at its errors. Touch screens only: on a computer's keyboard
 * Enter sends the form, as it does everywhere else.
 */
function nextOnEnter(event: KeyboardEvent<HTMLFormElement>) {
  const from = event.target
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(from instanceof HTMLInputElement) || from.getAttribute('enterkeyhint') !== 'next') return
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return
  const boxes = [...event.currentTarget.elements].filter((element): element is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
    (element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !NOT_A_BOX.includes(element.type)))
    && !element.matches(':disabled'))
  const at = boxes.indexOf(from)
  if (at < 0) return
  // A box that is not shown takes no focus: the one after it is tried. With none after it, Enter is left to the form.
  for (const next of boxes.slice(at + 1)) {
    next.focus()
    if (document.activeElement === next) {
      event.preventDefault()
      return
    }
  }
}

/**
 * The registration kept for this tab, as the form can use it: a language or a way of agreeing it does not offer (an
 * older version, or changed by hand) is left at the form's own default.
 */
function restoredDraft(kept: NewRegistrationDraft | null) {
  if (!kept) return null
  const fields: Partial<Record<(typeof KEPT_FIELDS)[number], string>> = {}
  for (const name of KEPT_FIELDS) if (kept.fields[name]) fields[name] = kept.fields[name]
  const language = CONSENT_LANGUAGES.find(option => option.value === kept.language)?.value ?? 'en'
  const chosenMethod = CONSENT_METHODS.find(option => option.value === kept.chosenMethod)?.value ?? 'verbal_read_aloud'
  return { fields, language, chosenMethod }
}

type CaseField = 'method' | 'guardian' | 'name' | 'age' | 'phone' | 'area' | 'campaign' | 'notes'
const FIELD_ORDER: readonly CaseField[] = ['method', 'guardian', 'name', 'age', 'phone', 'area', 'campaign', 'notes']
const FIELD_ID: Record<CaseField, string> = {
  method: 'outreach-consent-method-verbal_read_aloud', guardian: 'outreach-consent-guardian',
  name: 'outreach-case-name', age: 'outreach-case-age', phone: 'outreach-case-phone', area: 'outreach-case-area', campaign: 'outreach-case-campaign',
  notes: 'outreach-case-notes',
}

/**
 * The device's queue (offlineQueue.ts), at an outreach group and at a hospital's outreach team alike (owner, 14 Dec 2026:
 * "outreach ... suppose to work 100% offline"): it keeps each registration from before it is first sent until Health ID
 * takes it, so a reload while it is saving loses nothing, and one that can't be sent (no signal, or Health ID unavailable
 * just now) waits there and is sent again with the same command.
 */
export interface OutreachDeviceQueue {
  readonly queue: (entry: Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'>) => Promise<void>
  /**
   * Takes a registration off this device: Health ID took it (`created`, the case it made: health checks kept for it go
   * to that case), or refused it while the person is still here to correct it (health checks kept for it stay here).
   */
  readonly dequeue: (localCommandId: string, created?: OutreachCase) => Promise<void>
  /** Claims a registration for sending (offlineQueue.ts claimSend): null while another sender has it. */
  readonly claim: (localCommandId: string) => Promise<(() => void) | null>
  /** A registration was kept on this device, and why it could not be sent: the form is cleared for the next person. */
  readonly onQueued: (queued: {
    readonly fullName: string
    readonly localCommandId: string
    readonly reason: WaitReason | SessionWait
    /** Their age as entered: under 18, the sign-up shown meanwhile says a parent or guardian must agree. */
    readonly ageYears: number
  }) => void
}

/** At an outreach group (open sign-up on outreach.): the device's queue, and the group's name for the notice. */
export interface OutreachGroupForm extends OutreachDeviceQueue {
  readonly name: string
}

/** At an outreach group with no campaign to register in: its helpers are in every campaign it runs, so one has to be opened. */
export const NO_RUNNING_CAMPAIGN = 'Your group has no open campaign now. Ask your organiser to open one, then press Refresh on the list.'
/** On the form "Next person" opened from someone whose campaign has ended: said before anything is typed. */
export const WRITE_DOWN_FIRST = 'Write down what you have typed first.'
export const LAST_CAMPAIGN_ENDED = 'The last person’s campaign has ended, so nobody else can be registered in it.'
/** Why no campaign is listed, at an outreach group, when it isn't that the person is in none. */
const GROUP_CAMPAIGNS_UNREAD: Readonly<Record<CampaignsUnread, string>> = {
  loading: 'Your campaigns are still loading.',
  offline: 'Your campaigns couldn’t be loaded without signal. Open Outreach again once you have signal, and keep it open to register people offline.',
  failed: 'Your campaigns couldn’t be loaded. Go back to the list and press Refresh.',
}

/**
 * "New registration": a person met in the field, registered as a temporary case in three short steps (who they are,
 * how to reach them, the campaign and notes), on today's registration case request: the same fields, the same checks
 * before sending (CreateRegistrationCaseDto), and the same command for the same case. The case is then opened, with
 * its next step: linking it to a verified Health ID patient.
 */
export function OutreachNew({ facilityId, accountId, showCampaign, campaigns, campaignsUnread, attempt, group, keep, healthChecksServed = false, offline = false, resume = false, onBack, onSending, onCreated, leaveRef, saved, onBackToSaved, notAccepted, onOpenList = onBack }: {
  readonly facilityId: string
  /**
   * The signed-in account. With it, at an outreach group, what is typed is kept for this tab, account and facility
   * (tabMemory.ts), so a reload or a tab the phone closed in the background loses nothing: it is back when New
   * registration is opened again, until it is saved, discarded or an hour passes, and signing out removes it. At a
   * hospital, the half-typed form is not kept for the tab: only when the volunteer chooses "Keep it for later" as they
   * leave it, and then in the page's memory only (its saved registrations wait on this device through `keep`). Without
   * it, nothing is kept.
   */
  readonly accountId?: string
  /** Whether the membership reads campaigns, so a case may name one. */
  readonly showCampaign: boolean
  /** The campaigns a case may be registered under: active registration campaigns this membership belongs to. */
  readonly campaigns: readonly OutreachCampaign[]
  /** Set when the campaigns, or their members, are still being read or couldn't be: none listed then says why, never "not in one". */
  readonly campaignsUnread?: CampaignsUnread
  readonly attempt: MutableRefObject<CaseAttempt>
  /**
   * At an outreach group: the person's agreement comes first (the notice, its language, how they agreed, and a guardian
   * for anyone under 18), a campaign is required, notes keep no health check results (those go in Health checks) and never a sensitive
   * test result (HIV, hepatitis, syphilis, pregnancy: only in Sensitive tests), and a registration that could
   * not be sent waits on this device. Absent at a hospital, where the form is today's (its registrations wait on this
   * device through `keep`).
   */
  readonly group?: OutreachGroupForm
  /**
   * At a hospital's outreach team: the device's queue, as at an outreach group (a registration is kept on this device
   * before it is first sent, and waits there when it can't be), with the hospital's own form. Ignored with `group`, which
   * carries its own.
   */
  readonly keep?: OutreachDeviceQueue
  /**
   * Outreach serves 0118 (its registrations carry `hasScreening`): only then the area field and notes of
   * OUTREACH_NOTES_LIMIT characters; before it, no area and the earlier 280.
   */
  readonly healthChecksServed?: boolean
  /**
   * "No signal" mode (OfflineOutreach.tsx), at an outreach group: the session could not be read, so nothing is sent; the
   * registration is kept on this device at once, with its command, and sent once the session is read again.
   */
  readonly offline?: boolean
  /**
   * Opened by "Continue the registration you started" (ContinueRegistration): the registration kept for later goes back
   * on the form. At an outreach group it always does, as before (a reload loses nothing); at a hospital only this way,
   * so a plain New registration, for the next person, starts empty and leaves the one kept for later as it is.
   */
  readonly resume?: boolean
  readonly onBack: () => void
  /** Where the page asks, as the phone's Back is pressed, whether the form may be left (outreachHistory.ts). */
  readonly leaveRef?: MutableRefObject<LeaveGuard | null>
  /** A case is being sent: what the last one said no longer applies. */
  readonly onSending: () => void
  readonly onCreated: (created: OutreachCase) => void
  /** Opened with "Next person" from the person just saved: said at the top, with the way back to them. */
  readonly saved?: SavedPerson
  readonly onBackToSaved?: () => void
  /** Something kept on this device was not accepted: said here too, as "Next person" never passes the list. */
  readonly notAccepted?: boolean
  /** To the list itself, where the form was opened from somewhere else. */
  readonly onOpenList?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Where a registration is kept on this device: the group's queue, or the hospital outreach team's.
  const device: OutreachDeviceQueue | undefined = group ?? keep
  /** The campaign that refused the last case sent: the person can be saved without it. */
  const [refusedBy, setRefusedBy] = useState<{ readonly name: string | undefined } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [problems, setProblems] = useState<FieldErrors<CaseField>>({ errors: {}, seq: 0 })
  // A registration this tab kept, typed before a reload (or before the phone closed the tab in the background), read once
  // as the form opens: everything typed comes back, with the language and how the person agreed.
  const keeper = accountId
  const where: NewRegistrationPlace = group ? 'tab' : 'memory'
  // Whether this form holds the registration kept for later, so leaving it empty, saving it or discarding it deletes
  // that: always at an outreach group; at a hospital once continued, or once this one is kept for later instead.
  const owns = useRef(where === 'tab' || resume)
  const [continued] = useState(() => keeper && owns.current ? newRegistrationToContinue(keeper, facilityId, where) : null)
  const [keptDraft] = useState(() => restoredDraft(continued?.draft ?? null))
  // The campaign, area and language of the last person registered here (owner, 29 Dec 2026; nextPerson.ts), on a form that
  // puts nothing back: each as it came until it is changed. They are no typing of this person's: with nothing else typed
  // the form is still empty.
  const [startedWith] = useState<CarriedRegistration | null>(() => {
    const last = keeper && !continued ? carriedRegistration(keeper, facilityId) : null
    // Their campaign has ended, or is no longer this volunteer's: another event, so nothing of it is carried.
    return last?.campaignId && (saved?.campaignEnded || campaigns.length) && !campaigns.some(({ id }) => id === last.campaignId) ? null : last
  })
  const [asCame, setAsCame] = useState<CarriedRegistration>(startedWith ?? {})
  const [startedUntil] = useState(() => (startedWith && keeper ? carriedRegistrationUntil(keeper, facilityId) : 0))
  const [tookOff, setTookOff] = useState(false)
  const tookOffUnseen = useRef(false)
  const tookOffShown = useRef(0)
  // Sent with it once: it is this person's, and sent again as it was, so they are registered once.
  const tried = useRef(false)
  const startLanguage = (group && asCame.language) || 'en'
  // One the No-signal page kept in this tab, continued at a hospital with signal: from now on in the page's memory only.
  useEffect(() => {
    if (!keeper || !continued || continued.from === where) return
    keepNewRegistration(keeper, facilityId, continued.draft, Date.now(), where)
    keepNewRegistration(keeper, facilityId, null, Date.now(), continued.from)
  }, [])
  const keptAge = (keptDraft?.fields.ageYears ?? '').trim()
  const [keptNote, setKeptNote] = useState(keptDraft ? NEW_REGISTRATION_KEPT : '')
  // The fields kept and not yet put back on the form: a campaign waits for the campaigns to be listed, the area for
  // Outreach to be known to take one. Typed over (or chosen again), a field's kept value goes.
  const unplaced = useRef<Partial<Record<string, string>>>({ ...keptDraft?.fields,
    ...(startedWith?.campaignId ? { campaignId: startedWith.campaignId } : {}), ...(startedWith?.area ? { area: startedWith.area } : {}) })
  const [language, setLanguage] = useState<OutreachConsentLanguage>(keptDraft?.language ?? startLanguage)
  // Read aloud is chosen by default (Q76); a guardian is chosen for an age under 18, and the volunteer's own choice
  // (a guardian too, for an adult a guardian agreed for) comes back if the age is corrected to 18 or over. A registration
  // kept for a reload comes back the same way: the volunteer's choice, or a guardian for the age kept if under 18.
  const [shownMethod, setMethod] = useState<OutreachConsentMethod | ''>(() => keptDraft ? consentMethodFor(keptAge, '', keptDraft.chosenMethod) : 'verbal_read_aloud')
  const chosenMethod = useRef<OutreachConsentMethod>(keptDraft?.chosenMethod ?? 'verbal_read_aloud')
  /** How the person agreed, for the age typed: a guardian under 18, else what the volunteer chose. */
  const methodForAge = (ageText: string, current: OutreachConsentMethod | ''): OutreachConsentMethod | '' => consentMethodFor(ageText, current, chosenMethod.current)
  // Under 18, only a parent or guardian can agree (as Outreach and the database check), so that is the only choice.
  const [minorAge, setMinorAge] = useState(() => isMinorAge(keptAge))
  const [notesLength, setNotesLength] = useState(keptDraft?.fields.operationalNotes?.length ?? 0)
  const focus = useFocusById()
  const groupNotesLimit = healthChecksServed ? OUTREACH_NOTES_LIMIT : 280
  const notesLimit = group ? groupNotesLimit : 2000

  // The fields kept for a reload are put back on the form before it is shown, each as soon as it can be: a campaign once
  // it is listed, the area once its field is shown.
  useLayoutEffect(() => {
    const element = formRef.current
    if (!element) return
    for (const [name, value] of Object.entries(unplaced.current)) {
      const control = element.elements.namedItem(name)
      if (value === undefined) continue
      if (control instanceof HTMLSelectElement) {
        if (![...control.options].some(option => option.value === value)) continue
        control.value = value
      } else if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
        control.value = value
      } else {
        continue
      }
      delete unplaced.current[name]
    }
  })

  /** Keeps `draft` where this form keeps one (tabMemory.ts); null forgets what was kept. */
  function keepDraft(draft: NewRegistrationDraft | null) {
    if (!keeper || !draft && !owns.current) return
    keepNewRegistration(keeper, facilityId, draft, Date.now(), where)
    if (!draft) return
    owns.current = true
    // Only one is kept: at a hospital, one its No-signal page kept in this tab goes once another is kept for later.
    if (where === 'memory') keepNewRegistration(keeper, facilityId, null, Date.now(), 'tab')
  }

  /** What is on the form now, as kept for later; null when nothing was typed or chosen. */
  // Whether something is typed, for the way back to the list beside a campaign that has ended (keepTyped).
  const [typed, setTyped] = useState(false)
  function typedDraft(): NewRegistrationDraft | null {
    const element = formRef.current
    if (!element) return null
    const form = new FormData(element)
    const fields: Record<string, string> = {}
    for (const name of KEPT_FIELDS) {
      const value = String(form.get(name) ?? '') || unplaced.current[name] || ''
      if (value) fields[name] = value
    }
    const typed = TYPED_FIELDS.some(name => fields[name]?.trim() && !(name === 'area' && fields.area === asCame.area)) || (fields.sex !== undefined && fields.sex !== 'unknown')
      || language !== startLanguage || chosenMethod.current !== 'verbal_read_aloud'
    return typed ? { fields, language, chosenMethod: chosenMethod.current } : null
  }

  /**
   * Keeps what is typed for this tab (tabMemory.ts), as it changes, so a reload or a tab the phone closed loses nothing;
   * nothing typed keeps nothing. Not while a registration is being saved: once it is kept on this device or sent, what
   * this tab kept is removed, and it is kept again only if the form still holds it after the answer (Health ID sent it
   * back to correct, or this device could not keep it and it was not sent). At a hospital nothing is kept as it is
   * typed: only "Keep it for later" keeps it, in the page's memory.
   */
  function keepTyped() {
    if (saved?.campaignEnded && formRef.current) setTyped(typedDraft() !== null)
    if (!keeper || where !== 'tab' || busy || !formRef.current) return
    keepDraft(typedDraft())
  }
  // The language and how they agreed are kept as they change, and the form again once a save has its answer.
  useEffect(() => { if (!busy) keepTyped() }, [language, shownMethod, busy])
  // Saved too early, while the campaigns were still being read: once they are listed, the "still loading" (or "couldn't be
  // loaded") note under Campaign no longer holds, so it goes; the campaign is already chosen when only one runs.
  useEffect(() => {
    if (!campaigns.length) return
    const stale = Object.values(GROUP_CAMPAIGNS_UNREAD)
    setProblems(previous => {
      const shown = previous.errors.campaign
      if (!shown || !stale.includes(shown)) return previous
      const errors = { ...previous.errors }
      delete errors.campaign
      return { errors, alert: previous.alert === 'campaign' ? undefined : previous.alert, seq: previous.seq }
    })
  }, [campaigns.length])

  /** The form emptied for the next person (saved: kept on this device or sent), and nothing of it kept in this tab. */
  function clearForm(element: HTMLFormElement) {
    element.reset()
    resetConsent()
    setAsCame({})
    unplaced.current = {}
    keepDraft(null)
  }

  function createCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void send(event.currentTarget)
  }

  /**
   * "Save without the campaign": the same person, everything typed kept, with the campaign set to none. The case is
   * then a different one (its body changes), so it is sent as a new command with its own key.
   */
  function saveWithoutCampaign() {
    const element = formRef.current
    if (busy || !element) return
    const select = element.elements.namedItem('campaignId')
    if (select instanceof HTMLSelectElement) select.value = ''
    // The message and its button go as the case is sent: focus waits on Save, which says it is saving.
    focus(SAVE_ID)
    void send(element)
  }

  async function send(element: HTMLFormElement) {
    if (busy) return
    // Taken off since the last look at the top of the form, the language of the notice with it: seen before it is saved.
    if (dropPastTime() || tookOffUnseen.current) { tookOffUnseen.current = false; tookOffShown.current = Date.now(); focus(TOOK_OFF_ID); return }
    // The second of two quick taps is still the first one's: the bar with Save stays under the thumb.
    if (Date.now() >= tookOffShown.current && Date.now() - tookOffShown.current < NEXT_TAP_AFTER_MS) return
    const chosenOrShown = shownMethod
    const form = new FormData(element)
    const campaignId = String(form.get('campaignId') ?? '') || undefined
    const fullName = String(form.get('fullName') ?? '').trim()
    const sex = String(form.get('sex') ?? 'unknown')
    const age = String(form.get('ageYears') ?? '').trim()
    const ageYears = Number(age)
    const phone = String(form.get('phone') ?? '').trim() || undefined
    const area = healthChecksServed ? String(form.get('area') ?? '').trim().replace(/\s+/g, ' ') || undefined : undefined
    const operationalNotes = String(form.get('operationalNotes') ?? '').trim() || undefined
    const guardianName = String(form.get('guardianName') ?? '').trim().replace(/\s+/g, ' ') || undefined
    // Saved without leaving the age box (Enter): how the person agreed follows the age sent, as leaving the box does.
    const method = group ? methodForAge(age, chosenOrShown) : chosenOrShown
    if (group) {
      setMinorAge(isMinorAge(age))
      if (method !== chosenOrShown) setMethod(method)
    }
    // The last answer no longer applies, nor does the note that the registration kept for a reload is back.
    setError('')
    setRefusedBy(null)
    setKeptNote('')
    setTookOff(false)
    // The form checks its own fields as Outreach does (CreateRegistrationCaseDto): a phone number as Outreach reads it
    // (normalizeOutreachPhone), and operational notes at 3 characters or more, or none, as sent: trimmed, which a native
    // minLength does not check. A number Outreach would refuse is caught here, before it is sent or kept on this device.
    const errors: Partial<Record<CaseField, string>> = {}
    if (!fullName) errors.name = COMPLETE_FIELD
    if (!age) errors.age = COMPLETE_FIELD
    else if (!Number.isInteger(ageYears) || ageYears < 0 || ageYears > 130) errors.age = AGE_RANGE
    if (phone !== undefined && !outreachPhoneAccepted(phone)) errors.phone = PHONE_FORMAT
    if (area !== undefined && area.length > AREA_LIMIT) errors.area = `Keep the area to ${AREA_LIMIT} characters.`
    if (operationalNotes !== undefined && operationalNotes.length < 3) errors.notes = AT_LEAST_THREE
    if (group) {
      // At an outreach group, as Outreach and the database check: how the person agreed, a guardian for anyone under 18
      // (or when a guardian agreed), a campaign, and notes of OUTREACH_NOTES_LIMIT (1000) characters at most.
      const minor = isMinorAge(age)
      if (!method) errors.method = 'Say how the person agreed.'
      else if (minor && method !== 'guardian') errors.method = UNDER_18_METHOD
      if (!guardianName && (minor || method === 'guardian')) errors.guardian = minor
        ? 'This person is under 18. Enter the name of the parent or guardian who agreed.'
        : 'Enter the name of the parent or guardian who agreed.'
      // A guardian's name is kept only when a guardian agreed: never beside "they agreed" for the person themselves.
      else if (guardianName && method !== 'guardian') errors.guardian = GUARDIAN_NAME_WITHOUT_GUARDIAN
      else if (guardianName && guardianName.length < 2) errors.guardian = 'Enter at least 2 characters.'
      else if (guardianName && guardianName.length > GUARDIAN_NAME_LIMIT) errors.guardian = `Keep the name to ${GUARDIAN_NAME_LIMIT} characters.`
      if (!campaignId) errors.campaign = campaigns.length ? 'Choose the campaign this person is being registered in.'
        : campaignsUnread ? GROUP_CAMPAIGNS_UNREAD[campaignsUnread] : NO_RUNNING_CAMPAIGN
      if (operationalNotes !== undefined && operationalNotes.length > groupNotesLimit) {
        errors.notes = `Keep notes to ${groupNotesLimit} characters. Record health check results in Health checks, not in the notes. ${SENSITIVE_NOT_HERE}`
      }
    }
    const first = FIELD_ORDER.find(field => errors[field])
    if (first) {
      const here = document.activeElement?.id === FIELD_ID[first]
      setProblems(previous => ({ errors, alert: here ? first : undefined, seq: previous.seq + 1 }))
      if (!here) focus(FIELD_ID[first])
      return
    }
    setProblems(previous => (Object.keys(previous.errors).length ? { errors: {}, seq: previous.seq } : previous))
    const input: OutreachCaseInput = { campaignId, fullName, sex, ageYears, phone, ...(area ? { area } : {}), operationalNotes,
      ...(group && method ? { consent: { textVersion: REGISTRATION_NOTICE_VERSION, language, method, ...(guardianName ? { guardianName } : {}) } } : {}) }
    const signature = JSON.stringify([facilityId, input])
    if (attempt.current?.signature !== signature) {
      attempt.current = { signature, command: { localCommandId: crypto.randomUUID(), temporaryPatientId: `tmp_${crypto.randomUUID()}` } }
    }
    const { command } = attempt.current
    onSending()
    tried.current = true
    setBusy(true)
    // "No signal" mode (OfflineOutreach.tsx): kept on this device with its command, and no request is made. It is sent
    // with the same command once the session is confirmed again, so it is registered once.
    if (device && offline) {
      try {
        await device.queue({ ...command, input })
        attempt.current = null
        clearForm(element)
        noteRegistered(`pending-${command.localCommandId}`, input)
        device.onQueued({ fullName, localCommandId: command.localCommandId, reason: 'connection', ageYears })
      } catch {
        setError(KEEP_FAILED)
      } finally {
        setBusy(false)
      }
      return
    }
    // At an outreach group, and at a hospital's outreach team, the registration is kept on this device before it is sent,
    // so a reload or a closed tab while it is saving loses nothing: it is under "Saved on this device" and sent again with
    // the same command (registered once). Claimed first, so no other sender in this tab, or another tab, sends it at the
    // same time.
    const release = device ? await device.claim(command.localCommandId) : null
    let kept = false
    if (device && release) {
      try { await device.queue({ ...command, input }); kept = true } catch { /* the device could not keep it: sent all the same */ }
    }
    // Kept on this device, with its command: a reload now finds it under "Saved on this device", so what this tab kept of
    // the form goes, or the same person could be saved twice. Kept again if Health ID sends it back to correct.
    if (kept) keepDraft(null)
    try {
      const created = await staffApi.createOutreachCase(facilityId, input, command)
      // Taken by Health ID (or the registration it already made for this command): off this device before it is listed.
      if (kept) await device?.dequeue(command.localCommandId, created).catch(() => undefined)
      attempt.current = null
      clearForm(element)
      release?.()
      if (created?.id) noteRegistered(created.id, input)
      onCreated(created)
    } catch (caught) {
      release?.()
      // Not reached Health ID, or it could not take it just now, or never judged (the session ended, or the page stopped
      // the send): kept on this device with its command, and sent again when it can be. The same command is sent, so it
      // is registered once.
      const session = kept && (waitsForSignIn(caught) || isStoppedRequest(caught))
      if (device && (waitsForNetwork(caught) || session)) {
        try {
          if (!kept) await device.queue({ ...command, input })
          attempt.current = null
          clearForm(element)
          noteRegistered(`pending-${command.localCommandId}`, input)
          device.onQueued({ fullName, localCommandId: command.localCommandId, reason: session ? sessionWait(caught, facilityId) : waitReason(caught), ageYears })
          return
        } catch { /* the device could not keep it: said as the refusal below */ }
      }
      // Health ID's answer (a refusal to correct here, with everything typed still on the form): not left waiting on the
      // device, where it would be sent again as it is.
      if (kept) await device?.dequeue(command.localCommandId).catch(() => undefined)
      if (area !== undefined && isOutreachProblem(caught, 'OUTREACH_AREA_INVALID')) {
        // Said on the area field, with focus there (or an alert, when focus is in it already), as the form's own checks are.
        const here = document.activeElement?.id === FIELD_ID.area
        setProblems(previous => ({ errors: { area: outreachProblemText(caught, CREATE_FAILED) }, alert: here ? 'area' : undefined, seq: previous.seq + 1 }))
        if (!here) focus(FIELD_ID.area)
      } else if (!group && campaignId && campaignRefused(caught)) {
        // Said in plain words with the one way on, and focus on it: no retry with the same button helps here. Not at an
        // outreach group, whose registrations always need their campaign.
        setRefusedBy({ name: campaigns.find(campaign => campaign.id === campaignId)?.name })
        focus(CAMPAIGN_REFUSED_ID)
      } else {
        setError(group ? outreachProblemText(caught, CREATE_FAILED) : errorText(caught, CREATE_FAILED))
      }
    } finally {
      setBusy(false)
    }
  }

  /** Saved: what the next registration, and this person's empty health checks, may start with (nextPerson.ts). */
  function noteRegistered(subject: string, input: OutreachCaseInput) {
    if (keeper) personRegistered(keeper, facilityId, subject, { campaignId: input.campaignId, area: input.area, language: input.consent?.language })
  }

  // What came from the last person and shows on this form, untouched: a campaign only once it is listed (it still runs, and
  // this volunteer is in it), the area where Outreach takes one, the language where the form asks for it.
  const sameCampaign = asCame.campaignId && (group || showCampaign) ? campaigns.find(campaign => campaign.id === asCame.campaignId) : undefined
  const sameArea = healthChecksServed ? asCame.area : undefined
  const sameLanguage = group && asCame.language ? CONSENT_LANGUAGES.find(option => option.value === asCame.language) : undefined
  const same = [sameCampaign?.name, sameArea, sameLanguage?.label].filter(Boolean)
  const sameHint = (kept: unknown, hint: string) => (kept ? `${SAME_AS_LAST}. ${hint}` : hint)
  /** Takes it off this form. */
  function clearSame() {
    const boxes = formRef.current?.elements
    const campaign = boxes?.namedItem('campaignId')
    const area = boxes?.namedItem('area')
    if (sameCampaign && campaign instanceof HTMLSelectElement && [...campaign.options].some(option => option.value === '')) campaign.value = ''
    if (sameArea && area instanceof HTMLInputElement) area.value = ''
    delete unplaced.current.campaignId
    delete unplaced.current.area
    if (sameLanguage) setLanguage('en')
    setAsCame({})
    keepTyped()
  }
  /** Its Remove: off the forms after this one too. */
  function removeSame() {
    if (busy) return
    clearSame()
    if (keeper) forgetCarriedRegistration(keeper, facilityId)
    focus(group ? 'outreach-consent-language' : FIELD_ID.name)
  }

  /** Past its hour, or its day, what is still as it came goes, and the form says so. True where it did. */
  function dropPastTime(): boolean {
    if (busy || tried.current || !Object.keys(asCame).length || Date.now() < startedUntil) return false
    clearSame()
    setTookOff(true)
    tookOffUnseen.current = true
    return true
  }
  const dropRef = useRef(dropPastTime)
  useEffect(() => { dropRef.current = dropPastTime })
  useEffect(() => {
    if (!startedUntil) return undefined
    // A phone asleep holds the timer back: looked at again as the page is shown, and as it is saved.
    const look = () => { dropRef.current() }
    const timer = window.setTimeout(look, Math.max(0, startedUntil - Date.now()) + 50)
    document.addEventListener('visibilitychange', look)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', look) }
  }, [startedUntil])

  function resetConsent() {
    setLanguage('en')
    setMethod('verbal_read_aloud')
    chosenMethod.current = 'verbal_read_aloud'
    setMinorAge(false)
    setNotesLength(0)
  }

  const fieldError = (field: CaseField) => problems.errors[field]
  const field = (key: CaseField) => ({ error: fieldError(key), alert: problems.alert === key, seq: problems.seq })

  // Unavailable while the case is sent, so its answer (a refusal to correct, or the case made) is not lost. Leaving the
  // form (Cancel, Back to list, the phone's Back) with nothing typed leaves at once; with something typed it asks first
  // (phone round 2, M3; one slip of the thumb on Cancel, next to Save, wiped the form, consent answers included):
  // "Keep it for later" keeps it, to continue from the list, and "Discard" deletes it. "Keep typing", or closing the
  // question, stays on the form.
  // Asked, and whether keeping it would delete one kept before (at a hospital, from a form not continued).
  const [discardAsked, setDiscardAsked] = useState<false | { readonly replaces: boolean }>(false)
  const leaving = useRef<(() => void) | null>(null)
  const leave = (go: () => void) => {
    if (busy) return
    if (!typedDraft()) {
      keepDraft(null)
      go()
      return
    }
    leaving.current = go
    setDiscardAsked({ replaces: !owns.current && !!keeper && newRegistrationToContinue(keeper, facilityId, where) !== null })
  }
  const answerDiscard = (keepIt: boolean | null) => {
    const go = leaving.current
    leaving.current = null
    setDiscardAsked(false)
    if (keepIt === null || !go) return
    keepDraft(keepIt ? typedDraft() : null)
    go()
  }
  const back = () => leave(onBack)
  useLeaveGuard(leaveRef, leave)
  return (
    <FormPage title="New registration"
      description={group ? 'Register someone you meet at your event, once they agree. They can link their own Health ID to it later.'
        : 'Register someone you meet in the field. They get a temporary record now, and you link it to their Health ID later.'}
      back={{ label: 'Back to list', onClick: back, unavailable: busy }}>
      <form ref={formRef} className="flex flex-col gap-4" noValidate onSubmit={createCase} onKeyDown={nextOnEnter}
        onChange={event => {
          // Typed over or chosen again: a kept value not yet put back no longer applies.
          const name = (event.target as { name?: unknown }).name
          if (typeof name === 'string') delete unplaced.current[name]
          // Chosen for this person now, no longer as it came.
          if ((name === 'campaignId' || name === 'area') && asCame[name]) setAsCame(({ [name]: _changed, ...rest }) => rest)
          keepTyped()
        }}>
        {saved ? <Alert intent={saved.stuck ? 'warning' : 'success'} title={savedPersonText(saved)} action={onBackToSaved
          ? <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} aria-label={`Go back to ${saved.name}`} onClick={() => leave(onBackToSaved)}>Go back</Button> : undefined}>{null}</Alert> : null}
        {notAccepted ? <Alert intent="warning" title={NOT_ACCEPTED} action={
          <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} onClick={() => leave(onOpenList)}>Open the list</Button>}>{null}</Alert> : null}
        {saved?.campaignEnded && (group || showCampaign) ? <Alert intent="warning" title={[LAST_CAMPAIGN_ENDED, campaigns.length ? 'Check the campaign below before you save.'
          : campaignsUnread ? '' : group ? `${typed ? `${WRITE_DOWN_FIRST} ` : ''}Ask your organiser to open a new one, then go back to the list and press Refresh.` : 'You can save without one.'].filter(Boolean).join(' ')}>{null}</Alert> : null}
        {keptNote ? <Alert intent="info" live={false} title={keptNote}>{null}</Alert> : null}
        {tookOff ? <div id={TOOK_OFF_ID} tabIndex={-1} className="outline-none"><Alert intent="warning" title={CARRIED_TAKEN_OFF}>{null}</Alert></div> : null}
        {same.length ? (
          <div role="group" aria-labelledby="outreach-same-as-last" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-notice-line bg-notice px-4 py-3">
            <div className="min-w-0 flex-[1_1_12rem]">
              <p id="outreach-same-as-last" className="m-0 text-sm font-medium text-ink">{SAME_AS_LAST}</p>
              <p className="m-0 text-[13.5px] break-words text-ink-2">{same.join(' · ')}</p>
            </div>
            <div className="flex gap-2">
              <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined}
                onClick={() => { if (!busy) focus(sameCampaign ? FIELD_ID.campaign : sameArea ? FIELD_ID.area : 'outreach-consent-language') }}>Change</Button>
              <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} onClick={removeSame}>Remove</Button>
            </div>
          </div>
        ) : null}
        <p className="m-0 text-caption text-ink-3">Fields marked * are required.</p>
        {group ? <ConsentStep group={group.name} language={language} method={shownMethod} minor={minorAge} sameLanguage={Boolean(sameLanguage)}
          onLanguage={choice => { setLanguage(choice); setAsCame(({ language: _changed, ...rest }) => rest) }}
          onMethod={choice => { setMethod(choice); chosenMethod.current = choice }}
          methodError={fieldError('method')} methodAlert={problems.alert === 'method'} guardian={field('guardian')} /> : null}
        <Step n={group ? 2 : 1} title="Who they are" hint={group ? 'As they say it.' : 'As they say it. You can correct it when you link their Health ID.'}>
          <OutreachField id={FIELD_ID.name} label="Full name" required {...field('name')}>
            <EhrInput name="fullName" maxLength={200} required autoComplete="off" autoCapitalize="words" autoCorrect="off" spellCheck={false} enterKeyHint="next" {...controlProps(FIELD_ID.name, fieldError('name'))} />
          </OutreachField>
          <div className="grid gap-4 @md:grid-cols-2">
            <OutreachField id="outreach-case-sex" label="Sex" required>
              <EhrSelect name="sex" required {...controlProps('outreach-case-sex', undefined)}>
                <option value="unknown">Not known</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
              </EhrSelect>
            </OutreachField>
            <OutreachField id={FIELD_ID.age} label="Age in years" required hint="A best guess is fine. Under 1 year: enter 0." {...field('age')}>
              <EhrInput name="ageYears" type="number" inputMode="numeric" min="0" max="130" required enterKeyHint="next" {...controlProps(FIELD_ID.age, fieldError('age'), true)}
                onBlur={group ? event => {
                  // Decided once the age is typed, not on each keystroke: "35" passes through "3" on the way.
                  const ageText = event.target.value.trim()
                  setMinorAge(isMinorAge(ageText))
                  setMethod(current => methodForAge(ageText, current))
                } : undefined} />
            </OutreachField>
          </div>
        </Step>
        <Step n={group ? 3 : 2} title="How to reach them" hint="Used to follow up.">
          <OutreachField id={FIELD_ID.phone} label="Phone number" hint={PHONE_HINT} {...field('phone')}>
            <EhrInput name="phone" type="tel" inputMode="tel" minLength={3} maxLength={32} autoComplete="off" enterKeyHint="next" {...controlProps(FIELD_ID.phone, fieldError('phone'), true)} />
          </OutreachField>
          {healthChecksServed ? (
            <OutreachField id={FIELD_ID.area} label="Area, town or LGA" hint={sameHint(sameArea, 'Where they live, so the team can follow up nearby.')} {...field('area')}>
              <EhrInput name="area" maxLength={AREA_LIMIT} autoComplete="off" autoCorrect="off" enterKeyHint="next" {...controlProps(FIELD_ID.area, fieldError('area'), true)} />
            </OutreachField>
          ) : null}
        </Step>
        <Step n={group ? 4 : 3} title="Campaign and notes">
          {group ? (
            <OutreachField id={FIELD_ID.campaign} label="Campaign" required {...field('campaign')}
              hint={campaigns.length ? sameHint(sameCampaign, 'Only running registration campaigns you belong to are listed.')
                : campaignsUnread ? GROUP_CAMPAIGNS_UNREAD[campaignsUnread] : NO_RUNNING_CAMPAIGN}>
              <EhrSelect name="campaignId" required {...controlProps(FIELD_ID.campaign, fieldError('campaign'), true)}>
                {campaigns.length !== 1 ? <option value="">Choose a campaign</option> : null}
                {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
              </EhrSelect>
            </OutreachField>
          ) : showCampaign && (
            <OutreachField id={CAMPAIGN_FIELD} label="Campaign"
              hint={campaigns.length ? sameHint(sameCampaign, 'Only active registration campaigns you belong to are listed.')
                : campaignsUnread === 'loading' ? 'Campaigns are still loading. You can save without one.'
                  : campaignsUnread ? 'Campaigns couldn’t be loaded. You can save without one.' : 'You aren’t in an active registration campaign. You can save without one.'}>
              <EhrSelect name="campaignId" {...controlProps(CAMPAIGN_FIELD, undefined, true)}>
                <option value="">No campaign</option>
                {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
              </EhrSelect>
            </OutreachField>
          )}
          <OutreachField id={FIELD_ID.notes} label="Notes for the team" {...field('notes')}
            hint={group ? `Where you met them, what they need next.${healthChecksServed ? ' Health check results go in Health checks once the registration is sent, not here.' : ''} ${SENSITIVE_NOT_HERE} ${notesLength} of ${groupNotesLimit} characters.`
              : `Where you met them, what they need next. Not a clinical note. ${SENSITIVE_NOT_HERE}`}>
            <EhrTextarea name="operationalNotes" rows={3} minLength={3} maxLength={notesLimit} {...controlProps(FIELD_ID.notes, fieldError('notes'), true)}
              onChange={group ? event => setNotesLength(event.target.value.length) : undefined} />
          </OutreachField>
        </Step>
        {refusedBy ? (
          <div id={CAMPAIGN_REFUSED_ID} tabIndex={-1} role="group" aria-labelledby={`${CAMPAIGN_REFUSED_ID}-text`} className="hid-ehr-dept-outreach-error hid-ehr-dept-outreach-refused">
            <p id={`${CAMPAIGN_REFUSED_ID}-text`} className="hid-ehr-dept-outreach-refused-text">{campaignRefusedText(refusedBy.name)}</p>
            <Button variant="primary" className="hid-ehr-dept-outreach-unavailable" aria-busy={busy || undefined} aria-disabled={busy || undefined}
              onClick={saveWithoutCampaign}>{busy ? 'Saving…' : 'Save without the campaign'}</Button>
          </div>
        ) : null}
        <ErrorBox message={error} />
        {error ? <small className="hid-ehr-dept-outreach-note">{RETRY_NOTE}</small> : null}
        <FormActions>
          <Button variant="ghost" className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} onClick={back}>Cancel</Button>
          <Button id={SAVE_ID} type="submit" variant="primary" size="lg" className="hid-ehr-dept-outreach-unavailable" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Save registration'}</Button>
        </FormActions>
      </form>
      <Modal open={discardAsked !== false} onClose={() => answerDiscard(null)} title="Discard this registration?" size="sm"
        footer={<>
          <Button size="lg" onClick={() => answerDiscard(null)}>Keep typing</Button>
          <Button variant="destructive" size="lg" onClick={() => answerDiscard(false)}>Discard</Button>
          <Button variant="primary" size="lg" onClick={() => answerDiscard(true)}>Keep it for later</Button>
        </>}>
        <div className="flex flex-col gap-3">
          <p className="m-0 text-body text-ink">What you typed for this person isn’t saved. If you discard it, it is deleted.</p>
          <p className="m-0 text-body text-ink">{KEPT_FOR_LATER[where]}</p>
          {discardAsked && discardAsked.replaces ? <p className="m-0 text-body text-ink">{KEPT_REPLACES}</p> : null}
        </div>
      </Modal>
    </FormPage>
  )
}

/**
 * On the Outreach list, while a New registration kept for later (or kept for a reload, at an outreach group) is still
 * within its time: the way back to it (phone round 2, M3); open the form with `resume`. At an outreach group New
 * registration puts it back on the form by itself too; at a hospital only this does.
 */
export function ContinueRegistration({ accountId, facilityId, where, onContinue }: {
  readonly accountId: string | undefined
  readonly facilityId: string
  /** Where the form keeps it: this tab at an outreach group, the page's memory at a hospital (as OutreachNew). */
  readonly where: NewRegistrationPlace
  readonly onContinue: () => void
}) {
  if (!accountId || !newRegistrationToContinue(accountId, facilityId, where)) return null
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-notice-line bg-notice px-4 py-3.5 @xl:flex-row @xl:items-center">
      <p className="m-0 flex-1 text-sm text-ink">You started a registration and haven’t saved it yet.</p>
      <Button id="outreach-continue-registration" size="lg" className="w-full !h-auto min-h-12 py-2 !whitespace-normal @xl:w-auto" onClick={onContinue}>
        Continue the registration you started
      </Button>
    </div>
  )
}

/**
 * The person's agreement, before anything about them is written down (open sign-up on outreach.): the owner's one-line
 * notice (Q76), read to them or read by them, in the language chosen (any but English means it
 * was read aloud in that language), how they agreed, and the name of the parent or guardian who agreed for anyone under
 * 18.
 */
function ConsentStep({ group, language, sameLanguage, method, minor, onLanguage, onMethod, methodError, methodAlert, guardian }: {
  readonly group: string
  readonly language: OutreachConsentLanguage
  /** As it came from the last person. */
  readonly sameLanguage: boolean
  readonly method: OutreachConsentMethod | ''
  /** The age entered is under 18: only a parent or guardian can agree. */
  readonly minor: boolean
  readonly onLanguage: (language: OutreachConsentLanguage) => void
  readonly onMethod: (method: OutreachConsentMethod) => void
  readonly methodError: string | undefined
  readonly methodAlert: boolean
  readonly guardian: { error: string | undefined; alert: boolean; seq: number }
}) {
  return (
    <Step n={1} title="Their agreement" hint="Before you write anything down, read this to them and ask if they agree.">
      <div className="rounded-xl bg-subtle p-4 text-body text-ink" aria-label="Registration notice" role="note">
        {registrationNotice(group).map(line => <p key={line} className="m-0 mb-2 last:mb-0">{line}</p>)}
      </div>
      <OutreachField id="outreach-consent-language" label="Language the notice was given in" required
        hint={`${sameLanguage ? `${SAME_AS_LAST}. ` : ''}${language === 'en' ? 'Choose another language if you read it aloud in that language.' : 'You read the notice aloud in this language.'}`}>
        <EhrSelect name="consentLanguage" value={language} onChange={event => onLanguage(event.target.value as OutreachConsentLanguage)}
          {...controlProps('outreach-consent-language', undefined, true)}>
          {CONSENT_LANGUAGES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </EhrSelect>
      </OutreachField>
      <fieldset className="hid-ehr-field m-0 border-0 p-0" aria-describedby={methodError ? 'outreach-consent-method-error' : undefined}
        aria-invalid={methodError ? true : undefined}>
        <legend className="hid-ehr-label">How they agreed<span aria-hidden="true"> *</span></legend>
        {CONSENT_METHODS.map(option => {
          const closed = minor && option.value !== 'guardian'
          return <label key={option.value} className="flex items-start gap-2 py-1 pointer-coarse:min-h-12" htmlFor={`outreach-consent-method-${option.value}`}>
            <input id={`outreach-consent-method-${option.value}`} type="radio" name="consentMethod" value={option.value} disabled={closed}
              checked={method === option.value} onChange={() => onMethod(option.value)} />
            <span>{option.label}<span className="block text-caption text-ink-3">{closed ? 'Not for anyone under 18.' : option.hint}</span></span>
          </label>
        })}
        {methodError ? <p id="outreach-consent-method-error" className="hid-ehr-error">{methodAlert ? <span role="alert">{methodError}</span> : methodError}</p> : null}
      </fieldset>
      <OutreachField id="outreach-consent-guardian" label="Parent or guardian’s name" hint="Required for anyone under 18." {...guardian}>
        <EhrInput name="guardianName" maxLength={GUARDIAN_NAME_LIMIT} autoComplete="off" autoCapitalize="words" autoCorrect="off" spellCheck={false} enterKeyHint="next" {...controlProps('outreach-consent-guardian', guardian.error, true)} />
      </OutreachField>
      <p className="m-0 text-caption text-ink-3">If they say no, don’t register them.</p>
    </Step>
  )
}
