/**
 * Post-processing between the raw detector and anything a human looks at.
 *
 * A raw frame-by-frame pitch readout is jittery, and a jittery needle is worse
 * than no needle: the singer chases it, and chasing produces exactly the wobble
 * this app is meant to fix. So the display value is deliberately smoothed, while
 * the raw value stays available for the trace and the debug panel.
 *
 * Order matters. Median first (kills single-frame octave jumps outright), then
 * octave continuity, then the exponential average, then name hysteresis.
 */

export class MedianFilter {
  private readonly buffer: number[] = []
  private readonly scratch: number[] = []

  constructor(private readonly size: number) {}

  push(value: number): number {
    this.buffer.push(value)
    if (this.buffer.length > this.size) this.buffer.shift()
    this.scratch.length = 0
    for (const v of this.buffer) this.scratch.push(v)
    this.scratch.sort((a, b) => a - b)
    const mid = this.scratch.length >> 1
    return this.scratch.length % 2 === 1
      ? this.scratch[mid]
      : (this.scratch[mid - 1] + this.scratch[mid]) / 2
  }

  reset(): void {
    this.buffer.length = 0
  }

  get filled(): boolean {
    return this.buffer.length >= this.size
  }
}

/**
 * Snap an estimate to whichever octave sits closest to a recent reference.
 *
 * Only fires when the candidate is nearer a shifted octave than it is to the
 * reference, so it cannot drag a genuine pitch around — and a real sung glide
 * moves continuously, never a clean 12 semitones between two frames, so sirens
 * are safe. Off by default in the UI is not offered: it is on, with a debug
 * toggle, because seeing it engage is how you learn whether the detector is
 * struggling.
 */
export function correctOctave(candidateMidi: number, referenceMidi: number | null): number {
  if (referenceMidi === null) return candidateMidi
  let best = candidateMidi
  let bestDistance = Math.abs(candidateMidi - referenceMidi)
  for (const shift of [-24, -12, 12, 24]) {
    const shifted = candidateMidi + shift
    const distance = Math.abs(shifted - referenceMidi)
    if (distance < bestDistance - 1) {
      best = shifted
      bestDistance = distance
    }
  }
  return best
}

/**
 * Frame-rate-independent exponential moving average.
 *
 * Parameterised by time constant rather than a raw alpha so the smoothing feels
 * identical whether the render loop is running at 60 fps or has dropped to 30.
 */
export class Ema {
  private value: number | null = null

  constructor(private readonly timeConstantSeconds: number) {}

  push(next: number, dtSeconds: number): number {
    if (this.value === null || dtSeconds <= 0) {
      this.value = next
      return next
    }
    const alpha = 1 - Math.exp(-dtSeconds / this.timeConstantSeconds)
    this.value += alpha * (next - this.value)
    return this.value
  }

  reset(): void {
    this.value = null
  }

  get current(): number | null {
    return this.value
  }
}

/**
 * Sticky nearest-semitone selection.
 *
 * Plain rounding flips the note name the instant you cross 50 cents, so sitting
 * on a boundary strobes between "B3 +49" and "C4 -49" — same pitch, two
 * different-looking answers. Requiring a little extra travel before switching
 * makes the readout honest about what it is telling you.
 */
export class NoteLatch {
  private pinned: number | null = null

  constructor(private readonly margin = 0.08) {}

  /** @returns the semitone (MIDI integer) to measure the deviation against. */
  update(midi: number): number {
    if (this.pinned === null) {
      this.pinned = Math.round(midi)
      return this.pinned
    }
    if (Math.abs(midi - this.pinned) > 0.5 + this.margin) {
      this.pinned = Math.round(midi)
    }
    return this.pinned
  }

  reset(): void {
    this.pinned = null
  }
}
