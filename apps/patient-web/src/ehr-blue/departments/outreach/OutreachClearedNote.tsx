import { Alert, Button } from '../../../kasuwa/ui'
import { clearedText } from './clearedText'
import type { ClearedCounts } from './tabMemory'

/** What was cleared from this device (clearedText), on the page until it is read. */
export function OutreachClearedNote({ cleared, onRead }: { readonly cleared: ClearedCounts | null; readonly onRead: () => void }) {
  return cleared ? <div className="flex flex-col items-start gap-2">
    <Alert intent="warning" title="Removed from this device">{clearedText(cleared)}</Alert>
    <Button size="sm" onClick={onRead}>OK, I’ve read this</Button>
  </div> : null
}
