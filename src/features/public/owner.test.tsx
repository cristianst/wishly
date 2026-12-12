import { screen } from '@testing-library/react'
import i18n, { DEFAULT_LANGUAGE } from '@/i18n'
import { createFakeAuthClient } from '@/test/fakeAuthClient'
import { createFakeReservationBackend } from '@/test/fakeReservationBackend'
import { samplePublicGift } from '@/test/fakePublicRepository'
import { createFakeWishlistRepository } from '@/test/fakeWishlistRepository'
import { renderRoutes } from '@/test/renderRoutes'

const TOKEN = 'b3f7e72deebf4a1c9ffd3f49904e47cce9a3c69102c14abfbbb8866c5065b975'
const OWNER = 'owner-user'
const OWNER_SESSION = { user: { id: OWNER, email: 'owner@example.com' } }
const LIST = {
  title: 'My birthday',
  description: null,
  items: [
    samplePublicGift({ id: 'g1', title: 'Lamp' }),
    samplePublicGift({ id: 'g2', title: 'Book' }),
  ],
}
const RESERVE = "I'll get this 🎁"

function openAsOwner() {
  const backend = createFakeReservationBackend(TOKEN, LIST, { viewer: OWNER, owner: OWNER })
  renderRoutes(
    `/l/${TOKEN}`,
    createFakeAuthClient(OWNER_SESSION),
    undefined,
    createFakeWishlistRepository(),
    backend.publicRepository,
    backend.repository,
  )
  return backend
}

afterEach(async () => {
  await i18n.changeLanguage(DEFAULT_LANGUAGE)
})

describe('viewing your own list through its share link', () => {
  it('offers no reservation controls and says why', async () => {
    openAsOwner()
    expect(await screen.findByText('Lamp')).toBeVisible()
    expect(screen.queryByRole('button', { name: RESERVE })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Sign in to reserve' })).not.toBeInTheDocument()
    expect(
      screen.getByText("This is your wishlist. You can't reserve gifts on your own list."),
    ).toBeVisible()
  })

  it('never shows the owner that a gift is taken, even when someone holds it', async () => {
    const backend = createFakeReservationBackend(TOKEN, LIST, { viewer: OWNER, owner: OWNER })
    backend.holders.set('g1', 'a-friend')
    renderRoutes(
      `/l/${TOKEN}`,
      createFakeAuthClient(OWNER_SESSION),
      undefined,
      createFakeWishlistRepository(),
      backend.publicRepository,
      backend.repository,
    )
    expect(await screen.findByText('Lamp')).toBeVisible()
    expect(screen.queryByText('Already reserved')).not.toBeInTheDocument()
    expect(screen.queryByText('Reserved by you')).not.toBeInTheDocument()
  })

  it('still lets a different signed-in friend reserve the same list', async () => {
    const backend = createFakeReservationBackend(TOKEN, LIST, { viewer: 'a-friend', owner: OWNER })
    renderRoutes(
      `/l/${TOKEN}`,
      createFakeAuthClient({ user: { id: 'a-friend', email: 'friend@example.com' } }),
      undefined,
      createFakeWishlistRepository(),
      backend.publicRepository,
      backend.repository,
    )
    expect(await screen.findAllByRole('button', { name: RESERVE })).toHaveLength(2)
    expect(screen.queryByText(/This is your wishlist/)).not.toBeInTheDocument()
  })
})
