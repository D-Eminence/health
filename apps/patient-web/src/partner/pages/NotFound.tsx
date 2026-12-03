import { Button, Card, EmptyState } from '../../kasuwa/ui'

/** A page the hub does not have, or one this partner does not see (a field agent's /team): the same answer. */
export function NotFoundPage() {
  return <Card><EmptyState titleAs="h1" title="Page not found" description="This page isn’t in the Partner Hub."
    action={<Button to="/">Go to overview</Button>} /></Card>
}
