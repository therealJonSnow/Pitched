/**
 * YIN fundamental-frequency estimation, tuned for the singing voice.
 *
 * Reference: de Cheveigné & Kawahara (2002), "YIN, a fundamental frequency
 * estimator for speech and music".
 *
 * Four things matter more than the textbook algorithm here, and all four are
 * failure modes I want visible rather than papered over:
 *
 *  1. Octave errors. Plain autocorrelation happily reports half or double the
 *     true f0 on a breathy or harmonically rich voice. YIN's cumulative mean
 *     normalised difference plus the "walk down to the local minimum" absolute
 *     threshold search is specifically what suppresses that.
 *  2. Sub-semitone resolution. Lag is an integer number of samples. At 16 kHz a
 *     523 Hz note sits at lag 30.6, so one sample of error is ~30 cents — useless
 *     for a tuner. Parabolic interpolation of the difference curve recovers it.
 *  3. Unvoiced input. Silence, breath and consonants are aperiodic; without a
 *     level gate and a clarity gate the readout reports confident nonsense.
 *  4. Allocation. This runs 60x/second. Every buffer is preallocated.
 *
 * This module is deliberately pure and DOM-free so it can be unit tested in node
 * and, later, moved into an AudioWorklet without modification.
 */

import { createDecimator, decimate, type Decimator } from './decimate'

export interface DetectorOptions {
  /** Lowest f0 to search for, Hz. Default 60 (below the male vocal floor). */
  minF0?: number
  /** Highest f0 to search for, Hz. Default 1100 (above C6). */
  maxF0?: number
  /** YIN absolute threshold on d'. Lower = stricter. Default 0.15. */
  threshold?: number
}

export interface DetectionResult {
  /** Estimated f0 in Hz, or null when nothing periodic was found. */
  freq: number | null
  /** 1 - d'(tau) at the chosen lag. Roughly "how periodic", 0..1. */
  clarity: number
  /** Linear RMS of the raw input buffer, 0..1. */
  rms: number
  /** RMS in dBFS. -Infinity for digital silence. */
  rmsDb: number
  /** Interpolated lag in decimated samples. 0 when no candidate. */
  tau: number
  /** True when the absolute-threshold search succeeded rather than falling back. */
  thresholdMet: boolean
}

const EMPTY: DetectionResult = {
  freq: null,
  clarity: 0,
  rms: 0,
  rmsDb: -Infinity,
  tau: 0,
  thresholdMet: false,
}

export class PitchDetector {
  readonly sampleRate: number
  readonly bufferSize: number
  readonly threshold: number
  readonly decimator: Decimator
  /** Rate the analysis actually runs at, after decimation. */
  readonly analysisRate: number
  readonly minLag: number
  readonly maxLag: number
  /** Samples of the decimated buffer used as the comparison window. */
  readonly windowSize: number

  private readonly work: Float32Array
  private readonly diff: Float32Array
  private readonly cmnd: Float32Array
  private readonly workLength: number

  constructor(sampleRate: number, bufferSize: number, options: DetectorOptions = {}) {
    const { minF0 = 60, maxF0 = 1100, threshold = 0.15 } = options
    this.sampleRate = sampleRate
    this.bufferSize = bufferSize
    this.threshold = threshold
    this.decimator = createDecimator(sampleRate)
    this.analysisRate = this.decimator.rate

    this.workLength = this.decimator.outputLength(bufferSize)
    this.work = new Float32Array(this.workLength)

    // Cap maxLag at half the decimated buffer so the comparison window never
    // shrinks below the lag it is comparing across — a short window makes d(tau)
    // noisy exactly where low notes live.
    this.maxLag = Math.max(2, Math.min(Math.floor(this.analysisRate / minF0), Math.floor(this.workLength / 2)))
    this.minLag = Math.max(2, Math.floor(this.analysisRate / maxF0))
    this.windowSize = this.workLength - this.maxLag

    this.diff = new Float32Array(this.maxLag + 1)
    this.cmnd = new Float32Array(this.maxLag + 1)
  }

  /** Lowest frequency this detector can actually resolve, given the buffer. */
  get effectiveMinF0(): number {
    return this.analysisRate / this.maxLag
  }

  get effectiveMaxF0(): number {
    return this.analysisRate / this.minLag
  }

