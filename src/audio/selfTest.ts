/**
 * The known-answer test suite, defined once and run from two places:
 * `yin.test.ts` in CI, and the Self-test screen on the phone.
 *
 * Keeping a single table means the thing I can check on-device is exactly the
 * thing the build checks. Cases are chosen to cover the failure modes that
 * actually bite on voice, not just the easy ones.
 */

import { PitchDetector } from './yin'
import { freqToMidi, midiToFreq } from './notes'
import {
  addNoise,
  glide,
  hum,
  missingFundamental,
  noise,
  openVowel,
  silence,
  sine,
  withDcOffset,
  withVibrato,
  type SignalOptions,
} from './testSignals'

export interface SelfTestCase {
  name: string
  group: 'range' | 'timbre' | 'robustness' | 'rejection'
  /** Expected f0 in Hz, or null when the detector should report nothing. */
  expected: number | null
  /** Allowed absolute error in cents. Ignored when `expected` is null. */
  toleranceCents: number
  build: (options: SignalOptions) => Float32Array
  why: string
}

export const SELF_TEST_CASES: SelfTestCase[] = [
  // --- Range: does it cover a male voice end to end? ---
  {
    name: 'E2 sine (82.4 Hz)',
    group: 'range',
    expected: midiToFreq(40),
    toleranceCents: 5,
    build: (o) => sine(midiToFreq(40), o),
    why: 'Bottom of a typical male range. Long lag, so the comparison window has to be wide enough.',
  },
  {
    name: 'A2 sine (110 Hz)',
    group: 'range',
    expected: midiToFreq(45),
    toleranceCents: 5,
    build: (o) => sine(midiToFreq(45), o),
    why: 'Comfortable low chest voice.',
  },
  {
    name: 'A3 sine (220 Hz)',
    group: 'range',
    expected: midiToFreq(57),
    toleranceCents: 5,
    build: (o) => sine(midiToFreq(57), o),
    why: 'Middle of the range. Should be near-exact.',
  },
  {
    name: 'A4 sine (440 Hz)',
    group: 'range',
    expected: midiToFreq(69),
    toleranceCents: 5,
    build: (o) => sine(midiToFreq(69), o),
    why: 'Reference pitch. Short lag, so parabolic interpolation is doing real work.',
  },
  {
    name: 'C5 sine (523 Hz)',
    group: 'range',
    expected: midiToFreq(72),
    toleranceCents: 5,
    build: (o) => sine(midiToFreq(72), o),
    why: 'Top of a comfortable male range; lag quantisation is worst here.',
  },

  // --- Timbre: real voices are not sine waves ---
  {
    name: 'Hum on A2',
    group: 'timbre',
    expected: midiToFreq(45),
    toleranceCents: 5,
    build: (o) => hum(midiToFreq(45), o),
    why: 'Strong fundamental, weak partials. The easiest sound to sing and to detect.',
  },
  {
    name: 'Open vowel on A2',
    group: 'timbre',
    expected: midiToFreq(45),
    toleranceCents: 8,
    build: (o) => openVowel(midiToFreq(45), o),
    why: 'Bright harmonic stack. A naive estimator can lock onto a partial and read an octave high.',
  },
  {
    name: 'Open vowel on D3',
    group: 'timbre',
    expected: midiToFreq(50),
    toleranceCents: 8,
    build: (o) => openVowel(midiToFreq(50), o),
    why: 'Same trap, different register.',
  },
  {
    name: 'Missing fundamental on A2',
    group: 'timbre',
    expected: midiToFreq(45),
    toleranceCents: 20,
    build: (o) => missingFundamental(midiToFreq(45), o),
    why: 'Harmonics 2-5 with no f0 at all — the classic octave-error trap.',
  },

  // --- Robustness: the messy reality of a phone mic in a room ---
  {
    name: 'A2 with vibrato (+/-40c, 5.5 Hz)',
    group: 'robustness',
    expected: midiToFreq(45),
    toleranceCents: 50,
    build: (o) => withVibrato(midiToFreq(45), 40, 5.5, o),
    why:
      'A 4096-sample window is ~85 ms; one vibrato cycle is ~182 ms. Less than half a cycle fits, ' +
      'so the estimate legitimately sits anywhere inside the +/-40c excursion. This checks it tracks ' +
      'the excursion smoothly rather than breaking up or jumping octave — averaging it to the centre ' +
      'is the display smoothing’s job, not the detector’s.',
  },
  {
    name: 'A2 hum at 20 dB SNR',
    group: 'robustness',
    expected: midiToFreq(45),
    toleranceCents: 10,
    build: (o) => addNoise(hum(midiToFreq(45), o), 20),
    why: 'Room noise and mic hiss.',
  },
  {
    name: 'A2 hum at 10 dB SNR',
    group: 'robustness',
    expected: midiToFreq(45),
    toleranceCents: 20,
    build: (o) => addNoise(hum(midiToFreq(45), o), 10),
    why: 'Genuinely noisy conditions. Degrading is fine; reporting the wrong octave is not.',
  },
  {
    name: 'A2 hum with DC offset',
    group: 'robustness',
    expected: midiToFreq(45),
    toleranceCents: 5,
    build: (o) => withDcOffset(hum(midiToFreq(45), o), 0.2),
    why: 'Some mic front-ends carry a standing offset; it must be removed before analysis.',
  },
  {
    name: 'Quiet A2 hum (-34 dBFS)',
    group: 'robustness',
    expected: midiToFreq(45),
    toleranceCents: 5,
    build: (o) => hum(midiToFreq(45), { ...o, amplitude: 0.02 }),
    why: 'Soft singing must still register, or the level gate is set too high to be usable.',
  },
  {
    name: 'Glide G2 to C3',
    group: 'robustness',
    expected: midiToFreq(45.5),
    toleranceCents: 250,
    build: (o) => glide(midiToFreq(43), midiToFreq(48), o),
    why: 'A siren is not stationary. Loose tolerance — this only checks it lands inside the swept span.',
  },

  // --- Rejection: silence and noise must report nothing ---
  {
    name: 'Digital silence',
    group: 'rejection',
    expected: null,
    toleranceCents: 0,
    build: (o) => silence(o.length),
    why: 'The level gate must fire. Anything else means a confident readout with no input.',
  },
  {
    name: 'Room-level hiss (-46 dBFS)',
    group: 'rejection',
    expected: null,
    toleranceCents: 0,
    build: (o) => noise({ ...o, amplitude: 0.005, seed: 7 }),
    why: 'Quiet broadband noise is below the gate.',
  },
  {
    name: 'Loud white noise',
    group: 'rejection',
    expected: null,
    toleranceCents: 0,
    build: (o) => noise({ ...o, amplitude: 0.3, seed: 3 }),
    why: 'Loud but aperiodic. The clarity gate has to catch this, not the level gate.',
  },
]

