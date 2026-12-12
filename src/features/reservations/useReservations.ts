import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import type { PublicGift } from '@/features/public/types'
import { ApiError, type ApiErrorCode } from '@/lib/api'
import { useReservationRepository } from './context'

export type GiftReservationState = 'available' | 'mine' | 'taken'
type PendingAction = 'reserving' | 'cancelling'

const codeOf = (error: unknown): ApiErrorCode =>
  error instanceof ApiError ? error.code : 'UNKNOWN'

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
}

/**
 * Reserve and cancel for a signed-in viewer. The server decides every outcome; this hook only shows it.
 * Nothing is shown as confirmed until the server has answered, and the list is refetched afterwards.
 */
export function useReservations(shareToken: string) {
  const repository = useReservationRepository()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState<Record<string, PendingAction>>({})
  const [errors, setErrors] = useState<Record<string, ApiErrorCode>>({})

  const run = useCallback(
    async (itemId: string, action: PendingAction, task: () => Promise<unknown>) => {
      setPending((current) => ({ ...current, [itemId]: action }))
      setErrors((current) => without(current, itemId))
      try {
        await task()
      } catch (error) {
        setErrors((current) => ({ ...current, [itemId]: codeOf(error) }))
      } finally {
        setPending((current) => without(current, itemId))
        await queryClient.invalidateQueries({ queryKey: ['public-wishlist', shareToken] })
      }
    },
    [queryClient, shareToken],
  )

  const reserve = useCallback(
    (itemId: string) => {
      if (!repository) return Promise.resolve()
      return run(itemId, 'reserving', () => repository.reserve(shareToken, itemId))
    },
    [repository, run, shareToken],
  )

  const cancel = useCallback(
    (itemId: string) => {
      if (!repository) return Promise.resolve()
      return run(itemId, 'cancelling', () => repository.cancel(shareToken, itemId))
    },
    [repository, run, shareToken],
  )

  const stateOf = (item: PublicGift): GiftReservationState => {
    if (item.reservedByViewer === true) return 'mine'
    if (item.reserved === true) return 'taken'
    return 'available'
  }

  return { enabled: repository !== null, pending, errors, reserve, cancel, stateOf }
}
