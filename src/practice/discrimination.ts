/**
 * Adaptive pitch-discrimination test.
 *
 * This is the diagnostic the original plan skipped, and it is the highest-value
 * hour in the whole project: "tone deaf" is a label, not a finding. Genuine
 * congenital amusia is only a few percent of people. The overwhelming majority of
 * adults who describe themselves that way hear pitch normally and have an
 * untrained mapping from ear to vocal muscle — a different problem with a
 * different fix and a much faster timeline.
 *
 * Method: two-alternative forced choice ("was the second note higher or
 * lower?"), with a transformed 1-up / 2-down staircase. 2AFC rather than
 * same/different because same/different is contaminated by how willing someone
 * is to say "different" — a cautious listener scores as though they cannot hear
 * the difference. Forcing a direction choice removes that.
 *
 * The staircase converges on roughly 71% correct, which for 2AFC sits near the
 * discrimination threshold. Step size shrinks at early reversals so it homes in
 * quickly and then measures precisely.
 *
 * Pure logic, no audio. The rng is injected so tests are deterministic.
 */

export interface StaircaseOptions {
  /** Starting separation. 200 cents is a whole tone — obvious to almost anyone. */
  startCents?: number
  minCents?: number
  maxCents?: number
  /** Stop after this many reversals. 8 is a reasonable accuracy/patience trade. */
  reversalsToStop?: number
  /** Hard cap so a struggling listener is not trapped forever. */
  maxTrials?: number
}

export type Direction = 'up' | 'down'

export interface Trial {
  index: number
  /** MIDI of the first tone. */
  referenceMidi: number
  /** MIDI of the second tone. */
  comparisonMidi: number
  /** Separation under test, always positive. */
  cents: number
  /** Which way the second tone actually moved. */
  direction: Direction
}

export interface StaircaseState {
  finished: boolean
  trialsRun: number
  reversals: number
  currentCents: number
  correctCount: number
  /** Threshold in cents once finished, else null. */
  thresholdCents: number | null
}

/**
 * Step factors are multiplicative because pitch discrimination is roughly
 * scale-invariant: halving 200 cents and halving 20 cents are comparable
 * perceptual moves, where subtracting 10 cents from each is not.
 */
const STEP_SCHEDULE = [2, 1.6, 1.35, 1.2]

export class Staircase {
  private readonly startCents: number
  private readonly minCents: number
  private readonly maxCents: number
  private readonly reversalsToStop: number
  private readonly maxTrials: number

  private cents: number
  private consecutiveCorrect = 0
  private lastMove: 'up' | 'down' | null = null
  private reversalValues: number[] = []
  private trials = 0
  private correct = 0
  private done = false

  constructor(
    /** Midpoint of the range trials are drawn from, in MIDI. */
    private readonly centreMidi: number,
    private readonly rng: () => number = Math.random,
    options: StaircaseOptions = {},
  ) {
    this.startCents = options.startCents ?? 200
    this.minCents = options.minCents ?? 4
    this.maxCents = options.maxCents ?? 400
    this.reversalsToStop = options.reversalsToStop ?? 8
    this.maxTrials = options.maxTrials ?? 40
    this.cents = this.startCents
  }

  /** Build the next trial. Returns null once the staircase is finished. */
  next(): Trial | null {
    if (this.done) return null
    // Jitter the reference note so the listener cannot use absolute pitch memory
    // from the previous trial as a crutch.
    const referenceMidi = this.centreMidi + (this.rng() * 4 - 2)
    const direction: Direction = this.rng() < 0.5 ? 'up' : 'down'
    const delta = (direction === 'up' ? this.cents : -this.cents) / 100
    return {
      index: this.trials,
      referenceMidi,
      comparisonMidi: referenceMidi + delta,
      cents: this.cents,
      direction,
    }
  }

