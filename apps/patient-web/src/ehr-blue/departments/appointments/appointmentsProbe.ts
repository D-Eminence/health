import { useEffect } from 'react'
import { isHidApiError } from '@hid/http'
import { appointmentsApi } from '../../../staff/api'
import { learnFrom, useAppointmentsServed } from './appointmentRules'

/** The Appointments page's path in the frame's registry (page.tsx). */
export const APPOINTMENTS_PATH = 'appointments/*'

/** Whether a frame page is the live Appointments page (page.tsx), not Akos's sample at the same path. */
export function isAppointmentsPage(page: { readonly path: string; readonly status: string }): boolean {
  return page.path === APPOINTMENTS_PATH && page.status !== 'sample'
}

/**
 * Whether Health ID serves appointments, asked by the frame (BlueFrame) for a member who may open Appointments here
 * (`opens`: ehr.appointment.read, and not on Appointments itself, whose own reads say it), while nothing has said either
 * way. Appointments stay out of the sidebar, search and Home until an answer says they are served (page.tsx `listed`):
 * production keeps APPOINTMENTS_ENABLED off until the owner's go-live, and every route then answers 503
 * APPOINTMENTS_NOT_AVAILABLE (an ehr-api before 0155 answers 404), so no member is offered a page that would only say
 * "Appointments are not available yet".
 *
 * It reads the facility's clinic list (route 9: names and lengths, no patient), sent once (NO_RETRY in staff/api.ts), as
 * a probe: its 503 is not reported as API_503, since that is the answer it asks for while the flag is off.
 * An answer, or a refusal from the appointments routes themselves (an APPOINTMENT_ code), says served; a 404 or 503
 * APPOINTMENTS_NOT_AVAILABLE, or the gateway's 503 UPSTREAM_UNAVAILABLE (its name for that answer), says not served;
 * anything else (another server error, no connection) says nothing, and the next page load asks again. What is learned lasts for the page's life, in memory
 * only, and every appointment read a page makes teaches the same (appointmentRules.ts learnFrom).
 */
export function useAppointmentsProbe(facilityId: string | undefined, opens: boolean): void {
  const served = useAppointmentsServed()
  useEffect(() => {
    if (!facilityId || !opens || served !== null) return
    const controller = new AbortController()
    appointmentsApi.clinics(facilityId, false, controller.signal, true).then(() => learnFrom(), (caught: unknown) => {
      if (controller.signal.aborted || (isHidApiError(caught) && caught.code === 'REQUEST_CANCELLED')) return
      learnFrom(caught)
    })
    return () => controller.abort()
  }, [facilityId, opens, served])
}
