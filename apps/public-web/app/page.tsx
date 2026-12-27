import type { Metadata } from 'next'
import ProvidersPage, { metadata as providersMetadata } from './providers/page'

/**
 * The home address opens the providers page (owner, 2026-12-19). The separate chooser screen
 * is gone: the audience bar at the top of every page ("For patients" / "For providers") is
 * how a visitor switches. The canonical address stays /providers, so search engines see one page.
 */
export const metadata: Metadata = { ...providersMetadata, alternates: { canonical: '/providers' } }

export default ProvidersPage
