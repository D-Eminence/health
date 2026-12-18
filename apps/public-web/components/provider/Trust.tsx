import { PROVIDER_TRUST } from '@/content/provider'
import { InView } from '@/components/motion/InView'
import { HealthIcon, type HealthIconName } from '@/components/shared/HealthIcon'
import { ApprovalScene } from './Scenes'
import { WordReveal } from '@/components/motion/WordReveal'

/** Patients stay in control: the approval screen, then the four controls behind it. */
export function Trust() {
  return (
    <section className="trust-screen screen-section border-t border-line bg-white py-16 sm:py-20" aria-label="Patients stay in control">
      <div className="page-wrap grid gap-12 lg:grid-cols-2 lg:items-start lg:gap-16">
        <div className="flex flex-col gap-4">
          <WordReveal as="h2" className="t-h2" parts={[PROVIDER_TRUST.title]} />
          <WordReveal className="t-lede" step={0.02} delay={0.3} parts={[PROVIDER_TRUST.lede]} />
          <InView className="mt-6" amount={0.3}><ApprovalScene /></InView>
        </div>
        <ul className="trust-list">
          {PROVIDER_TRUST.items.map(item => (
            <li key={item.title}>
              <span className={item.strong ? 'trust-tile trust-tile--strong' : 'trust-tile'} aria-hidden="true"><HealthIcon name={item.icon as HealthIconName} size={22} /></span>
              <h3 className="trust-title">{item.title}</h3>
              <p className="trust-text">{item.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
