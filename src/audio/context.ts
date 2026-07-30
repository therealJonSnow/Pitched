/**
 * One AudioContext for the whole app.
 *
 * iOS is stingy about how many AudioContexts a page may have, and mixing two
 * (one for capture, one for playback) is a reliable way to get a silent or
 * suspended one on a real device. Reference tones and microphone capture both go
 * through this single instance.
 *
 * It is created lazily because a context created outside a user gesture starts
 * suspended and, on iOS, may never resume.
 */

let context: AudioContext | null = null

export function peekAudioContext(): AudioContext | null {
  return context
}

/**
 * Get the shared context, creating it on first call.
 * MUST be called from inside a user-gesture handler the first time.
 */
export async function ensureAudioContext(): Promise<AudioContext> {
  if (!context) context = new AudioContext()
  if (context.state === 'suspended') await context.resume()
  return context
}

/**
 * Resume after iOS suspends on backgrounding or screen lock. Safe to call often.
 * Deliberately does not create a context — there is nothing to resume if the
 * user has not started anything yet.
 */
export async function resumeAudioContext(): Promise<void> {
  if (context && context.state === 'suspended') {
    try {
      await context.resume()
    } catch {
      // Not resumable outside a gesture; the next tap will handle it.
    }
  }
}
