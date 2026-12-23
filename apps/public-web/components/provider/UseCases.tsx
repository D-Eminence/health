import type { CSSProperties } from 'react'
import Image from 'next/image'
import { PROVIDER_USES } from '@/content/provider'
import { InView } from '@/components/motion/InView'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { Mesh } from './Scenes'
import { WordReveal } from '@/components/motion/WordReveal'
import { SwipeRail } from '@/components/shared/SwipeRail'
import { StackSettle } from './StackSettle'

/** One panel per kind of facility: what they use, one line, one action, and the real screen they would work in. */
export function UseCases() {
  return (
    <section className="bg-white py-16 sm:py-24" aria-label="Who it is for">
      <div className="page-wrap">
        <WordReveal as="h2" className="t-h2 max-w-[640px]" parts={[PROVIDER_USES.title]} />
        <SwipeRail className="use-rail" label="Facility panels">
          {PROVIDER_USES.items.map((item, index) => (
            <InView key={item.id} className="use-screen" amount={0.2} style={{ '--i': index } as CSSProperties}>
              <Mesh variant={item.mesh as 1 | 2 | 3} className="use-panel" pulse={false}>
                <div className="use-copy">
                  <h3 className="use-title">{item.title}</h3>
                  <p className="use-text">{item.text}</p>
                  <HeroDemoButton href="#demo" variant="secondary" className="use-button">{PROVIDER_USES.action}</HeroDemoButton>
                </div>
                <div className="use-shot">
                  <div className="browser">
                    <div className="browser-bar" aria-hidden="true">
                      <span className="browser-dots"><i /><i /><i /></span>
                      <span className="browser-address">{item.address}</span>
                      <span className="browser-dots browser-dots--ghost"><i /><i /><i /></span>
                    </div>
                    <Image src={item.image} alt={item.alt} width={2160} height={1350} sizes="(min-width: 1024px) 640px, 90vw" className="snippet-image" />
                  </div>
                </div>
              </Mesh>
            </InView>
          ))}
        </SwipeRail>
        <StackSettle selector=".use-rail > .use-screen" />
      </div>
    </section>
  )
}
