import { BLOG_POSTS } from '@/content/blog'
import { PRODUCT_DETAILS } from '@/content/product-details'
import { ROUTES } from '@/content/site'

/**
 * The website's own pages, by exact address: the only addresses Cloudflare Web Analytics may measure
 * (lib/web-analytics.ts). Every page in app/ is here, and nothing else: no page of this site carries a private code,
 * token or id in its address, and an address not listed (the "page not found" page, which answers any address,
 * including a mistyped or forwarded private link) is never measured. __tests__/webAnalytics.test.tsx fails when a
 * page is added to app/ without being listed here. A page whose address could carry a private code must not be added.
 *
 * Read by the root layout on the server; only the list of addresses reaches the browser.
 */
export const MEASURED_PAGES: readonly string[] = Object.freeze([
  ROUTES.chooser,
  ROUTES.about,
  ROUTES.blog,
  ROUTES.contact,
  ROUTES.earn,
  ROUTES.patients,
  ROUTES.pricing,
  ROUTES.privacyPolicy,
  ROUTES.products,
  ROUTES.providerApplication,
  ROUTES.providerCompletion,
  ROUTES.providers,
  ROUTES.resources,
  ROUTES.documentation,
  ROUTES.privacy,
  ROUTES.security,
  ROUTES.solutions,
  ROUTES.terms,
  // The pages app/blog/[slug] and app/products/[slug] build (their generateStaticParams): public slugs only.
  ...BLOG_POSTS.map(post => `/blog/${post.slug}`),
  ...PRODUCT_DETAILS.filter(product => product.slug !== 'identity').map(product => `/products/${product.slug}`),
])
