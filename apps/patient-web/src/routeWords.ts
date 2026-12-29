/**
 * The words a page's route name keeps in an error report (@hid/observability routeName): every lowercase segment of the
 * portal's own addresses, as its routes and links write them. Any other segment of an address (an id, a Health ID, a
 * token, a name) is sent as `:id`, even when it is one lowercase word. A word missing here only makes a report less
 * precise; __tests__/routeWords.test.ts keeps the list in step with the routes.
 */
export const PORTAL_ROUTE_WORDS: readonly string[] = [
  'accept', 'accept-invitation', 'access', 'accession', 'activate', 'activity', 'admin', 'agreement', 'agreements', 'allergies', 'allergy-check',
  'ambulance', 'applications', 'appointments', 'approvals', 'approve', 'approve-new', 'assets', 'audit', 'auth',
  'authenticator', 'availability', 'billing', 'bills', 'biodata', 'bloodbank', 'call-list', 'cancel',
  'cannot-complete', 'card', 'catalogue', 'catalogue-items', 'challenge', 'chart-summary', 'chat', 'clinical', 'clinical-notes',
  'clinicians', 'close', 'commissions', 'complete', 'confirm', 'consent', 'consult', 'consultations', 'controls', 'correctable',
  'corrections', 'create-unverified', 'current', 'dashboard', 'deactivate', 'decline', 'defer', 'demos', 'dental',
  'deny', 'diagnoses', 'dispensings', 'documents', 'download', 'earnings', 'email-code', 'emergency', 'emergency-contacts',
  'emergency-department', 'emergency-records', 'encounters', 'end', 'end-of-day', 'enroll', 'entered-in-error',
  'executions', 'extractions', 'facilities', 'facility', 'facility-search', 'fallback', 'g', 'growth', 'gu', 'hand-over',
  'health-id', 'help', 'history', 'hmo-covers', 'hmo-receivables', 'hr', 'i', 'icu', 'imported-attachments',
  'imported-history', 'imported-records', 'in-person-check', 'inpatient', 'institutions', 'insurance', 'integrations',
  'invitation', 'join', 'journey', 'lab-requests', 'lab-work-item', 'laboratory', 'lines', 'link-existing', 'login',
  'logs', 'maternity', 'members', 'migrate', 'movements', 'new', 'new-walk-in', 'nin', 'notifications', 'nursing',
  'nursing-tasks', 'ocr', 'onboarding', 'online-payment-links', 'open', 'operations', 'order-routes', 'ordered-by-me',
  'orders', 'outreach', 'outreach-invitation', 'outreach-organisers', 'outreach-terms', 'outstanding', 'overview',
  'own-pharmacy-send', 'paper', 'partners', 'patient', 'patient-billing', 'patient-confirmation', 'patient-simulation',
  'patients', 'payment-settings', 'payment-setup', 'payments', 'pharmacy', 'pharmacy-work-item', 'pin',
  'platform-roles', 'policies', 'prescriptions', 'preview', 'price-list', 'prices', 'pricing', 'principals',
  'procurement', 'products', 'profile', 'provider', 'publications', 'quality', 'radiology', 'read', 'reading-quality',
  'receipt', 'receive', 'records', 'recover', 'referrals', 'register', 'registration', 'release', 'released-results',
  'reported-health-profile', 'reports', 'requests', 'resend', 'reset-password', 'result-shares', 'results', 'retry', 'reversals',
  'reviews', 'revisions', 'revoke', 'role', 'sales', 'screening', 'search', 'security', 'selection',
  'self-service-facilities', 'sell', 'services', 'session', 'sessions', 'settings', 'share', 'shifts', 'sign-in',
  'signin', 'signup', 'simulation', 'sources', 'specimens', 'staff', 'start', 'start-outreach',
  'start-outreach-group', 'status', 'stock', 'subscription', 'summary', 'supply', 'surgery', 'system-health', 'take-payment', 'team', 'telemedicine', 'tests',
  'till', 'tour', 'transactions', 'triage', 'u', 'unpriced-codes', 'upload-intents', 'validation', 'validations', 'vehicles',
  'verification', 'verify', 'vitals', 'void', 'waiting-list', 'ward-config', 'wards', 'whats-left', 'withdraw',
  'word', 'work', 'worksheets', 'wrong-patient', 'wrong-patient-correction', 'wrong-patient-reports', 'xl'
]
