import { MAX_LIVE, type Ball } from '../ball/Ball'
import { videoOnFacet } from '../data/library'
import { matrixToCss, quadToMatrix, type Quad } from '../lib/homography'
import { loadYouTube, YT_HOST, YT_STATE, type YTPlayer } from '../lib/youtube'
import type { Navigator, NavState } from '../nav/Navigator'
import type { Stage } from '../scene/Stage'
import { el } from './dom'

const ASPECT = 16 / 9
/** The embed's own size. It is scaled onto the mirror, so this only sets the stream quality. */
const WIDTH = 640
const HEIGHT = 360
/** The embed is drawn larger than the mirror so YouTube's own overlays fall outside it. */
const OVERSCAN = 1.3
/** YouTube shows its title bar for the first moments of playback; wait that out. */
const REVEAL_MS = 1500
/** If playback has not started by then, the browser refused sound: start silent instead. */
const SILENT_AFTER_MS = 2200

interface Live {
  facet: number
  node: HTMLElement
  yt: YTPlayer | null
  /** Picture is on screen (as opposed to still loading). */
  shown: boolean
  /** Started without sound because the browser would not allow it. */
  silent: boolean
  /** Held by the user; the player keeps its place. */
  paused: boolean
  /** Last reading of the playhead: where it was, how long the video is, and when we asked. */
  time: number
  duration: number
  running: boolean
  stamp: number
  timers: number[]
}

/**
 * Videos play inside their mirrors. Each one is a YouTube embed, an ordinary DOM element,
 * laid over the canvas with a perspective transform computed from the mirror's four
 * projected corners, so it sits on the glass and turns with the ball. Any number up to the
 * navigator's limit can run at once.
 */
export class Mirrors {
  private readonly layer = document.getElementById('mirrors')!
  private readonly live = new Map<number, Live>()
  private lastRead = 0

  constructor(
    private readonly nav: Navigator,
    private readonly ball: Ball,
    private readonly stage: Stage,
  ) {
    nav.onTapPlaying = (facet) => this.giveSound(facet)
    nav.onSeek = (facet, fraction) => this.seek(facet, fraction)
    nav.onChange((state, prev) => {
      if (state.loaded !== prev.loaded || state.paused !== prev.paused) this.sync(state)
    })
  }

  /** Shader inputs: which facets have a video, and whether each is on screen, loading or paused. */
  writeUniforms(ids: number[], states: number[]) {
    const { loaded, paused } = this.nav.state
    for (let i = 0; i < MAX_LIVE; i++) {
      const facet = i < loaded.length ? loaded[i] : -1
      ids[i] = facet
      states[i] = facet < 0 ? 0 : paused.includes(facet) ? 2 : this.live.get(facet)?.shown ? 0 : 1
    }
  }

  /**
   * A mirror that had to start silent gets its sound on the next tap (which is the user
   * gesture the browser was waiting for). Returns true if that is what this tap did.
   */
  giveSound(facet: number): boolean {
    const item = this.live.get(facet)
    if (!item?.yt || !item.silent || item.paused) return false
    item.silent = false
    item.yt.unMute()
    item.yt.playVideo()
    return true
  }

  /** How far through its video a mirror is, 0..1 (0 if it has none, or it hasn't loaded). */
  progress(facet: number): number {
    const item = this.live.get(facet)
    if (!item || item.duration <= 0) return 0
    // Between readings, a running video is assumed to keep running.
    const since = item.running ? (performance.now() - item.stamp) / 1000 : 0
    return Math.min(1, Math.max(0, (item.time + since) / item.duration))
  }

  /** Move a mirror's playhead to a fraction of its length. */
  seek(facet: number, fraction: number) {
    const item = this.live.get(facet)
    if (!item?.yt || item.duration <= 0) return
    item.time = fraction * item.duration
    item.stamp = performance.now()
    item.yt.seekTo(item.time, true)
  }

  /** Ask each player where it is. There is no event for this; it has to be polled. */
  private read() {
    const now = performance.now()
    if (now - this.lastRead < 250) return
    this.lastRead = now
    for (const item of this.live.values()) {
      // The player's methods only exist once it has finished setting itself up.
      if (typeof item.yt?.getCurrentTime !== 'function') continue
      item.time = item.yt.getCurrentTime() || 0
      item.duration = item.yt.getDuration() || 0
      item.running = item.yt.getPlayerState() === YT_STATE.PLAYING
      item.stamp = now
    }
  }

