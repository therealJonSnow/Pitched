import { describe, expect, it } from 'vitest'
import { interpretThreshold, Staircase, type Direction } from './discrimination'

/** Deterministic rng so trial sequences are reproducible. */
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

/**
 * A simulated listener with a fixed discrimination threshold.
 *
 * The psychometric function is anchored so that P(correct) is exactly 0.707 when
 * the separation equals the listener's threshold. That anchor is the whole point:
 * a transformed 1-up / 2-down staircase converges on the 70.7%-correct level, so
 * that is the level its estimate refers to. Anchoring the model anywhere else
 * would make the test measure the mismatch between two definitions of
 * "threshold" rather than whether the staircase works.
 *
 * Below threshold it decays toward 0.5 (chance for a forced two-way choice);
 * above, it saturates toward 1.
 */
const ANCHOR = -Math.log(1 - 2 * (0.707 - 0.5)) // P(correct) = 0.707 at ratio 1
const SLOPE = 1.5 // typical psychometric steepness

function listener(thresholdCents: number, rng: () => number) {
  return (trial: { cents: number; direction: Direction }): Direction => {
    const ratio = Math.max(0, trial.cents / thresholdCents)
    const probability = 0.5 + 0.5 * (1 - Math.exp(-ANCHOR * Math.pow(ratio, SLOPE)))
    const correct = rng() < probability
    if (correct) return trial.direction
    return trial.direction === 'up' ? 'down' : 'up'
  }
}

function run(thresholdCents: number, seed: number): number {
  const rng = seeded(seed)
  const staircase = new Staircase(57, rng, { reversalsToStop: 12, maxTrials: 200 })
  const answer = listener(thresholdCents, seeded(seed + 977))
  for (;;) {
    const trial = staircase.next()
    if (trial === null) break
    staircase.record(trial, answer(trial))
  }
  return staircase.state.thresholdCents!
}

describe('Staircase mechanics', () => {
  it('starts at the configured separation', () => {
    const staircase = new Staircase(57, seeded(), { startCents: 200 })
    expect(staircase.next()!.cents).toBe(200)
  })

  it('needs two correct answers before making it harder', () => {
    const staircase = new Staircase(57, seeded(), { startCents: 200 })
    const first = staircase.next()!
    staircase.record(first, first.direction)
    expect(staircase.next()!.cents).toBe(200) // still 200 after one correct

    const second = staircase.next()!
    staircase.record(second, second.direction)
    expect(staircase.next()!.cents).toBeLessThan(200) // now harder
  })

  it('makes it easier after a single wrong answer', () => {
    const staircase = new Staircase(57, seeded(), { startCents: 100 })
    const trial = staircase.next()!
    staircase.record(trial, trial.direction === 'up' ? 'down' : 'up')
    expect(staircase.next()!.cents).toBeGreaterThan(100)
  })

  it('reports whether each answer was correct', () => {
    const staircase = new Staircase(57, seeded())
    const trial = staircase.next()!
    expect(staircase.record(trial, trial.direction)).toBe(true)
    const next = staircase.next()!
    expect(staircase.record(next, next.direction === 'up' ? 'down' : 'up')).toBe(false)
  })

  it('builds the comparison tone the stated distance away, in the stated direction', () => {
    const staircase = new Staircase(57, seeded(), { startCents: 150 })
    const trial = staircase.next()!
    const deltaCents = (trial.comparisonMidi - trial.referenceMidi) * 100
    expect(Math.abs(deltaCents)).toBeCloseTo(150, 6)
    expect(Math.sign(deltaCents)).toBe(trial.direction === 'up' ? 1 : -1)
  })

  it('jitters the reference note so absolute pitch memory cannot be used', () => {
    const staircase = new Staircase(57, seeded())
    const references = new Set<number>()
    for (let i = 0; i < 6; i++) {
      const trial = staircase.next()!
      references.add(trial.referenceMidi)
      staircase.record(trial, trial.direction)
    }
    expect(references.size).toBeGreaterThan(1)
    for (const midi of references) expect(Math.abs(midi - 57)).toBeLessThanOrEqual(2)
  })

  it('respects the floor and ceiling', () => {
    const staircase = new Staircase(57, seeded(), { startCents: 10, minCents: 8, maxCents: 12 })
    for (let i = 0; i < 30; i++) {
      const trial = staircase.next()
      if (!trial) break
      expect(trial.cents).toBeGreaterThanOrEqual(8)
      expect(trial.cents).toBeLessThanOrEqual(12)
      staircase.record(trial, trial.direction)
    }
  })

  it('stops after the configured reversals and yields a threshold', () => {
    const staircase = new Staircase(57, seeded(), { reversalsToStop: 6, maxTrials: 200 })
    let trials = 0
    for (;;) {
      const trial = staircase.next()
      if (trial === null) break
      // Alternate correct/incorrect to force frequent reversals.
      staircase.record(trial, trials % 3 === 0 ? (trial.direction === 'up' ? 'down' : 'up') : trial.direction)
      trials += 1
    }
    expect(staircase.state.finished).toBe(true)
    expect(staircase.state.thresholdCents).toBeGreaterThan(0)
  })

  it('terminates on the trial cap even if reversals never accumulate', () => {
    const staircase = new Staircase(57, seeded(), { reversalsToStop: 99, maxTrials: 12 })
    let count = 0
    for (;;) {
      const trial = staircase.next()
      if (trial === null) break
      staircase.record(trial, trial.direction) // always correct, so it just descends
      count += 1
    }
    expect(count).toBe(12)
    expect(staircase.state.thresholdCents).not.toBeNull()
  })

  it('refuses further answers once finished', () => {
    const staircase = new Staircase(57, seeded(), { reversalsToStop: 1, maxTrials: 3 })
    let last = staircase.next()
    while (last !== null) {
      staircase.record(last, last.direction === 'up' ? 'down' : 'up')
      last = staircase.next()
    }
    expect(staircase.next()).toBeNull()
  })
})

