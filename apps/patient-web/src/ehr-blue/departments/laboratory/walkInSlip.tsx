import { formatDate, formatDateTime, formatPhone } from '@hid/ui/display'
import type { ReactNode } from 'react'
import { PrintHeader } from '../../frame/PrintHeader'
import { ageText, type WalkInMade, type WalkInRequestInput } from '../../../staff/labWalkIns'
import { babysAge } from './walkInForm'

const sexWord = (sex: 'female' | 'male') => sex === 'male' ? 'Male' : 'Female'
const yesNo = (said: boolean) => said ? 'Yes' : 'No'

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <tr className="border-b border-[#999] align-top"><th scope="row" className="w-[38%] py-1 pr-2 text-left font-medium">{label}</th><td className="py-1">{children}</td></tr>
}

/**
 * The slip of a request, one sheet in two parts. The laboratory keeps the first: who it is for, the tests, what they said
 * and their signature. The patient takes the second home: the number to bring, and no test's name on it, as anyone at home
 * may read it.
 */
export function RequestSlip({ facility, made, request: { patient, guardian, noAdultReason, outside, agreed }, corrected = false }: {
  readonly facility: string; readonly made: Pick<WalkInMade, 'request' | 'slip'> & { readonly bill: { readonly number: string } | null }
  readonly request: Pick<WalkInRequestInput, 'patient' | 'guardian' | 'noAdultReason' | 'outside' | 'agreed'>
  /** It takes the place of the one they signed first. */
  readonly corrected?: boolean
}) {
  const { request, bill, slip } = made
  const baby = babysAge(patient.dateOfBirth)
  const signer = guardian ? `${guardian.name} (${guardian.relation})` : patient.name
  return <div className="flex flex-col gap-4 p-4 text-[0.8125rem] text-black">
    <section className="flex flex-col gap-2">
      <div><PrintHeader facility={facility} /><p className="m-0">Laboratory’s part. Keep it at the laboratory.</p></div>
      <p className="m-0 text-[1.0625rem] font-semibold">Request {request.number}</p>
      {corrected ? <p className="m-0 font-semibold">Corrected. This slip takes the place of the one signed before.</p> : null}
      <table className="w-full border-collapse"><tbody>
        <Row label="Patient">{patient.name}</Row>
        <Row label="Sex">{sexWord(patient.sex)}</Row>
        {patient.dateOfBirth ? <Row label="Date of birth">{formatDate(patient.dateOfBirth)}{baby ? ` (${baby})` : ''}</Row> : <Row label="Age">{patient.age ? ageText(patient.age) : ''}</Row>}
        <Row label="Phone">{patient.phone ? formatPhone(patient.phone) : `None: ${patient.noPhoneReason ?? ''}`}</Row>
        {patient.secondContact ? <Row label="Somebody else to call">{patient.secondContact.name}, {formatPhone(patient.secondContact.phone)}</Row> : null}
        {guardian ? <Row label="Adult">{guardian.name} ({guardian.relation})</Row> : null}
        {noAdultReason ? <Row label="No adult, because">{noAdultReason}</Row> : null}
        {outside ? <Row label="Doctor’s paper">{[outside.prescriberName, outside.facilityName, outside.writtenOn ? formatDate(outside.writtenOn) : null].filter(Boolean).join(', ')}</Row> : null}
        <Row label="Tests">{slip.tests.join(', ')}</Row>
        <Row label="Made on">{formatDateTime(request.takenAt)}{bill ? ` · Bill ${bill.number}` : ''}</Row>
        <Row label="I agree to these tests">{yesNo(agreed.tests)}</Row>
        {slip.tellDoctor !== null && outside ? <Row label={`You may tell ${outside.prescriberName} about the result`}>{yesNo(slip.tellDoctor)}</Row> : null}
        <Row label="Somebody else may collect the result">{slip.collector ? `Yes: ${slip.collector.name} (${slip.collector.relation})` : 'No'}</Row>
      </tbody></table>
      <p className="m-0 pt-8">Signature or thumbprint of {signer}: ______________________________</p>
    </section>
    <section className="flex flex-col gap-2 border-t border-dashed border-black pt-4">
      <div><PrintHeader facility={facility} /><p className="m-0">Patient’s part. Take it home.</p></div>
      <p className="m-0 text-[1.0625rem] font-semibold">Request {request.number}</p>
      <p className="m-0">Bring this slip when you come for your result. We ask for your name and your date of birth or age first.</p>
      {slip.collector ? <p className="m-0">{slip.collector.name} may collect it for you.</p> : null}
    </section>
  </div>
}
