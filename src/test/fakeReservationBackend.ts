import { ApiError, type ApiErrorCode } from '@/lib/api'
import type { PublicWishlistRepository } from '@/features/public/repository'
import type { PublicWishlist } from '@/features/public/types'
import type { ReservationRepository } from '@/features/reservations/repository'

type Method = 'reserve' | 'cancel'

export interface BackendOptions {
  /** The signed-in user id the requests run as, or null for a guest. */
  viewer: string | null
  /** The user id that owns the list. */
  owner?: string
}

export interface FakeReservationBackend {
  publicRepository: PublicWishlistRepository & { requests: string[] }
  repository: ReservationRepository
  /** item id -> user id holding it (the real database stores exactly this). */
  holders: Map<string, string>
  calls: { method: Method; itemId: string; viewer: string | null }[]
  /** Makes the share link unknown, as after the owner rotates it. */
  revoke(): void
  /** Removes a gift, as if the owner deleted it. */
  removeItem(itemId: string): void
  /** Fails the next call to the named method with the given code. */
  failNext(method: Method, code: ApiErrorCode): void
}

/**
 * A stateful stand-in for the database's reserve/cancel functions and for get_public_wishlist.
 * It mirrors the server rules: owners cannot reserve their own gifts, guests cannot reserve,
 * one holder per gift, and only the holder can cancel. The owner never sees reservation status.
 */
export function createFakeReservationBackend(
  token: string,
  list: PublicWishlist,
  options: BackendOptions = { viewer: null },
): FakeReservationBackend {
  const owner = options.owner ?? 'owner-user'
  const viewer = options.viewer
  const holders = new Map<string, string>()
  const calls: FakeReservationBackend['calls'] = []
  const failures = new Map<Method, ApiErrorCode>()
  const requests: string[] = []
  let revoked = false
  let items = list.items

  const exists = (shareToken: string, itemId: string) =>
    shareToken === token && !revoked && items.some((item) => item.id === itemId)

  const takeFailure = (method: Method) => {
    const code = failures.get(method)
    if (code) {
      failures.delete(method)
      throw new ApiError(code)
    }
  }

  return {
    holders,
    calls,
    revoke: () => void (revoked = true),
    removeItem: (itemId) => void (items = items.filter((item) => item.id !== itemId)),
    failNext: (method, code) => void failures.set(method, code),

    publicRepository: {
      requests,
      async getPublicWishlist(shareToken) {
        requests.push(shareToken)
        if (shareToken !== token || revoked) throw new ApiError('NOT_FOUND')
        const ownerView = viewer !== null && viewer === owner
        return {
          ...list,
          ownerView,
          items: items.map((item) => {
            // The owner is never told; guests carry no hold; signed-in viewers see their own hold.
            if (ownerView) return { ...item, reserved: null, reservedByViewer: null }
            return {
              ...item,
              reserved: holders.has(item.id),
              reservedByViewer: viewer === null ? null : holders.get(item.id) === viewer,
            }
          }),
        }
      },
    },

    repository: {
      async reserve(shareToken, itemId) {
        calls.push({ method: 'reserve', itemId, viewer })
        takeFailure('reserve')
        if (viewer === null) throw new ApiError('UNAUTHORIZED')
        if (!exists(shareToken, itemId)) throw new ApiError('NOT_FOUND')
        if (viewer === owner) throw new ApiError('OWN_LIST')
        const holder = holders.get(itemId)
        if (holder === viewer) return 'already_yours'
        if (holder !== undefined) throw new ApiError('RESERVATION_CONFLICT')
        holders.set(itemId, viewer)
        return 'created'
      },
      async cancel(shareToken, itemId) {
        calls.push({ method: 'cancel', itemId, viewer })
        takeFailure('cancel')
        if (viewer === null) throw new ApiError('UNAUTHORIZED')
        if (!exists(shareToken, itemId)) throw new ApiError('NOT_FOUND')
        const holder = holders.get(itemId)
        if (holder === undefined) return 'none'
        if (holder !== viewer) throw new ApiError('NOT_RESERVATION_OWNER')
        holders.delete(itemId)
        return 'cancelled'
      },
    },
  }
}
