import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, Matrix4, RGFormat, UnsignedByteType, Vector3 } from 'three'
import { facetAt, type BallLayout } from '../ball/layout'
import type { Ball } from '../ball/Ball'
import type { Sticker, Stickers } from './Stickers'

// Paint on the glass. Whatever anyone writes is kept as strokes on the ball itself (unit
// directions in the ball's own space), and printed from there onto the mirrors it crosses:
// each plain mirror has its own small layer of paint in one texture array. A stroke that
// runs off one mirror carries on over the grout onto the next, the way a marker would.
//
// A layer holds two things per pixel: R how much of it is covered, G how thick the paint
// went on there. Quick strokes go on thin and the shader lets the glass show through them.

const STORE = 'herres-ink-v1'
/** Floats per point: x, y, z (unit direction), nib radius (ball radii), paint density 0..1. */
export const STRIDE = 5
/** Past this many points the oldest writing gets painted over. */
const MAX_POINTS = 60_000
/** …and past this many stickers, the oldest is scraped off. */
const MAX_STICKERS = 40

type V3 = [number, number, number]

/**
 * One thing done to the ball, which one undo takes back: everything a press of the pen left
 * behind (the line itself, any pools, any drips), or one sticker.
 */
export interface Mark {
  strokes: number[][]
  sticker?: Sticker
}

interface Piece {
  a: V3
  c: V3 | null
  b: V3
  r: number
  d: number
}

interface Drip {
  stroke: number[]
  at: Vector3
  travelled: number
  length: number
  r: number
  speed: number
  wander: number
  phase: number
  sinceDot: number
}

const mid = (a: V3, b: V3): V3 => {
  const x = a[0] + b[0]
  const y = a[1] + b[1]
  const z = a[2] + b[2]
  const l = Math.hypot(x, y, z) || 1
  return [x / l, y / l, z / l]
}

const pointAt = (s: number[], i: number): V3 => [s[i * STRIDE], s[i * STRIDE + 1], s[i * STRIDE + 2]]

export class Ink {
  readonly size: number
  readonly texture: DataArrayTexture
  /** The writing on the ball, oldest first. The last one may still be going on. */
  marks: Mark[] = []
  /** Bumped whenever the marks change, so the UI can follow. */
  version = 0

  private readonly data: Uint8Array
  private readonly toPlane: Matrix4[] = []
  private readonly extent: Float32Array
  private readonly writable: Uint8Array
  private readonly ctx: CanvasRenderingContext2D
  private readonly queue = new Map<number, Piece[]>()
  private readonly drips: Drip[] = []
  private readonly v = new Vector3()
  private wiped: Mark[] | null = null
  private saveTimer = 0

  constructor(
    private readonly layout: BallLayout,
    ball: Ball,
    size: number,
    readonly stickers: Stickers,
  ) {
    this.size = size
    const count = layout.facets.length
    this.data = new Uint8Array(size * size * 2 * count)
    this.extent = new Float32Array(count * 2)
    this.writable = new Uint8Array(count)

    const m = new Matrix4()
    for (const f of layout.facets) {
      ball.facetMatrix(f.index, m)
      const e = m.elements
      this.extent[f.index * 2] = Math.hypot(e[0], e[1], e[2])
      this.extent[f.index * 2 + 1] = Math.hypot(e[4], e[5], e[6])
      this.toPlane.push(m.clone().invert())
      this.writable[f.index] = f.cluster < 0 && !f.dead ? 1 : 0
    }

    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    this.ctx = canvas.getContext('2d', { willReadFrequently: true })!

    this.texture = new DataArrayTexture(this.data, size, size, count)
    this.texture.format = RGFormat
    this.texture.type = UnsignedByteType
    this.texture.generateMipmaps = true
    this.texture.minFilter = LinearMipmapLinearFilter
    this.texture.magFilter = LinearFilter
    this.texture.needsUpdate = true

    this.load()
  }

  /** Can this mirror be written on? Only plain glass: no pictures, no name plates, no holes. */
  canWrite(facet: number) {
    return facet >= 0 && this.writable[facet] === 1
  }

  /** The mirror under a ball-local direction, if it can be written on; else -1. */
  writableAt(dir: Vector3) {
    const f = facetAt(this.layout, [dir.x, dir.y, dir.z])
    return this.canWrite(f) ? f : -1
  }

  get empty() {
    return this.marks.length === 0
  }

  get canRestore() {
    return this.wiped !== null
  }

