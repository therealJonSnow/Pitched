/**
 * End-to-end verification of the capture path.
 *
 * The unit tests prove the detector is correct, but they never touch
 * getUserMedia, AudioContext, AnalyserNode or the render loop — which is exactly
 * where this project's real risk lives. This script serves the production build,
 * launches Chromium with a *fake* microphone fed from a generated WAV of a known
 * pitch, clicks Start, and asserts the UI shows the right note.
 *
 * It cannot test iOS Safari, which is the actual target — nothing on Linux can.
 * What it does catch is the whole class of "wired up wrong" regressions: a broken
 * analyser hookup, a render loop that never publishes, a gate set so high nothing
 * registers, a crash on start. Those are worth catching before a deploy rather
 * than on a phone with no console.
 *
 * Usage:  node scripts/verify-browser.mjs
 * Needs:  npm run build first, and playwright available.
 */

import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, writeFile, mkdtemp } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const DIST = resolve(import.meta.dirname, '..', 'dist')
const SAMPLE_RATE = 48000

// --- known-answer audio ---------------------------------------------------

const midiToFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12)

/** 16-bit mono PCM WAV of a hum-like harmonic stack. Chromium loops the file. */
function buildHumWav(freq, seconds) {
  const samples = Math.floor(SAMPLE_RATE * seconds)
  const amps = [1, 0.25, 0.08, 0.02]
  const total = amps.reduce((a, b) => a + b, 0)
  const data = Buffer.alloc(samples * 2)

  for (let i = 0; i < samples; i++) {
    let value = 0
    for (let h = 0; h < amps.length; h++) {
      const partial = freq * (h + 1)
      if (partial >= SAMPLE_RATE / 2) continue
      value += (amps[h] / total) * Math.sin((2 * Math.PI * partial * i) / SAMPLE_RATE)
    }
    // -12 dBFS or so: comfortably above the level gate, nowhere near clipping.
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value * 0.25 * 32767))), i * 2)
  }

  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

// --- static server --------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}

function serve(root) {
  return new Promise((resolvePort) => {
    const server = createServer(async (req, res) => {
      const path = decodeURIComponent((req.url ?? '/').split('?')[0])
      let filePath = join(root, path === '/' ? 'index.html' : path)
      try {
        const info = await stat(filePath)
        if (info.isDirectory()) filePath = join(filePath, 'index.html')
      } catch {
        filePath = join(root, 'index.html') // SPA fallback
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream' })
      createReadStream(filePath).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => resolvePort({ server, port: server.address().port }))
  })
}

// --- checks ---------------------------------------------------------------

const failures = []
const check = (name, condition, detail = '') => {
  if (condition) {
    console.log(`  ✓ ${name}`)
  } else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
    failures.push(name)
  }
}

async function main() {
  let playwright
  try {
    playwright = await import('playwright')
  } catch {
    console.error('playwright is not installed. Run: npm i -D playwright && npx playwright install chromium')
    process.exit(2)
  }

  try {
    await stat(join(DIST, 'index.html'))
  } catch {
    console.error('No build found. Run: npm run build')
    process.exit(2)
  }

  const expectedMidi = 45 // A2, 110 Hz — a comfortable low male hum
  const dir = await mkdtemp(join(tmpdir(), 'pitched-'))
  const wavPath = join(dir, 'a2.wav')
  await writeFile(wavPath, buildHumWav(midiToFreq(expectedMidi), 2))

  const { server, port } = await serve(DIST)
  const url = `http://127.0.0.1:${port}/`

  const browser = await playwright.chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream', // auto-grant permission
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  })

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, // iPhone-ish portrait
    deviceScaleFactor: 2,
    permissions: ['microphone'],
  })
  const page = await context.newPage()

  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text())
  })

  console.log(`\nServing ${DIST} at ${url}`)
  console.log(`Fake mic: A2 hum (${midiToFreq(expectedMidi).toFixed(2)} Hz)\n`)

  await page.goto(url, { waitUntil: 'networkidle' })

  console.log('Static render')
  check('app mounts', (await page.locator('.app').count()) === 1)
  check('no insecure-context warning on localhost', (await page.locator('.warning').count()) === 0)

  console.log('\nSelf-test tab')
  await page.getByRole('button', { name: 'Self-test' }).click()
  await page.waitForSelector('.summary')
  const summary = (await page.locator('.summary strong').innerText()).trim()
  const failedCases = await page.locator('.case--fail').count()
  check('self-test suite all green in-browser', failedCases === 0, `${failedCases} failing, summary "${summary}"`)
  console.log(`    ${summary}`)

  console.log('\nLive capture')
  await page.getByRole('button', { name: 'Tuner' }).click()
  await page.getByRole('button', { name: 'Start listening' }).click()

  // Give the analyser time to fill and the smoothing time to settle.
  await page.waitForFunction(
    () => {
      const el = document.querySelector('.note__name')
      return el && el.textContent && !['—', '·'].includes(el.textContent.trim())
    },
    { timeout: 15000 },
  ).catch(() => {})

  await page.waitForTimeout(1500)

  const noteName = (await page.locator('.note__name').innerText().catch(() => '')).trim()
  const octave = (await page.locator('.note__octave').innerText().catch(() => '')).trim()
  const centsText = (await page.locator('.cents').innerText()).trim()

  check('detects a pitch from the fake mic', !!noteName && !['—', '·'].includes(noteName), `showed "${noteName}"`)
  check('names the correct note', noteName === 'A', `expected A, got "${noteName}"`)
  check('names the correct octave', octave === '2', `expected 2, got "${octave}"`)

  const centsMatch = /([+−-])\s*(\d+)\s*cents/.exec(centsText)
  const cents = centsMatch ? Number(centsMatch[2]) * (centsMatch[1] === '+' ? 1 : -1) : null
  check('within 25 cents of the target', cents !== null && Math.abs(cents) <= 25, `readout "${centsText}"`)

  console.log('\nDiagnostics reported by the app')
  await page.getByRole('button', { name: 'Debug' }).click()
  await page.waitForSelector('.kv')
  const rows = await page.locator('.kv').evaluateAll((nodes) =>
    nodes.map((n) => [
      n.querySelector('.kv__key')?.textContent?.trim(),
      n.querySelector('.kv__value')?.textContent?.trim(),
    ]),
  )
  const lookup = new Map(rows)
  for (const key of [
    'native rate',
    'analysis rate',
    'window',
    'search range',
    'echoCancellation',
    'noiseSuppression',
    'autoGainControl',
    'secure context',
    'fps',
  ]) {
    if (lookup.has(key)) console.log(`    ${key.padEnd(18)} ${lookup.get(key)}`)
  }

  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) {
    check(`${key} not left on`, lookup.get(key) !== 'true', `reported "${lookup.get(key)}"`)
  }

  const fps = Number(lookup.get('fps') ?? 0)
  check('render loop running at a usable rate', fps > 20, `${fps} fps`)

  await page.getByRole('button', { name: 'Tuner' }).click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(dir, 'tuner.png') })
  console.log(`\nScreenshot: ${join(dir, 'tuner.png')}`)

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '))

  await browser.close()
  server.close()

  console.log(
    failures.length === 0
      ? '\nAll browser checks passed.\n'
      : `\n${failures.length} browser check(s) FAILED: ${failures.join(', ')}\n`,
  )
  process.exit(failures.length === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
