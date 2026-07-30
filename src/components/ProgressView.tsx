/**
 * Session history.
 *
 * This is the screen that keeps the app in use. Pitch training takes months, the
 * week-to-week change is too small to feel, and without a record you have no way
 * to tell progress from a good day. A tool that forgets every session cannot show
 * you that you are getting better, and "am I getting better" is the only question
 * that sustains daily practice.
 *
 * Deliberately plain: four numbers over time, drawn as sparklines, with a stated
 * direction for each so "lower is better" never has to be guessed.
 */

import { useMemo } from 'react'
import type { SessionRecord } from '../storage/store'

interface Props {
  history: SessionRecord[]
  onClear: () => void
}

type Metric = {
  key: string
  label: string
  hint: string
  /** Lower values are better. */
  lowerIsBetter: boolean
  value: (record: SessionRecord) => number | null
  format: (value: number) => string
}

const METRICS: Metric[] = [
  {
    key: 'accuracy',
    label: 'Average error',
    hint: 'How far off you settle, in cents. Lower is better.',
    lowerIsBetter: true,
    value: (r) => r.summary.meanAbsSettledCents,
    format: (v) => `${Math.round(v)}c`,
  },
  {
    key: 'lock',
    label: 'Time to find the note',
    hint: 'Seconds until your voice lands in tolerance. Lower is better.',
    lowerIsBetter: true,
    value: (r) => r.summary.meanTimeToLockSeconds,
    format: (v) => `${v.toFixed(1)}s`,
  },
  {
    key: 'steady',
    label: 'Steadiness',
    hint: 'Wobble once on the note, in cents. Lower is steadier.',
    lowerIsBetter: true,
    value: (r) => r.summary.meanSteadinessCents,
    format: (v) => `${Math.round(v)}c`,
  },
  {
    key: 'held',
    label: 'Held on target',
    hint: 'Share of notes reached and kept. Higher is better.',
    lowerIsBetter: false,
    value: (r) => (r.summary.scored > 0 ? r.summary.heldCount / r.summary.scored : null),
    format: (v) => `${Math.round(v * 100)}%`,
  },
]

/** Inline sparkline. Small enough that an SVG per metric costs nothing. */
function Sparkline({ values, lowerIsBetter }: { values: number[]; lowerIsBetter: boolean }) {
  if (values.length < 2) return <span className="muted small">needs 2+ sessions</span>

  const width = 120
  const height = 30
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const points = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width
      const y = height - ((value - min) / span) * height
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  const first = values[0]
  const last = values[values.length - 1]
  const improved = lowerIsBetter ? last < first : last > first

  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline
        points={points}
        fill="none"
        strokeWidth="2"
        stroke={improved ? 'var(--good)' : 'var(--muted)'}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

export function ProgressView({ history, onClear }: Props) {
  const sessions = useMemo(() => history.filter((r) => r.summary.scored > 0), [history])

  if (sessions.length === 0) {
    return (
      <div className="progress">
        <h2>Progress</h2>
        <p className="muted">
          No completed sessions yet. Finish a practice session and the numbers worth watching will appear here.
        </p>
        <p className="muted small">
          Short and frequent beats long and occasional: 10–15 minutes daily does more than 45 minutes twice a
          week, because motor learning consolidates with sleep.
        </p>
      </div>
    )
  }

  const latest = sessions[sessions.length - 1]

  return (
    <div className="progress">
      <h2>Progress</h2>
      <p className="muted small">
        {sessions.length} session{sessions.length === 1 ? '' : 's'}, most recent{' '}
        {new Date(latest.at).toLocaleDateString()} at ±{latest.toleranceCents} cents.
      </p>

      {METRICS.map((metric) => {
        const values = sessions
          .map((record) => metric.value(record))
          .filter((value): value is number => value !== null)
        const current = values.length > 0 ? values[values.length - 1] : null
        const first = values.length > 1 ? values[0] : null
        const delta = current !== null && first !== null ? current - first : null

        return (
          <section key={metric.key} className="metric">
            <div className="metric__head">
              <span className="metric__label">{metric.label}</span>
              <span className="metric__value">{current === null ? '—' : metric.format(current)}</span>
            </div>
            <Sparkline values={values} lowerIsBetter={metric.lowerIsBetter} />
            <p className="metric__hint">{metric.hint}</p>
            {delta !== null && Math.abs(delta) > 0 && (
              <p className="metric__delta">
                {metric.lowerIsBetter === delta < 0 ? 'Improved' : 'Worse'} by{' '}
                {metric.format(Math.abs(delta))} since your first session.
              </p>
            )}
          </section>
        )
      })}

      <section>
        <h2>Recent sessions</h2>
        <ul className="sessionList">
          {sessions
            .slice()
            .reverse()
            .slice(0, 10)
            .map((record) => (
              <li key={record.at}>
                <span>{new Date(record.at).toLocaleString()}</span>
                <span className="muted small">
                  {record.summary.heldCount}/{record.summary.scored} held · ±{record.toleranceCents}c
                  {record.summary.meanAbsSettledCents !== null &&
                    ` · ${Math.round(record.summary.meanAbsSettledCents)}c avg`}
                </span>
              </li>
            ))}
        </ul>
      </section>

      <button className="secondary" onClick={onClear}>
        Clear history
      </button>
    </div>
  )
}
