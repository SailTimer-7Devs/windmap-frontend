import { type ReactElement } from 'react'
import { jwtDecode } from 'jwt-decode'

import React from 'react'
import { Outlet } from 'react-router'
import { Toaster } from 'sonner'

import Spinner from 'components/Spinner'
import WindTutorial from 'components/Mapbox/WindTutorial'
import { isWindTutorial } from 'lib/windTutorial'

import { getUrlParams } from 'lib/url'
import { clearLegacyPartnerToken, readLegacyPartnerToken } from 'lib/legacyPartnerSession'

import { useAuthStore } from 'store/auth'

const ID_TOKEN_PARAM = 'idToken'

const APP_SESSION_AUTO_RETRY_MS = 20000

// Shown after authentication when the weather session cannot be established.
// Transient issues retry automatically; a missing web subscription does not.
function AppSessionNotice({ issue, onRetry, onSignOut }: {
  issue: 'activation' | 'subscription' | 'partner' | 'unavailable' | 'tutorial'
  onRetry: () => Promise<void>
  onSignOut?: () => Promise<void>
}): ReactElement {
  const [isRetrying, setIsRetrying] = React.useState(false)
  const busyRef = React.useRef(false)

  // One attempt at a time: manual and automatic retries never overlap.
  const retry = React.useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    setIsRetrying(true)
    try {
      await onRetry()
    } finally {
      busyRef.current = false
      setIsRetrying(false)
    }
  }, [onRetry])

  // The next automatic retry is scheduled only after the previous one ends.
  React.useEffect(() => {
    // A web account without a subscription will not become entitled merely
    // by polling. Let the user check again after buying or switch accounts.
    if (isRetrying || issue === 'subscription' || issue === 'partner' || issue === 'tutorial') return
    const timer = window.setTimeout(retry, APP_SESSION_AUTO_RETRY_MS)
    return () => window.clearTimeout(timer)
  }, [isRetrying, issue, retry])

  return (
    <div className='w-full h-dvh flex items-center justify-center p-6'>
      <div className='max-w-sm rounded bg-gray-900/90 px-4 py-3 text-center text-sm text-white shadow-lg'>
        <p>
          {issue === 'tutorial'
            ? 'This tutorial preview is no longer available. Close it to return to your map.'
            : issue === 'activation'
            ? 'Your subscription is still being activated. The map will open automatically.'
            : issue === 'subscription'
              ? 'You are signed in, but no active weather-map subscription was found for this account. If you just purchased one, check again shortly.'
              : issue === 'partner'
                ? 'This partner-app map session could not be verified. Close the map and reopen it from the partner app.'
              : 'The weather service could not be reached. The map will open automatically when the connection returns.'}
        </p>
        <button
          type='button'
          className='mt-3 rounded bg-white px-3 py-1.5 font-semibold text-gray-900 disabled:opacity-60'
          onClick={retry}
          disabled={isRetrying}
        >
          {isRetrying ? 'Trying…' : issue === 'subscription' ? 'Check again' : 'Try again'}
        </button>
        {onSignOut && <button
          type='button'
          className='ml-3 underline'
          onClick={onSignOut}
        >Sign out</button>}
      </div>
    </div>
  )
}

export default function App(): ReactElement {
  const idToken = React.useRef(getUrlParams(ID_TOKEN_PARAM, '')).current
  const partnerToken = React.useRef(
    new URLSearchParams(window.location.hash.slice(1)).get('partnerToken') || ''
  ).current
  const legacyPartnerToken = React.useRef(readLegacyPartnerToken()).current

  const { isLoading, authUser, authPartner, signOut, currentUser } = useAuthStore()
  const appSessionToken = currentUser.appSessionToken
  const partnerSessionToken = currentUser.partnerSessionToken
  const retryAppSession = React.useCallback(
    () => partnerSessionToken ? authPartner(partnerSessionToken) : authUser(appSessionToken),
    [authPartner, authUser, appSessionToken, partnerSessionToken]
  )

  React.useEffect(() => {
    if (partnerToken || legacyPartnerToken) {
      if (partnerToken) {
        const url = new URL(window.location.href)
        url.hash = ''
        window.history.replaceState({}, document.title, url.toString())
      }
      clearLegacyPartnerToken()
      authPartner(partnerToken || legacyPartnerToken || '')
      return
    }

    let handoffIdToken: string | undefined

    if (idToken) {
      try {
        const decoded = jwtDecode<{
          aud?: string
          email?: string
          exp?: number
          iss?: string
          sub?: string
          'cognito:username'?: string
        }>(idToken)
        const userPoolId = import.meta.env.VITE_COGNITO_USER_POOL_ID
        const region = userPoolId.split('_', 1)[0]
        const expectedIssuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`

        // The iOS app and this website intentionally use different Cognito
        // app clients in the same user pool. Trust the pool issuer here and
        // let /sign-cookies verify the token signature; requiring the web
        // client's aud rejects a valid native-app handoff and sends the user
        // back to /login every time Wind or WNI is opened.
        if (!decoded.aud || decoded.iss !== expectedIssuer) {
          throw new Error('The app token belongs to a different Cognito user pool')
        }

        if (!decoded.exp || decoded.exp * 1000 <= Date.now()) {
          throw new Error('The app token has expired')
        }

        // authUser persists the native handoff only after the server accepts
        // it. Do not manufacture an Amplify login under another client ID.
        // The backend validates the signed token. Email is not a required ID
        // token claim, so a valid native-app handoff must not depend on it.
        handoffIdToken = idToken
      } catch (error) {
        console.error('[App] Invalid ID token received from app:', error)
      } finally {
        const url = new URL(window.location.href)
        url.searchParams.delete(ID_TOKEN_PARAM)
        window.history.replaceState({}, document.title, url.toString())
      }
    }

    authUser(handoffIdToken)
  }, [authPartner, authUser, idToken, partnerToken, legacyPartnerToken])

  return (
    <>
      {isWindTutorial && <WindTutorial expiresAt={currentUser.tutorialExpiresAt} />}
      <div className={isWindTutorial ? 'wind-tutorial-content' : 'contents'}>
        {isLoading
          ? (
            <div className='relative w-full h-dvh flex items-center justify-center'>
              <Spinner show={isLoading} />
            </div>)
          : currentUser.appSessionIssue
            ? <AppSessionNotice
                issue={currentUser.appSessionIssue}
                onRetry={retryAppSession}
                onSignOut={appSessionToken || partnerSessionToken ? undefined : signOut}
              />
            : <Outlet />}
      </div>

      <Toaster
        richColors
        toastOptions={{
          classNames: {
            toast: '!w-fit max-w-[350px]'
          }
        }}
      />
    </>
  )
}
