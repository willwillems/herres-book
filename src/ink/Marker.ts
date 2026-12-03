import { MathUtils, Vector3 } from 'three'
import { BALL_RADIUS, type Ball } from '../ball/Ball'
import type { Navigator, Pen } from '../nav/Navigator'
import type { Stage } from '../scene/Stage'
import type { Ink, Mark } from './Ink'
import { makeSticker } from './Stickers'

type V3 = [number, number, number]

/** The line a marker draws, in screen pixels across, wherever you are. */
const NIB_PX = 7.5
/** …but it is one physical nib: never finer or fatter than this, in ball radii. */
const NIB_MIN = 0.0021
const NIB_MAX = 0.0068
/** Held still this long, paint starts to pool under the nib. */
const POOL_AFTER = 0.16
/** Pooled this long, it runs. */
const DRIP_AFTER = 0.7
/** Moving the pointer less than this (px) still counts as holding still. */
const STILL_PX = 3
/** Pointer speed (px/s) at which the paint goes on thinnest. */
const FAST = 2400

const MARKER_SVG = `
<svg class="kit__icon" viewBox="0 0 46 16" aria-hidden="true">
  <path class="kit__nib" d="M30 6.2h4.2l2.6 1.1v1.4l-2.6 1.1H30z" />
  <rect class="kit__body" x="2.75" y="3.25" width="27.5" height="9.5" />
  <path class="kit__band" d="M9 3.25v9.5M12 3.25v9.5" />
  <g class="kit__cap"><rect x="30.25" y="2.25" width="13" height="11.5" /><path d="M33.5 2.25v11.5" /></g>
</svg>`

/**
 * A white paint marker, for writing on the bare mirrors like on the tiles of a club toilet.
 * Uncap it (button, or M) and a press on plain glass writes instead of spinning the ball;
 * pictures, name plates and the room around still spin and click as before.
 */
export class Marker implements Pen {
  active = false
  /** The bare mirror a picture is being dragged over, to be lit up as the place it will land; -1 for none. */
  dropTarget = -1

  private mark: Mark | null = null
  private line: number[] | null = null
  private last = { x: 0, y: 0, t: 0, speed: 0 }
  private nib = NIB_MIN
  private dwell: { t: number; x: number; y: number; dir: V3; pool: number[] | null; dripped: boolean } | null = null
  private wipeStart = -1
  private armTimer = 0

  private readonly kit: HTMLElement
  private readonly toggleBtn: HTMLButtonElement
  private readonly undoBtn: HTMLButtonElement
  private readonly wipeBtn: HTMLButtonElement
  private readonly ring: HTMLElement
  private readonly world = new Vector3()
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private seen = -1

  constructor(
    private readonly nav: Navigator,
    private readonly ball: Ball,
    private readonly stage: Stage,
    private readonly ink: Ink,
  ) {
    nav.pen = this
    const u = ball.uniforms
    u.uInk.value = ink.texture
    u.uInkSize.value = ink.size
    u.uInkOn.value = 1
    u.uStickers.value = ink.stickers.texture

    this.kit = document.createElement('div')
    this.kit.className = 'kit'
    this.kit.innerHTML = `
      <button type="button" class="kit__key kit__toggle" aria-pressed="false" title="Marker (M)">
        ${MARKER_SVG}<span class="kit__label">Marker</span><kbd>M</kbd>
      </button>
      <div class="kit__tools">
        <button type="button" class="kit__key kit__undo" title="Undo (⌘Z)">Undo</button>
        <button type="button" class="kit__key kit__wipe" title="Clean the ball">Wipe</button>
      </div>
      <p class="kit__hint">Bare glass only. Hold still and it drips.<br />Drop a picture on a mirror to stick it on.</p>`
    document.getElementById('hud')!.append(this.kit)
    this.toggleBtn = this.kit.querySelector('.kit__toggle')!
    this.undoBtn = this.kit.querySelector('.kit__undo')!
    this.wipeBtn = this.kit.querySelector('.kit__wipe')!

    this.ring = document.createElement('div')
    this.ring.className = 'nib'
    this.ring.hidden = true
    document.getElementById('hud')!.append(this.ring)

    this.toggleBtn.addEventListener('click', () => this.setActive(!this.active))
    this.undoBtn.addEventListener('click', () => this.ink.undo())
    this.wipeBtn.addEventListener('click', () => this.onWipe())

    const canvas = stage.renderer.domElement
    canvas.addEventListener('pointermove', (e) => this.hover(e))
    canvas.addEventListener('pointerleave', () => this.showRing(false))

    // Pictures dropped on a bare mirror get stuck to it. Anywhere else, a dropped file must
    // not make the browser open it in place of the ball.
    addEventListener('dragover', (e) => this.onDragOver(e))
    addEventListener('dragleave', (e) => {
      if (!e.relatedTarget) this.dropTarget = -1
    })
    addEventListener('drop', (e) => this.onDrop(e))
    // Ahead of the navigator's own keys, so Escape puts the cap back on rather than flying out.
    addEventListener('keydown', (e) => this.onKey(e), { capture: true })
    this.syncTools()
  }

