// Pure geometry of the disco ball: how the sphere is tiled into square-ish mirror facets and
// which facets each playlist ("cluster") occupies. No rendering code in here.
//
// Conventions (ball-local space, y up):
//   theta – polar angle from +Y (ring 0 is the top ring)
//   phi   – azimuth; dir = (sinθ·cosφ, cosθ, sinθ·sinφ)
// Seen from outside the ball, increasing phi moves to the LEFT on screen.

export const TAU = Math.PI * 2

export type Vec3 = [number, number, number]

export interface Facet {
  index: number
  ring: number
  seg: number
  theta: number
  phi: number
  dir: Vec3
  /** Angular size of the cell along the ring / across the ring (radians on the unit sphere). */
  arcWidth: number
  arcHeight: number
  /** Cluster index, or -1 for a plain mirror. */
  cluster: number
  /** Index of the video inside its cluster, or -1. */
  video: number
  /** The cluster's name plate: the mirror at its centre, which carries no video. */
  title: boolean
  /** A missing mirror: just the socket. */
  dead: boolean
  rand: number
}

export interface Cluster {
  index: number
  /** Unit vector to the visual centre of the cluster. */
  dir: Vec3
  /** Latitude (+ up) and azimuth of the centre. */
  lat: number
  phi: number
  /** Angular radius that encloses every facet of the cluster. */
  radius: number
  /** Facet indices in reading order (top row first, left to right). facets[i] shows video i. */
  facets: number[]
  /** The facet in the middle of the cluster that carries its name. */
  titleFacet: number
}

export interface BallLayout {
  rings: number
  /** Angular height of one ring. */
  h: number
  segs: number[]
  /** Per-ring rotation, in fractions of one segment, so seams don't line up. */
  phase: number[]
  ringStart: number[]
  facets: Facet[]
  /** Clusters in navigation order: stepping forward walks once around the ball. */
  clusters: Cluster[]
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const wrapAngle = (a: number): number => {
  a = (a + Math.PI) % TAU
  if (a < 0) a += TAU
  return a - Math.PI
}

export const dirFrom = (theta: number, phi: number): Vec3 => [
  Math.sin(theta) * Math.cos(phi),
  Math.cos(theta),
  Math.sin(theta) * Math.sin(phi),
]

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const normalize = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
export const angleBetween = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, Math.max(-1, dot(a, b))))

/** Angular radius of a spherical cap holding `n` facets of angular side `h`. */
const capRadius = (n: number, h: number) => Math.acos(Math.max(-1, 1 - (n * h * h) / TAU))

/**
 * Order clusters around the ball so big and small ones alternate: with sizes sorted
 * descending as s0..sN the walk is s0, sN, s1, sN-1, ...
 */
function interleave(count: number, sizes: number[]): number[] {
  const bySize = [...Array(count).keys()].sort((a, b) => sizes[b] - sizes[a] || a - b)
  const out: number[] = []
  for (let lo = 0, hi = count - 1; lo <= hi; lo++, hi--) {
    out.push(bySize[lo])
    if (hi !== lo) out.push(bySize[hi])
  }
  return out
}

function placeCenters(sizes: number[], h: number, order: number[]): Vec3[] {
  const n = sizes.length
  const radii = sizes.map((s) => capRadius(s, h))
  const margin = h * 1.7
  // Nothing is centred beyond this latitude: the caps stay pure mirror and every
  // cluster can be faced without looking steeply up or down.
  const maxEdgeLat = (58 * Math.PI) / 180

  const weights = order.map((k) => radii[k] + margin)
  const total = weights.reduce((a, b) => a + b, 0)
  const centers: Vec3[] = new Array(n)
  let acc = 0
  order.forEach((k, pos) => {
    const frac = (acc + weights[pos] / 2) / total
    acc += weights[pos]
    // Zig-zag above and below the equator; neighbours in the walk sit on opposite sides.
    const isBig = pos % 2 === 0
    const pair = Math.floor(pos / 2)
    const sign = (pair % 2 === 0 ? 1 : -1) * (isBig ? 1 : -1)
    const lat = sign * (isBig ? 0.2 : 0.42)
    // Walking forward means decreasing phi: the next cluster comes in from the right.
    centers[k] = dirFrom(Math.PI / 2 - lat, Math.PI / 2 - frac * TAU)
  })

  for (let iter = 0; iter < 400; iter++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = centers[i]
        const b = centers[j]
        const d = angleBetween(a, b)
        const min = radii[i] + radii[j] + margin
        if (d >= min) continue
        // Push both away from each other along the great circle through them.
        const push = (min - d) * 0.25
        const c = dot(a, b)
        const ta = normalize([a[0] - b[0] + a[0] * (c - 1), a[1] - b[1] + a[1] * (c - 1), a[2] - b[2] + a[2] * (c - 1)])
        const tb = normalize([b[0] - a[0] + b[0] * (c - 1), b[1] - a[1] + b[1] * (c - 1), b[2] - a[2] + b[2] * (c - 1)])
        centers[i] = normalize([a[0] + ta[0] * push, a[1] + ta[1] * push, a[2] + ta[2] * push])
        centers[j] = normalize([b[0] + tb[0] * push, b[1] + tb[1] * push, b[2] + tb[2] * push])
      }
    }
    for (let i = 0; i < n; i++) {
      const p = centers[i]
      // Gentle pull back to the equator keeps the belt compact.
      let lat = Math.asin(p[1]) * 0.985
      const limit = Math.max(0, maxEdgeLat - radii[i])
      lat = Math.min(limit, Math.max(-limit, lat))
      const phi = Math.atan2(p[2], p[0])
      centers[i] = dirFrom(Math.PI / 2 - lat, phi)
    }
  }
  return centers
}

