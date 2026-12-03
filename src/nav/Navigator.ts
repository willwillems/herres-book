import { MathUtils, Raycaster, Vector2, Vector3 } from 'three'
import { BALL_RADIUS, MAX_LIVE, type Ball } from '../ball/Ball'
import { TAU, wrapAngle, type BallLayout } from '../ball/layout'
import { plateZone, type PlateHit } from '../ball/plate'
import type { ClusterInfo } from '../data/library'
import type { Stage } from '../scene/Stage'

export interface NavState {
  /** Cluster currently nearest the middle of the view. */
  needle: number
  /** Zoomed in past the whole-ball view. */
  near: boolean
  /** Facet under the mouse, if it is a picture or a name plate; -1 for none. */
  hover: number
  /** Facet selected with the keyboard; -1 for none. */
  cursor: number
  /** Facets with a video loaded (playing or paused), oldest first. */
  loaded: number[]
  /** The loaded facets that are paused. */
  paused: number[]
}

const AUTO_SPIN = -0.05 // rad/s; the surface drifts right-to-left
const PITCH_LIMIT = 1.0
const REST_PITCH = 0.08
const DRAG_THRESHOLD = 6
/** A mirror smaller than this on screen is too small to aim at: the click flies in instead. */
const MIN_TARGET_PX = 42
/** A name plate smaller than this on screen is just a name; its buttons are too small to press. */
const MIN_PLATE_PX = 54
/** The view the page opens on shows the ball this much bigger than the whole-ball view. */
const HOME_SCALE = 1.45
/** A selected section is shown this much bigger than it would be if it just fitted the window. */
const SECTION_SCALE = 1.5
/** A pause this long between wheel events means a new scroll gesture has begun. */
const SCROLL_GAP_MS = 160
/** How far a scroll has to go before we commit to treating it as sideways or up-and-down. */
const SCROLL_DECIDE_PX = 8
/** How much it then has to run the other way, net, before we change our mind. */
const SCROLL_SWITCH_PX = 36
/** How close the camera gets to the surface at full zoom. */
const CLOSE_GAP = 0.5

const UP = new Vector3(0, 1, 0)

/**
 * Something that can claim a press on the ball for itself (the marker). If `down` returns
 * true, that pointer is the pen's until it lifts: it doesn't spin the ball or click.
 */
export interface Pen {
  down(e: PointerEvent): boolean
  move(e: PointerEvent): void
  up(e: PointerEvent | null): void
}

/** Critically damped spring step. Returns the new [value, velocity]. */
function spring(x: number, v: number, target: number, stiffness: number, dt: number): [number, number] {
  const damping = 2 * Math.sqrt(stiffness)
  v += (stiffness * (target - x) - damping * v) * dt
  return [x + v * dt, v]
}

/**
 * There are no screens or modes, just a ball: drag spins it, scroll or pinch moves in and
 * out, a click on a mirror starts or stops its video. This class owns that motion, every
 * input that causes it, and the list of mirrors that are playing.
 */
export class Navigator {
  readonly state: NavState = { needle: 0, near: false, hover: -1, cursor: -1, loaded: [], paused: [] }

  yaw = 0
  pitch = REST_PITCH
  /** 0 = whole ball, 1 = right up against the glass. */
  zoom = 0
  reducedMotion = false
  /** Most videos loaded at once; one more unloads a paused one, or failing that the oldest. */
  maxLive = MAX_LIVE

  /** Lets the video layer claim a tap on a mirror that already has a video. Return true if handled. */
  onTapPlaying: (facet: number) => boolean = () => false
  /** Asks the video layer to move a mirror's playhead to a fraction of its length. */
  onSeek: (facet: number, fraction: number) => void = () => {}
  /** While the progress bar of a plate is being dragged: which playlist, and where to. */
  scrub: { id: number; cluster: number; plate: number; fraction: number; sent: number } | null = null
  /** The marker, when there is one. */
  pen: Pen | null = null
  /** Hold the ball still: no idle drift (the marker is out). */
  still = false
  private inking = -1

