import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ProviderNav } from '@/components/layout/SiteNav'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { DemoDialog } from '@/components/shared/DemoDialog'
import { ProductClosingPanel, ProductConnects, ProductPageHero, ProductSteps, ProductStory } from '@/components/product-page/ProductPageSections'
import { PRODUCT_DETAILS, findProductDetail } from '@/content/product-details'
import { findProductPage } from '@/content/product-pages'
import { API_REQUEST_CTA, OUTREACH_SIGN_UP_CTA, outreachSignUpHref, productSignInHref, ROUTES } from '@/content/site'
import { isApplicationProduct, providerApplicationHref } from '@/lib/provider-application'

interface PageProps {
  readonly params: Promise<{ readonly slug: string }>
}

export const dynamicParams = false

/** Every product page is known at build time, so all of them are pre-rendered. */
export function generateStaticParams() {
  return PRODUCT_DETAILS.filter(product => product.slug !== 'identity').map(product => ({ slug: product.slug }))
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const product = findProductDetail(slug)
  if (!product) return {}

  if (slug === 'api') return { title: { absolute: 'Health ID API | Health ID' }, description: product.sub }

  return { title: product.name, description: product.sub }
}

export default async function ProductPage({ params }: PageProps) {
  const { slug } = await params

  if (slug === 'identity') redirect(ROUTES.patients)

  const product = findProductDetail(slug)

  // An unknown slug is a 404, not an empty page. The catalogue is the contract
  // for what exists.
  if (!product) notFound()

  const page = findProductPage(slug)
  if (!page) notFound()

  // Outreach's way in is the organiser sign-up on its own site, not a demo and not facility sign-up.
  const outreach = product.slug === 'outreach'
  // The API isn't open yet: its page asks for interest, and a demo would have nothing to show.
  const api = product.slug === 'api'
  const signIn = { label: 'Hospital sign in', href: productSignInHref(product.slug) }
  const primary = outreach
    ? { label: OUTREACH_SIGN_UP_CTA, href: outreachSignUpHref() }
    : { label: api ? API_REQUEST_CTA : product.cta, href: isApplicationProduct(product.slug) ? providerApplicationHref(product.slug) : '#demo' }
  // The hero's second action never repeats the closing's sign-in.
  const second = outreach || api ? { label: api ? 'See what is coming' : 'See how it works', href: '#steps-title' } : { label: 'Book a demo', href: '#demo' }

  return (
    <>
      <ProviderNav signInHref={productSignInHref(product.slug)}
        primaryAction={outreach || api ? primary : undefined}
        applicationProduct={isApplicationProduct(product.slug) ? product.slug : undefined} />
      <main id="main">
        <ProductPageHero page={page} primary={primary} secondary={second} />
        <ProductStory page={page} />
        <ProductSteps page={page} action={primary} />
        <ProductConnects page={page} />
        <ProductClosingPanel page={page} primary={primary} secondary={signIn} />
      </main>
      <SiteFooter />
      {/* The outreach page offers no demo, so it carries no demo form either: its closed dialog would still put
          "Book a demo" in the page. */}
      {outreach ? null : <DemoDialog />}
    </>
  )
}
