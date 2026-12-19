import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { InfoCards, PageHero } from '@/components/shared/PageParts'
import { DOCUMENTATION_PAGE } from '@/content/pages'
import { ROUTES } from '@/content/site'

export const metadata: Metadata = {
  title: DOCUMENTATION_PAGE.title,
  description:
    'Where to read about each Health ID module, and how implementation documentation reaches your team.',
}

/**
 * Documentation: says honestly where written material lives today, the product pages on this
 * site and the material handed over during onboarding. It does not pretend to be a manual.
 */
export default function DocumentationPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="documentation-title" headline={DOCUMENTATION_PAGE.title} lede={DOCUMENTATION_PAGE.lede}
          primary={{ label: 'Browse the products', href: ROUTES.products }} secondary={{ label: DOCUMENTATION_PAGE.cta, href: ROUTES.contact }} />
        <InfoCards items={DOCUMENTATION_PAGE.sections} />
      </main>
      <SiteFooter cta />
      <DemoDialog />
    </>
  )
}
