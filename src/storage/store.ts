/**
 * localStorage persistence.
 *
 * Two reasons this exists, and the first one is the practical one: gate settings
 * tuned to a specific room and phone were being thrown away on every page load,
 * so every session started with fiddling. Anything the user adjusts is now
 * remembered.
 *
 * The second is that a training tool without history cannot show improvement, and
 * visible improvement is the only thing that sustains daily practice over the
 * months this takes. A pitch meter that forgets every session is a toy.
 *
 * Everything is defensive: a corrupt or half-written record must degrade to
 * defaults rather than throwing on boot, because a white screen on a phone with
 * no console is close to unrecoverable.
 */

import type { VocalRange } from '../practice/session'
import { DEFAULT_TOLERANCE_CENTS, isPlausibleRange } from '../practice/session'
import type { SessionSummary } from '../practice/scoring'

const PREFIX = 'pitched.v1.'
const KEY_SETTINGS = `${PREFIX}settings`
const KEY_PROFILE = `${PREFIX}profile`
const KEY_HISTORY = `${PREFIX}history`

const MAX_HISTORY = 200

export interface StoredSettings {
  rmsGate: number
  clarityGate: number
  octaveCorrection: boolean
  smoothing: boolean
  toneVolume: number
  /** Reveal the score only after the attempt, rather than live. */
  blindMode: boolean
}

export const DEFAULT_STORED_SETTINGS: StoredSettings = {
  rmsGate: 0.003,
  clarityGate: 0.6,
  octaveCorrection: true,
  smoothing: true,
  toneVolume: 0.25,
  blindMode: true,
}

export interface Profile {
  range: VocalRange | null
  toleranceCents: number
  /** Discrimination threshold in cents, once the ear test has been taken. */
  discriminationCents: number | null
  discriminationTakenAt: number | null
}

export const DEFAULT_PROFILE: Profile = {
  range: null,
  toleranceCents: DEFAULT_TOLERANCE_CENTS,
  discriminationCents: null,
  discriminationTakenAt: null,
}

export interface SessionRecord {
  at: number
  toleranceCents: number
  summary: SessionSummary
}

function read<T>(key: string, fallback: T, validate: (value: unknown) => T | null): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const parsed: unknown = JSON.parse(raw)
    const validated = validate(parsed)
    return validated ?? fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private browsing or a full quota. Losing persistence is survivable;
    // throwing here would not be.
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const num = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback

export function loadSettings(): StoredSettings {
  return read(KEY_SETTINGS, DEFAULT_STORED_SETTINGS, (value) => {
    if (!isRecord(value)) return null
    const d = DEFAULT_STORED_SETTINGS
    return {
      rmsGate: num(value.rmsGate, d.rmsGate, 0.0001, 0.2),
      clarityGate: num(value.clarityGate, d.clarityGate, 0.05, 0.99),
      octaveCorrection: bool(value.octaveCorrection, d.octaveCorrection),
      smoothing: bool(value.smoothing, d.smoothing),
      toneVolume: num(value.toneVolume, d.toneVolume, 0, 1),
      blindMode: bool(value.blindMode, d.blindMode),
    }
  })
}

export function saveSettings(settings: StoredSettings): void {
  write(KEY_SETTINGS, settings)
}

export function loadProfile(): Profile {
  return read(KEY_PROFILE, DEFAULT_PROFILE, (value) => {
    if (!isRecord(value)) return null
    let range: VocalRange | null = null
    if (isRecord(value.range)) {
      const candidate: VocalRange = {
        lowMidi: num(value.range.lowMidi, 0, 0, 127),
        highMidi: num(value.range.highMidi, 0, 0, 127),
        measuredAt: num(value.range.measuredAt, 0, 0, Number.MAX_SAFE_INTEGER),
      }
      // Reject an implausible stored range rather than generating unusable
      // targets from it for weeks.
      if (isPlausibleRange(candidate)) range = candidate
    }
    return {
      range,
      toleranceCents: num(value.toleranceCents, DEFAULT_TOLERANCE_CENTS, 5, 100),
      discriminationCents:
        typeof value.discriminationCents === 'number' && Number.isFinite(value.discriminationCents)
          ? Math.min(1000, Math.max(1, value.discriminationCents))
          : null,
      discriminationTakenAt:
        typeof value.discriminationTakenAt === 'number' ? value.discriminationTakenAt : null,
    }
  })
}

export function saveProfile(profile: Profile): void {
  write(KEY_PROFILE, profile)
}

export function loadHistory(): SessionRecord[] {
  return read(KEY_HISTORY, [], (value) => {
    if (!Array.isArray(value)) return null
    return value.filter(
      (entry): entry is SessionRecord =>
        isRecord(entry) && typeof entry.at === 'number' && isRecord(entry.summary),
    )
  })
}

export function appendSession(record: SessionRecord): SessionRecord[] {
  const history = [...loadHistory(), record].slice(-MAX_HISTORY)
  write(KEY_HISTORY, history)
  return history
}

export function clearHistory(): void {
  write(KEY_HISTORY, [])
}

/** Wipe everything. Exposed in Debug so a bad calibration is recoverable on-device. */
export function resetAll(): void {
  for (const key of [KEY_SETTINGS, KEY_PROFILE, KEY_HISTORY]) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Nothing useful to do.
    }
  }
}
