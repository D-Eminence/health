import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { ClosingMesh, PageHero, SceneBlocks } from '@/components/shared/PageParts'
import { SCENES } from '@/components/provider/Scenes'
import { PROVIDER_PRODUCTS } from '@/content/provider'
import { ROUTES } from '@/content/site'

export const metadata: Metadata = {
  title: 'Products',
  description:
    'The Health ID modules: Identity, EHR, Migrate, Laboratory, Pharmacy, Outreach and the API.',
}

/** Every product, each acted out in its live scene, each to its own page. */
export default function ProductsPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="products-title" headline="Every Health ID product," accent="on one patient identity."
          lede="Each one works on its own and connects to the same Health ID, so you can start with one department."
          primary={{ label: 'Set up your facility', href: ROUTES.providerApplication }} secondary={{ label: 'Book a demo', href: '#demo' }} />
        <SceneBlocks label="Products" title={PROVIDER_PRODUCTS.title} lede={PROVIDER_PRODUCTS.lede}
          items={PROVIDER_PRODUCTS.items.map(item => ({ ...item, Scene: SCENES[item.id], link: { label: item.link, href: ROUTES.product(item.slug) } }))} />
        <ClosingMesh title="Not sure where to start?" body="Tell us what you run today and we will start from there."
          primary={{ label: 'Book a demo', href: '#demo' }} secondary={{ label: 'Set up your facility', href: ROUTES.providerApplication }} />
      </main>
      <SiteFooter />
      <DemoDialog />
    </>
  )
}
