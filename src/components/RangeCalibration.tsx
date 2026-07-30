/**
 * Measure the singer's comfortable range once, so every target afterwards sits
 * inside a voice that can actually produce it.
 *
 * This is the step that decides whether the app is encouraging or demoralising.
 * Generating targets from a fixed key means regularly asking for notes outside
 * someone's range and then scoring them as failures — which is not a pitch error
 * at all, it is an impossible request, and it is the fastest way to make someone
 * stop practising.
 *
 * "Comfortable" is doing real work in that sentence. We ask for the lowest and
 * highest notes that are *easy*, not the absolute extremes — pushed extremes are
 * where strain happens, and they are not where useful practice lives anyway.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PitchEngine } from '../hooks/usePitchEngine'
import { describeMidi } from '../audio/notes'
import { isPlausibleRange, type VocalRange } from '../practice/session'
import { logInfo } from '../debug/log'

const CAPTURE_SECONDS = 3
const MIN_SAMPLES = 25
/** Reject a capture that wandered more than this — it was a glide, not a held note. */
const MAX_SPREAD_SEMITONES = 2.5

type Step = 'intro' | 'low' | 'high' | 'confirm'

interface Props {
  engine: PitchEngine
  existing: VocalRange | null
  onSave: (range: VocalRange) => void
  onCancel: () => void
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function RangeCalibration({ engine, existing, onSave, onCancel }: Props) {
  const [step, setStep] = useState<Step>('intro')
  const [capturing, setCapturing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [lowMidi, setLowMidi] = useState<number | null>(null)
  const [highMidi, setHighMidi] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const samplesRef = useRef<number[]>([])
  const timerRef = useRef<number | null>(null)

  // Same trap as in PracticeView: `engine` is a new object every render, and the
  // live note readout re-renders this component ~15 times a second. An effect or
  // callback that depends on it would cancel the in-flight capture almost
  // immediately. Keep it in a ref.
  const engineRef = useRef(engine)
  engineRef.current = engine

  const stopCapture = useCallback(() => {
    engineRef.current.sampleSinkRef.current = null
    if (timerRef.current !== null) {
      cancelAnimationFrame(timerRef.current)
      timerRef.current = null
    }
    setCapturing(false)
    setProgress(0)
  }, [])

  // Unmount only — not on every render.
  useEffect(() => () => stopCapture(), [stopCapture])

  const capture = useCallback(
    (which: 'low' | 'high') => {
      if (engineRef.current.status !== 'running') return
      setProblem(null)
      samplesRef.current = []
      setCapturing(true)

      engineRef.current.sampleSinkRef.current = (frame) => {
        if (frame.midi !== null) samplesRef.current.push(frame.midi)
      }

      const startedAt = performance.now()
      const tick = () => {
        const elapsed = (performance.now() - startedAt) / 1000
        setProgress(Math.min(1, elapsed / CAPTURE_SECONDS))
        if (elapsed >= CAPTURE_SECONDS) {
          const samples = samplesRef.current.slice()
          stopCapture()

          if (samples.length < MIN_SAMPLES) {
            setProblem(
              'Not enough steady sound to measure. Hum a little louder, and hold it for the whole three seconds.',
            )
            return
          }
          const sorted = samples.slice().sort((a, b) => a - b)
          const spread = sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)]
          if (spread > MAX_SPREAD_SEMITONES) {
            setProblem(
              `That moved around by about ${spread.toFixed(1)} semitones. Pick one note and hold it steady rather than sliding.`,
            )
            return
          }

          const value = median(samples)
          logInfo(`Range capture (${which}): ${describeMidi(value).label} from ${samples.length} samples`)
          if (which === 'low') {
            setLowMidi(value)
            setStep('high')
          } else {
            setHighMidi(value)
            setStep('confirm')
          }
          return
        }
        timerRef.current = requestAnimationFrame(tick)
      }
      timerRef.current = requestAnimationFrame(tick)
    },
    [stopCapture],
  )

  const candidate: VocalRange | null =
    lowMidi !== null && highMidi !== null
      ? { lowMidi: Math.round(lowMidi), highMidi: Math.round(highMidi), measuredAt: Date.now() }
      : null
  const candidateValid = candidate !== null && isPlausibleRange(candidate)

  const live = engine.frame.readout

  if (engine.status !== 'running') {
    return (
      <div className="calibrate">
        <h2>Find your range</h2>
        <p className="muted">Start listening first — the button at the bottom.</p>
        <button className="secondary" onClick={onCancel}>
          Back
        </button>
      </div>
    )
  }

  return (
    <div className="calibrate">
      {step === 'intro' && (
        <>
          <h2>Find your range</h2>
          <p className="muted">
            Two short recordings. We need the lowest and highest notes that feel <strong>easy</strong> — not the
            extremes you can just about force out. Every practice target will be generated inside this, so
            honest answers here make everything afterwards fit your voice.
          </p>
          <p className="muted">
            Hum on <strong>m</strong> rather than singing a vowel. It is gentler and gives a cleaner reading.
          </p>
          {existing && (
            <p className="muted">
              Currently saved: <strong>{describeMidi(existing.lowMidi).label}</strong> to{' '}
              <strong>{describeMidi(existing.highMidi).label}</strong>.
            </p>
          )}
          <button className="primary" onClick={() => setStep('low')}>
            Start
          </button>
          <button className="secondary" onClick={onCancel}>
            Cancel
          </button>
        </>
      )}

      {(step === 'low' || step === 'high') && (
        <>
          <h2>{step === 'low' ? 'Your lowest easy note' : 'Your highest easy note'}</h2>
          <p className="muted">
            {step === 'low'
              ? 'Hum downwards until it stops feeling comfortable, then come back up one step and hold it. Tap record and hold that note for three seconds.'
              : 'Hum upwards until it starts to feel like effort, then come back down one step and hold it. Tap record and hold that note for three seconds.'}
          </p>
          {step === 'high' && (
            <p className="muted small">
              Stop before it feels strained or scratchy. A range that is slightly too small is much better than
              one built on notes that hurt.
            </p>
          )}

          <div className="capture">
            <div className="capture__note">{live ? live.label : '—'}</div>
            {capturing && (
              <div className="capture__bar">
                <div className="capture__fill" style={{ width: `${progress * 100}%` }} />
              </div>
            )}
          </div>

          {problem && <p className="warning">{problem}</p>}

          <button className="primary" disabled={capturing} onClick={() => capture(step === 'low' ? 'low' : 'high')}>
            {capturing ? 'Hold it…' : 'Record'}
          </button>
          <button className="secondary" onClick={onCancel}>
            Cancel
          </button>
        </>
      )}

      {step === 'confirm' && candidate && (
        <>
          <h2>Your range</h2>
          <p className="rangeResult">
            {describeMidi(candidate.lowMidi).label} – {describeMidi(candidate.highMidi).label}
          </p>
          <p className="muted">
            That is {candidate.highMidi - candidate.lowMidi} semitones. Practice targets will come from the
            middle of it, where control is easiest.
          </p>
          {!candidateValid && (
            <p className="warning">
              That does not look like a usable range ({candidate.highMidi - candidate.lowMidi} semitones). Worth
              measuring again — usually it means one of the two notes was not held steadily, or the level gate
              needs a nudge in Debug.
            </p>
          )}
          <button className="primary" disabled={!candidateValid} onClick={() => onSave(candidate)}>
            Save
          </button>
          <button
            className="secondary"
            onClick={() => {
              setLowMidi(null)
              setHighMidi(null)
              setStep('low')
            }}
          >
            Measure again
          </button>
        </>
      )}
    </div>
  )
}
