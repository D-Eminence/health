import Image from 'next/image'
import { PROVIDER_HERO, PROVIDER_HERO_VIEW } from '@/content/provider'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { ROUTES } from '@/content/site'
import { InView } from '@/components/motion/InView'
import { Mesh } from './Scenes'
import { WordReveal } from '@/components/motion/WordReveal'

/**
 * The provider hero (owner's reference, 2026-12-18): the promise centred over the
 * Health ID mark grid, two actions on a hairline, a dotted rule, then the real EHR
 * home of the demo hospital set wide between the page rails. The dashboard rises
 * in once; two parts of it glow softly twice.
 */
export function ProviderHero() {
  return (
    <section className="provider-hero relative isolate overflow-hidden bg-white">
      <div className="page-wrap flex flex-col items-center gap-5 pt-14 text-center sm:pt-20">
        <WordReveal as="h1" className="t-h1 hero-title" step={0.06} parts={[PROVIDER_HERO.headline + ' ', { text: PROVIDER_HERO.headlineAccent, className: 'text-metal hero-accent' }]} />
        <WordReveal className="t-lede max-w-[560px]" step={0.02} delay={0.7} parts={[PROVIDER_HERO.lede]} />
      </div>
      <div className="hero-actions-rule">
        <div className="button-pair">
          <HeroDemoButton href={ROUTES.providerApplication}>{PROVIDER_HERO.primary}</HeroDemoButton>
          <HeroDemoButton href="#demo" variant="secondary">{PROVIDER_HERO.secondary}</HeroDemoButton>
        </div>
      </div>
      <div className="hero-dotted" aria-hidden="true" />
      <Mesh variant={1} className="hero-wide-mesh">
      <InView className="hero-wide" amount={0.08}>
        <div className="snippet-inner">
          <Image {...PROVIDER_HERO_VIEW.image} sizes="(min-width: 1180px) 1180px, 100vw" priority className="snippet-image" />
          <span aria-hidden="true" className="snippet-box" style={{ left: '20.4%', top: '23.6%', width: '25.8%', height: '18.4%', '--spot-delay': '1.2s' } as React.CSSProperties} />
          <span aria-hidden="true" className="snippet-box" style={{ left: '20.4%', top: '81.6%', width: '50.4%', height: '6.8%', '--spot-delay': '1.6s' } as React.CSSProperties} />
        </div>
      </InView>
      </Mesh>
    </section>
  )
}
