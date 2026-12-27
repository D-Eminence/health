import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { HealthIcon } from '@/components/shared/HealthIcon'
import { InView } from '@/components/motion/InView'
import { WordReveal } from '@/components/motion/WordReveal'
import { ClosingMesh, PageHero } from '@/components/shared/PageParts'
import { SOLUTIONS_PAGE } from '@/content/pages'
import { findProduct } from '@/content/products'
import { ROUTES, SOLUTION_IMAGES, type SolutionAudienceId } from '@/content/site'

export const metadata: Metadata = {
  title: SOLUTIONS_PAGE.title,
  description:
    'How hospitals, clinics, diagnostic centres, pharmacies and public health programmes use Health ID.',
}

/**
 * Solutions: the five settings the navigation offers, one screen each, with the workflows that
 * differ between them and the products that carry them. Claims come from the product catalogue.
 */
export default function SolutionsPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="solutions-title" headline={SOLUTIONS_PAGE.title} lede={SOLUTIONS_PAGE.lede} />

        {SOLUTIONS_PAGE.audiences.map(audience => {
          const image = SOLUTION_IMAGES[audience.id as SolutionAudienceId]
          return (
            <section key={audience.id} id={audience.id} className="screen-section solution-screen bg-white" aria-labelledby={`${audience.id}-title`}>
              <div className="page-wrap">
                <InView className="solution-grid" amount={0.15} attr="shown">
                  <div className="solution-copy">
                    <WordReveal as="h2" id={`${audience.id}-title`} className="t-h2" parts={[audience.title]} />
                    <p className="t-lede">{audience.lede}</p>
                    <ul className="solution-points">
                      {audience.points.map(point => (
                        <li key={point}><span aria-hidden="true"><HealthIcon name="check" size={15} /></span>{point}</li>
                      ))}
                    </ul>
                    <p className="solution-links">
                      {audience.products.map(slug => {
                        const product = findProduct(slug)
                        return product ? <Link key={slug} href={ROUTES.product(slug)}>{product.name}</Link> : null
                      })}
                    </p>
                  </div>
                  <div className="solution-image">
                    <Image src={image.src} alt={image.alt} fill sizes="(min-width: 1024px) 45vw, 100vw" className="object-cover" style={{ objectPosition: image.position }} />
                  </div>
                </InView>
              </div>
            </section>
          )
        })}

        <ClosingMesh title="Not sure which product you need?" body="Tell us what you run today and we will start from there."
          primary={{ label: 'Book a demo', href: '#demo' }} secondary={{ label: 'See every product', href: ROUTES.products }} />
      </main>
      <SiteFooter />
      <DemoDialog />
    </>
  )
}
