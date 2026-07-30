import { describe, expect, it } from 'vitest'
import {
  buildSession,
  describeRange,
  isNearPassaggio,
  isPlausibleRange,
  nextTolerance,
  rangeSpanSemitones,
  shouldTightenTolerance,
  TOLERANCE_LADDER,
  type VocalRange,
} from './session'

function seeded(seed = 1): () => number {
  let state = seed >>> 0 || 1
  return () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x100000000
  }
}

// A2 to A4 — a fairly typical untrained male range.
const RANGE: VocalRange = { lowMidi: 45, highMidi: 69, measuredAt: 0 }

describe('range helpers', () => {
  it('measures span in semitones', () => {
    expect(rangeSpanSemitones(RANGE)).toBe(24)
  })

  it('describes a range with note names', () => {
    expect(describeRange(RANGE)).toBe('A2 – A4')
  })

  it('accepts a plausible range', () => {
    expect(isPlausibleRange(RANGE)).toBe(true)
  })

  it('rejects a range that is too narrow to practise in', () => {
    expect(isPlausibleRange({ lowMidi: 57, highMidi: 59, measuredAt: 0 })).toBe(false)
  })

  it('rejects an absurdly wide range from a botched calibration', () => {
    expect(isPlausibleRange({ lowMidi: 30, highMidi: 100, measuredAt: 0 })).toBe(false)
  })

  it('rejects inverted and non-finite ranges', () => {
    expect(isPlausibleRange({ lowMidi: 69, highMidi: 45, measuredAt: 0 })).toBe(false)
    expect(isPlausibleRange({ lowMidi: NaN, highMidi: 69, measuredAt: 0 })).toBe(false)
  })

  it('identifies the male passaggio region', () => {
    expect(isNearPassaggio(65)).toBe(true) // F4
    expect(isNearPassaggio(57)).toBe(false) // A3
    expect(isNearPassaggio(72)).toBe(false) // C5
  })
})

describe('buildSession', () => {
  it('produces the requested number of trials', () => {
    expect(buildSession(RANGE, { trialCount: 8, rng: seeded() }).trials).toHaveLength(8)
  })

  it('keeps every target inside the singer’s range', () => {
    const { trials } = buildSession(RANGE, { trialCount: 50, rng: seeded(3) })
    for (const trial of trials) {
      expect(trial.targetMidi).toBeGreaterThanOrEqual(RANGE.lowMidi)
      expect(trial.targetMidi).toBeLessThanOrEqual(RANGE.highMidi)
    }
  })

  it('avoids the extreme ends, where control is hardest', () => {
    const { trials } = buildSession(RANGE, { trialCount: 50, rng: seeded(5), edgeMargin: 0.2 })
    const span = rangeSpanSemitones(RANGE)
    for (const trial of trials) {
      expect(trial.targetMidi).toBeGreaterThanOrEqual(RANGE.lowMidi + span * 0.2 - 1)
      expect(trial.targetMidi).toBeLessThanOrEqual(RANGE.highMidi - span * 0.2 + 1)
    }
  })

  it('never repeats the same note twice in a row', () => {
    const { trials } = buildSession(RANGE, { trialCount: 60, rng: seeded(9) })
    for (let i = 1; i < trials.length; i++) {
      expect(trials[i].targetMidi).not.toBe(trials[i - 1].targetMidi)
    }
  })

  it('never leaps more than an octave between consecutive targets', () => {
    const { trials } = buildSession(RANGE, { trialCount: 60, rng: seeded(11) })
    for (let i = 1; i < trials.length; i++) {
      expect(Math.abs(trials[i].targetMidi - trials[i - 1].targetMidi)).toBeLessThanOrEqual(12)
    }
  })

  it('uses more than one target, so it is real practice', () => {
    const { trials } = buildSession(RANGE, { trialCount: 20, rng: seeded(13) })
    expect(new Set(trials.map((t) => t.targetMidi)).size).toBeGreaterThan(3)
  })

  it('flags targets that fall in the passaggio', () => {
    // A high range that overlaps E4-G4.
    const high: VocalRange = { lowMidi: 60, highMidi: 72, measuredAt: 0 }
    const { trials } = buildSession(high, { trialCount: 40, rng: seeded(17) })
    const flagged = trials.filter((t) => t.nearPassaggio)
    expect(flagged.length).toBeGreaterThan(0)
    for (const trial of flagged) expect(isNearPassaggio(trial.targetMidi)).toBe(true)
  })

  it('still produces usable targets from a very narrow range', () => {
    const narrow: VocalRange = { lowMidi: 55, highMidi: 62, measuredAt: 0 }
    const { trials } = buildSession(narrow, { trialCount: 6, rng: seeded(19) })
    expect(trials).toHaveLength(6)
    for (const trial of trials) {
      expect(Number.isFinite(trial.targetMidi)).toBe(true)
      expect(trial.targetMidi).toBeGreaterThanOrEqual(narrow.lowMidi)
      expect(trial.targetMidi).toBeLessThanOrEqual(narrow.highMidi)
    }
  })

  it('passes the tolerance through', () => {
    expect(buildSession(RANGE, { toleranceCents: 20, rng: seeded() }).toleranceCents).toBe(20)
  })
})

describe('tolerance progression', () => {
  it('advances down the ladder', () => {
    expect(nextTolerance(50)).toBe(30)
    expect(nextTolerance(30)).toBe(20)
    expect(nextTolerance(20)).toBe(10)
  })

  it('stops at the tightest rung', () => {
    expect(nextTolerance(10)).toBe(10)
  })

  it('leaves an off-ladder value alone', () => {
    expect(nextTolerance(37)).toBe(37)
  })

  it('offers a tighter tolerance only after consistent success', () => {
    expect(shouldTightenTolerance(50, 0.9, 8, 8)).toBe(true)
  })

  it('does not offer one on mediocre performance', () => {
    expect(shouldTightenTolerance(50, 0.5, 3, 8)).toBe(false)
    expect(shouldTightenTolerance(50, 0.9, 2, 8)).toBe(false)
  })

  it('needs a reasonable sample before suggesting anything', () => {
    expect(shouldTightenTolerance(50, 1, 3, 3)).toBe(false)
  })

  it('never suggests going past the end of the ladder', () => {
    expect(shouldTightenTolerance(10, 1, 8, 8)).toBe(false)
  })

  it('has a ladder that only ever gets stricter', () => {
    for (let i = 1; i < TOLERANCE_LADDER.length; i++) {
      expect(TOLERANCE_LADDER[i]).toBeLessThan(TOLERANCE_LADDER[i - 1])
    }
  })
})