  private yawVel = 0
  private pitchVel = 0
  private zoomVel = 0
  private zoomTarget = 0
  /** Sitting at the default view (as on load), rather than somewhere the visitor zoomed to. */
  private resting = true
  private aim: { yaw: number; pitch: number } | null = null
  private anchor: { dir: Vector3; x: number; y: number } | null = null
  private mouse: { x: number; y: number } | null = null
  /** The scroll gesture in progress: which way it was judged to be going, and the evidence. */
  private readonly scroll: { axis: 'x' | 'y' | null; sumX: number; sumY: number; against: number; last: number } = {
    axis: null,
    sumX: 0,
    sumY: 0,
    against: 0,
    last: 0,
  }

  private readonly decks = new Map<number, number[]>()
  private readonly listeners = new Set<(state: NavState, prev: NavState) => void>()
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private drag: {
    id: number
    x: number
    y: number
    startX: number
    startY: number
    moved: boolean
    /** Recent (time, yaw, pitch) samples, for the release velocity. */
    trail: { t: number; yaw: number; pitch: number }[]
  } | null = null
  private pinchSpan = 0
  private readonly raycaster = new Raycaster()
  private readonly ndc = new Vector2()
  private readonly tmp = new Vector3()

  constructor(
    private readonly stage: Stage,
    private readonly ball: Ball,
    private readonly layout: BallLayout,
    private readonly clusters: ClusterInfo[],
    private readonly surface: HTMLElement,
  ) {
    // Start with the biggest cluster a little to the right, about to drift into view.
    this.yaw = this.yawFor(0) + 0.9
    this.bindInput()
  }

  onChange(fn: (state: NavState, prev: NavState) => void) {
    this.listeners.add(fn)
  }

  private set(patch: Partial<NavState>) {
    const prev = { ...this.state }
    Object.assign(this.state, patch)
    const changed = (Object.keys(patch) as (keyof NavState)[]).some((k) => prev[k] !== this.state[k])
    if (changed) for (const fn of this.listeners) fn(this.state, prev)
  }

  // ───────────────────────────── moves ─────────────────────────────

  /** Pull back to the default view of the ball. (Scrolling out further shows all of it.) */
  overview() {
    this.aim = null
    this.anchor = null
    this.resting = true
    this.zoomTarget = this.homeZoom
    this.set({ cursor: -1 })
  }

  /** Turn to a cluster and move in until it fills the view. */
  goCluster(index: number) {
    const n = this.clusters.length
    index = ((index % n) + n) % n
    const geo = this.clusters[index].geo
    this.aim = { yaw: this.nearestTurn(this.yawFor(index)), pitch: geo.lat }
    this.anchor = null
    this.yawVel = this.pitchVel = 0
    this.resting = false
    this.zoomTarget = this.zoomFor(this.clusterDistance(index))
    if (this.state.cursor >= 0 && this.layout.facets[this.state.cursor].cluster !== index) this.set({ cursor: -1 })
  }

  /** Walk around the ball: +1 is the next cluster, -1 the previous. */
  step(delta: number) {
    this.goCluster(this.targetCluster() + delta)
  }

  /** The cluster we are at, or heading for. */
  private targetCluster() {
    return this.aim ? this.nearestCluster(this.aim.yaw, this.aim.pitch) : this.state.needle
  }

  /** Number of videos actually running right now. */
  get sounding() {
    return this.state.loaded.length - this.state.paused.length
  }

  /** What a click on a picture does: start it; once started, pause it or carry on. */
  toggle(facet: number) {
    const { loaded, paused } = this.state
    if (!loaded.includes(facet)) return this.play(facet)
    this.set({ paused: paused.includes(facet) ? paused.filter((f) => f !== facet) : [...paused, facet] })
  }

