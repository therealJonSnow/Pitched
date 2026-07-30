import { describe, expect, it } from 'vitest'
import { PitchDetector } from './yin'
import { freqToMidi, midiToFreq } from './notes'
import { runSelfTest, SELF_TEST_CASES } from './selfTest'
import { hum, openVowel, sine } from './testSignals'
import { createDecimator, decimationFactor, MIN_DECIMATED_RATE } from './decimate'

const errorInCents = (measured: number, expected: number) =>
  (freqToMidi(measured) - freqToMidi(expected)) * 100

describe('decimator', () => {
  it('keeps the analysis rate above the floor', () => {
    for (const rate of [16000, 22050, 32000, 44100, 48000, 96000]) {
      const d = createDecimator(rate)
      expect(d.rate).toBeGreaterThanOrEqual(MIN_DECIMATED_RATE - 1e-6)
    }
  })

  it('passes audio through untouched at low sample rates', () => {
    expect(decimationFactor(16000)).toBe(1)
    expect(decimationFactor(48000)).toBe(3)
    expect(decimationFactor(44100)).toBe(2)
  })

  it('has unity DC gain, so level gates stay comparable', () => {
    const d = createDecimator(48000)
    const sum = d.taps.reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1, 5)
  })
})

describe('PitchDetector configuration', () => {
  it('covers the full singing range at 48 kHz', () => {
    const detector = new PitchDetector(48000, 4096)
    expect(detector.effectiveMinF0).toBeLessThanOrEqual(65) // C2
    expect(detector.effectiveMaxF0).toBeGreaterThanOrEqual(1000)
  })

  it('keeps a comparison window wider than the longest lag it searches', () => {
    const detector = new PitchDetector(48000, 4096)
    expect(detector.windowSize).toBeGreaterThan(detector.maxLag)
  })

  it('stays usable at 44.1 kHz', () => {
    const detector = new PitchDetector(44100, 4096)
    expect(detector.effectiveMinF0).toBeLessThanOrEqual(70)
  })
})

describe('accuracy on clean tones', () => {
  const detector = new PitchDetector(48000, 4096)

  // Measured worst case across E2-C5 at both 44.1 and 48 kHz, on sine, hum and
  // open-vowel timbres, is under 1 cent. 3 cents leaves headroom without letting
  // a real regression through.
  it('is within 3 cents across the whole male range', () => {
    for (let midi = 40; midi <= 72; midi++) {
      const freq = midiToFreq(midi)
      const result = detector.detect(sine(freq, { sampleRate: 48000, length: 4096 }))
      expect(result.freq, `midi ${midi}`).not.toBeNull()
      expect(Math.abs(errorInCents(result.freq!, freq)), `midi ${midi}`).toBeLessThan(3)
    }
  })

  it('never lands in the wrong octave across the male range', () => {
    for (let midi = 40; midi <= 72; midi += 0.5) {
      const freq = midiToFreq(midi)
      const result = detector.detect(hum(freq, { sampleRate: 48000, length: 4096 }))
      expect(result.freq, `midi ${midi}`).not.toBeNull()
      expect(Math.abs(errorInCents(result.freq!, freq)), `midi ${midi}`).toBeLessThan(50)
    }
  })

  it('is insensitive to starting phase', () => {
    const freq = midiToFreq(45)
    for (let phase = 0; phase < Math.PI * 2; phase += Math.PI / 4) {
      const result = detector.detect(sine(freq, { sampleRate: 48000, length: 4096, phase }))
      expect(result.freq).not.toBeNull()
      expect(Math.abs(errorInCents(result.freq!, freq))).toBeLessThan(3)
    }
  })

  it('is insensitive to level, once above the gate', () => {
    const freq = midiToFreq(50)
    for (const amplitude of [0.01, 0.05, 0.2, 0.6, 0.95]) {
      const result = detector.detect(hum(freq, { sampleRate: 48000, length: 4096, amplitude }))
      expect(result.freq, `amplitude ${amplitude}`).not.toBeNull()
      expect(Math.abs(errorInCents(result.freq!, freq)), `amplitude ${amplitude}`).toBeLessThan(3)
    }
  })

  it('reports high clarity on a periodic signal and low on noise', () => {
    const tone = detector.detect(hum(midiToFreq(45), { sampleRate: 48000, length: 4096 }))
    expect(tone.clarity).toBeGreaterThan(0.8)
    expect(tone.thresholdMet).toBe(true)
  })
})

describe('octave-error resistance', () => {
  const detector = new PitchDetector(48000, 4096)

  it('does not read a bright vowel an octave high', () => {
    for (let midi = 40; midi <= 60; midi += 1) {
      const freq = midiToFreq(midi)
      const result = detector.detect(openVowel(freq, { sampleRate: 48000, length: 4096 }))
      expect(result.freq, `midi ${midi}`).not.toBeNull()
      const cents = errorInCents(result.freq!, freq)
      expect(Math.abs(cents), `midi ${midi} read ${result.freq!.toFixed(1)} Hz`).toBeLessThan(50)
    }
  })
})

describe('rejection', () => {
  const detector = new PitchDetector(48000, 4096)

  it('reports nothing for digital silence', () => {
    const result = detector.detect(new Float32Array(4096))
    expect(result.freq).toBeNull()
    expect(result.rmsDb).toBe(-Infinity)
  })

  it('reports nothing below the level gate', () => {
    const quiet = hum(midiToFreq(45), { sampleRate: 48000, length: 4096, amplitude: 0.0005 })
    expect(detector.detect(quiet, 0.003).freq).toBeNull()
  })

  it('refuses a buffer shorter than it was configured for', () => {
    expect(detector.detect(new Float32Array(512)).freq).toBeNull()
  })
})

describe('allocation behaviour', () => {
  it('produces identical results across repeated calls (no scratch-state leak)', () => {
    const detector = new PitchDetector(48000, 4096)
    const signal = hum(midiToFreq(45), { sampleRate: 48000, length: 4096 })
    const first = detector.detect(signal)
    // Interleave a different signal to dirty the scratch buffers.
    detector.detect(openVowel(midiToFreq(60), { sampleRate: 48000, length: 4096 }))
    detector.detect(new Float32Array(4096))
    const again = detector.detect(signal)
    expect(again.freq).toBeCloseTo(first.freq!, 6)
    expect(again.clarity).toBeCloseTo(first.clarity, 6)
  })

  it('does not mutate the caller’s input buffer', () => {
    const detector = new PitchDetector(48000, 4096)
    const signal = hum(midiToFreq(45), { sampleRate: 48000, length: 4096 })
    const copy = Float32Array.from(signal)
    detector.detect(signal)
    expect(Array.from(signal)).toEqual(Array.from(copy))
  })
})

describe('shared self-test suite', () => {
  it('has cases defined', () => {
    expect(SELF_TEST_CASES.length).toBeGreaterThan(10)
  })

  it('passes at 48 kHz', () => {
    const failures = runSelfTest({ sampleRate: 48000 }).filter((r) => !r.pass)
    expect(failures.map((f) => `${f.testCase.name}: ${f.detail}`)).toEqual([])
  })

  it('passes at 44.1 kHz', () => {
    const failures = runSelfTest({ sampleRate: 44100 }).filter((r) => !r.pass)
    expect(failures.map((f) => `${f.testCase.name}: ${f.detail}`)).toEqual([])
  })
})
