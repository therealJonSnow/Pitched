/**
 * Synthetic test signals.
 *
 * These exist because there is no JavaScript console on iOS Safari without a
 * Mac attached. Being able to run the detector against known-answer input, on
 * the actual phone, is the difference between debugging and guessing — and the
 * same generators back the CI unit tests, so a regression that would be invisible
 * to a human squinting at a needle fails the build instead.
 */

export interface SignalOptions {
  sampleRate: number
  length: number
  amplitude?: number
  /** Fixed starting phase in radians. Keeps generated signals deterministic. */
  phase?: number
}

export function sine(freq: number, options: SignalOptions): Float32Array {
  const { sampleRate, length, amplitude = 0.3, phase = 0 } = options
  const out = new Float32Array(length)
  const step = (2 * Math.PI * freq) / sampleRate
  for (let i = 0; i < length; i++) out[i] = amplitude * Math.sin(phase + step * i)
  return out
}

/**
 * A harmonic stack. `amps[k]` is the amplitude of harmonic k+1.
 * Rough stand-ins for real vocal timbres, normalised so total amplitude is
 * comparable across presets.
 */
export function harmonicStack(freq: number, amps: number[], options: SignalOptions): Float32Array {
  const { sampleRate, length, amplitude = 0.3, phase = 0 } = options
  const out = new Float32Array(length)
  const total = amps.reduce((sum, a) => sum + Math.abs(a), 0) || 1
  for (let h = 0; h < amps.length; h++) {
    const partial = freq * (h + 1)
    if (partial >= sampleRate / 2) continue
    const step = (2 * Math.PI * partial) / sampleRate
    const gain = (amplitude * amps[h]) / total
    for (let i = 0; i < length; i++) out[i] += gain * Math.sin(phase * (h + 1) + step * i)
  }
  return out
}

/** Closed-mouth hum: strong fundamental, weak upper partials. */
export function hum(freq: number, options: SignalOptions): Float32Array {
  return harmonicStack(freq, [1, 0.25, 0.08, 0.02], options)
}

/** Open vowel: much more energy above the fundamental. */
export function openVowel(freq: number, options: SignalOptions): Float32Array {
  return harmonicStack(freq, [1, 0.8, 0.65, 0.5, 0.35, 0.2], options)
}

/**
 * Harmonics 2..5 with no fundamental at all — the classic octave-error trap.
 * A phone speaker or a thin mic can genuinely roll off a low fundamental like
 * this, and a naive estimator will confidently report 2x the true pitch.
 */
export function missingFundamental(freq: number, options: SignalOptions): Float32Array {
  return harmonicStack(freq, [0, 1, 0.7, 0.5, 0.3], options)
}

/** Sinusoidal frequency modulation, i.e. vibrato. Depth in cents, rate in Hz. */
export function withVibrato(
  freq: number,
  depthCents: number,
  rateHz: number,
  options: SignalOptions,
): Float32Array {
  const { sampleRate, length, amplitude = 0.3 } = options
  const out = new Float32Array(length)
  let phase = 0
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    const ratio = Math.pow(2, (depthCents / 1200) * Math.sin(2 * Math.PI * rateHz * t))
    phase += (2 * Math.PI * freq * ratio) / sampleRate
    out[i] = amplitude * Math.sin(phase)
  }
  return out
}

/** Linear-in-pitch glide from `fromFreq` to `toFreq` across the whole buffer. */
export function glide(fromFreq: number, toFreq: number, options: SignalOptions): Float32Array {
  const { sampleRate, length, amplitude = 0.3 } = options
  const out = new Float32Array(length)
  const fromMidi = Math.log2(fromFreq)
  const toMidi = Math.log2(toFreq)
  let phase = 0
  for (let i = 0; i < length; i++) {
    const progress = length > 1 ? i / (length - 1) : 0
    const freq = Math.pow(2, fromMidi + (toMidi - fromMidi) * progress)
    phase += (2 * Math.PI * freq) / sampleRate
    out[i] = amplitude * Math.sin(phase)
  }
  return out
}

/** Deterministic pseudo-random noise. Seeded so tests never flake. */
export function noise(options: SignalOptions & { seed?: number }): Float32Array {
  const { length, amplitude = 0.3, seed = 1 } = options
  const out = new Float32Array(length)
  let state = seed >>> 0 || 1
  for (let i = 0; i < length; i++) {
    // xorshift32
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    out[i] = amplitude * ((state / 0xffffffff) * 2 - 1)
  }
  return out
}

/** Mix noise into a signal at a given signal-to-noise ratio in dB. */
export function addNoise(signal: Float32Array, snrDb: number, seed = 1): Float32Array {
  let energy = 0
  for (let i = 0; i < signal.length; i++) energy += signal[i] * signal[i]
  const signalRms = Math.sqrt(energy / signal.length)
  const noiseRms = signalRms / Math.pow(10, snrDb / 20)
  const n = noise({ sampleRate: 1, length: signal.length, amplitude: 1, seed })
  let noiseEnergy = 0
  for (let i = 0; i < n.length; i++) noiseEnergy += n[i] * n[i]
  const scale = noiseRms / (Math.sqrt(noiseEnergy / n.length) || 1)
  const out = new Float32Array(signal.length)
  for (let i = 0; i < signal.length; i++) out[i] = signal[i] + n[i] * scale
  return out
}

export function silence(length: number): Float32Array {
  return new Float32Array(length)
}

/** Add a constant DC offset, which some cheap mic front-ends really do. */
export function withDcOffset(signal: Float32Array, offset: number): Float32Array {
  const out = new Float32Array(signal.length)
  for (let i = 0; i < signal.length; i++) out[i] = signal[i] + offset
  return out
}
