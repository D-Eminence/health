import type { CSSProperties } from 'react'
import { PROVIDER_TRUST } from '@/content/provider'
import { InView } from '@/components/motion/InView'
import { WordReveal } from '@/components/motion/WordReveal'
import { ApproveScene } from '@/components/patient/PatientScenes'

/**
 * Patients stay in control, in the same language as the product pages' steps (owner, 2026-12-19):
 * the live approval (a hospital asks, the patient approves; Approve and Deny equally easy) beside
 * the four controls behind it, numbered, with no icon tiles.
 */
export function Trust() {
  return (
    <section className="trust-screen screen-section product-steps border-t border-line bg-white" aria-labelledby="trust-title">
      <div className="page-wrap">
        <div className="flex max-w-[640px] flex-col gap-4">
          <WordReveal as="h2" id="trust-title" className="t-h2" parts={[PROVIDER_TRUST.title]} />
          <WordReveal className="t-lede" step={0.02} delay={0.3} parts={[PROVIDER_TRUST.lede]} />
        </div>
        <InView className="product-steps-grid" amount={0.15} attr="shown">
          <div className="product-block product-steps-scene"><ApproveScene label="Patient" /></div>
          <ol className="product-step-list">
            {PROVIDER_TRUST.items.map((item, index) => (
              <li key={item.title} className="product-step" style={{ '--i': index } as CSSProperties}>
                <span className="product-step-n" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <div><h3 className="product-step-title">{item.title}</h3><p className="product-step-body">{item.text}</p></div>
              </li>
            ))}
          </ol>
        </InView>
      </div>
    </section>
  )
}
