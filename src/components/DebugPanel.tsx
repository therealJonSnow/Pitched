/**
 * The panel that makes phone-only development possible.
 *
 * There is no reachable JS console in iOS Safari without a Mac, so everything
 * needed to diagnose "it isn't hearing me" has to be on screen: what the browser
 * actually granted, live level and clarity, the raw vs smoothed estimate, and any
 * exception that got thrown.
 *
 * The gates are adjustable here rather than hard-coded because their right values
 * depend on the room and the phone, and discovering that with a slider takes
 * seconds where a rebuild-and-redeploy cycle takes minutes.
 */

import { useEffect, useState } from 'react'
import type { MicDiagnostics } from '../audio/mic'
import type { EngineFrame, EngineSettings } from '../hooks/usePitchEngine'
import { clearEntries, subscribe, type LogEntry } from '../debug/log'
import { describeMidi } from '../audio/notes'

interface Props {
  frame: EngineFrame
  diagnostics: MicDiagnostics | null
  settings: EngineSettings
  onSettingsChange: (settings: EngineSettings) => void
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="kv">
      <span className="kv__key">{label}</span>
      <span className="kv__value">{value}</span>
    </div>
  )
}

/** Flag the constraints that actually matter, since Safari may ignore the request. */
function ConstraintCheck({ applied }: { applied: Record<string, unknown> }) {
  const critical = ['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const
  return (
    <>
      {critical.map((key) => {
        const value = applied[key]
        const reported = value === undefined ? 'not reported' : String(value)
        const bad = value === true
        return (
          <Row
            key={key}
            label={key}
            value={<span className={bad ? 'bad' : value === false ? 'good' : ''}>{reported}</span>}
          />
        )
      })}
    </>
  )
}

export function DebugPanel({ frame, diagnostics, settings, onSettingsChange }: Props) {
  const [entries, setEntries] = useState<LogEntry[]>([])
  useEffect(() => subscribe(setEntries), [])

  const anyDspOn =
    diagnostics !== null &&
    (['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const).some(
      (key) => diagnostics.appliedConstraints[key] === true,
    )

  return (
    <div className="debug">
      {anyDspOn && (
        <p className="warning">
          The browser kept at least one of its voice-processing filters on despite being asked not to. Expect
          worse pitch accuracy and unreliable level readings. Nothing to fix in this app — it is a platform
          limitation.
        </p>
      )}

      <section>
        <h2>Live</h2>
        <Row label="level" value={`${frame.rmsDb === -Infinity ? '-inf' : frame.rmsDb.toFixed(1)} dBFS`} />
        <Row label="rms" value={frame.rms.toFixed(5)} />
        <Row label="clarity" value={frame.clarity.toFixed(3)} />
        <Row label="threshold met" value={frame.thresholdMet ? 'yes' : 'no'} />
        <Row
          label="raw"
          value={frame.rawMidi == null ? '—' : `${frame.rawMidi.toFixed(3)} (${describeMidi(frame.rawMidi).label})`}
        />
        <Row
          label="smoothed"
          value={frame.midi == null ? '—' : `${frame.midi.toFixed(3)} (${describeMidi(frame.midi).label})`}
        />
        <Row label="octave corrected" value={frame.octaveCorrected ? 'yes (this frame)' : 'no'} />
        <Row label="fps" value={frame.fps.toFixed(1)} />
      </section>

      <section>
        <h2>Gates</h2>
        <label className="slider">
          <span>
            level gate <code>{settings.rmsGate.toFixed(4)}</code>
          </span>
          <input
            type="range"
            min={0.0005}
            max={0.02}
            step={0.0005}
            value={settings.rmsGate}
            onChange={(e) => onSettingsChange({ ...settings, rmsGate: Number(e.target.value) })}
          />
          <small>Raise it if room noise registers as a note. Lower it if quiet humming is ignored.</small>
        </label>

        <label className="slider">
          <span>
            clarity gate <code>{settings.clarityGate.toFixed(2)}</code>
          </span>
          <input
            type="range"
            min={0.2}
            max={0.95}
            step={0.01}
            value={settings.clarityGate}
            onChange={(e) => onSettingsChange({ ...settings, clarityGate: Number(e.target.value) })}
          />
          <small>Raise it to reject breath and consonants. Lower it if sustained notes keep dropping out.</small>
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={settings.octaveCorrection}
            onChange={(e) => onSettingsChange({ ...settings, octaveCorrection: e.target.checked })}
          />
          <span>octave continuity correction</span>
        </label>

        <label className="toggle">
          <input
            type="checkbox"
            checked={settings.smoothing}
            onChange={(e) => onSettingsChange({ ...settings, smoothing: e.target.checked })}
          />
          <span>display smoothing</span>
        </label>
      </section>

      <section>
        <h2>Audio chain</h2>
        {diagnostics ? (
          <>
            <Row label="native rate" value={`${diagnostics.sampleRate} Hz`} />
            <Row
              label="analysis rate"
              value={`${diagnostics.analysisRate.toFixed(0)} Hz (÷${diagnostics.decimationFactor})`}
            />
            <Row
              label="window"
              value={`${diagnostics.bufferSize} samples / ${(diagnostics.windowSeconds * 1000).toFixed(0)} ms`}
            />
            <Row
              label="search range"
              value={`${diagnostics.minF0.toFixed(1)} – ${diagnostics.maxF0.toFixed(0)} Hz`}
            />
            <Row label="audio session" value={diagnostics.audioSessionType ?? 'unsupported'} />
            <Row label="input" value={diagnostics.trackLabel} />
            <ConstraintCheck applied={diagnostics.appliedConstraints} />
          </>
        ) : (
          <p className="muted">Not started.</p>
        )}
      </section>

      <section>
        <h2>Environment</h2>
        <Row label="secure context" value={<span className={window.isSecureContext ? 'good' : 'bad'}>{String(window.isSecureContext)}</span>} />
        <Row label="origin" value={location.origin} />
        <Row label="wake lock" value={'wakeLock' in navigator ? 'supported' : 'unsupported'} />
        <Row
          label="standalone"
          value={window.matchMedia('(display-mode: standalone)').matches ? 'yes (home screen)' : 'no (browser tab)'}
        />
        <Row label="devicePixelRatio" value={String(window.devicePixelRatio)} />
      </section>

      <section>
        <div className="section-head">
          <h2>Log</h2>
          <button className="link" onClick={clearEntries}>
            clear
          </button>
        </div>
        {entries.length === 0 ? (
          <p className="muted">Nothing logged.</p>
        ) : (
          <ol className="log">
            {entries
              .slice()
              .reverse()
              .map((entry) => (
                <li key={entry.id} className={`log__entry log__entry--${entry.level}`}>
                  <time>{new Date(entry.at).toLocaleTimeString()}</time>
                  <span>{entry.message}</span>
                </li>
              ))}
          </ol>
        )}
      </section>

      <p className="muted small">
        User agent: <code>{navigator.userAgent}</code>
      </p>
    </div>
  )
}
