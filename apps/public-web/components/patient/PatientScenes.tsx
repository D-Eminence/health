import Image from 'next/image'
import type { CSSProperties } from 'react'
import { Glass, Mesh } from '@/components/provider/Scenes'
import { Cursor } from '@/components/provider/Cursor'
import { Stage } from '@/components/provider/Stage'
import { Typed, typedEnd } from '@/components/provider/Typed'

/**
 * Patient scenes on the blue mesh, recreated from the real Health ID patient app with
 * the sample patient Adaeze Okafor (never a real person). Like the provider scenes, each
 * loops while on screen inside a fixed frame, and the pointer presses the real controls.
 */

const at = (seconds: number) => ({ '--at': `${seconds}s` }) as CSSProperties

/* ---------- Join: type a name, create the Health ID, the box flips to the card ---------- */
const NAME = 'Adaeze Okafor'
export function JoinScene() {
  const typeStart = 1.1
  const typed = typedEnd(NAME, typeStart, 0.09)
  const press = typed + 0.8
  return (
    <Mesh variant={2} className="scene scene--ehr">
      <Stage seconds={press + 3.6}>
        <Glass className="scene-a flip" style={{ '--flip': `${press + 0.35}s` } as CSSProperties}>
          <div className="flip-inner">
            <div className="flip-face">
              <div className="app-card find-card">
                <p className="app-label">Your full name</p>
                <span className="app-input app-input--full" data-cur="1" data-cur-x="0.4"><Typed text={NAME} start={typeStart} speed={0.09} /><span className="caret" style={at(typeStart - 0.2)} /></span>
                <span className="app-btn app-btn--primary app-btn--block press-target" data-cur="2" style={{ '--press': `${press}s` } as CSSProperties}>Create my Health ID</span>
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

/* ---------- Approve: a hospital asks; Approve and Deny are equal; the patient approves ---------- */
export function ApproveScene({ label = 'You' }: { label?: string }) {
  const press = 2.2
  return (
    <Mesh variant={3} className="scene scene--approve-live">
      <Stage seconds={6.5}>
        <Glass className="scene-a">
          <div className="app-card req-card">
            <p className="req-head"><span className="req-icon" aria-hidden="true">🏥</span><span><b>Ikeja Medical Centre</b><small>wants to see your records for 60 minutes</small></span></p>
            <p className="app-meta">Reason given: &ldquo;Follow-up consultation&rdquo;</p>
            <p className="app-meta">Nothing is shared until you approve.</p>
            <div className="req-actions">
              <span className="at-out" style={at(press + 0.3)}><span className="req-pair">
                <span className="app-btn">Deny</span>
                <span className="app-btn app-btn--primary press-target" data-cur="1" style={{ '--press': `${press}s` } as CSSProperties}>Approve</span>
              </span></span>
              <span className="req-done at-in" style={at(press + 0.3)}>✓ Approved for 60 minutes</span>
            </div>
          </div>
        </Glass>
        <Cursor label={label} t={press} />
      </Stage>
    </Mesh>
  )
}

/* ---------- Activity: each time someone opened the record, one line at a time ---------- */
const ACTIVITY = [
  ['Dr Bello at Lagos General Hospital viewed your record', 'Yesterday, 14:20'],
  ['Lagos General Hospital opened your health records', 'Yesterday, 14:18'],
  ['You gave Lagos General Hospital access', '2 days ago'],
] as const
export function ActivityScene() {
  return (
    <Mesh variant={1} className="scene scene--activity">
      <Stage seconds={6.5}>
        <Glass className="scene-a">
          <div className="app-card act-card">
            <p className="app-name">Activity</p>
            <ul className="act-list">
              {ACTIVITY.map(([text, when], index) => (
                <li key={text} className="at-in" style={at(0.6 + index * 0.7)}><i aria-hidden="true" /><span>{text}<small>{when}</small></span></li>
              ))}
            </ul>
          </div>
        </Glass>
      </Stage>
    </Mesh>
  )
}

/* ---------- Records: what participating providers added, arriving under one Health ID ---------- */
const RECORDS = [
  ['Malaria review', 'Lagos General Hospital · Consultation', '🩺'],
  ['Full blood count', 'Lagos General Hospital · Lab result', '🧪'],
  ['Amoxicillin 500 mg', 'Ikeja Pharmacy · Dispensed', '💊'],
] as const
export function RecordsScene() {
  return (
    <Mesh variant={2} className="scene scene--records">
      <Stage seconds={6}>
        <Glass className="scene-a">
          <div className="app-card act-card">
            <p className="app-name">Latest from your providers</p>
            <p className="app-meta">Health ID · HID-ADA2345</p>
            <ul className="rec-list">
              {RECORDS.map(([title, from, icon], index) => (
                <li key={title} className="at-in" style={at(0.7 + index * 0.8)}><span className="rec-icon" aria-hidden="true">{icon}</span><span><b>{title}</b><small>{from}</small></span></li>
              ))}
            </ul>
          </div>
        </Glass>
      </Stage>
    </Mesh>
  )
}

export const PATIENT_SCENES = { join: JoinScene, approve: ApproveScene, activity: ActivityScene, records: RecordsScene } as const

/* ---------- Roles: what each person at the facility can open, by their role ---------- */
const ROLES = [
  ['Dr Tunde Bello', 'Doctor', [['Records', true], ['Orders', true], ['Payments', false]]],
  ['Amaka Eze', 'Lab scientist', [['Lab requests', true], ['Results', true], ['Notes', false]]],
  ['Musa Bello', 'Cashier', [['Payments', true], ['Records', false], ['Results', false]]],
] as const
export function RoleScene() {
  return (
    <Mesh variant={2} className="scene scene--roles">
      <Stage seconds={6.5}>
        <Glass className="scene-a">
          <div className="app-card act-card">
            <p className="app-name">Who can open what</p>
            <p className="app-meta">Lagos General Hospital · by role</p>
            <ul className="role-list">
              {ROLES.map(([name, role, rights], index) => (
                <li key={name} className="at-in" style={at(0.6 + index * 0.8)}>
                  <span className="role-who"><b>{name}</b><small>{role}</small></span>
                  <span className="role-rights">
                    {rights.map(([right, allowed], r) => (
                      <span key={right} className={`chip ${allowed ? 'chip--green' : 'chip--muted'} at-in`} style={at(0.9 + index * 0.8 + r * 0.15)}>{allowed ? '✓' : '✕'} {right}</span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Glass>
      </Stage>
    </Mesh>
  )
}

/* ---------- Emergency: the patient cannot approve; a doctor opens emergency access with a reason, and it is recorded ---------- */
const EMERGENCY_REASON = 'Unconscious on arrival, A&E'
export function EmergencyScene() {
  const typeStart = 1
  const typed = typedEnd(EMERGENCY_REASON, typeStart, 0.05)
  const press = typed + 0.7
  return (
    <Mesh variant={3} className="scene scene--emergency">
      <Stage seconds={press + 3.4}>
        <Glass className="scene-a">
          <div className="app-card req-card">
            <p className="req-head"><span className="req-icon req-icon--alert" aria-hidden="true">!</span><span><b>Emergency access</b><small>The patient cannot approve right now</small></span></p>
            <p className="app-label">Reason</p>
            <span className="app-input app-input--full" data-cur="1" data-cur-x="0.5"><Typed text={EMERGENCY_REASON} start={typeStart} speed={0.05} /><span className="caret" style={at(typeStart - 0.2)} /></span>
            <div className="req-actions">
              <span className="at-out" style={at(press + 0.3)}><span className="app-btn app-btn--primary app-btn--block press-target" data-cur="2" style={{ '--press': `${press}s` } as CSSProperties}>Open emergency access</span></span>
              <span className="req-done req-done--amber at-in" style={at(press + 0.3)}>Opened for 60 minutes · recorded</span>
            </div>
          </div>
        </Glass>
        <div className="cur-layer at-out" style={at(press + 1.2)}><Cursor label="Doctor" t={typeStart - 0.3} t2={press} /></div>
      </Stage>
    </Mesh>
  )
}
