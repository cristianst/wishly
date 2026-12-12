import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states'
import { useAuth } from '@/features/auth/useAuth'
import { GiftThumbnail } from '@/features/gifts/GiftThumbnail'
import { type GiftReservationState, useReservations } from '@/features/reservations/useReservations'
import { currentLanguage } from '@/i18n'
import { ApiError, type ApiErrorCode } from '@/lib/api'
import { formatCurrency } from '@/lib/formatting'
import { LIVE_REFRESH_MS, isNotFoundError } from '@/lib/polling'
import { useNoIndex } from '@/lib/useNoIndex'
import { usePublicWishlistRepository } from './repositoryContext'
import type { PublicGift } from './types'

function ReservationControl({
  state,
  signedIn,
  returnPath,
  pending,
  error,
  enabled,
  onReserve,
  onCancel,
}: {
  state: GiftReservationState
  signedIn: boolean
  returnPath: string
  pending: 'reserving' | 'cancelling' | undefined
  error: ApiErrorCode | undefined
  enabled: boolean
  onReserve: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation()

  let control
  if (pending === 'reserving') {
    control = (
      <Button disabled aria-busy="true">
        {t('gift.reserving')}
      </Button>
    )
  } else if (pending === 'cancelling') {
    control = (
      <Button variant="soft" disabled aria-busy="true">
        {t('gift.cancelling')}
      </Button>
    )
  } else if (state === 'mine') {
    control = (
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-medium text-brand">
          {t('gift.reservedByYou')}
        </span>
        <Button variant="ghost" onClick={onCancel}>
          {t('gift.cancelReservation')}
        </Button>
      </div>
    )
  } else if (state === 'taken') {
    control = (
      <Button variant="soft" disabled>
        {t('public.alreadyReserved')}
      </Button>
    )
  } else if (!enabled) {
    control = null
  } else if (signedIn) {
    control = <Button onClick={onReserve}>{t('gift.reserve')}</Button>
  } else {
    // Browsing is open to everyone; reserving needs an account. Return here after signing in.
    control = (
      <Button asChild>
        <Link to="/login" state={{ from: returnPath }}>
          {t('public.signInToReserve')}
        </Link>
      </Button>
    )
  }

  return (
    <div className="space-y-1">
      {control}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {t(`errors.api.${error}`)}
        </p>
      )}
    </div>
  )
}

function PublicGiftCard({ gift, control }: { gift: PublicGift; control: React.ReactNode }) {
  const { t } = useTranslation() // re-renders on language change
  return (
    <li className="flex gap-4 rounded-card bg-white p-4 shadow-sm ring-1 ring-black/5">
      <GiftThumbnail imageUrl={gift.imageUrl} />
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="wrap-anywhere font-semibold">{gift.title}</h2>
        {gift.price !== null && (
          <p className="text-sm font-medium text-brand">
            {formatCurrency(gift.price, gift.currency, currentLanguage())}
          </p>
        )}
        {gift.description && <p className="wrap-anywhere text-sm text-muted">{gift.description}</p>}
        {gift.productUrl && (
          <a
            href={gift.productUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-sm text-brand underline"
          >
            {t('gift.viewProduct')}
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </a>
        )}
        {control}
      </div>
    </li>
  )
}

export function PublicWishlistPage() {
  const { t, i18n } = useTranslation()
  useNoIndex()
  const { status, session } = useAuth()
  const { pathname } = useLocation()
  const { shareToken = '' } = useParams()
  const repository = usePublicWishlistRepository()
  const signedIn = session !== null

  const query = useQuery({
    // The viewer is part of the key: the server answers differently for the owner, and for each account.
    queryKey: ['public-wishlist', shareToken, session?.user.id ?? 'guest'],
    enabled: status === 'ready',
    queryFn: () => {
      if (!repository) throw new ApiError('UNKNOWN')
      return repository.getPublicWishlist(shareToken)
    },
    retry: false,
    // Quiet background refresh; stops once the link is known to be dead (unknown or rotated).
    refetchInterval: (current) => (isNotFoundError(current.state.error) ? false : LIVE_REFRESH_MS),
  })

  const reservations = useReservations(shareToken)
  const wishlist = query.data
  const isOwner = wishlist?.ownerView === true

  const title = wishlist?.title
  const language = i18n.language
  useEffect(() => {
    document.title = title ? t('meta.sharedTitle', { title }) : t('meta.notFoundTitle')
  }, [t, title, language])

  if (query.isPending) {
    return (
      <div className="pt-8">
        <LoadingSkeleton />
      </div>
    )
  }

  // A failed background refresh must never replace a list the visitor is already looking at.
  // Only a missing/rotated link (or a failed first load) takes over the page.
  if (query.error && (!wishlist || isNotFoundError(query.error))) {
    if (isNotFoundError(query.error)) {
      return (
        <div className="mx-auto max-w-md space-y-4 pt-16 text-center">
          <EmptyState
            emoji="🔍"
            title={t('public.unavailableTitle')}
            description={t('public.unavailableDescription')}
            action={
              <Button asChild>
                <Link to="/">{t('notFound.home')}</Link>
              </Button>
            }
          />
        </div>
      )
    }
    return (
      <div className="pt-8">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    )
  }

  if (!wishlist) return null
  return (
    <div className="space-y-6 pt-8">
      <div className="max-w-2xl space-y-2">
        <h1 className="wrap-anywhere text-3xl font-semibold tracking-tight">{wishlist.title}</h1>
        {wishlist.description && <p className="wrap-anywhere text-muted">{wishlist.description}</p>}
      </div>

      {isOwner && (
        <p role="status" className="rounded-card bg-brand-soft p-4 text-sm text-brand">
          {t('public.ownListNote')}
        </p>
      )}

      {wishlist.items.length === 0 ? (
        <EmptyState
          emoji="🎁"
          title={t('public.emptyTitle')}
          description={t('public.emptyDescription')}
        />
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {wishlist.items.map((gift) => (
            <PublicGiftCard
              key={gift.id}
              gift={gift}
              control={
                // The owner is never shown reservation status, so the owner gets no reservation control.
                isOwner ? null : (
                  <ReservationControl
                    state={reservations.stateOf(gift)}
                    signedIn={signedIn}
                    returnPath={pathname}
                    pending={reservations.pending[gift.id]}
                    error={reservations.errors[gift.id]}
                    enabled={reservations.enabled}
                    onReserve={() => void reservations.reserve(gift.id)}
                    onCancel={() => void reservations.cancel(gift.id)}
                  />
                )
              }
            />
          ))}
        </ul>
      )}
    </div>
  )
}
