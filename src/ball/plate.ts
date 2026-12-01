// Where things sit on a name plate, in tile coordinates: 0..1, origin at the top left.
// Shared by the shader that draws the controls and the code that decides what a click hit.

export const PLATE = {
  /** Space kept clear around the edge. */
  margin: 0.1,
  /** The name lives above this line. */
  titleBottom: 0.52,
  /**
   * Height of the three symbols, and the line they sit on: a little nearer the seeker than
   * the bottom of a two-line name, settled on by eye.
   */
  icon: 0.15,
  iconY: 0.6425,
  /** Play, next, eject (lying on its side, pointing right): spread from margin to margin. */
  playX: 0.175,
  nextX: 0.5,
  ejectX: 0.825,
  /** Seeker: a bordered box, a gap, and the fill inside it. */
  boxLeft: 0.1,
  boxRight: 0.9,
  boxTop: 0.845,
  boxBottom: 0.9,
  boxLine: 0.009,
  boxGap: 0.009,
  /** Everything below this line is the seeker's (generous) grab area. */
  seekTop: 0.765,
} as const

/** The run of the fill inside the seeker: where 0% and 100% are. */
export const FILL_LEFT = PLATE.boxLeft + PLATE.boxLine + PLATE.boxGap
export const FILL_RIGHT = PLATE.boxRight - PLATE.boxLine - PLATE.boxGap

export type PlateHit = { zone: 'title' } | { zone: 'play' } | { zone: 'next' } | { zone: 'eject' } | { zone: 'seek'; fraction: number }

/** What part of a name plate is at (u, v)? */
export function plateZone(u: number, v: number): PlateHit {
  if (v < PLATE.titleBottom) return { zone: 'title' }
  if (v >= PLATE.seekTop) {
    const fraction = (u - FILL_LEFT) / (FILL_RIGHT - FILL_LEFT)
    return { zone: 'seek', fraction: Math.min(1, Math.max(0, fraction)) }
  }
  // Each symbol answers to the third of the tile it sits in, not just its own outline.
  if (u < (PLATE.playX + PLATE.nextX) / 2) return { zone: 'play' }
  if (u < (PLATE.nextX + PLATE.ejectX) / 2) return { zone: 'next' }
  return { zone: 'eject' }
}
