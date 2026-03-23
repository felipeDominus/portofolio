/**
 * Cognito User Pool as OIDC provider.
 * authority = issuer: https://cognito-idp.<region>.amazonaws.com/<userPoolId>
 * redirect_uri must match an app client "Allowed callback URL" exactly.
 */
export function getOidcUserManagerSettings() {
  const authority = import.meta.env.VITE_OIDC_AUTHORITY?.trim()
  const client_id = import.meta.env.VITE_OIDC_CLIENT_ID?.trim()
  const redirect_uri = import.meta.env.VITE_OIDC_REDIRECT_URI?.trim()
  if (!authority || !client_id || !redirect_uri) {
    return null
  }

  const scope =
    import.meta.env.VITE_OIDC_SCOPE?.trim() || 'openid email'

  const post_logout_redirect_uri =
    import.meta.env.VITE_OIDC_POST_LOGOUT_REDIRECT_URI?.trim()

  /** @type {import('oidc-client-ts').UserManagerSettings} */
  const settings = {
    authority,
    client_id,
    redirect_uri,
    response_type: 'code',
    scope,
    automaticSilentRenew: true,
  }

  if (post_logout_redirect_uri) {
    settings.post_logout_redirect_uri = post_logout_redirect_uri
  }

  return settings
}

export function isOidcConfigured() {
  return getOidcUserManagerSettings() != null
}
