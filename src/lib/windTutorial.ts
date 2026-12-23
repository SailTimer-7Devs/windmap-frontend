const params = new URLSearchParams(window.location.search)
export const tutorialSession = params.get('tutorial') === '1'
  ? params.get('tutorialSession') || '' : ''
export const tutorialPlatform = params.get('tutorialPlatform') || ''
export const isWindTutorial = !!tutorialSession
export function tutorialEvent(event: 'ready' | 'exit' | 'exhausted' | 'expired'): void {
  // Native WebViews intercept this scheme; no identity token crosses the bridge.
  window.location.href = `sailtimer-tutorial://${event}`
}