  setActive(on: boolean) {
    if (on === this.active) return
    this.active = on
    this.nav.still = on
    if (!on) {
      if (this.mark) this.up(null)
      this.showRing(false)
    }
    this.toggleBtn.setAttribute('aria-pressed', String(on))
    this.kit.classList.toggle('is-on', on)
    this.syncTools()
  }

  // ───────────────────────────── the pen ─────────────────────────────

  down(e: PointerEvent): boolean {
    if (!this.active || (e.pointerType === 'mouse' && e.button !== 0)) return false
    const dir = this.ball.hit(this.nav.rayAt(e.clientX, e.clientY))
    if (!dir || this.ink.writableAt(dir) < 0) return false

    const p: V3 = [dir.x, dir.y, dir.z]
    this.nib = this.nibAt(dir)
    this.mark = this.ink.begin()
    // A fresh touch of the nib leaves a little more than the line that follows.
    this.line = this.ink.stroke(this.mark, p, this.nib * 1.1, 1)
    const now = performance.now()
    this.last = { x: e.clientX, y: e.clientY, t: now, speed: 0 }
    this.dwell = { t: now, x: e.clientX, y: e.clientY, dir: p, pool: null, dripped: false }
    this.placeRing(e.clientX, e.clientY, dir)
    this.stage.renderer.domElement.classList.add('is-marker')
    return true
  }

  move(e: PointerEvent) {
    const mark = this.mark
    if (!mark) return
    const events = e.getCoalescedEvents?.() ?? []
    for (const ev of events.length ? events : [e]) {
      const dir = this.ball.hit(this.nav.rayAt(ev.clientX, ev.clientY))
      if (!dir) {
        // Off the edge of the ball: the line breaks, and picks up again on the way back.
        if (this.line) this.ink.finish(this.line)
        this.line = null
        this.dwell = null
        continue
      }
      const p: V3 = [dir.x, dir.y, dir.z]
      const now = Math.max(ev.timeStamp || performance.now(), this.last.t + 1)
      const px = Math.hypot(ev.clientX - this.last.x, ev.clientY - this.last.y)
      if (!this.line) {
        this.line = this.ink.stroke(mark, p, this.nib, 0.9)
        this.last = { x: ev.clientX, y: ev.clientY, t: now, speed: 0 }
        continue
      }
      if (px < 1.25) continue

      const speed = MathUtils.lerp(this.last.speed, (px / (now - this.last.t)) * 1000, 0.35)
      const fast = MathUtils.clamp(speed / FAST, 0, 1)
      // Slow lines bleed a little wider and go on solid; fast ones go on thin.
      const r = this.nib * (1.12 - 0.14 * Math.sqrt(fast))
      const d = 1 - 0.58 * fast
      this.ink.extend(this.line, p, r, d)
      this.last = { x: ev.clientX, y: ev.clientY, t: now, speed }

      const still = this.dwell && Math.hypot(ev.clientX - this.dwell.x, ev.clientY - this.dwell.y) < STILL_PX
      if (!still) this.dwell = { t: now, x: ev.clientX, y: ev.clientY, dir: p, pool: null, dripped: false }
    }
    this.placeRing(e.clientX, e.clientY, null)
  }

  up(e: PointerEvent | null) {
    if (this.line) this.ink.finish(this.line)
    this.line = null
    this.mark = null
    this.dwell = null
    this.ink.scheduleSave()
    this.syncTools()
    if (e) this.hover(e)
  }

  // ───────────────────────────── frame ─────────────────────────────

  update(dt: number) {
    const dwell = this.dwell
    if (this.mark && dwell) {
      // Held still: the paint pools, and after a moment it runs.
      const held = (performance.now() - dwell.t) / 1000
      if (held > POOL_AFTER) {
        const r = this.nib * (1.12 + Math.min(1.4, held - POOL_AFTER) * 0.5)
        if (dwell.pool) this.ink.growPool(dwell.pool, r)
        else dwell.pool = this.ink.pool(this.mark, dwell.dir, r)
        if (held > DRIP_AFTER && !dwell.dripped) {
          dwell.dripped = true
          const length = this.nib * (14 + Math.random() * 18)
          this.ink.drip(this.mark, dwell.dir, r, length, this.nav.reducedMotion)
        }
      }
    }

    if (this.wipeStart >= 0) {
      const t = (performance.now() - this.wipeStart) / 1000 / (this.nav.reducedMotion ? 0.01 : 0.9)
      this.ball.uniforms.uInkWipe.value = 1 - Math.min(1, t)
      if (t >= 1) {
        this.wipeStart = -1
        this.ink.wipe()
        this.ball.uniforms.uInkWipe.value = 1
      }
    }

    this.ink.update(dt)
    if (this.ink.version !== this.seen) this.syncTools()
  }

  // ───────────────────────────── stickers ─────────────────────────────

