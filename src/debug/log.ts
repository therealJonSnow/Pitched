/**
 * An in-app log, because iOS Safari has no reachable JavaScript console without
 * a Mac and a cable. Without this, an exception on the phone is invisible: the
 * app just stops doing anything and you have no idea why.
 *
 * Captures explicit calls plus anything that reaches window.onerror or an
 * unhandled promise rejection.
 */

export type LogLevel = 'info' | 'warn' | 'error'

export interface LogEntry {
  id: number
  at: number
  level: LogLevel
  message: string
}

const MAX_ENTRIES = 200

let nextId = 1
const entries: LogEntry[] = []
const listeners = new Set<(entries: LogEntry[]) => void>()

function emit(): void {
  const snapshot = entries.slice()
  for (const listener of listeners) listener(snapshot)
}

export function log(level: LogLevel, ...parts: unknown[]): void {
  const message = parts
    .map((part) => {
      if (typeof part === 'string') return part
      if (part instanceof Error) return `${part.name}: ${part.message}`
      try {
        return JSON.stringify(part)
      } catch {
        return String(part)
      }
    })
    .join(' ')

  entries.push({ id: nextId++, at: Date.now(), level, message })
  if (entries.length > MAX_ENTRIES) entries.shift()
  emit()
}

export const logInfo = (...parts: unknown[]) => log('info', ...parts)
export const logWarn = (...parts: unknown[]) => log('warn', ...parts)
export const logError = (...parts: unknown[]) => log('error', ...parts)

export function getEntries(): LogEntry[] {
  return entries.slice()
}

export function clearEntries(): void {
  entries.length = 0
  emit()
}

export function subscribe(listener: (entries: LogEntry[]) => void): () => void {
  listeners.add(listener)
  listener(entries.slice())
  return () => listeners.delete(listener)
}

let installed = false

export function installGlobalHandlers(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  window.addEventListener('error', (event) => {
    if (event.error instanceof Error) {
      log('error', event.error.name + ':', event.error.message, event.error.stack?.split('\n')[1]?.trim() ?? '')
    } else {
      log('error', event.message, `${event.filename}:${event.lineno}`)
    }
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    log('error', 'Unhandled rejection:', reason instanceof Error ? reason : String(reason))
  })
}