  // ───────────────────────────── writing ─────────────────────────────

  /** Start a new mark. Returns it; strokes are added to it as the pen goes. */
  begin(): Mark {
    const mark: Mark = { strokes: [] }
    this.marks.push(mark)
    this.wiped = null
    this.version++
    return mark
  }

  /** A new line within a mark, starting at a point. */
  stroke(mark: Mark, dir: V3, r: number, d: number): number[] {
    const s = [dir[0], dir[1], dir[2], r, d]
    mark.strokes.push(s)
    this.piece({ a: dir, c: null, b: dir, r, d })
    return s
  }

  /** Carry a line on to the next point. Drawn smoothed: through the midpoints, bent at the points. */
  extend(s: number[], dir: V3, r: number, d: number) {
    s.push(dir[0], dir[1], dir[2], r, d)
    const n = s.length / STRIDE
    if (n === 2) {
      this.piece({ a: pointAt(s, 0), c: null, b: mid(pointAt(s, 0), dir), r, d })
    } else {
      const p0 = pointAt(s, n - 3)
      const p1 = pointAt(s, n - 2)
      this.piece({ a: mid(p0, p1), c: p1, b: mid(p1, dir), r: (s[(n - 2) * STRIDE + 3] + r) / 2, d: (s[(n - 2) * STRIDE + 4] + d) / 2 })
    }
  }

  /** Lift the pen: run the line out to its last point. */
  finish(s: number[]) {
    const n = s.length / STRIDE
    if (n < 2) return
    const last = pointAt(s, n - 1)
    this.piece({ a: mid(pointAt(s, n - 2), last), c: null, b: last, r: s[(n - 1) * STRIDE + 3], d: s[(n - 1) * STRIDE + 4] })
  }

  /** A blob of paint at one spot (the pen held still). Growing it again just prints over. */
  pool(mark: Mark, dir: V3, r: number): number[] {
    return this.stroke(mark, dir, r, 1)
  }

  growPool(s: number[], r: number) {
    s[3] = r
    const p = pointAt(s, 0)
    this.piece({ a: p, c: null, b: p, r, d: 1 })
  }

  /**
   * Too much paint in one place runs. A drip sets off downhill (the ball only ever turns
   * about its vertical axis, so downhill is always towards its bottom) and slows as it goes.
   */
  drip(mark: Mark, from: V3, r: number, length: number, instant: boolean) {
    const at = new Vector3(...from)
    // Leave from the bottom edge of the pool, not its middle.
    this.downhill(at, r * 0.55)
    const s = this.stroke(mark, [at.x, at.y, at.z], r * 0.5, 1)
    const drip: Drip = {
      stroke: s,
      at,
      travelled: 0,
      length,
      r,
      speed: 0.05 + Math.random() * 0.03,
      wander: (Math.random() - 0.5) * 0.5,
      phase: Math.random() * 6.28,
      sinceDot: 0,
    }
    if (instant) {
      while (!this.runDrip(drip, 1 / 30));
    } else {
      this.drips.push(drip)
    }
  }

  /** Move a point along the surface towards the bottom of the ball. */
  private downhill(p: Vector3, distance: number, sideways = 0) {
    // Gravity, minus the part of it that points into the ball.
    const t = this.v.set(p.x * p.y, p.y * p.y - 1, p.z * p.y)
    const len = t.length()
    if (len < 1e-4) return
    t.divideScalar(len)
    if (sideways) {
      // A little across the slope: no drip runs dead straight.
      const side = new Vector3().crossVectors(p, t).normalize()
      t.addScaledVector(side, sideways).normalize()
    }
    p.addScaledVector(t, distance).normalize()
  }

  /** Advance one drip. Returns true once it has stopped. */
  private runDrip(drip: Drip, dt: number): boolean {
    const left = 1 - drip.travelled / drip.length
    const step = Math.min(drip.length - drip.travelled, drip.speed * dt * (0.25 + 0.75 * left * left))
    drip.travelled += step
    drip.sinceDot += step
    this.downhill(drip.at, step, Math.sin(drip.phase + drip.travelled * 140) * 0.12 + drip.wander * 0.2)
    const done = drip.travelled >= drip.length - 1e-5
    // The run thins as the paint is used up, then gathers in a bead at the end.
    if (drip.sinceDot > drip.r * 0.35 || done) {
      drip.sinceDot = 0
      const r = drip.r * (0.5 - 0.16 * (drip.travelled / drip.length))
      this.extend(drip.stroke, [drip.at.x, drip.at.y, drip.at.z], r, 1)
    }
    if (done) {
      this.finish(drip.stroke)
      const end = pointAt(drip.stroke, drip.stroke.length / STRIDE - 1)
      const bead = [end[0], end[1], end[2], drip.r * 0.56, 1]
      drip.stroke.push(...bead) // kept on the same line so it is replayed with it
      this.piece({ a: end, c: null, b: end, r: drip.r * 0.56, d: 1 })
      this.scheduleSave()
    }
    return done
  }