describe('Staircase convergence', () => {
  // The real test of an adaptive procedure: give it simulated listeners with
  // known thresholds and check it recovers them.
  it('recovers a fine threshold within a factor of two', () => {
    for (const seed of [1, 7, 23]) {
      const estimate = run(15, seed)
      expect(estimate, `seed ${seed}`).toBeGreaterThan(15 / 2.5)
      expect(estimate, `seed ${seed}`).toBeLessThan(15 * 2.5)
    }
  })

  it('recovers a coarse threshold within a factor of two', () => {
    for (const seed of [3, 11, 41]) {
      const estimate = run(120, seed)
      expect(estimate, `seed ${seed}`).toBeGreaterThan(120 / 2.5)
      expect(estimate, `seed ${seed}`).toBeLessThan(120 * 2.5)
    }
  })

  it('orders a coarse listener above a fine one', () => {
    // The property that actually matters for the app's advice.
    expect(run(120, 5)).toBeGreaterThan(run(15, 5))
  })
})

describe('interpretThreshold', () => {
  it('treats sub-50-cent discrimination as a production problem', () => {
    const verdict = interpretThreshold(28)
    expect(verdict.interpretation).toBe('fine')
    expect(verdict.detail).toContain('production')
  })

  it('treats 50-100 cents as workable', () => {
    expect(interpretThreshold(75).interpretation).toBe('workable')
  })

  it('flags above a semitone for perception work', () => {
    expect(interpretThreshold(180).interpretation).toBe('train-perception')
  })

  it('advises re-testing before drawing conclusions from a poor result', () => {
    // A noisy first attempt looks identical to a real deficit; say so.
    expect(interpretThreshold(180).detail.toLowerCase()).toContain('re-tak')
  })

  it('always reports the measured number', () => {
    for (const cents of [8, 40, 90, 250]) {
      expect(interpretThreshold(cents).headline).toContain(String(Math.round(cents)))
    }
  })
})
