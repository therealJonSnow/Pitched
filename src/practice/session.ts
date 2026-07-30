/**
 * Building a practice session out of a singer's own range.
 *
 * The rule that matters: never ask for a note the singer cannot physically
 * produce and then score it as a failure. That is the fastest way to make
 * someone stop using a practice tool, and it teaches nothing — a missed target
 * outside your range is not a pitch-accuracy error, it is an impossible request.
 *
 * So targets are drawn from the middle of the *measured* comfortable range, not
 * from a fixed key or a random spread across the piano.
 */

import { describeMidi } from '../audio/notes'

/** Tolerance ladder in cents. Beginners start loose and earn their way down. */
export const TOLERANCE_LADDER = [50, 30, 20, 10] as const
export const DEFAULT_TOLERANCE_CENTS = 50

/**
 * Roughly where a male voice changes register and is likely to flip or crack.
 * Not a failure to be scored — a region to cross gently, and to be told about
 * rather than silently marked wrong.
 */
const PASSAGGIO_LOW_MIDI = 64 // E4
const PASSAGGIO_HIGH_MIDI = 67 // G4

export interface VocalRange {
  /** Lowest comfortable note, MIDI. */
  lowMidi: number
  /** Highest comfortable note, MIDI. */
  highMidi: number
  /** When the range was measured, for prompting a re-check. */
  measuredAt: number
}

export function rangeSpanSemitones(range: VocalRange): number {
  return range.highMidi - range.lowMidi
}

export function isNearPassaggio(midi: number): boolean {
  return midi >= PASSAGGIO_LOW_MIDI - 0.5 && midi <= PASSAGGIO_HIGH_MIDI + 0.5
}

export function describeRange(range: VocalRange): string {
  return `${describeMidi(range.lowMidi).label} – ${describeMidi(range.highMidi).label}`
}

/** A sanity-checked range, so a botched calibration cannot poison every session. */
export function isPlausibleRange(range: VocalRange): boolean {
  const span = rangeSpanSemitones(range)
  return (
    Number.isFinite(range.lowMidi) &&
    Number.isFinite(range.highMidi) &&
    span >= 5 &&
    span <= 40 &&
    range.lowMidi >= 28 &&
    range.highMidi <= 84
  )
}

export interface Trial {
  index: number
  targetMidi: number
  nearPassaggio: boolean
}

export interface SessionPlan {
  trials: Trial[]
  toleranceCents: number
}

export interface BuildSessionOptions {
  trialCount?: number
  toleranceCents?: number
  rng?: () => number
  /**
   * Fraction of the range, measured from each end, that targets avoid. 0.2 keeps
   * work in the middle 60% where control is easiest and strain is least likely.
   */
  edgeMargin?: number
}

export function buildSession(range: VocalRange, options: BuildSessionOptions = {}): SessionPlan {
  const {
    trialCount = 8,
    toleranceCents = DEFAULT_TOLERANCE_CENTS,
    rng = Math.random,
    edgeMargin = 0.2,
  } = options

  const span = rangeSpanSemitones(range)
  const low = range.lowMidi + span * edgeMargin
  const high = range.highMidi - span * edgeMargin
  // A very narrow range collapses to a couple of notes; that is still better
  // than reaching outside it.
  const lowest = Math.ceil(Math.min(low, high))
  const highest = Math.floor(Math.max(low, high))

  const candidates: number[] = []
  for (let midi = lowest; midi <= highest; midi++) candidates.push(midi)
  if (candidates.length === 0) candidates.push(Math.round((range.lowMidi + range.highMidi) / 2))

  const trials: Trial[] = []
  let previous: number | null = null

  for (let index = 0; index < trialCount; index++) {
    // Prefer a target that is neither a repeat nor an awkward leap from the last
    // one. Sequential control matters more than surprise at this stage.
    const usable = candidates.filter((midi) => {
      if (previous === null) return true
      if (midi === previous) return false
      return Math.abs(midi - previous) <= 12
    })
    const pool = usable.length > 0 ? usable : candidates
    const targetMidi = pool[Math.floor(rng() * pool.length) % pool.length]
    trials.push({ index, targetMidi, nearPassaggio: isNearPassaggio(targetMidi) })
    previous = targetMidi
  }

  return { trials, toleranceCents }
}

/**
 * Whether the singer has earned a tighter tolerance.
 *
 * Deliberately advisory rather than automatic: the app suggesting a step up is
 * encouraging, the app silently making everything harder just feels like it
 * broke.
 */
export function shouldTightenTolerance(
  currentToleranceCents: number,
  meanFractionInTolerance: number,
  heldCount: number,
  scored: number,
): boolean {
  const index = TOLERANCE_LADDER.indexOf(currentToleranceCents as (typeof TOLERANCE_LADDER)[number])
  if (index === -1 || index >= TOLERANCE_LADDER.length - 1) return false
  if (scored < 5) return false
  return meanFractionInTolerance >= 0.8 && heldCount / scored >= 0.7
}

export function nextTolerance(currentToleranceCents: number): number {
  const index = TOLERANCE_LADDER.indexOf(currentToleranceCents as (typeof TOLERANCE_LADDER)[number])
  if (index === -1 || index >= TOLERANCE_LADDER.length - 1) return currentToleranceCents
  return TOLERANCE_LADDER[index + 1]
}
