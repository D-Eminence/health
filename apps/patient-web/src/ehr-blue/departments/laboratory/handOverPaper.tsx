import { formatDate, formatDateTime, formatPhone } from '@hid/ui/display'
import { Fragment } from 'react'
import { ageText, type HandOverContent, type HandOverResult, type HandOverSample } from '../../../staff/labWalkIns'
import { PrintHeader } from '../../frame/PrintHeader'
import { FLAG_WORDS, stampText } from './labText'
import { mayBePregnant, sexWord, wholeYears } from './stage'
import { babysAge } from './walkInForm'

const ANSWER: Readonly<Record<string, string>> = { yes: 'Yes', no: 'No', unsure: 'Not sure' }
/** A result without its value, or with a flag not known here, says so: an empty place looks like nothing to worry about. */
const ASK = 'Ask the laboratory.'
function valueText({ resultType, numericValue, textValue, unit }: HandOverResult): string {
  const value = resultType === 'numeric' ? String(numericValue ?? '') : textValue ?? ''
  return value.trim() ? `${value}${unit ? ` ${unit}` : ''}` : ASK
}
const flagText = (flag: HandOverResult['abnormalFlag']) => flag === 'normal' || flag === 'unknown' || flag == null ? '' : Object.hasOwn(FLAG_WORDS, flag) ? FLAG_WORDS[flag] : ASK

/** What was written down when the sample was taken: what nobody answered is "Not given". What isn't in it at all (a file leaves most out), or isn't asked of them, isn't named. */
function sampleText(sample: HandOverSample | null | undefined, { person }: HandOverContent): string {
  if (!sample) return ''
  const line = (label: string, said: string | null | undefined, text: (said: string) => string = said => said) => said === undefined ? [] : [`${label}: ${said === null ? 'Not given' : text(said)}`]
  const answer = (said: string) => ANSWER[said] ?? said
  const years = wholeYears(person.age, person.dateOfBirth)
  // Under 18 the paper goes to their parent or guardian: what they told the laboratory in private isn't on it, as in a file.
  const theirs = years === null || years >= 18, asked = mayBePregnant(person.sex, years) || sample.pregnant || sample.lastPeriod
  return [...line('Sample taken', sample.collectedAt, stampText), ...line('Received', sample.receivedAt, stampText), ...line('Drawn by', sample.drawnBy), ...line('Fasting', sample.fasting, answer),
    ...theirs ? line('Medicines', sample.medicines) : [], ...theirs && asked ? [...line('Pregnant', sample.pregnant, answer), ...line('First day of the last period', sample.lastPeriod, formatDate)] : []].join(' · ')
}
/** "Checked 9 Oct 2026, 11:00 by Demo Scientist". */
const byWhom = (did: string, at: string | null | undefined, by: string | null | undefined) => at || by ? [did, at ? stampText(at) : '', by ? `by ${by}` : ''].filter(Boolean).join(' ') : ''

/**
 * A walk-in's result on paper, or in a file: what the server sent for this hand-over and nothing else. Its sentences are
 * printed as they come, and none is added: not "normal" where no flag, range or limit is known, and no advice.
 */
export function HandOverPaper({ content }: { readonly content: HandOverContent }) {
  const { laboratory, request, person, results, notices } = content
  const baby = person.dateOfBirth ? babysAge(person.dateOfBirth) : null
  const born = person.dateOfBirth ? `Born ${formatDate(person.dateOfBirth)}${baby ? ` (${baby})` : ''}` : person.age ? ageText(person.age) : null
  // Said once where all of them are of one sample, else with each.
  const samples = results.map(({ sample }) => sampleText(sample, content)), one = samples.every(text => text === samples[0]) ? samples[0] : ''
  return <div className="flex flex-col gap-3 p-4 text-[0.8125rem] text-black [overflow-wrap:anywhere]">
    {(content.top ?? []).map(line => <p key={line} className="m-0 text-[1.25rem] leading-tight font-bold">{line}</p>)}
    <div>
      <PrintHeader facility={laboratory.name} />
      <p className="m-0">Laboratory result{laboratory.phone ? ` · Phone ${formatPhone(laboratory.phone)}` : ''}</p>
    </div>
    <div>
      <p className="m-0 text-[0.9375rem] font-semibold">{person.name}</p>
      <p className="m-0">{[born, sexWord(person.sex)].filter(Boolean).join(' · ')}</p>
      <p className="m-0">Request {request.number} · Asked for {formatDateTime(request.takenAt)}</p>
      {request.doctor ? <p className="m-0">Doctor: {request.doctor}</p> : null}
      {one ? <p className="m-0">{one}</p> : null}
    </div>
    <table className="w-full table-fixed border-collapse text-left">
      <colgroup><col className="w-[30%]" /><col className="w-[32%]" /><col className="w-[22%]" /><col className="w-[16%]" /></colgroup>
      <thead><tr className="border-b border-black"><th className="py-1 pr-2">Test</th><th className="py-1 pr-2">Result</th><th className="py-1 pr-2">Range</th><th className="py-1">Flag</th></tr></thead>
      <tbody>{results.map((result, index) => <Fragment key={`${result.workItemId}-${index}`}>
        {(result.linesAbove ?? []).map(line => <tr key={line}><td colSpan={4} className="pt-1 font-semibold">{line}</td></tr>)}
        <tr className="align-top">
          <td className="pt-1 pr-2">{result.testName}</td>
          <td className={result.resultType === 'text' ? 'pt-1 pr-2 font-semibold whitespace-pre-line' : 'pt-1 pr-2 font-semibold'}>{valueText(result)}</td>
          <td className="pt-1 pr-2">{result.referenceRange ?? ''}</td>
          <td className="pt-1">{flagText(result.abnormalFlag)}</td>
        </tr>
        <tr className="border-b border-[#999]"><td colSpan={4} className="pb-1">
          {one ? null : <span className="block">{samples[index]}</span>}
          <span className="block">{[byWhom('Checked', result.checkedAt, result.checkedBy), byWhom('Released', result.releasedAt, result.releasedBy)].filter(Boolean).join(' · ')}</span>
          {(result.lines ?? []).map(line => <span key={line} className="block font-semibold">{line}</span>)}
        </td></tr>
      </Fragment>)}</tbody>
    </table>
    {notices.map(notice => <p key={notice} className="m-0">{notice}</p>)}
    <p data-pdf-lost="Letters or signs that couldn’t be printed show as “?”. Ask the laboratory." className="m-0 font-semibold" />
  </div>
}
