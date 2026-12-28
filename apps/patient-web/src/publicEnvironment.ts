/**
 * The build this page is from: the first 12 characters of its commit, which scripts/build-staging.py gives the build as
 * VITE_HID_BUILD and Vite writes in the page (index.html). It is read from there and is in none of the code, so the files of
 * two releases that hold the same code are the same, with the same names, and a phone that keeps them (sw-outreach.js)
 * doesn't fetch them again.
 */
function pageBuild(): string | undefined {
  if (typeof document === 'undefined') return undefined
  for (const node of document.head.childNodes) {
    const build = node.nodeType === Node.COMMENT_NODE ? /^ build ([0-9a-f]{12}) $/.exec(node.nodeValue ?? '') : null
    if (build) return build[1]
  }
  return undefined
}

/**
 * The portal's public configuration, shared by its patient, staff and admin
 * areas. Each variable is read by name, so Vite inlines only these. Reading the
 * env object whole would inline every VITE_HID_ variable set at build time.
 */
export const PUBLIC_ENVIRONMENT = {
  VITE_HID_ENVIRONMENT: import.meta.env.VITE_HID_ENVIRONMENT as string | undefined,
  VITE_HID_API_BASE_URL: import.meta.env.VITE_HID_API_BASE_URL as string | undefined,
  VITE_HID_APP_ORIGIN: import.meta.env.VITE_HID_APP_ORIGIN as string | undefined,
  VITE_HID_TURNSTILE_SITE_KEY: import.meta.env.VITE_HID_TURNSTILE_SITE_KEY as string | undefined,
  VITE_HID_SENTRY_DSN: import.meta.env.VITE_HID_SENTRY_DSN as string | undefined,
  // Error reports are tagged with it.
  VITE_HID_BUILD: pageBuild(),
  // The patient's record chat screen, off unless a build sets it to exactly "true" (config/staging.json does for
  // the staging patient host). It was not read here before, so no portal build could turn it on. hid-system keeps
  // the chat itself off (ADR-068), and the screen says so when availability answers { available: false }.
  VITE_HID_PATIENT_CHAT_ENABLED: import.meta.env.VITE_HID_PATIENT_CHAT_ENABLED as string | undefined,
  VITE_HID_SUPPORT_CHAT_ENABLED: import.meta.env.VITE_HID_SUPPORT_CHAT_ENABLED as string | undefined,
  VITE_HID_SUPPORT_CONTACT: import.meta.env.VITE_HID_SUPPORT_CONTACT as string | undefined,
  // Single sign-on on auth. (contract v2), off unless a build sets it to 1 (or true): unset, the product sign-in pages are today's.
  VITE_HID_SSO: import.meta.env.VITE_HID_SSO as string | undefined,
}
