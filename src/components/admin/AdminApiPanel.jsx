import { useState } from 'react'
import { adminFetch } from '@/api/adminClient'
import { useAuth } from '@/auth/useAuth'

export default function AdminApiPanel() {
  const {
    cognitoEnabled,
    authMode,
    loadingSession,
    accessToken,
    signIn,
    signOut,
    lastError,
    setLastError,
    oidcError,
  } = useAuth()
  const [open, setOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [pingResult, setPingResult] = useState(null)

  if (!cognitoEnabled) {
    return null
  }

  const apiBase = import.meta.env.VITE_API_BASE_URL

  async function handleSignIn(e) {
    e.preventDefault()
    setLastError(null)
    setBusy(true)
    try {
      await signIn(username, password)
      setPassword('')
    } catch (err) {
      setLastError(err?.message || 'Sign-in failed')
    } finally {
      setBusy(false)
    }
  }

  async function handlePing() {
    setLastError(null)
    setPingResult(null)
    setBusy(true)
    try {
      const res = await adminFetch('/api/admin/ping', accessToken)
      const text = await res.text()
      setPingResult(`${res.status} ${res.statusText}: ${text}`)
      if (!res.ok) {
        setLastError(`API error: ${res.status}`)
      }
    } catch (err) {
      setLastError(err?.message || 'Request failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="admin-api-panel-wrap">
      <button
        type="button"
        className="admin-api-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Admin API
      </button>
      {open && (
        <div className="admin-api-panel" role="region" aria-label="Admin API tools">
          {loadingSession && <p className="admin-api-hint">Restoring session…</p>}
          {!accessToken && !loadingSession && authMode === 'oidc' && (
            <div className="admin-api-form">
              <p className="admin-api-hint">
                Opens Cognito (Hosted UI) with authorization code + PKCE. The{' '}
                <strong>access token</strong> is sent as{' '}
                <code>Authorization: Bearer</code> for admin API calls.
              </p>
              <button
                type="button"
                className="admin-api-btn"
                disabled={busy}
                onClick={() => {
                  setLastError(null)
                  setBusy(true)
                  signIn().catch((err) => {
                    setLastError(err?.message || 'Sign-in redirect failed')
                    setBusy(false)
                  })
                }}
              >
                Sign in with Cognito
              </button>
            </div>
          )}
          {!accessToken && !loadingSession && authMode === 'password' && (
            <form className="admin-api-form" onSubmit={handleSignIn}>
              <p className="admin-api-hint">
                Cognito USER_SRP_AUTH; the access token is sent as{' '}
                <code>Authorization: Bearer</code> on admin requests.
              </p>
              <label className="admin-api-label">
                Email or username
                <input
                  className="admin-api-input"
                  type="text"
                  name="username"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </label>
              <label className="admin-api-label">
                Password
                <input
                  className="admin-api-input"
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </label>
              <button type="submit" className="admin-api-btn" disabled={busy}>
                Sign in
              </button>
            </form>
          )}
          {accessToken && (
            <div className="admin-api-signed-in">
              <p className="admin-api-hint">Signed in. Admin calls include Bearer token.</p>
              <div className="admin-api-actions">
                <button
                  type="button"
                  className="admin-api-btn admin-api-btn-secondary"
                  onClick={handlePing}
                  disabled={busy || !apiBase}
                >
                  GET /api/admin/ping
                </button>
                <button type="button" className="admin-api-btn-text" onClick={signOut}>
                  Sign out
                </button>
              </div>
              {!apiBase && (
                <p className="admin-api-error">
                  Set <code>VITE_API_BASE_URL</code> to your API origin to test requests.
                </p>
              )}
              {pingResult && (
                <pre className="admin-api-pre" role="status">
                  {pingResult}
                </pre>
              )}
            </div>
          )}
          {(oidcError || lastError) && (
            <p className="admin-api-error" role="alert">
              {oidcError?.message || lastError}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
