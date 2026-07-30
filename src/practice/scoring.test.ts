import { describe, expect, it } from 'vitest'
import { AttemptScorer, describeDirection, summarise, type AttemptScore } from './scoring'

const FRAME = 1 / 60

/** Feed a constant pitch for `seconds`. */
function feed(scorer: AttemptScorer, midi: number | null, seconds: number): void {
  const frames = Math.round(seconds / FRAME)
  for (let i = 0; i < frames; i++) scorer.push(midi, FRAME)
}

describe('AttemptScorer', () => {
  it('reports no-attempt when barely any voicing happened', () => {
    const scorer = new AttemptScorer(57, 50)
    feed(scorer, null, 2)
    feed(scorer, 57, 0.2)
    expect(scorer.finish().verdict).toBe('no-attempt')
  })

  it('reports missed when the singer never reaches tolerance', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 58, 2) // a full semitone sharp throughout
    const score = scorer.finish()
    expect(score.verdict).toBe('missed')
    expect(score.timeToLockSeconds).toBeNull()
    expect(score.fractionInTolerance).toBe(0)
  })

  it('reports held when the singer sits on the note', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 57.05, 2)
    const score = scorer.finish()
    expect(score.verdict).toBe('held')
    expect(score.timeToLockSeconds).toBeCloseTo(0, 1)
    expect(score.fractionInTolerance).toBeGreaterThan(0.95)
    expect(score.settledErrorCents).toBeCloseTo(5, 0)
  })

  it('separates time-to-lock from settled error', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 58, 1) // a second off-target
    feed(scorer, 57, 2) // then correct and hold
    const score = scorer.finish()
    expect(score.timeToLockSeconds).toBeGreaterThan(0.9)
    expect(score.timeToLockSeconds).toBeLessThan(1.2)
    // Settled stats must describe only the post-lock portion.
    expect(Math.abs(score.settledErrorCents!)).toBeLessThan(5)
  })

  it('requires a sustained run, not one lucky frame, before locking', () => {
    const scorer = new AttemptScorer(57, 25)
    for (let i = 0; i < 120; i++) {
      // Alternate in and out of tolerance every frame.
      scorer.push(i % 2 === 0 ? 57 : 58, FRAME)
    }
    expect(scorer.finish().timeToLockSeconds).toBeNull()
  })

  it('does not lose a lock just because the singer paused for breath', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 57, 1)
    feed(scorer, null, 0.5)
    feed(scorer, 57, 1)
    const score = scorer.finish()
    expect(score.verdict).toBe('held')
    expect(score.timeToLockSeconds).not.toBeNull()
  })

  it('measures steadiness as spread, independently of accuracy', () => {
    const steady = new AttemptScorer(57, 50)
    feed(steady, 57.3, 2) // consistently off, but rock steady

    const wobbly = new AttemptScorer(57, 50)
    for (let i = 0; i < 120; i++) {
      wobbly.push(57 + 0.3 * Math.sin(i / 3), FRAME) // centred, but wandering
    }

    const steadyScore = steady.finish()
    const wobblyScore = wobbly.finish()

    expect(steadyScore.steadinessCents!).toBeLessThan(2)
    expect(wobblyScore.steadinessCents!).toBeGreaterThan(15)
    // And the accuracy relationship is the other way round.
    expect(Math.abs(steadyScore.settledErrorCents!)).toBeGreaterThan(
      Math.abs(wobblyScore.settledErrorCents!),
    )
  })

  it('tracks the worst excursion', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 57, 1)
    feed(scorer, 59, 0.2) // a 200-cent lurch
    feed(scorer, 57, 1)
    expect(scorer.finish().peakErrorCents).toBeCloseTo(200, 0)
  })

  it('ignores unvoiced frames when computing time in tolerance', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 57, 1)
    feed(scorer, null, 5) // long silence should not dilute the score
    const score = scorer.finish()
    expect(score.fractionInTolerance).toBeGreaterThan(0.95)
    expect(score.voicedSeconds).toBeLessThan(1.2)
    expect(score.totalSeconds).toBeGreaterThan(5)
  })

  it('exposes lock state live', () => {
    const scorer = new AttemptScorer(57, 25)
    feed(scorer, 57, 0.1)
    expect(scorer.locked).toBe(false)
    feed(scorer, 57, 0.5)
    expect(scorer.locked).toBe(true)
  })
})

describe('describeDirection', () => {
  it('names a consistent flat tendency', () => {
    expect(describeDirection(-30, 50)).toBe('flat')
  })

  it('names a consistent sharp tendency', () => {
    expect(describeDirection(30, 50)).toBe('sharp')
  })

  it('calls small deviations centred', () => {
    expect(describeDirection(4, 50)).toBe('centred')
    expect(describeDirection(-4, 50)).toBe('centred')
  })

  it('scales with tolerance rather than using a fixed cut', () => {
    // 12 cents is a bias at +/-20 tolerance but not at +/-50.
    expect(describeDirection(12, 20)).toBe('sharp')
    expect(describeDirection(12, 50)).toBe('centred')
  })

  it('handles a missing value', () => {
    expect(describeDirection(null, 50)).toBe('centred')
  })
})

describe('summarise', () => {
  const score = (over: Partial<AttemptScore>): AttemptScore => ({
    targetMidi: 57,
    toleranceCents: 25,
    totalSeconds: 3,
    voicedSeconds: 2,
    timeToLockSeconds: 0.5,
    settledErrorCents: 10,
    steadinessCents: 8,
    fractionInTolerance: 0.9,
    peakErrorCents: 40,
    verdict: 'held',
    ...over,
  })

  it('excludes no-attempts from the averages', () => {
    const summary = summarise([
      score({}),
      score({ verdict: 'no-attempt', voicedSeconds: 0.1, settledErrorCents: 900 }),
    ])
    expect(summary.attempts).toBe(2)
    expect(summary.scored).toBe(1)
    expect(summary.meanAbsSettledCents).toBeCloseTo(10, 6)
  })

  it('keeps signed and absolute means separate so bias stays visible', () => {
    const summary = summarise([score({ settledErrorCents: -30 }), score({ settledErrorCents: -20 })])
    expect(summary.meanSignedSettledCents).toBeCloseTo(-25, 6)
    expect(summary.meanAbsSettledCents).toBeCloseTo(25, 6)
  })

  it('cancels signed errors that genuinely oppose each other', () => {
    const summary = summarise([score({ settledErrorCents: -25 }), score({ settledErrorCents: 25 })])
    expect(summary.meanSignedSettledCents).toBeCloseTo(0, 6)
    expect(summary.meanAbsSettledCents).toBeCloseTo(25, 6)
  })

  it('counts outcomes', () => {
    const summary = summarise([
      score({ verdict: 'held' }),
      score({ verdict: 'missed', timeToLockSeconds: null, settledErrorCents: null }),
      score({ verdict: 'landed' }),
    ])
    expect(summary.heldCount).toBe(1)
    expect(summary.missedCount).toBe(1)
    expect(summary.scored).toBe(3)
  })

  it('survives an empty list', () => {
    const summary = summarise([])
    expect(summary.attempts).toBe(0)
    expect(summary.meanAbsSettledCents).toBeNull()
    expect(summary.meanFractionInTolerance).toBe(0)
  })
})
