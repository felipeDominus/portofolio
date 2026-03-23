import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
} from 'amazon-cognito-identity-js'

let poolSingleton = null

function getPool() {
  const userPoolId = import.meta.env.VITE_COGNITO_USER_POOL_ID
  const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID
  if (!userPoolId || !clientId) {
    poolSingleton = null
    return null
  }
  if (!poolSingleton) {
    poolSingleton = new CognitoUserPool({ UserPoolId: userPoolId, ClientId: clientId })
  }
  return poolSingleton
}

export function isCognitoConfigured() {
  return getPool() != null
}

/**
 * @returns {Promise<{ accessToken: string, idToken: string }>}
 */
export function signInWithPassword(username, password) {
  const pool = getPool()
  if (!pool) {
    return Promise.reject(new Error('Cognito is not configured (missing env vars).'))
  }
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: username.trim(), Pool: pool })
    const details = new AuthenticationDetails({
      Username: username.trim(),
      Password: password,
    })
    user.authenticateUser(details, {
      onSuccess: (session) => {
        resolve({
          accessToken: session.getAccessToken().getJwtToken(),
          idToken: session.getIdToken().getJwtToken(),
        })
      },
      onFailure: (err) => reject(err),
    })
  })
}

export function signOutCognito() {
  const pool = getPool()
  const user = pool?.getCurrentUser()
  if (user) user.signOut()
}

/**
 * @returns {Promise<string | null>}
 */
export function getCurrentAccessToken() {
  const pool = getPool()
  if (!pool) return Promise.resolve(null)
  const user = pool.getCurrentUser()
  if (!user) return Promise.resolve(null)
  return new Promise((resolve) => {
    user.getSession((err, session) => {
      if (err || !session?.isValid()) {
        resolve(null)
        return
      }
      resolve(session.getAccessToken().getJwtToken())
    })
  })
}
