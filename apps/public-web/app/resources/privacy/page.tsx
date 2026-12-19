import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { InfoCards, PageHero } from '@/components/shared/PageParts'
import { PRIVACY_PAGE } from '@/content/pages'
import { CopyEmail } from '@/components/shared/CopyEmail'
import { DEMO_INBOX } from '@/lib/demo-request'

export const metadata: Metadata = {
  title: PRIVACY_PAGE.title,
  description:
    'What this website does and does not collect. This notice covers the public site only, not patient records held in the platform.',
}

/** Privacy on this website: public browsing and commercial enquiries only; clinical records have their own notices. */
export default function PrivacyPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="privacy-title" headline={PRIVACY_PAGE.title} lede={PRIVACY_PAGE.lede} />
        <InfoCards items={PRIVACY_PAGE.points} columns={1} />
        <p className="page-note">{PRIVACY_PAGE.contactNote} <CopyEmail email={DEMO_INBOX} /></p>
      </main>
      <SiteFooter cta />
      <DemoDialog />
    </>
  )
}
