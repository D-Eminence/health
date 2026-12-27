import type { Metadata } from 'next'
import { Suspense } from 'react'
import { LogoLoader } from '@/components/shared/LogoLoader'
import { ProviderApplyRedirect } from './ProviderApplyRedirect'

export const metadata: Metadata = {
  title: 'Set up your facility',
  description: 'Apply for Health ID EHR, Migrate, Laboratory, or Pharmacy access for your facility.',
}

export default function Page() {
  return <Suspense fallback={<LogoLoader label="Opening facility setup…" />}><ProviderApplyRedirect /></Suspense>
}
