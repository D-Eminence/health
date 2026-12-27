import { LogoLoader } from '@/components/shared/LogoLoader'

/** Shared by the route fallback and the brief navigation loading screen: the Health ID mark revealing. */
export default function Loading() {
  return <LogoLoader label="Loading Health ID" />
}
