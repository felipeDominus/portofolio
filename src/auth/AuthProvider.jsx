import { useCallback, useEffect, useMemo, useState } from 'react'
import { AuthContext } from '@/auth/authContext'
import {
  getCurrentAccessToken,
  isCognitoConfigured,
  signInWithPassword,
  signOutCognito,
} from '@/auth/cognito'

export function AuthProvider({ children }) {
  const [accessToken, setAccessToken] = useState(null)
  const [loadingSession, setLoadingSession] = useState(
    () => isCognitoConfigured(),
  )
  const [lastError, setLastError] = useState(null)

  useEffect(() => {
    if (!isCognitoConfigured()) {
      setLoadingSession(false)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const token = await getCurrentAccessToken()
        if (!cancelled && token) setAccessToken(token)
      } finally {
        if (!cancelled) setLoadingSession(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const signIn = useCallback(async (username, password) => {
    setLastError(null)
    const { accessToken: next } = await signInWithPassword(username, password)
    setAccessToken(next)
  }, [])

  const signOut = useCallback(() => {
    signOutCognito()
    setAccessToken(null)
    setLastError(null)
  }, [])

  const value = useMemo(
    () => ({
      accessToken,
      loadingSession,
      lastError,
      setLastError,
      signIn,
      signOut,
      cognitoEnabled: isCognitoConfigured(),
      authMode: 'password',
      oidcError: null,
    }),
    [accessToken, loadingSession, lastError, signIn, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
