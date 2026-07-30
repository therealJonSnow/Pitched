/**
 * Match-a-note practice.
 *
 * Structure of one trial: the target tone plays, it stops, you sing, *then* the
 * score appears.
 *
 * Two deliberate design decisions worth defending:
 *
 * 1. **The tone stops before you sing.** Partly pedagogy — hearing the target,
 *    holding it in your head, and producing it from memory is the skill that
 *    transfers away from the screen, whereas sliding around underneath a
 *    sounding drone is not. Partly physics: browser echo cancellation is off (it
 *    has to be, or pitch detection breaks), so anything from the speaker goes
 *    straight back into the mic. A drone playing during the attempt would be
 *    detected as if it were the singer, and the app would report a flawless
 *    match from someone sitting in silence.
 *
 * 2. **Blind by default.** A live cents readout during the attempt trains you to
 *    chase a needle. That works, right up until the needle is not there. Sing
 *    first, then look. It can be turned off in Debug for the occasional session
 *    where seeing the live trace is genuinely what you want.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PitchEngine } from '../hooks/usePitchEngine'
import { describeMidi } from '../audio/notes'
import { AttemptScorer, describeDirection, summarise, type AttemptScore } from '../practice/scoring'
import {
  buildSession,
  nextTolerance,
  shouldTightenTolerance,
  type SessionPlan,
  type VocalRange,
} from '../practice/session'

const LISTEN_SECONDS = 1.8
const SING_SECONDS = 4
const TRIALS_PER_SESSION = 8

type Phase = 'idle' | 'listen' | 'sing' | 'reveal' | 'done'

interface Props {
  engine: PitchEngine
  range: VocalRange
  toleranceCents: number
  blindMode: boolean
  onSessionComplete: (scores: AttemptScore[], toleranceCents: number) => void
  onToleranceChange: (toleranceCents: number) => void
  onRecalibrate: () => void
}

export function PracticeView({
  engine,
  range,
  toleranceCents,
  blindMode,
  onSessionComplete,
  onToleranceChange,
  onRecalibrate,
}: Props) {
  const [plan, setPlan] = useState<SessionPlan | null>(null)
  const [trialIndex, setTrialIndex] = useState(0)
  const [phase, setPhase] = useState<Phase>('idle')
  const [scores, setScores] = useState<AttemptScore[]>([])
  const [lastScore, setLastScore] = useState<AttemptScore | null>(null)
  const [singProgress, setSingProgress] = useState(0)
  const [liveLocked, setLiveLocked] = useState(false)
  const [liveVoiced, setLiveVoiced] = useState(false)

  const scorerRef = useRef<AttemptScorer | null>(null)
  const rafRef = useRef<number | null>(null)
  const cancelledRef = useRef(false)

  // usePitchEngine returns a fresh object on every render, and the ~15 Hz text
  // updates re-render this component constantly. Listing `engine` as an effect
  // dependency therefore tears the effect down and restarts it many times a
  // second — which silently killed the trial state machine, because the
  // `await play()` below would always resolve into a cancelled closure. Hold it
  // in a ref and keep effect dependencies to values that actually change.
  const engineRef = useRef(engine)
  engineRef.current = engine

  const trial = plan && trialIndex < plan.trials.length ? plan.trials[trialIndex] : null

  const cleanup = useCallback(() => {
    engineRef.current.sampleSinkRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    engineRef.current.tonePlayer?.stop()
  }, [])

  // Mount/unmount only.
  useEffect(() => {
    cancelledRef.current = false
    return () => {
      cancelledRef.current = true
      cleanup()
    }
  }, [cleanup])

  const startSession = useCallback(async () => {
    const current = engineRef.current
    if (current.status !== 'running') await current.start()
    setPlan(buildSession(range, { trialCount: TRIALS_PER_SESSION, toleranceCents }))
    setTrialIndex(0)
    setScores([])
    setLastScore(null)
    setPhase('listen')
  }, [range, toleranceCents])

  const abandon = useCallback(() => {
    cleanup()
    setPhase('idle')
    setPlan(null)
    setScores([])
  }, [cleanup])

  // Phase 1: play the target, then hand over to the attempt window.
  useEffect(() => {
    if (phase !== 'listen' || !trial) return
    const tonePlayer = engineRef.current.tonePlayer
    if (!tonePlayer) return
    let cancelled = false

    void (async () => {
      await tonePlayer.play(trial.targetMidi, LISTEN_SECONDS)
      if (cancelled || cancelledRef.current) return
      setPhase('sing')
    })()

    return () => {
      cancelled = true
      tonePlayer.stop()
    }
  }, [phase, trial])

  // Phase 2: the scored attempt window.
  //
  // Deliberately a *separate* effect from the listen phase. When both lived in
  // one effect, calling setPhase('sing') from inside it re-ran that same effect,
  // whose cleanup cancelled the animation frame it had just scheduled — so the
  // attempt window never ended and practice hung on the first note with no error
  // anywhere. An effect that changes a value it also depends on cannot own a
  // timer across that change.
  useEffect(() => {
    if (phase !== 'sing' || !trial) return

    const scorer = new AttemptScorer(trial.targetMidi, toleranceCents)
    scorerRef.current = scorer
    setLiveLocked(false)
    setLiveVoiced(false)
    setSingProgress(0)

    engineRef.current.sampleSinkRef.current = (frame, dt) => {
      scorer.push(frame.midi, dt)
    }

    const startedAt = performance.now()
    let raf = 0
    const tick = () => {
      const elapsed = (performance.now() - startedAt) / 1000
      setSingProgress(Math.min(1, elapsed / SING_SECONDS))
      setLiveLocked(scorer.locked)
      setLiveVoiced(engineRef.current.frameRef.current?.midi != null)
      if (elapsed >= SING_SECONDS) {
        engineRef.current.sampleSinkRef.current = null
        const score = scorer.finish()
        setLastScore(score)
        setScores((previous) => [...previous, score])
        setPhase('reveal')
        return
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    rafRef.current = raf

    return () => {
      cancelAnimationFrame(raf)
      engineRef.current.sampleSinkRef.current = null
    }
  }, [phase, trial, toleranceCents])

  const advance = useCallback(() => {
    if (!plan) return
    const next = trialIndex + 1
    if (next >= plan.trials.length) {
      setPhase('done')
      return
    }
    setTrialIndex(next)
    setLastScore(null)
    setPhase('listen')
  }, [plan, trialIndex])

  // Persist the session exactly once, when it reaches 'done'.
  const savedRef = useRef(false)
  useEffect(() => {
    if (phase !== 'done') {
      savedRef.current = false
      return
    }
    if (savedRef.current) return
    savedRef.current = true
    onSessionComplete(scores, toleranceCents)
  }, [phase, scores, toleranceCents, onSessionComplete])

  const summary = summarise(scores)
  const canTighten = shouldTightenTolerance(
    toleranceCents,
    summary.meanFractionInTolerance,
    summary.heldCount,
    summary.scored,
  )

  // --- idle -------------------------------------------------------------
  if (phase === 'idle') {
    return (
      <div className="practice">
        <h2>Match a note</h2>
        <p className="muted">
          {TRIALS_PER_SESSION} notes from the middle of your range ({describeMidi(range.lowMidi).label}–
          {describeMidi(range.highMidi).label}). You will hear each one, then it stops and you sing it back.
        </p>
        <ul className="bullets">
          <li>
            Hum on <strong>m</strong> — easier to control and cleaner to measure than an open vowel.
          </li>
          <li>Slide into the note if that helps. Arriving accurately matters more than arriving instantly.</li>
          <li>Keep one ear uncovered if you are wearing headphones.</li>
          <li>Ten minutes is plenty. Stop if your voice feels tired or scratchy.</li>
        </ul>
        <p className="muted small">
          Tolerance: ±{toleranceCents} cents. {blindMode ? 'Score shown after each attempt.' : 'Live feedback on.'}
        </p>
        <button className="primary" onClick={() => void startSession()}>
          Start session
        </button>
        <button className="secondary" onClick={onRecalibrate}>
          Re-measure my range
        </button>
      </div>
    )
  }

  // --- done -------------------------------------------------------------
  if (phase === 'done') {
    const direction = describeDirection(summary.meanSignedSettledCents, toleranceCents)
    return (
      <div className="practice">
        <h2>Session done</h2>
        <div className="stats">
          <Stat
            label="held on target"
            value={`${summary.heldCount} / ${summary.scored}`}
            hint="Reached the note and stayed there."
          />
          <Stat
            label="average error"
            value={summary.meanAbsSettledCents === null ? '—' : `${Math.round(summary.meanAbsSettledCents)}c`}
            hint="How far off you were once you had arrived."
          />
          <Stat
            label="time to find it"
            value={
              summary.meanTimeToLockSeconds === null ? '—' : `${summary.meanTimeToLockSeconds.toFixed(1)}s`
            }
            hint="How long until your voice landed in tolerance."
          />
          <Stat
            label="steadiness"
            value={summary.meanSteadinessCents === null ? '—' : `${Math.round(summary.meanSteadinessCents)}c`}
            hint="Wobble once on the note. Lower is steadier."
          />
        </div>

        {direction !== 'centred' && summary.meanSignedSettledCents !== null && (
          <p className="insight">
            You are landing consistently <strong>{direction}</strong> — about{' '}
            {Math.abs(Math.round(summary.meanSignedSettledCents))} cents on average. That is a useful thing to
            know: aim deliberately {direction === 'flat' ? 'a little higher' : 'a little lower'} than feels right
            and see whether it centres.
          </p>
        )}

        {summary.missedCount > summary.scored / 2 && (
          <p className="insight">
            More misses than hits at ±{toleranceCents} cents. That is normal early on and not a reason to push
            harder — short daily sessions do more than long ones.
          </p>
        )}

        {canTighten && (
          <div className="promote">
            <p>
              You held {summary.heldCount} of {summary.scored} inside ±{toleranceCents} cents. Ready to tighten
              to ±{nextTolerance(toleranceCents)}?
            </p>
            <button className="secondary" onClick={() => onToleranceChange(nextTolerance(toleranceCents))}>
              Tighten to ±{nextTolerance(toleranceCents)}c
            </button>
          </div>
        )}

        <button className="primary" onClick={() => void startSession()}>
          Another session
        </button>
        <button className="secondary" onClick={abandon}>
          Finish
        </button>
      </div>
    )
  }

  // --- in a trial -------------------------------------------------------
  const targetLabel = trial ? describeMidi(trial.targetMidi).label : '—'
  const liveReadout = engine.frame.readout

  return (
    <div className="practice">
      <div className="trialHead">
        <span>
          Note {trialIndex + 1} of {plan?.trials.length ?? 0}
        </span>
        <span>±{toleranceCents}c</span>
      </div>

      <div className="target">
        <span className="target__label">target</span>
        <span className="target__note">{targetLabel}</span>
      </div>

      {trial?.nearPassaggio && phase === 'listen' && (
        <p className="muted small">
          This one sits where a male voice tends to change register, so it may want to flip. Stay gentle and let
          it — that is not a mistake.
        </p>
      )}

      {phase === 'listen' && <p className="cue">Listen…</p>}

      {phase === 'sing' && (
        <>
          <p className="cue cue--go">Sing it</p>
          <div className="capture__bar">
            <div className="capture__fill" style={{ width: `${singProgress * 100}%` }} />
          </div>
          {blindMode ? (
            // Deliberately not the pitch: enough to confirm the mic hears you,
            // not enough to chase.
            <p className={`hearing ${liveVoiced ? 'hearing--on' : ''}`}>
              {liveVoiced ? (liveLocked ? 'holding' : 'hearing you') : 'no sound detected'}
            </p>
          ) : (
            <p className="hearing hearing--on">
              {liveReadout ? `${liveReadout.label} ${liveReadout.cents >= 0 ? '+' : '−'}${Math.abs(Math.round(liveReadout.cents))}c` : '—'}
            </p>
          )}
        </>
      )}

      {phase === 'reveal' && lastScore && (
        <>
          <Verdict score={lastScore} />
          <button className="primary" onClick={advance}>
            {plan && trialIndex + 1 >= plan.trials.length ? 'See results' : 'Next note'}
          </button>
        </>
      )}

      <button className="secondary" onClick={abandon}>
        Stop session
      </button>
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="stat">
      <span className="stat__value">{value}</span>
      <span className="stat__label">{label}</span>
      <span className="stat__hint">{hint}</span>
    </div>
  )
}

function Verdict({ score }: { score: AttemptScore }) {
  const direction = describeDirection(score.settledErrorCents, score.toleranceCents)

  if (score.verdict === 'no-attempt') {
    return (
      <div className="verdict verdict--neutral">
        <strong>Didn’t hear a note</strong>
        <p>
          Nothing steady came through. If you did sing, the level gate may be set too high — Debug has a slider
          and a one-tap room calibration.
        </p>
      </div>
    )
  }

  if (score.verdict === 'missed') {
    const off = score.settledErrorCents ?? score.peakErrorCents ?? 0
    return (
      <div className="verdict verdict--miss">
        <strong>Not quite</strong>
        <p>
          You stayed outside ±{score.toleranceCents} cents. Closest approach was about{' '}
          {Math.abs(Math.round(off))} cents away
          {direction !== 'centred' ? `, on the ${direction} side` : ''}. Try humming the target back immediately
          after it stops, before the memory fades.
        </p>
      </div>
    )
  }

  const settled = Math.round(score.settledErrorCents ?? 0)
  return (
    <div className={`verdict ${score.verdict === 'held' ? 'verdict--held' : 'verdict--landed'}`}>
      <strong>{score.verdict === 'held' ? 'Held it' : 'Found it, then drifted'}</strong>
      <p>
        Settled {settled === 0 ? 'exactly on pitch' : `${Math.abs(settled)} cents ${settled < 0 ? 'flat' : 'sharp'}`}
        {score.timeToLockSeconds !== null && `, arriving after ${score.timeToLockSeconds.toFixed(1)}s`}.{' '}
        {score.steadinessCents !== null && `Wobble ±${Math.round(score.steadinessCents)} cents. `}
        {score.verdict === 'landed' &&
          'You reached it but did not stay — holding is a separate skill from finding, and it is the one that needs the reps.'}
      </p>
    </div>
  )
}