  /** Record the listener's answer for the trial most recently returned. */
  record(trial: Trial, answer: Direction): boolean {
    if (this.done) return false
    const wasCorrect = answer === trial.direction
    this.trials += 1
    if (wasCorrect) this.correct += 1

    const stepFactor = STEP_SCHEDULE[Math.min(this.reversalValues.length, STEP_SCHEDULE.length - 1)]

    if (wasCorrect) {
      this.consecutiveCorrect += 1
      // Two in a row before making it harder: that is what puts the convergence
      // point near threshold rather than near chance.
      if (this.consecutiveCorrect >= 2) {
        this.consecutiveCorrect = 0
        this.move('down', stepFactor)
      }
    } else {
      this.consecutiveCorrect = 0
      this.move('up', stepFactor)
    }

    if (this.reversalValues.length >= this.reversalsToStop || this.trials >= this.maxTrials) {
      this.done = true
    }
    return wasCorrect
  }

  private move(direction: 'up' | 'down', stepFactor: number): void {
    if (this.lastMove !== null && this.lastMove !== direction) {
      // A reversal: the staircase just crossed the threshold.
      this.reversalValues.push(this.cents)
    }
    this.lastMove = direction
    const next = direction === 'down' ? this.cents / stepFactor : this.cents * stepFactor
    this.cents = Math.min(this.maxCents, Math.max(this.minCents, next))
  }

  get state(): StaircaseState {
    return {
      finished: this.done,
      trialsRun: this.trials,
      reversals: this.reversalValues.length,
      currentCents: this.cents,
      correctCount: this.correct,
      thresholdCents: this.done ? this.threshold() : null,
    }
  }

  /**
   * Geometric mean of the reversal points, discarding the first two — those
   * happen while the staircase is still travelling and would bias the estimate
   * upward.
   */
  private threshold(): number {
    const usable = this.reversalValues.length > 2 ? this.reversalValues.slice(2) : this.reversalValues
    if (usable.length === 0) return this.cents
    const logSum = usable.reduce((sum, v) => sum + Math.log(v), 0)
    return Math.exp(logSum / usable.length)
  }
}

export type Interpretation = 'fine' | 'workable' | 'train-perception'

export interface DiscriminationVerdict {
  interpretation: Interpretation
  headline: string
  detail: string
}

/**
 * Turn a threshold into something actionable.
 *
 * The cut points: trained musicians typically discriminate around 10-25 cents;
 * untrained-but-normal listeners land roughly 25-50; consistently needing more
 * than about 100 cents (a full semitone) is the pattern where drilling
 * production first will mostly produce frustration.
 */
export function interpretThreshold(thresholdCents: number): DiscriminationVerdict {
  if (thresholdCents <= 50) {
    return {
      interpretation: 'fine',
      headline: `You can hear a ${Math.round(thresholdCents)}-cent difference.`,
      detail:
        'That is well inside normal — under half a semitone. Your perception is not the problem, ' +
        'which means this is a production issue: your voice has not learned to go where your ear ' +
        'already knows it should. That is the faster of the two problems to fix. Go and practise ' +
        'note matching.',
    }
  }
  if (thresholdCents <= 100) {
    return {
      interpretation: 'workable',
      headline: `You can hear about a ${Math.round(thresholdCents)}-cent difference.`,
      detail:
        'Roughly half to a full semitone — coarser than trained listeners but entirely workable. ' +
        'Practise note matching, and re-take this test every couple of weeks: this number normally ' +
        'improves on its own once you start using your ear deliberately.',
    }
  }
  return {
    interpretation: 'train-perception',
    headline: `You needed around ${Math.round(thresholdCents)} cents to tell them apart.`,
    detail:
      'More than a semitone. Worth re-taking once with headphones and no background noise before ' +
      'reading anything into it, since a noisy first attempt looks exactly like this. If it holds, ' +
      'lead with listening rather than singing — matching a note you cannot yet reliably hear is ' +
      'frustrating by construction, and the ear responds to training too.',
  }
}
