'use client'

import { useEffect } from 'react'
import { startWebAnalytics } from '@/lib/web-analytics'

/**
 * Adds Cloudflare Web Analytics once the page is interactive, only on the website's own host and pages in a production
 * build (lib/web-analytics.ts). `pages` is lib/web-analytics-pages.ts's list, from the root layout, which renders this
 * once. It renders nothing.
 */
export function WebAnalytics({ pages }: { readonly pages: readonly string[] }) {
  useEffect(() => startWebAnalytics(new Set(pages)), [pages])
  return null
}
