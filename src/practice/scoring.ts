/**
 * Scoring a single attempt at a target note.
 *
 * The design point: a single "accuracy" number hides the two skills that
 * actually differ. Most untrained singers land on a wrong pitch and then correct
 * toward the target — so *where they end up* and *how long they took to get
 * there* are separate abilities with separate fixes, and averaging them together
 * tells you nothing about either.
 *
 * So an attempt reports:
 *   - timeToLock    — how fast the ear-to-voice loop finds the note
 *   - settledError  — where the voice actually sits once it has arrived
 *   - steadiness    — whether it stays there (the stated complaint)
 *   - direction     — consistently flat or consistently sharp, which is coachable
 *
 * Pure and incremental so the UI can show live progress and the tests can drive
 * it with synthetic pitch tracks.
 */

/** A pitch must stay inside tolerance this long before it counts as locked. */
const LOCK_HOLD_SECONDS = 0.25
/** Below this much voiced audio, treat the attempt as "didn't really sing". */
const MIN_ATTEMPT_SECONDS = 0.4

export type AttemptVerdict = 'no-attempt' | 'missed' | 'landed' | 'held'
export type Direction = 'flat' | 'sharp' | 'centred'

export interface AttemptScore {
  targetMidi: number
  toleranceCents: number
  /** Wall-clock seconds the attempt window ran for. */
  totalSeconds: number
  /** Seconds of actual voiced signal. */
  voicedSeconds: number
  /** Seconds from the start of voicing until the pitch locked, or null. */
  timeToLockSeconds: number | null
  /** Signed mean error in cents from the lock point onward. Negative = flat. */
  settledErrorCents: number | null
  /** Standard deviation in cents from the lock point onward. Lower is steadier. */
  steadinessCents: number | null
  /** Fraction of voiced time spent inside tolerance, 0..1. */
  fractionInTolerance: number
  /** Largest absolute deviation seen while voiced. */
  peakErrorCents: number | null
  verdict: AttemptVerdict
}

export function describeDirection(settledErrorCents: number | null, toleranceCents: number): Direction {
  if (settledErrorCents === null) return 'centred'
  // Only call it a bias if it is a meaningful fraction of the tolerance band.
  const threshold = Math.max(5, toleranceCents * 0.4)
  if (settledErrorCents < -threshold) return 'flat'
  if (settledErrorCents > threshold) return 'sharp'
  return 'centred'
}

export class AttemptScorer {
  private totalSeconds = 0
  private voicedSeconds = 0
  /** Voiced-time offset of the first sample of the current in-tolerance run. */
  private runStart: number | null = null
  private lockAt: number | null = null
  private inToleranceSeconds = 0
  private peakErrorCents: number | null = null
  /** Errors recorded from the lock point onward, for settled stats. */
  private settled: number[] = []

  constructor(
    readonly targetMidi: number,
    readonly toleranceCents: number,
  ) {}

  /**
   * @param midi Smoothed pitch estimate this frame, or null when unvoiced.
   * @param dtSeconds Time since the previous frame.
   */
  push(midi: number | null, dtSeconds: number): void {
    const dt = Math.max(0, dtSeconds)
    this.totalSeconds += dt

    if (midi === null) {
      // Unvoiced breaks an in-progress lock attempt but does not undo a lock
      // already achieved — pausing for breath is not a failure.
      this.runStart = null
      return
    }

    const errorCents = (midi - this.targetMidi) * 100
    const absError = Math.abs(errorCents)
    this.voicedSeconds += dt

    if (this.peakErrorCents === null || absError > this.peakErrorCents) {
      this.peakErrorCents = absError
    }

    const inTolerance = absError <= this.toleranceCents
    if (inTolerance) {
      this.inToleranceSeconds += dt
      if (this.runStart === null) this.runStart = this.voicedSeconds - dt
      if (this.lockAt === null && this.voicedSeconds - this.runStart >= LOCK_HOLD_SECONDS) {
        this.lockAt = this.runStart
      }
    } else {
      this.runStart = null
    }

    if (this.lockAt !== null) this.settled.push(errorCents)
  }

  finish(): AttemptScore {
    const voiced = this.voicedSeconds
    const fractionInTolerance = voiced > 0 ? this.inToleranceSeconds / voiced : 0

    let settledErrorCents: number | null = null
    let steadinessCents: number | null = null
    if (this.settled.length > 0) {
      const mean = this.settled.reduce((a, b) => a + b, 0) / this.settled.length
      settledErrorCents = mean
      const variance =
        this.settled.reduce((sum, v) => sum + (v - mean) * (v - mean), 0) / this.settled.length
      steadinessCents = Math.sqrt(variance)
    }

    let verdict: AttemptVerdict
    if (voiced < MIN_ATTEMPT_SECONDS) verdict = 'no-attempt'
    else if (this.lockAt === null) verdict = 'missed'
    else if (fractionInTolerance < 0.7) verdict = 'landed'
    else verdict = 'held'

    return {
      targetMidi: this.targetMidi,
      toleranceCents: this.toleranceCents,
      totalSeconds: this.totalSeconds,
      voicedSeconds: voiced,
      timeToLockSeconds: this.lockAt,
      settledErrorCents,
      steadinessCents,
      fractionInTolerance,
      peakErrorCents: this.peakErrorCents,
      verdict,
    }
  }

  /** Live view for the UI, without ending the attempt. */
  get locked(): boolean {
    return this.lockAt !== null
  }
}

/** Aggregate several attempts into the numbers worth tracking across sessions. */
export interface SessionSummary {
  attempts: number
  scored: number
  meanAbsSettledCents: number | null
  meanTimeToLockSeconds: number | null
  meanSteadinessCents: number | null
  meanFractionInTolerance: number
  heldCount: number
  missedCount: number
  /** Signed mean, so a persistent flat or sharp tendency is visible. */
  meanSignedSettledCents: number | null
}

export function summarise(scores: AttemptScore[]): SessionSummary {
  const real = scores.filter((s) => s.verdict !== 'no-attempt')
  const mean = (values: number[]) =>
    values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length

  const settled = real.map((s) => s.settledErrorCents).filter((v): v is number => v !== null)

  return {
    attempts: scores.length,
    scored: real.length,
    meanAbsSettledCents: mean(settled.map(Math.abs)),
    meanTimeToLockSeconds: mean(
      real.map((s) => s.timeToLockSeconds).filter((v): v is number => v !== null),
    ),
    meanSteadinessCents: mean(
      real.map((s) => s.steadinessCents).filter((v): v is number => v !== null),
    ),
    meanFractionInTolerance: mean(real.map((s) => s.fractionInTolerance)) ?? 0,
    heldCount: real.filter((s) => s.verdict === 'held').length,
    missedCount: real.filter((s) => s.verdict === 'missed').length,
    meanSignedSettledCents: mean(settled),
  }
}
