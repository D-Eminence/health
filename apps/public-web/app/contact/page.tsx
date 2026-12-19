import type { Metadata } from 'next'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { PageHero } from '@/components/shared/PageParts'
import { CONTACT_PAGE } from '@/content/pages'
import { DEMO_INBOX } from '@/lib/demo-request'
import { CopyEmail } from '@/components/shared/CopyEmail'

export const metadata: Metadata = {
  title: CONTACT_PAGE.title,
  description: 'Book a Health ID demo, or email the team.',
}

/**
 * Contact: two ways in and one warning. Enquiries about a patient's own records belong with the
 * facility that created them, and saying so here is cheaper than saying it over email later.
 */
export default function ContactPage() {
  return (
    <>
      <ProviderNav />
      <main id="main">
        <PageHero id="contact-title" headline={CONTACT_PAGE.title} lede={CONTACT_PAGE.lede} />
        <section className="info-section bg-white" aria-label="Ways to reach us">
          <div className="page-wrap">
            <ul className="info-cards info-cards--2 mx-auto max-w-[820px]">
              <li className="info-card">
                <h2 className="info-card-title">{CONTACT_PAGE.demoTitle}</h2>
                <p className="info-card-body">Tell us about your facility and we will arrange a walkthrough.</p>
                <HeroDemoButton className="mt-3 self-start">{CONTACT_PAGE.demoTitle}</HeroDemoButton>
              </li>
              <li className="info-card">
                <h2 className="info-card-title">{CONTACT_PAGE.emailLabel}</h2>
                <p className="info-card-body">Prefer to write to us? Email the team directly.</p>
                <CopyEmail email={DEMO_INBOX} className="mt-3" />
              </li>
            </ul>
          </div>
        </section>
        <p className="page-note">{CONTACT_PAGE.patientNote}</p>
      </main>
      <SiteFooter cta />
      <DemoDialog />
    </>
  )
}
