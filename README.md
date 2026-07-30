# Pitched

A personal pitch-training tool. Microphone in, real-time pitch out. No song audio,
no lyrics, no third-party material.

**v0 scope: prove the chain works on a real phone.** Free pitch monitoring only —
no targets, no reference tones, no scoring. Those come in v1, and there is a
reason for the order (see [Roadmap](#roadmap)).

## Quick start

```bash
npm install
npm test          # detector unit tests — 52 cases, no browser needed
npm run build     # typecheck + production build
npm run dev       # local dev server
```

## The one thing to understand before deploying

`getUserMedia` requires a **secure context**. So does a service worker.

- `https://…` — works
- `http://localhost` — works (special-cased by browsers)
- `http://192.168.x.x` or `http://100.x.x.x` (LAN or Tailscale IP) — **does not
  work**, and does not fail loudly. Safari renders the page, you tap "allow", and
  the app never hears anything.

That last case is the trap. It is also why `npm run dev` reached from a phone is
not a usable development setup here, no matter how the networking is arranged.
The app detects this and says so on screen rather than leaving you guessing.

## Deploying (phone-only workflow)

Push to the branch, CI builds, and the app is live over HTTPS about a minute
later. No laptop, no dev server, no always-on box.

### GitHub Pages (default)

One-time setup, all doable in a phone browser:

1. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**
2. Push. `.github/workflows/deploy.yml` handles the rest.

Serves at `https://<user>.github.io/Pitched/`. The workflow sets `BASE_PATH` so
assets resolve under the subpath.

### Cloudflare Pages (if the repo is private)

Pages-from-private-repos needs a paid GitHub plan. Cloudflare Pages is free and
works from a private repo, and it lets you pick an unguessable project name:

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git
2. Build command `npm run build`, output directory `dist`
3. Leave `BASE_PATH` unset — Cloudflare serves from the root

No Actions secrets needed; Cloudflare builds on push by itself.

### On "not publicly discoverable"

The original plan routed this through Tailscale. That is a lot of setup, plus an
always-on machine, to protect a client-side pitch meter with no accounts, no
stored data, and no audio ever leaving the device — and it cannot satisfy the
no-laptop requirement, because something has to run the server.

What is here instead: `noindex` on the page and a `Disallow: /` robots.txt, so
nothing is crawlable and nothing is linked from anywhere.

Be clear about what that does and does not buy, though. On the default setup —
public repo, GitHub Pages — the app URL is `<user>.github.io/<repo>/`, derived
directly from the repo name, so it is **guessable, not secret**, and the source
is visible on GitHub. That is a deliberate trade for being live in two minutes,
and it carries no data risk: no accounts, no storage, and audio never leaves the
device. But it is not the "not publicly discoverable" requirement from the
original brief.

If that matters later, in rough order of effort:

1. **Cloudflare Pages with an unguessable project name** — the app moves to a
   `*.pages.dev` name nobody can guess. Works with a private repo too, which
   also hides the source. Free, ~5 minutes, no code changes.
2. **`tailscale serve`** — genuinely private, tailnet-only, with a real Let's
   Encrypt cert for a `*.ts.net` name. Note this is `tailscale serve`, *not* a
   raw `100.x.x.x` address over http, which is not a secure context and will
   never get microphone access. Needs an always-on machine.

## Testing on the phone

There is no reachable JavaScript console in iOS Safari without a Mac and a cable.
Three things exist to work around that, and they are the difference between
debugging and guessing:

- **Self-test tab** — runs the same known-answer suite CI runs, in-app, against
  the device's real sample rate, using synthetic signals. If these pass but live
  detection does not, the problem is capture or permissions, not the algorithm.
- **Debug tab** — live level, clarity, raw vs smoothed estimate, fps, the audio
  chain's actual configuration, and **what constraints the browser really
  applied** (Safari does not always honour the request). Plus adjustable gates,
  because the right thresholds depend on the room, and a slider answers that in
  seconds where a redeploy takes minutes.
- **In-app log** — captures `window.onerror` and unhandled rejections, so an
  exception on the phone is visible instead of just making the app stop.

Test in a normal Safari tab before adding to the home screen. Standalone-mode mic
permission has historically been the flakier path, and you want to know which
layer is broken.

## Verifying the capture path locally

```bash
npm run build
npm i -D playwright && npx playwright install chromium   # once
node scripts/verify-browser.mjs
```

Launches Chromium with a fake microphone fed from a generated WAV of a known
pitch, clicks Start, and asserts the UI shows the right note. This cannot test
iOS Safari — nothing on Linux can — but it catches the whole "wired up wrong"
class: broken analyser hookup, a render loop that never publishes, a gate set too
high, a crash on start.

## How it works

```
mic ─▶ getUserMedia ─▶ AnalyserNode ─▶ decimate ─▶ YIN ─▶ smoothing ─▶ canvas
       (DSP off)       (4096 samples)   (÷2–3)              (median,
                                                             octave, EMA)
```

| File | Role |
| --- | --- |
| `src/audio/yin.ts` | YIN f0 estimation. Pure, DOM-free, unit tested, AudioWorklet-ready. |
| `src/audio/decimate.ts` | Anti-aliased downsampling. ~10× less work per frame. |
| `src/audio/notes.ts` | Hz ↔ MIDI ↔ note name and cents. |
| `src/audio/smoothing.ts` | Median filter, octave continuity, EMA, note-name hysteresis. |
| `src/audio/testSignals.ts` | Synthetic voice-like signals. |
| `src/audio/selfTest.ts` | The known-answer case table, shared by CI and the phone. |
| `src/audio/mic.ts` | Capture plumbing and every iOS-specific workaround. |
| `src/hooks/usePitchEngine.ts` | The render loop. |

### Decisions worth knowing about

**Browser voice DSP is forced off.** `echoCancellation`, `noiseSuppression` and
`autoGainControl` all default to *on*, because the platform assumes you are on a
call. Noise suppression mangles harmonic structure, AGC destroys any meaningful
level reading, and echo cancellation will try to subtract a reference drone from
the input — then subtract your voice too, once you sing near it. The app would
get quietly *worse* the closer you got to correct. The debug panel reports what
was actually granted, because the request is not always honoured.

**Audio is decimated before analysis.** YIN is O(lags × window); at 48 kHz that
is ~2.5M multiply-adds per frame, 60×/second. The voice has no f0 above ~1.1 kHz,
so most of that bandwidth is waste. Low-passing first matters as much as the
speed — naive decimation would alias upper harmonics into the search range, which
is exactly what causes octave errors.

**The big number is smoothed; the raw estimate is only faint dots on the trace.**
A twitching needle gets chased, and chasing a needle produces the exact wobble
this app is meant to cure. Median filter first (kills single-frame octave jumps),
then octave continuity, then a frame-rate-independent EMA at 180 ms.

**Note names latch.** Plain rounding flips the name the instant you cross 50
cents, so sitting on a boundary strobes between "B3 +49" and "C4 −49" — same
pitch, two different-looking answers.

**React is fine; per-frame `setState` is not.** Pitch lives in a ref the canvas
reads at full frame rate. Text readouts refresh at ~15 Hz. That is the actual
problem people reach for "no framework" to solve.

**No service worker yet.** A caching worker plus daily rebuilds means stale-app
ghosts, and chasing one of those from a phone with no console costs a day. It
goes in once the app stops changing hourly.

### Known limits

- 4096 samples is ~85–93 ms. Shorter than one vibrato cycle, so the raw estimate
  moves with vibrato rather than averaging through it. Centring is the display
  smoothing's job.
- `AnalyserNode` + `requestAnimationFrame` samples whatever is in the buffer when
  the frame runs, and rAF stalls when backgrounded. Fine for sustained notes;
  `yin.ts` is deliberately pure so it can move to an AudioWorklet when the
  scoring modes need deterministic timing.
- Accuracy is better than raw lag quantisation suggests. Worst measured error
  across E2–C5, at both 44.1 and 48 kHz, on sine / hum / open-vowel timbres, is
  **under 1 cent** — parabolic interpolation of the difference curve recovers far
  more than the integer sample spacing would imply. Tests assert 3 cents to leave
  headroom. Real voices will be messier than synthetic ones; this bounds the
  algorithm, not the singing.

## Roadmap

v0 is deliberately thin. The ordering below is pedagogical, not technical.

**v1**

- **Discrimination test.** Two tones, same or different, adaptively narrowing
  from 200 cents. This should arguably have been first: "tone deaf" is a label,
  not a diagnosis, and genuine congenital amusia is only ~2–4% of people. If you
  can reliably hear 25–50 cents, perception is fine and this is purely untrained
  ear-to-voice motor mapping, which trains up fast. If you cannot hear 100+
  cents, train that first or the singing exercises will just be frustrating. One
  hour of work that could redirect the whole build.
- **Range calibration.** Walk down to the lowest comfortable note and up to the
  highest, store it, and generate every target inside the middle ~60%. Being
  asked to hit notes you physically cannot produce, and scored as failing, is the
  fastest way to stop using this.
- **Glide to target**, before hold-a-target. Sliding into a pitch is much easier
  than attacking it cold, and it is the natural bridge into drone matching.
- **Drone matching, sing-blind-then-reveal by default.** Hear target → sing →
  hold → *then* see the score. Visual feedback builds the loop fast and then
  becomes a crutch; if the readout is always visible you get very good at a task
  that does not exist away from the screen.
- **Scoring that measures the right things**: time-in-tolerance over a sustained
  window (steadiness, which is the actual complaint), tolerance tightening ±50 →
  ±30 → ±20 → ±10, and **time-to-lock reported separately from settled error** —
  most people land wrong then correct, and one number hides both. Plus direction
  bias: consistently flat or consistently sharp is directly actionable.
- **Persistence.** Per-session mean absolute error, time-to-lock, % in tolerance,
  range extremes. Without this you cannot tell whether you are improving, and
  visible improvement is the only thing that sustains daily practice for the
  months this takes.

**v2** — sirens with passaggio awareness (roughly E4–G4 for a male voice: it will
flip there, and that is a feature to cross slowly on a hum, not a failure to
score red); interval matching; record-and-play-back your own attempt against the
target (cheap to build, and it does more for perception than any live meter);
short call-and-response melodic patterns, since real singing is pitch in
sequence; then the PWA manifest and service worker.

**Not planned:** streak mechanics. 10–15 minutes daily beats 45 minutes twice a
week — motor learning consolidates with sleep — and nothing here should push you
to practise while hoarse.
