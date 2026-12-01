import { Badge, statusTone } from '../../../kasuwa/ui'
import { statusWords } from './format'

/**
 * A record status in words with its tone (the shared status map), never colour alone: "Signed", "In Progress". `label`
 * says it in other words where the record's kind has its own ("Ordered" for an active lab request), with the same tone.
 */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge size="sm" tone={statusTone(status)}>{label ?? statusWords(status)}</Badge>
}
