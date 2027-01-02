import { Segmented } from '../../../kasuwa/interactive'
import { Alert, Button, Field, Input } from '../../../kasuwa/ui'
import type { AgeUnit } from '../../../staff/labWalkIns'
import { privateKind, TO_THE_LEAD } from './asFile'
import { isAlone, tooYoung, tooYoungFor, type Box, type Draft, type Problems, type YesNo } from './walkInForm'

/*
 * The boxes of a request that say who it is for and what they agreed to: filled in when it is made (NewRequest) and when its details
 * are corrected (CorrectDetails).
 */
export interface Form { readonly draft: Draft; readonly missing: Problems; readonly set: (patch: Partial<Draft>) => void }
export const idOf = (box: Box) => `lab-new-${box}`
/** A date typed by half reads as none: only the box itself knows. */
export const half = (box: Box) => document.querySelector<HTMLInputElement>(`input#${idOf(box)}`)?.validity?.badInput === true
export const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] as const

type TextBox = { [K in Box]: Draft[K] extends string ? K : never }[Box]

export function TextField({ form: { draft, missing, set }, box, label, hint, optional, problem, className, ...rest }: {
  readonly form: Form; readonly box: TextBox; readonly label: string; readonly hint?: string; readonly optional?: boolean
  /** What is wrong with it as soon as it is typed, before the step is checked. */
  readonly problem?: string
} & Omit<React.ComponentProps<'input'>, 'form' | 'value' | 'onChange' | 'id'>) {
  const id = idOf(box), error = missing[box] ?? problem
  return <Field label={label} htmlFor={id} optional={optional} error={error} errorId={`${id}-error`} hint={hint} hintId={`${id}-hint`} className={className}>
    <Input maxLength={200} autoComplete="off" className="h-12 text-base" {...rest} id={id} value={draft[box]} aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined} onChange={event => set({ [box]: event.target.value })} />
  </Field>
}

/** One question with its answers beside it, none chosen beforehand. */
export function Choice<T extends string>({ form: { missing }, box, label, value, options, onChange }: {
  readonly form: Form; readonly box: Box; readonly label: string; readonly value: T; readonly onChange: (value: T) => void
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>
}) {
  const id = idOf(box), error = missing[box]
  return <div className="flex flex-col gap-1.5">
    <span className="text-[14px] font-medium text-ink">{label}</span>
    <Segmented<T> id={id} errorId={error ? `${id}-error` : undefined} ariaLabel={label} value={value} onChange={onChange} options={options} className="self-start" />
    {error ? <p id={`${id}-error`} className="m-0 text-xs font-medium text-danger-ink">{error}</p> : null}
  </div>
}

const UNITS = [{ value: 'years', label: 'Years' }, { value: 'months', label: 'Months' }, { value: 'days', label: 'Days' }] as const

