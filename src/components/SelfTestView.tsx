/**
 * Runs the same known-answer suite CI runs, on the phone, against the phone's
 * real sample rate.
 *
 * This is the screen that answers "is the detector broken, or is the microphone
 * broken?" — a question that is otherwise very hard to answer from a phone, and
 * one you end up asking within the first ten minutes.
 */

import { useMemo, useState } from 'react'
import { runSelfTest, type SelfTestResult } from '../audio/selfTest'
import { DEFAULT_STORED_SETTINGS } from '../storage/store'
import { logInfo } from '../debug/log'

const GROUP_LABELS: Record<SelfTestResult['testCase']['group'], string> = {
  range: 'Vocal range coverage',
  timbre: 'Voice-like timbres',
  robustness: 'Noise, vibrato, low level',
  rejection: 'Correctly reporting nothing',
}

interface Props {
  /** The device's real audio rate when known, so the test matches reality. */
  sampleRate: number | null
}

export function SelfTestView({ sampleRate }: Props) {
  const rate = sampleRate ?? 48000
  const [expanded, setExpanded] = useState<string | null>(null)

  const results = useMemo(() => {
    const output = runSelfTest({
      sampleRate: rate,
      rmsGate: DEFAULT_STORED_SETTINGS.rmsGate,
      clarityGate: DEFAULT_STORED_SETTINGS.clarityGate,
    })
    const failed = output.filter((r) => !r.pass).length
    logInfo(`Self-test at ${rate} Hz: ${output.length - failed}/${output.length} passed`)
    return output
  }, [rate])

  const passed = results.filter((r) => r.pass).length
  const allPassed = passed === results.length

  const groups = Object.keys(GROUP_LABELS) as Array<SelfTestResult['testCase']['group']>

  return (
    <div className="selftest">
      <div className={`summary ${allPassed ? 'summary--good' : 'summary--bad'}`}>
        <strong>
          {passed} / {results.length} passed
        </strong>
        <span>
          synthetic signals at {rate} Hz{sampleRate === null ? ' (assumed — start the mic for the real rate)' : ''}
        </span>
      </div>

      <p className="muted">
        These are generated in-app with known frequencies — no microphone involved. If they pass and live
        detection does not, the problem is capture or permissions, not the algorithm.
      </p>

      {groups.map((group) => {
        const groupResults = results.filter((r) => r.testCase.group === group)
        if (groupResults.length === 0) return null
        return (
          <section key={group}>
            <h2>{GROUP_LABELS[group]}</h2>
            <ul className="cases">
              {groupResults.map((result) => {
                const name = result.testCase.name
                const open = expanded === name
                return (
                  <li key={name} className={result.pass ? 'case case--pass' : 'case case--fail'}>
                    <button className="case__head" onClick={() => setExpanded(open ? null : name)}>
                      <span className="case__mark">{result.pass ? '✓' : '✗'}</span>
                      <span className="case__name">{name}</span>
                      <span className="case__detail">{result.detail}</span>
                    </button>
                    {open && (
                      <div className="case__why">
                        <p>{result.testCase.why}</p>
                        <p className="muted small">
                          clarity {result.clarity.toFixed(3)} · level{' '}
                          {result.rmsDb === -Infinity ? '-inf' : result.rmsDb.toFixed(1)} dBFS
                        </p>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
