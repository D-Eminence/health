import type { ReactNode } from 'react'
import { Building2, ChevronRight } from 'lucide-react'
import { Card, CardHeader, ListRow } from '../../kasuwa/ui'
import { basePath, pageHrefOf } from '../frame/pageHref'
import type { EhrBluePage } from '../frame/types'

/**
 * A department Home may offer, by the base path of the page the sidebar lists as its way in. A department with more
 * than one such page (the Laboratory's own address in the EHR, its Work list on the Lab site; Prescriptions, else Sell,
 * at a pharmacy) offers the first one listed, each with its own line.
 */
interface Department {
  readonly title: string
  readonly entries: readonly { readonly path: string; readonly detail: string }[]
}

/**
 * The departments Home's card may name, in the sidebar's order, and the one plain line said for each. Only a department's
 * own way in: a till, price list or setting is never a department here. No "visit" or "encounter" (house rule).
 */
export const DEPARTMENTS: readonly Department[] = [
  { title: 'Appointments', entries: [{ path: 'appointments', detail: 'The day’s appointments at each clinic.' }] },
  { title: 'Waiting list', entries: [{ path: 'waiting-list', detail: 'Patients waiting to be seen today.' }] },
  { title: 'Emergency department', entries: [{ path: 'emergency-department', detail: 'Patients in the emergency department and how urgent each one is.' }] },
  { title: 'Laboratory', entries: [
    { path: 'laboratory', detail: 'Tests accepted here, their samples and results.' },
    { path: 'laboratory/work', detail: 'Tests accepted here, their samples and results.' },
  ] },
  { title: 'Pharmacy', entries: [
    { path: 'pharmacy/prescriptions', detail: 'Prescriptions to dispense.' },
    { path: 'pharmacy/sell', detail: 'Medicines sold at the counter.' },
  ] },
  { title: 'Payments', entries: [{ path: 'payments', detail: 'Bills, payments and receipts.' }] },
  { title: 'Scan paper records', entries: [{ path: 'ocr', detail: 'Paper records scanned into Health ID, and their readings.' }] },
]

export interface HomeDepartment {
  readonly title: string
  readonly detail: string
  readonly page: EhrBluePage
}

/**
 * The departments this session's sidebar lists here, from `pages`: the very pages Home's shortcuts are chosen from (the
 * menu's own rules, its permission, `visible`, `listed` and what this site serves), working pages only, as the sidebar
 * lists no sample. Nothing here asks which facility it is: a real facility and a demo one with the same menu get the
 * same card.
 */
export function homeDepartments(pages: readonly EhrBluePage[]): HomeDepartment[] {
  const working = pages.filter(page => page.status !== 'sample')
  return DEPARTMENTS.flatMap(department => {
    for (const entry of department.entries) {
      const page = working.find(each => basePath(each.path) === entry.path)
      if (page) return [{ title: department.title, detail: entry.detail, page }]
    }
    return []
  })
}

/**
 * "Departments": a link to each department the sidebar lists here (homeDepartments), with its one line. It reads
 * nothing and counts nothing. With none listed, there is no card.
 */
export function HomeDepartmentsCard({ pages, leading }: {
  readonly pages: readonly EhrBluePage[]
  /** The page's mark, as Home draws it beside a shortcut. */
  readonly leading: (page: EhrBluePage) => ReactNode
}) {
  const departments = homeDepartments(pages)
  if (departments.length === 0) return null
  return <Card aria-labelledby="hid-ehr-blue-departments">
    <CardHeader as="h2" titleId="hid-ehr-blue-departments" title="Departments" icon={Building2} />
    <ul className="m-0 list-none divide-y divide-line p-0">
      {departments.map(department => <li key={department.title}>
        <ListRow to={pageHrefOf(department.page)} leading={leading(department.page)} title={department.title} subtitle={department.detail}
          trailing={<ChevronRight className="size-4 text-ink-3" aria-hidden />} />
      </li>)}
    </ul>
  </Card>
}
