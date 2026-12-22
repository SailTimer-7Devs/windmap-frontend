import { isWindTutorial, tutorialSession, tutorialPlatform, tutorialEvent } from 'lib/windTutorial'
import type {
  CurrentUser,
  SignInPayload,
  ResetPasswordPayload,
  ConfirmResetPasswordPayload,
  SignUpPayload,
  ConfirmSignUpPayload
} from 'types/user'

import { create } from 'zustand'

import { Amplify } from 'aws-amplify'
import { fetchAuthSession } from 'aws-amplify/auth'

import {
  signIn as amplifySignIn,
  signOut as amplifySignOut,
  signUp as amplifySignUp,
  confirmSignUp as amplifyConfirmSignUp,
  resetPassword,
  confirmResetPassword
} from 'aws-amplify/auth'

import { CookieExchangeError, getCookies, getPartnerCookies, getTutorialCookies } from 'lib/cookies'
import { NATIVE_ID_TOKEN_KEY, usableNativeIdToken } from 'lib/nativeSession'
import { notifySuccess, notifyError } from 'lib/toast'

const userPoolId = import.meta.env.VITE_COGNITO_USER_POOL_ID
const userPoolClientId = import.meta.env.VITE_COGNITO_USER_POOL_CLIENT_ID

if (!userPoolId || !userPoolClientId) {
  throw new Error('Missing env variables: COGNITO_USER_POOL_*')
}

Amplify.configure({
  Auth: {
    Cognito: {
      userPoolId: import.meta.env.VITE_COGNITO_USER_POOL_ID,
      userPoolClientId: import.meta.env.VITE_COGNITO_USER_POOL_CLIENT_ID
    }
  }
})

/* Preserve username casing for accounts created before email normalization;
   Cognito pools may be configured with case-sensitive usernames. */
function normalizeEmail(email: string): string {
  return email.trim()
}

const messages = {
  signInSuccess: 'You have successfully signed in',
  signInNotConfirmed: 'Account is not confirmed',
  signInError: 'Invalid email or password',
  signOutSuccess: 'You have successfully signed out',
  resetPasswordSuccess: 'Verification code sent. Check your email.',
  resetPasswordError: 'Failed to send password reset email',
  confirmResetPasswordSuccess: 'Password updated. You can now sign in.',
  confirmResetPasswordError: 'Could not reset your password. Check the code and try again.',
  signUpSuccess: 'Email verification sent',
  signUpError: 'Unable to create the account. Please check your details and try again.',
  confirmSignUpSuccess: 'Account verified. You can now sign in.',
  confirmSignUpError: 'The verification code is invalid or has expired.'
}

interface AuthStore {
  currentUser: Partial<CurrentUser>
  isLoading: boolean

  authUser: (idToken?: string) => Promise<void>
  authPartner: (launchToken: string) => Promise<void>

  signIn: (payload: SignInPayload) => Promise<void>
  resetPassword: (payload: ResetPasswordPayload) => Promise<void>
  confirmResetPassword: (payload: ConfirmResetPasswordPayload) => Promise<void>
  signUp: (payload: SignUpPayload) => Promise<void>
  confirmSignUp: (payload: ConfirmSignUpPayload) => Promise<void>
  signOut: () => Promise<void>
}

const initialUser: Partial<CurrentUser> = {
  isAuthorized: false
}

// Only the most recent authUser call may change state. An older attempt that
// is still retrying must not overwrite the result of a newer one (for example
// a manual "Try again" that already succeeded).
let latestAuthAttempt = 0

