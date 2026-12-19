import { PROVIDER_TRUST } from '@/content/provider'
import { WordReveal } from '@/components/motion/WordReveal'
import { ActivityScene, ApproveScene, EmergencyScene, RoleScene } from '@/components/patient/PatientScenes'
import { TrustShowcase } from './TrustShowcase'
import { SwipeRail } from '@/components/shared/SwipeRail'

/** Each control's own scene, in the order of PROVIDER_TRUST.items, with how long it plays once. */
const TRUST_SCENES = [
  { scene: <ApproveScene label="Patient" />, seconds: 6.5 },
  { scene: <ActivityScene />, seconds: 6.5 },
  { scene: <RoleScene />, seconds: 6.5 },
  { scene: <EmergencyScene />, seconds: 7.5 },
] as const

/**
 * Patients stay in control, in the same language as the product pages' steps (owner, 2026-12-19):
 * the four controls, numbered, beside a live scene that changes to match the control in view.
 */
export function Trust() {
  return (
    <section className="trust-screen screen-section product-steps border-t border-line bg-white" aria-labelledby="trust-title">
      <div className="page-wrap">
        <div className="flex max-w-[640px] flex-col gap-4">
          <WordReveal as="h2" id="trust-title" className="t-h2" parts={[PROVIDER_TRUST.title]} />
          <WordReveal className="t-lede" step={0.02} delay={0.3} parts={[PROVIDER_TRUST.lede]} />
        </div>
        {/* Wide screens: the list beside one scene that follows it. */}
        <div className="trust-wide">
          <TrustShowcase items={PROVIDER_TRUST.items.map((item, index) => ({ title: item.title, text: item.text, ...TRUST_SCENES[index]! }))} />
        </div>
        {/* Phones and tablets: one card per control, its scene above its words, swiped one at a time,
            so the scene and what it shows are always on screen together (owner, 2026-12-19). */}
        <SwipeRail as="ul" className="product-blocks product-rail trust-rail" label="Patients stay in control">
          {PROVIDER_TRUST.items.map((item, index) => (
            <li key={item.title} className="product-block">
              {TRUST_SCENES[index]!.scene}
              <div className="product-copy">
                <h3 className="product-name"><span className="product-step-n" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>{item.title}</h3>
                <p className="product-text">{item.text}</p>
              </div>
            </li>
          ))}
        </SwipeRail>
      </div>
    </section>
  )
}
