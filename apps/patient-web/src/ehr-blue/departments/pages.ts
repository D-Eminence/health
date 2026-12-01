import type { EhrBluePage } from './types'
import { labPages, laboratoryPage } from './laboratory/page'
import { pharmacyPages } from './pharmacy/page'
import { migratePage, readingQualityPage } from './migrate/page'
import { outreachPage, startOutreachGroupPage } from './outreach/page'
import { staffAccessPage } from './staff/page'
import { auditPage } from './audit/page'
import { facilityPage } from './facility/page'
import { hrPage } from './hr/page'
import { commercePages } from './commerce/page'
import { registrationPage } from './registration/page'
import { inPersonCheckPage } from './inperson/page'
import { waitingListPage } from './waiting/page'
import { emergencyDepartmentPage } from './emergency/page'
import { appointmentsPage } from './appointments/page'
import { samplePages } from './sample/pages'
import './departments.css'

// The blue Hospital EHR's department and admin pages, for the frame's sidebar and router (it finds this module by
// globbing each ehr-blue folder for pages.ts). Each page says whether it is live on today's API, partial (something
// missing, worded differently or still a sample) or sample only, so the frame can list what is left.
export const pages: EhrBluePage[] = [
  registrationPage,
  inPersonCheckPage,
  waitingListPage,
  emergencyDepartmentPage,
  appointmentsPage,
  laboratoryPage,
  ...labPages,
  ...pharmacyPages,
  migratePage,
  readingQualityPage,
  outreachPage,
  startOutreachGroupPage,
  staffAccessPage,
  auditPage,
  facilityPage,
  hrPage,
  ...commercePages,
  ...samplePages,
]
