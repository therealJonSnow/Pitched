/**
 * The render loop.
 *
 * The important architectural rule here: React state is updated at ~15 Hz for
 * text readouts only. The pitch values themselves live in a mutable ref that the
 * canvas reads directly at full frame rate. Putting a 60 Hz value into React
 * state would re-render the tree sixty times a second and fight the animation
 * loop for the main thread — which is the real reason people reach for "no
 * framework" here. The framework is fine; per-frame setState is not.
 *
 * Practice modes need every frame with its own dt in order to score an attempt
 * honestly, so they install a callback in `sampleSinkRef` rather than trying to
 * observe React state.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { startMic, createWakeLock, MicError, type MicDiagnostics, type MicSession } from '../audio/mic'
import { correctOctave, Ema, MedianFilter, NoteLatch } from '../audio/smoothing'
import { describeMidi, freqToMidi, type NoteReadout } from '../audio/notes'
import { createTonePlayer, type TonePlayer } from '../audio/tone'
import { logError, logInfo } from '../debug/log'
import { loadSettings, saveSettings, type StoredSettings } from '../storage/store'

/** How long the scrolling trace remembers, in seconds. */
export const TRACE_SECONDS = 6
/** Display smoothing time constant. Long enough to stop needle-chasing. */
const DISPLAY_TIME_CONSTANT = 0.18
/** A held pitch older than this is no longer a valid octave reference. */
const REFERENCE_TIMEOUT_MS = 300
/** How long the noise-floor measurement listens for. */
const CALIBRATION_SECONDS = 2

export interface TracePoint {
  at: number
  rawMidi: number | null
  smoothMidi: number | null
  clarity: number
}

export interface EngineFrame {
  midi: number | null
  rawMidi: number | null
  readout: NoteReadout | null
  clarity: number
  rms: number
  rmsDb: number
  fps: number
  octaveCorrected: boolean
  thresholdMet: boolean
}

const IDLE_FRAME: EngineFrame = {
  midi: null,
  rawMidi: null,
  readout: null,
  clarity: 0,
  rms: 0,
  rmsDb: -Infinity,
  fps: 0,
  octaveCorrected: false,
  thresholdMet: false,
}

export type EngineSettings = StoredSettings
export type EngineStatus = 'idle' | 'starting' | 'running' | 'error'

/** Called once per frame while running. Installed by practice modes. */
export type SampleSink = (frame: EngineFrame, dtSeconds: number) => void

