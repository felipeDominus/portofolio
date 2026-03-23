/**
 * @param {string} path - e.g. "/api/admin/ping"
 * @param {string | null} accessToken
 * @param {RequestInit} [options]
 */
export async function adminFetch(path, accessToken, options = {}) {
  const normalized = path.startsWith('/') ? path : `/${path}`
  if (!normalized.startsWith('/api/')) {
    throw new Error('adminFetch only allows paths under /api/')
  }
  const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')
  const url = `${base}${normalized}`
  const headers = new Headers(options.headers)
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`)
  }
  return fetch(url, { ...options, headers })
}
