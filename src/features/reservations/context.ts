import { createContext, useContext } from 'react'
import type { ReservationRepository } from './repository'

export const ReservationContext = createContext<ReservationRepository | null>(null)

/** Null when reservations are unavailable (e.g. no backend configured): the page is read-only. */
export function useReservationRepository(): ReservationRepository | null {
  return useContext(ReservationContext)
}
