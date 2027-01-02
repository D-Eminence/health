import Image from 'next/image'
import type { CSSProperties, ReactNode } from 'react'
import { Typed, typedEnd } from './Typed'
import { Cursor } from './Cursor'
import { Stage } from './Stage'

/**
 * Product scenes on the blue mesh. Each recreates a real Health ID screen (demo
 * tenant, sample data, the product's own words and statuses) as live markup, so
 * it can be acted out: typing, a press, a status changing. Every beat is timed
 * from the moment the stage starts playing (Stage sets data-inview); the stage loops
 * so each scene plays again. Reduced motion shows the finished state once.
 */

const PULSE = 'M0 60 H120 l14 -6 l10 6 h26 l8 -34 l10 64 l9 -40 l7 10 h40 l12 -8 l12 8 H420 h120 l14 -6 l10 6 h26 l8 -34 l10 64 l9 -40 l7 10 h40 l12 -8 l12 8 H900'

export function Pulse({ top = '62%' }: { top?: string }) {
  return (
    <svg className="mesh-pulse" style={{ top }} viewBox="0 0 900 120" preserveAspectRatio="none" aria-hidden="true">
      <path d={PULSE} className="mesh-pulse-trace" />
      <path d={PULSE} className="mesh-pulse-run" pathLength={1000} />
    </svg>
  )
}

const PULSE_TOP = { 1: '64%', 2: '22%', 3: '78%', dark: '40%' } as const

export function Mesh({ variant = 1, className, children, pulse = true }: { variant?: 1 | 2 | 3 | 'dark'; className?: string; children: ReactNode; pulse?: boolean }) {
  return (
    <div className={`mesh${className ? ` ${className}` : ''}`} style={{ '--mesh': `url('/brand/mesh/blue-${variant}.webp')` } as CSSProperties}>
      {pulse ? <Pulse top={PULSE_TOP[variant]} /> : null}
      {children}
    </div>
  )
}

export function Glass({ className, children, style }: { className?: string; children: ReactNode; style?: CSSProperties }) {
  return <div className={`glass${className ? ` ${className}` : ''}`} style={style}>{children}</div>
}

const at = (seconds: number) => ({ '--at': `${seconds}s` }) as CSSProperties

/* ---------- EHR: type a Health ID, press Find, the patient comes up ---------- */
const HID_TAIL = 'ADA2345'
export function EhrScene() {
  const typeStart = 1.1
  const typed = typedEnd(HID_TAIL, typeStart, 0.16)
  const press = typed + 0.9
  return (
    <Mesh variant={1} className="scene scene--ehr">
      <Stage seconds={7.5}>
      <Glass className="scene-a flip" style={{ '--flip': `${press + 0.35}s` } as CSSProperties}>
        <div className="flip-inner">
          <div className="flip-face">
            <div className="app-card find-card">
          <p className="app-label">Health ID</p>
          <div className="find-row">
            <span className="app-input" data-cur="1" data-cur-x="0.5"><span className="app-input-icon" aria-hidden="true">▤</span><span className="mono">HID-<Typed text={HID_TAIL} start={typeStart} speed={0.16} /></span><span className="caret" style={at(typeStart - 0.2)} /></span>
            <span className="app-btn app-btn--primary press-target" data-cur="2" style={{ '--press': `${press}s` } as CSSProperties}><span className="find-icon" aria-hidden="true">⌕</span>Find</span>
          </div>
          <div className="find-row find-row--sub">
            <span className="app-btn">Scan card</span>
            <span className="app-hint">or type their Health ID</span>
          </div>
        </div>
          </div>
          <div className="flip-face flip-back">
            <Image src="/brand/snippets/card.webp" alt="" aria-hidden width={1074} height={681} sizes="380px" className="flip-card" />
          </div>
        </div>
      </Glass>
      <div className="cur-layer at-out" style={at(press + 0.3)}><Cursor t={typeStart - 0.3} t2={press} /></div>
      </Stage>
    </Mesh>
  )
}

