/**
 * Free pitch monitoring — v0's only practice mode.
 *
 * The whole point of v0 is to prove the chain works end to end on a real phone:
 * secure context, permission, capture, detection, display. So this shows what it
 * knows and nothing more. No scoring, no targets, no reference tones.
 *
 * One deliberate pedagogical choice even at this stage: the big number is the
 * *smoothed* pitch, and the raw per-frame estimate only appears as faint dots on
 * the trace. A twitching needle gets chased, and chasing a needle produces the
 * exact wobble this app is meant to cure.
 */

import type { EngineFrame } from '../hooks/usePitchEngine'

const TOLERANCE_CENTS = 25

interface Props {
  frame: EngineFrame
  running: boolean
}

export function TunerView({ frame, running }: Props) {
  const readout = frame.readout
  const cents = readout?.cents ?? 0
  const inTune = readout !== null && Math.abs(cents) <= TOLERANCE_CENTS
  // Clamp so a pinned note past the boundary cannot push the needle off-scale.
  const needle = Math.max(-60, Math.min(60, cents))

  return (
    <div className="tuner">
      <div className={`note ${readout ? '' : 'note--idle'}`}>
        {readout ? (
          <>
            <span className="note__name">{readout.name}</span>
            <span className="note__octave">{readout.octave}</span>
          </>
        ) : (
          <span className="note__name note__name--placeholder">{running ? '—' : '·'}</span>
        )}
      </div>

      <div className={`cents ${readout ? (inTune ? 'cents--good' : '') : 'cents--idle'}`}>
        {readout ? `${cents >= 0 ? '+' : '−'}${Math.abs(cents).toFixed(0)} cents` : 'no pitch detected'}
      </div>

      <div className="meter" role="img" aria-label={readout ? `${Math.round(cents)} cents` : 'no pitch'}>
        <div className="meter__tolerance" style={{ left: `${50 - (TOLERANCE_CENTS / 120) * 100}%`, width: `${(TOLERANCE_CENTS / 60) * 100}%` }} />
        <div className="meter__centre" />
        {readout && (
          <div
            className={`meter__needle ${inTune ? 'meter__needle--good' : ''}`}
            style={{ left: `${50 + (needle / 120) * 100}%` }}
          />
        )}
        <span className="meter__label meter__label--left">flat</span>
        <span className="meter__label meter__label--right">sharp</span>
      </div>
    </div>
  )
}

/** Rendered below the trace, so the live readout stays above the fold. */
export function TunerHints() {
  return (
    <div className="hints">
      <p>
        Hum on <strong>m</strong> or an <strong>oo</strong> vowel at a comfortable volume. Both give a strong,
        clean fundamental — easiest to sing without pressing, and easiest for the detector to lock onto.
      </p>
      <p>
        Keep one ear uncovered. Fully sealed earbuds make your own voice sound louder and boomier inside your
        head, and people reliably mistune when that happens.
      </p>
    </div>
  )
}
