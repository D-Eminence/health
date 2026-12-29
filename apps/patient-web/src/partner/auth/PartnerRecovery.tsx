import { AuthLayout } from '../../AuthLayout'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { WorkEmailRecovery, type WorkEmailRecoveryLayoutProps } from '../../routes/WorkEmailRecovery'

/** The shared auth look, its logo leading to the hub's sign-in. Module-level, so it never remounts. */
function PartnerLayout({ title, titleId, steps, stepsLabel, children }: WorkEmailRecoveryLayoutProps) {
  return <AuthLayout audience="partner" brandTo="/sign-in" brandLabel={PARTNER_PRODUCT_NAME} title={title} titleId={titleId} steps={steps}
    stepsLabel={stepsLabel}>{children}</AuthLayout>
}

/**
 * A partner's password reset on earn. (contract sections 3 and 8): the staff code reset (`/auth/otp/*`, purpose
 * PASSWORD_RESET, audience staff at Identity) under its own Turnstile action `partner-reset`. It is also how the QA
 * logins are first set up (section 14). No second factor.
 */
export function PartnerRecovery() {
  return <WorkEmailRecovery audience="partner" signInHref="/sign-in" documentTitle={`Reset your password · ${PARTNER_PRODUCT_NAME}`}
    Layout={PartnerLayout} />
}
