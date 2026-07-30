import { describe, expect, it } from 'vitest'
import { centsBetween, describeMidi, freqToMidi, midiToFreq, parseNoteName } from './notes'

describe('freq <-> midi', () => {
  it('anchors A4 at 440 Hz', () => {
    expect(freqToMidi(440)).toBeCloseTo(69, 10)
    expect(midiToFreq(69)).toBeCloseTo(440, 10)
  })

  it('treats an octave as 12 semitones', () => {
    expect(freqToMidi(880)).toBeCloseTo(81, 10)
    expect(freqToMidi(220)).toBeCloseTo(57, 10)
  })

  it('round-trips across the vocal range', () => {
    for (let midi = 36; midi <= 84; midi += 0.25) {
      expect(freqToMidi(midiToFreq(midi))).toBeCloseTo(midi, 8)
    }
  })

  it('honours an alternate reference pitch', () => {
    expect(freqToMidi(432, 432)).toBeCloseTo(69, 10)
  })

  it('measures cents as hundredths of a semitone', () => {
    expect(centsBetween(69, 70)).toBeCloseTo(100, 10)
    expect(centsBetween(69, 68.5)).toBeCloseTo(-50, 10)
  })
})

describe('describeMidi', () => {
  it('names the standard reference', () => {
    const readout = describeMidi(69)
    expect(readout.label).toBe('A4')
    expect(readout.cents).toBeCloseTo(0, 8)
  })

  it('names middle C as C4', () => {
    expect(describeMidi(60).label).toBe('C4')
  })

  it('reports signed deviation from the nearest semitone', () => {
    expect(describeMidi(69.25).cents).toBeCloseTo(25, 8)
    expect(describeMidi(68.75).cents).toBeCloseTo(-25, 8)
  })

  it('keeps deviation within +/-50 cents when unpinned', () => {
    for (let midi = 40; midi <= 80; midi += 0.13) {
      expect(Math.abs(describeMidi(midi).cents)).toBeLessThanOrEqual(50.0001)
    }
  })

  it('can exceed 50 cents when pinned, so hysteresis reads honestly', () => {
    const readout = describeMidi(57.61, 57)
    expect(readout.label).toBe('A3')
    expect(readout.cents).toBeCloseTo(61, 6)
  })

  it('handles low octaves without sign errors', () => {
    expect(describeMidi(24).label).toBe('C1')
    expect(describeMidi(12).label).toBe('C0')
    expect(describeMidi(0).label).toBe('C-1')
  })
})

describe('parseNoteName', () => {
  it('parses naturals, sharps and flats', () => {
    expect(parseNoteName('A4')).toBe(69)
    expect(parseNoteName('C4')).toBe(60)
    expect(parseNoteName('C#3')).toBe(49)
    expect(parseNoteName('Eb2')).toBe(39)
    expect(parseNoteName('e2')).toBe(40)
  })

  it('round-trips against describeMidi', () => {
    for (let midi = 36; midi <= 84; midi++) {
      expect(parseNoteName(describeMidi(midi).label)).toBe(midi)
    }
  })

  it('rejects nonsense', () => {
    expect(parseNoteName('H4')).toBeNull()
    expect(parseNoteName('A')).toBeNull()
    expect(parseNoteName('')).toBeNull()
  })
})