export const useAuthStore = create<AuthStore>((set) => ({
  currentUser: initialUser,
  isLoading: true,

  authPartner: async (launchToken: string) => {
    const attempt = ++latestAuthAttempt
    try {
      await getPartnerCookies(launchToken)
      if (attempt === latestAuthAttempt) {
        set({ currentUser: { isAuthorized: true }, isLoading: false })
      }
    } catch (error) {
      if (attempt === latestAuthAttempt) {
        const status = error instanceof CookieExchangeError ? error.status : 0
        set({
          currentUser: {
            isAuthorized: false,
            appSessionIssue: status === 401 || status === 403 ? 'partner' : 'unavailable',
            partnerSessionToken: launchToken
          },
          isLoading: false
        })
      }
    }
  },

  authUser: async (handoffIdToken?: string) => {
    const attempt = ++latestAuthAttempt
    const setLatest = (state: Partial<AuthStore>) => {
      if (attempt === latestAuthAttempt) set(state)
    }
    try {
      let session = handoffIdToken
        ? { idToken: handoffIdToken, from: 'app handoff' }
        : await restoreAmplifySession()
      const fromNativeApp = !!handoffIdToken || session?.from === 'saved native handoff'
      if (isWindTutorial) {
        try {
          if (!session?.idToken) throw new CookieExchangeError(401)
          const tutorialExpiresAt = await getTutorialCookies(session.idToken, tutorialSession, tutorialPlatform)
          if (handoffIdToken) {
            try { localStorage.setItem(NATIVE_ID_TOKEN_KEY, handoffIdToken) } catch { /* Native app can supply it again. */ }
          }
          setLatest({ currentUser: { isAuthorized: true, tutorialExpiresAt }, isLoading: false })
        } catch (error) {
          const status = error instanceof CookieExchangeError ? error.status : 0
          setLatest({ currentUser: {
            isAuthorized: false,
            appSessionToken: session?.idToken,
            appSessionIssue: status === 409 || status === 410 || status === 401 ? 'tutorial' : 'unavailable'
          }, isLoading: false })
          if (attempt === latestAuthAttempt && status === 409) tutorialEvent('exhausted')
          if (attempt === latestAuthAttempt && status === 410) tutorialEvent('expired')
        }
        return
      }

      if (session?.idToken) {
        try {
          if (fromNativeApp) {
            await getCookiesAwaitingSubscription(session.idToken)
          } else {
            await getCookies(session.idToken)
          }
          if (handoffIdToken) {
            try { localStorage.setItem(NATIVE_ID_TOKEN_KEY, handoffIdToken) } catch { /* Native app can supply it again. */ }
          }
        } catch (handoffError) {
          // The app proved who the user is. A 403 means the subscription
          // record has not reached SailTimer's server yet; other failures are
          // server or network problems. The web login page cannot fix either,
          // so app users get a retryable message instead.
          if (fromNativeApp) {
            const activation = isSubscriptionNotRecorded(handoffError)
            console.warn(`[authUser] App session not established (${activation ? 'activation' : 'unavailable'})`)
            setLatest({
              currentUser: {
                isAuthorized: false,
                appSessionIssue: activation ? 'activation' : 'unavailable',
                appSessionToken: session.idToken
              },
              isLoading: false
            })
            return
          }
          if (!handoffIdToken) {
            const issue = isSubscriptionNotRecorded(handoffError) ? 'subscription' : 'unavailable'
            console.warn(`[authUser] Web session not established (${issue})`)
            setLatest({
              currentUser: { isAuthorized: false, appSessionIssue: issue },
              isLoading: false
            })
            return
          }

          console.warn('[authUser] App handoff failed; trying saved web session')
          const savedSession = await restoreAmplifySession()
          if (!savedSession?.idToken || savedSession.idToken === handoffIdToken) {
            throw handoffError
          }

          await getCookies(savedSession.idToken)
          session = savedSession
        }
      }

      const { idToken, from } = session || {}

      if (idToken) {
        setLatest({
          currentUser: {
            isAuthorized: true
          },
          isLoading: false
        })

        console.info(`[authUser] Authorized via ${from}`)
      } else {
        setLatest({
          currentUser: {
            isAuthorized: false
          },
          isLoading: false
        })

        console.info('[authUser] No active session')
      }
    } catch (error) {
      console.error('[authUser] unexpected error:', error)

      setLatest({
        currentUser: initialUser,
        isLoading: false
      })
    }
  },

  signIn: async (payload: SignInPayload) => {
    latestAuthAttempt++
    let result: Awaited<ReturnType<typeof amplifySignIn>>
    try {
      result = await amplifySignIn({
        username: normalizeEmail(payload.email),
        password: payload.password,
        options: {
          authFlowType: 'USER_PASSWORD_AUTH'
        }
      })
    } catch (err) {
      // A previous attempt may have authenticated with Cognito but failed to
      // obtain subscription cookies. Reuse that session instead of calling
      // signIn again and misreporting "already signed in" as a bad password.
      if ((err as { name?: string }).name === 'UserAlreadyAuthenticatedException') {
        await useAuthStore.getState().authUser()
        return
      }
      notifyError(messages.signInError)
      console.error('signIn:', err)
      return
    }

    const { isSignedIn, nextStep } = result
    const isNotConfirmed = nextStep.signInStep === 'CONFIRM_SIGN_UP'
    if (isSignedIn) {
      try {
        // It's necessary to use idToken for API Gateway authorizer
        const session = await fetchAuthSession()
        const idToken = session.tokens?.idToken?.toString()
        if (!idToken) throw new Error('Missing ID token')
        await getCookies(idToken)
        localStorage.removeItem(NATIVE_ID_TOKEN_KEY)

        set({
          currentUser: {
            isAuthorized: true
          },
          isLoading: false
        })
        notifySuccess(messages.signInSuccess)
      } catch (err) {
        const issue = isSubscriptionNotRecorded(err) ? 'subscription' : 'unavailable'
        console.warn(`[signIn] Authenticated, but weather session is ${issue}`)
        set({
          currentUser: { isAuthorized: false, appSessionIssue: issue },
          isLoading: false
        })
      }
    } else if (isNotConfirmed) {
      notifySuccess(messages.signInNotConfirmed)
    } else {
      console.error('signIn:', nextStep)
    }
  },

  resetPassword: async (payload: ResetPasswordPayload) => {
    try {
      await resetPassword({ username: normalizeEmail(payload.email) })
      notifySuccess(messages.resetPasswordSuccess)
    } catch (err) {
      notifyError(messages.resetPasswordError)
      console.error('resetPassword:', err)
      throw err
    }
  },

  confirmResetPassword: async (payload: ConfirmResetPasswordPayload) => {
    try {
      await confirmResetPassword({
        username: normalizeEmail(payload.email),
        confirmationCode: payload.confirmationCode.trim(),
        newPassword: payload.password
      })
      notifySuccess(messages.confirmResetPasswordSuccess)
    } catch (err) {
      notifyError(messages.confirmResetPasswordError)
      console.error('confirmResetPassword:', err)
      throw err
    }
  },

  signUp: async (payload: SignUpPayload) => {
    try {
      await amplifySignUp({
        username: normalizeEmail(payload.email),
        password: payload.password,
        options: {
          userAttributes: {
            email: normalizeEmail(payload.email)
          }
        }
      })
      notifySuccess(messages.signUpSuccess)
    } catch (err) {
      notifyError(messages.signUpError)
      console.error('signUp:', err)
      throw err
    }
  },

  confirmSignUp: async (payload: ConfirmSignUpPayload) => {
    try {
      await amplifyConfirmSignUp({
        username: normalizeEmail(payload.email),
        confirmationCode: payload.confirmationCode.trim()
      })
      notifySuccess(messages.confirmSignUpSuccess)
    } catch (err) {
      notifyError(messages.confirmSignUpError)
      console.error('confirmSignUp:', err)
      throw err
    }
  },

  signOut: async () => {
    latestAuthAttempt++
    localStorage.removeItem(NATIVE_ID_TOKEN_KEY)
    try {
      await amplifySignOut()

      set({
        currentUser: initialUser,
        isLoading: false
      })

      notifySuccess(messages.signOutSuccess)
    } catch (err) {
      set({
        currentUser: initialUser,
        isLoading: false
      })

      console.error('signOut', err)
    }
  }
}))

