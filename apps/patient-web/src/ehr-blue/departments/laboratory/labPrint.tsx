import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { LabAbnormalFlag } from '../../../staff/api'
import { PrintHeader } from '../../frame/PrintHeader'
import { useNotPrinted } from '../../../print/notPrinted'
import { startPrint, type PaperPrint, type PdfLost, type PrintJob } from '../../../print/printPaper'
import { FLAG_WORDS } from './labText'
import './lab.css'

/*
 * Printing a sample label or a result slip (lab.css). The paper is put on the page only while it prints, so nothing
 * else's print rules (a receipt's) meet it; it prints in the commit that shows it (as a PDF in Safari, printPaper.ts),
 * and the paper goes once it has printed. The result slip carries the shared print header (the Health ID logo and the facility); a sample
 * label, a sticker about 60 mm wide for a sample tube, keeps to who, what and the request number.
 */

type PaperKind = 'label' | 'slip' | 'request'

/** A label prints as a strip as long as its labels; a result slip on A4. Titles name the facility, never the patient. */
export const LAB_RESULT_PAPER: PaperPrint = { size: 'A4', kind: 'Lab result' }
const PAPERS: Readonly<Record<PaperKind, PaperPrint>> = {
  label: { size: 'slip', kind: 'Sample label' },
  slip: LAB_RESULT_PAPER,
  request: { size: 'A4', kind: 'Request slip' },
}

/** A print begun in the press that asks for it, and where it is said if the paper wasn't printed after all. */
interface Started extends PrintJob { readonly tell: (what: PdfLost) => void }

export function usePrint() {
  const [paper, setPaper] = useState<{ kind: PaperKind; node: ReactNode; round: number; job: Started } | null>(null)
  const { tell, notPrinted } = useNotPrinted()
  const area = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!paper) return
    return paper.job.run(area.current, () => setPaper(current => current?.round === paper.round ? null : current), paper.job.tell)
  }, [paper])
  /**
   * For a paper that is ready only after a read: then `print` it, or `cancel` the job. `onLost`: it wasn't printed after all, also
   * where that is known only after something newer was said or `quiet` was called.
   */
  const start = useCallback((kind: PaperKind, onLost?: () => void): Started => {
    const say = tell()
    return { ...startPrint(PAPERS[kind]), tell: what => { say(what); if (what !== 'page') onLost?.() } }
  }, [tell])
  /** Says no more of the last paper: the button that prints it again has gone. */
  const quiet = useCallback(() => { tell() }, [tell])
  /** Prints a paper from the press that asks for it, or with the job `start` made in that press. */
  const print = useCallback((kind: PaperKind, node: ReactNode, job: Started = start(kind)) => {
    setPaper(current => ({ kind, node, round: (current?.round ?? 0) + 1, job }))
  }, [start])
  const shown = paper ? <div ref={area} data-lab-print={paper.kind} aria-hidden="true" className="hidden print:block">{paper.node}</div> : null
  return { print, start, quiet, notPrinted, area: shown }
}

/** What a sample label says: who, their age and sex, the test, the request number and the date. */
export interface SampleLabel {
  readonly key: string
  readonly name: string
  readonly ageSex: string | null
  readonly test: string
  /** The tube, where the laboratory names one: a label is stuck on the right one by it. */
  readonly tube?: string | null
  readonly requestNumber: string
  readonly date: string
}

export function Labels({ labels }: { readonly labels: readonly SampleLabel[] }) {
  return <div className="flex flex-col gap-2 p-1 text-black">
    {labels.map(label => <div key={label.key} data-lab-label="" className="flex flex-col gap-0.5 border border-black px-2 py-1.5">
      <p className="m-0 text-[0.875rem] leading-tight font-semibold">{label.name}</p>
      {label.ageSex ? <p className="m-0 text-[0.75rem] leading-tight">{label.ageSex}</p> : null}
      <p className="m-0 text-[0.8125rem] leading-tight font-medium">{label.test}</p>
      {label.tube ? <p className="m-0 text-[0.75rem] leading-tight">{label.tube}</p> : null}
      <p className="m-0 text-[0.75rem] leading-tight tracking-[.04em]">{label.requestNumber} · {label.date}</p>
    </div>)}
  </div>
}

/** One released result on the slip. */
export interface SlipLine {
  readonly key: string
  readonly test: string
  readonly value: string
  /** A value typed as text: printed one line per line break, as it was typed. */
  readonly text: boolean
  readonly unit: string | null
  readonly range: string | null
  readonly flag: LabAbnormalFlag
  /** That it replaces an earlier result (replacesReleased). */
  readonly corrected?: string | null
}

/** `hid`: the Health ID line; null in a file, which anyone who has it can read. */
export function ResultSlip({ facility, name, ageSex, hid, requestNumber, released, lines }: {
  readonly facility: string; readonly name: string; readonly ageSex: string | null; readonly hid: string | null
  readonly requestNumber: string; readonly released: string; readonly lines: readonly SlipLine[]
}) {
  return <div className="flex flex-col gap-3 p-4 text-black">
    <div>
      <PrintHeader facility={facility} />
      <p className="m-0 text-[0.8125rem]">Laboratory result</p>
    </div>
    <div className="text-[0.8125rem]">
      <p className="m-0 text-[0.9375rem] font-semibold">{name}</p>
      <p className="m-0">{[ageSex, hid].filter(Boolean).join(' · ')}</p>
      <p className="m-0">Request {requestNumber} · Released {released}</p>
    </div>
    <table className="w-full border-collapse text-left text-[0.8125rem]">
      <thead><tr className="border-b border-black"><th className="py-1 pr-2">Test</th><th className="py-1 pr-2">Result</th><th className="py-1 pr-2">Range</th><th className="py-1">Flag</th></tr></thead>
      <tbody>{lines.map(line => <Fragment key={line.key}><tr className={line.corrected ? undefined : 'border-b border-[#999]'}>
        <td className="py-1 pr-2">{line.test}</td>
        <td className={line.text ? 'py-1 pr-2 font-semibold whitespace-pre-line' : 'py-1 pr-2 font-semibold'}>{line.value}{line.unit ? ` ${line.unit}` : ''}</td>
        <td className="py-1 pr-2">{line.range ?? ''}</td>
        <td className="py-1">{line.flag === 'normal' || line.flag === 'unknown' ? '' : FLAG_WORDS[line.flag]}</td>
      </tr>{line.corrected ? <tr className="border-b border-[#999]"><td colSpan={4} className="pb-1 font-semibold">{line.corrected}</td></tr> : null}</Fragment>)}</tbody>
    </table>
    <p data-pdf-lost="Letters or signs that couldn’t be printed show as “?”. Ask the laboratory." className="m-0 text-[0.8125rem] font-semibold" />
  </div>
}
