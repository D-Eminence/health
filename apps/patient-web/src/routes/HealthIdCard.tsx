import { useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { BadgeCheck, Camera, CircleAlert, Mail, QrCode as QrIcon, RotateCcw, Share2, Trash2, UserRound } from 'lucide-react'
import logoSrc from '../../../public-web/public/brand/logo.png'
import markSrc from '../../../public-web/public/brand/logo-icon.png'
import { isHidApiError, plainErrorText } from '@hid/http'
import type { PatientProfile } from '../api'
import { Drawer } from '../kasuwa/interactive'
import { useToast } from '../kasuwa/toast'
import { Button, IconChip, cx } from '../kasuwa/ui'
import { ButtonR } from './profileParts'
import { PHOTO_SIDE, PhotoProblem, base64Of, reencodePhoto } from '../photoImage'
import { useAnnounceProfileChange } from '../profileChange'
import { allergiesOnFront } from '../firstAllergy'
import { withLines } from '../profileParity'
import { useSession } from '../session'
import { useCardSharesServed } from '../cardSharesServed'
import { HealthIdCode } from './HealthIdCode'
import { useActionFocus } from './actionFocus'
import { initialsOf, useObjectUrl, usePatientPhoto } from './ProfilePhoto'
import { QrCode } from '../mfa/OtpauthQr'

/** As long as a blood group or genotype of the form's choices is ("AB+"): a longer one is an old answer in the patient's own words. */
const SHORT = 3

const OLD_ALLERGIES = 'From your old Health ID account. Check it and save it in your profile.'

/**
 * The patient's Health ID as the card they would carry: a bank-card shape (ISO ID-1, 85.6 × 54 mm) in the brand blue, the
 * Health ID logo reversed out in white, on a gradient from Health ID blue to black, with the detail of a premium card: fine
 * engraving, a micro-text frame, a chip, and the holder's portrait in an engraved medallion. It leans toward the pointer
 * with a moving light, and sways and catches a sheen when idle. On it, what a front desk or an
 * emergency team asks first: the photo, the name, the ID (large, copyable) and, when the patient has added them, blood
 * group and genotype. It opens every page about the patient (Home, Profile), first on a phone.
 *
 * The photo is the photo control (as on hid-1.0): tapping it picks a JPEG or PNG, drawn afresh as a square JPEG on this
 * page (photoImage.ts, so nothing the file held is sent), shown in a drawer to save. A "Change photo" pill on the
 * medallion says so. The actions sit under the card, not on it, so the card reads as a card. `links` leaves out the link
 * to the page it is on; Profile passes none.
 */
export function HealthIdCard({ profile, verified, bloodGroup, genotype, allergies, oldAllergies = false, healthNote = null, shareTo, links = ['share', 'profile'], sharePrimary = true, onChanged, className }: {
  profile: PatientProfile
  verified: boolean | null
  bloodGroup?: string | null
  genotype?: string | null
  allergies?: string | null
  /** They are what the patient kept in hid-1.0, and never saved here. */
  oldAllergies?: boolean
  /** While blood group, genotype and allergies aren't known: what the card says in their place, never reading as if none is recorded (HCS-04). */
  healthNote?: string | null
  shareTo: string
  links?: ReadonlyArray<'share' | 'profile'>
  /** Share is the screen's one primary action, unless something else on it is (a request waiting on Home). */
  sharePrimary?: boolean
  /** Reads the profile again after the photo changes. */
  onChanged?: () => Promise<unknown>
  className?: string
}) {
  const editable = typeof profile.hasPhoto === 'boolean'
  const sendsCard = useCardSharesServed() === true
  const photo = usePatientPhoto(profile.hasPhoto === true)
  const picker = useRef<HTMLInputElement>(null)
  const [prepared, setPrepared] = useState<Blob | null>(null)
  const preview = useObjectUrl(prepared)
  const [busy, setBusy] = useState<'preparing' | 'saving' | 'removing' | null>(null)
  const [open, setOpen] = useState(false)
  const { api } = useSession()
  const toast = useToast()
  const announce = useAnnounceProfileChange()
  const focusAfter = useActionFocus()
  // "Add a profile photo" (the checklist, the profile's completion) links to ?photo=add: the card's photo takes focus,
  // ringed, one tap from the picker. The address is cleared after.
  const [params, setParams] = useSearchParams()
  const asked = editable && params.get('photo') === 'add'
  useLayoutEffect(() => {
    if (!asked) return
    picker.current?.focus({ preventScroll: true })
    picker.current?.closest('section')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setParams(current => { const next = new URLSearchParams(current); next.delete('photo'); return next }, { replace: true })
  }, [asked, setParams])

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setBusy('preparing'); setOpen(true)
    try { setPrepared(await reencodePhoto(file)) }
    catch (cause) {
      setOpen(false)
      toast.error({ title: 'That picture can’t be used', message: cause instanceof PhotoProblem ? cause.message : 'Choose a JPEG or PNG photo.' })
    } finally { setBusy(null) }
  }
  const close = () => { if (busy === 'saving' || busy === 'removing') return; setOpen(false); setPrepared(null) }
  const saveButton = useRef<HTMLButtonElement>(null)
  const [saved, setSaved] = useState(false)
  const save = async () => {
    if (!prepared || busy) return
    setBusy('saving'); setSaved(false)
    try {
      await api.savePhoto(await base64Of(prepared))
      await onChanged?.(); void photo.reload(); announce()
      // The card shows the new photo; a screen reader is told in words, and focus goes back to the photo control (HCS-15).
      setOpen(false); setPrepared(null); setSaved(true)
      focusAfter(() => picker.current)
    } catch (cause) {
      toast.error({ title: 'Couldn’t save your photo', message: isHidApiError(cause) && cause.code === 'PHOTO_INVALID' ? 'Choose a JPEG or PNG photo.' : plainErrorText(cause, 'Please try again.') })
      // Save photo was disabled while it saved: focus goes back to it, to press again (HCS-15).
      focusAfter(() => saveButton.current)
    } finally { setBusy(null) }
  }
  const remove = async () => {
    if (busy) return
    setBusy('removing'); setSaved(false)
    try {
      await api.removePhoto(); photo.forget()
      await onChanged?.(); announce()
      setOpen(false); setPrepared(null)
      // "Remove photo" goes with the photo: focus goes to the photo control, which now adds one.
      focusAfter(() => picker.current)
    } catch (cause) {
      toast.error({ title: 'Couldn’t remove your photo', message: plainErrorText(cause, 'Please try again.') })
    } finally { setBusy(null) }
  }

  const face = photo.url
    ? <img src={photo.url} alt="" width={PHOTO_SIDE} height={PHOTO_SIDE} className="size-full object-cover" />
    : <span className="text-[calc(var(--cq)*5.4)] font-light tracking-[.12em] text-white/85" aria-hidden="true">{initialsOf(profile)}</span>
  const facts = cardFacts(bloodGroup, genotype)
  const [allergiesOpen, setAllergiesOpen] = useState(false)
  const [adviceHost, setAdviceHost] = useState<HTMLDivElement | null>(null)

  // The back of the card (Patient ID review): a QR code that holds only the Health ID, for a healthcare provider's
  // "Scan card" in Find a patient. Scanning opens nothing by itself: the provider still asks for approval or a PIN.
  const [back, setBack] = useState(false)

  return <div className={cx('flex flex-col gap-3', className)}>
    {back ? <CardBack name={profile.fullName} hid={profile.hid} /> : <CardFace name={profile.fullName} hid={<HealthIdCode code={profile.hid} adviceIn={adviceHost} />} verified={verified} facts={facts} factsNote={healthNote}
      allergies={allergies ? { text: allergies, onOpen: () => setAllergiesOpen(true), note: oldAllergies ? OLD_ALLERGIES : undefined } : null} medallion={editable ? <label className="group/photo absolute inset-0 cursor-pointer rounded-full">
        <span className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-full bg-[#071a3d] ring-[calc(var(--cq)*.5)] ring-white/25 group-focus-within/photo:ring-white">{face}</span>
        {/* Seen as a control: a pill that says what it does; the whole medallion (well over 44px) is its target. */}
        <span aria-hidden="true" className="print:hidden absolute -bottom-[calc(var(--cq)*2.6)] left-1/2 inline-flex -translate-x-1/2 items-center gap-[calc(var(--cq)*1)] rounded-full bg-white px-[calc(var(--cq)*2.4)] py-[calc(var(--cq)*1.1)] text-[calc(var(--cq)*3)] leading-none font-semibold whitespace-nowrap text-[#0d3f99] shadow-[0_2px_6px_rgba(2,5,11,.35)] group-hover/photo:bg-[#eef3fb]">
          <Camera className="size-[calc(var(--cq)*3.2)]" />{photo.url ? 'Change photo' : 'Add photo'}</span>
        <input ref={picker} type="file" accept="image/jpeg,image/png" className="sr-only" disabled={busy !== null}
          aria-label={photo.url ? 'Change the photo on your card' : 'Add a photo to your card'} onChange={event => void choose(event)} />
      </label> : undefined} face={face} />}
    <Button size="sm" variant="ghost" icon={back ? RotateCcw : QrIcon} className="self-center" aria-pressed={back}
      onClick={() => setBack(value => !value)}>{back ? 'Show the front' : 'Show QR code'}</Button>

    {/* Under the card, where it has room and covers nothing: the advice to copy the Health ID by hand (R2-HCS-23). */}
    <div ref={setAdviceHost} className="empty:hidden [&_.patient-hid-note]:m-0 [&_.patient-hid-note]:text-[13px] [&_.patient-hid-note]:text-ink-2" />
    <p role="status" className="sr-only m-0">{saved ? 'Your photo was saved.' : ''}</p>

    {/* The photo is changed on the card; removing it is one step away, under it, and asked again in the drawer. */}
    {editable && photo.url && <Button size="sm" variant="ghost" icon={Trash2} className="self-center" disabled={busy !== null}
      onClick={() => { setPrepared(null); setOpen(true) }}>Remove photo</Button>}

    {links.length > 0 && <div className="flex gap-2">
      {links.includes('share') && <Button to={shareTo} variant={sharePrimary ? 'primary' : 'secondary'} icon={Share2} className="flex-1">Share records</Button>}
      {links.includes('profile') && <Button to="/profile" icon={UserRound} className="flex-1">View profile</Button>}
    </div>}
    {/* Only while that is on and served (cardSharesServed.ts). */}
    {links.includes('share') && sendsCard && <Button to="/access/share/card" variant="ghost" size="sm" icon={Mail} className="self-center">Send my card by email</Button>}

    {allergies && <AllergyList text={allergies} open={allergiesOpen} onClose={() => setAllergiesOpen(false)}
      description={oldAllergies ? OLD_ALLERGIES : 'On your card, and shown to clinicians you share your records with.'}
      action={<Button to="/profile#health-information" variant="primary" onClick={() => setAllergiesOpen(false)}>Edit allergies</Button>} />}

    <Drawer open={open} onClose={close} title="Your card photo" icon={<IconChip icon={Camera} tone="brand" />}
      description="Clinicians see it when you share your records, so they know it’s you."
      footer={<>
        {photo.url && <Button variant="danger" icon={Trash2} className="mr-auto" loading={busy === 'removing'} disabled={busy !== null} onClick={() => void remove()}>Remove</Button>}
        <Button disabled={busy === 'saving' || busy === 'removing'} onClick={() => picker.current?.click()}>Choose another</Button>
        <ButtonR ref={saveButton} variant="primary" loading={busy === 'saving'} disabled={!prepared || busy !== null} onClick={() => void save()}>Save photo</ButtonR></>}>
      <div className="flex flex-col items-center gap-4 py-2">
        <div className="relative size-44 overflow-hidden rounded-2xl bg-tray ring-1 ring-line">
          {preview ? <img src={preview} alt="Your new photo, cropped to a square" width={PHOTO_SIDE} height={PHOTO_SIDE} className="size-full object-cover" />
            : busy !== 'preparing' && photo.url ? <img src={photo.url} alt="Your photo" width={PHOTO_SIDE} height={PHOTO_SIDE} className="size-full object-cover" />
            : <span role="status" className="absolute inset-0 flex items-center justify-center text-[13px] text-ink-3">{busy === 'preparing' ? 'Preparing your photo…' : 'No photo chosen'}</span>}
        </div>
        <p className="m-0 max-w-xs text-center text-[13px] text-ink-3">A clear photo of your face, like a passport photo. It’s cropped to a square, and nothing else from the file is sent.</p>
      </div>
    </Drawer>
  </div>
}

/**
 * What the allergies on a card open: the patient's text, whole and as they wrote it (Lane D), with no number and nothing split.
 */
export function AllergyList({ text, open, onClose, description, action }: { text: string; open: boolean; onClose: () => void; description?: string; action?: ReactNode }) {
  return <Drawer open={open} onClose={onClose} title="Allergies" icon={<IconChip icon={CircleAlert} tone="warn" />} description={description}
    footer={<><Button onClick={onClose}>Close</Button>{action}</>}>
    <p className="m-0 rounded-xl bg-warn-soft/50 px-4 py-3 text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere] text-ink ring-1 ring-line">{withLines(text)}</p>
  </Drawer>
}

/** The allergies on a card: the patient's text, what to know of it on paper (`note`), and what opens it. The one never comes without the other, as the front may say "See list". */
export interface CardAllergies { text: string; onOpen: () => void; note?: string }

/**
 * The card itself, as it looks wherever it appears: on Home and Profile, and on the preview of the page a provider will open
 * (off until its link works, CARD_LINK_OPENS). Everything on it is sized to its own width (--cq, a hundredth of it: index.css), so it is the same card, in the same proportion
 * (ISO ID-1, 85.6 × 54 mm), at any size. The wrapper sways a little when idle; the card leans toward a mouse and a light
 * follows it (through CSS variables, never React state). `medallion` replaces the portrait with a control (the photo
 * picker).
 */
export function CardFace({ name, hid, verified, facts, allergies = null, factsNote = null, medallion, face, label = 'Patient card', still = false }: {
  name: string
  hid: ReactNode
  verified: boolean | null
  facts: ReadonlyArray<readonly [string, string]>
  allergies?: CardAllergies | null
  /** Printed in the place of blood group, genotype and allergies while they aren't known: that is never left blank (HCS-04). */
  factsNote?: string | null
  medallion?: ReactNode
  face: ReactNode
  label?: string
  /** No sway, lean or sheen: for a still preview, such as inside an email. */
  still?: boolean
}) {
  const card = useRef<HTMLElement>(null)
  // The card leans toward a mouse or pen, up to a few degrees, and the glare follows; it settles back as the pointer
  // leaves. Not on touch (that would fight scrolling), and not where the person asked for less motion.
  const tilt = (event: React.PointerEvent<HTMLElement>) => {
    const el = card.current
    if (!el || still || event.pointerType === 'touch' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const box = el.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height
    el.style.setProperty('--hid-rx', `${((0.5 - y) * 9).toFixed(2)}deg`)
    el.style.setProperty('--hid-ry', `${((x - 0.5) * 12).toFixed(2)}deg`)
    el.style.setProperty('--hid-mx', `${(x * 100).toFixed(1)}%`)
    el.style.setProperty('--hid-my', `${(y * 100).toFixed(1)}%`)
    el.dataset.lit = 'true'
  }
  const untilt = () => {
    const el = card.current
    if (!el) return
    for (const name of ['--hid-rx', '--hid-ry', '--hid-mx', '--hid-my']) el.style.removeProperty(name)
    delete el.dataset.lit
  }
  // There is room for about ten letters: where those could read as no allergy, "See list" stands in their place (Lane D).
  const front = allergies && allergiesOnFront(allergies.text)
  const allAllergies = allergies && withLines(allergies.text)
  return <div className={cx('hid-card-sizes @container mx-auto w-full max-w-[480px] [perspective:1100px]', !still && 'motion-safe:animate-[hid-card-idle_7s_ease-in-out_infinite] motion-safe:hover:[animation-play-state:paused]')}>
    <section ref={card} aria-label={`${name}’s Health ID card`} onPointerMove={tilt} onPointerLeave={untilt}
      className="hid-card relative isolate aspect-[1.586/1] w-full overflow-hidden rounded-[calc(var(--cq)*4.6)] text-white select-none [background:linear-gradient(135deg,#1570ef_0%,#0d3f99_36%,#071a3d_68%,#02050b_100%)] shadow-[0_28px_50px_-26px_rgba(2,5,11,.85),0_2px_6px_rgba(16,24,40,.14)]">
      <CardPrint />
      {/* Light: a glare that follows the pointer, and a sheen that passes over every few seconds. */}
      {!still && <span aria-hidden="true" className="hid-card-glare pointer-events-none absolute inset-0 mix-blend-soft-light print:hidden" />}
      {!still && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/2 print:hidden bg-[linear-gradient(100deg,transparent_0%,rgba(255,255,255,.14)_50%,transparent_100%)] motion-safe:animate-[hid-card-sheen_7s_ease-in-out_infinite]" />}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-white/15 ring-inset" />

      {/* The top: the logo and what the card is. */}
      <img src={logoSrc} alt="Health ID" width={890} height={264} className="absolute top-[calc(var(--cq)*7.2)] left-[calc(var(--cq)*7.5)] h-[calc(var(--cq)*5.6)] w-auto brightness-0 invert" />
      <span className="absolute top-[calc(var(--cq)*8.2)] right-[calc(var(--cq)*7.5)] text-[calc(var(--cq)*3)] leading-none font-medium tracking-[.12em] text-white/80 uppercase">{label}</span>

      {/* The chip and the contactless mark, where a card has them. */}
      <span aria-hidden="true" className="absolute top-[calc(var(--cq)*19.5)] left-[calc(var(--cq)*7.5)] h-[calc(var(--cq)*8.6)] w-[calc(var(--cq)*11.2)] overflow-hidden rounded-[calc(var(--cq)*1.6)] [background:linear-gradient(135deg,#eef2f6_0%,#b9c2cc_40%,#e6ebf0_62%,#a7b0bb_100%)] shadow-[inset_0_0_0_1px_rgba(40,50,60,.35),0_1px_2px_rgba(0,0,0,.4)]">
        <span className="absolute inset-x-0 top-1/3 h-px bg-black/25" /><span className="absolute inset-x-0 top-2/3 h-px bg-black/25" />
        <span className="absolute inset-y-0 left-[30%] w-px bg-black/25" /><span className="absolute inset-y-0 left-[70%] w-px bg-black/25" />
        <span className="absolute top-1/3 bottom-1/3 left-[30%] right-[30%] rounded-[calc(var(--cq)*.6)] border border-black/25" />
      </span>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="absolute top-[calc(var(--cq)*21.1)] left-[calc(var(--cq)*20.5)] h-[calc(var(--cq)*5.4)] w-auto text-white/75" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M8.5 8.5a5 5 0 0 1 0 7" /><path d="M12 6a8.5 8.5 0 0 1 0 12" /><path d="M15.5 3.5a12 12 0 0 1 0 17" />
      </svg>

      {/* The medallion: the holder's portrait in engraved rings, where a premium card has its emblem. */}
      <div className="absolute top-[calc(var(--cq)*16)] right-[calc(var(--cq)*8)] size-[calc(var(--cq)*25)]">
        {medallion ?? <span className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-full bg-[#071a3d] ring-[calc(var(--cq)*.5)] ring-white/25">{face}</span>}
      </div>

      {/* What an emergency team needs first, printed under the chip; while it isn't known, the card says so. */}
      {factsNote ? <p className="absolute top-[calc(var(--cq)*31)] left-[calc(var(--cq)*7.5)] m-0 w-[calc(var(--cq)*59)] text-[calc(var(--cq)*3.4)] leading-tight font-medium tracking-[.02em] text-white/90">{factsNote}</p>
        : (facts.length > 0 || allergies) && <dl className={cx('absolute top-[calc(var(--cq)*30.5)] left-[calc(var(--cq)*7.5)] m-0 flex w-[calc(var(--cq)*59)]', facts.some(([, value]) => value.length > SHORT) ? 'gap-[calc(var(--cq)*2.5)]' : 'gap-[calc(var(--cq)*3.5)]')}>
        {/* Never wider than this: an old answer in the patient's own words leaves the allergies their place. */}
        {facts.map(([factLabel, value]) => <div key={factLabel} className={cx('min-w-0 shrink-0', factLabel === 'Blood' ? 'max-w-[calc(var(--cq)*15)]' : 'max-w-[calc(var(--cq)*18)]')}>
          <dt className="text-[calc(var(--cq)*3)] leading-none font-medium tracking-[.06em] text-white/80 uppercase">{factLabel}</dt>
          {/* An old answer in the patient's own words is smaller, over two lines, so that its end isn't cut off. It never breaks at a
              hyphen: "AB-" alone on the first line would read as another blood group. */}
          <dd title={value} className={cx('m-0 mt-[calc(var(--cq)*1.4)] font-semibold tracking-[.02em] text-white', value.length > SHORT ? 'line-clamp-2 text-[calc(var(--cq)*2.6)] leading-[1.2] break-words' : 'truncate text-[calc(var(--cq)*3.6)] leading-none')}>{value.length > SHORT ? value.replaceAll('-', '\u2011') : value}</dd></div>)}
        {allergies && <div className="min-w-0 flex-1">
          <dt className="text-[calc(var(--cq)*3)] leading-none font-medium tracking-[.06em] text-white/80 uppercase">{front?.more === 0 ? 'Allergy' : 'Allergies'}</dt>
          {/* A pill, so it reads as something to tap; its target reaches 44px above and below. */}
          <dd className="m-0 mt-[calc(var(--cq)*.8)]"><button type="button" onClick={allergies.onOpen} title={allAllergies ?? undefined} className="relative flex max-w-full cursor-pointer items-center gap-[calc(var(--cq)*1)] rounded-full border-0 bg-white/15 py-[calc(var(--cq)*.8)] pr-[calc(var(--cq)*.8)] pl-[calc(var(--cq)*1.8)] text-left font-[inherit] text-white ring-1 ring-white/40 after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-[''] hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-white">
            <span className="truncate text-[calc(var(--cq)*3.2)] leading-none font-medium tracking-[.02em]">{front ? front.first : 'See list'}</span>
            {front && front.more > 0 && <span className="shrink-0 rounded-full bg-white/20 px-[calc(var(--cq)*1.2)] py-[calc(var(--cq)*.5)] text-[calc(var(--cq)*3)] leading-none font-semibold">+{front.more}</span>}
            <span className="sr-only">, all allergies: {allAllergies}. Open the list.</span></button></dd></div>}
      </dl>}

      {/* The holder: name, NIN and the ID. */}
      <div className="absolute right-[calc(var(--cq)*7.5)] bottom-[calc(var(--cq)*6.5)] left-[calc(var(--cq)*7.5)] flex items-end justify-between gap-[calc(var(--cq)*4)]">
        <div className="min-w-0">
          {/* The whole name, over two lines if it must, a step smaller when long; the NIN mark beside it, never cut off (HCS-05). */}
          <p className="m-0 flex items-start gap-[calc(var(--cq)*1.2)] text-white/90">
            <span className={cx('line-clamp-2 min-w-0 font-medium tracking-[.12em] break-words uppercase', (name?.length ?? 0) > 28 ? 'text-[calc(var(--cq)*2.8)] leading-[1.2]' : 'text-[calc(var(--cq)*3.2)] leading-[1.15]')}>{name}</span>
            {verified !== null && (verified ? <BadgeCheck className="mt-[calc(var(--cq)*.15)] size-[calc(var(--cq)*2.9)] shrink-0 text-[#8ee6c1]" aria-label="NIN verified" />
              : <CircleAlert className="mt-[calc(var(--cq)*.15)] size-[calc(var(--cq)*2.9)] shrink-0 text-amber-200" aria-label="NIN not verified" />)}</p>
          {/* "Health ID copied." sits under the code, out of the holder's flow, so the name never moves when it shows (R1-HCS-05). */}
          <div className="mt-[calc(var(--cq)*1.8)] text-[calc(var(--cq)*4.9)] leading-none font-medium tracking-[.16em] whitespace-nowrap text-[#eef3fb] [filter:drop-shadow(0_1px_0_rgba(0,0,0,.45))] [&_.patient-hid]:gap-0 [&_.patient-hid-code]:p-0 [&_.patient-hid-code]:text-[calc(var(--cq)*4.9)] [&_.patient-hid-code]:leading-none [&_.patient-hid-code]:font-medium [&_.patient-hid-code]:tracking-[.16em] [&_.patient-hid-code]:whitespace-nowrap [&_.patient-hid-code]:text-[#eef3fb] [&_.patient-hid]:relative [&_.patient-hid-note]:absolute [&_.patient-hid-note]:top-full [&_.patient-hid-note]:left-0 [&_.patient-hid-note]:mt-[calc(var(--cq)*1.2)] [&_.patient-hid-note]:text-[calc(var(--cq)*3)] [&_.patient-hid-note]:tracking-normal [&_.patient-hid-note]:text-white/80">{hid}</div>
        </div>
      </div>
    </section>
    {/* Paper opens no list: the allergies are printed whole under the card, as the front has room for one at most. */}
    {allergies && !factsNote && <div data-card-allergies="" aria-hidden="true" className="mt-3 hidden break-inside-avoid text-black print:block">
      <p className="m-0 text-[13px] font-semibold">Allergies</p>
      <p className="m-0 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]">{allAllergies}</p>
      {allergies.note && <p className="m-0 mt-1 text-[11px]">{allergies.note}</p>}
    </div>}
  </div>
}

/**
 * The back of the card: a QR code holding only the Health ID (no link, no record, nothing else), on a white panel so any
 * camera reads it, with what it does said beside it. A healthcare provider scans it with "Scan card" in Find a patient;
 * the records still open only once the patient approves, or gives their Access PIN.
 */
export function CardBack({ name, hid }: { name: string; hid: string }) {
  return <div className="hid-card-sizes @container mx-auto w-full max-w-[480px]">
    <section aria-label={`${name}’s Health ID card, back`}
      className="relative isolate aspect-[1.586/1] w-full overflow-hidden rounded-[calc(var(--cq)*4.6)] text-white [background:linear-gradient(135deg,#1570ef_0%,#0d3f99_36%,#071a3d_68%,#02050b_100%)] shadow-[0_28px_50px_-26px_rgba(2,5,11,.85),0_2px_6px_rgba(16,24,40,.14)]">
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-white/15 ring-inset" />
      {/* The magnetic stripe, where a card has it. */}
      <span aria-hidden="true" className="absolute inset-x-0 top-[calc(var(--cq)*7)] h-[calc(var(--cq)*10)] bg-[#02050b]" />
      <div className="absolute right-[calc(var(--cq)*7.5)] bottom-[calc(var(--cq)*7)] left-[calc(var(--cq)*7.5)] flex items-end gap-[calc(var(--cq)*5)]">
        <div className="shrink-0 rounded-[calc(var(--cq)*2.4)] bg-white p-[calc(var(--cq)*1.2)]">
          <QrCode text={hid} label={`QR code of the Health ID ${hid}`} className="block size-[calc(var(--cq)*30)]" />
        </div>
        <div className="flex min-w-0 flex-col gap-[calc(var(--cq)*1.6)] pb-[calc(var(--cq)*.6)]">
          <p className="m-0 text-[calc(var(--cq)*4.2)] leading-tight font-semibold">Scan the QR code to access details</p>
          <p className="m-0 text-[calc(var(--cq)*3.1)] leading-snug text-white/85">For healthcare providers on Health ID. Records open only after the patient approves.</p>
          <p className="m-0 text-[calc(var(--cq)*3.6)] leading-none font-medium tracking-[.14em] whitespace-nowrap text-[#eef3fb]">{hid}</p>
        </div>
      </div>
    </section>
  </div>
}

/** Blood group and genotype as the card prints them, each only where it is known. */
export function cardFacts(bloodGroup?: string | null, genotype?: string | null): Array<readonly [string, string]> {
  const facts: Array<readonly [string, string]> = []
  if (bloodGroup) facts.push(['Blood', bloodGroup])
  if (genotype) facts.push(['Genotype', genotype])
  return facts
}

/**
 * The card's engraving, all in white at low strength so it reads as print, not decoration: fine wave guilloche, a frame
 * of micro-text ("HEALTH ID" repeated, as security printing has), and the rosette rings round the medallion with the
 * brand's fingerprint mark behind. Decoration only; sized in the card's own units.
 */
function CardPrint() {
  const waves = Array.from({ length: 34 }, (_, i) => {
    const y = 6 + i * 7.4, a = 3 + (i % 5) * 0.6, phase = i * 9
    let d = `M -10 ${y}`
    for (let x = -10; x <= 410; x += 10) d += ` L ${x} ${(y + a * Math.sin((x + phase) / 26)).toFixed(2)}`
    return d
  })
  const micro = Array.from({ length: 40 }, () => 'HEALTH ID ').join('· ')
  return <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 400 252">
    <defs>
      <radialGradient id="hid-glow" cx="0%" cy="0%" r="80%"><stop offset="0" stopColor="#4ea2ff" stopOpacity=".35" /><stop offset="1" stopColor="#4ea2ff" stopOpacity="0" /></radialGradient>
      <path id="hid-frame" d="M 26 12 H 374 A 14 14 0 0 1 388 26 V 226 A 14 14 0 0 1 374 240 H 26 A 14 14 0 0 1 12 226 V 26 A 14 14 0 0 1 26 12 Z" />
      <mask id="hid-medallion-hole"><rect width="400" height="252" fill="#fff" /><circle cx="318" cy="114" r="50" fill="#000" /></mask>
    </defs>
    <rect width="400" height="252" fill="url(#hid-glow)" />
    <g fill="none" stroke="#fff" strokeOpacity=".055" strokeWidth=".6" mask="url(#hid-medallion-hole)">{waves.map(d => <path key={d} d={d} />)}</g>
    {/* Micro-text frame, with a hairline inside it. */}
    <text fill="#fff" fillOpacity=".2" fontSize="3.6" letterSpacing=".9" fontWeight="600"><textPath href="#hid-frame">{micro}</textPath></text>
    <rect x="16.5" y="16.5" width="367" height="219" rx="11" fill="none" stroke="#fff" strokeOpacity=".08" strokeWidth=".6" />
    {/* Rosette rings round the medallion. */}
    <g fill="none" stroke="#fff" strokeOpacity=".12" strokeWidth=".55">
      {Array.from({ length: 36 }, (_, i) => <ellipse key={i} cx="318" cy="114" rx="66" ry="53" transform={`rotate(${i * 10} 318 114)`} />)}
    </g>
    <circle cx="318" cy="114" r="54" fill="none" stroke="#fff" strokeOpacity=".22" strokeWidth=".8" />
    <circle cx="318" cy="114" r="57" fill="none" stroke="#fff" strokeOpacity=".1" strokeWidth=".6" strokeDasharray="1.2 2" />
    <image href={markSrc} x="0" y="120" height="150" width="150" opacity=".05" style={{ filter: 'brightness(0) invert(1)' }} />
  </svg>
}