const SUBSCRIPTION_RETRY_DELAYS_MS = [1500, 2500, 4000, 6000, 8000]

function isSubscriptionNotRecorded(error: unknown): boolean {
  return error instanceof CookieExchangeError && error.status === 403
}

// 403 (record not written yet), 5xx and network failures/timeouts can clear up
// on their own; 401 means the token itself was rejected and will not.
function isRetryable(error: unknown): boolean {
  return error instanceof CookieExchangeError &&
    (error.status === 403 || error.status === 0 || error.status >= 500)
}

// Upper bound on the spinner, including slow or timed-out requests.
const APP_SESSION_DEADLINE_MS = 30000

// Right after a purchase, or when an App Store renewal is being recorded, the
// app opens the map while SailTimer's server is still writing the subscription.
// Wait for it instead of failing the first /sign-cookies attempt.
async function getCookiesAwaitingSubscription(
  idToken: string,
  delays: number[] = SUBSCRIPTION_RETRY_DELAYS_MS,
  deadlineMs: number = APP_SESSION_DEADLINE_MS
): Promise<void> {
  const deadline = Date.now() + deadlineMs
  for (let attempt = 0; ; attempt++) {
    try {
      // Each request may only use the time left before the deadline.
      await getCookies(idToken, Math.max(1, deadline - Date.now()))
      return
    } catch (error) {
      if (!isRetryable(error) || attempt >= delays.length ||
          Date.now() + delays[attempt] >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, delays[attempt]))
    }
  }
}

