import { Vector3 } from 'three'

export const LIGHT_COUNT = 3

interface Spot {
  /** Resting direction from the ball towards the lamp. */
  base: Vector3
  intensity: number
  /** How far (radians) and how fast it wanders. */
  sway: number
  speed: number
  offset: number
}

// Three white pin spots. No colour anywhere in the rig.
const SPOTS: Spot[] = [
  { base: new Vector3(-0.62, 0.58, 0.72), intensity: 1.0, sway: 0.22, speed: 0.11, offset: 0 },
  { base: new Vector3(0.82, -0.12, 0.5), intensity: 0.75, sway: 0.3, speed: 0.07, offset: 2.1 },
  { base: new Vector3(0.15, 0.78, -0.55), intensity: 0.6, sway: 0.35, speed: 0.05, offset: 4.4 },
]

const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)

/** The pin spots aimed at the ball. Shared by the mirrors (flashes) and the room (wall dots). */
export class LightRig {
  readonly dirs: Vector3[] = SPOTS.map((s) => s.base.clone().normalize())
  readonly levels: number[] = SPOTS.map(() => 0)
  /** 0 = house dark, 1 = full show. */
  power = 0

  update(time: number, still = false) {
    SPOTS.forEach((spot, i) => {
      const t = still ? 0 : time * spot.speed + spot.offset
      this.dirs[i]
        .copy(spot.base)
        .normalize()
        .applyAxisAngle(Y, Math.sin(t * 1.7) * spot.sway)
        .applyAxisAngle(X, Math.cos(t * 1.1) * spot.sway * 0.5)
      // Lamps strike one after the other and stutter while warming up.
      const strike = Math.min(1, Math.max(0, this.power * 1.6 - i * 0.3))
      const stutter = strike < 1 && !still ? 0.55 + 0.45 * Math.sign(Math.sin(time * 41 + i * 2.3) + 0.4) : 1
      this.levels[i] = spot.intensity * strike * stutter
    })
  }
}
