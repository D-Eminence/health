import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { ResourcesHub } from '@/components/resources/ResourcesHub'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { PageHero } from '@/components/shared/PageParts'
import { DemoDialog } from '@/components/shared/DemoDialog'

export const metadata: Metadata = {
  title: 'Resources',
  description: 'Guides to understanding Health ID, its products, security, privacy, and implementation.',
}

/** A searchable index of the published Health ID guidance. */
export default function ResourcesPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="resources-title" headline="Everything you need to understand Health ID."
          lede="The products, how to get started, and the controls that protect patient information." />
        <ResourcesHub />
      </main>
      <SiteFooter cta />
      <DemoDialog />
    </>
  )
}
