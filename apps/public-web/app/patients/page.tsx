import type { Metadata } from 'next'
import { PatientNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { TrustStrip } from '@/components/provider/TrustStrip'
import { ClosingMesh, FaqList, PageHero, SceneBlocks } from '@/components/shared/PageParts'
import { PATIENT_SCENES } from '@/components/patient/PatientScenes'
import { PATIENT_BLOCKS, PATIENT_FAQ, PATIENT_HERO, PATIENT_PAGE_CLOSING, PATIENT_PAGE_HERO } from '@/content/patient'
import { APP_ENTRY } from '@/content/site'

export const metadata: Metadata = {
  title: 'For patients',
  description:
    'Health ID carries your medical history between hospitals, laboratories and pharmacies, and only opens when you allow it.',
}

/**
 * The patient landing page, in the providers page's language (owner, 2026-12-19): the promise
 * over the real patient home (sample patient), four live scenes of what a patient does, the
 * questions people ask, and one closing panel. Every "Get your Health ID" goes to sign-up.
 */
export default function PatientsPage() {
  const join = { label: PATIENT_HERO.primary, href: APP_ENTRY.patientSignUp }
  const signIn = { label: PATIENT_HERO.secondary, href: APP_ENTRY.patientSignIn }
  return (
    <>
      <PatientNav />
      <main id="main">
        <PageHero headline={PATIENT_PAGE_HERO.headline} accent={PATIENT_PAGE_HERO.accent} lede={PATIENT_PAGE_HERO.lede}
          primary={join} secondary={signIn} image={PATIENT_PAGE_HERO.image} />
        <TrustStrip />
        <SceneBlocks id="steps" label="How it works" title={PATIENT_BLOCKS.title}
          items={PATIENT_BLOCKS.items.map(item => ({ ...item, Scene: PATIENT_SCENES[item.id], anchor: item.id === 'approve' ? 'control' : undefined }))} />
        <FaqList title={PATIENT_FAQ.title} items={PATIENT_FAQ.items} />
        <ClosingMesh title={PATIENT_PAGE_CLOSING.title} body={PATIENT_PAGE_CLOSING.body} primary={join} secondary={signIn} />
      </main>
      <SiteFooter />
    </>
  )
}
