import { useEffect, useState } from 'react'
import { PitchTrace } from './components/PitchTrace'
import { TunerView, TunerHints } from './components/TunerView'
import { DebugPanel } from './components/DebugPanel'
import { SelfTestView } from './components/SelfTestView'
import { usePitchEngine } from './hooks/usePitchEngine'
import { installGlobalHandlers, logInfo } from './debug/log'
import { describeInsecureContext, isSecureContextForMic } from './audio/mic'

type Tab = 'tuner' | 'selftest' | 'debug'

export function App() {
  const engine = usePitchEngine()
  const [tab, setTab] = useState<Tab>('tuner')
  const secure = isSecureContextForMic()

  useEffect(() => {
    installGlobalHandlers()
    logInfo('App loaded')
    if (!secure) logInfo('Insecure context — microphone will be refused')
  }, [secure])

  const running = engine.status === 'running'

  return (
    <div className="app">
      <header className="header">
        <h1>Pitched</h1>
        <nav className="tabs">
          <button className={tab === 'tuner' ? 'active' : ''} onClick={() => setTab('tuner')}>
            Tuner
          </button>
          <button className={tab === 'selftest' ? 'active' : ''} onClick={() => setTab('selftest')}>
            Self-test
          </button>
          <button className={tab === 'debug' ? 'active' : ''} onClick={() => setTab('debug')}>
            Debug
          </button>
        </nav>
      </header>

      {!secure && (
        <p className="warning">
          <strong>Microphone unavailable.</strong> {describeInsecureContext()}
        </p>
      )}

      {engine.error && (
        <p className="warning">
          <strong>{engine.error.message}.</strong> {engine.error.hint}
        </p>
      )}

      <main className="main">
        {tab === 'tuner' && (
          <>
            <TunerView frame={engine.frame} running={running} />
            <PitchTrace frameRef={engine.frameRef} traceRef={engine.traceRef} running={running} />
            <TunerHints />
          </>
        )}
        {tab === 'selftest' && <SelfTestView sampleRate={engine.diagnostics?.sampleRate ?? null} />}
        {tab === 'debug' && (
          <DebugPanel
            frame={engine.frame}
            diagnostics={engine.diagnostics}
            settings={engine.settings}
            onSettingsChange={engine.setSettings}
          />
        )}
      </main>

      <footer className="footer">
        {/* Capture must begin inside a real user gesture — iOS will not resume an
            AudioContext created any other way. So: a button, always. */}
        <button
          className={`primary ${running ? 'primary--stop' : ''}`}
          disabled={engine.status === 'starting' || !secure}
          onClick={() => void (running ? engine.stop() : engine.start())}
        >
          {engine.status === 'starting' ? 'Starting…' : running ? 'Stop listening' : 'Start listening'}
        </button>
      </footer>
    </div>
  )
}
