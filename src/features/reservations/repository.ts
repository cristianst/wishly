import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { ApiError, toApiError } from '@/lib/api'

export type ReserveOutcome = 'created' | 'already_yours'
export type CancelOutcome = 'cancelled' | 'none'

/** Reserving and cancelling need a signed-in account; the database decides who holds a gift. */
export interface ReservationRepository {
  reserve(shareToken: string, itemId: string): Promise<ReserveOutcome>
  cancel(shareToken: string, itemId: string): Promise<CancelOutcome>
}

/** Only the parts of the Supabase client the repository needs, so it is testable without a network. */
export type RpcClient = Pick<SupabaseClient, 'rpc'>

const reserveResult = z.enum([
  'created',
  'already_yours',
  'conflict',
  'not_found',
  'own_list',
  'sign_in_required',
])
const cancelResult = z.enum(['cancelled', 'none', 'not_yours', 'not_found', 'sign_in_required'])

/** Maps every database outcome to either success or a stable, localizable error code. */
function reserveOutcome(result: z.infer<typeof reserveResult>): ReserveOutcome {
  switch (result) {
    case 'created':
    case 'already_yours':
      return result
    case 'conflict':
      throw new ApiError('RESERVATION_CONFLICT')
    case 'not_found':
      throw new ApiError('NOT_FOUND')
    case 'own_list':
      throw new ApiError('OWN_LIST')
    case 'sign_in_required':
      throw new ApiError('UNAUTHORIZED')
  }
}

function cancelOutcome(result: z.infer<typeof cancelResult>): CancelOutcome {
  switch (result) {
    case 'cancelled':
    case 'none':
      return result
    case 'not_yours':
      throw new ApiError('NOT_RESERVATION_OWNER')
    case 'not_found':
      throw new ApiError('NOT_FOUND')
    case 'sign_in_required':
      throw new ApiError('UNAUTHORIZED')
  }
}

export function createSupabaseReservationRepository(client: RpcClient): ReservationRepository {
  return {
    async reserve(shareToken, itemId) {
      const { data, error } = await client.rpc('reserve_gift', {
        p_token: shareToken,
        p_item_id: itemId,
      })
      if (error) throw toApiError(error)
      const parsed = reserveResult.safeParse(data)
      if (!parsed.success) throw new ApiError('UNKNOWN')
      return reserveOutcome(parsed.data)
    },
    async cancel(shareToken, itemId) {
      const { data, error } = await client.rpc('cancel_gift', {
        p_token: shareToken,
        p_item_id: itemId,
      })
      if (error) throw toApiError(error)
      const parsed = cancelResult.safeParse(data)
      if (!parsed.success) throw new ApiError('UNKNOWN')
      return cancelOutcome(parsed.data)
    },
  }
}