  private carriesPicture(e: DragEvent) {
    const items = e.dataTransfer?.items
    if (!items) return false
    return [...items].some((i) => i.kind === 'file' && (i.type === '' || i.type.startsWith('image/')))
  }

  /** The bare mirror under a screen point that can take a sticker, or -1. */
  private stickAt(x: number, y: number) {
    const dir = this.ball.hit(this.nav.rayAt(x, y))
    const facet = dir ? this.ink.writableAt(dir) : -1
    return facet >= 0 && this.ink.canStick(facet) ? facet : -1
  }

  private onDragOver(e: DragEvent) {
    if (!this.carriesPicture(e)) return
    e.preventDefault()
    this.dropTarget = this.stickAt(e.clientX, e.clientY)
    e.dataTransfer!.dropEffect = this.dropTarget >= 0 ? 'copy' : 'none'
  }

  private async onDrop(e: DragEvent) {
    const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'))
    if (!e.dataTransfer?.files.length) return
    e.preventDefault()
    const facet = this.stickAt(e.clientX, e.clientY)
    this.dropTarget = -1
    if (!file || facet < 0) return
    try {
      this.ink.addSticker(await makeSticker(file, facet))
    } catch {
      // Not a picture the browser can read: nothing sticks.
    }
  }

  // ───────────────────────────── chrome ─────────────────────────────

  private onWipe() {
    if (this.ink.empty || this.wipeStart >= 0) return
    // Twice to be sure: once arms it, the second press within a moment cleans.
    if (!this.wipeBtn.classList.contains('is-armed')) {
      this.wipeBtn.classList.add('is-armed')
      this.wipeBtn.textContent = 'Sure?'
      clearTimeout(this.armTimer)
      this.armTimer = window.setTimeout(() => this.disarm(), 2400)
      return
    }
    this.disarm()
    this.wipeStart = performance.now()
  }

  private disarm() {
    clearTimeout(this.armTimer)
    this.wipeBtn.classList.remove('is-armed')
    this.wipeBtn.textContent = 'Wipe'
  }

  private syncTools() {
    this.seen = this.ink.version
    this.undoBtn.disabled = this.ink.empty && !this.ink.canRestore
    this.undoBtn.textContent = this.ink.canRestore ? 'Unwipe' : 'Undo'
    this.wipeBtn.disabled = this.ink.empty
    if (this.ink.empty) this.disarm()
  }

  private onKey(e: KeyboardEvent) {
    if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]')) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      if (this.ink.empty && !this.ink.canRestore) return
      e.preventDefault()
      this.ink.undo()
      return
    }
    if (mod || e.altKey) return
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault()
      this.setActive(!this.active)
    } else if (e.key === 'Escape' && this.active) {
      e.preventDefault()
      e.stopImmediatePropagation()
      this.setActive(false)
    }
  }

  /** Show the nib under a mouse that is over bare glass, with the marker out. */
  private hover(e: PointerEvent) {
    if (!this.active || e.pointerType !== 'mouse') return this.showRing(false)
    if (this.mark) return
    const dir = this.ball.hit(this.nav.rayAt(e.clientX, e.clientY))
    const ok = dir !== null && this.ink.writableAt(dir) >= 0 && !this.stage.renderer.domElement.classList.contains('is-dragging')
    if (!ok) return this.showRing(false)
    this.placeRing(e.clientX, e.clientY, dir)
  }

  private showRing(on: boolean) {
    this.ring.hidden = !on
    this.stage.renderer.domElement.classList.toggle('is-marker', on)
  }

  private placeRing(x: number, y: number, dir: Vector3 | null) {
    if (dir) {
      const nib = this.mark ? this.nib : this.nibAt(dir)
      const px = Math.max(4, nib * 2 * this.pixelsPerUnit(dir))
      this.ring.style.setProperty('--d', `${px.toFixed(1)}px`)
    }
    this.ring.style.transform = `translate3d(${x}px, ${y}px, 0)`
    this.showRing(true)
  }

  /** Screen pixels per ball radius of surface at a ball-local direction. */
  private pixelsPerUnit(dir: Vector3) {
    const group = this.ball.group
    group.updateWorldMatrix(true, false)
    const step = 0.01
    // A tiny step along the surface, sideways, measured on screen.
    const side = this.world.set(-dir.z, 0, dir.x)
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0)
    side.normalize().multiplyScalar(step).add(dir).normalize().multiplyScalar(BALL_RADIUS)
    const a = this.stage.project(group.localToWorld(this.a.copy(dir).multiplyScalar(BALL_RADIUS)), this.a)
    const ax = a.x
    const ay = a.y
    const b = this.stage.project(group.localToWorld(this.b.copy(side)), this.b)
    return Math.hypot(b.x - ax, b.y - ay) / step
  }

  /** How fat a line to draw here: a steady width on screen, within what one real nib could do. */
  private nibAt(dir: Vector3) {
    return MathUtils.clamp(NIB_PX / 2 / this.pixelsPerUnit(dir), NIB_MIN, NIB_MAX)
  }
}