/** Who the patient is, who comes with a child, and whom the laboratory rings. */
export function PatientFields({ form, child, ageHint }: { readonly form: Form; readonly child: boolean; readonly ageHint?: string }) {
  const { draft, set } = form
  // Said before the questions are asked, not after them.
  const young = tooYoung(draft), notAtThisAge = young.length > 0 ? tooYoungFor(young) : undefined
  const phone = { type: 'tel', inputMode: 'tel', maxLength: 32, placeholder: '0803 123 4567' } as const
  return <div className="flex flex-col gap-4">
    <TextField form={form} box="name" label="Full name" />
    <Choice<Draft['sex']> form={form} box="sex" label="Sex" value={draft.sex} onChange={sex => set({ sex })}
      options={[{ value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }]} />
    <div className="flex flex-col gap-3">
      <Segmented<Draft['by']> ariaLabel="Date of birth or age" value={draft.by} onChange={by => set({ by })} className="self-start"
        options={[{ value: 'birth', label: 'Date of birth' }, { value: 'age', label: 'Age' }]} />
      {draft.by === 'birth' ? <TextField form={form} box="born" label="Date of birth" type="date" problem={notAtThisAge} className="max-w-xs" />
        : <div className="flex flex-wrap items-end gap-3">
          <TextField form={form} box="age" label={`Age in ${draft.unit}`} inputMode="numeric" maxLength={4} problem={notAtThisAge} hint={ageHint} className={notAtThisAge || ageHint ? 'w-full max-w-xs' : 'w-36'} />
          <Segmented<AgeUnit> ariaLabel="Years, months or days" value={draft.unit} onChange={unit => set({ unit, age: draft.age })} options={UNITS} />
        </div>}
    </div>
    {child ? <div className="flex flex-col gap-4 rounded-lg p-4 ring-1 ring-inset ring-line">
      <p className="m-0 text-[15px] font-medium text-ink">Under 18: who is the adult?</p>
      {isAlone(draft)
        ? <TextField form={form} box="noAdultReason" label="Why is there no adult?" hint="They come with a doctor’s paper, and alone." />
        : <div className="grid gap-4 @md:grid-cols-2">
          <TextField form={form} box="adult" label="Adult’s name" />
          <TextField form={form} box="adultIs" label="Who they are to the child" placeholder="Mother" maxLength={60} />
        </div>}
      {draft.paper === 'yes' ? <Button variant="link" className="self-start" onClick={() => set({ noAdult: !draft.noAdult })}>{draft.noAdult ? 'An adult is here' : 'No adult is here'}</Button>
        : <p className="m-0 text-[13px] text-ink-2">Without an adult, a doctor’s paper is needed.</p>}
    </div> : null}
    <div className="flex flex-col gap-3">
      {draft.noPhone ? <>
        <TextField form={form} box="noPhoneReason" label="Why is there no phone?" />
        <p className="m-0 text-[14px] text-ink-2">Who can the laboratory call instead? They are told only to ask the patient to come.</p>
      </> : <TextField form={form} box="phone" label={child ? 'Phone of the adult or the child' : 'Phone'} hint="The laboratory calls this number about the result." {...phone} />}
      <div className="grid gap-4 @md:grid-cols-2">
        <TextField form={form} box="second" label={draft.noPhone ? 'Name' : 'Somebody else to call'} optional={!draft.noPhone} />
        <TextField form={form} box="secondPhone" label={draft.noPhone ? 'Their phone' : 'Phone of somebody else'} optional={!draft.noPhone} {...phone} />
      </div>
      <Button variant="link" className="self-start" onClick={() => set({ noPhone: !draft.noPhone })}>{draft.noPhone ? 'They have a phone' : 'They have no phone'}</Button>
    </div>
  </div>
}

/** Under 18 a result of the private kind isn't given out here: they hear it before they agree and pay, not afterwards. Not of a test that isn't taken at this age at all. */
function NotToThem({ draft }: { readonly draft: Draft }) {
  const not = tooYoung(draft), tests = draft.tests.filter(test => (test.private || privateKind(test.name)) && !not.includes(test)), one = tests.length === 1
  if (tests.length === 0) return null
  return <Alert intent="warning" title={tests.map(({ name }) => name).join(', ')}>
    {draft.paper === 'yes' && draft.tellDoctor !== 'no' ? `Say this first: “${one ? 'This result goes to the doctor who asked for it' : 'These results go to the doctor who asked for them'}, not to you.”` : TO_THE_LEAD}</Alert>
}

/**
 * The three questions to the patient, or to a child's adult: each is asked aloud and answered with one tap. `corrected`: in a request that
 * is there already, where the tests were agreed to when it was made, and the two others stand as they were answered.
 */
export function Questions({ form, child, corrected = false }: { readonly form: Form; readonly child: boolean; readonly corrected?: boolean }) {
  const { draft, set } = form
  const who = child && !isAlone(draft) ? 'the adult' : 'the patient'
  return <section aria-labelledby="lab-new-ask" className="flex flex-col gap-4 rounded-lg bg-subtle p-4 ring-1 ring-inset ring-line">
    <h4 id="lab-new-ask" className="m-0 text-[15px] font-semibold text-ink">{corrected ? `What ${who} agreed to` : `Ask ${who}`}</h4>
    {corrected || !child ? null : <NotToThem draft={draft} />}
    {corrected ? null : <Choice<YesNo> form={form} box="agreed" label="Do you agree to these tests?" value={draft.agreed} options={YES_NO} onChange={agreed => set({ agreed })} />}
    {draft.paper === 'yes' ? <Choice<YesNo> form={form} box="tellDoctor" label={`May we tell ${draft.doctor.trim() || 'the doctor on the paper'} about the result?`}
      value={draft.tellDoctor} options={YES_NO} onChange={tellDoctor => set({ tellDoctor })} /> : null}
    <Choice<YesNo> form={form} box="collect" label="May somebody else collect the result on paper?" value={draft.collect} options={YES_NO} onChange={collect => set({ collect })} />
    {draft.collect === 'yes' ? <div className="grid gap-4 @md:grid-cols-2">
      <TextField form={form} box="collector" label="Who may collect it" />
      <TextField form={form} box="collectorIs" label="Who they are to the patient" placeholder="Sister" maxLength={60} />
    </div> : null}
  </section>
}
