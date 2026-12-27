/**
 * The words a page's route name keeps in an error report (@hid/observability routeName): every lowercase segment of the
 * public site's own addresses (its app directory and its links). Any other segment (a blog post's slug, a token) is sent
 * as `:id`. A word missing here only makes a report less precise; route-words.test.ts keeps the list in step.
 */
export const PUBLIC_ROUTE_WORDS: readonly string[] = [
  'about', 'api', 'apply', 'authorization', 'blog', 'brand', 'check', 'complete', 'contact', 'documentation', 'earn',
  'ehr', 'enroll', 'forum', 'identity', 'me', 'patient-lookup', 'patients', 'pricing', 'privacy', 'products',
  'profile', 'provider', 'providers', 'records', 'resources', 'security', 'sign-in', 'solutions', 'start',
  'start-outreach', 'terms', 'verify'
]