export function usePitchEngine() {
  const [status, setStatus] = useState<EngineStatus>('idle')
  const [error, setError] = useState<{ message: string; hint: string } | null>(null)
  const [diagnostics, setDiagnostics] = useState<MicDiagnostics | null>(null)
  // Settings are loaded from storage up front: gates tuned to a particular room
  // and phone are worth keeping, and re-tuning them every session is friction
  // that stops people practising.
  const [settings, setSettings] = useState<EngineSettings>(() => loadSettings())
  const [calibrating, setCalibrating] = useState(false)
  const [tonePlayer, setTonePlayer] = useState<TonePlayer | null>(null)

  const frameRef = useRef<EngineFrame>(IDLE_FRAME)
  const traceRef = useRef<TracePoint[]>([])
  const sampleSinkRef = useRef<SampleSink | null>(null)
  const [displayFrame, setDisplayFrame] = useState<EngineFrame>(IDLE_FRAME)

  const settingsRef = useRef(settings)
  settingsRef.current = settings

  const sessionRef = useRef<MicSession | null>(null)
  const rafRef = useRef<number | null>(null)
  const wakeLockRef = useRef<ReturnType<typeof createWakeLock> | null>(null)
  const tonePlayerRef = useRef<TonePlayer | null>(null)

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  useEffect(() => {
    tonePlayerRef.current?.setVolume(settings.toneVolume)
  }, [settings.toneVolume])

  const stop = useCallback(async () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    tonePlayerRef.current?.stop()
    await wakeLockRef.current?.disable()
    wakeLockRef.current = null
    const session = sessionRef.current
    sessionRef.current = null
    if (session) {
      await session.stop().catch((e) => logError('Failed to stop mic cleanly:', e))
      logInfo('Microphone stopped')
    }
    frameRef.current = IDLE_FRAME
    traceRef.current = []
    setDisplayFrame(IDLE_FRAME)
    setStatus('idle')
  }, [])

  const start = useCallback(async () => {
    if (sessionRef.current) return
    setStatus('starting')
    setError(null)

    let session: MicSession
    try {
      session = await startMic()
    } catch (e) {
      const micError = e instanceof MicError ? e : null
      const message = micError?.message ?? (e instanceof Error ? e.message : 'Unknown error')
      const hint = micError?.hint ?? 'Check the log below for details.'
      logError('Mic start failed:', message, '/', hint)
      setError({ message, hint })
      setStatus('error')
      return
    }

    sessionRef.current = session
    setDiagnostics(session.diagnostics)
    logInfo(
      `Mic running: ${session.diagnostics.sampleRate} Hz native, ` +
        `analysing at ${session.diagnostics.analysisRate.toFixed(0)} Hz ` +
        `(decimate x${session.diagnostics.decimationFactor}), ` +
        `range ${session.diagnostics.minF0.toFixed(1)}-${session.diagnostics.maxF0.toFixed(0)} Hz`,
    )
    logInfo('Applied constraints:', session.diagnostics.appliedConstraints)

    if (!tonePlayerRef.current) {
      const player = createTonePlayer(session.context, settingsRef.current.toneVolume)
      tonePlayerRef.current = player
      setTonePlayer(player)
    }

    const wakeLock = createWakeLock()
    wakeLockRef.current = wakeLock
    await wakeLock.enable()

    const median = new MedianFilter(5)
    const ema = new Ema(DISPLAY_TIME_CONSTANT)
    const latch = new NoteLatch()

    let lastFrameAt = performance.now()
    let lastPublishAt = 0
    let fpsAverage = 60
    let reference: { midi: number; at: number } | null = null

    const tick = () => {
      rafRef.current = requestAnimationFrame(tick)
      const now = performance.now()
      const dt = Math.min(0.1, (now - lastFrameAt) / 1000)
      lastFrameAt = now
      if (dt > 0) fpsAverage += (1 / dt - fpsAverage) * 0.05

      const current = settingsRef.current
      const samples = session.read()
      const result = session.detector.detect(samples, current.rmsGate, current.clarityGate)

      let midi: number | null = null
      let rawMidi: number | null = null
      let octaveCorrected = false

      if (result.freq !== null) {
        rawMidi = freqToMidi(result.freq)

        let candidate = rawMidi
        if (current.octaveCorrection) {
          const fresh = reference && now - reference.at < REFERENCE_TIMEOUT_MS ? reference.midi : null
          const corrected = correctOctave(candidate, fresh)
          octaveCorrected = corrected !== candidate
          candidate = corrected
        }

        const medianed = median.push(candidate)
        midi = current.smoothing ? ema.push(medianed, dt) : candidate
        reference = { midi: medianed, at: now }
      } else {
        median.reset()
        ema.reset()
        if (reference && now - reference.at > REFERENCE_TIMEOUT_MS) reference = null
      }

      const readout = midi === null ? null : describeMidi(midi, latch.update(midi))
      if (midi === null) latch.reset()

      const frame: EngineFrame = {
        midi,
        rawMidi,
        readout,
        clarity: result.clarity,
        rms: result.rms,
        rmsDb: result.rmsDb,
        fps: fpsAverage,
        octaveCorrected,
        thresholdMet: result.thresholdMet,
      }
      frameRef.current = frame

      // Practice modes score from here, because they need every frame and its
      // exact dt, not a throttled sample.
      sampleSinkRef.current?.(frame, dt)

      const trace = traceRef.current
      trace.push({ at: now, rawMidi, smoothMidi: midi, clarity: result.clarity })
      const cutoff = now - TRACE_SECONDS * 1000
      while (trace.length > 0 && trace[0].at < cutoff) trace.shift()

      if (now - lastPublishAt > 66) {
        lastPublishAt = now
        setDisplayFrame(frame)
      }
    }

    setStatus('running')
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  /**
   * Measure the room's noise floor and set the level gate just above it.
   *
   * This exists because hand-tuning the gate on a slider is exactly the kind of
   * setup friction that stops someone practising. Requires the mic to be running
   * and the user to be quiet.
   *
   * @returns the gate that was applied, or null if it could not measure.
   */
  const calibrateNoiseFloor = useCallback(async (): Promise<number | null> => {
    const session = sessionRef.current
    if (!session) return null
    setCalibrating(true)

    const samples: number[] = []
    const finished = await new Promise<boolean>((resolve) => {
      const startedAt = performance.now()
      const collect = () => {
        const frame = frameRef.current
        samples.push(frame.rms)
        if (performance.now() - startedAt >= CALIBRATION_SECONDS * 1000) {
          resolve(true)
          return
        }
        requestAnimationFrame(collect)
      }
      requestAnimationFrame(collect)
    })

    setCalibrating(false)
    if (!finished || samples.length < 10) return null

    // Use a high percentile rather than the peak: one door slam should not set
    // the gate for the whole session.
    const sorted = samples.slice().sort((a, b) => a - b)
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
    // 2.5x headroom above the floor, clamped to a range where quiet humming still
    // registers but hiss does not.
    const gate = Math.min(0.05, Math.max(0.0015, p95 * 2.5))

    logInfo(`Noise floor p95 ${p95.toFixed(5)} → level gate ${gate.toFixed(4)}`)
    setSettings((previous) => ({ ...previous, rmsGate: gate }))
    return gate
  }, [])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      void sessionRef.current?.stop()
      void wakeLockRef.current?.disable()
    }
  }, [])

  return {
    status,
    error,
    diagnostics,
    settings,
    setSettings,
    calibrating,
    calibrateNoiseFloor,
    tonePlayer,
    /** Throttled, for text. */
    frame: displayFrame,
    /** Full-rate, for canvas. Do not read during render. */
    frameRef,
    traceRef,
    /** Install a per-frame callback for scoring. */
    sampleSinkRef,
    start,
    stop,
  }
}

export type PitchEngine = ReturnType<typeof usePitchEngine>
