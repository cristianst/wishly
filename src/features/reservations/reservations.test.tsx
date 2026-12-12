import { screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n, { DEFAULT_LANGUAGE } from '@/i18n'
import { createFakeAuthClient, TEST_SESSION } from '@/test/fakeAuthClient'
import {
  createFakeReservationBackend,
  type FakeReservationBackend,
} from '@/test/fakeReservationBackend'
import { samplePublicGift } from '@/test/fakePublicRepository'
import { createFakeWishlistRepository } from '@/test/fakeWishlistRepository'
import { renderRoutes } from '@/test/renderRoutes'
import type { ReservationRepository } from './repository'

const TOKEN = 'a'.repeat(64)
const ME = TEST_SESSION.user.id
const LIST = {
  title: 'Anna’s birthday',
  description: null,
  items: [
    samplePublicGift({ id: 'g1', title: 'Lamp' }),
    samplePublicGift({ id: 'g2', title: 'Book', productUrl: null }),
  ],
}
const RESERVE = "I'll get this 🎁"

interface SetupOptions {
  signedIn?: boolean
  holders?: Record<string, string>
  wrap?: (base: ReservationRepository) => ReservationRepository
}

function setup({ signedIn = true, holders = {}, wrap }: SetupOptions = {}) {
  const backend: FakeReservationBackend = createFakeReservationBackend(TOKEN, LIST, {
    viewer: signedIn ? ME : null,
  })
  for (const [item, user] of Object.entries(holders)) backend.holders.set(item, user)
  const reservations = wrap ? wrap(backend.repository) : backend.repository
  renderRoutes(
    `/l/${TOKEN}`,
    createFakeAuthClient(signedIn ? TEST_SESSION : null),
    undefined,
    createFakeWishlistRepository(),
    backend.publicRepository,
    reservations,
  )
  return backend
}

afterEach(async () => {
  await i18n.changeLanguage(DEFAULT_LANGUAGE)
})

describe('reserving needs an account', () => {
  it('lets a guest browse, but offers sign-in instead of reserve', async () => {
    setup({ signedIn: false })
    expect(await screen.findByText('Lamp')).toBeVisible()
    expect(screen.queryByRole('button', { name: RESERVE })).not.toBeInTheDocument()
    const links = screen.getAllByRole('link', { name: 'Sign in to reserve' })
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAttribute('href', '/login')
  })

  it('offers reserve to a signed-in friend', async () => {
    setup()
    expect(await screen.findAllByRole('button', { name: RESERVE })).toHaveLength(2)
    expect(screen.queryByRole('link', { name: 'Sign in to reserve' })).not.toBeInTheDocument()
  })
})

describe('a signed-in friend', () => {
  it('reserves a gift, which is then theirs', async () => {
    const user = userEvent.setup()
    const backend = setup()
    await user.click((await screen.findAllByRole('button', { name: RESERVE }))[0]!)

    expect(await screen.findByText('Reserved by you')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cancel reservation' })).toBeVisible()
    expect(backend.holders.get('g1')).toBe(ME)
    expect(backend.calls).toEqual([{ method: 'reserve', itemId: 'g1', viewer: ME }])
  })

  it('shows a disabled pending state until the server answers', async () => {
    const user = userEvent.setup()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    setup({
      wrap: (base) => ({
        ...base,
        reserve: async (...args) => {
          await gate
          return base.reserve(...args)
        },
      }),
    })

    await user.click((await screen.findAllByRole('button', { name: RESERVE }))[0]!)
    expect(await screen.findByRole('button', { name: 'Reserving…' })).toBeDisabled()
    expect(screen.queryByText('Reserved by you')).not.toBeInTheDocument()

    await act(async () => release())
    expect(await screen.findByText('Reserved by you')).toBeVisible()
  })

  it('sees a gift held by someone else as taken, with no way to cancel it', async () => {
    setup({ holders: { g1: 'someone-else' } })
    expect(await screen.findByRole('button', { name: 'Already reserved' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Cancel reservation' })).not.toBeInTheDocument()
    expect(screen.queryByText('Reserved by you')).not.toBeInTheDocument()
  })

  it('is told about a conflict when someone else got there first, and sees the new state', async () => {
    const user = userEvent.setup()
    const backend = setup()
    const buttons = await screen.findAllByRole('button', { name: RESERVE })
    backend.holders.set('g1', 'someone-else') // taken after the page loaded

    await user.click(buttons[0]!)

    expect(await screen.findByText('Someone has already reserved this gift.')).toBeVisible()
    expect(await screen.findByRole('button', { name: 'Already reserved' })).toBeDisabled()
  })

  it('cancels their own reservation, releasing the gift', async () => {
    const user = userEvent.setup()
    const backend = setup({ holders: { g1: ME } })
    await user.click(await screen.findByRole('button', { name: 'Cancel reservation' }))

    await waitFor(() => expect(screen.getAllByRole('button', { name: RESERVE })).toHaveLength(2))
    expect(backend.holders.has('g1')).toBe(false)
  })

  it('is refused if the server says the reservation is not theirs', async () => {
    const user = userEvent.setup()
    const backend = setup({ holders: { g1: ME } })
    backend.failNext('cancel', 'NOT_RESERVATION_OWNER')
    await user.click(await screen.findByRole('button', { name: 'Cancel reservation' }))
    expect(await screen.findByText('You can only cancel your own reservation.')).toBeVisible()
  })

  it('keeps the gift available after a network failure, with a message', async () => {
    const user = userEvent.setup()
    const backend = setup()
    backend.failNext('reserve', 'NETWORK')
    await user.click((await screen.findAllByRole('button', { name: RESERVE }))[0]!)

    expect(
      await screen.findByText(
        'We could not reach the server. Check your connection and try again.',
      ),
    ).toBeVisible()
    expect(screen.getAllByRole('button', { name: RESERVE })).toHaveLength(2)
    expect(backend.holders.has('g1')).toBe(false)
  })

  it('translates the reserve controls', async () => {
    const user = userEvent.setup()
    setup()
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Language' }), 'es')
    expect((await screen.findAllByRole('button', { name: 'Yo me encargo 🎁' })).length).toBe(2)
    await user.click(screen.getAllByRole('button', { name: 'Yo me encargo 🎁' })[0]!)
    expect(await screen.findByText('Reservado por ti')).toBeVisible()
  })
})
