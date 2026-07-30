/**
 * The perception diagnostic.
 *
 * Worth being blunt about why this screen exists: "tone deaf" is a label people
 * are handed as teenagers and then carry for decades without anyone ever
 * measuring anything. Genuine congenital amusia is a small single-digit
 * percentage of people. Far more commonly the ear is fine and the voice simply
 * has not learned the mapping — a different problem, with a different plan, and a
 * much shorter timeline.
 *
 * Ten to fifteen listening judgements settles it. No microphone involved.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { ensureAudioContext } from '../audio/context'
import { createTonePlayer, type TonePlayer } from '../audio/tone'
import {
  interpretThreshold,
  Staircase,
  type Direction,
  type Trial,
} from '../practice/discrimination'
import { logInfo } from '../debug/log'

const TONE_SECONDS = 0.7
const GAP_SECONDS = 0.25
/** Centre of the tested region: comfortable, unambiguous listening range. */
const CENTRE_MIDI = 60

type Phase = 'intro' | 'playing' | 'answer' | 'done'

interface Props {
  previousCents: number | null
  previousTakenAt: number | null
  onComplete: (thresholdCents: number) => void
}

export function EarTestView({ previousCents, previousTakenAt, onComplete }: Props) {
  const [phase, setPhase] = useState<Phase>('intro')
  const [trial, setTrial] = useState<Trial | null>(null)
  const [progress, setProgress] = useState({ trials: 0, reversals: 0 })
  const [threshold, setThreshold] = useState<number | null>(null)
  const [lastCorrect, setLastCorrect] = useState<boolean | null>(null)

  const staircaseRef = useRef<Staircase | null>(null)
  const playerRef = useRef<TonePlayer | null>(null)
  const savedRef = useRef(false)

  useEffect(() => {
    return () => {
      playerRef.current?.stop()
    }
  }, [])

  const playPair = useCallback(async (next: Trial) => {
    const player = playerRef.current
    if (!player) return
    setPhase('playing')
    await player.play(next.referenceMidi, TONE_SECONDS)
    await new Promise((resolve) => setTimeout(resolve, GAP_SECONDS * 1000))
    await player.play(next.comparisonMidi, TONE_SECONDS)
    setPhase('answer')
  }, [])

  const begin = useCallback(async () => {
    // Must happen inside the tap handler: iOS will not start audio otherwise.
    const context = await ensureAudioContext()
    if (!playerRef.current) playerRef.current = createTonePlayer(context, 0.3)

    const staircase = new Staircase(CENTRE_MIDI)
    staircaseRef.current = staircase
    savedRef.current = false
    setThreshold(null)
    setLastCorrect(null)
    setProgress({ trials: 0, reversals: 0 })

    const first = staircase.next()
    if (!first) return
    setTrial(first)
    void playPair(first)
  }, [playPair])

  const answer = useCallback(
    (choice: Direction) => {
      const staircase = staircaseRef.current
      if (!staircase || !trial) return
      const wasCorrect = staircase.record(trial, choice)
      setLastCorrect(wasCorrect)
      const state = staircase.state
      setProgress({ trials: state.trialsRun, reversals: state.reversals })

      if (state.finished) {
        const value = state.thresholdCents ?? 0
        setThreshold(value)
        setPhase('done')
        if (!savedRef.current) {
          savedRef.current = true
          logInfo(`Ear test finished: threshold ${value.toFixed(1)} cents over ${state.trialsRun} trials`)
          onComplete(value)
        }
        return
      }

      const next = staircase.next()
      if (!next) return
      setTrial(next)
      void playPair(next)
    },
    [trial, onComplete, playPair],
  )

  const replay = useCallback(() => {
    if (trial) void playPair(trial)
  }, [trial, playPair])

  if (phase === 'intro') {
    return (
      <div className="ear">
        <h2>Can you hear it?</h2>
        <p className="muted">
          You will hear two notes. Say whether the <strong>second</strong> was higher or lower than the first.
          The gap between them shrinks as you get them right, so it finds the smallest difference you can
          reliably detect.
        </p>
        <p className="muted">
          Guess if you are unsure — that is expected and the test accounts for it. Around 15–25 pairs, no
          microphone needed.
        </p>
        <p className="muted">
          <strong>Use headphones if you have them</strong>, somewhere quiet. Phone speakers reproduce low notes
          poorly, which makes your ear look worse than it is.
        </p>

        {previousCents !== null && (
          <p className="muted small">
            Last result: {Math.round(previousCents)} cents
            {previousTakenAt !== null && ` on ${new Date(previousTakenAt).toLocaleDateString()}`}.
          </p>
        )}

        <p className="muted small">
          Why this matters: if you can hear small differences, your ear is fine and the work is all in your
          voice — which is the faster problem to fix. Worth knowing before spending months on the wrong one.
        </p>

        <button className="primary" onClick={() => void begin()}>
          Start test
        </button>
      </div>
    )
  }

  if (phase === 'done' && threshold !== null) {
    const verdict = interpretThreshold(threshold)
    return (
      <div className="ear">
        <h2>Result</h2>
        <div className={`summary summary--${verdict.interpretation === 'train-perception' ? 'bad' : 'good'}`}>
          <strong>{Math.round(threshold)} cents</strong>
          <span>{verdict.headline}</span>
        </div>
        <p className="muted">{verdict.detail}</p>
        <p className="muted small">
          For scale: 100 cents is one semitone, the gap between two adjacent piano keys. Trained musicians
          typically manage 10–25 cents.
        </p>
        <button className="primary" onClick={() => void begin()}>
          Test again
        </button>
      </div>
    )
  }

  return (
    <div className="ear">
      <div className="trialHead">
        <span>Pair {progress.trials + 1}</span>
        <span>{progress.reversals}/8 settled</span>
      </div>

      <div className="earPrompt">
        {phase === 'playing' ? (
          <span className="cue">Listen…</span>
        ) : (
          <span className="cue cue--go">Was the second note higher or lower?</span>
        )}
      </div>

      {lastCorrect !== null && phase === 'answer' && (
        <p className={`feedback ${lastCorrect ? 'feedback--good' : 'feedback--bad'}`}>
          last one: {lastCorrect ? 'correct' : 'not right'}
        </p>
      )}

      <div className="choices">
        <button className="choice" disabled={phase !== 'answer'} onClick={() => answer('down')}>
          ↓ Lower
        </button>
        <button className="choice" disabled={phase !== 'answer'} onClick={() => answer('up')}>
          ↑ Higher
        </button>
      </div>

      <button className="secondary" disabled={phase === 'playing'} onClick={replay}>
        Play again
      </button>
    </div>
  )
}
