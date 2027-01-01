import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { FormPage, PageState } from '../../../kasuwa/parts'
import { staffApi, type LabWorkItem } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { labCounterOpen } from '../commerce/served'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { walkInAnswer } from './walkInAnswer'

/**
 * A walk-in's test that the list doesn't hold any more, as it goes back 90 days only: opened from its request, it is read by itself.
 * `id` is the test that is open, and `listed` whether the list has it: undefined until the list is read. One that the list had while it
 * was open, and has no more, was ended: it isn't looked for. `again`: read anew whenever this changes, as the list is.
 */
export function useOlderItem(facilityId: string | undefined, id: string | null, listed: boolean | undefined, again: unknown) {
  const [had, setHad] = useState<string | null>(null)
  if (listed && had !== id) setHad(id)
  const asks = facilityId && id && listed === false && had !== id && labCounterOpen(facilityId) ? id : null
  const { status, data, error, reload } = useCommerceRead<LabWorkItem>(asks ? `lab-work-item:${facilityId}:${asks}` : null,
    async signal => {
      const came = await walkInAnswer(staffApi.labWorkItem(facilityId!, asks!, signal))
      // Any other test that has left the list is opened as before: not at all.
      return came.ok && !came.data.walkIn ? { ok: false, notAvailable: true } : came
    })
  const before = useRef({ asks, again })
  useEffect(() => {
    const was = before.current
    before.current = { asks, again }
    if (asks && was.asks === asks && was.again !== again) reload()
  }, [again, asks, reload])
  return { item: asks ? data : null, looking: asks !== null && status === 'loading', error: asks && !data ? error : null, reload }
}

/**
 * A test opened by its address, from its request, shows once it is read; until then the list does, and the frame puts the focus on its
 * heading. What opens hides the list, so the focus goes along; and it goes from the page that waited to the test that takes its place.
 * Opened straight from an address, it is left as the browser has it. `opened`: the test shown, or that it is waited for.
 */
export function useFocusOnOpened(opened: string | undefined, list: RefObject<HTMLElement | null>) {
  const focus = useFocusById()
  const last = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const was = last.current
    last.current = opened
    if (opened && list.current?.contains(document.activeElement)) focus('lab-record-title')
    else if (opened && was) focus('lab-record-title', true)
  }, [opened, list, focus])
}

/** Until it is read, or where it can't be. */
export function OlderItem({ older, back }: { readonly older: ReturnType<typeof useOlderItem>; readonly back: { readonly to: string; readonly label: string } }) {
  const focus = useFocusById()
  return <FormPage wide back={back} title={<span id="lab-record-title" tabIndex={-1} className="outline-none">Lab test</span>}>
    <PageState loading={older.looking} error={older.error} hasData={false} onRetry={() => { older.reload(); focus('lab-record-title') }} what="this test">{null}</PageState>
  </FormPage>
}