  /**
   * @param input Time-domain samples at `sampleRate`, nominally -1..1.
   * @param rmsGate Linear RMS below which we declare unvoiced without analysing.
   * @param clarityGate Minimum clarity to report a frequency at all.
   */
  detect(input: Float32Array, rmsGate = 0.003, clarityGate = 0.6): DetectionResult {
    if (input.length < this.bufferSize || this.windowSize < 32 || this.minLag >= this.maxLag) {
      return { ...EMPTY }
    }

    let energy = 0
    for (let i = 0; i < input.length; i++) energy += input[i] * input[i]
    const rms = Math.sqrt(energy / input.length)
    const rmsDb = rms > 0 ? 20 * Math.log10(rms) : -Infinity

    if (rms < rmsGate) return { ...EMPTY, rms, rmsDb }

    const n = decimate(this.decimator, input, this.work)
    if (n < this.workLength) return { ...EMPTY, rms, rmsDb }

    // Remove DC. A standing offset inflates d(tau) uniformly and drags d' toward
    // 1, which reads as "aperiodic" even on a clean tone.
    let mean = 0
    for (let i = 0; i < n; i++) mean += this.work[i]
    mean /= n
    for (let i = 0; i < n; i++) this.work[i] -= mean

    this.difference()
    this.cumulativeMeanNormalise()

    const { tau, thresholdMet } = this.pickLag()
    if (tau <= 0) return { ...EMPTY, rms, rmsDb }

    const clarity = Math.min(1, Math.max(0, 1 - this.cmnd[tau]))
    if (clarity < clarityGate) {
      return { freq: null, clarity, rms, rmsDb, tau: 0, thresholdMet }
    }

    const refined = this.interpolate(tau)
    const freq = this.analysisRate / refined
    if (!Number.isFinite(freq) || freq < this.effectiveMinF0 * 0.9 || freq > this.effectiveMaxF0 * 1.1) {
      return { freq: null, clarity, rms, rmsDb, tau: 0, thresholdMet }
    }

    return { freq, clarity, rms, rmsDb, tau: refined, thresholdMet }
  }

  /** d(tau) = sum over the window of squared differences at lag tau. */
  private difference(): void {
    const x = this.work
    const w = this.windowSize
    this.diff[0] = 0
    for (let tau = 1; tau <= this.maxLag; tau++) {
      let acc = 0
      for (let i = 0; i < w; i++) {
        const delta = x[i] - x[i + tau]
        acc += delta * delta
      }
      this.diff[tau] = acc
    }
  }

  /**
   * d'(tau) = d(tau) / mean(d(1..tau)).
   *
   * This is the step that earns YIN its octave robustness: dividing by the
   * running mean keeps d'(tau) near 1 for small lags, so a sub-multiple of the
   * true period no longer looks like an equally good answer.
   */
  private cumulativeMeanNormalise(): void {
    this.cmnd[0] = 1
    let running = 0
    for (let tau = 1; tau <= this.maxLag; tau++) {
      running += this.diff[tau]
      this.cmnd[tau] = running === 0 ? 1 : (this.diff[tau] * tau) / running
    }
  }

  /**
   * Absolute-threshold search. Take the *first* lag that dips below the
   * threshold, then walk downhill to the bottom of that dip. Taking the global
   * minimum instead is the classic way to land an octave low, because d' at
   * twice the true period is often marginally smaller.
   */
  private pickLag(): { tau: number; thresholdMet: boolean } {
    for (let tau = this.minLag; tau <= this.maxLag; tau++) {
      if (this.cmnd[tau] < this.threshold) {
        while (tau + 1 <= this.maxLag && this.cmnd[tau + 1] < this.cmnd[tau]) tau++
        return { tau, thresholdMet: true }
      }
    }
    // Nothing convincing. Report the best candidate anyway and let the clarity
    // gate decide — surfacing a weak answer is more debuggable than a null.
    let best = this.minLag
    for (let tau = this.minLag + 1; tau <= this.maxLag; tau++) {
      if (this.cmnd[tau] < this.cmnd[best]) best = tau
    }
    return { tau: best, thresholdMet: false }
  }

  /** Fit a parabola through d'(tau-1..tau+1) and return the vertex. */
  private interpolate(tau: number): number {
    if (tau <= this.minLag || tau >= this.maxLag) return tau
    const prev = this.cmnd[tau - 1]
    const here = this.cmnd[tau]
    const next = this.cmnd[tau + 1]
    const denom = prev - 2 * here + next
    if (Math.abs(denom) < 1e-12) return tau
    const delta = (prev - next) / (2 * denom)
    if (!Number.isFinite(delta) || Math.abs(delta) > 1) return tau
    return tau + delta
  }
}
