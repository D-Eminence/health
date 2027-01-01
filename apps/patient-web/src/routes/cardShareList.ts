import { useCallback } from 'react'
import { useSession } from '../session'
import { cardSharesEnabled } from '../cardSharesFlag'
import { learnCardSharesServed, saysCardSharesNotServed } from '../cardSharesServed'
import type { CardShareList } from '../cardShares'
import { usePatientResource } from './usePatientResource'

/**
 * The patient's card links: GET identity/me/card-shares, read only while the build's switch is on. Its answer is also how
 * the portal learns that the backend serves card links: 200 served, 404 not (nothing is shown, as while it is off). Kept
 * for the account under one name, so Access and sharing, its list and the send flow share it.
 */
export function useCardShareList() {
  const { api } = useSession()
  const on = cardSharesEnabled()
  const load = useCallback(async (signal?: AbortSignal): Promise<CardShareList | null> => {
    if (!on) return null
    try {
      const list = await api.cardShares(signal)
      learnCardSharesServed(true)
      return list
    } catch (error) {
      if (saysCardSharesNotServed(error)) { learnCardSharesServed(false); return null }
      throw error
    }
  }, [api, on])
  return usePatientResource<CardShareList | null>(load, 'card-shares')
}