  private sync(state: NavState) {
    for (const [facet, item] of this.live) {
      if (!state.loaded.includes(facet)) this.remove(item)
    }
    for (const facet of state.loaded) {
      const item = this.live.get(facet)
      if (!item) void this.add(facet)
      else this.setPaused(item, state.paused.includes(facet))
    }
  }

  private async add(facet: number) {
    const hit = videoOnFacet(facet)
    if (!hit) return
    const node = el('div', { class: 'mirror', 'aria-hidden': 'true' })
    node.style.width = `${WIDTH}px`
    node.style.height = `${HEIGHT}px`
    const item: Live = { facet, node, yt: null, shown: false, silent: false, paused: false, time: 0, duration: 0, running: false, stamp: 0, timers: [] }
    this.live.set(facet, item)

    let YT
    try {
      YT = await loadYouTube()
    } catch {
      return this.fail(item)
    }
    // Stopped again while the player script was loading.
    if (this.live.get(facet) !== item) return

    const mount = el('div')
    node.append(mount)
    this.layer.append(node)
    const started = () => item.yt !== null && [YT_STATE.PLAYING, YT_STATE.BUFFERING].includes(item.yt.getPlayerState() as 1 | 3)

    item.yt = new YT.Player(mount, {
      host: YT_HOST,
      videoId: hit.video.id,
      width: '100%',
      height: '100%',
      playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, origin: location.origin },
      events: {
        onReady: () => {
          item.timers.push(
            window.setTimeout(() => {
              if (this.live.get(facet) !== item || !item.yt || item.paused || started()) return
              item.silent = true
              item.yt.mute()
              item.yt.playVideo()
            }, SILENT_AFTER_MS),
          )
        },
        onStateChange: (e) => {
          if (this.live.get(facet) !== item) return
          if (e.data === YT_STATE.ENDED) return this.nav.ended(facet)
          if (e.data !== YT_STATE.PLAYING) return
          // Paused before it ever got going: hold it at the start.
          if (item.paused) return item.yt?.pauseVideo()
          if (item.shown) return
          item.timers.push(
            window.setTimeout(() => {
              item.shown = true
              node.classList.add('is-shown')
            }, REVEAL_MS),
          )
        },
        onError: () => this.fail(item),
      },
    })
  }

  /** The video can't be embedded (or the player never loaded): put the mirror back as it was. */
  private fail(item: Live) {
    if (this.live.get(item.facet) === item) this.nav.unload(item.facet)
  }

  /** Pausing keeps the player, its position, and its picture: a paused mirror stays in colour. */
  private setPaused(item: Live, paused: boolean) {
    if (item.paused === paused) return
    item.paused = paused
    if (paused) item.yt?.pauseVideo()
    else item.yt?.playVideo()
  }

  private remove(item: Live) {
    this.live.delete(item.facet)
    for (const t of item.timers) clearTimeout(t)
    item.yt?.destroy()
    item.node.remove()
  }

  /** Keep every playing video glued to its mirror. */
  update() {
    if (this.live.size === 0) return
    this.read()
    const eye = this.stage.camera.position
    for (const item of this.live.values()) {
      // On the far side of the ball: the sound carries on, the picture is out of sight.
      const visible = this.ball.facing(item.facet, eye) > 0.14
      item.node.classList.toggle('is-away', !visible)
      if (!visible) continue
      const quad = this.ball.corners(item.facet, ASPECT, OVERSCAN).map((v) => {
        const p = this.stage.project(v)
        return { x: p.x, y: p.y }
      }) as Quad
      item.node.style.transform = matrixToCss(quadToMatrix(WIDTH, HEIGHT, quad))
      // Crop the 16:9 frame to the square mirror, leaving the mirror's white frame showing.
      const frame = 0.04 / OVERSCAN
      const insetX = (1 - this.ball.facetAspect(item.facet) / ASPECT / OVERSCAN) / 2 + frame * 0.56
      const insetY = (1 - 1 / OVERSCAN) / 2 + frame
      item.node.style.clipPath = `inset(${(insetY * 100).toFixed(3)}% ${(insetX * 100).toFixed(3)}%)`
    }
  }
}
