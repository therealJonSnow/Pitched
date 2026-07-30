/**
 * Scrolling pitch history, rendered straight to canvas.
 *
 * Reads the engine refs every frame and never calls setState, so this component
 * renders once and then animates outside React entirely.
 *
 * The vertical window follows the singer's pitch slowly rather than being fixed,
 * so the trace stays useful whether he is on a low hum or up in falsetto without
 * needing a range control he would have to think about.
 */

import { useEffect, useRef } from 'react'
import type { EngineFrame, TracePoint } from '../hooks/usePitchEngine'
import { TRACE_SECONDS } from '../hooks/usePitchEngine'
import { describeMidi } from '../audio/notes'

const SPAN_SEMITONES = 14
const CENTER_FOLLOW_RATE = 0.02

interface Props {
  frameRef: React.RefObject<EngineFrame>
  traceRef: React.RefObject<TracePoint[]>
  running: boolean
}

export function PitchTrace({ frameRef, traceRef, running }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const centerRef = useRef(52) // around E3, a sensible male-voice default

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    let width = 0
    let height = 0

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const rect = canvas.getBoundingClientRect()
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    const midiToY = (midi: number) => {
      const half = SPAN_SEMITONES / 2
      const top = centerRef.current + half
      return ((top - midi) / SPAN_SEMITONES) * height
    }

    const draw = () => {
      raf = requestAnimationFrame(draw)
      const frame = frameRef.current
      const trace = traceRef.current ?? []

      if (frame?.midi != null) {
        centerRef.current += (frame.midi - centerRef.current) * CENTER_FOLLOW_RATE
      }

      ctx.clearRect(0, 0, width, height)

      // Semitone grid. Naturals get a brighter line so the eye has anchors.
      const half = SPAN_SEMITONES / 2
      const lowest = Math.ceil(centerRef.current - half)
      const highest = Math.floor(centerRef.current + half)
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.textBaseline = 'middle'
      for (let midi = lowest; midi <= highest; midi++) {
        const y = midiToY(midi)
        const readout = describeMidi(midi)
        const isNatural = !readout.name.includes('#')
        ctx.strokeStyle = isNatural ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(34, y + 0.5)
        ctx.lineTo(width, y + 0.5)
        ctx.stroke()
        // Skip labels that would be clipped by the top or bottom edge.
        if (isNatural && y > 9 && y < height - 6) {
          ctx.fillStyle = 'rgba(255,255,255,0.4)'
          ctx.fillText(readout.label, 4, y)
        }
      }

      if (!running || trace.length === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.3)'
        ctx.font = '13px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(running ? 'listening…' : 'not listening', width / 2, height / 2)
        ctx.textAlign = 'left'
        return
      }

      const now = performance.now()
      const spanMs = TRACE_SECONDS * 1000
      const plotLeft = 34
      const plotWidth = width - plotLeft
      const timeToX = (at: number) => plotLeft + ((at - (now - spanMs)) / spanMs) * plotWidth

      // Raw estimate as faint dots: honest about jitter without inviting chasing.
      ctx.fillStyle = 'rgba(120, 200, 255, 0.28)'
      for (const point of trace) {
        if (point.rawMidi == null) continue
        ctx.fillRect(timeToX(point.at) - 1, midiToY(point.rawMidi) - 1, 2, 2)
      }

      // Smoothed line: this is what the singer should follow.
      ctx.strokeStyle = 'rgba(120, 220, 160, 0.95)'
      ctx.lineWidth = 2.5
      ctx.lineJoin = 'round'
      ctx.beginPath()
      let drawing = false
      for (const point of trace) {
        if (point.smoothMidi == null) {
          drawing = false
          continue
        }
        const x = timeToX(point.at)
        const y = midiToY(point.smoothMidi)
        if (!drawing) {
          ctx.moveTo(x, y)
          drawing = true
        } else {
          ctx.lineTo(x, y)
        }
      }
      ctx.stroke()

      // Current-position dot at the right edge.
      if (frame?.midi != null) {
        const y = midiToY(frame.midi)
        ctx.fillStyle = 'rgb(150, 240, 180)'
        ctx.beginPath()
        ctx.arc(width - 3, y, 4.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [frameRef, traceRef, running])

  return <canvas ref={canvasRef} className="trace" />
}