  /** Make sure a mirror's video is loaded and running. */
  play(facet: number) {
    if (!(this.layout.facets[facet]?.video >= 0)) return
    let loaded = this.state.loaded
    let paused = this.state.paused.filter((f) => f !== facet)
    if (!loaded.includes(facet)) {
      loaded = [...loaded, facet]
      while (loaded.length > this.maxLive) {
        const drop = loaded.find((f) => paused.includes(f)) ?? loaded[0]
        loaded = loaded.filter((f) => f !== drop)
        paused = paused.filter((f) => f !== drop)
      }
    }
    this.set({ loaded, paused })
  }

  /** Take a video off its mirror altogether. */
  unload(facet: number) {
    const { loaded, paused } = this.state
    if (!loaded.includes(facet)) return
    this.set({ loaded: loaded.filter((f) => f !== facet), paused: paused.filter((f) => f !== facet) })
  }

  stopAll() {
    this.set({ loaded: [], paused: [] })
  }

  /** A video ran out. If nothing else is running, carry on with another from its playlist. */
  ended(facet: number) {
    this.unload(facet)
    if (this.sounding > 0) return
    this.play(this.randomFacet(this.layout.facets[facet].cluster, facet))
  }

  // ───────────────────── a playlist's own transport (on its name plate) ─────────────────────

  /** The mirror a playlist's controls act on: the one in it that was started last, or -1. */
  currentOf(cluster: number): number {
    const loaded = this.state.loaded
    for (let i = loaded.length - 1; i >= 0; i--) {
      if (this.layout.facets[loaded[i]].cluster === cluster) return loaded[i]
    }
    return -1
  }

