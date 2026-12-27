import { PROVIDER_CLOSING } from '@/content/provider'
import { ROUTES } from '@/content/site'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { Mesh } from './Scenes'
import { WordReveal } from '@/components/motion/WordReveal'

/** The last word: one panel on the blue mesh, one line, two actions. */
export function ClosingPanel() {
  return (
    <section aria-label="Get started" className="screen-section bg-white py-6">
      <div className="closing-rails">
      <Mesh variant={2} className="closing-panel">
        <div className="flex flex-col items-center gap-4 px-5 text-center">
          <WordReveal as="h2" className="t-h2 closing-title" parts={[PROVIDER_CLOSING.title]} />
          <p className="closing-text">{PROVIDER_CLOSING.lede}</p>
          <div className="button-pair mt-3">
            <HeroDemoButton href="#demo" variant="secondary">{PROVIDER_CLOSING.secondary}</HeroDemoButton>
            <HeroDemoButton href={ROUTES.providerApplication} className="button-on-dark">{PROVIDER_CLOSING.primary}</HeroDemoButton>
          </div>
        </div>
      </Mesh>
      </div>
    </section>
  )
}
