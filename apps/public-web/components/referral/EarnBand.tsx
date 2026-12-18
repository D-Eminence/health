import { Section } from '@hid/ui'
import { HeroDemoButton } from '@/components/shared/HeroDemoButton'
import { REFERRAL_BAND } from '@/content/referral'
import { ROUTES } from '@/content/site'

/** A short pointer to "Earn with Health ID", for pages that reach referrers. */
export function EarnBand() {
  return (
    <Section labelledBy="earn-band-title" tone="plain" className="border-t border-line">
      <div className="page-wrap">
        <div className="mx-auto flex max-w-[1080px] flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div className="max-w-[620px]">
            <h2 id="earn-band-title" className="t-h2">
              {REFERRAL_BAND.title}
            </h2>
            <p className="t-body mt-3">{REFERRAL_BAND.body}</p>
          </div>
          <HeroDemoButton href={ROUTES.earn} variant="secondary" className="self-start md:self-auto">{REFERRAL_BAND.action}</HeroDemoButton>
        </div>
      </div>
    </Section>
  )
}