export interface SelfTestResult {
  testCase: SelfTestCase
  pass: boolean
  measuredFreq: number | null
  errorCents: number | null
  clarity: number
  rmsDb: number
  detail: string
}

export interface SelfTestConfig {
  sampleRate?: number
  bufferSize?: number
  rmsGate?: number
  clarityGate?: number
}

export function runSelfTest(config: SelfTestConfig = {}): SelfTestResult[] {
  const { sampleRate = 48000, bufferSize = 4096, rmsGate = 0.003, clarityGate = 0.6 } = config
  const detector = new PitchDetector(sampleRate, bufferSize)

  return SELF_TEST_CASES.map((testCase) => {
    const signal = testCase.build({ sampleRate, length: bufferSize })
    const result = detector.detect(signal, rmsGate, clarityGate)

    if (testCase.expected === null) {
      const pass = result.freq === null
      return {
        testCase,
        pass,
        measuredFreq: result.freq,
        errorCents: null,
        clarity: result.clarity,
        rmsDb: result.rmsDb,
        detail: pass
          ? 'correctly reported nothing'
          : `reported ${result.freq!.toFixed(1)} Hz at clarity ${result.clarity.toFixed(2)}`,
      }
    }

    if (result.freq === null) {
      return {
        testCase,
        pass: false,
        measuredFreq: null,
        errorCents: null,
        clarity: result.clarity,
        rmsDb: result.rmsDb,
        detail: `no pitch detected (clarity ${result.clarity.toFixed(2)})`,
      }
    }

    const errorCents = (freqToMidi(result.freq) - freqToMidi(testCase.expected)) * 100
    const pass = Math.abs(errorCents) <= testCase.toleranceCents
    return {
      testCase,
      pass,
      measuredFreq: result.freq,
      errorCents,
      clarity: result.clarity,
      rmsDb: result.rmsDb,
      detail: `${result.freq.toFixed(1)} Hz, ${errorCents >= 0 ? '+' : ''}${errorCents.toFixed(1)}c (tol +/-${testCase.toleranceCents}c)`,
    }
  })
}
