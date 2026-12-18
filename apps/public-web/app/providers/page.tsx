import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { BackToTop } from '@/components/shared/BackToTop'
import { ProviderHero } from '@/components/provider/Hero'
import { TrustStrip } from '@/components/provider/TrustStrip'
import { ProductBlocks } from '@/components/provider/ProductBlocks'
import { UseCases } from '@/components/provider/UseCases'
import { Trust } from '@/components/provider/Trust'
import { ClosingPanel } from '@/components/provider/ClosingPanel'
import { PricingSection } from '@/components/provider/Pricing'
import { EarnBand } from '@/components/referral/EarnBand'

export const metadata: Metadata = {
  title: 'For healthcare providers',
  description:
    "One Health ID that carries each patient's records from your clinic to the lab to the pharmacy. EHR, lab, pharmacy, outreach and records migration in one system.",
}

/**
 * The healthcare provider homepage.
 *
 * The provider overview page includes five main sections:
 *
 *   1. the hero, and the product itself beneath it
 *   2. why Health ID, in four benefits
 *   3. the product switcher, which is the gateway to the ecosystem
 *   4. clinic and hospital pricing
 *   5. the closing call to action
 *
 * The page answers what Health ID is, why it matters, which product a reader
 * needs, and what the plans cost.
 *
 * Only the navigation, the product switcher and the demo dialog opt into the
 * client, which keeps the page cheap to render and fast to load.
 */
export default function ProvidersPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <ProviderHero />
        <TrustStrip />
        <ProductBlocks />
        <UseCases />
        <Trust />
        <PricingSection headingAs="h2" />
        <EarnBand />
        <ClosingPanel />
      </main>
      <SiteFooter cta />
      <BackToTop />
      <DemoDialog />
    </>
  )
}
