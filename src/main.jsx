import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AuthProvider as OidcAuthProvider } from 'react-oidc-context'
import '@/styles/index.css'
import { AuthProvider as LegacyAuthProvider } from '@/auth/AuthProvider'
import { OidcAuthBridge } from '@/auth/OidcAuthBridge'
import { getOidcUserManagerSettings } from '@/auth/oidcConfig'
import App from '@/App'

const oidcSettings = getOidcUserManagerSettings()

function onSigninCallback() {
  window.history.replaceState({}, document.title, window.location.pathname)
}

const tree = oidcSettings ? (
  <OidcAuthProvider {...oidcSettings} onSigninCallback={onSigninCallback}>
    <OidcAuthBridge>
      <App />
    </OidcAuthBridge>
  </OidcAuthProvider>
) : (
  <LegacyAuthProvider>
    <App />
  </LegacyAuthProvider>
)

createRoot(document.getElementById('root')).render(
  <StrictMode>{tree}</StrictMode>,
)
