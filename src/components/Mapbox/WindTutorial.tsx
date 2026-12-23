import React, { type ReactElement } from 'react'
import { tutorialEvent } from 'lib/windTutorial'

// Start only after both the basemap and a real wind reading have rendered.
// Each instruction waits for acknowledgement; map controls remain interactive.
export default function WindTutorial({ expiresAt }: { expiresAt?: number }): ReactElement {
  const [ready, setReady] = React.useState(false)
  const [stage, setStage] = React.useState(5)
  const [slowLoad, setSlowLoad] = React.useState(false)
  const [expired, setExpired] = React.useState(false)
  const [visible, setVisible] = React.useState(!document.hidden)
  React.useEffect(() => {
    const onReady = () => setReady(true)
    const onVisibility = () => setVisible(!document.hidden)
    window.addEventListener('sailtimer-tutorial-map-ready', onReady)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('sailtimer-tutorial-map-ready', onReady)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  React.useEffect(() => {
    if (ready || !expiresAt) return
    const timer = setTimeout(() => setSlowLoad(true), 15000)
    return () => clearTimeout(timer)
  }, [ready, expiresAt])
  const recorded = React.useRef(false)
  React.useEffect(() => {
    if (!ready || !visible || recorded.current) return
    recorded.current = true
    tutorialEvent('ready')
  }, [ready, visible])
  React.useEffect(() => {
    if (!expiresAt) return
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiresAt * 1000 - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt])
  const nextButton = (step: number) => stage === step && <button className='wind-tutorial-ok' type='button' onClick={() => setStage(step + 1)}>OK</button>
  return <>
    <header className='wind-tutorial-header'>
      <button type='button' aria-label='Exit wind map tutorial' onClick={() => tutorialEvent('exit')}>
        ‹ {stage >= 8 ? '4) Exit' : 'Exit'}
      </button>
      <div aria-live='polite'>
        <strong>Quick Tutorial</strong>
        <small>Crowdsourced Wind Map</small>
      </div>
    </header>
    {ready && !expired && <div className='wind-tutorial-instructions' aria-live='polite'>
      {stage === 5 && <p className='wind-tutorial-location'>1) Tap here or on “Request location access” to go to your location (or pinch to zoom){nextButton(5)}</p>}
      {stage === 6 && <p className='wind-tutorial-layers'>2) Tap Layers<br />to turn off colored<br />wind zones{nextButton(6)}</p>}
      {stage >= 7 && <p className='wind-tutorial-target'>3) Tap a location to<br />move the green target{nextButton(7)}</p>}
      <p className='wind-tutorial-note'><em>This tutorial is only<br />shown twice.</em></p>
    </div>}
    {!ready && slowLoad && !expired && <div className='wind-tutorial-waiting' role='alert'>
      <p>The wind map is taking longer than expected. Check your connection and try again.</p>
      <button type='button' onClick={() => window.location.reload()}>Try again</button>
    </div>}
    {expired && <div className='wind-tutorial-expired' role='alert'>
      <p>Your tutorial preview has ended.</p>
      <button type='button' onClick={() => tutorialEvent('exit')}>Return to your map</button>
    </div>}
  </>
}