  /**
   * A mirror of the playlist picked at random. Each playlist is dealt like a shuffled deck,
   * so nothing comes round twice until everything has had a turn.
   */
  private randomFacet(cluster: number, not = -1): number {
    let deck = this.decks.get(cluster)
    if (!deck || deck.length === 0) {
      deck = [...this.clusters[cluster].geo.facets]
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[deck[i], deck[j]] = [deck[j], deck[i]]
      }
      this.decks.set(cluster, deck)
    }
    let at = deck.findIndex((f) => f !== not && !this.state.loaded.includes(f))
    if (at < 0) at = deck.findIndex((f) => f !== not)
    return deck.splice(Math.max(0, at), 1)[0]
  }

  /** Play button: start something from the playlist, or pause / resume what it has going. */
  groupPlay(cluster: number) {
    const current = this.currentOf(cluster)
    if (current < 0) this.play(this.randomFacet(cluster))
    else if (!this.onTapPlaying(current)) this.toggle(current)
  }

  /**
   * Next button: pause what the playlist has going (it stays on its mirror, in colour) and
   * start another, at random.
   */
  groupNext(cluster: number) {
    const current = this.currentOf(cluster)
    const next = this.randomFacet(cluster, current)
    const { paused } = this.state
    if (current >= 0 && current !== next && !paused.includes(current)) this.set({ paused: [...paused, current] })
    this.play(next)
  }

  /** Progress bar: move the playlist's current video to a fraction of its length. */
  groupSeek(cluster: number, fraction: number) {
    const current = this.currentOf(cluster)
    if (current >= 0) this.onSeek(current, fraction)
  }

  /** Which control of which name plate is under a screen point, if the plate is big enough to use. */
  private plateAt(clientX: number, clientY: number): { cluster: number; plate: number; hit: PlateHit } | null {
    const ray = this.rayAt(clientX, clientY)
    const index = this.ball.pick(ray)
    const facet = index >= 0 ? this.layout.facets[index] : null
    if (!facet?.title || this.facetPixels(index) < MIN_PLATE_PX) return null
    const uv = this.ball.hitUv(ray, index)
    return uv ? { cluster: facet.cluster, plate: index, hit: plateZone(uv.u, uv.v) } : null
  }

  /** Move the keyboard cursor along the mirrors of the cluster in view. */
  moveCursor(step: number) {
    const facets = this.clusters[this.targetCluster()].geo.facets
    const at = facets.indexOf(this.state.cursor)
    this.set({ cursor: at < 0 ? facets[0] : facets[(at + step + facets.length) % facets.length] })
  }

  // ───────────────────────────── geometry ─────────────────────────────

  /** Ball rotation that puts a cluster dead ahead of the camera. */
  private yawFor(cluster: number) {
    return this.clusters[cluster].geo.phi - Math.PI / 2
  }

  private nearestTurn(target: number, from = this.yaw) {
    return target + Math.round((from - target) / TAU) * TAU
  }

  private get tanHalfFov() {
    return Math.tan(MathUtils.degToRad(this.stage.camera.fov) / 2)
  }

  /** Whole ball: nearly the full height on wide screens, wider than the screen on tall ones. */
  private get farDistance() {
    const fill = Math.min(0.93, (1.28 * this.stage.width) / this.stage.height)
    return Math.hypot(BALL_RADIUS, BALL_RADIUS / (fill * this.tanHalfFov))
  }

  /** Zoom of the default view: the ball HOME_SCALE times as big on screen as when it all fits. */
  private get homeZoom() {
    const reach = Math.sqrt(this.farDistance ** 2 - BALL_RADIUS ** 2) / HOME_SCALE
    return this.zoomFor(Math.hypot(BALL_RADIUS, reach))
  }

  private get nearDistance() {
    return BALL_RADIUS + CLOSE_GAP
  }

  /** Camera distance for a selected section. */
  private clusterDistance(cluster: number) {
    const { width, height } = this.stage
    const r = this.clusters[cluster].geo.radius
    // SECTION_SCALE times closer than the distance at which the whole cluster would just
    // fit: a big cluster runs off the edges, a small one gets its mirrors properly large.
    const half = Math.min(1, width / height) * 0.94 * SECTION_SCALE
    const d = BALL_RADIUS * Math.cos(r) + (BALL_RADIUS * Math.sin(r)) / (half * this.tanHalfFov)
    return MathUtils.clamp(d, this.nearDistance + 0.15, this.farDistance)
  }

  private distanceAt(zoom: number) {
    return this.farDistance * Math.pow(this.nearDistance / this.farDistance, zoom)
  }

  private zoomFor(distance: number) {
    return MathUtils.clamp(Math.log(distance / this.farDistance) / Math.log(this.nearDistance / this.farDistance), 0, 1)
  }

  get distance() {
    return this.distanceAt(this.zoom)
  }

  /** Radians of ball rotation per pixel of drag, so the surface stays under the finger. */
  private get radPerPixel() {
    return ((this.distance - BALL_RADIUS) * this.tanHalfFov) / (BALL_RADIUS * (this.stage.height / 2))
  }

  private nearestCluster(yaw = this.yaw, pitch = this.pitch) {
    // View direction in ball-local space: undo the yaw.
    const vx = Math.cos(pitch) * Math.cos(Math.PI / 2 + yaw)
    const vz = Math.cos(pitch) * Math.sin(Math.PI / 2 + yaw)
    const vy = Math.sin(pitch)
    let best = 0
    let bestDot = -Infinity
    for (const c of this.clusters) {
      const d = c.geo.dir[0] * vx + c.geo.dir[1] * vy + c.geo.dir[2] * vz
      if (d > bestDot) {
        bestDot = d
        best = c.index
      }
    }
    return best
  }

  rayAt(clientX: number, clientY: number) {
    const rect = this.surface.getBoundingClientRect()
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(this.ndc, this.stage.camera)
    return this.raycaster.ray
  }

  /** Width in CSS pixels a mirror currently takes on screen. */
  private facetPixels(facet: number) {
    const [tl, tr] = this.ball.corners(facet)
    const a = this.stage.project(tl, this.tmp)
    const ax = a.x
    const ay = a.y
    const b = this.stage.project(tr, this.tmp)
    return Math.hypot(b.x - ax, b.y - ay)
  }

  /**
   * While zooming, keep the spot of the ball that was under the pointer under the pointer,
   * the way a map does. Each frame we look at what has slid under the pointer instead and
   * turn the view by the difference.
   */
  private holdAnchor() {
    const anchor = this.anchor
    if (!anchor) return
    const now = this.ball.hit(this.rayAt(anchor.x, anchor.y))
    if (!now || Math.abs(this.zoomTarget - this.zoom) < 0.002) {
      this.anchor = null
      return
    }
    this.yaw += wrapAngle(Math.atan2(anchor.dir.z, anchor.dir.x) - Math.atan2(now.z, now.x))
    this.pitch += Math.asin(MathUtils.clamp(anchor.dir.y, -1, 1)) - Math.asin(MathUtils.clamp(now.y, -1, 1))
    this.pitch = MathUtils.clamp(this.pitch, -PITCH_LIMIT, PITCH_LIMIT)
    this.pose()
  }

  private pose() {
    this.ball.group.rotation.y = this.yaw
    const camera = this.stage.camera
    const distance = this.distance
    camera.position.set(0, Math.sin(this.pitch) * distance, Math.cos(this.pitch) * distance)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
  }

  // ───────────────────────────── frame ─────────────────────────────

  update(dt: number) {
    const s = this.state
    const quick = this.reducedMotion ? 3 : 1
    const dragging = this.drag?.moved === true

    if (!dragging) {
      if (this.aim) {
        ;[this.yaw, this.yawVel] = spring(this.yaw, this.yawVel, this.aim.yaw, 26 * quick, dt)
        ;[this.pitch, this.pitchVel] = spring(this.pitch, this.pitchVel, this.aim.pitch, 22 * quick, dt)
      } else {
        // Free: coast on whatever the last throw left. The whole ball, with nothing playing
        // and nobody touching it, drifts on its own.
        const idle = !s.near && this.sounding === 0 && !this.reducedMotion && !this.still
        const cruise = idle ? AUTO_SPIN : 0
        this.yawVel += (cruise - this.yawVel) * Math.min(1, dt * (idle ? 1.4 : 3.2))
        this.pitchVel *= Math.exp(-dt * 4)
        this.yaw += this.yawVel * dt
        this.pitch += this.pitchVel * dt
        // Ease back from beyond the tilt limit, and level out when pulled right back.
        const over = this.pitch - MathUtils.clamp(this.pitch, -PITCH_LIMIT, PITCH_LIMIT)
        this.pitch -= over * Math.min(1, dt * 8)
        if (idle) this.pitch += (REST_PITCH - this.pitch) * Math.min(1, dt * 0.5)
      }
    }
    // The default view is defined by the ball's size on screen, so it follows the window.
    if (this.resting) this.zoomTarget = this.homeZoom
    ;[this.zoom, this.zoomVel] = spring(this.zoom, this.zoomVel, this.zoomTarget, 18 * quick, dt)
    this.zoom = MathUtils.clamp(this.zoom, 0, 1)

    this.pose()
    if (!dragging && !this.aim) this.holdAnchor()

    const needle = this.nearestCluster()
    const near = !this.resting && this.zoomTarget > this.homeZoom + 0.1
    if (needle !== s.needle || near !== s.near) this.set({ needle, near })
  }

  /** Jump straight to the resting pose (first paint, deep links). */
  settle() {
    if (this.aim) {
      this.yaw = this.aim.yaw
      this.pitch = this.aim.pitch
    }
    if (this.resting) this.zoomTarget = this.homeZoom
    this.zoom = this.zoomTarget
    this.yawVel = this.pitchVel = this.zoomVel = 0
  }

  // ───────────────────────────── input ─────────────────────────────

  private bindInput() {
    const el = this.surface
    el.addEventListener('pointerdown', (e) => this.onPointerDown(e))
    el.addEventListener('pointermove', (e) => this.onPointerMove(e))
    el.addEventListener('pointerup', (e) => this.onPointerUp(e))
    el.addEventListener('pointercancel', (e) => this.onPointerUp(e, true))
    el.addEventListener('pointerleave', () => this.set({ hover: -1 }))
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
    el.addEventListener('dblclick', (e) => this.onDoubleClick(e))
    addEventListener('keydown', (e) => this.onKey(e))
  }

  private onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.pointers.size === 1) {
      // With the marker out, a press on bare glass writes.
      if (this.pen?.down(e)) {
        this.inking = e.pointerId
        this.surface.setPointerCapture(e.pointerId)
        this.set({ hover: -1 })
        return
      }
      // Pressing on a plate's progress bar grabs the playhead instead of the ball.
      const on = this.plateAt(e.clientX, e.clientY)
      if (on?.hit.zone === 'seek' && this.currentOf(on.cluster) >= 0) {
        this.scrub = { id: e.pointerId, cluster: on.cluster, plate: on.plate, fraction: on.hit.fraction, sent: 0 }
        this.surface.setPointerCapture(e.pointerId)
        this.scrubTo(on.hit.fraction, true)
        return
      }
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false, trail: [] }
      this.surface.setPointerCapture(e.pointerId)
    } else if (this.pointers.size === 2) {
      // Second finger down: this is a pinch, not a spin (and not writing any more).
      if (this.inking >= 0) {
        this.pen?.up(null)
        this.inking = -1
      }
      this.drag = null
      this.surface.classList.remove('is-dragging')
      this.pinchSpan = this.spanOfPinch()
    }
  }

  private spanOfPinch() {
    const [a, b] = [...this.pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  private onPointerMove(e: PointerEvent) {
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (this.pointers.size === 2) {
      const span = this.spanOfPinch()
      if (this.pinchSpan > 0 && span > 0) {
        const change = Math.log(span / this.pinchSpan) * 0.75
        const [a, b] = [...this.pointers.values()]
        this.zoomBy(change, (a.x + b.x) / 2, (a.y + b.y) / 2)
      }
      this.pinchSpan = span
      return
    }

    if (this.inking === e.pointerId) {
      this.pen?.move(e)
      return
    }

    if (this.scrub?.id === e.pointerId) {
      // Follow the pointer along the bar's line, even once it has slid off the tile.
      const uv = this.ball.hitUv(this.rayAt(e.clientX, e.clientY), this.scrub.plate)
      const hit = uv ? plateZone(uv.u, 1) : null
      if (hit?.zone === 'seek') this.scrubTo(hit.fraction, false)
      return
    }

    const drag = this.drag
    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD) return
      if (!drag.moved) {
        drag.moved = true
        this.aim = null
        this.anchor = null
        this.surface.classList.add('is-dragging')
        this.set({ hover: -1 })
      }
      const rpp = this.radPerPixel
      this.yaw += dx * rpp
      // Resist at the limits instead of stopping dead.
      const over = Math.max(0, Math.abs(this.pitch) - PITCH_LIMIT)
      this.pitch += (dy * rpp) / (1 + over * 30)
      drag.x = e.clientX
      drag.y = e.clientY
      const now = performance.now()
      drag.trail.push({ t: now, yaw: this.yaw, pitch: this.pitch })
      while (drag.trail.length > 2 && now - drag.trail[0].t > 140) drag.trail.shift()
      return
    }

    if (e.pointerType === 'mouse') {
      this.mouse = { x: e.clientX, y: e.clientY }
      const facet = this.ball.pick(this.rayAt(e.clientX, e.clientY))
      const hot = facet >= 0 && this.layout.facets[facet].cluster >= 0
      this.set({ hover: hot ? facet : -1 })
    }
  }

  private onPointerUp(e: PointerEvent, cancelled = false) {
    this.pointers.delete(e.pointerId)
    if (this.pointers.size < 2) this.pinchSpan = 0
    if (this.inking === e.pointerId) {
      this.inking = -1
      this.pen?.up(e)
      return
    }
    if (this.scrub?.id === e.pointerId) {
      this.scrubTo(this.scrub.fraction, true)
      this.scrub = null
      return
    }
    const drag = this.drag
    if (!drag || drag.id !== e.pointerId) return
    this.drag = null
    this.surface.classList.remove('is-dragging')

    if (!drag.moved) {
      if (!cancelled) this.click(e.clientX, e.clientY)
      return
    }

    // Release velocity over the last ~140ms of movement. Pointer events can arrive in
    // bursts a millisecond apart, so per-event deltas are useless for this. A finger that
    // paused before lifting does not throw the ball at all.
    const first = drag.trail[0]
    const last = drag.trail[drag.trail.length - 1]
    const span = last ? last.t - first.t : 0
    const thrown = last !== undefined && performance.now() - last.t < 90 && span >= 24
    this.yawVel = thrown ? MathUtils.clamp(((last.yaw - first.yaw) / span) * 1000, -6, 6) : 0
    this.pitchVel = thrown ? MathUtils.clamp(((last.pitch - first.pitch) / span) * 1000, -3, 3) : 0
  }

  private click(clientX: number, clientY: number) {
    const index = this.ball.pick(this.rayAt(clientX, clientY))
    const facet = index >= 0 ? this.layout.facets[index] : null
    if (!facet || facet.cluster < 0) return
    if (facet.title) {
      // Big enough to use: its buttons work. (The bar is handled on press, as a drag.)
      const on = this.plateAt(clientX, clientY)
      if (on?.hit.zone === 'play') return this.groupPlay(facet.cluster)
      if (on?.hit.zone === 'next') return this.groupNext(facet.cluster)
      // Eject: out of this playlist and on to the next one round the ball.
      if (on?.hit.zone === 'eject') return this.goCluster(facet.cluster + 1)
      if (on && on.hit.zone !== 'title') return
      // Otherwise the plate is the way in to its playlist, and the way back out.
      if (this.state.near && this.state.needle === facet.cluster) this.overview()
      else this.goCluster(facet.cluster)
      return
    }
    if (this.state.loaded.includes(index)) {
      if (!this.onTapPlaying(index)) this.toggle(index)
      return
    }
    // Big enough to aim at: it plays. Too small: go to its cluster first.
    if (this.facetPixels(index) >= MIN_TARGET_PX) this.toggle(index)
    else this.goCluster(facet.cluster)
  }

  /** Double-click (or double-tap) on the empty room around the ball: full screen, or back out of it. */
  private onDoubleClick(e: MouseEvent) {
    if (this.ball.hit(this.rayAt(e.clientX, e.clientY))) return
    // Safari before 16.4 only has the prefixed versions; iPhones have neither.
    const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void }
    const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void }
    if (doc.fullscreenElement ?? doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {})
      else doc.webkitExitFullscreen?.()
    } else if (root.requestFullscreen) {
      void root.requestFullscreen().catch(() => {})
    } else {
      root.webkitRequestFullscreen?.()
    }
  }

  /** Move the scrubbed playhead. Seeks are rationed while dragging; the last one always goes. */
  private scrubTo(fraction: number, force: boolean) {
    const scrub = this.scrub
    if (!scrub) return
    scrub.fraction = fraction
    const now = performance.now()
    if (!force && now - scrub.sent < 120) return
    scrub.sent = now
    this.groupSeek(scrub.cluster, fraction)
  }

  private zoomBy(change: number, clientX: number, clientY: number) {
    const before = this.zoomTarget
    this.zoomTarget = MathUtils.clamp(this.zoomTarget + change, 0, 1)
    if (this.zoomTarget === before) return
    this.resting = false
    this.aim = null
    // Re-anchor only when the pointer has moved on; otherwise keep holding the same spot.
    if (this.anchor && Math.hypot(this.anchor.x - clientX, this.anchor.y - clientY) < 4) return
    const ray = this.rayAt(clientX, clientY)
    const dir = this.ball.hit(ray)
    // Near the ball's edge the surface runs almost along the line of sight and a held
    // point would swing the view wildly; there, and off the ball, just zoom on the centre.
    const steep = dir ? -dir.clone().applyAxisAngle(UP, this.yaw).dot(ray.direction) : 0
    this.anchor = dir && steep > 0.45 ? { dir: dir.clone(), x: clientX, y: clientY } : null
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault()
    // Zoom about wherever the mouse was last seen (some wheel events carry no position).
    const x = this.mouse?.x ?? e.clientX
    const y = this.mouse?.y ?? e.clientY

    // Pinching a trackpad arrives as ctrl+wheel: always a zoom.
    if (e.ctrlKey) return this.zoomBy(MathUtils.clamp(-e.deltaY * 0.012, -0.3, 0.3), x, y)

    // Scrolling up and down zooms; scrolling sideways spins. Fingers on a trackpad never
    // move in a perfectly straight line, so the choice between the two is made once per
    // gesture and then held: it only changes after the scroll has clearly, and for a
    // while, been going the other way. Judging each event on its own made a slightly
    // diagonal swipe flicker between spinning and zooming.
    const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? this.stage.height : 1
    let dx = e.deltaX * scale
    let dy = e.deltaY * scale
    const g = this.scroll
    const now = performance.now()
    if (now - g.last > SCROLL_GAP_MS) Object.assign(g, { axis: null, sumX: 0, sumY: 0, against: 0 })
    g.last = now

    if (g.axis === null) {
      // Not sure yet which way this one is going: collect a few pixels first.
      g.sumX += dx
      g.sumY += dy
      if (Math.max(Math.abs(g.sumX), Math.abs(g.sumY)) < SCROLL_DECIDE_PX) return
      g.axis = Math.abs(g.sumX) > Math.abs(g.sumY) ? 'x' : 'y'
      dx = g.sumX
      dy = g.sumY
    } else {
      const along = Math.abs(g.axis === 'x' ? dx : dy)
      const across = Math.abs(g.axis === 'x' ? dy : dx)
      g.against = Math.max(0, g.against + across - along)
      if (g.against > SCROLL_SWITCH_PX) {
        g.axis = g.axis === 'x' ? 'y' : 'x'
        g.against = 0
      }
    }

    if (g.axis === 'x') {
      // Let go of any spot a zoom was holding under the pointer, or it pins the ball in
      // place and the spin goes nowhere.
      this.aim = null
      this.anchor = null
      this.yaw -= dx * this.radPerPixel * 0.6
    } else {
      this.zoomBy(MathUtils.clamp(-dy * 0.0022, -0.3, 0.3), x, y)
    }
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const onControl = e.target instanceof Element && e.target.closest('button, a, input') != null
    const s = this.state
    switch (e.key) {
      case 'ArrowRight':
        this.step(1)
        break
      case 'ArrowLeft':
        this.step(-1)
        break
      case 'ArrowDown':
        if (!s.near) this.goCluster(s.needle)
        this.moveCursor(1)
        break
      case 'ArrowUp':
        this.moveCursor(-1)
        break
      case 'Enter':
      case ' ':
        if (onControl) return
        if (s.cursor >= 0) this.toggle(s.cursor)
        else this.goCluster(s.needle)
        break
      case 'Escape':
        if (s.loaded.length > 0) this.stopAll()
        else this.overview()
        break
      case '+':
      case '=':
        this.resting = false
        this.zoomTarget = Math.min(1, this.zoomTarget + 0.2)
        break
      case '-':
        this.resting = false
        this.zoomTarget = Math.max(0, this.zoomTarget - 0.2)
        break
      default: {
        if (!/^[0-9]$/.test(e.key)) return
        const index = e.key === '0' ? 9 : Number(e.key) - 1
        if (index < this.clusters.length) this.goCluster(index)
        return
      }
    }
    e.preventDefault()
  }
}
