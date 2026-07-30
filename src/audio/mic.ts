/**
 * Microphone capture, with the iOS Safari landmines handled explicitly.
 *
 * Every one of these is a thing that silently produces a broken app rather than
 * an error message, which is why each gets a comment rather than being folded
 * away:
 *
 *  1. Secure context. getUserMedia is refused outright on plain http:// unless
 *     the host is localhost. A LAN or Tailscale IP over http is NOT a secure
 *     context, so `npm run dev` reached from a phone will render fine and never
 *     hear anything. We detect and report that instead of failing mysteriously.
 *
 *  2. Browser voice DSP. echoCancellation / noiseSuppression / autoGainControl
 *     all default to ON, because the platform assumes you are on a call. For
 *     pitch work they are actively harmful: noise suppression mangles harmonic
 *     structure, AGC destroys any meaningful level reading, and echo
 *     cancellation will try to subtract a reference drone from the input — and
 *     then subtract your voice too, once you sing near it. The app would get
 *     quietly *worse* the closer you got to correct. All three are forced off,
 *     and what the browser actually granted is surfaced in the debug panel,
 *     because Safari does not always honour the request.
 *
 *  3. AudioContext autoplay policy. The context must be created or resumed
 *     inside a real user gesture, and iOS suspends it again on backgrounding or
 *     screen lock. We resume on visibility change.
 *
 *  4. Audio session category. Activating the mic on iOS can pull output to the
 *     quiet earpiece receiver. Harmless for a tuner, fatal for the drone modes
 *     coming later, so the hint is set now while it is cheap.
 */

import { PitchDetector } from './yin'
import { ensureAudioContext, resumeAudioContext } from './context'

export const ANALYSIS_BUFFER_SIZE = 4096

export interface MicDiagnostics {
  sampleRate: number
  analysisRate: number
  decimationFactor: number
  bufferSize: number
  windowSeconds: number
  minF0: number
  maxF0: number
  /** What the browser actually applied, which may differ from what we asked. */
  appliedConstraints: Record<string, unknown>
  trackLabel: string
  audioSessionType: string | null
  secureContext: boolean
}

export interface MicSession {
  context: AudioContext
  analyser: AnalyserNode
  detector: PitchDetector
  buffer: Float32Array
  diagnostics: MicDiagnostics
  read(): Float32Array
  stop(): Promise<void>
}

export class MicError extends Error {
  constructor(
    message: string,
    readonly hint: string,
  ) {
    super(message)
    this.name = 'MicError'
  }
}

/** True when the browser will permit getUserMedia at all. */
export function isSecureContextForMic(): boolean {
  if (typeof window === 'undefined') return false
  return window.isSecureContext === true
}

export function describeInsecureContext(): string {
  const origin = typeof location === 'undefined' ? 'unknown' : location.origin
  return (
    `This page is served from ${origin}, which is not a secure context. ` +
    'Safari will not grant microphone access here no matter how many times you allow it. ' +
    'Serve the app over https:// (or from localhost) and try again.'
  )
}

interface AudioSessionCapable {
  audioSession?: { type: string }
}

/** Ask iOS to treat this as simultaneous play-and-record. Safari 16.4+, best effort. */
function requestPlayAndRecord(): string | null {
  const nav = navigator as Navigator & AudioSessionCapable
  if (!nav.audioSession) return null
  try {
    nav.audioSession.type = 'play-and-record'
    return nav.audioSession.type
  } catch {
    return null
  }
}

export async function startMic(): Promise<MicSession> {
  if (!isSecureContextForMic()) {
    throw new MicError('Insecure context', describeInsecureContext())
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicError(
      'getUserMedia is unavailable',
      'This browser does not expose microphone capture. On iOS, use Safari rather than an in-app browser.',
    )
  }

  const audioSessionType = requestPlayAndRecord()

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // See note 2 above. These are the single most important lines in the file.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error'
    const hint =
      name === 'NotAllowedError'
        ? 'Permission was denied. In iOS Safari: the "aA" menu in the address bar > Website Settings > Microphone > Allow, then reload.'
        : name === 'NotFoundError'
          ? 'No microphone was reported by the system.'
          : 'The browser refused the capture request.'
    throw new MicError(`Microphone request failed (${name})`, hint)
  }

  // Shared with reference-tone playback — see audio/context.ts for why there is
  // exactly one of these.
  const context = await ensureAudioContext()

  const source = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = ANALYSIS_BUFFER_SIZE
  analyser.smoothingTimeConstant = 0
  source.connect(analyser)
  // Deliberately NOT connected to context.destination — routing the mic to the
  // speaker is a feedback loop, and on a phone it is an unpleasant one.

  const detector = new PitchDetector(context.sampleRate, ANALYSIS_BUFFER_SIZE)
  const buffer = new Float32Array(ANALYSIS_BUFFER_SIZE)
  const track = stream.getAudioTracks()[0]

  const diagnostics: MicDiagnostics = {
    sampleRate: context.sampleRate,
    analysisRate: detector.analysisRate,
    decimationFactor: detector.decimator.factor,
    bufferSize: ANALYSIS_BUFFER_SIZE,
    windowSeconds: ANALYSIS_BUFFER_SIZE / context.sampleRate,
    minF0: detector.effectiveMinF0,
    maxF0: detector.effectiveMaxF0,
    appliedConstraints: (track?.getSettings() ?? {}) as Record<string, unknown>,
    trackLabel: track?.label ?? 'unknown',
    audioSessionType,
    secureContext: true,
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') void resumeAudioContext()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  return {
    context,
    analyser,
    detector,
    buffer,
    diagnostics,
    read() {
      analyser.getFloatTimeDomainData(buffer)
      return buffer
    },
    async stop() {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      for (const t of stream.getTracks()) t.stop()
      source.disconnect()
      analyser.disconnect()
      // The context is shared and deliberately NOT closed: reference tones still
      // need it, and a closed context cannot be reopened.
    },
  }
}

/**
 * Keep the screen awake during a practice session. Supported in iOS Safari 16.4+.
 * Best effort: the lock is dropped by the system on backgrounding, so it is
 * re-requested when the page becomes visible again.
 */
export function createWakeLock() {
  let sentinel: WakeLockSentinel | null = null
  let active = false

  const acquire = async () => {
    if (!active || !('wakeLock' in navigator)) return
    try {
      sentinel = await navigator.wakeLock.request('screen')
      sentinel.addEventListener('release', () => {
        sentinel = null
      })
    } catch {
      // Denied or unsupported. A dimming screen is an annoyance, not a failure.
    }
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && !sentinel) void acquire()
  }

  return {
    get supported() {
      return typeof navigator !== 'undefined' && 'wakeLock' in navigator
    },
    async enable() {
      active = true
      document.addEventListener('visibilitychange', onVisibilityChange)
      await acquire()
    },
    async disable() {
      active = false
      document.removeEventListener('visibilitychange', onVisibilityChange)
      await sentinel?.release().catch(() => {})
      sentinel = null
    },
  }
}
