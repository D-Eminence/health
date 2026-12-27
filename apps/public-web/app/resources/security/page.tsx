import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { InfoCards, PageHero } from '@/components/shared/PageParts'
import { SECURITY_PAGE } from '@/content/pages'
import { ACCESS_SECTION, STANDARDS } from '@/content/provider'

export const metadata: Metadata = {
  title: SECURITY_PAGE.title,
  description:
    'How access to patient information is controlled on Health ID, and what this website itself does with data.',
}

/**
 * Security and access: the supported access controls and the public site's gateway calls,
 * without claiming an external certification.
 */
export default function SecurityPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="security-title" headline={SECURITY_PAGE.title} lede={SECURITY_PAGE.lede} />
        <p className="page-note">{SECURITY_PAGE.websiteNote}</p>
        <InfoCards items={ACCESS_SECTION.controls} />
        <InfoCards id="standards-title" title={STANDARDS.title} columns={2}
          items={STANDARDS.items.map(standard => ({ title: standard.name, detail: standard.summary, body: standard.body }))} />
        <p className="page-note">{STANDARDS.disclaimer}</p>
      </main>
      <SiteFooter cta />
      <DemoDialog />
    </>
  )
}