/* ---------- Lab: take payment, register the sample, then the test moves through the lab ---------- */
const LAB_STEPS = ['Waiting for sample', 'Testing', 'Check & release', 'Done'] as const
export function LabScene() {
  const pay = 1.6
  const register = pay + 1.6
  const track = register + 0.6
  return (
    <Mesh variant={2} className="scene scene--lab">
      <Stage seconds={11}>
      <Glass className="scene-a">
        <div className="app-card lab-card">
          <p className="app-name">Adaeze Okafor</p>
          <p className="app-meta">35 y · Female · Health ID ending AAA2</p>
          <div className="chips">
            <span className="chip chip--red"><i />Urgent</span>
            <span className="chip-swap">
              <span className="chip chip--amber at-out" style={at(pay + 0.2)}>Unpaid ₦3,500.00</span>
              <span className="chip chip--green at-in" style={at(pay + 0.2)}>✓ Paid</span>
            </span>
          </div>
          <p className="app-test">Malaria parasite test</p>
          <div className="lab-foot">
            <span className="app-meta">◷ Waiting 18 min</span>
            <span className="btn-swap">
              <span className="at-out" style={at(pay + 0.25)}><span className="app-btn app-btn--soft press-target" data-cur="1" style={{ '--press': `${pay}s` } as CSSProperties}>Take payment</span></span>
              <span className="at-in" style={at(pay + 0.25)}><span className="app-btn app-btn--soft press-target" data-cur="2" style={{ '--press': `${register}s` } as CSSProperties}>Register sample</span></span>
            </span>
          </div>
        </div>
      </Glass>
      <div className="lab-track" aria-hidden="true">
        {LAB_STEPS.map((step, index) => (
          <span key={step} className={index === LAB_STEPS.length - 1 ? 'lab-step lab-step--last' : 'lab-step'}
            style={{ '--in': `${track + index * 1.1}s`, '--out': `${track + (index + 1) * 1.1}s` } as CSSProperties}>
            {index < LAB_STEPS.length - 1 ? <i className="spin" /> : <i className="tick">✓</i>}{step}
          </span>
        ))}
      </div>
      <Cursor t={pay} t2={register} />
      </Stage>
    </Mesh>
  )
}

/* ---------- Pharmacy: the doctor's order arrives typed, then it is dispensed ---------- */
export function PharmacyScene() {
  const land = 1.4
  const dispense = land + 1.8
  return (
    <Mesh variant={3} className="scene scene--rx">
      <Stage seconds={6.5}>
      <Glass className="rx-from at-in" style={at(0.2)}><span className="rx-dot" />Dr Tunde Bello · Consultation</Glass>
      <span className="rx-line" aria-hidden="true" />
      <Glass className="scene-a at-in" style={at(land)}>
        <div className="app-card rx-card2">
          <span className="rx-form" aria-hidden="true">💊<small>Capsule</small></span>
          <div>
            <div className="chips">
              <span className="chip-swap">
                <span className="chip chip--blue at-out" style={at(dispense)}><i />To dispense</span>
                <span className="chip chip--green at-in" style={at(dispense)}>✓ Dispensed</span>
              </span>
              <span className="chip chip--green">✓ Paid</span>
            </div>
            <p className="app-name app-name--lg">Amoxicillin capsules</p>
            <p className="app-meta">500 mg · Capsule</p>
            <p className="app-dose">1 capsule · three times daily</p>
            <p className="app-meta">For 7 days. Finish the course.</p>
          </div>
        </div>
      </Glass>
      </Stage>
    </Mesh>
  )
}

/* ---------- Records Migration: a paper page is scanned and becomes a typed record ---------- */
const MIGRATE_STEPS = [['Photographed', 0.9, 2.1], ['Read', 2.1, 3.7], ['Checked', 3.7, 4.7], ['Added', 4.7, 5.5]] as const
const RECORD_ROWS = [['Visit', '12 Mar 2024'], ['Diagnosis', 'Malaria'], ['Treatment', 'Antimalarial, 3 days']] as const
export function MigrateScene() {
  // Each step loads, then ticks, and the next one starts: the record builds as it goes
  const scan = 0.9
  const rows = 2.1
  const added = 5.5
  return (
    <Mesh variant={1} className="scene scene--migrate">
      <Stage seconds={8.5}>
      <div className="migrate-stage">
        <span className="paper at-in" style={at(0.2)} aria-hidden="true">
          <b>Okafor A.</b><i /><i /><i className="short" /><i /><i className="short" />
          <span className="scanline" style={at(scan)} />
        </span>
        <span className="migrate-arrow at-in" style={at(rows - 0.2)} aria-hidden="true">→</span>
        <Glass className="migrate-record at-in" style={at(rows - 0.1)}>
          <div className="app-card">
            <p className="app-name">Adaeze Okafor</p>
            {RECORD_ROWS.map(([label, value], index) => (
              <div key={label} className="record-slot">
                <span className="record-skel at-out" style={at(rows + 0.3 + index * 0.4)} aria-hidden="true"><i /><i /></span>
                <p className="record-row at-in" style={at(rows + 0.3 + index * 0.4)}><span>{label}</span><b>{value}</b></p>
              </div>
            ))}
            <p className="record-added at-in" style={at(added)}>✓ Added to her record</p>
          </div>
        </Glass>
      </div>
      <ol className="migrate-steps migrate-steps--load" aria-hidden="true">
        {MIGRATE_STEPS.map(([step, start, done]) => (
          <li key={step} style={{ '--a': `${start}s`, '--b': `${done}s`, '--d': `${done - start}s` } as CSSProperties}>
            <span className="ms-icon"><i className="ms-spin" /><i className="ms-tick">✓</i></span>{step}
          </li>
        ))}
      </ol>
      </Stage>
    </Mesh>
  )
}

