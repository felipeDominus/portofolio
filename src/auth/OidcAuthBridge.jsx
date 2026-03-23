import { useCallback, useMemo, useState } from 'react'
import { useAuth as useOidcAuth } from 'react-oidc-context'
import { AuthContext } from '@/auth/authContext'

/**
 * Maps react-oidc-context into the same {@link AuthContext} shape as the legacy Cognito password provider.
 */
export function OidcAuthBridge({ children }) {
  const auth = useOidcAuth()
  const [lastError, setLastError] = useState(null)

  const signIn = useCallback(async () => {
    setLastError(null)
    await auth.signinRedirect()
  }, [auth])

  const signOut = useCallback(async () => {
    setLastError(null)
    try {
      if (auth.settings.post_logout_redirect_uri) {
        await auth.signoutRedirect()
        return
      }
    } catch {
      /* fall through */
    }
    await auth.removeUser()
  }, [auth])

  const accessToken = auth.user?.access_token ?? null

  const value = useMemo(
    () => ({
      accessToken,
      loadingSession: auth.isLoading,
      lastError,
      setLastError,
      signIn,
      signOut,
      cognitoEnabled: true,
      authMode: 'oidc',
      oidcError: auth.error,
    }),
    [accessToken, auth.error, auth.isLoading, lastError, signIn, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