function getConfiguredIdTokenFromLocalStorage() {
  const storagePrefix = `CognitoIdentityServiceProvider.${userPoolClientId}`
  const lastAuthUser = localStorage.getItem(`${storagePrefix}.LastAuthUser`)
  if (!lastAuthUser) return null

  const tokenKey = `${storagePrefix}.${lastAuthUser}.idToken`
  const idToken = localStorage.getItem(tokenKey)

  return idToken ? { key: tokenKey, value: idToken } : null
}

async function restoreAmplifySession() {
  try {
    const session = await fetchAuthSession()
    const idToken = session.tokens?.idToken?.toString()
    if (idToken) {
      console.info('[restoreAmplifySession] Active session restored from Amplify')
      return { idToken, from: 'amplify' }
    }
  } catch (error) {
    const err = error as { name?: string }
    if (err.name === 'UserUnAuthenticatedException') {
      console.warn('[restoreAmplifySession] No active session in Amplify')
    } else {
      console.error('[restoreAmplifySession] Unexpected error:', error)
    }
  }

  try {
    const tokenData = getConfiguredIdTokenFromLocalStorage()
    if (tokenData && usableNativeIdToken(tokenData.value, userPoolId)) {
      const { key: tokenKey, value: idToken } = tokenData
      console.info(`[restoreAmplifySession] idToken restored from localStorage key: ${tokenKey}`)
      return { idToken, from: 'localStorage' }
    }
  } catch (error) {
    console.error('[restoreAmplifySession] Failed to read idToken from localStorage:', error)
  }

  // Native tokens use another app-client ID and are not an Amplify login.
  // Preserve a server-accepted handoff across web reloads without inventing
  // an Amplify refresh session or reading tokens from arbitrary client keys.
  try {
    const idToken = usableNativeIdToken(localStorage.getItem(NATIVE_ID_TOKEN_KEY), userPoolId)
    if (idToken) return { idToken, from: 'saved native handoff' }
    localStorage.removeItem(NATIVE_ID_TOKEN_KEY)
  } catch {
    // Storage can be unavailable; the next native navigation supplies a token.
  }
}