/* ---------- Outreach: registered in the field, then linked to their Health ID ---------- */
export function OutreachScene() {
  const link = 1.6
  return (
    <Mesh variant={2} className="scene scene--outreach">
      <Stage seconds={6.5}>
      <Glass className="scene-a">
        <div className="app-card out-card">
          <div className="out-head">
            <p className="app-name">Kemi Balogun</p>
            <span className="chip-swap">
              <span className="chip chip--amber at-out" style={at(link + 0.3)}><i />Waiting to link</span>
              <span className="chip chip--green at-in" style={at(link + 0.3)}>✓ Linked</span>
            </span>
          </div>
          <p className="app-meta">34 years · Female · Ajegunle health week</p>
          <p className="out-link press-target" data-cur="1" data-cur-x="0.4" style={{ '--press': `${link}s` } as CSSProperties}>Next: link their Health ID</p>
          <p className="app-meta">Registered 18 Dec 2026, 21:30</p>
        </div>
      </Glass>
      <Glass className="link-chip at-in" style={at(link + 0.8)}><span className="link-avatar">KB</span><span><b>Linked to their Health ID</b><small>This visit joins Kemi&apos;s record</small></span><span className="link-ok">✓</span></Glass>
      <Cursor t={link} />
      </Stage>
    </Mesh>
  )
}

/* ---------- API: the request types itself out, line by line ---------- */
const API_LINES = [
  "await fetch('/api/v1/identity/patient-lookup', {",
  "  method: 'POST',",
  '  headers: {',
  "    'X-Facility-Id': '<facility>',",
  "    'X-Purpose-Of-Use': 'direct-care',",
  '  },',
  "  body: JSON.stringify({ hid: 'HID-ABCD23' }),",
  '})',
  "// Records need the patient's approval",
] as const
export function ApiScene() {
  const speed = 0.022
  let clock = 0.5
  const lines = API_LINES.map(line => { const start = clock; clock = typedEnd(line, start, speed) + 0.12; return { line, start } })
  return (
    <Mesh variant="dark" className="scene scene--api" pulse={false}>
      <Stage seconds={10}>
      <span className="api-stripes" aria-hidden="true" />
      <Glass className="scene-a">
        <figure className="api-card" aria-label="How a Health ID API request could look">
          <div className="api-card-bar" aria-hidden="true"><span className="browser-dots browser-dots--colour"><i /><i /><i /></span><span>patient-lookup.ts</span></div>
          <pre className="api-card-code">{lines.map(({ line, start }, index) => (
            <span key={index} className={line.startsWith('//') ? 'api-line api-c' : 'api-line'}><span className="api-ln" aria-hidden="true">{index + 1}</span><Typed text={line} start={start} speed={speed} />{'\n'}</span>
          ))}<span className="caret caret--code" style={at(clock)} /></pre>
        </figure>
      </Glass>
      </Stage>
    </Mesh>
  )
}

/* ---------- Trust: the patient's real approval screen, the patient resting on Review ---------- */
export function ApprovalScene() {
  return (
    <Mesh variant={3} className="scene scene--approve">
      <Stage seconds={5.5}>
      <Glass className="scene-a"><Image src="/brand/snippets/reqs.webp" alt="A request to view records waiting for the patient's review in the Health ID app, sample data" width={1074} height={684} sizes="360px" className="glass-shot" data-cur="1" data-cur-x="0.86" data-cur-y="0.62" /></Glass>
      <Cursor label="Patient" t={1.4} />
      </Stage>
    </Mesh>
  )
}

export const SCENES = { ehr: EhrScene, laboratory: LabScene, pharmacy: PharmacyScene, migrate: MigrateScene, outreach: OutreachScene, api: ApiScene } as const
