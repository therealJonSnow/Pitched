/**
 * Reference tones, generated locally with OscillatorNode. No audio files.
 *
 * Two deliberate choices:
 *
 * 1. **Not a pure sine.** A bare sine is surprisingly hard to match — it has no
 *    harmonic structure to anchor to, and its octave can be genuinely ambiguous.
 *    Adding quiet 2nd and 3rd harmonics gives the ear something to lock onto and
 *    makes it behave more like a voice.
 *
 * 2. **Envelopes on everything.** Starting or stopping a gain node at full
 *    amplitude produces an audible click, which on a phone speaker sounds like a
 *    fault. Short attack and release ramps cost nothing and remove it.
 *
 * A note on why practice is sequential (tone plays, stops, *then* you sing)
 * rather than a sustained drone underneath the voice: the browser's echo
 * cancellation is switched off, because leaving it on wrecks pitch detection. So
 * anything coming out of the phone speaker goes straight back into the
 * microphone. A drone playing during the attempt would be detected as if it were
 * the singer — the app would report a perfect match from someone sitting in
 * silence. Sequential is both honest and better training: it forces you to hold
 * the pitch in your head instead of chasing a tone that is already sounding.
 */

const ATTACK_SECONDS = 0.015
const RELEASE_SECONDS = 0.08
/** Relative amplitudes of harmonics 1..3. Enough colour to be matchable. */
const HARMONIC_GAINS = [1, 0.18, 0.07]

export interface TonePlayer {
  /** Play a note for `seconds`. Resolves when the sound has finished. */
  play(midi: number, seconds: number): Promise<void>
  /** Glide between two notes over `seconds`. Resolves when finished. */
  glide(fromMidi: number, toMidi: number, seconds: number): Promise<void>
  /** Cut anything currently sounding, with a short fade to avoid a click. */
  stop(): void
  setVolume(value: number): void
  readonly volume: number
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12)
}

export function createTonePlayer(context: AudioContext, initialVolume = 0.25): TonePlayer {
  const master = context.createGain()
  master.gain.value = initialVolume
  master.connect(context.destination)

  let active: { oscillators: OscillatorNode[]; gain: GainNode } | null = null
  let volume = initialVolume

  const stop = () => {
    if (!active) return
    const { oscillators, gain } = active
    active = null
    const now = context.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setValueAtTime(gain.gain.value, now)
    gain.gain.linearRampToValueAtTime(0, now + RELEASE_SECONDS)
    for (const osc of oscillators) {
      try {
        osc.stop(now + RELEASE_SECONDS + 0.01)
      } catch {
        // Already stopped; nothing to do.
      }
    }
  }

  const start = (
    seconds: number,
    schedule: (osc: OscillatorNode, harmonic: number, startTime: number) => void,
  ): Promise<void> => {
    stop()
    const now = context.currentTime
    const gain = context.createGain()
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(1, now + ATTACK_SECONDS)
    gain.gain.setValueAtTime(1, now + Math.max(ATTACK_SECONDS, seconds - RELEASE_SECONDS))
    gain.gain.linearRampToValueAtTime(0, now + seconds)
    gain.connect(master)

    const oscillators: OscillatorNode[] = []
    HARMONIC_GAINS.forEach((harmonicGain, index) => {
      const osc = context.createOscillator()
      osc.type = 'sine'
      const partialGain = context.createGain()
      partialGain.gain.value = harmonicGain
      schedule(osc, index + 1, now)
      osc.connect(partialGain)
      partialGain.connect(gain)
      osc.start(now)
      osc.stop(now + seconds + 0.02)
      oscillators.push(osc)
    })

    active = { oscillators, gain }

    return new Promise((resolve) => {
      const last = oscillators[oscillators.length - 1]
      if (!last) {
        resolve()
        return
      }
      last.onended = () => {
        if (active?.gain === gain) active = null
        resolve()
      }
    })
  }

  return {
    play(midi, seconds) {
      const freq = midiToFreq(midi)
      return start(seconds, (osc, harmonic, startTime) => {
        osc.frequency.setValueAtTime(freq * harmonic, startTime)
      })
    },
    glide(fromMidi, toMidi, seconds) {
      return start(seconds, (osc, harmonic, startTime) => {
        // Exponential in frequency is linear in pitch, which is what a sung
        // siren actually does.
        osc.frequency.setValueAtTime(midiToFreq(fromMidi) * harmonic, startTime)
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(1, midiToFreq(toMidi) * harmonic),
          startTime + seconds,
        )
      })
    },
    stop,
    setVolume(value) {
      volume = Math.max(0, Math.min(1, value))
      master.gain.setTargetAtTime(volume, context.currentTime, 0.02)
    },
    get volume() {
      return volume
    },
  }
}