  /** Call once a frame: runs drips, then prints whatever was drawn onto the mirrors. */
  update(dt: number) {
    for (let i = this.drips.length - 1; i >= 0; i--) {
      if (this.runDrip(this.drips[i], dt)) this.drips.splice(i, 1)
    }
    this.flush()
  }

  // ───────────────────────────── stickers ─────────────────────────────

  /** Stick a sticker on. It is a mark of its own, so undo peels it off again. */
  addSticker(sticker: Sticker) {
    this.marks.push({ strokes: [], sticker })
    this.wiped = null
    const stuck = this.marks.filter((m) => m.sticker)
    if (stuck.length > MAX_STICKERS) this.dropMarks([stuck[0]])
    this.restick(sticker.f)
    this.version++
    this.scheduleSave()
  }

  /** Can another sticker go on this mirror? */
  canStick(facet: number) {
    return this.canWrite(facet) && this.stickers.hasRoom(facet)
  }

  /** Print one mirror's stickers again from the marks. */
  private restick(facet: number) {
    void this.stickers.print(
      facet,
      this.marks.flatMap((m) => (m.sticker?.f === facet ? [m.sticker] : [])),
    )
  }

  /** Take some marks off the ball (oldest writing painted over, oldest stickers scraped off). */
  private dropMarks(drop: Mark[]) {
    this.marks = this.marks.filter((m) => !drop.includes(m))
    const facets = new Set<number>()
    const stuck = new Set<number>()
    for (const m of drop) {
      for (const f of this.facetsOf(m)) facets.add(f)
      if (m.sticker) stuck.add(m.sticker.f)
    }
    if (facets.size) this.reprint(facets)
    for (const f of stuck) this.restick(f)
    this.version++
  }

  // ───────────────────────────── undo, wipe, storage ─────────────────────────────

  /** Take back the last mark. */
  undo() {
    if (this.wiped) return this.restore()
    const mark = this.marks.pop()
    if (!mark) return
    this.drips.splice(0, this.drips.length, ...this.drips.filter((d) => !mark.strokes.includes(d.stroke)))
    if (mark.sticker) this.restick(mark.sticker.f)
    else this.reprint(this.facetsOf(mark))
    this.version++
    this.scheduleSave()
  }

  /** Clean the whole ball. One undo brings it all back. */
  wipe() {
    if (this.marks.length === 0) return
    this.wiped = this.marks
    this.marks = []
    this.drips.length = 0
    this.queue.clear()
    this.data.fill(0)
    this.texture.needsUpdate = true
    this.stickers.clear()
    this.version++
    this.scheduleSave()
  }

  private restore() {
    const back = this.wiped
    if (!back) return
    this.wiped = null
    this.marks = [...back, ...this.marks]
    for (const mark of this.marks) this.replay(mark)
    for (const f of new Set(this.marks.flatMap((m) => (m.sticker ? [m.sticker.f] : [])))) this.restick(f)
    this.version++
    this.scheduleSave()
  }

  /** Every mirror a mark touches. */
  private facetsOf(mark: Mark): Set<number> {
    const out = new Set<number>()
    for (const piece of this.piecesOf(mark)) for (const f of this.reach(piece)) out.add(f)
    return out
  }

  /** Clear some mirrors and print onto them again from what is left. */
  private reprint(facets: Set<number>) {
    const layer = this.size * this.size * 2
    for (const f of facets) {
      this.data.fill(0, f * layer, (f + 1) * layer)
      this.texture.addLayerUpdate(f)
    }
    this.texture.needsUpdate = true
    for (const mark of this.marks) for (const piece of this.piecesOf(mark)) this.piece(piece, facets)
  }

  private replay(mark: Mark) {
    for (const piece of this.piecesOf(mark)) this.piece(piece)
  }

