/**
 * Anti-aliased decimation.
 *
 * Why bother: YIN's difference function is O(lags x window). At a native 48 kHz
 * with a 4096-sample buffer that is roughly 2.5M multiply-adds per frame, sixty
 * times a second — enough to visibly heat a phone. The human singing voice has
 * no f0 above ~1.1 kHz, so we can throw away most of the bandwidth first and cut
 * the work by an order of magnitude.
 *
 * Decimating naively (just taking every Nth sample) would alias the voice's
 * upper harmonics down into the f0 search range, which is precisely the kind of
 * spurious periodicity that causes octave errors. So we low-pass first.
 */

/** Lowest decimated rate we will accept. Bounds high-note lag quantisation. */
export const MIN_DECIMATED_RATE = 16000

export interface Decimator {
  factor: number
  rate: number
  taps: Float32Array
  /** Number of output samples this decimator will produce for `inputLength`. */
  outputLength(inputLength: number): number
}

/** Largest integer factor that keeps the decimated rate at or above the floor. */
export function decimationFactor(sampleRate: number): number {
  return Math.max(1, Math.floor(sampleRate / MIN_DECIMATED_RATE))
}

function sinc(x: number): number {
  if (x === 0) return 1
  const pix = Math.PI * x
  return Math.sin(pix) / pix
}

/**
 * Hamming-windowed sinc low-pass, cutoff at 90% of the decimated Nyquist.
 * Tap count scales with the factor so the transition band stays sharp enough
 * that nothing meaningful folds back into the search range.
 */
export function createDecimator(sampleRate: number): Decimator {
  const factor = decimationFactor(sampleRate)
  const rate = sampleRate / factor

  if (factor === 1) {
    const taps = new Float32Array([1])
    return { factor, rate, taps, outputLength: (n) => n }
  }

  const tapCount = 8 * factor + 1
  const mid = (tapCount - 1) / 2
  const cutoff = 0.45 / factor // cycles per input sample
  const taps = new Float32Array(tapCount)
  let sum = 0
  for (let i = 0; i < tapCount; i++) {
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (tapCount - 1))
    const value = 2 * cutoff * sinc(2 * cutoff * (i - mid)) * window
    taps[i] = value
    sum += value
  }
  // Normalise to unity DC gain so RMS and level gates stay comparable.
  for (let i = 0; i < tapCount; i++) taps[i] /= sum

  return {
    factor,
    rate,
    taps,
    outputLength: (n) => Math.max(0, Math.floor((n - tapCount) / factor) + 1),
  }
}

/**
 * Filter and downsample `input` into `output`.
 * Returns the number of samples written. Introduces a constant group delay of
 * half the tap count, which is irrelevant for periodicity estimation.
 */
export function decimate(d: Decimator, input: Float32Array, output: Float32Array): number {
  if (d.factor === 1) {
    const n = Math.min(input.length, output.length)
    output.set(input.subarray(0, n))
    return n
  }
  const taps = d.taps
  const tapCount = taps.length
  const limit = Math.min(output.length, d.outputLength(input.length))
  for (let k = 0; k < limit; k++) {
    const start = k * d.factor
    let acc = 0
    for (let i = 0; i < tapCount; i++) acc += taps[i] * input[start + i]
    output[k] = acc
  }
  return limit
}
