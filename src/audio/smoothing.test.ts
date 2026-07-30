import { describe, expect, it } from 'vitest'
import { correctOctave, Ema, MedianFilter, NoteLatch } from './smoothing'

describe('MedianFilter', () => {
  it('rejects a single-frame outlier', () => {
    const filter = new MedianFilter(5)
    for (const v of [57, 57.1, 56.9, 57.05]) filter.push(v)
    // An octave jump on one frame must not move the output far.
    const out = filter.push(69)
    expect(Math.abs(out - 57)).toBeLessThan(0.3)
  })

  it('tracks a sustained change', () => {
    const filter = new MedianFilter(5)
    for (const v of [57, 57, 57, 57, 57]) filter.push(v)
    let out = 57
    for (const v of [60, 60, 60, 60, 60]) out = filter.push(v)
    expect(out).toBeCloseTo(60, 6)
  })

  it('works before it is full', () => {
    const filter = new MedianFilter(5)
    expect(filter.push(10)).toBe(10)
    expect(filter.filled).toBe(false)
    expect(filter.push(20)).toBe(15)
  })

  it('resets', () => {
    const filter = new MedianFilter(3)
    filter.push(1)
    filter.push(2)
    filter.reset()
    expect(filter.push(50)).toBe(50)
  })
})

describe('correctOctave', () => {
  it('passes through with no reference', () => {
    expect(correctOctave(57, null)).toBe(57)
  })

  it('pulls an octave-doubled estimate back down', () => {
    expect(correctOctave(69, 57)).toBe(57)
  })

  it('pulls an octave-halved estimate back up', () => {
    expect(correctOctave(45, 57)).toBe(57)
  })

  it('leaves a genuine nearby pitch alone', () => {
    expect(correctOctave(57.4, 57)).toBeCloseTo(57.4, 6)
    expect(correctOctave(59, 57)).toBeCloseTo(59, 6)
  })

  it('does not fight a continuous glide', () => {
    // A sung siren moves by a fraction of a semitone per frame, never 12 at once.
    let reference: number | null = null
    for (let midi = 43; midi <= 55; midi += 0.2) {
      const corrected = correctOctave(midi, reference)
      expect(corrected).toBeCloseTo(midi, 6)
      reference = corrected
    }
  })

  it('leaves an ambiguous half-octave jump alone', () => {
    expect(correctOctave(63, 57)).toBeCloseTo(63, 6)
  })
})

describe('Ema', () => {
  it('starts at the first value', () => {
    expect(new Ema(0.2).push(57, 1 / 60)).toBe(57)
  })

  it('converges toward a step', () => {
    const ema = new Ema(0.2)
    ema.push(57, 1 / 60)
    let value = 57
    for (let i = 0; i < 60; i++) value = ema.push(60, 1 / 60)
    expect(value).toBeGreaterThan(59.8)
    expect(value).toBeLessThan(60.0001)
  })

  it('reaches roughly 63% of a step after one time constant', () => {
    const ema = new Ema(0.2)
    ema.push(0, 1 / 60)
    let value = 0
    for (let i = 0; i < 12; i++) value = ema.push(1, 1 / 60) // 12 frames ~= 0.2 s
    expect(value).toBeGreaterThan(0.55)
    expect(value).toBeLessThan(0.7)
  })

  it('smooths identically regardless of frame rate', () => {
    const fast = new Ema(0.2)
    const slow = new Ema(0.2)
    fast.push(0, 1 / 60)
    slow.push(0, 1 / 30)
    let fastValue = 0
    let slowValue = 0
    for (let i = 0; i < 60; i++) fastValue = fast.push(1, 1 / 60)
    for (let i = 0; i < 30; i++) slowValue = slow.push(1, 1 / 30)
    expect(Math.abs(fastValue - slowValue)).toBeLessThan(0.02)
  })
})

describe('NoteLatch', () => {
  it('pins the nearest semitone initially', () => {
    expect(new NoteLatch().update(57.2)).toBe(57)
  })

  it('does not flip at exactly the boundary', () => {
    const latch = new NoteLatch(0.08)
    latch.update(57)
    expect(latch.update(57.5)).toBe(57)
    expect(latch.update(57.55)).toBe(57)
  })

  it('flips once the margin is cleared', () => {
    const latch = new NoteLatch(0.08)
    latch.update(57)
    expect(latch.update(57.7)).toBe(58)
  })

  it('does not strobe while hovering on a boundary', () => {
    const latch = new NoteLatch(0.08)
    latch.update(57)
    const seen = new Set<number>()
    for (const midi of [57.48, 57.52, 57.49, 57.53, 57.5, 57.47]) seen.add(latch.update(midi))
    expect(seen.size).toBe(1)
  })
})