  /** The same pieces the pen laid down, from a mark's stored points. */
  private *piecesOf(mark: Mark): Generator<Piece> {
    for (const s of mark.strokes) {
      const n = s.length / STRIDE
      const r = (i: number) => s[i * STRIDE + 3]
      const d = (i: number) => s[i * STRIDE + 4]
      const p0 = pointAt(s, 0)
      yield { a: p0, c: null, b: p0, r: r(0), d: d(0) }
      if (n < 2) continue
      yield { a: p0, c: null, b: mid(p0, pointAt(s, 1)), r: r(1), d: d(1) }
      for (let i = 2; i < n; i++) {
        const a = pointAt(s, i - 2)
        const b = pointAt(s, i - 1)
        yield { a: mid(a, b), c: b, b: mid(b, pointAt(s, i)), r: (r(i - 1) + r(i)) / 2, d: (d(i - 1) + d(i)) / 2 }
      }
      const last = pointAt(s, n - 1)
      yield { a: mid(pointAt(s, n - 2), last), c: null, b: last, r: r(n - 1), d: d(n - 1) }
    }
  }

  private load() {
    try {
      const raw = localStorage.getItem(STORE)
      if (!raw) return
      const parsed = JSON.parse(raw) as { marks?: unknown[] }
      const okStroke = (s: unknown) =>
        Array.isArray(s) && s.length >= STRIDE && s.length % STRIDE === 0 && s.every(Number.isFinite)
      const okSticker = (k: Partial<Sticker> | undefined): k is Sticker =>
        !!k && typeof k.src === 'string' && k.src.startsWith('data:image/') && this.canWrite(k.f ?? -1) &&
        [k.u, k.v, k.rot, k.size, k.fold].every((n) => Number.isFinite(n))
      for (const raw of parsed.marks ?? []) {
        // Plain arrays are pen marks (as first saved); objects can carry a sticker.
        const m = (Array.isArray(raw) ? { s: raw } : raw) as { s?: unknown[]; k?: Partial<Sticker> }
        const strokes = (m.s ?? []).filter(okStroke) as number[][]
        const sticker = okSticker(m.k) ? m.k : undefined
        if (strokes.length || sticker) this.marks.push(sticker ? { strokes, sticker } : { strokes })
      }
      for (const mark of this.marks) this.replay(mark)
      for (const f of new Set(this.marks.flatMap((m) => (m.sticker ? [m.sticker.f] : [])))) this.restick(f)
    } catch {
      // Nothing kept, or it could not be read: start on clean glass.
    }
  }

