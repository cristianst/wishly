import { createClient } from 'npm:@supabase/supabase-js@2'
import { handlePublicWishlist } from './handler.ts'

// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by the Edge Functions runtime.
// The service-role key stays on the server and only calls the locked-down database functions.
const url = Deno.env.get('SUPABASE_URL')!
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

/** Verifies the bearer token with the auth server; anonymous or invalid logins count as guests. */
async function viewerOf(request: Request): Promise<string | null> {
  const header = request.headers.get('Authorization') ?? ''
  if (!header.startsWith('Bearer ')) return null
  const { data, error } = await admin.auth.getUser(header.slice('Bearer '.length))
  if (error || !data.user || data.user.is_anonymous) return null
  return data.user.id
}

Deno.serve((request) =>
  handlePublicWishlist(request, {
    viewerOf,
    async getWishlist(token, viewerId) {
      const { data, error } = await admin.rpc('get_public_wishlist', {
        p_token: token,
        p_viewer: viewerId,
      })
      if (error) throw new Error('get_public_wishlist failed')
      return data
    },
    async checkRateLimit(key, limit, windowSeconds) {
      const { data, error } = await admin.rpc('check_rate_limit', {
        p_key: key,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      })
      if (error) throw new Error('check_rate_limit failed')
      return data === true
    },
    log: (message) => console.error(message),
  }),
)
