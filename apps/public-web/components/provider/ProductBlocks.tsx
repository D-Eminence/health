import Link from 'next/link'
import { PROVIDER_PRODUCTS } from '@/content/provider'
import { ROUTES } from '@/content/site'
import { InView } from '@/components/motion/InView'
import { HealthIcon, type HealthIconName } from '@/components/shared/HealthIcon'
import { SCENES } from './Scenes'
import { WordReveal } from '@/components/motion/WordReveal'
import { SwipeRail } from '@/components/shared/SwipeRail'

/** Every product, sold one block at a time: the scene, then the name, one line and the way to its page. */
export function ProductBlocks() {
  return (
    <section id="products" className="scroll-mt-24 border-t border-line bg-white pt-16 sm:pt-24" aria-label="Products">
      <div className="page-wrap">
        <div className="flex max-w-[640px] flex-col gap-4">
          <WordReveal as="h2" className="t-h2" parts={[PROVIDER_PRODUCTS.title]} />
          <WordReveal className="t-lede" step={0.02} delay={0.3} parts={[PROVIDER_PRODUCTS.lede]} />
        </div>
        <SwipeRail as="ul" className="product-blocks product-rail mt-12" label="Products" labels={PROVIDER_PRODUCTS.items.map(item => item.name)}>
          {PROVIDER_PRODUCTS.items.map(item => {
            const Scene = SCENES[item.id]
            return (
              <InView as="li" key={item.id} className="product-block" amount={0.15} attr="shown">
                <Scene />
                <div className="product-copy">
                  <h3 className="product-name"><HealthIcon name={item.icon as HealthIconName} size={22} />{item.name}</h3>
                  <p className="product-text">{item.text}</p>
                  <Link href={ROUTES.product(item.slug)} className="product-link">{item.link}</Link>
                </div>
              </InView>
            )
          })}
        </SwipeRail>
      </div>
    </section>
  )
}