  scheduleSave() {
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save(), 400)
  }

  private save() {
    // Too much on the walls: the oldest writing gets painted over.
    let total = this.marks.reduce((n, m) => n + m.strokes.reduce((k, s) => k + s.length / STRIDE, 0), 0)
    const dropped: Mark[] = []
    for (const m of this.marks) {
      if (total <= MAX_POINTS || dropped.length >= this.marks.length - 1) break
      if (m.sticker) continue
      dropped.push(m)
      total -= m.strokes.reduce((k, s) => k + s.length / STRIDE, 0)
    }
    if (dropped.length) this.dropMarks(dropped)

    const round = (x: number) => Math.round(x * 1e5) / 1e5
    for (;;) {
      const marks = this.marks.map((m) => {
        const s = m.strokes.map((st) => st.map(round))
        return m.sticker ? { s, k: m.sticker } : s
      })
      try {
        localStorage.setItem(STORE, JSON.stringify({ marks }))
        return
      } catch (e) {
        // Storage full: scrape off the oldest sticker and try again. Anything else (storage
        // switched off), or nothing left to scrape: the ball just won't outlast the visit.
        const full = e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22)
        const oldest = this.marks.find((m) => m.sticker)
        if (!full || !oldest) return
        this.dropMarks([oldest])
      }
    }
  }

  // ───────────────────────────── printing ─────────────────────────────

  /** Queue a piece of line for every mirror it touches (or only those in `only`). */
  private piece(p: Piece, only?: Set<number>) {
    for (const f of this.reach(p)) {
      if (only && !only.has(f)) continue
      let list = this.queue.get(f)
      if (!list) this.queue.set(f, (list = []))
      list.push(p)
    }
  }

  /** The writable mirrors a piece of line lands on, nib width included. */
  private reach(p: Piece): Set<number> {
    const out = new Set<number>()
    const { a, b } = p
    const c = p.c ?? mid(a, b)
    const span = Math.acos(Math.min(1, a[0] * c[0] + a[1] * c[1] + a[2] * c[2])) + Math.acos(Math.min(1, c[0] * b[0] + c[1] * b[1] + c[2] * b[2]))
    const steps = Math.max(1, Math.ceil(span / (this.layout.h * 0.25)))
    const q = this.v
    const t1 = new Vector3()
    const t2 = new Vector3()
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const u = 1 - t
      // Quadratic Bézier through the control point, pushed back onto the sphere.
      q.set(
        u * u * a[0] + 2 * u * t * c[0] + t * t * b[0],
        u * u * a[1] + 2 * u * t * c[1] + t * t * b[1],
        u * u * a[2] + 2 * u * t * c[2] + t * t * b[2],
      ).normalize()
      t1.set(-q.z, 0, q.x)
      if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0)
      t1.normalize()
      t2.crossVectors(q, t1)
      for (const [ox, oy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = q.x + (t1.x * ox + t2.x * oy) * p.r
        const y = q.y + (t1.y * ox + t2.y * oy) * p.r
        const z = q.z + (t1.z * ox + t2.z * oy) * p.r
        const f = facetAt(this.layout, [x, y, z])
        if (this.writable[f]) out.add(f)
      }
    }
    return out
  }

  /** Print everything queued since last frame. */
  private flush() {
    if (this.queue.size === 0) return
    const S = this.size
    const ctx = this.ctx
    const layer = S * S * 2
    const pt = new Vector3()
    const plane = (f: number, p: V3): [number, number] => {
      pt.set(p[0], p[1], p[2]).applyMatrix4(this.toPlane[f])
      return [(pt.x + 0.5) * S, (0.5 - pt.y) * S]
    }

    for (const [f, pieces] of this.queue) {
      const w = this.extent[f * 2]
      const h = this.extent[f * 2 + 1]
      // Work out the patch of the layer this frame's paint can reach.
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      const drawn = pieces.map((p) => {
        const A = plane(f, p.a)
        const B = plane(f, p.b)
        const C = p.c ? plane(f, p.c) : null
        const reach = (p.r / Math.min(w, h)) * S + 2
        for (const [x, y] of C ? [A, B, C] : [A, B]) {
          x0 = Math.min(x0, x - reach)
          y0 = Math.min(y0, y - reach)
          x1 = Math.max(x1, x + reach)
          y1 = Math.max(y1, y + reach)
        }
        return { A, B, C, p }
      })
      const bx = Math.max(0, Math.floor(x0))
      const by = Math.max(0, Math.floor(y0))
      const bw = Math.min(S, Math.ceil(x1)) - bx
      const bh = Math.min(S, Math.ceil(y1)) - by
      if (bw <= 0 || bh <= 0) continue

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = '#000'
      ctx.fillRect(bx, by, bw, bh)
      ctx.globalCompositeOperation = 'lighten'
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      // Draw in pixels, but measure the nib in ball units along each axis of this mirror:
      // the texture is stretched back over the mirror's own width and height.
      const sx = S / w
      const sy = S / h
      for (const { A, B, C, p } of drawn) {
        const colour = `rgb(255,${Math.round(p.d * 255)},0)`
        ctx.setTransform(sx, 0, 0, sy, 0, 0)
        if (A[0] === B[0] && A[1] === B[1] && !C) {
          ctx.fillStyle = colour
          ctx.beginPath()
          ctx.arc(A[0] / sx, A[1] / sy, p.r, 0, Math.PI * 2)
          ctx.fill()
        } else {
          ctx.strokeStyle = colour
          ctx.lineWidth = p.r * 2
          ctx.beginPath()
          ctx.moveTo(A[0] / sx, A[1] / sy)
          if (C) ctx.quadraticCurveTo(C[0] / sx, C[1] / sy, B[0] / sx, B[1] / sy)
          else ctx.lineTo(B[0] / sx, B[1] / sy)
          ctx.stroke()
        }
      }

      // Paint only ever builds up: keep the larger of what was there and what is new.
      const px = ctx.getImageData(bx, by, bw, bh).data
      const base = f * layer
      for (let y = 0; y < bh; y++) {
        let o = base + ((by + y) * S + bx) * 2
        let i = y * bw * 4
        for (let x = 0; x < bw; x++, o += 2, i += 4) {
          if (px[i] > this.data[o]) this.data[o] = px[i]
          if (px[i + 1] > this.data[o + 1]) this.data[o + 1] = px[i + 1]
        }
      }
      this.texture.addLayerUpdate(f)
    }
    this.queue.clear()
    this.texture.needsUpdate = true
  }
}