export interface LayoutOptions {
  /** Number of latitude rings; total facets ≈ 4·rings²/π. */
  rings: number
  /** Video count per cluster. */
  clusterSizes: number[]
  seed?: number
  /** Fraction of plain mirrors that have fallen off. */
  deadRatio?: number
}

export function buildLayout({ rings, clusterSizes, seed = 1979, deadRatio = 0.018 }: LayoutOptions): BallLayout {
  const rand = mulberry32(seed)
  const h = Math.PI / rings
  const segs: number[] = []
  const phase: number[] = []
  const ringStart: number[] = []
  const facets: Facet[] = []

  for (let ring = 0; ring < rings; ring++) {
    const theta = (ring + 0.5) * h
    const count = Math.max(3, Math.round((TAU * Math.sin(theta)) / h))
    segs.push(count)
    phase.push(rand())
    ringStart.push(facets.length)
    for (let seg = 0; seg < count; seg++) {
      const phi = ((seg + 0.5 + phase[ring]) / count) * TAU
      facets.push({
        index: facets.length,
        ring,
        seg,
        theta,
        phi,
        dir: dirFrom(theta, phi),
        arcWidth: (TAU * Math.sin(theta)) / count,
        arcHeight: h,
        cluster: -1,
        video: -1,
        title: false,
        dead: false,
        rand: rand(),
      })
    }
  }

  // Every cluster takes one mirror more than it has videos: the name plate.
  const footprint = clusterSizes.map((n) => n + 1)
  const order = interleave(clusterSizes.length, clusterSizes)
  const centers = placeCenters(footprint, h, order)

  // Biggest first, each cluster takes the facets nearest to its centre: a contiguous disc.
  const bySize = [...clusterSizes.keys()].sort((a, b) => clusterSizes[b] - clusterSizes[a] || a - b)
  const owned: number[][] = clusterSizes.map(() => [])
  for (const k of bySize) {
    const candidates = facets
      .filter((f) => f.cluster === -1 && f.ring >= 2 && f.ring <= rings - 3)
      .map((f) => ({ f, d: angleBetween(f.dir, centers[k]) }))
      .sort((a, b) => a.d - b.d || a.f.index - b.f.index)
    for (let i = 0; i < footprint[k]; i++) {
      candidates[i].f.cluster = k
      owned[k].push(candidates[i].f.index)
    }
  }

  const clusters: Cluster[] = order.map((k, index) => {
    const mean = normalize(
      owned[k].reduce<Vec3>((acc, i) => [acc[0] + facets[i].dir[0], acc[1] + facets[i].dir[1], acc[2] + facets[i].dir[2]], [0, 0, 0]),
    )
    const phi = Math.atan2(mean[2], mean[0])
    // The mirror nearest the middle becomes the name plate; the rest get the videos.
    const titleFacet = owned[k].reduce((best, i) => (angleBetween(facets[i].dir, mean) < angleBetween(facets[best].dir, mean) ? i : best))
    facets[titleFacet].title = true
    const reading = owned[k].filter((i) => i !== titleFacet).sort((a, b) => {
      const fa = facets[a]
      const fb = facets[b]
      return fa.ring - fb.ring || wrapAngle(fb.phi - phi) - wrapAngle(fa.phi - phi)
    })
    reading.forEach((fi, v) => (facets[fi].video = v))
    const radius = Math.max(...owned[k].map((i) => angleBetween(facets[i].dir, mean))) + h * 0.72
    return { index, dir: mean, lat: Math.asin(mean[1]), phi, radius, facets: reading, titleFacet }
  })

  // facet.cluster so far holds the playlist index; remap to navigation order.
  const navIndex = new Map(order.map((k, i) => [k, i]))
  for (const f of facets) if (f.cluster >= 0) f.cluster = navIndex.get(f.cluster)!

  for (const f of facets) {
    if (f.cluster === -1 && rand() < deadRatio) f.dead = true
  }

  return { rings, h, segs, phase, ringStart, facets, clusters }
}

/** Navigation order → index into the original `clusterSizes` array. */
export function clusterOrder(clusterSizes: number[]): number[] {
  return interleave(clusterSizes.length, clusterSizes)
}

/** Which facet does a ball-local direction land on? */
export function facetAt(layout: BallLayout, dir: Vec3): number {
  const theta = Math.acos(Math.min(1, Math.max(-1, dir[1])))
  const ring = Math.min(layout.rings - 1, Math.max(0, Math.floor(theta / layout.h)))
  const count = layout.segs[ring]
  let u = (Math.atan2(dir[2], dir[0]) / TAU) * count - layout.phase[ring]
  u = ((u % count) + count) % count
  return layout.ringStart[ring] + Math.min(count - 1, Math.floor(u))
}

/** Nearest facet of the same cluster one row up (-1) or down (+1), or -1 if there is none. */
export function verticalNeighbour(layout: BallLayout, facetIndex: number, rowDelta: -1 | 1): number {
  const from = layout.facets[facetIndex]
  if (from.cluster < 0) return -1
  let best = -1
  let bestD = Infinity
  for (const i of layout.clusters[from.cluster].facets) {
    const f = layout.facets[i]
    if (f.ring !== from.ring + rowDelta) continue
    const d = Math.abs(wrapAngle(f.phi - from.phi))
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return best
}
