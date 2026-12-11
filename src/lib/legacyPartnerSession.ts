// SDK 1.0.0 opens the map website after injecting these values into WebView
// localStorage. The idToken field carries a short-lived partner launch proof,
// not a Cognito token. The backend verifies it before issuing data cookies.
const clientId = 'sailtimer-legacy-map-v1'
const username = 'linked-account'
const prefix = `CognitoIdentityServiceProvider.${clientId}`
const tokenKey = `${prefix}.${username}.idToken`

export function readLegacyPartnerToken(): string | undefined {
  try {
    return localStorage.getItem(`${prefix}.LastAuthUser`) === username
      ? localStorage.getItem(tokenKey) || undefined
      : undefined
  } catch {
    return undefined
  }
}

export function clearLegacyPartnerToken(): void {
  try {
    for (const suffix of [
      'LastAuthUser',
      `${username}.idToken`,
      `${username}.accessToken`,
      `${username}.refreshToken`,
      `${username}.clockDrift`
    ]) {
      localStorage.removeItem(`${prefix}.${suffix}`)
    }
  } catch {
    // A blocked storage API leaves verification to the server.
  }
}
