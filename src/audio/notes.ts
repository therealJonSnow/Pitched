/**
 * Frequency <-> MIDI <-> note-name conversion.
 *
 * Everything downstream of the detector works in *fractional MIDI numbers*
 * rather than Hz. Pitch is perceived logarithmically, so a linear scale in MIDI
 * is a linear scale in perceived pitch — which means averaging, medians, and
 * tolerance bands all behave sensibly. Averaging in Hz does not.
 */

export const DEFAULT_A4 = 440

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

export interface NoteReadout {
  /** Fractional MIDI number, e.g. 69.25 */
  midi: number
  /** Nearest equal-tempered semitone, e.g. 69 */
  nearestMidi: number
  /** Name of the nearest semitone, e.g. "A" */
  name: string
  /** Scientific-pitch octave of the nearest semitone, e.g. 4 for A4 */
  octave: number
  /** "A4" */
  label: string
  /** Signed deviation from the nearest semitone, -50..+50 */
  cents: number
}

export function freqToMidi(freq: number, a4 = DEFAULT_A4): number {
  return 69 + 12 * Math.log2(freq / a4)
}

export function midiToFreq(midi: number, a4 = DEFAULT_A4): number {
  return a4 * Math.pow(2, (midi - 69) / 12)
}

/** Signed distance in cents from `from` to `to`, both fractional MIDI. */
export function centsBetween(from: number, to: number): number {
  return (to - from) * 100
}

/**
 * Describe a fractional MIDI value.
 *
 * `pinnedMidi` overrides which semitone we measure against. That is what makes
 * hysteresis possible: the UI can keep reporting "you are 61 cents sharp of A3"
 * instead of flipping to "39 cents flat of A#3" the instant you cross the
 * boundary. A readout that strobes between two names teaches nothing.
 */
export function describeMidi(midi: number, pinnedMidi?: number): NoteReadout {
  const nearestMidi = pinnedMidi ?? Math.round(midi)
  const index = ((Math.round(nearestMidi) % 12) + 12) % 12
  const name = NOTE_NAMES[index]
  const octave = Math.floor(Math.round(nearestMidi) / 12) - 1
  return {
    midi,
    nearestMidi,
    name,
    octave,
    label: `${name}${octave}`,
    cents: (midi - nearestMidi) * 100,
  }
}

export function describeFreq(freq: number, a4 = DEFAULT_A4): NoteReadout {
  return describeMidi(freqToMidi(freq, a4))
}

/** Parse "A4", "C#3", "Eb2" into a MIDI number. Returns null if unparseable. */
export function parseNoteName(input: string): number | null {
  const match = /^([A-Ga-g])([#b♯♭]?)(-?\d+)$/.exec(input.trim())
  if (!match) return null
  const [, letter, accidental, octaveText] = match
  const base = NOTE_NAMES.indexOf(letter.toUpperCase() as (typeof NOTE_NAMES)[number])
  if (base < 0) return null
  const offset = accidental === '#' || accidental === '♯' ? 1 : accidental === 'b' || accidental === '♭' ? -1 : 0
  return (Number(octaveText) + 1) * 12 + base + offset
}
