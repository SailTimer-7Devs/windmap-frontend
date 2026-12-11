import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

const result = await build({
  entryPoints: ['src/lib/legacyPartnerSession.ts'],
  bundle: true, platform: 'node', format: 'esm', write: false
})
const { readLegacyPartnerToken, clearLegacyPartnerToken } = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
)
const urlResult = await build({
  entryPoints: ['src/lib/url.ts'], nodePaths: ['src'],
  bundle: true, platform: 'node', format: 'esm', write: false
})
const { getUrlParams } = await import(
  `data:text/javascript;base64,${Buffer.from(urlResult.outputFiles[0].text).toString('base64')}`
)

test('consumes only the legacy SDK marker and keeps other Cognito sessions', () => {
  const values = new Map()
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
  const prefix = 'CognitoIdentityServiceProvider.sailtimer-legacy-map-v1'
  values.set('CognitoIdentityServiceProvider.web-client.LastAuthUser', 'web-user')
  values.set(`${prefix}.LastAuthUser`, 'linked-account')
  values.set(`${prefix}.linked-account.idToken`, 'subscriber-proof')
  values.set(`${prefix}.linked-account.accessToken`, 'unused')
  values.set(`${prefix}.linked-account.refreshToken`, 'unused')

  assert.equal(readLegacyPartnerToken(), 'subscriber-proof')
  clearLegacyPartnerToken()
  assert.equal(readLegacyPartnerToken(), undefined)
  assert.equal(values.get('CognitoIdentityServiceProvider.web-client.LastAuthUser'), 'web-user')

  values.set(`${prefix}.LastAuthUser`, 'other-account')
  values.set(`${prefix}.linked-account.idToken`, 'untrusted-proof')
  assert.equal(readLegacyPartnerToken(), undefined)
})

test('WNI launch URL selects the WNI map instead of the default Wind map', () => {
  globalThis.window = { location: { href: 'https://map.sailtimer.info/map?layer=weather_wni' } }
  assert.equal(getUrlParams(), 'weather_wni')
})
