/**
 * The patient's allergies on a printed prescription and discharge summary (agreed by the clinical lead and for data
 * protection, hid-system#258, 29 Dec 2026): whoever dispenses from the paper, often elsewhere, sees them. They are read
 * when Print is pressed (usePapers.ts), never before: they are the latest, and nothing is read for a visit that
 * isn't printed. A paper never waits long for them: where they can't be read it says so, and to ask the patient, so their
 * absence is never taken for "no allergies". Kept in the page's memory only while it prints.
 */
export type PaperAllergies =
  | {
    readonly state: 'shown'
    /** What clinicians recorded, active, in the EHR's order (the most serious first). `none`: it says that none is known. */
    readonly recorded: readonly { readonly id: string; readonly line: string; readonly none?: boolean }[]
    /** What the patient wrote in their Health ID portal, or their old Health ID kept: whole, and never as checked. */
    readonly reported: { readonly from: string; readonly words: string } | null
    /**
     * The allergies among the older health records, which the visit's page lists apart ("Older health records"). Absent
     * where this build doesn't read those records.
     */
    readonly older?: readonly { readonly id: string; readonly line: string }[] | 'unread'
    /** An older record of another kind mentions allergies. Which one isn't printed: its title can name something private. */
    readonly olderMentioned?: boolean
    /** The older records were cut short: those named may not be all. */
    readonly olderCut?: boolean
  }
  | { readonly state: 'unread' }

export const ALLERGIES_NOT_PRINTED = 'Allergies couldn’t be loaded when this was printed. Ask the patient.'
export const NO_ALLERGIES_ON_PAPER = 'No allergies recorded. Ask the patient.'
export const REPORTED_ON_PAPER = 'Reported by the patient, not checked by a clinician'
/** Under what the patient reported where no clinician recorded any: their "None" is not an answer to dispense by. */
export const ASK_THE_PATIENT = 'Ask the patient.'
/** In place of "No allergies recorded" too: with these not read, nobody knows that there are none. */
export const OLDER_NOT_PRINTED = 'Older health records couldn’t be loaded when this was printed. They may name allergies. Ask the patient.'
/** In place of "No allergies recorded" too: somebody wrote or spoke of one. */
export const OLDER_MENTIONS = 'Another older health record mentions allergies. Ask the patient.'
/** Under those named, where the older records were cut short. */
export const OLDER_CUT_SHORT = 'Not all older health records could be loaded when this was printed. They may name more allergies. Ask the patient.'
/** Only on a PDF (Safari), and only where its font lacks a letter of them (paperPdf.ts). */
export const LETTERS_LOST = 'Letters that couldn’t be printed show as “?”.'
