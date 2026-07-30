import { useCallback, useEffect, useState } from 'react'
import { PitchTrace } from './components/PitchTrace'
import { TunerView, TunerHints } from './components/TunerView'
import { DebugPanel } from './components/DebugPanel'
import { PracticeView } from './components/PracticeView'
import { RangeCalibration } from './components/RangeCalibration'
import { EarTestView } from './components/EarTestView'
import { ProgressView } from './components/ProgressView'
import { usePitchEngine } from './hooks/usePitchEngine'
import { installGlobalHandlers, logInfo } from './debug/log'
import { describeInsecureContext, isSecureContextForMic } from './audio/mic'
import { summarise, type AttemptScore } from './practice/scoring'
import {
  appendSession,
  clearHistory,
  loadHistory,
  loadProfile,
  saveProfile,
  type Profile,
  type SessionRecord,
} from './storage/store'
import type { VocalRange } from './practice/session'

type Tab = 'practice' | 'ear' | 'tuner' | 'progress' | 'debug'

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'practice', label: 'Practice' },
  { id: 'ear', label: 'Ear' },
  { id: 'tuner', label: 'Tuner' },
  { id: 'progress', label: 'Progress' },
  { id: 'debug', label: 'Debug' },
]

export function App() {
  const engine = usePitchEngine()
  const [tab, setTab] = useState<Tab>('practice')
  const [profile, setProfile] = useState<Profile>(() => loadProfile())
  const [history, setHistory] = useState<SessionRecord[]>(() => loadHistory())
  const [calibratingRange, setCalibratingRange] = useState(false)
  const secure = isSecureContextForMic()

  useEffect(() => {
    installGlobalHandlers()
    logInfo('App loaded')
    if (!secure) logInfo('Insecure context — microphone will be refused')
  }, [secure])

  const updateProfile = useCallback((next: Profile) => {
    setProfile(next)
    saveProfile(next)
  }, [])

  const handleRangeSaved = useCallback(
    (range: VocalRange) => {
      updateProfile({ ...profile, range })
      setCalibratingRange(false)
      logInfo(`Range saved: ${range.lowMidi}-${range.highMidi}`)
    },
    [profile, updateProfile],
  )

  const handleSessionComplete = useCallback(
    (scores: AttemptScore[], toleranceCents: number) => {
      const summary = summarise(scores)
      if (summary.scored === 0) return
      setHistory(appendSession({ at: Date.now(), toleranceCents, summary }))
    },
    [],
  )

  const handleEarComplete = useCallback(
    (thresholdCents: number) => {
      updateProfile({
        ...profile,
        discriminationCents: thresholdCents,
        discriminationTakenAt: Date.now(),
      })
    },
    [profile, updateProfile],
  )

  const running = engine.status === 'running'

  const renderPractice = () => {
    if (calibratingRange || !profile.range) {
      return (
        <RangeCalibration
          engine={engine}
          existing={profile.range}
          onSave={handleRangeSaved}
          onCancel={() => setCalibratingRange(false)}
        />
      )
    }
    return (
      <PracticeView
        engine={engine}
        range={profile.range}
        toleranceCents={profile.toleranceCents}
        blindMode={engine.settings.blindMode}
        onSessionComplete={handleSessionComplete}
        onToleranceChange={(toleranceCents) => updateProfile({ ...profile, toleranceCents })}
        onRecalibrate={() => setCalibratingRange(true)}
      />
    )
  }

  // The footer mic control is only relevant where the mic is actually used. The
  // ear test is listening-only, and offering to start a microphone there would
  // just be confusing.
  const showMicControl = tab === 'practice' || tab === 'tuner' || tab === 'debug'

  return (
    <div className="app">
      <header className="header">
        <h1>Pitched</h1>
        <nav className="tabs">
          {TABS.map(({ id, label }) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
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
        {tab === 'practice' && renderPractice()}

        {tab === 'ear' && (
          <EarTestView
            previousCents={profile.discriminationCents}
            previousTakenAt={profile.discriminationTakenAt}
            onComplete={handleEarComplete}
          />
        )}

        {tab === 'tuner' && (
          <>
            <TunerView frame={engine.frame} running={running} />
            <PitchTrace frameRef={engine.frameRef} traceRef={engine.traceRef} running={running} />
            <TunerHints />
          </>
        )}

        {tab === 'progress' && (
          <ProgressView
            history={history}
            onClear={() => {
              clearHistory()
              setHistory([])
            }}
          />
        )}

        {tab === 'debug' && (
          <DebugPanel
            frame={engine.frame}
            diagnostics={engine.diagnostics}
            settings={engine.settings}
            onSettingsChange={engine.setSettings}
            onCalibrateNoiseFloor={engine.calibrateNoiseFloor}
            calibrating={engine.calibrating}
            running={running}
            profile={profile}
            onProfileChange={updateProfile}
          />
        )}
      </main>

      {showMicControl && (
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
      )}
    </div>
  )
}
